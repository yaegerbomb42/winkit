import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");
const compiler = await import("../src/lib/agentConfigCompiler.ts");

const profile = (id, models, extra = {}) => ({
  id,
  label: id.toUpperCase(),
  providerId: "openai",
  protocol: "openai-chat",
  authScheme: "bearer",
  baseUrl: "https://api.example.com/v1",
  model: models[0],
  models,
  tierModels: {},
  enabled: true,
  modelStates: {},
  credentialMeta: { hasSecret: true, fingerprint: "f" },
  ...extra,
});
const settingsWith = (profiles, routing) => ({
  ...router.EMPTY_SETTINGS_V2,
  profiles: Object.fromEntries(profiles.map((p) => [p.id, p])),
  routing: { ...router.DEFAULT_ROUTING, ...(routing ?? {}) },
});

/* ───────────── tier roles ───────────── */

test("tier roles map compiled model tiers and task kinds onto roles", () => {
  assert.equal(mr.roleForModelTier("frontier"), "architect");
  assert.equal(mr.roleForModelTier("balanced"), "worker");
  assert.equal(mr.roleForModelTier("fast"), "compactor");
  assert.equal(mr.roleForTask("plan"), "architect");
  assert.equal(mr.roleForTask("review"), "architect");
  assert.equal(mr.roleForTask("test"), "worker");
  assert.equal(mr.roleForTask("summarize"), "compactor");
  assert.equal(mr.roleForTask("memory"), "compactor");
  assert.equal(mr.roleForTask("unknown-kind"), "worker");
  assert.equal(mr.classifyTask("plan the migration to v2"), "plan");
  assert.equal(mr.classifyTask("summarize this thread"), "summarize");
  assert.equal(mr.classifyTask("fix the typo in the readme"), "format");
  assert.equal(mr.classifyTask("do something vague"), "edit");
  assert.equal(mr.roleForPrompt("summarize the session"), "compactor");
  assert.deepEqual(mr.TIER_ROLES.map((r) => r.id), ["architect", "worker", "compactor"]);
});

test("a tier assignment heads its failover chain and wins route resolution for that tier", () => {
  const s = settingsWith([profile("a", ["a1", "a2"]), profile("b", ["b1"]), profile("c", ["c1"], { enabled: false })], {
    priority: [{ profileId: "a", model: "a2" }],
    fallback: [{ profileId: "a", model: "a1" }],
    tiers: { architect: { profileId: "b", model: "b1" } },
  });
  const route = mr.tierRoute(s, "architect", { now: 1_000 });
  assert.equal(route.primary.profileId, "b");
  assert.equal(route.primary.model, "b1");
  assert.equal(route.candidates.length, 3, "every active pair stays available for failover");
  assert.ok(!route.candidates.some((r) => r.profileId === "c"), "disabled providers never appear");

  // The attribute compiler's frontier tier resolves through the architect assignment.
  const resolved = router.resolveProviderRoute(s, { tier: "frontier" });
  assert.equal(resolved.profileId, "b");
  assert.equal(resolved.model, "b1");
  assert.equal(resolved.source, "routing");
  // A fast tier has no assignment: the normal priority list applies.
  assert.equal(router.resolveProviderRoute(s, { tier: "fast" }).profileId, "a");

  // Profile-only assignments are materialized to the profile's default model.
  const bare = settingsWith([profile("a", ["a1"]), profile("b", ["b1"])], { tiers: { worker: { profileId: "b" } } });
  assert.equal(mr.tierRoute(bare, "worker").primary.model, "b1");
  assert.equal(router.tierAssignment(bare.routing, "worker").profileId, "b");
  assert.equal(router.tierAssignment(bare.routing, "architect"), null);

  // tiers count as configured routing (they beat preset routes).
  assert.equal(router.routingIsConfigured({ strategy: "priority", priority: [], fallback: [], tiers: { worker: { profileId: "b" } } }), true);
  assert.equal(router.routingIsConfigured(router.DEFAULT_ROUTING), false);
});

