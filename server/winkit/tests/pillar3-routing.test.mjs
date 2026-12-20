// Pillar 3 routing: dual pacing, capability/CUSUM, cascade, reviewer,
// breaker/fallback, ledger honesty, seeded simulation gates (CI subset).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PILLAR3_CONSTANTS as C, DualPacer, Capability, ProbeBudget, Breaker,
  Router, planCascade, verifierStats, selectReviewer, diffPacket,
  fallbackChain, compactState, normalizeTool, repairJSON,
  alternatives, ledgerEntry, summarizeLedger, effectiveTokens,
  simulateRouting, simulationGates, SIM_SCENARIOS, EVIDENCE_WEIGHTS,
} from "../daemon/runs/pillar3.mjs";

const H = (now = 0, steps = 100) => ({ now, steps, end: 86_400_000 });
const mkModel = (over = {}) => ({
  id: "m", provider: "groq", family: "llama", tier: "grunt",
  context: 32_000, tools: true, latencyMs: 200, unitCost: 2,
  priorMean: 0.88, priorStrength: 8,
  pacer: new DualPacer({ RPM: 10, RPD: 100, TPM: 100_000, TPD: 1_000_000 }, 0),
  breaker: new Breaker({ random: () => 0.5 }),
  ...over,
});
const step = (over = {}) => ({ now: 0, end: 86_400_000, steps: 100, tokens: 1000, task: "code", tools: true, ...over });

test("dual pacer: hard feasibility keeps tau_slack reserve, expiring quota priced negative", () => {
  const p = new DualPacer({ RPM: 10, RPD: 50, TPM: 100_000, TPD: 1_000_000 }, 0);
  // 50 RPD, reserve floor(50*.08)=4 -> 46 spendable
  for (let i = 0; i < 46; i++) assert.equal(p.reserve(100, H(i * 7000)), true);
  assert.equal(p.quote(100, H(46 * 7000)).feasible, false);
  // near reset, remaining quota price goes negative (spend or lose)
  const late = new DualPacer({ RPM: 100, RPD: 50, TPM: 100_000, TPD: 1_000_000 }, 0);
  const q = late.quote(100, { now: 86_400_000 - 60_000, steps: 10, end: 86_400_000 });
  assert.ok(q.prices.RPD < 0, `expiring price ${q.prices.RPD}`);
});

test("dual pacer: Retry-After blocks and reanchors; observe only reconciles down", () => {
  const p = new DualPacer({ RPM: 10, RPD: 50, TPM: 100_000, TPD: 1_000_000 }, 0);
  p.observe(0, { RPD: 10 }, "3600", "RPD");
  assert.equal(p.quote(100, H(1000)).feasible, false);
  assert.equal(p.remaining().RPD, 10);
  p.observe(1000, { RPD: 40 }); // stale increase ignored (shared key)
  assert.equal(p.remaining().RPD, 10);
  assert.equal(p.quote(100, H(3_601_000)).feasible, true);
});

test("capability: evidence weights gate learning; transport/self teach nothing", () => {
  const cap = new Capability(0.8, 8, 0);
  assert.equal(cap.observe(false, { weight: EVIDENCE_WEIGHTS.transport, now: 0 }), "ignored");
  assert.equal(cap.observe(false, { weight: EVIDENCE_WEIGHTS.selfEval, now: 0 }), "ignored");
  assert.equal(cap.labels, 0);
  cap.observe(true, { weight: 1, now: 0 });
  assert.ok(cap.mean > 0.8);
});

test("capability: CUSUM staged watch -> confirm -> reset keeps 20% evidence; flake stands down", () => {
  const cap = new Capability(0.9, 8, 0);
  for (let i = 0; i < 40; i++) cap.observe(true, { now: i });
  cap.rebaseline();
  let saw = new Set();
  for (let i = 0; i < 30; i++) {
    const r = cap.observe(false, { now: 100 + i });
    saw.add(r);
    if (r === "confirm") { assert.equal(cap.observe(false, { now: 200 }), "reset"); break; }
  }
  assert.ok(saw.has("watch") || saw.has("confirm"), [...saw].join(","));
  // flake path
  const cap2 = new Capability(0.9, 8, 0);
  for (let i = 0; i < 40; i++) cap2.observe(true, { now: i });
  cap2.rebaseline();
  let r;
  for (let i = 0; i < 30 && r !== "confirm"; i++) r = cap2.observe(false, { now: 100 + i });
  assert.equal(r, "confirm");
  assert.equal(cap2.observe(true, { now: 300 }), "updated");
  assert.equal(cap2.state, "stable");
});

