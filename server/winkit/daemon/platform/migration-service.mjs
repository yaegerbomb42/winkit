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
// a description; the step checksum pins store/from/to/description plus a
// hash of the up/down function sources, so silently editing an applied
// step's body is checksum drift). plan() is a pure dry-run; migrate()
// takes a verified backup first, applies steps to a clone, validates every
// intermediate result (plain JSON only, size-bounded, no secret-shaped
// keys), and swaps atomically — any step failure leaves live data and
// version untouched (rollback by construction, audited). Downgrades run
// only where an explicit down() exists; a missing step is refused, never
// skipped. Idempotency keys make migrate retries exactly-once while the
// recorded result still matches live state (a replay after intervening
// change, by another actor, or for another target is a conflict, never a
// false duplicate). backup()/restore()/snapshot() integrity is HMAC-SHA256
// keyed, not a bare hash anyone can recompute: pass `integrityKey`
// (>=16 bytes, from the vault) to restore across restarts/instances;
// without one a per-instance random key is used and restores are
// instance-bound by design. restore() and restoreSnapshot() take a
// pre-restore backup of current state first (returned/reported, kept in
// the ring), so rollback itself is rollback-able. drill() restores the
// LATEST EXISTING backup through the same validation as restore() into
// scratch and reports measured RTO/RPO (RPO is that backup's real age);
// only when no backup exists does it create one first (source:"fresh").
// exportManifest() is metadata only.
//
// Honest limits: in-memory library core, not yet HTTP-wired or persisted,
// and no existing store is migrated through it yet (wiring slice). Data is
// whole-store JSON bounded at maxDataBytes — this is the versioning/
// backup/drill contract, not a database engine; online row-level
// migration of a real DB remains future work. Caller contract: `actor`
// MUST come from an authenticated operator session (step 74), never from
// request body; snapshot/restore are operator-only. Secret-shaped keys are
// rejected by name pattern as defense in depth (a secret value under an
// innocuous key name is not detectable here) — secrets belong in the
// vault (step 51), never in migratable store data or exports. Step
// functions are trusted registered code, but they run under a reentrancy
// guard: mutating service calls from inside a step are refused, and step
// results are cloned before validation so retained references cannot
// mutate live state after the swap.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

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
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX32_RE = /^[a-f0-9]{32}$/;
const BACKUP_ID_RE = /^bk-[1-9][0-9]{0,14}$/;
const AUDIT_KIND_RE = /^[a-z_]{1,32}$/;
const SECRET_KEY_RE = /(api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|credentials?|bearer|encryption[_-]?key|signing[_-]?key|token$|(^|[_-])token([_-]|$)|(^|[_-])pwd([_-]|$)|(^|[_-])auth$)/i;
const MAX_VERSION = MIGRATION_LIMITS.maxStepsPerStore + 1000;
const SNAPSHOT_LIMITS = Object.freeze({
  maxBytes: (MIGRATION_LIMITS.maxStores * (MIGRATION_LIMITS.maxBackupsPerStore + 1) + 2) * MIGRATION_LIMITS.maxDataBytes,
  maxNodes: MIGRATION_LIMITS.maxStores * (MIGRATION_LIMITS.maxBackupsPerStore + 1) * MIGRATION_LIMITS.maxScanNodes
    + MIGRATION_LIMITS.maxAuditEntries * 10 + 10000,
});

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
// Deterministic code-unit order. localeCompare is locale/ICU-dependent:
// the same data hashed differently across environments, and distinct keys
// can collate equal, making insertion order leak into the hash.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const exactKeys = (obj, keys) => {
  const own = Object.keys(obj);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
};

