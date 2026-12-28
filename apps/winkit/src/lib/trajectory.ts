import { parseSettlement, type Settlement } from "./settlement";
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

/* ───────────── Worker 06: identity, cursors, one pure projection ─────────────
 * Daemon (runId, seq) is event identity; a rendered block is
 * (runId, seq, blockIndex). Live streaming and hydration push frames through
 * the same TrajectoryProjector, so the two renderings cannot diverge.
 * Dedupe happens in the projector/gate BEFORE any UI, memory, taste or
 * accounting side effect in callers.
 */

export type EventIdentity = { runId: string; seq: number; blockIndex: number };
export const identityKey = (i: EventIdentity): string => `${i.runId}\u0000${i.seq}\u0000${i.blockIndex}`;

/**
 * Per-run sequence gate with two independent cursors:
 * - contiguous: highest seq such that every seq <= it (after the base) arrived;
 * - acked: highest contiguous seq durably persisted (positive ack only).
 * Receiving 1,3,2 reports a gap at 3 and never advances contiguous past 1
 * until 2 arrives; reconnects replay from `contiguous`, not the max seen.
 */
export class SeqGate {
  private seen = new Set<number>();
  private ackedSet = new Set<number>();
  private gapKeys = new Set<string>();
  contiguous: number;
  acked: number;
  constructor(base = 0) {
    this.contiguous = base;
    this.acked = base;
  }
  accept(seq: number): { duplicate: boolean; gap: boolean; contiguous: number } {
    if (!Number.isFinite(seq) || this.seen.has(seq) || seq <= this.contiguous) {
      return { duplicate: true, gap: false, contiguous: this.contiguous };
    }
    this.seen.add(seq);
    const gap = seq > this.contiguous + 1;
    while (this.seen.has(this.contiguous + 1)) this.contiguous++;
    return { duplicate: false, gap, contiguous: this.contiguous };
  }
  /**
   * Synthetic journal-gap notice (dropped append / replay hole): anchored
   * at the cursor seq, so accept() would misread it as a duplicate and the
   * hole would stay silent. Accept it once per key without marking the
   * seq seen or advancing contiguous — the reused/missing seq must still
   * be accepted (or re-replayed) when it arrives.
   */
  acceptGap(key: string): { duplicate: boolean; gap: boolean; contiguous: number } {
    if (this.gapKeys.has(key)) return { duplicate: true, gap: true, contiguous: this.contiguous };
    this.gapKeys.add(key);
    return { duplicate: false, gap: true, contiguous: this.contiguous };
  }
  /** Records durable persistence of seqs; acked only advances contiguously. */
  markAcked(seqs: Iterable<number>): number {
    for (const s of seqs) if (Number.isFinite(s)) this.ackedSet.add(s);
    while (this.ackedSet.has(this.acked + 1)) this.acked++;
    return this.acked;
  }
  get maxSeen(): number {
    let m = this.contiguous;
    for (const s of this.seen) m = Math.max(m, s);
    return m;
  }
  /** Seqs received but not yet contiguous (the gap a replay must fill). */
  get pendingGap(): number[] {
    return [...this.seen].filter((s) => s > this.contiguous).sort((a, b) => a - b);
  }
}

export type ProjectedEntry = {
  identity: EventIdentity;
  kind: string;
  tag: string;
  text: string;
  detail?: string;
  err?: boolean;
  /** Daemon t (epoch ms) or recorded createdAt; absent when never recorded. */
  at?: number;
  checkpoint?: { turnId: string; preSha: string | null; postSha: string | null; filesChanged: number; insertions: number; deletions: number };
  rollback?: { targetSha: string; backupSha: string | null; headSha: string; filesRestored: number; filesDeleted: number };
  turn?: { provider: string | null; model: string; tokens: number; inputTokens?: number; outputTokens?: number };
  toolUseId?: string;
  /** Agent-reported checklist snapshot (TodoWrite / update_plan), when parsed. */
  plan?: { content: string; status: "pending" | "in_progress" | "completed"; activeForm?: string }[];
  /** Parsed file change for edit tools, when the payload carried one. */
  fileEdit?: { path: string; tool: string; added: number | null; removed: number | null };
  /** Tool wall latency once resolved (tool_use t → tool_result t), when both recorded. */
  toolLatencyMs?: number;
  /** Closing receipt of a quoted run. */
  settlement?: Settlement;
  /** Said by the person while the run was going. */
  aside?: boolean;
};

