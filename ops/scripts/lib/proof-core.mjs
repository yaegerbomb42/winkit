// Live-proof harness core: pure, clock-injectable rules for verdicts,
// deadline enforcement, fault isolation, crash-recovery reconciliation and
// provider quota/header reconciliation.
//
// Why pure: tests/e2e exercises the real decision rules with fixtures, no
// daemon, network or waiting. The live CLI (ops/scripts/proof.mjs) only does
// I/O around these functions.
//
// Honesty rule (the whole point of the harness):
//   PASS      positive evidence for every required check
//   FAIL      the system was exercised and behaved incorrectly
//   UNCERTAIN evidence is missing, contradictory or inconclusive
//   SKIP      the check does not apply here (never counted as a pass)
// A check that did not run is never silently a pass, and a missing signal is
// never treated as zero or as success.

export const VERDICT = Object.freeze({
  PASS: "PASS",
  FAIL: "FAIL",
  UNCERTAIN: "UNCERTAIN",
  SKIP: "SKIP",
});

const VERDICT_VALUES = new Set(Object.values(VERDICT));

/** Ten-minute proof deadline: the harness must finish or say it did not. */
export const PROOF_DEADLINE_MS = 10 * 60_000;

/** A run with no journal heartbeat for this long is stale, not "still busy". */
export const DEFAULT_STALE_RUN_MS = 30 * 60_000;

/**
 * Terminal run/queue states seen across the daemon's journal and scheduler.
 * "uncertain"/"unknown-outcome"/"interrupted" are terminal too, but they mean
 * "we do not know", so they must not be reported as success by callers.
 */
export const TERMINAL_RUN_STATUSES = Object.freeze([
  "done", "completed", "error", "failed", "stopped", "cancelled",
  "uncertain", "unknown-outcome", "interrupted",
]);

const TERMINAL = new Set(TERMINAL_RUN_STATUSES);

export const isTerminalRunStatus = (status) =>
  TERMINAL.has(String(status ?? "").toLowerCase());

/** Run statuses that are terminal but not evidence of success. */
export const isAmbiguousRunStatus = (status) =>
  ["uncertain", "unknown-outcome", "interrupted", "stopped", "cancelled"]
    .includes(String(status ?? "").toLowerCase());

const isVerdict = (v) => VERDICT_VALUES.has(v);

/**
 * Roll per-check verdicts up honestly.
 * - any FAIL            -> FAIL (a real failure is never hidden by passes)
 * - any UNCERTAIN       -> UNCERTAIN (partial evidence cannot claim success)
 * - at least one PASS   -> PASS (SKIPs do not block, but do not count)
 * - nothing measured    -> UNCERTAIN (empty proof proves nothing)
 */
export function aggregateVerdicts(verdicts = []) {
  const measured = (Array.isArray(verdicts) ? verdicts : [])
    .filter((v) => v === VERDICT.PASS || v === VERDICT.FAIL || v === VERDICT.UNCERTAIN);
  if (measured.includes(VERDICT.FAIL)) return VERDICT.FAIL;
  if (measured.includes(VERDICT.UNCERTAIN)) return VERDICT.UNCERTAIN;
  if (measured.length === 0) return VERDICT.UNCERTAIN;
  return VERDICT.PASS;
}

/** Wall-clock budget shared by every check in one proof run. */
export function createDeadline({ deadlineMs = PROOF_DEADLINE_MS, now = Date.now } = {}) {
  const finite = Number(deadlineMs);
  const budgetMs = Number.isFinite(finite) && finite >= 0 ? finite : PROOF_DEADLINE_MS;
  const startedAt = now();
  const deadlineAt = startedAt + budgetMs;
  return {
    startedAt,
    deadlineAt,
    budgetMs,
    elapsed: () => Math.max(0, now() - startedAt),
    remaining: () => Math.max(0, deadlineAt - now()),
    expired: () => now() >= deadlineAt,
  };
}

/**
 * Run checks in order with fault isolation and a hard deadline.
 *
 * check = { id, required?: boolean, run(ctx) -> verdict | { verdict, detail, evidence } }
 * - a throwing check becomes FAIL for that check only; later checks still run
 * - once the deadline expires, every not-yet-run check is UNCERTAIN
 *   ("deadline-exceeded"), never PASS
 * - ctx = { deadline, now, results } lets a check short-circuit when its
 *   prerequisite failed (return SKIP instead of pretending to test)
 */
