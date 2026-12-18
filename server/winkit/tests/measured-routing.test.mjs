import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const ro = await import("../shared/route-outcomes.mjs");
const mr = await import("../src/lib/modelRouter.ts");
const agent = await import("../src/lib/agent.ts");
const router = await import("../src/lib/providers/router.ts");

const rec = (i, outcome, extra = {}) => ({
  attemptId: "a" + i, runId: "r1", profileId: "p1", model: "m1", taskKind: "edit",
  tier: "standard", capabilityTier: "text-only", contextBand: "s", outcome, at: 1000 + i, ...extra,
});
const mature = (model, successes, failures, extra = {}) =>
  Array.from({ length: successes + failures }, (_, i) =>
    rec(model + i, i < successes ? "verified-success" : "verified-failure", { model, normalizedModel: model, ...extra }));

test("normalize drops prompts/credentials/tool args by construction", () => {
  const r = ro.normalizeRouteOutcome({ attemptId: "x", model: "m", outcome: "verified-success", prompt: "secret", apiKey: "k", toolArgs: { a: 1 } });
  assert.equal(r.prompt, undefined); assert.equal(r.apiKey, undefined); assert.equal(r.toolArgs, undefined);
  assert.equal(ro.normalizeRouteOutcome({ model: "m" }), null);
  assert.equal(ro.normalizeRouteOutcome({ attemptId: "x", model: "m", outcome: "bogus" }).outcome, "unknown");
});

test("dedupe: one terminal per attempt, out-of-order converges, verified never overwritten", () => {
  const merged = ro.mergeRouteOutcomes(
    [rec(1, "unknown", { terminalStream: "headers" }), rec(2, "verified-success")],
    [rec(1, "unknown", { terminalStream: "completed", latencyMs: 50 }), rec(2, "verified-failure"), rec(1, "verified-success")],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged.find((r) => r.attemptId === "a1").outcome, "verified-success");
  assert.equal(merged.find((r) => r.attemptId === "a2").outcome, "verified-success", "first verified wins");
  const term = ro.mergeRouteOutcomes([rec(3, "unknown", { terminalStream: "headers" })], [rec(3, "unknown", { terminalStream: "error" })]);
  assert.equal(term[0].terminalStream, "error");
});

test("posterior: outages/cancelled never penalize competence", () => {
  const p = ro.posteriorFor([rec(1, "verified-success"), rec(2, "provider-outage"), rec(3, "cancelled"), rec(4, "unknown")]);
  assert.equal(p.comparable, 1); assert.equal(p.outages, 1); assert.equal(p.cancelled, 1);
  assert.ok(p.conservative < p.mean && p.conservative > 0);
  assert.equal(p.mature, false);
});

test("cold/sparse: deterministic selection preserved", () => {
  const cands = [{ profileId: "p1", model: "a", bucketKey: "k1" }, { profileId: "p2", model: "b", bucketKey: "k2" }];
  const sel = ro.selectMeasured(cands, new Map(), {});
  assert.equal(sel.mode, "cold-start"); assert.equal(sel.selected.model, "a");
});

