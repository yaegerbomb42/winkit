/* Durable scheduling + admission control core (Astra Worker 09).
 * Pure, injectable logic: candidate selection, conditional claim, global
 * concurrency gate, state transitions, crash reconciliation, daily-usage
 * accounting. public/winkit.mjs owns persistence/HTTP/execution and wires
 * these in; proactive scheduling builds on the same queue.
 */

export const QUEUE_FINAL_STATUS = Object.freeze(["done", "error", "stopped", "cancelled"]);
export const QUEUE_ACTIVE_STATUS = ["queued", "running", "paused"];
export const MAX_PENDING_QUEUE = 500;
// Per-workspace share of the global cap (estimate: 10%). Without it one
// workspace can occupy all 500 pending slots and every other workspace's
// manual enqueue 429s while its schedules/proactive runs silently drop —
// a noisy-neighbor denial of service at platform scale. Bounds one
// workspace; it is not a fairness guarantee (10x50 can still fill 500).
export const MAX_PENDING_PER_WORKSPACE = 50;
export const MAX_TERMINAL_QUEUE = 1000;

/* Anti-starvation aging + deadline urgency (Step 57). Strict priority
 * starves a low-priority job forever under continuous higher-priority
 * arrivals, and a near-deadline job queues behind fresh work until the
 * deadline is already missed. Aging is bounded (+1 per 10 min waited,
 * capped +8) so a fresh near-max priority still preempts an aged normal
 * job; a deadline inside the urgency window claims first, earliest
 * deadline first. Without `now`, ordering is the legacy strict priority. */
export const QUEUE_AGING_STEP_MS = 10 * 60_000;
export const QUEUE_AGING_MAX_BONUS = 8;
export const QUEUE_DEADLINE_URGENCY_MS = 15 * 60_000;
export const QUEUE_DEADLINE_MAX_AHEAD_MS = 30 * 24 * 60 * 60_000;

/** Sanitize a caller/persisted deadline: finite epoch ms, clamped to +30d. */
export function normalizeDeadlineAt(value, now = Date.now()) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.round(n), now + QUEUE_DEADLINE_MAX_AHEAD_MS);
}

export function effectiveQueuePriority(item, now) {
  const base = Math.max(-10, Math.min(10, Math.round(Number(item?.priority) || 0)));
  if (!Number.isFinite(now)) return base;
  const enq = Number(item?.enqueuedAt);
  const waited = Math.max(0, now - (Number.isFinite(enq) && item?.enqueuedAt != null ? enq : now));
  return base + Math.min(QUEUE_AGING_MAX_BONUS, Math.floor(waited / QUEUE_AGING_STEP_MS));
}

const deadlineUrgency = (item, now) => {
  const d = Number(item?.deadlineAt);
  return Number.isFinite(now) && Number.isFinite(d) && d > 0 && d - now <= QUEUE_DEADLINE_URGENCY_MS ? d : null;
};

/** Deadline-urgent first (earliest deadline), then aged priority desc, FIFO, ID. */
export function compareQueueItems(a, b, now = null) {
  const da = deadlineUrgency(a, now);
  const db = deadlineUrgency(b, now);
  if (da !== null || db !== null) {
    if (da === null) return 1;
    if (db === null) return -1;
    if (da !== db) return da - db;
  }
  return effectiveQueuePriority(b, now) - effectiveQueuePriority(a, now)
    || (a.enqueuedAt || 0) - (b.enqueuedAt || 0)
    || String(a.id).localeCompare(String(b.id));
}

/** Honest queued-wait metrics for one workspace (Step 57 queue service). */
export function queueWaitStats(store, workspaceId, now = Date.now()) {
  const waits = [];
  let overdue = 0;
  let dueSoon = 0;
  for (const q of store?.queue || []) {
    if (q.workspaceId !== workspaceId || q.status !== "queued") continue;
    const enq = Number(q.enqueuedAt);
    waits.push(Math.max(0, now - (Number.isFinite(enq) && q.enqueuedAt != null ? enq : now)));
    const d = Number(q.deadlineAt);
    if (Number.isFinite(d) && d > 0) {
      if (d <= now) overdue++;
      else if (d - now <= QUEUE_DEADLINE_URGENCY_MS) dueSoon++;
    }
  }
  waits.sort((x, y) => x - y);
  return {
    queued: waits.length,
    oldestWaitMs: waits.length ? waits[waits.length - 1] : 0,
    p95WaitMs: waits.length ? waits[Math.min(waits.length - 1, Math.ceil(0.95 * waits.length) - 1)] : 0,
    overdue,
    dueSoon,
  };
}

