// Scorecard fixtures: the weekly strategist card must never go green by
// omission, and the stranger card must separate wiring evidence from the
// still-unverified live claim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VERDICT } from "../../ops/scripts/lib/proof-core.mjs";
import {
  buildWeeklyScorecard, formatWeeklyScorecard,
  buildStrangerScorecard, formatStrangerScorecard,
} from "../../ops/scripts/lib/scorecards.mjs";

const METRICS = [
  "qualifiedSecondPer100Visitors", "qualifiedSecondPer100FirstSuccess",
  "laterSessionReturnRate", "verifiedFirstTaskSuccess",
  "costPerSuccessfulTaskUsd", "costPerRetainedUserUsd",
  "firstTaskQueueP95Minutes", "occupiedComputerSecPerSuccess",
  "executionCostP95Usd", "paidContributionMargin",
  "verificationDisagreementRate", "unnecessaryEscalationRate",
];

// "up" metrics improve when they rise; "down" metrics improve when they fall.
const DOWN = new Set([
  "costPerSuccessfulTaskUsd", "costPerRetainedUserUsd", "firstTaskQueueP95Minutes",
  "occupiedComputerSecPerSuccess", "executionCostP95Usd",
  "verificationDisagreementRate", "unnecessaryEscalationRate",
]);

const improvingWeek = () => Object.fromEntries(METRICS.map((m) => [m, DOWN.has(m) ? 1 : 2]));
const previousWeek = () => Object.fromEntries(METRICS.map((m) => [m, DOWN.has(m) ? 2 : 1]));

/* ── weekly strategist scorecard ── */

test("weekly: all metrics measured and improving is PASS", () => {
  const card = buildWeeklyScorecard({ week: "2026-W51", metrics: improvingWeek(), previous: previousWeek() });
  assert.equal(card.verdict, VERDICT.PASS);
  assert.equal(card.summary.measured, METRICS.length);
  assert.equal(card.summary.missing, 0);
  assert.equal(card.rows.find((r) => r.metric === "qualifiedSecondPer100Visitors").improving, "improving");
  assert.equal(card.rows.find((r) => r.metric === "costPerSuccessfulTaskUsd").improving, "improving");
});

test("weekly: one missing metric keeps the week UNCERTAIN, not green", () => {
  const metrics = improvingWeek();
  delete metrics.firstTaskQueueP95Minutes;
  const card = buildWeeklyScorecard({ metrics, previous: previousWeek() });
  assert.equal(card.verdict, VERDICT.UNCERTAIN);
  assert.deepEqual(card.summary.missingMetrics, ["firstTaskQueueP95Minutes"]);
  assert.match(card.decisions.join(" "), /firstTaskQueueP95Minutes/);
});

test("weekly: an empty week is UNCERTAIN with every metric named missing", () => {
  const card = buildWeeklyScorecard({});
  assert.equal(card.verdict, VERDICT.UNCERTAIN);
  assert.equal(card.summary.missing, METRICS.length);
});

test("weekly: a metric moving the wrong way is FAIL even when others improve", () => {
  const metrics = improvingWeek();
  metrics.qualifiedSecondPer100Visitors = 0.5; // up metric went down from 1
  const card = buildWeeklyScorecard({ metrics, previous: previousWeek() });
  assert.equal(card.verdict, VERDICT.FAIL);
  assert.equal(card.rows.find((r) => r.metric === "qualifiedSecondPer100Visitors").status, "worsening");
});

test("weekly: missing a target is FAIL and outranks a mere improvement", () => {
  const card = buildWeeklyScorecard({
    metrics: improvingWeek(),
    previous: previousWeek(),
    targets: { qualifiedSecondPer100Visitors: 99 },
  });
  assert.equal(card.verdict, VERDICT.FAIL);
  const row = card.rows.find((r) => r.metric === "qualifiedSecondPer100Visitors");
  assert.equal(row.status, "target-missed");
  assert.equal(row.targetMet, false);
});

test("weekly: flat is measured, not a failure, and unknown values are never zero", () => {
  const card = buildWeeklyScorecard({
    metrics: { ...improvingWeek(), paidContributionMargin: null },
    previous: improvingWeek(),
  });
  const flat = card.rows.find((r) => r.metric === "qualifiedSecondPer100Visitors");
  assert.equal(flat.improving, "flat");
  assert.equal(flat.status, "measured");
  const unknown = card.rows.find((r) => r.metric === "paidContributionMargin");
  assert.equal(unknown.value, null);
  assert.equal(unknown.status, "missing");
  assert.equal(card.verdict, VERDICT.UNCERTAIN);
});

