// Strategy core — adopted from Astra strategic review 2026-12-19, audited
// vs existing. Thesis: cheapest reliable way to delegate another task;
// north star = qualified second task within 7 days. Sophistication is an
// expense until it measurably improves user outcomes.
// ADOPTED (new): qualified-task definition + two denominators, credit
// pricing (100cr=$1 retail, margin formula, uncertainty reserve), plan
// variable-cost budgets, free activation subsidy math, Erlang-C capacity +
// occupancy release, 2-arm sequential experiment design/power/decision,
// execution-contract validation, conditional-delegation rule, context
// selection score (auth filter first), shadow-price update, cheapest-route
// LCB constraint + realistic cascade (verifier sensitivity/false-reject),
// OCEC five policies P0-P4 + calibration record, next-action ranking,
// provider matching loss, Beta reliability, Sybil payoff, cost CVaR,
// telemetry entities/events + weekly scorecard shape.
// ALREADY PRESENT (not duplicated): second_task funnel + both rates
// (shared/metrics.mjs), sticky experiment assignment (shared/experiments.mjs),
// society constitution/reputation (society.mjs — now conditional, see
// shouldDelegate), routing bandit posteriors (routing-brain.mjs), token
// market auction (trajectory-compiler.mjs — shadow prices supersede bidding
// for cross-job allocation), Context OS paging (context-os.mjs), tiers
// $19/$49/$149 waitlist checkout stub (daemon/billing/checkout.mjs).
// DEFERRED by Astra decision: external compute marketplace, public bidding,
// transferable tokens, bandits for landing pages, standing agent society
// as default path. Internal accounting now; marketplace later.
const fin = (v, d = 0) => Number.isFinite(v) ? v : d;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(fin(v), 0, 1);

// --- North star: qualified second task, two denominators ---
/** A task qualifies only if distinct, user-initiated, observable, checked;
 *  retries/clarifications/subagents/split fragments never qualify. */
export function isQualifiedTask(t = {}) {
  return Boolean(t.distinctObjective && t.userInitiated && t.observableOutcome
    && t.completionCheckPassed && !t.isRetry && !t.isClarification
    && !t.isSubagent && !t.isSplitFragment);
}
export function secondTaskRates({ eligibleVisitors = 0, firstTaskSuccesses = 0,
  secondTaskUsers = 0 } = {}) {
  const rate = (n, d) => d > 0 ? clamp01(n / d) : null;
  return { // acquisition denominator is primary for landing experiments;
    // conditional rate only diagnoses retention (selection-effect trap).
    perVisitor: rate(secondTaskUsers, eligibleVisitors),
    perActivated: rate(secondTaskUsers, firstTaskSuccesses) };
}
export const funnelSecondTask = ({ initiate = 0, firstSuccess = 0,
  secondInitiate = 0, secondSuccess = 0 } = {}) =>
  clamp01(initiate) * clamp01(firstSuccess)
  * clamp01(secondInitiate) * clamp01(secondSuccess);

// --- Credits & pricing: 100 credits = $1 retail (not token promise) ---
export const CREDITS_PER_DOLLAR = 100;
export function minimumPriceCredits({ expectedCostUsd, supportRiskUsd = 0,
  margin = 0.65, paymentFee = 0.03, uncertaintyReserveUsd = 0 } = {}) {
  const denom = 1 - fin(margin) - fin(paymentFee);
  if (denom <= 0) return null; // margin+fee >= 100%: no sustainable price
  const usd = (Math.max(0, fin(expectedCostUsd)) + Math.max(0, fin(supportRiskUsd))
    + Math.max(0, fin(uncertaintyReserveUsd))) / denom;
  return Math.ceil(usd * CREDITS_PER_DOLLAR);
}
/** Heavy-tail reserve: lambda * (Q90 - mean), floored at 0. Heuristic. */
export const uncertaintyReserveUsd = ({ meanCostUsd, q90CostUsd, lambda = 0.5 } = {}) =>
  Math.max(0, fin(lambda)) * Math.max(0, fin(q90CostUsd) - fin(meanCostUsd));