test("unassigned roles fall back to priority order, and the compactor prefers cheap models", () => {
  const s = settingsWith([profile("heavy", ["claude-opus-4-1"]), profile("cheap", ["gemini-2.5-flash"]), profile("mid", ["gpt-4.1"])]);
  const worker = mr.tierRoute(s, "worker");
  assert.equal(worker.primary.model, "claude-opus-4-1", "profile order is preserved without an assignment");
  const compactor = mr.tierRoute(s, "compactor");
  assert.equal(compactor.primary.model, "gemini-2.5-flash", "cheapest active model first");
  assert.equal(mr.tierRoute(settingsWith([]), "worker"), null);
  // An explicit assignment still beats the cheap default.
  const assigned = { ...s, routing: { ...router.DEFAULT_ROUTING, tiers: { compactor: { profileId: "mid", model: "gpt-4.1" } } } };
  assert.equal(mr.tierRoute(assigned, "compactor").primary.model, "gpt-4.1");
});

test("withTierAssignment sets and clears roles without mutating the input", () => {
  const base = { architect: { profileId: "a", model: "a1" } };
  const added = mr.withTierAssignment(base, "worker", { profileId: "b", model: "b1" });
  assert.deepEqual(added, { architect: { profileId: "a", model: "a1" }, worker: { profileId: "b", model: "b1" } });
  assert.deepEqual(base, { architect: { profileId: "a", model: "a1" } }, "input untouched");
  assert.deepEqual(mr.withTierAssignment(added, "architect", null), { worker: { profileId: "b", model: "b1" } });
});

/* ───────────── failover + circuit breaker ───────────── */

const refs = [
  { profileId: "a", model: "m1" },
  { profileId: "b", model: "m2" },
];

test("429 fails over to the next provider and opens its circuit with retry-after", async () => {
  const tried = [];
  const result = await mr.runWithFailover(
    refs,
    async (ref) => {
      tried.push(ref.profileId);
      if (ref.profileId === "a") throw new mr.FailoverError("rate limited", { status: 429, retryAfterMs: 20_000 });
      return "ok";
    },
    { now: () => 1_000 },
  );
  assert.equal(result.ok, true);
  assert.equal(result.ref.profileId, "b");
  assert.equal(result.value, "ok");
  assert.deepEqual(tried, ["a", "b"]);
  assert.equal(result.health["a::m1"].cooldownUntil, 21_000);
  assert.equal(result.health["a::m1"].lastStatus, 429);
  assert.equal(result.health["b::m2"].status, "ok");
  assert.equal(result.health["b::m2"].cooldownUntil, 0);
});

test("circuit breaker skips cooling candidates and retries the soonest-ready when all are open", async () => {
  const health = { "a::m1": { status: "error", cooldownUntil: 5_000, failures: 1 } };
  assert.equal(mr.circuitOpen(health, "a::m1", 1_000), true);
  assert.equal(mr.circuitOpen(health, "a::m1", 5_001), false);
  assert.equal(mr.cooldownRemainingMs(health, "a::m1", 1_000), 4_000);
  assert.equal(mr.cooldownRemainingMs(health, "b::m2", 1_000), 0);
  const tried = [];
  const skipped = await mr.runWithFailover(
    refs,
    async (ref) => {
      tried.push(ref.profileId);
      return "ok";
    },
    { health, now: () => 1_000 },
  );
  assert.equal(skipped.ok, true);
  assert.deepEqual(tried, ["b"], "open circuit is not attempted while another is ready");

  const allCooling = { "a::m1": { status: "error", cooldownUntil: 3_000 }, "b::m2": { status: "error", cooldownUntil: 2_000 } };
  const order = [];
  await mr.runWithFailover(
    refs,
    async (ref) => {
      order.push(ref.profileId);
      throw new mr.FailoverError("still down", { status: 503 });
    },
    { health: allCooling, now: () => 1_000, maxAttempts: 2 },
  );
  assert.deepEqual(order, ["b", "a"], "soonest-ready circuit is attempted first");
});

test("timeouts and 5xx retry; non-retryable 4xx surfaces immediately", async () => {
  assert.equal(mr.retryableStatus(undefined), true, "timeout/network");
  assert.equal(mr.retryableStatus(429), true);
  assert.equal(mr.retryableStatus(500), true);
  assert.equal(mr.retryableStatus(401), true);
  assert.equal(mr.retryableStatus(403), true);
  assert.equal(mr.retryableStatus(400), false);
  assert.equal(mr.retryableStatus(404), false);

  const timeoutTried = [];
  const timeout = await mr.runWithFailover(
    refs,
    async (ref) => {
      timeoutTried.push(ref.profileId);
      if (ref.profileId === "a") throw new Error("request timed out");
      return "recovered";
    },
    { now: () => 0 },
  );
  assert.equal(timeout.ok, true);
  assert.deepEqual(timeoutTried, ["a", "b"]);
  assert.equal(timeout.health["a::m1"].cooldownUntil, 5_000, "timeouts back off 5s");

  const badTried = [];
  const bad = await mr.runWithFailover(
    refs,
    async (ref) => {
      badTried.push(ref.profileId);
      throw new mr.FailoverError("invalid request", { status: 400 });
    },
    { now: () => 0 },
  );
  assert.equal(bad.ok, false);
  assert.deepEqual(badTried, ["a"], "a real client error does not retry other providers");
  assert.equal(bad.status, 400);
  assert.equal(bad.health["a::m1"].lastStatus, 400);
});

