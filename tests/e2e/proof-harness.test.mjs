// Live-proof harness fixtures: verdict aggregation, hard deadline, and fault
// isolation. These are the rules the live CLI depends on, exercised with a
// fake clock so no test ever waits or touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VERDICT, PROOF_DEADLINE_MS, aggregateVerdicts, createDeadline,
  runChecksIsolated, formatCheckTable, evaluateReplayEvidence, evaluateTokenBudget,
  TINY_PROOF_MAX_INPUT_TOKENS, resolveTokenBudgetGrading,
  evaluateResumeExactlyOnce, evaluateFamousJobEvidence,
} from "../../ops/scripts/lib/proof-core.mjs";

test("ten-minute deadline is the default and every check shares it", () => {
  assert.equal(PROOF_DEADLINE_MS, 10 * 60_000);
});

test("aggregate: empty or all-skip proves nothing (UNCERTAIN, never PASS)", () => {
  assert.equal(aggregateVerdicts([]), VERDICT.UNCERTAIN);
  assert.equal(aggregateVerdicts([VERDICT.SKIP]), VERDICT.UNCERTAIN);
  assert.equal(aggregateVerdicts(["nonsense"]), VERDICT.UNCERTAIN);
});

test("aggregate: any FAIL wins, any UNCERTAIN blocks a PASS, SKIP does not", () => {
  assert.equal(aggregateVerdicts([VERDICT.PASS]), VERDICT.PASS);
  assert.equal(aggregateVerdicts([VERDICT.PASS, VERDICT.SKIP]), VERDICT.PASS);
  assert.equal(aggregateVerdicts([VERDICT.PASS, VERDICT.UNCERTAIN]), VERDICT.UNCERTAIN);
  assert.equal(aggregateVerdicts([VERDICT.PASS, VERDICT.UNCERTAIN, VERDICT.FAIL]), VERDICT.FAIL);
});

test("deadline: remaining hits zero exactly at the boundary and never goes negative", () => {
  let t = 1_000;
  const deadline = createDeadline({ deadlineMs: 500, now: () => t });
  assert.equal(deadline.expired(), false);
  assert.equal(deadline.remaining(), 500);
  t = 1_250;
  assert.equal(deadline.remaining(), 250);
  t = 1_500;
  assert.equal(deadline.expired(), true);
  assert.equal(deadline.remaining(), 0);
  t = 9_999;
  assert.equal(deadline.remaining(), 0);
});

test("isolation: a throwing check fails alone and later checks still run", async () => {
  const ran = [];
  const result = await runChecksIsolated([
    { id: "ok-a", run: async () => { ran.push("a"); return { verdict: VERDICT.PASS, detail: "fine" }; } },
    { id: "boom", run: async () => { ran.push("b"); throw new Error("socket exploded"); } },
    { id: "ok-c", run: async () => { ran.push("c"); return VERDICT.PASS; } },
  ], { now: () => 0 });
  assert.deepEqual(ran, ["a", "b", "c"]);
  assert.equal(result.verdict, VERDICT.FAIL);
  assert.equal(result.checks.length, 3);
  const boom = result.checks.find((c) => c.id === "boom");
  assert.equal(boom.verdict, VERDICT.FAIL);
  assert.match(boom.detail, /socket exploded/);
  assert.equal(result.checks.find((c) => c.id === "ok-c").verdict, VERDICT.PASS);
});

test("isolation: after the deadline, not-yet-run checks are UNCERTAIN, never PASS", async () => {
  let t = 0;
  const now = () => t;
  const deadline = createDeadline({ deadlineMs: 500, now });
  const result = await runChecksIsolated([
    { id: "slow", run: async () => { t = 1_000; return VERDICT.PASS; } },
    { id: "never-a", run: async () => VERDICT.PASS },
    { id: "never-b", run: async () => VERDICT.PASS },
  ], { deadline, now });
  assert.equal(result.checks[0].verdict, VERDICT.PASS);
  for (const c of result.checks.slice(1)) {
    assert.equal(c.verdict, VERDICT.UNCERTAIN);
    assert.equal(c.ran, false);
    assert.equal(c.reason, "deadline-exceeded");
  }
  assert.equal(result.verdict, VERDICT.UNCERTAIN);
});