test("mature: minimizes expected cost per verified success, reliability floor, latency tie-break", () => {
  const records = [...mature("cheap-flaky", 6, 6), ...mature("steady", 11, 1), ...mature("pricey", 12, 0)];
  const buckets = ro.bucketPosteriors(records.map((r) => ro.normalizeRouteOutcome(r)));
  const posteriors = new Map([...buckets.values()].map((b) => [b.key, b.posterior]));
  const keyFor = (model) => ro.outcomeBucketKey(ro.normalizeRouteOutcome(rec("z", "unknown", { model, normalizedModel: model })));
  const cands = [
    { profileId: "p1", model: "cheap-flaky", bucketKey: keyFor("cheap-flaky"), estimatedCostUsd: 0.01, latencyMs: 100 },
    { profileId: "p1", model: "steady", bucketKey: keyFor("steady"), estimatedCostUsd: 0.05, latencyMs: 200 },
    { profileId: "p1", model: "pricey", bucketKey: keyFor("pricey"), estimatedCostUsd: 0.50, latencyMs: 50 },
  ];
  const sel = ro.selectMeasured(cands, posteriors, { reliabilityFloor: 0.6 });
  assert.equal(sel.mode, "measured");
  assert.equal(sel.selected.model, "steady", "flaky below floor, pricey worse expected cost");
  // equal expected cost → latency tie-break
  const tie = ro.selectMeasured(
    cands.slice(1).map((c) => ({ ...c, estimatedCostUsd: 0.05 })),
    new Map([...posteriors].map(([k, v]) => [k, { ...v, conservative: 0.8 }])),
    {},
  );
  assert.equal(tie.selected.model, "pricey", "lower latency wins equal cost");
});

test("eligibility before ranking: cooling/disabled/context/budget excluded with reasons; explicit pin wins", () => {
  const cands = [
    { profileId: "p1", model: "cool", bucketKey: "k", cooling: true },
    { profileId: "p1", model: "small", bucketKey: "k", contextWindow: 1000 },
    { profileId: "p1", model: "pinned", bucketKey: "k", explicit: true },
  ];
  const sel = ro.selectMeasured(cands, new Map(), { contextTokens: 5000 });
  assert.equal(sel.selected.model, "pinned"); assert.equal(sel.mode, "explicit");
  assert.ok(sel.scored[0].reasons.join(" ").includes("cooling"));
  assert.ok(sel.scored[1].reasons.join(" ").includes("context"));
});

test("shadow default records alternative without applying; opt-in applies only when mature", () => {
  const records = [...mature("a", 2, 10), ...mature("b", 12, 0)];
  const buckets = ro.bucketPosteriors(records.map((r) => ro.normalizeRouteOutcome(r)));
  const posteriors = new Map([...buckets.values()].map((b) => [b.key, b.posterior]));
  const keyFor = (model) => ro.outcomeBucketKey(ro.normalizeRouteOutcome(rec("z", "unknown", { model, normalizedModel: model })));
  const cands = [
    { profileId: "p1", model: "a", bucketKey: keyFor("a"), estimatedCostUsd: 0.05 },
    { profileId: "p1", model: "b", bucketKey: keyFor("b"), estimatedCostUsd: 0.05 },
  ];
  const shadow = ro.shadowDecision(cands[0], cands, posteriors, {}, {});
  assert.equal(shadow.applied, false); assert.equal(shadow.selected.model, "a");
  assert.equal(shadow.shadow.model, "b");
  const applied = ro.shadowDecision(cands[0], cands, posteriors, {}, { learnedOptIn: true });
  assert.equal(applied.applied, true); assert.equal(applied.selected.model, "b");
});

test("attribution escalation: attributable only, hysteresis cap, reset on unrelated task", () => {
  let s = ro.newAttributionState("t1");
  let r = ro.attributionStep(s, { taskId: "t1", outcome: "provider-outage" });
  assert.equal(r.escalate, false); s = r.state;
  r = ro.attributionStep(s, { taskId: "t1", outcome: "cancelled" }); assert.equal(r.escalate, false); s = r.state;
  r = ro.attributionStep(s, { taskId: "t1", outcome: "model-failure" }); assert.equal(r.escalate, false); s = r.state;
  r = ro.attributionStep(s, { taskId: "t1", outcome: "tool-format-failure" }); assert.equal(r.escalate, true); s = r.state;
  r = ro.attributionStep(s, { taskId: "t1", outcome: "verified-success", routine: true });
  assert.equal(r.deescalate, true); s = r.state;
  r = ro.attributionStep(s, { taskId: "t2", outcome: "model-failure" });
  assert.equal(r.state.escalations, 0, "unrelated task resets");
  let s2 = ro.newAttributionState("t");
  for (let i = 0; i < 6; i++) s2 = ro.attributionStep(s2, { taskId: "t", outcome: "verified-failure", strongDrift: true }).state;
  assert.equal(s2.escalations, 2, "max 2 escalations");
});

