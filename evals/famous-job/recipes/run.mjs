#!/usr/bin/env node
// Famous-job ONE THING proof runner.
//   node evals/famous-job/recipes/run.mjs            # fast fixtures (no installs, no network)
//   node evals/famous-job/recipes/run.mjs --real     # + real public GitHub repos (shallow clone, real install)
//   node evals/famous-job/recipes/run.mjs --real --write   # also write results.json evidence
// A clone/network failure is PENDING (infra), never a fake PASS or a
// product FAIL. Expected-failure probes must fail with the exact category
// + reason + nextStep, or the run is FAIL.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { runRecipeJob, scoreRuns } from "./recipes.mjs";

const FIXTURES = [
  { id: "fixture-static-assets", files: {
      "index.html": '<h1>Static Hello</h1><link href="styles/style.css" rel="stylesheet"><script src="app.js"></script>',
      "styles/style.css": "h1{color:red}", "app.js": "console.log('hi')" },
    marker: "Static Hello", change: { file: "index.html", from: "Static Hello", to: "Static Changed" } },
  { id: "fixture-node-subdir-main", skipInstall: true, files: {
      "package.json": JSON.stringify({ name: "x", main: "src/server.js" }),
      "src/server.js": "require('http').createServer((q,s)=>s.end('<h1>Node Hello</h1>')).listen(process.env.PORT,'127.0.0.1')" },
    marker: "Node Hello", change: { file: "src/server.js", from: "Node Hello", to: "Node Changed" } },
  { id: "fixture-docs", files: { "README.md": "# x", "docs/index.html": "<h1>Docs Hello</h1>" },
    marker: "Docs Hello", change: { file: "docs/index.html", from: "Docs Hello", to: "Docs Changed" } },
  // Honesty probes: each must fail, categorized, with reason + next step.
  { id: "probe-unsupported", expectFailure: true, expectFailureCategory: "unsupported",
    files: { "main.rs": "fn main(){}" }, marker: "anything" },
  { id: "probe-asset-broken", expectFailure: true, expectFailureCategory: "asset-broken",
    files: { "index.html": '<h1>Hi</h1><link href="missing.css" rel="stylesheet">' }, marker: "Hi" },
  { id: "probe-marker-missing", expectFailure: true, expectFailureCategory: "marker-missing", timeoutMs: 3000,
    files: { "index.html": "<h1>Actual</h1>" }, marker: "Expected But Absent" },
  { id: "probe-change-file-missing", expectFailure: true, expectFailureCategory: "change-file-missing",
    files: { "index.html": "<h1>Hi</h1>" }, marker: "Hi",
    change: { file: "nope.html", from: "Hi", to: "Bye" } },
  { id: "probe-followup-target-missing", expectFailure: true, expectFailureCategory: "followup-target-missing",
    files: { "index.html": "<h1>Hi</h1>" }, marker: "Hi",
    change: { file: "index.html", from: "Not There", to: "Bye" } },
  { id: "probe-preview-exit", expectFailure: true, expectFailureCategory: "preview", skipInstall: true, timeoutMs: 10000,
    files: { "package.json": JSON.stringify({ name: "x", main: "server.js" }),
      "server.js": "console.error('boom: missing config');process.exit(3)" }, marker: "Never" },
];

// Real public repos, pinned expectations (marker/change), HEAD recorded at
// run time. Chosen small + canonical: a static site with real assets, a
// real Express app with a real npm install, and a README-only repo that
// must be reported unsupported, never faked.
const REAL = [
  { id: "real-mdn-beginner-html-site-styled", url: "https://github.com/mdn/beginner-html-site-styled.git",
    marker: "Mozilla is cool", change: { file: "index.html", from: "Mozilla is cool", to: "Mozilla is cool — changed by Winkit" } },
  { id: "real-heroku-node-js-getting-started", url: "https://github.com/heroku/node-js-getting-started.git",
    marker: "Getting Started on Heroku with Node.js",
    // Exact <h1> context: the bare heading text also appears in nav/links,
    // so old-absent verification needs the unique heading occurrence.
    change: { file: "views/pages/index.ejs", from: "<h1>Getting Started on Heroku with Node.js</h1>", to: "<h1>Getting Started — changed by Winkit</h1>" } },
  { id: "real-octocat-hello-world", url: "https://github.com/octocat/Hello-World.git",
    expectFailure: true, expectFailureCategory: "unsupported", marker: "anything" },
];

