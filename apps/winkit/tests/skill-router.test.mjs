import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const sr = await import("../src/lib/skillRouter.ts");
const skills = await import("../src/lib/skills.ts");
const compiler = await import("../src/lib/agentConfigCompiler.ts");

const draft = {
  name: "Release Notes Writer",
  description: "Draft release notes from git history.",
  tags: ["git", "writing"],
  body: "## Workflow\n1. Read git log since the last tag.\n2. Group changes by user impact.\n\n## Output format\nMarkdown with Highlights, Fixes, Breaking changes.",
};

/* ───────────── glob + token primitives ───────────── */

test("globs match workspace paths including **/ zero directories, brace alternation and bare basenames", () => {
  assert.equal(sr.matchGlob("src/**/*.ts", "src/a/b.ts"), true);
  assert.equal(sr.matchGlob("src/**/*.ts", "src/a.ts"), true, "**/ also matches zero directories");
  assert.equal(sr.matchGlob("src/**/*.ts", "lib/a.ts"), false);
  assert.equal(sr.matchGlob("src/*.ts", "src/a/b.ts"), false, "single * stays inside one segment");
  assert.equal(sr.matchGlob("**/*.tsx", "/workspace/src/components/X.tsx"), true);
  assert.equal(sr.matchGlob("*.md", "docs/readme.md"), true, "patterns without a slash match the basename");
  assert.equal(sr.matchGlob("docs/*.md", "docs/readme.md"), true);
  assert.equal(sr.matchGlob("**/*.{ts,tsx}", "a/b.tsx"), true, "brace alternation");
  assert.equal(sr.matchGlob("**/*.{ts,tsx}", "a/b.css"), false);
  assert.equal(sr.matchGlob("src/?.ts", "src/a.ts"), true);
  assert.equal(sr.matchGlob("src/?.ts", "src/ab.ts"), false);
  assert.equal(sr.matchGlob("", "a.ts"), false);
  assert.equal(sr.matchGlob("src/**", ""), false);
  assert.equal(sr.matchGlob("./src/**/*.ts", "src/x.ts"), true, "leading ./ is normalized");
  assert.equal(sr.normalizeWorkspacePath("/workspace/src/x.ts"), "src/x.ts");
});

test("tokenization drops stopwords and duplicates", () => {
  assert.deepEqual(sr.tokenize("Review the PR diff, please"), ["review", "pr", "diff"]);
  assert.deepEqual(sr.tokenize(""), []);
  assert.equal(sr.estimateTokens("abcd"), 1);
  assert.equal(sr.estimateTokens("abcde"), 2);
});

/* ───────────── JIT skill selection ───────────── */

const library = [
  { id: "pr-reviewer", name: "PR Reviewer", description: "Review a diff and pull request for bugs.", tags: ["review", "git"], triggers: { keywords: ["review", "diff"] }, body: "REVIEW BODY" },
  { id: "ui-qa", name: "UI QA Tester", description: "QA the web UI in a browser.", tags: ["ui", "testing"], triggers: { globs: ["**/*.tsx"] }, body: "QA BODY" },
  { id: "data-extractor", name: "Data Extractor", description: "Extract structured data into CSV or JSON.", tags: ["data", "csv"], body: "DATA BODY" },
];

test("prompt keywords, touched-file globs and intents mount only the relevant skills", () => {
  const sel = sr.selectJitContext({ prompt: "review this diff", files: ["src/app/page.tsx"], skills: library, maxSkills: 2 });
  assert.deepEqual(
    sel.skills.map((s) => s.item.id),
    ["pr-reviewer", "ui-qa"],
  );
  assert.equal(sel.unmountedSkills.length, 1);
  assert.match(sel.index, /data-extractor/);
  assert.match(sel.text, /REVIEW BODY/);
  assert.ok(!sel.text.includes("DATA BODY"), "unmounted bodies are never injected");
  assert.ok(sel.skills[0].reasons.some((r) => r.startsWith("keyword:review")));
  assert.ok(sel.skills[0].reasons.some((r) => r === "intent:review"));
  assert.ok(sel.skills[1].reasons.some((r) => r.startsWith("glob:")));
  assert.deepEqual(sel.skills[1].matchedFiles, ["src/app/page.tsx"]);
});

