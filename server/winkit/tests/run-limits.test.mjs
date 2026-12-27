import test from "node:test";
import assert from "node:assert/strict";
import { createRunGovernor, resolvePath } from "../daemon/loop/governor.mjs";

const arm = (choice, isFree) => {
  const stops = [];
  const g = createRunGovernor({ runId: "r", ...resolvePath("fix the login bug", { lane: "balanced", askVia: "approvals", ...choice }), isFree, stopRun: (c) => stops.push(c), setTimer: () => null, clearTimer() {} });
  const turn = (id, tokens) => g.observe({ type: "assistant", message: { id, usage: { input_tokens: tokens, output_tokens: 0 }, content: [] } });
  const bash = (command) => g.observe({ type: "assistant", message: { id: command, content: [{ type: "tool_use", id: command, name: "Bash", input: { command } }] } });
  return { g, stops, turn, bash };
};

test("the spend dial stops a paid run at the cap", () => {
  const { stops, turn, g } = arm({ capUsd: 1 }, () => false);
  turn("a", 300_000); assert.deepEqual(stops, []);
  turn("b", 100_000); assert.deepEqual(stops, ["budget"]);
  g.dispose();
});

test("free models never trip a cap on imaginary list-price money", () => {
  const { stops, turn, g } = arm({ capUsd: 0 }, () => true);
  turn("a", 5_000_000);
  g.observe({ type: "result", total_cost_usd: 12 });
  assert.deepEqual(stops, []); assert.equal(g.rails.spent(), 0);
  g.dispose();
});

test("$0 stops at the first token that costs money", () => {
  const { stops, turn, g } = arm({ capUsd: 0 }, () => false);
  turn("a", 10); assert.deepEqual(stops, ["budget"]); g.dispose();
});

test("risky steps go to approval; destructive ones still end the run", () => {
  const a = arm({}, () => true); a.bash("git push origin main"); assert.deepEqual(a.stops, []); a.g.dispose();
  const b = arm({}, () => true); b.bash("rm -rf /"); assert.deepEqual(b.stops, ["gate"]); b.g.dispose();
  const c = arm({ askVia: undefined }, () => true); c.bash("git push origin main"); assert.deepEqual(c.stops, ["gate"]); c.g.dispose();
});

test("gateway metering drives the cap mid-run and replaces the harness's figures", () => {
  const { stops, turn, g } = arm({ capUsd: 1 }, () => false);
  g.meter({ inputTokens: 300_000, outputTokens: 0 }); assert.deepEqual(stops, []);
  turn("a", 900_000); assert.deepEqual(stops, [], "not counted twice");
  g.meter({ inputTokens: 40_000, outputTokens: 10_000 }); assert.deepEqual(stops, ["budget"]);
  g.dispose();
});

test("an app run is never armed read-only", async () => {
  const src = await import("../src/lib/runLimits.ts").catch(() => null);
  if (!src) return; // needs the TS loader used by npm test
  const { card } = resolvePath("what would make a nice timer page", src.pathForRun(src.DEFAULT_LIMITS));
  assert.notEqual(card.autonomy, "read-only");
  assert.equal(card.capUsd, 0); assert.equal(card.deadlineSec, 1800); assert.equal(card.askVia, "approvals");
});
