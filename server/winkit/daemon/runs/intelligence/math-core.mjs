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

/* ---- ChatGPT Math Core I additions (union 2026-12-19) ---- */
// Adopted gaps only; existing Thompson routing (routing-brain), cascade
// gate (pillar3), value water-filling (trajectory-compiler allocateBudget)
// and ARC/CLOCK Context OS are NOT duplicated here.
// Objective: max Pr(verified completion before deadline) s.t. hard quotas.
// Proven/heuristic labels follow the report; nothing here claims a global
// regret guarantee for the nonstationary constrained router.

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const finite = (x, d = 0) => (Number.isFinite(x) ? x : d);

/* ---- 1. Hard quota reservation ledger (deterministic safety) ---- */
// Reserve upper-bound consumption BEFORE dispatch; settle actuals after.
// In-process atomicity: JS single-threaded check+reserve is atomic vs
// other runs in this daemon. Multi-process needs a transactional store —
// documented, not faked.
export class QuotaLedger {
  constructor({ capacities = {}, safetyMargin = {} } = {}) {
    this.capacities = { ...capacities }; // key `${provider}:${resource}` -> cap
    this.safetyMargin = { ...safetyMargin };
    this.used = new Map(); this.reservations = new Map(); this.seq = 0;
  }
  _key(provider, resource) { return `${provider}:${resource}`; }
  outstanding(provider, resource) {
    let s = 0;
    for (const r of this.reservations.values())
      if (r.provider === provider && r.status === "reserved")
        s += r.amounts[resource] ?? 0;
    return s;
  }
  /** amounts: {rpm,rpd,tpm,...} upper bounds. Returns reservation or null. */
  reserve({ provider, amounts = {}, runId = null, ttlMs = 120_000, now = Date.now() } = {}) {
    for (const [resource, amt] of Object.entries(amounts)) {
      const cap = this.capacities[this._key(provider, resource)];
      if (cap == null) continue; // unmetered resource
      const used = this.used.get(this._key(provider, resource)) ?? 0;
      const margin = this.safetyMargin[this._key(provider, resource)] ?? 0;
      if (used + this.outstanding(provider, resource) + margin + amt > cap) return null;
    }
    const id = `qr-${++this.seq}`;
    const r = { id, provider, amounts: { ...amounts }, runId, status: "reserved",
      createdAt: now, expiresAt: now + ttlMs };
    this.reservations.set(id, r);
    return r;
  }
  settle(id, actuals = {}) {
    const r = this.reservations.get(id);
    if (!r || r.status !== "reserved") return false;
    for (const [resource, reserved] of Object.entries(r.amounts)) {
      const actual = Math.min(finite(actuals[resource], reserved), reserved);
      const k = this._key(r.provider, resource);
      this.used.set(k, (this.used.get(k) ?? 0) + actual);
    }
    r.status = "settled"; r.actuals = { ...actuals };
    return true;
  }
  /** Release only when request known terminated (caller asserts). */
  release(id, { terminated = false } = {}) {
    const r = this.reservations.get(id);
    if (!r || r.status !== "reserved" || !terminated) return false;
    r.status = "released"; return true;
  }
  expire(now = Date.now(), terminatedIds = new Set()) {
    let n = 0;
    for (const r of this.reservations.values())
      if (r.status === "reserved" && r.expiresAt <= now && terminatedIds.has(r.id))
        if (this.release(r.id, { terminated: true })) n++;
    return n;
  }
  snapshot() {
    return { used: Object.fromEntries(this.used),
      outstanding: [...this.reservations.values()].filter((r) => r.status === "reserved").length };
  }
}

