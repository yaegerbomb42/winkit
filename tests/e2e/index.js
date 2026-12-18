// Directory-entry shim — NOT a test file (does not match *.test.* patterns).
//
// Why this exists: on Node 22, `node --test tests/e2e/` treats the directory
// argument as a main entry point to execute (directory entry resolution:
// package.json "main", else index.js) instead of expanding it to the test
// files inside. Without this shim that command fails with MODULE_NOT_FOUND
// before running anything. This CommonJS entry simply imports every
// *.test.mjs in this directory, in sorted order, so the run registers and
// executes exactly the same tests as `node --test "tests/e2e/*.test.mjs"`.
// On Node versions that expand directories natively this file is ignored
// by test discovery and the native path runs instead. Keep it CommonJS:
// directory entry resolution does not consider index.mjs.
"use strict";

const { readdirSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const testFiles = readdirSync(__dirname)
    .filter((name) => name.endsWith(".test.mjs"))
    .sort();
  for (const file of testFiles) {
    await import(pathToFileURL(join(__dirname, file)).href);
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
