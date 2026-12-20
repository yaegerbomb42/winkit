// Learning loop (2026-12-19): verified outcomes -> persistent beliefs.
// Positioning: first 24/7 agent harness; routing/token/stall/governor
// policies are steered by measured outcomes, not static priors alone.
// Rules: only MEASURED verified outcomes teach (transport/self weight 0
// never reaches here); state is per-workspace, versioned, atomic; a
// corrupt/unknown-version file fails closed to priors (quarantined,
// never partially trusted). Shipped defaults change only through the
// offline eval gate below, with the decision recorded in state.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const LEARNING_STATE_VERSION = 1;
export const LEARNING_FILE = "state.json";

/** Shipped defaults. Promotion replaces these only via eval gate. */
export const SHIPPED_DEFAULTS = Object.freeze({
  version: 1,
  alphaUcb: 0.40,          // pillar3 exploration width
  toolGamma: 0.20,         // pillar2 slice retention target
  stallAlpha0: 0.01,       // pillar1 stall false-alarm base
  governorZ: 1.645,        // pillar1 reserve z (95% one-sided)
  unitCostWeight: 0.01,    // pillar3 quota-price weight in score
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v) => typeof v === "number" && Number.isFinite(v);

export function emptyLearningState() {
  return {
    version: LEARNING_STATE_VERSION,
    updatedAt: null,
    capability: {},        // "modelId|task" -> Capability snapshot
    sufficiency: { alpha: 1, beta: 1, calls: 0 },
    stall: { triggers: 0, falseAlarms: 0, confirmed: 0, alpha0: SHIPPED_DEFAULTS.stallAlpha0 },
    governor: { jumpSamplesMs: [], chains: 0 },
    defaults: { ...SHIPPED_DEFAULTS },
    gateHistory: [],       // eval-gate decisions, newest last, capped
    outcomes: 0,
  };
}

function validState(s) {
  return s && typeof s === "object" && s.version === LEARNING_STATE_VERSION
    && s.capability && typeof s.capability === "object"
    && s.sufficiency && finite(s.sufficiency.alpha) && finite(s.sufficiency.beta)
    && s.stall && finite(s.stall.alpha0)
    && s.governor && Array.isArray(s.governor.jumpSamplesMs)
    && s.defaults && finite(s.defaults.version);
}

export class LearningStore {
  /** dir: per-workspace .winkit/learning (created on first save). */
  constructor(dir) {
    this.dir = dir;
    this.file = dir ? path.join(dir, LEARNING_FILE) : null;
    this.state = emptyLearningState();
    this.loaded = "priors"; // priors | disk | corrupt->priors
    if (this.file) this.#load();
  }
  #load() {
    let raw;
    try { raw = fs.readFileSync(this.file, "utf8"); }
    catch { return; } // absent = priors, normal first run
    try {
      const parsed = JSON.parse(raw);
      if (!validState(parsed)) throw new Error("invalid learning state");
      // Merge over empty so new fields default; unknown fields dropped.
      const base = emptyLearningState();
      this.state = { ...base, ...parsed,
        sufficiency: { ...base.sufficiency, ...parsed.sufficiency },
        stall: { ...base.stall, ...parsed.stall },
        governor: { ...base.governor, ...parsed.governor },
        defaults: { ...base.defaults, ...parsed.defaults },
        gateHistory: Array.isArray(parsed.gateHistory) ? parsed.gateHistory.slice(-50) : [] };
      this.loaded = "disk";
    } catch {
      // Fail closed to priors; quarantine the bad file for inspection.
      this.state = emptyLearningState();
      this.loaded = "corrupt->priors";
      try { fs.renameSync(this.file, this.file + ".corrupt-" + Date.now()); } catch {}
    }
  }
  save() {
    if (!this.file) return false;
    this.state.updatedAt = new Date().toISOString();
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + ".tmp-" + crypto.randomBytes(4).toString("hex");
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 1));
    fs.renameSync(tmp, this.file); // atomic on same filesystem
    return true;
  }
  /**
   * Record one verified outcome and persist. Event fields (all
   * optional except provenance): { provenance:"MEASURED", modelId,
   * task, capabilitySnapshot, sufficiency:{refetched}|null,
   * stall:{trigger,falseAlarm,confirmed}|null, chainMs }
   * Non-MEASURED provenance is refused: fixtures never teach.
   */
  recordOutcome(ev = {}) {
    if (ev.provenance !== "MEASURED") return { recorded: false, reason: "provenance" };
    const s = this.state;
    if (ev.modelId && ev.capabilitySnapshot)
      s.capability[`${ev.modelId}|${ev.task || "code"}`] = ev.capabilitySnapshot;
    if (ev.sufficiency) {
      s.sufficiency.calls++;
      if (ev.sufficiency.refetched) s.sufficiency.beta++; else s.sufficiency.alpha++;
    }
    if (ev.stall) {
      if (ev.stall.trigger) s.stall.triggers++;
      if (ev.stall.falseAlarm) s.stall.falseAlarms++;
      if (ev.stall.confirmed) s.stall.confirmed++;
      s.stall.alpha0 = calibrateStallAlpha0(s.stall);
    }
    if (finite(ev.chainMs) && ev.chainMs > 0) {
      s.governor.jumpSamplesMs.push(Math.round(ev.chainMs));
      if (s.governor.jumpSamplesMs.length > 500)
        s.governor.jumpSamplesMs = s.governor.jumpSamplesMs.slice(-500);
      s.governor.chains++;
    }
    s.outcomes++;
    try { this.save(); } catch { return { recorded: true, persisted: false }; }
    return { recorded: true, persisted: true };
  }
  capabilitySnapshot(modelId, task = "code") {
    return this.state.capability[`${modelId}|${task}`] ?? null;
  }
  /** Hydrate a ToolEconomy-shaped object from persisted sufficiency. */
  hydrateEconomy(economy) {
    if (!economy) return economy;
    economy.alpha = this.state.sufficiency.alpha;
    economy.beta = this.state.sufficiency.beta;
    economy.calls = this.state.sufficiency.calls;
    return economy;
  }
  /** Hydrate StallDetector alpha0 + BarrierGovernor jump samples. */
  hydratePillar1({ stallDetector = null, barrierGovernor = null } = {}) {
    if (stallDetector) stallDetector.alpha0 = this.state.stall.alpha0;
    if (barrierGovernor)
      barrierGovernor.jumpSamples = [...this.state.governor.jumpSamplesMs];
    return { stallDetector, barrierGovernor };
  }
  summary() {
    const s = this.state;
    return { loaded: this.loaded, outcomes: s.outcomes,
      capabilityKeys: Object.keys(s.capability).length,
      sufficiency: { ...s.sufficiency },
      stall: { ...s.stall }, governorChains: s.governor.chains,
      defaultsVersion: s.defaults.version, gateDecisions: s.gateHistory.length };
  }
}

