// Step 80 — Database and migrations core (design-only, honestly unwired).
//
// Gap this closes (measured on origin/main c5bbf451): no migration
// framework existed — grep schemaVersion/migrate in daemon/platform = 0,
// and every platform store (identity/sync/graph/observability) carried an
// ad-hoc `version: 1` snapshot with no ordered upgrade path, no
// pre-migration backup, no rollback, and no restore drill. A schema change
// in any store would have been a hand-rolled, unverifiable edit.
//
// This core is the shared framework those stores adopt in a follow-up
// wiring slice: stores register a name, current schema version, JSON-safe
// data, and ordered SINGLE-STEP migrations (from -> from+1 only, each with
// a description whose checksum pins the step identity). plan() is a pure
// dry-run; migrate() takes a verified backup first, applies steps to a
// clone, validates every intermediate result (JSON-safe, size-bounded, no
// secret-shaped keys), and swaps atomically — any step failure leaves live
// data and version untouched (rollback by construction, audited).
// Downgrades run only where an explicit down() exists; a missing step is
// refused, never skipped. Idempotency keys make migrate retries
// exactly-once. backup()/restore() are integrity-hashed (tamper refused
// untouched); drill() restores a backup into scratch and reports measured
// RTO/RPO without touching live state. exportManifest() is metadata only.
//
// Honest limits: in-memory library core, not yet HTTP-wired or persisted,
// and no existing store is migrated through it yet (wiring slice). Data is
// whole-store JSON bounded at maxDataBytes — this is the versioning/
// backup/drill contract, not a database engine; online row-level
// migration of a real DB remains future work. Caller contract: `actor`
// MUST come from an authenticated operator session (step 74), never from
// request body; snapshot/restore are operator-only. Secret-shaped keys are
// rejected by name pattern as defense in depth — secrets belong in the
// vault (step 51), never in migratable store data or exports.
import { createHash } from "node:crypto";

export const MIGRATION_LIMITS = Object.freeze({
  maxStores: 64,
  maxStepsPerStore: 128,
  maxDataBytes: 16 * 1024 * 1024,
  maxBackupsPerStore: 8,
  maxAuditEntries: 1000,
  maxIdempotencyEntries: 10000,
  maxDescriptionChars: 200,
  maxScanNodes: 200000,
});

const NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SECRET_KEY_RE = /(api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)/i;

export class MigrationError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.code = code;
    Object.assign(this, extra);
  }
}
const fail = (code, msg, extra) => { throw new MigrationError(code, msg, extra); };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const isInt = (n) => Number.isSafeInteger(n);

// Canonical JSON: sorted keys (localeCompare), rejects non-JSON values,
// cycles, secret-shaped keys, and oversize payloads. Returns the string.
function canonical(value) {
  let nodes = 0;
  const seen = new Set();
  const walk = (v, depth = 0) => {
    if (depth > 100) fail("invalid_data", "data nested too deep");
    if (++nodes > MIGRATION_LIMITS.maxScanNodes) fail("invalid_data", "data too complex");
    if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) fail("invalid_data", "non-finite number");
      return JSON.stringify(v);
    }
    if (typeof v !== "object") fail("invalid_data", "non-JSON value");
    if (seen.has(v)) fail("invalid_data", "cyclic data");
    seen.add(v);
    let out;
    if (Array.isArray(v)) {
      out = "[" + v.map((x) => walk(x, depth + 1)).join(",") + "]";
    } else {
      const keys = Object.keys(v).sort((a, b) => a.localeCompare(b));
      for (const k of keys) if (SECRET_KEY_RE.test(k)) fail("secret_in_data", `secret-shaped key: ${k}`);
      out = "{" + keys.map((k) => JSON.stringify(k) + ":" + walk(v[k], depth + 1)).join(",") + "}";
    }
    seen.delete(v);
    return out;
  };
  const s = walk(value);
  if (Buffer.byteLength(s) > MIGRATION_LIMITS.maxDataBytes) fail("invalid_data", "data too large");
  return s;
}
const dataHash = (data) => sha256(canonical(data));
const stepChecksum = (store, step) => sha256(`${store}:${step.from}->${step.to}:${step.description}`);

