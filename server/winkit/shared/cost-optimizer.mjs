// Cost optimizer engine (Step 92): route to the cheapest *sufficient*
// model under hard constraints, with honest free/local preference, cache
// reuse and batch discounts, and a savings proof against a known baseline.
//
// Gaps this closes (measured on origin/main ea86acf8): route-outcomes
// eligibility() waved unknown context windows through and knew nothing of
// tools/vision/minimum capability tier; selectMeasured cold-start kept
// input order (an expensive first-listed model beat a 100x cheaper one);
// nothing planned cache/batch discounts pre-dispatch or proved savings
// against a baseline candidate before spending.
//
// Honesty rules, same as route-outcomes economics: unknown price is
// UNCERTAIN (costUsd null), never $0; free/local $0 only when the candidate
// is explicitly free/local with no contradicting positive price; cache and
// batch discounts apply only when support (and, for batch, the discount) is
// explicitly known — otherwise full rate plus a note; savings are claimed
// only against a known-cost baseline, negative savings preserved.
// Constraints fail closed: unknown context/tools/vision/tier never passes a
// stated requirement. Pure and deterministic: no I/O, no clock, no random.

import { CACHE_READ_FACTOR, CACHE_WRITE_FACTOR } from "./route-outcomes.mjs";

export const COST_OPTIMIZER_VERSION = 1;
export const MAX_CANDIDATES = 512;
const MAX_TOKENS = 100_000_000;
const TIER_RANK = { fast: 1, balanced: 2, frontier: 3 };

const finiteNonNeg = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const validPrice = (p) => p && finiteNonNeg(p.input) && finiteNonNeg(p.output)
  ? { input: p.input, output: p.output } : null;

/**
 * Price resolution with provenance. reported > list > free-local > unknown.
 * A positive reported/list price contradicts a freeLocal claim and wins —
 * a paid model must never be ranked as $0 because a flag said so.
 */
function resolveCandidatePrice(candidate) {
  const reported = validPrice(candidate?.reportedPrice);
  if (reported) return { price: reported, source: "reported" };
  const list = validPrice(candidate?.listPrice);
  if (list && (list.input > 0 || list.output > 0)) return { price: list, source: "list" };
  if (candidate?.freeLocal === true) return { price: { input: 0, output: 0 }, source: "free-local" };
  if (list) return { price: list, source: "list" }; // explicit $0 list price
  return { price: null, source: "unknown" };
}

function validateWorkload(workload) {
  const w = workload ?? {};
  for (const k of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"]) {
    if (w[k] != null && (!finiteNonNeg(w[k]) || w[k] > MAX_TOKENS)) return `workload.${k} invalid`;
  }
  if (w.inputTokens == null && w.outputTokens == null) return "workload tokens missing";
  return null;
}

/**
 * Pre-dispatch cost estimate for one candidate under a workload.
 * Candidate: {profileId, model, reportedPrice?, listPrice?, freeLocal?,
 * local?, cacheSupported?, batchSupported?, batchDiscountBps?}.
 * Workload: {inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?,
 * batch?} — inputTokens excludes cache tokens (anthropic-style split).
 * Returns {costUsd|null, priceSource, breakdown|null, notes[]}.
 */
export function estimateCost(candidate, workload = {}) {
  const notes = [];
  const bad = validateWorkload(workload);
  if (bad) return { costUsd: null, priceSource: "unknown", breakdown: null, notes: [bad] };
  const { price, source } = resolveCandidatePrice(candidate);
  if (!price) return { costUsd: null, priceSource: "unknown", breakdown: null, notes: ["price unknown — cost UNCERTAIN, never $0"] };

  const input = workload.inputTokens ?? 0;
  const output = workload.outputTokens ?? 0;
  const cacheRead = workload.cacheReadTokens ?? 0;
  const cacheWrite = workload.cacheWriteTokens ?? 0;

  // Cache reuse discount only on explicit support; unknown/unsupported
  // cache tokens price at the full input rate (conservative, disclosed).
  let readFactor = 1, writeFactor = 1;
  if (cacheRead > 0 || cacheWrite > 0) {
    if (candidate?.cacheSupported === true) {
      readFactor = CACHE_READ_FACTOR;
      writeFactor = CACHE_WRITE_FACTOR;
    } else {
      notes.push("cache support not confirmed — cache tokens priced at full input rate");
    }
  }
  let cost = (input * price.input + cacheRead * price.input * readFactor
    + cacheWrite * price.input * writeFactor + output * price.output) / 1_000_000;

  // Batch discount only when support AND discount are explicitly known.
  let batchDiscountBps = 0;
  if (workload.batch === true && cost > 0) {
    const bps = candidate?.batchDiscountBps;
    if (candidate?.batchSupported === true && finiteNonNeg(bps) && bps > 0 && bps <= 9000) {
      batchDiscountBps = bps;
      cost *= 1 - bps / 10_000;
    } else {
      notes.push("batch discount not confirmed — full rate applied");
    }
  }
  return {
    costUsd: cost,
    priceSource: source,
    breakdown: { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, readFactor, writeFactor, batchDiscountBps },
    notes,
  };
}