test("exploration budget: probe caps by RPD, 2% tokens, margin shutoff", () => {
  assert.equal(new ProbeBudget({ rpd: 10 }).take(10, 1), false);
  const b = new ProbeBudget({ rpd: 50, trajectoryTokens: 100_000 });
  assert.equal(b.probeCap, 2);
  assert.equal(b.take(1000, 0.5), true);
  assert.equal(b.take(1000, 0.5, 0, { remainingFraction: 0.1 }), false);
  assert.equal(b.take(1500, 0.5), false); // would exceed 2% tokens
  assert.equal(new ProbeBudget({ rpd: 500 }).probeCap, 5);
});

test("router: feasible filter, defer when nothing feasible, hysteresis, structural floor", () => {
  const grunt = mkModel({ id: "g" });
  const pro = mkModel({ id: "p", provider: "gemini", family: "gemini", tier: "pro", unitCost: 10, priorMean: 0.92, context: 128_000 });
  const r = new Router([grunt, pro]);
  const d = r.decide(step());
  assert.equal(d.action, "dispatch");
  assert.equal(d.chosen.model.id, "g"); // grunt wins routine step on resource price
  assert.match(d.reason, /score/);
  const none = new Router([mkModel({ context: 100 })]);
  assert.equal(none.decide(step({ tokens: 100_000 })).action, "defer");
  const weak = new Router([mkModel({ priorMean: 0.5 })]);
  assert.equal(weak.decide(step({ risk: "structural" })).action, "defer");
});

test("router: compaction fallback makes oversized step feasible", () => {
  const m = mkModel({ context: 16_000 });
  assert.equal(effectiveTokens(m, step({ tokens: 20_000 })), 11_000);
  assert.equal(effectiveTokens(m, step({ tokens: 40_000 })), Infinity);
  const r = new Router([m]);
  const d = r.decide(step({ tokens: 20_000 }));
  assert.equal(d.action, "dispatch");
  assert.equal(d.chosen.compacted, true);
});

test("cascade planning: verifier beta gate, race gating, stats math", () => {
  const grunt = mkModel({ id: "g" });
  const pro = mkModel({ id: "p", provider: "gemini", family: "gemini", tier: "pro", unitCost: 10, priorMean: 0.92 });
  const r = new Router([grunt, pro]);
  const ranked = r.rank(step());
  assert.equal(planCascade(ranked, {}).mode, "cascade");
  assert.equal(planCascade(ranked, { beta: 0.10 }).mode, "direct");
  assert.equal(planCascade(ranked, { race: true, latencySensitive: false }).mode, "cascade");
  const st = verifierStats(0.9, 0.05, 0.02);
  assert.ok(Math.abs(st.escalation - (1 - 0.855 - 0.002)) < 1e-9);
  assert.ok(st.acceptedQuality > 0.99);
});

test("reviewer: correlation block rho>0.15, same-family excluded, catch-rate weight", () => {
  const author = mkModel({ family: "llama" });
  const cands = [
    { model: mkModel({ id: "same", family: "llama" }), correlation: 0, trueNegatives: 99, falsePositives: 0 },
    { model: mkModel({ id: "corr", family: "qwen" }), correlation: 0.5, trueNegatives: 99, falsePositives: 0 },
    { model: mkModel({ id: "good", family: "gemini" }), correlation: 0.05, trueNegatives: 80, falsePositives: 20 },
  ];
  assert.equal(selectReviewer(author, cands).model.id, "good");
  assert.equal(selectReviewer(author, cands.slice(0, 2)), null);
  const pkt = diffPacket("goal", "ctx\n+added\n-removed\n@@ hunk", ["ok"]);
  assert.match(pkt.changes, /\+added/);
  assert.doesNotMatch(pkt.changes, /ctx/);
});