export const isDue = (q, now) => q.status === "queued" && (!q.retryAt || q.retryAt <= now);

/**
 * Eligible candidates in claim order. `eligible(item)` lets the caller exclude
 * cap-blocked jobs; `ready(item)` is synchronous readiness (e.g. mode the
 * caller can serve right now) so a waiting VM job cannot starve runner work.
 */
export function queueCandidates(store, workspaceId, now, { eligible = null, ready = null } = {}) {
  return (store.queue || [])
    .filter((q) => q.workspaceId === workspaceId && isDue(q, now))
    .filter((q) => !eligible || eligible(q))
    .filter((q) => !ready || ready(q))
    .sort((a, b) => compareQueueItems(a, b, now));
}

/** Why admission is currently blocked, or null. Explicit, user-surfacable. */
export function admissionBlockReason(store, workspaceId, now, { capsReason = null, gate = null, ready = null, eligible = null } = {}) {
  if (store.pausedAll) return "paused-all";
  if (capsReason) return capsReason;
  if (gate && !gate.hasCapacity()) return "concurrency-cap";
  const due = queueCandidates(store, workspaceId, now, { eligible });
  if (!due.length) return "no-due-jobs";
  if (ready && !due.some((q) => ready(q))) return "candidate-not-ready";
  return null;
}

/**
 * Conditional claim of an exact ID against the freshest store. Returns the
 * claimed item or null when it is no longer claimable (cancelled/paused/
 * claimed by a racing pump after async readiness checks).
 */
export function claimQueueItemById(store, id, now, { pid = null, bootId = null, attemptId = null } = {}) {
  if (store.pausedAll) return null;
  const item = (store.queue || []).find((q) => q.id === id);
  if (!item || !isDue(item, now)) return null;
  transition(item, "running");
  item.phase = "claimed";
  item.runId = null;
  item.pid = pid;
  item.bootId = bootId;
  item.attemptId = attemptId;
  item.startedAt = now;
  item.retryAt = null;
  // A new attempt starts clean: it must not inherit the previous run's id,
  // recovery note or reconciliation flag, so cancel-during-initialization
  // stops the new run and a successful retry does not keep stale errors.
  item.runId = null;
  item.error = null;
  item.reconciliationRequired = false;
  // A requeued item may carry the previous attempt's identity: clear it so
  // cancel/status/trajectory target THIS run, never the dead one.
  item.runId = null;
  item.error = null;
  item.finishedAt = null;
  item.attempts = (item.attempts || 0) + 1;
  return item;
}

/** Legal queue transitions; terminal states never transition again. */
export const QUEUE_TRANSITIONS = {
  queued: ["running", "paused", "cancelled"],
  paused: ["queued", "cancelled"],
  running: ["queued", "paused", "stopped", "done", "error", "cancelled"],
  done: [], error: [], stopped: [], cancelled: [],
};
for (const edges of Object.values(QUEUE_TRANSITIONS)) Object.freeze(edges);
Object.freeze(QUEUE_TRANSITIONS);
export const canTransition = (from, to) => Object.hasOwn(QUEUE_TRANSITIONS, from) && QUEUE_TRANSITIONS[from].includes(to);

export function transition(item, to) {
  if (!canTransition(item.status, to)) throw new Error(`illegal lifecycle transition ${item.status} -> ${to}`);
  item.status = to;
  if (to !== "running") item.phase = null;
}

// Keep legacy HTTP and journal spellings at their respective boundaries.
export const queueStatus = status => status === "completed" ? "done" : status === "failed" ? "error" : status;
export const lifecycleState = status => status === "error" ? "failed" : status === "stopped" ? "cancelled" : queueStatus(status);


/**
 * Daemon-wide concurrency gate. Synchronous acquire (no await between check
 * and take, so racing pumps cannot oversubscribe), idempotent release.
 */
export class AdmissionGate {
  constructor(cap = 3) {
    this.cap = Math.max(1, Math.round(Number(cap) || 1));
    this.active = new Map(); // token -> workspaceId
  }
  hasCapacity() { return this.active.size < this.cap; }
  acquire(token, workspaceId = null) {
    if (this.active.has(token)) return true;
    if (!this.hasCapacity()) return false;
    this.active.set(token, workspaceId);
    return true;
  }
  release(token) { return this.active.delete(token); }
  get size() { return this.active.size; }
}

