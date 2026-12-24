import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const router = await import("../src/lib/providers/router.ts");
const mr = await import("../src/lib/modelRouter.ts");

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

/* ── fixture suite: representative tasks → expected tier ── */
const FIXTURES = [
  // pro: architecture / hard debug / risk / ambiguity
  ["Design the architecture for migrating our auth system to passkeys across all services", "pro"],
  ["Root cause this intermittent race condition in the payment flow — it only fails in production", "pro"],
  ["Plan the rewrite of the sync engine and compare the trade-offs vs keeping the current design", "pro"],
  ["Why does the cache invalidate randomly under concurrent writes? Debug the deadlock", "pro"],
  ["Audit the security of the token handling and review the billing code for data loss risks", "pro"],
  ["Optimize latency across the whole codebase, the p99 is killing us at scale", "pro"],
  ["It's broken, make it better somehow", "pro"],
  // standard: everyday implementation
  ["Add a settings toggle for email notifications with a test", "standard"],
  ["Implement pagination on the users endpoint", "standard"],
  ["Fix the date picker so it closes on outside click", "standard"],
  ["Refactor the form validation into a shared hook", "standard"],
  ["Add dark mode support to the dashboard charts", "standard"],
  // grunt: mechanical
  ["Fix the typo in the readme", "grunt"],
  ["Rename getUserData to fetchUser everywhere", "grunt"],
  ["Run the tests and lint", "grunt"],
  ["Format this file with prettier and fix whitespace", "grunt"],
  ["Bump the version and update the changelog", "grunt"],
  ["List all the files that import the old helper", "grunt"],
  // compactor: summarize/extract/classify
  ["Summarize this thread into a recap", "compactor"],
  ["Extract all the email addresses from this dataset into csv", "compactor"],
  ["Classify these support tickets by category", "compactor"],
  ["Remember that the deploy target is the Chicago VPS", "compactor"],
  ["TL;DR this long document", "compactor"],
];

test("fixture suite: tier choices match expectations (accuracy reported)", () => {
  let correct = 0;
  const misses = [];
  for (const [prompt, expected] of FIXTURES) {
    const c = mr.classifyTaskDetailed(prompt);
    if (c.tier === expected) correct++;
    else misses.push(`"${prompt.slice(0, 50)}" expected ${expected} got ${c.tier} (c${c.complexity})`);
    assert.ok(c.reasons.length > 0, "every decision carries reasons");
    assert.ok(c.complexity >= 0 && c.complexity <= 100);
  }
  const accuracy = correct / FIXTURES.length;
  console.log(`router fixture accuracy: ${correct}/${FIXTURES.length} = ${Math.round(accuracy * 100)}%`);
  assert.ok(accuracy >= 0.85, "fixture accuracy >= 85%: " + misses.join(" | "));
});

test("signals move classification: files, prior failures, context", () => {
  const base = mr.classifyTaskDetailed("update the handler");
  const many = mr.classifyTaskDetailed("update the handler", { fileCount: 8 });
  assert.ok(many.complexity > base.complexity);
  const failed = mr.classifyTaskDetailed("fix the handler", { priorFailures: 3 });
  assert.equal(failed.tier, "pro", "repeated failures earn the pro model");
});

test("cheap-model refinement only when uncertain, max one rank, garbage-safe", async () => {
  const vague = mr.classifyTaskDetailed("do the thing with the stuff");
  assert.ok(vague.uncertain, "vague prompt is uncertain");
  const refined = await mr.classifyWithModel("do the thing", vague, async () => '{"tier":"grunt","why":"mechanical"}');
  assert.ok(["grunt", "standard"].includes(refined.tier));
  const jump = await mr.classifyWithModel("x", { ...vague, tier: "grunt" }, async () => '{"tier":"pro","why":"hard"}');
  assert.equal(jump.tier, "grunt", ">1 rank jump ignored");
  const garbage = await mr.classifyWithModel("x", vague, async () => "not json at all");
  assert.equal(garbage.tier, vague.tier);
  const boom = await mr.classifyWithModel("x", vague, async () => { throw new Error("down"); });
  assert.equal(boom.tier, vague.tier);
  const sure = mr.classifyTaskDetailed("Summarize this thread");
  let called = false;
  await mr.classifyWithModel("Summarize this thread", sure, async () => { called = true; return "{}"; });
  assert.equal(called, false, "confident classifications never call the model");
});

