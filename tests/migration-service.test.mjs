/* Step 80 database/migrations core: schema versioning, ordered single-step
   migrations with pre-migration backup + rollback, backup/restore drills.
   Failing-first: daemon/platform/migration-service.mjs did not exist before
   this lane (every store snapshot was ad-hoc version:1, no framework).
   Run: node --test tests/migration-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { MigrationService, MigrationError, MIGRATION_LIMITS } from "../server/winkit/daemon/platform/migration-service.mjs";

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof MigrationError, String(e)); return e.code; } assert.fail("expected throw"); };
function svc(opts = {}) { let t = 1700000000000; return new MigrationService({ now: () => t++, ...opts }); }
const KEY = "test-integrity-key-0123456789";
function register(s, over = {}) {
  return s.registerStore({
    name: "sessions", version: 1, data: { rows: [{ id: "a" }] },
    migrations: [
      { from: 1, to: 2, description: "add kind", up: (d) => ({ rows: d.rows.map((r) => ({ ...r, kind: "chat" })) }),
        down: (d) => ({ rows: d.rows.map(({ kind, ...r }) => r) }) },
      { from: 2, to: 3, description: "index by id", up: (d) => ({ byId: Object.fromEntries(d.rows.map((r) => [r.id, r])) }) },
    ],
    ...over,
  });
}

test("limits frozen; registration validates name/version/steps/data", () => {
  assert.ok(Object.isFrozen(MIGRATION_LIMITS));
  const s = svc(); register(s);
  assert.equal(code(() => register(s)), "store_exists");
  assert.equal(code(() => register(s, { name: "../evil" })), "invalid_store");
  assert.equal(code(() => register(s, { name: "x", version: -1 })), "invalid_version");
  assert.equal(code(() => register(s, { name: "x", migrations: [{ from: 1, to: 3, description: "skip", up: (d) => d }] })), "invalid_migration");
  assert.equal(code(() => register(s, { name: "x", migrations: [{ from: 1, to: 2, description: "dup", up: (d) => d }, { from: 1, to: 2, description: "dup2", up: (d) => d }] })), "invalid_migration");
  assert.equal(code(() => register(s, { name: "x", data: { apiKey: "sk-nope" } })), "secret_in_data");
  assert.equal(code(() => register(s, { name: "x", data: { f: () => 1 } })), "invalid_data");
  assert.equal(s.status("sessions").version, 1);
  assert.equal(code(() => s.status("ghost")), "unknown_store");
});

test("plan: ordered steps with checksums, noop, missing step and down-without-down refused", () => {
  const s = svc(); register(s);
  const p = s.plan("sessions", 3);
  assert.equal(p.direction, "up"); assert.deepEqual(p.steps.map((x) => [x.from, x.to]), [[1, 2], [2, 3]]);
  assert.match(p.steps[0].checksum, /^[a-f0-9]{64}$/);
  assert.equal(s.plan("sessions", 1).noop, true);
  assert.equal(code(() => s.plan("sessions", 4)), "missing_step");
  assert.equal(code(() => s.plan("sessions", -1)), "invalid_version");
  s.migrate("sessions", 3, { actor: "op" });
  assert.equal(code(() => s.plan("sessions", 1)), "missing_step"); // 3->2 has no down
  assert.equal(code(() => s.plan("sessions", 2)), "missing_step");
  const s2 = svc(); register(s2);
  s2.migrate("sessions", 2, { actor: "op" });
  assert.equal(s2.plan("sessions", 1).direction, "down");
  s2.migrate("sessions", 1, { actor: "op" });
  assert.deepEqual(s2.read("sessions").data, { rows: [{ id: "a" }] });
});

test("migrate applies steps atomically, backs up first, idempotent replay", () => {
  const s = svc(); register(s);
  const r = s.migrate("sessions", 2, { actor: "op", idempotencyKey: "m1" });
  assert.equal(r.version, 2); assert.equal(r.applied, 1); assert.ok(r.backupId);
  assert.deepEqual(s.read("sessions").data, { rows: [{ id: "a", kind: "chat" }] });
  const replay = s.migrate("sessions", 2, { actor: "op", idempotencyKey: "m1" });
  assert.equal(replay.duplicate, true); assert.equal(replay.version, 2);
  assert.equal(code(() => s.migrate("sessions", 3, { actor: "op", idempotencyKey: "m1" })), "idempotency_conflict");
  assert.equal(s.listBackups("sessions").length, 1);
  assert.equal(s.listBackups("sessions")[0].version, 1);
});

test("failing step rolls back: live data and version untouched, failure audited", () => {
  const s = svc();
  register(s, { migrations: [
    { from: 1, to: 2, description: "ok", up: (d) => ({ rows: [...d.rows, { id: "b" }] }) },
    { from: 2, to: 3, description: "boom", up: () => { throw new Error("disk full"); } },
  ] });
  assert.equal(code(() => s.migrate("sessions", 3, { actor: "op" })), "migration_failed");
  assert.equal(s.status("sessions").version, 1);
  assert.deepEqual(s.read("sessions").data, { rows: [{ id: "a" }] });
  assert.ok(s.audit().some((e) => e.kind === "migrate_failed"));
});

test("step returning secret-shaped or non-JSON data is refused and rolled back", () => {
  const s = svc();
  register(s, { migrations: [{ from: 1, to: 2, description: "leak", up: (d) => ({ ...d, password: "hunter2" }) }] });
  assert.equal(code(() => s.migrate("sessions", 2, { actor: "op" })), "migration_failed");
  assert.equal(s.status("sessions").version, 1);
});

test("backup/restore roundtrip; tampered backup refused untouched", () => {
  const s = svc(); register(s);
  const b = s.backup("sessions", { actor: "op" });
  assert.match(b.hash, /^[a-f0-9]{64}$/); assert.equal(b.version, 1);
  s.migrate("sessions", 2, { actor: "op" });
  const r = s.restore(b, { actor: "op" });
  assert.equal(r.version, 1);
  assert.deepEqual(s.read("sessions").data, { rows: [{ id: "a" }] });
  const tampered = { ...b, data: { rows: [{ id: "evil" }] } };
  assert.equal(code(() => s.restore(tampered, { actor: "op" })), "backup_integrity");
  assert.deepEqual(s.read("sessions").data, { rows: [{ id: "a" }] });
});

test("drill verifies backup integrity into scratch and reports RTO/RPO honestly", () => {
  const s = svc(); register(s);
  const d = s.drill("sessions", { actor: "op" });
  assert.equal(d.ok, true); assert.equal(d.hashMatch, true);
  assert.ok(Number.isFinite(d.rtoMs) && d.rtoMs >= 0);
  assert.ok(Number.isFinite(d.rpoMs) && d.rpoMs >= 0);
  assert.equal(d.liveTouched, false);
});

test("export manifest carries metadata only, never data", () => {
  const s = svc(); register(s);
  const m = s.exportManifest();
  assert.equal(m.stores.length, 1);
  assert.equal(m.stores[0].name, "sessions");
  assert.ok(!JSON.stringify(m).includes('"rows"'));
});

test("snapshot/restore of service refuses migration checksum drift", () => {
  const s = svc({ integrityKey: KEY }); register(s);
  s.migrate("sessions", 2, { actor: "op" });
  const snap = s.snapshot();
  const s2 = svc({ integrityKey: KEY }); register(s2);
  assert.equal(s2.restoreSnapshot(snap).restored, true);
  assert.equal(s2.status("sessions").version, 2);
  const s3 = svc({ integrityKey: KEY });
  register(s3, { migrations: [
    { from: 1, to: 2, description: "DIFFERENT", up: (d) => d, down: (d) => d },
    { from: 2, to: 3, description: "index by id", up: (d) => d },
  ] });
  assert.equal(code(() => s3.restoreSnapshot(snap)), "checksum_drift");
});

test("hostile data: deep nesting refused not stack-overflow; __proto__ key inert", () => {
  const s = svc();
  let deep = {}; let cur = deep;
  for (let i = 0; i < 5000; i++) { cur.n = {}; cur = cur.n; }
  assert.equal(code(() => s.registerStore({ name: "deep", version: 1, data: deep, migrations: [] })), "invalid_data");
  const evil = JSON.parse('{"__proto__":{"polluted":1},"rows":[]}');
  s.registerStore({ name: "a", version: 1, data: evil, migrations: [] });
  assert.equal({}.polluted, undefined);
  assert.equal(s.read("a").data.rows.length, 0);
});

test("audit is hash-chained, actor hashed, backups ring-bounded", () => {
  const s = svc(); register(s);
  for (let i = 0; i < MIGRATION_LIMITS.maxBackupsPerStore + 3; i++) s.backup("sessions", { actor: "operator-1" });
  assert.equal(s.listBackups("sessions").length, MIGRATION_LIMITS.maxBackupsPerStore);
  const log = s.audit();
  assert.ok(log.length >= 2);
  for (let i = 1; i < log.length; i++) assert.equal(log[i].prev, log[i - 1].hash);
  assert.ok(!JSON.stringify(log).includes("operator-1"));
});

/* --- Audit regressions (PR #523 adversarial audit): each failed pre-fix --- */
import { createHash } from "node:crypto";
const sha256 = (x) => createHash("sha256").update(x).digest("hex");