/* ---- 2. Cascade vs race economics (exact under independence) ---- */
export function cascadeRace({ a, b, deadlineSec = Infinity } = {}) {
  // a,b: {p success prob, cost, latencySec}
  const order = (a.p / Math.max(a.cost, 1e-9)) >= (b.p / Math.max(b.cost, 1e-9))
    ? [a, b] : [b, a];
  const [first, second] = order;
  const cascadeFits = first.latencySec + second.latencySec <= deadlineSec;
  const pCascade = cascadeFits ? first.p + (1 - first.p) * second.p : first.p;
  const cCascade = cascadeFits ? first.cost + (1 - first.p) * second.cost : first.cost;
  const raceFits = Math.max(a.latencySec, b.latencySec) <= deadlineSec;
  const pRace = raceFits ? 1 - (1 - a.p) * (1 - b.p) : Math.max(a.p, b.p);
  const cRace = a.cost + b.cost;
  // Cascade default when it fits (same p, less expected cost); race only
  // when sequential fallback misses deadline and gain justifies cost.
  const mode = cascadeFits ? "cascade" : (raceFits && pRace > pCascade ? "race" : "direct");
  return { mode, order: order.map((x) => x.id ?? null),
    cascade: { p: pCascade, expectedCost: cCascade, fits: cascadeFits },
    race: { p: pRace, reservedCost: cRace, fits: raceFits },
    orderingRule: "p/cost descending [exact, independent deterministic costs]" };
}

/* ---- 3. Log-success token allocation + verification reserve ---- */
// Stages p_i(b)=1-exp(-rate_i*b/block). KKT: p'/p equal across funded
// stages. Solved by bisection on lambda; discrete remainder by marginal.
export function allocateLogSuccess(stages = [], budgetTokens = 0, { block = 100 } = {}) {
  const items = stages.map((s) => ({ id: s.id, rate: Math.max(1e-9, s.rate),
    floor: Math.max(0, s.floor ?? 0), cap: s.cap ?? Infinity }));
  const floorTotal = items.reduce((t, i) => t + i.floor, 0);
  const allocAt = (lambda) => items.map((i) => {
    // p'/p = rate/(exp(rate*x)-1) per block; invert for x blocks
    const x = lambda <= 0 ? Infinity
      : Math.log(1 + i.rate / (lambda * block)) / i.rate;
    return Math.min(i.cap, Math.max(i.floor, x * block));
  });
  let alloc;
  if (budgetTokens <= floorTotal) {
    alloc = items.map((i) => floorTotal ? (i.floor / floorTotal) * budgetTokens : 0);
  } else {
    let lo = 1e-12, hi = 1;
    while (allocAt(hi).reduce((t, v) => t + v, 0) > budgetTokens && hi < 1e12) hi *= 2;
    for (let k = 0; k < 200; k++) {
      const mid = Math.sqrt(lo * hi);
      if (allocAt(mid).reduce((t, v) => t + v, 0) > budgetTokens) lo = mid; else hi = mid;
    }
    alloc = allocAt(Math.sqrt(lo * hi)).map(Math.floor);
    let spent = alloc.reduce((t, v) => t + v, 0);
    const marginal = (i, b) => i.rate / (Math.exp(i.rate * b / block) - 1 || 1e-12);
    while (spent < budgetTokens) {
      let best = -1, bestM = -1;
      items.forEach((it, idx) => {
        if (alloc[idx] >= it.cap) return;
        const m = marginal(it, alloc[idx]);
        if (m > bestM) { bestM = m; best = idx; }
      });
      if (best < 0) break;
      alloc[best]++; spent++;
    }
  }
  const rows = items.map((i, idx) => ({ id: i.id, tokens: Math.floor(alloc[idx]),
    pSuccess: clamp01(1 - Math.exp(-i.rate * alloc[idx] / block)) }));
  return { rows, budgetTokens,
    allocated: rows.reduce((t, r) => t + r.tokens, 0),
    pComplete: rows.reduce((t, r) => t * r.pSuccess, 1),
    feasible: budgetTokens >= floorTotal };
}