export async function runChecksIsolated(checks = [], { deadline = null, now = Date.now, onEvent = () => {} } = {}) {
  const list = Array.isArray(checks) ? checks : [];
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const check = list[i] || {};
    const id = String(check.id || `check-${i + 1}`);
    if (deadline && deadline.expired()) {
      const skipped = {
        id, verdict: VERDICT.UNCERTAIN, ran: false, ms: 0,
        required: check.required !== false,
        reason: "deadline-exceeded",
        detail: `not run: ${Math.round(deadline.budgetMs / 1000)}s proof deadline exhausted`,
      };
      results.push(skipped);
      onEvent({ event: "check", ...skipped });
      continue;
    }
    const startedAt = now();
    let raw;
    try {
      raw = typeof check.run === "function" ? await check.run({ deadline, now, results }) : undefined;
    } catch (e) {
      raw = { verdict: VERDICT.FAIL, detail: `check threw: ${String(e?.message || e)}` };
    }
    const ms = Math.max(0, now() - startedAt);
    const norm = typeof raw === "string" ? { verdict: raw } : (raw && typeof raw === "object" ? raw : {});
    const result = {
      id,
      verdict: isVerdict(norm.verdict) ? norm.verdict : VERDICT.UNCERTAIN,
      ran: true,
      ms,
      required: check.required !== false,
      detail: norm.detail != null ? String(norm.detail) : "",
    };
    if (norm.reason) result.reason = String(norm.reason);
    if (norm.evidence !== undefined) result.evidence = norm.evidence;
    results.push(result);
    onEvent({ event: "check", ...result });
  }
  return { verdict: aggregateVerdicts(results.map((r) => r.verdict)), checks: results };
}

/** Human-readable check table; verdict first, one line per check. */
export function formatCheckTable(result = {}) {
  const lines = [`proof verdict: ${result.verdict || VERDICT.UNCERTAIN}`];
  for (const c of Array.isArray(result.checks) ? result.checks : []) {
    const timing = c.ran ? `${c.ms}ms` : "-";
    lines.push(`  ${String(c.verdict).padEnd(9)} ${String(c.id).padEnd(22)} ${timing.padEnd(7)} ${c.detail || ""}`.trimEnd());
  }
  return lines.join("\n");
}

/* ───────────────────────── replay evidence + token budget ───────────────────────── */

// Step kinds that carry model output. The prompt echo ("user"), session
// banner ("system"), tool inputs/results and thinking are not evidence the
// model answered: the proof nonce and expected answer are both in the
// prompt, so matching them anywhere in the payload passes a run that never
// replied (or whose only "111" is a timestamp/seq/token count).
const OUTPUT_STEP_KINDS = new Set(["assistant", "result"]);

/**
 * Grade a replay payload as proof evidence.
 * - integrity missing or not explicitly ok -> UNCERTAIN (never assumed ok)
 * - no steps -> UNCERTAIN; nonce absent from every step -> FAIL (wrong run)
 * - nonce/expected only outside model-output steps -> FAIL (prompt echo)
 * `expected` is the answer fragment required in the same output step as the
 * nonce (default proof task: "111"); pass null for a custom task with no
 * fixed answer, where the nonce in model output is the evidence.
 */
export function evaluateReplayEvidence(payload, { nonce, expected = "111" } = {}) {
  const p = payload && typeof payload === "object" ? payload : {};
  const integrity = p.integrity;
  if (!integrity || integrity.ok !== true) {
    const why = !integrity
      ? "replay carries no integrity verdict; unverified is not ok"
      : `replay integrity unverified (gaps=${(integrity.gaps || []).length}, corrupt=${integrity.corrupt ?? 0}, truncatedTail=${!!integrity.truncatedTail}, invalidAt=${integrity.invalidAt ?? "?"})`;
    return { verdict: VERDICT.UNCERTAIN, detail: why, evidence: { integrity: integrity ?? null } };
  }
  const steps = Array.isArray(p.steps) ? p.steps : [];
  if (!steps.length) return { verdict: VERDICT.UNCERTAIN, detail: "replay has no steps; nothing to verify" };
  const text = (s) => `${s?.title || ""}\n${s?.detail || ""}`;
  if (nonce && !steps.some((s) => text(s).includes(nonce))) {
    return { verdict: VERDICT.FAIL, detail: `replay does not contain the proof token ${nonce}; evidence does not match this run` };
  }
  const output = steps.filter((s) => OUTPUT_STEP_KINDS.has(String(s?.kind || "")));
  const answered = output.some((s) => {
    const t = text(s);
    return (!nonce || t.includes(nonce)) && (expected == null || t.includes(String(expected)));
  });
  if (!answered) {
    return {
      verdict: VERDICT.FAIL,
      detail: `no assistant/result step contains ${nonce ? `the proof token ${nonce}` : "model output"}${expected != null ? ` and expected answer ${JSON.stringify(String(expected))}` : ""}; prompt echo is not an answer`,
      evidence: { steps: steps.length, outputSteps: output.length },
    };
  }
  return {
    verdict: VERDICT.PASS,
    detail: `replay verified: ${steps.length} steps, integrity ok, answer in model output`,
    evidence: { steps: steps.length, outputSteps: output.length, integrity },
  };
}

