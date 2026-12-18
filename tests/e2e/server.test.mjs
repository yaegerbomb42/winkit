// Check 5: server/yaeger-api integrity (syntax only — never imported, so a
// missing socket.io install cannot break this suite) and ops/scripts syntax.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readText, toRelPosix, walkFiles } from "./lib/repo.mjs";

const API_DIR = join(REPO_ROOT, "server", "yaeger-api");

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

for (const name of ["server.mjs", "realtime.mjs"]) {
  test(`server/yaeger-api/${name} passes node --check`, () => {
    const abs = join(API_DIR, name);
    assert.ok(existsSync(abs), `${toRelPosix(abs)} is missing`);
    assertNodeCheckOk(abs);
  });
}

test("server/yaeger-api/realtime.mjs statically exports setupRealtime (without importing it)", () => {
  const abs = join(API_DIR, "realtime.mjs");
  assert.ok(existsSync(abs), "server/yaeger-api/realtime.mjs is missing");
  const src = readText(abs);
  const exported =
    /export\s+(?:async\s+)?function\s+setupRealtime\b/.test(src) ||
    /export\s+(?:const|let|var)\s+setupRealtime\b/.test(src) ||
    /export\s*\{[^}]*\bsetupRealtime\b[^}]*\}/.test(src);
  assert.ok(
    exported,
    "realtime.mjs does not statically export setupRealtime (looked for `export function setupRealtime`, " +
      "`export const setupRealtime`, or `export { … setupRealtime … }`)",
  );
});

test("server/yaeger-api/package.json is valid JSON with type=module", () => {
  const abs = join(API_DIR, "package.json");
  assert.ok(existsSync(abs), "server/yaeger-api/package.json is missing");
  let pkg;
  try {
    pkg = JSON.parse(readText(abs));
  } catch (err) {
    assert.fail(`server/yaeger-api/package.json is not valid JSON: ${err.message}`);
  }
  assert.equal(pkg.type, "module", 'server/yaeger-api/package.json must set "type": "module"');
});

test("server/yaeger-api/docker-compose.yml exists", () => {
  const abs = join(API_DIR, "docker-compose.yml");
  assert.ok(existsSync(abs), "server/yaeger-api/docker-compose.yml is missing");
});

test("every .mjs/.js file under ops/scripts/ passes node --check", () => {
  const dir = join(REPO_ROOT, "ops", "scripts");
  assert.ok(existsSync(dir), "ops/scripts/ directory is missing");
  const files = walkFiles(dir).filter((f) => /\.(?:mjs|cjs|js)$/i.test(f));
  assert.ok(files.length > 0, "no .mjs/.js files found under ops/scripts/");
  for (const abs of files) assertNodeCheckOk(abs);
});
