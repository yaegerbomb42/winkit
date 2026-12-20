// Pillar 1 — 24/7 operation (2026-12-19).
// Implements Gemini research + audited text-review constants:
//  1. HonestyLedger: UNCERTAIN FSM, fsync reservation before wire,
//     idempotency keys, bounded probe reconciliation, ESCALATED_MANUAL.
//  2. QuotaPacer: sliding-window leaky bucket + AIMD/Kalman-lite capacity
//     tracking, drain-before-reset, safety margin.
//  3. BarrierGovernor: control-barrier output reserve h(x)>=0 with
//     empirical jump reserve (CVaR-style tail), phase argmax, SLEEP when
//     all providers throttled.
//  4. StallDetector: CUSUM + state-revisit + action-entropy LLR with
//     threshold thresh=log((1-beta)/(alpha0*rho^eta)) implemented
//     directly (rises as rho->0: more patient endgame; late-detection is
//     the real risk, tested both directions) + martingale (Ville) bound.
//  5. Checkpoint economics m*=sqrt(2*c_cp/(p*tau*(1+kappa))), geometric
//     thinning, UCB branch selection, VoC stopping with eval-cost.
// Journal hash-chain/recovery lives in journal.mjs (subscribe-before-
// replay, verified export); checkpoints in checkpoints.mjs. This module
// does not duplicate them. Proof claims from research are design
// rationale only — no guarantees are published to users.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const PILLAR1_CONSTANTS = Object.freeze({
  httpTimeoutMs: 2500, probeBaseMs: 1000, maxProbes: 5, probeBackoff: 2.0,
  jitterRatio: 0.15, leaseTtlMs: 30_000, emaAlpha: 0.05,
  journalSegmentBytes: 64 * 1024 * 1024, journalFlushSteps: 1,
  fsyncTimeoutMs: 20, retainSnapshots: 3,
  pacerWindowMs: 60_000, pacerSlices: 60, pacerSafetyMargin: 0.10,
  gammaMultDec: 0.30, betaAdditiveInc: 250,
});

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const canonicalJson = (v) => JSON.stringify(v, Object.keys(v ?? {}).sort());
export const idempotencyKey = (runId, stepId, payload) =>
  sha256([runId, stepId, canonicalJson(payload)].join("\n"));
export const argsHash = (args) => sha256(canonicalJson(args));

export const LEDGER_STATES = Object.freeze([
  "IDLE", "PRE_COMMITTED", "DISPATCHED", "COMMITTED", "UNCERTAIN",
  "PROBING", "ABORTED", "ESCALATED_MANUAL",
]);
const TRANSITIONS = {
  IDLE: ["PRE_COMMITTED"],
  PRE_COMMITTED: ["DISPATCHED"],
  DISPATCHED: ["COMMITTED", "UNCERTAIN", "ABORTED"],
  UNCERTAIN: ["PROBING", "ESCALATED_MANUAL"],
  PROBING: ["COMMITTED", "ABORTED", "UNCERTAIN", "ESCALATED_MANUAL"],
  COMMITTED: [], ABORTED: [], ESCALATED_MANUAL: [],
};
export const canLedgerTransition = (from, to) => (TRANSITIONS[from] ?? []).includes(to);

/**
 * Durable external-action ledger. Invariants:
 *  - PRE_COMMITTED is fsync-persisted before DISPATCHED (before wire).
 *  - DISPATCHED -> ABORTED only on confirmed rejection before effect.
 *  - Timeout/5xx/unknown -> UNCERTAIN, never fabricated ABORTED/COMMITTED.
 *  - COMMITTED/ABORTED/ESCALATED_MANUAL absorbing; UNCERTAIN resolves
 *    only via probe proof; exhausted probes -> ESCALATED_MANUAL.
 *  - Same idempotency key never re-executes (duplicate-effect audit = 0).
 */
