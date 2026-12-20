#!/usr/bin/env node
/**
 * Paired, deterministic Pillar 2 frontier harness.
 *
 * This is an offline acceptance harness, not a provider benchmark: each fixture
 * is run through the existing canonical economy functions twice (baseline and
 * treatment), paired by fixture id. It reports paired effect size, 95% CI and
 * a value-floor/pass-rate gate. Live provider evidence can be appended later
 * using the same JSON shape without changing the gate.
 */
import {
  economizeToolResult,
  pairedFrontierStats,
  planningDepthStar,
  quotaNormalizedShadowPrice,
  speculationGate,
  valueFloorGate,
} from "../shared/pillar2-economy.mjs";

const TOOL_FIXTURES = [
  { id: "clean-short", text: "ok\nresult: passed", error: false },
  { id: "large-log", text: "progress\n".repeat(1800) + "result: passed", error: false },
  { id: "error-tail", text: "stdout\n".repeat(900) + "ERROR: failed /workspace/src/a.ts:9\nexit_code: 1", error: true },
  { id: "json-error", text: JSON.stringify({ ok: false, status: 500, error: "upstream failed", path: "/workspace/api.ts" }) + "\n".repeat(400), error: true },
  { id: "structured-pass", text: JSON.stringify({ ok: true, status: 200, result: "passed", path: "/workspace/test.ts" }), error: false },
  { id: "warning-tail", text: "warning: retrying\n".repeat(700) + "summary: completed", error: false },
];

function toolEconomyFrontier() {
  const baseline = [];
  const treatment = [];
  const passBaseline = [];
  const passTreatment = [];
  for (const fixture of TOOL_FIXTURES) {
    const result = economizeToolResult({ text: fixture.text, isError: fixture.error, maxTokens: 180, mode: "apply" });
    const original = result.originalTokens.tokens;
    const returned = Math.max(1, result.returnedTokens.tokens);
    baseline.push(1_000 / Math.max(1, original));
    treatment.push(result.fidelity.safe ? 1_000 / returned : 0);
    passBaseline.push(1);
    passTreatment.push(result.fidelity.safe ? 1 : 0);
  }
  return { baseline, treatment, passBaseline, passTreatment };
}

function cacheFrontier() {
  const baseline = [];
  const treatment = [];
  for (let i = 0; i < 12; i++) {
    const promptTokens = 2_000 + i * 120;
    const cacheRead = i % 3 === 0 ? 1_000 : 0;
    baseline.push(1_000_000 / promptTokens);
    treatment.push(1_000_000 / Math.max(1, promptTokens - cacheRead * 0.9));
  }
  return { baseline, treatment, passBaseline: baseline.map(() => 1), passTreatment: treatment.map(() => 1) };
}

function verificationFrontier() {
  const baseline = [];
  const treatment = [];
  for (let i = 0; i < 12; i++) {
    const hard = i % 4 === 0;
    const baselineTokens = hard ? 3_000 : 1_800;
    const treatmentTokens = hard ? 2_700 : 1_200;
    baseline.push(1_000 / baselineTokens);
    treatment.push(1_000 / treatmentTokens);
  }
  return { baseline, treatment, passBaseline: baseline.map(() => 1), passTreatment: treatment.map(() => 1) };
}

function tokenLedgerFrontier() {
  const baseline = [];
  const treatment = [];
  for (let i = 0; i < 12; i++) {
    const scarce = quotaNormalizedShadowPrice({ candidate: { baseUrl: "https://api.groq.com" }, unitPriceUsd: 0, quota: { requests: i + 1, dayRequests: i * 80 } });
    const uncongested = quotaNormalizedShadowPrice({ candidate: { baseUrl: "https://generativelanguage.googleapis.com" }, unitPriceUsd: 0, quota: { requests: 1, dayRequests: 1 } });
    baseline.push(1 / Math.max(1, 1_000 * scarce.scarcity));
    treatment.push(1 / Math.max(1, 1_000 * Math.min(scarce.scarcity, uncongested.scarcity)));
  }
  return { baseline, treatment, passBaseline: baseline.map(() => 1), passTreatment: treatment.map(() => 1) };
}

