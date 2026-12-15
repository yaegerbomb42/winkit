/**
 * Session timeline export: pure serializers over the agent activity entries
 * (src/lib/agent.ts Entry shape, kept structural so this stays import-free and
 * unit-testable). The ActivityLog header wires these to download buttons.
 */

export type TimelineEntry = {
  id: number;
  kind: string;
  tag: string;
  text: string;
  detail?: string;
  err?: boolean;
  /** Epoch ms when the entry was added; absent for entries hydrated from older sessions. */
  at?: number;
  checkpoint?: { preSha: string | null; postSha: string | null; filesChanged: number; insertions: number; deletions: number };
  rollback?: { targetSha: string; backupSha: string | null; filesRestored: number; filesDeleted: number };
  /** Served-model badge (provider/model/tokens) — exported, never dropped. */
  turn?: { provider: string | null; model: string; tokens: number; inputTokens?: number; outputTokens?: number };
};

export type TimelineStats = { tools: number; tokens: number; cost: number; turns: number; elapsedMs: number };

export type Timeline = {
  app: "winkit";
  version: 1;
  exportedAt: string;
  startedAt: string | null;
  entryCount: number;
  countsByKind: Record<string, number>;
  stats: TimelineStats | null;
  entries: Array<{
    seq: number;
    at: string | null;
    /** Ms since the first timestamped entry; null when either end lacks a timestamp. */
    offsetMs: number | null;
    kind: string;
    tag: string;
    text: string;
    detail?: string;
    err?: boolean;
    checkpoint?: TimelineEntry["checkpoint"];
    rollback?: TimelineEntry["rollback"];
    turn?: TimelineEntry["turn"];
  }>;
};

export function buildTimeline(entries: TimelineEntry[], opts: { exportedAt: number; stats?: TimelineStats }): Timeline {
  const firstAt = entries.find((e) => typeof e.at === "number")?.at ?? null;
  const countsByKind: Record<string, number> = {};
  for (const e of entries) countsByKind[e.kind] = (countsByKind[e.kind] ?? 0) + 1;
  return {
    app: "winkit",
    version: 1,
    exportedAt: new Date(opts.exportedAt).toISOString(),
    startedAt: firstAt === null ? null : new Date(firstAt).toISOString(),
    entryCount: entries.length,
    countsByKind,
    stats: opts.stats ?? null,
    entries: entries.map((e, i) => ({
      seq: i + 1,
      at: typeof e.at === "number" ? new Date(e.at).toISOString() : null,
      offsetMs: typeof e.at === "number" && firstAt !== null ? e.at - firstAt : null,
      kind: e.kind,
      tag: e.tag,
      text: e.text,
      ...(e.detail ? { detail: e.detail } : {}),
      ...(e.err ? { err: true } : {}),
      ...(e.checkpoint ? { checkpoint: e.checkpoint } : {}),
      ...(e.rollback ? { rollback: e.rollback } : {}),
      ...(e.turn ? { turn: e.turn } : {}),
    })),
  };
}

export const timelineJson = (entries: TimelineEntry[], opts: { exportedAt: number; stats?: TimelineStats }): string =>
  JSON.stringify(buildTimeline(entries, opts), null, 2) + "\n";

const clock = (iso: string | null) => (iso ? iso.slice(11, 19) : "--:--:--");
const offset = (ms: number | null) => {
  if (ms === null) return "";
  const s = Math.floor(ms / 1000);
  return ` (+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")})`;
};

export function timelineMarkdown(entries: TimelineEntry[], opts: { exportedAt: number; stats?: TimelineStats }): string {
  const t = buildTimeline(entries, opts);
  const lines: string[] = [
    "# Winkit session timeline",
    "",
    `- Exported: ${t.exportedAt}`,
    ...(t.startedAt ? [`- Started: ${t.startedAt}`] : []),
    `- Entries: ${t.entryCount}` +
      (Object.keys(t.countsByKind).length
        ? ` (${Object.entries(t.countsByKind).map(([k, n]) => `${k} ${n}`).join(", ")})`
        : ""),
    ...(t.stats
      ? [`- Tools: ${t.stats.tools} · Tokens: ${t.stats.tokens} · Turns: ${t.stats.turns}` + (t.stats.cost > 0 ? ` · Cost: $${t.stats.cost.toFixed(2)}` : "")]
      : []),
    "",
  ];
  for (const e of t.entries) {
    lines.push(`## ${clock(e.at)}${offset(e.offsetMs)} · ${e.tag}${e.err ? " · error" : ""}`, "");
    if (e.text.trim()) lines.push(e.text.trim(), "");
    if (e.detail) lines.push(`> ↳ ${e.detail}`, "");
    if (e.checkpoint) {
      const c = e.checkpoint;
      lines.push(
        `> Checkpoint: ${c.filesChanged} file${c.filesChanged === 1 ? "" : "s"} changed (+${c.insertions} −${c.deletions})` +
          (c.postSha ? ` · ${c.postSha.slice(0, 8)}` : ""),
        "",
      );
    }
    if (e.turn) lines.push(`> Model: ${[e.turn.provider, e.turn.model].filter(Boolean).join("/")} · ${e.turn.tokens} tok`, "");
    if (e.rollback) {
      const r = e.rollback;
      lines.push(`> Rollback to ${r.targetSha.slice(0, 8)}: ${r.filesRestored} restored, ${r.filesDeleted} removed`, "");
    }
  }
  return lines.join("\n");
}

