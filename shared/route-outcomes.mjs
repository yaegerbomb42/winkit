/**
 * Measured routing + honest economics (Astra Worker 12, docs/notes/10).
 *
 * One pure contract shared by daemon gateway, browser router and gauntlet:
 * versioned route-outcome records, Beta-posterior competence, eligibility-
 * before-ranking selection, shadow-mode learned routing, attributable-only
 * escalation, and price-provenance economics.
 *
 * Honesty rules enforced here:
 * - HTTP 200 is not task success; only verified outcomes move competence.
 * - Provider outages / user cancellation never penalize competence.
 * - Unknown price is not $0; unknown attribution is never guessed.
 * - No prompt bodies, credentials or raw tool arguments in outcome records.
 * - Learned routing defaults to shadow: record the alternative, change nothing.
 */

export const ROUTE_OUTCOME_VERSION = 1;
export const POLICY_REVISION = "measured-v1";
export const MIN_MATURE_OUTCOMES = 10;
export const MAX_ESCALATIONS = 2;

export const OUTCOME_KINDS = [
  "verified-success", // task verified complete (gate/postcondition/user)
  "verified-failure", // attributable model failure, verified
  "model-failure", // attributable failure without full verification
  "tool-format-failure", // attributable: malformed tool/structured output
  "provider-outage", // 429/5xx/timeout/network — availability, not competence
  "cancelled", // user cancellation — never competence evidence
  "unknown", // terminal state or attribution unknown
];