const tokenCount = (v) => {
  if (v == null || v === "") return null; // Number(null) is 0, not a budget
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

/**
 * Grade provider-reported token usage from a replay summary. Input is the
 * total the provider billed as input (cache included, matching journal
 * accounting). Missing split is UNCERTAIN when required/budgeted — a total
 * alone cannot prove an input budget — and SKIP (measured, ungraded) when
 * neither is asked for. Over budget is FAIL with the real numbers.
 */
export function evaluateTokenBudget(summary, { maxInputTokens = null, requireTokens = false } = {}) {
  const s = summary && typeof summary === "object" ? summary : {};
  const tokens = {
    inputTokens: tokenCount(s.inputTokens),
    outputTokens: tokenCount(s.outputTokens),
    cacheTokens: tokenCount(s.cacheTokens),
    tokensUsed: tokenCount(s.tokensUsed),
  };
  const budget = tokenCount(maxInputTokens);
  const graded = requireTokens || budget != null;
  if (tokens.inputTokens == null) {
    return graded
      ? { verdict: VERDICT.UNCERTAIN, detail: "no provider-reported input-token split in replay summary; input budget unmeasurable (legacy accounting or provider reported no usage)", evidence: { tokens, maxInputTokens: budget } }
      : { verdict: VERDICT.SKIP, detail: "no provider-reported input-token split recorded (pass --require-tokens or --max-input-tokens to grade it)", evidence: { tokens } };
  }
  const measured = `provider-reported input ${tokens.inputTokens} tok (output ${tokens.outputTokens ?? "?"}, cache ${tokens.cacheTokens ?? "?"}, total ${tokens.tokensUsed ?? "?"})`;
  if (budget != null && tokens.inputTokens > budget) {
    return { verdict: VERDICT.FAIL, detail: `${measured} exceeds input budget ${budget}`, evidence: { tokens, maxInputTokens: budget } };
  }
  if (!graded) return { verdict: VERDICT.SKIP, detail: `${measured}; no budget requested`, evidence: { tokens } };
  return { verdict: VERDICT.PASS, detail: budget != null ? `${measured} within input budget ${budget}` : measured, evidence: { tokens, maxInputTokens: budget } };
}


/** The tiny-proof target: a real task answered within 1k provider input tokens. */
export const TINY_PROOF_MAX_INPUT_TOKENS = 1000;

/**
 * Resolve token-budget grading from CLI intent. `--tiny-proof` is the named
 * <1k gate: it requires the provider split and caps input at 1000. An
 * explicit tighter `--max-input-tokens` wins; a looser one cannot widen the
 * preset (otherwise the preset name would lie about what was graded).
 */
export function resolveTokenBudgetGrading({ tinyProof = false, maxInputTokens = null, requireTokens = false } = {}) {
  const explicit = tokenCount(maxInputTokens);
  if (tinyProof) {
    return {
      maxInputTokens: explicit == null ? TINY_PROOF_MAX_INPUT_TOKENS : Math.min(explicit, TINY_PROOF_MAX_INPUT_TOKENS),
      requireTokens: true,
      preset: "tiny-proof",
    };
  }
  return { maxInputTokens: explicit, requireTokens: !!requireTokens, preset: null };
}

/* ───────────────────────── resume exactly-once + famous job ───────────────────────── */

const replayCounts = (payload, nonce) => {
  const steps = Array.isArray(payload?.steps) ? payload.steps : null;
  if (!steps) return null;
  const answers = steps.filter((st) =>
    OUTPUT_STEP_KINDS.has(String(st?.kind || ""))
    && (!nonce || `${st?.title || ""}\n${st?.detail || ""}`.includes(nonce))).length;
  return { steps: steps.length, answers, integrityOk: payload?.integrity?.ok === true };
};

/**
 * Grade the terminal-resume leg: a completed proof run must refuse resume
 * (409) and its journal must not grow or re-execute the answer. This proves
 * exactly-once at the terminal boundary only — it does not exercise paused
 * resume, and the detail says so. Route absent (404/405) or missing replay
 * evidence is UNCERTAIN, never PASS; a 200 is a resurrection (FAIL) even if
 * the replay happens to look unchanged.
 */
export function evaluateResumeExactlyOnce({ resumeStatus, resumeBody = null, before = null, after = null, nonce = null } = {}) {
  const status = Number(resumeStatus);
  if (status === 404 || status === 405) {
    return { verdict: VERDICT.UNCERTAIN, detail: `resume route absent on this daemon (HTTP ${status}); exactly-once unproven` };
  }
  if (status === 200 || status === 201) {
    const newRunId = resumeBody?.runId ? String(resumeBody.runId) : null;
    return {
      verdict: VERDICT.FAIL,
      detail: `completed run resumed${newRunId ? ` as ${newRunId}` : ""}; terminal runs must never resurrect`,
      evidence: { resumeStatus: status, newRunId },
    };
  }
  if (status === 401 || status === 403) {
    return { verdict: VERDICT.UNCERTAIN, detail: `resume refused for auth scope (HTTP ${status}), not terminal state; exactly-once unproven` };
  }
  if (status !== 409) {
    return { verdict: VERDICT.FAIL, detail: `resume of a completed run returned HTTP ${Number.isFinite(status) ? status : "?"}; expected 409 refusal` };
  }
  const b = replayCounts(before, nonce);
  const a = replayCounts(after, nonce);
  if (!b || !a) {
    return { verdict: VERDICT.UNCERTAIN, detail: "resume refused (409) but replay evidence missing on one side; re-execution unproven" };
  }
  if (!a.integrityOk) {
    return { verdict: VERDICT.UNCERTAIN, detail: "resume refused (409) but post-resume replay integrity is not ok; journal state unverified", evidence: { before: b, after: a } };
  }
  if (a.steps !== b.steps || a.answers !== b.answers) {
    return {
      verdict: VERDICT.FAIL,
      detail: `journal changed across refused resume: steps ${b.steps}->${a.steps}, answer steps ${b.answers}->${a.answers}; re-execution or mutation`,
      evidence: { before: b, after: a },
    };
  }
  return {
    verdict: VERDICT.PASS,
    detail: `terminal resume refused (409), journal unchanged (${a.steps} steps, ${a.answers} answer step(s)); paused-resume not exercised by this leg`,
    evidence: { before: b, after: a },
  };
}

/** Famous-job evidence older than this is stale, not proof of current behavior. */
export const FAMOUS_JOB_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * Grade famous-job evidence (GitHub link -> running explained app -> change
 * it): the harness grades a recorded evidence object, it does not fabricate
 * one. Missing/stale fields are UNCERTAIN; present-but-wrong values FAIL.
 * The famous job's bar is a 1-line diff, a served 200, and a changed heading.
 */
export function evaluateFamousJobEvidence(evidence, { now = Date.now(), maxAgeMs = FAMOUS_JOB_MAX_AGE_MS } = {}) {
  const e = evidence && typeof evidence === "object" && !Array.isArray(evidence) ? evidence : null;
  if (!e) return { verdict: VERDICT.UNCERTAIN, detail: "no famous-job evidence object; the GitHub-link job is unproven" };
  const missing = ["repoUrl", "servedStatus", "headingBefore", "headingAfter", "diffLines", "generatedAt"]
    .filter((k) => e[k] == null || e[k] === "");
  if (missing.length) {
    return { verdict: VERDICT.UNCERTAIN, detail: `famous-job evidence missing ${missing.join(", ")}; incomplete evidence proves nothing` };
  }
  const generatedAt = Date.parse(e.generatedAt);
  if (!Number.isFinite(generatedAt)) {
    return { verdict: VERDICT.UNCERTAIN, detail: "famous-job evidence generatedAt is unparseable; freshness unproven" };
  }
  if (generatedAt > now + 5 * 60_000) {
    return { verdict: VERDICT.UNCERTAIN, detail: "famous-job evidence is dated in the future; freshness unproven" };
  }
  if (now - generatedAt > maxAgeMs) {
    return { verdict: VERDICT.UNCERTAIN, detail: `famous-job evidence is stale (${Math.round((now - generatedAt) / 86_400_000)}d old); re-run the job` };
  }
  let repo = null;
  try { repo = new URL(String(e.repoUrl)); } catch { /* graded below */ }
  if (!repo || repo.protocol !== "https:" || repo.hostname !== "github.com") {
    return { verdict: VERDICT.FAIL, detail: `famous-job repoUrl is not an https GitHub link: ${String(e.repoUrl).slice(0, 120)}` };
  }
  if (Number(e.servedStatus) !== 200) {
    return { verdict: VERDICT.FAIL, detail: `famous-job app served HTTP ${e.servedStatus}, not 200` };
  }
  if (String(e.headingBefore) === String(e.headingAfter)) {
    return { verdict: VERDICT.FAIL, detail: "famous-job heading unchanged; the change-it leg did not land" };
  }
  if (!Number.isInteger(e.diffLines) || e.diffLines !== 1) {
    return { verdict: VERDICT.FAIL, detail: `famous-job diff is ${e.diffLines} line(s); the bar is exactly 1` };
  }
  return {
    verdict: VERDICT.PASS,
    detail: `famous job evidenced: ${repo.pathname} served 200, heading changed, 1-line diff, ${Math.round((now - generatedAt) / 3_600_000)}h old`,
    evidence: { repoUrl: String(e.repoUrl), servedStatus: 200, diffLines: 1, generatedAt: e.generatedAt },
  };
}

/* ───────────────────────── quota / header reconciliation ───────────────────────── */

const DIMENSION_SUFFIX = Object.freeze({
  requests: "requests",
  tokens: "tokens",
  inputTokens: "input-tokens",
  outputTokens: "output-tokens",
});

// Most specific family first. A dimension is read from the first family that
// exposes any of its limit/remaining/reset headers. The two big providers use
// different word order: Anthropic `anthropic-ratelimit-requests-limit` vs
// OpenAI-style `x-ratelimit-limit-requests`.
const QUOTA_FAMILIES = Object.freeze([
  {
    id: "anthropic",
    names: (suffix) => {
      const base = `anthropic-ratelimit-${suffix}`;
      return { limit: `${base}-limit`, remaining: `${base}-remaining`, reset: `${base}-reset` };
    },
  },
  {
    id: "x-ratelimit",
    names: (suffix) => ({
      limit: `x-ratelimit-limit-${suffix}`,
      remaining: `x-ratelimit-remaining-${suffix}`,
      reset: `x-ratelimit-reset-${suffix}`,
    }),
  },
  {
    id: "ratelimit",
    names: (suffix) => suffix === "requests"
      ? { limit: "ratelimit-limit", remaining: "ratelimit-remaining", reset: "ratelimit-reset" }
      : null,
  },
]);

function headerEntries(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) return headers.filter((e) => Array.isArray(e) && e.length >= 2);
  if (typeof headers.entries === "function") {
    try { return [...headers.entries()]; } catch { return []; }
  }
  if (typeof headers === "object") return Object.entries(headers);
  return [];
}

