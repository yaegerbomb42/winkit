import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const skills = await import("../src/lib/skills.ts");
const store = await import("../src/lib/server/skills-store.ts");
const catalog = await import("../src/lib/catalog.ts");

const draft = {
  name: "Release Notes Writer",
  description: "Draft release notes from git history.",
  tags: ["git", "writing"],
  body: "## Workflow\n1. Read git log since the last tag.\n2. Group changes by user impact.\n\n## Output format\nMarkdown with Highlights, Fixes, Breaking changes.",
};

test("starter library: six named workflows, well-formed and substantive", () => {
  const names = skills.STARTER_SKILLS.map((s) => s.name);
  assert.deepEqual(names, ["Repo Auditor", "Browser Researcher", "UI QA Tester", "PR Reviewer", "Data Extractor", "Bug Reproducer"]);
  assert.equal(catalog.STARTER_SKILLS, skills.STARTER_SKILLS);
  const slugs = new Set();
  for (const s of skills.STARTER_SKILLS) {
    assert.equal(s.slug, skills.slugifySkillName(s.name), s.name);
    assert.ok(!slugs.has(s.slug), "duplicate slug " + s.slug);
    slugs.add(s.slug);
    assert.ok(s.description.length >= 30, s.name + " description");
    assert.ok(s.tags.length >= 2, s.name + " tags");
    // Substantive workflow, not filler: real steps and an output contract.
    assert.ok(s.body.length >= 1200, s.name + " body too thin: " + s.body.length);
    assert.match(s.body, /## (Workflow|Scope|Setup|Get the full picture|Audit passes|Test passes)/, s.name);
    assert.match(s.body, /## Output format|## Rules/, s.name);
    const v = skills.validateSkillDraft(s);
    assert.equal(v.ok, true, s.name + " must validate: " + JSON.stringify(v));
  }
});

test("validation: rejects empty/short/oversized drafts with reasons", () => {
  assert.equal(skills.validateSkillDraft({}).ok, false);
  assert.equal(skills.validateSkillDraft({ ...draft, body: "too short" }).ok, false);
  assert.equal(skills.validateSkillDraft({ ...draft, name: "!!!" }).ok, false);
  assert.equal(skills.validateSkillDraft({ ...draft, description: "x".repeat(301) }).ok, false);
  const ok = skills.validateSkillDraft({ ...draft, tags: "Git, Writing, git" });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.skill.tags, ["git", "writing"]);
  assert.equal(ok.skill.slug, "release-notes-writer");
});

test("import: bad JSON and bad entries rejected, valid entries kept", () => {
  assert.deepEqual(skills.parseSkillImport("{not json").skills, []);
  assert.match(skills.parseSkillImport("{not json").errors[0], /not valid JSON/);
  assert.deepEqual(skills.parseSkillImport("[]").errors, ["no skills found in import"]);

  const mixed = skills.parseSkillImport(JSON.stringify([draft, { name: "Broken" }, { ...draft, name: "Second Skill" }]));
  assert.equal(mixed.skills.length, 2);
  assert.ok(mixed.errors.some((e) => e.startsWith("skill 2:")), mixed.errors.join(";"));

  const wrapped = skills.parseSkillImport(JSON.stringify({ skills: [draft] }));
  assert.equal(wrapped.skills.length, 1);
  // Alternate body keys from other skill formats are accepted.
  const alt = skills.parseSkillImport(JSON.stringify({ name: "Alt Body", description: "d", instructions: draft.body }));
  assert.equal(alt.skills.length, 1);
});

test("export: shape round-trips through import", () => {
  const v = skills.validateSkillDraft(draft);
  assert.equal(v.ok, true);
  const json = skills.skillExportJson(v.skill);
  const parsed = JSON.parse(json);
  assert.equal(parsed.winkitSkill, 1);
  assert.deepEqual(Object.keys(parsed).sort(), ["body", "description", "name", "tags", "winkitSkill"]);
  const back = skills.parseSkillImport(json);
  assert.equal(back.errors.length, 0);
  assert.deepEqual(back.skills[0], v.skill);
});

test("SKILL.md render/parse round-trip matches daemon discovery format", () => {
  const v = skills.validateSkillDraft(draft);
  const md = skills.renderSkillMd(v.skill);
  // The daemon reads description from frontmatter and strips it from the body.
  assert.match(md, /^---\nname: Release Notes Writer\ndescription: Draft release notes from git history\.\ntags: git, writing\n---\n/);
  const daemonDesc = (md.match(/^description:\s*(.+)$/m) || [])[1];
  assert.equal(daemonDesc, draft.description);
  assert.deepEqual(skills.parseSkillMd(v.skill.slug, md), v.skill);
});

test("store: save/load round-trip in workspace skills dir, rename and delete", () => {
  const home = tmp("winkit-skills-home-");
  assert.deepEqual(store.listCustomSkills("default", home), []);

  const saved = store.saveCustomSkill("default", draft, { home });
  assert.equal(saved.ok, true);
  const file = path.join(store.skillsDir("default", home), "release-notes-writer", "SKILL.md");
  assert.ok(fs.existsSync(file), "SKILL.md written where the daemon scans");
  const listed = store.listCustomSkills("default", home);
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], saved.skill);

  // Rename moves the directory instead of leaving a stale copy.
  const renamed = store.saveCustomSkill("default", { ...draft, name: "Changelog Writer" }, { home, previousSlug: "release-notes-writer" });
  assert.equal(renamed.ok, true);
  assert.deepEqual(store.listCustomSkills("default", home).map((s) => s.slug), ["changelog-writer"]);

  // Invalid drafts write nothing.
  const bad = store.saveCustomSkill("default", { name: "x" }, { home });
  assert.equal(bad.ok, false);
  assert.equal(store.listCustomSkills("default", home).length, 1);

  assert.equal(store.deleteCustomSkill("default", "changelog-writer", home), true);
  assert.equal(store.deleteCustomSkill("default", "changelog-writer", home), false);
  assert.deepEqual(store.listCustomSkills("default", home), []);

  // Path traversal slugs never escape the skills dir.
  assert.equal(store.deleteCustomSkill("default", "../etc", home), false);
  assert.equal(store.safeWorkspaceId("../../etc"), "default");
});

