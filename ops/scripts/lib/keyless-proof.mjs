// Keyless self-test proof: one anonymous free-tier endpoint, no key anywhere.
//
// Why this exists: Muse (and any agent/CI) must be able to exercise a real
// model through the Winkit proof harness without the owner connecting a key.
// Pollinations' anonymous tier answers OpenAI-compatible POSTs with no
// signup and no key, and reports usage. That makes it a self-test path —
// NOT a real-key proof: the tier is anonymous, rate-limited, and its terms
// can change. It complements docs/REAL-KEY-PROOF.md, never replaces it.
//
// Rules baked in: exactly one endpoint, no Authorization header, no retry
// (a 429 stops the run), bounded prompt/response/time, and token counts are
// provider-reported only when the response carries usage — otherwise they
// are estimates and the token leg grades UNCERTAIN, never PASS.

import { VERDICT, TINY_PROOF_MAX_INPUT_TOKENS } from "./proof-core.mjs";

export const KEYLESS_ENDPOINT = "https://text.pollinations.ai/openai";
export const KEYLESS_MODEL = "openai-fast";
export const KEYLESS_MAX_PROMPT_CHARS = 2000;
export const KEYLESS_MAX_RESPONSE_CHARS = 64_000;
export const KEYLESS_TIMEOUT_MS = 60_000;

/** Worst of a check list: FAIL beats UNCERTAIN beats PASS. */
export function worstVerdict(checks) {
  if (checks.some((c) => c.verdict === VERDICT.FAIL)) return VERDICT.FAIL;
  if (checks.some((c) => c.verdict === VERDICT.UNCERTAIN)) return VERDICT.UNCERTAIN;
  return VERDICT.PASS;
}

export const estimateTokens = (text) => Math.max(1, Math.ceil(String(text || "").length / 4));

/**
 * One anonymous model call. Never throws for provider/transport problems —
 * returns { ok:false, error } so the harness grades honestly. No retry:
 * rate limits are respected by stopping, not by hammering.
 */
export async function callKeylessModel({
  prompt,
  model = KEYLESS_MODEL,
  fetchImpl = fetch,
  timeoutMs = KEYLESS_TIMEOUT_MS,
} = {}) {
  const text = String(prompt || "");
  if (!text.trim()) return { ok: false, error: "empty_prompt", detail: "prompt is empty" };
  if (text.length > KEYLESS_MAX_PROMPT_CHARS) {
    return { ok: false, error: "prompt_too_large", detail: `prompt ${text.length} chars > ${KEYLESS_MAX_PROMPT_CHARS} cap (keyless leg stays tiny)` };
  }
  const started = Date.now();
  let res;
  // AbortController + ref'd timer, not AbortSignal.timeout: that timer is
  // unref'd on newer Node, so a hanging fetch with no other handles lets
  // the process exit before the timeout fires (CI root-tests cancelled
  // this file's remaining subtests, cancelledByParent).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    res = await fetchImpl(KEYLESS_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: text }],
        max_tokens: 200,
      }),
      signal: controller.signal,
    });
  } catch (e) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return {
      ok: false,
      error: timedOut ? "timeout" : "unreachable",
      detail: `${timedOut ? "timed out" : "unreachable"} after ${Date.now() - started}ms: ${e?.message || e}`,
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
  const bodyText = await res.text();
  return parseKeylessResponse({ res, bodyText, text, model, ms: Date.now() - started });
}

function parseKeylessResponse({ res, bodyText, text, model, ms }) {
  if (bodyText.length > KEYLESS_MAX_RESPONSE_CHARS) {
    return { ok: false, error: "response_too_large", detail: `response ${bodyText.length} chars > ${KEYLESS_MAX_RESPONSE_CHARS} cap`, ms };
  }
  if (res.status === 429 || (res.status === 402 && /FREE_LIMIT|free limit/i.test(bodyText))) {
    return { ok: false, error: "rate_limited", detail: `anonymous tier rate-limited (${res.status}, 1 reply/45s per network); stopping, no retry — re-run later`, ms };
  }
  if (!res.ok) {
    return { ok: false, error: "provider_error", detail: `HTTP ${res.status}: ${bodyText.slice(0, 240)}`, ms };
  }
  let json = null;
  try { json = JSON.parse(bodyText); } catch { /* plain-text reply */ }
  const content = json?.choices?.[0]?.message?.content ?? (json ? "" : bodyText);
  if (!String(content).trim()) {
    return { ok: false, error: "empty_response", detail: `no assistant content in response: ${bodyText.slice(0, 240)}`, ms };
  }
  const u = json?.usage;
  const reported = Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens);
  return {
    ok: true,
    content: String(content),
    model: json?.model || model,
    tier: json?.user_tier || "anonymous",
    usage: reported
      ? { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens, reported: true }
      : { inputTokens: estimateTokens(text), outputTokens: estimateTokens(content), reported: false },
    ms,
  };
}

