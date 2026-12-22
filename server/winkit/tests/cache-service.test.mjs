// Step 87 — caching & CDN scale core. Failing-first vs origin/main
// 0e08dd43: grep cacheService/CacheService/staleWhileRevalidate in
// server/winkit/daemon + tests = 0 hits; only cache-control no-store
// in routes.mjs. No TTL/SWR/invalidation/stale-labeling layer existed.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CacheService, CacheError, CACHE_LIMITS, CACHE_POLICIES, cacheControlFor,
} from "../daemon/platform/cache-service.mjs";

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}
const svc = (c, opts = {}) => new CacheService({ now: c.now, ...opts });

test("set/get roundtrip: fresh labeled, etag stable, age tracked", () => {
  const c = clock(); const s = svc(c);
  const r = s.set("alice", "catalog", "models", { n: 330 }, { ttlMs: 60_000 });
  assert.match(r.etag, /^"[0-9a-f]{32}"$/);
  c.advance(5_000);
  const g = s.get("alice", "catalog", "models");
  assert.equal(g.found, true); assert.equal(g.stale, false);
  assert.equal(g.ageMs, 5_000); assert.deepEqual(g.value, { n: 330 });
  assert.equal(g.etag, r.etag);
  // identical content re-set: same etag (content hash, not timestamp)
  c.advance(5_000);
  assert.equal(s.set("alice", "catalog", "models", { n: 330 }, { ttlMs: 60_000 }).etag, r.etag);
});

test("owner + namespace isolation: stranger gets plain miss, no leakage", () => {
  const c = clock(); const s = svc(c);
  s.set("alice", "catalog", "models", { n: 1 }, { ttlMs: 60_000 });
  assert.deepEqual(s.get("bob", "catalog", "models"), { found: false, reason: "miss" });
  assert.deepEqual(s.get("alice", "other", "models"), { found: false, reason: "miss" });
  assert.equal(s.invalidateKey("bob", "catalog", "models"), false);
  assert.equal(s.get("alice", "catalog", "models").found, true);
});

test("key/namespace/owner validation rejects junk and secret-shaped keys", () => {
  const c = clock(); const s = svc(c);
  for (const bad of ["", "has space", "../etc", "__proto__", "x".repeat(CACHE_LIMITS.maxKeyChars + 1)]) {
    assert.throws(() => s.set("alice", "catalog", bad, 1, { ttlMs: 1000 }),
      (e) => e instanceof CacheError && e.code === "INVALID_KEY", bad);
  }
  const secretKey = "sk-" + "live-abcdefghijklmnopqrstuvwx";
  assert.throws(() => s.set("alice", "catalog", secretKey, 1, { ttlMs: 1000 }),
    (e) => e.code === "INVALID_KEY");
  assert.throws(() => s.set("alice", "Bad NS!", "k", 1, { ttlMs: 1000 }), (e) => e.code === "INVALID_NAMESPACE");
  assert.throws(() => s.set("", "catalog", "k", 1, { ttlMs: 1000 }), (e) => e.code === "INVALID_OWNER");
  assert.throws(() => s.set("alice", "catalog", "k", 1, { ttlMs: 0 }), (e) => e.code === "INVALID_TTL");
  assert.throws(() => s.set("alice", "catalog", "k", 1, { ttlMs: -5 }), (e) => e.code === "INVALID_TTL");
});

test("secret-shaped values are redacted before storage, never served raw", () => {
  const c = clock(); const s = svc(c);
  const secret = "sk-" + "live-abcdefghijklmnopqrstuvwx";
  s.set("alice", "catalog", "k", { note: `key is ${secret} ok` }, { ttlMs: 60_000 });
  const g = s.get("alice", "catalog", "k");
  assert.ok(!JSON.stringify(g.value).includes(secret));
  assert.ok(JSON.stringify(s.snapshot()).includes(secret) === false);
});

