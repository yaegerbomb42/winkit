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
// Strict recursive canonical JSON (ported from coding-LLM zip audit,
// 2026-12-19): the previous JSON.stringify replacer-array form silently
// dropped nested keys, so payloads differing only in nested fields
// collided to one idempotency key / approval hash. Reject lossy values
// (undefined, functions, non-finite, -0, sparse arrays, class instances)
// rather than approving different wire data than was hashed.
export function canonicalJson(v) {
  if (v === null || typeof v === "boolean" || typeof v === "string" ||
      (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0)))
    return JSON.stringify(v);
  if (Array.isArray(v) && Object.keys(v).length === v.length)
    return "[" + Array.from(v, canonicalJson).join(",") + "]";
  if (typeof v === "object" && v !== null && !Array.isArray(v) &&
      Object.getPrototypeOf(v) === Object.prototype &&
      !Object.getOwnPropertySymbols(v).length)
    return "{" + Object.keys(v).sort()
      .map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
  throw new Error("canonicalJson: expected plain JSON value");
}
export const idempotencyKey = (runId, stepId, payload) =>
  sha256(JSON.stringify([String(runId), String(stepId)]) + canonicalJson(payload));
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
  constructor({ dir, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), rng = Math.random, constants = {}, verifyReceipt = null } = {}) {
    this.verifyReceipt = verifyReceipt; // optional (receipt, key, outcome) => bool; unverified claims stay UNCERTAIN
    if (!dir) throw new Error("HonestyLedger needs dir");
    this.dir = dir; this.now = now; this.sleep = sleep; this.rng = rng;
    this.c = { ...PILLAR1_CONSTANTS, ...constants };
    this.file = path.join(dir, "honesty-ledger.jsonl");
    this.txs = new Map(); this._head = "0".repeat(64);
    this.muRec = this.c.probeBaseMs; this.varRec = 0;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this._load();
  }
  _load() {
    let raw;
    try { raw = fs.readFileSync(this.file); } catch { return; }
    // Only an unterminated tail is uncommitted (torn write): truncate it.
    // A malformed *complete* line fails closed — silently dropping ledger
    // state could re-execute an external effect. Hash chain (records
    // written since the zip audit) detects tampering/corruption; legacy
    // records without chain fields are accepted once and chained after.
    const end = raw.lastIndexOf(10) + 1;
    if (end < raw.length) fs.truncateSync(this.file, end);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw.subarray(0, end));
    for (const line of text.split("\n")) {
      if (!line) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { throw new Error("honesty ledger: malformed complete record (fail closed)"); }
      if (!rec?.key || !LEDGER_STATES.includes(rec.state))
        throw new Error("honesty ledger: invalid record (fail closed)");
      if (rec.chainHash != null) {
        const { chainHash, ...rest } = rec;
        if (rec.prevHash !== this._head || chainHash !== sha256(this._head + canonicalJson(rest)))
          throw new Error("honesty ledger: broken hash chain (fail closed)");
        this._head = chainHash;
      }
      this.txs.set(rec.key, rec);
    }
    // Crash between durable DISPATCHED and receipt is indistinguishable
    // from a lost response: conservatively UNCERTAIN, never re-dispatch.
    for (const rec of [...this.txs.values()])
      if (rec.state === "DISPATCHED")
        this._transition(rec, "UNCERTAIN", { reason: "recovered after crash mid-dispatch" });
  }
  _persist(rec) {
    const { chainHash: _drop, prevHash: _drop2, ...rest } = rec;
    const chained = { ...rest, prevHash: this._head };
    chained.chainHash = sha256(this._head + canonicalJson(chained));
    const fd = fs.openSync(this.file, "a", 0o600);
    try { fs.writeSync(fd, JSON.stringify(chained) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    this._head = chained.chainHash;
    this.txs.set(chained.key, chained);
    return chained;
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
    if (rec.state === "DISPATCHED") return rec; // in-flight duplicate: never re-invoke
    rec = this._transition(rec, "DISPATCHED", { dispatchedAt: this.now() });
    let resp;
    try { resp = await invoke(key); } catch (e) { resp = { unknown: true, error: String(e?.message ?? e).slice(0, 200) }; }
    const verified = (outcome) => !this.verifyReceipt ||
      (resp?.receipt != null && this.verifyReceipt(resp.receipt, key, outcome) === true);
    if (resp?.confirmedSuccess && verified("positive")) {
      return this._transition(rec, "COMMITTED", { receiptHash: resp.receipt ? sha256(canonicalJson(resp.receipt)) : null });
    }
    if (resp?.confirmedRejectedBeforeEffect && verified("negative")) {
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
        limit: 10_000, variance: 1, quotaRem: null, resetAt: null, wasted: 0, dispatched: 0, cooldownUntil: 0, clockOffsetMs: 0 };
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
    const dtSec = Math.max(1, (lane.resetAt - lane.clockOffsetMs - this.now()) / 1000);
    let rate = lane.quotaRem / dtSec;
    if (dtSec < 900 && demand > 0) rate += Math.max(0, lane.quotaRem - demand) / dtSec;
    return Math.min(lane.limit, rate);
  }
  /** EWMA server-clock offset (zip): reset epochs are provider-clock. */
  observeClock(id, serverMs, localMidpointMs) {
    const lane = this._lane(id), sample = serverMs - localMidpointMs;
    if (!Number.isFinite(sample)) throw new RangeError("observeClock: bad sample");
    lane.clockOffsetMs = lane.clockOffsetMs === 0 ? sample : 0.8 * lane.clockOffsetMs + 0.2 * sample;
    return lane.clockOffsetMs;
  }
  tryAcquire(id, cost = 1, { demand = 0 } = {}) {
    const lane = this._lane(id); this._roll(lane);
    if (this.now() < lane.cooldownUntil) return false; // honor Retry-After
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
    if (retryAfterMs != null) {
      lane.cooldownUntil = Math.max(lane.cooldownUntil, this.now() + Math.max(0, retryAfterMs));
      lane.resetAt = this.now() + retryAfterMs;
    }
    return lane.limit;
  }
  /**
   * Multi-provider max-min water filling (zip): allocate queued demand
   * across providers, expiring quota first (earliest reset inside the
   * horizon), never creating work to spend tokens (queued=0 => all 0).
   * providers: [{id, capacityPerSec, remaining?, resetAtMs?}]; returns
   * Map id -> rate/sec. Cooldown lanes get 0.
   */
  rates(providers, { queued = 0, horizonMs = 60_000 } = {}) {
    if (!Number.isFinite(queued) || queued < 0 || !(horizonMs > 0)) throw new RangeError("rates: bad demand");
    if (new Set(providers.map((p) => p.id)).size !== providers.length) throw new RangeError("rates: duplicate provider");
    let backlog = queued;
    const caps = providers.map((p) => {
      if (!Number.isFinite(p.capacityPerSec) || p.capacityPerSec < 0) throw new RangeError("rates: bad capacity");
      const lane = this._lane(p.id);
      const leftMs = p.resetAtMs != null ? p.resetAtMs - lane.clockOffsetMs - this.now() : Infinity;
      let cap = p.capacityPerSec;
      if (!queued || this.now() < lane.cooldownUntil) cap = 0;
      else if (p.remaining != null && leftMs > 0 && Number.isFinite(leftMs))
        cap = Math.min(cap, p.remaining / (leftMs / 1000));
      else if (p.remaining == null) cap = Math.min(cap, lane.limit);
      return { id: p.id, cap, deadlineMs: p.remaining != null && leftMs > 0 ? leftMs : Infinity };
    }).sort((a, b) => a.deadlineMs - b.deadlineMs);
    const out = new Map();
    for (const c of caps) {
      if (c.deadlineMs >= horizonMs) continue;
      const r = Math.min(c.cap, backlog / (c.deadlineMs / 1000));
      out.set(c.id, r);
      backlog = Math.max(0, backlog - r * (c.deadlineMs / 1000));
    }
    const pool = caps.filter((c) => !out.has(c.id)).sort((a, b) => a.cap - b.cap);
    let demand = backlog / (horizonMs / 1000);
    pool.forEach((c, i) => {
      const r = Math.min(c.cap, Math.max(0, demand) / (pool.length - i));
      demand -= r; out.set(c.id, r);
    });
    return out;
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
      // Phase must fit inside the barrier headroom h and have positive
      // gain; rank by gain per second when durations are supplied (zip).
      const h = remainingMs - this.reserveMs({ sigmaRemMs });
      let best = null, bestScore = -Infinity;
      for (const [phase, g] of Object.entries(gains)) {
        const gain = typeof g === "number" ? g : g?.gain;
        const secs = typeof g === "number" ? null : g?.secondsMs;
        if (!Number.isFinite(gain) || gain <= 0) continue;
        if (secs != null && (!Number.isFinite(secs) || secs <= 0 || secs > h)) continue;
        const score = secs != null ? gain / secs : gain;
        if (score > bestScore) { bestScore = score; best = phase; }
      }
      return best ?? "VERIFY_AND_COMMIT_BEST";
    }
    return "execute";
  }
}

