// Recovery and quota reconciliation fixtures: daemon-restart debris must be
// resolved without ever blindly retrying non-repeat-safe work, and provider
// rate-limit headers must agree with the local ledger (or say why not).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VERDICT, parseDurationMs, parseResetAtMs, parseQuotaHeaders,
  reconcileQuota, reconcileRecovery, formatRecoveryReport,
} from "../../ops/scripts/lib/proof-core.mjs";

const NOW = 1_700_000_000_000;

/* ── header parsing ── */

test("durations: OpenAI-style compound values, bare seconds, and junk", () => {
  assert.equal(parseDurationMs("1s"), 1_000);
  assert.equal(parseDurationMs("6m0s"), 360_000);
  assert.equal(parseDurationMs("100ms"), 100);
  assert.equal(parseDurationMs("1.5h"), 5_400_000);
  assert.equal(parseDurationMs("30"), 30_000);
  assert.equal(parseDurationMs(""), null);
  assert.equal(parseDurationMs("soon"), null);
});

test("reset headers: epoch ms, epoch seconds, ISO, relative duration, relative seconds", () => {
  assert.equal(parseResetAtMs("1700000123456", { now: NOW }), 1_700_000_123_456);
  assert.equal(parseResetAtMs("1700000123", { now: NOW }), 1_700_000_123_000);
  assert.equal(parseResetAtMs("2026-12-19T12:00:00Z", { now: NOW }), Date.parse("2026-12-19T12:00:00Z"));
  assert.equal(parseResetAtMs("30s", { now: NOW }), NOW + 30_000);
  assert.equal(parseResetAtMs("6m0s", { now: NOW }), NOW + 360_000);
  assert.equal(parseResetAtMs("30", { now: NOW }), NOW + 30_000);
  assert.equal(parseResetAtMs("", { now: NOW }), null);
});

test("parses Anthropic headers case-insensitively and keeps retry-after", () => {
  const parsed = parseQuotaHeaders({
    "Anthropic-RateLimit-Requests-Limit": "1000",
    "anthropic-ratelimit-requests-remaining": "900",
    "anthropic-ratelimit-requests-reset": "2026-12-19T12:00:00Z",
    "anthropic-ratelimit-tokens-limit": "100000",
    "anthropic-ratelimit-tokens-remaining": "88000",
    "retry-after": "12",
  }, { now: NOW });
  assert.equal(parsed.windows.requests.limit, 1000);
  assert.equal(parsed.windows.requests.remaining, 900);
  assert.equal(parsed.windows.requests.source, "anthropic");
  assert.equal(parsed.windows.tokens.remaining, 88000);
  assert.equal(parsed.retryAfterMs, 12_000);
  assert.equal(parsed.recognized, 2);
});

test("parses x-ratelimit headers from a Headers-like entry list", () => {
  const parsed = parseQuotaHeaders([
    ["X-RateLimit-Limit-Requests", "60"],
    ["x-ratelimit-remaining-requests", "59"],
    ["x-ratelimit-reset-requests", "1s"],
  ], { now: NOW });
  assert.equal(parsed.windows.requests.limit, 60);
  assert.equal(parsed.windows.requests.remaining, 59);
  assert.equal(parsed.windows.requests.resetAtMs, NOW + 1_000);
  assert.equal(parsed.windows.tokens, undefined);
});

/* ── quota reconciliation ── */

test("quota: matching header and ledger is PASS", () => {
  const report = reconcileQuota({
    headers: { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "90", "x-ratelimit-reset-requests": "30s" },
    ledger: { requests: { limit: 100, used: 10, resetAtMs: NOW + 30_000 } },
    now: NOW,
  });
  assert.equal(report.verdict, VERDICT.PASS);
  assert.equal(report.entries[0].status, "match");
  assert.equal(report.entries[0].drift, 0);
});

test("quota: drift beyond tolerance is FAIL and names both numbers", () => {
  const report = reconcileQuota({
    headers: { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "50" },
    ledger: { requests: { limit: 100, used: 10 } },
    now: NOW,
  });
  assert.equal(report.verdict, VERDICT.FAIL);
  assert.equal(report.entries[0].status, "drift");
  assert.equal(report.entries[0].headerRemaining, 50);
  assert.equal(report.entries[0].localRemaining, 90);
  assert.equal(report.entries[0].drift, -40);
});

