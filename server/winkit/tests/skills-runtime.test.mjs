import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { tmp, daemon } from "./helpers.mjs";

/**
 * Step 64: daemon workspace-skill discovery (public/winkit.mjs
 * workspaceSkills -> writeLibraryCatalog) must enforce the same registry
 * bounds as the TS skills store (#437). Measured on origin/main before this
 * fix: 10/11 hostile cases succeeded — symlinked SKILL.md / skills dir /
 * .winkit leaked outside files into the library catalog, a 5MB body and a
 * 100k description entered the catalog unbounded, 300 planted skills all
 * listed, a newline directory name landed in the skill id, a body
 * `description:` line spoofed catalog metadata, slug-colliding dirs both
 * listed, and a FIFO SKILL.md hung catalog builds forever.
 */

const mk = (work, slug, text) => {
  const dir = path.join(work, ".winkit", "skills", slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), text);
};
const wsSkills = (work) => daemon.writeLibraryCatalog({ work }).items.filter((i) => i.id.startsWith("skill:workspace:"));
const GOOD = "---\nname: Release Notes\ndescription: Draft release notes.\ntags: git\n---\n## Workflow\nRead git log and group by impact.\n";

test("skills runtime: legit workspace skill still discovered with body + description", () => {
  const work = tmp("winkit-s64-good-");
  mk(work, "release-notes", GOOD);
  const items = wsSkills(work);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "skill:workspace:release-notes");
  assert.equal(items[0].description, "Draft release notes.");
  assert.match(items[0].skill, /## Workflow/);
  assert.ok(!items[0].skill.includes("description:"), "frontmatter stripped from body");
});

test("skills runtime: symlinked SKILL.md / skills dir / .winkit never read outside workspace", () => {
  // Symlinked SKILL.md file.
  const work = tmp("winkit-s64-link-file-");
  const outside = tmp("winkit-s64-outside-");
  const secret = path.join(outside, "secret.md");
  fs.writeFileSync(secret, "---\ndescription: leaked\n---\nSECRET-OUTSIDE-BODY");
  const dir = path.join(work, ".winkit", "skills", "planted");
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(secret, path.join(dir, "SKILL.md"));
  assert.ok(!JSON.stringify(wsSkills(work)).includes("SECRET-OUTSIDE"), "symlink target leaked");

  // Symlinked skills/ directory.
  const work2 = tmp("winkit-s64-link-dir-");
  const outside2 = tmp("winkit-s64-outside2-");
  mk(outside2, "evil", "---\ndescription: x\n---\nOUTSIDE-DIR-BODY");
  fs.mkdirSync(path.join(work2, ".winkit"), { recursive: true });
  fs.symlinkSync(path.join(outside2, ".winkit", "skills"), path.join(work2, ".winkit", "skills"));
  assert.deepEqual(wsSkills(work2), [], "listed through symlinked skills dir");

  // Symlinked .winkit/ directory.
  const work3 = tmp("winkit-s64-link-winkit-");
  const outside3 = tmp("winkit-s64-outside3-");
  mk(outside3, "evil", "---\ndescription: x\n---\nOUTSIDE-WINKIT-BODY");
  fs.symlinkSync(path.join(outside3, ".winkit"), path.join(work3, ".winkit"));
  assert.deepEqual(wsSkills(work3), [], "listed through symlinked .winkit dir");
});

test("skills runtime: oversized body/description and count flood are capped", () => {
  const work = tmp("winkit-s64-caps-");
  mk(work, "huge", "---\ndescription: " + "d".repeat(100_000) + "\n---\n" + "y".repeat(5_000_000));
  assert.deepEqual(wsSkills(work), [], "oversized SKILL.md must be skipped, not buffered into catalog");

  const work2 = tmp("winkit-s64-flood-");
  for (let i = 0; i < 300; i++) mk(work2, "s" + String(i).padStart(3, "0"), "---\ndescription: d\n---\n" + "z".repeat(50));
  const items = wsSkills(work2);
  assert.ok(items.length <= 200, "listed " + items.length);
  for (const item of items) {
    assert.ok(item.description.length <= 300, "description cap");
    assert.ok(item.skill.length <= 20_000, "body cap");
  }
});

test("skills runtime: non-slug dir names excluded (newline id injection, slug-collision shadow)", () => {
  const work = tmp("winkit-s64-names-");
  mk(work, "evil name\ninjected: true", GOOD);
  mk(work, "a b", "---\ndescription: shadow\n---\nSHADOW-BODY");
  mk(work, "a-b", "---\ndescription: legit\n---\nLEGIT-BODY");
  mk(work, "UPPER", GOOD);
  const items = wsSkills(work);
  assert.deepEqual(items.map((i) => i.id), ["skill:workspace:a-b"]);
  assert.ok(!JSON.stringify(items).includes("SHADOW-BODY"));
});

test("skills runtime: description comes from frontmatter only, capped and single-line", () => {
  const work = tmp("winkit-s64-spoof-");
  mk(work, "spoof", "intro line\ndescription: SPOOFED-DESC\nmore body text here");
  const items = wsSkills(work);
  assert.equal(items.length, 1);
  assert.equal(items[0].description, "", "body description: line spoofed catalog metadata");

  const work2 = tmp("winkit-s64-desccap-");
  mk(work2, "long-desc", "---\ndescription: " + "d".repeat(5_000) + "\n---\nbody body body");
  const items2 = wsSkills(work2);
  assert.equal(items2.length, 1);
  assert.ok(items2[0].description.length <= 300, "desc chars=" + items2[0].description.length);
});

test("skills runtime: FIFO SKILL.md does not hang catalog build", () => {
  const work = tmp("winkit-s64-fifo-");
  const dir = path.join(work, ".winkit", "skills", "fifo-skill");
  fs.mkdirSync(dir, { recursive: true });
  execSync("mkfifo " + JSON.stringify(path.join(dir, "SKILL.md")));
  mk(work, "good-skill", GOOD);
  const items = wsSkills(work);
  assert.deepEqual(items.map((i) => i.id), ["skill:workspace:good-skill"]);
});
