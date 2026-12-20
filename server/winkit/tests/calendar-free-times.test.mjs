import test from "node:test";
import assert from "node:assert/strict";
import { createCalendar, calendarTools } from "../daemon/tools/calendar.mjs";

// Regression (hunt51): findFreeTimes validated the window/duration but not
// stepMs or finiteness, so stepMs 0/negative (reachable through the
// calendar.manage tool input, which passes extra fields through) looped
// forever, and a tiny step over a wide window built an unbounded slot
// array — a hung/OOM daemon from one tool call.

test("findFreeTimes rejects non-finite window, duration, and step", () => {
  const cal = createCalendar();
  const base = { fromUtc: 0, toUtc: 3600_000, durationMs: 1800_000 };
  assert.throws(() => cal.findFreeTimes({ ...base, stepMs: NaN }), /invalid free-time window/);
  assert.throws(() => cal.findFreeTimes({ ...base, toUtc: Infinity }), /invalid free-time window/);
  assert.throws(() => cal.findFreeTimes({ ...base, fromUtc: -Infinity }), /invalid free-time window/);
  assert.throws(() => cal.findFreeTimes({ ...base, durationMs: Infinity }), /invalid free-time window/);
  assert.throws(() => cal.findFreeTimes({ ...base, stepMs: Infinity }), /invalid free-time window/);
});

test("findFreeTimes rejects zero and negative stepMs instead of hanging", () => {
  const cal = createCalendar();
  const base = { fromUtc: 0, toUtc: 3600_000, durationMs: 1800_000 };
  assert.throws(() => cal.findFreeTimes({ ...base, stepMs: 0 }), /invalid free-time window/);
  assert.throws(() => cal.findFreeTimes({ ...base, stepMs: -900_000 }), /invalid free-time window/);
  const tool = calendarTools()[0];
  assert.throws(
    () => tool.handler({ action: "free", ...base, stepMs: 0 }),
    /invalid free-time window/,
  );
});

test("findFreeTimes caps candidate count and names the count", () => {
  const cal = createCalendar();
  // 1ms step over one day is ~86.4M candidates.
  assert.throws(
    () => cal.findFreeTimes({ fromUtc: 0, toUtc: 86_400_000, durationMs: 60_000, stepMs: 1 }),
    /free-time window too large: \d+ candidates exceeds 1000/,
  );
  // Exactly at the cap still works (default 15m step, ~10.4 days).
  const stepMs = 15 * 60_000;
  const slots = cal.findFreeTimes({
    fromUtc: 0,
    toUtc: 1000 * stepMs,
    durationMs: stepMs,
    stepMs,
    zones: [],
  });
  assert.equal(slots.length, 1000);
});

test("findFreeTimes validates zones up front and caps their count", () => {
  const cal = createCalendar();
  const base = { fromUtc: 0, toUtc: 3600_000, durationMs: 1800_000 };
  assert.throws(() => cal.findFreeTimes({ ...base, zones: "UTC" }), /zones must be an array/);
  assert.throws(() => cal.findFreeTimes({ ...base, zones: ["Not/AZone"] }), /timeZone must be an IANA name/);
  assert.throws(
    () => cal.findFreeTimes({ ...base, zones: Array(9).fill("UTC") }),
    /at most 8 zones/,
  );
});

test("findFreeTimes normal window unchanged", () => {
  const cal = createCalendar();
  cal.create({ title: "busy", timeZone: "UTC", startUtc: 900_000, endUtc: 1800_000 });
  const slots = cal.findFreeTimes({ fromUtc: 0, toUtc: 3600_000, durationMs: 1800_000 });
  assert.deepEqual(slots.map((s) => s.startUtc), [1800_000]);
  assert.equal(slots[0].local.UTC.start, "1970-01-01 00:30");
});
