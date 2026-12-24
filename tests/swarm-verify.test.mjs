import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const swarm = await import("../src/lib/swarm.ts");
const gate = await import("../src/lib/verifyGate.ts");
const autonomous = await import("../src/lib/autonomous.ts");

const impl = { profileId: "cheap", providerLabel: "Free", model: "small-model" };
const review = { profileId: "strong", providerLabel: "Strong", model: "big-model" };

/* ── planning / partitioning ── */

test("planSwarmGoal partitions 2–4 lanes with disjoint scopes and a dependent review lane", () => {
  for (const count of [2, 3, 4]) {
    const lanes = swarm.planSwarmGoal("Ship the thing", { laneCount: count, implementation: impl, review });
    assert.equal(lanes.length, count);
    assert.deepEqual(gate.findScopeOverlaps(lanes), [], `${count}-lane plan has no declared overlap`);
    const reviewLane = lanes.at(-1);
    assert.equal(reviewLane.kind, "review");
    assert.equal(reviewLane.model.model, "big-model");
    assert.deepEqual(reviewLane.dependsOn, lanes.slice(0, -1).map((l) => l.id));
    assert.ok(lanes.slice(0, -1).every((l) => l.model.model === "small-model"));
  }
  assert.equal(swarm.planSwarmGoal("x", { laneCount: 99, implementation: impl, review }).length, 4);
  assert.equal(swarm.planSwarmGoal("x", { laneCount: 1, implementation: impl, review }).length, 2);
  assert.throws(() => swarm.planSwarmGoal("  ", { implementation: impl, review }), /goal is required/);
});

test("normalizeLanePlans sanitizes scopes, dedupes ids, and rejects cycles/unsafe scopes", () => {
  // Astra W11: self/unknown dependencies are rejected explicitly, not filtered.
  assert.throws(
    () => swarm.normalizeLanePlans([{ id: "Core!", title: "Core", scope: ["src/lib/**"], dependsOn: ["core"] }, { id: "other", title: "Other", scope: ["tests/**"] }], { implementation: impl, review }),
    /self|depend/i,
  );
  assert.throws(
    () => swarm.normalizeLanePlans([{ id: "core", title: "Core", scope: ["tests/**"], dependsOn: ["missing"] }, { id: "other", title: "Other", scope: ["src/**"] }], { implementation: impl, review }),
    /unknown|missing|depend/i,
  );
  const lanes = swarm.normalizeLanePlans(
    [
      { id: "Core!", title: "Core", scope: ["src/lib/**", "../escape", "/abs", ".git/config", ".winkit/swarm/x"] },
      { id: "core", title: "Core again", scope: ["tests/**"] },
    ],
    { implementation: impl, review },
  );
  assert.equal(lanes[0].id, "core");
  assert.deepEqual(lanes[0].scope, ["src/lib/**"]);
  assert.deepEqual(lanes[0].dependsOn, []);
  assert.notEqual(lanes[1].id, "core");
  assert.deepEqual(lanes[1].dependsOn, []);
  assert.throws(
    () =>
      swarm.normalizeLanePlans(
        [
          { id: "a", scope: ["src/**"], dependsOn: ["b"] },
          { id: "b", scope: ["tests/**"], dependsOn: ["a"] },
        ],
        { implementation: impl, review },
      ),
    /cycle/,
  );
  assert.throws(() => swarm.normalizeLanePlans([{ id: "a", scope: ["src/**"] }], { implementation: impl, review }), /2–4 lanes/);
  assert.throws(
    () =>
      swarm.normalizeLanePlans(
        [
          { id: "a", scope: ["../only-escape"] },
          { id: "b", scope: ["tests/**"] },
        ],
        { implementation: impl, review },
      ),
    /ownership scope/,
  );
});

/* ── spec-lock overlap detection ── */

