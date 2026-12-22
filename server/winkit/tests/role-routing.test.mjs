import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");
const ro = await import("../shared/route-outcomes.mjs");

const profile = (id, models, extra = {}) => ({
  id, label: id.toUpperCase(), providerId: "openai", protocol: "openai-chat",
  authScheme: "bearer", baseUrl: "https://api.example.com/v1", model: models[0],
  models, tierModels: {}, enabled: true, modelStates: {},
  credentialMeta: { hasSecret: true, fingerprint: "f" }, ...extra,
});
const settingsWith = (profiles, routing, health) => ({
  ...router.EMPTY_SETTINGS_V2,
  profiles: Object.fromEntries(profiles.map((p) => [p.id, p])),
  routing: { ...router.DEFAULT_ROUTING, ...(routing ?? {}) },
  ...(health ? { health } : {}),
});
// opus: cap 97, $15/$75 · sonnet: cap 84, $3/$15 · haiku: cap 62+, $1/$5
const fleet = () => settingsWith([
  profile("a", ["claude-opus-4-1"]),
  profile("b", ["claude-sonnet-4-5"]),
  profile("c", ["claude-haiku-4-5"]),
]);

test("step55: five agent roles are routable with per-role weights", () => {
  assert.deepEqual(mr.AGENT_ROLES.map((r) => r.id),
    ["planner", "editor", "explorer", "compactor", "verifier"]);
  for (const r of mr.AGENT_ROLES) {
    const w = r.weights;
    assert.ok(Math.abs(w.quality + w.cost + w.latency - 1) < 1e-9, r.id + " weights sum to 1");
  }
  assert.equal(mr.agentRoleForTask("plan"), "planner");
  assert.equal(mr.agentRoleForTask("review"), "verifier");
  assert.equal(mr.agentRoleForTask("edit"), "editor");
  assert.equal(mr.agentRoleForTask("summarize"), "compactor");
  assert.equal(mr.agentRoleForTask("nonsense"), "editor");
});

test("step55: role choice is scored cost/latency/quality and explained", () => {
  const s = fleet();
  const planner = mr.selectRoleModel(s, "planner", { now: 1000 });
  const compactor = mr.selectRoleModel(s, "compactor", { now: 1000 });
  assert.ok(planner && compactor);
  // Quality-weighted planner must not pick the weakest model; cost-weighted
  // compactor must not pick the priciest. (Exact winners are score-derived.)
  assert.notEqual(planner.ref.model, "claude-haiku-4-5");
  assert.notEqual(compactor.ref.model, "claude-opus-4-1");
  for (const choice of [planner, compactor]) {
    assert.ok(Number.isFinite(choice.score) && choice.score >= 0 && choice.score <= 1);
    assert.ok(choice.candidates.length >= 3, "ranked candidates disclosed");
    assert.equal(choice.candidates[0].ref.model, choice.ref.model);
    const top = choice.candidates[0];
    for (const k of ["quality", "cost", "latency"]) {
      assert.ok(Number.isFinite(top.components[k]), k + " component finite");
    }
    assert.ok(choice.reasons.some((r) => /quality|cost|latency/.test(r)),
      "explanation names the scoring inputs: " + choice.reasons.join("; "));
    // Ranked order is score-descending within the eligible group.
    const scores = choice.candidates.map((c) => c.score);
    assert.deepEqual(scores, [...scores].sort((x, y) => y - x));
  }
});

test("step55: measured latency moves explorer choice; unknown latency never poses as fast", () => {
  const health = {
    "b::claude-sonnet-4-5": { status: "ok", latencyMs: 200, cooldownUntil: 0 },
    "c::claude-haiku-4-5": { status: "ok", latencyMs: 9000, cooldownUntil: 0 },
    // opus: no measured latency
  };
  const s = settingsWith(
    [profile("a", ["claude-opus-4-1"]), profile("b", ["claude-sonnet-4-5"]), profile("c", ["claude-haiku-4-5"])],
    null, health);
  const choice = mr.selectRoleModel(s, "explorer", { now: 1000 });
  const opus = choice.candidates.find((c) => c.ref.model === "claude-opus-4-1");
  const sonnet = choice.candidates.find((c) => c.ref.model === "claude-sonnet-4-5");
  assert.equal(opus.latencyKnown, false);
  assert.equal(opus.components.latency, 0, "unmeasured latency scores 0, never invented-fast");
  assert.ok(sonnet.components.latency > 0.8);
  assert.equal(choice.ref.model, "claude-sonnet-4-5");
});

