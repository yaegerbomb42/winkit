import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { applyPatchesAtomic } from "../daemon/tools/coding.mjs";
import {
  assembleStepContext, benchmarkContextVsNaive, buildRepoMap, gitCheckpoint, gitRollback,
  runCodeLoop, selectAffectedTests, trajectoryDiffView,
} from "../daemon/tools/code-loop.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-codeloop-"));

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout.trim();
}

function initRepo(root) {
  git(root, ["init"]);
  git(root, ["config", "user.email", "winkit@example.test"]);
  git(root, ["config", "user.name", "Winkit Test"]);
}

function writeFixture(root, { broken = false } = {}) {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  const filler = Array.from({ length: 80 }, (_, i) => `export const pad${i} = ${i};`).join("\n");
  fs.writeFileSync(path.join(root, "src", "math.mjs"),
    `${filler}\nexport function add(a, b) {\n  return a + b;\n}\n`);
  fs.writeFileSync(path.join(root, "src", "unrelated.mjs"),
    `${filler}\nexport function noop() { return 0; }\n`);
  fs.writeFileSync(path.join(root, "tests", "math.test.mjs"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/math.mjs";\ntest("add", () => assert.equal(add(1, 2), ${broken ? 99 : 3}));\n`);
  fs.writeFileSync(path.join(root, "tests", "unrelated.test.mjs"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { noop } from "../src/unrelated.mjs";\ntest("noop", () => assert.equal(noop(), 0));\n`);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "fixture", type: "module",
    scripts: { lint: "node -e \"process.exit(0)\"", typecheck: "node -e \"process.exit(0)\"" },
  }));
}

test("patch atomicity: failed second file writes nothing", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.mjs"), "const a = 1;\n");
  fs.writeFileSync(path.join(root, "b.mjs"), "const b = 1;\n");
  assert.throws(() => applyPatchesAtomic(root, [
    { file: "a.mjs", find: "const a = 1;", replace: "const a = 2;" },
    { file: "b.mjs", find: "missing-anchor", replace: "x" },
  ]), /anchor not found/);
  assert.equal(fs.readFileSync(path.join(root, "a.mjs"), "utf8"), "const a = 1;\n");
  assert.equal(fs.readFileSync(path.join(root, "b.mjs"), "utf8"), "const b = 1;\n");
});

test("git checkpoint rollback restores dirty tree", () => {
  const root = tmp();
  initRepo(root);
  fs.writeFileSync(path.join(root, "f.mjs"), "one\n");
  git(root, ["add", "f.mjs"]);
  git(root, ["commit", "-m", "init"]);
  fs.writeFileSync(path.join(root, "f.mjs"), "two\n");
  const cp = gitCheckpoint(root, "before");
  fs.writeFileSync(path.join(root, "f.mjs"), "three\n");
  fs.writeFileSync(path.join(root, "extra.mjs"), "new\n");
  gitRollback(root, cp);
  assert.equal(fs.readFileSync(path.join(root, "f.mjs"), "utf8"), "two\n");
  assert.equal(fs.existsSync(path.join(root, "extra.mjs")), false);
});

test("affected-only test selection skips unrelated suites", () => {
  const root = tmp();
  writeFixture(root);
  const sel = selectAffectedTests(root, ["src/math.mjs"]);
  assert.deepEqual(sel.tests, ["tests/math.test.mjs"]);
  assert.equal(sel.considered, 2);
  assert.equal(sel.affectedOnly, true);
});

test("code loop keeps a passing patch and records a trajectory diff", () => {
  const root = tmp();
  initRepo(root);
  writeFixture(root);
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "init"]);
  const traj = runCodeLoop({
    root,
    tokenBudgetPerStep: 4000,
    steps: [{ patches: [{ file: "src/math.mjs", find: "return a + b;", replace: "return a + b + 0;" }] }],
  });
  assert.equal(traj.ok, true);
  assert.equal(traj.steps[0].rolledBack, false);
  assert.match(traj.steps[0].diff, /return a \+ b \+ 0/);
  assert.deepEqual(traj.steps[0].tests.files, ["tests/math.test.mjs"]);
  assert.match(trajectoryDiffView(traj), /KEEP/);
  assert.match(fs.readFileSync(path.join(root, "src", "math.mjs"), "utf8"), /a \+ b \+ 0/);
});

test("code loop rolls back a patch that fails affected tests", () => {
  const root = tmp();
  initRepo(root);
  writeFixture(root);
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "init"]);
  const before = fs.readFileSync(path.join(root, "src", "math.mjs"), "utf8");
  const traj = runCodeLoop({
    root,
    tokenBudgetPerStep: 4000,
    steps: [{ patches: [{ file: "src/math.mjs", find: "return a + b;", replace: "return a - b;" }] }],
  });
  assert.equal(traj.ok, false);
  assert.equal(traj.steps[0].rolledBack, true);
  assert.equal(fs.readFileSync(path.join(root, "src", "math.mjs"), "utf8"), before);
  assert.match(trajectoryDiffView(traj), /ROLLBACK/);
});

test("per-step token budget refuses an oversized context before patching", () => {
  const root = tmp();
  initRepo(root);
  writeFixture(root);
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "init"]);
  const before = fs.readFileSync(path.join(root, "src", "math.mjs"), "utf8");
  const traj = runCodeLoop({
    root,
    tokenBudgetPerStep: 4,
    steps: [{ patches: [{ file: "src/math.mjs", find: "return a + b;", replace: "return a + b + 0;" }] }],
  });
  assert.equal(traj.steps[0].error, "token_budget");
  assert.equal(fs.readFileSync(path.join(root, "src", "math.mjs"), "utf8"), before);
});

test("benchmark measures fewer tokens than naive full-file context", () => {
  const root = tmp();
  writeFixture(root);
  const map = buildRepoMap(root);
  assert.ok(map.files.some((f) => f.file === "src/math.mjs" && f.symbols.includes("add")));
  const bench = benchmarkContextVsNaive(root, { query: "function add" });
  assert.ok(bench.naiveTokens > 0);
  assert.ok(bench.efficientTokens > 0);
  assert.ok(bench.efficientTokens < bench.naiveTokens, JSON.stringify(bench));
  assert.ok(bench.savedTokens > 0);
  assert.ok(bench.reductionPct > 20);
});

function writeManyFiles(root, n = 60) {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  for (let i = 0; i < n; i++) {
    const syms = Array.from({ length: 20 }, (_, j) => `export function fn${i}_${j}() { return ${j}; }`).join("\n");
    fs.writeFileSync(path.join(root, "src", `mod${String(i).padStart(3, "0")}.mjs`), syms + "\n");
  }
}

test("repo-map budget: map tokens never exceed maxTokens, elision disclosed", () => {
  const root = tmp();
  writeManyFiles(root);
  const full = buildRepoMap(root);
  assert.ok(full.mapTokens > 1000, `fixture map too small: ${full.mapTokens}`);
  const budgeted = buildRepoMap(root, { maxTokens: 200 });
  assert.ok(budgeted.mapTokens <= 200, `map ${budgeted.mapTokens} > 200 budget`);
  assert.ok(budgeted.elidedFiles > 0, "tail files must be counted as elided");
  assert.match(budgeted.text, /elided/);
  assert.ok(budgeted.mapTokens < full.mapTokens / 4, "budget must actually shrink the map");
});

test("repo-map tiers: focus files stay hot with symbols, ordering is deterministic", () => {
  const root = tmp();
  writeManyFiles(root);
  const a = buildRepoMap(root, { maxTokens: 200, focusFiles: ["src/mod059.mjs"] });
  const b = buildRepoMap(root, { maxTokens: 200, focusFiles: ["src/mod059.mjs"] });
  assert.equal(a.text, b.text, "same repo must serialize byte-identically (cache-stable prefix)");
  assert.match(a.text.split("\n")[0], /^src\/mod059\.mjs :: .*fn59_0/, "focus file first, symbols intact");
  const plain = buildRepoMap(root, { maxTokens: 100000 });
  const lines = plain.text.split("\n");
  assert.deepEqual(lines, [...lines].sort(), "unfocused map lines sorted lexicographically");
});

test("step context degrades an oversized map instead of failing the step", () => {
  const mapText = Array.from({ length: 200 }, (_, i) => `src/mod${i}.mjs :: ${"sym,".repeat(20)}`).join("\n");
  const ctx = assembleStepContext({
    mapText,
    slices: [{ label: "hot", slice: "x".repeat(400) }],
    tokenBudget: 400,
  });
  assert.equal(ctx.ok, true, JSON.stringify(ctx));
  assert.ok(ctx.tokensUsed <= 400, `used ${ctx.tokensUsed} > 400`);
  assert.match(ctx.text, /elided/);
  assert.ok(ctx.text.includes("x".repeat(400)), "hot slice survives whole");
});

test("code loop runs on a repo whose full map exceeds the step budget", () => {
  const root = tmp();
  initRepo(root);
  writeFixture(root);
  writeManyFiles(root);
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "init"]);
  assert.ok(buildRepoMap(root).mapTokens > 600, "fixture map must exceed half the step budget");
  const traj = runCodeLoop({
    root,
    tokenBudgetPerStep: 600,
    steps: [{ patches: [{ file: "src/math.mjs", find: "return a + b;", replace: "return a + b + 0;" }] }],
  });
  assert.equal(traj.ok, true, JSON.stringify(traj.steps));
  assert.equal(traj.steps[0].rolledBack, false);
  assert.ok(traj.steps[0].tokensUsed <= 600);
});