test("breaker: auth locks until unlock, transient opens then half-open single probe", () => {
  const b = new Breaker({ threshold: 2, cooldownMs: 1000, random: () => 0.5 });
  b.finish(0, 401);
  assert.equal(b.state(0), "auth-locked");
  assert.equal(b.available(10_000_000), false);
  b.unlock();
  assert.equal(b.available(0), true);
  b.finish(0, 500); b.finish(0, 500);
  assert.equal(b.state(0), "open");
  assert.equal(b.available(500), false);
  assert.equal(b.available(2000), true);
  assert.equal(b.acquire(2000), true);
  assert.equal(b.available(2000), false); // single probe only
  b.finish(2000, 200);
  assert.equal(b.state(2000), "closed");
});

test("fallback chain + compactState preservation contract + tool/JSON repair", () => {
  const failed = mkModel({ id: "f" });
  const alt = mkModel({ id: "a", provider: "gemini", family: "gemini", context: 128_000 });
  const chain = fallbackChain([failed, alt], step(), failed);
  assert.equal(chain[0].model.id, "a");
  const state = { goal: "g", constraints: ["c1"], corrections: ["fix 1024"],
    verified: ["tests: 17 pass 3 fail"], facts: ["x".repeat(400)], history: ["y".repeat(400)] };
  const out = compactState(state, 60);
  assert.deepEqual(out.constraints, ["c1"]);
  assert.deepEqual(out.corrections, ["fix 1024"]);
  assert.deepEqual(out.verified, ["tests: 17 pass 3 fail"]);
  assert.throws(() => compactState(state, 5), /mandatory/);
  assert.equal(normalizeTool({ name: "t", input_schema: { properties: { a: {} } } }).function.parameters.type, "object");
  assert.deepEqual(repairJSON('```json\n{"a":1,}\n```'), { a: 1 });
});

test("ledger: provenance required, allowlist strips secrets, hypothetical labeled", () => {
  const row = ledgerEntry({ step: 1, time: 0, task: "code", provider: "groq", model: "m",
    status: "aborted", latencyMs: 5, tokens: 10, provenance: "MEASURED",
    allPro: "HYPOTHETICAL_UNCONSTRAINED", cheapest: "local", apiKey: "sk-secret", prompt: "hi" });
  assert.equal(row.apiKey, undefined);
  assert.equal(row.prompt, undefined);
  assert.throws(() => ledgerEntry({ provenance: "GUESS" }), /provenance/);
  const s = summarizeLedger([row, { ...row, status: "success", provenance: "FIXTURE_TABLE" }]);
  assert.equal(s.aborted, 1);
  assert.equal(s.measuredTokens, 10);
  const pro = mkModel({ id: "p", tier: "pro" });
  assert.equal(alternatives([pro], []).allPro, "HYPOTHETICAL_UNCONSTRAINED");
  assert.equal(alternatives([pro], [pro]).allPro, "p");
});

test("simulation gates (CI subset, seed 42): quality/cost/false-accept vs hypothetical all-pro", () => {
  for (const scenario of SIM_SCENARIOS) {
    const sim = simulateRouting({ scenario });
    const gates = simulationGates(sim);
    assert.equal(sim.provenance, "FIXTURE_TABLE");
    assert.ok(gates.qualityVsAllPro >= 0.98, `${scenario} quality ${gates.qualityVsAllPro}`);
    assert.ok(gates.costVsAllPro <= 0.30, `${scenario} cost ${gates.costVsAllPro}`);
    assert.ok(gates.falseAcceptance <= 0.008, `${scenario} falseAccept ${gates.falseAcceptance}`);
    assert.ok(sim.results.winkit.successRate > sim.results.cheapest.successRate, scenario);
    assert.ok(sim.results.winkit.successRate > sim.results["round-robin"].successRate, scenario);
    assert.equal(sim.results.winkit.aborted, scenario === "auth-outage-storm" ? 9 : 0, scenario);
  }
  const swap = simulateRouting({ scenario: "silent-swap" });
  assert.ok(swap.results.winkit.recoverySteps > 0
    && swap.results.winkit.recoverySteps <= 60,
    `recovery ${swap.results.winkit.recoverySteps}`);
});

test("constants match audited spec", () => {
  assert.equal(C.alphaUcb, 0.40);
  assert.equal(C.tauSlack, 0.08);
  assert.equal(C.tauGate, 0.82);
  assert.equal(C.hCusum, 4.5);
  assert.equal(C.rhoMax, 0.15);
  assert.equal(C.gruntTimeoutMs, 2500);
  assert.equal(C.cooldownMs, 1800_000);
});
