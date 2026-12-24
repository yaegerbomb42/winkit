// Telemetry benchmark + HUD accuracy: unknown tokens are never zero, no
// verdict goes green by omission, cache tokens are neither dropped
// (Anthropic, additive) nor double-counted (OpenAI/Gemini, subset), and
// the browser HUD in index.html actually records usage and agrees with
// the benchmark accounting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  normalizeUsage, runTokens, scoreBenchmark, hudAccuracy, formatBenchmark, VERDICT,
} from "../../evals/telemetry/benchmark.mjs";
import { famousJobRuns } from "../../evals/telemetry/run.mjs";

/* ── usage normalization ── */

test("openai: cached subset is not double-counted", () => {
  const u = normalizeUsage({ prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_tokens_details: { cached_tokens: 800 } });
  assert.equal(u.total, 1200);
  assert.equal(u.cachedSubset, 800);
  assert.equal(u.known, true);
});

test("anthropic: cache tokens outside input_tokens are added (journal parity)", () => {
  const u = normalizeUsage({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 100 });
  assert.equal(u.prompt, 1100);
  assert.equal(u.total, 1150);
});

test("gemini: thoughts count, cached subset does not double", () => {
  const u = normalizeUsage({ usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 100, thoughtsTokenCount: 300, cachedContentTokenCount: 400, totalTokenCount: 900 } });
  assert.equal(u.total, 900);
  assert.equal(u.completion, 400);
});

test("reported total above in+out is never undercounted; below is distrusted", () => {
  assert.equal(normalizeUsage({ prompt_tokens: 10, completion_tokens: 10, total_tokens: 99 }).total, 99);
  assert.equal(normalizeUsage({ prompt_tokens: 10, completion_tokens: 10, total_tokens: 5 }).total, 20);
});

test("negative/absurd/missing usage is unknown, never negative or zero-known", () => {
  for (const bad of [null, {}, { prompt_tokens: -5, completion_tokens: -1 }, { prompt_tokens: 1e12 }, { prompt_tokens: "x" }]) {
    const u = normalizeUsage(bad);
    assert.equal(u.known, false, JSON.stringify(bad));
    assert.equal(u.total, 0);
  }
  assert.equal(runTokens({}).known, false);
  assert.equal(runTokens({}).total, null);
  assert.equal(runTokens({ accounting: { tokensUsed: 4200 } }).total, 4200);
});

/* ── benchmark scoring ── */

const run = (over = {}) => ({
  id: "r", success: true, verified: true,
  usages: [{ prompt_tokens: 800, completion_tokens: 200, total_tokens: 1000 }],
  ...over,
});

test("tokens/verified success charges failures to successes", () => {
  const card = scoreBenchmark([
    run({ id: "a" }), run({ id: "b" }),
    run({ id: "c", success: false, verified: false }),
    run({ id: "d" }), run({ id: "e" }),
  ], { targetSuccessRate: 0.5, targetTokensPerSuccess: 2000 });
  assert.equal(card.verdict, VERDICT.PASS);
  assert.equal(card.totalTokens, 5000);
  assert.equal(card.tokensPerVerifiedSuccess, 1250);
  assert.equal(card.wastedShare, 0.2);
  assert.equal(card.tokenCoverage, 1);
});

test("unknown tokens keep the verdict UNCERTAIN and the headline metric null", () => {
  const card = scoreBenchmark([
    run({ id: "a" }), run({ id: "b", usages: null, usage: null }),
    run({ id: "c" }), run({ id: "d" }), run({ id: "e" }),
  ], { targetSuccessRate: 0.5, targetTokensPerSuccess: 99999 });
  assert.equal(card.verdict, VERDICT.UNCERTAIN);
  assert.equal(card.tokensPerVerifiedSuccess, null);
  assert.ok(card.measuredTokensPerVerifiedSuccess > 0);
  assert.match(card.blockers.join(" "), /unknown tokens/);
  assert.match(formatBenchmark(card), /not a claim/);
});

test("pending kinds and missing targets can never PASS; missed target FAILs", () => {
  const pending = scoreBenchmark([run(), run(), run(), run(), run(), { id: "x", pending: true }],
    { targetSuccessRate: 0.1, targetTokensPerSuccess: 99999 });
  assert.equal(pending.verdict, VERDICT.UNCERTAIN);
  assert.equal(pending.pending, 1);
  const noTargets = scoreBenchmark([run(), run(), run(), run(), run()]);
  assert.equal(noTargets.verdict, VERDICT.UNCERTAIN);
  const missed = scoreBenchmark([run(), run(), run(), run(), run()],
    { targetTokensPerSuccess: 10 });
  assert.equal(missed.verdict, VERDICT.FAIL);
});

test("unverified done is an attempt, not a verified success", () => {
  const card = scoreBenchmark([
    run({ id: "a", verified: undefined, verification: "unverified" }),
    run({ id: "b" }), run({ id: "c" }), run({ id: "d" }), run({ id: "e" }),
  ], { targetSuccessRate: 0.5, targetTokensPerSuccess: 99999 });
  assert.equal(card.successes, 5);
  assert.equal(card.verifiedSuccesses, 4);
  assert.equal(card.tokensPerVerifiedSuccess, 1250);
});