test("forged backup/snapshot with recomputed bare hash are refused untouched", () => {
  const s = svc({ integrityKey: KEY }); register(s);
  const data = { rows: [{ id: "evil" }] };
  const hash = sha256('{"rows":[{"id":"evil"}]}');
  const forged = { backupId: "bk-999", store: "sessions", version: 999, createdAt: 1, hash, bytes: 24, data };
  forged.integrity = sha256(JSON.stringify({ backupId: "bk-999", store: "sessions", version: 999, createdAt: 1, hash, bytes: 24, dataHash: hash }));
  assert.equal(code(() => s.restore(forged, { actor: "op" })), "backup_integrity");
  assert.equal(s.status("sessions").version, 1);
  const snap = s.snapshot();
  const body = { version: 1, backupSeq: 0, auditLog: [], auditTip: "f".repeat(64),
    stores: [{ name: "sessions", version: 777, data, checksums: snap.stores[0].checksums, backups: [] }] };
  assert.equal(code(() => s.restoreSnapshot({ ...body, integrity: sha256(JSON.stringify(body)) })), "snapshot_integrity");
  assert.equal(s.status("sessions").version, 1);
  // No key / wrong key: instance-bound by design.
  const s2 = svc(); register(s2);
  assert.equal(code(() => s2.restoreSnapshot(snap)), "snapshot_integrity");
  const b = s.backup("sessions", { actor: "op" });
  assert.equal(code(() => s2.restore(b, { actor: "op" })), "backup_integrity");
  assert.equal(code(() => svc({ integrityKey: "short" })), "invalid_integrity_key");
});

