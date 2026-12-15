/**
 * Mechanical belief extraction from a raw transcript.
 *
 * The go/no-go cites extraction as the single biggest assumption behind the
 * belief-state runtime. This module asks the cheapest possible version of it:
 * with no agent protocol and no LLM, how many durable facts can be recovered
 * from the turns alone?
 *
 * Two extractors, both deterministic:
 *   - structural: file touches, shell commands, URLs, error signatures;
 *   - prose: assertion-like sentences from user/assistant turns, keyed by a
 *     topic heuristic so a later sentence on the same topic supersedes an
 *     earlier one.
 *
 * The prose extractor is deliberately naive. Its failures (carrying stale
 * values, mis-grouping topics) are the measurement, not a bug to hide.
 */

import { applyEvent, createBeliefState, type BeliefEvent } from "./beliefs";
import type { TurnLike } from "./project";

export type ExtractionStats = { beliefs: number; files: number; commands: number; urls: number; errors: number; prose: number };

const URL_RE = /\bhttps?:\/\/[^\s"')\]}>]+/g;
const ERROR_RE = /^(?:Exit code \d+|(?:\w+)?Error(?:\[[^\]]+\])?:.*|error:.*|.*\bfailed:.*)$/;
const ASSERTION_RE = /\b(?:is|are|was|were|now|equals?|set to|switch(?:ed|ing)?|rais(?:ed|ing)|chang(?:ed|ing)|use[sd]?|prefer(?:s|red)?|decided|confirmed|found|fixed|root cause|instead of|not)\b/i;
const STACK_RE = /^\s*at\s|node:internal|^\s*\d+[:|]\s|\bexport const\b|^\s*[[{]|^\s*[│├└»]/;

const STOPWORDS = new Set("the a an and or but for from with into onto this that these those it its is are was were be been being to of in on at by as now not no so then than".split(" "));

const commandHead = (command: string): string => (command.trim().split(/\s+/)[0] ?? "").replace(/^["']|["']$/g, "");

const oneLine = (text: string, max: number): string => {
  const line = String(text ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? line.slice(0, max) + "…" : line;
};

/** Stable 32-bit FNV-1a, used only for compact belief attributes. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const normalize = (text: string): string => String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Topic key for a prose assertion: the first three significant words before the
 * first assertion cue, or the first three significant words overall. A later
 * sentence on the same topic supersedes the earlier one.
 */
export function topicKey(sentence: string): string {
  const words = normalize(sentence).replace(/[^a-z0-9\s._/-]/g, " ").split(/\s+/).filter(Boolean);
  const cue = words.findIndex((w) => /\b(?:is|are|was|were|now|equals?|to|switch|raise|change|decided|confirmed|found|fixed|prefer)/.test(w));
  const head = (cue >= 0 ? words.slice(0, cue) : words).filter((w) => !STOPWORDS.has(w));
  const key = (head.length >= 2 ? head : words.filter((w) => !STOPWORDS.has(w))).slice(0, 3).join("-");
  return key || "note-" + fnv1a(normalize(sentence));
}

function sentences(text: string): string[] {
  const out: string[] = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim() || STACK_RE.test(line)) continue;
    for (const match of line.match(/[^.!?]+[.!?]?/g) ?? []) {
      const sentence = match.trim();
      if (sentence) out.push(sentence);
    }
  }
  return out;
}

/** Extracts belief events from the transcript prefix. Deterministic. */
export function extractBeliefs(turns: TurnLike[]): { events: BeliefEvent[]; stats: ExtractionStats } {
  const events: BeliefEvent[] = [];
  const stats: ExtractionStats = { beliefs: 0, files: 0, commands: 0, urls: 0, errors: 0, prose: 0 };
  const seenUrl = new Set<string>();

  const assert = (event: Extract<BeliefEvent, { type: "assert" }>, bucket: keyof Omit<ExtractionStats, "beliefs">) => {
    events.push(event);
    stats[bucket]++;
    stats.beliefs++;
  };

  turns.forEach((turn, at) => {
    /* structural: files */
    if (turn.filePath) {
      assert({ type: "assert", subject: "file", attribute: turn.filePath, value: turn.filePath, kind: "fact", source: turn.toolName ?? turn.role, at }, "files");
    }

    /* structural: shell commands */
    const call = turn.text.match(/^(\w+)\(([\s\S]*)\)$/);
    if (turn.role === "assistant" && call && /bash|shell|exec|terminal/i.test(call[1])) {
      const command = call[2];
      assert({ type: "assert", subject: "cmd", attribute: commandHead(command), value: oneLine(command, 180), kind: "fact", source: call[1], at }, "commands");
    }

    /* structural: URLs */
    for (const match of turn.text.matchAll(URL_RE)) {
      const url = match[0].replace(/[.,;:]+$/, "");
      if (seenUrl.has(url)) continue;
      seenUrl.add(url);
      assert({ type: "assert", subject: "url", attribute: url, value: url, kind: "fact", source: turn.role, at }, "urls");
    }

    /* structural: error signatures (one per tool result) */
    if (turn.role === "tool") {
      for (const raw of turn.text.split("\n")) {
        const line = raw.trim();
        if (line.length < 6 || !ERROR_RE.test(line)) continue;
        assert({ type: "assert", subject: "error", attribute: normalize(line).slice(0, 40), value: oneLine(line, 180), kind: "fact", source: turn.toolName ?? "tool", at }, "errors");
        break;
      }
    }

    /* prose: assertion-like sentences from the conversation only */
    if (turn.role !== "user" && turn.role !== "assistant") return;
    let kept = 0;
    for (const sentence of sentences(turn.text)) {
      if (kept >= 4) break;
      if (sentence.length < 24 || sentence.length > 240) continue;
      if (sentence.endsWith("?")) continue;
      if (!ASSERTION_RE.test(sentence)) continue;
      const key = topicKey(sentence);
      assert({ type: "assert", subject: "note", attribute: key, value: sentence, kind: "fact", source: turn.role, at }, "prose");
      kept++;
    }
  });

  return { events, stats };
}

/** Folds the extraction into a belief state (convenience for the projection). */
export function extractedState(turns: TurnLike[]) {
  const { events, stats } = extractBeliefs(turns);
  const state = createBeliefState();
  for (const event of events) applyEvent(state, event);
  return { state, stats };
}