// Canonical JSON: code-unit-sorted keys, plain JSON values only (no
// Date/Map/Set/class instances, sparse or extra-property arrays, symbol or
// non-enumerable properties, -0, cycles, secret-shaped keys). Size/node
// bounds are enforced during the walk, before oversize strings are copied
// or huge key sets are sorted. Returns the string.
function canonical(value, limits = MIGRATION_LIMITS) {
  const maxBytes = limits.maxBytes ?? MIGRATION_LIMITS.maxDataBytes;
  const maxNodes = limits.maxNodes ?? MIGRATION_LIMITS.maxScanNodes;
  let nodes = 0;
  let approxBytes = 0;
  const seen = new Set();
  const charge = (n) => { approxBytes += n; if (approxBytes > maxBytes) fail("invalid_data", "data too large"); };
  const walk = (v, depth = 0) => {
    if (depth > 100) fail("invalid_data", "data nested too deep");
    if (++nodes > maxNodes) fail("invalid_data", "data too complex");
    if (v === null || typeof v === "boolean") return JSON.stringify(v);
    if (typeof v === "string") {
      if (v.length > maxBytes) fail("invalid_data", "data too large");
      charge(v.length + 2);
      return JSON.stringify(v);
    }
    if (typeof v === "number") {
      if (!Number.isFinite(v) || Object.is(v, -0)) fail("invalid_data", "non-JSON number");
      return JSON.stringify(v);
    }
    if (typeof v !== "object") fail("invalid_data", "non-JSON value");
    if (seen.has(v)) fail("invalid_data", "cyclic data");
    seen.add(v);
    let out;
    if (Array.isArray(v)) {
      if (v.length > maxNodes) fail("invalid_data", "data too complex");
      const keys = Object.keys(v);
      // Sparse arrays and arrays carrying extra properties do not survive
      // JSON round-trip; refuse instead of hashing a fiction.
      if (keys.length !== v.length || Object.getOwnPropertySymbols(v).length
        || Object.getOwnPropertyNames(v).length !== v.length + 1) fail("invalid_data", "non-JSON array");
      out = "[" + v.map((x) => walk(x, depth + 1)).join(",") + "]";
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) fail("invalid_data", "non-JSON object");
      const keys = Object.keys(v);
      if (keys.length > maxNodes || Object.getOwnPropertySymbols(v).length
        || Object.getOwnPropertyNames(v).length !== keys.length) fail("invalid_data", "non-JSON object");
      nodes += keys.length;
      if (nodes > maxNodes) fail("invalid_data", "data too complex");
      keys.sort(cmp);
      for (const k of keys) {
        if (k.length > maxBytes) fail("invalid_data", "data too large");
        charge(k.length + 3);
        // Never echo the key: it is attacker-controlled and unbounded.
        if (SECRET_KEY_RE.test(k)) fail("secret_in_data", "secret-shaped key in data");
      }
      out = "{" + keys.map((k) => JSON.stringify(k) + ":" + walk(v[k], depth + 1)).join(",") + "}";
    }
    seen.delete(v);
    return out;
  };
  const s = walk(value);
  if (Buffer.byteLength(s) > maxBytes) fail("invalid_data", "data too large");
  return s;
}
const dataHash = (data) => sha256(canonical(data));
// Clone FIRST, then validate the clone: validating the caller's object and
// cloning after is a getter TOCTOU (safe on first read, secret on clone),
// and retaining a caller/step reference lets it mutate live state later.
function cloneData(data) {
  let copy;
  try { copy = structuredClone(data); } catch { fail("invalid_data", "data not cloneable JSON"); }
  canonical(copy);
  return copy;
}
const stepChecksum = (store, step) => sha256(
  `${store}:${step.from}->${step.to}:${step.description}`
  + `:up=${sha256(step.up.toString())}:down=${step.down ? sha256(step.down.toString()) : "-"}`);

function validActor(actor) {
  if (typeof actor !== "string" || !ACTOR_RE.test(actor)) fail("invalid_actor");
  return sha256(actor).slice(0, 32);
}
function validVersion(v) {
  if (!isInt(v) || v < 0 || v > MAX_VERSION) fail("invalid_version");
  return v;
}
function validSteps(name, migrations) {
  if (!Array.isArray(migrations) || migrations.length > MIGRATION_LIMITS.maxStepsPerStore) fail("invalid_migration");
  const byFrom = new Map();
  for (const m of migrations) {
    if (!m || typeof m !== "object") fail("invalid_migration");
    // Read each field once into locals: getters must not change a step
    // between validation and registration.
    const { from, to, description, up, down } = m;
    if (!isInt(from) || from < 0 || from > MAX_VERSION || to !== from + 1
      || typeof description !== "string" || !description
      || description.length > MIGRATION_LIMITS.maxDescriptionChars
      || /[\u0000-\u001f\u007f]/.test(description)
      || typeof up !== "function"
      || (down !== undefined && typeof down !== "function")
      || byFrom.has(from)) fail("invalid_migration");
    const step = { from, to, description, up, down: down || null };
    step.checksum = stepChecksum(name, step);
    byFrom.set(from, step);
  }
  return byFrom;
}

