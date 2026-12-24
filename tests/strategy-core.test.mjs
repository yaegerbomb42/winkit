import test from "node:test";
import assert from "node:assert/strict";
import { isQualifiedTask, secondTaskRates, funnelSecondTask,
  minimumPriceCredits, uncertaintyReserveUsd, planVariableBudgetUsd,
  freeActivationCredits, maxFreeSubsidyUsd, computeCacUsd, dailyThroughput,
  erlangC, requiredSlots, occupancyReleaseFactor, sampleSizePerArm,
  sequentialDesign, experimentDecision, validateExperimentSpec,
  validateExecutionContract, compilerValue, serialReliability, shouldDelegate,
  selectContext, shadowPriceUpdate, chooseRoute, cascadeEconomics,
  EXECUTION_POLICIES, choosePolicy, calibrationRecord, rankNextActions,
  providerLoss, betaReliability, sybilPayoff, costTailStats,
  costPerRetainedUserUsd, weeklyScorecard, TELEMETRY_EVENTS }
  from "../daemon/runs/intelligence/strategy-core.mjs";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("astra funnel: 30/75/40/80 = 7.2%; second-initiate beats first-success", () => {
  near(funnelSecondTask({ initiate: .3, firstSuccess: .75, secondInitiate: .4, secondSuccess: .8 }), .072);
  const a = funnelSecondTask({ initiate: .3, firstSuccess: .9, secondInitiate: .4, secondSuccess: .8 });
  const b = funnelSecondTask({ initiate: .3, firstSuccess: .75, secondInitiate: .55, secondSuccess: .8 });
  near(a, .0864); near(b, .099); assert.ok(b > a);
  assert.deepEqual(secondTaskRates({ eligibleVisitors: 1000, firstTaskSuccesses: 225, secondTaskUsers: 72 }),
    { perVisitor: .072, perActivated: .32 });
});
test("qualified task excludes retries/clarifications/subagents/splits", () => {
  const base = { distinctObjective: 1, userInitiated: 1, observableOutcome: 1, completionCheckPassed: 1 };
  assert.equal(isQualifiedTask(base), true);
  for (const k of ["isRetry", "isClarification", "isSubagent", "isSplitFragment"])
    assert.equal(isQualifiedTask({ ...base, [k]: true }), false);
  assert.equal(isQualifiedTask({ ...base, completionCheckPassed: false }), false);
});
test("astra pricing: $0.08+$0.01 at 65% margin 3% fee = 29 credits", () => {
  assert.equal(minimumPriceCredits({ expectedCostUsd: .08, supportRiskUsd: .01 }), 29);
  assert.equal(minimumPriceCredits({ expectedCostUsd: .08, margin: .98 }), null);
  near(uncertaintyReserveUsd({ meanCostUsd: .08, q90CostUsd: .28, lambda: .5 }), .1);
  near(planVariableBudgetUsd(19), 6.08); near(planVariableBudgetUsd(49), 15.68);
  near(planVariableBudgetUsd(149), 47.68);
});
test("free activation funds two tasks; subsidy/CAC math", () => {
  assert.equal(freeActivationCredits({ firstTaskCredits: 30, secondTaskCredits: 30, recoveryCredits: 15 }), 75);
  near(maxFreeSubsidyUsd({ conversionProb: .04, lifetimeContributionUsd: 60 }), .8);
  near(computeCacUsd({ freeCostPerUserUsd: .4, conversionProb: .04 }), 10);
  near(computeCacUsd({ freeCostPerUserUsd: .4, conversionProb: .01 }), 40);
});
test("astra capacity: 3 slots 10min = 432/day, 259 at 60%; Erlang-C table", () => {
  near(dailyThroughput({ slots: 3, meanOccupiedMinutes: 10 }), 432);
  near(dailyThroughput({ slots: 3, meanOccupiedMinutes: 10, utilization: .6 }), 259.2);
  const e60 = erlangC({ slots: 3, arrivalPerHour: 10.8, meanServiceMinutes: 10 });
  near(e60.utilization, .6); assert.ok(Math.abs(e60.waitProbability - .35) < .02, e60.waitProbability);
  assert.ok(Math.abs(e60.meanWaitMinutes - 3.0) < .3, e60.meanWaitMinutes);
  const e90 = erlangC({ slots: 3, arrivalPerHour: 16.2, meanServiceMinutes: 10 });
  assert.ok(Math.abs(e90.waitProbability - .82) < .02); assert.ok(Math.abs(e90.meanWaitMinutes - 27.2) < 1);
  assert.equal(erlangC({ slots: 3, arrivalPerHour: 20, meanServiceMinutes: 10 }).stable, false);
  assert.equal(requiredSlots({ peakArrivalPerHour: 30, meanOccupiedMinutes: 10 }), 9);
  near(occupancyReleaseFactor({ taskMinutes: 10, computerMinutes: 4 }), 2.5);
});
test("astra power: 20->30 needs 294/arm, 20->25 needs 1094; sequential 392", () => {
  assert.ok(Math.abs(sampleSizePerArm({ baseline: .2, target: .3 }) - 294) <= 2);
  assert.ok(Math.abs(sampleSizePerArm({ baseline: .2, target: .25 }) - 1094) <= 3);
  assert.ok(Math.abs(sampleSizePerArm({ baseline: .05, target: .1 }) - 435) <= 3);
  const d = sequentialDesign({ baseline: .2, target: .3 });
  near(d.zBoundary, 2.394); assert.ok(Math.abs(d.maxUsersPerArm - 392) <= 3, d.maxUsersPerArm);
  assert.equal(d.defaultOnInconclusive, "control");
});
test("experiment decisions + registry gate rejects bandit landing / 3 arms", () => {
  assert.equal(experimentDecision({ z: 2.5, observedEffect: .06 }), "ship-candidate");
  assert.equal(experimentDecision({ z: 2.5, observedEffect: .02 }), "continue");
  assert.equal(experimentDecision({ z: -2.5 }), "kill");
  assert.equal(experimentDecision({ z: 0, atMaxSample: true }), "inconclusive");
  assert.equal(experimentDecision({ z: 0, conditionalPower: .05 }), "stop-futility");
  assert.equal(experimentDecision({ z: 3, guardrailBreached: true }), "pause-guardrail");
  const ok = { variants: [{ id: "a" }, { id: "b" }], primaryMetric: "qualified_second_task_7d",
    minimumWorthwhileEffect: .05, maxUsersPerArm: 392, matureCohortsOnly: true };
  assert.equal(validateExperimentSpec(ok).valid, true);
  assert.ok(validateExperimentSpec({ ...ok, variants: [1, 2, 3] }).errors.includes("exactly-2-arms-required"));
  assert.ok(validateExperimentSpec({ ...ok, method: "bandit", surface: "landing" })
    .errors.includes("bandit-not-for-landing"));
});
test("execution contract, compiler value, society reliability, delegation", () => {
  const c = { objective: "x", taskClass: "doc", inputs: ["a"], deliverables: ["d"],
    successConditions: ["totals reconcile"], constraints: { maxCredits: 40, maxWallSeconds: 300 },
    permissions: { read: ["a"], write: ["ws"], externalActions: false },
    executionPolicy: { initialRoute: "economy" }, verification: { method: "deterministic" } };
  assert.equal(validateExecutionContract(c).valid, true);
  assert.equal(validateExecutionContract({ objective: "x" }).valid, false);
  assert.ok(compilerValue({ deltaSuccessProb: .1, outcomeValueUsd: 1, deltaCostUsd: .05 }) > 0);
  near(serialReliability(Array(5).fill(.95)), .7738, 1e-3);
  near(serialReliability(Array(10).fill(.95)), .5987, 1e-3);
  // Astra: +10pp on $0.50 outcome vs $0.08 delegate = no; on $5 = yes
  assert.equal(shouldDelegate({ deltaSuccessProb: .1, outcomeValueUsd: .5, delegateCostUsd: .08 }).delegate, false);
  assert.equal(shouldDelegate({ deltaSuccessProb: .1, outcomeValueUsd: 5, delegateCostUsd: .08 }).delegate, true);
});
test("context auth-first, shadow price, cheapest LCB route, realistic cascade", () => {
  const { selected } = selectContext([
    { id: "secret", authorized: false, relevance: 1, tokenLength: 10 },
    { id: "a", authorized: true, relevance: .9, tokenLength: 100 },
    { id: "b", authorized: true, relevance: .5, tokenLength: 100 }], { tokenBudget: 150 });
  assert.deepEqual(selected.map((s) => s.id), ["a"]);
  near(shadowPriceUpdate({ price: 1, usage: 120, budget: 100, eta: .01 }), 1.2);
  const r = chooseRoute([
    { id: "cheap-unreliable", costUsd: .02, successLcb: .6 },
    { id: "cheap-ok", costUsd: .05, successLcb: .9 },
    { id: "strong", costUsd: .2, successLcb: .95 }], { minSuccessProb: .85 });
  assert.equal(r.id, "cheap-ok");
  assert.equal(chooseRoute([{ costUsd: .01, successLcb: .5 }], { minSuccessProb: .9 }), null);
  const casc = cascadeEconomics({ cheapProb: .75, cheapCostUsd: .02, verifyCostUsd: .01,
    strongCostUsd: .2, sensitivity: .8, falseReject: .05, conditionalRecovery: .7 });
  near(casc.fallbackProb, .2375); near(casc.expectedCostUsd, .0775); near(casc.successProb, .89);
});
test("OCEC five policies, minimum sufficient, calibration record", () => {
  assert.deepEqual(EXECUTION_POLICIES.map((p) => p.id), ["P0", "P1", "P2", "P3", "P4"]);
  const chosen = choosePolicy([
    { policy: "P1", predictedCostUsd: .02, successLcb: .7 },
    { policy: "P2", predictedCostUsd: .05, successLcb: .9 },
    { policy: "P4", predictedCostUsd: .3, successLcb: .97 }],
    { minSuccessProb: .85, maxCostUsd: .1 });
  assert.equal(chosen.policy, "P2");
  const rec = calibrationRecord({ taskClass: "document_analysis", policy: "P2",
    estimatedCostUsd: .05, actualCostUsd: .042, estimatedSuccess: .87,
    verificationType: "deterministic", verifiedSuccess: true, wallSeconds: 18 });
  near(rec.costErrorUsd, -.008); near(rec.calibrationError, -.13);
});
test("next action, matching loss B wins, beta, sybil, tails, scorecard", () => {
  const ranked = rankNextActions([
    { id: "x", acceptProb: .5, successProb: .8, userValueUsd: 1, costUsd: .05 },
    { id: "y", acceptProb: .1, successProb: .8, userValueUsd: 1, costUsd: .05 }]);
  assert.equal(ranked[0].id, "x");
  const loss = (c, t, p) => providerLoss({ costUsd: c, completionMinutes: t, successProb: p,
    delayCostPerMinute: .005, failureCostUsd: .5 });
  near(loss(.05, 8, .9), .14); near(loss(.09, 5, .98), .125); near(loss(.03, 15, .75), .23);
  near(betaReliability({ successes: 1, failures: 0 }).mean, 2 / 3);
  near(betaReliability({ successes: 99, failures: 1 }).mean, 100 / 102);
  assert.ok(sybilPayoff({ benefit: 10, onboardingCost: 1, detectionProb: .5, recoverableLoss: 10 }) < 0);
  const tails = costTailStats([.01, .02, .03, .04, 1]);
  assert.equal(tails.q99, 1); assert.ok(tails.cvar95 >= .04);
  near(costPerRetainedUserUsd({ totalCostUsd: 72, retainedUsers: 72 }), 1);
  assert.equal(weeklyScorecard({}).length, 12);
  assert.ok(TELEMETRY_EVENTS.includes("second_task_qualified"));
});
