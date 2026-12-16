/**
 * Real-transcript replay for the belief runtime.
 *
 * Reads Winkit run journals (~/.winkit/runs/*.ndjson, written by the daemon)
 * and converts them into the same TurnLike stream the synthetic benchmark
 * uses. Nothing is hand-labelled:
 *
 *   - a "target" is an entity the run actually acted on: a file path, the
 *     head token of a shell command, or a URL;
 *   - a target is "long-lived" at checkpoint T when it was used before T and
 *     used again after T - i.e. the run itself proves it mattered later;
 *   - retention asks whether the compiled prompt at T still contains it.
 *
 * Beliefs for the runtime are extracted mechanically from tool calls (file
 * touched, command run, URL fetched, failing tool result), so the comparison
 * is past-information vs. past-information, with no probe knowledge.
 */

import { compilePromptContext, summarizeTurns } from "../../src/lib/contextEngine";
import { applyEvent, createBeliefState } from "./beliefs";
import { projectBeliefs, promptContains, type TurnLike } from "./project";

const NOW = Date.parse("2026-12-13T00:00:00Z");

export type ToolCall = { at: number; name: string; target: string; kind: "file" | "command" | "url" };

export type ParsedRun = { turns: TurnLike[]; toolCalls: ToolCall[] };

type JournalBlock = { type?: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown };
type JournalEvent = { type?: string; message?: { content?: JournalBlock[] }; subtype?: string };