/**
 * Active-time clock (zip): budget is active time, not wall deadline.
 * Heartbeat tick() at least every maxGapMs; longer gaps (suspend,
 * sleep, event-loop starvation) are discarded, explicit sleep()/wake()
 * covers shorter scheduled pauses. Persist elapsedMs across restarts.
 */
export class ActiveClock {
  constructor({ maxGapMs = 5000, elapsedMs = 0, now = () => performance.now() } = {}) {
    if (!(maxGapMs > 0) || !(elapsedMs >= 0)) throw new RangeError("ActiveClock: bad args");
    this.maxGapMs = maxGapMs; this.elapsedMs = elapsedMs; this.now = now;
    this.sleeping = false; this.last = now();
  }
  tick() {
    const t = this.now(), dt = t - this.last;
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError("ActiveClock: clock went backwards");
    if (!this.sleeping && dt <= this.maxGapMs) this.elapsedMs += dt;
    this.last = t;
    return this.elapsedMs;
  }
  sleep() { this.tick(); this.sleeping = true; }
  wake() { this.tick(); this.sleeping = false; }
}

/** Multi-signal stall detector: CUSUM + revisit + entropy LLR + martingale. */
export class StallDetector {
  constructor({ alpha0 = 0.01, beta = 0.1, eta = 0.5, deltaMin = 0.01, window = 32, burnIn = 3, deltaStall = 0.001 } = {}) {
    this.alpha0 = alpha0; this.beta = beta; this.eta = eta;
    this.deltaMin = deltaMin; this.window = window; this.burnIn = burnIn;
    this.deltaStall = deltaStall;
    this.cusum = 0; this.llr = 0; this.martingale = 1;
    this.seen = []; this.actions = []; this.t = 0; this.prevProgress = null;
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
    const revisit = stateHash && this.seen.includes(stateHash) ? 1 : 0;
    if (stateHash) { this.seen.push(stateHash); if (this.seen.length > this.window) this.seen.shift(); }
    this.actions.push(String(action));
    if (this.actions.length > this.window) this.actions.shift();
    const counts = new Map();
    for (const a of this.actions) counts.set(a, (counts.get(a) ?? 0) + 1);
    let entropy = 0;
    for (const n of counts.values()) { const p = n / this.actions.length; entropy -= p * Math.log(p); }
    entropy /= Math.log(Math.max(2, this.actions.length)); // normalized 0..1 (zip)
    const lowEntropy = this.actions.length >= 8 && entropy < 0.5 ? 1 : 0;
    // Bernoulli LLR (zip): stall-vs-productive probs (.8,.7,.7) vs
    // (.2,.3,.3) for nonpositive gain / revisit / low entropy; absent
    // features are negative evidence, not zero.
    const increment = (deltaY <= 0 ? 1 : -1) * Math.log(4) +
      ((revisit ? 1 : -1) + (lowEntropy ? 1 : -1)) * Math.log(7 / 3);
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
    .sort((a, b) => ((a.n ?? 0) === 0) !== ((b.n ?? 0) === 0) ? ((a.n ?? 0) === 0 ? -1 : 1) : b.score - a.score); // unseen branches first (UCB1)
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
