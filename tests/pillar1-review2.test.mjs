// Pillar 1 review-2 deltas: recovery separation, fencing, containment,
// recovery-debt schedulability. CI subset; full campaign in docs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HonestyLedger, QuotaPacer, BarrierGovernor, StallDetector,
  RecoveryDebtBarrier, retryEligible, checkpointIntervalLambda, checkpointDue,
  vocDecision, recoveryStability, mergeReplayEvents, evaluateJointCandidates }
  from "../daemon/runs/pillar1.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pillar1b-"));
const noSleep = async () => {};

test("ledger: crash-recovered DISPATCHED -> UNCERTAIN, never re-invoked; fencing", async () => {
  const dir = tmp();
  const l1 = new HonestyLedger({ dir, sleep: noSleep, rng: () => 0.5 });
  // Simulate crash after dispatch authorization: hand-write DISPATCHED via execute that hangs is
  // complex; instead create PRE_COMMITTED then force DISPATCHED record through a failing invoke
  // path that leaves UNCERTAIN, and separately verify recoverInterrupted on a crafted ledger.
  let effects = 0;
  const rec = await l1.execute({ runId: "r", stepId: "s", payload: { op: 1 }, providerId: "p1",
    invoke: async () => { effects++; throw new Error("reset"); }, probe: async () => null });
  assert.equal(rec.state, "ESCALATED_MANUAL");
  assert.equal(effects, 1);
  assert.ok(rec.stateVersion >= 4 && rec.executionEpoch >= 1 && rec.requestFingerprint === rec.key);
  const l2 = new HonestyLedger({ dir, sleep: noSleep });
  assert.ok(l2.epoch > l1.epoch, "new owner fences old epoch");
  await assert.rejects(() => l2.execute({ runId: "r", stepId: "s2", payload: {}, epoch: l1.epoch,
    invoke: async () => ({ confirmedSuccess: true }) }), /stale execution epoch/);
  // Crafted DISPATCHED record (crash mid-wire) recovers to UNCERTAIN.
  const dir2 = tmp();
  const l3 = new HonestyLedger({ dir: dir2, sleep: noSleep });
  const crafted = { key: "k1", runId: "r", stepId: "s", state: "DISPATCHED", probes: 0, providerId: "p1" };
  fs.appendFileSync(path.join(dir2, "honesty-ledger.jsonl"), JSON.stringify(crafted) + "\n");
  const l4 = new HonestyLedger({ dir: dir2, sleep: noSleep });
  assert.equal(l4.get("k1").state, "UNCERTAIN", "load recovers DISPATCHED as UNCERTAIN");
  assert.deepEqual(l4.recoverInterrupted(), []);
  assert.equal(l4.unresolved({ providerId: "p1" }).length, 1);
  assert.equal(l4.obligations()[0].w.requests, 5);
});

test("ledger: containment limits + retry contract predicate", async () => {
  const ledger = new HonestyLedger({ dir: tmp(), sleep: noSleep,
    constants: { unresolvedHardPerProvider: 1, unresolvedSoftPerProvider: 1 } });
  await ledger.execute({ runId: "r", stepId: "a", payload: {}, providerId: "p",
    invoke: async () => ({ unknown: true }) }); // stays UNCERTAIN (no probe)
  await assert.rejects(() => ledger.execute({ runId: "r", stepId: "b", payload: {}, providerId: "p",
    invoke: async () => ({ confirmedSuccess: true }) }), /recovery containment/);
  assert.equal(retryEligible({}), false, "unknown contract = no retry");
  assert.equal(retryEligible({ providerIdempotent: true, sameProviderKey: true,
    sameImmutableRequest: true, fencingValid: true, keyExpiresAt: Date.now() + 3600_000 }), true);
  assert.equal(retryEligible({ providerIdempotent: true, sameProviderKey: true,
    sameImmutableRequest: true, fencingValid: true, keyExpiresAt: Date.now() + 1000 }), false);
});

test("pacer: recovery reservation partition, cooldown freeze, coalesced 429, multi-dim atomic", () => {
  let now = 1_000_000;
  const pacer = new QuotaPacer({ now: () => now });
  let productive = 0;
  while (pacer.tryAcquire("g", 100)) productive += 100;
  assert.ok(productive <= 10_000 * 0.9 * 0.8 + 100, "productive cannot eat recovery reserve");
  assert.ok(pacer.tryAcquire("g", 100, { lane: "recovery" }), "recovery uses reserved capacity");
  pacer.record429("g", { retryAfterMs: 60_000 });
  const limitAfterFirst = pacer.snapshot("g").limit;
  pacer.record429("g", { retryAfterMs: 60_000 }); // same episode: coalesced
  assert.equal(pacer.snapshot("g").limit, limitAfterFirst);
  assert.equal(pacer.tryAcquire("g", 1), false, "cooldown freezes dispatch");
  now += 61_000;
  assert.equal(pacer.tryAcquire("g", 1, { lane: "recovery" }), true, "post-cooldown probe path open");
  // Multi-dimensional admission is atomic; ambiguous usage not refunded.
  pacer.configureDimensions("m", { requests: { capacity: 10, windowMs: 60_000 },
    tokens: { capacity: 1000, windowMs: 60_000 } });
  const rid = pacer.tryAcquireVector("m", { requests: 5, tokens: 700 });
  assert.ok(rid);
  assert.equal(pacer.tryAcquireVector("m", { requests: 1, tokens: 200 }), null, "token dim binds");
  pacer.releaseVector("m", rid, { ambiguous: true });
  assert.equal(pacer.tryAcquireVector("m", { requests: 1, tokens: 200 }), null, "no refund on ambiguity");
  // Drain requires verified reset + positive value.
  const p2 = new QuotaPacer({ now: () => now });
  p2.recordSuccess("d", { quotaRem: 600, resetAt: now + 30_000 });
  const noDrain = p2.targetRate("d", { demand: 10 });
  const drain = p2.targetRate("d", { demand: 10, resetVerified: true, valuePositive: true });
  assert.ok(drain > noDrain);
});

