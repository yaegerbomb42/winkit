/* Step 100 SLO registry + capacity/cost model + scale proof + launch gate.
   Failing-first: sloScaleProof/launchReadiness/capacityModel/costModel/
   SLO_REGISTRY/launchGate/scaleProof all grep 0 on origin/main 07e1a57b;
   load-chaos (Step 79) owns sim+scaleModel, observability owns burn
   series, incident-service owns budget policy — none owns per-surface
   SLO targets, COGS math, a proof verdict, or the launch gate.
   Run: node --test tests/slo-scale-proof.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import {
  SLO_SCALE_LIMITS, SLO_REGISTRY, LAUNCH_GATE_ITEMS, SloScaleError,
  listSlos, getSlo, evaluateSlo, capacityModel, runScaleProof,
  evaluateLaunchGate,
} from "../server/winkit/daemon/platform/slo-scale-proof.mjs";

const code = (fn) => { try { fn(); } catch (e) {
  assert.ok(e instanceof SloScaleError, String(e)); return e.code; }
  assert.fail("expected throw"); };

test("registry frozen, per-surface targets in observability bps range, honest sources", () => {
  assert.ok(Object.isFrozen(SLO_REGISTRY) && Object.isFrozen(SLO_SCALE_LIMITS));
  const ids = listSlos().map((s) => s.id);
  assert.deepEqual(ids, ["static-site", "daemon-api", "run-admission",
    "run-completion", "provider-proxy", "journal-replay", "catalog"]);
  for (const slo of SLO_REGISTRY) {
    assert.ok(Object.isFrozen(slo));
    assert.ok(slo.targetBps >= 9000 && slo.targetBps <= 9999, slo.id);
    assert.ok(slo.windowMs > 0 && slo.latencyP95BudgetMs > 0, slo.id);
    // Never claim a live measurement pipeline that is not wired.
    assert.ok(["simulated", "unmeasured"].includes(slo.sourceKind), slo.id);
    assert.ok(slo.measurementSource.length > 0, slo.id);
  }
  assert.equal(getSlo("run-admission").sourceKind, "simulated");
  assert.equal(code(() => getSlo("nope")), "unknown_slo");
});

test("evaluateSlo: thin sample is UNCERTAIN even at 100% good", () => {
  const r = evaluateSlo({ sloId: "daemon-api", good: 50, total: 50,
    latencyP95Ms: 10, latencySamples: 50, source: "simulated" });
  assert.equal(r.verdict, "uncertain");
  assert.equal(r.availability.state, "uncertain");
  assert.equal(r.availability.reason, "insufficient_data");
});

test("evaluateSlo: pass needs availability AND latency; source claim never verified", () => {
  const ok = evaluateSlo({ sloId: "daemon-api", good: 9995, total: 10000,
    latencyP95Ms: 100, latencySamples: 5000, source: "live" });
  assert.equal(ok.verdict, "pass");
  assert.equal(ok.sourceClaim, "live");
  assert.equal(ok.sourceVerified, false); // core cannot verify provenance
  const slow = evaluateSlo({ sloId: "daemon-api", good: 9995, total: 10000,
    latencyP95Ms: 99999, latencySamples: 5000, source: "simulated" });
  assert.equal(slow.verdict, "fail");
  assert.equal(slow.latency.state, "fail");
  const noLatency = evaluateSlo({ sloId: "daemon-api", good: 9995,
    total: 10000, source: "simulated" });
  assert.equal(noLatency.verdict, "uncertain"); // missing != pass
  const bad = evaluateSlo({ sloId: "daemon-api", good: 9000, total: 10000,
    latencyP95Ms: 100, latencySamples: 5000, source: "simulated" });
  assert.equal(bad.verdict, "fail");
  assert.ok(bad.availability.burnRate > 1);
});

test("evaluateSlo rejects forged counts and unknown keys", () => {
  assert.equal(code(() => evaluateSlo({ sloId: "daemon-api", good: 11,
    total: 10, source: "simulated" })), "invalid_counts");
  assert.equal(code(() => evaluateSlo({ sloId: "daemon-api", good: 1.5,
    total: 10, source: "simulated" })), "invalid_counts");
  assert.equal(code(() => evaluateSlo({ sloId: "daemon-api", good: 1,
    total: 10, source: "vibes" })), "invalid_source");
  assert.equal(code(() => evaluateSlo({ sloId: "daemon-api", good: 1,
    total: 10, source: "simulated", taskText: "x" })), "unknown_key");
});

test("capacityModel reuses scaleModel, echoes assumptions, BYO inference is $0", () => {
  const m19 = capacityModel({ preset: "19k" });
  const m1m = capacityModel({ preset: "1M" });
  assert.equal(m19.registeredUsers, 19000);
  assert.equal(m19.runsPerDay, 11400); // 19000*.2*3, load-chaos defaults
  assert.equal(m1m.runsPerDay, 600000);
  assert.equal(m19.inferenceCostUsdToWinkit, 0);
  assert.equal(m19.inferencePayer, "user-byo-key");
  assert.ok(m1m.slotsNeeded > m19.slotsNeeded);
  assert.ok(m1m.monthlyCostUsd > m19.monthlyCostUsd);
  assert.ok(m19.costPerRegisteredUserMonthUsd > 0);
  assert.equal(m19.assumptions.dauFraction, 0.2); // echoed verbatim
  assert.ok(m19.costAssumptions.monthlyCostUsdPerSlot > 0);
  assert.match(m19.costAssumptionsNote, /not a vendor quote/);
  // Bounded slots: slots cover peak concurrency, never fractional.
  assert.ok(Number.isInteger(m1m.slotsNeeded));
  assert.ok(m1m.slotsNeeded * m1m.costAssumptions.concurrentRunsPerSlot
    >= m1m.peakConcurrentRuns);
});

test("capacityModel validates cost assumptions, refuses overflow-shaped input", () => {
  assert.equal(code(() => capacityModel({ preset: "19k",
    costAssumptions: { monthlyCostUsdPerSlot: -1 } })), "invalid_cost_assumption");
  assert.equal(code(() => capacityModel({ preset: "19k",
    costAssumptions: { concurrentRunsPerSlot: 0 } })), "invalid_cost_assumption");
  assert.equal(code(() => capacityModel({ preset: "19k", bogus: 1 })), "unknown_key");
  assert.throws(() => capacityModel({ preset: "2M" })); // load-chaos preset guard
});

test("runScaleProof deterministic, invariants hold, verdicts honest per preset", () => {
  const a = runScaleProof({ seed: 7 });
  const b = runScaleProof({ seed: 7 });
  assert.deepEqual(a.presets.map((p) => p.reportHash),
    b.presets.map((p) => p.reportHash));
  assert.deepEqual(a.presets.map((p) => p.preset), ["19k", "100k", "1M"]);
  for (const p of a.presets) {
    assert.equal(p.invariants.ok, true, p.preset);
    assert.equal(p.uncertainRetried, 0, p.preset);
    assert.ok(["pass", "fail", "uncertain"].includes(p.verdict), p.preset);
    assert.ok(p.capacity.slotsNeeded >= 1, p.preset);
    assert.equal(p.sourceKind, "simulated"); // never dressed as live
  }
  // 1M peak concurrency exceeds the sim worker cap: capped, so the
  // proof cannot claim a clean pass at full concurrency.
  const m1 = a.presets.at(-1);
  assert.equal(m1.workersCapped, true);
  assert.notEqual(m1.verdict, "pass");
  assert.ok(["pass", "fail", "uncertain"].includes(a.verdict));
});

test("runScaleProof chaos variant: faults produce UNCERTAIN, never retried", () => {
  const r = runScaleProof({ seed: 3, presets: ["19k"], chaos: true });
  const p = r.presets[0];
  assert.equal(p.invariants.ok, true);
  assert.ok(p.uncertain > 0, "external steps under fault must be UNCERTAIN");
  assert.equal(p.uncertainRetried, 0);
  assert.equal(code(() => runScaleProof({ presets: ["19k", "19k"] })),
    "invalid_presets");
  assert.equal(code(() => runScaleProof({ seed: -1 })), "invalid_seed");
});

test("launch gate: empty evidence is UNCERTAIN with blockers, never GO", () => {
  const r = evaluateLaunchGate({});
  assert.equal(r.verdict, "uncertain");
  assert.ok(r.blockers.length >= 10);
  assert.ok(r.needsJames.length >= 3); // OAuth ids, real-key proof, UI approval...
  for (const item of LAUNCH_GATE_ITEMS) {
    assert.ok(Object.isFrozen(item));
    assert.ok(item.evidenceRequired.length > 0, item.id);
    assert.ok(["james", "muse", "muse1"].includes(item.owner), item.id);
  }
});

test("launch gate: GO only when every blocking item verified with evidence", () => {
  const evidence = {};
  for (const item of LAUNCH_GATE_ITEMS) {
    evidence[item.id] = { state: "verified", evidenceRef: "pr-or-doc-ref" };
  }
  assert.equal(evaluateLaunchGate({ evidence }).verdict, "go");
  const oneMissing = { ...evidence };
  delete oneMissing["oauth-wired-or-honestly-absent"];
  const r = evaluateLaunchGate({ evidence: oneMissing });
  assert.equal(r.verdict, "uncertain");
  assert.deepEqual(r.blockers, ["oauth-wired-or-honestly-absent"]);
  assert.deepEqual(r.needsJames, ["oauth-wired-or-honestly-absent"]);
  const failed = { ...evidence,
    "checkpoint-replay-reliable": { state: "failed", evidenceRef: "chaos-run" } };
  assert.equal(evaluateLaunchGate({ evidence: failed }).verdict, "no-go");
  // Verified without an evidence ref is not verified.
  const noRef = { ...evidence,
    "rollback-known": { state: "verified", evidenceRef: "" } };
  assert.equal(evaluateLaunchGate({ evidence: noRef }).verdict, "uncertain");
  assert.equal(code(() => evaluateLaunchGate({ evidence: { bogus: {
    state: "verified", evidenceRef: "x" } } })), "unknown_gate_item");
});