test("value size cap + non-serializable values rejected honestly", () => {
  const c = clock(); const s = svc(c, { limits: { maxValueBytes: 64 } });
  assert.throws(() => s.set("alice", "catalog", "k", "x".repeat(200), { ttlMs: 1000 }),
    (e) => e.code === "VALUE_TOO_LARGE");
  assert.throws(() => s.set("alice", "catalog", "k", undefined, { ttlMs: 1000 }),
    (e) => e.code === "INVALID_VALUE");
  assert.throws(() => s.set("alice", "catalog", "k", () => 1, { ttlMs: 1000 }),
    (e) => e.code === "INVALID_VALUE");
  const circ = {}; circ.self = circ;
  assert.throws(() => s.set("alice", "catalog", "k", circ, { ttlMs: 1000 }),
    (e) => e.code === "INVALID_VALUE");
});

test("TTL freshness: fresh -> stale (labeled, SWR window) -> expired miss, never fresh", () => {
  const c = clock(); const s = svc(c);
  s.set("alice", "catalog", "k", "v1", { ttlMs: 10_000, staleWhileRevalidateMs: 20_000 });
  c.advance(10_001);
  const stale = s.get("alice", "catalog", "k");
  assert.equal(stale.found, true); assert.equal(stale.stale, true);
  assert.equal(stale.value, "v1"); assert.equal(stale.ageMs, 10_001);
  c.advance(20_000); // age 30_001 > ttl+swr
  assert.deepEqual(s.get("alice", "catalog", "k"), { found: false, reason: "expired" });
  const st = s.stats();
  assert.equal(st.staleHits, 1); assert.equal(st.misses, 1);
});

test("conditional get: ifNoneMatch -> notModified without value; mismatch serves", () => {
  const c = clock(); const s = svc(c);
  const { etag } = s.set("alice", "catalog", "k", "v1", { ttlMs: 60_000 });
  const nm = s.get("alice", "catalog", "k", { ifNoneMatch: etag });
  assert.equal(nm.found, true); assert.equal(nm.notModified, true);
  assert.equal(nm.value, undefined); assert.equal(nm.etag, etag);
  assert.equal(s.get("alice", "catalog", "k", { ifNoneMatch: '"deadbeef"' }).value, "v1");
  assert.equal(s.get("alice", "catalog", "k", { ifNoneMatch: "*" }).notModified, true);
});

test("invalidation: by key, by tag, by generation bump; counted + idempotent", () => {
  const c = clock(); const s = svc(c);
  s.set("alice", "catalog", "a", 1, { ttlMs: 60_000, tags: ["models", "openai"] });
  s.set("alice", "catalog", "b", 2, { ttlMs: 60_000, tags: ["models"] });
  s.set("alice", "catalog", "d", 3, { ttlMs: 60_000, tags: ["tools"] });
  assert.equal(s.invalidateTag("alice", "catalog", "models"), 2);
  assert.equal(s.invalidateTag("alice", "catalog", "models"), 0); // idempotent
  assert.equal(s.get("alice", "catalog", "d").found, true);
  assert.equal(s.invalidateKey("alice", "catalog", "d"), true);
  assert.equal(s.invalidateKey("alice", "catalog", "d"), false);
  s.set("alice", "catalog", "e", 4, { ttlMs: 60_000 });
  const genBefore = s.generation("alice", "catalog");
  const bumped = s.bumpGeneration("alice", "catalog");
  assert.equal(bumped.generation, genBefore + 1);
  assert.equal(bumped.invalidated, 1);
  assert.equal(s.get("alice", "catalog", "e").found, false);
  assert.ok(s.stats().invalidations >= 4);
  assert.throws(() => s.set("alice", "catalog", "x", 1,
    { ttlMs: 1000, tags: Array(CACHE_LIMITS.maxTagsPerEntry + 1).fill("t") }),
    (e) => e.code === "INVALID_TAGS");
});

