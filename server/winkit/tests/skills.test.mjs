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