test("step55: unknown price never ranks as cheap and is disclosed", () => {
  const s = settingsWith([
    profile("a", ["claude-sonnet-4-5"]),
    profile("z", ["totally-unknown-model-9000"]),
  ]);
  const choice = mr.selectRoleModel(s, "compactor", { now: 1000 });
  const unknown = choice.candidates.find((c) => c.ref.profileId === "z");
  assert.equal(unknown.costKnown, false);
  assert.equal(unknown.components.cost, 0);
  assert.equal(unknown.expectedCostUsd, null);
  assert.equal(choice.ref.profileId, "a", "priced model beats unknown-price on cost role");
});

test("step55: verifier never silently self-verifies the producer model", () => {
  const s = fleet();
  const producer = { profileId: "a", model: "claude-opus-4-1" };
  const choice = mr.selectRoleModel(s, "verifier", { now: 1000, excludeRefs: [producer] });
  assert.notEqual(choice.ref.model, "claude-opus-4-1");
  assert.ok(choice.reasons.some((r) => /independent|producer/.test(r)), choice.reasons.join("; "));
  // Only the producer connected: honest disclosure, not a silent swap claim.
  const solo = settingsWith([profile("a", ["claude-opus-4-1"])]);
  const forced = mr.selectRoleModel(solo, "verifier", { now: 1000, excludeRefs: [producer] });
  assert.equal(forced.ref.model, "claude-opus-4-1");
  assert.ok(forced.reasons.some((r) => /independence unavailable/.test(r)), forced.reasons.join("; "));
});

test("step55: invalid score inputs cannot silently swap the model (NaN/negative)", () => {
  const prof = { providerId: "openai", baseUrl: "https://api.example.com/v1" };
  const ref = { profileId: "b", model: "claude-sonnet-4-5" };
  for (const opts of [{ success: NaN }, { confidence: NaN }, { contextTokens: NaN },
                      { contextTokens: -100000, outputTokens: -100000 },
                      { success: -5 }, { confidence: 7 }]) {
    const e = mr.routeEstimate(ref, prof, "standard", opts);
    assert.ok(Number.isFinite(e.success) && e.success >= 0.01 && e.success <= 0.99, JSON.stringify(opts));
    assert.ok(e.cost === null || (Number.isFinite(e.cost) && e.cost > 0), "no fake $0: " + JSON.stringify(opts));
    assert.ok(Number.isFinite(e.expected), "expected finite: " + JSON.stringify(opts));
  }
  // The measured bug: NaN confidence swapped sonnet -> opus claiming
  // "price unknown" although both prices are known.
  const s = settingsWith([profile("a", ["claude-opus-4-1"]), profile("b", ["claude-sonnet-4-5"])]);
  const ok = mr.selectTierModel(s, "standard", {});
  const nan = mr.selectTierModel(s, "standard", { confidence: NaN });
  assert.equal(nan.ref.model, ok.ref.model);
  assert.ok(!nan.reasons.some((r) => /price unknown/.test(r)), nan.reasons.join("; "));
  const roleNan = mr.selectRoleModel(s, "editor", { now: 1000, confidence: NaN, weights: { quality: NaN, cost: -1, latency: Infinity } });
  assert.ok(Number.isFinite(roleNan.score));
  // NaN spend must not downgrade the tier with a "NaN%" reason.
  const budget = mr.applyBudget("pro", { perRunUsd: 10 }, { spentRunUsd: NaN, spentDayUsd: NaN });
  assert.equal(budget.tier, "pro");
  assert.ok(!budget.reasons.some((r) => /NaN/.test(r)));
});

test("step55: measured-selection inputs are validated (NaN latency/budget/floor)", () => {
  assert.equal(ro.eligibility({ estimatedCostUsd: 999 }, { budgetUsd: NaN }).eligible, false,
    "NaN budget cannot wave an over-budget candidate through");
  assert.equal(ro.eligibility({ contextWindow: 100 }, { contextTokens: NaN }).eligible, false);
  const post = new Map([
    ["k1", { mature: true, conservative: 0.9, comparable: 20, avgCostUsd: 0.01, avgLatencyMs: NaN }],
    ["k2", { mature: true, conservative: 0.9, comparable: 20, avgCostUsd: 0.01, avgLatencyMs: 100 }],
  ]);
  const sel = ro.selectMeasured([
    { profileId: "a", model: "m1", bucketKey: "k1", estimatedCostUsd: 0.01 },
    { profileId: "b", model: "m2", bucketKey: "k2", estimatedCostUsd: 0.01 },
  ], post, { reliabilityFloor: NaN });
  assert.equal(sel.selected.model, "m2", "measured 100ms beats NaN latency at equal expected cost");
});

