// Computer-session queue + lifecycle (WINKIT_COMPUTER, default off).
//
// One host, 1-3 GUI sessions. Fair admission: paid tier gets a head start,
// but queue aging is uncapped, so a free request that waits long enough
// outranks any newer paid one (anti-starvation). Per user: one live
// session (queued or active) at a time — queue flooding is not possible.
// Journal events mirror the desktop broker's shape ({type:"winkit",...})
// so they land in the same run journal. This module owns state only; the
// caller starts/stops containers from container-spec.mjs argv.
import { probeFeasibility, MAX_SLOTS } from "./feasibility.mjs";
import { buildContainerSpec } from "./container-spec.mjs";

export const SESSION_STATES = Object.freeze([
  "queued", "starting", "running", "paused", "snapshotting", "yielded", "stopped", "failed", "uncertain",
]);
const TERMINAL = new Set(["stopped", "failed"]);
const SLOT_HOLDING = new Set(["starting", "running", "paused", "snapshotting", "uncertain"]);
// "uncertain" = a lifecycle action's effect is unknown (e.g. docker timeout
// mid-start). It keeps holding its slot until reconciled to stopped/failed:
// admitting another session on a maybe-live container would oversubscribe.
// "yielded" = occupancy released after snapshot; the session is live for the
// user but does not hold a compute slot until it re-queues for a computer op.
export const TRANSITIONS = Object.freeze({
  queued: ["starting", "stopped", "failed"],
  starting: ["running", "failed", "uncertain", "stopped"],
  running: ["paused", "snapshotting", "yielded", "stopped", "failed", "uncertain"],
  paused: ["running", "snapshotting", "stopped", "failed", "uncertain"],
  snapshotting: ["running", "paused", "yielded", "stopped", "failed", "uncertain"],
  yielded: ["queued", "stopped", "failed"],
  uncertain: ["running", "stopped", "failed"],
  stopped: [],
  failed: [],
});

// Bounded retention (estimates): a 24h run transitions/snapshots per LLM
// wait, and view() copies these arrays per op — unbounded growth made cycle
// cost quadratic in run length. Totals stay exact; only the window is kept.
export const MAX_SESSION_HISTORY = 256;
export const MAX_SESSION_SNAPSHOTS = 128;
export const MAX_TERMINAL_SESSIONS = 256;

function pushCapped(arr, item, cap) {
  arr.push(item);
  if (arr.length > cap) arr.splice(0, arr.length - cap);
}

export const TIER_BASE = Object.freeze({ free: 0, paid: 6 });
export const DEFAULTS = Object.freeze({
  slots: 2,
  ttlMs: 2 * 60 * 60 * 1000, // max session lifetime once admitted
  idleMs: 20 * 60 * 1000, // no heartbeat/activity => expire
  queueTtlMs: 30 * 60 * 1000, // queued too long => expire, don't admit stale
  agingMs: 5 * 60 * 1000, // +1 effective priority per agingMs waited
  maxQueue: 64,
});

/** Config clamp: slots always land in 1..3 whatever the operator set. */
export function clampSlots(n) {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) ? Math.min(MAX_SLOTS, Math.max(1, v)) : DEFAULTS.slots;
}

let seq = 0;

export class ComputerSessionManager {
  constructor({ slots, ttlMs, idleMs, queueTtlMs, agingMs, maxQueue, persistentAdmin = false, journal = () => {}, now = Date.now } = {}) {
    this.persistentAdmin = persistentAdmin === true;
    this.slots = clampSlots(slots);
    this.ttlMs = ttlMs ?? DEFAULTS.ttlMs;
    this.idleMs = idleMs ?? DEFAULTS.idleMs;
    this.queueTtlMs = queueTtlMs ?? DEFAULTS.queueTtlMs;
    this.agingMs = agingMs ?? DEFAULTS.agingMs;
    this.maxQueue = maxQueue ?? DEFAULTS.maxQueue;
    this.journal = journal;
    this.now = now;
    this.sessions = new Map(); // id -> session
  }

