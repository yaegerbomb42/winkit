// Pillar 2 CI subset (labeled). Full frontier protocol N=1200x5 in
// docs/pillar2-tokens.md — not run in CI.
import test from "node:test";
import assert from "node:assert/strict";
import { sliceToolResult, ToolEconomy, EvidenceStore, CachePrefix, VerifyTiers,
  auditSampleSize, TokenLedger, benchmarkNormalizedCost, compileContext, tdgsSlice,
  compressionGate, SpeculationGate, planningDepth, PlanCache, frontierBench,
  runHarness, estimateTokens, PILLAR2_FLAGS } from "../daemon/runs/pillar2.mjs";

const noise = (n) => Array.from({ length: n }, (_, i) => `routine heartbeat line ${i} nominal`).join("\n");

test("tool slicer: protected constraints verbatim, completeness flagged", () => {
  const raw = noise(400) + "\nerror_code: ENOENT index: 1025 is_last_page: false\nexit_code: 2 tests: 41 passed 3 failed\n" + noise(400);
  const r = sliceToolResult(raw, { query: "error" });
  assert.ok(r.text.includes("error_code: ENOENT index: 1025 is_last_page: false"));
  assert.ok(r.text.includes("exit_code: 2 tests: 41 passed 3 failed"));
  assert.equal(r.protectedKept, r.protectedTotal);
  assert.equal(r.complete, false);
  assert.equal(r.exhaustive, false);
  assert.ok(r.tokens < r.rawTokens / 3, `saved ${r.saved}`);
  assert.ok(r.pointers.length > 0);
});

test("evidence lineage: L2 references L0, cannot verify own claims", () => {
  const store = new EvidenceStore();
  const id = store.putRaw("raw payload");
  const d = store.derive(2, "summary", id);
  assert.equal(d.parentId, id);
  assert.equal(d.canVerifyOwnClaims, false);
  assert.throws(() => store.derive(2, "x", "L0:missing"));
});

test("tool economy: sufficiency breaker -> head/tail, no distillation", () => {
  const eco = new ToolEconomy();
  for (let i = 0; i < 10; i++) eco.record({ refetched: i < 5 });
  assert.ok(eco.breakerTripped);
  const r = eco.slice(noise(2000));
  assert.equal(r.exhaustive, false);
  assert.ok(r.text.includes("not exhaustive"));
});

test("cache prefix: byte-stable, freshness key, gated eviction", () => {
  const c = new CachePrefix().setStatic("SYS").append("turn1");
  assert.equal(c.render("tail"), "SYS\nturn1\ntail");
  const k1 = c.freshnessKey();
  c.append("turn2");
  assert.notEqual(c.freshnessKey(), k1);
  const no = c.evictionDecision({ deadTokens: 100, totalTokens: 10000, remainingTurns: 2 });
  assert.equal(no.evict, false);
  const yes = c.evictionDecision({ deadTokens: 20000, totalTokens: 30000, remainingTurns: 50 });
  assert.equal(yes.evict, true);
  c.recordHit("groq", true);
  assert.ok(c.affinity("groq") > 0);
  assert.equal(c.affinity("unknown"), 0);
});

test("verify tiers: residual-risk pass, FN breaker forces ground truth", async () => {
  const ok = new VerifyTiers({ riskClass: "R1" });
  const r1 = await ok.verify([
    { id: "ast", tier: "deterministic", costTokens: 0, run: async () => true, sensitivity: 0.99, specificity: 0.99 },
    { id: "grunt", tier: "grunt", costTokens: 150, run: async () => true, sensitivity: 0.95, specificity: 0.95 },
  ]);
  assert.equal(r1.verdict, "pass");

  const fn = new VerifyTiers({ riskClass: "R1" });
  const r2 = await fn.verify([
    { id: "a", tier: "deterministic", costTokens: 0, run: async () => false },
    { id: "b", tier: "grunt", costTokens: 150, run: async () => false },
    { id: "gt", tier: "ground-truth", costTokens: 1500, run: async () => true },
  ]);
  assert.equal(r2.verdict, "pass");
  assert.match(r2.reason, /FN circuit-breaker/);

  const broke = new VerifyTiers({ riskClass: "R3", budgetTokens: 100 });
  const r3 = await broke.verify([
    { id: "pro", tier: "pro", costTokens: 2000, run: async () => true },
  ]);
  assert.equal(r3.verdict, "escalated", "unaffordable-but-uncertain never passes");
  assert.ok(auditSampleSize(0.001) >= 2995 - 1);
});

