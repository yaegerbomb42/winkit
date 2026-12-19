import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const swarm = await import("../src/lib/swarm.ts");
const client = await import("../src/lib/swarmClient.ts");

const impl = { profileId: "p1", providerLabel: "P", model: "m1" };
const review = { profileId: "p2", providerLabel: "P", model: "m2" };
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function makeRepo(checkBody) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-swarm-int-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "test@winkit.local"]);
  git(root, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.txt"), "0\n");
  fs.writeFileSync(path.join(root, "src", "b.txt"), "0\n");
  fs.writeFileSync(path.join(root, "check.cjs"), checkBody);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  return root;
}

const twoLanes = () =>
  swarm.normalizeLanePlans(
    [
      { id: "a", title: "A", scope: ["src/a.txt"] },
      { id: "b", title: "B", scope: ["src/b.txt"] },
    ],
    { implementation: impl, review },
  );

test("Git-backed swarm checks retain safe Git config and strip credential config", async () => {
  const root = makeRepo(`
    if (
      process.env.GIT_CONFIG_COUNT !== "1" ||
      process.env.GIT_CONFIG_KEY_0 !== "safe.directory" ||
      process.env.GIT_CONFIG_VALUE_0 !== "*" ||
      Object.keys(process.env).some((key) => /^GIT_CONFIG_(KEY|VALUE)_1$/i.test(key))
    ) process.exit(1);
  `);
  const previous = new Map(Object.entries(process.env).filter(([key]) => /^GIT_CONFIG_/i.test(key)));
  try {
    for (const key of Object.keys(process.env)) {
      if (/^GIT_CONFIG_/i.test(key)) delete process.env[key];
    }
    process.env.GIT_CONFIG_COUNT = "2";
    process.env.GIT_CONFIG_KEY_0 = "safe.directory";
    process.env.GIT_CONFIG_VALUE_0 = "*";
    process.env.GIT_CONFIG_KEY_1 = "http.extraheader";
    process.env.GIT_CONFIG_VALUE_1 = "Authorization: Bearer host-secret";

    const coordinator = new swarm.SwarmCoordinator(root);
    const run = await coordinator.create({
      owner: "local",
      workspaceId: "default",
      goal: "Check Git config handling",
      lanes: twoLanes(),
    });
    const lane = run.lanes[0];
    fs.writeFileSync(path.join(root, lane.worktreeRel, "src", "a.txt"), "1\n");
    const completed = await coordinator.completeLane(run.id, "local", lane.id);
    assert.equal(completed.lanes.find((candidate) => candidate.id === lane.id).status, "done");
  } finally {
    for (const key of Object.keys(process.env)) {
      if (/^GIT_CONFIG_/i.test(key)) delete process.env[key];
    }
    for (const [key, value] of previous) process.env[key] = value;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function completedRun(root, aVal, bVal) {
  const coordinator = new swarm.SwarmCoordinator(root);
  const run = await coordinator.create({ owner: "local", workspaceId: "default", goal: "g", lanes: twoLanes() });
  for (const [id, file, val] of [["a", "a.txt", aVal], ["b", "b.txt", bVal]]) {
    const lane = run.lanes.find((l) => l.id === id);
    fs.writeFileSync(path.join(root, lane.worktreeRel, "src", file), `${val}\n`);
    const next = await coordinator.completeLane(run.id, "local", id);
    assert.equal(next.lanes.find((l) => l.id === id).status, "done", `lane ${id} gate passes alone`);
    assert.ok(next.lanes.find((l) => l.id === id).commitSha, "gate bound to a commit SHA");
  }
  return { coordinator, run };
}

test("duplicate lane ids get bounded suffixes; unknown/self deps are rejected", () => {
  const lanes = swarm.normalizeLanePlans(
    [
      { id: "core", scope: ["src/**"] },
      { id: "core", scope: ["tests/**"] },
      { id: "core-2", scope: ["docs/**"] },
      { id: "core", scope: ["public/**"] },
    ],
    { implementation: impl, review },
  );
  assert.deepEqual(lanes.map((l) => l.id), ["core", "core-2", "core-2-2", "core-3"]);
  assert.throws(
    () => swarm.normalizeLanePlans([{ id: "a", scope: ["src/**"], dependsOn: ["a"] }, { id: "b", scope: ["tests/**"] }], { implementation: impl, review }),
    /depends on itself/,
  );
  assert.throws(
    () => swarm.normalizeLanePlans([{ id: "a", scope: ["src/**"], dependsOn: ["nope"] }, { id: "b", scope: ["tests/**"] }], { implementation: impl, review }),
    /unknown lane/,
  );
});

test("planMerge dependency closure blocks downstream of a failed grandparent in any order", () => {
  const lane = (id, over = {}) => ({
    id, title: id, brief: "", scope: [`${id}/**`], model: impl, dependsOn: [], kind: "implementation",
    status: "done", branch: `swarm/r/${id}`, worktreeRel: `.winkit/swarm/r/${id}`, daemonRunId: null,
    startedAt: null, finishedAt: null, elapsedMs: 0,
    diff: { files: [`${id}/a.ts`], insertions: 1, deletions: 0, dirty: false },
    gate: { status: "passed", attempts: 1, maxRetries: 2, checks: [], failure: null, repairPrompt: null },
    repairAttempts: 0, repairPrompt: null, scopeEscapes: [], commitSha: "a".repeat(40), error: null, mergedAt: null,
    ...over,
  });
  // Child first, parent second, failed grandparent last: single-pass closure
  // would wrongly keep the child eligible.
  const plan = swarm.planMerge([
    lane("child", { dependsOn: ["parent"] }),
    lane("parent", { dependsOn: ["grand"] }),
    lane("grand", { status: "failed", gate: null }),
  ]);
  assert.deepEqual(plan.order, []);
  assert.ok(plan.blockers.some((b) => b.laneId === "child" && /dependencies/.test(b.reason)));
  assert.ok(plan.blockers.some((b) => b.laneId === "parent" && /dependencies/.test(b.reason)));
});

test("integration: individually green lanes whose combination fails never touch the target", async () => {
  const root = makeRepo(
    "const fs=require('fs');const v=f=>Number(fs.readFileSync(f,'utf8'))||0;process.exit(v('src/a.txt')+v('src/b.txt')<=10?0:1);\n",
  );
  const targetBefore = git(root, ["rev-parse", "HEAD"]);
  const { coordinator, run } = await completedRun(root, 8, 8);
  const next = await coordinator.merge(run.id, "local");
  assert.deepEqual(next.mergeReport.merged, []);
  assert.equal(next.mergeReport.integration.outcome, "gate-failed");
  assert.equal(git(root, ["rev-parse", "HEAD"]), targetBefore, "target unchanged after failed integration");
  assert.equal(fs.readFileSync(path.join(root, "src", "a.txt"), "utf8"), "0\n");
  for (const lane of next.lanes) {
    assert.equal(lane.status, "done", "lanes preserved");
    assert.ok(fs.existsSync(path.join(root, lane.worktreeRel)), "lane worktree preserved");
  }
  assert.ok(!fs.existsSync(next.mergeReport.integration.worktree), "integration worktree cleaned up");
});

test("integration: successful combined gate fast-forwards target with verified SHAs", async () => {
  const root = makeRepo("process.exit(0);\n");
  const { coordinator, run } = await completedRun(root, 3, 4);
  const verified = Object.fromEntries(run.lanes.map((l) => [l.id, coordinator.load(run.id, "local").lanes.find((x) => x.id === l.id).commitSha]));
  const next = await coordinator.merge(run.id, "local");
  assert.equal(next.status, "merged");
  assert.deepEqual(next.mergeReport.merged.sort(), ["a", "b"]);
  assert.equal(next.mergeReport.integration.outcome, "merged");
  assert.deepEqual(
    Object.fromEntries(next.mergeReport.integration.laneShas.map((x) => [x.laneId, x.sha])),
    verified,
    "integration combined exactly the gate-verified SHAs",
  );
  assert.equal(fs.readFileSync(path.join(root, "src", "a.txt"), "utf8"), "3\n");
  assert.equal(fs.readFileSync(path.join(root, "src", "b.txt"), "utf8"), "4\n");
  for (const lane of next.lanes) assert.ok(!fs.existsSync(path.join(root, lane.worktreeRel)));
});

test("merge rejects lanes whose HEAD advanced or tree went dirty after verification", async () => {
  const root = makeRepo("process.exit(0);\n");
  const { coordinator, run } = await completedRun(root, 1, 1);
  const targetBefore = git(root, ["rev-parse", "HEAD"]);
  const laneA = run.lanes.find((l) => l.id === "a");
  const dirA = path.join(root, laneA.worktreeRel);
  fs.writeFileSync(path.join(dirA, "src", "a.txt"), "99\n");
  git(dirA, ["commit", "-qam", "unverified advance"]);
  const laneB = run.lanes.find((l) => l.id === "b");
  fs.writeFileSync(path.join(root, laneB.worktreeRel, "src", "b.txt"), "dirty\n");
  const next = await coordinator.merge(run.id, "local");
  assert.deepEqual(next.mergeReport.merged, []);
  assert.ok(next.mergeReport.blocked.some((b) => b.laneId === "a" && /gate-verified/.test(b.reason)));
  assert.ok(next.mergeReport.blocked.some((b) => b.laneId === "b" && /dirty/.test(b.reason)));
  assert.equal(git(root, ["rev-parse", "HEAD"]), targetBefore);
});

test("failed git inspection is an error, never a clean tree", async () => {
  const root = makeRepo("process.exit(0);\n");
  const failing = new swarm.SwarmCoordinator(root, {
    exec: async (command, args, cwd) => {
      if (command === "git" && args[0] === "status") return { exitCode: 128, stdout: "", stderr: "fatal: boom" };
      const { execFile } = await import("node:child_process");
      return new Promise((resolve) =>
        execFile(command, args, { cwd }, (err, stdout, stderr) =>
          resolve({ exitCode: err ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }),
        ),
      );
    },
  });
  await assert.rejects(
    () => failing.create({ owner: "local", workspaceId: "default", goal: "g", lanes: twoLanes() }),
    /git status failed/,
  );
});

/* ── dispatch client ── */

const lane = (id, over = {}) => ({
  id, title: id, brief: "b", scope: [`src/${id}.ts`],
  model: { profileId: "p1", providerLabel: "P", model: "m1" },
  dependsOn: [], kind: "implementation", status: "queued",
  branch: `swarm/r/${id}`, worktreeRel: `.winkit/swarm/r/${id}`,
  daemonRunId: null, startedAt: null, finishedAt: null, elapsedMs: 0,
  diff: { files: [], insertions: 0, deletions: 0, dirty: false },
  gate: null, repairAttempts: 0, repairPrompt: null, scopeEscapes: [],
  commitSha: null, error: null, mergedAt: null, ...over,
});
const runOf = (lanes) => ({
  id: "r", owner: "o", workspaceId: "default", goal: "g", targetBranch: "main",
  baseSha: "x", status: "running", maxVerifyRetries: 2, lanes, overlaps: [],
  mergeReport: null, createdAt: "", updatedAt: "",
});

test("sameModel=false materializes lane profile/model; missing profile surfaces", () => {
  const body = client.buildLaneRunBody(
    { provider: { profileId: "active", model: "base", apiKey: "secret" } },
    runOf([]),
    lane("a", { model: { profileId: "p9", providerLabel: "Q", model: "m9" } }),
    null,
    { sameModel: false, knownProfileIds: new Set(["p9"]) },
  );
  assert.equal(body.provider.profileId, "p9");
  assert.equal(body.provider.model, "m9");
  assert.equal(body.provider.apiKey, "");
  assert.throws(
    () => client.buildLaneRunBody({}, runOf([]), lane("a", { model: { profileId: null, providerLabel: "Q", model: "m9" } }), null, { sameModel: false }),
    /no provider profile/,
  );
  assert.throws(
    () => client.buildLaneRunBody({}, runOf([]), lane("a"), null, { sameModel: false, knownProfileIds: new Set(["other"]) }),
    /not configured/,
  );
  const same = client.buildLaneRunBody({ provider: { profileId: "active" } }, runOf([]), lane("a"), null, { sameModel: true });
  assert.equal(same.provider.profileId, "active", "sameModel inherits selection");
});

test("reload reconciles persisted running lanes instead of redispatching", async () => {
  const current = runOf([lane("a", { status: "running", daemonRunId: "d1" }), lane("b")]);
  const started = [];
  const actions = [];
  const deps = {
    swarmAction: async (runId, action, laneId) => {
      actions.push([action, laneId]);
      const l = current.lanes.find((x) => x.id === laneId);
      if (action === "complete") l.status = "done";
      if (action === "dispatch") l.status = "running";
      return current;
    },
    startRun: async () => { started.push(1); return { ok: true, status: 200, runId: "d2" }; },
    runStatus: async (id) => ({ status: "completed" }),
    stopRun: async () => {},
    sleep: async () => {},
  };
  const d = new client.SwarmDispatcher(current, {}, deps, { cap: 2, pollMs: 1 });
  await d.runToCompletion();
  assert.equal(started.length, 1, "only the queued lane dispatched; persisted lane reconciled");
  assert.ok(actions.some(([a, l]) => a === "complete" && l === "a"));
});

test("unavailable daemon status is bounded and never redispatched; cancel is targeted", async () => {
  const current = runOf([lane("a", { status: "running", daemonRunId: "d1" })]);
  let starts = 0;
  const deps = {
    swarmAction: async (runId, action, laneId, extra) => {
      const l = current.lanes.find((x) => x.id === laneId);
      if (action === "fail") { l.status = "failed"; l.error = extra.error; }
      return current;
    },
    startRun: async () => { starts++; return { ok: true, status: 200, runId: "dX" }; },
    runStatus: async () => null,
    stopRun: async () => {},
    sleep: async () => {},
  };
  const d = new client.SwarmDispatcher(current, {}, deps, { cap: 2, pollMs: 1, maxStatusMisses: 3 });
  const snap = await d.runToCompletion();
  assert.equal(starts, 0);
  assert.equal(current.lanes[0].status, "failed");
  assert.match(current.lanes[0].error, /not redispatched/);
  assert.equal(snap.finished, true);

  const stopped = [];
  const current2 = runOf([lane("a", { status: "running", daemonRunId: "d1" }), lane("b", { status: "running", daemonRunId: "d2" })]);
  const d2 = new client.SwarmDispatcher(current2, {}, {
    ...deps,
    swarmAction: async (runId, action, laneId) => {
      const l = current2.lanes.find((x) => x.id === laneId);
      if (action === "cancel") l.status = "cancelled";
      return current2;
    },
    stopRun: async (id) => stopped.push(id),
  }, { cap: 2, pollMs: 1 });
  await d2.stopLane("a");
  assert.deepEqual(stopped, ["d1"], "only the targeted run stops");
});

test("dispatch persistence failure stops the orphaned launched run", async () => {
  const current = runOf([lane("a"), lane("b", { dependsOn: ["a"] })]);
  const stopped = [];
  let dispatchCalls = 0;
  const deps = {
    swarmAction: async (runId, action, laneId) => {
      if (action === "dispatch") { dispatchCalls++; throw new Error("disk full"); }
      const l = current.lanes.find((x) => x.id === laneId);
      if (action === "fail") l.status = "failed";
      return current;
    },
    startRun: async () => ({ ok: true, status: 200, runId: "orphan" }),
    runStatus: async () => ({ status: "running" }),
    stopRun: async (id) => stopped.push(id),
    sleep: async () => {},
  };
  const d = new client.SwarmDispatcher(current, {}, deps, { cap: 2, pollMs: 1 });
  await d.runToCompletion();
  assert.equal(dispatchCalls, 2, "one retry");
  assert.deepEqual(stopped, ["orphan"]);
  assert.equal(current.lanes[0].status, "failed");
});
