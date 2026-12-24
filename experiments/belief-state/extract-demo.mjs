/**
 * Extraction demo: can beliefs be recovered from a raw transcript?
 *
 *   node --import ./tests/register-ts-loader.mjs experiments/belief-state/extract-demo.mjs
 *
 * Runs on the synthetic session, where the seeded belief events are ground
 * truth, so extraction quality is measurable instead of assumed:
 *
 *   - extractor recall : probe values present in any extracted belief value
 *                        (before the projection budget);
 *   - retention        : probe values present in the projected prompt;
 *   - stale-only/any   : superseded values carried into the prompt.
 *
 * Three methods at equal budget: the real 4-tier compiler, the belief runtime
 * fed by mechanical extraction, and the belief runtime fed the seeded truth
 * (the ceiling).
 */

import { compilePromptContext } from "../../src/lib/contextEngine.ts";
import { buildSession } from "./simulate.ts";
import { replay, probesFor, TASK } from "./compare.ts";
import { extractBeliefs } from "./extract.ts";
import { applyEvent, createBeliefState } from "./beliefs.ts";
import { projectBeliefs, promptContains } from "./project.ts";

const estimateTokens = (t) => Math.ceil(String(t).length / 4);
const pct = (n) => (n * 100).toFixed(0).padStart(3) + "%";

const METHODS = ["current-compiler", "extracted-beliefs", "oracle-beliefs"];
const LABELS = { "current-compiler": "4-tier compiler", "extracted-beliefs": "BSR from raw transcript", "oracle-beliefs": "BSR oracle (ceiling)" };

const session = buildSession(7);
const rows = [];
let lastStats = null;
let lastRecall = null;

for (const checkpoint of session.checkpoints) {
  const data = replay(session, checkpoint);
  const probes = probesFor(data.state);

  const { events, stats } = extractBeliefs(data.turns);
  lastStats = stats;
  const extracted = createBeliefState();
  for (const e of events) applyEvent(extracted, e);
  const extractedText = events.map((e) => ("value" in e ? e.value : "")).join("\n");
  lastRecall = probes.length ? probes.filter((p) => promptContains(extractedText, p.value)).length / probes.length : 1;

  for (const budget of [1000, 2000, 4000]) {
    const input = { budget, task: TASK, pinnedRules: data.pinnedRules, turns: data.turns, summaries: data.summaries, memories: data.memories, topK: 8, now: Date.parse("2026-12-13T00:00:00Z") + checkpoint * 60_000 };
    const prompts = {
      "current-compiler": compilePromptContext(input).promptText,
      "extracted-beliefs": projectBeliefs(extracted, { budget, task: TASK, pinnedRules: data.pinnedRules, turns: data.turns, recentWindowShare: 0.3 }).promptText,
      "oracle-beliefs": projectBeliefs(data.state, { budget, task: TASK, pinnedRules: data.pinnedRules, turns: data.turns, recentWindowShare: 0.3 }).promptText,
    };
    for (const method of METHODS) {
      const prompt = prompts[method];
      rows.push({
        method,
        budget,
        retention: probes.length ? probes.filter((p) => promptContains(prompt, p.value)).length / probes.length : 1,
        staleOnly: probes.filter((p) => p.stale.some((s) => promptContains(prompt, s)) && !promptContains(prompt, p.value)).length,
        staleAny: probes.filter((p) => p.stale.some((s) => promptContains(prompt, s))).length,
        tokens: estimateTokens(prompt),
      });
    }
  }
}

console.log(`Extraction demo · ${session.length} turns · checkpoints ${session.checkpoints.join("/")} · seed ${session.seed}`);
console.log(`Extractor at the final checkpoint: ${lastStats.beliefs} beliefs (${lastStats.files} files, ${lastStats.commands} cmds, ${lastStats.urls} urls, ${lastStats.errors} errors, ${lastStats.prose} prose) · value-level recall ${pct(lastRecall)}\n`);
console.log("budget  method                       retention  stale-only  stale-any  tokens");
for (const budget of [1000, 2000, 4000]) {
  for (const method of METHODS) {
    const list = rows.filter((r) => r.budget === budget && r.method === method);
    const mean = (fn) => list.reduce((n, r) => n + fn(r), 0) / list.length;
    console.log(`${String(budget).padEnd(8)}${LABELS[method].padEnd(27)}${pct(mean((r) => r.retention))}      ${mean((r) => r.staleOnly).toFixed(1)}         ${mean((r) => r.staleAny).toFixed(1)}        ${Math.round(mean((r) => r.tokens))}`);
  }
}

const at2k = (method) => {
  const list = rows.filter((r) => r.budget === 2000 && r.method === method);
  return list.reduce((n, r) => n + r.retention, 0) / list.length;
};
const verdict = at2k("extracted-beliefs") >= at2k("current-compiler") ? "GO: raw extraction matches the compiler; a protocol experiment is worth it" : "NO-GO STANDS: raw extraction cannot match the compiler; BSR needs an agent-emitted belief protocol";
console.log(`\n@2k: compiler ${pct(at2k("current-compiler"))} · extracted ${pct(at2k("extracted-beliefs"))} · oracle ${pct(at2k("oracle-beliefs"))}`);
console.log(verdict);
