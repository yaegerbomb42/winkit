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

// --- Audit-fix regressions (PR #548 Q1-Q9) ---
import crypto from "node:crypto";
import { QUOTA_LIMITS } from "../daemon/platform/quota-service.mjs";

// Re-sign a tampered forgeable-checksum snapshot so restore reaches
// field validation instead of stopping at integrity.
function resign(snap) {
  const { integrity, ...payload } = snap;
  void integrity;
  const value = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return { ...payload, integrity: { alg: "sha256-checksum", forgeable: true, value } };
}
function bareSvc(start = 1_700_000_000_000) {
  let now = start;
  const q = new QuotaService({ now: () => now });
  return { q, tick: (ms) => { now += ms; }, now: () => now };
}

test("Q1 aliasing: mutating returned report/alerts/snapshot holds cannot corrupt state", () => {
  const { q } = svc(); define(q);
  const out = q.ingestProviderReport("acct-1", {
    providerId: "groq-free", statusCode: 200,
    headers: { "x-ratelimit-remaining-requests": "12" },
  });
  out.requests.remaining = 0; out.parsed.push("bogus");
  assert.equal(q.status("acct-1", "groq-free").providerReport.requests.remaining, 12);
  const s = q.status("acct-1", "groq-free");
  s.providerReport.requests.remaining = 0;
  assert.equal(q.status("acct-1", "groq-free").providerReport.requests.remaining, 12);
  const rec = q.recordUsage("acct-1", { providerId: "groq-free", requests: 8, tokens: 0, idempotencyKey: "al1" });
  rec.newAlerts[0].threshold = 1; rec.newAlerts[0].remaining = 999;
  assert.equal(q.listAlerts("acct-1")[0].threshold, 80);
  assert.notEqual(q.listAlerts("acct-1")[0].remaining, 999);
  const r = q.reserve("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "al2" });
  const snap = q.snapshot();
  snap.accounts[0].providers[0].holds[0].requests = 9999;
  snap.accounts[0].alerts[0].threshold = 1;
  assert.equal(q.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").held, 1);
  assert.equal(q.listAlerts("acct-1")[0].threshold, 80);
  assert.ok(r.holdId);
});

test("Q2 alertsFired pruned per window instance and capped on restore", () => {
  const { q, tick } = svc();
  q.defineQuota("acct-1", {
    providerId: "p", windows: [{ id: "rpm", metric: "requests", cap: 10, windowMs: 1000, kind: "sliding" }],
  });
  for (let i = 0; i < 50; i++) {
    q.recordUsage("acct-1", { providerId: "p", requests: 8, tokens: 0, idempotencyKey: `q2-${i}` });
    tick(1000);
  }
  const snap = q.snapshot();
  // 1 window x 3 thresholds x (current+previous instance) max
  assert.ok(snap.accounts[0].providers[0].alertsFired.length <= 6,
    `alertsFired grew to ${snap.accounts[0].providers[0].alertsFired.length}`);
  // Restore cap: oversized alertsFired refused even with valid checksum
  const { q: bare } = bareSvc();
  bare.defineQuota("acct-1", {
    providerId: "p", windows: [{ id: "rpm", metric: "requests", cap: 10, windowMs: 1000, kind: "sliding" }],
  });
  const tampered = bare.snapshot();
  tampered.accounts[0].providers[0].alertsFired =
    Array.from({ length: 7 }, (_, i) => `rpm|${i}|80`);
  assert.throws(() => bareSvc().q.restore(resign(tampered)), (e) => e.code === "INVALID_SNAPSHOT");
});

test("Q3 settle at event capacity preserves the hold; zero-zero record refused", () => {
  let now = 1_700_000_000_000;
  const q = new QuotaService({ now: () => now, limits: { maxEventsPerProvider: 2 } });
  q.defineQuota("acct-1", {
    providerId: "p", windows: [{ id: "rpm", metric: "requests", cap: 100, windowMs: 60_000, kind: "sliding" }],
  });
  q.recordUsage("acct-1", { providerId: "p", requests: 1, tokens: 0, idempotencyKey: "c1" });
  q.recordUsage("acct-1", { providerId: "p", requests: 1, tokens: 0, idempotencyKey: "c2" });
  const r = q.reserve("acct-1", { providerId: "p", requests: 1, tokens: 0, ttlMs: 120_000, idempotencyKey: "c3" });
  assert.throws(() => q.settle("acct-1",
    { providerId: "p", holdId: r.holdId, actualRequests: 1, actualTokens: 0 }),
    (e) => e.code === "CAPACITY");
  now += 61_000; // events prune out of the 60s window, hold still live
  const settled = q.settle("acct-1",
    { providerId: "p", holdId: r.holdId, actualRequests: 1, actualTokens: 0 });
  assert.equal(settled.settled, true);
  assert.throws(() => q.recordUsage("acct-1", { providerId: "p", requests: 0, tokens: 0 }),
    (e) => e.code === "INVALID_COUNT");
});

test("Q4 idempotency + settled holds persist; expired/denied replays revalidated; double-settle conflict", () => {
  const { q, tick } = svc(); define(q);
  q.recordUsage("acct-1", { providerId: "groq-free", requests: 2, tokens: 0, idempotencyKey: "p1" });
  const r = q.reserve("acct-1", { providerId: "groq-free", requests: 1, tokens: 10, idempotencyKey: "p2" });
  q.settle("acct-1", { providerId: "groq-free", holdId: r.holdId, actualRequests: 1, actualTokens: 10 });
  const { q: q2 } = svc(); q2.restore(q.snapshot());
  // record replay after restore: not double-counted
  assert.equal(q2.recordUsage("acct-1",
    { providerId: "groq-free", requests: 2, tokens: 0, idempotencyKey: "p1" }).idempotentReplay, true);
  assert.equal(q2.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 3);
  // settled replay same actuals ok, different actuals = conflict (also pre-restore)
  assert.equal(q2.settle("acct-1",
    { providerId: "groq-free", holdId: r.holdId, actualRequests: 1, actualTokens: 10 }).idempotentReplay, true);
  assert.throws(() => q2.settle("acct-1",
    { providerId: "groq-free", holdId: r.holdId, actualRequests: 1, actualTokens: 11 }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  assert.throws(() => q.settle("acct-1",
    { providerId: "groq-free", holdId: r.holdId, actualRequests: 2, actualTokens: 10 }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  // expired hold replay: fresh hold, not the dead one
  const r2 = q.reserve("acct-1",
    { providerId: "groq-free", requests: 1, tokens: 0, ttlMs: 1000, idempotencyKey: "p3" });
  tick(2000);
  const r3 = q.reserve("acct-1",
    { providerId: "groq-free", requests: 1, tokens: 0, ttlMs: 1000, idempotencyKey: "p3" });
  assert.equal(r3.allowed, true); assert.notEqual(r3.holdId, r2.holdId);
  // denied replay revalidated after the window drains
  const { q: q3, tick: tick3 } = svc();
  q3.defineQuota("acct-1", {
    providerId: "p", windows: [{ id: "rpm", metric: "requests", cap: 1, windowMs: 60_000, kind: "sliding" }],
  });
  q3.recordUsage("acct-1", { providerId: "p", requests: 1, tokens: 0, idempotencyKey: "d0" });
  const denied = q3.reserve("acct-1", { providerId: "p", requests: 1, tokens: 0, idempotencyKey: "d1" });
  assert.equal(denied.allowed, false);
  tick3(61_000);
  assert.equal(q3.reserve("acct-1",
    { providerId: "p", requests: 1, tokens: 0, idempotencyKey: "d1" }).allowed, true);
});

test("Q5 restore validation: alert fields, time bounds, hold shape", () => {
  const setup = () => {
    const { q } = bareSvc(); define(q);
    q.recordUsage("acct-1", { providerId: "groq-free", requests: 8, tokens: 0, idempotencyKey: "v1" });
    q.ingestProviderReport("acct-1", {
      providerId: "groq-free", statusCode: 200,
      headers: { "x-ratelimit-remaining-requests": "5" },
    });
    q.reserve("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "v2" });
    return q.snapshot();
  };
  const bad = (mutate) => {
    const snap = setup(); mutate(snap.accounts[0].providers[0], snap.accounts[0]);
    assert.throws(() => bareSvc().q.restore(resign(snap)),
      (e) => e.code === "INVALID_SNAPSHOT");
  };
  bad((p, a) => { a.alerts[0].percentUsed = "high"; });
  bad((p, a) => { a.alerts[0].remaining = -1; });
  bad((p, a) => { a.alerts[0].resetAt = 9_999_999_999_999; });
  bad((p, a) => { a.alerts[0].metric = "dollars"; });
  bad((p) => { p.providerReport.observedAt = 9_999_999_999_999; });
  bad((p) => { p.providerReport.requests.remaining = -3; });
  bad((p) => { p.exhaustedUntil = 9_999_999_999_999; });
  bad((p) => { p.holds[0].expiresAt = 9_999_999_999_999; });
  bad((p) => { p.holds[0].holdId = ""; });
  bad((p) => { p.holds[0].requests = 0; p.holds[0].tokens = 0; });
  // untouched snapshot still restores
  bareSvc().q.restore(resign(setup()));
});

test("Q6 unwindowed metric denied on reserve and record", () => {
  const { q } = svc();
  q.defineQuota("acct-1", {
    providerId: "p", windows: [{ id: "tok", metric: "tokens", cap: 1000, windowMs: 60_000, kind: "sliding" }],
  });
  const r = q.reserve("acct-1", { providerId: "p", requests: 1, tokens: 10, idempotencyKey: "u1" });
  assert.equal(r.allowed, false); assert.equal(r.reason, "no-window-for-metric");
  assert.equal(r.metric, "requests");
  assert.throws(() => q.recordUsage("acct-1", { providerId: "p", requests: 1, tokens: 0 }),
    (e) => e.code === "NO_WINDOW_FOR_METRIC");
  assert.equal(q.reserve("acct-1",
    { providerId: "p", requests: 0, tokens: 10, idempotencyKey: "u2" }).allowed, true);
});

test("Q7 429 past reset floors 60s; fresh 200 clears; remaining:0 marks; anchor bound", () => {
  const { q, now } = svc(); define(q);
  const pastSec = Math.floor(now() / 1000) - 3600;
  const out = q.ingestProviderReport("acct-1", {
    providerId: "groq-free", statusCode: 429,
    headers: { "x-ratelimit-reset-requests": String(pastSec) },
  });
  assert.ok(out.exhaustedUntil >= now() + 60_000);
  assert.equal(q.reserve("acct-1",
    { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "e1" }).allowed, false);
  // fresh 200 with remaining > 0 clears exhaustion
  q.ingestProviderReport("acct-1", {
    providerId: "groq-free", statusCode: 200,
    headers: { "x-ratelimit-remaining-requests": "5" },
  });
  assert.equal(q.status("acct-1", "groq-free").exhausted, false);
  assert.equal(q.reserve("acct-1",
    { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: "e2" }).allowed, true);
  // remaining:0 on a 200 marks exhausted until reset (past reset -> 60s floor)
  const out2 = q.ingestProviderReport("acct-1", {
    providerId: "groq-free", statusCode: 200,
    headers: {
      "x-ratelimit-remaining-tokens": "0",
      "x-ratelimit-reset-tokens": String(pastSec),
    },
  });
  assert.ok(out2.exhaustedUntil >= now() + 60_000);
  assert.equal(q.status("acct-1", "groq-free").exhausted, true);
  // anchorAt bounded to one window in the future
  assert.throws(() => q.defineQuota("acct-1", {
    providerId: "p2",
    windows: [{ metric: "requests", cap: 1, windowMs: 60_000, kind: "fixed", anchorAt: now() + 60_001 }],
  }), (e) => e.code === "INVALID_WINDOWS");
  q.defineQuota("acct-1", {
    providerId: "p2",
    windows: [{ metric: "requests", cap: 1, windowMs: 60_000, kind: "fixed", anchorAt: now() + 60_000 }],
  });
});

test("Q8 audit seq monotonic across truncation with verifiable anchor", () => {
  const q = new QuotaService({
    now: () => 1_700_000_000_000, limits: { maxAuditEntries: 5 },
  });
  define(q);
  for (let i = 0; i < 10; i++) {
    q.recordUsage("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, idempotencyKey: `au-${i}` });
  }
  const log = q.auditLog();
  assert.equal(log.length, 5);
  for (let i = 1; i < log.length; i++) assert.equal(log[i].seq, log[i - 1].seq + 1);
  assert.ok(log[0].seq > 0);
  assert.equal(q.auditAnchorInfo().seq, log[0].seq - 1);
  assert.equal(q.verifyAudit(), true);
  assert.equal(q.stats().auditTruncated, log[0].seq);
});

test("Q9 key-count cap, proto headers inert, String(raw) guarded, limits clamped, prefix sums exact", () => {
  const { q, tick } = svc(); define(q);
  const wide = { providerId: "groq-free", requests: 1, tokens: 0, extra: {} };
  for (let i = 0; i < 2000; i++) wide.extra[`k${i}`] = i;
  assert.throws(() => q.recordUsage("acct-1", wide), QuotaError);
  const headers = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":"x","x-ratelimit-remaining-requests":"7"}');
  const out = q.ingestProviderReport("acct-1", { providerId: "groq-free", statusCode: 200, headers });
  assert.equal(out.requests.remaining, 7);
  assert.equal({}.polluted, undefined);
  const hostile = parseRateLimitHeaders({
    "x-ratelimit-remaining-requests": { toString() { throw new Error("boom"); } },
    "retry-after": Symbol("x"),
  }, 1_700_000_000_000);
  assert.equal(hostile.requests.remaining, null);
  assert.ok(hostile.rejected.includes("requests.remaining"));
  assert.ok(hostile.rejected.includes("retryAfter"));
  const clamped = new QuotaService({ limits: { maxAccounts: 10 ** 12, maxEventsPerProvider: 10 ** 9 } });
  assert.equal(clamped.limits.maxAccounts, QUOTA_LIMITS.maxAccounts);
  assert.equal(clamped.limits.maxEventsPerProvider, QUOTA_LIMITS.maxEventsPerProvider);
  // prefix sums: out-of-order past-dated events sum exactly, then prune
  const { q: q2, tick: tick2, now: now2 } = svc(); define(q2);
  q2.recordUsage("acct-1", { providerId: "groq-free", requests: 3, tokens: 0, at: now2() - 30_000, idempotencyKey: "s-a" });
  q2.recordUsage("acct-1", { providerId: "groq-free", requests: 4, tokens: 0, idempotencyKey: "s-b" });
  q2.recordUsage("acct-1", { providerId: "groq-free", requests: 1, tokens: 0, at: now2() - 50_000, idempotencyKey: "s-c" });
  assert.equal(q2.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 8);
  tick2(61_000);
  assert.equal(q2.status("acct-1", "groq-free").windows.find((w) => w.id === "rpm").used, 0);
  void tick;
});
