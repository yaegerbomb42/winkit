#!/usr/bin/env node
// Token-efficiency benchmark CLI — counts recorded runs, invents nothing.
//
//   node evals/telemetry/run.mjs                     # famous-job corpus scorecard
//   node evals/telemetry/run.mjs --input runs.json   # recorded runs (array, or {runs:[...]})
//   node evals/telemetry/run.mjs --input runs.json --target-success 0.8 \
//       --target-tokens-per-success 50000 [--min-attempts 5] [--json]
//
// Exit codes: 0 PASS, 1 FAIL (target missed), 2 UNCERTAIN (pending kinds,
// unknown tokens, too few attempts, or no targets). The default famous-job
// scorecard is expected to be UNCERTAIN today: only the static + node-http
// fixtures have run, the other corpus kinds are pending a paired-machine
// real-repo run, and no token usage was recorded for the fixtures. That is
// the honest state — see docs/telemetry-benchmarks.md.
import { readFileSync } from "node:fs";
import { scoreBenchmark, formatBenchmark, VERDICT } from "./benchmark.mjs";

const EXIT = { [VERDICT.PASS]: 0, [VERDICT.FAIL]: 1, [VERDICT.UNCERTAIN]: 2 };

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq >= 0) { opts[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) { opts[a.slice(2)] = true; continue; }
    opts[a.slice(2)] = next;
    i++;
  }
  return opts;
}

const numOpt = (opts, name) => {
  if (opts[name] == null) return undefined;
  const n = Number(opts[name]);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
  return n;
};

/** Famous-job corpus + recorded fixture results -> benchmark runs. */
export function famousJobRuns() {
  const corpus = JSON.parse(readFileSync(new URL("../repositories/corpus.json", import.meta.url), "utf8"));
  let results = [];
  try {
    results = JSON.parse(readFileSync(new URL("../repositories/results.json", import.meta.url), "utf8"));
  } catch { /* no recorded results yet: every supported kind is pending */ }
  const byId = new Map((Array.isArray(results) ? results : []).map((r) => [r.id, r]));
  return corpus.supported.map((c) => {
    const r = byId.get(c.id);
    if (!r) return { id: c.id, kind: c.kind, pending: true };
    const checksOk = corpus.success.every((s) => r.checks?.includes(s));
    return {
      id: c.id, kind: c.kind,
      success: r.success === true && checksOk,
      // Fixture checks are deterministic verification of the recipe path,
      // not of a model task; token usage was not recorded for them.
      verified: r.success === true && checksOk,
      durationMs: r.durationMs ?? null,
      usage: r.usage ?? null,
      usages: r.usages ?? null,
      tokens: r.tokens ?? null,
    };
  });
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log("usage: node evals/telemetry/run.mjs [--input runs.json] [--target-success 0.8] [--target-tokens-per-success N] [--min-attempts N] [--json]");
    return;
  }
  let runs, title;
  if (typeof opts.input === "string") {
    const raw = JSON.parse(readFileSync(opts.input, "utf8"));
    runs = Array.isArray(raw) ? raw : raw.runs;
    if (!Array.isArray(runs)) throw new Error("--input must be a JSON array of runs or {runs:[...]}");
    title = `Token-efficiency benchmark (${opts.input})`;
  } else {
    runs = famousJobRuns();
    title = "Famous-job token-efficiency scorecard (corpus + recorded fixtures)";
  }
  const card = scoreBenchmark(runs, {
    minAttempts: numOpt(opts, "min-attempts"),
    targetSuccessRate: numOpt(opts, "target-success"),
    targetTokensPerSuccess: numOpt(opts, "target-tokens-per-success"),
  });
  console.log(opts.json ? JSON.stringify(card, null, 2) : formatBenchmark(card, title));
  process.exitCode = EXIT[card.verdict];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { main(process.argv.slice(2)); }
  catch (e) {
    console.error(`error: ${e?.message || e}`);
    process.exitCode = EXIT[VERDICT.FAIL];
  }
}
