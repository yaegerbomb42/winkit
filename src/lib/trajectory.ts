/**
 * Trajectory ledger: one pure reducer over a run's event stream.
 *
 * The daemon journal is the source of truth for what happened in a run. This
 * reducer turns those frames into the few numbers the harness actually reads
 * (tokens, tools, cost, turns, retries, model switches, verification, outcome)
 * so callers never re-implement usage bookkeeping per event type.
 *
 * Invariants:
 * - idempotent: replaying the same frame never double-counts (message ids,
 *   tool-use ids, retry frames and result seq are all deduped);
 * - order-insensitive for totals: out-of-order frames converge on the same
 *   state as in-order delivery (per-message usage is keyed by seq, results
 *   keep the newest seq, model switches are recomputed in seq order);
 * - defensive: malformed or missing fields are ignored, never throw or leak
 *   NaN into the totals.
 */

export type TrajectoryOutcome = "running" | "completed" | "failed" | "stopped";

export type TrajectoryVerify = {
  status: string;
  command: string | null;
  attempts: number;
  repairs: number;
  checkedAt: string | null;
  message: string | null;
};

export type TrajectoryMessage = { seq: number; model: string | null; inputTokens: number; outputTokens: number };

export type TrajectoryState = {
  /** Assistant messages keyed by provider message id (dedupe + usage). */
  messages: Map<string, TrajectoryMessage>;
  /** Tool-use block ids already counted. */
  toolIds: Set<string>;
  /** Retry frames already counted (seq-qualified). */
  retryKeys: Set<string>;
  tools: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  turns: number;
  retries: number;
  modelSwitches: number;
  verify: TrajectoryVerify | null;
  verifySeq: number;
  outcome: TrajectoryOutcome;
  outcomeSeq: number;
  resultSeq: number;
};

export function emptyTrajectory(): TrajectoryState {
  return {
    messages: new Map(),
    toolIds: new Set(),
    retryKeys: new Set(),
    tools: 0,
    inputTokens: 0,
    outputTokens: 0,
    cost: 0,
    turns: 0,
    retries: 0,
    modelSwitches: 0,
    verify: null,
    verifySeq: -1,
    outcome: "running",
    outcomeSeq: -1,
    resultSeq: -1,
  };
}

export const trajectoryTokens = (s: TrajectoryState): number => s.inputTokens + s.outputTokens;

/** Difference between two ledger states, shaped for the public Stats accumulator. */
export function trajectoryDelta(prev: TrajectoryState, next: TrajectoryState): { tools: number; tokens: number; cost: number; turns: number } {
  return {
    tools: next.tools - prev.tools,
    tokens: trajectoryTokens(next) - trajectoryTokens(prev),
    cost: next.cost - prev.cost,
    turns: next.turns - prev.turns,
  };
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const nonNeg = (v: unknown): number => Math.max(0, num(v));
const seqOf = (ev: Record<string, unknown>): number => {
  const n = Number(ev.seq);
  return Number.isFinite(n) ? n : 0;
};

const OUTCOME_RANK: Record<TrajectoryOutcome, number> = { running: 0, completed: 1, stopped: 2, failed: 3 };

function withOutcome(state: TrajectoryState, seq: number, outcome: TrajectoryOutcome): TrajectoryState {
  if (outcome === "running") return state;
  const newer = seq > state.outcomeSeq;
  const stronger = seq === state.outcomeSeq && OUTCOME_RANK[outcome] > OUTCOME_RANK[state.outcome];
  if (!newer && !stronger) return state;
  return { ...state, outcome, outcomeSeq: seq };
}

/** Switches along the served-model sequence, recomputed in seq order so late frames cannot reorder history. */
function countModelSwitches(messages: Map<string, TrajectoryMessage>): number {
  const ordered = [...messages.entries()]
    .filter(([, m]) => m.model)
    .sort(([ia, a], [ib, b]) => a.seq - b.seq || ia.localeCompare(ib));
  let switches = 0;
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i][1].model !== ordered[i - 1][1].model) switches++;
  }
  return switches;
}

function servedModel(ev: Record<string, unknown>, msg: Record<string, unknown>): string | null {
  const turn = obj(ev.winkit_turn);
  return str(turn?.model) ?? str(msg.model);
}