test("maxAttempts caps the failover chain and repeated failures escalate the cooldown", async () => {
  const three = [...refs, { profileId: "c", model: "m3" }];
  let calls = 0;
  const capped = await mr.runWithFailover(
    three,
    async () => {
      calls++;
      throw new mr.FailoverError("down", { status: 500 });
    },
    { now: () => 0, maxAttempts: 2 },
  );
  assert.equal(capped.attempts.length, calls);
  assert.equal(capped.ok, false);

  // Second consecutive failure doubles the 5s base window.
  const health = { "a::m1": { status: "error", failures: 1, cooldownUntil: 0 } };
  const again = await mr.runWithFailover(refs, async () => {
    throw new mr.FailoverError("down", { status: 500 });
  }, { health, now: () => 10_000, maxAttempts: 1 });
  assert.equal(again.health["a::m1"].cooldownUntil, 20_000);

  const empty = await mr.runWithFailover([], async () => "never");
  assert.equal(empty.ok, false);
  assert.equal(empty.error, "no candidate models");
});

/* ───────────── pricing + savings meter ───────────── */

test("prices resolve by model family with a conservative default", () => {
  assert.deepEqual(mr.priceForModel("claude-opus-4-1"), { input: 15, output: 75 });
  assert.deepEqual(mr.priceForModel("claude-sonnet-4-5"), { input: 3, output: 15 });
  assert.deepEqual(mr.priceForModel("gemini-2.5-flash"), { input: 0.3, output: 2.5 });
  assert.deepEqual(mr.priceForModel("deepseek/deepseek-chat-v3.1"), { input: 0.28, output: 0.42 });
  assert.deepEqual(mr.priceForModel("some-unknown-model"), mr.DEFAULT_MODEL_PRICE);
  assert.deepEqual(mr.priceForModel(""), mr.DEFAULT_MODEL_PRICE);
});

test("turn cost honours token prices and discounted cache reads, and savings compare to the frontier baseline", () => {
  const turn = { model: "gemini-2.5-flash", inputTokens: 1_000, outputTokens: 500 };
  const s = mr.savingsForTurn(turn);
  assert.ok(Math.abs(s.actual - 0.00155) < 1e-12, String(s.actual)); // (1000*0.3 + 500*2.5) / 1e6
  assert.ok(Math.abs(s.baseline - 0.0525) < 1e-12, String(s.baseline)); // (1000*15 + 500*75) / 1e6
  assert.ok(Math.abs(s.saved - 0.05095) < 1e-12, String(s.saved));

  const cached = mr.costForTokens({ inputTokens: 1_000, outputTokens: 0, cacheReadTokens: 1_000 }, { input: 10, output: 0 });
  assert.ok(Math.abs(cached - 0.001) < 1e-12, "cache reads bill at 10% of input");
  const written = mr.costForTokens({ inputTokens: 1_000, outputTokens: 0, cacheWriteTokens: 1_000 }, { input: 10, output: 0 });
  assert.ok(Math.abs(written - 0.0125) < 1e-12, "cache writes bill at 125% of input");

  // Running the same turn on the frontier baseline saves nothing; a pricier model is negative.
  assert.equal(mr.savingsForTurn({ ...turn, model: mr.BASELINE_FRONTIER_MODEL }).saved, 0);
  assert.ok(mr.savingsForTurn({ ...turn, model: mr.BASELINE_FRONTIER_MODEL }, "gemini-2.5-flash").saved < 0);
});

