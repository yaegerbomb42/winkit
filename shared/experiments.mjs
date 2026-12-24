// Experiment registry (product sprint): every experiment declares its flag,
// variants, primary metric, and kill criteria up front. Assignment is sticky
// and deterministic from the anonymous id — same visitor, same variant,
// no server round-trip and no identity beyond the metrics anon id.
// Verdicts are honest: below the minimum sample the answer is
// "insufficient-data", never a winner.

export const EXPERIMENT_REGISTRY = [
  {
    id: "landing-abc",
    flag: "WINKIT_EXP_LANDING_ABC",
    status: "running",
    hypothesis:
      "Deadline framing ('give it a deadline, walk away') converts to second_task better than free/local or Brain-intelligence framing for indie builders.",
    primaryMetric: "second_task",
    variants: [
      { id: "deadline", label: "Deadline agent", weight: 1 },
      { id: "free-local", label: "Free & local", weight: 1 },
      { id: "brain", label: "Brain intelligence", weight: 1 },
    ],
    killCriteria: {
      // Business-plan kill rule, per variant: after 100 first runs, a variant
      // under 10% second-task is a product/positioning failure — kill it.
      minFirstRunsPerVariant: 100,
      killIfSecondTaskRateBelow: 0.1,
      // A variant may only be declared winner with a real margin.
      winnerMargin: 0.05,
    },
  },
];

export function experimentById(id) {
  const found = EXPERIMENT_REGISTRY.find((e) => e.id === id);
  // Copy: callers must not mutate the shared registry through the result.
  return found ? structuredClone(found) : null;
}

// FNV-1a: small, stable across processes/browsers (no Math.random, no Date).
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

// A weight/count is only usable when finite: Infinity/NaN would poison the
// bucket math (everyone pinned to the last variant) or the verdicts below.
const MAX_VARIANTS = 32;
const MAX_GUARDRAILS = 32;
const usableWeight = (v) => {
  // Integer weights only, capped: fractional weights pin bucket math
  // (0.5/0.5 -> hash % 1 = 0, first variant always), huge weights overflow.
  const n = v?.weight;
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 10000 ? n : 0;
};
const usableCount = (value) => {
  const n = Number(value);
  // Cap: 1e308-scale counts overflow SRM sums to Infinity/NaN fake-green.
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1e9) : 0;
};

/** Sticky weighted assignment: deterministic in (experimentId, anonId). */
export function assignVariant(experiment, anonId) {
  if (!experiment || !Array.isArray(experiment.variants) || !experiment.variants.length
    || experiment.variants.length > MAX_VARIANTS) return null;
  if (typeof anonId !== "string" || !anonId || anonId.length > 256) return null;
  const total = experiment.variants.reduce((sum, v) => sum + usableWeight(v), 0);
  if (total <= 0) return null;
  let bucket = hashString(experiment.id + ":" + String(anonId || "")) % total;
  for (const variant of experiment.variants) {
    bucket -= usableWeight(variant);
    if (bucket < 0) return variant.id;
  }
  return experiment.variants.at(-1).id;
}

/**
 * Evaluate one experiment against per-variant funnel stats
 * ({ [variantId]: { visit, first_run, second_task, votes } }).
 * Returns per-variant verdicts + overall state. Kill/winner only at/above
 * the registered minimum sample.
 */
