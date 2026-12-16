// scripts/watchdog-escalation.mjs — run-escalation logic for the supervisor (sprint/96).
// Named -escalation to avoid colliding with scripts/watchdog.mjs (the standalone
// sprint/23 run-silence CLI watchdog); this companion is the in-supervisor layer.
//
// REPORT-ONLY BY DESIGN. This module never kills, restarts, or signals any
// process. The supervisor is the only process-killer, and only for its own
// children; a stalled *run* is not its child to kill. What this layer emits:
//   - WARN log event after `silentWarnThreshold` (default 2) consecutive silent
//     ticks for the same run, once per silent episode
//   - a `recommend-restart-child` EVENT on TRANSITION INTO `stalled` (once per
//     entry, reportOnly:true), plus an optional webhook POST
//     {runId, verdict, idleMs, atISO} — exactly those four keys — deduped per
//     run by a cooldown (default 900s)
//   - waiting-human verdicts NEVER escalate (silence is expected while held)
//
// Logic inlined from the sprint prototypes (production supervisor cannot import
// sprint/): evaluateRun + thresholdsMs from scripts/watchdog.mjs, statusV2
// from the heartbeat prototype (archived), SupervisorEscalation/classifySnapshot from
// scripts/watchdog-escalation.mjs. Verdict source: statusV2 when the daemon
// snapshot carries a boolean `hitlHeld` (v2 fields, live in the daemon);
// evaluateRun as an honest v1 fallback when it does not (that path can never
// produce waiting-human, and events say so via verdictSource).
//
// Importing this module has no side effects.

const TERMINAL_STATUSES = new Set(["completed", "error", "stopped", "finished", "done", "failed", "cancelled", "canceled"]);
const ACTIVE_STATUSES = new Set(["running", "active"]);
const DEFAULT_WEBHOOK_COOLDOWN_MS = 900_000;

function usageError(message) {
  const e = new Error(message);
  e.code = "EUSAGE";
  return e;
}

export function thresholdsMs(thresholds = {}) {
  const pickMs = (...vals) => {
    for (const v of vals) if (v !== undefined && v !== null && v !== "") return Number(v);
    return undefined;
  };
  const warnAfterMs = pickMs(thresholds.warnAfterMs, thresholds.warnMs, thresholds.warnAfterSec !== undefined ? Number(thresholds.warnAfterSec) * 1000 : undefined, 120000);
  const stallAfterMs = pickMs(thresholds.stallAfterMs, thresholds.stallMs, thresholds.stallAfterSec !== undefined ? Number(thresholds.stallAfterSec) * 1000 : undefined, 600000);
  if (!Number.isFinite(warnAfterMs) || warnAfterMs < 0) throw usageError(`warn threshold must be >= 0ms (got ${thresholds.warnAfterMs ?? thresholds.warnAfterSec})`);
  if (!Number.isFinite(stallAfterMs) || stallAfterMs < warnAfterMs) throw usageError(`stall threshold (${stallAfterMs}ms) must be >= warn threshold (${warnAfterMs}ms)`);
  return { warnAfterMs, stallAfterMs };
}

function parseTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function normalizeRunState(runState) {
  const out = { status: null, known: false, terminal: false, active: false, paused: false, endedAtMs: null, pidAlive: null };
  let status = null;
  if (typeof runState === "string") {
    status = runState;
  } else if (runState && typeof runState === "object") {
    status = typeof runState.status === "string" ? runState.status : typeof runState.state === "string" ? runState.state : null;
    const ended = runState.endedAt !== undefined ? runState.endedAt : runState.endedAtMs;
    const endedMs = typeof ended === "number" ? ended : Date.parse(String(ended || ""));
    if (Number.isFinite(endedMs)) out.endedAtMs = endedMs;
    if (typeof runState.pidAlive === "boolean") out.pidAlive = runState.pidAlive;
  }
  if (status) {
    const s = status.trim().toLowerCase();
    out.status = s;
    out.known = s !== "" && s !== "unknown";
    out.terminal = TERMINAL_STATUSES.has(s);
    out.active = ACTIVE_STATUSES.has(s);
    out.paused = s === "paused";
    if (!out.active && !out.paused && out.endedAtMs !== null) out.terminal = true;
  }
  return out;
}

