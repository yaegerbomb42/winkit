import test from "node:test";
import assert from "node:assert/strict";

// Receipt scrubber: scrub through the latest run's measured turns; each
// point carries cumulative tokens/cost/tools/errors up to that turn.
// Unpriced turns stay unpriced (cumCostUsd null until a priced turn lands,
// never $0); elapsed is null when timestamps are missing, never estimated.
const r = await import("../src/lib/runReceipt.ts");

const T0 = 1_700_000_000_000;
const user = (at = T0) => ({ kind: "user", at, text: "do the thing" });
const turn = (model, inputTokens, outputTokens, at, extra = {}) => ({
  kind: "assistant",
  at,
  turn: { provider: extra.provider ?? null, model, tokens: inputTokens + outputTokens, inputTokens, outputTokens },
});

test("scrub: one point per measured turn, cumulative tokens/cost/elapsed", () => {
  const entries = [
    user(T0),
    turn("claude-sonnet-4", 100_000, 10_000, T0 + 30_000), // $0.45
    { kind: "bash", at: T0 + 40_000 },
    turn("claude-sonnet-4", 100_000, 10_000, T0 + 90_000), // +$0.45
    { kind: "error", at: T0 + 95_000, err: true },
    turn("claude-haiku-4", 1_000_000, 0, T0 + 120_000), // +$1
  ];
  const pts = r.buildReceiptScrub(entries);
  assert.equal(pts.length, 3);
  assert.deepEqual(pts.map((p) => p.turn), [1, 2, 3]);
  assert.equal(pts[0].cumTokens, 110_000);
  assert.equal(pts[0].turnTokens, 110_000);
  assert.ok(Math.abs(pts[0].cumCostUsd - 0.45) < 1e-9);
  assert.equal(pts[0].elapsedMs, 30_000);
  assert.equal(pts[0].toolCalls, 0);
  assert.equal(pts[1].cumTokens, 220_000);
  assert.ok(Math.abs(pts[1].cumCostUsd - 0.9) < 1e-9);
  assert.equal(pts[1].toolCalls, 1);
  assert.equal(pts[1].errors, 0);
  assert.equal(pts[2].cumTokens, 1_220_000);
  assert.ok(Math.abs(pts[2].cumCostUsd - 1.9) < 1e-9);
  assert.equal(pts[2].errors, 1);
  assert.equal(pts[2].elapsedMs, 120_000);
  assert.equal(pts[2].label, "claude-haiku-4");
  // Final point agrees with the receipt totals.
  const receipt = r.buildRunReceipt(entries);
  assert.equal(pts[2].cumTokens, receipt.totalTokens);
  assert.ok(Math.abs(pts[2].cumCostUsd - receipt.costUsd) < 1e-9);
});

test("scrub: unpriced turns keep cumCostUsd null until a priced turn; counted", () => {
  const entries = [
    user(T0),
    turn("mystery-model-9000", 500, 500, T0 + 5_000),
    turn("claude-haiku-4", 1_000_000, 0, T0 + 9_000),
  ];
  const pts = r.buildReceiptScrub(entries);
  assert.equal(pts[0].cumCostUsd, null);
  assert.equal(pts[0].unknownCostTurns, 1);
  assert.ok(Math.abs(pts[1].cumCostUsd - 1) < 1e-9);
  assert.equal(pts[1].unknownCostTurns, 1);
});

test("scrub: latest run only; no measured turns -> empty; missing at -> elapsed null", () => {
  assert.deepEqual(r.buildReceiptScrub(null), []);
  assert.deepEqual(r.buildReceiptScrub([user(T0), { kind: "bash", at: T0 + 1 }]), []);
  const pts = r.buildReceiptScrub([
    user(T0), turn("claude-haiku-4", 10, 5, T0 + 1_000),
    { kind: "user", text: "again" }, // no timestamp
    { kind: "assistant", turn: { model: "claude-haiku-4", inputTokens: 10, outputTokens: 5 } },
  ]);
  assert.equal(pts.length, 1);
  assert.equal(pts[0].elapsedMs, null);
  assert.equal(pts[0].at, null);
});

test("scrub: provider-prefixed label matches receipt rows", () => {
  const pts = r.buildReceiptScrub([
    user(T0),
    turn("llama3.1", 10, 5, T0 + 1_000, { provider: "ollama" }),
  ]);
  assert.equal(pts[0].label, "ollama/llama3.1");
  assert.equal(pts[0].freeLocal, true);
  assert.equal(pts[0].cumCostUsd, 0);
});