export class HonestyLedger {
  constructor({ dir, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), rng = Math.random, constants = {} } = {}) {
    if (!dir) throw new Error("HonestyLedger needs dir");
    this.dir = dir; this.now = now; this.sleep = sleep; this.rng = rng;
    this.c = { ...PILLAR1_CONSTANTS, ...constants };
    this.file = path.join(dir, "honesty-ledger.jsonl");
    this.txs = new Map();
    this.muRec = this.c.probeBaseMs; this.varRec = 0;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this._load();
  }
  _load() {
    let raw = "";
    try { raw = fs.readFileSync(this.file, "utf8"); } catch { return; }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec && rec.key) this.txs.set(rec.key, rec);
      } catch { /* torn tail line: ignore, prior records stand */ }
    }
  }
  _persist(rec) {
    const fd = fs.openSync(this.file, "a", 0o600);
    try { fs.writeSync(fd, JSON.stringify(rec) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    this.txs.set(rec.key, rec);
    return rec;
  }
  _transition(rec, to, extra = {}) {
    if (!canLedgerTransition(rec.state, to)) {
      throw new Error(`illegal ledger transition ${rec.state} -> ${to}`);
    }
    return this._persist({ ...rec, ...extra, state: to, updatedAt: this.now() });
  }
  get(key) { return this.txs.get(key) ?? null; }
  probeDelayMs(n) {
    const base = Math.min(30_000, (this.muRec + 3 * Math.sqrt(this.varRec)) * this.c.probeBackoff ** n);
    return Math.round(base * (1 + (this.rng() * 2 - 1) * this.c.jitterRatio));
  }
  _observeRecovery(ms) {
    const a = this.c.emaAlpha;
    this.muRec = (1 - a) * this.muRec + a * ms;
    this.varRec = (1 - a) * this.varRec + a * (ms - this.muRec) ** 2;
  }
  /**
   * execute({runId, stepId, payload, args, approvedArgsHash, invoke, probe})
   * invoke(idempotencyKey) -> {confirmedSuccess, receipt?} |
   *   {confirmedRejectedBeforeEffect:true} | throws/unknown.
   * probe(idempotencyKey) -> "COMMITTED" | "ABORTED" | null (unknown).
   */
  async execute({ runId, stepId, payload, args = null, approvedArgsHash = null, invoke, probe = null }) {
    if (approvedArgsHash != null && argsHash(args) !== approvedArgsHash) {
      throw new Error("approval does not bind these exact args");
    }
    const key = idempotencyKey(runId, stepId, payload);
    let rec = this.txs.get(key);
    if (rec && ["COMMITTED", "ABORTED", "ESCALATED_MANUAL"].includes(rec.state)) return rec;
    if (!rec) {
      rec = this._persist({
        key, runId, stepId, state: "IDLE", probes: 0,
        argsHash: args == null ? null : argsHash(args),
        createdAt: this.now(), updatedAt: this.now(),
      });
      rec = this._transition(rec, "PRE_COMMITTED");
    }
    if (rec.state === "UNCERTAIN" || rec.state === "PROBING") {
      return this.reconcile(key, probe);
    }
    rec = this._transition(rec, "DISPATCHED", { dispatchedAt: this.now() });
    let resp;
    try { resp = await invoke(key); } catch (e) { resp = { unknown: true, error: String(e?.message ?? e).slice(0, 200) }; }
    if (resp?.confirmedSuccess) {
      return this._transition(rec, "COMMITTED", { receiptHash: resp.receipt ? sha256(String(resp.receipt)) : null });
    }
    if (resp?.confirmedRejectedBeforeEffect) {
      return this._transition(rec, "ABORTED", { reason: "confirmed rejected before effect" });
    }
    rec = this._transition(rec, "UNCERTAIN", { reason: resp?.error ?? "outcome unknown" });
    return probe ? this.reconcile(key, probe) : rec;
  }
  async reconcile(key, probe) {
    let rec = this.txs.get(key);
    if (!rec) throw new Error("unknown ledger key");
    if (["COMMITTED", "ABORTED", "ESCALATED_MANUAL"].includes(rec.state)) return rec;
    if (!probe) return rec;
    const started = this.now();
    while (rec.probes < this.c.maxProbes) {
      if (rec.state === "UNCERTAIN") rec = this._transition(rec, "PROBING");
      await this.sleep(this.probeDelayMs(rec.probes));
      let verdict = null;
      try { verdict = await probe(key); } catch { verdict = null; }
      rec = { ...rec, probes: rec.probes + 1 };
      if (verdict === "COMMITTED" || verdict === "ABORTED") {
        this._observeRecovery(this.now() - started);
        return this._transition(rec, verdict, { probes: rec.probes, reconciled: true });
      }
      rec = this._transition(rec, "UNCERTAIN", { probes: rec.probes });
    }
    return this._transition(rec, "ESCALATED_MANUAL", { reason: "probe budget exhausted; human decision required" });
  }
}

/** Sliding-window leaky bucket + AIMD capacity tracking per provider. */
export class QuotaPacer {
  constructor({ now = Date.now, constants = {} } = {}) {
    this.now = now; this.c = { ...PILLAR1_CONSTANTS, ...constants };
    this.providers = new Map();
  }
  _lane(id) {
    let lane = this.providers.get(id);
    if (!lane) {
      lane = { buckets: new Array(this.c.pacerSlices).fill(0), bucketStart: this.now(),
        limit: 10_000, variance: 1, quotaRem: null, resetAt: null, wasted: 0, dispatched: 0 };
      this.providers.set(id, lane);
    }
    return lane;
  }
  _roll(lane) {
    const sliceMs = this.c.pacerWindowMs / this.c.pacerSlices;
    const elapsed = Math.floor((this.now() - lane.bucketStart) / sliceMs);
    if (elapsed > 0) {
      const shift = Math.min(elapsed, this.c.pacerSlices);
      lane.buckets = [...lane.buckets.slice(shift), ...new Array(shift).fill(0)];
      lane.bucketStart += elapsed * sliceMs;
    }
  }
  occupancy(id) { const lane = this._lane(id); this._roll(lane); return lane.buckets.reduce((a, b) => a + b, 0); }
  /** Water-filling target rate with drain-before-reset (work queued only). */
  targetRate(id, { demand = 0 } = {}) {
    const lane = this._lane(id);
    if (lane.quotaRem == null || lane.resetAt == null) return lane.limit;
    const dtSec = Math.max(1, (lane.resetAt - this.now()) / 1000);
    let rate = lane.quotaRem / dtSec;
    if (dtSec < 900 && demand > 0) rate += Math.max(0, lane.quotaRem - demand) / dtSec;
    return Math.min(lane.limit, rate);
  }
  tryAcquire(id, cost = 1, { demand = 0 } = {}) {
    const lane = this._lane(id); this._roll(lane);
    const cap = Math.min(lane.limit, this.targetRate(id, { demand }) * (this.c.pacerWindowMs / 1000) || lane.limit);
    if (this.occupancy(id) + cost > cap * (1 - this.c.pacerSafetyMargin)) return false;
    lane.buckets[lane.buckets.length - 1] += cost;
    lane.dispatched += cost;
    if (lane.quotaRem != null) lane.quotaRem = Math.max(0, lane.quotaRem - cost);
    return true;
  }
  recordSuccess(id, { quotaRem = null, resetAt = null, dtSec = 1 } = {}) {
    const lane = this._lane(id);
    if (quotaRem != null && resetAt != null) {
      lane.quotaRem = quotaRem; lane.resetAt = resetAt;
      const observed = quotaRem / Math.max(1, (resetAt - this.now()) / 1000);
      const gain = lane.variance / (lane.variance + 1);
      lane.limit = Math.max(1, lane.limit + gain * (observed - lane.limit));
      lane.variance = Math.max(0.01, (1 - gain) * lane.variance);
    } else {
      lane.limit += this.c.betaAdditiveInc * dtSec / 1000;
    }
  }
  record429(id, { retryAfterMs = null } = {}) {
    const lane = this._lane(id);
    lane.limit = Math.max(1, lane.limit * (1 - this.c.gammaMultDec));
    lane.variance *= 2;
    if (retryAfterMs != null) lane.resetAt = this.now() + retryAfterMs;
    return lane.limit;
  }
  snapshot(id) {
    const lane = this._lane(id);
    return { limit: lane.limit, occupancy: this.occupancy(id), quotaRem: lane.quotaRem,
      resetAt: lane.resetAt, dispatched: lane.dispatched, targetRate: this.targetRate(id) };
  }
}

/** Control-barrier budget governor with empirical jump reserve. */
export class BarrierGovernor {
  constructor({ tauOutMs = 60_000, tauVerifyMinMs = 30_000, zEps = 1.645 } = {}) {
    this.tauOutMs = tauOutMs; this.tauVerifyMinMs = tauVerifyMinMs; this.zEps = zEps;
    this.jumpSamples = [];
  }
  recordStepCost(ms) { if (Number.isFinite(ms) && ms > 0) this.jumpSamples.push(ms); if (this.jumpSamples.length > 500) this.jumpSamples.shift(); }
  jumpReserveMs(quantile = 0.95) {
    if (!this.jumpSamples.length) return 0;
    const sorted = [...this.jumpSamples].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))];
  }
  reserveMs({ sigmaRemMs = 0 } = {}) {
    return this.tauOutMs + this.tauVerifyMinMs + this.zEps * sigmaRemMs + this.jumpReserveMs();
  }
  /** Returns OUTPUT_FINALIZE | VERIFY_AND_COMMIT_BEST | SLEEP_UNTIL_NEXT_WINDOW | phase name. */
  step({ remainingMs, sigmaRemMs = 0, anyProviderFeasible = true, gains = null } = {}) {
    if (remainingMs <= this.tauOutMs + this.tauVerifyMinMs) return "OUTPUT_FINALIZE";
    if (remainingMs <= this.reserveMs({ sigmaRemMs })) return "VERIFY_AND_COMMIT_BEST";
    if (!anyProviderFeasible) return "SLEEP_UNTIL_NEXT_WINDOW";
    if (gains) {
      let best = "execute", bestGain = -Infinity;
      for (const [phase, gain] of Object.entries(gains)) {
        if (Number.isFinite(gain) && gain > bestGain) { bestGain = gain; best = phase; }
      }
      return best;
    }
    return "execute";
  }
}