/** Frames hold what the agent did; what the person asked is on the run. History needs both, in order. */
export function withPrompts(runs: readonly { id: string; prompt?: string; startedAt?: string | null }[], entries: readonly ProjectedEntry[]): ProjectedEntry[] {
  const known = new Set(runs.map((r) => r.id));
  return [...runs.flatMap((r) => {
    const at = Date.parse(r.startedAt ?? "");
    const ask: ProjectedEntry[] = r.prompt ? [{ identity: { runId: r.id, seq: 0, blockIndex: 0 }, kind: "user", tag: "you", text: r.prompt, ...(Number.isFinite(at) ? { at } : {}) }] : [];
    return [...ask, ...entries.filter((e) => e.identity.runId === r.id)];
  }), ...entries.filter((e) => !known.has(e.identity.runId))];
}

export type ToolClassification = { kind: string; tag: string; text: string; ids?: string[]; files?: string[]; plan?: ProjectedEntry["plan"]; fileEdit?: ProjectedEntry["fileEdit"] };
export type ProjectionEffect =
  | { type: "tool-resolved"; entry: ProjectedEntry; tool: string; argsText: string; outcome: "ok" | "error" }
  | { type: "checkpoint"; entry: ProjectedEntry }
  | { type: "terminal"; runId: string; outcome: TrajectoryOutcome }
  | { type: "computer"; entry: ProjectedEntry };

const oneLineP = (s: string, n = 300): string => {
  const l = s.split("\n").map((x) => x.trim()).find(Boolean) ?? "";
  return l.length > n ? l.slice(0, n) + "…" : l;
};
const shortSha = (v: unknown): string => (typeof v === "string" ? v.slice(0, 8) : "");