/**
 * Hard-constraint check, fail closed. Request: {workload, contextTokens?,
 * requiresTools?, requiresVision?, minCapabilityTier?, budgetUsd?,
 * maxLatencyMs?}. Unknown capability data never satisfies a requirement.
 */
export function checkConstraints(candidate, req = {}, estimate = null) {
  const reasons = [];
  if (!candidate || typeof candidate !== "object") return { ok: false, reasons: ["candidate invalid"] };
  if (candidate.enabled === false) reasons.push("profile/model disabled");
  if (candidate.cooling) reasons.push("cooling down");
  if (req.contextTokens != null) {
    if (!finiteNonNeg(req.contextTokens)) reasons.push("context requirement invalid (NaN/negative)");
    else if (!finiteNonNeg(candidate.contextWindow) || candidate.contextWindow === 0) reasons.push("context window unknown — cannot prove sufficient");
    else if (candidate.contextWindow < req.contextTokens) reasons.push("context window too small");
  }
  if (req.requiresTools && candidate.supportsTools !== true) reasons.push("tool support not confirmed");
  if (req.requiresVision && candidate.supportsVision !== true) reasons.push("vision support not confirmed");
  if (req.minCapabilityTier != null) {
    const need = TIER_RANK[req.minCapabilityTier];
    if (!need) reasons.push("minCapabilityTier invalid");
    else if (!TIER_RANK[candidate.capabilityTier]) reasons.push("capability tier unknown — cannot prove sufficient");
    else if (TIER_RANK[candidate.capabilityTier] < need) reasons.push("capability tier below minimum");
  }
  if (req.maxLatencyMs != null) {
    if (!finiteNonNeg(req.maxLatencyMs)) reasons.push("latency requirement invalid (NaN/negative)");
    else if (!finiteNonNeg(candidate.latencyMs)) reasons.push("latency unknown — cannot prove within limit");
    else if (candidate.latencyMs > req.maxLatencyMs) reasons.push("latency over limit");
  }
  if (req.budgetUsd != null) {
    if (!finiteNonNeg(req.budgetUsd)) reasons.push("budget invalid (NaN/negative)");
    else {
      const est = estimate ?? estimateCost(candidate, req.workload ?? {});
      if (est.costUsd == null) reasons.push("cost unknown — cannot prove within budget");
      else if (est.costUsd > req.budgetUsd) reasons.push("over budget");
    }
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Savings proof: only against a known-cost baseline. Either side unknown
 * → savedUsd/savedPct null (UNCERTAIN), never a fabricated claim.
 */
export function savingsProof(selectedEstimate, baselineEstimate, baselineModel = null) {
  const sel = selectedEstimate?.costUsd, base = baselineEstimate?.costUsd;
  const known = finiteNonNeg(sel) && finiteNonNeg(base);
  return {
    baselineModel: baselineModel ?? null,
    baselineCostUsd: finiteNonNeg(base) ? base : null,
    selectedCostUsd: finiteNonNeg(sel) ? sel : null,
    savedUsd: known ? base - sel : null,
    savedPct: known && base > 0 ? ((base - sel) / base) * 100 : null,
  };
}

/**
 * Batch verdict: batch only when enough items, the wait fits the deadline
 * slack, and the discount is actually known. Unknown discount is
 * UNCERTAIN, never an assumed saving.
 */
export function evaluateBatch({ itemCount, minBatchSize, waitMs, deadlineSlackMs, discountBps } = {}) {
  const reasons = [];
  if (!finiteNonNeg(itemCount) || !finiteNonNeg(minBatchSize) || minBatchSize < 1) {
    return { verdict: "uncertain", reasons: ["batch size inputs invalid"] };
  }
  if (!(finiteNonNeg(discountBps) && discountBps > 0 && discountBps <= 9000)) {
    return { verdict: "uncertain", reasons: ["batch discount unknown — no saving assumed"] };
  }
  if (itemCount < minBatchSize) reasons.push(`only ${itemCount} items, below batch minimum ${minBatchSize}`);
  if (!finiteNonNeg(waitMs) || !finiteNonNeg(deadlineSlackMs)) reasons.push("wait/deadline slack unknown");
  else if (waitMs > deadlineSlackMs) reasons.push("batch wait exceeds deadline slack");
  return reasons.length
    ? { verdict: "immediate", reasons }
    : { verdict: "batch", reasons: [`${itemCount} items, wait within deadline slack, ${discountBps}bps discount known`] };
}

const localityRank = (c, est) => (c.local === true && est.priceSource === "free-local" ? 0
  : est.priceSource === "free-local" ? 1 : 2);

/**
 * Cheapest-sufficient selection. Request: {workload, contextTokens?,
 * requiresTools?, requiresVision?, minCapabilityTier?, budgetUsd?,
 * maxLatencyMs?, baseline? (candidate), explicitModel?}.
 * Ranking: known cost asc (unknown cost last, never $0), then local >
 * free > paid, then known latency asc (unknown last), then input order.
 * Explicit user selection wins within hard constraints; its savings proof
 * is computed against the cheapest sufficient alternative. Otherwise the
 * savings baseline is req.baseline, or the most expensive sufficient
 * known-cost candidate when no baseline is named.
 */
export function optimizeRoute(candidates, req = {}) {
  const notes = [];
  const badWorkload = validateWorkload(req.workload ?? {});
  const badReq = badWorkload
    || (req.budgetUsd != null && !finiteNonNeg(req.budgetUsd) ? "budget invalid (NaN/negative)" : null)
    || (req.contextTokens != null && !finiteNonNeg(req.contextTokens) ? "context requirement invalid (NaN/negative)" : null)
    || (req.minCapabilityTier != null && !TIER_RANK[req.minCapabilityTier] ? "minCapabilityTier invalid" : null)
    || (req.maxLatencyMs != null && !finiteNonNeg(req.maxLatencyMs) ? "latency requirement invalid (NaN/negative)" : null);
  if (badReq) {
    return { selected: null, selectedEstimate: null, ranked: [], rejected: [], mode: "invalid-request", savings: savingsProof(null, null), reasons: [badReq], notes };
  }
  let list = Array.isArray(candidates) ? candidates : [];
  if (list.length > MAX_CANDIDATES) {
    notes.push(`candidate list truncated at cap ${MAX_CANDIDATES} (${list.length} supplied)`);
    list = list.slice(0, MAX_CANDIDATES);
  }
  const ranked = [], rejected = [];
  list.forEach((candidate, index) => {
    const estimate = estimateCost(candidate, req.workload);
    const check = checkConstraints(candidate, req, estimate);
    if (check.ok) ranked.push({ candidate, estimate, index });
    else rejected.push({ candidate, estimate, reasons: check.reasons });
  });
  ranked.sort((a, b) => {
    const ca = a.estimate.costUsd, cb = b.estimate.costUsd;
    if (ca == null && cb != null) return 1;
    if (cb == null && ca != null) return -1;
    if (ca != null && cb != null && Math.abs(ca - cb) > 1e-12) return ca - cb;
    const la = localityRank(a.candidate, a.estimate), lb = localityRank(b.candidate, b.estimate);
    if (la !== lb) return la - lb;
    const ta = finiteNonNeg(a.candidate.latencyMs) ? a.candidate.latencyMs : Infinity;
    const tb = finiteNonNeg(b.candidate.latencyMs) ? b.candidate.latencyMs : Infinity;
    if (ta !== tb) return ta - tb;
    return a.index - b.index;
  });
  if (!ranked.length) {
    return { selected: null, selectedEstimate: null, ranked, rejected, mode: "none", savings: savingsProof(null, null), reasons: ["no candidate satisfies the hard constraints"], notes };
  }
  const cheapest = ranked[0];
  const explicit = req.explicitModel != null
    ? ranked.find((r) => r.candidate.model === req.explicitModel) : null;
  if (req.explicitModel != null && !explicit) {
    notes.push(`explicit model ${req.explicitModel} does not satisfy hard constraints — cheapest sufficient used instead`);
  }
  const chosen = explicit ?? cheapest;
  const mode = explicit ? "explicit"
    : chosen.estimate.costUsd == null ? "uncertain-only" : "cheapest-sufficient";
  let savings;
  if (explicit && cheapest !== explicit) {
    savings = savingsProof(explicit.estimate, cheapest.estimate, cheapest.candidate.model);
  } else if (req.baseline) {
    savings = savingsProof(chosen.estimate, estimateCost(req.baseline, req.workload), req.baseline.model ?? null);
  } else {
    const known = ranked.filter((r) => r.estimate.costUsd != null);
    const priciest = known[known.length - 1];
    savings = priciest && priciest !== chosen
      ? savingsProof(chosen.estimate, priciest.estimate, priciest.candidate.model)
      : savingsProof(chosen.estimate, null, null);
  }
  const reasons = [
    mode === "explicit" ? "explicit user selection within hard constraints"
      : mode === "uncertain-only" ? "only unknown-price candidates satisfy constraints — cost UNCERTAIN"
      : "cheapest candidate satisfying all hard constraints",
  ];
  if (savings.savedUsd != null) reasons.push(`savings vs baseline ${savings.baselineModel}: $${savings.savedUsd.toFixed(6)}`);
  else reasons.push("savings UNCERTAIN — no known-cost baseline pair");
  return {
    selected: chosen.candidate,
    selectedEstimate: chosen.estimate,
    ranked: ranked.map(({ candidate, estimate }) => ({ candidate, estimate })),
    rejected: rejected.map(({ candidate, reasons: r }) => ({ candidate, reasons: r })),
    mode, savings, reasons, notes,
  };
}
