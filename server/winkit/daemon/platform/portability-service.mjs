// Step 94 — data portability & export core: unified export bundle over
// runs/contexts/settings/vault-metadata stores with a per-store
// count+sha256 manifest, chunked export, import validation with
// dry-run/conflict plan, and hash-chained deletion-proof tombstones.
//
// Gap this closes (measured on origin/main f7eded61): grep
// portability/deletion-proof/export-manifest over server/winkit/daemon
// = no service. transferBundle (browser) carries only prefs/memories/
// procedures; vault export/import (#545) moves key ciphertext only;
// migration exportManifest() is metadata-only. There was no daemon-side
// way to export everything a user owns, validate an import before
// applying it, or prove deletion happened.
//
// Design: per-owner in-memory record stores (library core; snapshot/
// restore is the persistence seam, same pattern as steps 71-93).
// Records are sanitized BEFORE storage: secret-named keys are dropped
// (counted), free-text credential shapes pass the step-61 redactor
// (../../shared/redact.mjs), and the vault-metadata store is
// allowlist-only so key material can never enter an export even if a
// caller supplies it. Export bundles carry a manifest (per-store
// count/bytes/sha256 + bundle sha256 over canonical JSON) and hash the
// owner id — raw account ids never travel. Import is untrusted input:
// schema version, every record/store/bundle checksum, bounds, and
// secret-smuggling are re-validated; validateImport is a pure dry-run
// plan (new/identical/conflict), importBundle applies atomically under
// skip/overwrite/fail. Deletion (single, owner-wide, retention purge)
// emits a hash-chained tombstone receipt over hashed record ids;
// verifyDeletion re-checks chain hash, ownership, and actual absence —
// resurrection or tamper reads Failed, never a fake Verified.
// Export/import idempotency keys replay identical work and conflict on
// reuse with different content. Audit is hash-chained, metadata-only.
//
// Honest limits: in-memory library core, NOT HTTP-wired; no download
// endpoint, no cross-device transport, no legal/GDPR workflow — wiring
// must authenticate the owner (ownerId from session, never request
// body) and persist snapshot()/receipts durably for deletion proof to
// survive restart. Snapshot integrity is HMAC-SHA256 when the caller
// supplies integrityKey (wiring must, from the vault); without a key it
// is a plain checksum, labeled forgeable:true. Checksums prove bundle
// integrity, not authorship — a bundle is only as trusted as its source.
import crypto from "node:crypto";
import { redactString, isSecretKey } from "../../shared/redact.mjs";

export const PORTABILITY_FORMAT = "winkit.portability";
export const PORTABILITY_VERSION = 1;

export const PORTABILITY_LIMITS = Object.freeze({
  maxOwners: 100000,
  maxStoresPerOwner: 64,
  maxRecordsPerOwner: 100000,
  maxRecordBytes: 128 * 1024,
  maxBundleBytes: 64 * 1024 * 1024,
  maxOwnerChars: 128,
  maxStoreChars: 64,
  maxIdChars: 256,
  maxIdempotencyEntries: 10000,
  maxReceiptsPerOwner: 10000,
  maxAuditEntries: 10000,
  maxDepth: 12,
});

// The only fields a vault-metadata record may carry. Anything else —
// ciphertext, wrapped keys, fingerprints of key material — is dropped.
export const VAULT_METADATA_FIELDS = Object.freeze([
  "provider", "label", "createdAt", "rotatedAt", "lastUsedAt", "status",
]);

export class PortabilityError extends Error {
  constructor(code, message, state = "Failed") {
    super(message);
    this.name = "PortabilityError";
    this.code = code;
    this.state = state;
  }
}

const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9._@:-]*$/;
const STORE_RE = /^[a-z][a-z0-9-]*$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}
function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}
const clone = (v) => structuredClone(v);

