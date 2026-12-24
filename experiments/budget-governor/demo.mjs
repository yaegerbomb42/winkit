/**
 * Budget governor demo.
 *
 *   node --import ./tests/register-ts-loader.mjs experiments/budget-governor/demo.mjs
 *
 * Three synthetic run trajectories x three policies:
 *   none       - run to the end (today: only maxTurns bounds a run)
 *   reactive   - stop as soon as the cap is crossed (checkpoint after overspend)
 *   predictive - this governor: checkpoint when the NEXT turn is predicted to cross
 *
 * Measured per run: turns, spend, overshoot past the cap, unused headroom at
 * stop, whether a checkpoint was saved, and whether the stop was premature
 * (the next actual turn would still have fit).
 */

import { createGovernor, evaluate, markCheckpointed, recordTurn } from "./governor.ts";

const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Deterministic per-turn usage, cost in USD. */
function trajectory(kind, seed = 11) {
  const rng = mulberry32(seed);
  const turns = [];
  let atMs = 0;
  const push = (costUsd, inTok, outTok, ms) => {
    atMs += ms;
    turns.push({ costUsd, inputTokens: inTok, outputTokens: outTok, atMs });
  };
  if (kind === "steady") {
    for (let i = 0; i < 200; i++) push(0.004 + i * 0.0001 + rng() * 0.001, 2000 + i * 20, 300 + Math.floor(rng() * 120), 900 + Math.floor(rng() * 400));
  } else if (kind === "spiky") {
    for (let i = 0; i < 60; i++) push(i === 30 ? 0.7 : 0.004 + rng() * 0.002, i === 30 ? 220_000 : 2500, i === 30 ? 9000 : 300, 800 + Math.floor(rng() * 300));
  } else {
    for (let i = 0; i < 100; i++) push(i < 5 ? 0.005 : 0.01 * 1.25 ** (i - 5), 2000 * (i + 1), 400 * (i + 1), 1000 + i * 50);
  }
  return turns;
}

const CAP = 1.0;

function runNone(turns) {
  const used = turns.reduce((n, t) => n + t.costUsd, 0);
  return { turns: turns.length, used, overshoot: Math.max(0, used - CAP), checkpoint: false, premature: false };
}

function runReactive(turns) {
  let used = 0;
  let done = 0;
  for (const turn of turns) {
    used += turn.costUsd;
    done++;
    if (used >= CAP) break;
  }
  return { turns: done, used, overshoot: Math.max(0, used - CAP), checkpoint: false, premature: false };
}

function runPredictive(turns) {
  let state = createGovernor({ maxCostUsd: CAP });
  let done = 0;
  let checkpoint = false;
  for (const turn of turns) {
    const decision = evaluate(state);
    if (decision.action === "checkpoint" || decision.action === "stop") {
      checkpoint = decision.action === "checkpoint" ? true : checkpoint;
      state = markCheckpointed(state);
      break;
    }
    state = recordTurn(state, turn);
    done++;
  }
  const next = turns[done];
  const premature = !!next && state.used.costUsd + next.costUsd <= CAP;
  return { turns: done, used: state.used.costUsd, overshoot: Math.max(0, state.used.costUsd - CAP), checkpoint, premature };
}

/** Same predictive policy but with the median of the last 5 turns as the forecast (spike-robust). */
function runPredictiveMedian(turns) {
  let used = 0;
  let done = 0;
  for (const turn of turns) {
    const window = turns.slice(Math.max(0, done - 5), done).map((t) => t.costUsd).sort((a, b) => a - b);
    const predict = window.length ? window[Math.floor(window.length / 2)] : 0;
    if (predict > 0 && used + predict >= CAP) break;
    used += turn.costUsd;
    done++;
  }
  const next = turns[done];
  const premature = !!next && used + next.costUsd <= CAP;
  return { turns: done, used, overshoot: Math.max(0, used - CAP), checkpoint: true, premature };
}

const POLICIES = { none: runNone, reactive: runReactive, "pred-ewma": runPredictive, "pred-median": runPredictiveMedian };

console.log(`cost cap $${CAP.toFixed(2)} · trajectories: steady / spiky / runaway\n`);
console.log("trajectory  policy      turns   spend   overshoot  headroom  checkpoint  premature");
for (const kind of ["steady", "spiky", "runaway"]) {
  const turns = trajectory(kind);
  for (const [name, policy] of Object.entries(POLICIES)) {
    const r = policy(turns);
    console.log(`${kind.padEnd(11)} ${name.padEnd(11)} ${String(r.turns).padStart(4)}   $${r.used.toFixed(3)}   $${r.overshoot.toFixed(3)}     $${Math.max(0, CAP - r.used).toFixed(3)}    ${r.checkpoint ? "yes" : "no "}         ${r.premature ? "YES" : "no"}`);
  }
  console.log();
}