function validActor(actor) {
  if (typeof actor !== "string" || !ACTOR_RE.test(actor)) fail("invalid_actor");
  return sha256(actor).slice(0, 32);
}
function validVersion(v) {
  if (!isInt(v) || v < 0 || v > MIGRATION_LIMITS.maxStepsPerStore + 1000) fail("invalid_version");
  return v;
}
function validSteps(name, migrations) {
  if (!Array.isArray(migrations) || migrations.length > MIGRATION_LIMITS.maxStepsPerStore) fail("invalid_migration");
  const byFrom = new Map();
  for (const m of migrations) {
    if (!m || typeof m !== "object" || !isInt(m.from) || m.from < 0 || m.to !== m.from + 1
      || typeof m.description !== "string" || !m.description
      || m.description.length > MIGRATION_LIMITS.maxDescriptionChars
      || typeof m.up !== "function"
      || (m.down !== undefined && typeof m.down !== "function")
      || byFrom.has(m.from)) fail("invalid_migration");
    byFrom.set(m.from, { from: m.from, to: m.to, description: m.description, up: m.up, down: m.down || null,
      checksum: stepChecksum(name, m) });
  }
  return byFrom;
}

export class MigrationService {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.stores = new Map(); // name -> {name, version, data, steps:Map, backups:[]}
    this.idempotency = new Map(); // key -> {store, target, result}
    this.auditLog = [];
    this.auditTip = "0".repeat(64);
    this.backupSeq = 0;
  }

  #audit(kind, actorHash, detail) {
    const entry = { at: this.now(), kind, actor: actorHash || null, detail: detail || null, prev: this.auditTip };
    entry.hash = sha256(JSON.stringify(entry));
    this.auditTip = entry.hash;
    this.auditLog.push(entry);
    if (this.auditLog.length > MIGRATION_LIMITS.maxAuditEntries) {
      this.auditLog.splice(0, this.auditLog.length - MIGRATION_LIMITS.maxAuditEntries);
    }
    return entry;
  }
  audit() { return structuredClone(this.auditLog); }

  #store(name) {
    const s = this.stores.get(name);
    if (!s) fail("unknown_store");
    return s;
  }

  registerStore({ name, version, data, migrations } = {}) {
    if (typeof name !== "string" || !NAME_RE.test(name)) fail("invalid_store");
    if (this.stores.has(name)) fail("store_exists");
    if (this.stores.size >= MIGRATION_LIMITS.maxStores) fail("too_many_stores");
    validVersion(version);
    const steps = validSteps(name, migrations === undefined ? [] : migrations);
    canonical(data); // validates JSON-safety, secrets, size
    this.stores.set(name, { name, version, data: structuredClone(data), steps, backups: [] });
    return this.status(name);
  }

  status(name) {
    const s = this.#store(name);
    const canon = canonical(s.data);
    return { name: s.name, version: s.version, hash: sha256(canon), bytes: Buffer.byteLength(canon),
      steps: [...s.steps.values()].map((m) => ({ from: m.from, to: m.to, description: m.description,
        checksum: m.checksum, reversible: m.down !== null })),
      backups: s.backups.length };
  }

  read(name) {
    const s = this.#store(name);
    return { name: s.name, version: s.version, data: structuredClone(s.data) };
  }

  // Pure dry-run: ordered steps from current version to target, or refuse.
  plan(name, target) {
    const s = this.#store(name);
    validVersion(target);
    const steps = [];
    let v = s.version;
    while (v !== target) {
      if (v < target) {
        const m = s.steps.get(v);
        if (!m) fail("missing_step", `no migration ${v}->${v + 1}`, { from: v });
        steps.push({ from: m.from, to: m.to, description: m.description, checksum: m.checksum });
        v = m.to;
      } else {
        const m = s.steps.get(v - 1);
        if (!m || !m.down) fail("missing_step", `no down migration ${v}->${v - 1}`, { from: v });
        steps.push({ from: v, to: v - 1, description: m.description, checksum: m.checksum });
        v -= 1;
      }
    }
    let direction = "none";
    if (target > s.version) direction = "up";
    else if (target < s.version) direction = "down";
    return { store: name, from: s.version, to: target, direction, noop: steps.length === 0, steps };
  }

  #takeBackup(s, actorHash) {
    const canon = canonical(s.data);
    const backup = { backupId: `bk-${++this.backupSeq}`, store: s.name, version: s.version,
      createdAt: this.now(), hash: sha256(canon), bytes: Buffer.byteLength(canon),
      data: structuredClone(s.data) };
    backup.integrity = sha256(JSON.stringify({ ...backup, data: undefined, dataHash: backup.hash }));
    s.backups.push(structuredClone(backup));
    while (s.backups.length > MIGRATION_LIMITS.maxBackupsPerStore) s.backups.shift();
    this.#audit("backup", actorHash, `${s.name}@${s.version} ${backup.backupId}`);
    return backup;
  }

  backup(name, { actor } = {}) {
    const actorHash = validActor(actor);
    return structuredClone(this.#takeBackup(this.#store(name), actorHash));
  }

  listBackups(name) {
    return this.#store(name).backups.map(({ data, ...meta }) => structuredClone(meta));
  }

  restore(backup, { actor } = {}) {
    const actorHash = validActor(actor);
    if (!backup || typeof backup !== "object" || typeof backup.store !== "string") fail("backup_integrity");
    const s = this.#store(backup.store);
    validVersion(backup.version);
    const expect = sha256(JSON.stringify({ backupId: backup.backupId, store: backup.store,
      version: backup.version, createdAt: backup.createdAt, hash: backup.hash, bytes: backup.bytes,
      dataHash: backup.hash }));
    if (backup.integrity !== expect || dataHash(backup.data) !== backup.hash) fail("backup_integrity");
    s.data = structuredClone(backup.data);
    s.version = backup.version;
    this.#audit("restore", actorHash, `${s.name}@${s.version} ${backup.backupId || "external"}`);
    return { restored: true, store: s.name, version: s.version, hash: backup.hash };
  }

  migrate(name, target, { actor, idempotencyKey } = {}) {
    const actorHash = validActor(actor);
    const s = this.#store(name);
    if (idempotencyKey !== undefined) {
      if (typeof idempotencyKey !== "string" || !ACTOR_RE.test(idempotencyKey)) fail("invalid_idempotency_key");
      const prior = this.idempotency.get(idempotencyKey);
      if (prior) {
        if (prior.store !== name || prior.target !== target) fail("idempotency_conflict");
        return { ...structuredClone(prior.result), duplicate: true };
      }
    }
    const plan = this.plan(name, target);
    if (plan.noop) return { store: name, version: s.version, applied: 0, noop: true, backupId: null };
    const backup = this.#takeBackup(s, actorHash);
    let data = structuredClone(s.data);
    let v = s.version;
    try {
      for (const step of plan.steps) {
        const m = s.steps.get(Math.min(step.from, step.to));
        const next = plan.direction === "up" ? m.up(structuredClone(data)) : m.down(structuredClone(data));
        canonical(next); // every intermediate state must stay valid + secret-free
        data = next;
        v = step.to;
      }
    } catch (e) {
      this.#audit("migrate_failed", actorHash, `${name} ${s.version}->${target} at ${v}: ${e.code || "step_error"}`);
      fail("migration_failed", `step at version ${v} failed; live data untouched`, { atVersion: v, backupId: backup.backupId });
    }
    s.data = data;
    s.version = target;
    const result = { store: name, version: target, applied: plan.steps.length, noop: false,
      backupId: backup.backupId, hash: dataHash(data) };
    this.#audit("migrate", actorHash, `${name} ${plan.from}->${target} steps=${plan.steps.length}`);
    if (idempotencyKey !== undefined) {
      this.idempotency.set(idempotencyKey, { store: name, target, result: structuredClone(result) });
      while (this.idempotency.size > MIGRATION_LIMITS.maxIdempotencyEntries) {
        this.idempotency.delete(this.idempotency.keys().next().value);
      }
    }
    return result;
  }

  // Restore drill: verify a fresh backup into scratch, measure, never
  // touch live state. RPO = age of the backup restored; RTO = drill time.
  drill(name, { actor } = {}) {
    const actorHash = validActor(actor);
    const s = this.#store(name);
    const started = this.now();
    const backup = this.#takeBackup(s, actorHash);
    const scratch = structuredClone(backup.data);
    const hashMatch = dataHash(scratch) === backup.hash;
    const rtoMs = Math.max(0, this.now() - started);
    const result = { store: name, version: backup.version, ok: hashMatch, hashMatch,
      bytes: backup.bytes, rtoMs, rpoMs: Math.max(0, this.now() - backup.createdAt),
      liveTouched: false, backupId: backup.backupId };
    this.#audit("drill", actorHash, `${name}@${backup.version} ok=${hashMatch} rtoMs=${rtoMs}`);
    return result;
  }

  exportManifest() {
    return { version: 1, generatedAt: this.now(),
      stores: [...this.stores.keys()].sort((a, b) => a.localeCompare(b)).map((n) => {
        const st = this.status(n);
        return { name: st.name, version: st.version, hash: st.hash, bytes: st.bytes,
          steps: st.steps, backups: st.backups };
      }) };
  }

  snapshot() {
    const body = { version: 1, backupSeq: this.backupSeq,
      stores: [...this.stores.values()].map((s) => ({ name: s.name, version: s.version,
        data: structuredClone(s.data), backups: structuredClone(s.backups),
        checksums: [...s.steps.values()].map((m) => m.checksum).sort((a, b) => a.localeCompare(b)) })),
      auditLog: structuredClone(this.auditLog), auditTip: this.auditTip };
    this.#audit("snapshot", null, `stores=${body.stores.length}`);
    return { ...structuredClone(body), integrity: sha256(JSON.stringify(body)) };
  }

  restoreSnapshot(snap) {
    if (!snap || typeof snap !== "object" || snap.version !== 1 || !Array.isArray(snap.stores)
      || typeof snap.integrity !== "string") fail("invalid_snapshot");
    const { integrity, ...body } = snap;
    if (sha256(JSON.stringify(body)) !== integrity) fail("snapshot_integrity");
    // Validate fully (incl. step-checksum drift vs registered code) first.
    for (const saved of body.stores) {
      const s = this.#store(saved.name);
      validVersion(saved.version);
      canonical(saved.data);
      const current = [...s.steps.values()].map((m) => m.checksum).sort((a, b) => a.localeCompare(b));
      if (JSON.stringify(current) !== JSON.stringify(saved.checksums)) fail("checksum_drift", saved.name);
      if (!Array.isArray(saved.backups) || saved.backups.length > MIGRATION_LIMITS.maxBackupsPerStore) {
        fail("invalid_snapshot");
      }
    }
    for (const saved of body.stores) {
      const s = this.stores.get(saved.name);
      s.version = saved.version;
      s.data = structuredClone(saved.data);
      s.backups = structuredClone(saved.backups);
    }
    this.backupSeq = isInt(body.backupSeq) && body.backupSeq >= 0 ? body.backupSeq : this.backupSeq;
    this.auditLog = Array.isArray(body.auditLog) ? structuredClone(body.auditLog).slice(-MIGRATION_LIMITS.maxAuditEntries) : [];
    this.auditTip = typeof body.auditTip === "string" ? body.auditTip : "0".repeat(64);
    this.#audit("restore_snapshot", null, `stores=${body.stores.length}`);
    return { restored: true, stores: body.stores.length };
  }
}
