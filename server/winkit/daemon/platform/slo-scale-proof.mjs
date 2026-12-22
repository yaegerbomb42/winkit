// Step 100 — SLOs and scale proof: per-surface SLO registry,
// capacity/cost model 19k->1M, simulated scale proof, launch gate.
//
// Gap this closes (measured on origin/main 07e1a57b): grep
// sloScaleProof/launchReadiness/capacityModel/costModel/SLO_REGISTRY/
// launchGate/scaleProof = 0 across server/ + tests/. Step 79
// load-chaos owns the seeded simulation + scaleModel, observability
// owns burn-rate series, incident-service owns error-budget policy —
// but nothing owned per-surface SLO targets, bounded-slot COGS math,
// a proof verdict over the presets, or the §12 launch readiness gate.
//
// Design: pure, deterministic, in-memory library core (honestly
// unwired: no route, UI, probe, or billing path reads it yet). It
// imports scaleModel/runScenario from load-chaos instead of copying
// assumptions, and echoes every assumption verbatim. Measurement
// honesty is structural: each SLO names its source kind (simulated
// vs unmeasured — no live pipeline is claimed), evaluateSlo echoes
// the caller's source claim with sourceVerified always false (this
// core cannot verify provenance), thin samples are UNCERTAIN even at
// 100% good, and missing latency is UNCERTAIN, never a pass. The
// launch gate returns GO only when every blocking item is verified
// with a non-empty evidence ref; empty evidence is UNCERTAIN with
// named blockers, a failed blocking item is NO-GO.
//
// Honest limits: the scale proof is the Step 79 discrete-event model,
// not a real load test — uniform-jitter arrivals/service, no network,
// no provider traces. At 1M the modelled peak concurrency exceeds the
// simulation worker cap, so that preset is capped and can never
// report a clean pass from this core; real staging soak/game days and
// live SLO probes are follow-up slices. Cost defaults are labelled
// assumptions, not vendor quotes. BYO inference costs Winkit $0 by
// construction (user's own key, one key per provider) and is stated
// as its own line so COGS is never silently padded with inference.

import { SCALE_PRESETS, LOAD_CHAOS_LIMITS, scaleModel, runScenario }
  from "./load-chaos.mjs";

export const SLO_SCALE_LIMITS = Object.freeze({
  minSamplesForVerdict: 1000, // below this availability is UNCERTAIN
  minLatencySamples: 100,     // below this p95 verdict is UNCERTAIN
  maxProofRuns: 20000,        // per-preset simulation size cap
  minProofRuns: 2000,
  proofWindowSec: 900,        // modelled seconds of peak traffic
});

const DAY_MS = 24 * 3600 * 1000;
const slo = (id, targetBps, latencyP95BudgetMs, sourceKind, measurementSource) =>
  Object.freeze({ id, targetBps, windowMs: 30 * DAY_MS, latencyP95BudgetMs,
    sourceKind, measurementSource });

export const SLO_REGISTRY = Object.freeze([
  slo("static-site", 9990, 1000, "unmeasured",
    "no live probe wired; winkit.live reachability checked manually per cycle"),
  slo("daemon-api", 9950, 500, "unmeasured",
    "observability series exist (Step 78) but no production feed is wired"),
  slo("run-admission", 9900, 2000, "simulated",
    "load-chaos admission counts (accepted vs honest 429); ack latency unmeasured"),
  slo("run-completion", 9900, 300000, "simulated",
    "load-chaos completion counts + completion p95; not a provider trace"),
  slo("provider-proxy", 9900, 10000, "unmeasured",
    "no live first-byte measurement; provider latency is BYO-key dependent"),
  slo("journal-replay", 9990, 2000, "unmeasured",
    "replay correctness tested (Step 60); replay latency not yet probed"),
  slo("catalog", 9950, 1000, "unmeasured",
    "catalog pipeline validated offline (Step 53); serve latency unmeasured"),
]);

export class SloScaleError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SloScaleError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const fail = (code, msg, extra) => { throw new SloScaleError(code, msg, extra); };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function rejectUnknown(obj, allowed) {
  // Never echo the offending key: caller-controlled, may be secret-shaped.
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail("unknown_key", `unknown key; allowed: ${allowed.join(", ")}`);
  }
}