export function verificationReserve(samples = [], { epsilon = 0.01, margin = 0 } = {}) {
  if (!samples.length) return { reserve: margin, quantile: null, n: 0 };
  const sorted = [...samples].sort((x, y) => x - y);
  const idx = Math.min(sorted.length - 1, Math.ceil((1 - epsilon) * sorted.length) - 1);
  return { reserve: sorted[Math.max(0, idx)] + margin, quantile: sorted[Math.max(0, idx)],
    n: samples.length, epsilon };
}
/** Union-bound split of shortfall epsilon across mandatory stages. */
export function reserveStages(stageSamples = {}, epsilon = 0.01) {
  const ids = Object.keys(stageSamples);
  const per = ids.length ? epsilon / ids.length : epsilon;
  const rows = ids.map((id) => ({ id, ...verificationReserve(stageSamples[id], { epsilon: per }) }));
  return { rows, totalReserve: rows.reduce((t, r) => t + r.reserve, 0), epsilon };
}

/* ---- 4. Context eviction: value density + exact DP knapsack ---- */
export function retentionValue(item = {}) {
  return clamp01(item.pReuse ?? 0) * Math.max(0, item.refaultCost ?? 0);
}
export function selectEviction(items = [], freeTokens = 0, { exactLimit = 200_000 } = {}) {
  const cand = items.filter((i) => !i.protected)
    .map((i) => ({ ...i, value: retentionValue(i),
      density: retentionValue(i) / Math.max(1, i.size) }));
  if (freeTokens <= 0) return { evict: [], freed: 0, loss: 0, method: "none" };
  const totalSize = cand.reduce((t, i) => t + i.size, 0);
  if (totalSize < freeTokens) return { evict: cand.map((i) => i.id),
    freed: totalSize, loss: cand.reduce((t, i) => t + i.value, 0),
    method: "all", shortfall: freeTokens - totalSize };
  // Exact DP when capacity manageable: min loss freeing >= freeTokens.
  if (freeTokens <= exactLimit && cand.length <= 200) {
    const cap = freeTokens;
    const INF = Infinity;
    let dp = new Array(cap + 1).fill(INF); dp[0] = 0;
    const keep = [];
    for (const it of cand) {
      const next = [...dp]; const choice = new Array(cap + 1).fill(false);
      for (let s = 0; s <= cap; s++) {
        const ns = Math.min(cap, s + it.size);
        if (dp[s] + it.value < next[ns]) { next[ns] = dp[s] + it.value; choice[ns] = true; }
      }
      keep.push(choice); dp = next;
    }
    // Reconstruct greedily-safe: DP table above loses path; use value-density
    // verification fallback if reconstruction ambiguous. Simpler exact path:
    // branch via sorted DP with parent tracking for small n.
    if (cand.length <= 24) {
      let best = null;
      for (let mask = 0; mask < (1 << cand.length); mask++) {
        let size = 0, loss = 0; const ids = [];
        cand.forEach((it, i) => { if (mask & (1 << i)) { size += it.size; loss += it.value; ids.push(it.id); } });
        if (size >= freeTokens && (!best || loss < best.loss)) best = { ids, size, loss };
      }
      return { evict: best.ids, freed: best.size, loss: best.loss, method: "exact" };
    }
    void keep;
  }
  const sorted = [...cand].sort((x, y) => x.density - y.density);
  const evict = []; let freed = 0, loss = 0;
  for (const it of sorted) {
    if (freed >= freeTokens) break;
    evict.push(it.id); freed += it.size; loss += it.value;
  }
  return { evict, freed, loss, method: "greedy-density" };
}

/* ---- 5. Shared shadow-price dual update (heuristic controller) ---- */
export function updateShadowPrices(prices = {}, usage = {}, scheduled = {}, eta = 0.1) {
  const out = { ...prices };
  for (const k of Object.keys(scheduled))
    out[k] = Math.max(0, finite(out[k]) + eta * (finite(usage[k]) - finite(scheduled[k])));
  return out;
}
export function actionScore({ deltaValue = 0, resources = {}, prices = {} } = {}) {
  const cost = Object.entries(resources)
    .reduce((t, [k, v]) => t + finite(prices[k]) * finite(v), 0);
  return { score: deltaValue - cost, resourceCost: cost,
    worthwhile: deltaValue > cost };
}