test("isolation: malformed check output is UNCERTAIN, an explicit SKIP stays SKIP", async () => {
  const result = await runChecksIsolated([
    { id: "garbage", run: async () => 42 },
    { id: "skip", run: async () => VERDICT.SKIP },
    { id: "pass", run: async () => ({ verdict: VERDICT.PASS, evidence: { n: 1 } }) },
  ], { now: () => 0 });
  assert.equal(result.checks.find((c) => c.id === "garbage").verdict, VERDICT.UNCERTAIN);
  assert.equal(result.checks.find((c) => c.id === "skip").verdict, VERDICT.SKIP);
  assert.deepEqual(result.checks.find((c) => c.id === "pass").evidence, { n: 1 });
  assert.equal(result.verdict, VERDICT.UNCERTAIN);
});

test("check table starts with the verdict and keeps every check visible", async () => {
  const result = await runChecksIsolated([
    { id: "health", run: async () => ({ verdict: VERDICT.PASS, detail: "healthy" }) },
    { id: "replay", run: async () => ({ verdict: VERDICT.UNCERTAIN, detail: "no replay" }) },
  ], { now: () => 0 });
  const table = formatCheckTable(result);
  assert.match(table, /^proof verdict: UNCERTAIN/);
  assert.match(table, /health/);
  assert.match(table, /replay/);
  assert.match(table, /no replay/);
});

