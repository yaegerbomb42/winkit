// Math core — adopted from Gemini report 2026-12-19, audited vs existing.
// ADOPTED (genuinely new): stochastic critical-path slack (Cantelli/Gaussian),
// quota-window feasibility, preemption hysteresis, Aging-LSF + DWRR slot
// selection, k_eff correlation-discounted verifier LLR + Wald SPRT thresholds,
// Bayes escalate/UNCERTAIN costs, hazard-rate stall stopping, decorrelated
// jitter, recovery-debt gamma circuit.
// REJECTED as duplicates: exactly-once outbox/fencing (HonestyLedger pillar1
// already: idempotency keys, UNCERTAIN FSM, probe reconciliation), SPRT tiers
// (pillar2 VerifyTiers; only k_eff discount is new), uncapped aging
// (computer session-manager already), deterministic critical path (compiler).
const fin = (v, d = 0) => Number.isFinite(v) ? v : d;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// --- Deadline scheduling ---
export function stochasticSlack({ meanMs, sdMs = 0, remainingMs, delta = 0.05, mode = "gaussian" }) {
  const z = mode === "cantelli" ? Math.sqrt((1 - delta) / delta)
    : delta <= 0.01 ? 2.326 : delta <= 0.05 ? 1.645 : delta <= 0.1 ? 1.282 : 0.842;
  const requiredMs = fin(meanMs) + z * Math.max(0, fin(sdMs));
  return { slackMs: fin(remainingMs) - requiredMs, requiredMs, z,
    feasible: fin(remainingMs) >= requiredMs, mode };
}
/** Longest-mean path through DAG nodes [{id,deps,meanMs,sdMs}]; variance along that path. */
export function criticalPathStats(nodes = []) {
  const byId = new Map(nodes.map(n => [n.id, n])), memo = new Map(), visiting = new Set();
  const solve = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id) || !byId.has(id)) return { meanMs: 0, varMs2: 0, path: [] };
    visiting.add(id);
    const n = byId.get(id);
    let best = { meanMs: 0, varMs2: 0, path: [] };
    for (const d of n.deps ?? []) { const s = solve(d); if (s.meanMs > best.meanMs) best = s; }
    visiting.delete(id);
    const out = { meanMs: best.meanMs + Math.max(0, fin(n.meanMs)),
      varMs2: best.varMs2 + Math.max(0, fin(n.sdMs)) ** 2, path: [...best.path, id] };
    memo.set(id, out); return out;
  };
  let best = { meanMs: 0, varMs2: 0, path: [] };
  for (const n of nodes) { const s = solve(n.id); if (s.meanMs > best.meanMs) best = s; }
  return { ...best, sdMs: Math.sqrt(best.varMs2) };
}
export const quotaFeasible = ({ quotaRemaining, quotaAvailable, refillPerSec, remainingSec }) =>
  fin(quotaRemaining) <= fin(quotaAvailable) + Math.max(0, fin(refillPerSec)) * Math.max(0, fin(remainingSec));
export function shouldPreempt({ slackRunningMs, slackCandidateMs, preemptCostMs = 0,
  hysteresisMs = 0, checkpointAgeMs = Infinity, minCheckpointAgeMs = 0 }) {
  return slackCandidateMs < slackRunningMs - (preemptCostMs + hysteresisMs)
    && checkpointAgeMs >= minCheckpointAgeMs;
}
export const agingLsfScore = ({ slackMs, waitMs, lambdaAge = 0.5 }) =>
  -fin(slackMs) + lambdaAge * Math.max(0, fin(waitMs)) / 1000;