export function listSlos() { return SLO_REGISTRY.map((s) => ({ ...s })); }

export function getSlo(id) {
  const found = SLO_REGISTRY.find((s) => s.id === id);
  if (!found) fail("unknown_slo", `sloId must be one of: ${SLO_REGISTRY.map((s) => s.id).join(", ")}`);
  return { ...found };
}

// ---------------------------------------------------------------- SLO verdict

const SOURCE_CLAIMS = ["simulated", "live", "manual"];

function checkedCounts(input) {
  const { good, total } = input;
  if (!Number.isInteger(good) || !Number.isInteger(total)
      || good < 0 || total < 0 || good > total) {
    fail("invalid_counts", "good/total must be integers with 0 <= good <= total");
  }
  return { good, total };
}

function availabilityVerdict(target, { good, total }) {
  const errorRate = total ? (total - good) / total : null;
  if (total < SLO_SCALE_LIMITS.minSamplesForVerdict) {
    return { state: "uncertain", reason: "insufficient_data", good, total,
      minSamples: SLO_SCALE_LIMITS.minSamplesForVerdict, errorRate,
      burnRate: null, budgetRemainingRatio: null };
  }
  const allowedRate = (10000 - target.targetBps) / 10000;
  const burnRate = errorRate / allowedRate;
  return { state: burnRate <= 1 ? "pass" : "fail", reason: null, good, total,
    errorRate, allowedErrorRate: allowedRate, burnRate,
    budgetRemainingRatio: 1 - burnRate };
}

function latencyVerdict(target, input) {
  const samples = input.latencySamples ?? 0;
  if (!Number.isInteger(samples) || samples < 0) {
    fail("invalid_counts", "latencySamples must be a non-negative integer");
  }
  const p95 = input.latencyP95Ms ?? null;
  if (p95 !== null && (typeof p95 !== "number" || !Number.isFinite(p95) || p95 < 0)) {
    fail("invalid_counts", "latencyP95Ms must be a finite number >= 0");
  }
  if (p95 === null || samples < SLO_SCALE_LIMITS.minLatencySamples) {
    return { state: "uncertain",
      reason: p95 === null ? "latency_unmeasured" : "insufficient_data",
      p95Ms: p95, samples, budgetMs: target.latencyP95BudgetMs };
  }
  return { state: p95 <= target.latencyP95BudgetMs ? "pass" : "fail",
    reason: null, p95Ms: p95, samples, budgetMs: target.latencyP95BudgetMs };
}

function combineVerdicts(states) {
  if (states.includes("fail")) return "fail";
  if (states.includes("uncertain")) return "uncertain";
  return "pass";
}

/**
 * Verdict for one SLO from caller-supplied counts. The source claim is
 * echoed, never verified: provenance is the caller's responsibility.
 */
export function evaluateSlo(input = {}) {
  if (!isObj(input)) fail("invalid_input", "evaluateSlo input must be an object");
  rejectUnknown(input, ["sloId", "good", "total", "latencyP95Ms",
    "latencySamples", "source"]);
  const target = getSlo(input.sloId);
  if (!SOURCE_CLAIMS.includes(input.source)) {
    fail("invalid_source", `source must be one of: ${SOURCE_CLAIMS.join(", ")}`);
  }
  const availability = availabilityVerdict(target, checkedCounts(input));
  const latency = latencyVerdict(target, input);
  return { sloId: target.id, targetBps: target.targetBps,
    windowMs: target.windowMs, availability, latency,
    verdict: combineVerdicts([availability.state, latency.state]),
    sourceClaim: input.source, sourceVerified: false,
    registrySourceKind: target.sourceKind };
}

// ---------------------------------------------------------------- capacity/cost