test("LRU caps: entry-count and byte caps evict oldest, counted", () => {
  const c = clock();
  const s = svc(c, { limits: { maxEntriesPerOwner: 3 } });
  for (const k of ["a", "b", "d"]) s.set("alice", "catalog", k, k, { ttlMs: 60_000 });
  s.get("alice", "catalog", "a"); // touch a -> b is now LRU
  s.set("alice", "catalog", "e", "e", { ttlMs: 60_000 });
  assert.equal(s.get("alice", "catalog", "b").found, false);
  assert.equal(s.get("alice", "catalog", "a").found, true);
  assert.equal(s.stats().evictions, 1);
  const s2 = svc(c, { limits: { maxBytesPerOwner: 40, maxValueBytes: 1000 } });
  s2.set("alice", "catalog", "a", "x".repeat(20), { ttlMs: 60_000 });
  s2.set("alice", "catalog", "b", "y".repeat(20), { ttlMs: 60_000 });
  assert.equal(s2.get("alice", "catalog", "a").found, false);
  assert.ok(s2.stats().bytes <= 40);
});

test("cache-control policy table: public surfaces cacheable, private never public", () => {
  assert.equal(cacheControlFor("static-hashed").header, "public, max-age=31536000, immutable");
  assert.match(cacheControlFor("catalog").header,
    /^public, max-age=\d+, stale-while-revalidate=\d+, stale-if-error=\d+$/);
  assert.match(cacheControlFor("seo").header, /^public, /);
  assert.match(cacheControlFor("tools").header, /^public, /);
  for (const priv of ["private", "user-data", "run-data"]) {
    const r = cacheControlFor(priv, { public: true, maxAgeSeconds: 99999 });
    assert.ok(!r.header.includes("public"), priv);
    assert.match(r.header, /no-store/);
    assert.equal(r.downgraded, true);
  }
  assert.throws(() => cacheControlFor("nope"), (e) => e.code === "UNKNOWN_SURFACE");
  assert.ok(Object.keys(CACHE_POLICIES).length >= 6);
  // overrides clamp to sane bounds
  assert.match(cacheControlFor("catalog", { maxAgeSeconds: 10 ** 12 }).header,
    new RegExp(`max-age=${CACHE_LIMITS.maxHeaderAgeSeconds}`));
});

test("getOrLoad: miss loads once and caches; fresh hit does not reload", async () => {
  const c = clock(); const s = svc(c);
  let calls = 0;
  const loader = async () => { calls += 1; return { n: calls }; };
  const a = await s.getOrLoad("alice", "catalog", "k", loader, { ttlMs: 60_000 });
  assert.equal(a.source, "loaded"); assert.deepEqual(a.value, { n: 1 });
  const b = await s.getOrLoad("alice", "catalog", "k", loader, { ttlMs: 60_000 });
  assert.equal(b.source, "cache"); assert.equal(b.stale, false); assert.equal(calls, 1);
});

test("stampede: concurrent same-key loads coalesce to one loader call", async () => {
  const c = clock(); const s = svc(c);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return "v";
  };
  const rs = await Promise.all(Array.from({ length: 10 },
    () => s.getOrLoad("alice", "catalog", "k", loader, { ttlMs: 60_000 })));
  assert.equal(calls, 1);
  assert.ok(rs.every((r) => r.value === "v"));
  assert.equal(s.stats().coalesced, 9);
  assert.equal(s.stats().loads, 1);
});

test("stale-while-revalidate: stale served labeled, background refresh lands", async () => {
  const c = clock(); const s = svc(c);
  let v = "v1";
  const loader = async () => v;
  await s.getOrLoad("alice", "catalog", "k", loader,
    { ttlMs: 10_000, staleWhileRevalidateMs: 60_000 });
  c.advance(11_000); v = "v2";
  const r = await s.getOrLoad("alice", "catalog", "k", loader,
    { ttlMs: 10_000, staleWhileRevalidateMs: 60_000 });
  assert.equal(r.value, "v1"); assert.equal(r.stale, true); assert.equal(r.source, "stale");
  await s.drain();
  const fresh = s.get("alice", "catalog", "k");
  assert.equal(fresh.value, "v2"); assert.equal(fresh.stale, false);
});