test("replay evidence: prompt echo and stray 111 never pass; answer must be model output", () => {
  const ok = { ok: true, gaps: [], corrupt: 0, truncatedTail: false, invalidAt: null };
  const echoOnly = { integrity: ok, steps: [
    { kind: "user", title: "Prompt", detail: "reply PROOF n1 111" },
    { kind: "system", title: "Session started", detail: "111 tools" },
    { kind: "assistant", title: "Assistant", detail: "done" },
  ] };
  assert.equal(evaluateReplayEvidence(echoOnly, { nonce: "n1" }).verdict, VERDICT.FAIL);
  const answered = { integrity: ok, steps: [...echoOnly.steps,
    { kind: "result", title: "Run finished", detail: "PROOF n1 111" }] };
  assert.equal(evaluateReplayEvidence(answered, { nonce: "n1" }).verdict, VERDICT.PASS);
  assert.equal(evaluateReplayEvidence({ steps: answered.steps }, { nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateReplayEvidence({ integrity: { ...ok, ok: false }, steps: answered.steps }, { nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateReplayEvidence({ integrity: ok, steps: [] }, { nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
  // Custom task: nonce in output suffices, no fixed answer demanded.
  assert.equal(evaluateReplayEvidence(answered, { nonce: "n1", expected: null }).verdict, VERDICT.PASS);
});

test("token budget: real split graded, missing split UNCERTAIN when graded, SKIP when not", () => {
  const summary = { inputTokens: 950, outputTokens: 12, cacheTokens: 150, tokensUsed: 962 };
  assert.equal(evaluateTokenBudget(summary, { maxInputTokens: 1000 }).verdict, VERDICT.PASS);
  assert.equal(evaluateTokenBudget(summary, { maxInputTokens: 100 }).verdict, VERDICT.FAIL);
  assert.equal(evaluateTokenBudget(summary, {}).verdict, VERDICT.SKIP);
  assert.equal(evaluateTokenBudget({ tokensUsed: 962 }, { maxInputTokens: 1000 }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateTokenBudget(null, { requireTokens: true }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateTokenBudget({ inputTokens: -5 }, { requireTokens: true }).verdict, VERDICT.UNCERTAIN);
});

test("tiny-proof preset: grades at 1000 input tokens, explicit tighter budget wins, looser cannot widen", () => {
  assert.equal(TINY_PROOF_MAX_INPUT_TOKENS, 1000);
  assert.deepEqual(resolveTokenBudgetGrading({ tinyProof: true }),
    { maxInputTokens: 1000, requireTokens: true, preset: "tiny-proof" });
  assert.equal(resolveTokenBudgetGrading({ tinyProof: true, maxInputTokens: 500 }).maxInputTokens, 500);
  assert.equal(resolveTokenBudgetGrading({ tinyProof: true, maxInputTokens: 5000 }).maxInputTokens, 1000);
  assert.deepEqual(resolveTokenBudgetGrading({ maxInputTokens: 250 }),
    { maxInputTokens: 250, requireTokens: false, preset: null });
  // The preset makes a missing split UNCERTAIN, never a silent SKIP/PASS.
  const g = resolveTokenBudgetGrading({ tinyProof: true });
  assert.equal(evaluateTokenBudget({ tokensUsed: 900 }, g).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateTokenBudget({ inputTokens: 1001 }, g).verdict, VERDICT.FAIL);
});

test("resume exactly-once: terminal run refused + replay unchanged passes; resurrection or re-execution fails", () => {
  const ok = { ok: true, gaps: [], corrupt: 0, truncatedTail: false, invalidAt: null };
  const before = { integrity: ok, steps: [
    { kind: "user", title: "Prompt", detail: "PROOF n1 111" },
    { kind: "assistant", title: "Assistant", detail: "PROOF n1 111" },
  ] };
  const after = { integrity: ok, steps: [...before.steps] };
  assert.equal(evaluateResumeExactlyOnce({ resumeStatus: 409, before, after, nonce: "n1" }).verdict, VERDICT.PASS);
  // Route absent is UNCERTAIN, never PASS.
  assert.equal(evaluateResumeExactlyOnce({ resumeStatus: 404, before, after, nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateResumeExactlyOnce({ resumeStatus: 405, before, after, nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
  // A completed run that resumes is a resurrection, even if replay looks same.
  const resur = evaluateResumeExactlyOnce({ resumeStatus: 200, resumeBody: { runId: "r2" }, before, after, nonce: "n1" });
  assert.equal(resur.verdict, VERDICT.FAIL);
  assert.equal(resur.evidence.newRunId, "r2");
  // Refused, but the answer executed again in the journal: FAIL.
  const reexec = { integrity: ok, steps: [...before.steps, { kind: "assistant", title: "Assistant", detail: "PROOF n1 111" }] };
  assert.equal(evaluateResumeExactlyOnce({ resumeStatus: 409, before, after: reexec, nonce: "n1" }).verdict, VERDICT.FAIL);
  // Missing replay evidence cannot pass.
  assert.equal(evaluateResumeExactlyOnce({ resumeStatus: 409, before, after: null, nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateResumeExactlyOnce({ resumeStatus: 409, before: null, after, nonce: "n1" }).verdict, VERDICT.UNCERTAIN);
});

test("famous-job evidence: complete fresh evidence passes; gaps uncertain, wrong values fail", () => {
  const now = Date.parse("2026-12-22T20:00:00Z");
  const good = {
    repoUrl: "https://github.com/yaegerbomb42/winkit",
    servedStatus: 200,
    headingBefore: "Winkit",
    headingAfter: "Winkit proof n1",
    diffLines: 1,
    generatedAt: "2026-12-22T19:00:00Z",
  };
  assert.equal(evaluateFamousJobEvidence(good, { now }).verdict, VERDICT.PASS);
  assert.equal(evaluateFamousJobEvidence(null, { now }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateFamousJobEvidence({ ...good, servedStatus: undefined }, { now }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateFamousJobEvidence({ ...good, generatedAt: "2026-12-01T00:00:00Z" }, { now }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateFamousJobEvidence({ ...good, servedStatus: 500 }, { now }).verdict, VERDICT.FAIL);
  assert.equal(evaluateFamousJobEvidence({ ...good, headingAfter: "Winkit" }, { now }).verdict, VERDICT.FAIL);
  assert.equal(evaluateFamousJobEvidence({ ...good, diffLines: 40 }, { now }).verdict, VERDICT.FAIL);
  assert.equal(evaluateFamousJobEvidence({ ...good, repoUrl: "http://example.com/x" }, { now }).verdict, VERDICT.FAIL);
});