export function timelineFilename(exportedAt: number, ext: "json" | "md"): string {
  const d = new Date(exportedAt);
  const p = (n: number) => String(n).padStart(2, "0");
  return `winkit-session-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

/* ───────────────────────── CHRONOS: event-sourced session timeline ─────────────────────────
 *
 * Frames are normalized from the data Winkit actually records: persisted daemon
 * frames (run_events.raw_payload — assistant content blocks, tool_use/tool_result,
 * result, and winkit checkpoint/exit/rollback events), run rows (prompt, status,
 * timestamps, stats), and checkpoint turns (shadow-git pre/post shas). Fields that
 * were never recorded stay null — nothing is fabricated. Latency is derived only
 * from recorded timestamps: tool frames use tool_use→tool_result wall time, other
 * frames use the gap since the previous timestamped frame.
 */

export type TimelineRunLike = {
  id: string;
  prompt?: string;
  status?: string;
  startedAt?: string | null;
  endedAt?: string | null;
  stats?: unknown;
  configSnapshot?: unknown;
};

export type TimelineEventLike = {
  runId: string;
  seq: number;
  kind?: string;
  /** Raw daemon frame as persisted in run_events.raw_payload. */
  payload?: unknown;
  createdAt?: string | null;
};

export type TimelineFrameKind =
  | "user" | "assistant" | "thinking" | "tool" | "checkpoint" | "rollback" | "result" | "error" | "status";

export type TimelineFrame = {
  /** 0-based position in the session timeline (the scrubber's step index). */
  stepIndex: number;
  runId: string;
  /** Persisted event seq within the run; null for synthesized run-prompt frames. */
  seq: number | null;
  /** ISO timestamp when recorded; null for older sessions without event times. */
  at: string | null;
  kind: TimelineFrameKind;
  /** Tool name for tool frames, event name for winkit frames, else the kind. */
  action: string;
  text: string;
  detail: string | null;
  provider: string | null;
  model: string | null;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Shadow-git snapshot this frame is anchored to (checkpoint frames only). */
  checkpointRef: string | null;
  preSha: string | null;
  postSha: string | null;
  filesTouched: string[];
  filesChanged: number | null;
  insertions: number | null;
  deletions: number | null;
  status: "ok" | "error" | "pending";
  exitCode: number | null;
  costUsd: number | null;
};

export type TimelineCumulative = {
  steps: number;
  tools: number;
  errors: number;
  checkpoints: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Sum of recorded/derived frame latencies; null when no frame has timing. */
  latencyMs: number | null;
  costUsd: number;
  filesTouched: string[];
  startedAt: string | null;
  endedAt: string | null;
};

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const numOrNull = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const clip = (s: string, max = 500): string => (s.length > max ? s.slice(0, max - 1) + "…" : s);
const SHA_OK = /^[0-9a-f]{7,64}$/i;
const sha = (v: unknown): string | null => (typeof v === "string" && SHA_OK.test(v) ? v : null);
const epoch = (iso: string | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** File paths a tool call declares in its input (the only per-step file record kept). */
export function toolFilesTouched(name: string, input: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ["file_path", "notebook_path", "path"]) {
    const v = input[key];
    if (typeof v === "string" && v && /^(Read|Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) out.push(v.replace(/^\/workspace\//, ""));
  }
  const edits = input.edits;
  if (Array.isArray(edits)) for (const e of edits) {
    const p = rec(e).file_path;
    if (typeof p === "string" && p) out.push(p.replace(/^\/workspace\//, ""));
  }
  return [...new Set(out)];
}

function toolText(name: string, input: Record<string, unknown>): string {
  if (name === "Bash") return clip(String(input.command ?? ""), 300);
  const files = toolFilesTouched(name, input);
  if (files.length) return files.join(", ");
  const hint = str(input.pattern) ?? str(input.query) ?? str(input.url) ?? str(input.task) ?? str(input.description);
  return hint ? clip(hint, 300) : name;
}

/**
 * Normalizes persisted runs + daemon frames into ordered timeline steps.
 * Runs keep their recorded order; events sort by (run order, seq).
 */
export function buildFrames(runs: readonly TimelineRunLike[], events: readonly TimelineEventLike[]): TimelineFrame[] {
  const runOrder = new Map(runs.map((r, i) => [r.id, i]));
  const ordered = [...events].sort(
    (a, b) => (runOrder.get(a.runId) ?? 0) - (runOrder.get(b.runId) ?? 0) || a.seq - b.seq,
  );
  const frames: TimelineFrame[] = [];
  const pendingTools = new Map<string, TimelineFrame>();
  /** Assistant message id → the single frame that holds that message's usage. */
  const chargedMessages = new Map<string, TimelineFrame>();
  const blank = (runId: string, seq: number | null, at: string | null): TimelineFrame => ({
    stepIndex: -1, runId, seq, at, kind: "status", action: "status", text: "", detail: null,
    provider: null, model: null, latencyMs: null, inputTokens: null, outputTokens: null,
    checkpointRef: null, preSha: null, postSha: null, filesTouched: [], filesChanged: null,
    insertions: null, deletions: null, status: "ok", exitCode: null, costUsd: null,
  });

  // One user frame per run prompt, ahead of that run's events.
  const promptFrames = new Map<string, TimelineFrame>();
  for (const run of runs) {
    if (!run.prompt?.trim()) continue;
    const f = blank(run.id, null, run.startedAt ?? null);
    f.kind = "user"; f.action = "prompt"; f.text = clip(run.prompt.trim(), 2000);
    promptFrames.set(run.id, f);
  }
  const emittedPrompt = new Set<string>();
  const pushPrompt = (runId: string) => {
    const f = promptFrames.get(runId);
    if (f && !emittedPrompt.has(runId)) { emittedPrompt.add(runId); frames.push(f); }
  };

  for (const ev of ordered) {
    pushPrompt(ev.runId);
    const p = rec(ev.payload);
    const at = ev.createdAt ?? null;
    if (p.type === "assistant") {
      const msg = rec(p.message);
      const turn = rec(p.winkit_turn);
      const usage = rec(msg.usage);
      const provider = str(turn.provider);
      const model = str(turn.model) ?? str(msg.model);
      const inputTokens =
        numOrNull(turn.inputTokens) ??
        (usage.input_tokens !== undefined
          ? (numOrNull(usage.input_tokens) ?? 0) + (numOrNull(usage.cache_read_input_tokens) ?? 0) + (numOrNull(usage.cache_creation_input_tokens) ?? 0)
          : null);
      const outputTokens = numOrNull(turn.outputTokens) ?? numOrNull(usage.output_tokens);
      let tokensPending = inputTokens !== null || outputTokens !== null;
      const msgId = str(msg.id);
      const alreadyCharged = msgId ? chargedMessages.get(msgId) : undefined;
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const raw of blocks) {
        const b = rec(raw);
        const f = blank(ev.runId, ev.seq, at);
        f.provider = provider; f.model = model;
        if (tokensPending) {
          // Replays of the same message replace its usage; they do not add a second charge.
          if (alreadyCharged) {
            alreadyCharged.inputTokens = inputTokens;
            alreadyCharged.outputTokens = outputTokens;
          } else {
            f.inputTokens = inputTokens;
            f.outputTokens = outputTokens;
            if (msgId) chargedMessages.set(msgId, f);
          }
          tokensPending = false;
        }
        if (b.type === "text" && str(b.text)) {
          f.kind = "assistant"; f.action = "assistant"; f.text = clip(String(b.text).trim(), 2000);
        } else if (b.type === "thinking" && str(b.thinking)) {
          f.kind = "thinking"; f.action = "thinking"; f.text = clip(String(b.thinking).trim(), 2000);
        } else if (b.type === "tool_use") {
          const name = str(b.name) ?? "tool";
          const input = rec(b.input);
          f.kind = "tool"; f.action = name; f.text = toolText(name, input);
          f.filesTouched = toolFilesTouched(name, input);
          f.status = "pending";
          if (str(b.id)) pendingTools.set(String(b.id), f);
        } else continue;
        frames.push(f);
      }
    } else if (p.type === "user") {
      const content = rec(p.message).content;
      if (!Array.isArray(content)) continue;
      for (const raw of content) {
        const b = rec(raw);
        if (b.type !== "tool_result") continue;
        const tool = str(b.tool_use_id) ? pendingTools.get(String(b.tool_use_id)) : undefined;
        if (!tool) continue;
        pendingTools.delete(String(b.tool_use_id));
        tool.status = b.is_error ? "error" : "ok";
        let text = "";
        if (typeof b.content === "string") text = b.content;
        else if (Array.isArray(b.content)) for (const c of b.content) if (rec(c).type === "text") text += String(rec(c).text ?? "") + "\n";
        if (text.trim()) tool.detail = clip(text.trim().replace(/\s+/g, " "), 500);
        const t0 = epoch(tool.at), t1 = epoch(at);
        if (t0 !== null && t1 !== null && t1 >= t0) tool.latencyMs = t1 - t0;
      }
    } else if (p.type === "result") {
      const f = blank(ev.runId, ev.seq, at);
      const isError = !!p.is_error;
      f.kind = isError ? "error" : "result"; f.action = "result";
      f.status = isError ? "error" : "ok";
      f.text = clip(String(p.result ?? p.subtype ?? (isError ? "failed" : "completed")), 500);
      f.costUsd = numOrNull(p.total_cost_usd);
      f.latencyMs = numOrNull(p.duration_ms);
      const usage = rec(p.usage);
      const hasTokenField = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].some((k) => usage[k] !== undefined && usage[k] !== null);
      // Terminal usage is a reconciliation total for the run (see cumulativeStats), not another increment.
      if (hasTokenField) {
        f.inputTokens =
          (numOrNull(usage.input_tokens) ?? 0) +
          (numOrNull(usage.cache_read_input_tokens) ?? 0) +
          (numOrNull(usage.cache_creation_input_tokens) ?? 0);
        f.outputTokens = numOrNull(usage.output_tokens) ?? 0;
      }
      frames.push(f);
    } else if (p.type === "winkit") {
      const event = str(p.event) ?? "winkit";
      const f = blank(ev.runId, ev.seq, at);
      f.action = event;
      if (event === "checkpoint") {
        f.kind = "checkpoint"; f.text = "Turn checkpoint";
        f.preSha = sha(p.preSha); f.postSha = sha(p.postSha);
        f.checkpointRef = f.postSha ?? f.preSha;
        f.filesChanged = numOrNull(p.filesChanged);
        f.insertions = numOrNull(p.insertions);
        f.deletions = numOrNull(p.deletions);
      } else if (event === "rollback") {
        f.kind = "rollback"; f.text = "Rollback";
        f.checkpointRef = sha(p.targetSha); f.postSha = sha(p.headSha); f.preSha = sha(p.backupSha);
        f.filesChanged = numOrNull(p.filesRestored);
      } else if (event === "exit") {
        const code = p.code === null || p.code === undefined ? null : numOrNull(p.code);
        f.exitCode = code;
        f.kind = code === 0 ? "status" : "error";
        f.status = code === 0 ? "ok" : "error";
        f.text = code === null ? "agent process terminated" : `agent exited with code ${code}`;
      } else if (event === "stderr" || event === "checkpoint-error" || event === "run_start_failed") {
        f.kind = "error"; f.status = "error";
        f.text = clip(String(p.text ?? p.message ?? event), 500);
      } else if (event === "fork") {
        f.kind = "status"; f.text = clip(String(p.text ?? "Forked session"), 500);
        f.checkpointRef = sha(p.targetSha);
      } else continue; // routing_health, loop_nudge, output…: not steps
      frames.push(f);
    }
  }
  for (const run of runs) pushPrompt(run.id);

  // Latency for non-tool frames: gap since the previous timestamped frame.
  let prevAt: number | null = null;
  frames.forEach((f, i) => {
    f.stepIndex = i;
    const t = epoch(f.at);
    if (f.latencyMs === null && t !== null && prevAt !== null && t >= prevAt) f.latencyMs = t - prevAt;
    if (t !== null) prevAt = t;
  });
  return frames;
}

const frameUsage = (f: TimelineFrame): { input: number; output: number } | null =>
  f.inputTokens === null && f.outputTokens === null ? null : { input: f.inputTokens ?? 0, output: f.outputTokens ?? 0 };

/**
 * Per-run token and cost totals. Assistant usage is incremental and deduped by
 * message id at frame build. A result frame's usage/cost is the run's
 * reconciliation total: it replaces the open segment instead of being added to it.
 * Usage that arrives after that result still counts until the next result.
 */
export function cumulativeStats(frames: readonly TimelineFrame[]): TimelineCumulative {
  const files = new Set<string>();
  let latency: number | null = null;
  const byRun = new Map<string, TimelineFrame[]>();
  for (const f of frames) {
    for (const file of f.filesTouched) files.add(file);
    if (f.latencyMs !== null) latency = (latency ?? 0) + f.latencyMs;
    const list = byRun.get(f.runId);
    if (list) list.push(f);
    else byRun.set(f.runId, [f]);
  }
  let input = 0;
  let output = 0;
  let cost = 0;
  for (const list of byRun.values()) {
    let runIn = 0;
    let runOut = 0;
    let openIn = 0;
    let openOut = 0;
    let runCost = 0;
    let openCost = 0;
    for (const f of list) {
      const usage = frameUsage(f);
      if (f.action === "result" && usage) {
        runIn = usage.input;
        runOut = usage.output;
        openIn = 0;
        openOut = 0;
      } else if (usage) {
        openIn += usage.input;
        openOut += usage.output;
      }
      if (f.action === "result" && f.costUsd !== null) {
        runCost = f.costUsd;
        openCost = 0;
      } else if (f.costUsd !== null) openCost += f.costUsd;
    }
    input += runIn + openIn;
    output += runOut + openOut;
    cost += runCost + openCost;
  }
  const times = frames.map((f) => f.at).filter((t): t is string => !!t).sort();
  return {
    steps: frames.length,
    tools: frames.filter((f) => f.kind === "tool").length,
    errors: frames.filter((f) => f.status === "error").length,
    checkpoints: frames.filter((f) => f.kind === "checkpoint").length,
    inputTokens: input,
    outputTokens: output,
    totalTokens: input + output,
    latencyMs: latency,
    costUsd: cost,
    filesTouched: [...files].sort(),
    startedAt: times[0] ?? null,
    endedAt: times[times.length - 1] ?? null,
  };
}

/**
 * The shadow-git state in effect at a step: the latest checkpoint postSha at or
 * before it, else the preSha of the next checkpoint (state before that turn).
 */
export function effectiveCheckpointRef(frames: readonly TimelineFrame[], stepIndex: number): string | null {
  let ref: string | null = null;
  for (const f of frames) {
    if (f.stepIndex > stepIndex) break;
    if (f.kind === "checkpoint" && f.postSha) ref = f.postSha;
    if (f.kind === "rollback" && f.postSha) ref = f.postSha;
  }
  if (ref) return ref;
  for (const f of frames) {
    if (f.stepIndex <= stepIndex) continue;
    if (f.kind === "checkpoint" && f.preSha) return f.preSha;
  }
  return null;
}

export type StepSnapshot = {
  frame: TimelineFrame;
  checkpointRef: string | null;
  /** Cumulative stats through this step (inclusive). */
  cumulative: TimelineCumulative;
};

export function stepSnapshot(frames: readonly TimelineFrame[], stepIndex: number): StepSnapshot | null {
  const frame = frames[stepIndex];
  if (!frame || frame.stepIndex !== stepIndex) return null;
  return { frame, checkpointRef: effectiveCheckpointRef(frames, stepIndex), cumulative: cumulativeStats(frames.slice(0, stepIndex + 1)) };
}

/* ── secret redaction for shareable traces ── */

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk-ant-|sk-or-v1-|sk-proj-|sk-)[A-Za-z0-9_-]{8,}/g,
  /\bAIza[A-Za-z0-9_-]{10,}/g,
  /\b(?:gsk_|xai-|nvapi-|fw_|vck_|csk-|ghp_|gho_|github_pat_)[A-Za-z0-9_-]{8,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /((?:api[_-]?key|access[_-]?token|secret|password|passwd|authorization)\s*[:=]\s*)[^\s"',}]+/gi,
  // Header form (x-api-key: …) and bare token= assignments.
  /((?:x-api-key|api-key|token)\s*[:=]\s*)[^\s"',}]+/gi,
  // URL userinfo credentials: https://user:pass@host
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:"']+:[^\s/@"]+(?=@)/gi,
  // Query-string secrets (Gemini-style ?key=…, signed ?access_token=…).
  /([?&](?:key|api[_-]?key|access[_-]?token|token|secret|password)=)[^&\s"',}]+/gi,
];

export const REDACTED = "[redacted]";

export function redactSecrets(text: string): string {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, prefix) => (typeof prefix === "string" && prefix ? prefix + REDACTED : REDACTED));
  }
  return out;
}

/** Deep-redacts every string in a JSON-shaped value (keys named like secrets too). */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = /^(api[_-]?key|access[_-]?token|secret|password|authorization|cookie)$/i.test(k) && typeof v === "string" ? REDACTED : redactDeep(v);
    }
    return out as T;
  }
  return value;
}

/* ── replay trace export (redacted, self-contained) ── */

export type ReplayTrace = {
  app: "winkit";
  kind: "replay-trace";
  version: 1;
  sessionId: string;
  title: string | null;
  exportedAt: string;
  stats: TimelineCumulative;
  frames: TimelineFrame[];
};

export function buildReplayTrace(
  sessionId: string,
  frames: readonly TimelineFrame[],
  opts: { title?: string | null; exportedAt?: number } = {},
): ReplayTrace {
  return redactDeep({
    app: "winkit" as const,
    kind: "replay-trace" as const,
    version: 1 as const,
    sessionId,
    title: opts.title ?? null,
    exportedAt: new Date(opts.exportedAt ?? Date.now()).toISOString(),
    stats: cumulativeStats(frames),
    frames: frames.map((f) => ({ ...f })),
  });
}

export function replayTraceMarkdown(trace: ReplayTrace): string {
  const s = trace.stats;
  const lines = [
    `# Winkit replay trace${trace.title ? ` — ${trace.title}` : ""}`,
    "",
    `- Session: ${trace.sessionId}`,
    `- Exported: ${trace.exportedAt}`,
    `- Steps: ${s.steps} · Tools: ${s.tools} · Errors: ${s.errors} · Checkpoints: ${s.checkpoints}`,
    `- Tokens: ${s.totalTokens} (in ${s.inputTokens} / out ${s.outputTokens})` +
      (s.latencyMs !== null ? ` · Latency: ${s.latencyMs}ms` : "") +
      (s.costUsd > 0 ? ` · Cost: $${s.costUsd.toFixed(4)}` : ""),
    "",
  ];
  for (const f of trace.frames) {
    const bits = [f.at ?? "--:--:--", `#${f.stepIndex}`, f.kind, f.action];
    if (f.provider || f.model) bits.push([f.provider, f.model].filter(Boolean).join("/"));
    if (f.status === "error") bits.push("error");
    lines.push(`## ${bits.join(" · ")}`, "");
    if (f.text.trim()) lines.push(f.text.trim(), "");
    if (f.detail) lines.push(`> ↳ ${f.detail}`, "");
    if (f.checkpointRef) lines.push(`> Checkpoint: ${f.checkpointRef.slice(0, 12)}`, "");
    if (f.filesTouched.length) lines.push(`> Files: ${f.filesTouched.join(", ")}`, "");
  }
  return lines.join("\n");
}