test("economics: provenance, unknown≠$0, free-local=0, cache semantics, negative savings, frozen baseline", () => {
  assert.equal(ro.resolvePrice({}).source, "unknown");
  assert.equal(ro.resolvePrice({ freeLocal: true }).price.input, 0);
  assert.equal(ro.resolvePrice({ listPrice: { input: 1, output: 2 }, reportedPrice: { input: 3, output: 4 } }).source, "reported");
  const usage = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 500_000, cacheWriteTokens: 0 };
  const anthropic = ro.costWithProvenance(usage, ro.resolvePrice({ listPrice: { input: 10, output: 0 } }), "anthropic");
  const openai = ro.costWithProvenance(usage, ro.resolvePrice({ listPrice: { input: 10, output: 0 } }), "openai");
  assert.ok(anthropic.costUsd > openai.costUsd, "anthropic input excludes cache, openai includes");
  assert.equal(ro.costWithProvenance(usage, ro.resolvePrice({})).costUsd, null);
  const snap = ro.savingsSnapshot({ inputTokens: 1_000_000, outputTokens: 0 },
    ro.resolvePrice({ listPrice: { input: 20, output: 0 } }), "cheap-baseline", ro.resolvePrice({ listPrice: { input: 1, output: 0 } }));
  assert.ok(snap.savedUsd < 0, "negative savings preserved");
  const summary = ro.summarizeEconomics([snap, { costUsd: null, baselineCostUsd: null, priceSource: "unknown" }]);
  assert.equal(summary.unknownCostTurns, 1); assert.equal(summary.knownCostTurns, 1);
});

test("merge: a verified outcome is never overwritten, even by terminal evidence", () => {
  const a = ro.mergeRouteOutcomes([rec(1, "verified-success")], [rec(1, "verified-failure", { terminalStream: "completed", latencyMs: 9 })]);
  assert.equal(a[0].outcome, "verified-success", "later verified-failure + completed terminal must not flip a verified success");
  const b = ro.mergeRouteOutcomes([rec(2, "verified-failure")], [rec(2, "verified-success", { terminalStream: "completed" })]);
  assert.equal(b[0].outcome, "verified-failure", "first verified outcome stands in either arrival order");
  // Non-verified records still accept late terminal evidence (headers -> completed).
  const c = ro.mergeRouteOutcomes([rec(3, "unknown", { terminalStream: "headers" })], [rec(3, "unknown", { terminalStream: "completed", latencyMs: 42 })]);
  assert.equal(c[0].terminalStream, "completed"); assert.equal(c[0].latencyMs, 42);
});

test("summarizeEconomics: paired subset is internally consistent; failed/unverified never claim savings", () => {
  const paired = { costUsd: 20, baselineCostUsd: 1, priceSource: "list" }; // no outcome field: bare snapshot counts
  const unpaired = { costUsd: 5, baselineCostUsd: null, priceSource: "list" };
  const outage = { costUsd: 2, baselineCostUsd: 10, priceSource: "list", outcome: "provider-outage" };
  const unverified = { costUsd: 3, baselineCostUsd: 10, priceSource: "list", outcome: "unknown" };
  const negative = { costUsd: -4, baselineCostUsd: 10, priceSource: "list" };
  const s = ro.summarizeEconomics([paired, unpaired, outage, unverified, negative]);
  assert.equal(s.knownCostTurns, 4); assert.equal(s.unknownCostTurns, 1, "negative cost is unknown, not spend");
  assert.equal(s.actualCostUsd, 30, "all known spend counts toward actual, incl. failed attempts");
  assert.equal(s.baselineKnownTurns, 1, "only the bare paired snapshot counts toward savings");
  assert.equal(s.pairedActualCostUsd, 20);
  assert.equal(s.baselineCostUsd, 1);
  assert.equal(s.savedUsd, -19);
  assert.equal(s.baselineCostUsd - s.pairedActualCostUsd, s.savedUsd, "paired identity holds");
  const none = ro.summarizeEconomics([outage]);
  assert.equal(none.savedUsd, null); assert.equal(none.baselineCostUsd, null); assert.equal(none.pairedActualCostUsd, null);
});