test("step55: role-routing block is identical in server and apps mirrors", () => {
  const extract = (p) => {
    const src = readFileSync(new URL(p, import.meta.url), "utf8");
    const start = src.indexOf("/* ── step 55: role-based routing");
    const end = src.indexOf("/* ── /step 55 ── */");
    assert.ok(start >= 0 && end > start, p + " carries the step-55 block");
    return src.slice(start, end);
  };
  assert.equal(extract("../src/lib/modelRouter.ts"),
               extract("../../../apps/winkit/src/lib/modelRouter.ts"));
});

test("step55: resolveBrainRoute routes by agent role with explained decision", async (t) => {
  let resolveBrainRoute;
  try { ({ resolveBrainRoute } = await import("../src/lib/agent.ts")); }
  catch (e) { if (e?.code === "ERR_MODULE_NOT_FOUND") return t.skip("deps-less env: " + e.message); throw e; }
  const s = fleet();
  const review = resolveBrainRoute(s, {
    prompt: "review this diff for correctness",
    excludeRefs: [{ profileId: "a", model: "claude-opus-4-1" }],
  });
  assert.equal(review.agentRole, "verifier");
  assert.notEqual(review.primary.model, "claude-opus-4-1",
    "verifier must not silently be the producer model");
  assert.ok(review.decision.reasons.some((r) => /Verifier score|independent/.test(r)),
    review.decision.reasons.join("; "));
  const edit = resolveBrainRoute(s, { prompt: "implement the export button" });
  assert.equal(edit.agentRole, "editor");
  assert.ok(edit.primary?.model);
  const summary = resolveBrainRoute(s, { prompt: "summarize this thread" });
  assert.equal(summary.agentRole, "compactor");
  assert.notEqual(summary.primary.model, "claude-opus-4-1");
});

test("step55: pro role never silently outspends the baseline model", () => {
  const s = fleet();
  const capped = mr.selectRoleModel(s, "planner", { now: 1000, baselineModel: "claude-sonnet-4-5" });
  assert.notEqual(capped.ref.model, "claude-opus-4-1");
  assert.ok(capped.reasons.some((r) => /baseline/.test(r)), capped.reasons.join("; "));
});

test("step55 audit: pin=producer discloses conflict once, never claims independence", () => {
  const s = settingsWith(
    [profile("a", ["claude-opus-4-1"]), profile("b", ["claude-sonnet-4-5"])],
    { tiers: { architect: { profileId: "a", model: "claude-opus-4-1" } } });
  const pick = mr.selectRoleModel(s, "verifier", { now: 1000, excludeRefs: [{ profileId: "a", model: "claude-opus-4-1" }] });
  assert.equal(pick.ref.model, "claude-opus-4-1", "user pin still wins");
  assert.ok(pick.reasons.some((r) => /pin overrides verifier independence/.test(r)), pick.reasons.join("; "));
  assert.ok(!pick.reasons.some((r) => /^independent of producer/.test(r)), "must not contradict itself: " + pick.reasons.join("; "));
});

test("step55 audit: pinned-but-cooling does not claim all candidates cooling", () => {
  const s = settingsWith(
    [profile("a", ["claude-opus-4-1"]), profile("b", ["claude-sonnet-4-5"])],
    { tiers: { architect: { profileId: "a", model: "claude-opus-4-1" } } },
    { "a::claude-opus-4-1": { cooldownUntil: 999_999 } });
  const pick = mr.selectRoleModel(s, "planner", { now: 1000 });
  assert.equal(pick.ref.model, "claude-opus-4-1");
  assert.ok(!pick.reasons.some((r) => /all candidates cooling/.test(r)), pick.reasons.join("; "));
  assert.ok(pick.reasons.some((r) => /selected model is cooling/.test(r)), pick.reasons.join("; "));
});