function reduceAssistant(state: TrajectoryState, ev: Record<string, unknown>): TrajectoryState {
  const msg = obj(ev.message);
  if (!msg) return state;
  const seq = seqOf(ev);
  const msgId = str(msg.id);
  const usage = obj(msg.usage);
  const model = servedModel(ev, msg);

  let next = state;
  if (msgId && usage) {
    const inputTokens = nonNeg(usage.input_tokens) + nonNeg(usage.cache_read_input_tokens) + nonNeg(usage.cache_creation_input_tokens);
    const outputTokens = nonNeg(usage.output_tokens);
    const prev = state.messages.get(msgId);
    const stale = prev && seq < prev.seq;
    const unchanged = prev && seq === prev.seq && prev.inputTokens === inputTokens && prev.outputTokens === outputTokens && prev.model === model;
    if (!stale && !unchanged) {
      const messages = new Map(state.messages);
      messages.set(msgId, { seq, model, inputTokens, outputTokens });
      next = {
        ...next,
        messages,
        inputTokens: next.inputTokens - (prev?.inputTokens ?? 0) + inputTokens,
        outputTokens: next.outputTokens - (prev?.outputTokens ?? 0) + outputTokens,
        modelSwitches: countModelSwitches(messages),
      };
    }
  }

  const content = Array.isArray(msg.content) ? msg.content : [];
  for (let i = 0; i < content.length; i++) {
    const block = obj(content[i]);
    if (!block || block.type !== "tool_use") continue;
    const key = str(block.id) ?? `${msgId ?? "seq" + seq}:tool:${i}`;
    if (next.toolIds.has(key)) continue;
    const toolIds = new Set(next.toolIds);
    toolIds.add(key);
    next = { ...next, toolIds, tools: next.tools + 1 };
  }
  return next;
}

function reduceResult(state: TrajectoryState, ev: Record<string, unknown>): TrajectoryState {
  const seq = seqOf(ev);
  if (seq <= state.resultSeq) return state;
  const subtype = str(ev.subtype) ?? "";
  const failed = ev.is_error === true || /^error/i.test(subtype);
  const cost = Math.max(state.cost, nonNeg(ev.total_cost_usd));
  const turns = Math.max(state.turns, Math.round(nonNeg(ev.num_turns)));
  const withTotals: TrajectoryState = { ...state, cost, turns, resultSeq: seq };
  return withOutcome(withTotals, seq, failed ? "failed" : "completed");
}

function reduceWinkit(state: TrajectoryState, ev: Record<string, unknown>): TrajectoryState {
  const name = str(ev.event);
  const seq = seqOf(ev);
  let next = state;

  if (name === "verify") {
    const verify: TrajectoryVerify = {
      status: str(ev.status) ?? "unknown",
      command: str(ev.command),
      attempts: Math.round(nonNeg(ev.attempts)),
      repairs: Math.round(nonNeg(ev.repairs)),
      checkedAt: str(ev.checkedAt),
      message: str(ev.message),
    };
    if (seq >= next.verifySeq) next = { ...next, verify, verifySeq: seq };
  }

  if (name === "backoff") {
    const key = seq ? `${seq}:backoff` : `backoff:${num(ev.waitMs)}:${str(ev.kind) ?? ""}:${str(ev.error) ?? ""}`;
    if (!next.retryKeys.has(key)) {
      const retryKeys = new Set(next.retryKeys);
      retryKeys.add(key);
      next = { ...next, retryKeys, retries: next.retries + 1 };
    }
  }

  if (name === "stopped" || ev.stopped === true) next = withOutcome(next, seq, "stopped");
  if (name === "run_start_failed") next = withOutcome(next, seq, "failed");
  if (name === "exit") {
    const code = ev.code === null || ev.code === undefined ? null : Number(ev.code);
    if (code !== 0) next = withOutcome(next, seq, "failed");
  }
  return next;
}

/** Folds one daemon frame into the ledger. Returns the same object when nothing changed. */
export function reduceTrajectory(state: TrajectoryState, event: unknown): TrajectoryState {
  const ev = obj(event);
  if (!ev) return state;
  if (ev.type === "assistant") return reduceAssistant(state, ev);
  if (ev.type === "result") return reduceResult(state, ev);
  if (ev.type === "winkit") return reduceWinkit(state, ev);
  return state;
}

/* ───────────── action-log completeness, filter, replay ───────────── */

/** Structural slice of an agent log entry (mirrors agent.ts Entry). */
export type LogEntryLike = {
  id: number; kind: string; tag: string; text: string; detail?: string; err?: boolean; at?: number;
  checkpoint?: { filesChanged: number; insertions: number; deletions: number; postSha: string | null };
  rollback?: { targetSha: string; filesRestored: number; filesDeleted: number };
  turn?: { provider: string | null; model: string; tokens: number };
};

export type TrajectoryAudit = {
  total: number; tools: number; errors: number; checkpoints: number; rollbacks: number;
  modelChoices: number; models: string[]; verdicts: number; escalations: number;
  /** Integrity violations: duplicate ids, non-monotonic ids/timestamps, empty entries. */
  violations: string[];
  /** Honest gaps: things the log cannot prove (e.g. entries without timestamps/model). */
  gaps: string[];
};

