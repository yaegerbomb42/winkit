// Routing Brain — self-improving model selection.
// Contextual Thompson sampling over (task-kind x model) posteriors with
// cost-aware utility, quota shadow prices, CUSUM drift + version
// estimators, cheapest-under-LCB selection, feasible-only exploration,
// measured conditional cascade s/f/q, and a DecisionRecord on every route.
import { mulberry32 } from "../learning.mjs";
import { cascadeEconomics } from "./strategy-core.mjs";

export const ROUTING_BRAIN_VERSION = 1;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const LCB_Z = 1.64;
const dayKeyOf = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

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
  lcb(z = LCB_Z) { return clamp01(this.mean() - z * Math.sqrt(this.variance())); }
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

export const betaLcb = (alpha, beta, z = LCB_Z) => new Posterior(alpha, beta).lcb(z);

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

/** Tracks declared model version; a silent swap is treated as drift. */
export class VersionEstimator {
  constructor() { this.version = null; this.changes = 0; this.n = 0; }
  observe(version) {
    this.n++;
    if (version == null || version === "") return { changed: false, version: this.version };
    if (this.version != null && String(version) !== String(this.version)) {
      this.changes++;
      const prev = this.version;
      this.version = String(version);
      return { changed: true, prev, version: this.version };
    }
    this.version = String(version);
    return { changed: false, version: this.version };
  }
}

export class RoutingBrain {
  /**
   * models: [{id, family, unitCost (per 1k tok), contextTokens, quota:{rpm,rpd},
   *           capabilities:{code,reasoning,writing,tool} 0..1, free:boolean,
   *           version}]
   */
  constructor({ models = [], seed = 42, exploration = 1, minSuccessProb = 0 } = {}) {
    this.models = new Map(models.map((m) => [m.id, { ...m }]));
    this.rand = mulberry32(seed);
    this.exploration = exploration;
    this.minSuccessProb = minSuccessProb;
    this.posteriors = new Map(); // `${kind}|${modelId}` -> Posterior
    this.latency = new Map();    // modelId -> {ema, n}
    this.drift = new Map();
    this.versions = new Map();
    this.quotaUsed = new Map();  // modelId -> {minute, day, windowStart}
    this.journal = [];
    this.records = [];
    this.decisions = 0;
    this.cascade = {
      cheapOk: 0, cheapFail: 0,
      rejectGivenOk: 0, rejectGivenFail: 0,
      recovered: 0, recoverN: 0,
    };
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
  _version(id) {
    if (!this.versions.has(id)) this.versions.set(id, new VersionEstimator());
    return this.versions.get(id);
  }
  quotaShadowPrice(id, now = Date.now()) {
    const m = this.models.get(id); if (!m?.quota?.rpd) return 0;
    const used = this.quotaUsed.get(id);
    const day = used && (used.dayKey == null || used.dayKey === dayKeyOf(now)) ? used.day ?? 0 : 0;
    const frac = day / m.quota.rpd;
    // Shadow price explodes as the daily free quota drains: routing must
    // feel scarcity before the 429, not after.
    return frac >= 1 ? Infinity : Math.pow(frac, 3) * 2;
  }
  feasible(step, now = Date.now()) {
    return [...this.models.values()].filter((m) =>
      (step.tokens ?? 0) <= (m.contextTokens ?? Infinity) &&
      (!step.tools || (m.capabilities?.tool ?? 1) > 0) &&
      this.quotaShadowPrice(m.id, now) !== Infinity);
  }
  lcbOf(kind, id) { return this._post(kind, id).lcb(); }
  /**
   * Cheapest feasible route whose success LCB clears minSuccessProb.
   * Never silently relaxes the floor: returns null when none qualify.
   */
  cheapestUnderLcb(step, { now = Date.now(), minSuccessProb = this.minSuccessProb } = {}) {
    const kind = step.kind ?? "reasoning";
    const floor = clamp01(minSuccessProb);
    const rows = this.feasible(step, now).map((m) => {
      const post = this._post(kind, m.id);
      const shadow = this.quotaShadowPrice(m.id, now);
      const cost = (m.unitCost || 0) + (Number.isFinite(shadow) ? shadow : 1e9);
      return { model: m, lcb: post.lcb(), mean: post.mean(), cost, shadow, n: post.n };
    }).filter((r) => r.lcb >= floor);
    if (!rows.length) return null;
    rows.sort((a, b) => a.cost - b.cost || b.lcb - a.lcb);
    return rows[0];
  }
  cascadeStats() {
    const c = this.cascade;
    const s = c.cheapFail ? c.rejectGivenFail / c.cheapFail : null;
    const f = c.cheapOk ? c.rejectGivenOk / c.cheapOk : null;
    const q = c.recoverN ? c.recovered / c.recoverN : null;
    return { s, f, q, n: c.cheapOk + c.cheapFail, ...c };
  }
  /** Record one cascade trial. s/f/q are measured, never assumed. */
  recordCascade({ cheapSuccess, verifierRejected, strongSuccess = null } = {}) {
    const c = this.cascade;
    if (cheapSuccess) {
      c.cheapOk++;
      if (verifierRejected) c.rejectGivenOk++;
    } else {
      c.cheapFail++;
      if (verifierRejected) c.rejectGivenFail++;
      if (verifierRejected && strongSuccess != null) {
        c.recoverN++;
        if (strongSuccess) c.recovered++;
      }
    }
    return this.cascadeStats();
  }
  measuredCascadeEconomics({ cheapProb, cheapCostUsd, verifyCostUsd = 0, strongCostUsd } = {}) {
    const st = this.cascadeStats();
    return {
      measured: st,
      economics: cascadeEconomics({
        cheapProb, cheapCostUsd, verifyCostUsd, strongCostUsd,
        sensitivity: st.s ?? 1, falseReject: st.f ?? 0,
        conditionalRecovery: st.q ?? 0,
      }),
    };
  }
  _record(entry) {
    this.journal.push(entry); if (this.journal.length > 5000) this.journal.shift();
    this.records.push(entry); if (this.records.length > 5000) this.records.shift();
    return entry;
  }
  /**
   * Choose a model for a step. Default exploit policy is cheapest-under-LCB.
   * Pass policy:"thompson" for the legacy sampler. Exploration samples only
   * inside the feasible set. Every route writes a DecisionRecord.
   */
  choose(step, { now = Date.now(), deadlineMs = Infinity, costWeight = 0.25,
    minSuccessProb = this.minSuccessProb, policy = "lcb" } = {}) {
    const kind = step.kind ?? "reasoning";
    const cands = this.feasible(step, now);
    if (!cands.length) return null;
    const slack = deadlineMs === Infinity ? 1 : clamp01(deadlineMs / (30 * 60_000));
    const explore = this.exploration * (0.15 + 0.85 * slack);
    const useLcb = policy !== "thompson";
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
      const lcb = post.lcb();
      const cost = (m.unitCost || 0) + (Number.isFinite(shadow) ? shadow : 1e9);
      return { model: m, utility, sampled, mean: post.mean(), n: post.n,
        costTerm, shadow, latTerm, lcb, cost };
    });