test("the savings summary aggregates turns by role and model with a percentage", () => {
  const turns = [
    { model: "gemini-2.5-flash", inputTokens: 1_000, outputTokens: 500, role: "worker" },
    { model: "claude-opus-4-1", inputTokens: 1_000, outputTokens: 500, role: "architect" },
  ];
  const s = mr.summarizeSavings(turns);
  assert.equal(s.turns, 2);
  assert.equal(s.inputTokens, 2_000);
  assert.equal(s.outputTokens, 1_000);
  assert.ok(Math.abs(s.baselineCost - 0.105) < 1e-12);
  assert.ok(Math.abs(s.actualCost - 0.05405) < 1e-12);
  assert.ok(Math.abs(s.saved - 0.05095) < 1e-12);
  assert.equal(s.savedPct, 48.5);
  assert.equal(s.byRole.worker.turns, 1);
  assert.equal(s.byRole.architect.turns, 1);
  assert.equal(s.byModel["claude-opus-4-1"].saved, 0);
  assert.equal(mr.summarizeSavings([]).savedPct, 0);
  assert.equal(mr.summarizeSavings([{ model: "", inputTokens: 10 }]).turns, 0, "model-less turns are ignored");
});

test("spendSince honours frozen snapshots: free-local is $0, unknown is excluded, never repriced at list/default", () => {
  const now = 10_000;
  const freeSnap = { model: "claude-opus-4-1", inputTokens: 1_000_000, outputTokens: 0, costUsd: 0, priceSource: "free-local", at: now };
  const unknownSnap = { model: "totally-unknown-9000", inputTokens: 1_000_000, outputTokens: 0, costUsd: null, priceSource: "unknown", at: now };
  const knownSnap = { model: "claude-opus-4-1", inputTokens: 1_000_000, outputTokens: 0, costUsd: 0.5, priceSource: "reported", at: now };
  const legacyKnown = { model: "claude-haiku-4", inputTokens: 1_000_000, outputTokens: 0, at: now };
  assert.equal(mr.spendSince([freeSnap], 0), 0, "snapshotted free turn must not be repriced at opus list ($15)");
  assert.equal(mr.spendSince([unknownSnap], 0), 0, "unknown snapshot price is excluded, not the $1/$4 default");
  assert.equal(mr.spendSince([knownSnap], 0), 0.5, "snapshot cost wins over list price");
  assert.ok(Math.abs(mr.spendSince([legacyKnown], 0) - 1) < 1e-12, "pre-snapshot turns still price at known list");
  assert.equal(mr.spendSince([knownSnap], now + 1), 0, "window filter still applies");
});

test("unknown list prices never rank as cheap: compactor tier, cost-first pool, tier model choice", () => {
  // Compactor preference: known-cheap and free-local beat an unpriced model even when listed first.
  const s1 = settingsWith([profile("a", ["totally-unknown-9000"]), profile("b", ["gemini-2.5-flash"])]);
  assert.equal(mr.tierRoute(s1, "compactor").primary.model, "gemini-2.5-flash");
  const s2 = settingsWith([
    profile("a", ["totally-unknown-9000"]),
    profile("b", ["gemini-2.5-flash"]),
    profile("c", ["my-local-7b"], { providerId: "ollama", baseUrl: "http://localhost:11434/v1" }),
  ]);
  assert.equal(mr.tierRoute(s2, "compactor").primary.model, "my-local-7b", "free-local compactor beats every priced model");
  // Cost-first pool ordering: name-free first, known price next, unknown last.
  const pool = [
    { profileId: "a", model: "totally-unknown-9000" },
    { profileId: "b", model: "gemini-2.5-flash" },
    { profileId: "c", model: "something:free" },
  ];
  assert.deepEqual(mr.orderModelPool(pool, "cost-first").order.map((r) => r.model), ["something:free", "gemini-2.5-flash", "totally-unknown-9000"]);
  // Tier choice: a capable-but-unpriced model must not win grunt/standard on an invented default price.
  const s3 = settingsWith([profile("a", ["opus-custom-9x"]), profile("b", ["claude-haiku-4-5"])]);
  assert.equal(mr.selectTierModel(s3, "grunt").ref.model, "claude-haiku-4-5");
  assert.equal(mr.selectTierModel(s3, "standard").ref.model, "claude-haiku-4-5");
});

test("usd formatting stays compact for tiny and large amounts", () => {
  assert.equal(mr.formatUsd(0), "$0.00");
  assert.equal(mr.formatUsd(0.0004), "<$0.01");
  assert.equal(mr.formatUsd(1.234), "$1.23");
  assert.equal(mr.formatUsd(-0.5), "-$0.50");
  assert.equal(mr.formatUsd(1234.5), "$1235");
  assert.equal(mr.formatUsd(Number.NaN), "$0.00");
});

