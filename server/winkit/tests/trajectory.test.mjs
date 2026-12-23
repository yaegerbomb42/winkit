import test from "node:test";
import assert from "node:assert/strict";

const { emptyTrajectory, reduceTrajectory, trajectoryDelta, trajectoryTokens, SeqGate } = await import("../src/lib/trajectory.ts");

const fold = (events) => events.reduce((s, e) => reduceTrajectory(s, e), emptyTrajectory());
const assistant = (seq, id, usage, extra = {}) => {
  const { message: msgExtra, ...rest } = extra;
  return { type: "assistant", seq, ...rest, message: { id, usage, content: [], ...msgExtra } };
};
const result = (seq, fields = {}) => ({ type: "result", seq, ...fields });

test("folds assistant usage, tools, model switches and the result into one ledger", () => {
  const s = fold([
    assistant(1, "m1", { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 10 }, {
      message: { model: "model-a", content: [{ type: "text", text: "hi" }, { type: "tool_use", id: "t1" }] },
    }),
    assistant(2, "m2", { input_tokens: 50, output_tokens: 5 }, {
      winkit_turn: { model: "model-b" },
      message: { content: [{ type: "tool_use", id: "t2" }] },
    }),
    result(3, { total_cost_usd: 0.25, num_turns: 2 }),
  ]);
  assert.equal(s.inputTokens, 175, "cache read + write count as input");
  assert.equal(s.outputTokens, 15);
  assert.equal(trajectoryTokens(s), 190);
  assert.equal(s.tools, 2);
  assert.equal(s.turns, 2);
  assert.equal(s.cost, 0.25);
  assert.equal(s.modelSwitches, 1);
  assert.equal(s.outcome, "completed");
});

test("replayed frames are idempotent: no double-counted tokens, tools, cost, turns or switches", () => {
  const m1 = assistant(1, "m1", { input_tokens: 10, output_tokens: 2 }, {
    winkit_turn: { model: "a" },
    message: { content: [{ type: "tool_use", id: "t1" }] },
  });
  const once = fold([m1]);
  assert.strictEqual(reduceTrajectory(once, m1), once, "exact duplicate returns the same state");

  const withResult = fold([m1, result(2, { total_cost_usd: 1, num_turns: 1 })]);
  assert.strictEqual(reduceTrajectory(withResult, result(2, { total_cost_usd: 1, num_turns: 1 })), withResult, "duplicate result seq ignored");

  // A replayed run stream (same frames again) must not double any total.
  const twice = fold([m1, result(2, { total_cost_usd: 1, num_turns: 1 }), m1, result(2, { total_cost_usd: 1, num_turns: 1 })]);
  assert.equal(twice.inputTokens, 10);
  assert.equal(twice.tools, 1);
  assert.equal(twice.cost, 1);
  assert.equal(twice.turns, 1);
});

test("out-of-order frames converge on the same ledger as in-order delivery", () => {
  const events = [
    assistant(1, "m1", { input_tokens: 10, output_tokens: 1 }, { message: { model: "a" } }),
    assistant(2, "m2", { input_tokens: 20, output_tokens: 2 }, { winkit_turn: { model: "b" } }),
    { type: "winkit", seq: 3, event: "backoff", waitMs: 500, error: "429" },
    { type: "winkit", seq: 4, event: "verify", status: "passed", command: "npm test", attempts: 1, repairs: 0 },
    result(5, { total_cost_usd: 0.5, num_turns: 3 }),
  ];
  const ordered = fold(events);
  const shuffled = fold([events[4], events[1], events[3], events[0], events[2]]);
  assert.deepEqual(shuffled, ordered);
  assert.equal(shuffled.modelSwitches, 1, "switch count follows seq order, not arrival order");
  assert.equal(shuffled.retries, 1);
  assert.equal(shuffled.verify.status, "passed");
});

test("newer seq wins for conflicts; an older replay cannot undo a terminal outcome", () => {
  let s = fold([result(5, { total_cost_usd: 2, num_turns: 4, is_error: true })]);
  assert.equal(s.outcome, "failed");
  s = reduceTrajectory(s, result(3, { total_cost_usd: 9, num_turns: 9 }));
  assert.equal(s.cost, 2, "stale result does not rewrite the newest snapshot");
  assert.equal(s.turns, 4);
  assert.equal(s.outcome, "failed");
  s = reduceTrajectory(s, { type: "winkit", seq: 6, event: "stopped" });
  assert.equal(s.outcome, "stopped");
  s = reduceTrajectory(s, { type: "winkit", seq: 7, event: "run_start_failed", text: "boom" });
  assert.equal(s.outcome, "failed");
});

test("lifecycle frames map to outcomes without a result event", () => {
  assert.equal(fold([{ type: "winkit", seq: 1, event: "exit", code: 1 }]).outcome, "failed");
  assert.equal(fold([{ type: "winkit", seq: 1, event: "exit", code: null }]).outcome, "failed");
  assert.equal(fold([{ type: "winkit", seq: 1, event: "exit", code: 0 }]).outcome, "running");
  assert.equal(fold([{ type: "winkit", seq: 1, event: "stopped" }]).outcome, "stopped");
  assert.equal(fold([result(1, { subtype: "error_max_turns" })]).outcome, "failed");
  assert.equal(fold([result(1, { subtype: "success" })]).outcome, "completed");
});

