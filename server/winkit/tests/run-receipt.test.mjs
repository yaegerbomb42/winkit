import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const r = await import("../src/lib/runReceipt.ts");

const T0 = 1_700_000_000_000;
const user = (at = T0) => ({ kind: "user", at, text: "do the thing" });
const turn = (model, inputTokens, outputTokens, extra = {}) => ({
  kind: "assistant",
  at: T0 + 60_000,
  turn: { provider: extra.provider ?? null, model, tokens: inputTokens + outputTokens, inputTokens, outputTokens },
  ...extra.entry,
});

/* ── segmentation ── */

test("segment: latest run starts at the last user prompt", () => {
  const entries = [user(T0), turn("claude-sonnet-4", 100, 50), user(T0 + 10_000), turn("claude-haiku-4", 10, 5)];
  const seg = r.latestRunEntries(entries);
  assert.equal(seg.length, 2);
  assert.equal(seg[0].kind, "user");
  const receipt = r.buildRunReceipt(entries);
  assert.equal(receipt.turns, 1);
  assert.equal(receipt.models[0].model, "claude-haiku-4");
});

test("segment: no user entry → whole list; junk input → empty", () => {
  assert.equal(r.latestRunEntries([turn("claude-haiku-4", 1, 1)]).length, 1);
  assert.deepEqual(r.latestRunEntries(null), []);
  assert.deepEqual(r.latestRunEntries(undefined), []);
  assert.deepEqual(r.latestRunEntries([null, undefined]), []);
});

/* ── empty / unmeasured runs ── */

test("receipt: null when nothing was measured", () => {
  assert.equal(r.buildRunReceipt([]), null);
  assert.equal(r.buildRunReceipt(null), null);
  assert.equal(r.buildRunReceipt([user()]), null);
  assert.equal(r.buildRunReceipt([user(), { kind: "bash", at: T0 + 1 }, { kind: "assistant", at: T0 + 2 }]), null);
  assert.equal(r.buildRunReceipt([user(), { kind: "assistant", turn: { model: "" } }]), null);
});

/* ── aggregation ── */

test("receipt: tokens, cost, tools, errors, duration from real entries", () => {
  const entries = [
    user(T0),
    turn("claude-sonnet-4", 100_000, 10_000), // $3/M in, $15/M out → 0.30 + 0.15
    { kind: "bash", at: T0 + 70_000 },
    { kind: "file", at: T0 + 80_000 },
    { kind: "error", at: T0 + 90_000, err: true },
    { ...turn("claude-sonnet-4", 100_000, 10_000), at: T0 + 192_000 },
  ];
  const receipt = r.buildRunReceipt(entries);
  assert.equal(receipt.turns, 2);
  assert.equal(receipt.inputTokens, 200_000);
  assert.equal(receipt.outputTokens, 20_000);
  assert.equal(receipt.totalTokens, 220_000);
  assert.equal(receipt.splitKnown, true);
  assert.ok(Math.abs(receipt.costUsd - 0.9) < 1e-9);
  assert.equal(receipt.knownCostTurns, 2);
  assert.equal(receipt.unknownCostTurns, 0);
  assert.equal(receipt.toolCalls, 2);
  assert.equal(receipt.errors, 1);
  assert.equal(receipt.startedAt, T0);
  assert.equal(receipt.durationMs, 192_000);
  assert.equal(receipt.models.length, 1);
  assert.equal(receipt.models[0].sharePct, 100);
});

test("receipt: multi-model mix shares by tokens, largest first", () => {
  const entries = [
    user(),
    turn("claude-opus-4-1", 60_000, 15_000), // 75k
    turn("deepseek-chat", 20_000, 5_000, { provider: "deepseek" }), // 25k
    turn("deepseek-chat", 0, 0, { provider: "deepseek" }),
  ];
  const receipt = r.buildRunReceipt(entries);
  assert.equal(receipt.models.length, 2);
  assert.equal(receipt.models[0].model, "claude-opus-4-1");
  assert.equal(receipt.models[0].sharePct, 75);
  assert.equal(receipt.models[1].label, "deepseek/deepseek-chat");
  assert.equal(receipt.models[1].sharePct, 25);
  assert.equal(receipt.models[1].turns, 2);
});

test("receipt: provider prefix not duplicated when model id carries it", () => {
  const receipt = r.buildRunReceipt([user(), turn("groq/gpt-oss-120b", 100, 50, { provider: "groq" })]);
  assert.equal(receipt.models[0].label, "groq/gpt-oss-120b");
});

/* ── cost honesty ── */

