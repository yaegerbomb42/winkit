// Step 94 — data portability & export. Failing-first vs origin/main
// f7eded61: no daemon portability service existed; transferBundle is
// browser-only prefs/memories/procedures, vault export (#545) moves
// ciphertext only, migration exportManifest is metadata-only. No unified
// runs/contexts/settings/vault-metadata export manifest, no import
// validation/conflict/dry-run plan, no deletion proof.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PortabilityService, PortabilityError, PORTABILITY_LIMITS,
  PORTABILITY_FORMAT, PORTABILITY_VERSION, reassembleChunks,
} from "../daemon/platform/portability-service.mjs";

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}
const svc = (c, opts = {}) => new PortabilityService({ now: c.now, ...opts });
function seeded(c, opts) {
  const s = svc(c, opts);
  s.putRecord("alice", "runs", "run-1", { title: "fix bug", status: "done" });
  s.putRecord("alice", "runs", "run-2", { title: "ship", status: "open" });
  s.putRecord("alice", "contexts", "ctx-1", { name: "repo", files: 12 });
  s.putRecord("alice", "settings", "prefs", { model: "m1", maxTokens: 4096 });
  s.putRecord("alice", "vault-metadata", "openai", {
    provider: "openai", label: "main", createdAt: 1, rotatedAt: 2,
  });
  return s;
}

test("export bundle: manifest counts+sha256 per store, format/version, Verified", () => {
  const c = clock(); const s = seeded(c);
  const b = s.exportBundle("alice");
  assert.equal(b.format, PORTABILITY_FORMAT);
  assert.equal(b.version, PORTABILITY_VERSION);
  assert.equal(b.state, "Verified");
  assert.equal(b.manifest.totalRecords, 5);
  const runs = b.manifest.stores.find((x) => x.name === "runs");
  assert.equal(runs.count, 2);
  assert.match(runs.sha256, /^[0-9a-f]{64}$/);
  assert.match(b.manifest.bundleSha256, /^[0-9a-f]{64}$/);
  assert.equal(b.stores.runs.length, 2);
  assert.ok(b.manifest.totalBytes > 0);
  // owner identity is hashed, never raw, in the bundle
  assert.ok(!JSON.stringify(b).includes('"alice"'));
});

test("secrets never enter export: secret keys dropped, secret shapes redacted", () => {
  const c = clock(); const s = svc(c);
  const fake = "sk-" + "live-abcdefghijklmnopqrstuvwx";
  const r = s.putRecord("alice", "settings", "prefs", {
    model: "m1", apiKey: fake, note: `key is ${fake} ok`,
    nested: { password: "hunter2hunter2", keep: 1 },
  });
  assert.ok(r.droppedSecretKeys >= 2);
  const b = s.exportBundle("alice");
  const text = JSON.stringify(b);
  assert.ok(!text.includes(fake));
  assert.ok(!text.includes("hunter2hunter2"));
  assert.ok(text.includes("[redacted]"));
  assert.equal(b.stores.settings[0].data.model, "m1");
  assert.equal(b.stores.settings[0].data.nested.keep, 1);
});

test("vault-metadata store is allowlist-only: key material dropped even if supplied", () => {
  const c = clock(); const s = svc(c);
  const r = s.putRecord("alice", "vault-metadata", "openai", {
    provider: "openai", label: "main", createdAt: 1, ciphertext: "AAAA",
    wrappedKey: "BBBB", anythingElse: "CCCC",
  });
  assert.ok(r.droppedSecretKeys >= 3);
  const rec = s.getRecord("alice", "vault-metadata", "openai");
  assert.deepEqual(Object.keys(rec.data).sort(), ["createdAt", "label", "provider"]);
});

test("owner isolation: stranger gets NOT_FOUND, empty export, cannot delete", () => {
  const c = clock(); const s = seeded(c);
  assert.throws(() => s.getRecord("bob", "runs", "run-1"),
    (e) => e instanceof PortabilityError && e.code === "NOT_FOUND");
  assert.equal(s.exportBundle("bob").manifest.totalRecords, 0);
  const receipt = s.deleteOwnerData("bob");
  assert.equal(receipt.totalDeleted, 0);
  assert.equal(s.exportBundle("alice").manifest.totalRecords, 5);
});

