// Leave-and-return continuity (focus plan lane 5): presence heartbeats,
// sleep/resume pause control, deterministic resume-from-journal derivation,
// and finish/approval notifications. Pure/state-machine module with injected
// clock + hooks; no imports from the daemon entrypoint.
//
// Model: run state is owned by the daemon journal, never by a tab. Two
// presence kinds are deliberately distinct:
//   - "tab"     — a browser/device viewing. Losing it NEVER pauses work;
//                 reconnecting (any device, same pairing identity) restores
//                 contexts + trajectory from the journal.
//   - "machine" — the compute host supplying VM/model (helper/runner).
//                 Losing it pauses active runs cleanly (checkpoint +
//                 journal frame + SIGSTOP where a live proc exists); its
//                 return resumes them. The coordination daemon itself never
//                 hosts VMs.

export const PRESENCE_KINDS = ["tab", "machine"];
export const MACHINE_TTL_MS = 45_000; // helper heartbeats ~15s; 3 misses = asleep/gone
export const TAB_TTL_MS = 90_000;
export const NOTIFICATION_KINDS = [
  "run-finished", "approval-pending", "run-paused", "run-resumed",
  "approval-resolved", "approval-failed", "approval-uncertain",
  "run-checkin",
];

const cleanId = (v, max = 80) => String(v ?? "").replace(/[^\w.:-]/g, "").slice(0, max);

/**
 * Presence per (workspace, kind, device). sweep() reports each loss exactly
 * once; heartbeat() reports a return exactly once after a loss. Identity is
 * the pairing-bound workspace: any device paired to it sees the same state.
 */
const boundedCap = (v, fallback) => (Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback);

export class PresenceTracker {
  // deviceId is caller-chosen on the heartbeat route, so records are capped
  // per (workspace, kind) with LRU eviction (estimate: 64 real devices of
  // one kind per workspace is far past legitimate use). A device that keeps
  // heartbeating refreshes its slot, so a live machine is not evicted by
  // rotating-id churn; another workspace's records are never evicted.
  constructor({ now = Date.now, machineTtlMs = MACHINE_TTL_MS, tabTtlMs = TAB_TTL_MS, maxDevicesPerKind = 64 } = {}) {
    this.now = now;
    this.ttl = { machine: machineTtlMs, tab: tabTtlMs };
    this.maxDevicesPerKind = boundedCap(maxDevicesPerKind, 64);
    this.records = new Map(); // key -> {workspaceId, deviceId, kind, lastSeenAt, lost}
    this.groups = new Map(); // workspaceId\0kind -> Map(deviceId -> key), LRU order
  }
  key(workspaceId, kind, deviceId) { return workspaceId + "\0" + kind + "\0" + deviceId; }
  group(workspaceId, kind, create = false) {
    const gk = workspaceId + "\0" + kind;
    let g = this.groups.get(gk);
    if (!g && create) { g = new Map(); this.groups.set(gk, g); }
    return g;
  }
  heartbeat({ workspaceId, deviceId, kind } = {}) {
    const wsId = cleanId(workspaceId);
    const dev = cleanId(deviceId) || "unknown";
    if (!wsId || !PRESENCE_KINDS.includes(kind)) return null;
    const k = this.key(wsId, kind, dev);
    const prev = this.records.get(k);
    const group = this.group(wsId, kind, true);
    // A machine that returns under a NEW deviceId (helper reinstall,
    // regenerated id) is still a return: runs paused on loss must resume.
    // Same for a tab, for symmetry of the returned signal.
    let anyLost = false;
    let anyPresent = false;
    for (const key of group.values()) {
      const r = this.records.get(key);
      if (!r) continue;
      if (r.lost) anyLost = true; else anyPresent = true;
    }
    const returned = !!(prev && prev.lost) || (anyLost && !anyPresent);
    const rec = { workspaceId: wsId, deviceId: dev, kind, lastSeenAt: this.now(), lost: false };
    this.records.set(k, rec);
    group.delete(dev); // refresh LRU position
    group.set(dev, k);
    while (group.size > this.maxDevicesPerKind) {
      const oldest = group.keys().next().value;
      this.records.delete(group.get(oldest));
      group.delete(oldest);
    }
    return { ...rec, returned, firstSeen: !prev };
  }
  /** Marks expired records lost; returns only the newly-lost transitions. */
  sweep(nowMs = this.now()) {
    const lost = [];
    for (const rec of this.records.values()) {
      if (rec.lost) continue;
      if (nowMs - rec.lastSeenAt > this.ttl[rec.kind]) {
        rec.lost = true;
        lost.push({ ...rec, lostAt: nowMs });
      }
    }
    return lost;
  }
  list(workspaceId) {
    const mine = [];
    for (const kind of PRESENCE_KINDS) {
      const group = this.group(workspaceId, kind);
      if (group) for (const key of group.values()) { const r = this.records.get(key); if (r) mine.push(r); }
    }
    return mine
      .sort((a, b) => (a.kind + a.deviceId).localeCompare(b.kind + b.deviceId))
      .map((r) => ({ deviceId: r.deviceId, kind: r.kind, lastSeenAt: r.lastSeenAt, lost: r.lost }));
  }
  /** True while at least one machine for the workspace is present (or none ever registered). */
  machineState(workspaceId) {
    const group = this.group(workspaceId, "machine");
    const machines = group ? [...group.values()].map((key) => this.records.get(key)).filter(Boolean) : [];
    if (!machines.length) return "unknown"; // no helper registered: never auto-pause
    return machines.some((r) => !r.lost) ? "present" : "lost";
  }
}

