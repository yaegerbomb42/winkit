import test from "node:test";
import assert from "node:assert/strict";

const pm = await import("../src/lib/persistentMode.ts");

test("presets cover 10m/1h/6h/24h/until-done in the agreed budget shape", () => {
  assert.deepEqual(
    pm.BUDGET_PRESETS.map((p) => p.budget),
    [{ durationMs: 600_000 }, { durationMs: 3_600_000 }, { durationMs: 21_600_000 }, { durationMs: 86_400_000 }, { untilDone: true }],
  );
});

test("supply: localhost is local, remote+key is byo, remote without key is unknown", () => {
  assert.equal(pm.supplyFromEndpoint("http://localhost:11434/v1", false), "local");
  assert.equal(pm.supplyFromEndpoint("http://127.0.0.1:11434/v1", true), "local");
  assert.equal(pm.supplyFromEndpoint("https://api.openai.com/v1", true), "byo-key");
  assert.equal(pm.supplyFromEndpoint("https://api.openai.com/v1", false), "unknown");
  assert.equal(pm.supplyFromEndpoint("", false), "unknown");
  assert.equal(pm.supplyFromEndpoint("not a url", true), "byo-key");
});

test("warning copy: plain burn warning, who-pays by supply, until-done unbounded", () => {
  const local = pm.enableWarning({ durationMs: 3_600_000 }, "local");
  assert.match(local.lines.join(" "), /substantially more tokens and compute/);
  assert.match(local.lines.join(" "), /electricity/);
  const byo = pm.enableWarning({ durationMs: 3_600_000 }, "byo-key");
  assert.match(byo.lines.join(" "), /spends your money/);
  const until = pm.enableWarning({ untilDone: true }, "byo-key");
  assert.match(until.lines.join(" "), /no time limit/);
  assert.equal(until.estimate, null); // unbounded: never a fabricated total
});

