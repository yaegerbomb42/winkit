import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");
const agent = await import("../src/lib/agent.ts");

const profile = (id, models, extra = {}) => ({
  id, label: id.toUpperCase(), providerId: "openai", protocol: "openai-chat", authScheme: "bearer",
  baseUrl: "https://api.example.com/v1", model: models[0], models, tierModels: {}, enabled: true,
  modelStates: {}, credentialMeta: { hasSecret: true, fingerprint: "f" }, ...extra,
});
const settingsWith = (profiles, routing) => ({
  ...router.EMPTY_SETTINGS_V2,
  profiles: Object.fromEntries(profiles.map((p) => [p.id, p])),
  routing: { ...router.DEFAULT_ROUTING, ...(routing ?? {}) },
});

const BASELINE = "claude-opus-4-1"; // the active profile would have served everything un-routed

/* ── fixture workload: pro/standard/grunt/compactor mix ─────────────────
 * Prompts are the deterministic subset of the router-v2 fixture suite (each
 * classifies to its expected tier). Token sizes are realistic per tier. */
const WORKLOAD = [
  { tier: "pro", prompt: "Design the architecture for migrating our auth system to passkeys across all services", inputTokens: 40_000, outputTokens: 4_000 },
  { tier: "pro", prompt: "Root cause this intermittent race condition in the payment flow — it only fails in production", inputTokens: 40_000, outputTokens: 4_000 },
  { tier: "pro", prompt: "Plan the rewrite of the sync engine and compare the trade-offs vs keeping the current design", inputTokens: 40_000, outputTokens: 4_000 },
  { tier: "pro", prompt: "Why does the cache invalidate randomly under concurrent writes? Debug the deadlock", inputTokens: 40_000, outputTokens: 4_000 },
  { tier: "standard", prompt: "Add a settings toggle for email notifications with a test", inputTokens: 20_000, outputTokens: 2_000 },
  { tier: "standard", prompt: "Implement pagination on the users endpoint", inputTokens: 20_000, outputTokens: 2_000 },
  { tier: "standard", prompt: "Fix the date picker so it closes on outside click", inputTokens: 20_000, outputTokens: 2_000 },
  { tier: "standard", prompt: "Refactor the form validation into a shared hook", inputTokens: 20_000, outputTokens: 2_000 },
  { tier: "grunt", prompt: "Fix the typo in the readme", inputTokens: 8_000, outputTokens: 1_000 },
  { tier: "grunt", prompt: "Run the tests and lint", inputTokens: 8_000, outputTokens: 1_000 },
  { tier: "grunt", prompt: "Format this file with prettier and fix whitespace", inputTokens: 8_000, outputTokens: 1_000 },
  { tier: "grunt", prompt: "Bump the version and update the changelog", inputTokens: 8_000, outputTokens: 1_000 },
  { tier: "compactor", prompt: "Summarize this thread into a recap", inputTokens: 30_000, outputTokens: 500 },
  { tier: "compactor", prompt: "Extract all the email addresses from this dataset into csv", inputTokens: 30_000, outputTokens: 500 },
  { tier: "compactor", prompt: "Classify these support tickets by category", inputTokens: 30_000, outputTokens: 500 },
  { tier: "compactor", prompt: "Remember that the deploy target is the Chicago VPS", inputTokens: 30_000, outputTokens: 500 },
];

// Models an end user could plausibly have configured. The free local 3B is
// below the standard/grunt capability floors but adequate for compactor.
const FIXTURE_PROFILES = [
  profile("pro", ["claude-opus-4-1"]),
  profile("standard", ["claude-sonnet-4-5"]),
  profile("grunt", ["claude-haiku-4-5"]),
  profile("local", ["llama-3.2-3b"], { providerId: "ollama", baseUrl: "http://localhost:11434/v1" }),
];
// Standard floor is 75 (Astra routing engine): haiku (64) is grunt-adequate only, sonnet serves standard.
const TIER_MODEL = { pro: "claude-opus-4-1", standard: "claude-sonnet-4-5", grunt: "claude-haiku-4-5", compactor: "llama-3.2-3b" };

test("fixture workload: every prompt classifies to its tier and routes to the tier model", () => {
  const settings = settingsWith(FIXTURE_PROFILES);
  for (const item of WORKLOAD) {
    const cls = mr.classifyTaskDetailed(item.prompt);
    assert.equal(cls.tier, item.tier, `classification: "${item.prompt.slice(0, 60)}"`);
    const choice = mr.selectTierModel(settings, cls.tier);
    assert.ok(choice, "tier model resolves for " + item.tier);
    assert.equal(choice.ref.model, TIER_MODEL[item.tier], item.tier + " tier model");
  }
});