/**
 * Finish/approval notifications: deduped, cursor-replayable history (a
 * reconnecting device catches up on what it missed), quiet-hours deferral
 * for run-finished only (approvals and pause/resume always go out — same
 * rule as channel quietDecision), and an injected channel hook (Telegram
 * owner chat) fired once per delivered notification.
 */
export class NotificationHub {
  constructor({ now = Date.now, historyCap = 100, deferredCap = 100, inQuiet = () => false, onDeliver = null } = {}) {
    this.now = now;
    // A NaN/Infinity cap would silently unbound these queues (length > NaN
    // is always false), so fall back to the bounded defaults.
    this.historyCap = boundedCap(historyCap, 100);
    this.deferredCap = boundedCap(deferredCap, 100);
    this.deferredDropped = 0;
    this.inQuiet = inQuiet;
    this.onDeliver = onDeliver;
    this.seq = 0;
    this.history = []; // delivered, oldest first
    this.deferred = []; // quiet-hours run-finished, awaiting flush
    this.seen = new Set(); // dedupe keys, incl. deferred (bounded FIFO below)
    this.lastTransition = new Map(); // workspace+run -> last paused/resumed kind
    this.listeners = new Set();
    this.channelErrors = 0;
  }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  dedupeKey(n) { return [n.kind, n.workspaceId, n.notificationId || n.runId || "", n.approvalId || ""].join("\0"); }
  publish(input = {}) {
    if (!NOTIFICATION_KINDS.includes(input.kind) || !cleanId(input.workspaceId)) return null;
    const note = {
      kind: input.kind,
      workspaceId: cleanId(input.workspaceId),
      runId: cleanId(input.runId) || null,
      approvalId: cleanId(input.approvalId) || null,
      notificationId: cleanId(input.notificationId, 160) || null,
      status: cleanId(input.status, 32) || null,
      title: String(input.title || "").slice(0, 160),
      body: String(input.body || "").slice(0, 500),
      trajectory: input.runId ? "/runs/" + cleanId(input.runId) + "/stream" : null,
    };
    const key = this.dedupeKey(note);
    if (note.kind === "run-paused" || note.kind === "run-resumed") {
      // Pause/resume legitimately repeat (machine sleeps twice in one
      // run): dedupe only a consecutive repeat of the same transition,
      // never every later cycle.
      const tKey = [note.workspaceId, note.runId || ""].join("\0");
      if (this.lastTransition.get(tKey) === note.kind) return null;
      this.lastTransition.set(tKey, note.kind);
      if (this.lastTransition.size > 1000) {
        this.lastTransition.delete(this.lastTransition.keys().next().value);
      }
    } else {
      // run-finished / approval-pending are exactly-once per run/approval.
      if (this.seen.has(key)) return null;
      this.seen.add(key);
      // Bounded: a long-lived daemon must not grow dedupe state forever.
      // Evicting the oldest key only risks re-notifying a very old run.
      while (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value);
    }
    if ((note.kind === "run-finished" || note.kind === "run-checkin") && this.inQuiet(note.workspaceId)) {
      this.deferred.push(note);
      // Bounded like history/seen: a workspace stuck in quiet hours must
      // not grow this queue forever. Oldest deferred drop first (counted,
      // never silent); the newest finish is the one worth surfacing.
      while (this.deferred.length > this.deferredCap) { this.deferred.shift(); this.deferredDropped++; }
      return { ...note, deferred: true };
    }
    return this.deliver(note);
  }
  deliver(note) {
    const delivered = { ...note, id: ++this.seq, at: new Date(this.now()).toISOString() };
    this.history.push(delivered);
    if (this.history.length > this.historyCap) this.history.splice(0, this.history.length - this.historyCap);
    for (const fn of [...this.listeners]) { try { fn(delivered); } catch { this.channelErrors++; } }
    if (this.onDeliver) {
      // Channel hook is fire-and-forget; failures counted, never thrown into run paths.
      Promise.resolve().then(() => this.onDeliver(delivered)).catch(() => { this.channelErrors++; });
    }
    return delivered;
  }
  /** Deliver quiet-deferred notifications whose workspace has left quiet hours. */
  flushDeferred() {
    const ready = this.deferred.filter((n) => !this.inQuiet(n.workspaceId));
    this.deferred = this.deferred.filter((n) => this.inQuiet(n.workspaceId));
    return ready.map((n) => this.deliver(n));
  }
  /** Catch-up for a reconnecting device: delivered notes after its cursor. */
  since(workspaceId, afterId = 0) {
    return this.history.filter((n) => n.workspaceId === workspaceId && n.id > afterId);
  }
  get cursor() { return this.seq; }
}

