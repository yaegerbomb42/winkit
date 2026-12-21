// Fast, offline tests for the famous-job recipes proof layer.
//   node evals/famous-job/recipes/test.mjs
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { resolveRecipe, runRecipeJob, scoreRuns, SUCCESS_CHECKS } from "./recipes.mjs";

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "fj-test-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
const pkg = (o) => JSON.stringify(o);

// Determinism: same tree -> byte-identical recipe JSON, every kind.
const kinds = [
  [{ "package.json": pkg({ dependencies: { next: "14" } }) }, "next"],
  [{ "package.json": pkg({ dependencies: { vite: "5", react: "18" } }) }, "vite-react"],
  [{ "package.json": pkg({ dependencies: { vite: "5", vue: "3" } }) }, "vue"],
  [{ "package.json": pkg({ dependencies: { vite: "5", svelte: "4" } }) }, "svelte"],
  [{ "package.json": pkg({ dependencies: { astro: "4" } }) }, "astro"],
  [{ "package.json": pkg({ dependencies: { express: "4" }, main: "src/app.js" }), "src/app.js": "" }, "express"],
  [{ "requirements.txt": "flask>=3\n", "wsgi.py": "" }, "flask"],
  [{ "package.json": pkg({ main: "src/server.js" }), "src/server.js": "" }, "node"],
  [{ "package.json": pkg({ scripts: { start: "node boot.js" } }), "boot.js": "" }, "node"],
  [{ "index.html": "<h1>x</h1>" }, "static"],
  [{ "index.html": "<h1>x</h1>", "app.js": "console.log(1)" }, "static"],
  [{ "docs/index.html": "<h1>x</h1>" }, "docs"],
  [{ "main.rs": "fn main(){}" }, "unsupported"],
  [{ "package.json": "{nope", "index.html": "<h1>x</h1>" }, "static"],
];
for (const [files, kind] of kinds) {
  const dir = fixture(files);
  const a = resolveRecipe(dir), b = resolveRecipe(dir);
  assert.equal(a.kind, kind, JSON.stringify(files));
  assert.equal(JSON.stringify(a), JSON.stringify(b), `recipe not deterministic for ${kind}`);
}
// Express with only a shell-pipeline start script: reported, not guessed.
const shellStart = resolveRecipe(fixture({
  "package.json": pkg({ dependencies: { express: "4" }, scripts: { start: "NODE_ENV=prod node server.js | tee log" } }),
}));
assert.equal(shellStart.recipe, null);
assert.match(shellStart.reason, /not a plain/);
// Flask without an app file: honest unsupported, named reason.
assert.equal(resolveRecipe(fixture({ "requirements.txt": "flask\n" })).recipe, null);
// Flask recipe: venv + discovered app, never system pip / hardcoded app.py.
const flask = resolveRecipe(fixture({ "requirements.txt": "flask\n", "main.py": "" }));
assert.equal(flask.flaskApp, "main.py");
assert.ok(JSON.stringify(flask.install).includes(".winkit-venv"));

// E2E fixture: static with real assets -> verified -> change -> verified,
// old marker gone, no browser claim, known-zero tokens.
const site = fixture({
  "index.html": '<h1>Hello</h1><link href="style.css" rel="stylesheet">',
  "style.css": "h1{}",
});
const r1 = await runRecipeJob({ dir: site, marker: "Hello", change: { file: "index.html", from: "Hello", to: "Changed" } });
assert.equal(r1.success, true, JSON.stringify(r1));
for (const c of SUCCESS_CHECKS) assert.ok(r1.checks.includes(c), `missing check ${c}`);
assert.equal(r1.browserRendered, false);
assert.deepEqual(r1.tokens, { known: true, total: 0, modelCalls: 0, source: "deterministic-recipe-no-model-call" });
assert.ok(!r1.checks.includes("browser-rendered"), "must never claim browser rendering");

// skipInstall is never dressed up as setup-complete.
const nodeDir = fixture({
  "package.json": pkg({ main: "src/server.js" }),
  "src/server.js": "require('http').createServer((q,s)=>s.end('<h1>N</h1>')).listen(process.env.PORT,'127.0.0.1')",
});
const r2 = await runRecipeJob({ dir: nodeDir, marker: "N", skipInstall: true, change: { file: "src/server.js", from: "N", to: "N2" } });
assert.equal(r2.success, true, JSON.stringify(r2));
assert.ok(r2.checks.includes("setup-skipped-by-caller") && !r2.checks.includes("setup-complete"));

// Failure honesty: every failure categorized with reason + nextStep, no throws.
const failures = [
  [fixture({ "main.rs": "" }), { marker: "x" }, "unsupported"],
  [fixture({ "index.html": '<h1>Hi</h1><img src="gone.png">' }), { marker: "Hi" }, "asset-broken"],
  [fixture({ "index.html": "<h1>Hi</h1>" }), { marker: "Absent", timeoutMs: 2000 }, "marker-missing"],
  [fixture({ "index.html": "<h1>Hi</h1>" }), { marker: "Hi", change: { file: "nope.html", from: "Hi", to: "Bye" } }, "change-file-missing"],
  [fixture({ "index.html": "<h1>Hi</h1>" }), { marker: "Hi", change: { file: "index.html", from: "Nope", to: "Bye" } }, "followup-target-missing"],
  [fixture({ "index.html": "<h1>Hi</h1>" }), {}, "unverified"],
];
for (const [dir, opts, category] of failures) {
  const r = await runRecipeJob({ dir, ...opts });
  assert.equal(r.success, false, category);
  assert.equal(r.failureCategory, category, JSON.stringify(r));
  assert.ok(r.reason && r.nextStep, `${category} must carry reason + nextStep`);
  assert.equal(r.tokens.known, true);
}

// Token coverage scoring: known-zero counts as covered; unknown and
// pending force UNCERTAIN; a real failure forces FAIL; efficiency is
// never claimed without a model baseline.
const zero = { known: true, total: 0, modelCalls: 0 };
assert.equal(scoreRuns([{ id: "a", success: true, tokens: zero }]).verdict, "PASS");
assert.equal(scoreRuns([{ id: "a", success: true, tokens: zero }]).tokenCoverage, 1);
assert.equal(scoreRuns([{ id: "a", success: true, tokens: { known: false, total: null } }]).verdict, "UNCERTAIN");
assert.equal(scoreRuns([{ id: "a", success: true, tokens: zero }, { id: "b", pending: true }]).verdict, "UNCERTAIN");
assert.equal(scoreRuns([{ id: "a", success: false, tokens: zero }]).verdict, "FAIL");
assert.equal(scoreRuns([{ id: "a", success: true, tokens: zero }]).efficiencyClaim, "UNCERTAIN-no-model-baseline");
const probeScore = scoreRuns([{ id: "p", success: false, expectFailure: true, expectFailureCategory: "unsupported",
  failureCategory: "unsupported", reason: "r", nextStep: "n", tokens: zero }]);
assert.deepEqual(probeScore.honestyProbes, { pass: 1, total: 1 });
assert.equal(probeScore.pass, 0, "honesty probes must not inflate app pass count");

console.log("recipes/test.mjs OK determinism x14, static-assets e2e, skipInstall honesty, failure honesty x6, token coverage scoring");
