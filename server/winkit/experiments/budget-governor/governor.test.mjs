import test from "node:test";
import assert from "node:assert/strict";

const g = await import("./governor.ts");

test("no limits means always continue", () => {
  let state = g.createGovernor();
  for (let i = 0; i < 10; i++) state = g.recordTurn(state, { costUsd: 5, inputTokens: 1000, outputTokens: 500, atMs: (i + 1) * 1000 });
  assert.equal(g.evaluate(state).action, "continue");
  assert.equal(g.evaluate(state).status, "ok");
});

test("invalid limits are dropped and warnAt is clamped", () => {
  const limits = g.normalizeLimits({ maxCostUsd: -5, maxInputTokens: NaN, maxWallMs: 0, maxOutputTokens: 100, warnAt: 4 });
  assert.equal(limits.maxCostUsd, undefined);
  assert.equal(limits.maxInputTokens, undefined);
  assert.equal(limits.maxWallMs, undefined);
  assert.equal(limits.maxOutputTokens, 100);
  assert.equal(limits.warnAt, 1);
});

test("warning at the warn threshold, still continuing", () => {
  let state = g.createGovernor({ maxCostUsd: 10, warnAt: 0.8 });
  for (let i = 0; i < 100; i++) state = g.recordTurn(state, { costUsd: 0.085 }); // 85% used, cheap turns
  const decision = g.evaluate(state);
  assert.equal(decision.action, "warn");
  assert.equal(decision.status, "warning");
  assert.match(decision.reason, /near cap: cost/);
});

test("hard cap yields checkpoint exactly once, then stop", () => {
  let state = g.createGovernor({ maxInputTokens: 100 });
  state = g.recordTurn(state, { inputTokens: 100 });
  assert.equal(g.evaluate(state).action, "checkpoint");
  state = g.markCheckpointed(state);
  assert.equal(g.evaluate(state).action, "stop");
  assert.match(g.evaluate(state).reason, /cap reached: input tokens/);
});

test("predicted crossing checkpoints before the cap is reached", () => {
  let state = g.createGovernor({ maxCostUsd: 1 });
  state = g.recordTurn(state, { costUsd: 0.5 }); // ewma = 0.5, remaining = 0.5
  const decision = g.evaluate(state);
  assert.equal(decision.predictedExhaustion, true);
  assert.equal(decision.action, "checkpoint");
  assert.match(decision.reason, /predicted crossing: cost/);
  assert.equal(state.used.costUsd < 1, true, "stop happens before the cap");
});

test("wall-clock cap uses the injected timestamps", () => {
  let state = g.createGovernor({ maxWallMs: 5000 }, 1000);
  state = g.recordTurn(state, { atMs: 3000 });
  assert.equal(g.evaluate(state).action, "continue");
  state = g.recordTurn(state, { atMs: 6000 });
  assert.equal(state.used.wallMs, 5000);
  assert.equal(g.evaluate(state).action, "checkpoint");
  assert.match(g.evaluate(state).reason, /wall/);
});

test("output-token cap is independent of input tokens", () => {
  let state = g.createGovernor({ maxInputTokens: 1000, maxOutputTokens: 50 });
  state = g.recordTurn(state, { inputTokens: 900, outputTokens: 10 });
  assert.equal(g.evaluate(state).action, "warn");
  state = g.recordTurn(state, { inputTokens: 50, outputTokens: 40 });
  assert.equal(g.evaluate(state).action, "checkpoint");
  assert.match(g.evaluate(state).reason, /output tokens/);
});

test("recordTurn is pure (the previous state is not mutated)", () => {
  const state = g.createGovernor({ maxCostUsd: 1 });
  const next = g.recordTurn(state, { costUsd: 0.3, inputTokens: 10 });
  assert.equal(state.used.costUsd, 0);
  assert.equal(state.turns, 0);
  assert.equal(next.used.costUsd, 0.3);
  assert.equal(next.turns, 1);
});

test("EWMA smooths a spike instead of jumping to it", () => {
  let state = g.createGovernor({ maxCostUsd: 10 });
  state = g.recordTurn(state, { costUsd: 0.2 });
  state = g.recordTurn(state, { costUsd: 0.4 });
  assert.ok(Math.abs(state.ewmaCostUsd - (0.4 * 0.4 + 0.6 * 0.2)) < 1e-9);
});

test("negative and junk usage values are floored at zero", () => {
  let state = g.createGovernor({ maxCostUsd: 1 });
  state = g.recordTurn(state, { costUsd: -3, inputTokens: "junk", outputTokens: NaN });
  assert.deepEqual(state.used, { inputTokens: 0, outputTokens: 0, costUsd: 0, wallMs: 0 });
});

test("budget label reflects the configured caps", () => {
  let state = g.createGovernor({ maxCostUsd: 2, maxInputTokens: 1000, maxWallMs: 60_000 });
  state = g.recordTurn(state, { costUsd: 0.5, inputTokens: 250, atMs: 30_000 });
  const label = g.budgetLabel(state);
  assert.match(label, /\$0\.500\/\$2\.00/);
  assert.match(label, /250\/1000 in/);
  assert.match(label, /30s\/60s/);
});