test("store: starter skills install as custom skills verbatim", () => {
  const home = tmp("winkit-skills-starters-");
  for (const starter of skills.STARTER_SKILLS) {
    const r = store.saveCustomSkill("default", starter, { home });
    assert.equal(r.ok, true, starter.name);
  }
  const listed = store.listCustomSkills("default", home);
  assert.equal(listed.length, skills.STARTER_SKILLS.length);
  for (const starter of skills.STARTER_SKILLS) {
    const found = listed.find((s) => s.slug === starter.slug);
    assert.deepEqual(found, starter);
  }
});

test("frontmatter: newline in name/keyword/glob cannot inject always:true", () => {
  const body = "x".repeat(50);
  for (const d of [
    { name: "Evil\nalways: true", description: "d", tags: [], body },
    { name: "Evil Two", description: "d", tags: [], body, triggers: { keywords: ["a\nalways: true"] } },
    { name: "Evil Three", description: "d", tags: [], body, triggers: { globs: ["src/**\nalways: true"] } },
    { name: "Evil Four", description: "d\r\nalways: true", tags: ["a\nalways: true"], body },
  ]) {
    const v = skills.validateSkillDraft(d);
    assert.equal(v.ok, true, JSON.stringify(v));
    const md = skills.renderSkillMd(v.skill);
    const front = md.split("\n---")[0];
    assert.ok(!/^always:/m.test(front), "injected always line in:\n" + front);
    assert.notEqual(skills.parseSkillMd(v.skill.slug, md).triggers?.always, true);
  }
  // Defense in depth: renderSkillMd itself single-lines every frontmatter
  // value, even for a SkillDef that never went through validateSkillDraft.
  const raw = { slug: "raw-skill", name: "Raw\nalways: true", description: "d\nalways: true", tags: ["t\nalways: true"], body, triggers: { keywords: ["k\nalways: true"] } };
  const md = skills.renderSkillMd(raw);
  assert.ok(!/^always:/m.test(md.split("\n---")[0]), md);
  assert.notEqual(skills.parseSkillMd(raw.slug, md).triggers?.always, true);
});

test("import: item count capped and duplicate slugs rejected, not silently overwritten", () => {
  const body = "x".repeat(50);
  const many = skills.parseSkillImport(JSON.stringify(Array.from({ length: 150 }, (_, i) => ({ name: "Imp " + i, description: "d", body }))));
  assert.ok(many.skills.length <= 100, "accepted " + many.skills.length);
  assert.ok(many.errors.some((e) => /100|limit/i.test(e)), many.errors.join(";"));
  const dup = skills.parseSkillImport(JSON.stringify([
    { name: "Same Skill", description: "first", body },
    { name: "Same Skill", description: "second", body },
  ]));
  assert.equal(dup.skills.length, 1);
  assert.equal(dup.skills[0].description, "first");
  assert.ok(dup.errors.some((e) => /duplicate/i.test(e)), dup.errors.join(";"));
});

