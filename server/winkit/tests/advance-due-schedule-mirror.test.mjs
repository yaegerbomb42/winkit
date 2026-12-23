import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (CEO1 lane/advance-due-schedule-1052, queued after
// #800/#802): the server daemon advances due schedules through
// advanceDueSchedule — a one-off whose runAt already passed (created late,
// daemon down, clock moved, normalized to a null nextRunAt) fires once now
// and is disabled by enqueueScheduleRun. The apps daemon inlined its due
// logic in schedulerTick without that case: nextRunAt(schedule, now) is
// null for a past runAt, so every tick recomputed null, marked the store
// changed, rewrote scheduler.json, and the one-off never fired and never
// disabled — a 24/7 local daemon spinning on disk writes forever. Apps
// enqueueScheduleRun also missed "paused" in its active-duplicate check
// (server: queued/running/paused), so a paused queue item could be
// double-enqueued on the local daemon.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-advance-due-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { advanceDueSchedule, enqueueScheduleRun, normalizeSchedulerStore } = daemon;

test("apps advanceDueSchedule: past-due one-off fires once instead of spinning on null nextRunAt", () => {
  assert.equal(typeof advanceDueSchedule, "function");
  const now = Date.now();
  const store = { schedules: [], queue: [] };
  const schedule = { id: "s-abcdef12", workspaceId: "default", prompt: "late", runAt: now - 1_000, enabled: true, nextRunAt: null };
  assert.equal(advanceDueSchedule(store, schedule, now), true);
  assert.equal(store.queue.length, 1);
  assert.equal(store.queue[0].scheduleId, schedule.id);
  assert.equal(schedule.enabled, false, "one-off is disabled after firing");
  assert.equal(advanceDueSchedule(store, schedule, now + 1), false);
  assert.equal(store.queue.length, 1, "never refires");
});

test("apps advanceDueSchedule: normalize->tick path for a late one-off enqueues exactly once", () => {
  const now = Date.now();
  const store = normalizeSchedulerStore({
    schedules: [{ id: "s-abcdef12", workspaceId: "default", prompt: "late", runAt: now - 60_000, enabled: true, nextRunAt: null }],
    queue: [],
  }, now);
  assert.equal(store.schedules.length, 1);
  assert.equal(store.schedules[0].nextRunAt, null, "normalize yields null for past runAt");
  assert.equal(advanceDueSchedule(store, store.schedules[0], now), true);
  assert.equal(store.queue.length, 1);
  assert.equal(store.schedules[0].enabled, false);
});

test("apps advanceDueSchedule: not-due and disabled schedules are untouched", () => {
  const now = Date.now();
  const store = { schedules: [], queue: [] };
  const future = { id: "s-abcdef12", workspaceId: "default", prompt: "later", everyMinutes: 60, enabled: true, nextRunAt: now + 60_000 };
  assert.equal(advanceDueSchedule(store, future, now), false);
  assert.equal(store.queue.length, 0);
  const disabled = { ...future, enabled: false, nextRunAt: now - 1_000 };
  assert.equal(advanceDueSchedule(store, disabled, now), false);
  assert.equal(store.queue.length, 0);
  const unarmed = { id: "s-abcdef13", workspaceId: "default", prompt: "hourly", everyMinutes: 60, enabled: true, nextRunAt: null };
  assert.equal(advanceDueSchedule(store, unarmed, now), true, "recurring with null nextRunAt re-arms");
  assert.equal(unarmed.nextRunAt, now + 60 * 60_000);
  assert.equal(store.queue.length, 0);
});

test("apps enqueueScheduleRun: a paused queue item blocks duplicate enqueue", () => {
  const now = Date.now();
  const schedule = { id: "s-abcdef12", workspaceId: "default", prompt: "hourly", everyMinutes: 60, enabled: true, nextRunAt: now };
  const store = {
    schedules: [schedule],
    queue: [{ id: "q-abcdef12", scheduleId: schedule.id, workspaceId: "default", status: "paused", prompt: "hourly", enqueuedAt: now - 1_000 }],
  };
  assert.equal(enqueueScheduleRun(store, schedule, now), null, "paused item is still active");
  assert.equal(store.queue.length, 1, "no duplicate enqueued");
});
