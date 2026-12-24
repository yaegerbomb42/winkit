// Pillar 3 — model routing (2026-12-19).
// Union of: Gemini research, two adversarial text reviews, and the
// coding-LLM routing zip (audited; its tests passed 15/15, better logic
// ported, fixture fleet/dashboard rejected). Existing measured routing
// (shared/route-outcomes.mjs), ProviderHealth quotas/circuits and the
// free-provider catalog remain the live substrate; this module adds the
// per-step decision layer on top and does not duplicate them.
//
// Design rules from the reviews (the flaws are the spec):
//  - Exploration is budget-constrained: an unconstrained bandit burns a
//    50-RPD free key on learning. UCB bonus is capped, downscaled when
//    quota margin <15%, and dedicated probes obey per-RPD caps.
//  - Weak verifiers are reward-hacking surface: capability evidence is
//    weighted by source (deterministic/expert 1.0, calibrated reviewer
//    0.2, uncalibrated/self 0.0); transport success is never quality.
//  - Reviewer errors correlate (rho->1 on shared blind spots): pairing
//    blocks rho>0.15, weights by measured catch rate, family is only a
//    prior for independence, deterministic checks stay final gate.
//  - Quota clocks are estimates: hard feasibility uses reserves
//    (tau_slack), Retry-After is the authoritative anchor, observed
//    remaining only reconciles downward (shared-key contention).
//  - Misspecification regret floor is real: per-(model,task) Beta
//    posteriors with weak priors, no linear-surface claims.
//  - CUSUM detection delay h/delta can exceed a tight RPD budget:
//    staged watch/suspect penalties act before full alarm.
//  - Defer is a legitimate action when nothing is feasible.
// Proof/regret claims in the research are design rationale only; no
// guarantees are published to users. Keys are never accepted, stored,
// or journaled by this module.

export const PILLAR3_CONSTANTS = Object.freeze({
  lyapunovV: 0.15,          // drift-plus-penalty trade-off, scaled sqrt(t/Treset)
  alphaUcb: 0.40,           // exploration width; x0.1 when budget margin <15%
  ucbDownscaleMargin: 0.15,
  maxExplorationBonus: 0.12,
  tauSlack: 0.08,           // quota reserve fraction (0.20 if clock jitter >120s)
  tauSlackJitter: 0.20,
  clockJitterThresholdMs: 120_000,
  tauGate: 0.82,            // verifier acceptance threshold
  conformalEps: 0.03,       // target P(error | accepted)
  rhoComp: 0.45,            // context compaction target reduction
  verifierAlpha: 0.05,      // reject-correct rate prior
  verifierBeta: 0.02,       // accept-incorrect rate prior
  verifierBetaEscalate: 0.04,
  gruntTimeoutMs: 2500,
  hCusum: 4.5,              // alarm threshold, log-likelihood units
  cusumWatch: 2.5,
  kAllow: 0.04,             // CUSUM allowance (delta/2, delta=0.15)
  cusumDelta: 0.15,
  rhoMax: 0.15,             // reviewer pairing correlation block
  probeBatch: 12,
  probeTokenShare: 0.02,    // probes <=2% of trajectory tokens
  cooldownMs: 1800_000,     // capability isolation, doubling on repeat
  switchHysteresis: 0.025,  // min score advantage to switch incumbent
  priorMeanUnknown: 0.65,
  priorStrengthUnknown: 4,  // equivalent observations (weak prior)
  priorStrengthCalibrated: 8,
  priorStrengthMax: 12,
  evidenceHalfLifeMs: 14 * 86_400_000,
  driftCarryover: 0.20,     // evidence retained after confirmed drift
  raceMaxParallel: 2,
  raceMinRpmFraction: 0.5,
  raceMaxPrice: 0.02,
  latencyPenaltyPerMs: 0.000025,
});

export const ROUTING_TASKS = Object.freeze([
  "plan", "code", "review", "summarize", "verify", "browse", "write",
]);

// Evidence weights: only independently verified outcomes teach the router.
export const EVIDENCE_WEIGHTS = Object.freeze({
  deterministic: 1.0, expert: 1.0, human: 1.0, structured: 0.8,
  calibratedReviewer: 0.2, uncalibratedReviewer: 0.0, selfEval: 0.0,
  transport: 0.0, noComplaint: 0.0,
});

const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const logistic = (x) => 1 / (1 + Math.exp(-x));

/* ---------------- Dual pacer: Lyapunov prices + hard feasibility ------- */

export const QUOTA_DIMENSIONS = Object.freeze(["RPM", "RPD", "TPM", "TPD"]);
const periodMs = (k) => (k.endsWith("M") ? 60_000 : 86_400_000);

/**
 * One pacer per shared quota pool (not per model/key). quote() is pure
 * apart from window rollover; reserve() atomically checks + commits.
 * Prices: mu_k = w*deficit_k - nu*expiring_k*(q_k/B_k); deficit grows
 * when consumption runs ahead of the paced target q/n over the steps
 * remaining before reset, so scarce quota is reserved for later
 * high-value steps and expiring quota gets a negative price (spend it
 * or lose it) only in the last quarter of the window.
 */