test("turn estimates and projections come from the compiled plan", () => {
  const plan = compiler.compileAgentConfig({ Speed: 0, Effort: 100 });
  const est = mr.estimateTurnTokens(plan);
  assert.ok(est.inputTokens > 0);
  assert.ok(est.outputTokens > 0);
  const projected = mr.projectTurnSavings("gemini-2.5-flash", plan);
  assert.ok(projected.baseline > projected.actual);
  assert.ok(projected.saved > 0);
});

/* ───────────── usage ledger ───────────── */

test("the usage ledger records, notifies, averages and clears turns", () => {
  mr.clearUsageTurns();
  let notified = 0;
  const unsubscribe = mr.subscribeUsage(() => notified++);
  mr.recordUsageTurn({ model: "gemini-2.5-flash", inputTokens: 400, outputTokens: 100 });
  mr.recordUsageTurn([
    { model: "gpt-4.1", inputTokens: 600, outputTokens: 300 },
    { model: "", inputTokens: 999 },
  ]);
  assert.equal(notified, 2);
  assert.equal(mr.getUsageTurns().length, 2, "model-less turns are dropped");
  assert.deepEqual(
    mr.getUsageTurns().map((t) => t.model),
    ["gemini-2.5-flash", "gpt-4.1"],
  );
  assert.deepEqual(mr.averageTurnTokens(mr.getUsageTurns()), { inputTokens: 500, outputTokens: 200 });
  assert.equal(mr.averageTurnTokens([]), null);
  unsubscribe();
  mr.clearUsageTurns();
  assert.equal(mr.getUsageTurns().length, 0);
  assert.equal(notified, 2, "unsubscribed listeners are not called");
});

/* ───────────── measured routing: outcome ledger producer ───────────── */

const outcomeEvent = (outcome) => ({ type: "winkit", event: "route:outcome", outcome });
const gatewayOutcome = (attemptId, extra = {}) => ({
  attemptId, requestId: "req-1", runId: "run-1", attribution: "known",
  profileId: "a", model: "a1", normalizedModel: "a1",
  outcome: "unknown", terminalStream: "headers", status: 200, at: 1_000,
  ...extra,
});

test("ingestRouteOutcomeEvent feeds the ledger from daemon gateway events (success/failover/outage)", () => {
  mr.clearRouteOutcomes();
  let notified = 0;
  const unsubscribe = mr.subscribeRouteOutcomes(() => notified++);
  // Failover attempt: provider outage on the primary, then success headers on the fallback.
  mr.ingestRouteOutcomeEvent(outcomeEvent(gatewayOutcome("req-1:0", { outcome: "provider-outage", status: 429, terminalStream: null, fallbackReason: null })));
  mr.ingestRouteOutcomeEvent(outcomeEvent(gatewayOutcome("req-1:1", { model: "b1", normalizedModel: "b1", fallbackReason: "failover" })));
  // Terminal stream evidence for the successful attempt replaces headers-only.
  mr.ingestRouteOutcomeEvent(outcomeEvent(gatewayOutcome("req-1:1", { model: "b1", normalizedModel: "b1", fallbackReason: "failover", terminalStream: "completed", latencyMs: 420 })));
  const ledger = mr.getRouteOutcomes();
  assert.equal(ledger.length, 2, "one record per attempt");
  assert.equal(ledger[0].outcome, "provider-outage");
  assert.equal(ledger[1].terminalStream, "completed");
  assert.equal(ledger[1].fallbackReason, "failover");
  assert.equal(notified, 3);
  // Replay redelivery is exactly-once: no growth, no spurious notify.
  mr.ingestRouteOutcomeEvent(outcomeEvent(gatewayOutcome("req-1:1", { model: "b1", normalizedModel: "b1", fallbackReason: "failover", terminalStream: "completed", latencyMs: 420 })));
  assert.equal(mr.getRouteOutcomes().length, 2);
  assert.equal(notified, 3, "duplicate replay does not notify");
  unsubscribe();
  mr.clearRouteOutcomes();
  assert.equal(mr.getRouteOutcomes().length, 0);
});

