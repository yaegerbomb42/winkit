import test from "node:test";
import assert from "node:assert/strict";

// Mini-skydive computer stage: watch (cursor ring + click ripple, clicks
// honestly NOT sent) -> dive in (POST /hitl/takeover, real input reaches
// the screen) -> hand back. Latency chip is the measured daemon-check
// round-trip only; input latency is never claimed.
const m = await import("../src/lib/screenStage.ts");

test("stage mode: no screen / connecting / watching / controlling", () => {
  assert.equal(m.stageMode({ hasScreen: false, frameLoaded: false, humanControl: false }).mode, "none");
  assert.equal(m.stageMode({ hasScreen: true, frameLoaded: false, humanControl: false }).mode, "connecting");
  const watch = m.stageMode({ hasScreen: true, frameLoaded: true, humanControl: false });
  assert.equal(watch.mode, "watching");
  assert.match(watch.chip, /Agent is driving/);
  assert.match(watch.hint, /clicks aren.t sent/i);
  assert.equal(watch.inputReachesScreen, false);
  const dive = m.stageMode({ hasScreen: true, frameLoaded: true, humanControl: true });
  assert.equal(dive.mode, "controlling");
  assert.match(dive.chip, /You have control/);
  assert.equal(dive.inputReachesScreen, true);
  for (const s of [watch, dive]) assert.doesNotMatch(s.chip + s.hint, /\bVM\b/);
});

test("latency chip: median of fresh samples, honest label, stale/invalid -> null", () => {
  const now = 100_000;
  const chip = m.latencyChip([
    { ms: 80, at: now - 1000 }, { ms: 120, at: now - 2000 }, { ms: 90, at: now - 3000 },
  ], now);
  assert.equal(chip.medianMs, 90);
  assert.match(chip.label, /daemon check ~90 ms/);
  assert.match(chip.note, /input latency not measured/i);
  assert.equal(m.latencyChip([{ ms: 80, at: now - 60_000 }], now), null);
  assert.equal(m.latencyChip([{ ms: -5, at: now }, { ms: NaN, at: now }], now), null);
  assert.equal(m.latencyChip([], now), null);
  assert.equal(m.latencyChip(null, now), null);
});

test("pointer percent clamps and rejects invalid geometry", () => {
  assert.deepEqual(m.pointerPct(50, 25, 200, 100), { x: 25, y: 25 });
  assert.deepEqual(m.pointerPct(-10, 999, 200, 100), { x: 0, y: 100 });
  assert.equal(m.pointerPct(1, 1, 0, 100), null);
  assert.equal(m.pointerPct(NaN, 1, 200, 100), null);
});

test("ripples prune by ttl and cap", () => {
  const now = 10_000;
  const rs = Array.from({ length: 9 }, (_, i) => ({ id: i, x: 1, y: 2, at: now - i * 10 }));
  const kept = m.pruneRipples(rs, now);
  assert.ok(kept.length <= 6);
  assert.equal(m.pruneRipples([{ id: 1, x: 0, y: 0, at: now - 5000 }], now).length, 0);
  assert.deepEqual(m.pruneRipples(null, now), []);
});
