// Routing Brain — self-improving model selection.
// Contextual Thompson sampling over (task-kind x model) posteriors with
// cost-aware utility, quota shadow prices, drift detection (CUSUM on
// residuals), cold-start priors from capability metadata, exploration
// budget that shrinks as deadline approaches, and a full decision journal
// so every routing choice is explainable after the fact.
import { mulberry32 } from "../learning.mjs";

export const ROUTING_BRAIN_VERSION = 1;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// Beta sampling via Gamma (Marsaglia-Tsang), seeded for reproducibility.
function gammaSample(shape, rand) {
  if (shape < 1) return gammaSample(shape + 1, rand) * Math.pow(rand() || 1e-9, 1 / shape);
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { // Box-Muller normal
      const u1 = rand() || 1e-9, u2 = rand();
      x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rand();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
export const betaSample = (a, b, rand) => {
  const x = gammaSample(a, rand), y = gammaSample(b, rand);
  return x + y === 0 ? 0.5 : x / (x + y);
};

export class Posterior {
  constructor(alpha = 2, beta = 2) { this.alpha = alpha; this.beta = beta; this.n = 0; }
  mean() { return this.alpha / (this.alpha + this.beta); }
  variance() { const a = this.alpha, b = this.beta, s = a + b;
    return (a * b) / (s * s * (s + 1)); }
  observe(success, weight = 1) {
    if (success) this.alpha += weight; else this.beta += weight;
    this.n += weight; return this;
  }
  decay(factor = 0.995) { // forget slowly so drift can be re-learned
    this.alpha = 1 + (this.alpha - 1) * factor;
    this.beta = 1 + (this.beta - 1) * factor; return this;
  }
  toJSON() { return { alpha: this.alpha, beta: this.beta, n: this.n }; }
  static from(o) { const p = new Posterior(o?.alpha ?? 2, o?.beta ?? 2); p.n = o?.n ?? 0; return p; }
}

// CUSUM drift detector on success residuals for one arm.
export class DriftDetector {
  constructor({ k = 0.08, h = 1.2 } = {}) { this.k = k; this.h = h; this.sPos = 0; this.sNeg = 0; this.alarms = 0; }
  observe(expected, actual) {
    const r = actual - expected;
    this.sPos = Math.max(0, this.sPos + r - this.k);
    this.sNeg = Math.min(0, this.sNeg + r + this.k);
    if (this.sPos > this.h || this.sNeg < -this.h) {
      this.alarms++; this.sPos = 0; this.sNeg = 0; return true;
    }
    return false;
  }
}

export class RoutingBrain {
  /**
   * models: [{id, family, unitCost (per 1k tok), contextTokens, quota:{rpm,rpd},
   *           capabilities:{code,reasoning,writing,tool} 0..1, free:boolean}]
   */
  constructor({ models = [], seed = 42, exploration = 1 } = {}) {
    this.models = new Map(models.map((m) => [m.id, { ...m }]));
    this.rand = mulberry32(seed);
    this.exploration = exploration;
    this.posteriors = new Map(); // `${kind}|${modelId}` -> Posterior
    this.latency = new Map();    // modelId -> {ema, n}
    this.drift = new Map();
    this.quotaUsed = new Map();  // modelId -> {minute, day, windowStart}
    this.journal = [];
    this.decisions = 0;
  }
  _post(kind, id) {
    const key = `${kind}|${id}`;
    if (!this.posteriors.has(key)) {
      const cap = this.models.get(id)?.capabilities?.[kind] ?? 0.6;
      // Prior strength 6 pseudo-observations centered on capability.
      this.posteriors.set(key, new Posterior(1 + cap * 6, 1 + (1 - cap) * 6));
    }
    return this.posteriors.get(key);
  }
  _drift(id) {
    if (!this.drift.has(id)) this.drift.set(id, new DriftDetector());
    return this.drift.get(id);
  }
  quotaShadowPrice(id, now = Date.now()) {
    const m = this.models.get(id); if (!m?.quota?.rpd) return 0;
    const used = this.quotaUsed.get(id)?.day ?? 0;
    const frac = used / m.quota.rpd;
    // Shadow price explodes as the daily free quota drains: routing must
    // feel scarcity before the 429, not after.
    return frac >= 1 ? Infinity : Math.pow(frac, 3) * 2;
  }
  feasible(step, now = Date.now()) {
    return [...this.models.values()].filter((m) =>
      (step.tokens ?? 0) <= (m.contextTokens ?? Infinity) &&
      (!step.tools || m.capabilities?.tool > 0) &&
      this.quotaShadowPrice(m.id, now) !== Infinity);
  }
  /**
   * Choose a model for a step. Utility = sampled quality
   *   - costWeight * normalized cost - shadow price - latency penalty.
   * Exploration scales down as deadline slack vanishes (tauSlack).
   */
  choose(step, { now = Date.now(), deadlineMs = Infinity, costWeight = 0.25 } = {}) {
    const kind = step.kind ?? "reasoning";
    const cands = this.feasible(step, now);
    if (!cands.length) return null;
    const slack = deadlineMs === Infinity ? 1 : clamp01(deadlineMs / (30 * 60_000));
    const explore = this.exploration * (0.15 + 0.85 * slack);
    const maxCost = Math.max(...cands.map((m) => m.unitCost || 0), 1e-9);
    const scored = cands.map((m) => {
      const post = this._post(kind, m.id);
      const sampled = explore >= 1 ? betaSample(post.alpha, post.beta, this.rand)
        : post.mean() + explore * (betaSample(post.alpha, post.beta, this.rand) - post.mean());
      const costTerm = costWeight * ((m.unitCost || 0) / maxCost);
      const shadow = this.quotaShadowPrice(m.id, now);
      const lat = this.latency.get(m.id);
      const latTerm = lat ? Math.min(0.2, lat.ema / 120_000) : 0.02;
      const utility = sampled - costTerm - shadow - latTerm;
      return { model: m, utility, sampled, mean: post.mean(), n: post.n,
        costTerm, shadow, latTerm };
    }).sort((a, b) => b.utility - a.utility);
    const best = scored[0];
    this.decisions++;
    const entry = { t: now, kind, chosen: best.model.id,
      utility: +best.utility.toFixed(4), sampled: +best.sampled.toFixed(4),
      mean: +best.mean.toFixed(4), explore: +explore.toFixed(3),
      alternatives: scored.slice(1, 4).map((s) => ({ id: s.model.id, utility: +s.utility.toFixed(4) })) };
    this.journal.push(entry); if (this.journal.length > 5000) this.journal.shift();
    return { model: best.model, score: best, entry };
  }
  /** Record a verified outcome. Only verified outcomes teach at full weight. */
  observe({ modelId, kind = "reasoning", success, verified = true, latencyMs = null, now = Date.now() }) {
    const post = this._post(kind, modelId);
    const expected = post.mean();
    post.observe(success, verified ? 1 : 0.25);
    const drifted = this._drift(modelId).observe(expected, success ? 1 : 0);
    if (drifted) { // model silently changed: widen posterior, re-explore
      post.alpha = 1 + (post.alpha - 1) * 0.25;
      post.beta = 1 + (post.beta - 1) * 0.25;
    }
    if (latencyMs != null) {
      const cur = this.latency.get(modelId) ?? { ema: latencyMs, n: 0 };
      cur.ema = cur.n === 0 ? latencyMs : 0.8 * cur.ema + 0.2 * latencyMs;
      cur.n++; this.latency.set(modelId, cur);
    }
    const q = this.quotaUsed.get(modelId) ?? { day: 0 };
    q.day++; this.quotaUsed.set(modelId, q);
    return { drifted, mean: post.mean(), n: post.n };
  }
  decayAll(factor = 0.995) { for (const p of this.posteriors.values()) p.decay(factor); }
  explain(kind = "reasoning") {
    return [...this.models.values()].map((m) => {
      const p = this._post(kind, m.id);
      return { id: m.id, mean: +p.mean().toFixed(3), sd: +Math.sqrt(p.variance()).toFixed(3),
        n: p.n, unitCost: m.unitCost, shadow: this.quotaShadowPrice(m.id),
        driftAlarms: this._drift(m.id).alarms };
    }).sort((a, b) => b.mean - a.mean);
  }
  snapshot() {
    return { version: ROUTING_BRAIN_VERSION, decisions: this.decisions,
      posteriors: Object.fromEntries([...this.posteriors].map(([k, v]) => [k, v.toJSON()])),
      latency: Object.fromEntries(this.latency),
      quotaUsed: Object.fromEntries(this.quotaUsed),
      journalTail: this.journal.slice(-100) };
  }
  restore(snap) {
    if (!snap || snap.version !== ROUTING_BRAIN_VERSION) return false;
    this.decisions = snap.decisions ?? 0;
    this.posteriors = new Map(Object.entries(snap.posteriors ?? {})
      .map(([k, v]) => [k, Posterior.from(v)]));
    this.latency = new Map(Object.entries(snap.latency ?? {}));
    this.quotaUsed = new Map(Object.entries(snap.quotaUsed ?? {}));
    this.journal = snap.journalTail ?? [];
    return true;
  }
}