test("scope matching and overlap detection cover globs, prefixes, and escapes", () => {
  assert.equal(gate.pathInScope("src/lib/swarm.ts", "src/**"), true);
  assert.equal(gate.pathInScope("src/lib/swarm.ts", "src/lib/*.ts"), true);
  assert.equal(gate.pathInScope("src/lib/deep/swarm.ts", "src/lib/*.ts"), false);
  assert.equal(gate.pathInScope("tests/a.test.mjs", "src/**"), false);
  assert.equal(gate.scopesOverlap("src/**", "src/lib/*.ts"), true);
  assert.equal(gate.scopesOverlap("src/**", "tests/**"), false);
  assert.equal(gate.scopesOverlap("src/app/**", "src/app/api/**"), true);
  assert.equal(gate.scopesOverlap("README.md", "docs/**"), false);
  assert.deepEqual(gate.diffEscapesScope(["src/a.ts", "tests/a.mjs", "README.md"], ["src/**"]), ["README.md", "tests/a.mjs"]);
  const overlaps = gate.findScopeOverlaps([
    { id: "a", scope: ["src/**"] },
    { id: "b", scope: ["src/lib/**", "tests/**"] },
    { id: "c", scope: ["docs/**"] },
  ]);
  assert.deepEqual(overlaps, [{ lanes: ["a", "b"], scopes: ["src/**", "src/lib/**"] }]);
});

/* ── merge-order safety ── */

const lane = (id, over = {}) => ({
  id,
  title: id,
  brief: "",
  scope: [`${id}/**`],
  model: impl,
  dependsOn: [],
  kind: "implementation",
  status: "done",
  branch: `swarm/run/${id}`,
  worktreeRel: `.winkit/swarm/run/${id}`,
  daemonRunId: null,
  startedAt: null,
  finishedAt: null,
  elapsedMs: 0,
  diff: { files: [`${id}/a.ts`], insertions: 1, deletions: 0, dirty: false },
  gate: { status: "passed", attempts: 1, maxRetries: 2, checks: [], failure: null, repairPrompt: null },
  repairAttempts: 0,
  repairPrompt: null,
  scopeEscapes: [],
  commitSha: "abc",
  error: null,
  mergedAt: null,
  ...over,
});

test("planMerge orders dependencies first and blocks red gates, escapes, and actual overlap", () => {
  const ordered = swarm.planMerge([
    lane("review", { kind: "review", dependsOn: ["core", "ui"] }),
    lane("ui"),
    lane("core"),
  ]);
  assert.deepEqual(ordered.order, ["core", "ui", "review"]);
  assert.deepEqual(ordered.blockers, []);

  const red = swarm.planMerge([
    lane("core", { gate: { status: "blocked", attempts: 3, maxRetries: 2, checks: [], failure: null, repairPrompt: "fix" } }),
    lane("ui", { scopeEscapes: ["src/secret.ts"] }),
    lane("review", { dependsOn: ["core"] }),
  ]);
  assert.deepEqual(red.order, []);
  assert.ok(red.blockers.some((b) => b.laneId === "core" && /gate/.test(b.reason)));
  assert.ok(red.blockers.some((b) => b.laneId === "ui" && /escapes/.test(b.reason)));
  assert.ok(red.blockers.some((b) => b.laneId === "review" && /dependencies/.test(b.reason)));

  const overlapped = swarm.planMerge([
    lane("a", { diff: { files: ["src/shared.ts"], insertions: 1, deletions: 0, dirty: false } }),
    lane("b", { diff: { files: ["src/shared.ts"], insertions: 2, deletions: 0, dirty: false } }),
  ]);
  assert.deepEqual(overlapped.order, []);
  assert.deepEqual(overlapped.actualOverlaps, [{ file: "src/shared.ts", lanes: ["a", "b"] }]);
});

/* ── verify command auto-detection ── */

test("detectVerifyCommands reads package.json, Makefile, and pyproject in order, deduped", () => {
  const commands = gate.detectVerifyCommands({
    packageJson: JSON.stringify({ scripts: { build: "next build", test: "node --test", lint: "eslint .", typecheck: "tsc", dev: "next dev" } }),
    makefile: "test:\n\tpytest\ncheck: test\n.PHONY: test\n",
    pyproject: "[tool.pytest.ini_options]\n[tool.ruff]\n[tool.mypy]\n",
    lockfiles: ["package-lock.json"],
  });
  assert.deepEqual(
    commands.map((c) => c.label),
    ["npm run typecheck", "npm run lint", "npm test", "npm run build", "make test", "python -m mypy .", "python -m ruff check .", "python -m pytest"],
  );
  assert.ok(!commands.some((c) => c.label.includes("dev")), "arbitrary scripts never auto-run");
  assert.deepEqual(
    gate.detectVerifyCommands({ packageJson: { scripts: { test: "vitest" } }, lockfiles: ["pnpm-lock.yaml"] }).map((c) => c.label),
    ["pnpm run test"],
  );
  assert.deepEqual(gate.detectVerifyCommands({ packageJson: "not json" }), []);
  assert.deepEqual(gate.detectVerifyCommands({}), []);
});

