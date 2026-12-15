import test from "node:test";
import assert from "node:assert/strict";

const client = await import("../src/lib/swarmClient.ts");
import { daemon } from "./helpers.mjs";

const lane = (id, over = {}) => ({
  id,
  title: `Lane ${id}`,
  brief: `do ${id}`,
  scope: [`src/${id}.ts`],
  model: { profileId: null, providerLabel: "P", model: "m1" },
  dependsOn: [],
  kind: "implementation",
  status: "queued",
  branch: `swarm/run-1/${id}`,
  worktreeRel: `.winkit/swarm/run-1/${id}`,
  daemonRunId: null,
  startedAt: null,
  finishedAt: null,
  elapsedMs: 0,
  diff: { files: [], insertions: 0, deletions: 0, dirty: false },
  gate: null,
  repairAttempts: 0,
  repairPrompt: null,
  scopeEscapes: [],
  commitSha: null,
  error: null,
  mergedAt: null,
  ...over,
});
const run = (lanes, over = {}) => ({
  id: "run-1",
  owner: "o",
  workspaceId: "default",
  goal: "ship it",
  targetBranch: "main",
  baseSha: "abc",
  status: "planned",
  maxVerifyRetries: 2,
  lanes,
  overlaps: [],
  mergeReport: null,
  createdAt: "",
  updatedAt: "",
  ...over,
});

test("dispatch body carries worktree isolation for the lane cwd", () => {
  const body = client.buildLaneRunBody({ provider: {} }, run([lane("a")]), lane("a"));
  assert.deepEqual(body.isolation, {
    kind: "worktree",
    cwd: "/workspace/.winkit/swarm/run-1/a",
    label: "swarm run-1 · a",
  });
  assert.match(body.prompt, /Ownership scope/);
  assert.match(body.prompt, /src\/a\.ts/);
});

test("scheduler respects cap, dependencies, and provider groups", () => {
  const lanes = [lane("a"), lane("b"), lane("c"), lane("d", { dependsOn: ["a"] })];
  const plan = client.planDispatch(run(lanes), { cap: 2, runningLaneIds: new Set(), sameModel: true });
  assert.deepEqual(plan.dispatch, ["a", "b"]);
  assert.equal(plan.states.get("c").state, "queued-cap");
  assert.equal(plan.states.get("d").state, "waiting-deps");

  const mixed = [
    lane("a"),
    lane("b", { model: { profileId: null, providerLabel: "P", model: "m2" } }),
  ];
  const grouped = client.planDispatch(run(mixed), { cap: 3, runningLaneIds: new Set(), sameModel: false });
  assert.deepEqual(grouped.dispatch, ["a"]);
  assert.equal(grouped.states.get("b").state, "queued-provider");
  assert.match(grouped.providerNote, /cannot run concurrently/);
  const same = client.planDispatch(run(mixed), { cap: 3, runningLaneIds: new Set(), sameModel: true });
  assert.deepEqual(same.dispatch, ["a", "b"]);

  const depFailed = client.planDispatch(
    run([lane("a", { status: "failed" }), lane("d", { dependsOn: ["a"] })]),
    { cap: 3, runningLaneIds: new Set(), sameModel: true },
  );
  assert.equal(depFailed.states.get("d").state, "blocked");
});

