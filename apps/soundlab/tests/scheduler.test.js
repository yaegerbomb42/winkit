import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  computeStepTimes, shouldSchedule, stepDurationSeconds, stepInBar,
  stepTimeSeconds, swingDelaySeconds,
} from "../src/scheduler.js";

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

describe("step duration", () => {
  test("16th notes: 120bpm -> 0.125s, 60 -> 0.25s, 200 -> 0.075s", () => {
    assert.ok(approx(stepDurationSeconds(120), 0.125));
    assert.ok(approx(stepDurationSeconds(60), 0.25));
    assert.ok(approx(stepDurationSeconds(200), 0.075));
  });

  test("bpm is clamped to the 60..200 transport range", () => {
    assert.ok(approx(stepDurationSeconds(30), 0.25));
    assert.ok(approx(stepDurationSeconds(999), 0.075));
  });
});

describe("swing", () => {
  test("no swing -> no delay anywhere", () => {
    for (let s = 0; s < 16; s++) assert.equal(swingDelaySeconds(s, 120, 0), 0);
  });

  test("odd steps delayed, even steps on the grid", () => {
    // 50% swing at 120bpm delays odd 16ths by half a step (0.0625s).
    assert.equal(swingDelaySeconds(0, 120, 0.5), 0);
    assert.ok(approx(swingDelaySeconds(1, 120, 0.5), 0.0625));
    assert.equal(swingDelaySeconds(2, 120, 0.5), 0);
    assert.ok(approx(swingDelaySeconds(3, 120, 0.5), 0.0625));
    assert.ok(approx(swingDelaySeconds(15, 120, 0.6), 0.075));
  });

  test("swing amount is clamped to 0..0.6", () => {
    assert.ok(approx(swingDelaySeconds(1, 120, 5), 0.075));
    assert.equal(swingDelaySeconds(1, 120, -1), 0);
  });
});

describe("step times", () => {
  test("straight timing is evenly spaced", () => {
    const times = computeStepTimes({ startTime: 1, fromStep: 0, count: 4, bpm: 120, swing: 0 });
    assert.deepEqual(times.map((t) => t.step), [0, 1, 2, 3]);
    assert.ok(approx(times[0].time, 1));
    assert.ok(approx(times[1].time, 1.125));
    assert.ok(approx(times[3].time, 1.375));
  });

  test("swung timing pushes odd steps late but keeps bar length", () => {
    const times = computeStepTimes({ startTime: 0, fromStep: 0, count: 16, bpm: 120, swing: 0.5 });
    assert.ok(approx(times[1].time, 0.125 + 0.0625));
    assert.ok(approx(times[2].time, 0.25));
    assert.ok(approx(times[15].time, 15 * 0.125 + 0.0625));
    // Step 16 (next bar downbeat) lands exactly on the bar boundary.
    assert.ok(approx(stepTimeSeconds(0, 16, 120, 0.5), 2));
  });

  test("times are strictly monotonic even with max swing", () => {
    const times = computeStepTimes({ startTime: 0, fromStep: 0, count: 64, bpm: 200, swing: 0.6 });
    for (let i = 1; i < times.length; i++) assert.ok(times[i].time > times[i - 1].time, `step ${i}`);
  });

  test("wraps steps into the bar and tracks absolute position", () => {
    const times = computeStepTimes({ startTime: 0, fromStep: 14, count: 4, bpm: 120, swing: 0 });
    assert.deepEqual(times.map((t) => t.step), [14, 15, 0, 1]);
    assert.deepEqual(times.map((t) => t.absoluteStep), [14, 15, 16, 17]);
    assert.equal(stepInBar(32), 0);
    assert.equal(stepInBar(-1), 15);
  });

  test("count 0 yields no times", () => {
    assert.deepEqual(computeStepTimes({ count: 0 }), []);
  });
});

describe("look-ahead predicate", () => {
  test("schedules only within the look-ahead window", () => {
    assert.ok(shouldSchedule(1.05, 1.0, 0.12));
    assert.ok(!shouldSchedule(1.2, 1.0, 0.12));
    assert.ok(shouldSchedule(0.5, 1.0, 0.12), "overdue steps always schedule");
  });
});
