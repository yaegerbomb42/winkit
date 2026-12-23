/* Daemon recurring pump: turns due recurring tasks (recurring.mjs) into
 * real queued runs, tracks them to a terminal state, and notifies.
 *
 * The pump owns no run execution: `enqueue(task, decision)` is injected
 * by the daemon (it enqueues into the durable scheduler queue) and must
 * return a run/queue id, or null when the queue refused (full/duplicate)
 * — a refusal does NOT consume the occurrence; the task stays due and
 * the next tick retries within the missed-policy rules.
 * `pollRun(runId)` is injected too and returns a status string
 * ("queued"|"running"|"completed"|"failed"|"uncertain"|...) or null
 * when unknown. Unknown is treated as still-running, never as done —
 * but only for a bounded grace: a queue item that stays unknown past
 * unknownRunGraceMs is lost (terminal items are pruned from the queue
 * after retention / past the terminal cap, so after long downtime the
 * item can be gone for good), and unknown-forever would overlap-skip
 * every future occurrence and wedge the task permanently. Past the
 * grace the run reaps as "uncertain" — never rounded to done/failed —
 * and the schedule resumes. The grace is continuous: any known status
 * resets it, so a transient store read failure cannot reap a live run.
 *
 * Persistence: caller supplies load()/save(store); file helpers below
 * give an atomic JSON store. A corrupt store fails closed (pump does
 * not start) rather than silently dropping schedules. Fault isolation:
 * one task's poll/evaluate failure never blocks the others, and a
 * failed save is retried on every later tick (summary.saveError) until
 * it lands — in-memory state is never silently ahead of disk.
 */
import fs from "node:fs";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";
import {
  evaluateTask, applyDecision, recordRunStart, recordRunFinish,
  serializeStore, deserializeStore, createStore,
} from "./recurring.mjs";
import { buildNotificationEvent, notifyTypeForStatus } from "./notify.mjs";

export function loadRecurringStoreFile(file) {
  if (!fs.existsSync(file)) return createStore();
  return deserializeStore(fs.readFileSync(file, "utf8")); // throws on corrupt: fail closed
}

export function saveRecurringStoreFile(file, store) {
  // Shared hardened writer: exclusive-create random temp (never follows a
  // pre-planted predictable symlink), fsync, cleanup on every failure.
  writeFileAtomicSync(file, serializeStore(store), { mode: 0o600 });
}

const TERMINAL = new Set(["completed", "done", "failed", "error", "stopped", "cancelled", "canceled", "uncertain", "interrupted", "unknown-outcome"]);

/* How long pollRun may continuously report a run unknown before it is
 * reaped as uncertain. Long enough to ride out a transient scheduler
 * store read failure; short enough that a lost item unwedges the task
 * the same hour, not never. In-memory only: a daemon restart restarts
 * the grace, so the worst case is one extra grace window. */
export const UNKNOWN_RUN_GRACE_MS = 15 * 60_000;

