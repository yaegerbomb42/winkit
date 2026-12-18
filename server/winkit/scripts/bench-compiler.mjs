// node --import ./tests/register-ts-loader.mjs scripts/bench-compiler.mjs /path/to/base-checkout
// Requires Python tiktoken for measurement only, not the application or tests.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import * as current from "../src/lib/contextEngine.ts";
const base = await import(pathToFileURL(resolve(process.argv[2], "src/lib/contextEngine.ts")));
const common = { budget: 16000, now: 1780000000000, pinnedRules: ["Review tests before release", "Keep existing APIs stable"], task: "Review the deployment changes", pinnedFiles: ["README.md"] };
const policy = "Inspect package configuration, run checks, and record any failures before modifying the release branch. ".repeat(3).trimEnd();
const output = Array.from({ length: 12 }, (_, i) => `worker-${i}: ready, healthy, revision 92, queue empty`).join("\n");
const fixtures = {
  scaffolding: Array.from({ length: 36 }, (_, i) => ({ id: String(i), role: i % 3 ? "assistant" : "system", text: i % 3 ? `Checking deployment step ${i}` : policy })),
  polling: Array.from({ length: 30 }, (_, i) => ({ id: String(i), role: "tool", toolName: "status", text: i % 6 ? output : `refresh ${i}` })),
  unique: Array.from({ length: 40 }, (_, i) => ({ id: String(i), role: i % 2 ? "assistant" : "user", text: `Review item ${i}: ${policy}` })),
};
const counts = texts => JSON.parse(execFileSync("python3", ["-c", "import json,sys,tiktoken; e=tiktoken.get_encoding('cl100k_base'); print(json.dumps([len(e.encode(t)) for t in json.load(sys.stdin)]))"], { input: JSON.stringify(texts), encoding: "utf8" }));
const results = [];
for (const [fixture, turns] of Object.entries(fixtures)) {
  const input = { ...common, turns };
  const compile = mod => { const c = mod.compilePromptContext(input); mod.receiptForCompiled(c); return c.promptText; };
  const tokens = counts([compile(base), compile(current)]);
  assert.ok(fixture === "unique" ? tokens[1] === tokens[0] : tokens[1] < tokens[0]);
  const samples = [[], []];
  for (let i = 0; i < 550; i++) {
    for (const k of i % 2 ? [1,0] : [0,1]) {
      const start = performance.now();
      compile(k ? current : base);
      if (i >= 50) samples[k].push(performance.now() - start);
    }
  }
  const medianMs = samples.map(list => Number(list.sort((a,b) => a-b)[250].toFixed(4)));
  results.push({ fixture, tokens, medianMs });
}
console.table(results);
const totals = [0, 1].map(i => results.reduce((n, r) => n + r.tokens[i], 0));
console.log({ totals, reductionPct: 100 * (1 - totals[1] / totals[0]) });
