#!/usr/bin/env node
// Winkit Ollama tool-calling reliability harness (focus plan lane 3).
//
//   node scripts/ollama-tool-harness.mjs --model qwen3:8b [--model qwen2.5-coder:14b]
//   node scripts/ollama-tool-harness.mjs --host http://127.0.0.1:11434 --model llama3.1:8b --json
//   node scripts/ollama-tool-harness.mjs --mock            # SIMULATED mock endpoint
//   node scripts/ollama-tool-harness.mjs --mock weak
//
// Real runs score the named model on the fixed fixture suite
// (shared/ollama-tool-harness.mjs) via Ollama's native /api/chat.
// --mock runs against a scripted simulated endpoint for environments with
// no Ollama/GPU; its output is bannered SIMULATED and must never be quoted
// as a real model measurement.

import {
  runToolHarness, formatHarnessReport, createSimulatedOllamaFetch, measuredFromHarness,
} from "../shared/ollama-tool-harness.mjs";
import { routingTierForOllamaModel } from "../shared/ollama-catalog.mjs";

export function parseArgs(argv = []) {
  const out = { host: "http://127.0.0.1:11434", models: [], mock: null, json: false, timeoutMs: 120000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--host") out.host = argv[++i] ?? out.host;
    else if (a === "--model") out.models.push(...String(argv[++i] ?? "").split(",").filter(Boolean));
    else if (a === "--mock") out.mock = ["strong", "weak"].includes(argv[i + 1]) ? argv[++i] : "both";
    else if (a === "--json") out.json = true;
    else if (a === "--timeout-ms") out.timeoutMs = Number(argv[++i]) || out.timeoutMs;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const USAGE = `Usage:
  node scripts/ollama-tool-harness.mjs --model <ollama-tag> [--model <tag>] [--host http://127.0.0.1:11434] [--json]
  node scripts/ollama-tool-harness.mjs --mock [strong|weak]   # simulated endpoint, not a real measurement`;

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help || (!args.mock && !args.models.length)) {
    console.log(USAGE);
    return args.help ? 0 : 2;
  }
  const runs = [];
  if (args.mock) {
    const profiles = args.mock === "both" ? ["strong", "weak"] : [args.mock];
    for (const profile of profiles) {
      runs.push(await runToolHarness({
        model: `simulated-${profile} (mock, not a real model)`,
        fetchImpl: createSimulatedOllamaFetch(profile),
        simulated: true,
      }));
    }
  } else {
    for (const model of args.models) {
      runs.push(await runToolHarness({ host: args.host, model, timeoutMs: args.timeoutMs }));
    }
  }
  if (args.json) {
    console.log(JSON.stringify(runs.map((r) => ({
      ...r,
      measured: measuredFromHarness(r),
      routingTier: r.simulated ? null : routingTierForOllamaModel(r.model, measuredFromHarness(r)),
    })), null, 2));
  } else {
    console.log(formatHarnessReport(runs));
    for (const r of runs) {
      console.log(r.simulated
        ? `${r.model}: simulated — no routing tier is derived from mock scores.`
        : `${r.model}: measured ${r.passed}/${r.total} → routing tier ${routingTierForOllamaModel(r.model, measuredFromHarness(r)) ?? "none (not in catalog / no tool calling)"}`);
    }
  }
  return runs.every((r) => r.score > 0) ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => { process.exitCode = code; }, (e) => {
    console.error("ollama-tool-harness failed:", e?.message ?? e);
    process.exitCode = 1;
  });
}
