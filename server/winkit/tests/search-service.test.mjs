// Step 86 — search & indexing core. Failing-first vs origin/main 0e08dd43:
// grep searchService/fullText/invertedIndex/vectorSearch/bm25 in
// server/winkit/daemon + tests = 0 hits; no owner-scoped index existed.
import test from "node:test";
import assert from "node:assert/strict";
import { SearchService, SearchError, SEARCH_LIMITS } from "../daemon/platform/search-service.mjs";

const svc = (opts) => new SearchService({ now: () => 1_700_000_000_000, ...opts });
const doc = (id, body, extra = {}) => ({ id, kind: "context", title: id, body, ...extra });

test("index + search: BM25 ranking, deterministic tie-break by id", () => {
  const s = svc();
  s.index("alice", doc("b-doc", "apple banana apple"));
  s.index("alice", doc("a-doc", "apple banana apple"));
  s.index("alice", doc("c-doc", "banana cherry"));
  const r = s.search("alice", "apple");
  assert.deepEqual(r.results.map((x) => x.id), ["a-doc", "b-doc"]);
  assert.equal(r.total, 2);
  assert.ok(r.results[0].score > 0);
  assert.equal(r.results[0].indexVersion, r.indexVersion);
});

test("owner isolation: stranger sees nothing, NOT_FOUND identical to missing", () => {
  const s = svc();
  s.index("alice", doc("secret-plan", "launch codes alpha"));
  assert.equal(s.search("bob", "launch").total, 0);
  assert.equal(s.search("bob", "alpha").results.length, 0);
  const e1 = (() => { try { s.get("bob", "secret-plan"); } catch (e) { return e; } })();
  const e2 = (() => { try { s.get("bob", "nope"); } catch (e) { return e; } })();
  assert.equal(e1.code, "NOT_FOUND");
  assert.equal(e1.message, e2.message);
  assert.throws(() => s.remove("bob", "secret-plan"), (e) => e.code === "NOT_FOUND");
  assert.equal(s.search("alice", "launch").total, 1); // untouched
});

test("incremental update/delete + tombstone + idempotent re-index by hash", () => {
  const s = svc();
  const r1 = s.index("alice", doc("d1", "red fox jumps"));
  const r2 = s.index("alice", doc("d1", "red fox jumps"));
  assert.equal(r2.status, "unchanged");
  assert.equal(r2.indexVersion, r1.indexVersion);
  const r3 = s.index("alice", doc("d1", "blue whale swims"));
  assert.equal(r3.status, "updated");
  assert.equal(s.search("alice", "fox").total, 0);
  assert.equal(s.search("alice", "whale").total, 1);
  s.remove("alice", "d1");
  assert.equal(s.search("alice", "whale").total, 0);
  assert.throws(() => s.get("alice", "d1"), (e) => e.code === "NOT_FOUND");
  s.index("alice", doc("d1", "whale returns")); // re-index clears tombstone
  assert.equal(s.search("alice", "whale").total, 1);
});

test("phrase and prefix queries, kind filter", () => {
  const s = svc();
  s.index("alice", doc("p1", "the quick brown fox"));
  s.index("alice", doc("p2", "quick fox brown", { kind: "template" }));
  s.index("alice", doc("p3", "quickness training"));
  assert.deepEqual(s.search("alice", '"quick brown"').results.map((x) => x.id), ["p1"]);
  assert.equal(s.search("alice", "quick*").total, 3);
  assert.deepEqual(s.search("alice", "quick", { kinds: ["template"] }).results.map((x) => x.id), ["p2"]);
});

test("secret screening: secret-shaped content redacted, not indexed verbatim", () => {
  const s = svc();
  const secret = "sk-" + "A".repeat(40);
  s.index("alice", doc("s1", `my key is ${secret} remember this`));
  const got = s.get("alice", "s1");
  assert.ok(!got.body.includes(secret));
  assert.ok(got.body.includes("[redacted]"));
  const r = s.search("alice", "remember");
  assert.ok(!r.results[0].snippet.includes(secret));
  assert.equal(s.search("alice", secret.toLowerCase()).total, 0);
});

