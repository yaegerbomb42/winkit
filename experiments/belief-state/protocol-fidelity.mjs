/**
 * SCRATCH (uncommitted while swarm/6-wildcard is under review).
 *
 * The extraction experiment closed the regex path; the only remaining BSR path
 * is an agent-emitted assert/observe/resolve protocol. Before building one,
 * measure how strict it must be:
 *
 *   for assertion fidelity f in 1.0 .. 0.4, keep each assertion with
 *   probability f (observations always kept, seeded), project at 2k tokens and
 *   measure active-fact retention vs the real 4-tier compiler.
 *
 * The crossing point f* is the minimum protocol adherence needed for BSR to
 * beat the current stack.
 */

import { compilePromptContext } from "../../src/lib/contextEngine.ts";
import { buildSession, mulberry32 } from "./simulate.ts";
import { replay, probesFor, TASK } from "./compare.ts";
import { applyEvent, createBeliefState } from "./beliefs.ts";
import { projectBeliefs, promptContains } from "./project.ts";

const session = buildSession(7);
const pct = (n) => (n * 100).toFixed(0).padStart(3) + "%";

const baseline = [];
const at = [];

for (const checkpoint of session.checkpoints) {
  const data = replay(session, checkpoint);
  const probes = probesFor(data.state);
  const input = { budget: 2000, task: TASK, pinnedRules: data.pinnedRules, turns: data.turns, summaries: data.summaries, memories: data.memories, topK: 8, now: Date.parse("2026-12-13T00:00:00Z") + checkpoint * 60_000 };
  const compiled = compilePromptContext(input).promptText;
  baseline.push(probes.length ? probes.filter((p) => promptContains(compiled, p.value)).length / probes.length : 1);

  const events = [];
  let count = 0;
  for (const step of session.steps) {
    if (count >= checkpoint && step.turn) break;
    if (step.turn) {
      count++;
      continue;
    }
    if (step.belief) events.push(step.belief);
  }

  for (const fidelity of [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4]) {
    const rng = mulberry32(1000 + checkpoint);
    const state = createBeliefState();
    for (const event of events) {
      const isAssert = event.type === "assert" || event.type === "resolve";
      if (isAssert && rng() > fidelity) continue;
      applyEvent(state, event);
    }
    const projected = projectBeliefs(state, { budget: 2000, task: TASK, pinnedRules: data.pinnedRules, turns: data.turns, recentWindowShare: 0.3 }).promptText;
    const retention = probes.length ? probes.filter((p) => promptContains(projected, p.value)).length / probes.length : 1;
    const row = at.find((r) => r.fidelity === fidelity);
    if (row) row.values.push(retention);
    else at.push({ fidelity, values: [retention] });
  }
}

const mean = (list) => list.reduce((n, v) => n + v, 0) / list.length;
const base = mean(baseline);
console.log(`assertion-fidelity sensitivity @2k tokens (mean over ${session.checkpoints.length} checkpoints, seed 7)`);
console.log(`4-tier compiler baseline: ${pct(base)}\n`);
console.log("fidelity  belief retention  beats baseline?");
for (const row of at.sort((a, b) => b.fidelity - a.fidelity)) {
  const value = mean(row.values);
  console.log(`${(row.fidelity * 100).toFixed(0).padStart(6)}%  ${pct(value)}              ${value >= base ? "yes" : "no"}`);
}
const crossing = at.sort((a, b) => b.fidelity - a.fidelity).find((r) => mean(r.values) < base);
console.log(`\nminimum protocol fidelity to beat the current stack: > ${crossing ? ((crossing.fidelity + 0.1) * 100).toFixed(0) : "40"}%`);