test("eligibility: negative/NaN estimated cost can never rank as cheapest", () => {
  for (const bad of [-1, Number.NaN, "free"]) {
    const e = ro.eligibility({ profileId: "p1", model: "m", estimatedCostUsd: bad }, {});
    assert.equal(e.eligible, false, String(bad));
    assert.ok(e.reasons.join(" ").includes("estimated cost invalid"));
  }
  assert.equal(ro.eligibility({ profileId: "p1", model: "m", estimatedCostUsd: 0 }, {}).eligible, true, "genuine $0 (free) stays eligible");
});

test("modelRouter savings honesty: unknown sides stay null, summarizeSavings never fabricates", () => {
  const unknownSnap = mr.snapshotTurnEconomics({ id: "u1", model: "totally-unknown-9000", inputTokens: 1_000_000, outputTokens: 0 }, "claude-opus-4-1");
  const sv = mr.savingsForTurn(unknownSnap);
  assert.equal(sv.actual, null); assert.ok(sv.baseline > 0); assert.equal(sv.saved, null, "unknown actual must not pose as $0 / 100% saved");
  const noBaseline = mr.snapshotTurnEconomics({ id: "u2", model: "claude-haiku-4", inputTokens: 1_000_000, outputTokens: 0 }, null);
  const sv2 = mr.savingsForTurn(noBaseline);
  assert.ok(sv2.actual > 0); assert.equal(sv2.baseline, null); assert.equal(sv2.saved, null, "unknown baseline must not pose as baseline = actual");
  // Legacy (pre-snapshot) turns: unknown list price is unknown, not DEFAULT_MODEL_PRICE.
  const legacyUnknown = mr.savingsForTurn({ model: "totally-unknown-9000", inputTokens: 1_000_000, outputTokens: 0 });
  assert.equal(legacyUnknown.actual, null); assert.equal(legacyUnknown.saved, null); assert.ok(legacyUnknown.baseline > 0);
  const legacyUnknownBase = mr.savingsForTurn({ model: "claude-haiku-4", inputTokens: 1_000_000, outputTokens: 0 }, "totally-unknown-9000");
  assert.ok(legacyUnknownBase.actual > 0); assert.equal(legacyUnknownBase.baseline, null); assert.equal(legacyUnknownBase.saved, null);
  // Free-local snapshot is a genuine $0 with real savings vs a known baseline.
  const freeSnap = mr.snapshotTurnEconomics({ id: "u3", model: "my-local-model", inputTokens: 1_000_000, outputTokens: 0 }, "claude-opus-4-1", { freeLocal: true });
  const sv3 = mr.savingsForTurn(freeSnap);
  assert.equal(sv3.actual, 0); assert.ok(sv3.saved > 0);
  // Summary: unknown turns are counted separately and excluded from $ totals.
  const knownSnap = mr.snapshotTurnEconomics({ id: "u4", model: "claude-haiku-4", inputTokens: 1_000_000, outputTokens: 0 }, "claude-opus-4-1");
  const summary = mr.summarizeSavings([unknownSnap, knownSnap]);
  assert.equal(summary.turns, 2); assert.equal(summary.unknownCostTurns, 1); assert.equal(summary.knownCostTurns, 1);
  assert.equal(summary.baselineKnownTurns, 1);
  assert.ok(Math.abs(summary.saved - (knownSnap.baselineCostUsd - knownSnap.costUsd)) < 1e-9, "saved comes only from the known paired turn");
  assert.ok(Math.abs(summary.pairedActualCost - knownSnap.costUsd) < 1e-9);
  assert.equal(summary.byModel["totally-unknown-9000"].unknownCostTurns, 1);
  assert.equal(summary.byModel["totally-unknown-9000"].saved, 0);
  assert.equal(summary.baselineModel, "claude-opus-4-1", "frozen snapshot baseline is reported, not the caller's default");
  const onlyUnknown = mr.summarizeSavings([unknownSnap]);
  assert.equal(onlyUnknown.saved, 0); assert.equal(onlyUnknown.baselineCost, 0); assert.equal(onlyUnknown.savedPct, 0);
  assert.equal(onlyUnknown.baselineKnownTurns, 0);
});