/** Day key (YYYY-MM-DD) in an explicit IANA timezone; falls back to local. */
export function budgetDayKey(now, timeZone = null) {
  // An invalid/out-of-range clock must never mint a "NaN-NaN-NaN" bucket:
  // usage recorded there matches no real day, so caps read zero forever.
  // Attribute it to today instead — spend is counted, never dropped.
  const t = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(t) || Math.abs(t) > 8.64e15) now = Date.now();
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date(now));
    const get = (t) => parts.find((p) => p.type === t)?.value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    const d = new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
}

/**
 * Daily usage ledger, stored independently of the queue so history pruning
 * can never erase today's spend. Shape:
 * store.usage = { [workspaceId]: { [dayKey]: {tokens, cacheTokens, costUsd, unknownCostJobs, jobs} } }
 * Unknown cost is counted separately — never silently zero.
 */
const finiteCount = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
};
const finiteCost = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};

// Own-property bucket access: workspace ids are caller-chosen and
// "constructor" is a valid one — `usage[workspaceId] ||= {}` would find the
// inherited Object constructor truthy, write the day bucket onto it, and
// persist {"usage":{}} (spend erased, caps reset every restart, global
// Object polluted). defineProperty also makes "__proto__" an own bucket
// instead of a prototype assignment.
const ownBucket = (obj, key) => {
  if (Object.hasOwn(obj, key) && obj[key] && typeof obj[key] === "object") return obj[key];
  const bucket = {};
  Object.defineProperty(obj, key, { value: bucket, writable: true, enumerable: true, configurable: true });
  return bucket;
};

export function recordUsage(store, workspaceId, now, { tokens = 0, cacheTokens = 0, costUsd = null, timeZone = null } = {}) {
  if (!store.usage || typeof store.usage !== "object") store.usage = {};
  const ws = ownBucket(store.usage, workspaceId);
  const dayKey = budgetDayKey(now, timeZone);
  const day = ownBucket(ws, dayKey);
  // Non-finite usage would poison the persisted ledger (Infinity -> JSON
  // null -> restored as 0, silently erasing spend). Reject it instead.
  day.tokens = finiteCount(day.tokens) + finiteCount(tokens);
  day.cacheTokens = finiteCount(day.cacheTokens) + finiteCount(cacheTokens);
  day.costUsd = finiteCost(day.costUsd);
  if (costUsd == null || !Number.isFinite(Number(costUsd))) day.unknownCostJobs = finiteCount(day.unknownCostJobs) + 1;
  else day.costUsd += finiteCost(costUsd);
  day.jobs = finiteCount(day.jobs) + 1;
  // Bound retention: keep the newest 31 day buckets per workspace, but
  // never evict the bucket just written — future-dated buckets in a
  // persisted ledger would otherwise push today out and caps would read
  // zero no matter how much is spent.
  const keys = Object.keys(ws).sort();
  while (keys.length > 31) {
    const evict = keys.find((k) => k !== dayKey);
    if (evict === undefined) break;
    delete ws[evict];
    keys.splice(keys.indexOf(evict), 1);
  }
  return day;
}

export function usageForDay(store, workspaceId, now, { timeZone = null } = {}) {
  const usage = store.usage && typeof store.usage === "object" ? store.usage : {};
  const ws = Object.hasOwn(usage, workspaceId) ? usage[workspaceId] : null;
  const dayKey = budgetDayKey(now, timeZone);
  const day = ws && typeof ws === "object" && Object.hasOwn(ws, dayKey) ? ws[dayKey] : null;
  // Sanitize on read too: a poisoned counter (NaN tokens) makes every cap
  // comparison false, which reads as "under cap" forever.
  return {
    tokens: finiteCount(day?.tokens),
    cacheTokens: finiteCount(day?.cacheTokens),
    costUsd: finiteCost(day?.costUsd),
    unknownCostJobs: finiteCount(day?.unknownCostJobs),
    jobs: finiteCount(day?.jobs),
  };
}