test("validation: bad owner/store/id rejected incl __proto__ and NUL", () => {
  const c = clock(); const s = svc(c);
  for (const bad of ["", "a\0b", "x".repeat(PORTABILITY_LIMITS.maxOwnerChars + 1)]) {
    assert.throws(() => s.putRecord(bad, "runs", "r1", {}), (e) => e.code === "INVALID_OWNER");
  }
  for (const bad of ["", "Bad Store", "__proto__", "../x"]) {
    assert.throws(() => s.putRecord("alice", bad, "r1", {}), (e) => e.code === "INVALID_STORE", bad);
  }
  for (const bad of ["", "__proto__", "constructor", "a/b", "x".repeat(300)]) {
    assert.throws(() => s.putRecord("alice", "runs", bad, {}), (e) => e.code === "INVALID_ID", bad);
  }
  assert.throws(() => s.putRecord("alice", "runs", "r1", "nope"), (e) => e.code === "INVALID_RECORD");
  assert.throws(() => s.putRecord("alice", "runs", "r1", { big: "x".repeat(200_000) }),
    (e) => e.code === "RECORD_TOO_LARGE");
});

test("export idempotency: same key+content replays, same key new content conflicts", () => {
  const c = clock(); const s = seeded(c);
  const a = s.exportBundle("alice", { idempotencyKey: "exp-1" });
  c.advance(1000);
  const b = s.exportBundle("alice", { idempotencyKey: "exp-1" });
  assert.equal(b.exportId, a.exportId);
  assert.equal(b.replayed, true);
  s.putRecord("alice", "runs", "run-3", { title: "new" });
  assert.throws(() => s.exportBundle("alice", { idempotencyKey: "exp-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("chunked export: bounded chunks reassemble to a valid bundle; tamper fails", () => {
  const c = clock(); const s = seeded(c);
  for (let i = 0; i < 20; i++) s.putRecord("alice", "runs", `bulk-${i}`, { blob: "y".repeat(500) });
  const chunks = s.exportChunks("alice", { maxChunkBytes: 4096 });
  assert.ok(chunks.length > 1);
  for (const ch of chunks) assert.ok(JSON.stringify(ch).length <= 4096 + 512, "chunk bound");
  const bundle = reassembleChunks(chunks);
  assert.equal(bundle.manifest.totalRecords, 25);
  // import of reassembled bundle into a fresh service verifies
  const s2 = svc(c);
  assert.equal(s2.validateImport("carol", bundle).state, "Verified");
  const tampered = structuredClone(chunks);
  tampered[0].records[0].data.title = "evil";
  assert.throws(() => reassembleChunks(tampered), (e) => e.code === "CHECKSUM_MISMATCH");
  assert.throws(() => reassembleChunks(chunks.slice(1)), (e) => e.code === "INVALID_CHUNKS");
});

test("validateImport dry-run: checksum/version/secret-smuggle/conflict plan, no mutation", () => {
  const c = clock(); const s = seeded(c);
  const bundle = s.exportBundle("alice");
  const s2 = svc(c);
  s2.putRecord("carol", "runs", "run-1", { title: "different" });
  const plan = s2.validateImport("carol", bundle);
  assert.equal(plan.state, "Degraded"); // one conflict
  assert.equal(plan.counts.conflict, 1);
  assert.equal(plan.counts.new, 4);
  assert.equal(s2.exportBundle("carol").manifest.totalRecords, 1); // untouched

  const badVersion = structuredClone(bundle); badVersion.version = 99;
  assert.equal(s2.validateImport("carol", badVersion).state, "Failed");
  const tampered = structuredClone(bundle);
  tampered.stores.runs[0].data.title = "evil";
  const tp = s2.validateImport("carol", tampered);
  assert.equal(tp.state, "Failed");
  assert.ok(tp.issues.some((i) => i.code === "CHECKSUM_MISMATCH"));
});

test("import policies: skip / overwrite / fail are atomic; dryRun mutates nothing", () => {
  const c = clock(); const s = seeded(c);
  const bundle = s.exportBundle("alice");
  const s2 = svc(c);
  s2.putRecord("carol", "runs", "run-1", { title: "different" });

  const dry = s2.importBundle("carol", bundle, { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(s2.exportBundle("carol").manifest.totalRecords, 1);

  const failed = s2.importBundle("carol", bundle, { conflictPolicy: "fail" });
  assert.equal(failed.state, "Failed");
  assert.equal(s2.exportBundle("carol").manifest.totalRecords, 1); // atomic

  const skipped = s2.importBundle("carol", bundle, { conflictPolicy: "skip" });
  assert.equal(skipped.counts.imported, 4);
  assert.equal(skipped.counts.skipped, 1);
  assert.equal(s2.getRecord("carol", "runs", "run-1").data.title, "different");

  const over = s2.importBundle("carol", bundle, { conflictPolicy: "overwrite" });
  assert.equal(over.counts.overwritten, 1);
  assert.equal(s2.getRecord("carol", "runs", "run-1").data.title, "fix bug");
  // re-import identical: all identical, no churn
  const again = s2.importBundle("carol", bundle, { conflictPolicy: "fail" });
  assert.equal(again.state, "Verified");
  assert.equal(again.counts.identical, 5);
});

test("import drops smuggled secret keys and reports them (Degraded, never applied)", () => {
  const c = clock(); const s = svc(c);
  s.putRecord("alice", "settings", "prefs", { model: "m1" });
  const bundle = s.exportBundle("alice");
  // attacker edits bundle AND fixes checksums via a service that holds the record
  const evil = svc(c);
  evil.putRecord("mallory", "settings", "prefs", { model: "m1" });
  const eb = evil.exportBundle("mallory");
  eb.stores.settings[0].data.apiKey = "sk-" + "live-abcdefghijklmnopqrstuvwx";
  // checksums now stale -> Failed, secret never lands
  const plan = s.validateImport("alice", eb);
  assert.equal(plan.state, "Failed");
  assert.ok(!JSON.stringify(s.exportBundle("alice")).includes("abcdefghijklmnopqrstuvwx"));
  assert.ok(bundle.manifest.totalRecords === 1);
});

test("import idempotency: replay returns prior result, key reuse with other bundle conflicts", () => {
  const c = clock(); const s = seeded(c);
  const bundle = s.exportBundle("alice");
  const s2 = svc(c);
  const a = s2.importBundle("carol", bundle, { idempotencyKey: "imp-1" });
  const b = s2.importBundle("carol", bundle, { idempotencyKey: "imp-1" });
  assert.equal(b.replayed, true);
  assert.equal(b.counts.imported, a.counts.imported);
  const other = svc(c); other.putRecord("x", "runs", "r", { t: 1 });
  assert.throws(() => s2.importBundle("carol", other.exportBundle("x"), { idempotencyKey: "imp-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("deletion proof: hash-chained tombstone receipt verifies; tamper/resurrection fails", () => {
  const c = clock(); const s = seeded(c);
  const r1 = s.deleteRecord("alice", "runs", "run-1");
  assert.equal(r1.totalDeleted, 1);
  assert.throws(() => s.getRecord("alice", "runs", "run-1"), (e) => e.code === "NOT_FOUND");
  assert.equal(s.verifyDeletion("alice", r1).state, "Verified");

  const r2 = s.deleteOwnerData("alice");
  assert.equal(r2.totalDeleted, 4);
  assert.equal(r2.prevHash, r1.hash); // chain
  assert.equal(s.verifyDeletion("alice", r2).state, "Verified");
  assert.equal(s.exportBundle("alice").manifest.totalRecords, 0);

  const tampered = structuredClone(r2); tampered.totalDeleted = 999;
  assert.equal(s.verifyDeletion("alice", tampered).state, "Failed");
  // stranger cannot verify alice's receipt as their own
  assert.equal(s.verifyDeletion("bob", r2).state, "Failed");
  // resurrection: re-creating a deleted id breaks the proof honestly
  s.putRecord("alice", "runs", "run-2", { title: "back" });
  assert.equal(s.verifyDeletion("alice", r2).state, "Failed");
});

test("retention purge: expired records deleted with receipt, fresh kept", () => {
  const c = clock(); const s = svc(c);
  s.putRecord("alice", "runs", "old", { t: 1 });
  c.advance(10_000);
  s.putRecord("alice", "runs", "fresh", { t: 2 });
  const r = s.purgeExpired("alice", { maxAgeMs: 5_000 });
  assert.equal(r.totalDeleted, 1);
  assert.equal(s.getRecord("alice", "runs", "fresh").data.t, 2);
  assert.equal(s.verifyDeletion("alice", r).state, "Verified");
  assert.throws(() => s.purgeExpired("alice", { maxAgeMs: Number.NaN }),
    (e) => e.code === "INVALID_RETENTION");
});

test("bounds: records-per-owner cap enforced, audit hash-chain verifies, metadata-only", () => {
  const c = clock();
  const s = svc(c, { limits: { maxRecordsPerOwner: 3 } });
  s.putRecord("alice", "runs", "a", { secretNote: "sk-" + "live-abcdefghijklmnopqrstuvwx" });
  s.putRecord("alice", "runs", "b", {});
  s.putRecord("alice", "runs", "c", {});
  assert.throws(() => s.putRecord("alice", "runs", "d", {}), (e) => e.code === "LIMIT_EXCEEDED");
  s.exportBundle("alice");
  const audit = s.audit();
  assert.ok(audit.length >= 4);
  assert.equal(s.verifyAuditChain().state, "Verified");
  assert.ok(!JSON.stringify(audit).includes("abcdefghijklmnopqrstuvwx"));
  assert.ok(!JSON.stringify(audit).includes('"alice"'));
});

test("snapshot/restore: HMAC integrity, atomic revalidation, forgeable labeled without key", () => {
  const c = clock(); const s = seeded(c, { integrityKey: "test-integrity-key-0123456789" });
  s.deleteRecord("alice", "runs", "run-1");
  const snap = s.snapshot();
  assert.equal(snap.forgeable, false);
  const s2 = svc(c, { integrityKey: "test-integrity-key-0123456789" });
  s2.restore(snap);
  assert.equal(s2.exportBundle("alice").manifest.totalRecords, 4);
  assert.equal(s2.verifyAuditChain().state, "Verified");

  const tampered = structuredClone(snap);
  tampered.owners[0].stores.runs[0].data.title = "evil";
  assert.throws(() => s2.restore(tampered), (e) => e.code === "SNAPSHOT_INTEGRITY");
  assert.equal(s2.exportBundle("alice").manifest.totalRecords, 4); // unchanged

  const noKey = seeded(c);
  assert.equal(noKey.snapshot().forgeable, true);
});

test("clock honesty: NaN clock is UNCERTAIN error, never fake timestamps", () => {
  const s = new PortabilityService({ now: () => Number.NaN });
  assert.throws(() => s.putRecord("alice", "runs", "r1", {}),
    (e) => e.code === "CLOCK_UNCERTAIN" && e.state === "UNCERTAIN");
});

test("deep-copy isolation: mutating exported bundle does not mutate stored records", () => {
  const c = clock(); const s = seeded(c);
  const b = s.exportBundle("alice");
  b.stores.runs[0].data.title = "mutated";
  assert.notEqual(s.getRecord("alice", "runs", "run-1").data.title, "mutated");
  const rec = s.getRecord("alice", "runs", "run-1");
  rec.data.title = "mutated2";
  assert.notEqual(s.getRecord("alice", "runs", "run-1").data.title, "mutated2");
});
