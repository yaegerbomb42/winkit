import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const mr = await import("../src/lib/modelRouter.ts");

/* Free/local turns: $0 actual API fees, savings only vs a known baseline,
   never list-priced, never fabricated. Exact dollars via costForTokens. */

const TOK = { inputTokens: 100_000, outputTokens: 10_000 };
const baselineCost = mr.costForTokens(TOK, mr.priceForModel("claude-opus-4-1"));
const paidCost = mr.costForTokens(TOK, mr.priceForModel("deepseek-chat"));

test("free/local snapshot: $0 actual, saved = known baseline exactly", () => {
  const snapped = mr.snapshotTurnEconomics({ model: "llama-3.3-70b", ...TOK }, "claude-opus-4-1", { freeLocal: true });
  assert.equal(snapped.costUsd, 0);
  assert.equal(snapped.priceSource, "free-local");
  assert.ok(Math.abs(snapped.baselineCostUsd - baselineCost) < 1e-12);
  const s = mr.savingsForTurn(snapped);
  assert.equal(s.actual, 0);
  assert.ok(Math.abs(s.saved - baselineCost) < 1e-12);
});

test("free/local with unknown baseline: saved null, nothing fabricated", () => {
  const snapped = mr.snapshotTurnEconomics({ model: "llama-3.3-70b", ...TOK }, "totally-unknown-9000", { freeLocal: true });
  assert.equal(snapped.costUsd, 0);
  assert.equal(snapped.baselineCostUsd, null);
  assert.equal(mr.savingsForTurn(snapped).saved, null);
  const summary = mr.summarizeSavings([snapped]);
  assert.equal(summary.actualCost, 0);
  assert.equal(summary.saved, 0);
  assert.equal(summary.freeLocalTurns, 1);
  assert.equal(summary.unknownBaselineTurns, 1);
});

test("mixed fixture: free + paid + unknown exact dollars", () => {
  const free = mr.snapshotTurnEconomics({ model: "qwen3:32b", ...TOK }, "claude-opus-4-1", { freeLocal: true });
  const paid = mr.snapshotTurnEconomics({ model: "deepseek-chat", ...TOK }, "claude-opus-4-1");
  const unknown = mr.snapshotTurnEconomics({ model: "totally-unknown-9000", ...TOK }, "claude-opus-4-1");
  const summary = mr.summarizeSavings([free, paid, unknown]);
  assert.equal(summary.turns, 3);
  assert.equal(summary.freeLocalTurns, 1);
  assert.equal(summary.unknownCostTurns, 1);
  assert.ok(Math.abs(summary.actualCost - paidCost) < 1e-9, `actual ${summary.actualCost} vs ${paidCost}`);
  assert.ok(Math.abs(summary.baselineCost - 2 * baselineCost) < 1e-9);
  assert.ok(Math.abs(summary.saved - (2 * baselineCost - paidCost)) < 1e-9);
  assert.equal(summary.byPriceSource["free-local"], 1);
  // spendSince consistent: free $0, unknown excluded, paid frozen cost
  const now = Date.now();
  const spend = mr.spendSince([{ ...free, at: now }, { ...paid, at: now }, { ...unknown, at: now }], now - 1000);
  assert.ok(Math.abs(spend - paidCost) < 1e-9, `spend ${spend} vs ${paidCost}`);
});

test("legacy free-local turn (no snapshot) is $0, not list-priced", () => {
  const s = mr.savingsForTurn({ model: "deepseek-chat", priceSource: "free-local", ...TOK }, "claude-opus-4-1");
  assert.equal(s.actual, 0);
  assert.ok(Math.abs(s.saved - baselineCost) < 1e-12);
});

test("isFreeModel: ollama/lmstudio/localhost/:free detected, paid not", () => {
  assert.equal(mr.isFreeModel({ profileId: "p", model: "llama3" }, { providerId: "ollama" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "x" }, { providerId: "custom", baseUrl: "http://localhost:1234/v1" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "deepseek/deepseek-chat:free" }, { providerId: "openrouter" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "deepseek-chat" }, { providerId: "deepseek", baseUrl: "https://api.deepseek.com" }), false);
});