test("weekly markdown leads with the verdict and shows every metric", () => {
  const text = formatWeeklyScorecard(buildWeeklyScorecard({ week: "2026-W51", metrics: improvingWeek(), previous: previousWeek() }));
  assert.match(text, /^# Weekly strategist scorecard/);
  assert.match(text, /Verdict: PASS/);
  for (const m of METRICS) assert.match(text, new RegExp(m));
  assert.match(text, /Strategist decisions/);
});

/* ── stranger-test scorecard ── */

const strangerFixture = (overrides = {}) => ({
  ok: true,
  totalMs: 30_000,
  budgetMs: 120_000,
  steps: [
    { id: "detect", ok: true, ms: 5_000, detail: "8GB RAM -> model" },
    { id: "model", ok: true, ms: 1_000, detail: "stub model present" },
    { id: "boot", ok: true, ms: 8_000, detail: "daemon healthy" },
    { id: "pair", ok: true, ms: 1_000, detail: "paired" },
    { id: "first-task", ok: true, ms: 12_000, detail: "answered" },
    { id: "saved-work", ok: true, ms: 3_000, detail: "library + replay" },
  ],
  stubbed: ["ollama-server", "agent-cli binary"],
  unverified: ["real Ollama install/pull", "Docker VM boot", "real browser landing"],
  model: "qwen-test",
  vmPreset: "medium",
  runId: "run-123",
  ...overrides,
});

test("stranger: green wiring is PASS, the live claim stays UNCERTAIN while stubbed", () => {
  const card = buildStrangerScorecard(strangerFixture());
  assert.equal(card.wiring, VERDICT.PASS);
  assert.equal(card.live, VERDICT.UNCERTAIN);
  assert.equal(card.budget.ok, true);
  assert.deepEqual(card.failed, []);
  assert.match(card.unverified.join(" "), /Docker VM boot/);
});

test("stranger: the P0 gate stays unmet when landing and size were never measured", () => {
  const card = buildStrangerScorecard(strangerFixture());
  assert.equal(card.p0.pass, false);
  assert.equal(card.p0.livePass, false);
  assert.match(card.p0.blockers.join(" "), /unverified step: landing/);
  assert.match(card.p0.blockers.join(" "), /unverified step: size/);
});

test("stranger: a failed step fails wiring and live", () => {
  const fixture = strangerFixture({ ok: false, steps: strangerFixture().steps.map((s) => s.id === "pair" ? { ...s, ok: false, detail: "pair rejected" } : s) });
  const card = buildStrangerScorecard(fixture);
  assert.equal(card.wiring, VERDICT.FAIL);
  assert.equal(card.live, VERDICT.FAIL);
  assert.deepEqual(card.failed, ["pair"]);
});

test("stranger: over budget is FAIL even if the harness claimed ok", () => {
  const card = buildStrangerScorecard(strangerFixture({ totalMs: 500_000 }));
  assert.equal(card.budget.ok, false);
  assert.equal(card.wiring, VERDICT.FAIL);
});

test("stranger: ok with no stubs left is the only live PASS path", () => {
  const card = buildStrangerScorecard(strangerFixture({ stubbed: [], unverified: [] }));
  assert.equal(card.wiring, VERDICT.PASS);
  assert.equal(card.live, VERDICT.PASS);
});

test("stranger: an empty result is UNCERTAIN, not a pass", () => {
  const card = buildStrangerScorecard({});
  assert.equal(card.wiring, VERDICT.UNCERTAIN);
  assert.equal(card.live, VERDICT.UNCERTAIN);
});

test("stranger markdown shows both verdicts, budget and unverified list", () => {
  const text = formatStrangerScorecard(buildStrangerScorecard(strangerFixture()));
  assert.match(text, /Wiring: PASS/);
  assert.match(text, /Live stranger claim: UNCERTAIN/);
  assert.match(text, /in budget/);
  assert.match(text, /Still unverified/);
  assert.match(text, /P0 gate/);
});