/** Deficit weighted round robin: bounded lag, weighted share over busy periods. */
export class Dwrr {
  constructor({ quantumMs = 15_000 } = {}) { this.quantumMs = quantumMs; this.deficit = new Map(); }
  /** Pick next run id from [{id,weight,slackMs,waitMs}]; urgent (slack<0) via Aging-LSF first. */
  select(runs = []) {
    if (!runs.length) return null;
    const urgent = runs.filter(r => fin(r.slackMs, Infinity) < 0);
    if (urgent.length) return urgent.sort((a, b) =>
      agingLsfScore(b) - agingLsfScore(a))[0].id;
    let best = null, bestDef = -Infinity, totalWeight = 0;
    for (const r of runs) {
      const w = Math.max(0.01, fin(r.weight, 1)); totalWeight += w;
      const d = (this.deficit.get(r.id) ?? 0) + w * this.quantumMs;
      this.deficit.set(r.id, d);
      if (d > bestDef) { bestDef = d; best = r; }
    }
    // Winner pays the full round quantum; others keep accrued deficit.
    this.deficit.set(best.id, bestDef - totalWeight * this.quantumMs);
    return best.id;
  }
}

// --- Verification calibration ---
export const effectiveSampleSize = (k, rhoBar = 0) =>
  k <= 0 ? 0 : k / (1 + (k - 1) * clamp(fin(rhoBar), 0, 0.999));
export function correlationDiscountedLlr(votes = [], { rhoBar = 0, priorOdds = 1 } = {}) {
  const k = votes.length; if (!k) return { llr: 0, kEff: 0, posterior: 0.5 };
  let raw = 0;
  for (const v of votes) {
    const p = clamp(fin(v.sensitivity, 0.9), 0.01, 0.99), f = clamp(fin(v.falsePositive, 0.15), 0.01, 0.99);
    raw += v.approve ? Math.log(p / f) : Math.log((1 - p) / (1 - f));
  }
  const kEff = effectiveSampleSize(k, rhoBar), llr = (kEff / k) * raw;
  const posterior = 1 / (1 + Math.exp(-(Math.log(Math.max(1e-9, priorOdds)) + llr)));
  return { llr, rawLlr: raw, kEff, posterior };
}
export function sprtDecision(votes = [], { rhoBar = 0, alpha = 0.02, beta = 0.10, kMax = 5, priorOdds = 1 } = {}) {
  const A = Math.log((1 - beta) / alpha), B = Math.log(beta / (1 - alpha));
  const { llr, kEff, posterior } = correlationDiscountedLlr(votes, { rhoBar, priorOdds });
  const decision = llr >= A ? "ACCEPT" : llr <= B ? "REJECT"
    : votes.length >= kMax ? "UNCERTAIN" : "CONTINUE";
  return { decision, llr, kEff, posterior, thresholds: { A, B } };
}
export function bayesEscalation({ posterior, costFalseAccept, costEscalate, costUncertain, budgetAllowsEscalate = true }) {
  const acceptCost = (1 - clamp(fin(posterior), 0, 1)) * fin(costFalseAccept);
  const options = [["ACCEPT", acceptCost], ["UNCERTAIN", fin(costUncertain)]];
  if (budgetAllowsEscalate) options.push(["ESCALATE", fin(costEscalate)]);
  options.sort((a, b) => a[1] - b[1]);
  return { decision: options[0][0], expectedCosts: Object.fromEntries(options) };
}

// --- Stall / recovery ---
export const hazardShouldStop = ({ hazardPerSec, value, stopValue = 0, slotCostPerSec }) =>
  fin(hazardPerSec) * (fin(value) - fin(stopValue)) < fin(slotCostPerSec);
export function decorrelatedJitter(prevMs, { minMs = 2000, maxMs = 60_000, rng = Math.random } = {}) {
  const hi = Math.max(minMs, 3 * fin(prevMs, minMs));
  return Math.min(maxMs, minMs + rng() * (hi - minMs));
}
export function recoveryDebtCheck({ retries = [], initialRemainingMs, gamma = 0.25, maxRetries = Infinity, refillPerSec = 0 }) {
  const debtMs = retries.reduce((s, r) => s + fin(r.elapsedMs)
    + (refillPerSec > 0 ? fin(r.quota) / refillPerSec * 1000 : 0), 0);
  const tripped = debtMs > gamma * fin(initialRemainingMs) || retries.length >= maxRetries;
  return { debtMs, tripped, decision: tripped ? "UNCERTAIN" : "CONTINUE" };
}
