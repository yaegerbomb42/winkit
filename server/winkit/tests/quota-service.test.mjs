// Step 93 — provider quota management core tests.
import test from "node:test";
import assert from "node:assert/strict";
import {
  QuotaService, QuotaError, parseRateLimitHeaders, ALERT_THRESHOLDS,
} from "../daemon/platform/quota-service.mjs";

const FP1 = "a".repeat(64);
const FP2 = "b".repeat(64);
function svc(start = 1_700_000_000_000) {
  let now = start;
  const q = new QuotaService({ now: () => now, integrityKey: "test-integrity-key-0123456789" });
  return { q, tick: (ms) => { now += ms; }, now: () => now };
}
function define(q, over = {}) {
  return q.defineQuota("acct-1", {
    providerId: "groq-free", keyFingerprintHash: FP1,
    windows: [
      { id: "rpm", metric: "requests", cap: 10, windowMs: 60_000, kind: "sliding" },
      { id: "daily-tokens", metric: "tokens", cap: 1000, windowMs: 86_400_000, kind: "fixed", anchorAt: 1_699_920_000_000 },
      { id: "monthly-requests", metric: "requests", cap: 100, windowMs: 2_592_000_000, kind: "fixed", anchorAt: 1_699_920_000_000 },
    ],
    ...over,
  });
}

test("define + status: caps, remaining, explicit fixed resetAt, local-estimate label", () => {
  const { q } = svc(); define(q);
  const s = q.status("acct-1", "groq-free");
  assert.equal(s.providerId, "groq-free");
  const daily = s.windows.find((w) => w.id === "daily-tokens");
  assert.equal(daily.cap, 1000); assert.equal(daily.used, 0); assert.equal(daily.remaining, 1000);
  assert.equal(daily.resetAt, 1_699_920_000_000 + 86_400_000);
  assert.equal(daily.source, "local-estimate");
  const rpm = s.windows.find((w) => w.id === "rpm");
  assert.equal(rpm.resetAt, null); // sliding, no usage -> no reset pending, honest null
  assert.equal(s.providerReport, null);
  assert.equal(s.exhausted, false);
});

test("reserve-before-dispatch holds count against cap; denial is counted with retryAfter", () => {
  const { q, tick } = svc(); define(q);
  const r1 = q.reserve("acct-1", { providerId: "groq-free", requests: 8, tokens: 100, idempotencyKey: "r1" });
  assert.equal(r1.allowed, true); assert.ok(r1.holdId);
  const r2 = q.reserve("acct-1", { providerId: "groq-free", requests: 3, tokens: 0, idempotencyKey: "r2" });
  assert.equal(r2.allowed, false); assert.equal(r2.windowId, "rpm");
  assert.equal(r2.remaining, 2); assert.ok(r2.retryAfterMs > 0);
  assert.equal(q.stats().denied, 1);
  tick(121_000); // sliding window drains and the 120s hold TTL expires
  const r3 = q.reserve("acct-1", { providerId: "groq-free", requests: 3, tokens: 0, idempotencyKey: "r3" });
  assert.equal(r3.allowed, true);
});

test("settle releases over-reserve, records overage honestly, double-settle idempotent", () => {
  const { q } = svc(); define(q);
  const r = q.reserve("acct-1", { providerId: "groq-free", requests: 2, tokens: 500, idempotencyKey: "s1" });
  const out = q.settle("acct-1", { providerId: "groq-free", holdId: r.holdId, actualRequests: 1, actualTokens: 200 });
  assert.equal(out.releasedTokens, 300); assert.equal(out.overCap, false);
  const again = q.settle("acct-1", { providerId: "groq-free", holdId: r.holdId, actualRequests: 1, actualTokens: 200 });
  assert.equal(again.idempotentReplay, true);
  const daily = q.status("acct-1", "groq-free").windows.find((w) => w.id === "daily-tokens");
  assert.equal(daily.used, 200); assert.equal(daily.held, 0);
  // overage: actual beyond cap is recorded, not clamped away
  const r2 = q.reserve("acct-1", { providerId: "groq-free", requests: 1, tokens: 100, idempotencyKey: "s2" });
  const out2 = q.settle("acct-1", { providerId: "groq-free", holdId: r2.holdId, actualRequests: 1, actualTokens: 5000 });
  assert.equal(out2.overCap, true);
  const d2 = q.status("acct-1", "groq-free").windows.find((w) => w.id === "daily-tokens");
  assert.equal(d2.used, 5200); assert.equal(d2.remaining, 0); assert.equal(d2.percentUsed, 520);
});