/**
 * Deterministic resume state from journal meta + frames. Same journal in ->
 * deep-equal state out, regardless of which device/daemon derives it: frames
 * are consumed in seq order and every collection is sorted. This is the
 * reconnect/restore contract — trajectory position (lastSeq/head), pending
 * approvals, last checkpoint, completed tool calls (never re-run blindly).
 */
/**
 * Slim a full journal scan to the frames resume derivation actually reads,
 * so a 24h run (tens of thousands of frames) derives from its whole
 * trajectory instead of a blind cap. Assistant/user frames are kept as
 * markers (a turn after a result frame resets resultRecorded) with only
 * tool_use/tool_result blocks retained; payload bulk is dropped.
 */
export function resumeFrames(frames = []) {
  const out = [];
  for (const f of frames) {
    if (!f || !Number.isFinite(f.seq)) continue;
    if (f.type === "assistant" || f.type === "user") {
      const want = f.type === "assistant" ? "tool_use" : "tool_result";
      const blocks = (Array.isArray(f.message?.content) ? f.message.content : [])
        .filter((b) => b && b.type === want)
        .map((b) => want === "tool_use"
          ? { type: want, id: b.id ?? null, name: b.name ?? "tool" }
          : { type: want, tool_use_id: b.tool_use_id ?? null });
      out.push({ type: f.type, seq: f.seq, t: f.t, journalHash: f.journalHash, message: { content: blocks } });
    } else if (f.type === "result" || f.type === "tool_result") {
      out.push({ type: f.type, seq: f.seq, t: f.t, journalHash: f.journalHash,
        result: typeof f.result === "string" ? f.result.slice(0, 2000) : undefined,
        toolUseId: f.toolUseId, tool_use_id: f.tool_use_id });
    } else if (f.type === "winkit" && ["approval:pending", "approval:resolved", "checkpoint",
        "journal-gap", "run:paused", "run:resumed", "run:finished"].includes(f.event)) {
      out.push(f);
    }
  }
  return out;
}

