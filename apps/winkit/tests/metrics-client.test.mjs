import assert from "node:assert/strict";
import test from "node:test";

// ST7 client window: second_task only within 7d of first dispatch;
// after-window / unknown-window second dispatches emit nothing.
globalThis.localStorage = {
  m: {},
  getItem(k) { return this.m[k] ?? null; },
  setItem(k, v) { this.m[k] = String(v); },
};
const { nextTaskStartMetric, ST7_WINDOW_MS, metricsConsentOn, emitMetric, emitPublicMetric, recordTaskCompleted, secondTaskDone } = await import("../src/lib/metricsClient.ts");
const t0 = 1_700_000_000_000;

test("second_task at exactly +7d qualifies", () => {
  localStorage.m = {};
  assert.equal(nextTaskStartMetric(t0), "first_run");
  assert.equal(nextTaskStartMetric(t0 + ST7_WINDOW_MS), "second_task");
  assert.equal(nextTaskStartMetric(t0 + ST7_WINDOW_MS), null);
});

test("second dispatch after 7d window emits nothing", () => {
  localStorage.m = {};
  assert.equal(nextTaskStartMetric(t0), "first_run");
  assert.equal(nextTaskStartMetric(t0 + ST7_WINDOW_MS + 1), null);
});

test("unknown first-start time (legacy counter) emits nothing", () => {
  localStorage.m = { "winkit-metrics-task-starts": "1" };
  assert.equal(nextTaskStartMetric(t0), null);
});

test("funnel consent defaults off; only explicit 1 opts in", () => {
  localStorage.m = {};
  assert.equal(metricsConsentOn(), false);
  localStorage.m = { "winkit.metrics.consent.v1": "0" };
  assert.equal(metricsConsentOn(), false);
  localStorage.m = { "winkit.metrics.consent.v1": "yes" };
  assert.equal(metricsConsentOn(), false);
  localStorage.m = { "winkit.metrics.consent.v1": "1" };
  assert.equal(metricsConsentOn(), true);
});

test("no funnel fetch without consent (public + daemon paths)", () => {
  localStorage.m = {};
  let fetches = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = () => { fetches++; return Promise.resolve({ ok: true }); };
  try {
    emitPublicMetric({}, "visit");
    emitMetric({}, "online", "first_run");
    assert.equal(fetches, 0);
  } finally { globalThis.fetch = prevFetch; }
});

test("recordTaskCompleted drives secondTaskDone after two successes", () => {
  localStorage.m = {};
  assert.equal(secondTaskDone(), false);
  assert.equal(recordTaskCompleted(), 1);
  assert.equal(secondTaskDone(), false);
  assert.equal(recordTaskCompleted(), 2);
  assert.equal(secondTaskDone(), true);
});
