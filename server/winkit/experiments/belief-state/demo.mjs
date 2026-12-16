/**
 * Belief-State Runtime demo.
 *
 *   node --import ./tests/register-ts-loader.mjs experiments/belief-state/demo.mjs
 *
 * Runs the same 160-turn session through four context methods at three budgets,
 * checks the hard invariants (budget, determinism) and prints the last-checkpoint
 * prompts side by side.
 */

import { METHOD_LABELS, runComparison } from "./compare.ts";

const pct = (n) => (n * 100).toFixed(0).padStart(3) + "%";
const num = (n) => n.toFixed(1).padStart(4);

const { rows, details, session } = runComparison();

console.log(`Belief-State Runtime · session seed=${session.seed} turns=${session.length} checkpoints=${session.checkpoints.join(",")}`);

for (const budget of [...new Set(rows.map((r) => r.budget))]) {
  console.log(`\n=== budget ${budget} tokens ===`);
  console.log("method                 retention  stale-only  stale-any  disputes  tokens");
  for (const row of rows.filter((r) => r.budget === budget)) {
    console.log(`${METHOD_LABELS[row.method].padEnd(22)} ${pct(row.retention)}     ${num(row.staleOnly)}       ${num(row.staleAny)}      ${num(row.disputesShown)}/${num(row.disputes)}   ${Math.round(row.tokens)}`);
  }
}

/* ── hard invariants ── */
const over = details.filter((d) => d.tokens > d.budget);
console.log(over.length ? `\nFAIL: ${over.length} measurement(s) exceeded budget` : "\nOK: no method ever exceeded its token budget");

const again = runComparison();
const key = (d) => JSON.stringify([d.method, d.checkpoint, d.budget, d.tokens, d.kept, d.staleOnly]);
const deterministic = JSON.stringify(again.details.map(key)) === JSON.stringify(details.map(key));
console.log(deterministic ? "OK: deterministic (identical results on re-run)" : "FAIL: non-deterministic results");

/* ── what each method forgot at the final checkpoint, 2k budget ── */
const final = details.filter((d) => d.checkpoint === session.checkpoints[session.checkpoints.length - 1] && d.budget === 2000);
console.log("\n=== forgotten active facts @ final checkpoint / 2k tokens ===");
for (const m of final) {
  const missing = m.missing.slice(0, 6);
  console.log(`${METHOD_LABELS[m.method].padEnd(22)} ${m.missing.length}/${m.probes} missing${missing.length ? " → " + missing.join(", ") : ""}${m.missing.length > 6 ? ", …" : ""}`);
  if (m.staleLeaked.length) console.log(`${"".padEnd(22)} stale leaked → ${m.staleLeaked.slice(0, 4).join(", ")}`);
}

/* ── seed robustness ── */
console.log("\n=== seed robustness @2k tokens: mean retention ===");
for (const seed of [7, 11, 23]) {
  const r = runComparison({ seed, budgets: [2000] });
  const pick = (m) => ((r.rows.find((x) => x.method === m)?.retention ?? 0) * 100).toFixed(0) + "%";
  console.log(`seed ${String(seed).padEnd(2)}  4-tier+memory ${pick("current-compiler+memory").padStart(4)}  ·  belief runtime ${pick("belief-runtime").padStart(4)}`);
}

/* ── side-by-side prompt excerpt ── */
const belief = final.find((d) => d.method === "belief-runtime");
const compiler = final.find((d) => d.method === "current-compiler+memory");
console.log("\n=== belief runtime prompt (first 1600 chars) ===");
console.log(belief.promptText.slice(0, 1600));
console.log("\n=== 4-tier + memory prompt (first 1600 chars) ===");
console.log(compiler.promptText.slice(0, 1600));