/* ── fork lineage ── */

export type ForkRecord = {
  sessionId: string;
  parentSessionId: string;
  forkedFromStep: number | null;
  targetSha: string | null;
  createdAt: string | null;
};

export type LineageNode = { sessionId: string; forkedFromStep: number | null; targetSha: string | null; children: LineageNode[] };

/** Ancestor chain (root first) plus descendant tree for one session. */
export function buildLineage(records: readonly ForkRecord[], sessionId: string): { ancestors: ForkRecord[]; tree: LineageNode } {
  const byChild = new Map(records.map((r) => [r.sessionId, r]));
  const ancestors: ForkRecord[] = [];
  const seen = new Set<string>([sessionId]);
  let cur = byChild.get(sessionId);
  while (cur && !seen.has(cur.parentSessionId)) {
    ancestors.unshift(cur);
    seen.add(cur.parentSessionId);
    cur = byChild.get(cur.parentSessionId);
  }
  const childrenOf = new Map<string, ForkRecord[]>();
  for (const r of records) {
    const list = childrenOf.get(r.parentSessionId) ?? [];
    list.push(r);
    childrenOf.set(r.parentSessionId, list);
  }
  const node = (id: string, guard: Set<string>): LineageNode => {
    const self = byChild.get(id);
    return {
      sessionId: id,
      forkedFromStep: self?.forkedFromStep ?? null,
      targetSha: self?.targetSha ?? null,
      children: guard.has(id) ? [] : (childrenOf.get(id) ?? []).map((c) => node(c.sessionId, new Set([...guard, id]))),
    };
  };
  return { ancestors, tree: node(sessionId, new Set()) };
}

