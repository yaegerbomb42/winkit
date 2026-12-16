/**
 * JIT skill/MCP selector benchmark.
 *
 * Runs a deterministic, large candidate library (300 skills, 40 MCP servers x
 * 25 tools) through selectJitContext and reports p50/p95 per selection so
 * regressions in the per-turn routing path are measurable.
 *
 *   node --import ./tests/register-ts-loader.mjs scripts/bench-jit.mjs [iterations]
 *   node --cpu-prof --import ./tests/register-ts-loader.mjs scripts/bench-jit.mjs
 */
import { selectJitContext } from "../src/lib/skillRouter.ts";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const ITERATIONS = Math.max(5, Number(process.argv[2]) || 300);

  /* Deterministic PRNG so every run scores the same library. */
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = (list) => list[Math.floor(rnd() * list.length)];

  const words = "gateway provider session checkpoint memory context daemon workspace scheduler token budget prompt turn tool file path render proxy vault auth compute preview browser review test debug refactor docs security data".split(" ");
  const sentence = (n) => Array.from({ length: n }, () => pick(words)).join(" ");
  const filePaths = Array.from({ length: 30 }, (_, i) => `src/lib/module${i % 6}/file${i}.ts`);

  const skills = Array.from({ length: 300 }, (_, i) => ({
    id: `skill-${i}`,
    name: `skill ${i} ${pick(words)}`,
    description: sentence(14),
    tags: Array.from({ length: 4 }, () => pick(words)),
    triggers: {
      keywords: Array.from({ length: 8 }, () => pick(words)),
      globs: [`src/lib/module${i % 6}/**`, `*.${pick(["ts", "md", "json"])}`],
    },
    body: sentence(120),
    source: "custom",
  }));

  const mcpServers = Array.from({ length: 40 }, (_, i) => ({
    id: `mcp-${i}`,
    name: `server ${i}`,
    description: sentence(10),
    tags: [pick(words), pick(words)],
    enabled: true,
    tools: Array.from({ length: 25 }, (_, j) => ({
      name: `${pick(words)}_${pick(words)}_${j}`,
      description: sentence(8),
      inputSchema: { type: "object", properties: { path: { type: "string" }, query: { type: "string" } } },
    })),
  }));

  const prompt = sentence(160) + " review the context engine and refactor memory retrieval " + filePaths.slice(0, 6).join(" ");

  const times = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    selectJitContext({ prompt, files: filePaths, skills, mcpServers });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))];
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(`jit bench · ${ITERATIONS} selects · 300 skills · 40 mcp x 25 tools`);
  console.log(`mean ${mean.toFixed(2)}ms · p50 ${pct(50).toFixed(2)}ms · p95 ${pct(95).toFixed(2)}ms · max ${times[times.length - 1].toFixed(2)}ms`);

}