  #emit(event, s, fields = {}) {
    try {
      this.journal({ type: "winkit", event: `computer.${event}`, sessionId: s?.id, userId: s?.userId, state: s?.state, at: this.now(), ...fields });
    } catch {}
  }

  #activeCount() {
    let n = 0;
    for (const s of this.sessions.values()) if (SLOT_HOLDING.has(s.state)) n++;
    return n;
  }

  #queued() {
    return [...this.sessions.values()].filter((s) => s.state === "queued");
  }

  /** Effective priority: tier base + uncapped aging bonus. */
  effectivePriority(s, at = this.now()) {
    return (TIER_BASE[s.tier] ?? 0) + Math.max(0, at - s.requestedAt) / this.agingMs;
  }

  #rankedQueue(at = this.now()) {
    return this.#queued().sort((a, b) =>
      this.effectivePriority(b, at) - this.effectivePriority(a, at) || a.seq - b.seq);
  }

  /**
   * Request a session. Returns {ok, session} or {ok:false, code}.
   * Admission is immediate only via the same ranked queue everyone else
   * waits in — a newcomer never jumps an existing queue.
   */
  request({ userId, tier = "free" } = {}) {
    if (!userId) return { ok: false, code: "USER_REQUIRED" };
    if (!(tier in TIER_BASE)) return { ok: false, code: "TIER_INVALID" };
    for (const s of this.sessions.values()) {
      if (s.userId === userId && !TERMINAL.has(s.state)) {
        return { ok: false, code: "USER_HAS_SESSION", sessionId: s.id, state: s.state };
      }
    }
    if (this.#queued().length >= this.maxQueue) return { ok: false, code: "QUEUE_FULL" };
    const s = {
      id: `cs-${++seq}-${this.now().toString(36)}`,
      seq, userId, tier, state: "queued",
      // Persistent-admin mode: the one admin computer does not expire.
      persistent: this.persistentAdmin,
      expiresAt: this.persistentAdmin ? null : this.now() + this.ttlMs,
      requestedAt: this.now(), admittedAt: null, startedAt: null,
      lastActivityAt: this.now(), endedAt: null, endReason: null,
      snapshots: [], snapshotsTotal: 0, history: [{ state: "queued", at: this.now() }], historyTotal: 1,
    };
    this.sessions.set(s.id, s);
    this.#emit("session.queued", s, { tier, position: this.position(s.id) });
    this.#tryAdmit();
    return { ok: true, session: this.view(s) };
  }

  #tryAdmit() {
    while (this.#activeCount() < this.slots) {
      const [next] = this.#rankedQueue();
      if (!next) return;
      this.#transition(next, "starting", { admittedAt: this.now(), lastActivityAt: this.now() });
    }
  }

  #transition(s, to, fields = {}) {
    if (!TRANSITIONS[s.state].includes(to)) {
      throw Object.assign(new Error(`invalid session transition ${s.state} -> ${to}`), { code: "INVALID_TRANSITION", from: s.state, to });
    }
    const from = s.state;
    Object.assign(s, fields, { state: to });
    if (to === "running" && !s.startedAt) s.startedAt = this.now();
    if (TERMINAL.has(to)) s.endedAt = this.now();
    s.historyTotal++;
    pushCapped(s.history, { state: to, at: this.now(), ...(fields.endReason ? { reason: fields.endReason } : {}) }, MAX_SESSION_HISTORY);
    this.#emit("session.state", s, { from, to, ...(fields.endReason ? { reason: fields.endReason } : {}) });
    return s;
  }

  // Terminal sessions are evidence, not live state: keep the latest window
  // so request()/stats() scans stay bounded over daemon lifetime.
  #pruneTerminal() {
    let terminal = 0;
    for (const s of this.sessions.values()) if (TERMINAL.has(s.state)) terminal++;
    if (terminal <= MAX_TERMINAL_SESSIONS) return;
    for (const [id, s] of this.sessions) {
      if (terminal <= MAX_TERMINAL_SESSIONS) break;
      if (TERMINAL.has(s.state)) { this.sessions.delete(id); terminal--; }
    }
  }

  /** Public state change; frees/admits slots after terminal or yield. */
  transition(id, to, fields = {}) {
    const s = this.sessions.get(id);
    if (!s) throw Object.assign(new Error(`unknown session ${id}`), { code: "SESSION_UNKNOWN" });
    this.#transition(s, to, fields);
    if (TERMINAL.has(to) || to === "yielded") this.#tryAdmit();
    if (TERMINAL.has(to)) {
      // Retention window is by terminal recency, not request order: a
      // long-lived session requested early stays in the evidence window.
      this.sessions.delete(id);
      this.sessions.set(id, s);
      this.#pruneTerminal();
    }
    return this.view(s);
  }

  /**
   * Re-enter the fair queue after occupancy release. Aging and queue TTL
   * restart so a just-yielded task does not jump waiters that arrived later.
   */
  requeueYielded(id) {
    const s = this.sessions.get(id);
    if (!s) throw Object.assign(new Error(`unknown session ${id}`), { code: "SESSION_UNKNOWN" });
    if (s.state !== "yielded") {
      throw Object.assign(new Error(`requeue requires yielded, got ${s.state}`), { code: "INVALID_TRANSITION", from: s.state, to: "queued" });
    }
    this.#transition(s, "queued", { requestedAt: this.now(), lastActivityAt: this.now() });
    this.#tryAdmit();
    return this.view(s);
  }

  /** Heartbeat / user activity; resets the idle clock. */
  touch(id) {
    const s = this.sessions.get(id);
    if (!s || TERMINAL.has(s.state)) return false;
    s.lastActivityAt = this.now();
    return true;
  }

  /** Snapshot metadata only (bytes live wherever the caller stored them). */
  recordSnapshot(id, { snapshotId, bytes = null, location = null } = {}) {
    const s = this.sessions.get(id);
    if (!s) throw Object.assign(new Error(`unknown session ${id}`), { code: "SESSION_UNKNOWN" });
    if (!snapshotId) throw new Error("snapshotId required");
    const meta = { snapshotId, bytes, location, createdAt: this.now(), stateAtSnapshot: s.state };
    s.snapshotsTotal++;
    pushCapped(s.snapshots, meta, MAX_SESSION_SNAPSHOTS);
    this.#emit("session.snapshot", s, { snapshotId, bytes });
    return meta;
  }

  /**
   * Expire stale sessions: queued past queueTtl, active past ttl (from
   * admission) or idle. Returns expired ids. Caller stops the containers.
   */
  #expiryReason(s, at) {
    if (s.persistent) return null; // persistent admin computer: no TTL/idle/queue expiry
    if (s.state === "queued" && at - s.requestedAt > this.queueTtlMs) return "queue_ttl";
    if (s.admittedAt && at - s.admittedAt > this.ttlMs) return "ttl";
    if ((SLOT_HOLDING.has(s.state) || s.state === "yielded") && at - s.lastActivityAt > this.idleMs) return "idle";
    return null;
  }

  /** Expiry reason for one session, or null. Peek only: no transition,
   * so a serialized caller can recheck under its lock before stopping. */
  expiryReason(id, at = this.now()) {
    const s = this.sessions.get(id);
    if (!s || TERMINAL.has(s.state) || s.state === "uncertain") return null;
    return this.#expiryReason(s, at);
  }

  /** Ids currently expiry-eligible, without transitioning any of them. */
  expiredIds(at = this.now()) {
    const ids = [];
    for (const s of this.sessions.values()) if (this.expiryReason(s.id, at)) ids.push(s.id);
    return ids;
  }

  sweep(at = this.now()) {
    const expired = [];
    for (const s of this.sessions.values()) {
      if (TERMINAL.has(s.state) || s.state === "uncertain") continue; // uncertain needs reconciliation, not expiry
      const reason = this.#expiryReason(s, at);
      if (reason) {
        this.#transition(s, "stopped", { endReason: reason });
        expired.push(s.id);
      }
    }
    if (expired.length) { this.#tryAdmit(); this.#pruneTerminal(); }
    return expired;
  }

  position(id) {
    const ranked = this.#rankedQueue();
    const i = ranked.findIndex((s) => s.id === id);
    return i < 0 ? null : i + 1;
  }

  view(s) {
    return { ...s, snapshots: [...s.snapshots], history: [...s.history], position: s.state === "queued" ? this.position(s.id) : null };
  }

  get(id) {
    const s = this.sessions.get(id);
    return s ? this.view(s) : null;
  }

  stats() {
    const byState = Object.fromEntries(SESSION_STATES.map((st) => [st, 0]));
    for (const s of this.sessions.values()) byState[s.state]++;
    return { slots: this.slots, active: this.#activeCount(), queued: byState.queued, byState,
      persistentAdmin: this.persistentAdmin };
  }
}