function headerMap(headers) {
  const map = new Map();
  for (const [k, v] of headerEntries(headers)) {
    if (k == null || v == null) continue;
    const key = String(k).toLowerCase();
    const value = Array.isArray(v) ? v.join(", ") : String(v);
    map.set(key, value);
  }
  return map;
}

const toNumber = (value) => {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[,_\s]/g, "").replace(/^["']|["']$/g, ""));
  return Number.isFinite(n) ? n : null;
};

/** "1s", "6m0s", "100ms", "1.5h" -> milliseconds. Bare numbers are seconds. */
export function parseDurationMs(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const unitMs = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/g;
  let total = 0;
  let matched = false;
  let m;
  while ((m = re.exec(s))) {
    matched = true;
    total += Number(m[1]) * unitMs[m[2]];
  }
  return matched ? Math.round(total) : null;
}

/**
 * Reset header -> absolute epoch ms. Accepts epoch ms, epoch seconds, an ISO
 * timestamp, or a relative duration ("30s", "6m0s"). Bare small numbers are
 * relative seconds (the retry-after convention), never epoch.
 */
export function parseResetAtMs(value, { now = Date.now } = {}) {
  const s = String(value ?? "").trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n >= 1e12) return Math.round(n);        // epoch ms
    if (n >= 1e9) return Math.round(n * 1000);  // epoch seconds
    return now + Math.round(n * 1000);          // relative seconds
  }
  const duration = parseDurationMs(s);
  if (duration != null && /[a-z]/i.test(s)) return now + duration;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Normalize provider rate-limit headers from Anthropic, OpenAI-style
 * x-ratelimit-* or generic ratelimit-* families.
 * Returns { windows, retryAfterMs, recognized, raw }.
 */
