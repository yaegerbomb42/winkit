import test from "node:test";
import assert from "node:assert/strict";
import { VerifierSociety } from "../daemon/runs/intelligence/verifier-society.mjs";
import {
  applyHierarchy, disagreementMetrics, docVerifier, codeVerifier,
  researchVerifier, browserVerifier, registerTaskClassVerifiers,
  VERIFICATION_HIERARCHY,
} from "../daemon/runs/intelligence/verifiers/index.mjs";
import {
  RoutingBrain, Posterior, betaLcb, DriftDetector, VersionEstimator,
} from "../daemon/runs/intelligence/routing-brain.mjs";
import { sprtDecision, effectiveSampleSize } from "../daemon/runs/intelligence/math-core.mjs";

const T0 = 1_700_000_000_000;
const society = (opts = {}) => new VerifierSociety({ now: () => T0, ...opts });

test("hierarchy ranks deterministic above self-report", () => {
  assert.deepEqual([...VERIFICATION_HIERARCHY], [
    "deterministic", "tool", "reconcile", "user", "independent-model", "self-report",
  ]);
  const h = applyHierarchy([
    { tier: "self-report", verdict: "accept", confidence: 1, weight: 3 },
    { tier: "deterministic", verdict: "reject", confidence: 1, weight: 1 },
  ]);
  assert.equal(h.applied, true);
  assert.equal(h.decision, "reject");
  assert.equal(h.tier, "deterministic");
  assert.equal(h.override, true);
});

test("self-report alone cannot accept", () => {
  const h = applyHierarchy([
    { tier: "self-report", verdict: "accept", confidence: 1, weight: 2 },
  ]);
  assert.equal(h.decision, "escalate");
});

test("tool confirmation beats independent model and self-report", () => {
  const h = applyHierarchy([
    { tier: "independent-model", verdict: "reject", confidence: 0.9, weight: 2 },
    { tier: "self-report", verdict: "reject", confidence: 1, weight: 2 },
    { tier: "tool", verdict: "accept", confidence: 1, weight: 1 },
  ]);
  assert.equal(h.decision, "accept");
  assert.equal(h.tier, "tool");
});

test("task-class deterministic verifiers: doc/code/research/browser", () => {
  const doc = docVerifier({ requiredHeadings: ["Summary"], mustInclude: ["port 8080"] });
  assert.equal(doc.verify({ text: "# Summary\nDaemon listens on port 8080." }).verdict, "accept");
  assert.equal(doc.verify({ text: "no heading" }).verdict, "reject");
  assert.equal(doc.verify({}).verdict, "abstain");

  const code = codeVerifier({ requiredSymbols: ["add"] });
  assert.equal(code.verify({ code: "export function add(a,b){ return a+b; }" }).verdict, "accept");
  assert.equal(code.verify({ code: "export function add(a,b){ return eval(a+b); }" }).verdict, "reject");
  assert.equal(code.verify({ code: "function add( {" }).verdict, "reject");
  assert.equal(code.verify({ text: "not code" }).verdict, "abstain");

  const research = researchVerifier({ sources: { paper: "Winkit holds a verification reserve." } });
  assert.equal(research.verify({
    citations: [{ sourceId: "paper", quote: "holds a verification reserve" }],
  }).verdict, "accept");
  assert.equal(research.verify({
    citations: [{ sourceId: "paper", quote: "spends the reserve on generation" }],
  }).verdict, "reject");

  const browser = browserVerifier();
  assert.equal(browser.verify({
    snapshot: { url: "https://winkit.live/", status: 200, title: "Winkit", text: "Winkit home" },
    expect: { url: "https://winkit.live/", status: 200, contains: ["Winkit"] },
  }).verdict, "accept");
  assert.equal(browser.verify({
    snapshot: { url: "https://winkit.live/", status: 404, title: "missing", text: "404 not found" },
    expect: { status: 200 },
  }).verdict, "reject");
});

test("society hierarchy: deterministic reject vetoes self-report accept", async () => {
  const s = society();
  s.register(docVerifier({ requiredHeadings: ["Summary"] }));
  s.register({
    id: "self", kind: "self-report",
    verify: () => ({ verdict: "accept", confidence: 1, reasons: ["i am sure"] }),
  });
  const r = await s.verify({ text: "no heading here" });
  assert.equal(r.decision, "reject");
  assert.ok(r.hierarchy?.tier === "deterministic" || r.veto);
  assert.ok(r.disagreement.rate >= 0);
});