/** Feature flag: exactly "on" enables; anything else (incl. unset) is off. */
export function computerEnabled(env = process.env) {
  return String(env.WINKIT_COMPUTER || "").trim().toLowerCase() === "on";
}

/**
 * Persistent admin computer (James 2026-12-23): exactly "on" enables the
 * single-admin mode — one slot, admin/host-operator only (enforced in
 * routes.mjs), no TTL/idle expiry, no idle suspend, durable workspace +
 * browser profile. It implies the computer service is enabled so deploy
 * wiring is one env var; WINKIT_COMPUTER alone keeps the multi-session
 * queue behavior. Honest label: a hardened GUI container, not a VM —
 * the Oracle Ampere host has no nested KVM (feasibility.mjs probes and
 * would report "microvm" on a host that gains /dev/kvm; no microVM
 * launcher is claimed).
 */
export function persistentAdminEnabled(env = process.env) {
  return String(env.WINKIT_COMPUTER_PERSISTENT_ADMIN || "").trim().toLowerCase() === "on";
}

export const PERSISTENT_ADMIN_LABEL = "persistent computer (hardened GUI container, not a VM)";

/**
 * Wire feasibility + queue + spec builder. Returns null when the flag is
 * off (default) so the daemon can mount routes only when enabled.
 * Slot count: WINKIT_COMPUTER_SLOTS clamped 1..3, further capped by what
 * the probed host actually fits.
 */
