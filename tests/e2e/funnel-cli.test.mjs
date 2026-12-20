// Funnel CLI: reads real event files and reports the four stages honestly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "ops", "scripts", "funnel.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-funnel-test-"));
const fixture = (name, data) => { const f = path.join(tmp, name); fs.writeFileSync(f, JSON.stringify(data)); return f; };
const run = (file) => spawnSync(process.execPath, [CLI, "--file", file], { encoding: "utf8" });
const NOW = Date.now();

test("counts unique users per stage: visit -> connect -> first -> second", () => {
  const file = fixture("events.json", [
    { type: "visit", anonId: "anon-aaaa1111", ts: NOW - 5000 },
    { type: "connect", anonId: "anon-aaaa1111", ts: NOW - 4000 },
    { type: "first_run", anonId: "anon-aaaa1111", ts: NOW - 3000 },
    { type: "second_task", anonId: "anon-aaaa1111", ts: NOW - 2000 },
    { type: "visit", anonId: "anon-bbbb2222", ts: NOW - 4500 },
  ]);
  const r = run(file);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /visit\s+2/);
  assert.match(r.stdout, /connect\s+1/);
  assert.match(r.stdout, /first task\s+1/);
  assert.match(r.stdout, /second task\s+1/);
  assert.match(r.stdout, /north star: second_task 1/);
});

test("empty store exits 2 and says empty, never zero-converting", () => {
  const file = fixture("empty.json", []);
  const r = run(file);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /\[empty\]/);
  assert.match(r.stdout, /empty, not zero-converting/);
});

test("poisoned events are dropped by the same sanitizer the daemon uses", () => {
  const file = fixture("poison.json", [
    { type: "visit", anonId: "anon-cccc3333", ts: NOW - 5000 },
    { type: "visit", anonId: "bad id with spaces", ts: NOW - 5000 },
    { type: "constructor", anonId: "anon-cccc3333", ts: NOW - 5000 },
    { type: "second_task", anonId: "anon-cccc3333", ts: NOW - 1000 },
  ]);
  const r = run(file);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /visit\s+1/);
  assert.match(r.stdout, /second task\s+1/);
  assert.match(r.stdout, /2 event\(s\) rejected/);
});

test("unreadable file is a real error (exit 1), not a silent empty funnel", () => {
  const r = run(path.join(tmp, "does-not-exist.json"));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /funnel:/);
});

test("poisoned summary counts cannot inject lines into the table", () => {
  const file = fixture("summary-poison.json", {
    funnel: [
      { stage: "visit", users: "3\nFAKE visit 999" },
      { stage: "connect", users: 1 },
      { stage: "first_run", users: 1 },
      { stage: "second_task", users: 0 },
    ],
    northStar: { users: "0\nFAKE north", rateFromVisit: "x", rateFromFirstRun: 0 },
    empty: false,
  });
  const r = run(file);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.includes("FAKE"), false);
  assert.match(r.stdout, /visit\s+0/);
  assert.match(r.stdout, /connect\s+1/);
});