test("self-report accept without higher tier escalates, never done", async () => {
  const s = society();
  s.register({
    id: "self", kind: "self-report",
    verify: () => ({ verdict: "accept", confidence: 1, reasons: ["trust me"] }),
  });
  const r = await s.verify({ text: "claim" });
  assert.equal(r.decision, "escalate");
});

test("protected verification reserve held against generation spend", () => {
  const s = society();
  const held = s.holdReserve({ budgetTokens: 1000, tokens: 200 });
  assert.equal(held.held, true);
  assert.equal(held.tokens, 200);
  assert.equal(s.spendGeneration(800).ok, true);
  const blocked = s.spendGeneration(1);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "verification-reserve-protected");
  assert.equal(s.spendVerification(200).ok, true);
  s.releaseReserve();
  assert.equal(s.spendGeneration(1).ok, true);
});

test("false-accept and false-reject accounting", async () => {
  const s = society();
  s.register({ id: "always", kind: "tool",
    verify: () => ({ verdict: "accept", confidence: 1, reasons: [] }) });
  const a = await s.verify({ text: "actually false" });
  assert.equal(s.recordOutcome(a.id, "reject").falseAccept, true);
  s.register({ id: "deny", kind: "tool",
    verify: () => ({ verdict: "reject", confidence: 1, reasons: [] }) });
  // tool tier split → escalate, not a reject. Use a dedicated reject society.
  const s2 = society();
  s2.register({ id: "deny", kind: "deterministic",
    verify: () => ({ verdict: "reject", confidence: 1, reasons: ["no"] }) });
  const b = await s2.verify({ text: "actually true" });
  assert.equal(b.decision, "reject");
  assert.equal(s2.recordOutcome(b.id, "accept").falseReject, true);
  assert.equal(s.stats().falseAccepts, 1);
  assert.equal(s2.stats().falseRejects, 1);
  assert.equal(s2.stats().falseRejectRate, 1);
});

test("disagreement metrics rise when verifiers split", async () => {
  const d = disagreementMetrics([
    { verdict: "accept", tier: "tool" },
    { verdict: "reject", tier: "user" },
  ]);
  assert.equal(d.pairs, 1);
  assert.equal(d.rate, 1);
  const s = society();
  s.register({ id: "t", kind: "tool", verify: () => ({ verdict: "accept", confidence: 1 }) });
  s.register({ id: "u", kind: "user", verify: () => ({ verdict: "reject", confidence: 1 }) });
  const r = await s.verify({ text: "split" });
  assert.equal(r.decision, "accept"); // tool > user
  assert.equal(r.disagreement.rate, 1);
  assert.ok(s.stats().disagreementRate > 0);
});

test("SPRT independent accepts, correlated stays uncertain", () => {
  const votes = Array(3).fill({ approve: true, sensitivity: 0.9, falsePositive: 0.15 });
  assert.equal(sprtDecision(votes, { rhoBar: 0 }).decision, "ACCEPT");
  const corr = sprtDecision(votes, { rhoBar: 0.5, kMax: 3 });
  assert.equal(corr.kEff, 1.5);
  assert.equal(corr.decision, "UNCERTAIN");
  assert.ok(Math.abs(effectiveSampleSize(3, 1) - 1) < 0.01);
});

test("society records SPRT on independent-model ballots", async () => {
  const s = society();
  for (const id of ["m1", "m2", "m3"]) {
    s.register({ id, kind: "independent-model",
      verify: () => ({ verdict: "accept", confidence: 0.9, reasons: [] }) });
  }
  const r = await s.verify({ text: "claim" });
  assert.ok(r.sprt);
  assert.ok(r.sprt.kEff > 0);
  assert.ok(["ACCEPT", "CONTINUE", "UNCERTAIN", "REJECT"].includes(r.sprt.decision));
});

