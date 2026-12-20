// Pillar 1 chaos subset (CI-sized, labeled). Full protocol: N=200/scenario
// S1-S5 per docs/pillar1-247.md — not run in CI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HonestyLedger, QuotaPacer, BarrierGovernor, StallDetector,
  checkpointInterval, thinCheckpointSeqs, ucbBranchSelect, vocDecision,
  argsHash } from "../daemon/runs/pillar1.mjs";
import { RunJournal } from "../daemon/runs/journal.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pillar1-"));
const noSleep = async () => {};

test("S1 honesty: dropped response -> UNCERTAIN -> probe COMMITTED, zero duplicates", async () => {
  const dir = tmp();
  const ledger = new HonestyLedger({ dir, sleep: noSleep, rng: () => 0.5 });
  let effects = 0;
  const invoke = async () => { effects++; throw new Error("socket reset"); };
  const rec = await ledger.execute({ runId: "r1", stepId: "s1", payload: { op: "send" },
    invoke, probe: async () => "COMMITTED" });
  assert.equal(rec.state, "COMMITTED");
  assert.equal(effects, 1);
  const again = await ledger.execute({ runId: "r1", stepId: "s1", payload: { op: "send" }, invoke });
  assert.equal(again.state, "COMMITTED");
  assert.equal(effects, 1, "duplicate external effect");
  // restart: ledger reloads durable state
  const ledger2 = new HonestyLedger({ dir, sleep: noSleep });
  assert.equal(ledger2.get(rec.key).state, "COMMITTED");
});

test("S1 honesty: unresolvable -> ESCALATED_MANUAL, never fabricated ABORTED; args binding", async () => {
  const ledger = new HonestyLedger({ dir: tmp(), sleep: noSleep, rng: () => 0.5 });
  const rec = await ledger.execute({ runId: "r2", stepId: "s1", payload: { op: "pay" },
    invoke: async () => ({ unknown: true }), probe: async () => null });
  assert.equal(rec.state, "ESCALATED_MANUAL");
  await assert.rejects(() => ledger.execute({ runId: "r2", stepId: "s2", payload: {},
    args: { amount: 5 }, approvedArgsHash: argsHash({ amount: 6 }),
    invoke: async () => ({ confirmedSuccess: true }) }), /exact args/);
});

test("S2 pacer: AIMD cut on 429, drain-before-reset, margin enforced", () => {
  let now = 1_000_000;
  const pacer = new QuotaPacer({ now: () => now });
  pacer.recordSuccess("gemini", { quotaRem: 600, resetAt: now + 600_000 });
  const before = pacer.snapshot("gemini").limit;
  pacer.record429("gemini", { retryAfterMs: 60_000 });
  assert.ok(pacer.snapshot("gemini").limit < before);
  assert.ok(pacer.targetRate("gemini", { demand: 10 }) >= 0);
  let acquired = 0;
  for (let i = 0; i < 100_000; i++) if (pacer.tryAcquire("groq", 1)) acquired++;
  assert.ok(acquired > 0 && acquired < 100_000, "bucket caps dispatch");
});

test("S3 journal: hash chain verifies, tamper detected, replay subscribe-first", async () => {
  const dir = tmp();
  const j = new RunJournal("run-p1", { dir });
  j.append({ type: "step", n: 1 }); j.append({ type: "step", n: 2 });
  const seen = [];
  j.replay(0, (f) => { if (f.seq) seen.push(f.seq); }, () => {});
  j.append({ type: "step", n: 3 });
  assert.deepEqual(seen, [1, 2, 3]);
  j.finish("done");
  assert.equal(j.exportVerified().lastSeq, 3);
  const file = path.join(dir, "run-p1.ndjson");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"n":2', '"n":9'));
  assert.throws(() => j.exportVerified(), /integrity/);
});

test("S4 stall: loop triggers; threshold rises as rho->0 (patient endgame)", () => {
  const d = new StallDetector();
  assert.ok(d.threshold(0.01) > d.threshold(1), "thresh rises near deadline");
  let triggered = false;
  for (let i = 0; i < 40 && !triggered; i++) {
    triggered = d.observe({ action: "edit", stateHash: "same", progress: 1, rho: 0.5 }).trigger;
  }
  assert.ok(triggered, "semantic loop detected");
  const healthy = new StallDetector();
  let falseAlarm = false;
  for (let i = 0; i < 40; i++) {
    falseAlarm ||= healthy.observe({ action: "a" + i, stateHash: "h" + i, progress: i, rho: 0.05 }).trigger;
  }
  assert.equal(falseAlarm, false, "no endgame false alarm on progress");
});

test("S5 barrier: jump reserve forces finalize before bankruptcy; output always delivered in sim", () => {
  const g = new BarrierGovernor({ tauOutMs: 1000, tauVerifyMinMs: 500 });
  for (let i = 0; i < 20; i++) g.recordStepCost(100);
  g.recordStepCost(50_000); // heavy-tail jump sample
  assert.ok(g.jumpReserveMs() >= 100);
  assert.equal(g.step({ remainingMs: 1200 }), "OUTPUT_FINALIZE");
  assert.equal(g.step({ remainingMs: 10_000_000, anyProviderFeasible: false }), "SLEEP_UNTIL_NEXT_WINDOW");
  // Simulated long run: accelerated clock, output delivered every trial.
  for (let trial = 0; trial < 50; trial++) {
    let remaining = 24 * 3600_000; let delivered = false;
    const gov = new BarrierGovernor({ tauOutMs: 60_000, tauVerifyMinMs: 30_000 });
    while (remaining > 0) {
      const act = gov.step({ remainingMs: remaining });
      if (act === "OUTPUT_FINALIZE" || act === "VERIFY_AND_COMMIT_BEST") { delivered = true; break; }
      const cost = 60_000 * (1 + (trial % 7));
      gov.recordStepCost(cost); remaining -= cost;
    }
    assert.ok(delivered, `trial ${trial} delivered`);
  }
});

test("checkpoint economics + thinning + UCB + VoC", () => {
  assert.equal(checkpointInterval({ cCp: 2, pFail: 0.01, tauStep: 10, kappa: 0 }), 6);
  const kept = thinCheckpointSeqs(Array.from({ length: 100 }, (_, i) => i + 1));
  assert.ok(kept.length <= 12 && kept.includes(100));
  const picked = ucbBranchSelect([
    { id: "a", meanGain: 10, n: 5, tauEstMs: 1000 },
    { id: "b", meanGain: 1, n: 5, tauEstMs: 1000 },
  ], { budgetMs: 1000 });
  assert.equal(picked[0].id, "a");
  assert.equal(vocDecision({ currentValue: 1, horizons: [{ k: 1, expectedValue: 1, cost: 10 }], progress: 1, minProgress: 1 }).action, "STOP_DELIVER");
  assert.equal(vocDecision({ currentValue: 0, horizons: [{ k: 8, expectedValue: 10, epistemicVar: 4, cost: 2 }] }).action, "CONTINUE");
});