test("quota: slack inside tolerance passes; tighter tolerance exposes the same gap", () => {
  const headers = { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "89" };
  assert.equal(reconcileQuota({ headers, ledger: { requests: { used: 10 } }, now: NOW }).verdict, VERDICT.PASS);
  const strict = reconcileQuota({ headers, ledger: { requests: { used: 10 } }, now: NOW, tolerance: { abs: 0.5, rel: 0 } });
  assert.equal(strict.verdict, VERDICT.FAIL);
});

test("quota: different reset windows are UNCERTAIN, not drift", () => {
  const report = reconcileQuota({
    headers: { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "10", "x-ratelimit-reset-requests": "10m" },
    ledger: { requests: { limit: 100, used: 10, resetAtMs: NOW + 60 * 60_000 } },
    now: NOW,
  });
  assert.equal(report.verdict, VERDICT.UNCERTAIN);
  assert.equal(report.entries[0].status, "window-mismatch");
});

test("quota: missing remaining, missing limit or no headers is UNCERTAIN", () => {
  assert.equal(reconcileQuota({ headers: {}, ledger: { requests: { used: 1 } }, now: NOW }).verdict, VERDICT.UNCERTAIN);
  assert.equal(reconcileQuota({ headers: { "x-ratelimit-limit-requests": "100" }, ledger: { requests: { used: 1 } }, now: NOW }).verdict, VERDICT.UNCERTAIN);
  assert.equal(reconcileQuota({ headers: { "x-ratelimit-remaining-requests": "5" }, ledger: { requests: { used: 1 } }, now: NOW }).verdict, VERDICT.UNCERTAIN);
});

test("quota: a remaining value with a ledger limit but no local usage is drift, not a guess", () => {
  const report = reconcileQuota({
    headers: { "x-ratelimit-remaining-requests": "5" },
    ledger: { requests: { limit: 10, used: 1 } },
    now: NOW,
  });
  assert.equal(report.verdict, VERDICT.FAIL);
  assert.equal(report.entries[0].status, "drift");
});

test("quota: header-only remaining with ledger limit is comparable", () => {
  const report = reconcileQuota({
    headers: { "x-ratelimit-remaining-requests": "5" },
    ledger: { requests: { limit: 10, used: 5 } },
    now: NOW,
  });
  assert.equal(report.verdict, VERDICT.PASS);
  assert.equal(report.entries[0].localRemaining, 5);
});

/* ── crash recovery reconciliation ── */

const reconcile = (items, extra = {}) => reconcileRecovery({ now: NOW, items }, extra);

test("recovery: terminal journal wins over a stale active queue row", () => {
  const r = reconcile([{ id: "q1", runId: "r1", queueStatus: "running", journal: { status: "completed" } }]);
  assert.equal(r.verdict, VERDICT.PASS);
  assert.equal(r.entries[0].action, "follow-journal");
  assert.equal(r.entries[0].confidence, "confirmed");
});

test("recovery: terminal queue row with no journal is kept, not retried", () => {
  const r = reconcile([{ id: "q2", queueStatus: "done" }]);
  assert.equal(r.verdict, VERDICT.PASS);
  assert.equal(r.entries[0].action, "keep");
});

test("recovery: queue terminal but journal still running is a contradiction -> UNCERTAIN", () => {
  const r = reconcile([{ id: "q3", runId: "r3", queueStatus: "done", journal: { status: "running", heartbeatAt: NOW } }]);
  assert.equal(r.verdict, VERDICT.UNCERTAIN);
  assert.equal(r.entries[0].action, "review");
  assert.match(r.entries[0].reason, /contradiction/);
});