export function evaluateExperiment(experiment, stats = {}) {
  const criteria = experiment?.killCriteria || {};
  const minRaw = Number(criteria.minFirstRunsPerVariant);
  const minFirstRuns = Number.isFinite(minRaw) && minRaw > 0 ? minRaw : 100;
  const killRaw = Number(criteria.killIfSecondTaskRateBelow ?? 0.1);
  const killBelow = Number.isFinite(killRaw) && killRaw >= 0 && killRaw <= 1 ? killRaw : 0.1;
  const marginRaw = Number(criteria.winnerMargin ?? 0.05);
  const margin = Number.isFinite(marginRaw) && marginRaw >= 0 ? marginRaw : 0.05;
  const registered = Array.isArray(experiment?.variants) && experiment.variants.length <= MAX_VARIANTS ? experiment.variants : [];
  const guardrailDefs = Array.isArray(experiment?.guardrails) && experiment.guardrails.length <= MAX_GUARDRAILS ? experiment.guardrails : [];
  const variants = registered.map((v) => {
    const s = (stats && typeof stats === "object" ? stats[v.id] : null) || {};
    const firstRuns = usableCount(s.first_run);
    const secondTasks = usableCount(s.second_task);
    // Public ingestion accepts second_task without first_run, so stats can
    // be inconsistent (second > first). That is not a >100% rate: the
    // variant is undecidable until the funnel data is consistent, and it
    // must never win or be killed on poisoned numbers.
    const consistent = secondTasks <= firstRuns;
    const rate = consistent && firstRuns > 0 ? secondTasks / firstRuns : null;
    const guardrails = guardrailDefs.map((def) => evaluateGuardrail(def, s?.guardrails?.[def?.id]));
    let verdict = "insufficient-data";
    if (rate !== null && firstRuns >= minFirstRuns) verdict = rate < killBelow ? "kill" : "continue";
    if (v.holdout) verdict = "holdout";
    if (guardrails.some((g) => g.status === "breach")) verdict = "guardrail-stop";
    return {
      id: v.id,
      label: v.label,
      visit: usableCount(s.visit),
      firstRun: firstRuns,
      secondTask: secondTasks,
      votes: usableCount(s.votes),
      secondTaskRate: rate === null ? null : Math.round(rate * 10000) / 10000,
      guardrails,
      verdict,
    };
  });
  const eligible = variants.filter((v, i) => v.verdict === "continue" && v.secondTaskRate !== null && usableWeight(registered[i]) > 0);
  // Winner = margin AND significance (two-proportion z, Bonferroni across
  // comparisons and declared looks) AND clean SRM AND guardrails proven ok.
  // A raw margin at small n is noise, not a winner (Step 90).
  const significance = winnerSignificance(experiment, eligible);
  const srm = sampleRatioMismatch(registered, variants);
  const guardrailsOk = variants.every((v) => v.guardrails.every((g) => g.status === "pass"));
  const stopped = Boolean(experiment?.killSwitch) || experiment?.status !== "running";
  let winner = null;
  if (!stopped && guardrailsOk && srm.status === "pass" && significance.significant) {
    const sorted = [...eligible].sort((a, b) => b.secondTaskRate - a.secondTaskRate);
    if (sorted.length >= 2 && sorted[0].secondTaskRate - sorted[1].secondTaskRate >= margin) winner = sorted[0].id;
  }
  const state = experiment?.killSwitch ? "killed"
    : experiment?.status === "paused" ? "paused"
    : variants.some((v) => v.verdict === "guardrail-stop") ? "guardrail-stop"
    : srm.status === "fail" ? "invalid-srm"
    : winner ? "winner"
    : variants.length > 0 && variants.every((v) => v.verdict === "kill") ? "all-killed"
    : variants.some((v) => v.verdict !== "insufficient-data") ? "running" : "insufficient-data";
  return {
    id: experiment?.id ?? null,
    flag: experiment?.flag ?? null,
    status: experiment?.status ?? null,
    hypothesis: experiment?.hypothesis ?? null,
    primaryMetric: experiment?.primaryMetric ?? null,
    killCriteria: structuredClone(criteria),
    variants,
    winner,
    significance,
    srm,
    killSwitch: Boolean(experiment?.killSwitch),
    state,
  };
}

export function evaluateRegistry(variantStatsByExperiment = {}) {
  return EXPERIMENT_REGISTRY.map((exp) => evaluateExperiment(exp, variantStatsByExperiment[exp.id] || {}));
}

// ---------------------------------------------------------------------------
// Step 90 experimentation framework: enrollment gates (kill switch, status,
// targeting, holdout, rollout ramp), mutual-exclusion layers, guardrail
// auto-stop, SRM + significance integrity, exposure dedupe. All pure and
// deterministic; no identity beyond the anon id, no fake-green states:
// thin or inconsistent data reads insufficient-data / UNCERTAIN and blocks
// winner declaration instead of passing silently.
// ---------------------------------------------------------------------------

const bucket10000 = (salt, anonId) => hashString(salt + ":" + String(anonId || "")) % 10000;

