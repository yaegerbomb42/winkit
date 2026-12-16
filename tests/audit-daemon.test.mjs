import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const daemon = await import("../public/winkit.mjs");

test("appendJsonlCapped rotates oversized 24/7 logs to the last lines", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-audit-"));
  const file = path.join(dir, "journal.jsonl");
  for (let i = 0; i < 50; i++) daemon.appendJsonlCapped(file, JSON.stringify({ i }) + "\n", { maxBytes: 200, keepLines: 5 });
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  assert.ok(lines.length < 50, `bounded by rotation, got ${lines.length} lines`);
  assert.ok(fs.statSync(file).size <= 220, "file size stays near the cap");
  assert.equal(JSON.parse(lines[lines.length - 1]).i, 49, "newest entry survives rotation");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("appendJsonlCapped leaves small logs untouched", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-audit-"));
  const file = path.join(dir, "history.jsonl");
  assert.equal(daemon.appendJsonlCapped(file, "{}\n"), false);
  assert.equal(fs.readFileSync(file, "utf8"), "{}\n");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dead duplicate exports removed (splitConnectorArgs/sculptIsContinuous/writeVault)", () => {
  assert.equal(daemon.splitConnectorArgs, undefined);
  assert.equal(daemon.sculptIsContinuous, undefined);
  assert.equal(daemon.writeVault, undefined);
  // the live vault writer path still exists via vaultSet/vaultDelete
  assert.equal(typeof daemon.vaultSet, "function");
  assert.equal(typeof daemon.vaultDelete, "function");
});