/** sprint/23 evaluateRun (inlined): v1 silence policy. */
export function evaluateRun({ nowMs = Date.now(), lastEventMs = null, runState = null } = {}, thresholds = {}) {
  const { warnAfterMs, stallAfterMs } = thresholdsMs(thresholds);
  const st = normalizeRunState(runState);
  const hasEvent = typeof lastEventMs === "number" && Number.isFinite(lastEventMs);
  const idleMs = hasEvent ? Math.max(0, Math.round(nowMs - lastEventMs)) : null;

  if (st.terminal) {
    return { verdict: "done", idleMs, reason: `meta status is ${st.status}${st.endedAtMs !== null ? " with endedAt" : ""} (terminal); last-event age does not matter` };
  }
  if (!hasEvent) {
    return { verdict: "unknown", idleMs, reason: st.known ? `no journal event timestamps (run state: ${st.status})` : "no journal events and run state unknown" };
  }
  if (st.pidAlive === false && (st.active || st.paused) && idleMs >= warnAfterMs) {
    return { verdict: "done", idleMs, reason: `recorded daemon pid is dead and last event is ${idleMs}ms old; the daemon would finalise this journal as error (inferred, not observed from the run itself)` };
  }
  if (idleMs < warnAfterMs) {
    return { verdict: "alive", idleMs, reason: st.known ? `last event ${idleMs}ms ago (< warn ${warnAfterMs}ms, run state: ${st.status})` : `last event ${idleMs}ms ago (< warn ${warnAfterMs}ms; run state unknown)` };
  }
  if (st.paused) {
    return { verdict: "silent", idleMs, reason: `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms) but run is paused; silence is expected, so this is never 'stalled'` };
  }
  if (idleMs < stallAfterMs) {
    return { verdict: "silent", idleMs, reason: st.known ? `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms, < stall ${stallAfterMs}ms, run state: ${st.status})` : `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms, < stall ${stallAfterMs}ms); completion unknown (no meta state), capped at silent` };
  }
  if (st.active) {
    return { verdict: "stalled", idleMs, reason: `no event for ${idleMs}ms (>= stall ${stallAfterMs}ms) while run state is ${st.status}` };
  }
  return { verdict: "silent", idleMs, reason: `no event for ${idleMs}ms (>= stall ${stallAfterMs}ms) but completion unknown: ${st.known ? `run state ${JSON.stringify(st.status)} is neither active nor terminal` : "no discoverable run state"}; verdict capped at silent, not stalled` };
}

/** sprint/34 statusV2 (inlined): v2 truth table with waiting-human precedence. */
export function statusV2(snapshot = {}, thresholds = {}) {
  const { warnAfterMs, stallAfterMs } = thresholdsMs(thresholds);
  const nowMs = (() => {
    const v = snapshot.nowMs ?? snapshot.now ?? Date.now();
    const n = typeof v === "number" ? v : Date.parse(String(v));
    if (!Number.isFinite(n)) throw usageError(`statusV2: unparseable nowMs ${JSON.stringify(v)}`);
    return n;
  })();
  const stateRaw = snapshot.state ?? snapshot.status ?? null;
  const state = typeof stateRaw === "string" && stateRaw.trim() !== "" ? stateRaw.trim().toLowerCase() : null;
  const endedAtMs = parseTimeMs(snapshot.endedAt);
  const active = state !== null && ACTIVE_STATUSES.has(state);
  const paused = state === "paused";
  const isTerminal = (state !== null && TERMINAL_STATUSES.has(state)) || (endedAtMs !== null && !active && !paused);
  const lastEventMs = parseTimeMs(snapshot.lastEventAt ?? snapshot.lastEventMs ?? snapshot.lastEventAtMs ?? null);
  const idleMs = lastEventMs !== null ? Math.max(0, Math.round(nowMs - lastEventMs)) : null;
  const procAlive = typeof snapshot.procAlive === "boolean" ? snapshot.procAlive : null;
  const hitlHeld = snapshot.hitlHeld === true;
  const seqRaw = snapshot.lastEventSeq ?? snapshot.lastSeq ?? null;
  const lastEventSeq = typeof seqRaw === "number" && Number.isFinite(seqRaw) ? seqRaw : null;

  let verdict;
  let reason;
  if (isTerminal) {
    verdict = "done";
    reason = `state is ${state ?? "terminal"}${endedAtMs !== null ? " with endedAt" : ""} (terminal); event age does not matter`;
  } else if (procAlive === false && idleMs !== null && idleMs >= warnAfterMs && (active || paused)) {
    verdict = "done";
    reason = `recorded pid is dead and last event is ${idleMs}ms old (>= warn ${warnAfterMs}ms); inferred done — the daemon's pruneRunJournals finalises such journals as error (inferred, not observed from the run itself)`;
  } else if (hitlHeld) {
    verdict = "waiting-human";
    reason = idleMs === null
      ? "HITL lock held and/or approval pending before any journal event; silence is expected — never stalled while held"
      : `HITL lock held and/or approval pending; last event ${idleMs}ms ago but silence is expected while a human holds the run — never stalled while held`;
  } else if (idleMs === null) {
    verdict = "unknown";
    reason = state !== null ? `no parseable lastEventAt (state: ${state})` : "no parseable lastEventAt and no run state";
  } else if (idleMs < warnAfterMs) {
    verdict = "alive";
    reason = `last event ${idleMs}ms ago (< warn ${warnAfterMs}ms${state ? `, state: ${state}` : ""})`;
  } else if (paused) {
    verdict = "silent";
    reason = `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms) but run is paused; silence is expected, so this is never 'stalled'`;
  } else if (idleMs < stallAfterMs) {
    verdict = "silent";
    reason = `no event for ${idleMs}ms (>= warn ${warnAfterMs}ms, < stall ${stallAfterMs}ms${state ? `, state: ${state}` : "; completion unknown"})`;
  } else if (active) {
    verdict = "stalled";
    reason = `no event for ${idleMs}ms (>= stall ${stallAfterMs}ms) while state is ${state} and no human holds the run`;
  } else {
    verdict = "silent";
    reason = `no event for ${idleMs}ms (>= stall ${stallAfterMs}ms) but completion unknown: ${state ? `state ${JSON.stringify(state)} is neither active nor terminal` : "no discoverable run state"}; verdict capped at silent, not stalled`;
  }

  const out = {
    runId: snapshot.runId ?? snapshot.run ?? null,
    status: state,
    state,
    verdict,
    reason,
    idleMs,
    lastEventAt: lastEventMs !== null ? new Date(lastEventMs).toISOString() : null,
    lastEventSeq,
    procAlive,
    hitlHeld,
    startedAt: snapshot.startedAt ?? null,
    endedAt: snapshot.endedAt ?? (endedAtMs !== null ? new Date(endedAtMs).toISOString() : null),
    workspaceId: snapshot.workspaceId ?? null,
  };
  if (snapshot.lastSeq !== undefined) out.lastSeq = snapshot.lastSeq;
  if (snapshot.detached !== undefined) out.detached = snapshot.detached;
  return out;
}