test("receipt: free/local turns are $0 honestly, counted separately", () => {
  const entries = [user(), turn("llama3.1:8b", 5_000, 1_000, { provider: "ollama" }), turn("some-model:free", 2_000, 500)];
  const receipt = r.buildRunReceipt(entries);
  assert.equal(receipt.costUsd, 0);
  assert.equal(receipt.freeLocalTurns, 2);
  assert.equal(receipt.unknownCostTurns, 0);
  assert.equal(receipt.models.every((m) => m.costUsd === 0), true);
});

test("receipt: unknown price excluded from $, never $0", () => {
  const entries = [user(), turn("mystery-model-x", 10_000, 2_000), turn("claude-haiku-4", 1_000_000, 0)];
  const receipt = r.buildRunReceipt(entries);
  assert.equal(receipt.unknownCostTurns, 1);
  assert.equal(receipt.knownCostTurns, 1);
  assert.ok(Math.abs(receipt.costUsd - 1) < 1e-9); // haiku $1/M in only
  const mystery = receipt.models.find((m) => m.model === "mystery-model-x");
  assert.equal(mystery.costUsd, null);
  assert.equal(mystery.unknownCostTurns, 1);
});

test("receipt: all turns unpriced → costUsd null, headline says unknown", () => {
  const receipt = r.buildRunReceipt([user(), turn("mystery-model-x", 10_000, 2_000)]);
  assert.equal(receipt.costUsd, null);
  assert.match(r.receiptHeadline(receipt), /^cost unknown · /);
});

test("receipt: token total without split counts tokens but cannot price", () => {
  const entries = [user(), { kind: "assistant", at: T0 + 5_000, turn: { provider: null, model: "claude-sonnet-4", tokens: 4_200 } }];
  const receipt = r.buildRunReceipt(entries);
  assert.equal(receipt.totalTokens, 4_200);
  assert.equal(receipt.splitKnown, false);
  assert.equal(receipt.costUsd, null);
  assert.equal(receipt.unknownCostTurns, 1);
});

/* ── duration ── */

test("receipt: duration null without timestamps; running uses now", () => {
  const noTimes = [{ kind: "user" }, { kind: "assistant", turn: { model: "claude-haiku-4", inputTokens: 10, outputTokens: 5 } }];
  assert.equal(r.buildRunReceipt(noTimes).durationMs, null);

  const live = r.buildRunReceipt([user(T0), turn("claude-haiku-4", 10, 5)], { running: true, now: T0 + 45_000 });
  assert.equal(live.durationMs, 45_000);

  const backwards = r.buildRunReceipt([user(T0 + 10_000), { ...turn("claude-haiku-4", 10, 5), at: T0 }]);
  assert.equal(backwards.durationMs, null);
});

/* ── formatting ── */

test("formatTokens: compact, calm", () => {
  assert.equal(r.formatTokens(0), "0");
  assert.equal(r.formatTokens(999), "999");
  assert.equal(r.formatTokens(4_200), "4.2k");
  assert.equal(r.formatTokens(4_000), "4k");
  assert.equal(r.formatTokens(128_400), "128k");
  assert.equal(r.formatTokens(1_240_000), "1.24M");
  assert.equal(r.formatTokens(-5), "0");
  assert.equal(r.formatTokens(Number.NaN), "0");
});

test("formatRunDuration: seconds, minutes, hours, unmeasured", () => {
  assert.equal(r.formatRunDuration(0), "0s");
  assert.equal(r.formatRunDuration(42_000), "42s");
  assert.equal(r.formatRunDuration(192_000), "3m 12s");
  assert.equal(r.formatRunDuration(3_840_000), "1h 04m");
  assert.equal(r.formatRunDuration(null), "—");
  assert.equal(r.formatRunDuration(undefined), "—");
  assert.equal(r.formatRunDuration(-1), "—");
});

test("headline + text: measured parts only, honesty notes kept", () => {
  const entries = [
    user(T0),
    { kind: "bash", at: T0 + 1_000 },
    turn("claude-sonnet-4", 100_000, 10_000),
    { ...turn("mystery-model-x", 1_000, 500), at: T0 + 192_000 },
  ];
  const receipt = r.buildRunReceipt(entries);
  assert.equal(r.receiptHeadline(receipt), "$0.45 · 112k tok · 3m 12s · 2 turns");
  assert.equal(r.receiptHeadline(receipt, { showCost: false }), "112k tok · 3m 12s · 2 turns");
  const text = r.receiptText(receipt);
  assert.match(text, /Winkit run receipt/);
  assert.match(text, /in 101,000 · out 10,500 tok/);
  assert.match(text, /1 tool call/);
  assert.match(text, /- claude-sonnet-4 — 99% · 110k tok · 1 turn · \$0\.45/);
  assert.match(text, /cost unknown/);
  assert.match(text, /1 turn unpriced — excluded from \$ totals, never counted as \$0\./);
  assert.doesNotMatch(r.receiptText(receipt, { showCost: false }), /\$/);
});
