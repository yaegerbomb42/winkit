import test from "node:test";
import assert from "node:assert/strict";
import { buildTrace, clock, describeWork, groupStream, headAt } from "../src/lib/runTrace.ts";
import { DEFAULT_LIMITS, isFreeRoute, parseLimits, planForTime } from "../src/lib/runLimits.ts";

const e = (id, kind, at, o = {}) => ({ id, kind, tag: kind, text: kind, at, ...o });

test("a branch opens and closes only on what the harness reported", () => {
  const entries = [e(1, "user", 0), e(2, "bash", 1000), e(3, "tool", 2000, { context: { taskId: "a" } }), e(4, "tool", 2100, { context: { taskId: "b", endedAt: 5000 } }), e(5, "bash", 6000)];
  const live = buildTrace(entries, true);
  assert.deepEqual(live.lanes.map((l) => l.to), [null, null, 5000]);
  assert.equal(live.steps, 2, "opening a context is not a step");
  assert.deepEqual(buildTrace(entries, false).lanes.map((l) => l.to), [6000, 6000, 5000]);
});

test("the trace covers the latest task only, and is absent without evidence", () => {
  assert.equal(buildTrace([], false), null);
  assert.equal(buildTrace([e(1, "user", undefined)], false), null);
  assert.equal(buildTrace([e(1, "user", 0), e(2, "bash", 5), e(3, "user", 900), e(4, "bash", 950)], false).steps, 1);
});

test("the head is readable early and meets the pad at the deadline", () => {
  assert.ok(headAt(1000, 1_800_000) > 0.3);
  assert.equal(headAt(1_800_000, 1_800_000), 1);
  assert.equal(headAt(5, 0), 1);
});

test("mechanical entries fold between messages", () => {
  const blocks = groupStream([e(1, "user"), e(2, "bash"), e(3, "file"), e(4, "assistant"), e(5, "checkpoint")]);
  assert.deepEqual(blocks.map((b) => b.type), ["entry", "work", "entry", "work"]);
  assert.equal(describeWork([e(1, "bash"), e(2, "bash"), e(3, "tool", 0, { context: { taskId: "x" } })]), "Ran 2 commands, opened 1 context");
  assert.equal(describeWork([e(1, "checkpoint", 0, { checkpoint: { filesChanged: 1 } })]), "Saved a version, 1 file changed");
  assert.equal(clock(3_725_000), "1:02:05");
});

test("limits survive bad storage and only count truly free routes as free", () => {
  assert.deepEqual(parseLimits("{bad"), DEFAULT_LIMITS);
  assert.deepEqual(parseLimits('{"usd":7,"minutes":-1,"effort":"x"}'), DEFAULT_LIMITS);
  assert.equal(isFreeRoute("https://openrouter.ai/api/v1", "openrouter/free"), true);
  assert.equal(isFreeRoute("https://openrouter.ai/api/v1", "openai/gpt-5"), false);
  assert.equal(isFreeRoute("https://openrouter.ai.evil.dev/", "x:free"), false);
  assert.equal(planForTime({ limits: { maxTurns: 29 } }, { minutes: 480 }).limits.maxTurns, 2000);
});