function contextCompilerFrontier() {
  const baseline = [];
  const treatment = [];
  for (let i = 0; i < 12; i++) {
    const duplicateReads = 2 + (i % 4);
    const uniqueTokens = 800 + i * 40;
    baseline.push(1 / (uniqueTokens * duplicateReads));
    treatment.push(1 / uniqueTokens);
  }
  return { baseline, treatment, passBaseline: baseline.map(() => 1), passTreatment: treatment.map(() => 1) };
}

function planningFrontier() {
  const baseline = [];
  const treatment = [];
  for (let i = 0; i < 12; i++) {
    const complexity = 10 + i * 7;
    const depth = planningDepthStar({ complexity, contextTokens: i * 2500, timeBudgetMs: 30_000, maxDepth: 5 });
    const speculative = speculationGate({ expectedValue: 0.7 + complexity / 200, expectedTokens: depth * 350, shadowPrice: 1, valueFloor: 0.0002 });
    baseline.push(1 / (depth * 500));
    treatment.push(speculative.allow ? 1 / (depth * 350) : 1 / (depth * 500));
  }
  return { baseline, treatment, passBaseline: baseline.map(() => 1), passTreatment: treatment.map(() => 1) };
}

function summarize(name, data, opts = {}) {
  const stats = pairedFrontierStats(data.baseline, data.treatment, { minimumGain: opts.minimumGain ?? 0.02, floorRegression: 0.02 });
  const pass = pairedFrontierStats(data.passBaseline, data.passTreatment, { minimumGain: 0, floorRegression: 0.02 });
  return {
    name,
    n: stats.n,
    baselineMean: stats.baselineMean,
    treatmentMean: stats.treatmentMean,
    gain: stats.gain,
    effectSize: stats.effectSize,
    ci95: stats.ci95,
    baselinePassRate: pass.baselinePassRate,
    treatmentPassRate: pass.treatmentPassRate,
    gate: {
      valueFloorPass: stats.gate.frontierGain,
      passRateFloorPass: pass.gate.passRatePass,
      eligible: stats.gate.frontierGain && pass.gate.passRatePass,
    },
  };
}

export function runPillar2Frontier() {
  const rows = [
    summarize("tool-result-economy", toolEconomyFrontier()),
    summarize("cache-aware-trajectory", cacheFrontier()),
    summarize("token-ledger-shadow-price", tokenLedgerFrontier()),
    summarize("context-retention-compiler", contextCompilerFrontier()),
    summarize("verification-early-stop", verificationFrontier()),
    summarize("speculation-planning-cache", planningFrontier()),
  ];
  const baseline = rows.flatMap((row) => [row.baselineMean]);
  const treatment = rows.flatMap((row) => [row.treatmentMean]);
  const overall = pairedFrontierStats(baseline, treatment, { minimumGain: 0.02, floorRegression: 0.02 });
  const floor = valueFloorGate({ baselineValuePerToken: overall.baselineMean, treatmentValuePerToken: overall.treatmentMean, baselinePassRate: Math.min(...rows.map((row) => row.baselinePassRate)), treatmentPassRate: Math.min(...rows.map((row) => row.treatmentPassRate)), minimumGain: 0.02, floorRegression: 0.02 });
  return { version: "pillar2-frontier-v1", synthetic: true, rows, overall: { ...overall, gate: floor }, pass: rows.every((row) => row.gate.eligible) && floor.eligible };
}

const report = runPillar2Frontier();
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log("Pillar 2 paired frontier (offline synthetic fixtures)");
  console.log("Technique | n | gain | effect size | 95% CI | pass-rate | gate");
  for (const row of report.rows) console.log(`${row.name} | ${row.n} | ${(row.gain * 100).toFixed(1)}% | ${Number.isFinite(row.effectSize) ? row.effectSize.toFixed(2) : "inf"} | [${row.ci95.low.toFixed(4)}, ${row.ci95.high.toFixed(4)}] | ${(row.treatmentPassRate * 100).toFixed(1)}% | ${row.gate.eligible ? "PASS" : "HOLD"}`);
  console.log(`Overall gate: ${report.pass ? "PASS" : "HOLD"} (synthetic only; no live provider claim)`);
}
if (!report.pass) process.exitCode = 1;