const str = (v, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const numOrNull = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** Context-size band for outcome bucketing. */
export function contextBand(tokens) {
  const t = num(tokens);
  if (t <= 8_000) return "xs";
  if (t <= 32_000) return "s";
  if (t <= 100_000) return "m";
  if (t <= 200_000) return "l";
  return "xl";
}

/** Capability tier from a capability descriptor (Worker 05 shape). */
export function capabilityTierOf(caps) {
  if (!caps || typeof caps !== "object") return "text-only";
  if (caps.vision && caps.nativeComputerUse) return "vision-native";
  if (caps.vision) return "vision-general";
  return "text-only";
}

/**
 * Normalizes an untrusted outcome record. Returns null when identity is
 * missing. Only allowlisted fields survive — prompts/credentials/tool args
 * are dropped by construction.
 */
export function normalizeRouteOutcome(raw) {
  if (!raw || typeof raw !== "object") return null;
  const attemptId = str(raw.attemptId, 200);
  const model = str(raw.model || raw.normalizedModel, 200);
  if (!attemptId || !model) return null;
  const outcome = OUTCOME_KINDS.includes(raw.outcome) ? raw.outcome : "unknown";
  return {
    version: ROUTE_OUTCOME_VERSION,
    runId: str(raw.runId, 200) || null,
    requestId: str(raw.requestId, 200) || null,
    attemptId,
    profileId: str(raw.profileId, 120) || null,
    model,
    requestedModel: str(raw.requestedModel, 200) || null,
    normalizedModel: str(raw.normalizedModel, 200) || model,
    servedModel: str(raw.servedModel, 200) || null,
    taskKind: str(raw.taskKind, 40) || "edit",
    tier: ["pro", "standard", "grunt", "compactor"].includes(raw.tier) ? raw.tier : "standard",
    capabilityTier: ["vision-native", "vision-general", "text-only"].includes(raw.capabilityTier) ? raw.capabilityTier : "text-only",
    contextBand: ["xs", "s", "m", "l", "xl"].includes(raw.contextBand) ? raw.contextBand : contextBand(raw.contextTokens),
    policyRevision: str(raw.policyRevision, 60) || POLICY_REVISION,
    modelVersion: str(raw.modelVersion, 120) || null,
    outcome,
    verificationSource: str(raw.verificationSource, 60) || null,
    recoveries: Math.round(num(raw.recoveries)),
    humanCorrections: Math.round(num(raw.humanCorrections)),
    inputTokens: Math.round(num(raw.inputTokens)),
    outputTokens: Math.round(num(raw.outputTokens)),
    cacheReadTokens: Math.round(num(raw.cacheReadTokens)),
    cacheWriteTokens: Math.round(num(raw.cacheWriteTokens)),
    latencyMs: numOrNull(raw.latencyMs),
    timeToHeadersMs: numOrNull(raw.timeToHeadersMs),
    costUsd: numOrNull(raw.costUsd),
    priceSource: ["reported", "list", "free-local", "unknown"].includes(raw.priceSource) ? raw.priceSource : "unknown",
    baselineModel: str(raw.baselineModel, 200) || null,
    baselineCostUsd: numOrNull(raw.baselineCostUsd),
    fallbackReason: str(raw.fallbackReason, 120) || null,
    status: numOrNull(raw.status),
    terminalStream: ["completed", "error", "aborted", "headers"].includes(raw.terminalStream) ? raw.terminalStream : null,
    attribution: raw.attribution === "known" ? "known" : "unknown",
    // App-adapter attribution (docs/notes/12 policy-as-data): which adapter
    // surface served the attempt, so measured success can feed resolution.
    adapterId: str(raw.adapterId, 64) || null,
    adapterSurface: ["plugin", "code", "dom", "gui"].includes(raw.adapterSurface) ? raw.adapterSurface : null,
    at: num(raw.at) || Date.now(),
  };
}

/** Bucket key: profile × model × taskKind × capabilityTier × contextBand × policy × version. */
export function outcomeBucketKey(r) {
  return [r.profileId || "", r.normalizedModel || r.model, r.taskKind, r.capabilityTier, r.contextBand, r.policyRevision, r.modelVersion || ""].join("\u0000");
}

/**
 * Appends outcomes with exactly-once semantics: one terminal outcome per
 * attemptId. A later record for the same attempt only replaces an "unknown"
 * (terminal evidence arriving late); verified records are never overwritten.
 * Order-independent: duplicates and out-of-order arrivals converge.
 */
export function mergeRouteOutcomes(existing, incoming, max = 2000) {
  const byId = new Map();
  for (const raw of [...(existing || []), ...(incoming || [])]) {
    const r = normalizeRouteOutcome(raw);
    if (!r) continue;
    const prev = byId.get(r.attemptId);
    if (!prev) { byId.set(r.attemptId, r); continue; }
    const terminal = (x) => x.terminalStream === "completed" || x.terminalStream === "error" || x.terminalStream === "aborted";
    const verified = (x) => x.outcome === "verified-success" || x.outcome === "verified-failure";
    // A verified outcome is never overwritten — not even by a later record
    // carrying terminal-stream evidence (that evidence may update metadata
    // only via merge when the previous outcome was not verified).
    if (!verified(prev) && ((prev.outcome === "unknown" && r.outcome !== "unknown") || (terminal(r) && !terminal(prev)))) {
      byId.set(r.attemptId, { ...prev, ...r, outcome: r.outcome !== "unknown" ? r.outcome : prev.outcome });
    }
  }
  // slice(-0) is slice(0) (keep all) — the opposite of a 0 cap. Guard it.
  const cap = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 2000;
  const sorted = [...byId.values()].sort((a, b) => a.at - b.at);
  return cap ? sorted.slice(-cap) : [];
}

const COMPETENCE = {
  "verified-success": { success: 1, failure: 0 },
  "verified-failure": { success: 0, failure: 1 },
  "model-failure": { success: 0, failure: 1 },
  "tool-format-failure": { success: 0, failure: 1 },
  // outage / cancelled / unknown: no competence evidence
};

/**
 * Beta posterior for one bucket. Prior from cold-start capability heuristic:
 * priorSuccess/priorFailure pseudo-counts (default weak 2/2). Conservative
 * estimate = posterior mean − 1 sd (documented, deterministic).
 */
export function posteriorFor(records, prior = { success: 2, failure: 2 }) {
  let successes = 0, failures = 0, outages = 0, cancelled = 0, unknown = 0;
  let cost = 0, costKnown = 0, latencySum = 0, latencyN = 0;
  for (const r of records || []) {
    const c = COMPETENCE[r.outcome];
    if (c) { successes += c.success; failures += c.failure; }
    else if (r.outcome === "provider-outage") outages++;
    else if (r.outcome === "cancelled") cancelled++;
    else unknown++;
    if (r.costUsd != null) { cost += r.costUsd; costKnown++; }
    if (r.latencyMs != null) { latencySum += r.latencyMs; latencyN++; }
  }
  // Degenerate prior (0/0, negative, NaN) must not yield NaN competence:
  // fall back to the weak 2/2 prior when nothing else informs the bucket.
  const priorCount = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const degenerate = priorCount(prior?.success) + priorCount(prior?.failure) === 0 && successes + failures === 0;
  const alpha = priorCount(prior?.success) + successes + (degenerate ? 2 : 0);
  const beta = priorCount(prior?.failure) + failures + (degenerate ? 2 : 0);
  const mean = alpha / (alpha + beta);
  const sd = Math.sqrt((alpha * beta) / ((alpha + beta) ** 2 * (alpha + beta + 1)));
  const comparable = successes + failures;
  return {
    successes, failures, outages, cancelled, unknown, comparable,
    alpha, beta, mean,
    conservative: Math.max(0.01, Math.min(0.99, mean - sd)),
    mature: comparable >= MIN_MATURE_OUTCOMES,
    avgCostUsd: costKnown ? cost / costKnown : null,
    avgLatencyMs: latencyN ? latencySum / latencyN : null,
  };
}

/** Groups records into buckets with posteriors. */
export function bucketPosteriors(records, priorFor) {
  const buckets = new Map();
  for (const r of records || []) {
    const key = outcomeBucketKey(r);
    if (!buckets.has(key)) buckets.set(key, { key, sample: r, records: [] });
    buckets.get(key).records.push(r);
  }
  for (const b of buckets.values()) b.posterior = posteriorFor(b.records, priorFor ? priorFor(b.sample) : undefined);
  return buckets;
}

/**
 * Eligibility before ranking. Candidate: {profileId, model, enabled,
 * capabilityOk, contextWindow, estimatedCostUsd (null=unknown), latencyMs,
 * cooling, explicit}. Ineligible candidates are returned with reasons,
 * never silently dropped.
 */
export function eligibility(candidate, req = {}) {
  const reasons = [];
  if (candidate.enabled === false) reasons.push("profile/model disabled");
  if (candidate.capabilityOk === false) reasons.push("capability incompatible");
  // NaN requirements once waved every candidate through (all comparisons
  // false): an invalid budget/context requirement is a hard stop with a
  // named reason, never a silent pass.
  const validReq = (v) => v == null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!validReq(req.contextTokens)) reasons.push("context requirement invalid (NaN/negative)");
  else if (req.contextTokens && candidate.contextWindow && candidate.contextWindow < req.contextTokens) reasons.push("context window too small");
  if (candidate.estimatedCostUsd != null && !(typeof candidate.estimatedCostUsd === "number" && Number.isFinite(candidate.estimatedCostUsd) && candidate.estimatedCostUsd >= 0)) reasons.push("estimated cost invalid (unknown, never negative/$0-ranked)");
  if (!validReq(req.budgetUsd)) reasons.push("budget invalid (NaN/negative)");
  else if (req.budgetUsd != null && candidate.estimatedCostUsd != null && candidate.estimatedCostUsd > req.budgetUsd) reasons.push("over budget");
  if (candidate.cooling) reasons.push("cooling down");
  return { eligible: reasons.length === 0, reasons };
}

