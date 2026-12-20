/* Scheduled recurring tasks (sprint lane: templates / scheduling / notify).
 * Pure and clock-injectable: every function takes `nowMs` explicitly (or via
 * createScheduler({ now })), nothing reads Date.now(), timers, or storage.
 * Persistence is the caller's job — serializeStore/deserializeStore give a
 * JSON-safe shape any store (file, localStorage, DB row) can hold.
 *
 * Schedule spec:
 *   { kind: "daily",    time: "HH:MM", tzOffsetMinutes }
 *   { kind: "weekly",   time: "HH:MM", daysOfWeek: [0..6] (0 = Sunday), tzOffsetMinutes }
 *   { kind: "interval", intervalMs, anchorMs }
 * tzOffsetMinutes is minutes EAST of UTC (fixed offset, legacy).
 * Prefer timeZone: an IANA name ("America/Chicago") — daily/weekly wall
 * times then follow DST: spring-forward gap times are skipped that day
 * (never fired shifted), fall-back ambiguous times fire once, at the
 * first occurrence. When both are present, timeZone wins.
 *
 * Task state:
 *   { id, title, prompt, templateId, schedule, missedPolicy, overlapPolicy,
 *     status: "active"|"paused"|"completed", createdAt, nextRunAt,
 *     lastRunAt, lastScheduledFor, runCount, maxRuns, endAt, runningRunId }
 */

export const SCHEDULE_KINDS = Object.freeze(["daily", "weekly", "interval"]);
export const MISSED_POLICIES = Object.freeze(["skip", "catchup-once"]);
export const OVERLAP_POLICIES = Object.freeze(["skip"]);
export const DEFAULT_GRACE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const MAX_MISSED_SCAN = 10_000;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Canonical IANA timezone name, or null when invalid/absent. */
export function canonicalTimeZone(tz) {
  const raw = String(tz ?? "").trim();
  if (!raw) return null;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: raw }).resolvedOptions().timeZone || null; }
  catch { return null; }
}

function tzOffsetMs(tz, ms) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((x) => x.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Wall-clock fields of an instant in tz. */
export function wallClockInZone(tz, ms) {
  const shifted = new Date(ms + tzOffsetMs(tz, ms));
  return {
    year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes(), dayOfWeek: shifted.getUTCDay(),
  };
}

/** UTC ms for a wall time in tz, or null when it falls in a DST gap.
 *  Ambiguous (fall-back) wall times resolve to the FIRST occurrence. */
export function wallTimeToUtcMs(tz, { year, month, day, hour, minute }) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // Both offsets around a transition are candidates; keep exact round-trips.
  const offsets = new Set([tzOffsetMs(tz, guess - 3 * 3600_000), tzOffsetMs(tz, guess), tzOffsetMs(tz, guess + 3 * 3600_000)]);
  const exact = [...offsets].map((off) => guess - off).filter((utc) => {
    const back = wallClockInZone(tz, utc);
    return back.year === year && back.month === month && back.day === day && back.hour === hour && back.minute === minute;
  });
  return exact.length ? Math.min(...exact) : null;
}

export function parseTimeOfDay(time) {
  const m = TIME_RE.exec(String(time ?? ""));
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function validateSchedule(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object") return { ok: false, errors: ["schedule must be an object"] };
  if (!SCHEDULE_KINDS.includes(spec.kind)) errors.push(`kind must be one of ${SCHEDULE_KINDS.join(", ")}`);
  if (spec.kind === "daily" || spec.kind === "weekly") {
    if (!parseTimeOfDay(spec.time)) errors.push('time must be "HH:MM" (24-hour)');
    if (spec.timeZone != null && !canonicalTimeZone(spec.timeZone)) {
      errors.push("timeZone must be an IANA timezone name");
    }
    const off = spec.tzOffsetMinutes ?? 0;
    if (!Number.isInteger(off) || off < -14 * 60 || off > 14 * 60) {
      errors.push("tzOffsetMinutes must be an integer in [-840, 840]");
    }
  }
  if (spec.kind === "weekly") {
    const days = spec.daysOfWeek;
    if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      errors.push("daysOfWeek must be a non-empty array of integers 0-6 (0 = Sunday)");
    }
  }
  if (spec.kind === "interval") {
    if (!Number.isFinite(spec.intervalMs) || spec.intervalMs < 60_000) {
      errors.push("intervalMs must be at least 60000 (1 minute)");
    }
    if (spec.anchorMs != null && !Number.isFinite(spec.anchorMs)) errors.push("anchorMs must be a finite timestamp");
  }
  return { ok: errors.length === 0, errors };
}