const COST_DEFAULTS = Object.freeze({
  avgRunDurationSec: 120,        // modelled wall time per run
  concurrentRunsPerSlot: 16,     // bounded worker slot capacity
  monthlyCostUsdPerSlot: 40,     // assumption, not a vendor quote
  storageCostUsdPerGbMonth: 0.02,
  egressCostUsdPerTb: 10,
});
const COST_RANGES = {
  avgRunDurationSec: [1, 86400], concurrentRunsPerSlot: [1, 1024],
  monthlyCostUsdPerSlot: [0, 100000], storageCostUsdPerGbMonth: [0, 100],
  egressCostUsdPerTb: [0, 10000],
};

function resolveCostAssumptions(input) {
  const out = { ...COST_DEFAULTS };
  if (input.costAssumptions === undefined) return out;
  if (!isObj(input.costAssumptions)) {
    fail("invalid_cost_assumption", "costAssumptions must be an object");
  }
  rejectUnknown(input.costAssumptions, Object.keys(COST_DEFAULTS));
  for (const [k, v] of Object.entries(input.costAssumptions)) {
    const [lo, hi] = COST_RANGES[k];
    const integerOnly = k === "concurrentRunsPerSlot";
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi
        || (integerOnly && !Number.isInteger(v))) {
      fail("invalid_cost_assumption", `${k} must be in [${lo}, ${hi}]`, { key: k });
    }
    out[k] = v;
  }
  return out;
}

const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;

/**
 * Capacity + COGS at a scale preset. Reuses load-chaos scaleModel for
 * runs/events/storage/egress; adds Little's-law peak concurrency,
 * bounded slots, and monthly cost. Inference is BYO: $0 to Winkit.
 */
export function capacityModel(input = {}) {
  if (!isObj(input)) fail("invalid_input", "capacityModel input must be an object");
  rejectUnknown(input, ["preset", "registeredUsers", "assumptions", "costAssumptions"]);
  const cost = resolveCostAssumptions(input);
  const scale = scaleModel({ preset: input.preset,
    registeredUsers: input.registeredUsers, assumptions: input.assumptions });
  const peakConcurrentRuns = scale.peakRunsPerSec * cost.avgRunDurationSec;
  const slotsNeeded = Math.max(1,
    Math.ceil(peakConcurrentRuns / cost.concurrentRunsPerSlot));
  const storageGb = scale.storageBytesRetained / 1e9;
  const egressTbPerMonth = (scale.egressBytesPerDay * 30) / 1e12;
  const slotCostUsd = slotsNeeded * cost.monthlyCostUsdPerSlot;
  const storageCostUsd = storageGb * cost.storageCostUsdPerGbMonth;
  const egressCostUsd = egressTbPerMonth * cost.egressCostUsdPerTb;
  const monthlyCostUsd = slotCostUsd + storageCostUsd + egressCostUsd;
  if (![peakConcurrentRuns, monthlyCostUsd].every(Number.isFinite)) {
    fail("scale_overflow", "capacity estimate overflowed safe range");
  }
  return { ...scale, peakConcurrentRuns: round(peakConcurrentRuns, 2),
    slotsNeeded, storageGb: round(storageGb, 3),
    egressTbPerMonth: round(egressTbPerMonth, 4),
    monthlyCostUsd: round(monthlyCostUsd, 2),
    costBreakdownUsd: { slots: round(slotCostUsd, 2),
      storage: round(storageCostUsd, 2), egress: round(egressCostUsd, 2) },
    costPerRegisteredUserMonthUsd: round(monthlyCostUsd / scale.registeredUsers, 4),
    costPerRunUsd: round(monthlyCostUsd / (scale.runsPerDay * 30), 6),
    inferenceCostUsdToWinkit: 0, inferencePayer: "user-byo-key",
    costAssumptions: cost,
    costAssumptionsNote: "illustrative assumptions echoed verbatim, not a vendor quote" };
}

// ---------------------------------------------------------------- scale proof

function checkedPresets(input) {
  const presets = input.presets ?? Object.keys(SCALE_PRESETS);
  if (!Array.isArray(presets) || presets.length === 0
      || new Set(presets).size !== presets.length
      || presets.some((p) => !Object.hasOwn(SCALE_PRESETS, p))) {
    fail("invalid_presets",
      `presets must be a non-empty unique subset of: ${Object.keys(SCALE_PRESETS).join(", ")}`);
  }
  return presets;
}