export const PLAN_ECONOMICS = Object.freeze({
  free: Object.freeze({ priceUsdMonthly: 0, includedCredits: 100 }),
  "always-on": Object.freeze({ priceUsdMonthly: 19, includedCredits: 1500 }),
  pro: Object.freeze({ priceUsdMonthly: 49, includedCredits: 4000 }),
  team: Object.freeze({ priceUsdMonthly: 149, includedCredits: 12000 }),
});
/** Max monthly variable spend per plan at target margin; bounded credits,
 *  never unlimited until cost distribution is understood. */
export function planVariableBudgetUsd(priceUsdMonthly, { margin = 0.65, paymentFee = 0.03 } = {}) {
  return Math.max(0, fin(priceUsdMonthly)) * Math.max(0, 1 - fin(margin) - fin(paymentFee));
}
/** Free tier funds an activation journey: first task + second attempt +
 *  recovery allowance. Success on task 1 must not exhaust the budget. */
export function freeActivationCredits({ firstTaskCredits, secondTaskCredits,
  recoveryCredits = 0 } = {}) {
  return Math.ceil(Math.max(0, fin(firstTaskCredits))
    + Math.max(0, fin(secondTaskCredits)) + Math.max(0, fin(recoveryCredits)));
}
export const maxFreeSubsidyUsd = ({ conversionProb, lifetimeContributionUsd,
  safetyFactor = 3 } = {}) =>
  safetyFactor > 0 ? clamp01(conversionProb) * Math.max(0, fin(lifetimeContributionUsd)) / safetyFactor : 0;
export const computeCacUsd = ({ freeCostPerUserUsd, conversionProb } = {}) =>
  conversionProb > 0 ? Math.max(0, fin(freeCostPerUserUsd)) / clamp01(conversionProb) : null;

// --- Capacity: beyond 3 slots (M/M/K Erlang-C approximation) ---
export function dailyThroughput({ slots, meanOccupiedMinutes, utilization = 1 } = {}) {
  if (!(slots > 0) || !(meanOccupiedMinutes > 0)) return 0;
  return 1440 * slots / meanOccupiedMinutes * clamp01(utilization);
}
/** Erlang-C: P(wait) and mean queue wait. Poisson/exponential assumptions;
 *  real agent workloads are burstier — treat as lower bound on waiting. */
export function erlangC({ slots, arrivalPerHour, meanServiceMinutes } = {}) {
  const k = Math.trunc(fin(slots));
  if (k < 1 || !(arrivalPerHour > 0) || !(meanServiceMinutes > 0))
    return { utilization: 0, waitProbability: 0, meanWaitMinutes: 0, stable: true };
  const mu = 60 / meanServiceMinutes;          // services/hour/slot
  const a = arrivalPerHour / mu;               // offered load (erlangs)
  const u = a / k;
  if (u >= 1) return { utilization: u, waitProbability: 1, meanWaitMinutes: Infinity, stable: false };
  let sum = 0, term = 1;
  for (let n = 0; n < k; n++) { if (n > 0) term *= a / n; sum += term; }
  const tail = term * (a / k) / (1 - u);       // a^k/k!/(1-u)
  const waitProbability = tail / (sum + tail);
  return { utilization: u, waitProbability,
    meanWaitMinutes: waitProbability / (k * mu - arrivalPerHour) * 60, stable: true };
}
export const requiredSlots = ({ peakArrivalPerHour, meanOccupiedMinutes,
  targetUtilization = 0.6 } = {}) =>
  targetUtilization > 0
    ? Math.ceil(Math.max(0, fin(peakArrivalPerHour)) * Math.max(0, fin(meanOccupiedMinutes)) / 60 / targetUtilization)
    : null;
/** Releasing the computer during pure reasoning/waits multiplies capacity. */
export const occupancyReleaseFactor = ({ taskMinutes, computerMinutes } = {}) =>
  computerMinutes > 0 ? fin(taskMinutes) / fin(computerMinutes) : null;