/* ── bounded auto-repair gate ── */

test("runVerificationGate packages failures, repairs within budget, and blocks on exhaustion", async () => {
  const commands = gate.detectVerifyCommands({ packageJson: { scripts: { test: "node --test" } } });
  let runs = 0;
  const prompts = [];
  const repaired = await gate.runVerificationGate({
    cwd: "/tmp/repo",
    commands,
    goal: "Ship it",
    laneTitle: "Core",
    scope: ["src/**"],
    maxRetries: 2,
    exec: async () => (++runs < 3 ? { exitCode: 1, stderr: "AssertionError: boom\n at test" } : { exitCode: 0, stdout: "ok" }),
    repair: async (prompt, attempt) => prompts.push({ prompt, attempt }),
  });
  assert.equal(repaired.status, "passed");
  assert.equal(repaired.attempts, 3);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0].prompt, /Failing command: npm test \(exit 1\)/);
  assert.match(prompts[0].prompt, /AssertionError: boom/);
  assert.match(prompts[0].prompt, /ownership boundary is: src\/\*\*/);

  let exhaustedRuns = 0;
  const blocked = await gate.runVerificationGate({
    cwd: "/tmp/repo",
    commands,
    goal: "Ship it",
    laneTitle: "Core",
    scope: ["src/**"],
    maxRetries: 1,
    exec: async () => {
      exhaustedRuns++;
      return { exitCode: 2, stderr: "still broken" };
    },
    repair: async () => {},
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(exhaustedRuns, 2, "initial run + exactly one bounded repair retry");
  assert.equal(gate.gateCompletionDecision(blocked).canComplete, false);
  assert.equal(gate.gateCompletionDecision(null).canComplete, false);
  assert.equal(gate.gateCompletionDecision({ status: "no-checks" }).canComplete, true);

  const noChecks = await gate.runVerificationGate({
    cwd: "/tmp/repo",
    commands: [],
    goal: "x",
    laneTitle: "x",
    scope: [],
    exec: async () => ({ exitCode: 0 }),
  });
  assert.equal(noChecks.status, "no-checks");
  assert.ok(gate.trimErrorTrace("x".repeat(20_000)).length <= 6100);
});

/* ── autonomous completion gate wiring ── */

test("autonomous completion requires a passed verification gate", () => {
  const complete = { enabled: true, workspaceId: "default", status: "complete", cycle: 4 };
  assert.equal(autonomous.autonomousCompletionDecision(complete).canComplete, false);
  assert.match(autonomous.autonomousStatusLabel(complete), /verification pending/);
  const verified = { ...complete, verification: { status: "passed", attempts: 1, maxRetries: 2 } };
  assert.equal(autonomous.autonomousCompletionDecision(verified).canComplete, true);
  assert.match(autonomous.autonomousStatusLabel(verified), /complete · verified/);
  assert.deepEqual(autonomous.normalizeAutonomousVerifyGate({ maxRetries: 99 }), { enabled: true, maxRetries: 5 });
  assert.deepEqual(autonomous.normalizeAutonomousVerifyGate({ enabled: false, maxRetries: -1 }), { enabled: false, maxRetries: 0 });
});

/* ── real git worktree lifecycle ── */

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

