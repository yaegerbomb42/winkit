// Check 1: every apps/<slug>/ directory has a sane index.html
// (doctype, <html>, <head>, non-empty <title>, viewport meta, balanced scripts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { APPS_DIR, listAppDirs, readText, toRelPosix } from "./lib/repo.mjs";
import { checkDocumentSanity } from "./lib/html.mjs";

test("apps/ directory exists and contains at least one app", () => {
  assert.ok(existsSync(APPS_DIR), `apps directory not found at ${APPS_DIR} — run from the repo checkout`);
  assert.ok(listAppDirs().length > 0, "no app directories found under apps/");
});

for (const appDir of listAppDirs()) {
  const relDir = toRelPosix(appDir);
  test(`${relDir}/index.html exists and parses sanely`, () => {
    const indexPath = join(appDir, "index.html");
    assert.ok(
      existsSync(indexPath),
      `${relDir}/index.html is missing — every apps/<slug>/ directory must have an index.html`,
    );
    const problems = checkDocumentSanity(readText(indexPath));
    assert.deepEqual(
      problems,
      [],
      `${relDir}/index.html failed sanity checks:\n  - ${problems.join("\n  - ")}`,
    );
  });
}