export class PortabilityService {
  constructor({ now = Date.now, integrityKey = null, limits = {} } = {}) {
    if (typeof now !== "function") throw new PortabilityError("INVALID_CLOCK", "now must be a function");
    this._now = now;
    this._integrityKey = integrityKey ? String(integrityKey) : null;
    this._limits = { ...PORTABILITY_LIMITS };
    for (const [k, v] of Object.entries(limits || {})) {
      if (!(k in PORTABILITY_LIMITS)) throw new PortabilityError("INVALID_LIMIT", `unknown limit ${k}`);
      if (!Number.isFinite(v) || v <= 0) throw new PortabilityError("INVALID_LIMIT", `limit ${k} must be positive finite`);
      this._limits[k] = Math.min(Math.floor(v), PORTABILITY_LIMITS[k]);
    }
    this._owners = new Map(); // owner -> Map(store -> Map(id -> record))
    this._receipts = new Map(); // owner -> [receipt]
    this._idem = new Map(); // `${owner}\0${kind}\0${key}` -> {fingerprint, result}
    this._audit = [];
    this._auditTip = "genesis";
    this._seq = 0;
  }

  _time() {
    const t = this._now();
    if (!Number.isFinite(t)) {
      throw new PortabilityError("CLOCK_UNCERTAIN", "clock returned non-finite time", "UNCERTAIN");
    }
    return t;
  }
  _owner(owner) {
    if (typeof owner !== "string" || !owner || owner.length > this._limits.maxOwnerChars
      || owner.includes("\0") || !OWNER_RE.test(owner)) {
      throw new PortabilityError("INVALID_OWNER", "invalid owner id");
    }
    return owner;
  }
  _store(store) {
    if (typeof store !== "string" || store.length > this._limits.maxStoreChars
      || !STORE_RE.test(store) || FORBIDDEN_KEYS.has(store)) {
      throw new PortabilityError("INVALID_STORE", "invalid store name");
    }
    return store;
  }
  _id(id) {
    if (typeof id !== "string" || !id || id.length > this._limits.maxIdChars
      || !ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
      throw new PortabilityError("INVALID_ID", "invalid record id");
    }
    return id;
  }
  _auditLog(owner, action, detail) {
    const entry = {
      seq: ++this._seq, at: this._time(), action,
      ownerHash: sha256(owner).slice(0, 16), ...detail, prevHash: this._auditTip,
    };
    entry.hash = sha256(canonical(entry));
    this._auditTip = entry.hash;
    this._audit.push(entry);
    if (this._audit.length > this._limits.maxAuditEntries) {
      this._audit.splice(0, this._audit.length - this._limits.maxAuditEntries);
    }
  }