/**
 * Timeline step a run-based branch forks from: the last frame inside the cut
 * (every frame of earlier runs, plus the cut run's frames up to fromSeq —
 * prompt frames included). Null when the run is unknown or nothing is kept, so
 * lineage surfacing can omit the step instead of guessing one.
 */
export function forkStepForRun(
  runs: readonly TimelineRunLike[],
  events: readonly TimelineEventLike[],
  fromRunId?: string | null,
  fromSeq?: number | null,
): number | null {
  const runOrder = new Map(runs.map((r, i) => [r.id, i]));
  const frames = buildFrames(runs, events);
  const cut = fromRunId ? runOrder.get(fromRunId) : undefined;
  let step: number | null = null;
  for (const f of frames) {
    if (fromRunId == null) {
      step = f.stepIndex;
      continue;
    }
    if (cut === undefined) break;
    const ro = runOrder.get(f.runId);
    const inCutRun =
      f.runId === fromRunId &&
      (f.seq === null || f.seq <= (typeof fromSeq === "number" ? fromSeq : Number.MAX_SAFE_INTEGER));
    if ((ro !== undefined && ro < cut) || inCutRun) step = f.stepIndex;
  }
  return step;
}

/* ── step diff ── */

export type StepDiffFile = {
  path: string;
  status: "A" | "M" | "D";
  insertions: number;
  deletions: number;
  isBinary?: boolean;
  hunks?: { header: string; lines: { type: " " | "+" | "-"; text: string }[] }[];
  truncated?: boolean;
};