test("fixture workload: routed cost vs all-pro baseline is quantitatively honest", () => {
  const settings = settingsWith(FIXTURE_PROFILES);
  mr.clearUsageTurns();
  const turns = WORKLOAD.map((item, i) => {
    const cls = mr.classifyTaskDetailed(item.prompt);
    const choice = mr.selectTierModel(settings, cls.tier);
    const freeLocal = mr.isFreeModel(choice.ref, settings.profiles[choice.ref.profileId]);
    return mr.snapshotTurnEconomics(
      { id: "w" + i, model: choice.ref.model, tier: cls.tier, role: mr.tierRole(cls.tier), inputTokens: item.inputTokens, outputTokens: item.outputTokens },
      BASELINE,
      { freeLocal },
    );
  });
  mr.recordUsageTurn(turns);
  const summary = mr.summarizeSavings(mr.getUsageTurns(), BASELINE);

  // Independent all-pro math: the same tokens, every turn on the baseline model.
  const allPro = WORKLOAD.reduce((sum, item) => sum + mr.costForTokens(item, mr.priceForModel(BASELINE)), 0);
  const routed = WORKLOAD.reduce((sum, item, i) => sum + (turns[i].costUsd ?? 0), 0);

  assert.equal(summary.turns, WORKLOAD.length);
  assert.equal(summary.unknownCostTurns, 0, "all fixture models have known prices");
  assert.ok(Math.abs(summary.actualCost - routed) < 1e-6, "meter actual == sum of frozen turn costs");
  assert.ok(Math.abs(summary.baselineCost - allPro) < 1e-6, "meter baseline == all-pro cost of the same tokens");
  assert.ok(summary.actualCost < allPro, "routed cost is below the all-pro baseline");
  assert.ok(summary.saved > 0 && summary.savedPct > 40, "routing saves real money: " + summary.savedPct + "%");
  // Free-local compactor turns are $0 API fees, not list price.
  const compactorTurns = turns.filter((t) => t.tier === "compactor");
  assert.ok(compactorTurns.every((t) => t.costUsd === 0 && t.priceSource === "free-local"), "free compactor turns snapshot as free-local $0");

  console.log(
    "workload: " + WORKLOAD.length + " turns | routed $" + summary.actualCost.toFixed(4) +
    " vs all-pro $" + allPro.toFixed(4) + " | saved $" + summary.saved.toFixed(4) +
    " (" + summary.savedPct + "%)",
  );
  mr.clearUsageTurns();
});

test("savings ledger is exactly-once: replays and batch duplicates never double-count", () => {
  mr.clearUsageTurns();
  const turn = { id: "m1", model: "claude-haiku-4-5", inputTokens: 1_000, outputTokens: 100 };
  const turn2 = { id: "m2", model: "claude-haiku-4-5", inputTokens: 500, outputTokens: 50 };
  mr.recordUsageTurn(turn);
  mr.recordUsageTurn(turn); // replay of the same message id
  mr.recordUsageTurn([turn, { ...turn }, turn2]); // batch carrying an internal duplicate
  assert.equal(mr.getUsageTurns().length, 2, "same message id recorded once, even within a batch");
  const before = mr.summarizeSavings(mr.getUsageTurns());
  mr.recordUsageTurn([turn, turn2]); // full replay
  const after = mr.summarizeSavings(mr.getUsageTurns());
  assert.equal(mr.getUsageTurns().length, 2);
  assert.deepEqual(after, before, "replay does not move the meter");
  // A batch whose duplicate id has never been seen: the first occurrence wins.
  mr.clearUsageTurns();
  mr.recordUsageTurn([{ id: "b1", model: "claude-haiku-4-5", inputTokens: 1_000, outputTokens: 100 }, { id: "b1", model: "claude-haiku-4-5", inputTokens: 1_000, outputTokens: 100 }]);
  assert.equal(mr.getUsageTurns().length, 1, "intra-batch duplicate of a fresh id is counted once");
  mr.clearUsageTurns();
});

test("unknown price is excluded from the meter, never counted as $0", () => {
  mr.clearUsageTurns();
  const known = mr.snapshotTurnEconomics({ id: "k1", model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0 }, BASELINE);
  const unknown = mr.snapshotTurnEconomics({ id: "u1", model: "totally-unknown-9000", inputTokens: 1_000_000, outputTokens: 0 }, BASELINE);
  assert.equal(unknown.costUsd, null, "unknown model snapshots to unknown cost");
  mr.recordUsageTurn([known, unknown]);
  const s = mr.summarizeSavings(mr.getUsageTurns(), BASELINE);
  assert.equal(s.turns, 2);
  assert.equal(s.unknownCostTurns, 1, "unknown-cost turn counted separately");
  assert.ok(Math.abs(s.actualCost - 1.0) < 1e-9, "only the known turn's actual cost (haiku $1/M input)");
  assert.ok(Math.abs(s.baselineCost - 15.0) < 1e-9, "unknown turn's baseline is NOT added to the meter");
  assert.ok(Math.abs(s.saved - 14.0) < 1e-9, "unknown turn does not inflate savings by its baseline");
  const us = mr.savingsForTurn(unknown, BASELINE);
  assert.equal(us.actual, null);
  assert.equal(us.saved, null, "savings are never claimed on an unknown side");
  // An unlisted model recorded without a snapshot is unknown too, not default-priced.
  const unlisted = mr.savingsForTurn({ model: "some-unlisted-model", inputTokens: 1_000_000, outputTokens: 0 }, BASELINE);
  assert.equal(unlisted.actual, null, "no fabricated default price");
  mr.clearUsageTurns();
});