test("provider switches mid-run are counted once each, duplicates and reorderings included", () => {
  const m = (seq, id, model) => assistant(seq, id, { input_tokens: 1 }, { winkit_turn: { model } });
  const s = fold([m(1, "a", "claude"), m(2, "b", "gpt"), m(3, "c", "claude"), m(2, "b", "gpt")]);
  assert.equal(s.modelSwitches, 2, "A -> B -> A");
  const reordered = fold([m(3, "c", "claude"), m(1, "a", "claude"), m(2, "b", "gpt")]);
  assert.equal(reordered.modelSwitches, 2);
});

test("verify and retry frames keep the newest value and never double count", () => {
  let s = fold([
    { type: "winkit", seq: 10, event: "backoff", waitMs: 100, kind: "rate-limit" },
    { type: "winkit", seq: 10, event: "backoff", waitMs: 100, kind: "rate-limit" },
    { type: "winkit", seq: 11, event: "backoff", waitMs: 200, kind: "server" },
    { type: "winkit", seq: 12, event: "verify", status: "running", attempts: 1, repairs: 0 },
    { type: "winkit", seq: 13, event: "verify", status: "passed", command: "npm test", attempts: 2, repairs: 1, message: "ok" },
  ]);
  assert.equal(s.retries, 2);
  assert.equal(s.verify.status, "passed");
  assert.equal(s.verify.attempts, 2);
  s = reduceTrajectory(s, { type: "winkit", seq: 12, event: "verify", status: "running", attempts: 1 });
  assert.equal(s.verify.status, "passed", "stale verify frame ignored");
});

test("the delta stream telescopes to final totals and duplicate frames contribute nothing", () => {
  const events = [
    assistant(1, "m1", { input_tokens: 10, output_tokens: 1 }, { message: { model: "a", content: [{ type: "tool_use", id: "t1" }] } }),
    assistant(2, "m2", { input_tokens: 20, output_tokens: 2 }, { winkit_turn: { model: "b" } }),
    result(3, { total_cost_usd: 0.3, num_turns: 2 }),
  ];
  let s = emptyTrajectory();
  const acc = { tools: 0, tokens: 0, cost: 0, turns: 0 };
  for (const e of events) {
    const next = reduceTrajectory(s, e);
    const d = trajectoryDelta(s, next);
    acc.tools += d.tools;
    acc.tokens += d.tokens;
    acc.cost += d.cost;
    acc.turns += d.turns;
    s = next;
  }
  assert.deepEqual(acc, { tools: s.tools, tokens: trajectoryTokens(s), cost: s.cost, turns: s.turns });
  assert.deepEqual(trajectoryDelta(s, reduceTrajectory(s, events[0])), { tools: 0, tokens: 0, cost: 0, turns: 0 });
});

test("malformed events and junk usage fields are ignored instead of throwing or leaking NaN", () => {
  const junk = [
    null,
    undefined,
    42,
    "assistant",
    [],
    {},
    { type: "assistant" },
    { type: "assistant", message: null },
    { type: "assistant", message: { id: 7, usage: "nope", content: "nope" } },
    { type: "assistant", seq: 1, message: { id: "m", usage: { input_tokens: Infinity, output_tokens: -5, cache_read_input_tokens: "x" }, content: [null, 1, { type: "tool_use" }] } },
    { type: "result", seq: "nope", total_cost_usd: NaN, num_turns: -3 },
    { type: "winkit", event: 42 },
    { type: "winkit", seq: 1, event: "verify", attempts: "many" },
  ];
  let s = emptyTrajectory();
  for (const e of junk) s = reduceTrajectory(s, e);
  for (const n of [s.inputTokens, s.outputTokens, s.cost, s.turns, s.retries, s.tools, s.modelSwitches]) assert.ok(Number.isFinite(n), String(n));
  assert.equal(s.tools, 1, "anonymous tool_use block still counts once");
  assert.equal(s.inputTokens, 0);
  assert.equal(s.outputTokens, 0);
  assert.equal(reduceTrajectory(s, { type: "user", seq: 9 }), s, "irrelevant frame allocates nothing");
});

test("SeqGate: synthetic journal-gap at the cursor is not a duplicate and does not advance contiguous", () => {
  const g = new SeqGate(0);
  g.accept(1); g.accept(2);
  assert.deepEqual(g.acceptGap("dropped:3:t1"), { duplicate: false, gap: true, contiguous: 2 });
  assert.equal(g.acceptGap("dropped:3:t1").duplicate, true, "same gap re-sent on reconnect is deduped");
  assert.equal(g.acceptGap("dropped:3:t2").duplicate, false, "a later distinct loss at the reused slot still surfaces");
  assert.equal(g.contiguous, 2, "gap does not claim the missing seq");
  assert.equal(g.accept(3).duplicate, false, "reused slot 3 still accepted after the gap");
  assert.equal(g.contiguous, 3);
});