test("stale-if-error: loader failure serves labeled stale inside window, else honest error", async () => {
  const c = clock(); const s = svc(c);
  s.set("alice", "catalog", "k", "v1",
    { ttlMs: 10_000, staleWhileRevalidateMs: 0, staleIfErrorMs: 60_000 });
  c.advance(20_000); // expired for normal get, inside stale-if-error
  assert.equal(s.get("alice", "catalog", "k").found, false);
  const boom = async () => { throw new Error("upstream down"); };
  const r = await s.getOrLoad("alice", "catalog", "k", boom,
    { ttlMs: 10_000, staleIfErrorMs: 60_000 });
  assert.equal(r.value, "v1"); assert.equal(r.stale, true); assert.equal(r.source, "stale-if-error");
  c.advance(60_000); // beyond stale-if-error window
  await assert.rejects(
    () => s.getOrLoad("alice", "catalog", "k", boom, { ttlMs: 10_000, staleIfErrorMs: 60_000 }),
    /upstream down/);
  assert.ok(s.stats().loadErrors >= 2);
});

test("negative caching: NOT_FOUND loader result cached briefly, counted", async () => {
  const c = clock(); const s = svc(c, { limits: { negativeTtlMs: 5_000 } });
  let calls = 0;
  const loader = async () => {
    calls += 1;
    const e = new Error("nope"); e.code = "NOT_FOUND"; throw e;
  };
  const a = await s.getOrLoad("alice", "catalog", "ghost", loader, { ttlMs: 60_000 });
  assert.equal(a.found, false); assert.equal(a.negative, true);
  const b = await s.getOrLoad("alice", "catalog", "ghost", loader, { ttlMs: 60_000 });
  assert.equal(b.found, false); assert.equal(calls, 1);
  assert.deepEqual(s.get("alice", "catalog", "ghost"),
    { found: false, reason: "negative", negative: true });
  c.advance(5_001);
  await s.getOrLoad("alice", "catalog", "ghost", loader, { ttlMs: 60_000 });
  assert.equal(calls, 2);
  assert.ok(s.stats().negativeHits >= 1);
});

test("stats: hit ratio null with no samples (UNCERTAIN, not fake 0/1)", () => {
  const c = clock(); const s = svc(c);
  assert.equal(s.stats().hitRatio, null);
  s.set("alice", "catalog", "k", 1, { ttlMs: 60_000 });
  s.get("alice", "catalog", "k");
  s.get("alice", "catalog", "missing");
  const st = s.stats();
  assert.equal(st.hits, 1); assert.equal(st.misses, 1); assert.equal(st.hitRatio, 0.5);
  assert.equal(st.entries, 1); assert.ok(st.bytes > 0);
});