test("coordinator creates worktrees, gates lane completion, merges in order, and cleans up", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-swarm-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "test@winkit.local"]);
  git(root, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.txt"), "base\n");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const coordinator = new swarm.SwarmCoordinator(root);
  const lanes = swarm.planSwarmGoal("Add feature", { laneCount: 2, implementation: impl, review });
  const run = await coordinator.create({ owner: "local", workspaceId: "default", goal: "Add feature", lanes });
  assert.equal(run.lanes.length, 2);
  for (const lane of run.lanes) {
    assert.ok(fs.existsSync(path.join(root, lane.worktreeRel, "package.json")), `${lane.id} worktree exists`);
    assert.equal(git(root, ["branch", "--list", lane.branch]).replace(/^[*+] /, ""), lane.branch);
  }
  assert.throws(() => coordinator.load(run.id, "someone-else"), /not found/);

  // Core lane writes inside its scope; gate passes; lane becomes done.
  const core = run.lanes.find((l) => l.id === "core");
  fs.writeFileSync(path.join(root, core.worktreeRel, "src", "feature.txt"), "feature\n");
  let next = await coordinator.completeLane(run.id, "local", "core");
  assert.equal(next.lanes.find((l) => l.id === "core").status, "done");
  assert.equal(next.lanes.find((l) => l.id === "core").gate.status, "passed");

  // Review lane escapes its scope: spec-lock blocks it before any commit.
  const reviewLane = run.lanes.find((l) => l.id === "review");
  fs.writeFileSync(path.join(root, reviewLane.worktreeRel, "src", "sneaky.txt"), "nope\n");
  next = await coordinator.completeLane(run.id, "local", "review");
  const blockedReview = next.lanes.find((l) => l.id === "review");
  assert.equal(blockedReview.status, "blocked-by-gate");
  assert.deepEqual(blockedReview.scopeEscapes, ["src/sneaky.txt"]);

  // Merge only the gate-passed lane; blocked lane and its worktree survive.
  next = await coordinator.merge(run.id, "local");
  assert.deepEqual(next.mergeReport.merged, ["core"]);
  assert.equal(next.status, "partial");
  assert.ok(fs.existsSync(path.join(root, "src", "feature.txt")), "merged file lands on main");
  assert.ok(!fs.existsSync(path.join(root, core.worktreeRel)), "merged worktree deleted");
  assert.equal(git(root, ["branch", "--list", core.branch]), "", "merged branch deleted");
  assert.ok(fs.existsSync(path.join(root, reviewLane.worktreeRel)), "unmerged lane preserved");

  // Fix the escape, complete review, merge the rest.
  fs.rmSync(path.join(root, reviewLane.worktreeRel, "src", "sneaky.txt"));
  fs.mkdirSync(path.join(root, reviewLane.worktreeRel, "tests"), { recursive: true });
  fs.writeFileSync(path.join(root, reviewLane.worktreeRel, "tests", "feature.test.txt"), "covered\n");
  next = await coordinator.completeLane(run.id, "local", "review");
  assert.equal(next.lanes.find((l) => l.id === "review").status, "done");
  next = await coordinator.merge(run.id, "local");
  assert.equal(next.status, "merged");
  assert.ok(fs.existsSync(path.join(root, "tests", "feature.test.txt")));
});

test("coordinator blocks a lane on a red gate with a bounded repair prompt", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-swarm-red-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "test@winkit.local"]);
  git(root, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"console.error('red gate');process.exit(1)\"" } }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  const coordinator = new swarm.SwarmCoordinator(root);
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Break it",
    lanes: swarm.planSwarmGoal("Break it", { laneCount: 2, implementation: impl, review }),
    maxVerifyRetries: 1,
  });
  const core = run.lanes[0];
  fs.mkdirSync(path.join(root, core.worktreeRel, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, core.worktreeRel, "src", "x.txt"), "x\n");
  const next = await coordinator.completeLane(run.id, "local", "core");
  const blocked = next.lanes.find((l) => l.id === "core");
  assert.equal(blocked.status, "blocked-by-gate");
  assert.equal(blocked.gate.status, "blocked");
  assert.match(blocked.repairPrompt, /red gate/);
  const merged = await coordinator.merge(run.id, "local");
  assert.deepEqual(merged.mergeReport.merged, [], "red-gate lane never merges");
});