export function createComputerService({ env = process.env, journal, now, probe } = {}) {
  const persistentAdmin = persistentAdminEnabled(env);
  if (!computerEnabled(env) && !persistentAdmin) return null;
  const feasibility = probeFeasibility(probe);
  const requested = clampSlots(env.WINKIT_COMPUTER_SLOTS);
  // Persistent-admin is a single computer for one admin: exactly one slot
  // whatever the operator set, and no expiry clocks at all.
  const slots = persistentAdmin ? 1 : Math.max(1, Math.min(requested, feasibility.capacity.slots || 1));
  const manager = new ComputerSessionManager({
    slots, journal, now, persistentAdmin,
    ...(persistentAdmin ? { ttlMs: Infinity, idleMs: Infinity, queueTtlMs: Infinity } : {}),
  });
  const config = Object.freeze({
    mode: persistentAdmin ? "persistent-admin" : "sessions",
    adminOnly: persistentAdmin,
    persistent: persistentAdmin,
    label: persistentAdmin ? PERSISTENT_ADMIN_LABEL : "computer sessions (hardened GUI containers, not VMs)",
    idleSuspendMs: persistentAdmin ? Infinity : undefined,
  });
  return {
    feasibility,
    manager,
    config,
    specFor(session, opts) {
      return buildContainerSpec({
        sessionId: session.id,
        userId: session.userId,
        runtime: feasibility.container.isolation === "gvisor" ? "gvisor" : undefined,
        ...opts,
      });
    },
  };
}