test("snapshot/restore: HMAC integrity, tamper rejected atomically, re-redacted", () => {
  const c = clock();
  const s = svc(c, { integrityKey: "test-integrity-key" });
  s.set("alice", "catalog", "k", { n: 1 }, { ttlMs: 60_000, tags: ["models"] });
  const snap = s.snapshot();
  assert.equal(snap.integrity.alg, "hmac-sha256");
  assert.equal(snap.integrity.forgeable, false);
  const s2 = svc(c, { integrityKey: "test-integrity-key" });
  s2.restore(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(s2.get("alice", "catalog", "k").value, { n: 1 });
  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.owners[0].namespaces[0].entries[0].value = { n: 999 };
  assert.throws(() => s2.restore(tampered), (e) => e.code === "INTEGRITY");
  assert.deepEqual(s2.get("alice", "catalog", "k").value, { n: 1 }); // atomic: unchanged
  const wrongKey = svc(c, { integrityKey: "other-key-0123456789" });
  assert.throws(() => wrongKey.restore(snap), (e) => e.code === "INTEGRITY");
});

test("snapshot without integrity key is honestly labeled forgeable", () => {
  const c = clock(); const s = svc(c);
  s.set("alice", "catalog", "k", 1, { ttlMs: 60_000 });
  const snap = s.snapshot();
  assert.equal(snap.integrity.forgeable, true);
  const s2 = svc(c);
  s2.restore(JSON.parse(JSON.stringify(snap)));
  assert.equal(s2.get("alice", "catalog", "k").value, 1);
});

test("audit: hash-chained, metadata-only (no raw keys/values)", () => {
  const c = clock(); const s = svc(c);
  s.set("alice", "catalog", "models", { secretish: "payload-value" }, { ttlMs: 60_000 });
  s.get("alice", "catalog", "models");
  s.invalidateKey("alice", "catalog", "models");
  const a = s.audit();
  assert.ok(a.entries.length >= 3);
  const blob = JSON.stringify(a);
  assert.ok(!blob.includes("models") && !blob.includes("payload-value") && !blob.includes("alice"));
  for (let i = 1; i < a.entries.length; i += 1) {
    assert.equal(a.entries[i].prev, a.entries[i - 1].hash);
  }
});

test("audit 0915: invalidation during load is not resurrected by loader", async () => {
  const s = new CacheService();
  let resolve;
  const p = s.getOrLoad("o1", "ns", "k1",
    () => new Promise((r) => { resolve = r; }), { ttlMs: 60000 });
  s.bumpGeneration("o1", "ns");
  resolve({ v: 1 });
  const loaded = await p;
  assert.equal(loaded.found, true); // caller still gets its loaded value
  assert.equal(s.get("o1", "ns", "k1").found, false); // but it is not cached
  let resolve2;
  const p2 = s.getOrLoad("o1", "ns", "k2",
    () => new Promise((r) => { resolve2 = r; }), { ttlMs: 60000 });
  s.set("o1", "ns", "k2", { v: "newer" }, { ttlMs: 60000 });
  resolve2({ v: "stale-loader" });
  await p2;
  assert.deepEqual(s.get("o1", "ns", "k2").value, { v: "newer" });
});

test("audit 0915: snapshot preserves empty-namespace generation; restore strict", () => {
  const s = new CacheService();
  s.bumpGeneration("o1", "ns"); s.bumpGeneration("o1", "ns");
  const restored = new CacheService();
  restored.restore(s.snapshot());
  assert.equal(restored.generation("o1", "ns"), 2);
  const snap = s.snapshot();
  snap.owners.push(structuredClone(snap.owners[0]));
  // checksum now stale: integrity must reject before any state swap
  assert.throws(() => new CacheService().restore(snap),
    (e) => e instanceof CacheError);
});

test("audit 0915: hanging loader times out; constructor inputs validated", async () => {
  const s = new CacheService({ loaderTimeoutMs: 20 });
  await assert.rejects(
    s.getOrLoad("o1", "ns", "k1", () => new Promise(() => {}), { ttlMs: 60000 }),
    (e) => e.code === "timeout" || /timeout/i.test(e.message));
  const ok = await s.getOrLoad("o1", "ns", "k1", async () => ({ v: 2 }), { ttlMs: 60000 });
  assert.equal(ok.found, true); // key not bricked by the hung load
  assert.throws(() => new CacheService({ limits: { maxEntriesPerOwner: -1 } }),
    (e) => e instanceof CacheError);
  assert.throws(() => new CacheService({ limits: { bogusLimit: 1 } }),
    (e) => e instanceof CacheError);
  assert.throws(() => new CacheService({ integrityKey: "short" }),
    (e) => e instanceof CacheError);
  assert.equal(cacheControlFor("private", null).header, "private, no-store");
});