export function parseQuotaHeaders(headers, { now = Date.now } = {}) {
  const map = headerMap(headers);
  const windows = {};
  let recognized = 0;

  for (const [dimension, suffix] of Object.entries(DIMENSION_SUFFIX)) {
    for (const family of QUOTA_FAMILIES) {
      const names = family.names(suffix);
      if (!names) continue;
      const limit = map.get(names.limit);
      const remaining = map.get(names.remaining);
      const reset = map.get(names.reset);
      if (limit == null && remaining == null && reset == null) continue;
      windows[dimension] = {
        limit: toNumber(limit),
        remaining: toNumber(remaining),
        resetAtMs: parseResetAtMs(reset, { now }),
        source: family.id,
        raw: { limit: limit ?? null, remaining: remaining ?? null, reset: reset ?? null },
      };
      recognized++;
      break;
    }
  }

  const retryAfterMs = parseDurationMs(map.get("retry-after"));
  const raw = {};
  for (const [k, v] of map) {
    if (/^(?:anthropic-ratelimit|x-ratelimit|ratelimit)-|^retry-after$/.test(k)) raw[k] = v;
  }
  return { windows, retryAfterMs, recognized, raw };
}

function normalizeLedgerDimension(value) {
  if (value == null) return null;
  if (typeof value === "number") return { used: value };
  if (typeof value !== "object") return null;
  const limit = toNumber(value.limit ?? value.capacity ?? value.total ?? value.quota);
  const used = toNumber(value.used ?? value.consumed ?? value.spent ?? value.tokens);
  const remaining = toNumber(value.remaining ?? value.rem);
  const resetAtMs = toNumber(value.resetAtMs ?? value.resetAt ?? value.reset);
  return { limit, used, remaining, resetAtMs };
}