/** Canonical copy: defaults filled, days de-duplicated and sorted. */
export function normalizeSchedule(spec, nowMs = 0) {
  const check = validateSchedule(spec);
  if (!check.ok) throw new Error(`invalid schedule: ${check.errors.join("; ")}`);
  if (spec.kind === "interval") {
    return { kind: "interval", intervalMs: spec.intervalMs, anchorMs: spec.anchorMs ?? nowMs };
  }
  const base = { kind: spec.kind, time: spec.time, tzOffsetMinutes: spec.tzOffsetMinutes ?? 0 };
  const tz = canonicalTimeZone(spec.timeZone);
  if (tz) base.timeZone = tz;
  if (spec.kind === "weekly") base.daysOfWeek = [...new Set(spec.daysOfWeek)].sort((a, b) => a - b);
  return base;
}

/* Local wall-clock math via a shifted epoch: localMs = utcMs + offset, then
 * read UTC fields of localMs as if they were local fields. */
function localCandidateUtcMs(fromUtcMs, offsetMin, hour, minute, addDays) {
  const local = new Date(fromUtcMs + offsetMin * 60_000);
  const candLocal = Date.UTC(
    local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + addDays, hour, minute, 0, 0,
  );
  return candLocal - offsetMin * 60_000;
}

function localDayOfWeek(utcMs, offsetMin) {
  return new Date(utcMs + offsetMin * 60_000).getUTCDay();
}

/**
 * Next occurrence strictly after fromMs (or at-or-after with inclusive).
 * Returns epoch ms, or null only if the spec is invalid (throws instead —
 * see normalizeSchedule; nextRun validates too so misuse fails loudly).
 */
export function nextRun(spec, fromMs, { inclusive = false } = {}) {
  const s = normalizeSchedule(spec, fromMs);
  const after = (t) => (inclusive ? t >= fromMs : t > fromMs);
  if (s.kind === "interval") {
    if (after(s.anchorMs)) return s.anchorMs;
    const k = Math.floor((fromMs - s.anchorMs) / s.intervalMs) + (inclusive && (fromMs - s.anchorMs) % s.intervalMs === 0 ? 0 : 1);
    return s.anchorMs + Math.max(k, 0) * s.intervalMs;
  }
  const { hour, minute } = parseTimeOfDay(s.time);
  if (s.timeZone) {
    const wall = wallClockInZone(s.timeZone, fromMs);
    for (let add = 0; add <= 9; add++) {
      const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + add));
      const candWall = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour, minute };
      if (s.kind === "weekly" && !s.daysOfWeek.includes(date.getUTCDay())) continue;
      const cand = wallTimeToUtcMs(s.timeZone, candWall);
      if (cand == null || !after(cand)) continue; // DST gap: skip, never shift
      return cand;
    }
    return null;
  }
  const maxDays = s.kind === "daily" ? 2 : 9;
  for (let add = 0; add <= maxDays; add++) {
    const cand = localCandidateUtcMs(fromMs, s.tzOffsetMinutes, hour, minute, add);
    if (!after(cand)) continue;
    if (s.kind === "weekly" && !s.daysOfWeek.includes(localDayOfWeek(cand, s.tzOffsetMinutes))) continue;
    return cand;
  }
  return null; // unreachable for a valid spec
}

/** Occurrences in (fromMs, toMs], capped; used to count missed runs. */
export function occurrencesBetween(spec, fromMs, toMs, cap = MAX_MISSED_SCAN) {
  const out = [];
  let t = nextRun(spec, fromMs);
  while (t != null && t <= toMs && out.length < cap) {
    out.push(t);
    t = nextRun(spec, t);
  }
  return out;
}