/**
 * Stall alpha0 calibration: target false-alarm share <=10% of
 * triggers. Each false alarm raises alpha0 (higher threshold =
 * more patient); confirmed stalls relax it toward shipped default.
 * Bounded [0.001, 0.05]; needs >=5 labeled triggers to move.
 */
export function calibrateStallAlpha0({ triggers = 0, falseAlarms = 0, confirmed = 0 } = {}) {
  const labeled = falseAlarms + confirmed;
  if (labeled < 5) return SHIPPED_DEFAULTS.stallAlpha0;
  const faShare = falseAlarms / labeled;
  const factor = faShare > 0.10 ? 1 + 4 * (faShare - 0.10) : 1 - 2 * (0.10 - faShare);
  return clamp(SHIPPED_DEFAULTS.stallAlpha0 * factor, 0.001, 0.05);
}

/* ---------- Offline policy eval: learned vs static, paired ---------- */
// Deterministic PRNG so eval results are reproducible in CI.
export function mulberry32(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Synthetic trajectory generator (labeled FIXTURE_TABLE in reports):
 * K models with true per-task success rates that drift mid-horizon
 * (silent swap), quota costs, verifier false-accept rate. Recorded
 * trajectories can replace this: same step shape
 * { task, outcomes:{modelId:{success,quota,falseAccept}} }.
 */
export function syntheticTrajectories({ seed = 42, steps = 600 } = {}) {
  const rnd = mulberry32(seed);
  const models = [
    { id: "grunt-a", cost: 1, base: 0.82 },
    { id: "grunt-b", cost: 1, base: 0.74 },
    { id: "pro", cost: 6, base: 0.93 },
  ];
  const tasks = ["code", "review", "summarize"];
  const out = [];
  for (let t = 0; t < steps; t++) {
    const task = tasks[Math.floor(rnd() * tasks.length)];
    const outcomes = {};
    for (const m of models) {
      // grunt-a silently degrades after 55% of horizon.
      const p = m.id === "grunt-a" && t > steps * 0.55 ? 0.45 : m.base;
      const success = rnd() < p;
      outcomes[m.id] = { success, quota: m.cost,
        falseAccept: !success && rnd() < 0.02 };
    }
    out.push({ task, outcomes, models: models.map((m) => m.id) });
  }
  return out;
}

/**
 * Replay trajectories under a policy. Static = shipped priors, never
 * updates. Learned = Beta posteriors updated from verified outcomes
 * (UCB with candidate alphaUcb), exactly the online rule. Both see
 * identical steps (paired). Returns per-step records for bootstrap.
 */
export function replayPolicy(trajectories, { learned = false, defaults = SHIPPED_DEFAULTS } = {}) {
  const beliefs = new Map(); // model|task -> {a,b}
  // Stale public priors: pro underrated, grunts overrated — the case
  // learning exists for. Static policy never corrects them.
  const prior = (id) => id === "pro" ? { a: 2.8, b: 1.2 } : { a: 3.4, b: 0.6 };
  const records = [];
  for (const step of trajectories) {
    let best = null, bestScore = -Infinity;
    for (const id of step.models) {
      const key = `${id}|${step.task}`;
      if (!beliefs.has(key)) beliefs.set(key, prior(id));
      const { a, b } = beliefs.get(key);
      const mean = a / (a + b);
      const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
      const quality = learned ? mean + defaults.alphaUcb * sd : mean;
      const cost = step.outcomes[id].quota;
      const score = quality - defaults.unitCostWeight * cost;
      if (score > bestScore) { bestScore = score; best = id; }
    }
    const o = step.outcomes[best];
    records.push({ model: best, success: o.success ? 1 : 0,
      quota: o.quota, falseAccept: o.falseAccept ? 1 : 0 });
    if (learned) {
      const bel = beliefs.get(`${best}|${step.task}`);
      if (o.success) bel.a++; else bel.b++;
    }
  }
  return records;
}

const agg = (recs) => ({
  quality: recs.reduce((s, r) => s + r.success, 0) / Math.max(1, recs.length),
  quota: recs.reduce((s, r) => s + r.quota, 0),
  falseAccept: recs.reduce((s, r) => s + r.falseAccept, 0) / Math.max(1, recs.length),
});

/** Paired bootstrap CI for learned-static quality and quota deltas. */
export function pairedBootstrap(learned, statik, { seed = 7, draws = 2000 } = {}) {
  const rnd = mulberry32(seed);
  const n = Math.min(learned.length, statik.length);
  const dq = [], dc = [];
  for (let d = 0; d < draws; d++) {
    let q = 0, c = 0;
    for (let i = 0; i < n; i++) {
      const j = Math.floor(rnd() * n);
      q += learned[j].success - statik[j].success;
      c += learned[j].quota - statik[j].quota;
    }
    dq.push(q / n); dc.push(c / n);
  }
  const ci = (arr) => {
    const s = [...arr].sort((x, y) => x - y);
    return [s[Math.floor(0.025 * s.length)], s[Math.floor(0.975 * s.length)]];
  };
  return { qualityDeltaCI: ci(dq), quotaDeltaCI: ci(dc), draws, n };
}

/**
 * Eval gate (frontier, not quality-only): promote if either quality
 * CI lower bound > 0 with quota <= +10%, or quality non-inferior
 * within 2pts (CI lower bound > -0.02) with quota <= 85% of static;
 * false-accept must not regress >0.5pt either way. Recorded always.
 */
export function evaluateDefaults({ trajectories, candidate = SHIPPED_DEFAULTS,
  current = SHIPPED_DEFAULTS } = {}) {
  // Promotion compares candidate-learned vs current-learned (paired);
  // static-policy numbers are reported as the no-learning reference.
  const learned = replayPolicy(trajectories, { learned: true, defaults: candidate });
  const statik = replayPolicy(trajectories, { learned: true, defaults: current });
  const staticRef = agg(replayPolicy(trajectories, { learned: false, defaults: current }));
  const L = agg(learned), S = agg(statik);
  const boot = pairedBootstrap(learned, statik);
  const pass = L.falseAccept <= S.falseAccept + 0.005 && (
    (boot.qualityDeltaCI[0] > 0 && L.quota <= S.quota * 1.10)
    || (boot.qualityDeltaCI[0] > -0.02 && L.quota <= S.quota * 0.85));
  return { pass, learned: L, static: S, staticReference: staticRef, ...boot,
    provenance: "FIXTURE_TABLE", steps: trajectories.length };
}

/** Promote candidate defaults into store iff gate passes; record it. */
export function promoteDefaults(store, candidate, evaluation) {
  const decision = { at: new Date().toISOString(), pass: !!evaluation.pass,
    fromVersion: store.state.defaults.version,
    toVersion: evaluation.pass ? candidate.version : store.state.defaults.version,
    qualityDeltaCI: evaluation.qualityDeltaCI,
    learnedQuality: evaluation.learned.quality,
    staticQuality: evaluation.static.quality,
    provenance: evaluation.provenance };
  if (evaluation.pass) store.state.defaults = { ...candidate };
  store.state.gateHistory.push(decision);
  if (store.state.gateHistory.length > 50)
    store.state.gateHistory = store.state.gateHistory.slice(-50);
  try { store.save(); } catch {}
  return decision;
}
