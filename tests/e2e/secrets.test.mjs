// Check 4: no secrets or secret-shaped files anywhere in the repo.
// - File listing: `git ls-files` (tracked) + untracked non-ignored files,
//   falling back to a filesystem walk when git is unavailable.
// - No tracked .env/.env.* (except .env.example), *.pem, *.key, id_rsa*, *.bak.*
// - Content scan of text files < 2MB for high-confidence token patterns.
// Matches are reported redacted (file:line + pattern + redacted fragment).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./lib/repo.mjs";
import { listRepoFiles } from "./lib/git.mjs";
import {
  MAX_SCAN_BYTES,
  badFilenameReason,
  looksLikeText,
  scanText,
} from "./lib/secrets.mjs";
import {
  FILENAME_ALLOWLIST,
  SECRET_ALLOWLIST,
  isAllowlistedFilename,
  isAllowlistedSecret,
} from "./allowlist.mjs";

test("scanText finds token shapes and redacts the matched value", () => {
  // Fixtures are assembled at runtime so this test file does not itself
  // contain a literal token shape that the scan would flag.
  const fakeGithub = "gh" + "p_" + "A".repeat(40);
  const fakeAws = "AK" + "IA" + "B".repeat(16);
  const text = `one\n${fakeGithub}\nthree ${fakeAws}\n`;
  const hits = scanText(text);
  assert.deepEqual(
    hits.map((h) => [h.pattern, h.line]),
    [
      ["github-token", 2],
      ["aws-access-key-id", 3],
    ],
  );
  for (const hit of hits) {
    assert.ok(!hit.redacted.includes("A".repeat(10)), "redaction leaked the secret body");
    assert.ok(hit.redacted.includes("[") && hit.redacted.includes("chars]"), "redaction should show length only");
  }
});

test("badFilenameReason flags secret-shaped filenames and allows .env.example", () => {
  assert.equal(badFilenameReason(".env.example"), null);
  assert.equal(badFilenameReason("server/yaeger-api/.env.example"), null);
  assert.ok(badFilenameReason(".env"));
  assert.ok(badFilenameReason("server/yaeger-api/.env"));
  assert.ok(badFilenameReason("apps/x/.env.production"));
  assert.ok(badFilenameReason("certs/server.pem"));
  assert.ok(badFilenameReason("keys/deploy.key"));
  assert.ok(badFilenameReason("home/id_rsa"));
  assert.ok(badFilenameReason("home/id_rsa_deploy"));
  assert.ok(badFilenameReason("server/yaeger-api/server.mjs.bak.2026-01-01"));
  assert.equal(badFilenameReason("apps/winkit/index.html"), null);
  assert.equal(badFilenameReason("docs/keyboard-guide.md"), null);
});

test("no tracked (or untracked non-ignored) secret-shaped filenames", () => {
  const { files, source } = listRepoFiles();
  assert.ok(files.length > 0, `repo file listing (${source}) returned no files`);

  const bad = [];
  for (const rel of files) {
    const reason = badFilenameReason(rel);
    if (!reason) continue;
    if (isAllowlistedFilename(rel)) continue;
    bad.push(`${rel} (${reason})`);
  }
  assert.deepEqual(
    bad,
    [],
    "forbidden filenames found — remove the file from git (never commit secrets; " +
      "VPS .env files live only on the VPS):\n  - " +
      bad.join("\n  - "),
  );
});

test("no high-confidence secret patterns in tracked text files under 2MB", () => {
  const { files, source } = listRepoFiles();
  const unallowlisted = [];
  const allowlistedHits = [];
  let scanned = 0;

  for (const rel of files) {
    const abs = join(REPO_ROOT, rel);
    let size;
    try {
      size = statSync(abs).size;
    } catch {
      continue; // listed by git but deleted locally; nothing to scan
    }
    if (size >= MAX_SCAN_BYTES) continue;
    let buf;
    try {
      buf = readFileSync(abs);
    } catch {
      continue;
    }
    if (!looksLikeText(buf)) continue;
    scanned++;
    for (const hit of scanText(buf.toString("utf8"))) {
      const entry = { file: rel, ...hit };
      if (isAllowlistedSecret(rel, hit.pattern)) allowlistedHits.push(entry);
      else unallowlisted.push(entry);
    }
  }

  assert.ok(scanned > 0, `secret scan (${source}) examined no files`);
  assert.deepEqual(
    unallowlisted,
    [],
    "possible secrets found (values redacted). Rotate any real credential, remove it " +
      "from git history, and only allowlist obvious labelled test fixtures in " +
      "tests/e2e/allowlist.mjs with a reason:\n" +
      unallowlisted.map((h) => `  - ${h.file}:${h.line} [${h.pattern}] ${h.redacted}`).join("\n"),
  );

  for (const entry of SECRET_ALLOWLIST) {
    assert.ok(
      allowlistedHits.some((h) => h.file === entry.file && h.pattern === entry.pattern),
      `stale SECRET_ALLOWLIST entry for ${entry.file} [${entry.pattern}]: it no longer ` +
        `matches any hit — remove it (reason was: ${entry.reason})`,
    );
  }
  for (const entry of FILENAME_ALLOWLIST) {
    // Filename allowlist entries are validated against the listing here so a
    // future entry cannot silently rot.
    assert.ok(files.includes(entry.file), `stale FILENAME_ALLOWLIST entry: ${entry.file} is not in the repo listing`);
  }
});