test("dispatcher runs lanes concurrently, gates, repairs, and survives a lane failure", async () => {
  let current = run([lane("a"), lane("b"), lane("c", { dependsOn: ["a"] })]);
  const started = [];
  const statuses = new Map();
  let maxConcurrent = 0;
  const deps = {
    swarmAction: async (runId, action, laneId, extra = {}) => {
      const l = current.lanes.find((x) => x.id === laneId);
      if (action === "dispatch") {
        l.status = "running";
        l.daemonRunId = extra.daemonRunId;
        if (extra.repair) { l.repairAttempts++; l.repairPrompt = null; }
      } else if (action === "complete") {
        if (laneId === "a" && l.repairAttempts === 0) {
          l.status = "blocked-by-gate";
          l.repairPrompt = "fix the test";
          l.error = "verification gate failed";
        } else {
          l.status = "done";
          l.error = null;
        }
        l.daemonRunId = null;
      } else if (action === "fail") {
        l.status = "failed";
        l.error = extra.error;
        l.daemonRunId = null;
      } else if (action === "cancel") {
        l.status = "cancelled";
        l.daemonRunId = null;
      }
      return current;
    },
    startRun: async (body) => {
      const id = `daemon-${started.length + 1}`;
      started.push({ id, body });
      statuses.set(id, "running");
      maxConcurrent = Math.max(maxConcurrent, [...statuses.values()].filter((s) => s === "running").length);
      return { ok: true, status: 202, runId: id };
    },
    runStatus: async (runId) => ({ status: statuses.get(runId) || "completed" }),
    stopRun: async () => {},
    sleep: async () => {
      // Each poll tick completes the oldest running daemon run; lane b fails.
      const first = [...statuses.entries()].find(([, s]) => s === "running");
      if (first) statuses.set(first[0], first[0] === "daemon-2" ? "error" : "completed");
    },
  };
  const d = new client.SwarmDispatcher(current, { provider: {} }, deps, { cap: 2, pollMs: 1 });
  const snap = await d.runToCompletion();
  assert.equal(maxConcurrent, 2, "two lanes were genuinely concurrent");
  assert.ok(started.every((s) => s.body.isolation.kind === "worktree"));
  assert.equal(new Set(started.map((s) => s.body.isolation.cwd)).size, 3, "one cwd per lane (repair reuses its lane worktree)");
  const byId = Object.fromEntries(snap.lanes.map((l) => [l.laneId, l]));
  assert.equal(byId.a.state, "done", "gate repair redispatched and completed");
  assert.equal(byId.b.state, "failed", "lane failure isolated");
  assert.equal(byId.c.state, "done", "dependent lane ran after its dependency");
  assert.ok(started.some((s) => /Repair required/.test(s.body.prompt)), "repair prompt carried");
});

test("workspace-busy 409 waits with honest state, then dispatches", async () => {
  let current = run([lane("a")]);
  let starts = 0;
  const snaps = [];
  const deps = {
    swarmAction: async (runId, action, laneId, extra = {}) => {
      const l = current.lanes[0];
      if (action === "dispatch") { l.status = "running"; l.daemonRunId = extra.daemonRunId; }
      if (action === "complete") { l.status = "done"; l.daemonRunId = null; }
      if (action === "fail") { l.status = "failed"; l.error = extra.error; }
      return current;
    },
    startRun: async () => {
      starts++;
      if (starts <= 2) return { ok: false, status: 409, code: "workspace-busy", error: "a workspace run is active" };
      return { ok: true, status: 202, runId: "daemon-1" };
    },
    runStatus: async () => ({ status: "completed" }),
    stopRun: async () => {},
    sleep: async () => {},
    onSnapshot: (s) => snaps.push(s),
  };
  const d = new client.SwarmDispatcher(current, {}, deps, { cap: 3, pollMs: 1 });
  const snap = await d.runToCompletion();
  assert.equal(snap.lanes[0].state, "done");
  assert.ok(snaps.some((s) => /workspace run is active/.test(s.lanes[0].note)), "waiting state surfaced");
});