export function createRecurringTask({
  id, title, prompt, templateId = null, schedule, workspaceId = null,
  missedPolicy = "skip", overlapPolicy = "skip",
  maxRuns = null, endAt = null, createdAt,
} = {}) {
  if (!String(id ?? "").trim()) throw new Error("recurring task id is required");
  if (!String(title ?? "").trim()) throw new Error("recurring task title is required");
  if (!String(prompt ?? "").trim()) throw new Error("recurring task prompt is required");
  if (!MISSED_POLICIES.includes(missedPolicy)) throw new Error(`missedPolicy must be one of ${MISSED_POLICIES.join(", ")}`);
  if (!OVERLAP_POLICIES.includes(overlapPolicy)) throw new Error(`overlapPolicy must be one of ${OVERLAP_POLICIES.join(", ")}`);
  if (!Number.isFinite(createdAt)) throw new Error("createdAt (epoch ms) is required — the clock is injectable, never implicit");
  if (maxRuns != null && (!Number.isInteger(maxRuns) || maxRuns < 1)) throw new Error("maxRuns must be a positive integer or null");
  if (endAt != null && !Number.isFinite(endAt)) throw new Error("endAt must be epoch ms or null");
  const normalized = normalizeSchedule(schedule, createdAt);
  const first = nextRun(normalized, createdAt, { inclusive: true });
  const exhausted = (endAt != null && first > endAt);
  return {
    id: String(id), title: String(title), prompt: String(prompt), templateId,
    workspaceId: workspaceId ? String(workspaceId) : null,
    schedule: normalized, missedPolicy, overlapPolicy,
    status: exhausted ? "completed" : "active",
    createdAt, nextRunAt: exhausted ? null : first,
    lastRunAt: null, lastScheduledFor: null, runCount: 0,
    maxRuns, endAt, runningRunId: null,
  };
}

export function isExhausted(task, atMs) {
  if (task.maxRuns != null && task.runCount >= task.maxRuns) return true;
  if (task.endAt != null && atMs > task.endAt) return true;
  return false;
}

/**
 * Decide what to do with one task at nowMs. Pure: does not mutate the task.
 * Returns { action: "run"|"skip"|"none"|"complete", reason, scheduledFor,
 *           missedCount, nextRunAt } where nextRunAt is where the schedule
 * should advance to if the caller applies the decision.
 *
 * - Not yet due / paused            -> none
 * - Due within graceMs              -> run (on time)
 * - Due past grace (missed):
 *     missedPolicy "skip"           -> skip, advance past now
 *     missedPolicy "catchup-once"   -> run once, for the most recent missed
 *                                      occurrence; older ones are dropped
 * - Previous run still running      -> skip (overlap), advance past now
 * - maxRuns reached / past endAt    -> complete
 */
export function evaluateTask(task, nowMs, { graceMs = DEFAULT_GRACE_MS } = {}) {
  const none = (reason) => ({ action: "none", reason, scheduledFor: null, missedCount: 0, nextRunAt: task.nextRunAt });
  if (task.status === "paused") return none("paused");
  if (task.status === "completed") return { action: "complete", reason: "already-completed", scheduledFor: null, missedCount: 0, nextRunAt: null };
  if (task.nextRunAt == null) return { action: "complete", reason: "no-next-run", scheduledFor: null, missedCount: 0, nextRunAt: null };
  if (task.maxRuns != null && task.runCount >= task.maxRuns) {
    return { action: "complete", reason: "max-runs", scheduledFor: null, missedCount: 0, nextRunAt: null };
  }
  if (task.nextRunAt > nowMs) return none("not-due");
  if (task.endAt != null && task.nextRunAt > task.endAt) {
    return { action: "complete", reason: "end-date", scheduledFor: null, missedCount: 0, nextRunAt: null };
  }

  const scheduledFor = task.nextRunAt;
  const missed = occurrencesBetween(task.schedule, scheduledFor - 1, nowMs)
    .filter((t) => task.endAt == null || t <= task.endAt);
  const missedCount = Math.max(missed.length, 1);
  const advancePastNow = () => {
    const n = nextRun(task.schedule, nowMs);
    return task.endAt != null && n > task.endAt ? null : n;
  };

  if (task.runningRunId) {
    return { action: "skip", reason: "overlap", scheduledFor, missedCount, nextRunAt: advancePastNow() };
  }
  const lateBy = nowMs - scheduledFor;
  if (lateBy <= graceMs) {
    return { action: "run", reason: "due", scheduledFor, missedCount: 1, nextRunAt: nextRun(task.schedule, scheduledFor) };
  }
  if (task.missedPolicy === "catchup-once") {
    const latest = missed[missed.length - 1] ?? scheduledFor;
    return { action: "run", reason: "catchup-once", scheduledFor: latest, missedCount, nextRunAt: advancePastNow() };
  }
  return { action: "skip", reason: "missed-skip", scheduledFor, missedCount, nextRunAt: advancePastNow() };
}

/** Apply an evaluateTask decision's bookkeeping for skip/complete. Mutates and returns task. */
export function applyDecision(task, decision) {
  if (decision.action === "skip") {
    task.nextRunAt = decision.nextRunAt;
    if (task.nextRunAt == null) task.status = "completed";
  } else if (decision.action === "complete") {
    task.status = "completed";
    task.nextRunAt = null;
  }
  return task;
}