test("bounds: doc truncation counted, query caps, no user regex", () => {
  const s = svc();
  const big = "word ".repeat(SEARCH_LIMITS.maxDocTokens + 500);
  const r = s.index("alice", doc("big", big));
  assert.ok(r.truncatedTokens >= 500);
  assert.throws(() => s.search("alice", "x".repeat(SEARCH_LIMITS.maxQueryChars + 1)),
    (e) => e.code === "LIMIT");
  assert.throws(() => s.search("alice", Array(100).fill("term").join(" ")),
    (e) => e.code === "LIMIT");
  assert.equal(s.search("alice", "(a+)+$").total, 0); // literal, ReDoS-safe
  assert.throws(() => s.index("alice", doc("__proto__", "x")), (e) => e.code === "VALIDATION");
  assert.throws(() => s.index("alice", doc("d", "x", { kind: "nope" })), (e) => e.code === "VALIDATION");
});

test("pagination honesty: total + truncated flag", () => {
  const s = svc();
  for (let i = 0; i < 10; i++) s.index("alice", doc("d" + i, "common token " + i));
  const page = s.search("alice", "common", { limit: 3, offset: 3 });
  assert.equal(page.total, 10);
  assert.equal(page.results.length, 3);
  assert.equal(page.truncated, true);
  const last = s.search("alice", "common", { limit: 3, offset: 9 });
  assert.equal(last.results.length, 1);
  assert.equal(last.truncated, false);
});

test("vector search: cosine, dimension check, hybrid disclosed scores", () => {
  const s = svc();
  s.index("alice", doc("v1", "cats and dogs", { embedding: [1, 0, 0] }));
  s.index("alice", doc("v2", "stocks and bonds", { embedding: [0, 1, 0] }));
  s.index("alice", doc("v3", "cats finance", { embedding: [0.7, 0.7, 0] }));
  const r = s.searchVector("alice", [1, 0, 0]);
  assert.equal(r.results[0].id, "v1");
  assert.ok(Math.abs(r.results[0].vectorScore - 1) < 1e-9);
  assert.throws(() => s.searchVector("alice", [1, 0]), (e) => e.code === "VALIDATION");
  assert.throws(() => s.index("alice", doc("bad", "x", { embedding: [NaN, 0, 0] })),
    (e) => e.code === "VALIDATION");
  const h = s.searchHybrid("alice", { query: "cats", embedding: [0, 1, 0] });
  assert.ok(h.results.length >= 2);
  for (const x of h.results) {
    assert.equal(typeof x.textScore, "number");
    assert.equal(typeof x.vectorScore, "number");
  }
  assert.equal(s.searchVector("bob", [1, 0, 0]).total, 0); // isolation
});

test("freshness label: indexedAt + stale flag", () => {
  let t = 1_000_000;
  const s = new SearchService({ now: () => t });
  s.index("alice", doc("f1", "freshness check"));
  t += 10_000;
  const r = s.search("alice", "freshness", { staleAfterMs: 5_000 });
  assert.equal(r.results[0].indexedAt, 1_000_000);
  assert.equal(r.results[0].stale, true);
  assert.equal(s.search("alice", "freshness", { staleAfterMs: 60_000 }).results[0].stale, false);
});

test("snapshot/restore: round-trip, tamper rejected, re-redaction", () => {
  const s = svc({ integrityKey: "test-key-0123456789" });
  s.index("alice", doc("d1", "alpha beta", { embedding: [1, 2] }));
  s.index("bob", doc("d2", "gamma delta"));
  const snap = s.snapshot();
  const s2 = svc({ integrityKey: "test-key-0123456789" });
  s2.restore(snap);
  assert.equal(s2.search("alice", "alpha").total, 1);
  assert.equal(s2.search("alice", "gamma").total, 0);
  assert.equal(s2.searchVector("alice", [1, 2]).total, 1);
  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.owners[0].docs[0].body = "injected term";
  assert.throws(() => svc({ integrityKey: "test-key-0123456789" }).restore(tampered),
    (e) => e.code === "INTEGRITY");
  assert.throws(() => svc({ integrityKey: "wrong-key-0123456789" }).restore(snap),
    (e) => e.code === "INTEGRITY");
});