/**
 * sprint/53 classifySnapshot (inlined): v2 when hitlHeld is boolean, else v1 fallback.
 * Callers must pass ONLY enumerated fields (never spread daemon run objects —
 * persisted metas carry prompt text; see supervisor watchdogTick field picker).
 */
export function classifySnapshot(snapshot, { nowMs = Date.now(), thresholds = {} } = {}) {
  const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
  const runId = snap.runId ?? snap.run ?? null;
  const at = typeof snap.nowMs === "number" && Number.isFinite(snap.nowMs) ? snap.nowMs : nowMs;

  if (typeof snap.hitlHeld === "boolean") {
    const r = statusV2({ ...snap, nowMs: at }, thresholds);
    return { runId: r.runId ?? runId, verdict: r.verdict, idleMs: r.idleMs, reason: r.reason, verdictSource: "v2", state: r.state, hitlHeld: r.hitlHeld };
  }
  const lastEventMs = parseTimeMs(snap.lastEventAt ?? snap.lastEventMs ?? snap.lastEventAtMs ?? null);
  const pidAlive = typeof snap.procAlive === "boolean" ? snap.procAlive : typeof snap.pidAlive === "boolean" ? snap.pidAlive : null;
  const r = evaluateRun(
    { nowMs: at, lastEventMs, runState: { status: snap.status ?? snap.state ?? null, endedAt: snap.endedAt ?? null, ...(pidAlive !== null ? { pidAlive } : {}) } },
    thresholds,
  );
  return {
    runId,
    verdict: r.verdict,
    idleMs: r.idleMs,
    reason: `${r.reason} (v1 fallback: snapshot has no hitlHeld field, waiting-human is unknowable on this path)`,
    verdictSource: "v1-fallback",
    state: snap.status ?? snap.state ?? null,
    hitlHeld: false,
  };
}

/**
 * sprint/53 SupervisorEscalation (inlined): silent×2 WARN-once per episode;
 * stalled transition -> report-only recommend-restart-child event + webhook
 * {runId,verdict,idleMs,atISO} deduped 900s. NEVER kills or restarts anything:
 * run-level action stays in the daemon/user domain; the supervisor kills only
 * its own children via its existing paths.
 */