test("modelRouter snapshot: unknown model excluded, baseline frozen, savings use snapshot", () => {
  const turn = { id: "m1", model: "totally-unknown-9000", inputTokens: 1000, outputTokens: 100 };
  const snapped = mr.snapshotTurnEconomics(turn, "claude-opus-4-1");
  assert.equal(snapped.costUsd, null); assert.equal(snapped.priceSource, "unknown");
  assert.ok(snapped.baselineCostUsd > 0);
  const known = mr.snapshotTurnEconomics({ id: "m2", model: "claude-haiku-4", inputTokens: 1_000_000, outputTokens: 0 }, "claude-opus-4-1");
  assert.ok(known.costUsd > 0 && known.baselineCostUsd > known.costUsd);
  // later baseline revision does not rewrite frozen snapshot
  const s = mr.savingsForTurn(known, "claude-haiku-4");
  assert.equal(s.baseline, known.baselineCostUsd);
  assert.equal(mr.listPriceForModel("totally-unknown-9000"), null);
  assert.equal(mr.priceInfoForModel("anything", { freeLocal: true }).source, "free-local");
});

test("resolveBrainRoute precedence: reasons describe served model; pin/pool preserved", () => {
  const profile = (id, models) => ({
    id, label: id, providerId: "openai", protocol: "openai-chat", authScheme: "bearer",
    baseUrl: "https://api.example.com/v1", model: models[0], models, tierModels: {}, enabled: true,
    modelStates: {}, credentialMeta: { hasSecret: true, fingerprint: "f" },
  });
  const settings = {
    ...router.EMPTY_SETTINGS_V2, activeProfileId: "p1",
    profiles: { p1: profile("p1", ["gpt-4o-mini"]), p2: profile("p2", ["claude-opus-4-1"]) },
    routing: { ...router.DEFAULT_ROUTING },
  };
  const route = agent.resolveBrainRoute(settings, { prompt: "fix the typo in the readme", contextTokens: 200_000 });
  assert.ok(route.decision.reasons.join(" ").length > 0);
  assert.equal(route.decision.model, route.primary.model, "decision model = served primary");
  const explicit = agent.resolveBrainRoute(settings, { prompt: "design the architecture", explicit: { profileId: "p2", model: "claude-opus-4-1" } });
  assert.equal(explicit.source, "override");
  assert.match(explicit.decision.reasons[0], /explicit user override/);
});

test("per-tier report + context bands", () => {
  assert.equal(ro.contextBand(100), "xs"); assert.equal(ro.contextBand(50_000), "m"); assert.equal(ro.contextBand(500_000), "xl");
  const report = ro.tierOutcomeReport([
    ro.normalizeRouteOutcome(rec(1, "verified-success", { costUsd: 0.1, latencyMs: 100 })),
    ro.normalizeRouteOutcome(rec(2, "provider-outage", { costUsd: null })),
  ]);
  assert.equal(report[0].verifiedRate, 1); assert.equal(report[0].outages, 1); assert.equal(report[0].unknownCost, 1);
});
