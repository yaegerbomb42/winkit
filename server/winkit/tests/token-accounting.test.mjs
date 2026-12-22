// Step 68 — token accounting: provider-reported reconciliation +
// verify-call accounting bounds. Failing-first vs origin/main cc88f2d9:
// estimate->provider had no path (same id threw, new id double-counted
// 1200 -> 2860 quota), quotaQnt -5000/NaN/Infinity poisoned totals,
// cached>input and fractional tokens accepted, verify costTokens
// -1000/NaN drove spent negative/NaN, bogus tier ran, forced
// ground-truth overspent budget silently.
import test from "node:test";
import assert from "node:assert/strict";
import { TokenLedger, VerifyTiers } from "../daemon/runs/pillar2.mjs";

test("reconcile: estimate replaced by provider-reported, no double count", () => {
  const l = new TokenLedger();
  l.record({ id: "call1", inputTokens: 1000, outputTokens: 200, source: "estimate" });
  const r = l.reconcile("call1", { inputTokens: 1400, outputTokens: 260, cachedTokens: 300, usd: 0.42 });
  assert.equal(l.totals.inputTokens, 1400);
  assert.equal(l.totals.outputTokens, 260);
  assert.equal(l.totals.quotaQnt, 1660);
  assert.equal(l.totals.usd, 0.42);
  assert.deepEqual(l.sources, { provider: 1, estimate: 0 });
  assert.equal(l.entries.length, 1, "one entry per call, superseded in place");
  assert.equal(l.entries[0].source, "provider");
  assert.equal(l.entries[0].reconciledFrom.inputTokens, 1000);
  assert.equal(r.delta.inputTokens, 400);
  assert.ok(Math.abs(r.driftPct - 460 / 1200) < 1e-9);
  const stats = l.reconciliationStats();
  assert.equal(stats.count, 1);
  assert.equal(stats.within5Pct, 0);
  assert.ok(stats.meanAbsDriftPct > 0.38 && stats.meanAbsDriftPct < 0.39);
});

test("reconcile: unknown/already-provider/invalid rejected, totals untouched", () => {
  const l = new TokenLedger();
  l.record({ id: "a", inputTokens: 100, outputTokens: 10, source: "provider" });
  l.record({ id: "b", inputTokens: 100, outputTokens: 10, source: "estimate" });
  assert.throws(() => l.reconcile("missing", { inputTokens: 1, outputTokens: 1 }), /unknown/);
  assert.throws(() => l.reconcile("a", { inputTokens: 1, outputTokens: 1 }), /already provider/);
  assert.throws(() => l.reconcile("b", { inputTokens: -1, outputTokens: 1 }));
  assert.throws(() => l.reconcile("b", { inputTokens: 10, outputTokens: 1, cachedTokens: 11 }));
  assert.throws(() => l.reconcile("b", { inputTokens: NaN, outputTokens: 1 }));
  assert.equal(l.totals.inputTokens, 200);
  assert.deepEqual(l.sources, { provider: 1, estimate: 1 });
  // local tier reconciles to zero quota, never fictional
  const l2 = new TokenLedger();
  l2.record({ id: "loc", tier: "local", inputTokens: 500, outputTokens: 100, localDeviceSec: 3 });
  l2.reconcile("loc", { inputTokens: 520, outputTokens: 110 });
  assert.equal(l2.totals.quotaQnt, 0);
  assert.equal(l2.totals.localDeviceSec, 3);
});

test("ledger validation: quota/cached/fractional/source/id poison rejected", () => {
  const bad = [
    { id: "x", inputTokens: 100, quotaQnt: -5000 },
    { id: "x", inputTokens: 100, quotaQnt: NaN },
    { id: "x", inputTokens: 100, quotaQnt: Infinity },
    { id: "x", inputTokens: 10, cachedTokens: 99999 },
    { id: "x", inputTokens: 0.5, outputTokens: 0.5 },
    { id: "x", inputTokens: 10, verificationTokens: 1.5 },
    { id: "x", inputTokens: 10, source: "PROVIDER!!" },
    { id: "", inputTokens: 10 },
    { id: 42, inputTokens: 10 },
  ];
  for (const rec of bad) {
    const l = new TokenLedger();
    assert.throws(() => l.record(rec), /ledger:/, JSON.stringify(rec));
    assert.equal(l.entries.length, 0);
    assert.equal(l.totals.quotaQnt, 0);
  }
  // honest records still accepted, incl. fractional usd/latency
  const l = new TokenLedger();
  l.record({ id: "ok", inputTokens: 100, outputTokens: 10, cachedTokens: 100, usd: 0.001, latencyMs: 12.5 });
  assert.equal(l.totals.quotaQnt, 110);
});

test("verify accounting: invalid probe cost/tier/sensitivity rejected pre-run", async () => {
  for (const probe of [
    { id: "p", tier: "pro", costTokens: -1000 },
    { id: "p", tier: "pro", costTokens: NaN },
    { id: "p", tier: "pro", costTokens: Infinity },
    { id: "p", tier: "bogus", costTokens: 1 },
    { id: "p", tier: "constructor", costTokens: 1 },
    { id: "p", tier: "__proto__", costTokens: 1 },
    { id: "p", tier: "toString", costTokens: 1 },
    { id: "p", tier: "pro", costTokens: 1, sensitivity: 1 },
    { id: "p", tier: "pro", costTokens: 1, specificity: 0 },
    { id: "p", tier: "pro", costTokens: 1, run: null },
  ]) {
    const v = new VerifyTiers({ riskClass: "R1", budgetTokens: 100 });
    let ran = false;
    await assert.rejects(
      () => v.verify([{ ...probe, run: probe.run === null ? null : async () => { ran = true; return true; } }]),
      /verify:/, JSON.stringify(probe));
    assert.equal(ran, false, "no probe runs when accounting input is invalid");
    assert.equal(v.spent, 0);
  }
  assert.throws(() => new VerifyTiers({ budgetTokens: NaN }), /verify:/);
  assert.throws(() => new VerifyTiers({ budgetTokens: -1 }), /verify:/);
});

test("verify accounting: per-call cost recorded, forced GT respects budget", async () => {
  const ok = new VerifyTiers({ riskClass: "R1", budgetTokens: 2500 });
  const r1 = await ok.verify([
    { id: "ast", tier: "deterministic", costTokens: 0, run: async () => true, sensitivity: 0.99, specificity: 0.99 },
    { id: "grunt", tier: "grunt", costTokens: 150, run: async () => true, sensitivity: 0.95, specificity: 0.95 },
  ]);
  assert.equal(r1.verdict, "pass");
  assert.equal(r1.spent, 150);
  assert.deepEqual(r1.checked.map((c) => c.costTokens), [0, 150]);
  assert.equal(r1.checked.reduce((s, c) => s + c.costTokens, 0), r1.spent);

  // FN breaker wants ground truth the budget cannot afford: escalate
  // honestly (UNCERTAIN), never silently overspend or pass.
  const broke = new VerifyTiers({ riskClass: "R1", budgetTokens: 200 });
  let gtRan = false;
  const r2 = await broke.verify([
    { id: "a", tier: "deterministic", costTokens: 0, run: async () => false },
    { id: "b", tier: "grunt", costTokens: 150, run: async () => false },
    { id: "gt", tier: "ground-truth", costTokens: 1500, run: async () => { gtRan = true; return true; } },
  ]);
  assert.equal(r2.verdict, "escalated");
  assert.match(r2.reason, /ground-truth.*budget|budget.*ground-truth/i);
  assert.equal(gtRan, false);
  assert.ok(r2.spent <= 200);
});