export function deriveResumeState(meta = {}, frames = [], { gaps = [] } = {}) {
  // Idempotent reconstruct: a replayed/duplicated frame (same seq) must not
  // double-count tools or approvals. First frame per seq wins, in seq order,
  // regardless of the order frames were delivered in.
  const seenSeq = new Set();
  const ordered = [...frames]
    .filter((f) => f && Number.isFinite(f.seq))
    .sort((a, b) => a.seq - b.seq)
    .filter((f) => (seenSeq.has(f.seq) ? false : (seenSeq.add(f.seq), true)));
  const pending = new Map();
  // A tool_use alone proves intent, not completion: crash between emit and
  // tool_result leaves the side effect UNCERTAIN. Only a matching
  // tool_result (or a terminal result frame, which cannot precede the
  // results it summarizes) moves a call to completedTools.
  const toolCalls = []; // {id, name, seq, resolved}
  const journalGaps = [];
  let lastCheckpoint = null;
  let pausedAt = null;
  let pauseReason = null;
  let resultText = null;
  let resultRecorded = false;
  let finishedStatus = null;
  let finishedAt = null;
  const resolveTool = (id) => {
    const call = id
      ? toolCalls.find((c) => !c.resolved && c.id === id)
      : toolCalls.find((c) => !c.resolved);
    if (call) call.resolved = true;
  };
  for (const f of ordered) {
    // Any real work after a result frame is a new turn, not a finished run.
    if (resultRecorded && (f.type === "assistant" || f.type === "user" ||
        (f.type === "winkit" && f.event === "run:resumed"))) resultRecorded = false;
    if (f.type === "winkit" && f.event === "approval:pending" && f.approvalId) {
      pending.set(String(f.approvalId), { approvalId: String(f.approvalId), tool: String(f.tool || "action").slice(0, 40) });
    } else if (f.type === "winkit" && f.event === "approval:resolved" && f.approvalId) {
      pending.delete(String(f.approvalId));
    } else if (f.type === "winkit" && f.event === "checkpoint" && f.postSha) {
      lastCheckpoint = String(f.postSha);
    } else if (f.type === "winkit" && f.event === "journal-gap") {
      for (const g of Array.isArray(f.gaps) ? f.gaps : []) {
        if (g && Number.isFinite(g.from) && Number.isFinite(g.to)) journalGaps.push({ from: g.from, to: g.to });
      }
      // On-disk tombstones from older journals carry only droppedSeq.
      if (Number.isFinite(f.droppedSeq) && !journalGaps.some((g) => g.from <= f.droppedSeq && f.droppedSeq <= g.to)) {
        journalGaps.push({ from: f.droppedSeq, to: f.droppedSeq });
      }
      if (f.recordingDegraded && !journalGaps.length) journalGaps.push({ from: f.seq, to: f.seq });
    } else if (f.type === "winkit" && f.event === "run:paused") {
      pausedAt = f.t ?? null;
      pauseReason = String(f.reason || "machine-heartbeat-lost").slice(0, 80);
      if (f.checkpointSha) lastCheckpoint = String(f.checkpointSha);
    } else if (f.type === "winkit" && f.event === "run:resumed") {
      pausedAt = null;
      pauseReason = null;
    } else if (f.type === "winkit" && f.event === "run:finished" &&
        ["completed", "done", "failed", "error", "stopped", "cancelled"].includes(f.status)) {
      // Durable terminal anchor: finish meta may never have landed
      // (persist failure + restart). Absorbing — later frames cannot
      // un-finish a run, and resume must never re-act it.
      finishedStatus = f.status;
      finishedAt = f.t ?? null;
      pausedAt = null;
      pauseReason = null;
    } else if (f.type === "assistant" && Array.isArray(f.message?.content)) {
      for (const b of f.message.content) {
        if (b && b.type === "tool_use") {
          toolCalls.push({ id: b.id ? String(b.id).slice(0, 128) : null, name: String(b.name || "tool").slice(0, 40), seq: f.seq, resolved: false });
        }
      }
    } else if (f.type === "user" && Array.isArray(f.message?.content)) {
      for (const b of f.message.content) {
        if (b && b.type === "tool_result") resolveTool(b.tool_use_id ? String(b.tool_use_id) : null);
      }
    } else if (f.type === "tool_result") {
      resolveTool(f.toolUseId || f.tool_use_id ? String(f.toolUseId || f.tool_use_id) : null);
    } else if (f.type === "result") {
      if (typeof f.result === "string") resultText = f.result.slice(0, 2000);
      resultRecorded = true;
      for (const c of toolCalls) c.resolved = true;
    }
  }
  // Meta persists recordingDegraded even when the lost frame left no
  // tombstone/gap frame behind (both appends failed, slot reused):
  // the trajectory is known-incomplete, so reconcile regardless.
  if (meta.recordingDegraded && !journalGaps.length) {
    const at = ordered.length ? ordered[ordered.length - 1].seq : Number(meta.lastSeq) || 0;
    journalGaps.push({ from: at, to: at });
  }
  // Scan-level gaps (compaction prefix drop, chain break) are not frames:
  // the caller passes them so dropped-prefix side effects stay UNCERTAIN
  // instead of invisible to resume derivation.
  for (const g of Array.isArray(gaps) ? gaps : []) {
    if (g && Number.isFinite(g.from) && Number.isFinite(g.to) &&
        !journalGaps.some((x) => x.from <= g.from && g.to <= x.to)) {
      journalGaps.push({ from: g.from, to: g.to });
    }
  }
  journalGaps.sort((a, b) => a.from - b.from);
  const completedTools = toolCalls.filter((c) => c.resolved).map((c) => c.name);
  const uncertainTools = toolCalls.filter((c) => !c.resolved)
    .map((c) => ({ id: c.id, name: c.name, seq: c.seq }));
  const last = ordered[ordered.length - 1] || null;
  const metaStatus = String(meta.status || (last ? "running" : "unknown"));
  // Finish frame wins over lagging running/paused meta; terminal meta wins
  // over the frame (first terminal status is absorbing, meta persisted it).
  const status = finishedStatus && (metaStatus === "running" || metaStatus === "paused")
    ? finishedStatus : metaStatus;
  return {
    runId: String(meta.runId || ""),
    workspaceId: String(meta.workspaceId || ""),
    sessionId: meta.sessionId || null,
    status,
    prompt: String(meta.prompt || "").slice(0, 2000),
    startedAt: meta.startedAt || null,
    endedAt: meta.endedAt || (status === finishedStatus && finishedAt ? new Date(finishedAt).toISOString() : null),
    lastSeq: last ? last.seq : Number(meta.lastSeq) || 0,
    head: (last && last.journalHash) || meta.head || null,
    pendingApprovals: [...pending.values()].sort((a, b) => a.approvalId.localeCompare(b.approvalId)),
    completedTools,
    uncertainTools,
    journalGaps,
    reconciliationRequired: uncertainTools.length > 0 || journalGaps.length > 0,
    resultRecorded,
    lastCheckpoint,
    pausedAt: status === "paused" ? pausedAt ?? meta.pausedAt ?? null : null,
    pauseReason: status === "paused" ? pauseReason ?? meta.pauseReason ?? null : null,
    resultText,
    trajectory: meta.runId ? "/runs/" + meta.runId + "/stream" : null,
  };
}

