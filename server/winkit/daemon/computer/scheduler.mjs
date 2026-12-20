// Computer occupancy scheduler: reserve a slot only for computer ops,
// release it during LLM / user / API / verify waits. Snapshot on release
// and resume on the next reserve; both overheads are measured. Fair
// admission stays in ComputerSessionManager (tier + aging). Metrics:
// occupancy-seconds per success and p95 queue wait.
import { ComputerSessionManager } from "./session-manager.mjs";

export const WAIT_REASONS = Object.freeze(["llm", "user", "api", "verify"]);
export const COMPUTER_OPS = Object.freeze([
  "screenshot", "observe", "act", "input", "snapshot", "resume", "ground",
]);

// Bounded retention (estimates): metric samples and per-task snapshots are
// pushed per reserve/release cycle of a run that may last 24h, and view()
// copies snapshots per op — unbounded growth made cycle cost quadratic in
// run length. Totals stay exact; mean/p95 cover the retained window.
export const MAX_METRIC_SAMPLES = 1024;
export const MAX_TASK_SNAPSHOTS = 128;
export const MAX_DONE_TASKS = 256;

function pushCapped(arr, item, cap) {
  arr.push(item);
  if (arr.length > cap) arr.splice(0, arr.length - cap);
}

const WAIT_SET = new Set(WAIT_REASONS);
const OP_SET = new Set(COMPUTER_OPS);

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export class ComputerScheduler {
  /**
   * @param {object} opts
   * @param {ComputerSessionManager} [opts.manager]
   * @param {(task:object)=>Promise<{snapshotId:string,bytes?:number}>} [opts.snapshot]
   * @param {(task:object)=>Promise<void>} [opts.resume]
   * @param {(session:object)=>Promise<void>|void} [opts.start]  starting → running
   * @param {()=>number} [opts.now]
   * @param {(event:object)=>void} [opts.journal]
   */
  constructor({
    manager = null, slots = 1, snapshot = null, resume = null, start = null,
    now = Date.now, journal = () => {},
  } = {}) {
    this.now = now;
    this.journal = journal;
    this.manager = manager || new ComputerSessionManager({ slots, now, journal });
    this.snapshotFn = snapshot || (async (task) => ({ snapshotId: `snap-${task.taskId}-${this.now()}` }));
    this.resumeFn = resume || (async () => {});
    this.startFn = start || ((session) => { this.manager.transition(session.id, "running"); });
    this.tasks = new Map(); // taskId -> task
    this.queueWaitsMs = [];
    this.queueWaitsTotal = 0;
    this.successes = 0;
    this.occupancyMsTotal = 0;
    this.snapshotOverheadMs = [];
    this.snapshotOverheadTotal = 0;
    this.resumeOverheadMs = [];
    this.resumeOverheadTotal = 0;
  }

  #emit(event, task, fields = {}) {
    try {
      this.journal({ type: "winkit", event: `computer.sched.${event}`, taskId: task?.taskId, sessionId: task?.sessionId, at: this.now(), ...fields });
    } catch {}
  }

  #task(taskId) {
    const t = this.tasks.get(taskId);
    if (!t) throw Object.assign(new Error(`unknown task ${taskId}`), { code: "TASK_UNKNOWN" });
    return t;
  }

  async #ensureRunning(task) {
    const s = this.manager.get(task.sessionId);
    if (!s) return null;
    if (s.state === "starting") await this.startFn(s);
    const live = this.manager.get(task.sessionId);
    if (live?.state === "starting") this.manager.transition(task.sessionId, "running");
    return this.manager.get(task.sessionId);
  }

  async #hold(task) {
    const live = await this.#ensureRunning(task);
    if (!live || live.state !== "running") return live;
    if (!task.holding) {
      task.holding = true;
      task.holdStartedAt = this.now();
      if (task.waitStartedAt != null) {
        const waitMs = Math.max(0, this.now() - task.waitStartedAt);
        this.queueWaitsTotal++;
        pushCapped(this.queueWaitsMs, waitMs, MAX_METRIC_SAMPLES);
        task.lastWaitMs = waitMs;
        task.waitStartedAt = null;
      }
      this.manager.touch(task.sessionId);
      this.#emit("reserve", task, { op: task.op, waitMs: task.lastWaitMs ?? 0 });
    }
    return live;
  }

  #releaseHoldClock(task) {
    if (task.holding && task.holdStartedAt != null) {
      task.occupancyMs += Math.max(0, this.now() - task.holdStartedAt);
      this.occupancyMsTotal += Math.max(0, this.now() - task.holdStartedAt);
    }
    task.holding = false;
    task.holdStartedAt = null;
    task.op = null;
  }

  /** Enroll a task. Session admission uses the manager's fair queue. */
  enroll({ taskId, userId, tier = "free" } = {}) {
    if (!taskId) return { ok: false, code: "TASK_REQUIRED" };
    if (this.tasks.has(taskId)) return { ok: false, code: "TASK_EXISTS" };
    const req = this.manager.request({ userId, tier });
    if (!req.ok) return req;
    const task = {
      taskId, userId, tier, sessionId: req.session.id,
      holding: false, holdStartedAt: null, waitStartedAt: req.session.state === "queued" ? this.now() : null,
      occupancyMs: 0, lastWaitMs: null, op: null, yielded: false, needsResume: false, done: false, success: false,
      snapshots: [],
    };
    this.tasks.set(taskId, task);
    if (req.session.state === "starting") {
      const started = this.startFn(this.manager.get(req.session.id));
      if (started && typeof started.then === "function") {
        started.then(() => {
          const s = this.manager.get(req.session.id);
          if (s?.state === "starting") this.manager.transition(req.session.id, "running");
        }).catch(() => {});
      } else if (this.manager.get(req.session.id)?.state === "starting") {
        this.manager.transition(req.session.id, "running");
      }
    }
    this.#emit("enroll", task, { state: this.manager.get(task.sessionId)?.state });
    return { ok: true, task: this.view(taskId) };
  }

  /**
   * Reserve the slot for a computer op. Wait phases (llm/user/api/verify)
   * are refused — those must release, not reserve.
   */
  async reserve(taskId, op = "act") {
    const task = this.#task(taskId);
    if (task.done) return { ok: false, code: "TASK_DONE" };
    if (WAIT_SET.has(op) || !OP_SET.has(op)) return { ok: false, code: "NOT_COMPUTER_OP", op };
    task.op = op;

    let session = this.manager.get(task.sessionId);
    if (!session) return { ok: false, code: "SESSION_UNKNOWN" };

    if (session.state === "yielded") {
      this.manager.requeueYielded(task.sessionId);
      task.yielded = false;
      task.needsResume = true;
      session = this.manager.get(task.sessionId);
    }

    if (session.state === "queued") {
      if (task.waitStartedAt == null) task.waitStartedAt = this.now();
      this.#emit("queued", task, { position: session.position, op });
      return { ok: false, code: "QUEUED", position: session.position, task: this.view(taskId) };
    }

    if (session.state === "starting") await this.#ensureRunning(task);
    session = await this.#hold(task);
    if (session && session.state === "running" && task.holding && task.needsResume) {
      const t0 = this.now();
      await this.resumeFn(task);
      const resumeMs = Math.max(0, this.now() - t0);
      this.resumeOverheadTotal++;
      pushCapped(this.resumeOverheadMs, resumeMs, MAX_METRIC_SAMPLES);
      task.lastResumeMs = resumeMs;
      task.needsResume = false;
    }
    if (!session || session.state !== "running" || !task.holding) {
      if (task.waitStartedAt == null) task.waitStartedAt = this.now();
      return { ok: false, code: "QUEUED", position: this.manager.position(task.sessionId), task: this.view(taskId) };
    }
    return { ok: true, task: this.view(taskId), session };
  }

  /**
   * Release the slot during a wait. Snapshots first; a failed snapshot
   * keeps the slot (never yield an unrestorable desktop).
   */
  async release(taskId, reason = "llm") {
    const task = this.#task(taskId);
    if (task.done) return { ok: false, code: "TASK_DONE" };
    if (!WAIT_SET.has(reason)) return { ok: false, code: "WAIT_REASON_INVALID", reason };
    const session = this.manager.get(task.sessionId);
    if (!session) return { ok: false, code: "SESSION_UNKNOWN" };
    if (session.state === "yielded") return { ok: true, already: true, task: this.view(taskId) };
    if (!SLOT_RELEASABLE.has(session.state) && session.state !== "queued") {
      return { ok: false, code: "NOT_HOLDING", state: session.state };
    }
    if (session.state === "queued") return { ok: true, already: true, task: this.view(taskId) };

    this.manager.transition(task.sessionId, "snapshotting");
    const t0 = this.now();
    let meta;
    try {
      meta = await this.snapshotFn(task);
    } catch (e) {
      this.manager.transition(task.sessionId, "running");
      await this.#hold(task);
      return { ok: false, code: "SNAPSHOT_FAILED", error: String(e && e.message || e) };
    }
    const snapshotMs = Math.max(0, this.now() - t0);
    this.snapshotOverheadTotal++;
    pushCapped(this.snapshotOverheadMs, snapshotMs, MAX_METRIC_SAMPLES);
    const snapshotId = meta?.snapshotId || `snap-${task.taskId}`;
    this.manager.recordSnapshot(task.sessionId, { snapshotId, bytes: meta?.bytes ?? null, location: meta?.location ?? null });
    pushCapped(task.snapshots, { snapshotId, snapshotMs, at: this.now() }, MAX_TASK_SNAPSHOTS);
    this.manager.transition(task.sessionId, "yielded", { lastActivityAt: this.now() });
    this.#releaseHoldClock(task);
    task.yielded = true;
    task.needsResume = true;
    this.#admitWaiters();
    this.#emit("release", task, { reason, snapshotMs, snapshotId });
    return { ok: true, snapshotMs, snapshotId, task: this.view(taskId) };
  }

  #admitWaiters() {
    for (const task of this.tasks.values()) {
      if (task.done) continue;
      const s = this.manager.get(task.sessionId);
      if (s?.state === "starting") {
        const started = this.startFn(s);
        if (!(started && typeof started.then === "function") && this.manager.get(task.sessionId)?.state === "starting") {
          this.manager.transition(task.sessionId, "running");
        }
      }
    }
  }

  /** Finish a task; stops the session and records success occupancy. */
  async complete(taskId, { success = false } = {}) {
    const task = this.#task(taskId);
    if (task.done) return { ok: true, task: this.view(taskId) };
    this.#releaseHoldClock(task);
    const s = this.manager.get(task.sessionId);
    if (s && !["stopped", "failed"].includes(s.state)) {
      if (s.state === "queued" || s.state === "yielded" || s.state === "starting" || s.state === "running" || s.state === "paused" || s.state === "snapshotting") {
        try { this.manager.transition(task.sessionId, "stopped", { endReason: success ? "success" : "complete" }); }
        catch {
          if (s.state === "starting") {
            try { this.manager.transition(task.sessionId, "failed", { endReason: "complete" }); } catch {}
          }
        }
      }
    }
    task.done = true;
    task.success = !!success;
    if (success) this.successes++;
    // Retention window is by completion recency, not enrollment: a
    // long-lived task enrolled early must not prune itself (view() below
    // would throw TASK_UNKNOWN) ahead of tasks that finished before it.
    this.tasks.delete(taskId);
    this.tasks.set(taskId, task);
    this.#pruneDone();
    this.#admitWaiters();
    this.#emit("complete", task, { success: task.success, occupancyMs: task.occupancyMs });
    return { ok: true, task: this.view(taskId) };
  }

  // Done tasks are evidence, not live state: keep the latest window so
  // enroll/#admitWaiters scans stay bounded over daemon lifetime.
  #pruneDone() {
    let done = 0;
    for (const t of this.tasks.values()) if (t.done) done++;
    if (done <= MAX_DONE_TASKS) return;
    for (const [id, t] of this.tasks) {
      if (done <= MAX_DONE_TASKS) break;
      if (t.done) { this.tasks.delete(id); done--; }
    }
  }

  /** Run `fn` while holding the slot for `op`, then release for `wait`. */
  async withComputerOp(taskId, op, fn, wait = "llm") {
    const held = await this.reserve(taskId, op);
    if (!held.ok) return held;
    try {
      const result = await fn(held);
      return { ok: true, result };
    } finally {
      await this.release(taskId, wait);
    }
  }

  view(taskId) {
    const task = this.#task(taskId);
    const session = this.manager.get(task.sessionId);
    return {
      ...task,
      snapshots: [...task.snapshots],
      sessionState: session?.state ?? null,
      position: session?.state === "queued" ? session.position : null,
    };
  }

  metrics() {
    const occupancySecPerSuccess = this.successes > 0
      ? (this.occupancyMsTotal / 1000) / this.successes
      : null;
    const snap = this.snapshotOverheadMs;
    const resume = this.resumeOverheadMs;
    const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return {
      slots: this.manager.slots,
      active: this.manager.stats().active,
      queued: this.manager.stats().queued,
      successes: this.successes,
      occupancyMsTotal: this.occupancyMsTotal,
      occupancySecPerSuccess,
      queueWaitP95Ms: percentile(this.queueWaitsMs, 95),
      queueWaits: this.queueWaitsTotal,
      queueWaitsWindow: this.queueWaitsMs.length,
      snapshotOverheadMs: { n: this.snapshotOverheadTotal, window: snap.length, mean: mean(snap), p95: percentile(snap, 95), last: snap.at(-1) ?? null },
      resumeOverheadMs: { n: this.resumeOverheadTotal, window: resume.length, mean: mean(resume), p95: percentile(resume, 95), last: resume.at(-1) ?? null },
    };
  }
}

const SLOT_RELEASABLE = new Set(["starting", "running", "paused"]);