export type StepDiff = {
  fromStep: number;
  toStep: number;
  fromSha: string | null;
  toSha: string | null;
  summary: { filesChanged: number; added: number | null; modified: number | null; deleted: number | null; insertions: number; deletions: number } | null;
  files: StepDiffFile[];
  /** Unified diff text when a shadow-git provider supplied one; null otherwise. */
  unifiedDiff: string | null;
  /** Where the diff body can be fetched when this process has no shadow repo. */
  daemonDiffPath: string | null;
};

/** Parses unified diff text into per-file hunks (caps mirror the daemon's). */
export function parseStepDiff(patch: string, maxLinesPerFile = 400): StepDiffFile[] {
  const files: StepDiffFile[] = [];
  let cur: StepDiffFile | null = null;
  let hunk: { header: string; lines: { type: " " | "+" | "-"; text: string }[] } | null = null;
  let oldPath = "";
  for (const line of String(patch ?? "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      cur = { path: "", status: "M", insertions: 0, deletions: 0, hunks: [] };
      files.push(cur);
      hunk = null; oldPath = "";
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("--- ")) { oldPath = line.slice(4).replace(/^a\//, ""); continue; }
    if (line.startsWith("+++ ")) {
      const p = line.slice(4).replace(/^b\//, "");
      if (p === "/dev/null") { cur.status = "D"; cur.path = oldPath; }
      else { cur.path = p; if (oldPath === "/dev/null") cur.status = "A"; }
      continue;
    }
    if (line.startsWith("Binary files")) { cur.isBinary = true; continue; }
    if (line.startsWith("@@")) {
      hunk = { header: line, lines: [] };
      cur.hunks!.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const t = line[0];
    if (t !== " " && t !== "+" && t !== "-") continue;
    if (t === "+") cur.insertions++;
    if (t === "-") cur.deletions++;
    const total = cur.hunks!.reduce((n, h) => n + h.lines.length, 0);
    if (total < maxLinesPerFile) hunk.lines.push({ type: t, text: line.slice(1) });
    else cur.truncated = true;
  }
  return files.filter((f) => f.path);
}

export function summarizeStepDiff(files: readonly StepDiffFile[]): NonNullable<StepDiff["summary"]> {
  const s = { filesChanged: files.length, added: 0, modified: 0, deleted: 0, insertions: 0, deletions: 0 };
  for (const f of files) {
    if (f.status === "A") s.added++;
    else if (f.status === "D") s.deleted++;
    else s.modified++;
    s.insertions += f.insertions || 0;
    s.deletions += f.deletions || 0;
  }
  return s;
}

/* ── source-injected query helpers ── */

export type TimelineBundle = {
  session: { id: string; title?: string; workspaceId?: string; providerProfileId?: string | null };
  runs: TimelineRunLike[];
  events: TimelineEventLike[];
  forks?: ForkRecord[];
};

export type TimelineSource = {
  load(sessionId: string): Promise<TimelineBundle | null>;
  /** Optional shadow-git access; absent on the app server (daemon owns snapshots). */
  diff?(fromSha: string, toSha: string): Promise<{ files: StepDiffFile[]; unifiedDiff: string | null }>;
};

export type SessionTimeline = {
  sessionId: string;
  title: string | null;
  workspaceId: string | null;
  frames: TimelineFrame[];
  stats: TimelineCumulative;
  lineage: {
    ancestors: ForkRecord[];
    tree: LineageNode;
    /** Direct parent of this session (null when not a fork). */
    parentSessionId: string | null;
    forkedFromStep: number | null;
  };
};

export async function getSessionTimeline(sessionId: string, source: TimelineSource): Promise<SessionTimeline | null> {
  const bundle = await source.load(sessionId);
  if (!bundle) return null;
  const frames = buildFrames(bundle.runs, bundle.events);
  const lineage = buildLineage(bundle.forks ?? [], sessionId);
  const parent = lineage.ancestors.length ? lineage.ancestors[lineage.ancestors.length - 1] : null;
  return {
    sessionId,
    title: bundle.session.title ?? null,
    workspaceId: bundle.session.workspaceId ?? null,
    frames,
    stats: cumulativeStats(frames),
    lineage: {
      ...lineage,
      parentSessionId: parent ? parent.parentSessionId : null,
      forkedFromStep: parent ? parent.forkedFromStep : null,
    },
  };
}

export async function getStepSnapshot(sessionId: string, stepIndex: number, source: TimelineSource): Promise<StepSnapshot | null> {
  const bundle = await source.load(sessionId);
  if (!bundle) return null;
  return stepSnapshot(buildFrames(bundle.runs, bundle.events), stepIndex);
}

export async function computeStepDiff(
  sessionId: string,
  fromStep: number,
  toStep: number,
  source: TimelineSource,
): Promise<StepDiff | null> {
  const bundle = await source.load(sessionId);
  if (!bundle) return null;
  const frames = buildFrames(bundle.runs, bundle.events);
  if (!frames[fromStep] || !frames[toStep]) return null;
  const fromSha = effectiveCheckpointRef(frames, fromStep);
  const toSha = effectiveCheckpointRef(frames, toStep);
  const base: StepDiff = {
    fromStep, toStep, fromSha, toSha, summary: null, files: [], unifiedDiff: null,
    daemonDiffPath: fromSha && toSha ? `/workspace/diff?from=${fromSha}&to=${toSha}` : null,
  };
  if (!fromSha || !toSha) return base;
  if (fromSha === toSha) return { ...base, summary: summarizeStepDiff([]) };
  if (source.diff) {
    const d = await source.diff(fromSha, toSha);
    return { ...base, files: d.files, unifiedDiff: d.unifiedDiff, summary: summarizeStepDiff(d.files) };
  }
  // No shadow repo in this process: report the recorded turn summary when the
  // range is exactly one checkpoint turn, else leave the body to the daemon.
  const turn = frames.find((f) => f.kind === "checkpoint" && f.preSha === fromSha && f.postSha === toSha);
  if (turn && turn.filesChanged !== null) {
    base.summary = {
      filesChanged: turn.filesChanged, added: null, modified: null, deleted: null,
      insertions: turn.insertions ?? 0, deletions: turn.deletions ?? 0,
    };
  }
  return base;
}

export async function exportReplayTrace(
  sessionId: string,
  source: TimelineSource,
  opts: { format?: "json" | "markdown"; exportedAt?: number } = {},
): Promise<{ trace: ReplayTrace; body: string; contentType: string } | null> {
  const bundle = await source.load(sessionId);
  if (!bundle) return null;
  const trace = buildReplayTrace(sessionId, buildFrames(bundle.runs, bundle.events), {
    title: bundle.session.title ?? null,
    exportedAt: opts.exportedAt,
  });
  return opts.format === "markdown"
    ? { trace, body: replayTraceMarkdown(trace), contentType: "text/markdown; charset=utf-8" }
    : { trace, body: JSON.stringify(trace, null, 2) + "\n", contentType: "application/json" };
}