const firstLine = (text: string, max = 160): string => {
  const line = String(text ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? line.slice(0, max) + "…" : line;
};

const commandHead = (command: string): string => (String(command ?? "").trim().split(/\s+/)[0] ?? "").replace(/^["']|["']$/g, "");

/** Converts a daemon run journal into turns + the tool-call ledger. */
export function parseJournal(ndjson: string, prompt = ""): ParsedRun {
  const turns: TurnLike[] = [];
  const toolCalls: ToolCall[] = [];
  const toolNames = new Map<string, string>();
  let n = 0;
  const push = (role: TurnLike["role"], text: string, extra: Partial<TurnLike> = {}) => {
    if (!text.trim()) return;
    turns.push({ id: "j" + n++, role, text, ...extra });
    return turns[turns.length - 1];
  };

  if (prompt.trim()) push("user", prompt);

  for (const line of ndjson.split("\n")) {
    if (!line.trim()) continue;
    let event: JournalEvent;
    try {
      event = JSON.parse(line) as JournalEvent;
    } catch {
      continue;
    }
    const content = event.message?.content;
    if (!Array.isArray(content)) continue;

    if (event.type === "assistant") {
      for (const block of content) {
        if (block.type === "text" && block.text) push("assistant", block.text);
        else if (block.type === "tool_use" && block.name) {
          const id = String(block.id ?? "");
          toolNames.set(id, block.name);
          const input = block.input ?? {};
          const filePath = typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : "";
          const command = typeof input.command === "string" ? input.command : "";
          const url = typeof input.url === "string" ? input.url : "";
          const target = filePath || command || url;
          if (filePath) toolCalls.push({ at: turns.length, name: block.name, target: filePath, kind: "file" });
          else if (command) toolCalls.push({ at: turns.length, name: block.name, target: commandHead(command), kind: "command" });
          else if (url) toolCalls.push({ at: turns.length, name: block.name, target: url, kind: "url" });
          push("assistant", `${block.name}(${target ? firstLine(target, 220) : JSON.stringify(input).slice(0, 220)})`, {
            toolName: block.name,
            ...(filePath ? { filePath } : {}),
          });
        }
      }
    } else if (event.type === "user") {
      for (const block of content) {
        if (block.type !== "tool_result") continue;
        const raw = typeof block.content === "string" ? block.content : Array.isArray(block.content) ? block.content.map((c) => (typeof c === "string" ? c : (c as { text?: string }).text ?? "")).join("\n") : JSON.stringify(block.content ?? "");
        const name = toolNames.get(String(block.tool_use_id ?? "")) ?? "tool";
        push("tool", raw, { toolName: name });
      }
    }
  }
  return { turns, toolCalls };
}

/** Mechanical belief extraction: every entity the run touched becomes one durable line. */
export function beliefsFromToolCalls(toolCalls: ToolCall[]) {
  const state = createBeliefState();
  for (const call of toolCalls) {
    if (call.kind === "file") applyEvent(state, { type: "assert", subject: "file", attribute: call.target, value: call.target, kind: "fact", source: call.name, at: call.at });
    else if (call.kind === "url") applyEvent(state, { type: "assert", subject: "url", attribute: call.target, value: call.target, kind: "fact", source: call.name, at: call.at });
    else applyEvent(state, { type: "assert", subject: "cmd", attribute: call.target, value: call.target, kind: "fact", source: call.name, at: call.at });
  }
  return state;
}

/** Targets used before the checkpoint and used again after it (durable entities). */
export function longLivedTargets(toolCalls: ToolCall[], checkpointTurn: number): string[] {
  const before = new Set(toolCalls.filter((c) => c.at < checkpointTurn).map((c) => c.target));
  const after = new Set(toolCalls.filter((c) => c.at >= checkpointTurn).map((c) => c.target));
  return [...before].filter((t) => after.has(t));
}

function slidingWindow(turns: TurnLike[], budget: number): string {
  const kept: string[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = `${turns[i].role}${turns[i].toolName ? ` (${turns[i].toolName})` : ""}: ${turns[i].text}`;
    const remaining = budget - used;
    if (remaining <= 0) break;
    const tokens = Math.ceil(text.length / 4);
    if (tokens <= remaining) {
      kept.unshift(text);
      used += tokens;
    } else {
      kept.unshift(text.slice(0, remaining * 4));
      break;
    }
  }
  return kept.join("\n");
}

export type RealRow = { run: string; checkpoint: number; budget: number; method: string; targets: number; kept: number; retention: number; tokens: number };

export function analyzeRun(runId: string, ndjson: string, prompt: string, budgets: number[] = [1000, 2000, 4000]): RealRow[] {
  const { turns, toolCalls } = parseJournal(ndjson, prompt);
  if (turns.length < 10) return [];
  const state = beliefsFromToolCalls(toolCalls);
  const rows: RealRow[] = [];
  for (const pct of [0.25, 0.5, 0.75]) {
    const checkpointTurn = Math.floor(turns.length * pct);
    const prefix = turns.slice(0, checkpointTurn);
    const targets = longLivedTargets(toolCalls, checkpointTurn);
    if (!targets.length) continue;
    const summaries: string[] = [];
    for (let i = 20; i <= prefix.length; i += 20) summaries.push(summarizeTurns(prefix.slice(i - 20, i), 500));
    const frozenState = beliefsFromToolCalls(toolCalls.filter((c) => c.at < checkpointTurn));
    for (const budget of budgets) {
      const prompts: [string, string][] = [
        ["sliding-window", slidingWindow(prefix, budget)],
        [
          "current-compiler",
          compilePromptContext({ budget, task: prompt.slice(0, 400) || "continue the task", turns: prefix, summaries: summaries.slice(-8), memories: [], topK: 8, now: NOW }).promptText,
        ],
        ["belief-runtime", projectBeliefs(frozenState, { budget, task: prompt.slice(0, 400) || "continue the task", turns: prefix, recentWindowShare: 0.3 }).promptText],
      ];
      for (const [method, promptText] of prompts) {
        const kept = targets.filter((t) => promptContains(promptText, t)).length;
        rows.push({ run: runId, checkpoint: checkpointTurn, budget, method, targets: targets.length, kept, retention: kept / targets.length, tokens: Math.ceil(promptText.length / 4) });
      }
    }
  }
  return rows;
}

/** Groups rows by method+budget and averages retention (real runs only). */
export function summarizeReal(rows: RealRow[]): Array<{ method: string; budget: number; retention: number; runs: number }> {
  const out: Array<{ method: string; budget: number; retention: number; runs: number }> = [];
  for (const method of ["sliding-window", "current-compiler", "belief-runtime"]) {
    for (const budget of [...new Set(rows.map((r) => r.budget))].sort((a, b) => a - b)) {
      const list = rows.filter((r) => r.method === method && r.budget === budget);
      if (!list.length) continue;
      out.push({ method, budget, retention: list.reduce((n, r) => n + r.retention, 0) / list.length, runs: list.length });
    }
  }
  return out;
}
