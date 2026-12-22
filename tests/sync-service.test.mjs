/* Step 75 sync service core: E2E-encrypted opaque-blob sync.
   Failing-first: server/winkit/daemon/platform/sync-service.mjs did not
   exist before this lane (settings/contexts/history were device-local).
   Run: node --test tests/sync-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { SyncService, SyncError, SYNC_LIMITS } from "../server/winkit/daemon/platform/sync-service.mjs";

const sha = (b64) => createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
const blob = (s) => Buffer.from(s).toString("base64");
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof SyncError, String(e)); return e.code; } assert.fail("expected throw"); };
function svc() { let t = 1700000000000; return new SyncService({ now: () => t++ }); }
function dev(s, acct = "alice", id = "mac") { return s.registerDevice(acct, { deviceId: id, label: id }); }
function put(s, over = {}) {
  const ciphertext = over.ciphertext ?? blob("ciphertext-v1");
  return s.put("alice", { deviceId: "mac", collection: "settings", recordId: "prefs",
    ciphertext, sha256: sha(ciphertext), baseVersion: 0, idempotencyKey: "k1", ...over });
}

test("limits frozen; device registration scoped + bounded", () => {
  assert.ok(Object.isFrozen(SYNC_LIMITS));
  const s = svc(); dev(s);
  assert.equal(code(() => dev(s)), "device_exists");
  assert.equal(code(() => s.registerDevice("alice", { deviceId: "../evil" })), "invalid_device");
  assert.equal(code(() => s.registerDevice("", { deviceId: "x" })), "invalid_account");
  assert.equal(s.listDevices("bob").length, 0);
  assert.equal(s.listDevices("alice")[0].deviceId, "mac");
});

test("put/get roundtrip: opaque ciphertext, version+seq advance, hash verified", () => {
  const s = svc(); dev(s);
  const r = put(s);
  assert.equal(r.version, 1); assert.equal(r.seq, 1); assert.equal(r.duplicate, false);
  const got = s.get("alice", "settings", "prefs");
  assert.equal(got.ciphertext, blob("ciphertext-v1")); assert.equal(got.version, 1);
  assert.equal(s.get("bob", "settings", "prefs"), null); // account isolation
  assert.equal(code(() => put(s, { sha256: "0".repeat(64), idempotencyKey: "k2", baseVersion: 1 })), "hash_mismatch");
  assert.equal(code(() => put(s, { deviceId: "ghost", idempotencyKey: "k3", baseVersion: 1 })), "unknown_device");
  assert.equal(code(() => put(s, { collection: "secrets", idempotencyKey: "k4", baseVersion: 1 })), "invalid_collection");
});

test("CAS conflict: stale baseVersion refused, current version named, no overwrite", () => {
  const s = svc(); dev(s); dev(s, "alice", "phone");
  put(s);
  const c2 = blob("ciphertext-v2");
  assert.equal(code(() => put(s, { deviceId: "phone", ciphertext: c2, sha256: sha(c2), baseVersion: 0, idempotencyKey: "k2" })), "version_conflict");
  assert.equal(s.get("alice", "settings", "prefs").ciphertext, blob("ciphertext-v1"));
  const ok = put(s, { deviceId: "phone", ciphertext: c2, sha256: sha(c2), baseVersion: 1, idempotencyKey: "k3" });
  assert.equal(ok.version, 2);
});

test("idempotency: same key+payload replays result, same key different payload refused", () => {
  const s = svc(); dev(s);
  const a = put(s); const b = put(s);
  assert.equal(b.duplicate, true); assert.equal(b.version, a.version); assert.equal(b.seq, a.seq);
  const c2 = blob("other");
  assert.equal(code(() => put(s, { ciphertext: c2, sha256: sha(c2) })), "idempotency_conflict");
});

test("delta pull since cursor: ordered, bounded page, tombstones included", () => {
  const s = svc(); dev(s);
  put(s);
  const c2 = blob("hist");
  s.put("alice", { deviceId: "mac", collection: "history", recordId: "h1", ciphertext: c2, sha256: sha(c2), baseVersion: 0, idempotencyKey: "k2" });
  s.remove("alice", { deviceId: "mac", collection: "settings", recordId: "prefs", baseVersion: 1, idempotencyKey: "k3" });
  // Latest-state semantics: prefs put(seq1)+remove(seq3) coalesce to the
  // tombstone; a lagging client needs final state, not intermediates.
  const page = s.pull("alice", { sinceSeq: 0, limit: 1 });
  assert.equal(page.changes.length, 1); assert.equal(page.hasMore, true); assert.equal(page.nextSeq, 2);
  const rest = s.pull("alice", { sinceSeq: page.nextSeq });
  assert.equal(rest.changes.length, 1); assert.equal(rest.changes[0].deleted, true);
  assert.equal(rest.changes[0].ciphertext, null);
  assert.equal(s.get("alice", "settings", "prefs").deleted, true);
  assert.equal(code(() => s.pull("alice", { sinceSeq: -1 })), "invalid_cursor");
  assert.equal(code(() => s.pull("alice", { sinceSeq: 999 })), "cursor_ahead");
});

test("bounds: oversized blob, record cap, proto ids refused", () => {
  const s = svc(); dev(s);
  const big = Buffer.alloc(SYNC_LIMITS.maxBlobBytes + 1).toString("base64");
  assert.equal(code(() => put(s, { ciphertext: big, sha256: sha(big) })), "blob_too_large");
  assert.equal(code(() => put(s, { recordId: "__proto__", idempotencyKey: "kp" })), "invalid_record");
  assert.equal(code(() => put(s, { ciphertext: "!!!not-base64!!!", sha256: "0".repeat(64), idempotencyKey: "kb" })), "invalid_ciphertext");
});

test("device revoke blocks writes; audit chain verifies and holds no ciphertext", () => {
  const s = svc(); dev(s); put(s);
  s.revokeDevice("alice", "mac");
  const c2 = blob("v2");
  assert.equal(code(() => put(s, { ciphertext: c2, sha256: sha(c2), baseVersion: 1, idempotencyKey: "k2" })), "device_revoked");
  const audit = s.auditLog("alice");
  assert.ok(audit.length >= 3);
  assert.equal(s.verifyAudit("alice"), true);
  assert.ok(!JSON.stringify(audit).includes(blob("ciphertext-v1")));
});

test("snapshot/restore roundtrip with integrity; tamper refused", () => {
  const s = svc(); dev(s); put(s);
  const snap = s.snapshot("alice");
  const s2 = svc(); s2.restore("alice", snap);
  assert.equal(s2.get("alice", "settings", "prefs").version, 1);
  assert.equal(s2.pull("alice", { sinceSeq: 0 }).changes.length, 1);
  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.records[0].version = 99;
  assert.equal(code(() => svc().restore("alice", tampered)), "snapshot_integrity");
  assert.equal(code(() => svc().restore("bob", snap)), "snapshot_account");
});