export function createRecurringPump({
  load, save, enqueue, pollRun,
  notify = null, // async (event) => result; null = notifications off
  now = () => Date.now(),
  graceMs = undefined,
  unknownRunGraceMs = UNKNOWN_RUN_GRACE_MS,
  log = () => {},
} = {}) {
  if (typeof load !== "function" || typeof save !== "function") throw new Error("recurring pump requires load/save");
  if (typeof enqueue !== "function") throw new Error("recurring pump requires enqueue(task, decision)");
  if (typeof pollRun !== "function") throw new Error("recurring pump requires pollRun(runId)");
  let store = null;
  let ticking = false;
  // Mutations happened but save() failed (e.g. ENOSPC). The in-memory store
  // is ahead of disk; every later tick retries the flush even when nothing
  // new changed, so a restart cannot replay an already-enqueued occurrence.
  let unsaved = false;
  // runId -> first continuous-unknown sighting (epoch ms).
  const unknownSince = new Map();

  function flush(s) {
    save(s);
    unsaved = false;
  }

  function ensureStore() {
    if (!store) store = load();
    return store;
  }

  async function finishTask(task, status, nowMs) {
    const runId = task.runningRunId;
    recordRunFinish(task, { nowMs });
    log({ event: "recurring:finished", taskId: task.id, runId, status });
    if (notify && runId && notifyTypeForStatus(status)) {
      try {
        await notify(buildNotificationEvent({
          runId, status, taskTitle: task.title, endedAt: nowMs,
          summary: `Recurring task "${task.title}" ${status}.`,
        }));
      } catch (e) { log({ event: "recurring:notify-failed", taskId: task.id, error: String(e?.message || e) }); }
    }
  }

  /** One pump pass. Returns a summary; safe to call on an interval. */
  async function tick(nowMs = now()) {
    if (ticking) return { skipped: "tick-in-flight" };
    ticking = true;
    const summary = { started: [], skipped: [], completed: [], finished: [], refused: [], errors: [], saveError: null };
    try {
      const s = ensureStore();
      let dirty = false;
      // Bound the unknown map: drop sightings for runs no task tracks
      // anymore (task deleted / run replaced while unknown).
      if (unknownSince.size) {
        const tracked = new Set(s.tasks.map((t) => t.runningRunId).filter(Boolean));
        for (const runId of unknownSince.keys()) if (!tracked.has(runId)) unknownSince.delete(runId);
      }
      // Snapshot: route mutations land on this same store object while the
      // tick awaits (reload() never swaps it mid-tick), so a mid-tick
      // delete splices s.tasks — iterating it directly would skip the
      // deleted task's neighbour. The still-present check keeps a task
      // deleted mid-tick from being polled/enqueued after its deletion.
      for (const task of [...s.tasks]) {
        // Fault isolation: one task's failure (poll throw, poison schedule)
        // is logged and skipped; it must never starve every later task.
        try {
          if (!s.tasks.includes(task)) continue;
          // Reap finished runs first so overlap never blocks a due task
          // whose previous run already ended.
          if (task.runningRunId) {
            let status;
            try { status = await pollRun(task.runningRunId, task); }
            catch (e) {
              // Unknown status = still running, never done — and do not
              // evaluate: overlap-skipping on a guess would consume a due
              // occurrence whose previous run may already have finished.
              log({ event: "recurring:poll-failed", taskId: task.id, error: String(e?.message || e) });
              summary.errors.push({ taskId: task.id, error: String(e?.message || e) });
              continue;
            }
            if (status) {
              unknownSince.delete(task.runningRunId); // known: grace resets
              if (TERMINAL.has(String(status).toLowerCase())) {
                await finishTask(task, String(status).toLowerCase(), nowMs);
                summary.finished.push(task.id);
                dirty = true;
              }
            } else {
              // Unknown: still-running for a bounded continuous grace,
              // then lost. Reap as uncertain so the task unwedges and
              // the outcome is never rounded to done/failed.
              const runId = task.runningRunId;
              const since = unknownSince.get(runId);
              if (since == null) {
                unknownSince.set(runId, nowMs);
                log({ event: "recurring:run-unknown", taskId: task.id, runId });
              } else if (nowMs - since >= unknownRunGraceMs) {
                unknownSince.delete(runId);
                log({ event: "recurring:run-lost", taskId: task.id, runId, unknownForMs: nowMs - since });
                await finishTask(task, "uncertain", nowMs);
                summary.finished.push(task.id);
                dirty = true;
              }
            }
          }
          const decision = evaluateTask(task, nowMs, graceMs != null ? { graceMs } : {});
          if (decision.action === "run") {
            let runId = null;
            try { runId = await enqueue(task, decision); }
            catch (e) { log({ event: "recurring:enqueue-failed", taskId: task.id, error: String(e?.message || e) }); }
            if (!runId) { summary.refused.push(task.id); continue; } // stays due; retry next tick
            recordRunStart(task, { nowMs, runId, scheduledFor: decision.scheduledFor });
            summary.started.push({ taskId: task.id, runId, reason: decision.reason });
            dirty = true;
          } else if (decision.action === "skip" || decision.action === "complete") {
            applyDecision(task, decision);
            summary[decision.action === "skip" ? "skipped" : "completed"].push(task.id);
            dirty = true;
          }
        } catch (e) {
          log({ event: "recurring:task-failed", taskId: task.id, error: String(e?.message || e) });
          summary.errors.push({ taskId: task.id, error: String(e?.message || e) });
        }
      }
      if (dirty || unsaved) {
        try { flush(s); }
        catch (e) {
          unsaved = true;
          summary.saveError = String(e?.message || e);
          log({ event: "recurring:save-failed", error: summary.saveError });
        }
      }
      return summary;
    } finally { ticking = false; }
  }

  return {
    tick,
    store: ensureStore,
    /** Reload from disk (after external edits / route mutations).
     *  Unsaved in-memory mutations are flushed first; if that fails the
     *  reload is refused rather than silently discarding them.
     *  While a tick is in flight the store object is NEVER swapped: the
     *  tick holds its reference across awaits and flushes it at the end,
     *  so swapping here would revert memory to pre-tick disk state (the
     *  next tick re-enqueues the same occurrence) and let the tick flush
     *  overwrite a route create/pause/delete that landed mid-tick.
     *  Returning the live store instead makes route mutations land on
     *  the tick's object; their save() flushes await-point state, which
     *  is consistent (starts/finishes are recorded synchronously) and
     *  strictly more durable than waiting for the tick-end flush. */
    reload() {
      if (store && unsaved) flush(store);
      if (ticking) return ensureStore();
      store = load();
      return store;
    },
    save() { if (store) flush(store); },
    start(intervalMs = 15_000) {
      const timer = setInterval(() => { void tick().catch((e) => log({ event: "recurring:tick-failed", error: String(e?.message || e) })); }, Math.max(1000, intervalMs));
      timer.unref?.();
      void tick().catch(() => {});
      return timer;
    },
  };
}