test("release frees a hold; unknown hold/provider/stranger = NOT_FOUND", () => {
  const { q } = svc(); define(q);
  const r = q.reserve("acct-1", { providerId: "groq-free", requests: 10, tokens: 0, idempotencyKey: "x1" });
  assert.equal(q.release("acct-1", { providerId: "groq-free", holdId: r.holdId }).released, true);
  assert.equal(q.reserve("acct-1", { providerId: "groq-free", requests: 10, tokens: 0, idempotencyKey: "x2" }).allowed, true);
  assert.throws(() => q.status("acct-2", "groq-free"), (e) => e.code === "NOT_FOUND");
  assert.throws(() => q.status("acct-1", "other"), (e) => e.code === "NOT_FOUND");
  assert.throws(() => q.settle("acct-1", { providerId: "groq-free", holdId: "nope", actualRequests: 0, actualTokens: 0 }),
    (e) => e.code === "NOT_FOUND");
});

test("one key per provider: second distinct fingerprint refused + counted, same is fine", () => {
  const { q } = svc(); define(q);
  assert.throws(() => define(q, { keyFingerprintHash: FP2 }), (e) => e.code === "ONE_KEY_VIOLATION");
  assert.equal(q.stats().oneKeyViolations, 1);
  define(q, { keyFingerprintHash: FP1 }); // same key re-define ok
  // raw key material refused: fingerprint must be pre-hashed 64-hex
  assert.throws(() => q.defineQuota("acct-9", {
    providerId: "p", keyFingerprintHash: "sk-live-secret",
    windows: [{ metric: "requests", cap: 1, windowMs: 1000, kind: "fixed" }],
  }), (e) => e instanceof QuotaError);
});

