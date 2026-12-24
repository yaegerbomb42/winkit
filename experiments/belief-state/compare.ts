/**
 * Side-by-side benchmark: the current context stack vs. the belief runtime.
 *
 * Every method sees the same session, the same checkpoint, the same budget and
 * the same task. The transcript methods additionally get rolling summaries and
 * (in the +memory variant) up-to-date memories mirrored from the same belief
 * events, so the comparison isolates the *context model*, not memory hygiene.
 *
 * Probes are the active beliefs at each checkpoint:
 *   - retention     : the current value appears in the prompt;
 *   - stale-only    : a superseded value appears while the current one does not
 *                     (the misleading case);
 *   - disputesShown : a disputed belief shows both the decision and the evidence.
 * These are answerability proxies (substring presence), not LLM judgements.
 */

import { compilePromptContext, estimateTokens, summarizeTurns } from "../../src/lib/contextEngine";
import { memoryFingerprint, memoryKeywords, memoryPaths, type MemoryBucket, type MemoryRecord } from "../../src/lib/memory";
import { activeBeliefs, applyEvent, createBeliefState, effectiveValue, isDisputed, normalizeValue, staleValues, type BeliefEvent, type BeliefState } from "./beliefs";
import { fitText, projectBeliefs, promptContains, type TurnLike } from "./project";
import { buildSession, type Session } from "./simulate";

const BASE = Date.parse("2026-12-13T00:00:00Z");
const iso = (turnIndex: number): string => new Date(BASE + turnIndex * 60_000).toISOString();

export const TASK = "Continue the Winkit daemon work: fix checkpoint rollback, keep the API base and dev port correct, and run the tests before you stop.";

export type MethodId = "sliding-window" | "current-compiler" | "current-compiler+memory" | "belief-runtime";

export const METHOD_IDS: MethodId[] = ["sliding-window", "current-compiler", "current-compiler+memory", "belief-runtime"];

export const METHOD_LABELS: Record<MethodId, string> = {
  "sliding-window": "Sliding window",
  "current-compiler": "4-tier compiler",
  "current-compiler+memory": "4-tier + memory",
  "belief-runtime": "Belief runtime",
};

export type Replay = {
  state: BeliefState;
  turns: TurnLike[];
  memories: MemoryRecord[];
  pinnedRules: string[];
  summaries: string[];
};

function bucketFor(event: Extract<BeliefEvent, { type: "assert" | "resolve" }>): MemoryBucket {
  const kind = event.type === "resolve" ? "decision" : event.kind ?? "decision";
  if (kind === "constraint") return "behavior_rules";
  if (event.subject.startsWith("user.")) return "user_profile";
  if (event.subject.startsWith("bug.")) return "past_fixes";
  return "project_facts";
}

/** Replays the session up to `checkpoint` turns, folding beliefs and mirroring memories. */
export function replay(session: Session, checkpoint: number): Replay {
  const state = createBeliefState();
  const turns: TurnLike[] = [];
  const memories: MemoryRecord[] = [];
  const memoryByKey = new Map<string, MemoryRecord>();
  let memSeq = 0;
  let count = 0;

  for (const step of session.steps) {
    if (count >= checkpoint && step.turn) break;
    if (step.turn) {
      turns.push(step.turn);
      count++;
      continue;
    }
    const event = step.belief;
    if (!event) continue;
    applyEvent(state, event);
    if (event.type !== "assert" && event.type !== "resolve") continue;

    const key = event.subject + "::" + event.attribute;
    const prev = memoryByKey.get(key);
    const now = iso(count);
    const text = `${event.attribute} for ${event.subject}: ${event.value}`;
    if (prev && normalizeValue(prev.text) === normalizeValue(text)) {
      prev.hits++;
      prev.updatedAt = now;
      continue;
    }
    const bucket = bucketFor(event);
    const record: MemoryRecord = {
      id: `mem_${++memSeq}`,
      bucket,
      text,
      fingerprint: memoryFingerprint(text),
      source: "auto:run",
      sessionId: null,
      paths: memoryPaths(text),
      keywords: memoryKeywords(text),
      pinned: bucket === "behavior_rules",
      hits: 0,
      supersededAt: null,
      supersededBy: null,
      createdAt: now,
      updatedAt: now,
    };
    if (prev) {
      prev.supersededAt = now;
      prev.supersededBy = record.id;
    }
    memoryByKey.set(key, record);
    memories.push(record);
  }

  const summaries: string[] = [];
  for (let i = 20; i <= turns.length; i += 20) summaries.push(summarizeTurns(turns.slice(i - 20, i), 500));

  const pinnedRules = activeBeliefs(state)
    .filter((b) => b.active?.kind === "constraint")
    .map((b) => b.active?.value ?? "")
    .filter(Boolean);

  return { state, turns, memories, pinnedRules, summaries: summaries.slice(-8) };
}

export type Probe = { key: string; value: string; stale: string[]; disputed: boolean; decided: string | null; observed: string | null };

export function probesFor(state: BeliefState): Probe[] {
  const seen = new Set<string>();
  const out: Probe[] = [];
  for (const belief of activeBeliefs(state)) {
    const value = effectiveValue(belief) ?? "";
    if (value.length < 4 || seen.has(normalizeValue(value))) continue;
    seen.add(normalizeValue(value));
    out.push({
      key: belief.key,
      value,
      stale: staleValues(belief),
      disputed: isDisputed(belief),
      decided: belief.active?.value ?? null,
      observed: belief.observed?.value ?? null,
    });
  }
  return out;
}