test("coordinator accepts a workspace addressed through a symlink", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-swarm-link-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "test@winkit.local"]);
  git(root, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const link = root + "-link";
  try {
    fs.symlinkSync(root, link, "dir");
  } catch {
    t.skip("directory symlinks are unavailable on this platform");
    return;
  }
  // git rev-parse --show-toplevel reports the physical path; the workspace is
  // addressed through the link. A lexical comparison wrongly answers 409 here.
  const coordinator = new swarm.SwarmCoordinator(link);
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Work through a symlinked checkout",
    lanes: swarm.planSwarmGoal("Work through a symlinked checkout", { laneCount: 2, implementation: impl, review }),
  });
  assert.equal(run.lanes.length, 2);
  for (const lane of run.lanes) {
    assert.ok(fs.existsSync(path.join(link, lane.worktreeRel, "package.json")), `${lane.id} worktree exists through the link`);
  }
});

/* ── lane dependency provisioning ── */

function laneModulesRepo(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "test@winkit.local"]);
  git(root, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "left-pad"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
  return root;
}

// A gate check that behaves like a build: fails if dependencies escape the lane.
const IN_LANE_CHECK = `node -e "const fs=require('fs'),path=require('path');const m=fs.lstatSync('node_modules');if(m.isSymbolicLink())process.exit(3);const real=fs.realpathSync('node_modules');if(!real.startsWith(fs.realpathSync('.')+path.sep))process.exit(4);if(!fs.existsSync('node_modules/left-pad/index.js'))process.exit(5)"`;

test("lane dependencies are materialized inside the lane root, never a symlink", async () => {
  const root = laneModulesRepo("winkit-swarm-modules-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: IN_LANE_CHECK } }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const coordinator = new swarm.SwarmCoordinator(root);
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Build inside the lane",
    lanes: swarm.planSwarmGoal("Build inside the lane", { laneCount: 2, implementation: impl, review }),
  });
  const core = run.lanes[0];
  const laneDir = path.join(root, core.worktreeRel);
  // A lane from the symlink era must be migrated, not trusted.
  fs.symlinkSync(path.join(root, "node_modules"), path.join(laneDir, "node_modules"), "junction");

  const next = await coordinator.completeLane(run.id, "local", core.id);
  assert.equal(next.lanes.find((l) => l.id === core.id).gate.status, "passed", "build-like check resolves deps inside the lane");
  const laneModules = path.join(laneDir, "node_modules");
  assert.ok(fs.existsSync(laneModules));
  assert.ok(!fs.lstatSync(laneModules).isSymbolicLink(), "no symlink escapes the lane root");
  assert.equal(fs.readFileSync(path.join(laneModules, "left-pad", "index.js"), "utf8"), "module.exports = 1;\n");
  // The lane's copy is private: writes and chmods there must never reach the
  // workspace install (a hardlink fallback would share the inode).
  const rootDep = path.join(root, "node_modules", "left-pad", "index.js");
  const rootMode = fs.statSync(rootDep).mode;
  fs.writeFileSync(path.join(laneModules, "left-pad", "index.js"), "lane only\n");
  fs.chmodSync(path.join(laneModules, "left-pad", "index.js"), 0o600);
  assert.equal(fs.readFileSync(rootDep, "utf8"), "module.exports = 1;\n", "lane writes do not leak");
  assert.equal(fs.statSync(rootDep).mode, rootMode, "lane chmods do not leak");

  await coordinator.merge(run.id, "local");
  assert.ok(!fs.existsSync(laneDir), "merged lane and its provisioned deps are removed");
  assert.ok(fs.existsSync(path.join(root, "node_modules", "left-pad", "index.js")), "workspace install untouched");
});

test("provisioning falls back to a bounded install when cloning fails", async () => {
  const root = laneModulesRepo("winkit-swarm-install-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
  fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {} }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const calls = [];
  const coordinator = new swarm.SwarmCoordinator(root, {
    // The Node-native private-copy fallback (see provisionLaneModules) must fail
    // too, so this test keeps exercising the bounded-install fallback.
    copyModules: async () => false,
    exec: async (command, args, cwd) => {
      calls.push([command, ...args].join(" "));
      if (command === "cp") return { exitCode: 1, stdout: "", stderr: "clone unsupported" };
      if (command === "npm" && args[0] !== "test") {
        fs.mkdirSync(path.join(cwd, "node_modules"), { recursive: true });
        fs.writeFileSync(path.join(cwd, "node_modules", "installed.txt"), "ok\n");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: execFileSync(command, args, { cwd, encoding: "utf8" }), stderr: "" };
    },
  });
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Install fallback",
    lanes: swarm.planSwarmGoal("Install fallback", { laneCount: 2, implementation: impl, review }),
  });
  const core = run.lanes[0];
  const next = await coordinator.completeLane(run.id, "local", core.id);
  assert.equal(next.lanes.find((l) => l.id === core.id).gate.status, "passed");
  assert.ok(calls.some((c) => c.startsWith("cp ")), "clone attempted first");
  assert.ok(!calls.some((c) => c.startsWith("cp -al")), "never hardlinks the workspace install");
  assert.ok(calls.some((c) => c === "npm ci --no-audit --no-fund"), "bounded install fallback ran");
  assert.ok(fs.existsSync(path.join(root, core.worktreeRel, "node_modules", "installed.txt")), "install landed inside the lane");
});