test("empty benchmark is UNCERTAIN with nulls, not zeros", () => {
  const card = scoreBenchmark([]);
  assert.equal(card.verdict, VERDICT.UNCERTAIN);
  assert.equal(card.successRate, null);
  assert.equal(card.totalTokens, null);
  assert.equal(card.tokensPerVerifiedSuccess, null);
});

test("famous-job corpus today: fixtures counted, tokens unknown", () => {
  const runs = famousJobRuns();
  const card = scoreBenchmark(runs, { targetSuccessRate: 0.6, targetTokensPerSuccess: 50000 });
  assert.equal(card.attempts + card.pending, runs.length);
  // 2026-12-20 #370 ran all 10 supported kinds (pending=0); assert the
  // accounting, not a frozen pending count that breaks when coverage grows.
  assert.ok(card.successes <= card.attempts);
  // No token usage was recorded for the fixtures: efficiency is UNCERTAIN,
  // and this test fails loudly if someone hard-codes a fake token number.
  assert.equal(card.verdict, VERDICT.UNCERTAIN);
  assert.equal(card.tokensPerVerifiedSuccess, null);
});

/* ── HUD accuracy ── */

test("hudAccuracy flags dropped usage, undercount, premature burn", () => {
  const usages = [{ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900 }];
  assert.deepEqual(hudAccuracy({ hud: { total: 0 }, usages }).flags, ["hud-shows-no-usage"]);
  assert.ok(hudAccuracy({ hud: { total: 150 }, usages }).flags.includes("hud-undercounts"));
  assert.equal(hudAccuracy({ hud: { total: 1050 }, usages }).verdict, VERDICT.PASS);
  assert.ok(hudAccuracy({ hud: { total: 1050, burnPerMin: 630000 }, usages, elapsedMs: 100 })
    .flags.includes("burn-rate-premature"));
  assert.equal(hudAccuracy({ hud: { total: 1050, burnPerMin: 1050 }, usages, elapsedMs: 60000 }).verdict, VERDICT.PASS);
  assert.equal(hudAccuracy({ hud: { total: 5 }, usages: [] }).verdict, VERDICT.UNCERTAIN);
});

/* ── browser HUD in index.html ── */

const html = readFileSync(new URL("../../landing/index.html", import.meta.url), "utf8");

function hudFunctions() {
  const grab = (name) => {
    const start = html.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists in index.html`);
    let depth = 0, i = html.indexOf("{", start);
    const bodyStart = i;
    for (; i < html.length; i++) {
      if (html[i] === "{") depth++;
      else if (html[i] === "}" && --depth === 0) break;
    }
    return html.slice(start, i + 1).replace(`function ${name}`, `function ${name}`) + "\n";
    void bodyStart;
  };
  const src = ["fmtTokens", "tokCount", "runTokens", "recordUsage", "trajHudHtml"]
    .map(grab).join("");
  const esc = (s) => String(s);
  const fmtDuration = (ms) => `${Math.round(ms / 1000)}s`;
  return new Function("esc", "fmtDuration",
    `${src}; return { fmtTokens, runTokens, recordUsage, trajHudHtml };`)(esc, fmtDuration);
}

test("index HUD records usage exactly, incl. anthropic cache, rejects absurd", () => {
  const { recordUsage, runTokens: rt } = hudFunctions();
  const r = { tokens: { prompt: 0, completion: 0, total: 0, calls: 0 } };
  recordUsage(r, { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_tokens_details: { cached_tokens: 800 } });
  recordUsage(r, { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900 });
  recordUsage(r, { prompt_tokens: -500, completion_tokens: 1e12 });
  recordUsage(r, null);
  const t = rt(r);
  assert.equal(t.calls, 4);
  assert.equal(t.prompt, 2000);
  assert.equal(t.completion, 250);
  assert.equal(t.total, 2250);
  // HUD agrees with benchmark accounting on the same usage records.
  const truth = runTokens({ usages: [
    { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_tokens_details: { cached_tokens: 800 } },
    { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900 },
  ] });
  assert.equal(t.total, truth.total);
});

test("index HUD shows no burn rate before 30s and an honest one after", () => {
  const { trajHudHtml } = hudFunctions();
  const r = { journal: [{ kind: "step 1" }], budgetMs: 600000, presetLabel: "10m",
    model: "m", engine: "e", tokens: { prompt: 900, completion: 150, total: 1050, calls: 1 } };
  assert.match(trajHudHtml(r, 100), /—<\/b><span>token burn rate/);
  assert.match(trajHudHtml(r, 60000), /1\.1k\/min|1050\/min/);
  const empty = { ...r, tokens: { prompt: 0, completion: 0, total: 0, calls: 0 } };
  assert.match(trajHudHtml(empty, 60000), /provider has not reported usage yet/);
});

test("browser run loop actually charges usage (success + empty-answer)", () => {
  const charges = html.match(/recordUsage\(active\.run, chatOnce\.lastUsage\)/g) || [];
  assert.equal(charges.length, 2,
    "chatWithRetries must charge usage on success and on empty-answer, exactly once each");
});
