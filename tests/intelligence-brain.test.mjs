import test from "node:test"; import assert from "node:assert";
import { RoutingBrain, Posterior, betaSample } from "../daemon/runs/intelligence/routing-brain.mjs";
import { IntelligenceCore } from "../daemon/runs/intelligence/brain.mjs";
import { mulberry32 } from "../daemon/runs/learning.mjs";
const models = [
  { id: "pro", family: "a", unitCost: 10, contextTokens: 200000, quota: { rpd: 100 },
    capabilities: { reasoning: 0.95, code: 0.95, writing: 0.9, tool: 0.9 } },
  { id: "free", family: "b", unitCost: 0, contextTokens: 32000, quota: { rpd: 50 },
    capabilities: { reasoning: 0.7, code: 0.65, writing: 0.75, tool: 0.5 }, free: true },
];
test("beta sampler is sane and seeded", () => {
  const r = mulberry32(1); const xs = Array.from({ length: 500 }, () => betaSample(8, 2, r));
  const mean = xs.reduce((a, b) => a + b) / xs.length;
  assert.ok(mean > 0.7 && mean < 0.9, String(mean));
});
test("brain learns: failing pro loses to free over time", () => {
  const big = models.map((m) => ({ ...m, quota: { rpd: 100000 } }));
  const b = new RoutingBrain({ models: big, seed: 3, exploration: 0.2 });
  for (let i = 0; i < 60; i++) {
    b.observe({ modelId: "pro", success: false });
    b.observe({ modelId: "free", success: true });
  }
  const c = b.choose({ kind: "reasoning", tokens: 1000 });
  assert.equal(c.model.id, "free");
  assert.ok(b.journal.length >= 1 && c.entry.alternatives.length >= 1);
});
test("quota shadow price makes exhausted model infeasible", () => {
  const b = new RoutingBrain({ models, seed: 3 });
  for (let i = 0; i < 50; i++) b.observe({ modelId: "free", success: true });
  assert.equal(b.quotaShadowPrice("free"), Infinity);
  assert.ok(!b.feasible({ tokens: 100 }).some((m) => m.id === "free"));
});
test("snapshot/restore round-trips posteriors", () => {
  const b = new RoutingBrain({ models, seed: 3 });
  b.observe({ modelId: "pro", success: true });
  const b2 = new RoutingBrain({ models, seed: 9 });
  assert.ok(b2.restore(b.snapshot()));
  assert.equal(b2.explain()[0].n >= 1, true);
});
test("core runs DAG, verifies, teaches, journals", async () => {
  const core = new IntelligenceCore({ models,
    executor: async (step) => ({ output: `did ${step.id}`, success: true, tokens: 100 }),
    verifiers: { judge: async () => ({ verdict: "accept", confidence: 0.9 }) } });
  const r = await core.run("task", { steps: [
    { id: "a", kind: "reasoning" }, { id: "b", kind: "code", deps: ["a"] }] });
  assert.equal(r.status, "verified-done");
  assert.equal(r.outputs.length, 2);
  assert.ok(r.journal.some((e) => e.kind === "run.end"));
});
test("core never fabricates: executor failure => uncertain/partial", async () => {
  const core = new IntelligenceCore({ models,
    executor: async () => { throw new Error("socket reset"); } });
  const r = await core.run("task", { steps: [{ id: "a" }] });
  assert.equal(r.status, "uncertain");
  assert.equal(core.totals.uncertain, 1);
});
test("no verifier => done-unverified, honestly labeled", async () => {
  const core = new IntelligenceCore({ models,
    executor: async () => ({ output: "x", tokens: 10 }) });
  const r = await core.run("t", { steps: [{ id: "a" }] });
  assert.equal(r.status, "done-unverified");
});
test("empty or failed executor answers are uncertain, never recorded as done", async () => {
  for (const executor of [
    async () => ({ output: "", success: true, tokens: 1 }),
    async () => ({ output: "partial", success: false, tokens: 1 }),
  ]) {
    const core = new IntelligenceCore({ models, executor });
    const r = await core.run("task", { steps: [{ id: "a" }] });
    assert.equal(r.status, "uncertain");
    assert.equal(r.outputs.length, 0);
    assert.ok(core.totals.uncertain > 0);
  }
});
test("routing treats missing tool capability metadata as unknown, not incapable", () => {
  const bare = new RoutingBrain({ models: [{ id: "bare" }] });
  assert.equal(bare.choose({ kind: "reasoning", tokens: 100, tools: true }).model.id, "bare");
  const capped = new RoutingBrain({ models: [{ id: "no-tools", capabilities: { tool: 0 } }] });
  assert.equal(capped.choose({ kind: "reasoning", tokens: 100, tools: true }), null);
});
