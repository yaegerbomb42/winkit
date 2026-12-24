import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const s = await import("../src/lib/watcherSchedule.ts");

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const watcher = (over = {}) => ({
  enabled: true,
  checkEveryMinutes: 15,
  cooldownMinutes: 60,
  lastCheckedAt: NOW - 5 * MIN,
  lastFiredAt: null,
  lastError: null,
  ...over,
});

test("clamps mirror daemon bounds, non-finite falls back to defaults", () => {
  assert.equal(s.clampCheckEvery(0), 1);
  assert.equal(s.clampCheckEvery(99999), 1440);
  assert.equal(s.clampCheckEvery(14.6), 15);
  assert.equal(s.clampCheckEvery(NaN), 15);
  assert.equal(s.clampCooldown(-5), 0);
  assert.equal(s.clampCooldown(99999), 10080);
  assert.equal(s.clampCooldown(Infinity), 60);
});

test("formatMinutes: m/h/d/none", () => {
  assert.equal(s.formatMinutes(0), "none");
  assert.equal(s.formatMinutes(15), "15m");
  assert.equal(s.formatMinutes(240), "4h");
  assert.equal(s.formatMinutes(1440), "1d");
  assert.equal(s.formatMinutes(90), "90m");
});

test("nextCheckAt: lastChecked + interval; never-checked due now; paused null", () => {
  assert.equal(s.nextCheckAt(watcher(), NOW), NOW + 10 * MIN);
  assert.equal(s.nextCheckAt(watcher({ lastCheckedAt: null }), NOW), NOW);
  assert.equal(s.nextCheckAt(watcher({ enabled: false }), NOW), null);
  // Overdue stays in the past so the UI can say "due now", not a fake future.
  assert.equal(s.nextCheckAt(watcher({ lastCheckedAt: NOW - 60 * MIN }), NOW), NOW - 45 * MIN);
});

test("cooldownUntil only while cooling", () => {
  assert.equal(s.cooldownUntil(watcher({ lastFiredAt: NOW - 10 * MIN }), NOW), NOW + 50 * MIN);
  assert.equal(s.cooldownUntil(watcher({ lastFiredAt: NOW - 61 * MIN }), NOW), null);
  assert.equal(s.cooldownUntil(watcher({ lastFiredAt: NOW - 10 * MIN, cooldownMinutes: 0 }), NOW), null);
  assert.equal(s.cooldownUntil(watcher(), NOW), null);
});

test("watcherStatus precedence: paused > error > cooling > due > waiting", () => {
  assert.equal(s.watcherStatus(watcher({ enabled: false, lastError: "x" }), NOW).state, "paused");
  const err = s.watcherStatus(watcher({ lastError: "boom", lastFiredAt: NOW - MIN }), NOW);
  assert.equal(err.state, "error");
  assert.equal(err.nextCheckAt, NOW + 10 * MIN); // still scheduled despite error
  assert.equal(s.watcherStatus(watcher({ lastFiredAt: NOW - MIN }), NOW).state, "cooling");
  assert.equal(s.watcherStatus(watcher({ lastCheckedAt: NOW - 20 * MIN }), NOW).state, "due");
  assert.equal(s.watcherStatus(watcher({ lastCheckedAt: null }), NOW).state, "due");
  const waiting = s.watcherStatus(watcher(), NOW);
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.label, "Watching");
});

test("presetOptions always includes current value, sorted, deduped", () => {
  assert.deepEqual(s.presetOptions(s.CHECK_PRESETS, 15), [5, 15, 30, 60, 240, 1440]);
  assert.deepEqual(s.presetOptions(s.CHECK_PRESETS, 45), [5, 15, 30, 45, 60, 240, 1440]);
  assert.deepEqual(s.presetOptions(s.COOLDOWN_PRESETS, 0), [0, 15, 60, 240, 1440]);
});
