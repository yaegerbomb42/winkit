// Check 3: YAEGER_API_BRIDGE integrity.
// (a) The repo's own bridge-drift gate must pass: node ops/scripts/check-bridge.mjs --bridge-only
//     (the default mode also audits per-app WonderMP gaps, which are tracked
//     separately in BRIDGE-REPORT.md and are not a bridge-integrity failure).
// (b) Independently: every bridged apps/**/*.html has exactly one open and
//     one close bridge marker; markers are never half-present or duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, listAppHtmlFiles, readText, toRelPosix } from "./lib/repo.mjs";
import { BRIDGE_CLOSE_MARK, BRIDGE_OPEN_MARK, countOccurrences } from "./lib/html.mjs";

const CHECKER = join(REPO_ROOT, "ops", "scripts", "check-bridge.mjs");
const CANONICAL = join(REPO_ROOT, "apps", "world", "index.html");

test("ops/scripts/check-bridge.mjs --bridge-only exists and prints PASS with exit code 0", () => {
  assert.ok(existsSync(CHECKER), `bridge checker not found at ${toRelPosix(CHECKER)}`);
  const res = spawnSync(process.execPath, [CHECKER, "--bridge-only"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  assert.equal(
    res.status,
    0,
    `check-bridge.mjs exited with ${res.status} (signal=${res.signal ?? "none"}):\n${out}`,
  );
  assert.ok(out.includes("PASS"), `check-bridge.mjs output did not contain PASS:\n${out}`);
});

test("each bridged HTML file has exactly one open and one close bridge marker", () => {
  const htmlFiles = listAppHtmlFiles();
  assert.ok(htmlFiles.length > 0, "no HTML files found under apps/");

  const problems = [];
  let bridged = 0;
  for (const htmlAbs of htmlFiles) {
    const rel = toRelPosix(htmlAbs);
    const html = readText(htmlAbs);
    const opens = countOccurrences(html, BRIDGE_OPEN_MARK);
    const closes = countOccurrences(html, BRIDGE_CLOSE_MARK);
    if (opens === 0 && closes === 0) continue; // known bridge-less exceptions (loop, winkit)
    bridged++;
    if (opens !== 1 || closes !== 1) {
      problems.push(`${rel}: open markers=${opens}, close markers=${closes} (expected exactly 1 each)`);
    }
  }
  assert.deepEqual(
    problems,
    [],
    "bridge marker problems:\n  - " + problems.join("\n  - "),
  );
  assert.ok(bridged > 0, "no bridged HTML files found under apps/ — canonical bridge missing everywhere?");
});

test("canonical bridge file apps/world/index.html carries exactly one bridge block", () => {
  assert.ok(existsSync(CANONICAL), "canonical bridge file apps/world/index.html is missing");
  const html = readText(CANONICAL);
  assert.equal(countOccurrences(html, BRIDGE_OPEN_MARK), 1, "apps/world/index.html open bridge markers != 1");
  assert.equal(countOccurrences(html, BRIDGE_CLOSE_MARK), 1, "apps/world/index.html close bridge markers != 1");
});