function slidingWindow(turns: TurnLike[], budget: number): { promptText: string; used: number } {
  const kept: string[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = `${turns[i].role}${turns[i].toolName ? ` (${turns[i].toolName})` : ""}: ${turns[i].text}`;
    const remaining = budget - used;
    if (remaining <= 0) break;
    const fit = fitText(text, remaining);
    if (fit.tokens <= 0) break;
    kept.unshift(fit.text);
    used += fit.tokens;
    if (fit.truncated) break;
  }
  return { promptText: kept.join("\n"), used };
}

function promptFor(method: MethodId, data: Replay, budget: number, checkpoint: number): { promptText: string; used: number } {
  switch (method) {
    case "sliding-window":
      return slidingWindow(data.turns, budget);
    case "current-compiler": {
      const compiled = compilePromptContext({
        budget,
        task: TASK,
        pinnedRules: data.pinnedRules,
        turns: data.turns,
        summaries: data.summaries,
        memories: [],
        topK: 8,
        now: BASE + checkpoint * 60_000,
      });
      return { promptText: compiled.promptText, used: compiled.used };
    }
    case "current-compiler+memory": {
      const compiled = compilePromptContext({
        budget,
        task: TASK,
        pinnedRules: data.pinnedRules,
        turns: data.turns,
        summaries: data.summaries,
        memories: data.memories,
        topK: 8,
        now: BASE + checkpoint * 60_000,
      });
      return { promptText: compiled.promptText, used: compiled.used };
    }
    case "belief-runtime": {
      const projected = projectBeliefs(data.state, {
        budget,
        task: TASK,
        pinnedRules: data.pinnedRules,
        turns: data.turns,
        recentWindowShare: 0.3,
      });
      return { promptText: projected.promptText, used: projected.used };
    }
    default:
      throw new Error(`unknown method: ${method as string}`);
  }
}

export type Measurement = {
  method: MethodId;
  checkpoint: number;
  budget: number;
  tokens: number;
  probes: number;
  kept: number;
  retention: number;
  staleOnly: number;
  staleAny: number;
  disputes: number;
  disputesShown: number;
  missing: string[];
  staleLeaked: string[];
  promptText: string;
};

export function measure(method: MethodId, data: Replay, probes: Probe[], budget: number, checkpoint: number): Measurement {
  const { promptText, used } = promptFor(method, data, budget, checkpoint);
  const kept = probes.filter((p) => promptContains(promptText, p.value)).length;
  const staleOnlyProbes = probes.filter((p) => p.stale.some((s) => promptContains(promptText, s)) && !promptContains(promptText, p.value));
  const staleAny = probes.filter((p) => p.stale.some((s) => promptContains(promptText, s))).length;
  const disputed = probes.filter((p) => p.disputed);
  const disputesShown = disputed.filter((p) => p.decided && p.observed && promptContains(promptText, p.decided) && promptContains(promptText, p.observed)).length;
  return {
    method,
    checkpoint,
    budget,
    tokens: used,
    probes: probes.length,
    kept,
    retention: probes.length ? kept / probes.length : 1,
    staleOnly: staleOnlyProbes.length,
    staleAny,
    disputes: disputed.length,
    disputesShown,
    missing: probes.filter((p) => !promptContains(promptText, p.value)).map((p) => p.key),
    staleLeaked: staleOnlyProbes.map((p) => p.stale.find((s) => promptContains(promptText, s)) ?? p.key),
    promptText,
  };
}

export type Row = {
  method: MethodId;
  budget: number;
  retention: number;
  staleOnly: number;
  staleAny: number;
  disputesShown: number;
  disputes: number;
  tokens: number;
};

/** Aggregates each method over every checkpoint for one budget. */
export function runComparison(options: { budgets?: number[]; checkpoints?: number[]; seed?: number } = {}): { rows: Row[]; details: Measurement[]; session: Session } {
  const budgets = options.budgets ?? [1000, 2000, 4000];
  const session = buildSession(options.seed ?? 7);
  const checkpoints = options.checkpoints ?? session.checkpoints;
  const details: Measurement[] = [];
  for (const checkpoint of checkpoints) {
    const data = replay(session, checkpoint);
    const probes = probesFor(data.state);
    for (const budget of budgets) {
      for (const method of METHOD_IDS) details.push(measure(method, data, probes, budget, checkpoint));
    }
  }
  const rows: Row[] = [];
  for (const budget of budgets) {
    for (const method of METHOD_IDS) {
      const list = details.filter((m) => m.budget === budget && m.method === method);
      const mean = (fn: (m: Measurement) => number) => (list.length ? list.reduce((n, m) => n + fn(m), 0) / list.length : 0);
      rows.push({
        method,
        budget,
        retention: mean((m) => m.retention),
        staleOnly: mean((m) => m.staleOnly),
        staleAny: mean((m) => m.staleAny),
        disputesShown: mean((m) => m.disputesShown),
        disputes: mean((m) => m.disputes),
        tokens: mean((m) => m.tokens),
      });
    }
  }
  return { rows, details, session };
}

export { estimateTokens };