/** Daemon timestamp: numeric t (epoch ms) wins, then recorded createdAt. Never invented. */
export function eventTimeMs(ev: Record<string, unknown>, createdAt?: string | null): number | undefined {
  const t = Number(ev.t);
  if (Number.isFinite(t) && t > 0) return t;
  if (createdAt) {
    const parsed = Date.parse(createdAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function turnBadgeOf(ev: Record<string, unknown>): ProjectedEntry["turn"] | undefined {
  const t = obj(ev.winkit_turn);
  if (!t || typeof t.model !== "string" || !t.model) return undefined;
  const tokens = Number(t.tokens);
  return {
    provider: typeof t.provider === "string" && t.provider ? t.provider : null,
    model: t.model,
    tokens: Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0,
    ...(Number(t.inputTokens) > 0 ? { inputTokens: Math.round(Number(t.inputTokens)) } : {}),
    ...(Number(t.outputTokens) > 0 ? { outputTokens: Math.round(Number(t.outputTokens)) } : {}),
  };
}

const COMPUTER_EVENTS = new Set([
  "computer:observed", "computer:proposed", "computer:authorized", "computer:dispatched",
  "computer:verified", "computer:recovery", "computer:blocked", "hitl:acquired", "hitl:resumed",
]);

/**
 * Incremental pure projection. Push daemon frames (live or persisted, any
 * order, duplicates allowed); `entries` is the rendered log. Batch
 * projectEvents() is exactly repeated push(), which is the convergence proof.
 */
export class TrajectoryProjector {
  entries: ProjectedEntry[] = [];
  private seenEvents = new Set<string>();
  private pendingTools = new Map<string, ProjectedEntry>();
  private ledgers = new Map<string, TrajectoryState>();
  private classifyTool: (name: string, input: Record<string, unknown>) => ToolClassification;

  constructor(opts: { classifyTool?: (name: string, input: Record<string, unknown>) => ToolClassification } = {}) {
    this.classifyTool = opts.classifyTool ?? ((name) => ({ kind: "tool", tag: name || "tool", text: name || "tool" }));
  }

  ledger(runId: string): TrajectoryState {
    return this.ledgers.get(runId) ?? emptyTrajectory();
  }
  /** Deduped usage across runs (reduceTrajectory per run; terminal usage never re-added). */
  usage(): { inputTokens: number; outputTokens: number; cost: number; turns: number; tools: number } {
    const out = { inputTokens: 0, outputTokens: 0, cost: 0, turns: 0, tools: 0 };
    for (const s of this.ledgers.values()) {
      out.inputTokens += s.inputTokens; out.outputTokens += s.outputTokens;
      out.cost += s.cost; out.turns += s.turns; out.tools += s.tools;
    }
    return out;
  }
  /** Sum of resolved tool wall latencies; separate from elapsed wall time. */
  toolLatencyMs(): number {
    return this.entries.reduce((n, e) => n + (e.toolLatencyMs ?? 0), 0);
  }

  push(runId: string, raw: unknown, opts: { createdAt?: string | null; seq?: number } = {}): { duplicate: boolean; added: ProjectedEntry[]; effects: ProjectionEffect[] } {
    const ev = obj(raw);
    if (!ev) return { duplicate: false, added: [], effects: [] };
    const seq = typeof ev.seq === "number" && Number.isFinite(ev.seq) ? ev.seq : typeof opts.seq === "number" ? opts.seq : 0;
    const eventKey = `${runId}\u0000${seq}`;
    // seq 0 = unsequenced legacy frame: cannot dedupe by identity, always project.
    if (seq !== 0) {
      if (this.seenEvents.has(eventKey)) return { duplicate: true, added: [], effects: [] };
      this.seenEvents.add(eventKey);
    }
    const prevLedger = this.ledger(runId);
    const nextLedger = reduceTrajectory(prevLedger, ev);
    if (nextLedger !== prevLedger) this.ledgers.set(runId, nextLedger);

    const at = eventTimeMs(ev, opts.createdAt);
    const added: ProjectedEntry[] = [];
    const effects: ProjectionEffect[] = [];
    const add = (blockIndex: number, e: Omit<ProjectedEntry, "identity" | "at"> & { at?: number }): ProjectedEntry => {
      const entry: ProjectedEntry = { ...e, identity: { runId, seq, blockIndex }, ...(at !== undefined ? { at } : {}) };
      this.entries.push(entry);
      added.push(entry);
      return entry;
    };

    if (ev.type === "assistant") {
      const msg = obj(ev.message) ?? {};
      const badge = turnBadgeOf(ev);
      let badgePending = !!badge;
      const turn = () => { if (!badgePending) return undefined; badgePending = false; return badge; };
      const content = Array.isArray(msg.content) ? msg.content : [];
      content.forEach((rawBlock, i) => {
        const b = obj(rawBlock);
        if (!b) return;
        if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
          add(i, { kind: "assistant", tag: "assistant", text: b.text.trim(), turn: turn() });
        } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
          add(i, { kind: "thinking", tag: "thinking", text: b.thinking.trim(), turn: turn() });
        } else if (b.type === "tool_use") {
          const name = typeof b.name === "string" ? b.name : "";
          const c = this.classifyTool(name, obj(b.input) ?? {});
          const entry = add(i, {
            kind: c.kind === "tool" ? "tool" : c.kind, tag: c.tag, text: c.text, turn: turn(),
            ...(c.plan?.length ? { plan: c.plan } : {}),
            ...(c.fileEdit ? { fileEdit: c.fileEdit } : {}),
            ...(typeof b.id === "string" ? { toolUseId: b.id } : {}),
          });
          if (typeof b.id === "string") this.pendingTools.set(`${runId}\u0000${b.id}`, entry);
        }
      });
    } else if (ev.type === "user") {
      const content = obj(ev.message)?.content;
      if (Array.isArray(content)) {
        content.forEach((rawBlock) => {
          const b = obj(rawBlock);
          if (!b || b.type !== "tool_result" || typeof b.tool_use_id !== "string") return;
          const key = `${runId}\u0000${b.tool_use_id}`;
          const entry = this.pendingTools.get(key);
          if (!entry) return; // scoped by run: another run's result never resolves this tool
          this.pendingTools.delete(key);
          let text = "";
          let img = false;
          if (typeof b.content === "string") text = b.content;
          else if (Array.isArray(b.content)) for (const c of b.content) {
            const cb = obj(c);
            if (cb?.type === "text") text += String(cb.text ?? "") + "\n";
            if (cb?.type === "image") img = true;
          }
          entry.detail = entry.kind === "computer" && !b.is_error ? undefined : text.trim() ? oneLineP(text, 160) : img ? "image" : undefined;
          entry.err = !!b.is_error;
          if (at !== undefined && entry.at !== undefined && at >= entry.at) entry.toolLatencyMs = at - entry.at;
          effects.push({ type: "tool-resolved", entry, tool: entry.tag, argsText: entry.text, outcome: b.is_error ? "error" : "ok" });
        });
      }
    } else if (ev.type === "result") {
      if (ev.is_error) add(0, { kind: "error", tag: "error", text: oneLineP(String(ev.result ?? ev.subtype ?? "failed")), err: true });
      effects.push({ type: "terminal", runId, outcome: nextLedger.outcome });
    } else if (ev.type === "winkit") {
      const name = typeof ev.event === "string" ? ev.event : "";
      const settlement = name === "market:settled" ? parseSettlement(ev.settlement) : null;
      if (settlement) add(0, { kind: "status", tag: "receipt", text: settlement.outcomeLabel, settlement });
      else if (name === "message:queued" && ev.text) add(0, { kind: "user", tag: "you", text: String(ev.text), aside: true });
      else if (COMPUTER_EVENTS.has(name) || name.startsWith("computer:")) {
        const verified = name === "computer:verified";
        const blocked = name === "computer:blocked";
        const entry = add(0, {
          kind: "computer", tag: name,
          text: oneLineP(String(ev.text ?? ev.summary ?? name)),
          ...(blocked ? { err: true } : {}),
          ...(verified && typeof ev.evidence === "string" ? { detail: oneLineP(ev.evidence, 160) } : {}),
        });
        effects.push({ type: "computer", entry });
      } else if (name === "checkpoint") {
        const checkpoint = {
          turnId: String(ev.turnId ?? ""),
          preSha: typeof ev.preSha === "string" ? ev.preSha : null,
          postSha: typeof ev.postSha === "string" ? ev.postSha : null,
          filesChanged: Number(ev.filesChanged ?? 0),
          insertions: Number(ev.insertions ?? 0),
          deletions: Number(ev.deletions ?? 0),
        };
        if (checkpoint.filesChanged > 0) {
          const entry = add(0, { kind: "checkpoint", tag: "checkpoint", text: "Turn checkpoint", checkpoint });
          effects.push({ type: "checkpoint", entry });
        }
      } else if (name === "rollback") {
        const rollback = {
          targetSha: String(ev.targetSha ?? ""),
          backupSha: typeof ev.backupSha === "string" ? ev.backupSha : null,
          headSha: String(ev.headSha ?? ""),
          filesRestored: Number(ev.filesRestored ?? 0),
          filesDeleted: Number(ev.filesDeleted ?? 0),
        };
        add(0, { kind: "rollback", tag: "restore", text: `Restored workspace to ${shortSha(rollback.targetSha)} · ${rollback.filesRestored} restored, ${rollback.filesDeleted} removed`, rollback });
      } else if (name === "stderr" && ev.text) {
        add(0, { kind: "error", tag: "error", text: oneLineP(String(ev.text)), err: true });
      } else if (name === "checkpoint-error" && ev.message) {
        add(0, { kind: "error", tag: "checkpoint", text: oneLineP(String(ev.message)), err: true });
      } else if (name === "focus:verdict" && ev.verdict !== "CONTINUE") {
        add(0, { kind: "status", tag: "focus", text: `Focus ${String(ev.verdict)}: ${Array.isArray(ev.reasons) ? ev.reasons.join(", ") : "supervisor interrupt"}` });
      } else if (name === "loop_nudge") {
        add(0, { kind: "status", tag: "loop guard", text: oneLineP(String(ev.text ?? "Stuck loop detected — course-correction nudge sent to the agent.")) });
      } else if (name === "verify") {
        add(0, { kind: "status", tag: "verify", text: `Verify ${String(ev.status ?? "unknown")}${ev.command ? `: ${oneLineP(String(ev.command), 120)}` : ""}`, ...(ev.status === "failed" ? { err: true } : {}) });
      } else if (name === "approval" || name === "approval:requested" || name === "approval:pending" || name === "approval:flagged" || name === "approval:resolved") {
        const approvalId = String(ev.approvalId ?? ev.id ?? "");
        add(0, { kind: "status", tag: "approval", text: oneLineP(String(ev.text ?? `${name} ${String(ev.tool ?? "")} ${String(ev.decision ?? ev.status ?? "")}`.trim())), ...(approvalId ? { approval: { approvalId, tool: String(ev.tool ?? ""), status: String(ev.decision ?? ev.status ?? (name.endsWith("resolved") ? "resolved" : "pending")) } } : {}) });
      } else if (name === "exit") {
        const code = ev.code === null || ev.code === undefined ? null : Number(ev.code);
        if (code !== 0) {
          add(0, code === null || Number.isNaN(code) || code < 0
            ? { kind: "error", tag: "exit", text: "agent process was terminated before it finished", err: true }
            : { kind: "error", tag: "exit", text: `agent exited with code ${code}`, err: true });
        }
        effects.push({ type: "terminal", runId, outcome: nextLedger.outcome });
      } else if (name === "run_start_failed") {
        add(0, { kind: "error", tag: "error", text: oneLineP(String(ev.text ?? "could not start the agent")), err: true });
        effects.push({ type: "terminal", runId, outcome: "failed" });
      } else if (name === "output" && typeof ev.text === "string" && ev.text.trim()) {
        add(0, { kind: "status", tag: "output", text: oneLineP(ev.text) });
      } else if (name === "fork") {
        add(0, { kind: "status", tag: "fork", text: oneLineP(String(ev.text ?? "Forked session")) });
      }
    }
    return { duplicate: false, added, effects };
  }
}

export type StoredFrameLike = { runId: string; seq: number; payload: unknown; createdAt?: string | null };

/** Batch projection of persisted frames: runs in given order, seq ascending, deduped. */
export function projectEvents(
  runs: readonly { id: string }[],
  events: readonly StoredFrameLike[],
  opts: { classifyTool?: (name: string, input: Record<string, unknown>) => ToolClassification } = {},
): TrajectoryProjector {
  const order = new Map(runs.map((r, i) => [r.id, i]));
  const sorted = [...events].sort(
    (a, b) => (order.get(a.runId) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.runId) ?? Number.MAX_SAFE_INTEGER) || a.seq - b.seq,
  );
  const projector = new TrajectoryProjector(opts);
  for (const e of sorted) projector.push(e.runId, e.payload, { createdAt: e.createdAt ?? null, seq: e.seq });
  return projector;
}

/**
 * Reconciles a run whose terminal frame may be missing (browser closed, crash):
 * daemon status is authoritative when known; a stored terminal status stands;
 * unknown stays unknown — never upgraded to completed.
 */
export function reconcileTerminal(
  stored: string | null | undefined,
  daemon: string | null | undefined,
): { status: string; source: "daemon" | "stored" | "unknown"; missingTerminalFrame: boolean } {
  const terminal = new Set(["completed", "error", "stopped"]);
  if (daemon && (terminal.has(daemon) || daemon === "running" || daemon === "paused")) {
    return { status: daemon, source: "daemon", missingTerminalFrame: terminal.has(daemon) && stored !== daemon };
  }
  if (stored && terminal.has(stored)) return { status: stored, source: "stored", missingTerminalFrame: false };
  if (stored === "running" || stored === "paused") return { status: stored, source: "stored", missingTerminalFrame: false };
  return { status: "error", source: "unknown", missingTerminalFrame: false };
}