test("always-on skills mount first even with an empty prompt, and caps are honoured", () => {
  const always = { id: "always", name: "Always", description: "Pinned workflow", triggers: { always: true }, body: "ALWAYS BODY" };
  const sel = sr.selectJitContext({ prompt: "", skills: [library[0], always], maxSkills: 1 });
  assert.deepEqual(
    sel.skills.map((s) => s.item.id),
    ["always"],
  );
  assert.match(sel.text, /ALWAYS BODY/);
  assert.match(sel.index, /pr-reviewer/);
});

test("an unrelated prompt mounts nothing but keeps the on-demand index", () => {
  const sel = sr.selectJitContext({ prompt: "deploy the staging cluster", skills: library });
  assert.equal(sel.skills.length, 0);
  assert.match(sel.index, /pr-reviewer/);
  assert.match(sel.index, /ui-qa/);
  assert.match(sel.text, /jit_context/);
});

test("selection is deterministic and stable across shuffles of equal scores", () => {
  const a = sr.selectJitContext({ prompt: "review the diff", files: ["x.tsx"], skills: library });
  const b = sr.selectJitContext({ prompt: "review the diff", files: ["x.tsx"], skills: library });
  assert.deepEqual(a, b);
});

test("token reduction vs a naive full dump is large with many installed skills", () => {
  const many = Array.from({ length: 16 }, (_, i) => ({
    id: "skill-" + i,
    name: "Skill " + i,
    description: "Workflow number " + i + " for routine chores.",
    tags: ["chore", ...(i === 3 ? ["review"] : [])],
    triggers: i === 3 ? { keywords: ["review"] } : undefined,
    body: ("step " + i + " ").repeat(120).trim(), // ~800 chars each
  }));
  const sel = sr.selectJitContext({ prompt: "review this change", skills: many, maxSkills: 2 });
  assert.equal(sel.skills[0].item.id, "skill-3");
  assert.ok(sel.tokens.naive > sel.tokens.selected * 4, `naive ${sel.tokens.naive} vs selected ${sel.tokens.selected}`);
  assert.ok(sel.tokens.savedPct > 70, String(sel.tokens.savedPct));
  assert.equal(sel.tokens.naive - sel.tokens.selected, sel.tokens.saved);
});

/* ───────────── JIT MCP selection ───────────── */

