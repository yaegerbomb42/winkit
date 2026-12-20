import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codingTools, grepTree } from "../daemon/tools/coding.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-grep-"));

test("grep caps cannot be raised by the caller (schema maximum is enforced)", () => {
  const root = tmp();
  // 3MiB file: past the 512KiB per-file cap, needle at the end.
  fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(3 * 1024 * 1024) + "\nNEEDLE\n");
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(root, `f${i}.txt`), "HIT\n");
  const tool = codingTools(root).find((t) => t.id === "code.grep");
  // Handler passes agent input through; maxFileBytes is not even in the
  // declared schema, yet it used to lift the per-file cap entirely.
  assert.equal(tool.handler({ pattern: "NEEDLE", maxFileBytes: 1e12 }).hits.length, 0);
  assert.equal(grepTree(root, { pattern: "NEEDLE", maxFileBytes: 1e12 }).hits.length, 0);
  // Schema declares maxResults maximum 200; 100000 used to return all 300.
  const capped = tool.handler({ pattern: "HIT", maxResults: 100000 });
  assert.equal(capped.hits.length, 200);
  assert.equal(capped.truncated, true);
  // Non-finite / nonsense caps fall back to defaults, never to unbounded.
  assert.equal(grepTree(root, { pattern: "NEEDLE", maxFileBytes: Infinity }).hits.length, 0);
  assert.ok(grepTree(root, { pattern: "HIT", maxResults: Infinity }).hits.length <= 200);
});

test("grep scan is bounded in files and bytes, and says when it truncated", () => {
  const root = tmp();
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(path.join(root, `f${String(i).padStart(2, "0")}.txt`), "y".repeat(400 * 1024) + "\n");
  }
  fs.writeFileSync(path.join(root, "zz-last.txt"), "NEEDLE\n");
  const r = grepTree(root, { pattern: "NEEDLE" });
  // 40 x 400KiB = ~16MiB of candidates; the scan budget must stop before
  // reading the whole tree synchronously, and report that honestly.
  assert.equal(r.truncated, true);
  assert.ok(r.scannedBytes <= 8 * 1024 * 1024, `scannedBytes ${r.scannedBytes}`);
  assert.ok(r.scannedFiles < 41, `scannedFiles ${r.scannedFiles}`);
  assert.ok(r.truncatedReason);
});

test("grep rejects oversized and nested-quantifier patterns, keeps normal ones", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.txt"), "hello world\nfoo123\n");
  assert.throws(() => grepTree(root, { pattern: "a".repeat(513) }), /pattern too long/);
  assert.throws(() => grepTree(root, { pattern: "(a+)+$" }), /nested quantifier/);
  assert.throws(() => grepTree(root, { pattern: "" }), /pattern required/);
  assert.equal(grepTree(root, { pattern: "foo\\d+" }).hits.length, 1);
  assert.equal(grepTree(root, { pattern: "(hello|foo) " }).hits.length, 1);
  const small = grepTree(root, { pattern: "hello" });
  assert.equal(small.truncated, false);
  assert.equal(small.scannedFiles, 1);
});