export class SupervisorEscalation {
  constructor(config = {}) {
    this.config = {
      thresholds: config.thresholds ?? {},
      silentWarnThreshold: config.silentWarnThreshold ?? 2,
      webhookUrl: config.webhookUrl ?? "",
      webhookCooldownMs: config.webhookCooldownMs ?? DEFAULT_WEBHOOK_COOLDOWN_MS,
      logger: typeof config.logger === "function" ? config.logger : () => {},
      onEvent: typeof config.onEvent === "function" ? config.onEvent : null,
      fetchFn: config.fetchFn ?? fetch,
    };
    if (!Number.isInteger(this.config.silentWarnThreshold) || this.config.silentWarnThreshold < 1) {
      throw new Error(`silentWarnThreshold must be an integer >= 1 (got ${this.config.silentWarnThreshold})`);
    }
    thresholdsMs(this.config.thresholds); // eager validation (single shared parser)
    this.runs = new Map();
    this.lastWebhookAt = new Map();
    this.events = [];
    this.tickCount = 0;
  }

  emit(event) {
    this.events.push(event);
    try { this.config.onEvent?.(event); } catch (e) { this.config.logger(`onEvent subscriber failed: ${e && e.message ? e.message : e}`); }
  }

  async maybeWebhook(payload, nowMs) {
    const url = this.config.webhookUrl;
    if (!url) return false;
    const last = this.lastWebhookAt.get(payload.runId);
    if (last !== undefined && nowMs - last < this.config.webhookCooldownMs) return false;
    this.lastWebhookAt.set(payload.runId, nowMs);
    try {
      const res = await this.config.fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      try { res.body?.cancel(); } catch (e) { this.config.logger(`stall webhook body cancel failed: ${e && e.message ? e.message : e}`); }
      this.config.logger(`stall webhook for run ${payload.runId} responded HTTP ${res.status}`);
      return true;
    } catch (e) {
      this.config.logger(`stall webhook for run ${payload.runId} failed: ${e.message}`);
      return false;
    }
  }

  async tick(snapshots, { nowMs = Date.now() } = {}) {
    this.tickCount += 1;
    const list = Array.isArray(snapshots) ? snapshots : snapshots ? [snapshots] : [];
    const atISO = new Date(nowMs).toISOString();
    const verdicts = [];
    const events = [];
    const seen = new Set();

    for (const snapshot of list) {
      const c = classifySnapshot(snapshot, { nowMs, thresholds: this.config.thresholds });
      if (c.runId === null || c.runId === undefined) continue;
      const runId = String(c.runId);
      seen.add(runId);
      verdicts.push({ runId, verdict: c.verdict, idleMs: c.idleMs, verdictSource: c.verdictSource });

      const prev = this.runs.get(runId) ?? { verdict: null, consecutiveSilent: 0, warned: false };
      if (c.verdict === "silent") prev.consecutiveSilent += 1;
      else { prev.consecutiveSilent = 0; prev.warned = false; }
      if (c.verdict === "silent" && prev.consecutiveSilent === this.config.silentWarnThreshold && !prev.warned) {
        prev.warned = true;
        const event = {
          type: "warn-silent", runId, verdict: c.verdict, idleMs: c.idleMs,
          consecutiveSilent: prev.consecutiveSilent, verdictSource: c.verdictSource, atISO,
          message: `run ${runId} silent for ${prev.consecutiveSilent} consecutive ticks (idle ${c.idleMs}ms) — watching`,
        };
        this.emit(event);
        events.push(event);
        this.config.logger(event.message);
      }

      // waiting-human can never reach this branch (classifySnapshot maps held
      // runs to waiting-human), and a persistent stall does not re-fire per tick.
      if (c.verdict === "stalled" && prev.verdict !== "stalled") {
        const event = {
          type: "recommend-restart-child", runId, verdict: c.verdict, idleMs: c.idleMs,
          verdictSource: c.verdictSource, action: "recommend-restart-child", reportOnly: true, atISO,
          message: `run ${runId} stalled (idle ${c.idleMs}ms) — RECOMMEND restart-child (report-only: this layer never kills; the supervisor acts on its own children only)`,
        };
        this.emit(event);
        events.push(event);
        this.config.logger(event.message);
        await this.maybeWebhook({ runId, verdict: c.verdict, idleMs: c.idleMs, atISO }, nowMs);
      }

      prev.verdict = c.verdict;
      this.runs.set(runId, prev);
    }

    for (const id of [...this.runs.keys()]) if (!seen.has(id)) this.runs.delete(id);
    return { atISO, tick: this.tickCount, verdicts, events };
  }
}

export function createEscalation(config = {}) {
  return new SupervisorEscalation(config);
}
