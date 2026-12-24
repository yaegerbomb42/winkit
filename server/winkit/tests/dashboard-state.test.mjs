// Lane G: GET /dashboard/state contract — one owner-scoped call carrying
// grouped trajectory, needsYou, routing reason, receipt marks and real
// context plugs, all derived from journal/approval/multi-context evidence.
// Honesty: no invented routing reason, UNCERTAIN beats Verified, unknown
// cost stays null, foreign runs are never the caller's to see (route gate).
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildDashboardState,
  groupTrajectorySteps,
  needsYouFrom,
  routingFromFrames,
  receiptMarksFrom,
} from "../daemon/runs/dashboard-state.mjs";
import { createMultiContext, plugRunContexts } from "../daemon/runs/wiring.mjs";

const frames = [
  { seq: 1, t: 1000, type: "winkit", event: "run:started", runId: "run-1" },
  { seq: 2, t: 1100, type: "winkit", event: "brain:fallback", runId: "run-1", mode: "legacy", reason: "brain-fallback" },
  { seq: 3, t: 1200, type: "winkit", event: "run:multi_context", runId: "run-1", plugs: ["task", "repo", "tools"], turnTokens: 900, capTokens: 32000 },
  { seq: 4, t: 1300, type: "winkit", event: "model:attempt", attemptId: "a1", model: "pool-model", protocol: "openai" },
  { seq: 5, t: 1400, type: "assistant", message: { model: "pool-model", content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
  { seq: 6, t: 1500, type: "user", message: { content: [{ type: "tool_result", content: "42 passed" }] } },
  { seq: 7, t: 1600, type: "winkit", event: "checkpoint", sha: "abc123" },
  { seq: 8, t: 1700, type: "winkit", event: "run:context_receipt", receipt: { stage: "assembled" } },
  { seq: 9, t: 1800, type: "winkit", event: "verify", status: "passed" },
  { seq: 10, t: 1900, type: "result", result: "done", duration_ms: 900, num_turns: 1 },
];

const summary = {
  runId: "run-1", title: "Fix it", status: "done",
  startedAt: "2026-12-23T00:00:00.000Z", endedAt: "2026-12-23T00:01:00.000Z",
  durationMs: 60000, model: "pool-model", providerKind: "litellm-pool",
  context: { workspaceId: "default", sessionId: null, label: null, mode: "runner", isolation: "workspace" },
  detached: true, lastSeq: 10, inputTokens: 100, outputTokens: 20, cacheTokens: null,
  tokensUsed: 120, costUsd: null, contract: null, contractChecks: [],
};

test("grouped trajectory: consecutive Plan/Work/Checkpoint/Proof groups from replay steps", () => {
  const state = buildDashboardState({ workspaceId: "default", run: summary, frames,
    integrity: { ok: true, gaps: [], corrupt: null, truncatedTail: false, invalidAt: null, lastSeq: 10 },
    approvals: [], runs: [summary], contextPlugs: null, now: 2000 });
  const phases = state.trajectory.groups.map((g) => g.phase);
  assert.deepEqual(phases, ["Plan", "Work", "Checkpoint", "Proof"]);
  assert.equal(state.trajectory.totalSteps, state.trajectory.groups.reduce((n, g) => n + g.count, 0));
  assert.equal(state.trajectory.truncated, false);
  assert.equal(state.trajectory.phase, "Proof");
  for (const g of state.trajectory.groups) {
    assert.ok(g.fromSeq <= g.toSeq);
    assert.equal(g.steps.length, g.count);
    assert.ok(g.steps.every((s) => s.phase === g.phase && s.title && s.kind));
  }
  // Direct grouping is deterministic and caps honestly.
  const many = Array.from({ length: 500 }, (_, i) => ({ seq: i + 1, kind: "tool", title: "Bash", role: "engineers" }));
  const capped = groupTrajectorySteps(many, { maxSteps: 50 });
  assert.equal(capped.totalSteps, 500);
  assert.equal(capped.truncated, true);
  assert.equal(capped.omittedSteps, 450);
  assert.equal(capped.groups[0].steps.length, 50);
  assert.equal(capped.groups[0].fromSeq, 451);
});

test("needsYou: pending approvals + paused runs + human control only, with actions", () => {
  const needs = needsYouFrom({
    approvals: [
      { id: "aaaaaaaaaaaaaaaa", tool: "pr.merge", status: "pending", createdAt: "2026-12-23T01:00:00Z", runId: "run-1", reason: "merge gate" },
      { id: "bbbbbbbbbbbbbbbb", tool: "email.send", status: "approved", createdAt: "2026-12-23T00:00:00Z", runId: "run-1" },
    ],
    runs: [{ runId: "run-2", status: "paused", title: "Paused thing" }, { runId: "run-3", status: "running" }],
    hitl: { locked: true, lock: { since: "2026-12-23T02:00:00Z", by: "user" } },
  });
  assert.deepEqual(needs.map((n) => n.kind), ["approval", "paused-run", "human-control"]);
  assert.equal(needs[0].action.path, "/approvals/resolve");
  assert.equal(needs[0].action.body.id, "aaaaaaaaaaaaaaaa");
  assert.equal(needs[1].action.path, "/runs/run-2/resume");
  // Approval payloads never ride along.
  const withPayload = needsYouFrom({ approvals: [{ id: "cccccccccccccccc", tool: "x", status: "pending", inputFull: "SECRET", input: "SECRET2" }], runs: [] });
  assert.doesNotMatch(JSON.stringify(withPayload), /SECRET/);
});

test("routing reason: journal evidence only, never invented", () => {
  const routing = routingFromFrames(frames, summary);
  assert.equal(routing.model, "pool-model");
  assert.equal(routing.mode, "legacy");
  assert.equal(routing.reason, "brain-fallback");
  assert.equal(routing.source, "brain:fallback");
  assert.equal(routing.attempts.length, 1);
  assert.equal(routing.attempts[0].protocol, "openai");
  const bare = routingFromFrames([], summary);
  assert.equal(bare.model, "pool-model");
  assert.equal(bare.reason, null);
  assert.match(bare.note, /no routing reason recorded/);
  const outcome = routingFromFrames([
    { seq: 1, type: "winkit", event: "route:outcome", outcome: { model: "m2", outcome: "verified-success", attribution: "known" } },
  ], null);
  assert.equal(outcome.outcome.outcome, "verified-success");
  assert.equal(outcome.model, "m2");
});

test("receipt marks: integrity/verify/artifacts/context/cost with UNCERTAIN honesty", () => {
  const clean = receiptMarksFrom({ run: summary, frames,
    integrity: { ok: true, gaps: [] }, artifacts: [{ kind: "file", path: "a.js" }],
    verification: "verified" });
  assert.equal(clean.verdict, "Verified");
  const byId = Object.fromEntries(clean.marks.map((m) => [m.id, m.state]));
  assert.equal(byId["journal-integrity"], "pass");
  assert.equal(byId["verification"], "pass");
  assert.equal(byId["artifacts"], "pass");
  assert.equal(byId["context-receipt"], "pass");
  assert.equal(byId["cost"], "unknown"); // costUsd null is unknown, never $0/pass
  const gapped = receiptMarksFrom({ run: summary, frames,
    integrity: { ok: false, gaps: [{ from: 3, to: 4 }] }, artifacts: [], verification: "verified" });
  assert.equal(gapped.verdict, "UNCERTAIN");
  const running = receiptMarksFrom({ run: { ...summary, status: "running" }, frames: [],
    integrity: { ok: true, gaps: [] }, artifacts: [], verification: null });
  assert.equal(running.verdict, "Unverified");
});

test("contextPlugs: real plugged manager data; journal fallback after restart", () => {
  const mgr = createMultiContext({});
  const view = plugRunContexts(mgr, {
    task: "Fix the dashboard state contract",
    repo: [{ kind: "fact", key: "gw", text: "dashboard state lives in daemon runs" }],
    tools: ["bash grep test"],
  });
  const live = buildDashboardState({ workspaceId: "default", run: summary, frames,
    integrity: { ok: true, gaps: [] }, approvals: [], runs: [summary],
    contextPlugs: { available: true, ...view }, now: 2000 });
  assert.equal(live.contextPlugs.source, "manager");
  assert.deepEqual(live.contextPlugs.plugs.map((p) => p.id).sort(), ["repo", "task", "tools"]);
  assert.ok(live.contextPlugs.plugs.every((p) => p.pages >= 1 && p.residentTokens >= 0));
  assert.doesNotMatch(JSON.stringify(live.contextPlugs), /dashboard state lives/);
  // Manager empty (daemon restart): journal run:multi_context is the evidence.
  const cold = buildDashboardState({ workspaceId: "default", run: summary, frames,
    integrity: { ok: true, gaps: [] }, approvals: [], runs: [summary],
    contextPlugs: { available: true, plugs: [], turn: 0, turnCap: 32000, capUsedPct: 0 }, now: 2000 });
  assert.equal(cold.contextPlugs.source, "journal");
  assert.deepEqual(cold.contextPlugs.plugs.map((p) => p.id), ["task", "repo", "tools"]);
  assert.equal(cold.contextPlugs.plugs[0].pages, null);
  assert.equal(cold.contextPlugs.turnTokens.last, 900);
});

test("empty state is honest: no run, no invented groups/needs/routing", () => {
  const state = buildDashboardState({ workspaceId: "default", run: null, frames: [],
    integrity: null, approvals: [], runs: [], contextPlugs: null, now: 2000 });
  assert.equal(state.ok, true);
  assert.equal(state.run, null);
  assert.deepEqual(state.trajectory.groups, []);
  assert.deepEqual(state.needsYou, []);
  assert.equal(state.routing.model, null);
  assert.equal(state.receipt.verdict, "Unverified");
  assert.equal(state.contextPlugs.available, false);
});

test("route wiring: GET /dashboard/state is auth + owner scoped in the daemon", () => {
  const src = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  assert.match(src, /sub === "\/dashboard\/state" && req\.method === "GET"/);
  const at = src.indexOf('sub === "/dashboard/state"');
  const slice = src.slice(at, at + 2600);
  assert.match(slice, /effectiveNamespace\(auth, req\.headers\)/);
  assert.match(slice, /namespaceAllows\(/);
  assert.match(slice, /run not found/); // foreign runId: uniform 404, no existence leak
  assert.match(slice, /buildDashboardState\(/);
  assert.match(slice, /multiContextView\(/);
  assert.match(slice, /listApprovals\(/);
});