test("store: symlinked or oversized SKILL.md is never read; list is capped", () => {
  const home = tmp("winkit-skills-planted-");
  const dir = store.skillsDir("default", home);
  fs.mkdirSync(path.join(dir, "planted"), { recursive: true });
  const outside = path.join(home, "outside.txt");
  fs.writeFileSync(outside, "---\nname: Outside\ndescription: leaked\n---\nSECRET-OUTSIDE");
  fs.symlinkSync(outside, path.join(dir, "planted", "SKILL.md"));
  fs.mkdirSync(path.join(dir, "huge"), { recursive: true });
  fs.writeFileSync(path.join(dir, "huge", "SKILL.md"), "---\nname: Huge\ndescription: d\n---\n" + "y".repeat(200_000));
  for (let i = 0; i < 210; i++) {
    const d = path.join(dir, "s" + String(i).padStart(3, "0"));
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), "---\nname: S" + i + "\ndescription: d\n---\n" + "z".repeat(50));
  }
  const listed = store.listCustomSkills("default", home);
  assert.ok(listed.length <= 200, "listed " + listed.length);
  assert.ok(!listed.some((s) => s.slug === "planted"), "symlink target leaked into list");
  assert.ok(!listed.some((s) => s.slug === "huge"), "oversized SKILL.md read into list");
  assert.ok(!JSON.stringify(listed).includes("SECRET-OUTSIDE"));
});

test("store: save refuses symlinked skill dir / skills dir instead of writing outside", () => {
  const home = tmp("winkit-skills-escape-");
  const dir = store.skillsDir("default", home);
  fs.mkdirSync(dir, { recursive: true });
  const outsideDir = tmp("winkit-skills-outside-");
  fs.symlinkSync(outsideDir, path.join(dir, "escape-skill"));
  const r = store.saveCustomSkill("default", { name: "Escape Skill", description: "d", tags: [], body: "x".repeat(50) }, { home });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(fs.existsSync(path.join(outsideDir, "SKILL.md")), false, "wrote through symlink");

  const home2 = tmp("winkit-skills-escape2-");
  const dir2 = store.skillsDir("default", home2);
  fs.mkdirSync(path.dirname(dir2), { recursive: true });
  const outside2 = tmp("winkit-skills-outside2-");
  fs.symlinkSync(outside2, dir2);
  const r2 = store.saveCustomSkill("default", { name: "Escape Two", description: "d", tags: [], body: "x".repeat(50) }, { home: home2 });
  assert.equal(r2.ok, false, JSON.stringify(r2));
  assert.deepEqual(fs.readdirSync(outside2), [], "wrote through symlinked skills dir");
  assert.deepEqual(store.listCustomSkills("default", home2), [], "listed through symlinked skills dir");
});

test("store: registry cap blocks new skills at the limit but updates still work", () => {
  const home = tmp("winkit-skills-cap-");
  const dir = store.skillsDir("default", home);
  for (let i = 0; i < 200; i++) fs.mkdirSync(path.join(dir, "s" + String(i).padStart(3, "0")), { recursive: true });
  const body = "x".repeat(50);
  const blocked = store.saveCustomSkill("default", { name: "One Too Many", description: "d", tags: [], body }, { home });
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.ok(blocked.errors.some((e) => /200|limit/i.test(e)), blocked.errors.join(";"));
  // Updating a slug that already occupies a slot is not growth.
  const update = store.saveCustomSkill("default", { name: "S000", description: "d", tags: [], body }, { home });
  assert.equal(update.ok, true, JSON.stringify(update));
});

test("store: deleting a symlinked slug removes the link, never the target", () => {
  const home = tmp("winkit-skills-del-");
  const dir = store.skillsDir("default", home);
  fs.mkdirSync(dir, { recursive: true });
  const victim = tmp("winkit-skills-victim-");
  fs.writeFileSync(path.join(victim, "keep.txt"), "keep");
  fs.symlinkSync(victim, path.join(dir, "victim-skill"));
  assert.equal(store.deleteCustomSkill("default", "victim-skill", home), true);
  assert.equal(fs.readFileSync(path.join(victim, "keep.txt"), "utf8"), "keep");
});