/**
 * What a returning machine/device should do with a run. A live paused proc
 * resumes in place (SIGCONT); a paused run with no live proc (daemon
 * restarted) needs a continuation dispatch that carries the journal state —
 * completed tools are named so the agent does not repeat side effects.
 */
/** UNCERTAIN reconcile clause for the continuation prompt ("" when clean). */
function reconcileClause(state) {
  const uncertain = (state.uncertainTools || []).map((c) => c.name + " (seq " + c.seq + ")");
  const gaps = (state.journalGaps || []).map((g) => g.from + "-" + g.to);
  if (!uncertain.length && !gaps.length) return "";
  let clause = " UNCERTAIN — reconcile before repeating anything:";
  if (uncertain.length) {
    clause += " tool calls with no recorded result, which may or may not have executed: " + uncertain.join(", ") + ".";
  }
  if (gaps.length) {
    clause += " journal gap at seq " + gaps.join(", ") + " (frames missing; the trajectory is incomplete).";
  }
  return clause + " Inspect current state to determine what actually happened.";
}

export function resumePlan(state, { liveProc = false } = {}) {
  if (!state || !state.runId) return { action: "none", reason: "no-run" };
  if (["completed", "error", "stopped", "cancelled", "done"].includes(state.status)) {
    return { action: "none", reason: "terminal", status: state.status };
  }
  if (state.resultRecorded) {
    // Crash/sleep after the result frame but before terminal meta: the work
    // is recorded done. Re-dispatching would re-execute a finished task.
    return { action: "none", reason: "result-recorded", status: state.status };
  }
  if (state.pendingApprovals.length) {
    return { action: "await-approval", approvalIds: state.pendingApprovals.map((a) => a.approvalId) };
  }
  if (state.status === "paused" && liveProc) return { action: "resume-live", runId: state.runId, afterSeq: state.lastSeq };
  // A live original is already acting on the task: redispatching beside it
  // (e.g. via caller worktree isolation) double-acts external steps.
  if (state.status === "running" && liveProc) return { action: "none", reason: "already-running", runId: state.runId };
  if (state.status === "paused" || state.status === "running") {
    const tools = state.completedTools.length ? state.completedTools.join(", ") : "none recorded";
    const reconcile = reconcileClause(state);
    return {
      action: "redispatch-continuation",
      runId: state.runId,
      afterSeq: state.lastSeq,
      reconciliationRequired: !!state.reconciliationRequired,
      continuationPrompt:
        "Resume the interrupted task below. It paused (" + (state.pauseReason || "interrupted") +
        ") at journal seq " + state.lastSeq + (state.lastCheckpoint ? ", checkpoint " + state.lastCheckpoint : "") +
        ". Tool calls already completed (do not repeat their side effects): " + tools + "." +
        reconcile +
        " Inspect current state before acting.\n\nOriginal task: " + state.prompt,
    };
  }
  return { action: "none", reason: "unknown-status", status: state.status };
}