test("user pins beat the classifier: pinned role model serves even when it is not the tier's pick", () => {
  const settings = settingsWith(FIXTURE_PROFILES, {
    tiers: { architect: { profileId: "standard", model: "claude-sonnet-4-5" } },
  });
  const route = agent.resolveBrainRoute(settings, { prompt: WORKLOAD[0].prompt });
  assert.equal(route.decision.tier, "pro", "classifier says pro");
  assert.equal(route.primary.model, "claude-sonnet-4-5", "the architect pin serves, not the capability pick");
  assert.equal(route.source, "tier");
  // Unit level: a worker pin beats the cheapest-adequate grunt pick.
  const pinned = settingsWith(FIXTURE_PROFILES, { tiers: { worker: { profileId: "pro", model: "claude-opus-4-1" } } });
  assert.equal(mr.selectTierModel(pinned, "grunt").ref.model, "claude-opus-4-1", "pin beats cheapest adequate");
});

test("pins survive budget caps: a pin is the user's instruction, budget downgrade skips it", () => {
  mr.clearUsageTurns();
  // Today's ledger already spent far beyond a $1/day cap.
  mr.recordUsageTurn({ id: "spend", model: "claude-opus-4-1", inputTokens: 1_000_000, outputTokens: 0, costUsd: 100, at: Date.now() });
  const pinned = settingsWith(FIXTURE_PROFILES, {
    tiers: { architect: { profileId: "standard", model: "claude-sonnet-4-5" } },
    budget: { perDayUsd: 1 },
  });
  const withPin = agent.resolveBrainRoute(pinned, { prompt: WORKLOAD[0].prompt });
  assert.equal(withPin.decision.tier, "pro", "budget downgrade does not touch a pinned role");
  assert.equal(withPin.primary.model, "claude-sonnet-4-5");
  // Control: without the pin the same budget state downgrades pro -> grunt.
  const unpinned = settingsWith(FIXTURE_PROFILES, { budget: { perDayUsd: 1 } });
  const withoutPin = agent.resolveBrainRoute(unpinned, { prompt: WORKLOAD[0].prompt });
  assert.equal(withoutPin.decision.tier, "grunt", "budget cap downgrades an unpinned pro task");
  mr.clearUsageTurns();
});

test("free-first ordering: free/local models win grunt and compactor, and head the compactor chain", () => {
  const settings = settingsWith([
    profile("paid", ["deepseek-chat"]),
    profile("local", ["llama-3.3-70b"], { providerId: "ollama", baseUrl: "http://localhost:11434/v1" }),
  ]);
  const grunt = mr.selectTierModel(settings, "grunt");
  assert.equal(grunt.ref.model, "llama-3.3-70b", "free adequate model beats the cheaper paid model");
  assert.ok(mr.isFreeModel(grunt.ref, settings.profiles.local));
  assert.equal(mr.selectTierModel(settings, "compactor").ref.model, "llama-3.3-70b");
  const chain = mr.tierRoute(settings, "compactor");
  assert.equal(chain.candidates[0].model, "llama-3.3-70b", "free-first in the compactor failover chain");
});

test("standard tier capability floor: a free small model cannot win everyday implementation", () => {
  const settings = settingsWith([
    profile("pro", ["claude-opus-4-1"]),
    profile("standard", ["claude-sonnet-4-5"]),
    profile("local", ["llama-3.2-3b"], { providerId: "ollama", baseUrl: "http://localhost:11434/v1" }),
  ]);
  const standard = mr.selectTierModel(settings, "standard");
  assert.notEqual(standard.ref.model, "llama-3.2-3b", "35-capability junk never wins the standard tier");
  assert.equal(standard.ref.model, "claude-sonnet-4-5", "best capability-per-dollar above the floor wins");
  // Never dead-ends: with only a below-floor model active, standard still picks it.
  const onlyJunk = settingsWith([profile("local", ["llama-3.2-3b"], { providerId: "ollama", baseUrl: "http://localhost:11434/v1" })]);
  assert.equal(mr.selectTierModel(onlyJunk, "standard").ref.model, "llama-3.2-3b");
});

test("spendSince honors frozen snapshot costs (free-local $0, unknown skipped)", () => {
  const now = Date.now();
  const turns = [
    { id: "a", model: "claude-opus-4-1", inputTokens: 1_000_000, outputTokens: 0, costUsd: 15, at: now },
    { id: "b", model: "llama-3.2-3b", inputTokens: 1_000_000, outputTokens: 0, costUsd: 0, priceSource: "free-local", at: now },
    { id: "c", model: "totally-unknown-9000", inputTokens: 1_000_000, outputTokens: 0, costUsd: null, at: now },
    { id: "d", model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0, at: now - 10_000 },
  ];
  assert.equal(mr.spendSince(turns, now - 5_000), 15, "frozen costs win; free-local $0; unknown skipped; old turns excluded");
  assert.equal(mr.spendSince([{ id: "e", model: "some-unlisted-model", inputTokens: 1_000_000, outputTokens: 0, at: now }], now - 1), 0, "unlisted model never fabricated into spend");
});