test("isFreeModel: catalog free-tier models are $0, trial/paid lookalikes are not", () => {
  // FREE_TIER status "free" + model listed in freeModels (shared/providers.mjs).
  for (const [providerId, model] of [
    ["gemini", "gemini-3.5-flash-lite"],
    ["groq", "openai/gpt-oss-120b"],
    ["groq", "qwen/qwen3.8-27b"],
    ["zai", "glm-4.7-flash"],
    ["cloudflare", "@cf/openai/gpt-oss-120b"],
    ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b"],
  ]) assert.equal(mr.isFreeModel({ profileId: "p", model }, { providerId }), true, `${providerId}/${model}`);
  // Same model on a paid provider, trial credit, and non-free models stay priced/unknown.
  assert.equal(mr.isFreeModel({ profileId: "p", model: "openai/gpt-oss-120b" }, { providerId: "together" }), false);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "gpt-oss-120b" }, { providerId: "cerebras" }), false);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "gemini-2.5-pro" }, { providerId: "gemini" }), false);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "glm-5.3-flash" }, { providerId: "zai" }), false);
  // A free-tier provider id pointed at a foreign (paid proxy) host is not free.
  assert.equal(mr.isFreeModel(
    { profileId: "p", model: "gemini-3.5-flash-lite" },
    { providerId: "gemini", baseUrl: "https://proxy.example.com/v1" },
  ), false);
  assert.equal(mr.isFreeModel(
    { profileId: "p", model: "gemini-3.5-flash-lite" },
    { providerId: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  ), true);
  // Router estimate: free-tier lane costs exactly $0, never unknown/Infinity.
  assert.equal(mr.routeEstimate({ profileId: "p", model: "openai/gpt-oss-120b" }, { providerId: "groq" }, "grunt").cost, 0);
});

test("ledger cap evictions are counted, not silent", () => {
  mr.clearUsageTurns();
  const batch = Array.from({ length: mr.USAGE_LEDGER_MAX + 7 }, (_, i) => ({
    id: "cap-" + i, model: "deepseek-chat", inputTokens: 10, outputTokens: 1, at: Date.now(),
  }));
  const kept = mr.recordUsageTurn(batch);
  assert.equal(kept.length, mr.USAGE_LEDGER_MAX);
  assert.equal(mr.getUsageDroppedTurns(), 7);
  const summary = mr.summarizeSavings(mr.getUsageTurns());
  assert.equal(summary.droppedTurns, 7);
  mr.clearUsageTurns();
  assert.equal(mr.getUsageDroppedTurns(), 0);
});

test("savings card surfaces freeLocalTurns + droppedTurns (not silent)", async () => {
  const fs = await import("node:fs");
  const panel = fs.readFileSync(new URL("../src/components/ProviderProfilesPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /savings\.freeLocalTurns/);
  assert.match(panel, /savings\.droppedTurns/);
  assert.match(panel, /b\.freeLocalTurns/);
  assert.match(panel, /evicted at the ledger cap/);
});

test("isFreeModel: local provider id / :free suffix on a foreign paid host is not $0", () => {
  // Same foreign-host guard the FREE_TIER path already enforces: a paid
  // proxy/cloud endpoint must not ledger as free just because the profile
  // is labelled ollama/lmstudio/local or the model id ends in :free.
  for (const providerId of ["ollama", "lmstudio", "local"]) {
    assert.equal(mr.isFreeModel({ profileId: "p", model: "llama3" }, { providerId, baseUrl: "https://proxy.example.com/v1" }), false, providerId);
  }
  assert.equal(mr.isFreeModel({ profileId: "p", model: "deepseek/deepseek-chat:free" }, { providerId: "together", baseUrl: "https://api.together.xyz/v1" }), false);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "openrouter/free" }, { providerId: "custom", baseUrl: "https://proxy.example.com/v1" }), false);
  // Genuine local/LAN endpoints and real OpenRouter :free stay $0.
  assert.equal(mr.isFreeModel({ profileId: "p", model: "llama3" }, { providerId: "ollama", baseUrl: "http://localhost:11434/v1" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "llama3" }, { providerId: "ollama", baseUrl: "http://192.168.1.50:11434/v1" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "llama3" }, { providerId: "custom", baseUrl: "http://127.0.0.2:11434/v1" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "deepseek/deepseek-chat:free" }, { providerId: "openrouter", baseUrl: "https://openrouter.ai/api/v1" }), true);
  assert.equal(mr.isFreeModel({ profileId: "p", model: "deepseek/deepseek-chat:free" }, { providerId: "custom", baseUrl: "https://openrouter.ai/api/v1" }), true);
  // Router estimate follows: foreign-host "ollama" is unknown-priced, never $0.
  assert.notEqual(mr.routeEstimate({ profileId: "p", model: "llama3" }, { providerId: "ollama", baseUrl: "https://proxy.example.com/v1" }, "grunt").cost, 0);
});
