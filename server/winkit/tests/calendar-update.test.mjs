import test from "node:test";
import assert from "node:assert/strict";
import { createCalendar, calendarTools, zonedLocalToUtcMs } from "../daemon/tools/calendar.mjs";

// Regression (hunt57): update() spread the stored event (with startUtc/
// endUtc) into normalizeEvent, which prefers *Utc over *Local — so
// startLocal/endLocal/durationMs patches were silent no-ops. The
// calendar.manage tool schema exposes only the local forms, so
// rescheduling through the tool never moved the event, and invalid
// local times / DST gaps / end<=start were silently swallowed instead
// of rejected like create() rejects them.

const seed = () => {
  const cal = createCalendar();
  const event = cal.create({
    title: "sync", timeZone: "America/Chicago",
    startLocal: "2026-12-21 09:00", endLocal: "2026-12-21 10:00",
  });
  return { cal, event };
};

test("update with startLocal/endLocal actually reschedules", () => {
  const { cal, event } = seed();
  const moved = cal.update(event.id, { startLocal: "2026-12-22 14:00", endLocal: "2026-12-22 15:30" });
  assert.equal(moved.startUtc, zonedLocalToUtcMs("2026-12-22 14:00", "America/Chicago"));
  assert.equal(moved.endUtc, zonedLocalToUtcMs("2026-12-22 15:30", "America/Chicago"));
  assert.equal(cal.get(event.id).startUtc, moved.startUtc);
});

test("start-only patch moves the event, preserving duration", () => {
  const { cal, event } = seed();
  const moved = cal.update(event.id, { startLocal: "2026-12-23 09:00" });
  assert.equal(moved.startUtc, zonedLocalToUtcMs("2026-12-23 09:00", "America/Chicago"));
  assert.equal(moved.endUtc - moved.startUtc, 3600_000);
  const movedUtc = cal.update(event.id, { startUtc: moved.startUtc + 86400_000 });
  assert.equal(movedUtc.endUtc - movedUtc.startUtc, 3600_000);
});

test("endLocal-only and durationMs patches resize instead of no-oping", () => {
  const { cal, event } = seed();
  const extended = cal.update(event.id, { endLocal: "2026-12-21 11:00" });
  assert.equal(extended.startUtc, event.startUtc);
  assert.equal(extended.endUtc, zonedLocalToUtcMs("2026-12-21 11:00", "America/Chicago"));
  const resized = cal.update(event.id, { durationMs: 30 * 60_000 });
  assert.equal(resized.endUtc - resized.startUtc, 30 * 60_000);
  assert.throws(() => cal.update(event.id, { durationMs: 0 }), /durationMs must be positive/);
  assert.throws(() => cal.update(event.id, { durationMs: -5 }), /durationMs must be positive/);
});

test("invalid reschedule patches are rejected like create, event unchanged", () => {
  const { cal, event } = seed();
  assert.throws(() => cal.update(event.id, { startLocal: "garbage" }), /local time must be/);
  assert.throws(
    () => cal.update(event.id, { startLocal: "2026-12-22 15:00", endLocal: "2026-12-22 14:00" }),
    /event end must be after start/,
  );
  assert.throws(
    () => cal.update(event.id, { startLocal: "2026-03-08 02:30", endLocal: "2026-03-08 03:30" }),
    /DST gap/,
  );
  assert.throws(
    () => cal.update(event.id, { timeZone: "Not/AZone", startLocal: "2026-12-22 14:00" }),
    /timeZone must be an IANA name/,
  );
  assert.equal(cal.get(event.id).startUtc, event.startUtc);
  assert.equal(cal.get(event.id).endUtc, event.endUtc);
});

test("local patch is read in the patched timeZone when one is given", () => {
  const { cal, event } = seed();
  const moved = cal.update(event.id, {
    timeZone: "America/New_York", startLocal: "2026-12-22 14:00", endLocal: "2026-12-22 15:00",
  });
  assert.equal(moved.timeZone, "America/New_York");
  assert.equal(moved.startUtc, zonedLocalToUtcMs("2026-12-22 14:00", "America/New_York"));
});

test("non-time patches and timeZone-only relabel keep the instants", () => {
  const { cal, event } = seed();
  const renamed = cal.update(event.id, { title: "renamed", location: "room 2" });
  assert.equal(renamed.title, "renamed");
  assert.equal(renamed.startUtc, event.startUtc);
  assert.equal(renamed.endUtc, event.endUtc);
  const relabeled = cal.update(event.id, { timeZone: "UTC" });
  assert.equal(relabeled.timeZone, "UTC");
  assert.equal(relabeled.startUtc, event.startUtc);
});

test("calendar.manage update action reschedules via local times", () => {
  const tool = calendarTools()[0];
  const { event } = tool.handler({
    action: "create", title: "sync", timeZone: "America/Chicago",
    startLocal: "2026-12-21 09:00", endLocal: "2026-12-21 10:00",
  });
  const { event: moved } = tool.handler({
    action: "update", id: event.id, startLocal: "2026-12-22 14:00", endLocal: "2026-12-22 15:00",
  });
  assert.equal(moved.startUtc, zonedLocalToUtcMs("2026-12-22 14:00", "America/Chicago"));
});