/**
 * Pause one live run cleanly: checkpoint first (best-effort, failure is
 * journaled not fatal), journal run:paused, flip journal status, then
 * SIGSTOP the proc. Idempotent: pausing a paused/terminal run is a no-op.
 */
export async function pauseLiveRun({ run, journal, checkpoint = null, reason = "machine-heartbeat-lost" } = {}) {
  if (!run || !journal || journal.meta.status !== "running" || run.paused) return { paused: false };
  let checkpointSha = null;
  let checkpointError = null;
  if (checkpoint) {
    try { checkpointSha = (await checkpoint()).sha || null; }
    catch (e) { checkpointError = String(e && e.message ? e.message : e).slice(0, 200); }
  }
  // All-or-nothing: SIGSTOP only after the pause is durable in the
  // journal. Stopping first (or on a lost frame) wedges the run — proc
  // stopped, journal running, and neither pause nor resume will retry.
  if (!journal.pause({ reason, checkpointSha, checkpointError })) {
    return { paused: false, checkpointSha, checkpointError, reason: "journal-append-failed" };
  }
  run.paused = true;
  run.pauseReason = reason;
  if (run.proc && typeof run.proc.kill === "function") { try { run.proc.kill("SIGSTOP"); } catch (e) { checkpointError = checkpointError || String(e && e.message ? e.message : e).slice(0, 200); } }
  return { paused: true, checkpointSha, checkpointError };
}

/** Resume a paused live run: journal run:resumed, then SIGCONT. Idempotent. */
export function resumeLiveRun({ run, journal } = {}) {
  if (!run || !journal || journal.meta.status !== "paused" || !run.paused) return { resumed: false };
  // All-or-nothing, journal first: SIGCONT on a lost run:resumed frame
  // left a running proc under a paused journal, told the caller it had
  // resumed, and wedged both retries (resume needs run.paused, pause
  // needs a running journal). Stay paused and retryable instead.
  if (!journal.resume({})) return { resumed: false, reason: "journal-append-failed" };
  let signalError = null;
  if (run.proc && typeof run.proc.kill === "function") { try { run.proc.kill("SIGCONT"); } catch (e) { signalError = String(e && e.message ? e.message : e).slice(0, 200); } }
  run.paused = false;
  run.pauseReason = null;
  return signalError ? { resumed: true, signalError } : { resumed: true };
}