/**
 * Measured selection. Explicit user selection within hard constraints wins.
 * Immature buckets (<10 comparable) keep deterministic (input) order.
 * Mature: reliability floor first, then minimize expected cost per verified
 * success (estimatedCost / conservativeSuccess), latency tie-break, then
 * input order. Unknown cost never ranks as $0 — it ranks last among equals
 * unless every candidate is unknown-cost. No paid exploration: this never
 * selects a candidate the deterministic policy would not consider eligible.
 */
export function selectMeasured(candidates, posteriors, req = {}) {
  const floor = typeof req.reliabilityFloor === "number" && Number.isFinite(req.reliabilityFloor)
    && req.reliabilityFloor > 0 && req.reliabilityFloor < 1 ? req.reliabilityFloor : 0.5;
  const scored = (candidates || []).map((c, i) => {
    const post = posteriors?.get ? posteriors.get(c.bucketKey) : posteriors?.[c.bucketKey];
    const elig = eligibility(c, req);
    return { candidate: c, index: i, posterior: post || null, ...elig };
  });
  const eligible = scored.filter((s) => s.eligible);
  if (!eligible.length) return { selected: null, scored, mode: "none", reasons: ["no eligible candidate"] };
  const explicit = eligible.find((s) => s.candidate.explicit);
  if (explicit) return { selected: explicit.candidate, scored, mode: "explicit", reasons: ["explicit user selection within hard constraints"] };
  const mature = eligible.filter((s) => s.posterior?.mature);
  if (!mature.length) {
    return { selected: eligible[0].candidate, scored, mode: "cold-start", reasons: ["fewer than " + MIN_MATURE_OUTCOMES + " comparable outcomes — deterministic selection"] };
  }
  const reliable = mature.filter((s) => s.posterior.conservative >= floor);
  if (!reliable.length) return { selected: eligible[0].candidate, scored, mode: "cold-start",
    reasons: ["no candidate met reliability floor — keeping deterministic selection"] };
  const expected = (s) => {
    const raw = s.candidate.estimatedCostUsd ?? s.posterior.avgCostUsd;
    const cost = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
    return cost == null ? null : cost / s.posterior.conservative;
  };
  const ranked = [...reliable].sort((a, b) => {
    const ea = expected(a), eb = expected(b);
    if (ea == null && eb != null) return 1;
    if (eb == null && ea != null) return -1;
    if (ea != null && eb != null && Math.abs(ea - eb) > 1e-12) return ea - eb;
    // NaN latency once made the comparator return NaN, leaving order to
    // sort internals; unmeasured/invalid latency ranks last, disclosed by
    // the posterior, never as fast.
    const saneLatency = (s) => {
      const v = s.candidate.latencyMs ?? s.posterior.avgLatencyMs;
      return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : Infinity;
    };
    const la = saneLatency(a);
    const lb = saneLatency(b);
    if (la !== lb) return la - lb;
    return a.index - b.index;
  });
  const best = ranked[0];
  return {
    selected: best.candidate, scored, mode: "measured",
    reasons: [
      "expected cost per verified success minimized (conservative posterior " + best.posterior.conservative.toFixed(2) + ", " + best.posterior.comparable + " comparable outcomes)",
      "reliability floor " + floor + " applied",
    ],
  };
}