function proofScenario(seed, capacity, chaos) {
  const peak = capacity.peakRunsPerSec;
  const totalRuns = Math.min(SLO_SCALE_LIMITS.maxProofRuns, Math.max(
    SLO_SCALE_LIMITS.minProofRuns,
    Math.round(peak * SLO_SCALE_LIMITS.proofWindowSec)));
  const workersWanted = capacity.slotsNeeded
    * capacity.costAssumptions.concurrentRunsPerSlot;
  const workers = Math.min(LOAD_CHAOS_LIMITS.maxWorkers, workersWanted);
  const arrivalIntervalMs = 1000 / peak;
  const spanMs = totalRuns * arrivalIntervalMs;
  const faults = chaos ? [
    { kind: "provider_down", atMs: spanMs * 0.2, durationMs: spanMs * 0.3 },
    { kind: "daemon_restart", atMs: spanMs * 0.6, durationMs: 30000 },
  ] : [];
  return { scenario: { seed, totalRuns, arrivalIntervalMs,
      arrivalJitterMs: arrivalIntervalMs * 0.25,
      serviceMs: capacity.costAssumptions.avgRunDurationSec * 1000,
      serviceJitterMs: capacity.costAssumptions.avgRunDurationSec * 250,
      workers, queueCapacity: workers * 8, externalStepFraction: 0.2,
      maxRetries: 1, faults },
    workersWanted, workersCapped: workers < workersWanted };
}

function proofVerdicts(report) {
  // Admission ack latency is not simulated: availability state only,
  // named as such. Completion carries the simulated p95.
  const admission = evaluateSlo({ sloId: "run-admission",
    good: report.accepted, total: report.totalRuns, source: "simulated" });
  const completion = evaluateSlo({ sloId: "run-completion",
    good: report.completed,
    total: report.completed + report.failed + report.uncertain,
    latencyP95Ms: report.latencyMs.p95 ?? undefined,
    latencySamples: report.latencyMs.samples, source: "simulated" });
  return { admission, completion };
}

function provePreset(seed, preset, chaos) {
  const capacity = capacityModel({ preset });
  const { scenario, workersWanted, workersCapped } =
    proofScenario(seed, capacity, chaos);
  const report = runScenario(scenario);
  const verdicts = proofVerdicts(report);
  const states = [verdicts.admission.availability.state, verdicts.completion.verdict];
  if (!report.invariants.ok) states.push("fail");
  // A capped simulation cannot represent full peak concurrency, so it
  // can fail or be uncertain, never clean-pass.
  if (workersCapped) states.push("uncertain");
  return { preset, registeredUsers: capacity.registeredUsers, capacity,
    scenario: { totalRuns: scenario.totalRuns, workers: scenario.workers,
      workersWanted, arrivalIntervalMs: round(scenario.arrivalIntervalMs, 3),
      serviceMs: scenario.serviceMs, chaos },
    workersCapped, accepted: report.accepted, rejected429: report.rejected429,
    completed: report.completed, failed: report.failed,
    uncertain: report.uncertain, uncertainRetried: report.uncertainRetried,
    latencyMs: report.latencyMs, invariants: report.invariants,
    reportHash: report.reportHash, verdicts,
    verdict: combineVerdicts(states), sourceKind: "simulated" };
}

/** Simulated proof across presets; deterministic for a given seed. */
export function runScaleProof(input = {}) {
  if (!isObj(input)) fail("invalid_input", "runScaleProof input must be an object");
  rejectUnknown(input, ["seed", "presets", "chaos"]);
  const seed = input.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    fail("invalid_seed", "seed must be an integer in [0, 2^32)");
  }
  if (input.chaos !== undefined && typeof input.chaos !== "boolean") {
    fail("invalid_input", "chaos must be a boolean");
  }
  const presets = checkedPresets(input)
    .map((preset) => provePreset(seed, preset, input.chaos === true));
  return { seed, chaos: input.chaos === true, presets,
    verdict: combineVerdicts(presets.map((p) => p.verdict)),
    sourceKind: "simulated",
    note: "discrete-event model (Step 79), not a live load test" };
}

// ---------------------------------------------------------------- launch gate