test("recovery: a live run is left alone; a stale heartbeat is reviewed", () => {
  const live = reconcile([{ id: "q4", runId: "r4", queueStatus: "running", journal: { status: "running", heartbeatAt: NOW - 60_000 } }]);
  assert.equal(live.entries[0].action, "keep");
  assert.equal(live.verdict, VERDICT.PASS);
  const stale = reconcile([{ id: "q5", runId: "r5", queueStatus: "running", journal: { status: "running", heartbeatAt: NOW - 3 * 60 * 60_000 } }]);
  assert.equal(stale.entries[0].action, "review");
  assert.equal(stale.verdict, VERDICT.UNCERTAIN);
});

test("recovery: unverified journal integrity short-circuits every other rule", () => {
  const r = reconcile([{
    id: "q6", runId: "r6", queueStatus: "done", repeatSafe: true,
    journal: { status: "completed", integrity: { ok: false, gaps: [3], corrupt: 1, truncatedTail: true } },
  }]);
  assert.equal(r.verdict, VERDICT.UNCERTAIN);
  assert.match(r.entries[0].reason, /cannot be trusted/);
});

test("recovery: claimed-before-reservation requeues, but the attempt cap fails it", () => {
  const fresh = reconcile([{ id: "q7", phase: "claimed", attempts: 1 }]);
  assert.equal(fresh.entries[0].action, "requeue");
  assert.equal(fresh.verdict, VERDICT.PASS);
  const capped = reconcile([{ id: "q8", phase: "claimed", attempts: 3 }]);
  assert.equal(capped.entries[0].action, "fail-attempts");
});

test("recovery: reserved delivery is paused for reconciliation, never retried", () => {
  const r = reconcile([{ id: "q9", runId: "r9", keyed: true, repeatSafe: true, queueStatus: "running", journal: { status: "error" } }]);
  // The journal is terminal, so the honest first answer is to follow it.
  assert.equal(r.entries[0].action, "follow-journal");
  const noJournal = reconcile([{ id: "q10", runId: "r10", keyed: true, repeatSafe: true, queueStatus: "running" }]);
  assert.equal(noJournal.entries[0].action, "pause-review");
  assert.equal(noJournal.verdict, VERDICT.UNCERTAIN);
});

test("recovery: repeat-safe interrupted work requeues; non-repeat-safe is paused", () => {
  const safe = reconcile([{ id: "q11", runId: "r11", attempts: 1, repeatSafe: true }]);
  assert.equal(safe.entries[0].action, "requeue");
  assert.equal(safe.verdict, VERDICT.PASS);
  const risky = reconcile([{ id: "q12", runId: "r12", attempts: 1, repeatSafe: false }]);
  assert.equal(risky.entries[0].action, "pause-review");
  assert.equal(risky.verdict, VERDICT.UNCERTAIN);
  const legacy = reconcile([{ id: "q13", runId: "r13", attempts: 1 }]);
  assert.equal(legacy.entries[0].action, "requeue", "legacy rows without repeatSafe match the scheduler rule");
});

test("recovery: duplicate ids and malformed rows are FAIL, never silently dropped", () => {
  const dup = reconcile([{ id: "same" }, { id: "same" }]);
  assert.equal(dup.verdict, VERDICT.FAIL);
  assert.equal(dup.entries.filter((e) => e.verdict === VERDICT.FAIL).length, 1);
  assert.match(dup.summary.problems.join(" "), /duplicate item id/);
  const bad = reconcileRecovery({ now: NOW, items: [null] });
  assert.equal(bad.verdict, VERDICT.FAIL);
  assert.match(bad.summary.problems.join(" "), /not an object/);
});

test("recovery: empty input is UNCERTAIN (nothing reconciled is not a pass)", () => {
  assert.equal(reconcile([]).verdict, VERDICT.UNCERTAIN);
});

test("recovery report names the verdict and every item", () => {
  const text = formatRecoveryReport(reconcile([
    { id: "q14", runId: "r14", queueStatus: "running", journal: { status: "completed" } },
    { id: "q15", runId: "r15", repeatSafe: false },
  ]));
  assert.match(text, /^recovery verdict: UNCERTAIN/);
  assert.match(text, /q14/);
  assert.match(text, /q15/);
  assert.match(text, /items=2/);
});
