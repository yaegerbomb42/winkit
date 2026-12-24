import test from "node:test";
import assert from "node:assert/strict";

const model = await import("../src/lib/dashboardState.ts");

const payload = {
  ok: true, version: 1, generatedAt: "2026-12-24T06:24:00Z", workspaceId: "default",
  run: { id: "run-1", status: "running" },
  trajectory: {
    groups: [
      { phase: "Plan", fromSeq: 1, toSeq: 4, count: 4, steps: [] },
      { phase: "Work", fromSeq: 5, toSeq: 304, count: 300, steps: [] },
    ],
    totalSteps: 412, omittedSteps: 108, truncated: true, phase: "Work", lanes: [],
  },
  needsYou: [
    { kind: "approval", id: "a1", runId: "run-1", tool: "pr.merge", reason: "merge gate", createdAt: "x",
      action: { method: "POST", path: "/approvals/resolve", body: { id: "a1", secret: "nope" }, decisions: ["approve", "deny"] } },
    { kind: "human-control", id: "hitl", since: "x", by: "user", action: { method: "POST", path: "/hitl/resume", body: {} } },
  ],
  routing: { model: "glm-4.5-flash", providerKind: "zai", mode: "brain", reason: null,
    source: null, note: "no routing reason recorded in journal", attempts: [], outcome: null },
  receipt: { verdict: "UNCERTAIN",
    marks: [
      { id: "journal-integrity", label: "Journal integrity", state: "uncertain", note: "gap at seq 9" },
      { id: "cost", label: "Cost", state: "unknown", note: null },
    ],
    artifacts: [{ kind: "file", path: "src/a.ts", tool: "Write", firstSeq: 5, lastSeq: 5, edits: 1 }],
    replayPath: "/runs/run-1/replay", streamPath: "/runs/run-1/stream" },
  contextPlugs: { available: true, source: "journal",
    plugs: [
      { id: "task", kind: "task", priority: 10, enabled: true, pages: null, residentTokens: 900, budgetTokens: 8000 },
      { id: "memory", kind: "memory", priority: 5, enabled: false, pages: null, residentTokens: 0, budgetTokens: 4000 },
    ],
    turn: 3, turnCap: 32000, capUsedPct: 2.8, turnTokens: { last: 900, max: 900, avg: 900 }, savedVsNaivePct: null },
};

test("normalizes the contract into a strip view, verbatim honesty", () => {
  const v = model.normalizeDashboardState(payload);
  assert.equal(v.hasRun, true);
  assert.equal(v.phase, "Work");
  assert.deepEqual(v.groups, [{ phase: "Plan", count: 4 }, { phase: "Work", count: 300 }]);
  // Truncation is said out loud, never rendered as the whole run.
  assert.match(v.truncatedLabel, /last 304 of 412/);
  // Null routing reason renders the daemon note, never an invented why.
  assert.equal(v.routing.model, "glm-4.5-flash");
  assert.equal(v.routing.line, "no routing reason recorded in journal");
  // UNCERTAIN and unknown-cost survive verbatim (never $0, never Verified).
  assert.equal(v.receipt.verdict, "UNCERTAIN");
  assert.equal(v.receipt.marks[1].state, "unknown");
  assert.equal(v.receipt.artifactsCount, 1);
  // Journal-sourced plugs: ids/tokens are evidence, pages stay unclaimed.
  assert.equal(v.plugs.sourceLabel, "from journal (daemon restarted)");
  assert.equal(v.plugs.enabled, 1);
  assert.equal(v.plugs.total, 2);
  assert.equal(v.plugs.residentTokens, 900);
});

test("needsYou strips action bodies — no approval payload reaches the view", () => {
  const v = model.normalizeDashboardState(payload);
  assert.equal(v.needsYou.length, 2);
  assert.equal(v.needsYou[0].label, "Approval · pr.merge");
  assert.equal(v.needsYou[0].detail, "merge gate");
  assert.equal(v.needsYou[1].label, "You have control");
  assert.ok(!JSON.stringify(v).includes("secret"));
  assert.ok(!JSON.stringify(v).includes("/approvals/resolve"));
});

test("recorded routing reason renders verbatim with its source", () => {
  const v = model.normalizeDashboardState({ ...payload,
    routing: { ...payload.routing, reason: "brain-fallback", source: "brain:fallback", note: null } });
  assert.equal(v.routing.line, "brain-fallback");
  assert.equal(v.routing.source, "brain:fallback");
});

test("empty workspace is a real empty state, garbage is null", () => {
  const v = model.normalizeDashboardState({ ok: true, run: null,
    trajectory: { groups: [], totalSteps: 0, omittedSteps: 0, truncated: false, phase: null },
    needsYou: [], routing: null, receipt: null, contextPlugs: { available: false, source: "none", plugs: [] } });
  assert.equal(v.hasRun, false);
  assert.equal(v.routing, null);
  assert.equal(v.receipt, null);
  assert.equal(v.truncatedLabel, null);
  assert.equal(model.normalizeDashboardState(null), null);
  assert.equal(model.normalizeDashboardState({ ok: false }), null);
  assert.equal(model.normalizeDashboardState("nope"), null);
});

test("hosted path is the daemon route, local keeps /api", () => {
  assert.equal(model.dashboardStatePath(true), "/winkit/dashboard/state");
  assert.equal(model.dashboardStatePath(false), "/api/dashboard/state");
});