function pctOr(value, fallback) {
  if (value === undefined || value === null) return fallback;
  // Strict: non-number or out-of-range is malformed, never clamped open
  // (rolloutPct:10000 must not enroll everyone, holdoutPct:-5 must not
  // silently drop the holdout).
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function targetingAllows(targeting, context) {
  if (targeting === undefined || targeting === null) return true;
  if (typeof targeting !== "object" || Array.isArray(targeting)) return false;
  const ctx = context && typeof context === "object" ? context : {};
  for (const [kind, rules] of [["allow", targeting.allow], ["deny", targeting.deny]]) {
    if (rules === undefined) continue;
    if (!rules || typeof rules !== "object" || Array.isArray(rules)) return false;
    const entries = Object.entries(rules);
    if (entries.length > 32) return false;
    for (const [attr, values] of entries) {
      if (!Array.isArray(values) || values.length > 256) return false;
      // Own-property + strict equality: inherited constructor/__proto__
      // must never satisfy an allow rule for an absent attribute.
      const matches = Object.hasOwn(ctx, attr) && values.some((v) => v === ctx[attr]);
      // Fail closed: an allow rule with a missing attribute never enrolls.
      if (kind === "allow" && !matches) return false;
      if (kind === "deny" && matches) return false;
    }
  }
  return true;
}

/**
 * Enrollment gate in front of assignVariant. Defaults (running, no holdout,
 * 100% rollout, no targeting) reproduce legacy assignVariant exactly.
 * Holdout/rollout buckets are independent salts, so raising rolloutPct is
 * monotonic: nobody already enrolled is ever unenrolled by a ramp-up.
 */
export function assignExperiment(experiment, anonId, context) {
  const out = (enrolled, variant, reason) => ({ enrolled, variant, reason });
  if (!experiment || !Array.isArray(experiment.variants) || !experiment.variants.length
    || experiment.variants.length > MAX_VARIANTS) return out(false, null, "invalid");
  if (typeof anonId !== "string" || !anonId || anonId.length > 256) return out(false, null, "invalid");
  if (experiment.killSwitch) return out(false, null, "kill-switch");
  if (experiment.status !== "running") {
    return out(false, null, experiment.status === "paused" ? "paused" : "not-running");
  }
  if (!targetingAllows(experiment.targeting, context)) return out(false, null, "targeting");
  const holdoutPct = pctOr(experiment.holdoutPct, 0);
  if (holdoutPct === null) return out(false, null, "holdout"); // malformed fails closed
  if (bucket10000(experiment.id + ":holdout", anonId) < holdoutPct * 100) return out(false, null, "holdout");
  const rolloutPct = pctOr(experiment.rolloutPct, 100);
  if (rolloutPct === null) return out(false, null, "invalid-rollout");
  if (bucket10000(experiment.id + ":rollout", anonId) >= rolloutPct * 100) return out(false, null, "not-in-rollout");
  const variant = assignVariant(experiment, anonId);
  return variant === null ? out(false, null, "invalid") : out(true, variant, "assigned");
}

function validLayer(layer) {
  return layer && typeof layer === "object" && typeof layer.id === "string" && layer.id.length > 0
    && Number.isFinite(layer.start) && Number.isFinite(layer.end)
    && layer.start >= 0 && layer.end <= 10000 && layer.start < layer.end;
}

/** Layers partition 0..10000 basis points; overlaps are a config error. */
export function validateLayers(experiments) {
  const errors = [];
  const byLayer = new Map();
  for (const exp of Array.isArray(experiments) ? experiments : []) {
    if (!exp?.layer) continue;
    if (!validLayer(exp.layer)) { errors.push("invalid-layer:" + (exp.id || "?")); continue; }
    const list = byLayer.get(exp.layer.id) || [];
    list.push(exp);
    byLayer.set(exp.layer.id, list);
  }
  for (const [layerId, list] of byLayer) {
    const sorted = [...list].sort((a, b) => a.layer.start - b.layer.start);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].layer.start < sorted[i - 1].layer.end) errors.push("layer-overlap:" + layerId + ":" + sorted[i - 1].id + "/" + sorted[i].id);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Mutual exclusion: within a layer each anon id lands in at most one
 * experiment's slice. Overlapping layer config fails closed for the whole
 * layer rather than double-enrolling. Unlayered experiments assign normally.
 */
export function assignLayered(experiments, anonId, context) {
  const list = Array.isArray(experiments) ? experiments : [];
  // Structured overlap detection: layer ids may contain ":", so never
  // round-trip ids through the human-readable error strings.
  const overlapped = new Set();
  const byLayer = new Map();
  for (const exp of list.slice(0, 256)) {
    if (!validLayer(exp?.layer)) continue;
    const arr = byLayer.get(exp.layer.id) || [];
    arr.push(exp); byLayer.set(exp.layer.id, arr);
  }
  for (const [layerId, arr] of byLayer) {
    const sorted = [...arr].sort((a, b) => a.layer.start - b.layer.start);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].layer.start < sorted[i - 1].layer.end) overlapped.add(layerId);
    }
  }
  return list.map((exp) => {
    const base = { experimentId: exp?.id ?? null };
    if (!exp?.layer) return { ...base, ...assignExperiment(exp, anonId, context) };
    if (!validLayer(exp.layer)) return { ...base, enrolled: false, variant: null, reason: "invalid-layer" };
    if (overlapped.has(exp.layer.id)) return { ...base, enrolled: false, variant: null, reason: "layer-overlap" };
    const bucket = bucket10000("layer:" + exp.layer.id, anonId);
    if (bucket < exp.layer.start || bucket >= exp.layer.end) return { ...base, enrolled: false, variant: null, reason: "layer-excluded" };
    return { ...base, ...assignExperiment(exp, anonId, context) };
  });
}