/** Ledger may be keyed by dimension, or a flat {limit, used} for requests. */
function ledgerFor(ledger, dimension) {
  if (!ledger || typeof ledger !== "object") return null;
  if (ledger[dimension] != null) return normalizeLedgerDimension(ledger[dimension]);
  if (dimension === "requests" && (ledger.limit != null || ledger.used != null || ledger.remaining != null)) {
    return normalizeLedgerDimension(ledger);
  }
  return null;
}

/**
 * Reconcile provider-reported remaining quota against the local ledger.
 *
 * ledger = { requests: {limit, used} | remaining, tokens: {...}, ... }
 * (a flat {limit, used} is treated as the requests dimension)
 *
 * Per dimension:
 *   match            local remaining agrees with the header within tolerance
 *   drift            both windows are comparable and disagree -> FAIL
 *   window-mismatch  reset times differ (different window) -> UNCERTAIN
 *   unknown          header or ledger lacks the numbers needed -> UNCERTAIN
 *
 * Overall verdict is the honest aggregate: any drift FAIL, any unknown
 * UNCERTAIN, otherwise PASS.
 */
export function reconcileQuota({
  headers,
  ledger = null,
  now = Date.now,
  tolerance = { abs: 1, rel: 0.02 },
  windowSkewMs = 60_000,
} = {}) {
  const parsed = headers && headers.windows
    ? headers
    : parseQuotaHeaders(headers, { now });
  const absTol = Number.isFinite(tolerance?.abs) ? Math.max(0, tolerance.abs) : 1;
  const relTol = Number.isFinite(tolerance?.rel) ? Math.max(0, tolerance.rel) : 0.02;
  const entries = [];

  for (const [dimension, header] of Object.entries(parsed.windows || {})) {
    const local = ledgerFor(ledger, dimension);
    const headerRemaining = toNumber(header.remaining);
    const limit = toNumber(header.limit) ?? local?.limit ?? null;
    const base = {
      dimension,
      source: header.source,
      headerRemaining,
      headerLimit: toNumber(header.limit),
      headerResetAtMs: header.resetAtMs ?? null,
      localRemaining: null,
      localLimit: local?.limit ?? null,
      localResetAtMs: local?.resetAtMs ?? null,
      drift: null,
      tolerance: null,
    };
    if (headerRemaining == null) {
      entries.push({ ...base, status: "unknown", reason: "header has no remaining value" });
      continue;
    }
    if (limit == null) {
      entries.push({ ...base, status: "unknown", reason: "no limit in header or ledger" });
      continue;
    }
    const localRemaining = local?.remaining != null
      ? local.remaining
      : local?.used != null
        ? Math.max(0, limit - local.used)
        : null;
    if (localRemaining == null) {
      entries.push({ ...base, localRemaining: null, status: "unknown", reason: "ledger has neither remaining nor used" });
      continue;
    }
    if (header.resetAtMs != null && local?.resetAtMs != null &&
        Math.abs(header.resetAtMs - local.resetAtMs) > windowSkewMs) {
      entries.push({
        ...base, localRemaining, status: "window-mismatch",
        reason: "header and ledger reset times differ; windows are not comparable",
      });
      continue;
    }
    const tol = Math.max(absTol, relTol * Math.max(1, limit));
    const drift = headerRemaining - localRemaining;
    entries.push({
      ...base,
      localRemaining,
      drift,
      tolerance: tol,
      status: Math.abs(drift) <= tol ? "match" : "drift",
      reason: Math.abs(drift) <= tol
        ? `within tolerance (${Math.round(tol)})`
        : `local ledger is off by ${drift} (tolerance ${Math.round(tol)})`,
    });
  }

  const statusVerdict = (s) => s === "drift" ? VERDICT.FAIL : s === "match" ? VERDICT.PASS : VERDICT.UNCERTAIN;
  const verdict = aggregateVerdicts(entries.map((e) => statusVerdict(e.status)));
  const summary = {
    dimensions: entries.length,
    matched: entries.filter((e) => e.status === "match").length,
    drifted: entries.filter((e) => e.status === "drift").length,
    unknown: entries.filter((e) => e.status === "unknown" || e.status === "window-mismatch").length,
    retryAfterMs: parsed.retryAfterMs ?? null,
  };
  return { verdict, entries, summary, parsed };
}

