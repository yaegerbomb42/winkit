/* Step 80 database/migrations core: schema versioning, ordered single-step
   migrations with pre-migration backup + rollback, backup/restore drills.
   Failing-first: daemon/platform/migration-service.mjs did not exist before
   this lane (every store snapshot was ad-hoc version:1, no framework).
   Run: node --test tests/migration-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { MigrationService, MigrationError, MIGRATION_LIMITS } from "../server/winkit/daemon/platform/migration-service.mjs";

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof MigrationError, String(e)); return e.code; } assert.fail("expected throw"); };
function svc() { let t = 1700000000000; return new MigrationService({ now: () => t++ }); }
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
  const s = svc(); register(s);
  s.migrate("sessions", 2, { actor: "op" });
  const snap = s.snapshot();
  const s2 = svc(); register(s2);
  assert.equal(s2.restoreSnapshot(snap).restored, true);
  assert.equal(s2.status("sessions").version, 2);
  const s3 = svc();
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