// --- Experiments: 2-arm randomized, sequential, no landing bandits ---
const Z = { alpha05: 1.959964, power80: 0.841621 };
/** Users per arm, two-proportion normal approximation (planning estimate). */
export function sampleSizePerArm({ baseline, target, zAlpha = Z.alpha05, zPower = Z.power80 } = {}) {
  const p0 = clamp01(baseline), p1 = clamp01(target);
  if (p1 <= p0) return null;
  const pbar = (p0 + p1) / 2;
  const num = (zAlpha * Math.sqrt(2 * pbar * (1 - pbar))
    + zPower * Math.sqrt(p0 * (1 - p0) + p1 * (1 - p1))) ** 2;
  return Math.ceil(num / (p1 - p0) ** 2);
}
/** 3-look Bonferroni: alpha/look, |Z| boundary; conservative, auditable. */
export function sequentialDesign({ baseline, target, looks = 3, alpha = 0.05 } = {}) {
  const perLookAlpha = alpha / Math.max(1, looks);
  // two-sided z for alpha/3=0.01667 is 2.394; rational approx via table+fallback
  const zBoundary = Math.abs(perLookAlpha - 0.05 / 3) < 1e-9 ? 2.394
    : Math.sqrt(2) * inverseErfApprox(1 - perLookAlpha);
  return { looks, alphaTotal: alpha, perLookAlpha, zBoundary,
    lookFractions: Array.from({ length: looks }, (_, i) => (i + 1) / looks),
    maxUsersPerArm: sampleSizePerArm({ baseline, target, zAlpha: zBoundary }),
    fixedUsersPerArm: sampleSizePerArm({ baseline, target }),
    matureCohortsOnly: true, defaultOnInconclusive: "control" };
}
function inverseErfApprox(x) { // Abramowitz-Stegun 7.1.26 inverse via Winitzki
  const a = 0.147, ln = Math.log(1 - x * x);
  const t = 2 / (Math.PI * a) + ln / 2;
  return Math.sign(x) * Math.sqrt(Math.sqrt(t * t - ln / a) - t);
}
/** Four outcomes; inconclusive is essential, control retained by default. */
export function experimentDecision({ z, zBoundary = 2.394, observedEffect = 0,
  minWorthwhileEffect = 0.05, conditionalPower = null, guardrailBreached = false,
  atMaxSample = false } = {}) {
  if (guardrailBreached) return "pause-guardrail";
  if (fin(z) <= -zBoundary) return "kill";
  if (fin(z) >= zBoundary && fin(observedEffect) >= fin(minWorthwhileEffect)) return "ship-candidate";
  if (conditionalPower !== null && fin(conditionalPower) < 0.1) return "stop-futility";
  if (atMaxSample) return "inconclusive";
  return "continue";
}
/** Registry gate for NEW experiments: exactly 2 arms, predeclared primary
 *  metric + minimum worthwhile effect + max sample. Bandits rejected for
 *  landing (7-day delayed reward); allowed only fast-feedback routing. */
export function validateExperimentSpec(spec = {}) {
  const errors = [];
  if (!Array.isArray(spec.variants) || spec.variants.length !== 2)
    errors.push("exactly-2-arms-required");
  if (spec.method === "bandit" && spec.surface === "landing")
    errors.push("bandit-not-for-landing");
  if (!spec.primaryMetric) errors.push("primary-metric-required");
  if (!(spec.minimumWorthwhileEffect > 0)) errors.push("min-worthwhile-effect-required");
  if (!(spec.maxUsersPerArm > 0)) errors.push("max-sample-required");
  if (spec.matureCohortsOnly !== true) errors.push("mature-cohorts-only-required");
  return { valid: errors.length === 0, errors };
}

// --- Brain execution contract + conditional delegation ---
export const CONTRACT_REQUIRED = ["objective", "taskClass", "inputs", "deliverables",
  "successConditions", "constraints", "permissions", "executionPolicy", "verification"];