test("estimate only from a real measured sample; otherwise says it can't", () => {
  const budget = { durationMs: 3_600_000 };
  assert.match(pm.enableWarning(budget, "byo-key").estimate, /can't estimate/);
  assert.match(pm.enableWarning(budget, "byo-key", { tokensPerMinute: 1000, sampleMs: 5_000 }).estimate, /can't estimate/);
  assert.equal(pm.estimateBurn(budget, { tokensPerMinute: 0, sampleMs: 600_000 }), null);
  const est = pm.estimateBurn(budget, { tokensPerMinute: 1000, costPerMinute: 0.1, sampleMs: 600_000 });
  assert.equal(est.tokens, 60_000);
  assert.equal(est.cost, 6);
  assert.match(pm.enableWarning(budget, "byo-key", { tokensPerMinute: 1000, costPerMinute: 0.1, sampleMs: 600_000 }).estimate, /60k tokens \/ ~\$6\.00/);
  // Local supply never shows a dollar estimate.
  assert.doesNotMatch(pm.enableWarning(budget, "local", { tokensPerMinute: 1000, costPerMinute: 0.1, sampleMs: 600_000 }).estimate, /\$/);
});

test("measuredFromTotals needs a real window and real totals", () => {
  assert.equal(pm.measuredFromTotals({ tokens: 5000, cost: 1, elapsedMs: 10_000 }), null);
  assert.equal(pm.measuredFromTotals({ tokens: 0, cost: 0, elapsedMs: 600_000 }), null);
  const m = pm.measuredFromTotals({ tokens: 60_000, cost: 6, elapsedMs: 600_000 });
  assert.equal(m.tokensPerMinute, 6000);
  assert.equal(m.costPerMinute, 0.6);
});

test("burnState: fractions, remaining, over-budget; uncapped dims are null", () => {
  const b = pm.burnState(
    { durationMs: 3_600_000, tokenCeiling: 100_000, costCeiling: 5 },
    { elapsedMs: 1_800_000, tokens: 120_000, cost: 1 },
  );
  assert.equal(b.timeFraction, 0.5);
  assert.equal(b.tokenFraction, 1.2);
  assert.equal(b.fraction, 1.2);
  assert.equal(b.remainingMs, 1_800_000);
  assert.deepEqual(b.overBudget, ["tokens"]);
  const until = pm.burnState({ untilDone: true }, { elapsedMs: 999_999_999, tokens: 5 });
  assert.equal(until.fraction, null); // nothing capped -> nothing measurable, not 0%
  assert.equal(until.remainingMs, null);
  assert.deepEqual(until.overBudget, []);
});

test("ceilings parse k/M and dollars; junk is an error, empty is no ceiling", () => {
  assert.deepEqual(pm.parseCeilings("", ""), {});
  assert.deepEqual(pm.parseCeilings("500k", "$12.50"), { tokenCeiling: 500_000, costCeiling: 12.5 });
  assert.deepEqual(pm.parseCeilings("2M", "5"), { tokenCeiling: 2_000_000, costCeiling: 5 });
  assert.match(pm.parseCeilings("lots", "").error, /Token ceiling/);
  assert.match(pm.parseCeilings("", "-3").error, /Cost ceiling/);
  assert.match(pm.parseCeilings("0", "").error, /greater than zero/);
});

test("formatting: missing cost/tokens are 'not reported', never $0", () => {
  assert.equal(pm.fmtCost(null), "not reported");
  assert.equal(pm.fmtCost(undefined), "not reported");
  assert.equal(pm.fmtCost(0), "$0");
  assert.equal(pm.fmtTokens(null), "not reported");
  assert.equal(pm.fmtDuration(90_000), "1m 30s");
  assert.equal(pm.fmtDuration(90 * 60_000), "1h 30m");
  assert.equal(pm.budgetLabel({ untilDone: true, costCeiling: 5 }), "until done (no time limit) · $5.00 cost ceiling");
});

test("defensive parsing: garbage in, null/empty out; approval only when gated", () => {
  assert.equal(pm.parsePersistentRun(null), null);
  assert.equal(pm.parsePersistentRun("running"), null);
  assert.equal(pm.parsePersistentReport({}), null);
  const run = pm.parsePersistentRun({
    id: "r1", status: "running", budget: { durationMs: 3_600_000, tokenCeiling: 1000 },
    startedAt: "2026-12-18T17:00:00Z", consumed: { elapsedMs: 60_000, tokensUsed: 500 },
    events: [{ at: 1, label: "planned", kind: "plan" }, { nope: true }, "junk"],
    checkpoints: [{ postSha: "abcdef012345", createdAt: 2 }],
  });
  assert.equal(run.status, "running");
  assert.equal(run.consumed.tokens, 500);
  assert.equal(run.consumed.cost, null);
  assert.equal(run.events.length, 1);
  assert.equal(run.checkpoints[0].label, "Checkpoint abcdef01");
  assert.equal(run.pendingApproval, null); // no gate reported -> no prompt
  const gated = pm.parsePersistentRun({ status: "paused", pendingApproval: { id: "a1", label: "Delete files?", detail: "destructive" } });
  assert.equal(gated.pendingApproval.id, "a1");
  assert.equal(pm.parsePersistentRun({ status: "weird" }).status, "unknown");
  assert.deepEqual(pm.parseBudget({ durationMs: -5, untilDone: "yes" }), {});
});

test("report lines: outcome, evidence honesty, budget consumed", () => {
  const rows = pm.reportLines({
    outcome: "Tests pass", verified: true, evidence: ["vitest 42/42"],
    budget: { durationMs: 3_600_000 }, consumed: { elapsedMs: 1_800_000, tokens: 60_000, cost: null },
    stopReason: "verified done",
  });
  const by = Object.fromEntries(rows.map((r) => [r.label, r.value]));
  assert.equal(by.Outcome, "Tests pass");
  assert.match(by.Verification, /Verified — vitest 42\/42/);
  assert.match(by.Consumed, /30m elapsed · 60k tokens · not reported cost · 50% of budget/);
  assert.equal(by["Stopped because"], "verified done");
  const bare = pm.reportLines({ outcome: "Gave up", verified: null, evidence: [], budget: { untilDone: true }, consumed: {}, stopReason: null });
  assert.match(bare.find((r) => r.label === "Verification").value, /No verification evidence was reported/);
});
