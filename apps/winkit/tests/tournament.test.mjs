import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { tmp } from "./helpers.mjs";
import * as T from "../src/lib/tournament.ts";

test("constraint prompts", () => {
  const bet = { id: "b1", title: "t", summary: "s", impact: 5, novelty: 5, complexity: 3, preMortem: "r" };
  for (const n of ["A", "B", "C"]) {
    const p = T.constraintPrompt(n, bet, "goal");
    assert.match(p, /Castle/);
  }
});

test("shootout scoring", () => {
  const r = T.shootoutReport([
    { name: "A", diffStat: "+1", testsPassed: false },
    { name: "B", diffStat: "+2", testsPassed: true, trick: "x" },
  ]);
  assert.match(r, /Recommendation: Castle B/);
});

test("archival path", () => {
  const p = T.experimentPath("/tmp/root", "b1", "A");
  assert.equal(p, "/tmp/root/.winkit/experiments/b1-A");
});

test("cleanup plan", () => {
  const plan = T.cleanupPlan([{ name: "A", path: "/p", branch: "br" }]);
  assert.deepEqual(plan.remove, ["/p"]);
  assert.deepEqual(plan.branches, ["br"]);
});

test("worktree lifecycle in temp git repo", () => {
  const dir = tmp("tourney-");
  execSync("git init -q", { cwd: dir });
  execSync('git config user.email a@b.com && git config user.name t', { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "hi");
  execSync("git add . && git commit -q -m init", { cwd: dir });
  // create worktree
  const wt = path.join(os.tmpdir(), "wt-" + Date.now());
  execSync(`git worktree add -q "${wt}" -b t/branch`, { cwd: dir });
  assert.ok(fs.existsSync(wt));
  // cleanup
  execSync(`git worktree remove --force "${wt}"`, { cwd: dir });
  execSync("git branch -D t/branch", { cwd: dir });
  assert.ok(!fs.existsSync(wt));
  const branches = execSync("git branch", { cwd: dir }).toString();
  assert.ok(!branches.includes("t/branch"));
});

test("pack context guardrails", () => {
  const ctx = T.packContext({ repoSummary: "r", referenceBriefs: [{ name: "lib", brief: "x" }] });
  assert.match(ctx.prompt, /reference_only/);
  assert.match(ctx.guardrails, /REFERENCE ONLY/);
});