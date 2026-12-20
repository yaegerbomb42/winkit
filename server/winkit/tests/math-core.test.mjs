import test from "node:test";
import assert from "node:assert/strict";
import { stochasticSlack, criticalPathStats, quotaFeasible, shouldPreempt,
  agingLsfScore, Dwrr, effectiveSampleSize, sprtDecision, bayesEscalation,
  hazardShouldStop, decorrelatedJitter, recoveryDebtCheck }
  from "../daemon/runs/intelligence/math-core.mjs";

test("gemini numeric: slack A/B + preemption + quota", () => {
  const a = stochasticSlack({ meanMs: 80_000, sdMs: 10_000, remainingMs: 120_000 });
  const b = stochasticSlack({ meanMs: 40_000, sdMs: 5_000, remainingMs: 120_000 });
  assert.ok(Math.abs(a.slackMs - 23_550) < 1);
  assert.ok(Math.abs(b.slackMs - 71_775) < 1);
  assert.equal(shouldPreempt({ slackRunningMs: b.slackMs, slackCandidateMs: a.slackMs,
    preemptCostMs: 4000, hysteresisMs: 5000 }), true);
  assert.equal(quotaFeasible({ quotaRemaining: 100_000, quotaAvailable: 20_000,
    refillPerSec: 800, remainingSec: 120 }), true);
  assert.ok(stochasticSlack({ meanMs: 80_000, sdMs: 10_000, remainingMs: 120_000, mode: "cantelli" }).slackMs < a.slackMs);
});
test("critical path stats picks longest mean path with variance", () => {
  const s = criticalPathStats([
    { id: "a", deps: [], meanMs: 10, sdMs: 3 }, { id: "b", deps: ["a"], meanMs: 20, sdMs: 4 },
    { id: "c", deps: ["a"], meanMs: 5, sdMs: 1 }]);
  assert.deepEqual(s.path, ["a", "b"]); assert.equal(s.meanMs, 30); assert.equal(s.sdMs, 5);
});
test("DWRR weighted share + urgent aging-LSF", () => {
  const d = new Dwrr({ quantumMs: 1000 });
  const counts = { x: 0, y: 0 };
  for (let i = 0; i < 100; i++) counts[d.select([
    { id: "x", weight: 3, slackMs: 1000 }, { id: "y", weight: 1, slackMs: 1000 }])]++;
  assert.ok(counts.x > 65 && counts.x < 85, JSON.stringify(counts));
  assert.equal(d.select([{ id: "calm", slackMs: 5000 }, { id: "late", slackMs: -1, waitMs: 0 }]), "late");
  assert.ok(agingLsfScore({ slackMs: 0, waitMs: 100_000 }) > agingLsfScore({ slackMs: 0, waitMs: 0 }));
});
test("gemini numeric: SPRT independent accepts, correlated uncertain", () => {
  const votes = Array(3).fill({ approve: true, sensitivity: 0.9, falsePositive: 0.15 });
  assert.equal(sprtDecision(votes, { rhoBar: 0 }).decision, "ACCEPT");
  const corr = sprtDecision(votes, { rhoBar: 0.5, kMax: 3 });
  assert.equal(corr.kEff, 1.5); assert.equal(corr.decision, "UNCERTAIN");
  assert.ok(Math.abs(effectiveSampleSize(3, 1) - 1) < 0.01);
  assert.equal(bayesEscalation({ posterior: 0.5, costFalseAccept: 100, costEscalate: 5, costUncertain: 10 }).decision, "ESCALATE");
});
test("hazard stop, jitter bounds, recovery debt gamma", () => {
  assert.equal(hazardShouldStop({ hazardPerSec: 0.001, value: 100, slotCostPerSec: 1 }), true);
  assert.equal(hazardShouldStop({ hazardPerSec: 0.1, value: 100, slotCostPerSec: 1 }), false);
  for (let i = 0; i < 50; i++) { const j = decorrelatedJitter(2000); assert.ok(j >= 2000 && j <= 60_000); }
  assert.equal(recoveryDebtCheck({ retries: [{ elapsedMs: 30_000 }], initialRemainingMs: 100_000 }).decision, "UNCERTAIN");
  assert.equal(recoveryDebtCheck({ retries: [{ elapsedMs: 1000 }], initialRemainingMs: 100_000 }).decision, "CONTINUE");
});
