/**
 * Real-transcript replay CLI.
 *
 *   node --import ./tests/register-ts-loader.mjs experiments/belief-state/real-transcripts.mjs [runsDir]
 *
 * Defaults to ~/.winkit/runs. Reads the daemon's own run journals; nothing is
 * committed from them (they are the user's data). Skips runs too small to be
 * meaningful and prints retention of durable entities per method/budget.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeRun, summarizeReal } from "./real-transcripts.ts";

const dir = process.argv[2] ?? path.join(os.homedir(), ".winkit", "runs");
const MAX_RUNS = 8;

const files = fs.readdirSync(dir).filter((f) => f.endsWith(".meta.json"));
const runs = [];
for (const metaFile of files) {
  const runId = metaFile.slice(0, -".meta.json".length);
  const ndjsonPath = path.join(dir, runId + ".ndjson");
  if (!fs.existsSync(ndjsonPath)) continue;
  const size = fs.statSync(ndjsonPath).size;
  runs.push({ runId, metaFile, ndjsonPath, size });
}
runs.sort((a, b) => b.size - a.size);

const rows = [];
let used = 0;
for (const run of runs.slice(0, MAX_RUNS)) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, run.metaFile), "utf8"));
  const ndjson = fs.readFileSync(run.ndjsonPath, "utf8");
  const runRows = analyzeRun(run.runId.slice(0, 8), ndjson, String(meta.prompt ?? ""));
  if (!runRows.length) continue;
  used++;
  rows.push(...runRows);
  const at2k = runRows.filter((r) => r.budget === 2000);
  const line = (method) => {
    const list = at2k.filter((r) => r.method === method);
    return list.length ? ((list.reduce((n, r) => n + r.retention, 0) / list.length) * 100).toFixed(0) + "%" : "n/a";
  };
  console.log(`${run.runId.slice(0, 8)}  ${String(Math.round(run.size / 1024)).padStart(4)}KB  checkpoints=${new Set(runRows.map((r) => r.checkpoint)).size}  @2k: sliding ${line("sliding-window").padStart(4)}  4-tier ${line("current-compiler").padStart(4)}  belief ${line("belief-runtime").padStart(4)}  "${String(meta.prompt ?? "").slice(0, 60).replace(/\n/g, " ")}"`);
}

console.log(`\n${used} real run(s) replayed\n`);
console.log("method            budget  mean retention");
for (const row of summarizeReal(rows)) {
  console.log(`${row.method.padEnd(18)}${String(row.budget).padStart(4)}   ${(row.retention * 100).toFixed(0)}%`);
}