  // Drop secret-named/forbidden keys (counted), redact credential shapes
  // in strings (counted). Returns fresh structure; never mutates input.
  _sanitize(value, stats, depth = 0) {
    if (typeof value === "string") {
      const out = redactString(value);
      if (out !== value) stats.redactedValues++;
      return out;
    }
    if (value === null || typeof value === "number" || typeof value === "boolean") {
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new PortabilityError("INVALID_RECORD", "non-finite number in record");
      }
      return value;
    }
    if (Array.isArray(value)) {
      if (depth > this._limits.maxDepth) throw new PortabilityError("INVALID_RECORD", "record nested too deep");
      return value.map((v) => this._sanitize(v, stats, depth + 1));
    }
    if (value && typeof value === "object") {
      if (depth > this._limits.maxDepth) throw new PortabilityError("INVALID_RECORD", "record nested too deep");
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(k) || isSecretKey(k)) { stats.droppedSecretKeys++; continue; }
        out[k] = this._sanitize(v, stats, depth + 1);
      }
      return out;
    }
    throw new PortabilityError("INVALID_RECORD", "record must be JSON-shaped");
  }

  _ownerStores(owner, create) {
    let stores = this._owners.get(owner);
    if (!stores && create) {
      if (this._owners.size >= this._limits.maxOwners) {
        throw new PortabilityError("LIMIT_EXCEEDED", "owner cap reached");
      }
      stores = new Map();
      this._owners.set(owner, stores);
    }
    return stores;
  }
  _recordCount(stores) {
    let n = 0;
    if (stores) for (const m of stores.values()) n += m.size;
    return n;
  }

  putRecord(owner, store, id, data, { updatedAt } = {}) {
    this._owner(owner); this._store(store); this._id(id);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new PortabilityError("INVALID_RECORD", "record data must be an object");
    }
    const stats = { droppedSecretKeys: 0, redactedValues: 0 };
    let clean;
    if (store === "vault-metadata") {
      clean = {};
      for (const [k, v] of Object.entries(data)) {
        if (!VAULT_METADATA_FIELDS.includes(k)) { stats.droppedSecretKeys++; continue; }
        clean[k] = this._sanitize(v, stats);
      }
    } else {
      clean = this._sanitize(data, stats);
    }
    const bytes = Buffer.byteLength(canonical(clean));
    if (bytes > this._limits.maxRecordBytes) {
      throw new PortabilityError("RECORD_TOO_LARGE", `record ${bytes} bytes exceeds cap`);
    }
    const at = updatedAt === undefined ? this._time() : updatedAt;
    if (!Number.isFinite(at)) throw new PortabilityError("INVALID_RECORD", "updatedAt must be finite");
    const stores = this._ownerStores(owner, true);
    let map = stores.get(store);
    if (!map) {
      if (stores.size >= this._limits.maxStoresPerOwner) {
        throw new PortabilityError("LIMIT_EXCEEDED", "store cap reached");
      }
      map = new Map(); stores.set(store, map);
    }
    if (!map.has(id) && this._recordCount(stores) >= this._limits.maxRecordsPerOwner) {
      throw new PortabilityError("LIMIT_EXCEEDED", "record cap reached");
    }
    map.set(id, { id, updatedAt: at, data: clean });
    this._auditLog(owner, "put", { store, idHash: sha256(id).slice(0, 16) });
    return { state: "Verified", store, id, bytes, ...stats };
  }

  getRecord(owner, store, id) {
    this._owner(owner); this._store(store); this._id(id);
    const rec = this._owners.get(owner)?.get(store)?.get(id);
    if (!rec) throw new PortabilityError("NOT_FOUND", "record not found");
    return clone(rec);
  }

  _bundleFor(owner, onlyStores) {
    const stores = this._owners.get(owner);
    const out = {};
    const manifestStores = [];
    let totalRecords = 0, totalBytes = 0;
    const names = stores ? [...stores.keys()].sort() : [];
    for (const name of names) {
      if (onlyStores && !onlyStores.includes(name)) continue;
      const records = [...stores.get(name).values()]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((r) => ({ id: r.id, updatedAt: r.updatedAt, data: clone(r.data),
          sha256: sha256(canonical({ id: r.id, updatedAt: r.updatedAt, data: r.data })) }));
      const bytes = Buffer.byteLength(canonical(records));
      out[name] = records;
      manifestStores.push({ name, count: records.length, bytes,
        sha256: sha256(canonical(records.map((r) => r.sha256))) });
      totalRecords += records.length; totalBytes += bytes;
    }
    if (totalBytes > this._limits.maxBundleBytes) {
      throw new PortabilityError("BUNDLE_TOO_LARGE", "export exceeds bundle byte cap; export per-store or chunked");
    }
    return { out, manifestStores, totalRecords, totalBytes };
  }

  exportBundle(owner, { stores: onlyStores, idempotencyKey } = {}) {
    this._owner(owner);
    if (onlyStores !== undefined) {
      if (!Array.isArray(onlyStores)) throw new PortabilityError("INVALID_STORE", "stores must be an array");
      onlyStores.forEach((s) => this._store(s));
    }
    const { out, manifestStores, totalRecords, totalBytes } = this._bundleFor(owner, onlyStores);
    const bundleSha256 = sha256(canonical({ stores: out, manifest: manifestStores }));
    if (idempotencyKey !== undefined) {
      const key = `${owner}\0export\0${String(idempotencyKey)}`;
      const prior = this._idem.get(key);
      if (prior) {
        if (prior.fingerprint !== bundleSha256) {
          throw new PortabilityError("IDEMPOTENCY_CONFLICT", "idempotency key reused with different content");
        }
        return { ...clone(prior.result), replayed: true };
      }
      const bundle = this._makeBundle(owner, out, manifestStores, totalRecords, totalBytes, bundleSha256);
      this._rememberIdem(key, bundleSha256, bundle);
      this._auditLog(owner, "export", { totalRecords, bundleSha256: bundleSha256.slice(0, 16) });
      return clone(bundle);
    }
    const bundle = this._makeBundle(owner, out, manifestStores, totalRecords, totalBytes, bundleSha256);
    this._auditLog(owner, "export", { totalRecords, bundleSha256: bundleSha256.slice(0, 16) });
    return bundle;
  }

  _makeBundle(owner, stores, manifestStores, totalRecords, totalBytes, bundleSha256) {
    return {
      format: PORTABILITY_FORMAT, version: PORTABILITY_VERSION, state: "Verified",
      exportId: `exp_${bundleSha256.slice(0, 24)}`,
      ownerHash: sha256(owner), createdAt: this._time(),
      provenance: { source: "winkit-daemon", freshness: "at-export" },
      manifest: { stores: manifestStores, totalRecords, totalBytes, bundleSha256 },
      stores,
    };
  }

  _rememberIdem(key, fingerprint, result) {
    if (this._idem.size >= this._limits.maxIdempotencyEntries) {
      this._idem.delete(this._idem.keys().next().value);
    }
    this._idem.set(key, { fingerprint, result: clone(result) });
  }

  exportChunks(owner, { maxChunkBytes = 256 * 1024 } = {}) {
    this._owner(owner);
    if (!Number.isFinite(maxChunkBytes) || maxChunkBytes < 1024) {
      throw new PortabilityError("INVALID_CHUNKS", "maxChunkBytes must be >= 1024");
    }
    const bundle = this.exportBundle(owner);
    const flat = [];
    for (const [store, records] of Object.entries(bundle.stores)) {
      for (const r of records) flat.push({ store, ...r });
    }
    const header = { format: bundle.format, version: bundle.version,
      exportId: bundle.exportId, ownerHash: bundle.ownerHash,
      createdAt: bundle.createdAt, manifest: bundle.manifest };
    const groups = [];
    const headerBytes = Buffer.byteLength(canonical(header)) + 256;
    let cur = [], curBytes = headerBytes;
    for (const rec of flat) {
      const b = Buffer.byteLength(canonical(rec)) + 1;
      if (cur.length && curBytes + b > maxChunkBytes) { groups.push(cur); cur = []; curBytes = headerBytes; }
      cur.push(rec); curBytes += b;
    }
    if (cur.length || !groups.length) groups.push(cur);
    return groups.map((records, index) => {
      const chunk = { ...clone(header), index, total: groups.length, records };
      chunk.chunkSha256 = sha256(canonical({ index, total: groups.length, records,
        bundleSha256: bundle.manifest.bundleSha256 }));
      return chunk;
    });
  }

  // Pure dry-run: validates structure/checksums/bounds and classifies
  // each record new/identical/conflict against the owner's current data.
  validateImport(owner, bundle) {
    this._owner(owner);
    const issues = [];
    const counts = { new: 0, identical: 0, conflict: 0, invalid: 0, droppedSecretKeys: 0 };
    const fail = (code, message) => issues.push({ code, message });
    if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
      return { state: "Failed", counts, issues: [{ code: "INVALID_BUNDLE", message: "bundle must be an object" }] };
    }
    if (bundle.format !== PORTABILITY_FORMAT) fail("INVALID_FORMAT", "unknown bundle format");
    if (bundle.version !== PORTABILITY_VERSION) fail("UNSUPPORTED_VERSION", `version ${bundle.version} not supported`);
    if (!bundle.stores || typeof bundle.stores !== "object" || Array.isArray(bundle.stores)
      || !bundle.manifest || typeof bundle.manifest !== "object") {
      fail("INVALID_BUNDLE", "bundle missing stores/manifest");
      return { state: "Failed", counts, issues };
    }
    const storeNames = Object.keys(bundle.stores);
    if (storeNames.length > this._limits.maxStoresPerOwner) fail("LIMIT_EXCEEDED", "too many stores");
    let total = 0;
    const manifestByName = new Map((bundle.manifest.stores || []).map((s) => [s?.name, s]));
    for (const name of storeNames) {
      try { this._store(name); } catch { fail("INVALID_STORE", `invalid store ${name}`); continue; }
      const records = bundle.stores[name];
      if (!Array.isArray(records)) { fail("INVALID_BUNDLE", `store ${name} not an array`); continue; }
      total += records.length;
      const hashes = [];
      for (const rec of records) {
        if (!rec || typeof rec !== "object" || !rec.data || typeof rec.data !== "object") {
          counts.invalid++; fail("INVALID_RECORD", `malformed record in ${name}`); continue;
        }
        try { this._id(rec.id); } catch { counts.invalid++; fail("INVALID_ID", `invalid id in ${name}`); continue; }
        if (!Number.isFinite(rec.updatedAt)) { counts.invalid++; fail("INVALID_RECORD", "updatedAt not finite"); continue; }
        const expect = sha256(canonical({ id: rec.id, updatedAt: rec.updatedAt, data: rec.data }));
        if (rec.sha256 !== expect) { counts.invalid++; fail("CHECKSUM_MISMATCH", `record ${name}/${rec.id} checksum mismatch`); continue; }
        hashes.push(rec.sha256);
        if (Buffer.byteLength(canonical(rec.data)) > this._limits.maxRecordBytes) {
          counts.invalid++; fail("RECORD_TOO_LARGE", `record ${name}/${rec.id} too large`); continue;
        }
        const stats = { droppedSecretKeys: 0, redactedValues: 0 };
        try { this._sanitize(rec.data, stats); } catch { counts.invalid++; fail("INVALID_RECORD", "unsanitizable record"); continue; }
        counts.droppedSecretKeys += stats.droppedSecretKeys + stats.redactedValues;
        const existing = this._owners.get(owner)?.get(name)?.get(rec.id);
        if (!existing) counts.new++;
        else if (canonical(existing.data) === canonical(this._cleanForStore(name, rec.data))) counts.identical++;
        else counts.conflict++;
      }
      const m = manifestByName.get(name);
      if (!m || m.count !== records.length
        || m.sha256 !== sha256(canonical(hashes))) {
        fail("CHECKSUM_MISMATCH", `store ${name} manifest mismatch`);
      }
    }
    if (total > this._limits.maxRecordsPerOwner) fail("LIMIT_EXCEEDED", "bundle exceeds record cap");
    if (bundle.manifest.totalRecords !== total) fail("CHECKSUM_MISMATCH", "manifest totalRecords mismatch");
    const expectBundle = sha256(canonical({ stores: bundle.stores, manifest: bundle.manifest.stores }));
    if (bundle.manifest.bundleSha256 !== expectBundle) fail("CHECKSUM_MISMATCH", "bundle checksum mismatch");
    const hardFail = issues.length > 0;
    return {
      state: hardFail ? "Failed" : (counts.conflict || counts.droppedSecretKeys ? "Degraded" : "Verified"),
      counts, issues,
    };
  }

  _cleanForStore(store, data) {
    const stats = { droppedSecretKeys: 0, redactedValues: 0 };
    if (store === "vault-metadata") {
      const clean = {};
      for (const [k, v] of Object.entries(data)) {
        if (VAULT_METADATA_FIELDS.includes(k)) clean[k] = this._sanitize(v, stats);
      }
      return clean;
    }
    return this._sanitize(data, stats);
  }

  importBundle(owner, bundle, { conflictPolicy = "skip", dryRun = false, idempotencyKey } = {}) {
    this._owner(owner);
    if (!["skip", "overwrite", "fail"].includes(conflictPolicy)) {
      throw new PortabilityError("INVALID_POLICY", "conflictPolicy must be skip|overwrite|fail");
    }
    const fingerprint = sha256(canonical(bundle ?? null));
    if (idempotencyKey !== undefined && !dryRun) {
      const prior = this._idem.get(`${owner}\0import\0${String(idempotencyKey)}`);
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw new PortabilityError("IDEMPOTENCY_CONFLICT", "idempotency key reused with different bundle");
        }
        return { ...clone(prior.result), replayed: true };
      }
    }
    const plan = this.validateImport(owner, bundle);
    const counts = { imported: 0, overwritten: 0, skipped: 0,
      identical: plan.counts.identical, conflict: plan.counts.conflict,
      droppedSecretKeys: plan.counts.droppedSecretKeys };
    if (dryRun) return { state: plan.state, dryRun: true, counts, issues: plan.issues };
    if (plan.state === "Failed" || (conflictPolicy === "fail" && plan.counts.conflict > 0)) {
      const result = { state: "Failed", dryRun: false, counts, issues: plan.issues.length
        ? plan.issues : [{ code: "CONFLICT", message: "conflicts present and policy=fail" }] };
      this._auditLog(owner, "import-failed", { conflict: counts.conflict });
      return result; // atomic: nothing applied
    }
    // Validate-then-apply: every record already checksummed above, so
    // application cannot partially fail on bundle content.
    for (const [name, records] of Object.entries(bundle.stores)) {
      for (const rec of records) {
        const existing = this._owners.get(owner)?.get(name)?.get(rec.id);
        const clean = this._cleanForStore(name, rec.data);
        if (existing && canonical(existing.data) === canonical(clean)) continue;
        if (existing && conflictPolicy === "skip") { counts.skipped++; continue; }
        this.putRecord(owner, name, rec.id, clean, { updatedAt: rec.updatedAt });
        if (existing) counts.overwritten++; else counts.imported++;
      }
    }
    const result = { state: counts.skipped || counts.droppedSecretKeys ? "Degraded" : "Verified",
      dryRun: false, counts, issues: plan.issues };
    if (idempotencyKey !== undefined) {
      this._rememberIdem(`${owner}\0import\0${String(idempotencyKey)}`, fingerprint, result);
    }
    this._auditLog(owner, "import", { imported: counts.imported, overwritten: counts.overwritten, skipped: counts.skipped });
    return result;
  }

  _receipt(owner, deleted) {
    // deleted: [{store, id}] — receipt carries only hashed ids.
    const perStore = {};
    for (const d of deleted) perStore[d.store] = (perStore[d.store] || 0) + 1;
    const prior = this._receipts.get(owner) || [];
    const receipt = {
      format: "winkit.deletion-receipt", version: 1,
      receiptId: `del_${sha256(`${owner}\0${this._time()}\0${prior.length}`).slice(0, 24)}`,
      ownerHash: sha256(owner), deletedAt: this._time(),
      perStore, totalDeleted: deleted.length,
      idHashes: deleted.map((d) => sha256(`${d.store}\0${d.id}`)).sort(),
      prevHash: prior.length ? prior[prior.length - 1].hash : "genesis",
    };
    receipt.hash = sha256(canonical(receipt));
    prior.push(receipt);
    if (prior.length > this._limits.maxReceiptsPerOwner) prior.splice(0, prior.length - this._limits.maxReceiptsPerOwner);
    this._receipts.set(owner, prior);
    this._auditLog(owner, "delete", { totalDeleted: deleted.length, receiptHash: receipt.hash.slice(0, 16) });
    return clone(receipt);
  }

  deleteRecord(owner, store, id) {
    this._owner(owner); this._store(store); this._id(id);
    const map = this._owners.get(owner)?.get(store);
    if (!map?.has(id)) throw new PortabilityError("NOT_FOUND", "record not found");
    map.delete(id);
    return this._receipt(owner, [{ store, id }]);
  }

  deleteOwnerData(owner, { stores: onlyStores } = {}) {
    this._owner(owner);
    const stores = this._owners.get(owner);
    const deleted = [];
    if (stores) {
      for (const [name, map] of stores) {
        if (onlyStores && !onlyStores.includes(name)) continue;
        for (const id of map.keys()) deleted.push({ store: name, id });
        map.clear();
      }
    }
    return this._receipt(owner, deleted);
  }

  purgeExpired(owner, { maxAgeMs } = {}) {
    this._owner(owner);
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      throw new PortabilityError("INVALID_RETENTION", "maxAgeMs must be finite >= 0");
    }
    const cutoff = this._time() - maxAgeMs;
    const deleted = [];
    const stores = this._owners.get(owner);
    if (stores) {
      for (const [name, map] of stores) {
        for (const [id, rec] of map) {
          if (rec.updatedAt < cutoff) { deleted.push({ store: name, id }); map.delete(id); }
        }
      }
    }
    return this._receipt(owner, deleted);
  }

  verifyDeletion(owner, receipt) {
    this._owner(owner);
    const fail = (reason) => ({ state: "Failed", reason });
    if (!receipt || typeof receipt !== "object") return fail("malformed receipt");
    if (receipt.ownerHash !== sha256(owner)) return fail("receipt belongs to another owner");
    const { hash, ...rest } = receipt;
    if (hash !== sha256(canonical(rest))) return fail("receipt hash mismatch (tampered)");
    const known = (this._receipts.get(owner) || []).some((r) => r.hash === hash);
    if (!known) return { state: "UNCERTAIN", reason: "receipt not in this service's chain (may predate restart)" };
    // Actual absence: no live record may match a tombstoned id hash.
    const tomb = new Set(receipt.idHashes || []);
    const stores = this._owners.get(owner);
    if (stores) {
      for (const [name, map] of stores) {
        for (const id of map.keys()) {
          if (tomb.has(sha256(`${name}\0${id}`))) return fail("deleted record present again (resurrected)");
        }
      }
    }
    return { state: "Verified", totalDeleted: receipt.totalDeleted, deletedAt: receipt.deletedAt };
  }

  audit() { return clone(this._audit); }

  verifyAuditChain() {
    let prev = this._audit.length && this._audit[0].seq > 1 ? this._audit[0].prevHash : "genesis";
    for (const entry of this._audit) {
      const { hash, ...rest } = entry;
      if (entry.prevHash !== prev || hash !== sha256(canonical(rest))) {
        return { state: "Failed", atSeq: entry.seq };
      }
      prev = hash;
    }
    return { state: "Verified", entries: this._audit.length, truncated: this._audit.length > 0 && this._audit[0].seq > 1 };
  }

  snapshot() {
    const owners = [...this._owners.entries()].map(([owner, stores]) => ({
      owner,
      stores: Object.fromEntries([...stores.entries()].map(([name, map]) => [name, [...map.values()]])),
    }));
    const body = { format: "winkit.portability-snapshot", version: 1, owners,
      receipts: Object.fromEntries(this._receipts), audit: this._audit, auditTip: this._auditTip, seq: this._seq };
    const integrity = this._integrityKey
      ? crypto.createHmac("sha256", this._integrityKey).update(canonical(body)).digest("hex")
      : sha256(canonical(body));
    return { ...body, integrity, forgeable: !this._integrityKey };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object" || snap.format !== "winkit.portability-snapshot" || snap.version !== 1) {
      throw new PortabilityError("SNAPSHOT_INTEGRITY", "malformed snapshot");
    }
    const { integrity, forgeable, ...body } = snap;
    const expect = this._integrityKey
      ? crypto.createHmac("sha256", this._integrityKey).update(canonical(body)).digest("hex")
      : sha256(canonical(body));
    if (integrity !== expect) throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot integrity check failed");
    if (!Array.isArray(body.owners) || body.owners.length > this._limits.maxOwners) {
      throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot owner list invalid");
    }
    // Revalidate everything into fresh maps first; swap only on success.
    const owners = new Map();
    for (const entry of body.owners) {
      this._owner(entry?.owner);
      const stores = new Map();
      let count = 0;
      for (const [name, records] of Object.entries(entry.stores || {})) {
        this._store(name);
        if (!Array.isArray(records)) throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot store invalid");
        const map = new Map();
        for (const rec of records) {
          this._id(rec?.id);
          if (!Number.isFinite(rec.updatedAt) || !rec.data || typeof rec.data !== "object") {
            throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot record invalid");
          }
          const clean = this._cleanForStore(name, rec.data);
          if (canonical(clean) !== canonical(rec.data)) {
            throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot record carries secret-shaped data");
          }
          if (Buffer.byteLength(canonical(clean)) > this._limits.maxRecordBytes) {
            throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot record too large");
          }
          map.set(rec.id, { id: rec.id, updatedAt: rec.updatedAt, data: clean });
          if (++count > this._limits.maxRecordsPerOwner) {
            throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot exceeds record cap");
          }
        }
        stores.set(name, map);
      }
      if (stores.size > this._limits.maxStoresPerOwner) {
        throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot exceeds store cap");
      }
      owners.set(entry.owner, stores);
    }
    const receipts = new Map();
    for (const [owner, list] of Object.entries(body.receipts || {})) {
      this._owner(owner);
      if (!Array.isArray(list) || list.length > this._limits.maxReceiptsPerOwner) {
        throw new PortabilityError("SNAPSHOT_INTEGRITY", "snapshot receipts invalid");
      }
      receipts.set(owner, clone(list));
    }
    this._owners = owners;
    this._receipts = receipts;
    this._audit = Array.isArray(body.audit) ? clone(body.audit).slice(-this._limits.maxAuditEntries) : [];
    this._auditTip = typeof body.auditTip === "string" ? body.auditTip : "genesis";
    this._seq = Number.isFinite(body.seq) ? body.seq : this._audit.length;
    this._idem = new Map();
    return { state: "Verified", owners: owners.size };
  }
}