/** Normalize a persisted usage ledger defensively. */
export function normalizeUsageLedger(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [wsId, days] of Object.entries(raw)) {
    if (!days || typeof days !== "object") continue;
    ownBucket(out, wsId);
    for (const [day, v] of Object.entries(days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !v || typeof v !== "object") continue;
      out[wsId][day] = {
        tokens: finiteCount(v.tokens),
        cacheTokens: finiteCount(v.cacheTokens),
        costUsd: finiteCost(v.costUsd),
        unknownCostJobs: finiteCount(v.unknownCostJobs),
        jobs: finiteCount(v.jobs),
      };
    }
    const keys = Object.keys(out[wsId]).sort();
    while (keys.length > 31) delete out[wsId][keys.shift()];
  }
  return out;
}

/**
 * Crash reconciliation for one interrupted running item.
 * journalStatus: terminal status from the run journal, or null.
 * Returns {status, error, reconciliationRequired}.
 * Auto-retry only when repeat safety is established (repeatSafe === true, or
 * a legacy item persisted before the field existed). Otherwise pause for
 * explicit reconciliation — external effects are never exactly-once.
 */
export function reconcileInterrupted(item, journalStatus = null) {
  if (journalStatus && QUEUE_FINAL_STATUS.includes(journalStatus)) {
    return { status: journalStatus, error: item.error || null, reconciliationRequired: false, reconciled: true };
  }
  if (item.phase === "claimed" && !item.runId) {
    // Attempts cap applies here too: a job that crashes the daemon after
    // every claim (before reservation) would otherwise requeue forever,
    // since each claim increments attempts but this return skipped the cap.
    if ((item.attempts || 0) >= 3) {
      return { status: "error", error: item.error || "interrupted by daemon restart", reconciliationRequired: false };
    }
    return { status: "queued", error: "interrupted before reservation", reconciliationRequired: false };
  }
  if (item.keyed) {
    return { status: "paused", error: "reserved delivery needs reconciliation", reconciliationRequired: true };
  }
  if ((item.attempts || 0) >= 3) {
    return { status: "error", error: item.error || "interrupted by daemon restart", reconciliationRequired: false };
  }
  const repeatSafe = item.repeatSafe === true || item.repeatSafe === undefined;
  if (repeatSafe) {
    return { status: "queued", error: item.error || "resumed after daemon restart", reconciliationRequired: false };
  }
  return {
    status: "paused",
    error: "interrupted by daemon restart; effects uncertain — review before resuming",
    reconciliationRequired: true,
  };
}

/** Bounded queue: prune terminal history by age then count; report pending overflow. */
export function pruneQueue(store, now, keepMs, { maxTerminal = MAX_TERMINAL_QUEUE } = {}) {
  const before = store.queue.length;
  store.queue = store.queue.filter((q) => !(QUEUE_FINAL_STATUS.includes(q.status) && q.finishedAt && now - q.finishedAt > keepMs));
  const terminal = store.queue.filter((q) => QUEUE_FINAL_STATUS.includes(q.status))
    .sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));
  if (terminal.length > maxTerminal) {
    const drop = new Set(terminal.slice(0, terminal.length - maxTerminal).map((q) => q.id));
    store.queue = store.queue.filter((q) => !drop.has(q.id));
  }
  return store.queue.length !== before;
}

export const pendingCount = (store, workspaceId = null) =>
  (store.queue || []).filter((q) => QUEUE_ACTIVE_STATUS.includes(q.status) && (!workspaceId || q.workspaceId === workspaceId)).length;

/**
 * Backpressure admission for one new pending item. Global cap first (its
 * long-standing "queue-full" reason/code is unchanged for callers), then
 * the per-workspace bound with a distinguishable reason so a caller can
 * tell "platform full, retry later" from "your workspace is full, drain
 * or cancel your own queued work". Counts are reported, never faked.
 */
export function queueAdmission(store, workspaceId, { maxPending = MAX_PENDING_QUEUE, maxPerWorkspace = MAX_PENDING_PER_WORKSPACE } = {}) {
  const pending = pendingCount(store);
  const workspacePending = workspaceId ? pendingCount(store, workspaceId) : 0;
  const base = { pending, limit: maxPending, workspacePending, workspaceLimit: maxPerWorkspace };
  if (pending >= maxPending) return { ok: false, reason: "queue-full", ...base };
  if (workspaceId && workspacePending >= maxPerWorkspace) return { ok: false, reason: "workspace-queue-full", ...base };
  return { ok: true, reason: null, ...base };
}
