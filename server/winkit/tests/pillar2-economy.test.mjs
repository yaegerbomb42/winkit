import assert from "node:assert/strict";
import test from "node:test";
import {
  cachePrefixLayout,
  cacheProviderKey,
  earlyStopDecision,
  economizeToolResult,
  emptyPlanCache,
  emptyTokenLedger,
  normalizePillar2Policy,
  normalizeTokenUsage,
  pairedFrontierStats,
  planCacheKey,
  planningDepthStar,
  quotaNormalizedShadowPrice,
  readPlanCache,
  recordCacheTrajectory,
  recordTokenLedger,
  speculationGate,
  writePlanCache,
  structuralSliceToolResult,
  verificationLadder,
  verificationObservation,
} from "../shared/pillar2-economy.mjs";

test("Pillar 2 token ledger keeps provider-reported and estimated provenance distinct", () => {
  const reported = normalizeTokenUsage({ input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 80 }, { source: "provider-reported" });
  assert.equal(reported.input.source, "provider-reported");
  assert.equal(reported.cacheRead.tokens, 80);
  const estimated = normalizeTokenUsage({ inputTokens: 0, outputTokens: 0 });
  assert.equal(estimated.input.source, "estimated");
  const ledger = recordTokenLedger(emptyTokenLedger(), { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 80 }, { routeKey: "free::model::openai-chat", tokenSource: "provider-reported", costUsd: null });
  assert.equal(ledger.providerReportedTokens, 230);
  assert.equal(ledger.estimatedTokens, 0);
  assert.equal(ledger.unknownCostTurns, 1);
  assert.equal(ledger.byRoute["free::model::openai-chat"].shadowPrice, null);
});

test("tool-result economy is error-first and fidelity-guarded", () => {
  const source = [
    "normal output ".repeat(900),
    "ERROR: command failed at /workspace/src/index.ts:42",
    "exit_code: 1",
    "ordinary tail",
  ].join("\n");
  const shadow = economizeToolResult({ text: source, isError: true, maxTokens: 80, mode: "shadow" });
  assert.equal(shadow.applied, false);
  assert.equal(shadow.text, source);
  assert.ok(shadow.counterfactual.returnedTokens.tokens < shadow.originalTokens.tokens);
  assert.equal(shadow.fidelity.safe, true);

  const applied = economizeToolResult({ text: source, isError: true, maxTokens: 80, mode: "apply" });
  assert.equal(applied.applied, true);
  assert.match(applied.text, /ERROR: command failed/);
  assert.match(applied.text, /exit_code: 1/);
  assert.ok(applied.returnedTokens.tokens < applied.originalTokens.tokens);

  const sliced = structuralSliceToolResult(source, { maxTokens: 80, isError: true });
  assert.equal(sliced.fidelity.safe, true);
  assert.match(sliced.text, /workspace\/src\/index\.ts/);
});

test("cache-aware trajectory records provider affinity and branch prefix reuse", () => {
  const layout = cachePrefixLayout({ system: "stable policy", tools: [{ name: "bash", description: "run", inputSchema: { type: "object" } }], messages: [{ role: "user", content: "same" }, { role: "assistant", content: "branch" }, { role: "user", content: "new" }] });
  assert.notEqual(layout.staticPrefixDigest, layout.branchPrefixDigest);
  const candidate = { profileId: "free", model: "small", protocol: "openai-chat" };
  const key = cacheProviderKey(candidate);
  let trajectory = recordCacheTrajectory(undefined, { providerKey: key, prefixDigest: layout.staticPrefixDigest, branchPrefixDigest: layout.branchPrefixDigest, branchId: "run-1", cacheReadTokens: 500, cacheWriteTokens: 20 });
  trajectory = recordCacheTrajectory(trajectory, { providerKey: key, prefixDigest: layout.staticPrefixDigest, branchPrefixDigest: layout.branchPrefixDigest, branchId: "run-1", cacheReadTokens: 600 });
  assert.equal(trajectory.routes[key].requests, 2);
  assert.equal(trajectory.branches["run-1"].sharedRequests, 1);
});

