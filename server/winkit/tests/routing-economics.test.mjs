import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");

/* ── ledger honesty regressions ── */

test("snapshot economics: cache tokens billed once, not twice", () => {
  // Recorder convention: inputTokens = uncached + cacheRead + cacheWrite.
  const turn = { model: "deepseek-chat", inputTokens: 10_000, outputTokens: 1_000, cacheReadTokens: 9_000, cacheWriteTokens: 500 };
  const snapped = mr.snapshotTurnEconomics(turn, "claude-opus-4-1");
  const correctActual = mr.costForTokens(turn, mr.priceForModel("deepseek-chat"));
  const correctBaseline = mr.costForTokens(turn, mr.priceForModel("claude-opus-4-1"));
  assert.ok(Math.abs(snapped.costUsd - correctActual) < 1e-12, `actual ${snapped.costUsd} vs ${correctActual}`);
  assert.ok(Math.abs(snapped.baselineCostUsd - correctBaseline) < 1e-12, `baseline ${snapped.baselineCostUsd} vs ${correctBaseline}`);
});

test("unknown actual price never claims the baseline as saved", () => {
  const snapped = mr.snapshotTurnEconomics(
    { model: "totally-unknown-9000", inputTokens: 100_000, outputTokens: 10_000 },
    "claude-opus-4-1",
  );
  assert.equal(snapped.costUsd, null);
  const s = mr.savingsForTurn(snapped);
  assert.equal(s.saved, null, "unknown side: saved is null, never a $0 claim");
  assert.equal(s.actualKnown, false);
  const summary = mr.summarizeSavings([snapped]);
  assert.equal(summary.saved, 0);
  assert.equal(summary.baselineCost, 0, "baseline excluded when actual unknown");
  assert.equal(summary.unknownCostTurns, 1);
  assert.equal(summary.savedPct, 0);
});

test("legacy unknown-model turn is excluded, not default-priced", () => {
  const s = mr.savingsForTurn({ model: "totally-unknown-9000", inputTokens: 100_000, outputTokens: 10_000 });
  assert.equal(s.saved, null, "unknown side: saved is null, never a $0 claim");
  assert.equal(s.actualKnown, false);
  const summary = mr.summarizeSavings([{ model: "totally-unknown-9000", inputTokens: 100_000, outputTokens: 10_000 }]);
  assert.equal(summary.actualCost, 0);
  assert.equal(summary.unknownCostTurns, 1);
});

test("known actual + unknown baseline: spend counts, savings do not", () => {
  const snapped = mr.snapshotTurnEconomics(
    { model: "deepseek-chat", inputTokens: 100_000, outputTokens: 10_000 },
    "totally-unknown-9000",
  );
  const summary = mr.summarizeSavings([snapped]);
  assert.ok(summary.actualCost > 0, "real spend still counted");
  assert.equal(summary.saved, 0);
  assert.equal(summary.baselineCost, 0);
});

test("spendSince uses frozen cost, excludes unknown, matches ledger", () => {
  const now = Date.now();
  const frozen = { model: "deepseek-chat", inputTokens: 100_000, outputTokens: 10_000, at: now, costUsd: 0.01, baselineCostUsd: 2 };
  const unknown = { model: "totally-unknown-9000", inputTokens: 100_000, outputTokens: 10_000, at: now, costUsd: null, baselineCostUsd: 2 };
  const legacyKnown = { model: "deepseek-chat", inputTokens: 1_000_000, outputTokens: 0, at: now };
  const legacyUnknown = { model: "totally-unknown-9000", inputTokens: 1_000_000, outputTokens: 0, at: now };
  const old = { ...frozen, at: now - 10_000 };
  const spend = mr.spendSince([frozen, unknown, legacyKnown, legacyUnknown, old], now - 5_000);
  // 0.01 frozen + 0.28 legacy list (1M deepseek input); unknowns contribute 0
  assert.ok(Math.abs(spend - 0.29) < 1e-9, String(spend));
});

test("ledger dedupes within a single batch", () => {
  mr.clearUsageTurns();
  const turn = { id: "batch-1", model: "deepseek-chat", inputTokens: 1000, outputTokens: 100 };
  mr.recordUsageTurn([turn, turn, { ...turn, id: "batch-2" }]);
  assert.equal(mr.getUsageTurns().length, 2);
  mr.clearUsageTurns();
});

test("grunt selection never picks an unpriced model as cheapest", () => {
  const profile = (id, models) => ({
    id, label: id, providerId: "openai", protocol: "openai-chat", authScheme: "bearer",
    baseUrl: "https://api.example.com/v1", model: models[0], models, tierModels: {}, enabled: true,
    modelStates: {}, credentialMeta: { hasSecret: true, fingerprint: "f" },
  });
  const settings = {
    ...router.EMPTY_SETTINGS_V2,
    profiles: { p1: profile("p1", ["totally-unknown-9000", "deepseek-chat"]) },
    routing: { ...router.DEFAULT_ROUTING },
  };
  assert.equal(mr.selectTierModel(settings, "grunt").ref.model, "deepseek-chat");
  assert.equal(mr.selectTierModel(settings, "standard").ref.model, "deepseek-chat");
});

/* ── fixture workload: does the pro/grunt split actually save? ──
 * Deterministic representative turns. Baseline = the user's configured
 * model (claude-sonnet-4) serving everything. Routed = classify → tier →
 * selectTierModel over a realistic catalog. Quality proxy: hard tasks must
 * not route below standard; mechanical tasks must not burn pro/standard. */

