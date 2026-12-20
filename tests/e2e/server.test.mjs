// Check 4: ops/scripts syntax, and the removed backend stays removed
// (server/yaeger-api was deleted 2026-12-19 — dead on the VPS, unused;
// git history preserves it). Syntax only — nothing here is imported.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, toRelPosix, walkFiles } from "./lib/repo.mjs";

/** Run `node --check <absPath>`; returns the assert-ready result. */
function nodeCheck(absPath) {
  return spawnSync(process.execPath, ["--check", absPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function assertNodeCheckOk(absPath) {
  const res = nodeCheck(absPath);
  assert.equal(
    res.status,
    0,
    `node --check failed for ${toRelPosix(absPath)} (exit ${res.status}):\n${res.stderr ?? ""}${res.stdout ?? ""}`,
  );
}

test("removed backend server/yaeger-api stays removed", () => {
  assert.ok(
    !existsSync(join(REPO_ROOT, "server", "yaeger-api")),
    "server/yaeger-api must not come back (restore from git history only by deliberate decision)",
  );
});

test("every .mjs/.js file under ops/scripts/ passes node --check", () => {
  const dir = join(REPO_ROOT, "ops", "scripts");
  assert.ok(existsSync(dir), "ops/scripts/ directory is missing");
  const files = walkFiles(dir).filter((f) => /\.(?:mjs|cjs|js)$/i.test(f));
  assert.ok(files.length > 0, "no .mjs/.js files found under ops/scripts/");
  for (const abs of files) assertNodeCheckOk(abs);
});