export class MigrationService {
  constructor({ now = Date.now, integrityKey } = {}) {
    if (typeof now !== "function") fail("invalid_clock");
    this.now = now;
    let key;
    if (integrityKey === undefined) key = randomBytes(32);
    else if (typeof integrityKey === "string" && integrityKey.length >= 16) key = Buffer.from(integrityKey, "utf8");
    else if (integrityKey instanceof Uint8Array && integrityKey.length >= 16) key = Buffer.from(integrityKey);
    else fail("invalid_integrity_key", "integrityKey must be >=16 bytes");
    Object.defineProperty(this, "_integrityKey", { value: key, enumerable: false });
    this.stores = new Map(); // name -> {name, version, data, steps:Map, backups:[]}
    this.idempotency = new Map(); // key -> {store, target, actorHash, result}
    this.auditLog = [];
    this.auditTip = "0".repeat(64);
    this.backupSeq = 0;
    this.busy = false; // reentrancy guard while migration steps execute
  }

  #now() {
    const v = this.now();
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) fail("invalid_clock");
    return Math.floor(v);
  }
  #assertIdle() { if (this.busy) fail("reentrant_operation"); }
  #mac(payload) { return createHmac("sha256", this._integrityKey).update(payload).digest("hex"); }
  #macOk(payload, presented) {
    if (typeof presented !== "string" || !HEX64_RE.test(presented)) return false;
    return timingSafeEqual(Buffer.from(this.#mac(payload), "hex"), Buffer.from(presented, "hex"));
  }

  #audit(kind, actorHash, detail) {
    const entry = { at: this.#now(), kind, actor: actorHash || null,
      detail: detail ? String(detail).slice(0, 512) : null, prev: this.auditTip };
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
    this.#assertIdle();
    if (typeof name !== "string" || !NAME_RE.test(name)) fail("invalid_store");
    if (this.stores.has(name)) fail("store_exists");
    if (this.stores.size >= MIGRATION_LIMITS.maxStores) fail("too_many_stores");
    validVersion(version);
    const steps = validSteps(name, migrations === undefined ? [] : migrations);
    const copy = cloneData(data); // validate the clone that will be stored
    this.stores.set(name, { name, version, data: copy, steps, backups: [] });
    return this.status(name);
  }

  status(name) {
    const s = this.#store(name);
    const canon = canonical(s.data);
    return { name: s.name, version: s.version, hash: sha256(canon), bytes: Buffer.byteLength(canon),
      steps: [...s.steps.values()].sort((a, b) => a.from - b.from)
        .map((m) => ({ from: m.from, to: m.to, description: m.description,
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

  #backupIntegrity(b) {
    return this.#mac(canonical({ backupId: b.backupId, store: b.store, version: b.version,
      createdAt: b.createdAt, hash: b.hash, bytes: b.bytes, dataHash: b.hash }));
  }
  #takeBackup(s, actorHash) {
    const canon = canonical(s.data);
    const backup = { backupId: `bk-${++this.backupSeq}`, store: s.name, version: s.version,
      createdAt: this.#now(), hash: sha256(canon), bytes: Buffer.byteLength(canon),
      data: structuredClone(s.data) };
    backup.integrity = this.#backupIntegrity(backup);
    s.backups.push(structuredClone(backup));
    while (s.backups.length > MIGRATION_LIMITS.maxBackupsPerStore) s.backups.shift();
    this.#audit("backup", actorHash, `${s.name}@${s.version} ${backup.backupId}`);
    return backup;
  }

  backup(name, { actor } = {}) {
    this.#assertIdle();
    const actorHash = validActor(actor);
    return structuredClone(this.#takeBackup(this.#store(name), actorHash));
  }

  listBackups(name) {
    return this.#store(name).backups.map(({ data, ...meta }) => structuredClone(meta));
  }

  // Strict backup validation shared by restore(), drill(), and snapshot
  // restore: exact shape, typed/bounded metadata, data cloned then
  // canonicalized, byte count and hash recomputed, HMAC verified. Any
  // failure is backup_integrity; nothing is mutated. Returns the clone.
  #validateBackup(backup, expectedStore) {
    try {
      if (!backup || typeof backup !== "object" || Array.isArray(backup)
        || !exactKeys(backup, ["backupId", "store", "version", "createdAt", "hash", "bytes", "data", "integrity"])) {
        fail("backup_integrity");
      }
      const b = structuredClone(backup);
      if (typeof b.backupId !== "string" || !BACKUP_ID_RE.test(b.backupId)
        || typeof b.store !== "string" || !NAME_RE.test(b.store)
        || (expectedStore !== undefined && b.store !== expectedStore)
        || !isInt(b.version) || b.version < 0 || b.version > MAX_VERSION
        || !isInt(b.createdAt) || b.createdAt < 0
        || typeof b.hash !== "string" || !HEX64_RE.test(b.hash)
        || !isInt(b.bytes) || b.bytes < 0 || b.bytes > MIGRATION_LIMITS.maxDataBytes) fail("backup_integrity");
      const canon = canonical(b.data);
      if (Buffer.byteLength(canon) !== b.bytes || sha256(canon) !== b.hash
        || !this.#macOk(canonical({ backupId: b.backupId, store: b.store, version: b.version,
          createdAt: b.createdAt, hash: b.hash, bytes: b.bytes, dataHash: b.hash }), b.integrity)) {
        fail("backup_integrity");
      }
      return b;
    } catch (e) {
      if (e instanceof MigrationError && e.code === "backup_integrity") throw e;
      fail("backup_integrity");
    }
  }

  restore(backup, { actor } = {}) {
    this.#assertIdle();
    const actorHash = validActor(actor);
    if (!backup || typeof backup !== "object" || typeof backup.store !== "string") fail("backup_integrity");
    const s = this.#store(backup.store);
    const b = this.#validateBackup(backup, s.name);
    // Rollback is itself rollback-able: back up current state first.
    const pre = this.#takeBackup(s, actorHash);
    s.data = b.data;
    s.version = b.version;
    this.#audit("restore", actorHash, `${s.name}@${s.version} ${b.backupId}`);
    return { restored: true, store: s.name, version: s.version, hash: b.hash, preRestoreBackupId: pre.backupId };
  }

  migrate(name, target, { actor, idempotencyKey } = {}) {
    this.#assertIdle();
    const actorHash = validActor(actor);
    const s = this.#store(name);
    validVersion(target);
    if (idempotencyKey !== undefined) {
      if (typeof idempotencyKey !== "string" || !ACTOR_RE.test(idempotencyKey)) fail("invalid_idempotency_key");
      const prior = this.idempotency.get(idempotencyKey);
      if (prior) {
        // A replay is only a duplicate if it is the same actor/store/target
        // AND live state still equals the recorded result. Otherwise the
        // recorded outcome no longer holds; claiming duplicate would lie.
        if (prior.store !== name || prior.target !== target || prior.actorHash !== actorHash
          || s.version !== prior.result.version || dataHash(s.data) !== prior.result.hash) {
          fail("idempotency_conflict");
        }
        return { ...structuredClone(prior.result), duplicate: true };
      }
    }
    const plan = this.plan(name, target);
    let result;
    if (plan.noop) {
      result = { store: name, version: s.version, applied: 0, noop: true, backupId: null, hash: dataHash(s.data) };
    } else {
      const backup = this.#takeBackup(s, actorHash);
      let data = structuredClone(s.data);
      let v = s.version;
      this.busy = true;
      try {
        for (const step of plan.steps) {
          const m = s.steps.get(Math.min(step.from, step.to));
          const next = plan.direction === "up" ? m.up(structuredClone(data)) : m.down(structuredClone(data));
          data = cloneData(next); // clone+validate; retained refs cannot alias live state
          v = step.to;
        }
      } catch (e) {
        this.busy = false;
        this.#audit("migrate_failed", actorHash, `${name} ${s.version}->${target} at ${v}: ${e.code || "step_error"}`);
        fail("migration_failed", `step at version ${v} failed; live data untouched`, { atVersion: v, backupId: backup.backupId });
      }
      this.busy = false;
      s.data = data;
      s.version = target;
      result = { store: name, version: target, applied: plan.steps.length, noop: false,
        backupId: backup.backupId, hash: dataHash(data) };
      this.#audit("migrate", actorHash, `${name} ${plan.from}->${target} steps=${plan.steps.length}`);
    }
    if (idempotencyKey !== undefined) {
      this.idempotency.set(idempotencyKey, { store: name, target, actorHash, result: structuredClone(result) });
      while (this.idempotency.size > MIGRATION_LIMITS.maxIdempotencyEntries) {
        this.idempotency.delete(this.idempotency.keys().next().value);
      }
    }
    return result;
  }

  // Restore drill: run the latest existing backup through the same
  // validation restore() uses, into scratch; never touch live data/version
  // and never evict a real backup to make room for a drill artifact. Only
  // with no backup at all is one created first. RPO = age of the backup
  // actually drilled; RTO = drill time. A corrupt backup reports ok:false
  // instead of throwing or passing.
  drill(name, { actor } = {}) {
    this.#assertIdle();
    const actorHash = validActor(actor);
    const s = this.#store(name);
    const started = this.#now();
    let source = "existing";
    let candidate = s.backups[s.backups.length - 1];
    if (!candidate) {
      candidate = this.#takeBackup(s, actorHash);
      source = "fresh";
    }
    let ok = false;
    let version = null;
    let bytes = null;
    let backupId = typeof candidate.backupId === "string" ? candidate.backupId.slice(0, 64) : null;
    let createdAt = null;
    try {
      const b = this.#validateBackup(candidate, s.name);
      const scratch = { version: b.version, data: structuredClone(b.data) };
      ok = dataHash(scratch.data) === b.hash && scratch.version === b.version;
      version = b.version;
      bytes = b.bytes;
      backupId = b.backupId;
      createdAt = b.createdAt;
    } catch { ok = false; }
    const rtoMs = Math.max(0, this.#now() - started);
    const result = { store: name, version, ok, hashMatch: ok, bytes, rtoMs,
      rpoMs: createdAt === null ? null : Math.max(0, this.#now() - createdAt),
      liveTouched: false, backupId, source };
    this.#audit("drill", actorHash, `${name}@${version} ok=${ok} source=${source} rtoMs=${rtoMs}`);
    return result;
  }

  exportManifest() {
    return { version: 1, generatedAt: this.#now(),
      stores: [...this.stores.keys()].sort(cmp).map((n) => {
        const st = this.status(n);
        return { name: st.name, version: st.version, hash: st.hash, bytes: st.bytes,
          steps: st.steps, backups: st.backups };
      }) };
  }

  snapshot() {
    this.#assertIdle();
    this.#audit("snapshot", null, `stores=${this.stores.size}`);
    const body = { version: 1, backupSeq: this.backupSeq,
      stores: [...this.stores.values()].map((s) => ({ name: s.name, version: s.version,
        data: structuredClone(s.data), backups: structuredClone(s.backups),
        checksums: [...s.steps.values()].map((m) => m.checksum).sort(cmp) })),
      auditLog: structuredClone(this.auditLog), auditTip: this.auditTip };
    return { ...body, integrity: this.#mac(canonical(body, SNAPSHOT_LIMITS)) };
  }

  #validateAuditLog(log, tip) {
    if (!Array.isArray(log) || log.length > MIGRATION_LIMITS.maxAuditEntries
      || typeof tip !== "string" || !HEX64_RE.test(tip)) fail("invalid_snapshot");
    let prev = null;
    for (const e of log) {
      if (!e || typeof e !== "object" || Array.isArray(e)
        || !exactKeys(e, ["at", "kind", "actor", "detail", "prev", "hash"])
        || !isInt(e.at) || e.at < 0
        || typeof e.kind !== "string" || !AUDIT_KIND_RE.test(e.kind)
        || !(e.actor === null || (typeof e.actor === "string" && HEX32_RE.test(e.actor)))
        || !(e.detail === null || (typeof e.detail === "string" && e.detail.length <= 512))
        || typeof e.prev !== "string" || !HEX64_RE.test(e.prev)
        || typeof e.hash !== "string" || !HEX64_RE.test(e.hash)
        || (prev !== null && e.prev !== prev)
        || e.hash !== sha256(JSON.stringify({ at: e.at, kind: e.kind, actor: e.actor, detail: e.detail, prev: e.prev }))) {
        fail("invalid_snapshot");
      }
      prev = e.hash;
    }
    if (tip !== (prev === null ? "0".repeat(64) : prev)) fail("invalid_snapshot");
  }

  restoreSnapshot(snap) {
    this.#assertIdle();
    if (!snap || typeof snap !== "object" || Array.isArray(snap)
      || !exactKeys(snap, ["version", "backupSeq", "stores", "auditLog", "auditTip", "integrity"])
      || snap.version !== 1 || !Array.isArray(snap.stores)
      || snap.stores.length > MIGRATION_LIMITS.maxStores
      || !Array.isArray(snap.auditLog) || snap.auditLog.length > MIGRATION_LIMITS.maxAuditEntries
      || typeof snap.integrity !== "string") fail("invalid_snapshot");
    let body;
    try {
      const { integrity, ...rest } = snap;
      body = structuredClone(rest);
      // Keyed MAC over canonical form: recomputing a bare hash over a
      // forged body does not pass, and key order does not matter.
      if (!this.#macOk(canonical(body, SNAPSHOT_LIMITS), integrity)) fail("snapshot_integrity");
    } catch (e) {
      if (e instanceof MigrationError && e.code === "snapshot_integrity") throw e;
      fail("snapshot_integrity");
    }
    // Validate everything (incl. step-checksum drift vs registered code,
    // every embedded backup, audit chain) and pre-clone before any swap:
    // a bad snapshot mutates nothing.
    if (!isInt(body.backupSeq) || body.backupSeq < 0 || body.backupSeq > 999999999999999) fail("invalid_snapshot");
    this.#validateAuditLog(body.auditLog, body.auditTip);
    const seenNames = new Set();
    const seenBackupIds = new Set();
    const prepared = [];
    for (const saved of body.stores) {
      if (!saved || typeof saved !== "object" || Array.isArray(saved)
        || !exactKeys(saved, ["name", "version", "data", "backups", "checksums"])
        || typeof saved.name !== "string" || seenNames.has(saved.name)) fail("invalid_snapshot");
      seenNames.add(saved.name);
      const s = this.#store(saved.name);
      validVersion(saved.version);
      canonical(saved.data);
      const current = [...s.steps.values()].map((m) => m.checksum).sort(cmp);
      if (!Array.isArray(saved.checksums)
        || saved.checksums.length !== current.length
        || saved.checksums.some((c) => typeof c !== "string" || !HEX64_RE.test(c))
        || JSON.stringify([...saved.checksums].sort(cmp)) !== JSON.stringify(current)) {
        fail("checksum_drift", saved.name);
      }
      if (!Array.isArray(saved.backups) || saved.backups.length > MIGRATION_LIMITS.maxBackupsPerStore) {
        fail("invalid_snapshot");
      }
      const backups = saved.backups.map((b) => {
        const valid = this.#validateBackup(b, saved.name);
        const seq = Number(valid.backupId.slice(3));
        if (seenBackupIds.has(valid.backupId) || seq > body.backupSeq) fail("invalid_snapshot");
        seenBackupIds.add(valid.backupId);
        return valid;
      });
      prepared.push({ store: s, version: saved.version, data: structuredClone(saved.data), backups });
    }
    // Whole-service state: snapshot must cover exactly the registered
    // stores — no silent partial restore, no duplicates overwriting.
    if (seenNames.size !== this.stores.size) fail("invalid_snapshot");
    // Pre-restore backups of current state, kept in each ring after apply.
    const preRestoreBackupIds = {};
    const preBackups = new Map();
    for (const p of prepared) {
      const pre = this.#takeBackup(p.store, null);
      preBackups.set(p.store.name, pre);
      preRestoreBackupIds[p.store.name] = pre.backupId;
    }
    for (const p of prepared) {
      p.store.version = p.version;
      p.store.data = p.data;
      p.store.backups = [...p.backups, structuredClone(preBackups.get(p.store.name))];
      while (p.store.backups.length > MIGRATION_LIMITS.maxBackupsPerStore) p.store.backups.shift();
    }
    this.backupSeq = Math.max(body.backupSeq, this.backupSeq);
    this.auditLog = structuredClone(body.auditLog);
    this.auditTip = body.auditTip;
    this.#audit("restore_snapshot", null, `stores=${prepared.length}`);
    return { restored: true, stores: prepared.length, preRestoreBackupIds };
  }
}