// Reassemble exportChunks() output (any order) into a bundle that
// validateImport/importBundle accept. Every chunk checksum and the
// bundle checksum are verified; gaps/duplicates/tamper throw.
export function reassembleChunks(chunks) {
  const bad = (msg) => new PortabilityError("INVALID_CHUNKS", msg);
  if (!Array.isArray(chunks) || !chunks.length) throw bad("no chunks");
  const first = chunks[0];
  if (first.format !== PORTABILITY_FORMAT || first.version !== PORTABILITY_VERSION) throw bad("bad chunk format");
  const total = first.total;
  if (!Number.isInteger(total) || total !== chunks.length) throw bad("chunk count mismatch (missing or extra chunks)");
  const byIndex = new Map();
  for (const ch of chunks) {
    if (!ch || ch.exportId !== first.exportId || ch.total !== total
      || !Number.isInteger(ch.index) || ch.index < 0 || ch.index >= total
      || byIndex.has(ch.index) || !Array.isArray(ch.records)) throw bad("inconsistent chunk set");
    const expect = sha256(canonical({ index: ch.index, total, records: ch.records,
      bundleSha256: ch.manifest?.bundleSha256 }));
    if (ch.chunkSha256 !== expect) {
      throw new PortabilityError("CHECKSUM_MISMATCH", `chunk ${ch.index} checksum mismatch`);
    }
    byIndex.set(ch.index, ch);
  }
  const stores = {};
  for (let i = 0; i < total; i++) {
    for (const rec of byIndex.get(i).records) {
      const { store, ...rest } = rec;
      (stores[store] ||= []).push(rest);
    }
  }
  for (const name of Object.keys(stores)) stores[name].sort((a, b) => a.id.localeCompare(b.id));
  // Stores with zero records travel only in the manifest; restore them.
  for (const m of first.manifest?.stores || []) if (!(m.name in stores)) stores[m.name] = [];
  const bundle = { format: first.format, version: first.version, state: "Verified",
    exportId: first.exportId, ownerHash: first.ownerHash, createdAt: first.createdAt,
    provenance: { source: "winkit-daemon", freshness: "at-export" },
    manifest: first.manifest, stores };
  const expectBundle = sha256(canonical({ stores: bundle.stores, manifest: bundle.manifest.stores }));
  if (bundle.manifest.bundleSha256 !== expectBundle) {
    throw new PortabilityError("CHECKSUM_MISMATCH", "reassembled bundle checksum mismatch");
  }
  return bundle;
}