function evaluateGuardrail(def, raw) {
  const id = typeof def?.id === "string" && def.id ? def.id : null;
  const minTotalRaw = Number(def?.minTotal ?? 100);
  const minTotal = Number.isFinite(minTotalRaw) && minTotalRaw > 0 ? minTotalRaw : 100;
  const maxRate = def?.maxRate === undefined ? null : Number(def.maxRate);
  const minRate = def?.minRate === undefined ? null : Number(def.minRate);
  const defOk = id && (maxRate !== null || minRate !== null)
    && (maxRate === null || (Number.isFinite(maxRate) && maxRate >= 0 && maxRate <= 1))
    && (minRate === null || (Number.isFinite(minRate) && minRate >= 0 && minRate <= 1));
  const events = usableCount(raw?.events);
  const total = usableCount(raw?.total);
  if (!defOk || total < minTotal || events > total) {
    return { id, status: "insufficient-data", rate: null, events, total };
  }
  const rate = events / total;
  const breach = (maxRate !== null && rate > maxRate) || (minRate !== null && rate < minRate);
  return { id, status: breach ? "breach" : "pass", rate: Math.round(rate * 10000) / 10000, events, total };
}

// Lanczos log-gamma + regularized incomplete gamma (series / continued
// fraction) for exact chi-square survival probabilities.
function logGamma(x) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < c.length; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function chiSquarePValue(chi2, df) {
  if (!Number.isFinite(chi2) || !Number.isFinite(df) || chi2 < 0 || df <= 0) return null;
  if (chi2 === 0) return 1;
  const a = df / 2, x = chi2 / 2, gln = logGamma(a);
  if (x < a + 1) { // series for P, answer is Q = 1 - P
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 0; n < 1000; n++) {
      ap += 1; del *= x / ap; sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    return Math.min(1, Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - gln)));
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d; // continued fraction for Q
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2; d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return Math.min(1, Math.max(0, Math.exp(-x + a * Math.log(x) - gln) * h));
}

/**
 * Sample-ratio mismatch: observed allocation (visits, else first runs) vs
 * registered weights. p < 0.001 = assignment/logging is broken; the read
 * is invalid no matter how good the rates look.
 */
