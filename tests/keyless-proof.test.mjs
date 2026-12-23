/* Keyless self-test: anonymous endpoint adapter + tiny trajectory grading.
   Mocked fetch only — no network, no key anywhere. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  KEYLESS_ENDPOINT, KEYLESS_MODEL, callKeylessModel, runKeylessProof,
  gradeKeylessRun, estimateTokens, worstVerdict,
} from "../ops/scripts/lib/keyless-proof.mjs";

const okFetch = (content, usage) => async (url, init) => {
  assert.equal(url, KEYLESS_ENDPOINT);
  assert.equal(init.method, "POST");
  assert.ok(!("authorization" in (init.headers || {})), "no key header");
  const body = JSON.parse(init.body);
  assert.equal(body.model, KEYLESS_MODEL);
  return { ok: true, status: 200, text: async () => JSON.stringify({
    model: "anon-model", user_tier: "anonymous",
    choices: [{ message: { content } }],
    ...(usage ? { usage } : {}),
  }) };
};

test("adapter: parses content + provider usage, sends no key", async () => {
  const r = await callKeylessModel({ prompt: "hi", fetchImpl: okFetch("PROOF x 111", { prompt_tokens: 252, completion_tokens: 9 }) });
  assert.equal(r.ok, true);
  assert.equal(r.content, "PROOF x 111");
  assert.equal(r.usage.inputTokens, 252);
  assert.equal(r.usage.reported, true);
  assert.equal(r.tier, "anonymous");
});

test("adapter: missing usage is estimated, never reported", async () => {
  const r = await callKeylessModel({ prompt: "hello world", fetchImpl: okFetch("ok") });
  assert.equal(r.usage.reported, false);
  assert.ok(r.usage.inputTokens > 0);
});

test("adapter: 429 stops with rate_limited, no retry", async () => {
  let calls = 0;
  const r = await callKeylessModel({ prompt: "hi", fetchImpl: async () => { calls++; return { ok: false, status: 429, text: async () => "slow down" }; } });
  assert.equal(calls, 1);
  assert.equal(r.ok, false);
  assert.equal(r.error, "rate_limited");
});

test("adapter: 402 FREE_LIMIT is rate_limited UNCERTAIN path, no retry", async () => {
  const r = await callKeylessModel({ prompt: "hi", fetchImpl: async () => ({ ok: false, status: 402, text: async () => '{"error":{"code":"FREE_LIMIT"}}' }) });
  assert.equal(r.error, "rate_limited");
});

test("adapter: timeout and oversized prompt/response are bounded", async () => {
  const slow = await callKeylessModel({ prompt: "hi", timeoutMs: 5, fetchImpl: (u, i) => new Promise((_, rej) => i.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))) });
  assert.equal(slow.error, "timeout");
  const big = await callKeylessModel({ prompt: "x".repeat(5000), fetchImpl: okFetch("ok") });
  assert.equal(big.error, "prompt_too_large");
  const huge = await callKeylessModel({ prompt: "hi", fetchImpl: async () => ({ ok: true, status: 200, text: async () => "y".repeat(200_000) }) });
  assert.equal(huge.error, "response_too_large");
});

test("proof run: tiny task grades PASS only with nonce+answer, checkpoint resume refuses re-execute", async () => {
  let calls = 0;
  const fetchImpl = async (...a) => { calls++; return okFetch("PROOF proof-test 111", { prompt_tokens: 260, completion_tokens: 8 })(...a); };
  const run = await runKeylessProof({ nonce: "proof-test", fetchImpl });
  assert.equal(run.verdict, "PASS");
  assert.equal(run.checks.find((c) => c.id === "token-budget").verdict, "PASS");
  assert.equal(run.checks.find((c) => c.id === "resume-exactly-once").verdict, "PASS");
  assert.equal(calls, 1, "resume leg must not re-call the model");
  assert.ok(run.steps.map((s) => s.phase).join(",").includes("checkpoint"));
});

test("grading: wrong answer FAILs, estimated tokens UNCERTAIN, over-budget FAILs", () => {
  const base = { nonce: "n1", expected: "111", content: "PROOF n1 111", usage: { inputTokens: 200, outputTokens: 5, reported: true } };
  assert.equal(gradeKeylessRun(base).verdict, "PASS");
  assert.equal(gradeKeylessRun({ ...base, content: "PROOF n1 112" }).verdict, "FAIL");
  assert.equal(gradeKeylessRun({ ...base, usage: { ...base.usage, reported: false } }).verdict, "UNCERTAIN");
  assert.equal(gradeKeylessRun({ ...base, usage: { ...base.usage, inputTokens: 1500 } }).verdict, "FAIL");
});

test("estimateTokens is a rough ceil(chars/4)", () => {
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
});

test("docs: keyless self-test named honestly, never replaces real-key proof", () => {
  const doc = readFileSync(new URL("../docs/REAL-KEY-PROOF.md", import.meta.url), "utf8");
  assert.match(doc, /proof\.mjs keyless/);
  assert.match(doc, /anonymous/i);
  assert.match(doc, /never replaces|does not replace/i);
  assert.match(doc, /no James|without James|no owner/i);
});

test("worstVerdict: FAIL beats UNCERTAIN beats PASS, empty is PASS", () => {
  assert.equal(worstVerdict([]), "PASS");
  assert.equal(worstVerdict([{ verdict: "PASS" }, { verdict: "UNCERTAIN" }]), "UNCERTAIN");
  assert.equal(worstVerdict([{ verdict: "UNCERTAIN" }, { verdict: "FAIL" }]), "FAIL");
});

test("adapter: timeout fires in a bare child process (no other handles)", async () => {
  // Regression: AbortSignal.timeout's unref'd timer let CI Node exit the
  // test-file process mid-run (cancelledByParent) when fetch hung.
  const { spawnSync } = await import("node:child_process");
  const lib = new URL("../ops/scripts/lib/keyless-proof.mjs", import.meta.url).href;
  const script = `import { callKeylessModel } from ${JSON.stringify(lib)};
    const r = await callKeylessModel({ prompt: "hi", timeoutMs: 20,
      fetchImpl: (u, i) => new Promise((_, rej) => i.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))) });
    console.log("RESULT", r.error);`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /RESULT timeout/);
});