/* ───────────────────────── crash recovery reconciliation ───────────────────────── */

const asFinite = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

function journalIntegrityProblem(journal) {
  const integrity = journal?.integrity;
  if (!integrity || integrity.ok !== false) return null;
  const parts = [];
  if (Array.isArray(integrity.gaps) && integrity.gaps.length) parts.push(`gaps=${integrity.gaps.length}`);
  if (integrity.corrupt) parts.push(`corrupt=${integrity.corrupt}`);
  if (integrity.truncatedTail) parts.push("truncated-tail");
  if (integrity.invalidAt != null) parts.push(`invalidAt=${integrity.invalidAt}`);
  return parts.length ? parts.join(", ") : "hash chain unverified";
}

function reconcileRecoveryItem(item, { clock, staleMs }) {
  const journal = item.journal && typeof item.journal === "object" ? item.journal : null;
  const queueStatus = item.queueStatus != null ? String(item.queueStatus).toLowerCase() : null;
  const journalStatus = journal?.status != null ? String(journal.status).toLowerCase() : null;
  const base = {
    id: String(item.id ?? item.runId ?? "(unnamed)"),
    runId: item.runId ?? journal?.runId ?? null,
    queueStatus,
    journalStatus,
  };

  const integrityProblem = journalIntegrityProblem(journal);
  if (integrityProblem) {
    return {
      ...base, action: "review", confidence: "uncertain", verdict: VERDICT.UNCERTAIN,
      reason: `run journal cannot be trusted (${integrityProblem})`,
    };
  }
  if (journalStatus && TERMINAL.has(journalStatus)) {
    return {
      ...base,
      action: queueStatus && TERMINAL.has(queueStatus) ? "keep" : "follow-journal",
      confidence: "confirmed",
      verdict: VERDICT.PASS,
      reason: `run journal is terminal (${journalStatus})`,
    };
  }
  if (queueStatus && TERMINAL.has(queueStatus)) {
    if (!journal) {
      return {
        ...base, action: "keep", confidence: "confirmed", verdict: VERDICT.PASS,
        reason: `queue item is terminal (${queueStatus}); no journal to compare`,
      };
    }
    return {
      ...base, action: "review", confidence: "uncertain", verdict: VERDICT.UNCERTAIN,
      reason: `contradiction: queue is terminal (${queueStatus}) but journal is ${journalStatus || "unknown"}`,
    };
  }
  if (journalStatus === "running" || journalStatus === "paused") {
    const heartbeat = asFinite(journal.heartbeatAt ?? journal.updatedAt ?? journal.lastFrameAt);
    if (heartbeat != null && clock - heartbeat > staleMs) {
      return {
        ...base, action: "review", confidence: "uncertain", verdict: VERDICT.UNCERTAIN,
        reason: `run looks stale: no heartbeat for ${Math.round((clock - heartbeat) / 60_000)}m (threshold ${Math.round(staleMs / 60_000)}m)`,
      };
    }
    // Still active: never requeue underneath a live run. A missing heartbeat
    // is unknown, not stale, and certainly not permission to start a twin.
    return {
      ...base, action: "keep", confidence: "confirmed", verdict: VERDICT.PASS,
      reason: `run is still ${journalStatus}; leave it alone`,
    };
  }
  const attempts = asFinite(item.attempts) ?? 0;
  if (item.phase === "claimed" && !item.runId) {
    if (attempts >= 3) {
      return {
        ...base, action: "fail-attempts", confidence: "confirmed", verdict: VERDICT.PASS,
        reason: "interrupted before reservation at the attempt cap",
      };
    }
    return {
      ...base, action: "requeue", confidence: "confirmed", verdict: VERDICT.PASS,
      reason: "interrupted before reservation; safe to requeue",
    };
  }
  if (item.keyed === true) {
    return {
      ...base, action: "pause-review", confidence: "uncertain", verdict: VERDICT.UNCERTAIN,
      reason: "reserved delivery needs reconciliation before any retry",
    };
  }
  if (attempts >= 3) {
    return {
      ...base, action: "fail-attempts", confidence: "confirmed", verdict: VERDICT.PASS,
      reason: "interrupted at the attempt cap",
    };
  }
  // Legacy items persisted before repeatSafe existed are treated as
  // repeat-safe, matching the scheduler's own reconciliation rule.
  if (item.repeatSafe === true || item.repeatSafe === undefined) {
    return {
      ...base, action: "requeue", confidence: "confirmed", verdict: VERDICT.PASS,
      reason: "interrupted; repeat-safe, so requeue cannot duplicate effects",
    };
  }
  return {
    ...base, action: "pause-review", confidence: "uncertain", verdict: VERDICT.UNCERTAIN,
    reason: "interrupted; effects may have landed (not repeat-safe) — review before resuming",
  };
}