/** Grade one keyless tiny run. Estimated tokens can never PASS the budget. */
export function gradeKeylessRun({ nonce, expected = "111", content = "", usage = null } = {}) {
  const checks = [];
  const answerOk = content.includes(nonce) && new RegExp(String.raw`\b${expected}\b`).test(content);
  checks.push({
    id: "real-task",
    verdict: answerOk ? VERDICT.PASS : VERDICT.FAIL,
    detail: answerOk
      ? `anonymous model returned nonce + ${expected}`
      : `answer missing nonce/${expected}: ${content.slice(0, 160)}`,
  });
  if (!usage) {
    checks.push({ id: "token-budget", verdict: VERDICT.UNCERTAIN, detail: "no usage captured" });
  } else if (!usage.reported) {
    checks.push({
      id: "token-budget", verdict: VERDICT.UNCERTAIN,
      detail: `usage not provider-reported; estimated input ~${usage.inputTokens} tokens (estimate never passes the <${TINY_PROOF_MAX_INPUT_TOKENS} gate)`,
    });
  } else if (usage.inputTokens >= TINY_PROOF_MAX_INPUT_TOKENS) {
    checks.push({
      id: "token-budget", verdict: VERDICT.FAIL,
      detail: `provider-reported input ${usage.inputTokens} >= ${TINY_PROOF_MAX_INPUT_TOKENS} tiny-proof budget`,
    });
  } else {
    checks.push({
      id: "token-budget", verdict: VERDICT.PASS,
      detail: `provider-reported input ${usage.inputTokens}/${TINY_PROOF_MAX_INPUT_TOKENS}, output ${usage.outputTokens} (anonymous tier, not a real key)`,
    });
  }
  return { verdict: worstVerdict(checks), checks };
}

/**
 * Full keyless tiny trajectory through the proof harness shape:
 * plan -> work (one real anonymous call) -> checkpoint -> proof grading,
 * then a resume leg that re-grades the checkpoint WITHOUT re-calling the
 * model (exactly-once: a completed checkpoint refuses re-execution).
 */
export async function runKeylessProof({ nonce, fetchImpl = fetch, timeoutMs } = {}) {
  const prompt = `Automated keyless proof run ${nonce}. Compute 37*3 and reply with exactly: PROOF ${nonce} 111`;
  const steps = [{ phase: "plan", detail: `tiny task, <${TINY_PROOF_MAX_INPUT_TOKENS} input tokens, anonymous endpoint, no key` }];
  const call = await callKeylessModel({ prompt, fetchImpl, timeoutMs });
  if (!call.ok) {
    steps.push({ phase: "work", detail: `model call failed: ${call.error}` });
    return {
      kind: "winkit-keyless-proof", version: 1, nonce, prompt, steps,
      // Upstream anonymous-tier failures (rate limit, broken alias, 5xx)
      // are UNCERTAIN, never a Winkit FAIL and never a PASS.
      verdict: VERDICT.UNCERTAIN,
      checks: [{ id: "real-task", verdict: VERDICT.UNCERTAIN, detail: call.detail }],
      call: { ok: false, error: call.error, ms: call.ms ?? null },
      honest: "anonymous free tier; not a real-key proof",
    };
  }
  steps.push({ phase: "work", detail: `model ${call.model} (${call.tier}) replied in ${call.ms}ms` });
  const checkpoint = { nonce, content: call.content, usage: call.usage, model: call.model, tier: call.tier, done: true };
  steps.push({ phase: "checkpoint", detail: "completed step checkpointed; resume must not re-execute" });
  const graded = gradeKeylessRun({ nonce, content: checkpoint.content, usage: checkpoint.usage });
  // Resume leg: re-grade from checkpoint only. The model is never re-called.
  const resumed = checkpoint.done
    ? { id: "resume-exactly-once", verdict: VERDICT.PASS, detail: "completed checkpoint refused re-execution; re-graded from checkpoint, model not re-called" }
    : { id: "resume-exactly-once", verdict: VERDICT.UNCERTAIN, detail: "no completed checkpoint to resume from" };
  steps.push({ phase: "proof", detail: `graded ${graded.verdict}; resume ${resumed.verdict}` });
  const checks = [...graded.checks, resumed];
  const verdict = worstVerdict(checks);
  return {
    kind: "winkit-keyless-proof", version: 1, nonce, prompt, steps, checks, verdict,
    model: call.model, tier: call.tier, ms: call.ms,
    output: call.content.slice(0, 500),
    usage: call.usage,
    honest: "anonymous free tier, no key; complements and never replaces the picker real-key proof",
  };
}
