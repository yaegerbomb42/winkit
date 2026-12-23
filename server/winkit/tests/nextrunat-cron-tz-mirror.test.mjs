import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (CEO1 lane/nextrunat-cron-tz-1020, queued after
// #794): server daemon schedules support four timing modes — everyMinutes,
// dailyAt, cron (5-field) and one-off runAt — with an optional IANA
// timeZone for daily/cron wall-clock semantics (DST gap skipped, never
// fired shifted). The apps daemon only knew everyMinutes + local dailyAt:
// a cron/runAt/timeZone schedule created on the server (or synced in
// scheduler.json) was rejected on create/update in apps, dropped by
// normalizeSchedulerStore on read, and a dailyAt+timeZone schedule fired
// at daemon-local time instead of the named zone. Port is byte-identical
// server computation (parseCron/canonicalTimeZone/nextCronRun/nextRunAt)
// wired into apps normalize/store/update/enqueue (one-off disables).
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-nextrunat-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { normalizeScheduleInput, nextRunAt, normalizeSchedulerStore, enqueueScheduleRun } = daemon;

test("apps nextRunAt: cron fires at wall time in named timeZone", () => {
  assert.equal(typeof daemon.parseCron, "function");
  assert.equal(typeof daemon.nextCronRun, "function");
  assert.equal(typeof daemon.canonicalTimeZone, "function");
  // 2026-01-15T12:00Z = 06:00 CST; next 09:00 America/Chicago = 15:00Z.
  assert.equal(
    nextRunAt({ cron: "0 9 * * *", timeZone: "America/Chicago" }, Date.UTC(2026, 0, 15, 12, 0)),
    Date.UTC(2026, 0, 15, 15, 0),
  );
  // Weekday cron strictly after `from`: Fri 2026-01-16 15:00Z is exactly
  // 09:00 CST, so next Mon-Fri 09:00 is Mon 2026-01-19 15:00Z.
  assert.equal(
    nextRunAt({ cron: "0 9 * * 1-5", timeZone: "America/Chicago" }, Date.UTC(2026, 0, 16, 15, 0)),
    Date.UTC(2026, 0, 19, 15, 0),
  );
});

test("apps nextRunAt: cron spring-forward gap is skipped, not shifted", () => {
  // 2026-03-08 02:30 does not exist in America/Chicago (DST starts);
  // next real 02:30 is 2026-03-09 02:30 CDT = 07:30Z.
  assert.equal(
    nextRunAt({ cron: "30 2 * * *", timeZone: "America/Chicago" }, Date.UTC(2026, 2, 7, 12, 0)),
    Date.UTC(2026, 2, 9, 7, 30),
  );
});

test("apps nextRunAt: dailyAt honors timeZone; runAt is one-off", () => {
  // 2026-01-15T12:00Z = 07:00 EST; next 09:00 America/New_York = 14:00Z.
  assert.equal(
    nextRunAt({ dailyAt: "09:00", timeZone: "America/New_York" }, Date.UTC(2026, 0, 15, 12, 0)),
    Date.UTC(2026, 0, 15, 14, 0),
  );
  const at = Date.UTC(2026, 0, 20, 0, 0);
  assert.equal(nextRunAt({ runAt: at }, at - 1000), at);
  assert.equal(nextRunAt({ runAt: at }, at), null, "past one-off never refires");
});

test("apps normalizeScheduleInput: cron/runAt/timeZone accepted, invalid rejected", () => {
  const cron = normalizeScheduleInput({ prompt: "x", cron: "0  9 * * 1-5", timeZone: "America/Chicago" });
  assert.equal(cron.cron, "0 9 * * 1-5");
  assert.equal(cron.timeZone, "America/Chicago");
  assert.equal(cron.dailyAt, null);
  assert.equal(cron.everyMinutes, null);
  const once = normalizeScheduleInput({ prompt: "x", runAt: 1234567890000 });
  assert.equal(once.runAt, 1234567890000);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", cron: "not cron" }), /cron/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", dailyAt: "09:00", timeZone: "Mars/Olympus" }), /timeZone/);
  assert.throws(() => normalizeScheduleInput({ prompt: "x", cron: "0 9 * * *", dailyAt: "09:00" }), /exactly one/);
});

test("apps normalizeSchedulerStore: cron/timeZone schedule survives read", () => {
  const now = Date.UTC(2026, 0, 15, 12, 0);
  const store = normalizeSchedulerStore({
    version: 1, queue: [], updatedAt: now,
    schedules: [{
      id: "s-aaaaaa", workspaceId: "default", prompt: "cron work",
      cron: "0 9 * * *", timeZone: "America/Chicago", enabled: true,
      createdAt: now, updatedAt: now, nextRunAt: null,
    }, {
      id: "s-bbbbbb", workspaceId: "default", prompt: "one off",
      runAt: now + 3600000, enabled: true,
      createdAt: now, updatedAt: now, nextRunAt: now + 3600000,
    }],
  }, now);
  assert.equal(store.schedules.length, 2, "cron/runAt schedules are not dropped");
  assert.equal(store.schedules[0].cron, "0 9 * * *");
  assert.equal(store.schedules[0].timeZone, "America/Chicago");
  assert.equal(store.schedules[0].nextRunAt, Date.UTC(2026, 0, 15, 15, 0));
  assert.equal(store.schedules[1].runAt, now + 3600000);
});

test("apps enqueueScheduleRun: one-off disables after enqueue", () => {
  const now = Date.UTC(2026, 0, 15, 12, 0);
  const store = { version: 1, schedules: [], queue: [], updatedAt: now };
  const schedule = {
    id: "s-cccccc", workspaceId: "default", prompt: "once",
    runAt: now, enabled: true, nextRunAt: now,
  };
  const item = enqueueScheduleRun(store, schedule, now);
  assert.ok(item, "one-off enqueued");
  assert.equal(schedule.enabled, false, "one-off fires once");
  assert.equal(schedule.nextRunAt, null);
});