/** Multi-signal stall detector: CUSUM + revisit + entropy LLR + martingale. */
export class StallDetector {
  constructor({ alpha0 = 0.01, beta = 0.1, eta = 0.5, deltaMin = 0.01, window = 32, burnIn = 3, deltaStall = 0.001 } = {}) {
    this.alpha0 = alpha0; this.beta = beta; this.eta = eta;
    this.deltaMin = deltaMin; this.window = window; this.burnIn = burnIn;
    this.deltaStall = deltaStall;
    this.cusum = 0; this.llr = 0; this.martingale = 1;
    this.seen = new Map(); this.actions = []; this.t = 0; this.prevProgress = null;
  }
  threshold(rho) {
    const r = Math.min(1, Math.max(1e-6, rho));
    return Math.log((1 - this.beta) / (this.alpha0 * r ** this.eta));
  }
  observe({ action = "", stateHash = "", progress = 0, rho = 1 } = {}) {
    this.t += 1;
    const deltaY = this.prevProgress == null ? progress : progress - this.prevProgress;
    this.prevProgress = progress;
    this.cusum = Math.max(0, this.cusum + (this.deltaMin - deltaY));
    const revisit = stateHash && this.seen.has(stateHash) ? 1 : 0;
    if (stateHash) this.seen.set(stateHash, this.t);
    this.actions.push(String(action));
    if (this.actions.length > this.window) this.actions.shift();
    const counts = new Map();
    for (const a of this.actions) counts.set(a, (counts.get(a) ?? 0) + 1);
    let entropy = 0;
    for (const n of counts.values()) { const p = n / this.actions.length; entropy -= p * Math.log(p); }
    const lowEntropy = this.actions.length >= 8 && entropy < 0.5 ? 1 : 0;
    const increment = (deltaY <= 0 ? 0.7 : -0.7) + revisit * 1.2 + lowEntropy * 0.8;
    this.llr = Math.max(0, this.llr + increment);
    this.martingale *= Math.exp(0.5 * increment - 0.125);
    const thresh = this.threshold(rho);
    const trigger = this.t > this.burnIn &&
      (this.llr >= thresh || this.martingale >= 1 / this.deltaStall);
    if (trigger) { this.llr = 0; this.cusum = 0; this.martingale = 1; }
    return { trigger, llr: this.llr, thresh, cusum: this.cusum, entropy, revisit: !!revisit, martingale: this.martingale };
  }
}

