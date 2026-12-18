// Check 2: no broken local references in any apps/**/*.html file.
// <script src>, <link href> (stylesheet/icon/manifest/modulepreload/preload),
// and <img src> local refs must exist on disk. Root-absolute refs resolve
// against the repo root; relative refs against the HTML file's directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { REPO_ROOT, listAppHtmlFiles, pathExists, readText, toRelPosix } from "./lib/repo.mjs";
import { extractRefs, isLocalRef, resolveRef } from "./lib/html.mjs";
import { BROKEN_REF_ALLOWLIST, isAllowlistedBrokenRef } from "./allowlist.mjs";

test("isLocalRef skips external, data:, and fragment refs", () => {
  for (const ref of [
    "https://cdn.example.com/x.js",
    "http://example.com/x.js",
    "//cdn.example.com/x.js",
    "data:image/svg+xml,<svg></svg>",
    "blob:https://example.com/1234",
    "mailto:a@example.com",
    "javascript:void(0)",
    "#section",
    "?room=ABC",
    "",
  ]) {
    assert.equal(isLocalRef(ref), false, `should skip: ${JSON.stringify(ref)}`);
  }
  for (const ref of ["./app.js", "assets/index.css", "/apps/winkit/_next/x.js", "../shared/y.png"]) {
    assert.equal(isLocalRef(ref), true, `should check locally: ${JSON.stringify(ref)}`);
  }
});

test("resolveRef strips query/hash and resolves root-absolute refs from the repo root", () => {
  const htmlPath = join(REPO_ROOT, "apps", "drive", "index.html");
  assert.equal(
    resolveRef(REPO_ROOT, htmlPath, "/apps/winkit/_next/static/chunks/a.js?v=2#frag"),
    resolve(REPO_ROOT, "apps", "winkit", "_next", "static", "chunks", "a.js"),
  );
  assert.equal(
    resolveRef(REPO_ROOT, htmlPath, "./src/main.js?dev=1"),
    resolve(REPO_ROOT, "apps", "drive", "src", "main.js"),
  );
  assert.equal(
    resolveRef(REPO_ROOT, htmlPath, "../shared/wonder-mp.js"),
    resolve(REPO_ROOT, "apps", "shared", "wonder-mp.js"),
  );
  assert.equal(dirname(resolveRef(REPO_ROOT, htmlPath, "x.js")), resolve(REPO_ROOT, "apps", "drive"));
});

test("every local <script src>, <link href>, and <img src> under apps/ exists on disk", () => {
  const htmlFiles = listAppHtmlFiles();
  assert.ok(htmlFiles.length > 0, "no HTML files found under apps/");

  const broken = [];
  const allowlistedHits = [];
  for (const htmlAbs of htmlFiles) {
    const relFile = toRelPosix(htmlAbs);
    for (const ref of extractRefs(readText(htmlAbs))) {
      if (!isLocalRef(ref.value)) continue;
      const targetAbs = resolveRef(REPO_ROOT, htmlAbs, ref.value);
      if (pathExists(targetAbs)) continue;
      const entry = { file: relFile, ref: ref.value, target: toRelPosix(targetAbs) };
      if (isAllowlistedBrokenRef(relFile, ref.value)) allowlistedHits.push(entry);
      else broken.push(entry);
    }
  }

  assert.deepEqual(
    broken,
    [],
    "broken local references under apps/ (fix the target file or the reference; " +
      "only allowlist in tests/e2e/allowlist.mjs for a documented pre-existing serving quirk):\n" +
      broken.map((b) => `  - ${b.file} references ${JSON.stringify(b.ref)} -> ${b.target} (missing)`).join("\n"),
  );

  // Allowlist hygiene: every entry must still match a real finding.
  for (const entry of BROKEN_REF_ALLOWLIST) {
    assert.ok(
      allowlistedHits.some((h) => h.file === entry.file && h.ref === entry.ref),
      `stale BROKEN_REF_ALLOWLIST entry for ${entry.file} ref ${JSON.stringify(entry.ref)}: ` +
        "it no longer matches any broken reference — remove it (reason was: " +
        `${entry.reason})`,
    );
  }
});