const gateItem = (id, owner, evidenceRequired) =>
  Object.freeze({ id, owner, blocking: true, evidenceRequired });

export const LAUNCH_GATE_ITEMS = Object.freeze([
  gateItem("ui-bugs-james-approval", "james",
    "James approves UI/bugs for strangers launch in his own words"),
  gateItem("first-run-defects-closed", "muse1",
    "first-run defect list closed with PRs merged and live-verified"),
  gateItem("oauth-wired-or-honestly-absent", "james",
    "GitHub/Google OAuth client ids provided and wired, or UI honestly absent"),
  gateItem("real-key-tiny-proof", "james",
    "measured real-key run: work tokens and verify tokens reported separately"),
  gateItem("famous-job-no-vm-path", "muse",
    "one famous job completed end-to-end on the no-VM path with evidence"),
  gateItem("checkpoint-replay-reliable", "muse",
    "checkpoint/resume/replay boringly reliable under chaos cases"),
  gateItem("install-under-5min", "muse",
    "cold install to first run timed under 5 minutes"),
  gateItem("rollback-known", "muse1",
    "documented rollback path exercised or dry-run with evidence"),
  gateItem("sitemap-submitted", "muse1",
    "sitemap submitted to search consoles, submission receipt recorded"),
  gateItem("repo-about-topics-social-preview", "james",
    "repo About/topics set and social preview image uploaded"),
  gateItem("support-status-trust-pages", "muse1",
    "support, status, and trust pages live at winkit.live"),
  gateItem("metrics-opt-in-cohort", "muse",
    "opt-in metrics enabled for the launch cohort, consent-gated"),
  gateItem("five-stranger-test-script", "muse1",
    "5-stranger unassisted test script ready to run"),
  gateItem("slo-scale-proof", "muse",
    "Step 100 SLO registry + simulated scale proof reviewed, limits named"),
]);

const GATE_STATES = ["verified", "failed", "uncertain", "missing"];

function checkedEvidence(input) {
  const evidence = input.evidence ?? {};
  if (!isObj(evidence)) fail("invalid_evidence", "evidence must be an object");
  const known = new Set(LAUNCH_GATE_ITEMS.map((i) => i.id));
  for (const [id, entry] of Object.entries(evidence)) {
    if (!known.has(id)) fail("unknown_gate_item", "evidence key is not a launch gate item");
    if (!isObj(entry) || !GATE_STATES.includes(entry.state)) {
      fail("invalid_evidence", `state must be one of: ${GATE_STATES.join(", ")}`);
    }
    rejectUnknown(entry, ["state", "evidenceRef"]);
  }
  return evidence;
}

function gateItemState(item, evidence) {
  const entry = evidence[item.id];
  if (!entry) return "missing";
  // A verified claim without a ref is a claim, not evidence.
  if (entry.state === "verified"
      && (typeof entry.evidenceRef !== "string" || entry.evidenceRef.trim() === "")) {
    return "uncertain";
  }
  return entry.state;
}

/**
 * §12 launch readiness: GO only if every blocking item is verified
 * with evidence; any failed blocking item is NO-GO; otherwise
 * UNCERTAIN with blockers (and the needs-James subset) named.
 */
export function evaluateLaunchGate(input = {}) {
  if (!isObj(input)) fail("invalid_input", "evaluateLaunchGate input must be an object");
  rejectUnknown(input, ["evidence"]);
  const evidence = checkedEvidence(input);
  const items = LAUNCH_GATE_ITEMS.map((item) => ({ id: item.id,
    owner: item.owner, blocking: item.blocking,
    evidenceRequired: item.evidenceRequired,
    state: gateItemState(item, evidence) }));
  const blockers = items.filter((i) => i.blocking && i.state !== "verified");
  const verdict = blockers.some((i) => i.state === "failed") ? "no-go"
    : blockers.length ? "uncertain" : "go";
  return { verdict,
    blockers: blockers.map((i) => i.id).sort((a, b) => a.localeCompare(b)),
    needsJames: blockers.filter((i) => i.owner === "james")
      .map((i) => i.id).sort((a, b) => a.localeCompare(b)),
    items };
}
