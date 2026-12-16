/**
 * Context compiler benchmark.
 *
 * Runs a deterministic, large synthetic workload through compilePromptContext
 * and reports p50/p95 per call so regressions in the hot path are measurable.
 *
 *   node --import ./tests/register-ts-loader.mjs scripts/bench-context.mjs [iterations]
 *   node --cpu-prof --import ./tests/register-ts-loader.mjs scripts/bench-context.mjs
 */
import { compilePromptContext, contextBuckets } from "../src/lib/contextEngine.ts";
import { memoryFingerprint, memoryKeywords, memoryPaths } from "../src/lib/memory.ts";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const ITERATIONS = Math.max(5, Number(process.argv[2]) || 40);
  const NOW = Date.parse("2026-01-15T12:00:00Z");

  /* Deterministic PRNG so every run compiles the same input. */
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = (list) => list[Math.floor(rnd() * list.length)];

  const words = "gateway provider session checkpoint memory context daemon workspace scheduler token budget prompt turn tool file path render proxy vault auth compute preview".split(" ");
  const sentence = (n) => Array.from({ length: n }, () => pick(words)).join(" ") + ".";

  const filePaths = Array.from({ length: 40 }, (_, i) => `src/lib/module${i % 8}/file${i}.ts`);

  const memories = Array.from({ length: 400 }, (_, i) => {
    const text = `memory ${i}: ${sentence(12)} ${pick(filePaths)}`;
    return {
      id: `m${i}`,
      bucket: pick(["user_profile", "behavior_rules", "project_facts", "past_fixes"]),
      text,
      fingerprint: memoryFingerprint(text),
      source: "auto:run",
      sessionId: null,
      paths: memoryPaths(text),
      keywords: memoryKeywords(text),
      pinned: i < 10,
      hits: i % 4,
      createdAt: new Date(NOW - i * 86_400_000).toISOString(),
      updatedAt: new Date(NOW - (i % 30) * 86_400_000).toISOString(),
    };
  });

  /* 2k turns: prose, tool output, and file snapshots with sizeable bodies. */
  const turns = Array.from({ length: 2000 }, (_, i) => {
    const kind = i % 10;
    if (kind === 0) return { id: `t${i}`, role: "tool", text: `read ${pick(filePaths)}\n` + sentence(120), filePath: pick(filePaths), at: NOW - (2000 - i) * 1000 };
    if (kind === 5) return { id: `t${i}`, role: "tool", text: "bash: " + sentence(160), toolName: "bash", at: NOW - (2000 - i) * 1000 };
    if (kind === 7) return { id: `t${i}`, role: "assistant", text: sentence(80), at: NOW - (2000 - i) * 1000 };
    return { id: `t${i}`, role: "user", text: sentence(30), at: NOW - (2000 - i) * 1000 };
  });

  const summaries = Array.from({ length: 30 }, (_, i) => `summary ${i}: ${sentence(60)}`);
  const pinnedFiles = filePaths.slice(0, 12).map((path, i) => ({ path, content: sentence(i % 3 === 0 ? 400 : 40) }));
  const task = sentence(60) + " " + filePaths.slice(0, 6).join(" ");
  const budgets = [4096, 16_000, 64_000, 200_000];

  const inputFor = (budget) => ({ budget, task, pinnedRules: [sentence(40), sentence(20)], pinnedFiles, memories, turns, summaries, now: NOW });

  /* Warm up, then measure each compile. */
  for (const b of budgets) compilePromptContext(inputFor(b));
  const samples = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const budget = budgets[i % budgets.length];
    const t0 = performance.now();
    const compiled = compilePromptContext(inputFor(budget));
    contextBuckets(compiled);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const pct = (p) => samples[Math.min(samples.length - 1, Math.floor((p / 100) * samples.length))];
  const mean = samples.reduce((n, s) => n + s, 0) / samples.length;
  console.log(`context compiler bench · ${ITERATIONS} compiles · 2000 turns · 400 memories · 30 summaries · 12 pinned files`);
  console.log(`mean ${mean.toFixed(1)}ms · p50 ${pct(50).toFixed(1)}ms · p95 ${pct(95).toFixed(1)}ms · max ${samples.at(-1).toFixed(1)}ms`);

}