export function validateExecutionContract(c = {}) {
  const errors = CONTRACT_REQUIRED.filter((f) => c[f] === undefined || c[f] === null
    || (Array.isArray(c[f]) && !c[f].length));
  const k = c.constraints || {};
  if (!(k.maxCredits > 0)) errors.push("constraints.maxCredits");
  if (!(k.maxWallSeconds > 0)) errors.push("constraints.maxWallSeconds");
  if (!c.verification?.method) errors.push("verification.method");
  if (c.permissions?.externalActions === undefined) errors.push("permissions.externalActions");
  return { valid: errors.length === 0, errors };
}
/** Compiler must pay for itself: dP*V - dC - dT*v > 0. */
export const compilerValue = ({ deltaSuccessProb, outcomeValueUsd,
  deltaCostUsd = 0, deltaSeconds = 0, delayCostPerSecond = 0 } = {}) =>
  fin(deltaSuccessProb) * fin(outcomeValueUsd) - fin(deltaCostUsd)
  - fin(deltaSeconds) * fin(delayCostPerSecond);
/** Standing society multiplies failure: prod of required-step reliability. */
export const serialReliability = (stepProbs = []) =>
  stepProbs.reduce((p, s) => p * clamp01(s), 1);
/** Delegate only when expected gain beats delegate+coordination+delay. */
export function shouldDelegate({ deltaSuccessProb, outcomeValueUsd,
  delegateCostUsd = 0, coordinationCostUsd = 0, deltaSeconds = 0,
  delayCostPerSecond = 0 } = {}) {
  const benefit = fin(deltaSuccessProb) * fin(outcomeValueUsd);
  const cost = fin(delegateCostUsd) + fin(coordinationCostUsd)
    + fin(deltaSeconds) * fin(delayCostPerSecond);
  return { delegate: benefit > cost, benefitUsd: benefit, costUsd: cost };
}

// --- Context OS: evidence/state, auth filter before scoring ---
export const CONTEXT_MEMORY_TYPES = ["working", "project", "preferences",
  "evidence", "execution-history"];
export function selectContext(items = [], { tokenBudget = 0, gamma = 1 } = {}) {
  const scored = items
    .filter((i) => i.authorized === true) // authorization before relevance
    .map((i) => ({ ...i, score: clamp01(i.relevance) * clamp01(i.validity ?? 1)
      * clamp01(i.confidence ?? 1) / Math.max(1, fin(i.tokenLength, 1)) ** fin(gamma, 1) }))
    .sort((a, b) => b.score - a.score);
  const selected = []; let used = 0;
  for (const i of scored) {
    const t = Math.max(0, fin(i.tokenLength));
    if (used + t <= tokenBudget) { selected.push(i); used += t; }
  }
  return { selected, usedTokens: used };
}

// --- Shadow prices replace internal token trading ---
export const shadowPriceUpdate = ({ price, usage, budget, eta = 0.01, cap = Infinity } = {}) =>
  clamp(Math.max(0, fin(price) + fin(eta) * (fin(usage) - fin(budget))), 0, cap);
export const shadowAdjustedValue = ({ value, cost = 0, resources = {}, prices = {} } = {}) =>
  fin(value) - fin(cost)
  - Object.entries(resources).reduce((s, [k, r]) => s + fin(prices[k]) * fin(r), 0);

// --- Routing: cheapest route satisfying reliability LCB ---
export function chooseRoute(routes = [], { minSuccessProb = 0, delayCostPerSecond = 0 } = {}) {
  const feasible = routes.filter((r) => r.authorized !== false
    && clamp01(r.successLcb ?? r.successProb) >= minSuccessProb);
  if (!feasible.length) return null; // escalate/UNCERTAIN, never silently relax
  return feasible.map((r) => ({ ...r, totalCostUsd: fin(r.costUsd)
      + fin(delayCostPerSecond) * fin(r.latencySeconds) }))
    .sort((a, b) => a.totalCostUsd - b.totalCostUsd)[0];
}
/** Realistic cascade: verifier sensitivity s, false-reject f, conditional
 *  strong-route recovery q (measured after cheap failure, not marginal). */