test("LCB is below the mean and cheapest-under-LCB skips weak cheap models", () => {
  const p = new Posterior(8, 2);
  assert.ok(p.lcb() < p.mean());
  assert.ok(betaLcb(8, 2) < 8 / 10);
  const models = [
    { id: "cheap", unitCost: 0, contextTokens: 8000, quota: { rpd: 100 },
      capabilities: { reasoning: 0.2 } },
    { id: "dear", unitCost: 5, contextTokens: 8000, quota: { rpd: 100 },
      capabilities: { reasoning: 0.95 } },
  ];
  const b = new RoutingBrain({ models, seed: 1, exploration: 0, minSuccessProb: 0.5 });
  for (let i = 0; i < 20; i++) {
    b.observe({ modelId: "cheap", success: false });
    b.observe({ modelId: "dear", success: true });
  }
  const pick = b.cheapestUnderLcb({ kind: "reasoning", tokens: 100 }, { minSuccessProb: 0.5 });
  assert.equal(pick.model.id, "dear");
  const none = b.cheapestUnderLcb({ kind: "reasoning", tokens: 100 }, { minSuccessProb: 0.99 });
  assert.equal(none, null);
  const route = b.choose({ kind: "reasoning", tokens: 100 }, { minSuccessProb: 0.5, policy: "lcb" });
  assert.equal(route.model.id, "dear");
  assert.equal(route.record.type, "DecisionRecord");
  assert.equal(route.record.policy, "cheapest-lcb");
});

test("every route writes a DecisionRecord; exploration stays feasible", () => {
  const models = [
    { id: "a", unitCost: 1, contextTokens: 100, quota: { rpd: 2 },
      capabilities: { reasoning: 0.8, tool: 0 } },
    { id: "b", unitCost: 2, contextTokens: 8000, quota: { rpd: 100 },
      capabilities: { reasoning: 0.8, tool: 1 } },
  ];
  const b = new RoutingBrain({ models, seed: 4, exploration: 1 });
  b.observe({ modelId: "a", success: true });
  b.observe({ modelId: "a", success: true }); // quota exhausted
  assert.equal(b.quotaShadowPrice("a"), Infinity);
  for (let i = 0; i < 12; i++) {
    const c = b.choose({ kind: "reasoning", tokens: 50, tools: true });
    assert.equal(c.model.id, "b");
    assert.equal(c.record.type, "DecisionRecord");
    assert.ok(c.record.feasible.every((id) => id === "b"));
  }
  assert.equal(b.records.length, 12);
});

test("CUSUM drift and version estimator alarm on silent swap", () => {
  const d = new DriftDetector({ k: 0.05, h: 0.4 });
  let alarmed = false;
  for (let i = 0; i < 20; i++) alarmed = d.observe(0.9, 0) || alarmed;
  assert.equal(alarmed, true);
  assert.ok(d.alarms >= 1);

  const v = new VersionEstimator();
  assert.equal(v.observe("1.0").changed, false);
  assert.equal(v.observe("1.0").changed, false);
  const swap = v.observe("2.0");
  assert.equal(swap.changed, true);
  assert.equal(swap.prev, "1.0");

  const models = [{ id: "m", unitCost: 1, contextTokens: 8000, quota: { rpd: 100 },
    capabilities: { reasoning: 0.9 }, version: "1.0" }];
  const b = new RoutingBrain({ models, seed: 2, exploration: 0 });
  for (let i = 0; i < 8; i++) b.observe({ modelId: "m", success: true, version: "1.0" });
  const before = b._post("reasoning", "m").n;
  const out = b.observe({ modelId: "m", success: true, version: "2.0" });
  assert.equal(out.versionChanged, true);
  assert.equal(out.drifted, true);
  assert.ok(b._post("reasoning", "m").alpha < 2 + before); // widened
});

test("conditional cascade s/f/q are measured, not assumed", () => {
  const b = new RoutingBrain({ models: [], seed: 1 });
  // 2 cheap successes, 1 false reject; 2 cheap fails, 2 detected; 1 recovery
  b.recordCascade({ cheapSuccess: true, verifierRejected: false });
  b.recordCascade({ cheapSuccess: true, verifierRejected: true });
  b.recordCascade({ cheapSuccess: false, verifierRejected: true, strongSuccess: true });
  b.recordCascade({ cheapSuccess: false, verifierRejected: true, strongSuccess: false });
  const st = b.cascadeStats();
  assert.equal(st.f, 0.5);
  assert.equal(st.s, 1);
  assert.equal(st.q, 0.5);
  const { economics, measured } = b.measuredCascadeEconomics({
    cheapProb: 0.75, cheapCostUsd: 0.02, verifyCostUsd: 0.01, strongCostUsd: 0.2,
  });
  assert.equal(measured.s, 1);
  assert.ok(economics.expectedCostUsd > 0.02);
  const c = b.choose;
  assert.equal(typeof c, "function");
});