test("a partial or stale lane tree is rebuilt instead of trusted", async () => {
  const root = laneModulesRepo("winkit-swarm-partial-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
  fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {} }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const coordinator = new swarm.SwarmCoordinator(root);
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Repair partial deps",
    lanes: swarm.planSwarmGoal("Repair partial deps", { laneCount: 2, implementation: impl, review }),
  });
  const core = run.lanes[0];
  const laneModules = path.join(root, core.worktreeRel, "node_modules");
  // A half-written tree that is older than the lane's lockfile.
  fs.mkdirSync(path.join(laneModules, "half"), { recursive: true });
  fs.writeFileSync(path.join(laneModules, "half", "junk.js"), "junk\n");
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(laneModules, past, past);
  fs.utimesSync(path.join(laneModules, "half"), past, past);
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(root, core.worktreeRel, "package-lock.json"), future, future);

  await coordinator.completeLane(run.id, "local", core.id);
  assert.ok(!fs.existsSync(path.join(laneModules, "half", "junk.js")), "stale partial tree was discarded");
  assert.ok(fs.existsSync(path.join(laneModules, "left-pad", "index.js")), "workspace install re-provisioned");
});

test("provisioning installs when the workspace has no node_modules but the lane has a lockfile", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-swarm-no-root-modules-"));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "test@winkit.local"]);
  git(root, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
  fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {} }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const calls = [];
  const coordinator = new swarm.SwarmCoordinator(root, {
    exec: async (command, args, cwd) => {
      calls.push([command, ...args].join(" "));
      if (command === "npm" && args[0] === "ci") {
        fs.mkdirSync(path.join(cwd, "node_modules"), { recursive: true });
        fs.writeFileSync(path.join(cwd, "node_modules", "installed.txt"), "ok\n");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: execFileSync(command, args, { cwd, encoding: "utf8" }), stderr: "" };
    },
  });
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Install without a workspace install",
    lanes: swarm.planSwarmGoal("Install without a workspace install", { laneCount: 2, implementation: impl, review }),
  });
  const core = run.lanes[0];
  await coordinator.completeLane(run.id, "local", core.id);
  assert.ok(calls.includes("npm ci --no-audit --no-fund"), "lockfile-backed install ran");
  assert.ok(fs.existsSync(path.join(root, core.worktreeRel, "node_modules", "installed.txt")), "install landed inside the lane");
});

test("cancelling a lane removes its provisioned dependencies but keeps the worktree", async () => {
  const root = laneModulesRepo("winkit-swarm-cancel-");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);

  const coordinator = new swarm.SwarmCoordinator(root);
  const run = await coordinator.create({
    owner: "local",
    workspaceId: "default",
    goal: "Cancel cleanup",
    lanes: swarm.planSwarmGoal("Cancel cleanup", { laneCount: 2, implementation: impl, review }),
  });
  const core = run.lanes[0];
  const laneDir = path.join(root, core.worktreeRel);
  await coordinator.completeLane(run.id, "local", core.id);
  assert.ok(fs.existsSync(path.join(laneDir, "node_modules")), "deps provisioned by completion");
  await coordinator.setLaneState(run.id, "local", core.id, "cancelled");
  assert.ok(!fs.existsSync(path.join(laneDir, "node_modules")), "cancelled lane's deps cleaned up");
  assert.ok(fs.existsSync(laneDir), "worktree preserved for inspection");
});