export class DualPacer {
  #windows; #blockedUntil = 0; #w; #nu; #tauSlack;
  constructor(limits, start = Date.now(), opts = {}) {
    this.#w = opts.w ?? 0.24;
    this.#nu = opts.nu ?? 0.035;
    this.#tauSlack = opts.clockJitterMs > PILLAR3_CONSTANTS.clockJitterThresholdMs
      ? PILLAR3_CONSTANTS.tauSlackJitter
      : (opts.tauSlack ?? PILLAR3_CONSTANTS.tauSlack);
    this.#windows = QUOTA_DIMENSIONS.map((k) => {
      const B = limits?.[k];
      if (!(B > 0 && Number.isFinite(B))) throw new Error(`DualPacer: invalid ${k} limit`);
      return { k, B, q: B, reset: start + periodMs(k), deficit: 0 };
    });
  }
  #tick(now) {
    for (const a of this.#windows) {
      if (now >= a.reset) {
        a.reset += (1 + Math.floor((now - a.reset) / periodMs(a.k))) * periodMs(a.k);
        a.q = a.B; a.deficit = 0;
      }
    }
  }
  /**
   * Reconcile with provider truth. Remaining only moves down inside a
   * window (shared-key contention / external drain); Retry-After blocks
   * dispatch and reanchors the exhausted dimension's reset clock.
   */
  observe(now, remaining = {}, retryAfter, exhausted) {
    this.#tick(now);
    let until = NaN;
    if (retryAfter !== undefined && retryAfter !== null && retryAfter !== "") {
      until = /^\d+(\.\d+)?$/.test(String(retryAfter))
        ? now + Number(retryAfter) * 1000
        : Date.parse(retryAfter);
    }
    if (Number.isFinite(until)) this.#blockedUntil = Math.max(this.#blockedUntil, until);
    for (const a of this.#windows) {
      const q = remaining[a.k];
      if (q !== undefined && Number.isFinite(q)) {
        const lost = Math.max(0, a.q - Math.max(0, q));
        a.q -= lost;
        a.deficit += lost / a.B;
      }
      if (Number.isFinite(until) && (exhausted === a.k || (!exhausted && a.q === 0)))
        a.reset = Math.max(a.reset, this.#blockedUntil);
    }
  }
  quote(tokens, horizon, commit = false) {
    const { now, steps, end } = horizon;
    this.#tick(now);
    let feasible = now >= this.#blockedUntil && Number.isFinite(tokens) && tokens >= 0
      && steps > 0 && end > now;
    let cost = 0, rpmFraction = 1, minMargin = 1;
    const prices = {}, remaining = {};
    // Lyapunov V grows toward reset: feasibility over quality late-window.
    const vScale = Math.sqrt(clamp01(1 - Math.max(0, end - now) / Math.max(1, end)));
    for (const a of this.#windows) {
      const demand = a.k.startsWith("T") ? tokens : 1;
      remaining[a.k] = a.q;
      if (a.k === "RPM") rpmFraction = a.q / a.B;
      minMargin = Math.min(minMargin, a.q / a.B);
      // Hard feasibility keeps the tau_slack reserve unspendable by
      // ordinary routing; the last request of a 1-RPD pool stays usable.
      const reserve = a.B > 1 ? Math.floor(a.B * this.#tauSlack) : 0;
      if (a.q - reserve < demand) feasible = false;
      const left = Math.max(0, a.reset - now);
      const n = Math.max(1, Math.ceil(steps * Math.min(1, left / Math.max(1, end - now))));
      const target = a.q / n;
      const expiring = Math.max(0, 1 - (4 * left) / periodMs(a.k));
      prices[a.k] = this.#w * a.deficit - this.#nu * expiring * (a.q / a.B);
      cost += prices[a.k] * Math.min(4, demand / Math.max(1, target));
    }
    cost *= 0.5 + vScale; // V=0.15 baseline folded into w; shape only
    if (commit && feasible) {
      for (const a of this.#windows) {
        const demand = a.k.startsWith("T") ? tokens : 1;
        const left = Math.max(0, a.reset - now);
        const n = Math.max(1, Math.ceil(steps * Math.min(1, left / Math.max(1, end - now))));
        a.deficit = Math.max(0, a.deficit + (demand - a.q / n) / a.B);
        a.q -= demand;
      }
    }
    return { feasible, cost, prices, remaining, rpmFraction, minMargin,
      blockedUntil: this.#blockedUntil };
  }
  reserve(tokens, horizon) { return this.quote(tokens, horizon, true).feasible; }
  remaining() {
    const out = {};
    for (const a of this.#windows) out[a.k] = a.q;
    return out;
  }
}

/* ------------- Capability: Beta posterior + CUSUM drift filter --------- */

/**
 * Per-(model,task) capability. Beta-Bernoulli posterior with weak
 * public prior; Bernoulli log-likelihood CUSUM against a frozen
 * baseline detects silent weight swaps. Staged response: watch
 * (>=2.5, -0.03 utility) -> suspect/alarm (>=4.5, -0.10, confirmation
 * required) -> confirmed drift keeps only 20% of evidence. A single
 * flaky verifier never resets: alarm needs a confirming failure.
 */
export class Capability {
  #a; #b; #a0; #b0; #cusum = 0; #pendingConfirm = false;
  #baseline; #lastAt; #labels = 0; state = "stable";
  constructor(priorMean = PILLAR3_CONSTANTS.priorMeanUnknown,
              priorStrength = PILLAR3_CONSTANTS.priorStrengthUnknown,
              now = Date.now()) {
    const p = Math.min(0.90, Math.max(0.40, priorMean));
    const nu = Math.min(PILLAR3_CONSTANTS.priorStrengthMax, Math.max(1, priorStrength));
    this.#a0 = this.#a = nu * p;
    this.#b0 = this.#b = nu * (1 - p);
    this.#baseline = p;
    this.#lastAt = now;
  }
  get mean() { return this.#a / (this.#a + this.#b); }
  get variance() {
    const s = this.#a + this.#b;
    return (this.#a * this.#b) / (s * s * (s + 1));
  }
  get labels() { return this.#labels; }
  get cusum() { return this.#cusum; }
  /** Utility penalty from drift state, applied before full alarm. */
  get penalty() {
    return this.state === "suspect" ? 0.10 : this.state === "watch" ? 0.03 : 0;
  }
  /** UCB quality index; bonus capped and quota-margin aware. */
  ucb(margin = 1) {
    const scale = margin < PILLAR3_CONSTANTS.ucbDownscaleMargin ? 0.1 : 1;
    const bonus = Math.min(PILLAR3_CONSTANTS.maxExplorationBonus,
      PILLAR3_CONSTANTS.alphaUcb * scale * Math.sqrt(this.variance));
    return Math.min(1, this.mean + bonus) - this.penalty;
  }
  /** Thompson sample (simulation/offline comparison; not mixed with UCB). */
  sample(random = Math.random) {
    // Beta via gamma ratio (Marsaglia-Tsang), adequate for a,b >= ~1.
    const gamma = (shape) => {
      if (shape < 1) return gamma(shape + 1) * Math.pow(Math.max(1e-12, random()), 1 / shape);
      const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
      for (;;) {
        let x, v;
        do { x = Math.sqrt(-2 * Math.log(Math.max(1e-12, random()))) * Math.cos(2 * Math.PI * random()); v = 1 + c * x; } while (v <= 0);
        v = v * v * v;
        const u = random();
        if (u < 1 - 0.0331 * x * x * x * x) return d * v;
        if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
      }
    };
    const x = gamma(this.#a), y = gamma(this.#b);
    return x / (x + y) - this.penalty;
  }
  /**
   * Record a verified outcome. weight from EVIDENCE_WEIGHTS; weight 0
   * (transport/self/uncalibrated) is a no-op by design.
   * Returns "ignored" | "updated" | "watch" | "confirm" | "reset".
   */
  observe(success, { weight = 1, now = Date.now() } = {}) {
    if (!(weight > 0)) return "ignored";
    // Evidence decay toward prior (14-day half-life).
    const decay = Math.pow(0.5, Math.max(0, now - this.#lastAt) / PILLAR3_CONSTANTS.evidenceHalfLifeMs);
    this.#a = this.#a0 + decay * (this.#a - this.#a0);
    this.#b = this.#b0 + decay * (this.#b - this.#b0);
    this.#lastAt = now;
    this.#labels += weight;

    if (this.#pendingConfirm) {
      this.#pendingConfirm = false;
      if (success) { // flake: alarm was verifier noise, stand down
        this.#cusum = 0; this.state = "stable";
        this.#apply(success, weight);
        return "updated";
      }
      // Confirmed degradation: keep 20% of local evidence, re-baseline.
      const keep = PILLAR3_CONSTANTS.driftCarryover;
      this.#a = this.#a0 + keep * (this.#a - this.#a0);
      this.#b = this.#b0 + keep * (this.#b - this.#b0);
      this.#cusum = 0; this.state = "stable";
      this.#baseline = Math.min(0.98, Math.max(0.10, this.mean));
      this.#apply(success, weight);
      return "reset";
    }

    // Bernoulli LLR CUSUM: H1 = baseline - delta.
    const p0 = Math.min(0.98, Math.max(0.10, this.#baseline));
    const p1 = Math.max(0.01, p0 - PILLAR3_CONSTANTS.cusumDelta);
    const llr = success ? Math.log(p1 / p0) : Math.log((1 - p1) / (1 - p0));
    this.#cusum = Math.max(0, this.#cusum + weight * llr);
    this.#apply(success, weight);
    if (this.#cusum >= PILLAR3_CONSTANTS.hCusum && this.#labels >= 5) {
      this.#pendingConfirm = true;
      this.state = "suspect";
      return "confirm";
    }
    if (this.#cusum >= PILLAR3_CONSTANTS.cusumWatch) { this.state = "watch"; return "watch"; }
    this.state = "stable";
    return "updated";
  }
  #apply(success, weight) {
    if (success) this.#a += weight; else this.#b += weight;
    // Cap retained effective evidence.
    const excess = (this.#a + this.#b) - (this.#a0 + this.#b0) - 200;
    if (excess > 0) {
      const scale = 200 / (this.#a + this.#b - this.#a0 - this.#b0);
      this.#a = this.#a0 + (this.#a - this.#a0) * scale;
      this.#b = this.#b0 + (this.#b - this.#b0) * scale;
    }
  }
  /** Serializable snapshot for learning-loop persistence. */
  snapshot() {
    return { a: this.#a, b: this.#b, a0: this.#a0, b0: this.#b0,
      cusum: this.#cusum, baseline: this.#baseline, labels: this.#labels,
      lastAt: this.#lastAt, state: this.state };
  }
  /** Restore snapshot; invalid shapes are ignored (priors stand). */
  restore(snap) {
    if (!snap || ![snap.a, snap.b, snap.a0, snap.b0].every(
      (v) => Number.isFinite(v) && v > 0)) return false;
    this.#a = snap.a; this.#b = snap.b; this.#a0 = snap.a0; this.#b0 = snap.b0;
    this.#cusum = Number.isFinite(snap.cusum) ? Math.max(0, snap.cusum) : 0;
    this.#baseline = Number.isFinite(snap.baseline)
      ? Math.min(0.98, Math.max(0.10, snap.baseline)) : this.#baseline;
    this.#labels = Number.isFinite(snap.labels) ? Math.max(0, snap.labels) : 0;
    this.#lastAt = Number.isFinite(snap.lastAt) ? snap.lastAt : Date.now();
    this.state = ["stable", "watch", "suspect"].includes(snap.state) ? snap.state : "stable";
    this.#pendingConfirm = this.state === "suspect";
    return true;
  }
  /** Freeze current mean as CUSUM baseline (call when stable/mature). */
  rebaseline() {
    if (this.#labels >= 30) this.#baseline = Math.min(0.98, Math.max(0.10, this.mean));
    return this.#baseline;
  }
}

/** Dedicated-probe budget: per-RPD caps + <=2% trajectory tokens + VoI. */
export class ProbeBudget {
  #spentTokens = 0; #spentProbes = 0;
  constructor({ trajectoryTokens = Infinity, rpd = Infinity } = {}) {
    this.trajectoryTokens = trajectoryTokens;
    this.rpd = rpd;
  }
  get probeCap() {
    if (this.rpd < 20) return 0;
    if (this.rpd < 40) return 1;
    return Math.min(5, Math.floor(0.05 * this.rpd));
  }
  take(tokens, expectedGain, shadowCost = 0, { remainingFraction = 1 } = {}) {
    if (remainingFraction < 0.20) return false; // elective exploration off
    if (!(expectedGain > Math.max(0.02, shadowCost))) return false;
    if (this.#spentProbes >= this.probeCap) return false;
    if (!(tokens > 0) || this.#spentTokens + tokens >
        PILLAR3_CONSTANTS.probeTokenShare * this.trajectoryTokens) return false;
    this.#spentTokens += tokens;
    this.#spentProbes += 1;
    return true;
  }
}

/* ---------------- Circuit breaker + fallback portability --------------- */

export class Breaker {
  #failures = 0; #reopen = 0; #probing = false; #authLocked = false;
  #threshold; #cooldownMs; #random; #cooldownLevel = 0;
  constructor({ threshold = 3, cooldownMs = 30_000, random = Math.random } = {}) {
    this.#threshold = threshold; this.#cooldownMs = cooldownMs; this.#random = random;
  }
  state(now) {
    if (this.#authLocked) return "auth-locked";
    return !this.#reopen ? "closed" : now < this.#reopen ? "open" : "half-open";
  }
  available(now) {
    const s = this.state(now);
    return s === "closed" || (s === "half-open" && !this.#probing);
  }
  acquire(now) {
    if (!this.available(now)) return false;
    this.#probing = this.state(now) === "half-open";
    return true;
  }
  /** status: HTTP status or 0 for transport. 401/402 lock until user acts. */
  finish(now, status) {
    if (this.state(now) === "open") return;
    const probe = this.#probing;
    this.#probing = false;
    if (status === 401 || status === 402 || status === 403) { this.#authLocked = true; return; }
    if (status >= 200 && status < 300) {
      this.#failures = 0; this.#reopen = 0; this.#cooldownLevel = 0;
      return;
    }
    if (status === 499) return; // caller cancelled: not provider evidence
    if (probe || ++this.#failures >= this.#threshold) {
      const base = Math.min(PILLAR3_CONSTANTS.cooldownMs,
        this.#cooldownMs * 2 ** this.#cooldownLevel);
      this.#cooldownLevel += 1;
      this.#reopen = now + Math.ceil(base * (0.8 + 0.4 * this.#random()));
    }
  }
  /** User fixed the key/credits: clear auth lock. */
  unlock() { this.#authLocked = false; this.#failures = 0; this.#reopen = 0; }
}

export function fallbackChain(models, step, failed) {
  return models
    .filter((m) => m !== failed && m.context >= step.tokens
      && (!step.tools || m.tools) && m.breaker.available(step.now)
      && m.pacer.quote(step.tokens, step).feasible)
    .map((model) => ({
      model,
      portability: Number(model.tools === failed.tools)
        + Math.min(1, model.context / Math.max(1, failed.context))
        + Number(model.provider !== failed.provider)
        + Number(model.family !== failed.family) * 0.5
        - model.latencyMs / 10000,
    }))
    .sort((a, b) => b.portability - a.portability);
}

/**
 * Context compaction with preservation contract: goal, constraints,
 * corrections, numeric facts and verified conclusions are mandatory
 * and never summarized away; history drops first, then noncritical
 * facts. Throws rather than silently corrupting mandatory state.
 */
export function compactState(state, capacityTokens, count = (s) => Math.ceil(s.length / 4)) {
  const next = {
    goal: state.goal,
    constraints: [...(state.constraints ?? [])],
    corrections: [...(state.corrections ?? [])],
    verified: [...(state.verified ?? [])],
    facts: [...(state.facts ?? [])],
    history: [...(state.history ?? [])],
  };
  const size = () => count(JSON.stringify(next));
  while (size() > capacityTokens) {
    if (next.history.length) next.history.shift();
    else if (next.facts.length) next.facts.shift();
    else throw new Error("compactState: mandatory state exceeds context; defer or use larger-context model");
  }
  return next;
}

export function normalizeTool(input) {
  const params = input.parameters ?? input.input_schema ?? {};
  return {
    type: "function",
    function: {
      name: input.name,
      description: input.description ?? "",
      parameters: { properties: {}, ...params, type: "object" },
    },
  };
}

/** Repair once: strip fences + trailing commas outside strings. Caller must schema-validate. */
export function repairJSON(text) {
  const clean = String(text).trim()
    .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(clean); } catch {
    return JSON.parse(clean.replace(/"(?:[^"\\]|\\.)*"|,\s*(?=[}\]])/g,
      (m) => (m.startsWith(",") ? "" : m)));
  }
}

/* ---------------- Reviewer pairing (correlation-aware) ----------------- */

export function selectReviewer(author, candidates) {
  return candidates
    .filter((c) => c.model.family !== author.family
      && (c.correlation ?? 0) <= PILLAR3_CONSTANTS.rhoMax)
    .map((c) => {
      const catchRate = (c.trueNegatives + 1) / (c.trueNegatives + c.falsePositives + 2);
      return { model: c.model, catchRate, weight: catchRate * (1 - (c.correlation ?? 0)) };
    })
    .sort((a, b) => b.weight - a.weight)[0] ?? null;
}

/** Compact review packet: goal + changed lines + recent checks, not history. */
export function diffPacket(goal, diff, checks = [], max = 4000) {
  return {
    goal: String(goal).slice(0, 512),
    changes: String(diff).split("\n").filter((l) => /^(@@|[-+])/.test(l)).join("\n").slice(0, max),
    checks: checks.slice(-6).map((c) => String(c).slice(0, 120)),
  };
}

/* ---------------- Cascade / race planning ------------------------------ */

/** alpha = reject correct, beta = accept incorrect. */
export function verifierStats(p, alpha = PILLAR3_CONSTANTS.verifierAlpha,
                              beta = PILLAR3_CONSTANTS.verifierBeta) {
  const good = p * (1 - alpha), bad = (1 - p) * beta;
  return {
    escalation: 1 - good - bad,
    acceptedQuality: good / Math.max(Number.EPSILON, good + bad),
    falseAcceptance: bad,
  };
}

/**
 * Decide direct vs cascade vs race for a step. Cascade only when the
 * verifier is calibrated enough (beta <= escalate threshold) and the
 * accepted-quality estimate clears tau_gate; race only latency-
 * sensitive, distinct family+pool, ample RPM, low shadow prices.
 */
export function planCascade(ranked, { alpha, beta, race = false, latencySensitive = false } = {}) {
  const grunt = ranked.find((x) => x.model.tier === "grunt") ?? ranked[0];
  if (!grunt) return { mode: "defer", reason: "no feasible model" };
  const pro = ranked.find((x) => x !== grunt && x.model.tier === "pro"
    && x.model.family !== grunt.model.family)
    ?? ranked.find((x) => x !== grunt && x.model.tier === "pro");
  const stats = verifierStats(grunt.quality, alpha, beta);
  const betaOk = (beta ?? PILLAR3_CONSTANTS.verifierBeta) <= PILLAR3_CONSTANTS.verifierBetaEscalate;
  if (race && latencySensitive && pro
      && grunt.model.family !== pro.model.family
      && grunt.model.pacer !== pro.model.pacer
      && [grunt, pro].every((x) => x.quote.rpmFraction >= PILLAR3_CONSTANTS.raceMinRpmFraction
        && Object.values(x.quote.prices).every((v) => v <= PILLAR3_CONSTANTS.raceMaxPrice))) {
    return { mode: "race", grunt, pro, stats, reason: "latency-sensitive, distinct family/pool, quota ample" };
  }
  if (pro && betaOk && stats.acceptedQuality >= PILLAR3_CONSTANTS.tauGate
      && grunt.model.tier === "grunt") {
    return { mode: "cascade", grunt, pro, stats, reason: "grunt first, verifier-gated escalation" };
  }
  return { mode: "direct", grunt, pro, stats,
    reason: !pro ? "no pro fallback feasible" : !betaOk ? "verifier beta too high to trust cascade" : "accepted quality below gate" };
}

/* ---------------- Router ------------------------------------------------ */

/**
 * Model shape: { id, provider, family, context, tools, latencyMs,
 * tier: "grunt"|"pro", unitCost, pacer: DualPacer, breaker: Breaker,
 * priorMean?, priorStrength?, aliasOf? }
 * Step shape: { now, end, steps, tokens, task, tools, risk? }
 * risk: "low" | "recoverable" | "structural" (quality floors, no
 * elective exploration on structural).
 */
const QUALITY_FLOORS = { low: 0.60, recoverable: 0.75, structural: 0.85 };

/** Tokens after compaction fallback; Infinity when even compacted state cannot fit. */
export function effectiveTokens(model, step) {
  if (step.tokens <= model.context) return step.tokens;
  const compacted = Math.ceil(step.tokens * (1 - PILLAR3_CONSTANTS.rhoComp));
  return compacted <= model.context ? compacted : Infinity;
}

export class Router {
  #beliefs = new Map(); #incumbent = null; #mode; #random;
  constructor(models, { mode = "UCB", random = Math.random } = {}) {
    this.models = models;
    this.#mode = mode;
    this.#random = random;
    for (const m of models) this.addModel(m);
  }
  addModel(m) {
    if (this.#beliefs.has(m)) return m;
    if (!this.models.includes(m)) this.models.push(m);
    const perTask = {};
    for (const t of ROUTING_TASKS) {
      perTask[t] = new Capability(
        m.priorMean ?? PILLAR3_CONSTANTS.priorMeanUnknown,
        (m.priorStrength ?? PILLAR3_CONSTANTS.priorStrengthUnknown)
          * (m.aliasOf ? 0.5 : 1)); // alias: inflated prior variance
    }
    this.#beliefs.set(m, perTask);
    return m;
  }
  belief(model, task) {
    return this.#beliefs.get(model)?.[task] ?? this.#beliefs.get(model)?.code;
  }
  rank(step) {
    const floor = QUALITY_FLOORS[step.risk ?? "low"] ?? 0.60;
    const ranked = [];
    for (const model of this.models) {
      const tokens = effectiveTokens(model, step);
      if (!Number.isFinite(tokens)) continue;
      if (step.tools && !model.tools) continue;
      if (!model.breaker.available(step.now)) continue;
      const quote = model.pacer.quote(tokens, step);
      if (!quote.feasible) continue;
      const cap = this.belief(model, step.task);
      const quality = cap.mean;
      if (quality < floor && step.risk === "structural") continue;
      const explore = step.risk === "structural" ? quality
        : this.#mode === "TS" ? cap.sample(this.#random)
        : cap.ucb(quote.minMargin);
      // unitCost is quota-normalized resource price (Pillar 2 prices,
      // Pillar 3 chooses): 0.01/unit makes a 5x-cost pro need >0.08
      // quality advantage over a grunt to win a routine step.
      const score = explore - quote.cost - 0.01 * (model.unitCost ?? 0)
        - model.latencyMs * PILLAR3_CONSTANTS.latencyPenaltyPerMs;
      ranked.push({ model, score, quote, quality, tokens,
        compacted: tokens < step.tokens });
    }
    ranked.sort((a, b) => b.score - a.score);
    // Switching hysteresis: incumbent keeps the step unless beaten by
    // more than the threshold or no longer feasible.
    if (this.#incumbent && ranked.length > 1 && ranked[0].model !== this.#incumbent) {
      const inc = ranked.find((x) => x.model === this.#incumbent);
      if (inc && ranked[0].score - inc.score <= PILLAR3_CONSTANTS.switchHysteresis) {
        ranked.splice(ranked.indexOf(inc), 1);
        ranked.unshift(inc);
      }
    }
    return ranked;
  }
  /** Atomically reserve quota + breaker slot. False = do not dispatch. */
  claim(model, step) {
    const tokens = effectiveTokens(model, step);
    return this.models.includes(model)
      && Number.isFinite(tokens)
      && (!step.tools || model.tools)
      && model.breaker.available(step.now)
      && model.pacer.reserve(tokens, step)
      && model.breaker.acquire(step.now);
  }
  /**
   * Decide one step. Returns { action: "dispatch"|"defer", ranked,
   * chosen, reason } — defer when nothing feasible (never force a call
   * that violates quota/context/breaker constraints).
   */
  decide(step) {
    const ranked = this.rank(step);
    if (!ranked.length)
      return { action: "defer", ranked, chosen: null,
        reason: "no feasible model (context/tools/breaker/quota); defer or sleep until reset" };
    const chosen = ranked[0];
    this.#incumbent = chosen.model;
    return { action: "dispatch", ranked, chosen,
      reason: `score ${chosen.score.toFixed(3)} = quality ${chosen.quality.toFixed(3)}`
        + ` - shadow ${chosen.quote.cost.toFixed(3)} - latency; margin ${(chosen.quote.minMargin * 100).toFixed(0)}%` };
  }
  /** Export beliefs keyed "modelId|task" for persistence. */
  exportBeliefs() {
    const out = {};
    for (const [model, perTask] of this.#beliefs)
      for (const [task, cap] of Object.entries(perTask))
        out[`${model.id}|${task}`] = cap.snapshot();
    return out;
  }
  /** Import persisted beliefs for known models; returns count applied. */
  importBeliefs(snapshots = {}) {
    let applied = 0;
    for (const model of this.models) {
      const perTask = this.#beliefs.get(model);
      if (!perTask) continue;
      for (const [task, cap] of Object.entries(perTask))
        if (cap.restore(snapshots[`${model.id}|${task}`])) applied++;
    }
    return applied;
  }
  /** Feed a verified outcome (weight by evidence source). */
  observe(model, task, success, opts = {}) {
    const cap = this.belief(model, task);
    return cap ? cap.observe(success, opts) : "ignored";
  }
}

/* ---------------- Honest ledger ---------------------------------------- */

export const PROVENANCE = Object.freeze(["MEASURED", "FIXTURE_TABLE", "LIVE_SHADOW"]);

/** Counterfactual alternatives; infeasible all-pro is labeled, never "saved". */
export function alternatives(models, feasible) {
  const pro = models.find((m) => m.tier === "pro");
  return {
    allPro: !pro || !feasible.includes(pro) ? "HYPOTHETICAL_UNCONSTRAINED" : pro.id,
    cheapest: feasible.slice().sort((a, b) => a.unitCost - b.unitCost)[0]?.id ?? "NONE",
  };
}

/** Sanitize a journal row: allowlisted fields only, no prompts/keys/errors. */
export function ledgerEntry(r) {
  if (!PROVENANCE.includes(r.provenance)) throw new Error("ledgerEntry: provenance required");
  return {
    step: r.step, time: r.time, task: r.task, provider: r.provider,
    model: r.model, status: r.status, latencyMs: r.latencyMs,
    tokens: r.tokens, provenance: r.provenance,
    allPro: r.allPro, cheapest: r.cheapest, reason: r.reason ?? null,
    ...(r.tokenSource ? { tokenSource: r.tokenSource } : {}),
  };
}

/** Savings only from MEASURED rows with a feasible counterfactual. */
export function summarizeLedger(rows) {
  const measured = rows.filter((r) => r.provenance === "MEASURED");
  return {
    total: rows.length,
    measured: measured.length,
    aborted: rows.filter((r) => r.status === "aborted").length,
    hypotheticalAllPro: rows.filter((r) => r.allPro === "HYPOTHETICAL_UNCONSTRAINED").length,
    measuredTokens: measured.reduce((s, r) => s + (r.tokens || 0), 0),
  };
}

/* ---------------- Pre-live simulation (CI subset) ---------------------- */

function rng(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296;
}

const DAY = 86_400_000;
// Fixture fleet: synthetic, NOT a production registry. Pro quota is
// scarce (free-tier-like) so pacing/cascade decisions actually bind.
function fixtureFleet(random) {
  const mk = (id, provider, family, tier, q, cost, ctx, latencyMs, limits) => ({
    id, provider, family, tier, unitCost: cost, context: ctx, tools: true,
    latencyMs, priorMean: q, priorStrength: 8,
    trueQuality: q,
    pacer: new DualPacer(limits, 0),
    breaker: new Breaker({ threshold: 2, cooldownMs: 300_000, random }),
  });
  return [
    mk("pro-gemini", "gemini", "gemini", "pro", 0.92, 10, 128_000, 440,
      { RPM: 20, RPD: 300, TPM: 250_000, TPD: 5_000_000 }),
    mk("grunt-llama", "groq", "llama", "grunt", 0.88, 2, 32_000, 180,
      { RPM: 10, RPD: 100, TPM: 8_000, TPD: 200_000 }),
    mk("grunt-qwen", "openrouter", "qwen", "grunt", 0.89, 2, 64_000, 620,
      { RPM: 20, RPD: 50, TPM: 100_000, TPD: 2_000_000 }),
    mk("local-ollama", "ollama", "llama", "grunt", 0.84, 0.5, 16_000, 790,
      { RPM: 600, RPD: 100_000, TPM: 10_000_000, TPD: 1_000_000_000 }),
  ];
}

export const SIM_SCENARIOS = Object.freeze([
  "quota-cliff", "silent-swap", "auth-outage-storm", "context-squeeze",
]);

/**
 * Seeded 24h replay, common random numbers across strategies.
 * Strategies: winkit (this router, cascade-verified), all-pro,
 * cheapest, round-robin. Scenarios inject the four chaos faults.
 * Returns per-strategy { successRate, cost, falseAcceptance, rate429,
 * aborted, recoverySteps } — fixture numbers, labeled as such.
 */
export function simulateRouting({ scenario = "quota-cliff", seed = 42, steps = 900, mode = "UCB" } = {}) {
  const strategies = ["winkit", "all-pro", "all-pro-hypothetical", "cheapest", "round-robin"];
  const results = {};
  for (const strategy of strategies) {
    const rand = rng(seed);
    const models = fixtureFleet(rng(seed + 7));
    const router = new Router(models, { mode, random: rng(seed + 1) });
    const pro = models[0];
    let success = 0, cost = 0, falseAccept = 0, rate429 = 0, aborted = 0;
    let cliffDone = false, swapAt = -1, recoveredAt = -1, proShareAfterSwap = [];
    for (let step = 0; step < steps; step++) {
      const now = Math.floor((step / steps) * DAY);
      const task = ROUTING_TASKS[Math.floor(rand() * ROUTING_TASKS.length)];
      const draw = rand();
      const tokens = 400 + Math.floor(rand() * 1200)
        + (scenario === "context-squeeze" && step % 4 === 0 ? 20_000 : 0);
      const s = { now, end: DAY, steps: steps - step, tokens, task, tools: task === "code" };
      if (scenario === "quota-cliff" && !cliffDone && step >= steps * 0.6) {
        pro.pacer.observe(now, { RPD: 0 }, String((DAY - now) / 1000), "RPD");
        cliffDone = true;
      }
      if (scenario === "silent-swap" && swapAt < 0 && step >= steps * 0.4) {
        pro.trueQuality = 0.55; swapAt = step;
      }
      const ranked = router.rank(s);
      const feasible = ranked.map((x) => x.model);
      let chosen = null;
      if (strategy === "winkit") chosen = feasible[0] ?? null;
      else if (strategy.startsWith("all-pro")) chosen = pro;
      else if (strategy === "cheapest")
        chosen = feasible.slice().sort((a, b) => a.unitCost - b.unitCost)[0] ?? null;
      else chosen = models.slice(step % models.length)
        .concat(models.slice(0, step % models.length))
        .find((m) => feasible.includes(m)) ?? null;

      if (strategy === "all-pro-hypothetical" && chosen) {
        // Unconstrained counterfactual: labeled hypothetical, never a
        // savings claim against quota the user does not have.
        cost += chosen.unitCost * (tokens / 1000);
        if (draw < chosen.trueQuality) success += 1;
        continue;
      }
      if (!chosen || !router.claim(chosen, s)) {
        aborted += 1; rate429 += chosen ? 1 : 0;
        continue;
      }
      const storm = scenario === "auth-outage-storm"
        && step >= steps * 0.3 && step < steps * 0.6
        && models.indexOf(chosen) < 2;
      cost += chosen.unitCost * (tokens / 1000);
      if (storm) {
        chosen.breaker.finish(now, 429);
        rate429 += 1; aborted += 1;
        continue;
      }
      chosen.breaker.finish(now, 200);
      let ok = draw < chosen.trueQuality;
      if (strategy === "winkit" && chosen.tier === "grunt") {
        // Verification-gated cascade: detected failure (or alpha false
        // rejection) escalates to pro when feasible; beta leak is the
        // false-acceptance residue.
        const accepted = ok ? rand() >= PILLAR3_CONSTANTS.verifierAlpha
                            : rand() < PILLAR3_CONSTANTS.verifierBeta;
        const proStorm = scenario === "auth-outage-storm"
          && step >= steps * 0.3 && step < steps * 0.6;
        if (!accepted && pro !== chosen && !proStorm && router.claim(pro, s)) {
          cost += pro.unitCost * (tokens / 1000);
          pro.breaker.finish(now, 200);
          ok = rand() < pro.trueQuality;
          router.observe(pro, task, ok, { weight: 1, now });
        } else if (!ok && accepted) falseAccept += 1;
      }
      if (ok) success += 1;
      if (strategy === "winkit")
        router.observe(chosen, task, ok, { weight: 1, now });
      if (swapAt >= 0 && strategy === "winkit") {
        proShareAfterSwap.push(chosen === pro ? 1 : 0);
        if (recoveredAt < 0 && proShareAfterSwap.length >= 60) {
          const recent = proShareAfterSwap.slice(-60);
          if (recent.reduce((a, b) => a + b, 0) / 60 < 0.2) recoveredAt = step - swapAt;
        }
      }
    }
    results[strategy] = {
      successRate: success / steps,
      cost: Math.round(cost * 10) / 10,
      falseAcceptance: falseAccept / steps,
      rate429: rate429 / steps,
      aborted,
      recoverySteps: recoveredAt,
    };
  }
  return { scenario, seed, steps, provenance: "FIXTURE_TABLE", results };
}

/** Acceptance gates vs baselines (CI subset; full protocol in docs). */
export function simulationGates(sim) {
  const w = sim.results.winkit, pro = sim.results["all-pro-hypothetical"];
  return {
    qualityVsAllPro: pro.successRate > 0 ? w.successRate / pro.successRate : 1,
    costVsAllPro: pro.cost > 0 ? w.cost / pro.cost : 0,
    falseAcceptance: w.falseAcceptance,
    rate429: w.rate429,
    pass: (pro.successRate === 0 || w.successRate >= 0.98 * pro.successRate)
      && (pro.cost === 0 || w.cost <= 0.30 * pro.cost)
      && w.falseAcceptance <= 0.008,
  };
}