test("threshold alerts 80/95/100 fire once per window instance, deduped", () => {
  const { q } = svc(); define(q);
  assert.deepEqual([...ALERT_THRESHOLDS], [80, 95, 100]);
  let out = q.recordUsage("acct-1", { providerId: "groq-free", requests: 8, tokens: 0, idempotencyKey: "a1" });
  assert.deepEqual(out.newAlerts.map((a) => a.threshold), [80]);
  out = q.recordUsage("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "a2" });
  assert.deepEqual(out.newAlerts, []); // 90% no new threshold
  out = q.recordUsage("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "a3" });
  assert.deepEqual(out.newAlerts.map((a) => a.threshold), [95, 100]);
  out = q.recordUsage("acct-1", { providerId: "groq-free", requests: 5, tokens: 0, idempotencyKey: "a4" });
  assert.deepEqual(out.newAlerts, []); // deduped within instance
  const listed = q.listAlerts("acct-1");
  assert.equal(listed.length, 3);
  assert.ok(listed.every((a) => a.providerId === "groq-free" && a.windowId === "rpm"));
});

test("fixed window rolls over: usage resets, alerts re-arm next instance", () => {
  const { q, tick } = svc(); define(q);
  q.recordUsage("acct-1", { providerId: "groq-free", requests: 0, tokens: 1000, idempotencyKey: "f1" });
  let daily = q.status("acct-1", "groq-free").windows.find((w) => w.id === "daily-tokens");
  assert.equal(daily.remaining, 0);
  tick(86_400_000);
  daily = q.status("acct-1", "groq-free").windows.find((w) => w.id === "daily-tokens");
  assert.equal(daily.used, 0); assert.equal(daily.remaining, 1000);
  const out = q.recordUsage("acct-1", { providerId: "groq-free", requests: 0, tokens: 850, idempotencyKey: "f2" });
  assert.deepEqual(out.newAlerts.map((a) => a.threshold), [80]);
});

test("header ingestion: remaining/reset parsed, provider-reported label, stale = UNCERTAIN", () => {
  const { q, tick, now } = svc(); define(q);
  const resetSec = Math.floor(now() / 1000) + 3600;
  const out = q.ingestProviderReport("acct-1", {
    providerId: "groq-free", statusCode: 200,
    headers: {
      "x-ratelimit-limit-requests": "30", "x-ratelimit-remaining-requests": "12",
      "x-ratelimit-reset-requests": String(resetSec),
      "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": "7000",
    },
  });
  assert.equal(out.requests.remaining, 12);
  assert.equal(out.requests.resetAt, resetSec * 1000);
  let s = q.status("acct-1", "groq-free");
  assert.equal(s.providerReport.certainty, "provider-reported");
  assert.equal(s.providerReport.stale, false);
  tick(10 * 60_000);
  s = q.status("acct-1", "groq-free");
  assert.equal(s.providerReport.stale, true);
  assert.equal(s.providerReport.certainty, "UNCERTAIN");
});

test("429 ingestion marks exhausted until retry-after; reserve denied meanwhile", () => {
  const { q, tick } = svc(); define(q);
  q.ingestProviderReport("acct-1", {
    providerId: "groq-free", statusCode: 429,
    headers: { "retry-after": "120", "x-ratelimit-remaining-requests": "0" },
  });
  const s = q.status("acct-1", "groq-free");
  assert.equal(s.exhausted, true); assert.ok(s.exhaustedUntil > 0);
  const r = q.reserve("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "n1" });
  assert.equal(r.allowed, false); assert.equal(r.reason, "provider-exhausted");
  tick(121_000);
  assert.equal(q.status("acct-1", "groq-free").exhausted, false);
});

test("parseRateLimitHeaders defensive: garbage fields rejected per-field, huge clamped out", () => {
  const out = parseRateLimitHeaders({
    "x-ratelimit-limit-requests": "-5", "x-ratelimit-remaining-requests": "NaN",
    "x-ratelimit-limit-tokens": "1e30", "x-ratelimit-remaining-tokens": "42.9",
    "retry-after": "999999999", "x-ratelimit-reset-requests": "garbage",
  }, 1_700_000_000_000);
  assert.equal(out.requests.limit, null);
  assert.equal(out.requests.remaining, null);
  assert.equal(out.tokens.limit, null);
  assert.equal(out.tokens.remaining, 42);
  assert.ok(out.retryAfterMs <= 86_400_000);
  assert.ok(out.rejected.length >= 3);
  // Headers-like object + duration-style reset
  const h = new Map([["x-ratelimit-remaining-requests", "3"], ["x-ratelimit-reset-requests", "60s"]]);
  const out2 = parseRateLimitHeaders({ get: (k) => h.get(k) ?? null }, 1_700_000_000_000);
  assert.equal(out2.requests.remaining, 3);
  assert.equal(out2.requests.resetAt, 1_700_000_060_000);
});

test("forecast: null UNCERTAIN on thin data, finite eta with steady burn", () => {
  const { q, tick } = svc(); define(q);
  let f = q.forecast("acct-1", "groq-free", "daily-tokens");
  assert.equal(f.etaMs, null); assert.equal(f.certainty, "UNCERTAIN");
  for (let i = 0; i < 5; i++) {
    q.recordUsage("acct-1", { providerId: "groq-free", requests: 0, tokens: 100, idempotencyKey: `fc${i}` });
    tick(60_000);
  }
  f = q.forecast("acct-1", "groq-free", "daily-tokens");
  assert.ok(Number.isFinite(f.etaMs) && f.etaMs > 0);
  assert.equal(f.certainty, "local-estimate");
});

test("idempotency: duplicate recordUsage counted once; conflicting reuse refused", () => {
  const { q } = svc(); define(q);
  q.recordUsage("acct-1", { providerId: "groq-free", requests: 2, tokens: 0, idempotencyKey: "dup" });
  const replay = q.recordUsage("acct-1", { providerId: "groq-free", requests: 2, tokens: 0, idempotencyKey: "dup" });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(q.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 2);
  assert.throws(() => q.recordUsage("acct-1",
    { providerId: "groq-free", requests: 3, tokens: 0, idempotencyKey: "dup" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("hostile inputs refused: NaN/Infinity/negative/fractional/proto/huge/deep", () => {
  const { q } = svc(); define(q);
  for (const bad of [NaN, Infinity, -1, 1.5, "3", null, 10 ** 15]) {
    assert.throws(() => q.recordUsage("acct-1",
      { providerId: "groq-free", requests: bad, tokens: 0 }), QuotaError, String(bad));
  }
  assert.throws(() => q.defineQuota("__proto__", {
    providerId: "p", windows: [{ metric: "requests", cap: 1, windowMs: 1000, kind: "fixed" }],
  }), QuotaError);
  assert.throws(() => q.defineQuota("acct-1", {
    providerId: "constructor", windows: [{ metric: "requests", cap: 1, windowMs: 1000, kind: "fixed" }],
  }), QuotaError);
  assert.throws(() => q.defineQuota("acct-1", {
    providerId: "p".repeat(5000), windows: [{ metric: "requests", cap: 1, windowMs: 1000, kind: "fixed" }],
  }), QuotaError);
  const deep = { providerId: "groq-free", requests: 1, tokens: 0 };
  let cur = deep; for (let i = 0; i < 50; i++) { cur.nested = {}; cur = cur.nested; }
  assert.throws(() => q.recordUsage("acct-1", deep), QuotaError);
  assert.throws(() => q.defineQuota("acct-1", {
    providerId: "p2", windows: [{ metric: "requests", cap: 0, windowMs: 1000, kind: "fixed" }],
  }), QuotaError);
  assert.throws(() => q.defineQuota("acct-1", {
    providerId: "p2", windows: [{ metric: "requests", cap: 1, windowMs: 1000, kind: "weekly" }],
  }), QuotaError);
});

test("clock skew: future-dated usage clamped to now and counted", () => {
  const { q, now } = svc(); define(q);
  const out = q.recordUsage("acct-1", {
    providerId: "groq-free", requests: 1, tokens: 0,
    at: now() + 3_600_000, idempotencyKey: "skew1",
  });
  assert.equal(out.clampedAt, true);
  assert.equal(q.stats().clockSkewClamped, 1);
  assert.equal(q.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 1);
});

test("capacity fail-closed counted: provider cap per account", () => {
  const q = new QuotaService({ now: () => 1_700_000_000_000, limits: { maxProvidersPerAccount: 1 } });
  define(q);
  assert.throws(() => q.defineQuota("acct-1", {
    providerId: "other", windows: [{ metric: "requests", cap: 1, windowMs: 1000, kind: "fixed" }],
  }), (e) => e.code === "CAPACITY");
  assert.equal(q.stats().capacityRefused, 1);
});

test("snapshot/restore HMAC round-trip; forged snapshot refused atomically", () => {
  const { q } = svc(); define(q);
  q.recordUsage("acct-1", { providerId: "groq-free", requests: 4, tokens: 250, idempotencyKey: "sn1" });
  const snap = q.snapshot();
  assert.equal(snap.integrity.forgeable, false);
  assert.ok(!JSON.stringify(snap).includes("acct-1")); // account hashed only
  const { q: q2 } = svc(); q2.restore(snap);
  assert.equal(q2.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 4);
  const forged = structuredClone(snap);
  forged.accounts[0].providers[0].events[0].requests = 0;
  assert.throws(() => q2.restore(forged), (e) => e.code === "INTEGRITY");
  assert.equal(q2.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 4);
  // no-key snapshot labeled forgeable
  const bare = new QuotaService({ now: () => 1_700_000_000_000 });
  assert.equal(bare.snapshot().integrity.forgeable, true);
});

test("audit hash-chained, metadata-only (no account id / fingerprint verbatim)", () => {
  const { q } = svc(); define(q);
  q.recordUsage("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "au1" });
  const log = q.auditLog();
  assert.ok(log.length >= 2);
  assert.equal(q.verifyAudit(), true);
  const text = JSON.stringify(log);
  assert.ok(!text.includes("acct-1")); assert.ok(!text.includes(FP1));
});

test("per-account isolation: same provider, separate usage and one-key scope", () => {
  const { q } = svc(); define(q);
  q.defineQuota("acct-2", {
    providerId: "groq-free", keyFingerprintHash: FP2,
    windows: [{ id: "rpm", metric: "requests", cap: 10, windowMs: 60_000, kind: "sliding" }],
  });
  q.recordUsage("acct-1", { providerId: "groq-free", requests: 9, tokens: 0, idempotencyKey: "iso1" });
  assert.equal(q.status("acct-2", "groq-free").windows[0].used, 0);
  assert.deepEqual(q.listAlerts("acct-2"), []);
});
