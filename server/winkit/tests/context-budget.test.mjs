import test from "node:test";
import assert from "node:assert/strict";

const model = await import("../src/lib/dashboardState.ts");

const base = {
  ok: true,
  run: { id: "run-1", status: "running" },
  trajectory: { groups: [], totalSteps: 0, truncated: false, phase: "Work" },
  needsYou: [], routing: null, receipt: null,
};

test("per-plug budget rows: sorted by resident, shares and budget use exact", () => {
  const v = model.normalizeDashboardState({ ...base, contextPlugs: {
    available: true, source: "manager",
    plugs: [
      { id: "memory", kind: "memory", enabled: true, residentTokens: 1000, budgetTokens: 4000, dedupedTokens: 250 },
      { id: "task", kind: "task", enabled: true, residentTokens: 3000, budgetTokens: 8000, dedupedTokens: 0 },
      { id: "docs", kind: "docs", enabled: false, residentTokens: 0, budgetTokens: 2000, dedupedTokens: 0 },
    ],
    capUsedPct: 12.5,
  }});
  assert.deepEqual(v.plugs.rows.map((r) => r.id), ["task", "memory", "docs"]);
  assert.equal(v.plugs.rows[0].sharePct, 75);
  assert.equal(v.plugs.rows[1].sharePct, 25);
  assert.equal(v.plugs.rows[0].budgetUsedPct, 37.5);
  assert.equal(v.plugs.rows[1].dedupedTokens, 250);
  assert.equal(v.plugs.rows[2].enabled, false);
  assert.equal(v.plugs.tokensRecorded, true);
});

test("journal plugs: null tokens stay unrecorded, never zero-filled shares", () => {
  const v = model.normalizeDashboardState({ ...base, contextPlugs: {
    available: true, source: "journal",
    plugs: [
      { id: "task", kind: null, enabled: true, residentTokens: null, budgetTokens: null, dedupedTokens: null },
      { id: "repo", kind: null, enabled: true, residentTokens: null, budgetTokens: null, dedupedTokens: null },
    ],
    capUsedPct: null,
  }});
  assert.equal(v.plugs.tokensRecorded, false);
  for (const r of v.plugs.rows) {
    assert.equal(r.residentTokens, null);
    assert.equal(r.budgetTokens, null);
    assert.equal(r.sharePct, null);
    assert.equal(r.budgetUsedPct, null);
  }
});

test("over-budget plug reports >100% verbatim, bar clamps separately", () => {
  const v = model.normalizeDashboardState({ ...base, contextPlugs: {
    available: true, source: "manager",
    plugs: [{ id: "tools", kind: "tools", enabled: true, residentTokens: 9000, budgetTokens: 8000, dedupedTokens: 0 }],
    capUsedPct: null,
  }});
  assert.equal(v.plugs.rows[0].budgetUsedPct, 112.5);
  assert.equal(v.plugs.rows[0].barPct, 100);
  assert.equal(v.plugs.rows[0].overBudget, true);
});
