// Check 6: every apps/<slug>/package.json (when present) is valid JSON.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { listAppDirs, readText, toRelPosix } from "./lib/repo.mjs";

test("every apps/*/package.json is valid JSON", () => {
  const problems = [];
  for (const appDir of listAppDirs()) {
    const pkgPath = join(appDir, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      JSON.parse(readText(pkgPath));
    } catch (err) {
      problems.push(`${toRelPosix(pkgPath)}: ${err.message}`);
    }
  }
  assert.deepEqual(
    problems,
    [],
    "invalid package.json file(s) — fix the JSON syntax:\n  - " + problems.join("\n  - "),
  );
});
