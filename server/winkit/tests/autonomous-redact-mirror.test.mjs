import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mirror audit 2026-12-23 (queued triage after #784): server
// autonomousDepsFor.writeState redacts state.md through the shared
// redactor and appendJournal/gradient .jsonl appends rotate via
// appendJsonlCapped (1 MiB / last 500 lines). The apps daemon never
// imported shared/redact.mjs and had no appendJsonlCapped: state.md
// persisted key-shaped strings verbatim and 24/7 journals grew forever.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-autonomous-redact-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const appsSrc = () =>
  fs.readFileSync(path.join(here, "..", "..", "..", "apps", "winkit", "public", "winkit.mjs"), "utf8");
const serverSrc = () => fs.readFileSync(path.join(here, "..", "public", "winkit.mjs"), "utf8");
function fnSource(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} present`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} body closed`);
  return src.slice(start, end + 3);
}

test("apps redactAutonomousSecrets redacts key-shaped strings, keeps prose", () => {
  assert.equal(typeof daemon.redactAutonomousSecrets, "function");
  const fake = "sk-" + "abcdefgh12345678";
  const out = daemon.redactAutonomousSecrets(`state: used ${fake} for the run, maxTokens 1200`);
  assert.ok(!out.includes(fake), "key never persists");
  assert.match(out, /\[redacted\]/);
  assert.match(out, /maxTokens 1200/);
});

test("apps appendJsonlCapped is byte-identical to server and rotates past cap", () => {
  assert.equal(fnSource(appsSrc(), "appendJsonlCapped"), fnSource(serverSrc(), "appendJsonlCapped"));
  assert.equal(typeof daemon.appendJsonlCapped, "function");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-jsonl-cap-"));
  const file = path.join(dir, "journal.jsonl");
  for (let i = 0; i < 10; i++) daemon.appendJsonlCapped(file, JSON.stringify({ i }) + "\n", { maxBytes: 40, keepLines: 3 });
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  assert.ok(lines.length <= 4, `rotated, got ${lines.length} lines`);
  assert.equal(JSON.parse(lines[lines.length - 1]).i, 9);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("apps autonomous writeState/appendJournal/gradient jsonl use redact+capped parity", () => {
  const src = appsSrc();
  assert.match(src, /atomicWrite\(stateFile, redactAutonomousSecrets\(md\)\)/);
  assert.match(src, /appendJsonlCapped\(journalFile, JSON\.stringify\(entry\) \+ "\\n"\)/);
  assert.match(src, /if \(name\.endsWith\("\.jsonl"\)\) appendJsonlCapped\(file\(name\), String\(text\)\);/);
  assert.doesNotMatch(src, /atomicWrite\(stateFile, md\)/);
});