export function cascadeEconomics({ cheapProb, cheapCostUsd, verifyCostUsd = 0,
  strongCostUsd, sensitivity = 1, falseReject = 0, conditionalRecovery } = {}) {
  const p = clamp01(cheapProb), s = clamp01(sensitivity), f = clamp01(falseReject);
  const fallbackProb = (1 - p) * s + p * f;
  return { fallbackProb,
    expectedCostUsd: fin(cheapCostUsd) + fin(verifyCostUsd) + fallbackProb * fin(strongCostUsd),
    successProb: p + (1 - p) * s * clamp01(conditionalRecovery) };
}

// --- OCEC: outcome-calibrated execution compiler, five policies ---
export const EXECUTION_POLICIES = Object.freeze([
  Object.freeze({ id: "P0", label: "deterministic, no model" }),
  Object.freeze({ id: "P1", label: "cheap direct model" }),
  Object.freeze({ id: "P2", label: "cheap + verification" }),
  Object.freeze({ id: "P3", label: "computer-assisted + verification" }),
  Object.freeze({ id: "P4", label: "strong reasoning / specialist escalation" }),
]);
/** Minimum sufficient policy: lowest predicted cost whose success LCB
 *  clears the bar and whose max cost fits the contract budget. */
export function choosePolicy(candidates = [], { minSuccessProb = 0, maxCostUsd = Infinity } = {}) {
  const ok = candidates.filter((c) => EXECUTION_POLICIES.some((p) => p.id === c.policy)
    && clamp01(c.successLcb ?? c.predictedSuccess) >= minSuccessProb
    && fin(c.predictedCostUsd) <= maxCostUsd);
  return ok.sort((a, b) => fin(a.predictedCostUsd) - fin(b.predictedCostUsd))[0] ?? null;
}
export function calibrationRecord(r = {}) {
  const rec = { taskClass: r.taskClass ?? null, difficultyBucket: r.difficultyBucket ?? null,
    policy: r.policy ?? null, compilerVersion: r.compilerVersion ?? null,
    modelRoute: r.modelRoute ?? null, estimatedCostUsd: fin(r.estimatedCostUsd, null),
    actualCostUsd: fin(r.actualCostUsd, null),
    estimatedSuccess: r.estimatedSuccess === undefined ? null : clamp01(r.estimatedSuccess),
    verificationType: r.verificationType ?? null,
    verifiedSuccess: r.verifiedSuccess === true,
    computerSeconds: Math.max(0, fin(r.computerSeconds)),
    wallSeconds: Math.max(0, fin(r.wallSeconds)),
    escalated: r.escalated === true, attempts: Math.max(1, Math.trunc(fin(r.attempts, 1))) };
  rec.costErrorUsd = rec.actualCostUsd === null || rec.estimatedCostUsd === null
    ? null : rec.actualCostUsd - rec.estimatedCostUsd;
  rec.calibrationError = rec.estimatedSuccess === null ? null
    : rec.estimatedSuccess - (rec.verifiedSuccess ? 1 : 0);
  return rec;
}

// --- Second-task engine: one relevant next action, never auto-execute ---
export function rankNextActions(candidates = []) {
  return candidates.map((c) => ({ ...c, value: clamp01(c.acceptProb)
      * clamp01(c.successProb) * fin(c.userValueUsd) - fin(c.costUsd)
      - fin(c.interruptionWeight, 1) * fin(c.interruptionCostUsd) }))
    .sort((a, b) => b.value - a.value);
}

// --- Compute matching / trust (internal now, marketplace later) ---
/** L = cost + delay value + failure cost + migration; security is a hard
 *  feasibility filter applied by caller, never a soft weight. */
