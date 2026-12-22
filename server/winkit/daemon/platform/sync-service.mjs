// Step 75 — sync service core: encrypted cross-device sync of
// settings/contexts/history/artifacts with conflict resolution.
//
// Gap this closes (measured on origin/main a4aa3f42): no sync service
// existed (grep syncService/vectorClock in server/ = 0); settings,
// contexts and history lived device-local (localStorage), so a second
// device started blank and there was no conflict story at all.
//
// Design: the server stores OPAQUE ciphertext only. Clients encrypt
// with a key the server never sees (browser vault, step 51) and send
// base64 ciphertext + its sha256; the hash is verified over the exact
// decoded bytes, so a corrupted/truncated upload is refused, never
// stored. Plaintext, keys and provider secrets never reach this
// service by construction — there is no field that could carry them
// and the audit log records metadata only.
//
// Conflict resolution is compare-and-swap, not last-writer-wins:
// every put/remove names the baseVersion it was made against; a stale
// base is refused with version_conflict (current version in the
// error) so the client re-pulls, merges locally where plaintext
// lives, and retries. Nothing is silently overwritten. Deletes are
// tombstones that travel through delta pull like any change.
// Idempotency keys make retries exactly-once: same key + same payload
// replays the original result; same key + different payload is
// refused. Pull is cursor-based on a per-account monotonic seq with
// bounded pages.
//
// Honest limits: in-memory core, not yet HTTP-wired or persisted
// (follow-up slice); snapshot/restore is the persistence seam and is
// integrity-hashed. Encryption itself is client-side — this service
// cannot verify a blob was actually encrypted, only that it is
// bounded, hash-consistent opaque bytes. Account auth is the caller's
// job (step 74 identity); accountId here is an already-authenticated
// scope. Bounds on every axis: devices/account, records/account,
// blob bytes, total retained bytes, pull page, idempotency entries,
// audit ring (hash-anchored).

import { createHash } from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const SYNC_LIMITS = Object.freeze({
  maxDevicesPerAccount: 16,
  maxRecordsPerAccount: 10000,
  maxBlobBytes: 1024 * 1024,
  maxRetainedBytesPerAccount: 64 * 1024 * 1024,
  maxPullPage: 500,
  maxIdempotencyEntries: 10000,
  maxAuditEntries: 10000,
  maxLabelChars: 80,
  maxAccounts: 100000,
});