test("recovery-debt barrier: affordable but unschedulable candidate rejected", () => {
  const now = 0;
  const rdb = new RecoveryDebtBarrier({ now: () => now });
  const obligations = Array.from({ length: 8 }, () => ({ deadline: 120_000, w: { requests: 5 } }));
  // S(120s)=0.5*(120-10)=55; safe=(1-.2)*55=44; demand 40; candidate +5=45>44.
  const verdict = rdb.admit(obligations, { deadline: 120_000, w: { requests: 5 } }, now);
  assert.equal(verdict.feasible, false);
  assert.equal(verdict.mode, "RECOVERY_ONLY");
  const ok = rdb.admit(obligations.slice(1), { deadline: 120_000, w: { requests: 5 } }, now);
  assert.equal(ok.feasible, true);
});

test("governor admission, union bound, modes; stall economics; checkpoint triggers; VoC safety", () => {
  const g = new BarrierGovernor();
  assert.equal(g.admit({ budget: 100, reserve: 20, cost: 70, deltaReserve: 15 }).allowed, false,
    "reserve growth counts as action cost");
  assert.equal(g.admit({ budget: 100, reserve: 20, cost: 10, hardCap: 5, committed: 0 }).allowed, false);
  assert.ok(BarrierGovernor.unionBoundReserve({ costSamples: [1, 2, 100], reserveSamples: [1, 2, 100], delta: 0.5 }) >= 4);
  assert.equal(g.operatingMode({ unresolved: 25 }), "RECOVERY_ONLY");
  assert.equal(g.operatingMode({ budgetOk: false }), "BLOCKED");

  const d = new StallDetector();
  const rich = d.economicInterrupt({ q: 0.2, rho: 1 });
  const scarce = d.economicInterrupt({ q: 0.2, rho: 0.02 });
  assert.ok(scarce.qStar < rich.qStar, "interrupt threshold falls as budget scarce");
  assert.equal(d.observe({ dependencyOutage: true }).class, "dependency-wait");
  // Legitimate revisit with progress does not count as stall evidence.
  const d2 = new StallDetector();
  let trig = false;
  for (let i = 0; i < 30; i++) trig ||= d2.observe({ action: "test", stateHash: "same", progress: i, rho: 0.5 }).trigger;
  assert.equal(trig, false);

  assert.ok(checkpointIntervalLambda({ cCp: 2, lambdaPerSec: 0.001, tauStep: 10 }) > 0);
  assert.equal(checkpointDue({ irreversibleImminent: true }), true);
  assert.equal(checkpointDue({ elapsedMs: 9999, maxElapsedMs: 1000 }), true);
  assert.equal(checkpointDue({ stepsSince: 1, mStar: 10 }), false);

  assert.equal(vocDecision({ safetyObligation: true, horizons: [] }).action, "CONTINUE_RECOVERY");
  assert.equal(vocDecision({ currentValue: 0, progress: 1, minProgress: 1,
    horizons: [{ k: 1, expectedValue: 5, cost: 1, verificationCost: 10, recoveryCost: 10 }] }).action,
    "STOP_DELIVER", "full costs counted");
});

test("journal recovery helpers + joint calibration rejects hard violations", () => {
  assert.equal(recoveryStability({ liveRatePerSec: 10, replayRatePerSec: 5 }).feasible, false);
  assert.equal(recoveryStability({ liveRatePerSec: 10, replayRatePerSec: 20, backlog: 100 }).catchUpSec, 10);
  const merged = mergeReplayEvents(5, [{ seq: 5 }, { seq: 7 }, { seq: 6 }, { seq: 6 }]);
  assert.deepEqual(merged.events.map((e) => e.seq), [6, 7]);
  assert.equal(merged.complete, true);
  assert.deepEqual(mergeReplayEvents(5, [{ seq: 8 }]).gaps, [[6, 7]]);
  const { best, rejected } = evaluateJointCandidates(
    [{ id: "fast-unsafe" }, { id: "safe" }],
    (c) => c.id === "safe" ? { hardViolations: 0, usefulWork: 10 } : { hardViolations: 1, usefulWork: 99 });
  assert.equal(best.candidate.id, "safe");
  assert.equal(rejected.length, 1);
});