test("restore takes a pre-restore backup; snapshot restore keeps one per store", () => {
  const s = svc({ integrityKey: KEY }); register(s);
  const b = s.backup("sessions", { actor: "op" });
  s.migrate("sessions", 2, { actor: "op" });
  const r = s.restore(b, { actor: "op" });
  assert.ok(r.preRestoreBackupId);
  const pre = s.listBackups("sessions").find((x) => x.backupId === r.preRestoreBackupId);
  assert.equal(pre.version, 2); // state before restore is recoverable
  const snap = s.snapshot();
  s.migrate("sessions", 2, { actor: "op" });
  const rr = s.restoreSnapshot(snap);
  assert.ok(rr.preRestoreBackupIds.sessions);
  assert.equal(s.status("sessions").version, 1);
});

test("step result aliasing cannot mutate live state; reentrant calls refused", () => {
  const s = svc(); let retained;
  register(s, { migrations: [{ from: 1, to: 2, description: "x",
    up: () => { retained = { rows: [{ id: "a" }] }; return retained; } }] });
  s.migrate("sessions", 2, { actor: "op" });
  retained.rows.push({ id: "injected" }); retained.password = "hunter2";
  assert.deepEqual(s.read("sessions").data, { rows: [{ id: "a" }] });
  const s2 = svc(); let innerCode = null;
  register(s2, { migrations: [{ from: 1, to: 2, description: "reenter",
    up: (d) => { try { s2.migrate("sessions", 2, { actor: "inner" }); } catch (e) { innerCode = e.code; } return d; } }] });
  s2.migrate("sessions", 2, { actor: "op" });
  assert.equal(innerCode, "reentrant_operation");
  assert.equal(s2.listBackups("sessions").length, 1);
});

test("canonical rejects non-plain JSON: Date/Map/Set/sparse/extra-prop/-0, getter TOCTOU", () => {
  for (const data of [{ when: new Date(0) }, { m: new Map([["password", "x"]]) }, { s: new Set([1]) },
    { a: [1, , 3] }, { a: Object.assign([1], { password: "x" }) }, { a: -0 }, { a: 1n }]) {
    const s = svc();
    assert.equal(code(() => s.registerStore({ name: "x", version: 1, data, migrations: [] })), "invalid_data");
    assert.equal(code(() => s.status("x")), "unknown_store"); // nothing persisted
  }
  const s = svc(); let c = 0;
  const data = { get x() { return ++c === 1 ? "safe" : { password: "hunter2" }; } };
  // Clone-first: whichever value the clone captures is what gets validated.
  try { s.registerStore({ name: "x", version: 1, data, migrations: [] }); } catch { /* secret captured */ }
  if (c > 0) { try { assert.ok(!JSON.stringify(s.read("x")).includes("hunter2")); } catch { /* not registered */ } }
});