export const SYNC_COLLECTIONS = Object.freeze(["settings", "contexts", "history", "artifacts"]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export class SyncError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SyncError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const hash = (s) => createHash("sha256").update(s).digest("hex");
const fail = (code, msg, extra) => { throw new SyncError(code, msg, extra); };

function validId(v) {
  return typeof v === "string" && ID_RE.test(v) && v !== "__proto__" && v !== "constructor" && v !== "prototype";
}

export class SyncService {
  #now;
  #accounts = new Map(); // accountId -> state

  constructor({ now = () => Date.now() } = {}) { this.#now = now; }

  #acct(accountId, create = false) {
    if (typeof accountId !== "string" || !accountId || accountId.length > 128) {
      fail("invalid_account", "accountId must be a non-empty string <=128 chars");
    }
    let a = this.#accounts.get(accountId);
    if (!a && create) {
      if (this.#accounts.size >= SYNC_LIMITS.maxAccounts) fail("capacity", "account capacity");
      a = { devices: new Map(), records: new Map(), seq: 0, retainedBytes: 0,
            idempotency: new Map(), audit: [], auditAnchor: "genesis" };
      this.#accounts.set(accountId, a);
    }
    return a ?? null;
  }

  #audit(a, event, fields) {
    const prev = a.audit.length ? a.audit[a.audit.length - 1].hash : a.auditAnchor;
    const entry = { seq: a.seq, at: this.#now(), event, ...fields, prev };
    entry.hash = hash(JSON.stringify(entry));
    a.audit.push(entry);
    if (a.audit.length > SYNC_LIMITS.maxAuditEntries) {
      const dropped = a.audit.splice(0, a.audit.length - SYNC_LIMITS.maxAuditEntries);
      a.auditAnchor = dropped[dropped.length - 1].hash;
    }
  }

  registerDevice(accountId, { deviceId, label = "" } = {}) {
    const a = this.#acct(accountId, true);
    if (!validId(deviceId)) fail("invalid_device", "deviceId must match [A-Za-z0-9._-], 1-128 chars");
    if (a.devices.has(deviceId)) fail("device_exists", `device ${deviceId} already registered`);
    if (a.devices.size >= SYNC_LIMITS.maxDevicesPerAccount) fail("device_limit", "device limit reached; revoke one first");
    const dev = { deviceId, label: redactString(String(label ?? "").slice(0, 8192)).slice(0, SYNC_LIMITS.maxLabelChars),
                  registeredAt: this.#now(), revokedAt: null };
    a.devices.set(deviceId, dev);
    this.#audit(a, "device.register", { deviceId });
    return { ...dev };
  }

  listDevices(accountId) {
    const a = this.#acct(accountId);
    return a ? [...a.devices.values()].map((d) => ({ ...d })) : [];
  }

  revokeDevice(accountId, deviceId) {
    const a = this.#acct(accountId);
    const dev = a?.devices.get(deviceId);
    if (!dev) fail("unknown_device", `unknown device ${deviceId}`);
    if (!dev.revokedAt) { dev.revokedAt = this.#now(); this.#audit(a, "device.revoke", { deviceId }); }
    return { ...dev };
  }

  #writer(a, deviceId) {
    const dev = a.devices.get(deviceId);
    if (!dev) fail("unknown_device", `unknown device ${deviceId}`);
    if (dev.revokedAt) fail("device_revoked", `device ${deviceId} is revoked`);
    return dev;
  }

  #checkCollectionRecord(collection, recordId) {
    if (!SYNC_COLLECTIONS.includes(collection)) fail("invalid_collection", `collection must be one of ${SYNC_COLLECTIONS.join("/")}`);
    if (!validId(recordId)) fail("invalid_record", "recordId must match [A-Za-z0-9._-], 1-128 chars");
  }

  // Idempotency gate: returns replayed result or null; records on commit.
  #idem(a, key, fingerprint) {
    if (typeof key !== "string" || !key || key.length > 128) fail("invalid_idempotency_key", "idempotencyKey required, <=128 chars");
    const seen = a.idempotency.get(key);
    if (!seen) return null;
    if (seen.fingerprint !== fingerprint) fail("idempotency_conflict", "idempotencyKey already used with a different payload");
    return { ...seen.result, duplicate: true };
  }

  #idemCommit(a, key, fingerprint, result) {
    a.idempotency.set(key, { fingerprint, result });
    if (a.idempotency.size > SYNC_LIMITS.maxIdempotencyEntries) {
      a.idempotency.delete(a.idempotency.keys().next().value); // FIFO evict oldest
    }
  }

  put(accountId, { deviceId, collection, recordId, ciphertext, sha256, baseVersion, idempotencyKey } = {}) {
    const a = this.#acct(accountId, true);
    this.#writer(a, deviceId);
    this.#checkCollectionRecord(collection, recordId);
    if (typeof ciphertext !== "string" || !ciphertext ||
        ciphertext.length > Math.ceil(SYNC_LIMITS.maxBlobBytes / 3) * 4 + 4 ||
        !B64_RE.test(ciphertext)) {
      fail("invalid_ciphertext", "ciphertext must be non-empty base64");
    }
    const bytes = Buffer.from(ciphertext, "base64");
    if (bytes.length > SYNC_LIMITS.maxBlobBytes) fail("blob_too_large", `blob exceeds ${SYNC_LIMITS.maxBlobBytes} bytes`);
    if (typeof sha256 !== "string" || !SHA_RE.test(sha256)) fail("invalid_hash", "sha256 must be 64 lowercase hex chars");
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
      fail("hash_mismatch", "sha256 does not match ciphertext bytes");
    }
    const fingerprint = hash(JSON.stringify(["put", collection, recordId, sha256, baseVersion]));
    const replay = this.#idem(a, idempotencyKey, fingerprint);
    if (replay) return replay;

    const key = `${collection}/${recordId}`;
    const cur = a.records.get(key);
    const curVersion = cur ? cur.version : 0;
    if (baseVersion !== curVersion) {
      fail("version_conflict", `baseVersion ${baseVersion} != current ${curVersion}; re-pull and merge`, { currentVersion: curVersion });
    }
    if (!cur && a.records.size >= SYNC_LIMITS.maxRecordsPerAccount) fail("record_limit", "record limit reached");
    const delta = bytes.length - (cur && !cur.deleted ? cur.bytes : 0);
    if (a.retainedBytes + delta > SYNC_LIMITS.maxRetainedBytesPerAccount) fail("quota_exceeded", "retained-bytes quota exceeded");

    a.seq += 1;
    a.retainedBytes += delta;
    const rec = { collection, recordId, ciphertext, sha256, bytes: bytes.length,
                  version: curVersion + 1, seq: a.seq, deleted: false,
                  updatedBy: deviceId, updatedAt: this.#now() };
    a.records.set(key, rec);
    const result = { collection, recordId, version: rec.version, seq: rec.seq, duplicate: false };
    this.#idemCommit(a, idempotencyKey, fingerprint, result);
    this.#audit(a, "record.put", { deviceId, collection, recordId, version: rec.version, bytes: rec.bytes });
    return result;
  }

  remove(accountId, { deviceId, collection, recordId, baseVersion, idempotencyKey } = {}) {
    const a = this.#acct(accountId, true);
    this.#writer(a, deviceId);
    this.#checkCollectionRecord(collection, recordId);
    const fingerprint = hash(JSON.stringify(["remove", collection, recordId, baseVersion]));
    const replay = this.#idem(a, idempotencyKey, fingerprint);
    if (replay) return replay;
    const key = `${collection}/${recordId}`;
    const cur = a.records.get(key);
    const curVersion = cur ? cur.version : 0;
    if (baseVersion !== curVersion) {
      fail("version_conflict", `baseVersion ${baseVersion} != current ${curVersion}; re-pull and merge`, { currentVersion: curVersion });
    }
    if (!cur || cur.deleted) fail("not_found", "no live record to delete");
    a.seq += 1;
    a.retainedBytes -= cur.bytes;
    const rec = { collection, recordId, ciphertext: null, sha256: null, bytes: 0,
                  version: curVersion + 1, seq: a.seq, deleted: true,
                  updatedBy: deviceId, updatedAt: this.#now() };
    a.records.set(key, rec);
    const result = { collection, recordId, version: rec.version, seq: rec.seq, deleted: true, duplicate: false };
    this.#idemCommit(a, idempotencyKey, fingerprint, result);
    this.#audit(a, "record.remove", { deviceId, collection, recordId, version: rec.version });
    return result;
  }

  get(accountId, collection, recordId) {
    const a = this.#acct(accountId);
    if (!a) return null;
    this.#checkCollectionRecord(collection, recordId);
    const rec = a.records.get(`${collection}/${recordId}`);
    return rec ? { ...rec } : null;
  }

  pull(accountId, { sinceSeq = 0, limit = SYNC_LIMITS.maxPullPage } = {}) {
    const a = this.#acct(accountId);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) fail("invalid_cursor", "sinceSeq must be a non-negative integer");
    if (!a) return { changes: [], nextSeq: 0, hasMore: false, headSeq: 0 };
    if (sinceSeq > a.seq) fail("cursor_ahead", `sinceSeq ${sinceSeq} is ahead of head ${a.seq}; full re-pull from 0`, { headSeq: a.seq });
    const page = Math.min(Math.max(1, Number.isSafeInteger(limit) ? limit : SYNC_LIMITS.maxPullPage), SYNC_LIMITS.maxPullPage);
    const changed = [...a.records.values()].filter((r) => r.seq > sinceSeq).sort((x, y) => x.seq - y.seq);
    const slice = changed.slice(0, page);
    return {
      changes: slice.map((r) => ({ ...r })),
      nextSeq: slice.length ? slice[slice.length - 1].seq : sinceSeq,
      hasMore: changed.length > slice.length,
      headSeq: a.seq,
    };
  }

  auditLog(accountId) {
    const a = this.#acct(accountId);
    return a ? a.audit.map((e) => ({ ...e })) : [];
  }

  verifyAudit(accountId) {
    const a = this.#acct(accountId);
    if (!a) return true;
    let prev = a.auditAnchor;
    for (const e of a.audit) {
      if (e.prev !== prev) return false;
      const { hash: h, ...rest } = e;
      if (hash(JSON.stringify(rest)) !== h) return false;
      prev = h;
    }
    return true;
  }

  snapshot(accountId) {
    const a = this.#acct(accountId);
    const body = {
      accountId, seq: a ? a.seq : 0, retainedBytes: a ? a.retainedBytes : 0,
      devices: a ? [...a.devices.values()].map((d) => ({ ...d })) : [],
      records: a ? [...a.records.values()].map((r) => ({ ...r })) : [],
      auditAnchor: a ? a.auditAnchor : "genesis",
      audit: a ? a.audit.map((e) => ({ ...e })) : [],
    };
    return { ...body, integrity: hash(JSON.stringify(body)) };
  }

  restore(accountId, snap) {
    if (!snap || typeof snap !== "object") fail("snapshot_integrity", "snapshot must be an object");
    if (snap.accountId !== accountId) fail("snapshot_account", "snapshot belongs to a different account");
    const { integrity, ...body } = snap;
    if (typeof integrity !== "string" || hash(JSON.stringify(body)) !== integrity) {
      fail("snapshot_integrity", "snapshot integrity hash mismatch");
    }
    const bad = (m) => fail("snapshot_integrity", m);
    if (!Array.isArray(body.devices) || !Array.isArray(body.records) || !Array.isArray(body.audit)
        || body.devices.length > SYNC_LIMITS.maxDevicesPerAccount
        || body.records.length > SYNC_LIMITS.maxRecordsPerAccount
        || body.audit.length > SYNC_LIMITS.maxAuditEntries
        || body.audit.some((e) => !e || typeof e !== "object" || Array.isArray(e))
        || typeof body.auditAnchor !== "string" || body.auditAnchor.length > 64
        || !Number.isSafeInteger(body.seq) || body.seq < 0) {
      bad("snapshot shape/bounds invalid");
    }
    // Integrity is an unkeyed hash (corruption check, not authenticity):
    // validate every field, recompute bytes from the ciphertext itself
    // (a lying bytes:0 must not bypass the retained-bytes quota), and
    // refuse seq regression (new writes would reuse cursors pullers
    // already passed, silently dropping changes).
    const devices = new Map();
    for (const d of body.devices) {
      if (!d || typeof d !== "object" || !validId(d.deviceId) || devices.has(d.deviceId)
          || typeof d.label !== "string" || d.label.length > SYNC_LIMITS.maxLabelChars
          || !Number.isFinite(d.registeredAt)
          || !(d.revokedAt === null || Number.isFinite(d.revokedAt))) bad("device shape");
      devices.set(d.deviceId, { deviceId: d.deviceId, label: redactString(d.label),
        registeredAt: d.registeredAt, revokedAt: d.revokedAt });
    }
    const records = new Map();
    let retained = 0, maxSeq = 0;
    for (const r of body.records) {
      if (!r || typeof r !== "object" || !SYNC_COLLECTIONS.includes(r.collection)
          || !validId(r.recordId) || records.has(`${r.collection}/${r.recordId}`)
          || !Number.isSafeInteger(r.version) || r.version < 1
          || !Number.isSafeInteger(r.seq) || r.seq < 1 || r.seq > body.seq
          || typeof r.deleted !== "boolean" || !validId(r.updatedBy)
          || !Number.isFinite(r.updatedAt)) bad("record shape");
      let bytes = 0;
      if (r.deleted) {
        if (r.ciphertext !== null || r.sha256 !== null) bad("tombstone shape");
      } else {
        if (typeof r.ciphertext !== "string" || !r.ciphertext
            || r.ciphertext.length > Math.ceil(SYNC_LIMITS.maxBlobBytes / 3) * 4 + 4
            || !B64_RE.test(r.ciphertext)
            || typeof r.sha256 !== "string" || !SHA_RE.test(r.sha256)) bad("ciphertext shape");
        const decoded = Buffer.from(r.ciphertext, "base64");
        if (decoded.length > SYNC_LIMITS.maxBlobBytes
            || createHash("sha256").update(decoded).digest("hex") !== r.sha256) bad("ciphertext hash");
        bytes = decoded.length;
        retained += bytes;
        if (retained > SYNC_LIMITS.maxRetainedBytesPerAccount) bad("retained quota");
      }
      maxSeq = Math.max(maxSeq, r.seq);
      records.set(`${r.collection}/${r.recordId}`, { collection: r.collection,
        recordId: r.recordId, ciphertext: r.ciphertext, sha256: r.sha256, bytes,
        version: r.version, seq: r.seq, deleted: r.deleted,
        updatedBy: r.updatedBy, updatedAt: r.updatedAt });
    }
    if (body.seq < maxSeq) bad("seq regression");
    const a = this.#acct(accountId, true);
    a.devices = devices;
    a.records = records;
    a.seq = body.seq;
    a.retainedBytes = retained;
    a.audit = body.audit.map((e) => ({ ...e }));
    a.auditAnchor = body.auditAnchor;
    a.idempotency = new Map(); // keys do not survive restore; CAS still guards writes
    this.#audit(a, "snapshot.restore", { records: a.records.size });
    return { records: a.records.size, seq: a.seq };
  }
}