/**
 * Shadow-mode decision: compute what learned routing would pick without
 * changing actual selection, unless explicitly opted in. Returns the actual
 * selection plus the shadow alternative for recording.
 */
export function shadowDecision(actual, candidates, posteriors, req = {}, opts = {}) {
  const learned = selectMeasured(candidates, posteriors, req);
  const learnedKey = learned.selected ? learned.selected.profileId + ":" + (learned.selected.model || "") : null;
  const actualKey = actual ? actual.profileId + ":" + (actual.model || "") : null;
  const differs = !!learnedKey && learnedKey !== actualKey;
  if (opts.learnedOptIn && learned.selected && learned.mode === "measured") {
    return { selected: learned.selected, shadow: null, applied: true, mode: learned.mode, reasons: ["learned routing opt-in: " + learned.reasons.join("; ")] };
  }
  return {
    selected: actual,
    shadow: differs ? { profileId: learned.selected.profileId, model: learned.selected.model || null, mode: learned.mode, reasons: learned.reasons } : null,
    applied: false,
    mode: learned.mode,
    reasons: [differs ? "shadow: learned routing would pick " + learnedKey + " (not applied)" : "shadow: learned routing agrees or is immature"],
  };
}

/** Attributable-failure escalation state (separate from tier hysteresis). */
export function newAttributionState(taskId) {
  return { taskId: taskId || null, attributableFailures: 0, escalations: 0, lastOutcome: null };
}