test("tier model selection: pro=capable, grunt=cheapest adequate/free, pin wins, vision filter", () => {
  const s = settingsWith([
    profile("a", ["claude-opus-4-1", "claude-haiku-4-5"]),
    profile("b", ["deepseek-chat"]),
    profile("local", ["llama-3.3-70b"], { providerId: "ollama", baseUrl: "http://localhost:11434/v1" }),
  ]);
  assert.equal(mr.selectTierModel(s, "pro").ref.model, "claude-opus-4-1");
  const grunt = mr.selectTierModel(s, "grunt");
  assert.equal(grunt.ref.model, "llama-3.3-70b", "free local model wins grunt");
  assert.ok(mr.isFreeModel(grunt.ref, s.profiles.local));
  const pinned = settingsWith([profile("a", ["claude-opus-4-1"]), profile("b", ["deepseek-chat"])],
    { tiers: { architect: { profileId: "b", model: "deepseek-chat" } } });
  assert.equal(mr.selectTierModel(pinned, "pro").ref.model, "deepseek-chat", "user pin beats capability");
  const vision = mr.selectTierModel(s, "grunt", { hasImages: true });
  assert.ok(router.isVisionModel(vision.ref.model), "images never route to text-only models");
  assert.equal(mr.selectTierModel(settingsWith([]), "pro"), null);
});

test("budget caps downgrade gracefully, never below grunt, compactor untouched", () => {
  const budget = { perDayUsd: 10 };
  assert.equal(mr.applyBudget("pro", budget, { spentRunUsd: 0, spentDayUsd: 5 }).tier, "pro");
  assert.equal(mr.applyBudget("pro", budget, { spentRunUsd: 0, spentDayUsd: 7.5 }).tier, "standard");
  assert.equal(mr.applyBudget("standard", budget, { spentRunUsd: 0, spentDayUsd: 8 }).tier, "grunt");
  assert.equal(mr.applyBudget("pro", budget, { spentRunUsd: 0, spentDayUsd: 12 }).tier, "grunt");
  assert.equal(mr.applyBudget("compactor", budget, { spentRunUsd: 0, spentDayUsd: 12 }).tier, "compactor");
  assert.deepEqual(mr.normalizeRoutingBudget({ perDayUsd: -5, perRunUsd: "x" }), { perRunUsd: undefined, perDayUsd: undefined });
});

test("escalation: hysteresis, cap, no oscillation, de-escalation on routine success", () => {
  let s = mr.newEscalationState("grunt");
  let r = mr.escalationStep(s, "test-fail"); s = r.state;
  assert.equal(r.moved, false, "one failure does not escalate");
  r = mr.escalationStep(s, "test-fail"); s = r.state;
  assert.equal(s.tier, "standard"); assert.ok(r.moved);
  // watchdog drift is the strong signal: escalates in one step
  r = mr.escalationStep(s, "watchdog-drift"); s = r.state;
  assert.equal(s.tier, "pro");
  // cap: further failures cannot escalate past MAX_ESCALATIONS
  r = mr.escalationStep(s, "watchdog-drift"); s = r.state;
  assert.equal(s.tier, "pro"); assert.match(r.reason, /cap|staying/);
  // de-escalation needs double evidence after moving up (6 routine successes)
  for (let i = 0; i < 5; i++) { r = mr.escalationStep(s, "success-routine"); s = r.state; }
  assert.equal(s.tier, "pro", "no oscillation on a few successes");
  r = mr.escalationStep(s, "success-routine"); s = r.state;
  assert.equal(s.tier, "standard", "sustained routine success de-escalates");
  // success resets failure count
  let s2 = mr.newEscalationState("standard");
  s2 = mr.escalationStep(s2, "retry").state;
  s2 = mr.escalationStep(s2, "success-hard").state;
  assert.equal(s2.failures, 0);
});

test("savings ledger: exactly-once recording, honest math incl. cache + free", () => {
  mr.clearUsageTurns();
  const turn = { id: "msg-1", model: "deepseek-chat", tier: "grunt", inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 50_000 };
  mr.recordUsageTurn(turn);
  mr.recordUsageTurn(turn); // duplicate recorder / replay
  mr.recordUsageTurn({ ...turn, id: "msg-2" });
  const turns = mr.getUsageTurns();
  assert.equal(turns.length, 2, "same message id recorded once");
  const s = mr.summarizeSavings(turns);
  assert.ok(s.saved > 0 && s.savedPct > 90, "grunt vs opus baseline saves >90%");
  assert.equal(s.byModel["deepseek-chat"].turns, 2);
  const free = mr.savingsForTurn({ model: "llama-3.3-70b", inputTokens: 1000, outputTokens: 100 });
  assert.ok(free.actual < free.baseline);
  assert.match(mr.SAVINGS_METHODOLOGY, /exactly once/);
  mr.clearUsageTurns();
});

test("decision log records and caps", () => {
  const before = mr.getRoutingDecisions().length;
  mr.recordRoutingDecision({ at: Date.now(), promptPreview: "x".repeat(300), kind: "edit", tier: "grunt", model: "deepseek-chat", source: "tier", complexity: 20, confidence: 0.9, reasons: ["mechanical edit"] });
  const log = mr.getRoutingDecisions();
  assert.equal(log.length, Math.min(before + 1, mr.DECISION_LOG_MAX));
  assert.ok(log[log.length - 1].promptPreview.length <= 120);
  assert.match(mr.routingDecisionLine(log[log.length - 1]), /^Working · deepseek-chat$/);
});