test("audit: hash-chained, metadata only, no query text", () => {
  const s = svc();
  s.index("alice", doc("d1", "audit trail words"));
  s.search("alice", "trail");
  const audit = s.getAudit("alice");
  assert.ok(audit.length >= 2);
  assert.ok(!JSON.stringify(audit).includes("trail"));
  assert.equal(s.verifyAudit("alice"), true);
  assert.deepEqual(s.getAudit("bob"), []);
});

test("hostile input: deep nesting, non-strings, capacity", () => {
  const s = svc();
  assert.throws(() => s.index("alice", { id: "x", kind: "context", title: {}, body: [] }),
    (e) => e instanceof SearchError);
  assert.throws(() => s.index("", doc("d", "x")), (e) => e.code === "VALIDATION");
  assert.throws(() => s.search("alice", 42), (e) => e.code === "VALIDATION");
  assert.equal(s.search("alice", "").total, 0);
  assert.equal(s.search("nobody", "anything").total, 0);
});

test("audit 0915: title terms searchable, unicode tokenized", () => {
  const s = new SearchService();
  s.index("o1", { id: "d1", title: "Zebra handbook", body: "plain body text" });
  assert.equal(s.search("o1", "zebra").total, 1);
  s.index("o1", { id: "d2", title: "Café notes", body: "résumé über alles" });
  assert.equal(s.search("o1", "café").total, 1);
  assert.equal(s.search("o1", "résumé").total, 1);
  s.remove("o1", "d1");
  assert.equal(s.search("o1", "zebra").total, 0);
});

test("audit 0915: embedding dimension enforced at index, not query-bricking", () => {
  const s = new SearchService();
  s.index("o1", { id: "d1", body: "vector doc", embedding: [1, 0] });
  assert.throws(() => s.index("o1", { id: "d2", body: "other", embedding: [1, 0, 0] }),
    (e) => e instanceof SearchError && e.code === "VALIDATION");
  assert.equal(s.searchVector("o1", [1, 0]).total, 1);
  s.remove("o1", "d1");
  s.index("o1", { id: "d2", body: "other", embedding: [1, 0, 0] });
  assert.equal(s.searchVector("o1", [1, 0, 0]).total, 1);
});

test("audit 0915: snapshot does not alias embeddings, audit survives restore", () => {
  const s = new SearchService();
  s.index("o1", { id: "d1", body: "vector doc", embedding: [1, 0] });
  const snap = s.snapshot();
  snap.owners[0].docs[0].embedding[0] = 999;
  assert.equal(s.searchVector("o1", [1, 0]).results[0].score, 1);
  const snap2 = s.snapshot();
  const restored = new SearchService();
  restored.restore(snap2);
  assert.ok(restored.getAudit("o1").length >= 1);
  assert.equal(restored.verifyAudit("o1"), true);
});

test("audit 0915: hybrid missing modality scores zero, invalid kinds/clock/key rejected", () => {
  const s = new SearchService();
  s.index("o1", { id: "d1", body: "alpha alpha alpha" });
  const out = s.searchHybrid("o1", { query: "alpha", embedding: [1, 0] });
  assert.equal(out.results[0].vectorScore, 0);
  assert.equal(out.results[0].score, 0.5); // textWeight*normText/(sum), no free 0.25
  assert.throws(() => s.search("o1", "alpha", { kinds: ["bogus"] }),
    (e) => e instanceof SearchError && e.code === "VALIDATION");
  assert.throws(() => new SearchService({ integrityKey: "short" }),
    (e) => e instanceof SearchError);
  const nan = new SearchService({ now: () => NaN });
  assert.throws(() => nan.index("o1", { id: "d", body: "x" }),
    (e) => e instanceof SearchError);
});