test("per-lane stop cancels only that lane", async () => {
  let current = run([lane("a"), lane("b")]);
  const stopped = [];
  const deps = {
    swarmAction: async (runId, action, laneId, extra = {}) => {
      const l = current.lanes.find((x) => x.id === laneId);
      if (action === "dispatch") { l.status = "running"; l.daemonRunId = extra.daemonRunId; }
      if (action === "cancel") { l.status = "cancelled"; l.daemonRunId = null; }
      if (action === "complete") { l.status = "done"; l.daemonRunId = null; }
      return current;
    },
    startRun: async (body) => ({ ok: true, status: 202, runId: `daemon-${body.isolation.cwd.split("/").pop()}` }),
    runStatus: async () => ({ status: "running" }),
    stopRun: async (id) => stopped.push(id),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2))),
  };
  const d = new client.SwarmDispatcher(current, {}, deps, { cap: 2, pollMs: 1 });
  const done = d.runToCompletion();
  await new Promise((r) => setTimeout(r, 10));
  await d.stopLane("a");
  assert.deepEqual(stopped, ["daemon-a"]);
  d.stop();
  await done.catch(() => {});
});

test("verifyGate config normalization mirrors the client", () => {
  assert.deepEqual(daemon.normalizeAutonomousVerifyGate({}), { enabled: true, maxRetries: 2 });
  assert.deepEqual(daemon.normalizeAutonomousVerifyGate({ enabled: false, maxRetries: 99 }), { enabled: false, maxRetries: 5 });
  assert.deepEqual(daemon.normalizeAutonomousVerifyGate({ maxRetries: -1 }), { enabled: true, maxRetries: 0 });
});

test("completion gate: failed check blocks, repair budget exhausts to pause", async () => {
  const journal = [];
  const engine = {
    verifyGate: { enabled: true, maxRetries: 1 },
    verifyGateAttempts: 0,
    verification: null,
    deps: { verifyCompletion: async () => ({ status: "failed", failure: { label: "npm test", output: "boom" } }) },
    journal: (e) => journal.push(e),
  };
  assert.equal(await daemon.applyCompletionVerifyGate(engine), "repair");
  assert.equal(engine.verifyGateAttempts, 1);
  assert.equal(await daemon.applyCompletionVerifyGate(engine), "exhausted");
  assert.equal(engine.verification.status, "failed");
  assert.match(daemon.verifyGateBlockerText(engine.verification), /npm test/);

  const passing = { ...engine, verifyGateAttempts: 0, deps: { verifyCompletion: async () => ({ status: "passed" }) } };
  assert.equal(await daemon.applyCompletionVerifyGate(passing), "complete");
  const noChecks = { ...engine, deps: { verifyCompletion: async () => ({ status: "no-checks" }) } };
  assert.equal(await daemon.applyCompletionVerifyGate(noChecks), "complete");
  const disabled = { ...engine, verifyGate: { enabled: false, maxRetries: 2 }, deps: { verifyCompletion: async () => ({ status: "failed" }) } };
  assert.equal(await daemon.applyCompletionVerifyGate(disabled), "complete");
});

test("supervisor honors verifyGate: COMPLETE claim on red checks does not complete", async () => {
  let state = "";
  const sup = new daemon.AutonomousSupervisor({
    workspaceId: "default",
    objective: "ship",
    config: { cooldownMs: 0, maxNoProgressCycles: 10 },
    verifyGate: { enabled: true, maxRetries: 0 },
    deps: {
      runCycle: async () => {
        state = "# Autonomous State\n## Status\nSTATUS: COMPLETE\n";
        return { status: "completed", text: "done", tokens: 1, costUsd: 0, filesChanged: 1, toolErrors: [] };
      },
      readState: () => state || null,
      writeState: (md) => { state = md; },
      appendJournal: () => {},
      verifyCompletion: async () => ({ status: "failed", failure: { label: "npm test", output: "red" } }),
      persist: () => {},
      ensureVm: async () => true,
      stopCycle: () => {},
      onEvent: () => {},
      sleep: async () => {},
    },
  });
  await sup.start();
  assert.equal(sup.status, "paused");
  assert.equal(sup.pauseReason, "needs-input");
  assert.equal(sup.verification.status, "failed");
  assert.match(state, /STATUS: IN_PROGRESS/);
  assert.match(state, /verification gate failed/);
});