test("plan cache reuse stays stable when a cache hit discounts planning depth", () => {
  let cache = emptyPlanCache(4);
  const key = planCacheKey({ task: "same task", contextDigest: "ctx", routeKey: "route", depth: 0 });
  cache = writePlanCache(cache, key, { depth: 4, kind: "planning-metadata" }, 1);
  assert.equal(readPlanCache(cache, key).hit, true);
  assert.equal(planCacheKey({ task: "same task", contextDigest: "ctx", routeKey: "route", depth: 0 }), key);
  assert.notEqual(planCacheKey({ task: "same task", contextDigest: "ctx", routeKey: "route", depth: 3 }), key);
});

test("quota shadow price never turns an unknown price into free", () => {
  const unknown = quotaNormalizedShadowPrice({ candidate: { baseUrl: "https://api.groq.com" }, quota: { requests: 10, dayRequests: 100 } });
  assert.equal(unknown.priceKnown, false);
  assert.equal(unknown.shadowUsdPerMillion, null);
  assert.ok(unknown.scarcity > 1);
  const free = quotaNormalizedShadowPrice({ candidate: { baseUrl: "https://api.example.test" }, unitPriceUsd: 0, quota: { requests: 10, dayRequests: 100 } });
  assert.equal(free.priceKnown, true);
  assert.equal(free.shadowUsdPerMillion, 0);
});

test("verification ladder escalates high-risk work and early-stop crosses tau only with the right level", () => {
  const ladder = verificationLadder({ task: "update production billing migration", checks: [{ exitCode: 0 }] });
  assert.equal(ladder.requiresPro, true);
  const deterministic = verificationObservation({ level: "deterministic", exitCode: 0, passed: true, tokens: 20 });
  const grunt = verificationObservation({ level: "grunt", exitCode: 0, passed: true, tokens: 40 });
  const noStop = earlyStopDecision({ observations: [deterministic, grunt], tauStop: 0.9, highRisk: true, pendingTools: 0, valuePerToken: 1 });
  assert.equal(noStop.stop, false);
  const pro = verificationObservation({ level: "pro", exitCode: 0, passed: true, tokens: 60 });
  const stop = earlyStopDecision({ observations: [deterministic, grunt, pro], tauStop: 0.9, highRisk: true, pendingTools: 0, valuePerToken: 1 });
  assert.equal(stop.stop, true);
  assert.equal(stop.level, "pro");
});

test("planning depth, speculation and paired frontier stats are deterministic and floor-gated", () => {
  assert.ok(planningDepthStar({ complexity: 90, contextTokens: 50_000, timeBudgetMs: 10_000, maxDepth: 5 }) > planningDepthStar({ complexity: 10, contextTokens: 100, timeBudgetMs: 120_000, maxDepth: 5 }));
  assert.equal(speculationGate({ expectedValue: 3, expectedTokens: 100, shadowPrice: 1, valueFloor: 0.02 }).allow, true);
  assert.equal(speculationGate({ expectedValue: 0.001, expectedTokens: 100, shadowPrice: 1, valueFloor: 0.02 }).allow, false);
  const stats = pairedFrontierStats([1, 1, 1, 0], [1.2, 1.2, 1.2, 0], { minimumGain: 0.1, floorRegression: 0.02 });
  assert.equal(stats.gate.eligible, true);
  const floorFail = pairedFrontierStats([1, 1, 1, 1], [1.5, 1.5, 0, 0], { minimumGain: 0.1, floorRegression: 0.02 });
  assert.equal(floorFail.gate.passRatePass, false);
  assert.equal(floorFail.gate.eligible, false);
  assert.equal(normalizePillar2Policy({ shadow: true }).mode, "shadow");
  assert.equal(normalizePillar2Policy({ apply: true, techniques: { "tool-result-economy": "off" } }).mode, "shadow", "request metadata cannot self-enable apply mode");
  assert.equal(normalizePillar2Policy({ apply: true }, { WINKIT_PILLAR2: "apply" }).mode, "apply");
  assert.equal(normalizePillar2Policy({ mode: "apply", techniques: { "tool-result-economy": "apply" } }).techniques["tool-result-economy"], "shadow", "request metadata cannot self-enable apply mode");
  assert.equal(normalizePillar2Policy({ mode: "off" }).mode, "off");
});