/**
 * Reconcile daemon-restart debris against run journals.
 *
 * input = {
 *   now?, staleMs?,
 *   items: [{
 *     id, runId?, queueStatus?, attempts?, repeatSafe?, keyed?, phase?,
 *     journal?: { status?, heartbeatAt?, integrity?: { ok, gaps, corrupt, truncatedTail, invalidAt } }
 *   }]
 * }
 *
 * Returns { verdict, entries, summary }. Verdict is about the reconciliation
 * itself: FAIL only for malformed/duplicate input; UNCERTAIN when any item
 * still needs a human (never auto-retried blindly); PASS when every item got
 * a trustworthy resolution. Per-item `outcome` keeps the run's own terminal
 * state separate from reconciliation success.
 */
export function reconcileRecovery(input = {}, { now = Date.now, staleMs = DEFAULT_STALE_RUN_MS } = {}) {
  const clock = Number.isFinite(Number(input?.now)) ? Number(input.now) : now();
  const stale = Number.isFinite(Number(input?.staleMs)) ? Math.max(0, Number(input.staleMs)) : staleMs;
  const items = Array.isArray(input?.items) ? input.items : [];
  const problems = [];
  const seen = new Set();
  const entries = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object") {
      problems.push(`item ${i} is not an object`);
      entries.push({ id: `item-${i}`, action: "review", confidence: "uncertain", verdict: VERDICT.FAIL, reason: "malformed recovery item" });
      continue;
    }
    const id = String(item.id ?? item.runId ?? `item-${i}`);
    if (seen.has(id)) {
      problems.push(`duplicate item id: ${id}`);
      entries.push({ id, action: "review", confidence: "uncertain", verdict: VERDICT.FAIL, reason: "duplicate item id" });
      continue;
    }
    seen.add(id);
    entries.push(reconcileRecoveryItem(item, { clock, staleMs: stale }));
  }

  const verdict = problems.length
    ? VERDICT.FAIL
    : aggregateVerdicts(entries.map((e) => e.verdict));
  const summary = {
    total: entries.length,
    confirmed: entries.filter((e) => e.confidence === "confirmed").length,
    uncertain: entries.filter((e) => e.confidence === "uncertain").length,
    requeued: entries.filter((e) => e.action === "requeue").length,
    pausedForReview: entries.filter((e) => e.action === "pause-review" || e.action === "review").length,
    failedAtCap: entries.filter((e) => e.action === "fail-attempts").length,
    followedJournal: entries.filter((e) => e.action === "follow-journal").length,
    problems,
  };
  return { verdict, entries, summary };
}

/** Compact human table for a recovery reconciliation report. */
export function formatRecoveryReport(report = {}) {
  const lines = [`recovery verdict: ${report.verdict || VERDICT.UNCERTAIN}`];
  for (const e of Array.isArray(report.entries) ? report.entries : []) {
    lines.push(`  ${String(e.verdict).padEnd(9)} ${String(e.id).padEnd(18)} ${String(e.action).padEnd(14)} ${e.reason || ""}`.trimEnd());
  }
  const s = report.summary || {};
  lines.push(`  items=${s.total ?? 0} confirmed=${s.confirmed ?? 0} uncertain=${s.uncertain ?? 0} requeue=${s.requeued ?? 0} review=${s.pausedForReview ?? 0}`);
  return lines.join("\n");
}
