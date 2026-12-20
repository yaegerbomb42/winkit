/**
 * Chaos: atomic writes must not leak temp files when they fail.
 *
 * Under disk-full / permission errors every failed save used to leave a
 * full-size `.tmp-*` copy behind, so a daemon retrying queue-snapshot
 * saves on a full disk made the disk fuller with each attempt.
 */
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp, daemon } from "./helpers.mjs";
import { writeFileAtomicSync } from "../daemon/core/atomic-files.mjs";

const litter = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith(".tmp-"));
const anyTmp = (dir) => fs.readdirSync(dir).filter((f) => f.includes(".tmp"));
// A non-empty directory at the target path makes renameSync fail (EISDIR /
// ENOTEMPTY) after the temp file has been fully written — the leak shape.
const blockTarget = (file) => {
  fs.mkdirSync(file, { recursive: true });
  fs.writeFileSync(path.join(file, "occupant"), "x");
};

test("failed rename (target is a non-empty directory) leaves no temp litter", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "state.json");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "occupant"), "x");
  assert.throws(() => writeFileAtomicSync(target, "{}"));
  assert.deepEqual(litter(dir), []);
  // The pre-existing target is untouched.
  assert.equal(fs.readFileSync(path.join(target, "occupant"), "utf8"), "x");
});

test("repeated failures do not accumulate temp files", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "state.json");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "occupant"), "x");
  for (let i = 0; i < 25; i++) {
    assert.throws(() => writeFileAtomicSync(target, "x".repeat(4096)));
  }
  assert.deepEqual(litter(dir), []);
});

test("successful write still lands with requested mode and no litter", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "nested", "state.json");
  writeFileAtomicSync(target, "{\"ok\":true}");
  assert.equal(fs.readFileSync(target, "utf8"), "{\"ok\":true}");
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(litter(path.dirname(target)), []);
});

// The hand-rolled tmp+rename writers outside daemon/core had the same leak:
// writeMcpLock + atomicWrite in public/winkit.mjs, and the genomes /
// capabilities / skills TS stores. Each is driven through its public entry
// point with the rename forced to fail; before the fix every attempt left
// its temp file behind (random-named ones accumulated one per attempt).

test("daemon atomicWrite: failed rename leaves no temp litter, success unchanged", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "state.json");
  blockTarget(target);
  for (let i = 0; i < 5; i++) assert.throws(() => daemon.atomicWrite(target, "{}"));
  assert.deepEqual(anyTmp(dir), []);
  const ok = path.join(dir, "ok.json");
  daemon.atomicWrite(ok, "{\"ok\":true}");
  assert.equal(fs.readFileSync(ok, "utf8"), "{\"ok\":true}");
  assert.equal(fs.statSync(ok).mode & 0o777, 0o600);
  assert.deepEqual(anyTmp(dir), []);
});

test("daemon writeMcpLock (via uninstallMcp): failed rename leaves no temp litter", () => {
  const work = tmp("winkit-atomic-chaos-mcp-");
  blockTarget(path.join(work, "winkit-mcp.lock.json"));
  for (let i = 0; i < 5; i++) {
    assert.throws(() => daemon.uninstallMcp({ work }, "some-server"));
  }
  assert.deepEqual(anyTmp(work), []);
});

test("skills store: failed SKILL.md rename leaves no temp litter", async () => {
  const store = await import("../src/lib/server/skills-store.ts");
  const home = tmp("winkit-atomic-chaos-skills-");
  const draft = {
    name: "Release Notes Writer",
    description: "Draft release notes from git history.",
    tags: ["git"],
    body: "## Workflow\n1. Read git log since the last tag.\n2. Group changes by user impact.",
  };
  const dir = path.join(store.skillsDir("default", home), "release-notes-writer");
  blockTarget(path.join(dir, "SKILL.md"));
  for (let i = 0; i < 5; i++) {
    assert.throws(() => store.saveCustomSkill("default", draft, { home }));
  }
  assert.deepEqual(anyTmp(dir), []);
});

test("genomes store: failed archive rename leaves no temp litter", async () => {
  const genomes = await import("../src/app/api/genomes/store.ts");
  const home = tmp("winkit-atomic-chaos-genomes-");
  const file = genomes.archivePath("default", home);
  blockTarget(file);
  const archive = genomes.loadArchive("default", home);
  for (let i = 0; i < 5; i++) {
    assert.throws(() => genomes.saveArchive("default", archive, home));
  }
  assert.deepEqual(anyTmp(path.dirname(file)), []);
});

test("capabilities store: failed capabilities.json rename leaves no temp litter", async () => {
  const caps = await import("../src/lib/server/capabilities-store.ts");
  const home = tmp("winkit-atomic-chaos-caps-");
  const file = caps.capabilitiesFile("default", home);
  blockTarget(file);
  const input = {
    name: "Standup Notes", kind: "workflow", version: "1.0.0",
    description: "Turn yesterday/today/blockers into a standup note.",
    body: "# Standup Notes\n\nGroup updates into Yesterday, Today, Blockers. Keep each bullet one line.",
    triggers: ["standup notes"],
  };
  for (let i = 0; i < 5; i++) {
    assert.throws(() => caps.publishToStore("default", input, { home }));
  }
  assert.deepEqual(anyTmp(path.dirname(file)), []);
});
