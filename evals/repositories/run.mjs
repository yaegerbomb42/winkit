#!/usr/bin/env node
// Run famous-job eval: real local fixtures for static + node-http today;
// other corpus kinds stay PENDING until run against real repos on a paired
// machine (never fake passes). Usage: node evals/repositories/run.mjs
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFamousJob } from "../../server/winkit/daemon/runs/famous-job.mjs";

const results = [];
const a = mkdtempSync(join(tmpdir(), "eval-static-"));
writeFileSync(join(a, "index.html"), "<h1>Static Hello</h1>");
results.push({ id: "static-html", ...(await runFamousJob({ dir: a, marker: "Static Hello", change: { file: "index.html", from: "Static Hello", to: "Static Changed" } })) });

const b = mkdtempSync(join(tmpdir(), "eval-node-"));
writeFileSync(join(b, "package.json"), JSON.stringify({ name: "x", main: "server.js" }));
writeFileSync(join(b, "server.js"), "require('http').createServer((q,s)=>s.end('<h1>Node Hello</h1>')).listen(process.env.PORT,'127.0.0.1')");
results.push({ id: "node-http", ...(await runFamousJob({ dir: b, marker: "Node Hello", skipInstall: true, change: { file: "server.js", from: "Node Hello", to: "Node Changed" } })) });

writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify(results.map(({ id, success, checks, durationMs, failureCategory }) => ({ id, success, checks, durationMs, failureCategory })), null, 2));
for (const r of results) console.log(r.success ? `PASS ${r.id} ${r.durationMs}ms checks=${r.checks.length}` : `FAIL ${r.id} ${r.failureCategory}`);
console.log("remaining corpus kinds PENDING real-repo paired-machine run");
if (results.some((r) => !r.success)) process.exitCode = 1;