test("MCP servers mount by name/tool evidence and only their best tools are injected", () => {
  const mcpServers = [
    {
      id: "github",
      tools: [
        { name: "list_issues", description: "List issues", inputSchema: { type: "object", properties: { repo: { type: "string" } } } },
        { name: "create_pr", description: "Open a pull request", inputSchema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } } } },
      ],
      tags: ["git"],
    },
    { id: "filesystem", tools: [{ name: "read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } }] },
    { id: "disabled-server", enabled: false, tools: [{ name: "never", inputSchema: { type: "object" } }] },
  ];
  const sel = sr.selectJitContext({ prompt: "open a pull request on github", skills: [], mcpServers, maxMcpServers: 1 });
  assert.equal(sel.mcp.length, 1);
  assert.equal(sel.mcp[0].item.id, "github");
  assert.equal(sel.mcp[0].tools[0].name, "create_pr", "most relevant tool first");
  assert.ok(sel.tokens.naive > sel.tokens.selected, "only mounted tool schemas count as selected");
  assert.ok(!sel.text.includes("read_file"));
  assert.match(sel.text, /MCP servers mounted: github \(create_pr/);

  // A prompt naming a tool mounts its server even without a server-name hit.
  const toolSel = sr.selectJitContext({ prompt: "please read_file on the config", skills: [], mcpServers, maxMcpServers: 1 });
  assert.equal(toolSel.mcp[0].item.id, "filesystem");
  assert.deepEqual(
    toolSel.mcp[0].tools.map((t) => t.name),
    ["read_file"],
  );
});

/* ───────────── compiler integration ───────────── */

test("compileAgentConfig injects the JIT block into the runtime policy and accounts for the savings", () => {
  const heavy = library.map((s) => ({ ...s, body: s.body + " " + "detail ".repeat(120) }));
  const plan = compiler.compileAgentConfig(null, { prompt: "review this diff", touchedFiles: ["src/components/App.tsx"], skills: heavy });
  assert.ok(plan.context);
  assert.deepEqual(plan.context.mountedSkills, ["pr-reviewer", "ui-qa"]);
  assert.match(plan.runtimePolicy, /<jit_context>/);
  assert.match(plan.runtimePolicy, /REVIEW BODY/);
  assert.ok(plan.context.tokens.naive > plan.context.tokens.selected, JSON.stringify(plan.context.tokens));
  assert.ok(plan.inspectorSummary.some((x) => x.label === "jit"));

  const plain = compiler.compileAgentConfig(null);
  assert.equal(plain.context, null);
  assert.ok(!plain.runtimePolicy.includes("<jit_context>"));
  assert.notEqual(plan.fingerprint, plain.fingerprint);

  const disabled = compiler.compileAgentConfig(null, { skills: library, jit: { enabled: false } });
  assert.equal(disabled.context, null);
  assert.equal(disabled.runtimePolicy, plain.runtimePolicy);
});

test("the runtime policy stays inside the daemon's 8k cap with the full directive set plus JIT", () => {
  const plan = compiler.compileAgentConfig({ Speed: 0, Effort: 100, Quality: 100, "Context Breadth": 100 }, { prompt: "review this diff", skills: library, jit: { maxChars: 2400 } });
  assert.ok(plan.runtimePolicy.length <= 8000, String(plan.runtimePolicy.length));
  assert.match(plan.runtimePolicy, /<runtime_policy>/);
  assert.match(plan.runtimePolicy, /<jit_context>/);
});

/* ───────────── triggers in skills.ts ───────────── */

test("skill triggers validate, normalize, dedupe and drop unusable entries", () => {
  const v = skills.validateSkillDraft({ ...draft, triggers: { keywords: "Review, Diff, review, ", globs: ["src/**/*.{ts,tsx}", "x".repeat(121)], always: true } });
  assert.equal(v.ok, true);
  assert.deepEqual(v.skill.triggers, { keywords: ["review", "diff"], globs: ["src/**/*.{ts,tsx}"], always: true });

  const clean = skills.validateSkillDraft({ ...draft, triggers: { keywords: ["", "x".repeat(33)], globs: 42, always: false } });
  assert.equal(clean.ok, true);
  assert.equal(clean.skill.triggers, undefined, "nothing usable means no triggers key");

  const alt = skills.validateSkillDraft({ ...draft, triggers: { files: ["**/*.md"], keyword: ["changelog"], always: "true" } });
  assert.deepEqual(alt.skill.triggers, { keywords: ["changelog"], globs: ["**/*.md"], always: true });
  assert.deepEqual(skills.splitTriggerList("**/*.{ts,tsx}, *.md"), ["**/*.{ts,tsx}", "*.md"]);
});

test("triggers round-trip through SKILL.md frontmatter and the export/import JSON", () => {
  const v = skills.validateSkillDraft({ ...draft, triggers: { keywords: ["release", "changelog"], globs: ["CHANGELOG.md", "docs/**/*.md"], always: false } });
  const md = skills.renderSkillMd(v.skill);
  assert.match(md, /^keywords: release, changelog$/m);
  assert.match(md, /^globs: CHANGELOG\.md, docs\/\*\*\/\*\.md$/m);
  assert.ok(!md.includes("always:"));
  assert.deepEqual(skills.parseSkillMd(v.skill.slug, md), v.skill);

  const exported = JSON.parse(skills.skillExportJson(v.skill));
  assert.deepEqual(exported.triggers, v.skill.triggers);
  assert.deepEqual(skills.parseSkillImport(JSON.stringify(exported)).skills[0], v.skill);

  // No triggers -> the exact legacy shape is preserved.
  const plain = skills.validateSkillDraft(draft).skill;
  assert.deepEqual(Object.keys(JSON.parse(skills.skillExportJson(plain))).sort(), ["body", "description", "name", "tags", "winkitSkill"]);
});

test("starter skills carry triggers and still survive the SKILL.md round trip", () => {
  for (const starter of skills.STARTER_SKILLS) {
    assert.ok(starter.triggers, starter.name + " should ship JIT hints");
    assert.equal(skills.validateSkillDraft(starter).ok, true, starter.name);
    assert.deepEqual(skills.parseSkillMd(starter.slug, skills.renderSkillMd(starter)), starter);
  }
  const selection = sr.selectJitContext({ prompt: "review this pull request diff", skills: skills.STARTER_SKILLS.map(sr.normalizeSkillCandidate) });
  assert.equal(selection.skills[0].item.id, "pr-reviewer");
  assert.ok(selection.tokens.savedPct > 50, String(selection.tokens.savedPct));
});