/**
 * Completeness audit over the visible action log: sequence integrity
 * (unique, monotonic ids), coverage counts (tools/checkpoints/verdicts/
 * model choices), and named gaps instead of silent absence.
 */
export function auditActionLog(entries: readonly LogEntryLike[]): TrajectoryAudit {
  const violations: string[] = [];
  const seen = new Set<number>();
  let prevId = -Infinity, prevAt = -Infinity, noAt = 0, noModel = 0;
  const models = new Set<string>();
  let tools = 0, errors = 0, checkpoints = 0, rollbacks = 0, modelChoices = 0, verdicts = 0, escalations = 0;
  for (const e of entries) {
    if (seen.has(e.id)) violations.push(`duplicate entry id ${e.id}`);
    seen.add(e.id);
    if (e.id < prevId) violations.push(`entry id ${e.id} out of order after ${prevId}`);
    prevId = Math.max(prevId, e.id);
    if (typeof e.at === "number") {
      if (e.at < prevAt) violations.push(`entry ${e.id} timestamp goes backwards`);
      prevAt = Math.max(prevAt, e.at);
    } else noAt++;
    if (!e.text?.trim() && !e.detail?.trim()) violations.push(`entry ${e.id} is empty`);
    if (["bash", "file", "computer", "browser", "tool"].includes(e.kind)) tools++;
    if (e.err || e.kind === "error") errors++;
    if (e.checkpoint || e.kind === "checkpoint") checkpoints++;
    if (e.rollback || e.kind === "rollback") rollbacks++;
    if (e.turn?.model) { modelChoices++; models.add(e.turn.model); }
    else if (e.kind === "assistant") noModel++;
    if (/watchdog|focus/i.test(e.tag) || /PIVOT|CONTINUE|ESCALATE/.test(e.text)) verdicts++;
    if (/ESCALATE/.test(e.text)) escalations++;
  }
  const gaps: string[] = [];
  if (noAt) gaps.push(`${noAt} entries lack timestamps (older/hydrated session)`);
  if (noModel) gaps.push(`${noModel} assistant entries lack a served-model badge`);
  if (entries.length && !checkpoints) gaps.push("no checkpoint entries recorded");
  return { total: entries.length, tools, errors, checkpoints, rollbacks, modelChoices,
    models: [...models].sort(), verdicts, escalations, violations, gaps };
}

export type TrajectoryFilter = { query?: string; kinds?: string[]; model?: string; file?: string; errorsOnly?: boolean };

/** Search/filter the action log by text, kind, served model, or file path. */
export function filterActionLog<T extends LogEntryLike>(entries: readonly T[], filter: TrajectoryFilter): T[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  return entries.filter((e) => {
    if (filter.kinds?.length && !filter.kinds.includes(e.kind) && !filter.kinds.includes(e.tag)) return false;
    if (filter.errorsOnly && !(e.err || e.kind === "error")) return false;
    if (filter.model && e.turn?.model !== filter.model) return false;
    if (filter.file && !(e.text.includes(filter.file) || (e.detail ?? "").includes(filter.file))) return false;
    if (q && !`${e.kind} ${e.tag} ${e.text} ${e.detail ?? ""} ${e.turn?.model ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/**
 * Replay state machine over log entries: step/seek through a past run.
 * `visible` is everything up to the cursor — the log, diff/checkpoint state
 * and VM chip all render from the same cursor, so they cannot disagree.
 */
export type ReplayState<T> = {
  index: number; total: number; current: T | null; visible: T[];
  progress: number; atStart: boolean; atEnd: boolean;
  next(): ReplayState<T>; prev(): ReplayState<T>; seek(i: number): ReplayState<T>;
};
export function createReplay<T>(entries: readonly T[], startIndex = entries.length - 1): ReplayState<T> {
  const total = entries.length;
  const clamp = (i: number) => Math.max(-1, Math.min(total - 1, Math.floor(i)));
  const at = (index: number): ReplayState<T> => ({
    index, total,
    current: index >= 0 ? entries[index] : null,
    visible: entries.slice(0, index + 1),
    progress: total ? (index + 1) / total : 1,
    atStart: index <= -1, atEnd: index >= total - 1,
    next: () => at(clamp(index + 1)),
    prev: () => at(clamp(index - 1)),
    seek: (i: number) => at(clamp(i)),
  });
  return at(clamp(startIndex));
}

/** Latest entry at or before a timestamp (VM click → log position). */
export function entryIndexAtTime(entries: readonly LogEntryLike[], atMs: number): number {
  let idx = -1;
  entries.forEach((e, i) => { if (typeof e.at === "number" && e.at <= atMs) idx = i; });
  return idx;
}