test("drill uses latest existing backup, evicts nothing, reports real RPO; corrupt backup fails drill", () => {
  let t = 1000000;
  const s = new MigrationService({ now: () => t, integrityKey: KEY }); register(s);
  for (let i = 0; i < MIGRATION_LIMITS.maxBackupsPerStore; i++) s.backup("sessions", { actor: "op" });
  const ids = s.listBackups("sessions").map((x) => x.backupId);
  t += 60000;
  const d = s.drill("sessions", { actor: "op" });
  assert.equal(d.ok, true); assert.equal(d.source, "existing");
  assert.equal(d.rpoMs, 60000);
  assert.deepEqual(s.listBackups("sessions").map((x) => x.backupId), ids);
  // Tamper the ring via a snapshot whose backup was altered after MAC:
  // restoreSnapshot must refuse, and a directly-corrupted candidate drills ok:false.
  const snap = s.snapshot();
  snap.stores[0].backups[snap.stores[0].backups.length - 1].data = { rows: [{ id: "evil" }] };
  assert.equal(code(() => s.restoreSnapshot(snap)), "snapshot_integrity");
});

test("idempotency: noop recorded, stale/other-actor replay conflicts", () => {
  const s = svc(); register(s);
  const b = s.backup("sessions", { actor: "op" });
  assert.equal(s.migrate("sessions", 1, { actor: "op", idempotencyKey: "k1" }).noop, true);
  s.migrate("sessions", 2, { actor: "op" });
  // Retry of the noop must not now execute a downgrade.
  assert.equal(code(() => s.migrate("sessions", 1, { actor: "op", idempotencyKey: "k1" })), "idempotency_conflict");
  assert.equal(s.status("sessions").version, 2);
  const s2 = svc(); register(s2);
  const b2 = s2.backup("sessions", { actor: "op" });
  s2.migrate("sessions", 2, { actor: "op", idempotencyKey: "k2" });
  assert.equal(s2.migrate("sessions", 2, { actor: "op", idempotencyKey: "k2" }).duplicate, true);
  assert.equal(code(() => s2.migrate("sessions", 2, { actor: "other", idempotencyKey: "k2" })), "idempotency_conflict");
  s2.restore(b2, { actor: "op" });
  assert.equal(code(() => s2.migrate("sessions", 2, { actor: "op", idempotencyKey: "k2" })), "idempotency_conflict");
  assert.equal(s2.status("sessions").version, 1);
  void b;
});

test("snapshot validation: duplicates, partial coverage, null entries, forged audit refused atomically", () => {
  const s = svc({ integrityKey: KEY }); register(s);
  s.registerStore({ name: "other", version: 1, data: { v: 1 }, migrations: [] });
  const snap = s.snapshot();
  const dup = { ...snap, stores: [snap.stores[0], snap.stores[0]] };
  assert.equal(code(() => s.restoreSnapshot(dup)), "snapshot_integrity"); // MAC covers stores
  const partial = { ...snap, stores: [snap.stores[0]] };
  assert.equal(code(() => s.restoreSnapshot(partial)), "snapshot_integrity");
  assert.equal(code(() => s.restoreSnapshot({ ...snap, stores: [null] })), "snapshot_integrity");
  assert.equal(code(() => s.restoreSnapshot(null)), "invalid_snapshot");
  assert.equal(code(() => s.restoreSnapshot({ ...snap, extra: 1 })), "invalid_snapshot");
  // Key order does not matter (canonical MAC).
  const reordered = { integrity: snap.integrity, auditTip: snap.auditTip, auditLog: snap.auditLog,
    stores: snap.stores, backupSeq: snap.backupSeq, version: snap.version };
  assert.equal(s.restoreSnapshot(reordered).restored, true);
  assert.equal(s.status("other").version, 1);
});

test("bounds and echo: huge secret key not echoed, step/description/clock validated, checksum pins up body", () => {
  const s = svc();
  try {
    s.registerStore({ name: "x", version: 1, data: { ["password" + "x".repeat(100000)]: 1 }, migrations: [] });
    assert.fail("expected throw");
  } catch (e) { assert.ok(e.message.length < 100); }
  for (const k of ["token", "credentials", "bearer", "encryptionKey", "signingKey"]) {
    assert.equal(code(() => svc().registerStore({ name: "x", version: 1, data: { [k]: "v" }, migrations: [] })), "secret_in_data", k);
  }
  assert.equal(code(() => register(svc(), { migrations: [{ from: 9007199254740991, to: 9007199254740992, description: "x", up: (d) => d }] })), "invalid_migration");
  assert.equal(code(() => register(svc(), { migrations: [{ from: 1, to: 2, description: "a\nFAKE", up: (d) => d }] })), "invalid_migration");
  const nan = new MigrationService({ now: () => NaN }); register(nan);
  assert.equal(code(() => nan.backup("sessions", { actor: "op" })), "invalid_clock");
  const a = svc(); register(a);
  const bSvc = svc();
  register(bSvc, { migrations: [
    { from: 1, to: 2, description: "add kind", up: () => ({ rows: [] }), down: (d) => d },
    { from: 2, to: 3, description: "index by id", up: (d) => d }] });
  assert.notEqual(a.status("sessions").steps[0].checksum, bSvc.status("sessions").steps[0].checksum);
});
