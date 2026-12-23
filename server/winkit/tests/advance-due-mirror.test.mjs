import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (CEO1 lane/advance-due-mirror-1052, queued after
// #800): server schedulerTick delegates to advanceDueSchedule — a one-off
// whose runAt already passed with nextRunAt null (daemon down at the due
// time, created late, normalized to null) fires once now and disables.
// The apps tick inlined the loop without that case: it set
// nextRunAt = nextRunAt(schedule, now), which is null for a past runAt,
// marked the store changed, and rewrote scheduler.json every tick
// forever — the one-off never fired and never disabled. Port is
// byte-identical server advanceDueSchedule wired into apps
// schedulerTick, plus createRunSchedule disabled -> nextRunAt null
// parity (apps set a due time on a disabled schedule; server does not).
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-advance-due-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { advanceDueSchedule, createRunSchedule } = daemon;

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const store = () => ({ version: 1, schedules: [], queue: [], updatedAt: NOW });
const sched = (over = {}) => ({
  id: "s-aaaaaa", workspaceId: "default", prompt: "one-off work",
  profileId: null, model: "", runtimePlan: null, priority: 0, deadlineAt: null,
  everyMinutes: null, dailyAt: null, cron: null, runAt: null, timeZone: null,
  enabled: true, createdAt: NOW, updatedAt: NOW, nextRunAt: null,
  lastRunAt: null, lastRunId: null, lastStatus: null, ...over,
});

test("apps advanceDueSchedule: past one-off with null nextRunAt fires once and disables", () => {
  assert.equal(typeof advanceDueSchedule, "function");
  const s = store();
  const once = sched({ runAt: NOW - 60_000, nextRunAt: null });
  s.schedules.push(once);
  assert.equal(advanceDueSchedule(s, once, NOW), true);
  assert.equal(s.queue.length, 1, "past one-off enqueues instead of spinning on null");
  assert.equal(s.queue[0].scheduleId, once.id);
  assert.equal(s.queue[0].status, "queued");
  assert.equal(once.enabled, false, "one-off disables after firing");
  assert.equal(once.nextRunAt, null);
  assert.equal(advanceDueSchedule(s, once, NOW), false, "disabled one-off never refires");
  assert.equal(s.queue.length, 1);
});

test("apps advanceDueSchedule: queue-full past one-off is not consumed, fires when room frees", () => {
  const s = store();
  for (let i = 0; i < 50; i++) {
    s.queue.push({ id: "q-" + String(i).padStart(6, "0"), workspaceId: "default", scheduleId: null, status: "queued" });
  }
  const once = sched({ runAt: NOW - 60_000, nextRunAt: null });
  s.schedules.push(once);
  advanceDueSchedule(s, once, NOW);
  assert.equal(s.queue.length, 50, "full queue enqueues nothing");
  assert.equal(once.enabled, true, "full queue must not consume the one-off");
  assert.equal(once.nextRunAt, null, "still due for the next tick");
  s.queue.length = 0;
  assert.equal(advanceDueSchedule(s, once, NOW), true);
  assert.equal(s.queue.length, 1);
  assert.equal(once.enabled, false);
});

test("apps advanceDueSchedule: future one-off and recurring null nextRunAt arm without firing", () => {
  const s = store();
  const once = sched({ runAt: NOW + 3_600_000, nextRunAt: null });
  assert.equal(advanceDueSchedule(s, once, NOW), true);
  assert.equal(once.nextRunAt, NOW + 3_600_000);
  assert.equal(once.enabled, true);
  const rec = sched({ id: "s-bbbbbb", everyMinutes: 30, nextRunAt: null });
  assert.equal(advanceDueSchedule(s, rec, NOW), true);
  assert.equal(rec.nextRunAt, NOW + 30 * 60_000);
  assert.equal(s.queue.length, 0, "arming never enqueues");
});

test("apps advanceDueSchedule: due recurring enqueues and advances; not-due/disabled untouched", () => {
  const s = store();
  const rec = sched({ everyMinutes: 30, nextRunAt: NOW - 1 });
  assert.equal(advanceDueSchedule(s, rec, NOW), true);
  assert.equal(s.queue.length, 1);
  assert.equal(rec.nextRunAt, NOW + 30 * 60_000);
  assert.equal(rec.enabled, true);
  const later = sched({ id: "s-cccccc", everyMinutes: 30, nextRunAt: NOW + 60_000 });
  assert.equal(advanceDueSchedule(s, later, NOW), false);
  assert.equal(later.nextRunAt, NOW + 60_000);
  const off = sched({ id: "s-dddddd", runAt: NOW - 60_000, nextRunAt: null, enabled: false });
  assert.equal(advanceDueSchedule(s, off, NOW), false);
  assert.equal(s.queue.length, 1, "disabled schedule never fires");
  assert.equal(advanceDueSchedule(s, null, NOW), false);
});

test("apps createRunSchedule: disabled schedule is created with nextRunAt null", () => {
  const created = createRunSchedule("default", { prompt: "later", everyMinutes: 60, enabled: false }, NOW);
  assert.equal(created.enabled, false);
  assert.equal(created.nextRunAt, null, "disabled schedule carries no due time (server parity)");
});