/**
 * One outcome → escalation decision. Outages/cancelled never count.
 * 2 attributable failures or 1 strong drift escalates, max 2 per task;
 * verified routine success de-escalates; unrelated task resets.
 */
export function attributionStep(state, signal) {
  let s = { ...state };
  if (signal.taskId && s.taskId && signal.taskId !== s.taskId) s = newAttributionState(signal.taskId);
  if (signal.taskId) s.taskId = signal.taskId;
  s.lastOutcome = signal.outcome || s.lastOutcome;
  if (signal.outcome === "provider-outage" || signal.outcome === "cancelled" || signal.outcome === "unknown") {
    return { state: s, escalate: false, deescalate: false, reason: signal.outcome + " is not competence evidence" };
  }
  if (signal.outcome === "verified-success") {
    s.attributableFailures = 0;
    return { state: s, escalate: false, deescalate: !!signal.routine, reason: signal.routine ? "verified routine success — de-escalate" : "verified success" };
  }
  s.attributableFailures += signal.strongDrift ? 2 : 1;
  if (s.attributableFailures >= 2 && s.escalations < MAX_ESCALATIONS) {
    s.escalations++;
    s.attributableFailures = 0;
    return { state: s, escalate: true, deescalate: false, reason: "attributable failures — escalate (" + s.escalations + "/" + MAX_ESCALATIONS + ")" };
  }
  return { state: s, escalate: false, deescalate: false, reason: s.escalations >= MAX_ESCALATIONS ? "escalation cap reached" : "attributable failure recorded" };
}

/* ───────────── honest economics ───────────── */

/**
 * Price provenance resolution. reported (provider) > list (known table) >
 * free-local (explicitly free/local) > unknown. Unknown returns price null —
 * never a fabricated default.
 */
export function resolvePrice(input = {}) {
  if (input.reportedPrice && numOrNull(input.reportedPrice.input) != null && numOrNull(input.reportedPrice.output) != null) {
    return { price: { input: input.reportedPrice.input, output: input.reportedPrice.output }, source: "reported" };
  }
  if (input.freeLocal) return { price: { input: 0, output: 0 }, source: "free-local" };
  if (input.listPrice && numOrNull(input.listPrice.input) != null && numOrNull(input.listPrice.output) != null) {
    return { price: { input: input.listPrice.input, output: input.listPrice.output }, source: "list" };
  }
  return { price: null, source: "unknown" };
}

/**
 * Cache normalization per provider semantics:
 * - "anthropic": inputTokens excludes cache; cache read/write are separate.
 * - "openai": inputTokens includes cached; cacheWrite usually absent.
 * Returns {uncached, cacheRead, cacheWrite, output} non-negative, consistent.
 */
export function normalizeCacheUsage(usage = {}, semantics = "anthropic") {
  const input = num(usage.inputTokens), output = num(usage.outputTokens);
  const read = num(usage.cacheReadTokens), write = num(usage.cacheWriteTokens);
  if (semantics === "openai") {
    const cacheRead = Math.min(input, read);
    return { uncached: input - cacheRead, cacheRead, cacheWrite: 0, output };
  }
  return { uncached: input, cacheRead: read, cacheWrite: write, output };
}

export const CACHE_READ_FACTOR = 0.1;
export const CACHE_WRITE_FACTOR = 1.25;

/** USD cost or null when price unknown. Free-local is exactly 0 API fees. */
export function costWithProvenance(usage, resolved, semantics = "anthropic") {
  if (!resolved || !resolved.price) return { costUsd: null, priceSource: "unknown" };
  const n = normalizeCacheUsage(usage, semantics);
  const cost = (n.uncached * resolved.price.input + n.cacheRead * resolved.price.input * CACHE_READ_FACTOR +
    n.cacheWrite * resolved.price.input * CACHE_WRITE_FACTOR + n.output * resolved.price.output) / 1_000_000;
  return { costUsd: cost, priceSource: resolved.source };
}