export const checkpointInterval = ({ cCp, pFail, tauStep, kappa = 0, min = 1, max = 1000 }) => {
  if (!(cCp > 0) || !(pFail > 0) || !(tauStep > 0)) return max;
  return Math.min(max, Math.max(min, Math.round(Math.sqrt(2 * cCp / (pFail * tauStep * (1 + kappa))))));
};
/** Geometric ancestor thinning: keep newest `recent`, then log-spaced older. */
export function thinCheckpointSeqs(seqs, { recent = 3, maxKeep = 12 } = {}) {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  if (sorted.length <= maxKeep) return sorted;
  const keep = new Set(sorted.slice(-recent));
  let step = 1;
  for (let i = sorted.length - recent - 1; i >= 0 && keep.size < maxKeep; i -= step) {
    keep.add(sorted[i]); step *= 2;
  }
  return [...keep].sort((a, b) => a - b);
}
export function ucbBranchSelect(branches, { budgetMs = Infinity, cUcb = 1 } = {}) {
  const total = branches.reduce((a, b) => a + (b.n ?? 0), 0);
  const scored = branches
    .filter((b) => !(b.ucbValue != null && b.bestVerified != null && b.ucbValue < b.bestVerified))
    .map((b) => ({ ...b, score: ((b.meanGain ?? 0) + cUcb * Math.sqrt(Math.log(total + 2) / ((b.n ?? 0) + 1))) / Math.max(1, b.tauEstMs ?? 1) }))
    .sort((a, b) => b.score - a.score);
  const picked = []; let spent = 0;
  for (const b of scored) {
    if (spent + (b.tauEstMs ?? 0) > budgetMs) continue;
    picked.push(b); spent += b.tauEstMs ?? 0;
  }
  return picked;
}
/** VoC stopping with endogenous eval cost + epistemic bonus (non-myopic). */
export function vocDecision({ currentValue = 0, horizons = [], evalCost = 0, betaUq = 1, minProgress = 0, progress = 0 } = {}) {
  let best = null;
  for (const h of horizons) {
    const voc = ((h.expectedValue ?? 0) + betaUq * Math.sqrt(h.epistemicVar ?? 0) - currentValue) /
      Math.max(1e-9, (h.cost ?? 0) + evalCost);
    if (!best || voc > best.voc) best = { k: h.k, voc };
  }
  if ((!best || best.voc <= 1) && progress >= minProgress) return { action: "STOP_DELIVER", voc: best?.voc ?? 0 };
  return { action: "CONTINUE", k: best.k, voc: best.voc };
}