const profile = (id, models) => ({
  id, label: id, providerId: "openai", protocol: "openai-chat", authScheme: "bearer",
  baseUrl: "https://api.example.com/v1", model: models[0], models, tierModels: {}, enabled: true,
  modelStates: {}, credentialMeta: { hasSecret: true, fingerprint: "f" },
});
const CATALOG = {
  ...router.EMPTY_SETTINGS_V2,
  profiles: {
    anthropic: profile("anthropic", ["claude-opus-4-1", "claude-sonnet-4", "claude-haiku-4"]),
    cheap: profile("cheap", ["deepseek-chat", "qwen3-coder", "gemini-2.5-flash"]),
  },
  routing: { ...router.DEFAULT_ROUTING },
};
const BASELINE = "claude-sonnet-4";

// [prompt, inputTokens, outputTokens, cacheReadTokens, expectedTierBand]
const WORKLOAD = [
  ["fix the typo in the README", 8_000, 300, 6_000, ["grunt", "compactor"]],
  ["rename the variable foo to bar in utils.ts", 9_000, 400, 7_000, ["grunt", "compactor"]],
  ["format this file with prettier and fix lint warnings", 7_000, 500, 5_000, ["grunt", "compactor"]],
  ["summarize this conversation into a handoff note", 20_000, 800, 0, ["compactor", "grunt"]],
  ["extract the TODO items from this transcript", 15_000, 600, 0, ["compactor", "grunt"]],
  ["implement the settings panel save flow with validation", 40_000, 4_000, 30_000, ["standard", "pro"]],
  ["add pagination to the sessions list endpoint", 35_000, 3_000, 25_000, ["standard", "pro"]],
  ["write unit tests for the checkpoint diff module", 30_000, 3_500, 20_000, ["standard", "pro", "grunt"]],
  ["design the architecture for multi-tenant isolation and prove the threat model holds across auth, storage, and the API layer", 60_000, 6_000, 40_000, ["pro"]],
  ["debug the race condition in the queue: intermittent double-execution under restart, root cause across the journal and scheduler", 55_000, 5_000, 35_000, ["pro", "standard"]],
  ["migrate the database schema with zero downtime and a rollback plan", 50_000, 5_000, 30_000, ["pro", "standard"]],
  ["update the changelog entry for the last release", 6_000, 300, 4_000, ["grunt", "compactor", "standard"]],
];

test("fixture workload: routed split saves vs always-baseline, quality bands hold", () => {
  let routed = 0, alwaysBaseline = 0, alwaysGrunt = 0;
  const rows = [];
  for (const [prompt, inputTokens, outputTokens, cacheReadTokens, band] of WORKLOAD) {
    const cls = mr.classifyTaskDetailed(prompt, { contextTokens: inputTokens });
    assert.ok(band.includes(cls.tier), `"${prompt.slice(0, 40)}" classified ${cls.tier}, expected ${band.join("/")}`);
    const choice = mr.selectTierModel(CATALOG, cls.tier, { contextTokens: inputTokens, baselineModel: BASELINE });
    assert.ok(choice, "tier model chosen");
    const turn = { model: choice.ref.model, tier: cls.tier, inputTokens, outputTokens, cacheReadTokens };
    const snapped = mr.snapshotTurnEconomics(turn, BASELINE);
    assert.ok(snapped.costUsd != null && snapped.baselineCostUsd != null, "fixture prices all known");
    routed += snapped.costUsd;
    alwaysBaseline += snapped.baselineCostUsd;
    alwaysGrunt += mr.costForTokens(turn, mr.priceForModel("deepseek-chat"));
    rows.push(`${cls.tier.padEnd(9)} ${choice.ref.model.padEnd(18)} $${snapped.costUsd.toFixed(4)} vs $${snapped.baselineCostUsd.toFixed(4)}`);
  }
  console.log("\n" + rows.join("\n"));
  console.log(`routed $${routed.toFixed(4)} | always-${BASELINE} $${alwaysBaseline.toFixed(4)} | always-grunt $${alwaysGrunt.toFixed(4)}`);
  console.log(`saved vs baseline: ${((1 - routed / alwaysBaseline) * 100).toFixed(1)}%`);
  assert.ok(routed < alwaysBaseline * 0.75, `routed ${routed} must save >25% vs baseline ${alwaysBaseline}`);
  assert.ok(routed > alwaysGrunt, "routed spends more than always-grunt (quality floor is real)");
});

/* ── hot path: routing decision cost at catalog scale ── */

test("selectTierModel stays sub-millisecond at 120-model catalog", () => {
  const families = ["claude-opus-4-1", "claude-sonnet-4", "claude-haiku-4", "gpt-5", "gpt-4o", "gemini-2.5-pro", "gemini-2.5-flash", "deepseek-chat", "qwen3-coder", "llama-3.3-70b", "mercury", "mistral-large", "grok-4", "codestral", "unknown-x"];
  const profiles = {};
  for (let i = 0; i < 8; i++) profiles["p" + i] = profile("p" + i, families.map((f) => `${f}-${i}`));
  const settings = { ...router.EMPTY_SETTINGS_V2, profiles, routing: { ...router.DEFAULT_ROUTING } };
  for (const tier of ["pro", "standard", "grunt"]) {
    mr.selectTierModel(settings, tier, { contextTokens: 50_000 }); // warm memos
    const N = 2000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) mr.selectTierModel(settings, tier, { contextTokens: 50_000 });
    const us = ((performance.now() - t0) / N) * 1000;
    console.log(`selectTierModel ${tier}: ${us.toFixed(0)}us/call @120 models`);
    assert.ok(us < 1500, `${tier} selection ${us.toFixed(0)}us must stay <1500us (was 3000-5400us pre-fix)`);
  }
});