    let explored = false;
    let chosen;
    let chosenPolicy;
    const exploreP = Math.min(1, Math.max(0, this.exploration)) * 0.1 * slack;
    if (useLcb) {
      const cleared = scored.filter((s) => s.lcb >= clamp01(minSuccessProb))
        .sort((a, b) => a.cost - b.cost || b.lcb - a.lcb);
      if (!cleared.length) {
        this.decisions++;
        const rec = this._record({
          type: "DecisionRecord", t: now, kind, chosen: null, policy: "lcb-infeasible",
          feasible: scored.map((s) => s.model.id), minSuccessProb,
          cascade: this.cascadeStats(), reason: "no feasible route clears LCB floor",
        });
        return { model: null, score: null, entry: rec, record: rec };
      }
      if (this.rand() < exploreP && scored.length > 1) {
        chosen = scored[Math.floor(this.rand() * scored.length)];
        explored = true;
        chosenPolicy = "feasible-explore";
      } else {
        chosen = cleared[0];
        chosenPolicy = "cheapest-lcb";
      }
    } else {
      scored.sort((a, b) => b.utility - a.utility);
      chosen = scored[0];
      chosenPolicy = explore >= 1 ? "thompson" : "thompson-shrunk";
      explored = explore > 0;
    }

    this.decisions++;
    const alternatives = scored.filter((s) => s.model.id !== chosen.model.id)
      .sort((a, b) => (useLcb ? a.cost - b.cost : b.utility - a.utility))
      .slice(0, 4)
      .map((s) => ({ id: s.model.id, utility: +s.utility.toFixed(4),
        lcb: +s.lcb.toFixed(4), cost: s.cost }));
    const entry = {
      type: "DecisionRecord", t: now, kind, chosen: chosen.model.id,
      policy: chosenPolicy, explored,
      utility: +chosen.utility.toFixed(4), sampled: +chosen.sampled.toFixed(4),
      mean: +chosen.mean.toFixed(4), lcb: +chosen.lcb.toFixed(4),
      explore: +explore.toFixed(3), minSuccessProb,
      feasible: scored.map((s) => s.model.id),
      shadow: chosen.shadow, cost: chosen.cost,
      cascade: this.cascadeStats(),
      alternatives,
    };
    this._record(entry);
    return { model: chosen.model, score: chosen, entry, record: entry };
  }
  /** Record a verified outcome. Only verified outcomes teach at full weight. */
  observe({ modelId, kind = "reasoning", success, verified = true, latencyMs = null,
    version = null, now = Date.now() }) {
    const post = this._post(kind, modelId);
    const expected = post.mean();
    post.observe(success, verified ? 1 : 0.25);
    const drifted = this._drift(modelId).observe(expected, success ? 1 : 0);
    const ver = this._version(modelId).observe(version ?? this.models.get(modelId)?.version);
    if (drifted || ver.changed) { // model silently changed: widen posterior, re-explore
      post.alpha = 1 + (post.alpha - 1) * 0.25;
      post.beta = 1 + (post.beta - 1) * 0.25;
    }
    if (latencyMs != null) {
      const cur = this.latency.get(modelId) ?? { ema: latencyMs, n: 0 };
      cur.ema = cur.n === 0 ? latencyMs : 0.8 * cur.ema + 0.2 * latencyMs;
      cur.n++; this.latency.set(modelId, cur);
    }
    const dk = dayKeyOf(now);
    const prev = this.quotaUsed.get(modelId);
    const q = prev && (prev.dayKey == null || prev.dayKey === dk) ? prev : { day: 0, dayKey: dk };
    q.dayKey = dk;
    q.day++; this.quotaUsed.set(modelId, q);
    return { drifted: drifted || ver.changed, versionChanged: ver.changed,
      mean: post.mean(), n: post.n, lcb: post.lcb() };
  }
  decayAll(factor = 0.995) { for (const p of this.posteriors.values()) p.decay(factor); }
  explain(kind = "reasoning") {
    return [...this.models.values()].map((m) => {
      const p = this._post(kind, m.id);
      return { id: m.id, mean: +p.mean().toFixed(3), sd: +Math.sqrt(p.variance()).toFixed(3),
        lcb: +p.lcb().toFixed(3), n: p.n, unitCost: m.unitCost, shadow: this.quotaShadowPrice(m.id),
        driftAlarms: this._drift(m.id).alarms,
        version: this._version(m.id).version, versionChanges: this._version(m.id).changes };
    }).sort((a, b) => b.mean - a.mean);
  }
  snapshot() {
    return { version: ROUTING_BRAIN_VERSION, decisions: this.decisions,
      posteriors: Object.fromEntries([...this.posteriors].map(([k, v]) => [k, v.toJSON()])),
      latency: Object.fromEntries(this.latency),
      quotaUsed: Object.fromEntries(this.quotaUsed),
      journalTail: this.journal.slice(-100),
      cascade: { ...this.cascade },
      versions: Object.fromEntries([...this.versions].map(([k, v]) =>
        [k, { version: v.version, changes: v.changes, n: v.n }])) };
  }
  restore(snap) {
    if (!snap || snap.version !== ROUTING_BRAIN_VERSION) return false;
    this.decisions = snap.decisions ?? 0;
    this.posteriors = new Map(Object.entries(snap.posteriors ?? {})
      .map(([k, v]) => [k, Posterior.from(v)]));
    this.latency = new Map(Object.entries(snap.latency ?? {}));
    this.quotaUsed = new Map(Object.entries(snap.quotaUsed ?? {}));
    this.journal = snap.journalTail ?? [];
    this.records = [...this.journal];
    if (snap.cascade) this.cascade = { ...this.cascade, ...snap.cascade };
    if (snap.versions) {
      this.versions = new Map(Object.entries(snap.versions).map(([k, v]) => {
        const e = new VersionEstimator();
        e.version = v.version ?? null; e.changes = v.changes ?? 0; e.n = v.n ?? 0;
        return [k, e];
      }));
    }
    return true;
  }
}