test("ingestRouteOutcomeEvent stamps run taskKind/tier and rejects non-outcomes and unknown attribution", () => {
  mr.clearRouteOutcomes();
  assert.equal(mr.ingestRouteOutcomeEvent({ type: "winkit", event: "routing_health", health: {} }), null);
  assert.equal(mr.ingestRouteOutcomeEvent(null), null);
  assert.equal(mr.ingestRouteOutcomeEvent(outcomeEvent(gatewayOutcome("x:0", { attribution: "unknown", runId: null }))), null,
    "unknown attribution is never guessed into a measured bucket");
  assert.equal(mr.getRouteOutcomes().length, 0);
  // Daemon records carry normalize defaults (edit/standard); the run's
  // classified kind/tier wins so the record lands in the bucket the
  // shadow decision actually looks up.
  mr.ingestRouteOutcomeEvent(
    outcomeEvent(gatewayOutcome("x:1", { outcome: "model-failure", status: 422, terminalStream: null })),
    { taskKind: "debug", tier: "pro" },
  );
  const [rec] = mr.getRouteOutcomes();
  assert.equal(rec.taskKind, "debug");
  assert.equal(rec.tier, "pro");
  const buckets = mr.bucketPosteriors(mr.getRouteOutcomes());
  const key = mr.outcomeBucketKey({ profileId: "a", normalizedModel: "a1", model: "a1", taskKind: "debug", capabilityTier: "text-only", contextBand: "xs", policyRevision: "measured-v1", modelVersion: null });
  assert.equal(buckets.get(key)?.posterior.failures, 1, "model-failure is competence evidence in the looked-up bucket");
  mr.clearRouteOutcomes();
});

test("unknown prices are excluded from savings totals, never counted as $0", () => {
  const unknownTurn = mr.snapshotTurnEconomics({ id: "u1", model: "totally-unknown-9000", inputTokens: 1_000, outputTokens: 100 }, "claude-opus-4-1");
  const knownTurn = mr.snapshotTurnEconomics({ id: "k1", model: "claude-haiku-4", inputTokens: 1_000_000, outputTokens: 0 }, "claude-opus-4-1");
  assert.equal(unknownTurn.costUsd, null);

  const s = mr.summarizeSavings([unknownTurn, knownTurn]);
  assert.equal(s.turns, 2);
  assert.equal(s.knownCostTurns, 1);
  assert.equal(s.unknownCostTurns, 1);
  assert.equal(s.knownSavingsTurns, 1);
  assert.equal(s.byPriceSource.unknown, 1);
  assert.equal(s.byPriceSource.list, 1);
  assert.ok(Math.abs(s.actualCost - knownTurn.costUsd) < 1e-12, "unknown actual cost is excluded, not added as 0");
  assert.ok(Math.abs(s.saved - (knownTurn.baselineCostUsd - knownTurn.costUsd)) < 1e-12, "unknown turn cannot contribute savings");
  assert.equal(s.byModel["totally-unknown-9000"].unknownCostTurns, 1);

  // All-unknown ledger reports unknown pricing, not $0 spent/saved.
  const onlyUnknown = mr.summarizeSavings([unknownTurn]);
  assert.equal(onlyUnknown.knownCostTurns, 0);
  assert.equal(onlyUnknown.unknownCostTurns, 1);
  assert.equal(onlyUnknown.actualCost, 0);
  assert.equal(onlyUnknown.saved, 0);
  assert.equal(mr.savingsForTurn(unknownTurn, "claude-opus-4-1").actualKnown, false);

  // Unsapped/legacy turns with an unknown model family are unknown too.
  const legacyUnknown = mr.savingsForTurn({ model: "totally-unknown-9000", inputTokens: 1_000, outputTokens: 100 });
  assert.equal(legacyUnknown.actualKnown, false);
  assert.equal(legacyUnknown.saved, null);

  // Unknown baseline excludes baseline/savings while keeping known actual spend.
  const baselineUnknown = mr.snapshotTurnEconomics({ id: "k2", model: "claude-haiku-4", inputTokens: 1_000, outputTokens: 100 }, "totally-unknown-baseline");
  const bu = mr.savingsForTurn(baselineUnknown, "totally-unknown-baseline");
  assert.equal(bu.actualKnown, true);
  assert.equal(bu.baselineKnown, false);
  assert.equal(bu.saved, null);
  const mixed = mr.summarizeSavings([baselineUnknown]);
  assert.equal(mixed.knownCostTurns, 1);
  assert.equal(mixed.unknownBaselineTurns, 1);
  assert.equal(mixed.knownSavingsTurns, 0);
  assert.ok(mixed.actualCost > 0);
  assert.equal(mixed.baselineCost, 0);
  assert.equal(mixed.saved, 0);
});