function sampleRatioMismatch(registered, variants) {
  const weights = registered.map(usableWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const useVisit = variants.reduce((a, v) => a + v.visit, 0) > 0;
  const observed = variants.map((v) => (useVisit ? v.visit : v.firstRun));
  const total = observed.reduce((a, b) => a + b, 0);
  if (totalWeight <= 0 || variants.length < 2 || total < 100) {
    return { status: "insufficient-data", chiSquare: null, pValue: null, basis: useVisit ? "visit" : "first_run", total };
  }
  // Observed data on a zero-weight (never assignable) variant proves
  // assignment/logging is broken.
  if (variants.some((v, i) => weights[i] === 0 && observed[i] > 0)) {
    return { status: "fail", chiSquare: null, pValue: null, basis: useVisit ? "visit" : "first_run", total };
  }
  let chiSquare = 0;
  for (let i = 0; i < variants.length; i++) {
    const expected = (total * weights[i]) / totalWeight;
    if (expected < 5) return { status: "insufficient-data", chiSquare: null, pValue: null, basis: useVisit ? "visit" : "first_run", total };
    chiSquare += ((observed[i] - expected) ** 2) / expected;
  }
  const pValue = chiSquarePValue(chiSquare, variants.length - 1);
  return {
    status: pValue === null ? "insufficient-data" : pValue < 0.001 ? "fail" : "pass",
    chiSquare: Math.round(chiSquare * 10000) / 10000,
    pValue, basis: useVisit ? "visit" : "first_run", total,
  };
}

function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upper = Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI) * poly;
  return z >= 0 ? 1 - upper : upper;
}

/** Two-proportion z-test, leader vs runner-up; alpha split by looks/comparisons. */
function winnerSignificance(experiment, eligible) {
  const alphaRaw = Number(experiment?.alpha ?? 0.05);
  const alpha0 = Number.isFinite(alphaRaw) && alphaRaw > 0 && alphaRaw <= 0.5 ? alphaRaw : 0.05;
  const looksRaw = Math.floor(Number(experiment?.maxLooks ?? 1));
  const maxLooks = Number.isFinite(looksRaw) && looksRaw >= 1 ? Math.min(looksRaw, 10000) : 1;
  const comparisons = Math.max(1, (eligible.length * (eligible.length - 1)) / 2);
  const alpha = alpha0 / (maxLooks * comparisons);
  if (eligible.length < 2) return { significant: false, pValue: null, alpha, maxLooks, comparisons };
  const [a, b] = [...eligible].sort((x, y) => y.secondTaskRate - x.secondTaskRate);
  const pooled = (a.secondTask + b.secondTask) / (a.firstRun + b.firstRun);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.firstRun + 1 / b.firstRun));
  if (!(se > 0)) return { significant: false, pValue: null, alpha, maxLooks, comparisons };
  const z = (a.secondTaskRate - b.secondTaskRate) / se;
  const pValue = 2 * (1 - normalCdf(Math.abs(z)));
  return { significant: pValue < alpha, pValue, alpha, maxLooks, comparisons, leader: a.id, runnerUp: b.id };
}

/**
 * First exposure per (experiment, anon) wins; repeats of the same variant
 * are duplicates, a different variant is contamination (assignment broke).
 * Bounded input; malformed rows counted invalid, never silently dropped.
 */
export function dedupeExposures(events) {
  if (!Array.isArray(events)) return { exposures: [], duplicates: 0, contaminated: 0, invalid: 0 };
  const MAX = 100000;
  let invalid = Math.max(0, events.length - MAX);
  const valid = [];
  for (const e of events.slice(0, MAX)) {
    if (!e || typeof e !== "object" || typeof e.experimentId !== "string" || !e.experimentId || e.experimentId.length > 256
      || typeof e.anonId !== "string" || !e.anonId || e.anonId.length > 256
      || typeof e.variant !== "string" || !e.variant || e.variant.length > 256
      || !Number.isFinite(e.at)) { invalid++; continue; }
    valid.push(e);
  }
  valid.sort((x, y) => x.at - y.at);
  const seen = new Map();
  let duplicates = 0, contaminated = 0;
  for (const e of valid) {
    const key = e.experimentId.length + ":" + e.experimentId + e.anonId; // length-prefixed: no cross-experiment collision
    const first = seen.get(key);
    if (!first) seen.set(key, { experimentId: e.experimentId, anonId: e.anonId, variant: e.variant, at: e.at });
    else if (first.variant === e.variant) duplicates++;
    else contaminated++;
  }
  return { exposures: [...seen.values()], duplicates, contaminated, invalid };
}
