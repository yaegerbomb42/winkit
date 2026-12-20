import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

// Predictable temp names ("<file>.tmp-<pid>") in agent-writable workspace
// dirs: a planted symlink at that exact name is followed by writeFileSync,
// clobbering the link target outside the workspace, and rename then leaves
// the destination itself as a symlink out. Same class as the daemon fix in
// #260; these src stores were missed.

const skillsStore = await import("../src/lib/server/skills-store.ts");
const capsStore = await import("../src/lib/server/capabilities-store.ts");

const draft = {
  name: "Release Notes Writer",
  description: "Draft release notes from git history.",
  tags: ["git", "writing"],
  body: "## Workflow\n1. Read git log since the last tag.\n2. Group changes by user impact.\n\n## Output format\nMarkdown with Highlights, Fixes, Breaking changes.",
};

test("skills store: planted predictable-temp symlink is not followed", () => {
  const home = tmp("winkit-atomic-skills-");
  const outside = path.join(home, "outside.txt");
  fs.writeFileSync(outside, "ORIGINAL");
  const target = path.join(skillsStore.skillsDir("default", home), "release-notes-writer");
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(outside, path.join(target, "SKILL.md") + ".tmp-" + process.pid);
  const r = skillsStore.saveCustomSkill("default", draft, { home });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL");
  assert.equal(fs.lstatSync(path.join(target, "SKILL.md")).isSymbolicLink(), false);
  assert.match(fs.readFileSync(path.join(target, "SKILL.md"), "utf8"), /Release Notes Writer/);
});

test("capabilities store: planted predictable-temp symlink is not followed", () => {
  const home = tmp("winkit-atomic-caps-");
  const outside = path.join(home, "outside.txt");
  fs.writeFileSync(outside, "ORIGINAL");
  const file = capsStore.capabilitiesFile("default", home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(outside, file + ".tmp-" + process.pid);
  const r = capsStore.publishToStore("default", {
    name: "Atomic Test Skill",
    kind: "skill",
    version: "1.0.0",
    description: "A test capability for atomic-write hardening checks.",
    body: "# Atomic Test Skill\n\nDo the thing carefully and report honestly.",
  }, { home });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL");
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.equal(capsStore.loadCapabilityStore("default", home).published.length, 1);
});

test("writeFileAtomicSync: exclusive temp, mode honored, no temp leak", async () => {
  const { writeFileAtomicSync } = await import("../src/lib/server/atomic-write.ts");
  const dir = tmp("winkit-atomic-helper-");
  const file = path.join(dir, "state.json");
  writeFileAtomicSync(file, "{\"v\":1}", { mode: 0o600 });
  assert.equal(fs.readFileSync(file, "utf8"), "{\"v\":1}");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  writeFileAtomicSync(file, "{\"v\":2}", { mode: 0o644 });
  assert.equal(fs.readFileSync(file, "utf8"), "{\"v\":2}");
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
});