/**
 * Savings snapshot taken at decision time: baseline model + both prices are
 * frozen into the record, so later price/baseline revisions never rewrite
 * history. Negative savings preserved. Unknown either side → saved null.
 */
export function savingsSnapshot(usage, actualResolved, baselineModel, baselineResolved, semantics = "anthropic") {
  const actual = costWithProvenance(usage, actualResolved, semantics);
  const baseline = costWithProvenance(usage, baselineResolved, semantics);
  return {
    costUsd: actual.costUsd,
    priceSource: actual.priceSource,
    baselineModel: baselineModel || null,
    baselineCostUsd: baseline.costUsd,
    baselinePriceSource: baseline.priceSource,
    savedUsd: actual.costUsd != null && baseline.costUsd != null ? baseline.costUsd - actual.costUsd : null,
  };
}

const validCost = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Aggregates snapshots; unknown-cost turns counted separately, never as $0.
 * Savings (baseline/saved/pairedActual) are computed only over paired turns
 * whose outcome is verified-success — or which carry no outcome field at all
 * (bare savingsSnapshot records). Failed, errored, cancelled and unverified
 * attempts still count toward actual spend, but never claim savings.
 * `pairedActualCostUsd` is the actual spend of exactly the paired subset, so
 * baselineCostUsd − pairedActualCostUsd = savedUsd always holds.
 */
export function summarizeEconomics(records) {
  let known = 0, unknown = 0, actual = 0, baseline = 0, saved = 0, pairedActual = 0, baselineKnown = 0;
  const bySource = {};
  for (const r of records || []) {
    const src = r.priceSource || "unknown";
    bySource[src] = (bySource[src] || 0) + 1;
    const cost = validCost(r.costUsd);
    if (cost == null) { unknown++; continue; }
    known++;
    actual += cost;
    const base = validCost(r.baselineCostUsd);
    const outcomeOk = r.outcome === undefined || r.outcome === "verified-success";
    if (base != null && outcomeOk) { baseline += base; saved += base - cost; pairedActual += cost; baselineKnown++; }
  }
  return {
    turns: (records || []).length, knownCostTurns: known, unknownCostTurns: unknown,
    actualCostUsd: actual, baselineCostUsd: baselineKnown ? baseline : null,
    pairedActualCostUsd: baselineKnown ? pairedActual : null, baselineKnownTurns: baselineKnown,
    savedUsd: baselineKnown ? saved : null, byPriceSource: bySource,
  };
}

/** Per-tier outcome report (gauntlet / benchmark surfaces). */
export function tierOutcomeReport(records) {
  const tiers = {};
  for (const r of records || []) {
    const t = (tiers[r.tier] ??= { tier: r.tier, outcomes: 0, verifiedSuccess: 0, verifiedFailure: 0, outages: 0, cancelled: 0, costUsd: 0, unknownCost: 0, latencySum: 0, latencyN: 0 });
    t.outcomes++;
    if (r.outcome === "verified-success") t.verifiedSuccess++;
    else if (r.outcome === "verified-failure" || r.outcome === "model-failure" || r.outcome === "tool-format-failure") t.verifiedFailure++;
    else if (r.outcome === "provider-outage") t.outages++;
    else if (r.outcome === "cancelled") t.cancelled++;
    if (r.costUsd == null) t.unknownCost++; else t.costUsd += r.costUsd;
    if (r.latencyMs != null) { t.latencySum += r.latencyMs; t.latencyN++; }
  }
  return Object.values(tiers).map((t) => ({
    ...t,
    verifiedRate: t.verifiedSuccess + t.verifiedFailure ? t.verifiedSuccess / (t.verifiedSuccess + t.verifiedFailure) : null,
    avgLatencyMs: t.latencyN ? t.latencySum / t.latencyN : null,
    latencySum: undefined, latencyN: undefined,
  }));
}