/** Record that a run started for scheduledFor. Mutates and returns task. */
export function recordRunStart(task, { nowMs, runId, scheduledFor }) {
  if (task.runningRunId) throw new Error(`task ${task.id} already has a running run (${task.runningRunId}); overlap policy is skip`);
  task.runningRunId = runId ?? `run-${nowMs}`;
  task.lastRunAt = nowMs;
  task.lastScheduledFor = scheduledFor ?? task.nextRunAt;
  task.runCount += 1;
  let n = nextRun(task.schedule, Math.max(task.lastScheduledFor ?? nowMs, nowMs));
  if ((task.endAt != null && n > task.endAt) || (task.maxRuns != null && task.runCount >= task.maxRuns)) n = null;
  task.nextRunAt = n;
  return task;
}

/** Record that the running run finished. Completes the task if exhausted. */
export function recordRunFinish(task, { nowMs }) {
  task.runningRunId = null;
  if (task.nextRunAt == null || isExhausted(task, nowMs)) {
    if (task.maxRuns != null && task.runCount >= task.maxRuns) task.status = "completed";
    else if (task.nextRunAt == null) task.status = "completed";
  }
  return task;
}

export function pauseTask(task) {
  if (task.status === "active") task.status = "paused";
  return task;
}

/** Resume: next run is recomputed from now — paused time never catches up. */
export function resumeTask(task, nowMs) {
  if (task.status !== "paused") return task;
  if (isExhausted(task, nowMs)) { task.status = "completed"; task.nextRunAt = null; return task; }
  const n = nextRun(task.schedule, nowMs);
  task.nextRunAt = task.endAt != null && n > task.endAt ? null : n;
  task.status = task.nextRunAt == null ? "completed" : "active";
  return task;
}

export function dueTasks(tasks, nowMs, opts = {}) {
  return tasks
    .map((task) => ({ task, decision: evaluateTask(task, nowMs, opts) }))
    .filter(({ decision }) => decision.action === "run" || decision.action === "skip" || decision.action === "complete");
}

/* ---- persistence-agnostic store helpers ---- */

export function createStore(tasks = []) {
  const store = { version: 1, tasks: [] };
  for (const t of tasks) addTask(store, t);
  return store;
}

export function addTask(store, task) {
  if (store.tasks.some((t) => t.id === task.id)) throw new Error(`duplicate recurring task id: ${task.id}`);
  store.tasks.push(task);
  return task;
}

export function upsertTask(store, task) {
  const i = store.tasks.findIndex((t) => t.id === task.id);
  if (i >= 0) store.tasks[i] = task; else store.tasks.push(task);
  return task;
}

export function removeTask(store, id) {
  const before = store.tasks.length;
  store.tasks = store.tasks.filter((t) => t.id !== id);
  return store.tasks.length !== before;
}

export function getTask(store, id) {
  return store.tasks.find((t) => t.id === id) ?? null;
}

export function listTasks(store, { status = null } = {}) {
  return store.tasks.filter((t) => !status || t.status === status);
}

export function serializeStore(store) {
  return JSON.stringify({ version: 1, tasks: store.tasks });
}

/** Parse + re-validate. Throws on malformed JSON or an invalid schedule. */
export function deserializeStore(json) {
  const raw = typeof json === "string" ? JSON.parse(json) : json;
  if (!raw || !Array.isArray(raw.tasks)) throw new Error("recurring store must be { tasks: [...] }");
  const store = createStore();
  for (const t of raw.tasks) {
    const check = validateSchedule(t.schedule);
    if (!check.ok) throw new Error(`task ${t.id}: invalid schedule: ${check.errors.join("; ")}`);
    if (!["active", "paused", "completed"].includes(t.status)) throw new Error(`task ${t.id}: invalid status ${t.status}`);
    addTask(store, { ...t, schedule: normalizeSchedule(t.schedule, t.createdAt ?? 0) });
  }
  return store;
}

/** Convenience wrapper binding an injectable clock: () => epoch ms. */
export function createScheduler({ now } = {}) {
  if (typeof now !== "function") throw new Error("createScheduler requires { now: () => epochMs }");
  return {
    now,
    nextRun: (spec, fromMs = now(), opts) => nextRun(spec, fromMs, opts),
    evaluate: (task, opts) => evaluateTask(task, now(), opts),
    due: (tasks, opts) => dueTasks(tasks, now(), opts),
    resume: (task) => resumeTask(task, now()),
  };
}

export { DAY_MS };