test("ledger: separate ledgers, local charges no fictional quota", () => {
  const l = new TokenLedger();
  l.record({ id: "1", tier: "local", inputTokens: 10000, outputTokens: 5000, localDeviceSec: 30, source: "estimate" });
  l.record({ id: "2", tier: "mid", inputTokens: 1000, outputTokens: 200, source: "provider", propensity: 0.95, eligibleActions: ["a", "b"] });
  assert.equal(l.totals.quotaQnt, 1200);
  assert.equal(l.totals.localDeviceSec, 30);
  assert.deepEqual(l.sources, { provider: 1, estimate: 1 });
  assert.throws(() => l.record({ id: "1" }));
  // alpha floor only in labeled benchmark normalization
  assert.equal(benchmarkNormalizedCost({ tier: "local", tokens: 1000 }), 5);
  assert.ok(l.effectiveCost() > l.totals.quotaQnt);
});

test("context compiler + TDGS slice", () => {
  const pool = [
    { id: "a", text: noise(200), value: 1, risk: 0, reuse: 0.1, rederiveCost: 10, recomputable: true },
    { id: "b", text: "critical fact", value: 10, risk: 5, reuse: 0.9, rederiveCost: 5000, recomputable: false },
  ];
  const c = compileContext({ state: { goal: "x" }, turns: ["t1"], pool }, { budgetTokens: 2000 });
  assert.ok(c.text.includes("critical fact"));
  assert.ok(c.pointers.includes("a"));

  const turns = ["const x = fetch();", "const noise1 = 1;", "const y = parse(x);", "const z = other();", "assert verify(y);"];
  const s = tdgsSlice(turns, ["y"]);
  assert.ok(s.text.includes("const x = fetch();"));
  assert.ok(s.text.includes("const y = parse(x);"));
  assert.ok(s.kappa > 0);
});

test("compression gate: cached-raw counterexample disables", () => {
  const g = compressionGate({ rawTokens: 10000, compressedTokens: 2000, validationTokens: 500,
    cacheDisruptionTokens: 9000, remainingTurns: 5, cCache: 0.1 });
  assert.equal(g.enable, false);
  const g2 = compressionGate({ rawTokens: 10000, compressedTokens: 2000, remainingTurns: 5, cCache: 1 });
  assert.equal(g2.enable, true);
});

test("speculation gate: defect-corrected threshold, ships off", () => {
  assert.equal(PILLAR2_FLAGS.speculation, false);
  const g = new SpeculationGate({ draftCost: 10, verifyCost: 10, directCost: 100, prior: 0.9, enabled: true });
  assert.equal(g.shouldSpeculate(), true);
  const risky = new SpeculationGate({ draftCost: 10, verifyCost: 10, directCost: 100,
    prior: 0.9, defectRate: 0.5, defectLoss: 1000, enabled: true });
  assert.equal(risky.shouldSpeculate(), false);
  assert.ok(planningDepth({ reward: 100000, planCost: 10 }) >= 0);
  const pc = new PlanCache(); pc.put("Fix  Bug", "plan");
  assert.equal(pc.get("fix bug"), "plan");
});

test("frontier harness: measured slicer gain, floor-gated", () => {
  const r = runHarness({ nTasks: 24 });
  console.log(`harness baseline eff=${r.baseline.efficiency.toExponential(3)} candidate eff=${r.candidate.efficiency.toExponential(3)} delta=${r.delta.toExponential(3)} ci95=[${r.ci95.map((x) => x.toExponential(2)).join(",")}] baseCost=${r.baseline.cost} candCost=${r.candidate.cost} baseVal=${r.baseline.value} candVal=${r.candidate.value}`);
  assert.equal(r.candidate.value, 1, "protected recall must stay 100%");
  assert.ok(r.candidate.cost < r.baseline.cost / 3);
  assert.ok(r.delta > 0 && r.ci95[0] > 0);
  assert.throws(() => frontierBench({ tasks: ["t"], trials: [] }));
});
