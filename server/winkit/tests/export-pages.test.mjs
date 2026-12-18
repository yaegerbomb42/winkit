import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/export-pages.mjs");
const run = (...args) => spawnSync("node", [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });

test("export-pages --check reports plan and touches nothing", () => {
  const before = spawnSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).stdout;
  const r = run("--check");
  assert.match(r.stdout, /export-pages plan:/);
  assert.match(r.stdout, /basePath=\/apps\/winkit|steps:/);
  // exit 0 (real node_modules) or 2 (symlinked worktree) — both are honest answers
  assert.ok([0, 2].includes(r.status), `unexpected exit ${r.status}: ${r.stderr}`);
  const after = spawnSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).stdout;
  assert.equal(after, before);
});

test("export-pages --restore is a clean no-op on a healthy tree", () => {
  const r = run("--restore");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /touched paths clean/);
});