export function providerLoss({ costUsd, completionMinutes, successProb,
  delayCostPerMinute = 0, failureCostUsd = 0, migrationCostUsd = 0 } = {}) {
  return fin(costUsd) + fin(delayCostPerMinute) * fin(completionMinutes)
    + fin(failureCostUsd) * (1 - clamp01(successProb)) + fin(migrationCostUsd);
}
export const TRUST_TIERS = Object.freeze({ T0: "no customer workloads",
  T1: "controlled non-sensitive evaluation", T2: "eligible non-sensitive customer",
  T3: "specifically authorized", private: "owner-only by default" });
/** Beta posterior reliability; use conservative quantile for sensitive work. */
export function betaReliability({ successes = 0, failures = 0, alpha0 = 1, beta0 = 1 } = {}) {
  const a = alpha0 + Math.max(0, fin(successes)), b = beta0 + Math.max(0, fin(failures));
  const mean = a / (a + b);
  const sd = Math.sqrt(a * b / ((a + b) ** 2 * (a + b + 1)));
  return { alpha: a, beta: b, mean, approxQ05: clamp01(mean - 1.645 * sd) };
}
export const sybilPayoff = ({ benefit, onboardingCost = 0, detectionProb = 0,
  recoverableLoss = 0 } = {}) =>
  (1 - clamp01(detectionProb)) * fin(benefit) - fin(onboardingCost)
  - clamp01(detectionProb) * fin(recoverableLoss);

// --- Cost tails ---
export function costTailStats(costs = []) {
  const xs = costs.map((c) => fin(c)).filter((c) => c >= 0).sort((a, b) => a - b);
  if (!xs.length) return { n: 0, mean: null, q50: null, q90: null, q95: null, q99: null, cvar95: null };
  const q = (p) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  const tail = xs.filter((c) => c >= q(0.95));
  return { n: xs.length, mean: xs.reduce((s, c) => s + c, 0) / xs.length,
    q50: q(0.5), q90: q(0.9), q95: q(0.95), q99: q(0.99),
    cvar95: tail.reduce((s, c) => s + c, 0) / tail.length };
}
export const costPerRetainedUserUsd = ({ totalCostUsd, retainedUsers } = {}) =>
  retainedUsers > 0 ? fin(totalCostUsd) / retainedUsers : null;

// --- Telemetry contract + weekly scorecard ---
export const TELEMETRY_ENTITIES = ["users", "workspaces", "tasks", "task_attempts",
  "execution_contracts", "policy_assignments", "resource_events",
  "verification_results", "task_outcomes", "credit_accounts", "ledger_entries",
  "provider_nodes", "provider_assignments", "experiment_assignments", "experiment_events"];
export const TELEMETRY_EVENTS = ["landing_exposed", "task_started", "contract_compiled",
  "route_selected", "execution_queued", "execution_started", "computer_reserved",
  "computer_released", "verification_completed", "task_succeeded", "task_failed",
  "task_abandoned", "credits_reserved", "credits_finalized", "credits_released",
  "next_action_offered", "next_action_accepted", "second_task_qualified",
  "subscription_started"];
export const SCORECARD_METRICS = [
  ["qualifiedSecondPer100Visitors", "up"], ["qualifiedSecondPer100FirstSuccess", "up"],
  ["laterSessionReturnRate", "up"], ["verifiedFirstTaskSuccess", "up"],
  ["costPerSuccessfulTaskUsd", "down"], ["costPerRetainedUserUsd", "down"],
  ["firstTaskQueueP95Minutes", "down"], ["occupiedComputerSecPerSuccess", "down"],
  ["executionCostP95Usd", "down"], ["paidContributionMargin", "up"],
  ["verificationDisagreementRate", "down"], ["unnecessaryEscalationRate", "down"]];
export function weeklyScorecard(values = {}) {
  return SCORECARD_METRICS.map(([metric, direction]) => ({
    metric, direction, value: Number.isFinite(values[metric]) ? values[metric] : null }));
}