const args = process.argv.slice(2);
const results = [];
const record = (id, r, extra = {}) => {
  const row = { id, success: r.success, kind: r.kind ?? null, checks: r.checks,
    failureCategory: r.failureCategory ?? null, reason: r.reason ?? null, nextStep: r.nextStep ?? null,
    tokens: r.tokens, durationMs: r.durationMs, ranAt: new Date().toISOString(), ...extra };
  results.push(row);
  console.log(r.success ? `PASS ${id} ${r.durationMs}ms checks=${r.checks.length} tokens=${r.tokens.total} modelCalls=${r.tokens.modelCalls}`
    : `${extra.expectFailure ? "PROBE-FAIL-OK" : "FAIL"} ${id} ${r.failureCategory}: ${r.reason}`);
  return row;
};

for (const f of FIXTURES) {
  const dir = mkdtempSync(join(tmpdir(), `fj-${f.id}-`));
  try {
    for (const [rel, content] of Object.entries(f.files)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    const r = await runRecipeJob({ dir, marker: f.marker, change: f.change ?? null,
      skipInstall: !!f.skipInstall, timeoutMs: f.timeoutMs ?? 30000 });
    record(f.id, r, { source: "fixture", expectFailure: !!f.expectFailure, expectFailureCategory: f.expectFailureCategory ?? null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (args.includes("--real")) {
  for (const repo of REAL) {
    const dir = mkdtempSync(join(tmpdir(), `fj-${repo.id}-`));
    try {
      const clone = spawnSync("git", ["clone", "--depth", "1", "-q", repo.url, join(dir, "repo")],
        { encoding: "utf8", timeout: 120000 });
      if (clone.status !== 0) {
        results.push({ id: repo.id, pending: true, reason: `clone failed (infra): ${(clone.stderr || "").trim().split("\n").pop()}`,
          source: repo.url, ranAt: new Date().toISOString() });
        console.log(`PENDING ${repo.id} clone failed (infra, not product)`);
        continue;
      }
      const head = spawnSync("git", ["-C", join(dir, "repo"), "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
      const r = await runRecipeJob({ dir: join(dir, "repo"), marker: repo.marker, change: repo.change ?? null, timeoutMs: 90000 });
      record(repo.id, r, { source: repo.url, head, expectFailure: !!repo.expectFailure,
        expectFailureCategory: repo.expectFailureCategory ?? null,
        assets: r.assets ?? null, skippedExternalAssets: r.skippedExternalAssets ?? null });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
} else {
  for (const repo of REAL) results.push({ id: repo.id, pending: true, reason: "not run (pass --real)", source: repo.url });
}

const score = scoreRuns(results);
console.log(`score pass=${score.pass} fail=${score.fail} pending=${score.pending} honestyProbes=${score.honestyProbes.pass}/${score.honestyProbes.total} tokenCoverage=${score.tokenCoverage} totalTokens=${score.totalTokens} modelCalls=${score.modelCalls} verdict=${score.verdict} efficiency=${score.efficiencyClaim}`);
if (args.includes("--write")) {
  writeFileSync(new URL("./results.json", import.meta.url),
    JSON.stringify({ ranAt: new Date().toISOString(), score, results }, null, 2) + "\n");
  console.log("wrote evals/famous-job/recipes/results.json");
}
if (score.verdict === "FAIL") process.exitCode = 1;
