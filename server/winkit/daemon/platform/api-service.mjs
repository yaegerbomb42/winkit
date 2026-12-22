// Step 84 — public API + SDK core (daemon plane, library; HTTP wiring is
// a follow-up slice, same pattern as steps 71-83 cores).
//
// Gap on main before this lane (measured a88dc97b): only internal
// /platform/* routes (telemetry/approvals/connectors/extensions/relay),
// idempotency existed only inside billing/invoice-dunning, and there was
// no versioned public contract, no API-key/scope model, no pagination
// cursor codec, no OpenAPI document, and no SDK client at all.
//
// What this provides:
// - Versioned contract registry for /v1 runs, trajectory, checkpoints,
//   contexts, providers: method + path template + required scope +
//   idempotency semantics per operation, resolvable from a concrete
//   request path, and exportable as an OpenAPI 3.1 document generated
//   from the same registry (docs cannot drift from the contract).
// - API keys: shown once at issuance, stored only as SHA-256 hashes,
//   scoped (allowlist, no wildcard), expiring, revocable, last-used
//   tracked. Unknown id and bad secret return the identical generic
//   refusal; expired/revoked are only revealed after the secret checks
//   out, so key ids cannot be enumerated.
// - Idempotency-key store scoped per account+operation: first begin
//   grants execution, a duplicate while in flight is honest UNCERTAIN
//   (never a second grant), completion stores the bounded result and
//   replays return a copy of it, same key + different canonical body
//   hash is a conflict, TTL expiry frees the key, failed executions
//   can be released for retry but completed ones cannot.
// - Tamper-evident pagination cursors: payload encrypted under a
//   keystream derived from the integrity key (raw ids never readable),
//   HMAC-authenticated, resource-bound, expiring.
// - Honest envelopes: success is Verified, errors carry
//   Failed/UNCERTAIN/Degraded + retryable; unknown throwables become a
//   generic Failed that never echoes internals.
// - Rate-limit hook seam: unwired reports Degraded/rate_limit_unwired
//   (Step 83 abuse service composes here when wired); a throwing or
//   malformed hook denies as UNCERTAIN, never fake-allows.
// - Dependency-free SDK client core: fetch-injected, Bearer auth,
//   auto-generated idempotency keys for mutating calls (stable across
//   retries), retries only when the operation is idempotent or carries
//   an idempotency key, network failure on an unprotected mutation is
//   UNCERTAIN (it may have executed), never silently re-acted.
// - Integrity-keyed (HMAC, not a bare hash) snapshot/restore with full
//   re-validation and atomic swap; snapshots contain key hashes only.
//
// CALLER CONTRACT (wiring slice must enforce): issueKey/revokeKey/
// listKeys act on an account id with no actor check in this core — the
// HTTP layer must authenticate that the caller IS that account (Step 74
// identity) before issuing or revoking keys, and snapshot/restore are
// operator-only. authenticate() is the one entry point designed for
// untrusted input. The SDK client must only ever be given the user's
// own key (BYO, one key per provider honesty applies to providers, not
// to Winkit API keys).
// Honest limits: in-memory state (snapshot/restore for the caller's
// persistence); no HTTP routes wired yet, so no live /v1 surface exists
// until the wiring slice; rate limiting is a seam only until Step 83
// composes; Python SDK deferred (this client core is the TS/JS shape);
// cursor encryption is XOR-keystream obfuscation-grade confidentiality
// with HMAC integrity — cursors must still not carry secrets.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const API_LIMITS = Object.freeze({
  version: "v1",
  maxKeysPerAccount: 20,
  maxAccounts: 100_000,
  maxKeyTtlMs: 365 * 24 * 3600_000,
  defaultKeyTtlMs: 90 * 24 * 3600_000,
  maxLabelChars: 80,
  idempotencyTtlMs: 24 * 3600_000,
  maxIdempotencyRecords: 50_000,
  maxIdempotencyKeyChars: 200,
  maxBodyBytes: 256 * 1024,
  maxBodyDepth: 16,
  maxBodyNodes: 10_000,
  maxResultBytes: 256 * 1024,
  cursorTtlMs: 24 * 3600_000,
  maxCursorChars: 1024,
  defaultPageSize: 50,
  maxPageSize: 200,
  auditMax: 10_000,
  sdkMaxRetries: 4,
  sdkRetryBaseMs: 100,
  sdkRetryCapMs: 5_000,
});

export const API_SCOPES = Object.freeze([
  "runs:read", "runs:write", "trajectory:read",
  "checkpoints:read", "checkpoints:write",
  "contexts:read", "contexts:write", "providers:read",
]);

const op = (operation, resource, method, path, scope, idempotent) => Object.freeze({
  operation, resource, method, path, scope, idempotent,
  mutating: method !== "GET",
  requiresIdempotencyKey: method !== "GET" && !idempotent,
});

export const API_OPERATIONS = Object.freeze([
  op("runs.create", "runs", "POST", "/v1/runs", "runs:write", false),
  op("runs.list", "runs", "GET", "/v1/runs", "runs:read", true),
  op("runs.get", "runs", "GET", "/v1/runs/{runId}", "runs:read", true),
  op("runs.cancel", "runs", "POST", "/v1/runs/{runId}/cancel", "runs:write", true),
  op("trajectory.get", "trajectory", "GET", "/v1/trajectory/{runId}", "trajectory:read", true),
  op("checkpoints.list", "checkpoints", "GET", "/v1/checkpoints", "checkpoints:read", true),
  op("checkpoints.get", "checkpoints", "GET", "/v1/checkpoints/{checkpointId}", "checkpoints:read", true),
  op("checkpoints.create", "checkpoints", "POST", "/v1/checkpoints", "checkpoints:write", false),
  op("checkpoints.restore", "checkpoints", "POST", "/v1/checkpoints/{checkpointId}/restore", "checkpoints:write", false),
  op("contexts.list", "contexts", "GET", "/v1/contexts", "contexts:read", true),
  op("contexts.get", "contexts", "GET", "/v1/contexts/{contextId}", "contexts:read", true),
  op("contexts.create", "contexts", "POST", "/v1/contexts", "contexts:write", false),
  op("contexts.delete", "contexts", "DELETE", "/v1/contexts/{contextId}", "contexts:write", true),
  op("providers.list", "providers", "GET", "/v1/providers", "providers:read", true),
  op("providers.get", "providers", "GET", "/v1/providers/{providerId}", "providers:read", true),
]);
const OP_BY_NAME = new Map(API_OPERATIONS.map((o) => [o.operation, o]));
const RESOURCES = new Set(API_OPERATIONS.map((o) => o.resource));

export class ApiError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.name = "ApiError";
    this.code = code;
    this.honesty = extra.honesty || "Failed";
    this.retryable = extra.retryable === true;
    if (extra.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
  }
}
const fail = (code, message, extra) => { throw new ApiError(code, message, extra); };

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const validAccount = (a) => typeof a === "string"
  && (ID_RE.test(a) || (/^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+$/.test(a)
    && a.length <= 254));

// --- canonical JSON body validation + hashing ----------------------------
// Rejects proto-polluting keys, cycles, non-finite numbers, non-plain
// objects, throwing getters, and anything past depth/node/byte bounds.
function canonicalize(value, depth, state) {
  if (++state.nodes > API_LIMITS.maxBodyNodes) fail("invalid_body", "body too many nodes");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("invalid_body", "non-finite number in body");
    return value;
  }
  if (typeof value === "string") {
    state.bytes += value.length;
    if (state.bytes > API_LIMITS.maxBodyBytes) fail("invalid_body", "body too large");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > API_LIMITS.maxBodyNodes) fail("invalid_body", "body array too long");
    if (depth > API_LIMITS.maxBodyDepth) fail("invalid_body", "body too deep");
    if (state.seen.has(value)) fail("invalid_body", "cyclic body");
    state.seen.add(value);
    const out = value.map((v) => canonicalize(v, depth + 1, state));
    state.seen.delete(value);
    return out;
  }
  if (typeof value === "object") {
    if (depth > API_LIMITS.maxBodyDepth) fail("invalid_body", "body too deep");
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail("invalid_body", "non-plain object in body");
    if (state.seen.has(value)) fail("invalid_body", "cyclic body");
    state.seen.add(value);
    const out = {};
    let keys;
    try { keys = Object.keys(value); } catch { fail("invalid_body", "unreadable body"); }
    for (const k of keys.sort()) {
      state.bytes += k.length;
      if (k.length > 256 || state.bytes > API_LIMITS.maxBodyBytes) fail("invalid_body", "body key too long / body too large");
      if (k === "__proto__" || k === "constructor" || k === "prototype") fail("invalid_body", "forbidden key in body");
      let v;
      try { v = value[k]; } catch { fail("invalid_body", "throwing getter in body"); }
      if (v === undefined) fail("invalid_body", "undefined value in body");
      out[k] = canonicalize(v, depth + 1, state);
    }
    state.seen.delete(value);
    return out;
  }
  fail("invalid_body", "unsupported value in body");
}
export function canonicalBody(value) {
  const canon = canonicalize(value === undefined ? null : value, 0, { nodes: 0, bytes: 0, seen: new Set() });
  const json = JSON.stringify(canon);
  if (json.length > API_LIMITS.maxBodyBytes) fail("invalid_body", "body too large");
  return { value: canon, json, hash: sha256(json) };
}
export const canonicalBodyHash = (value) => canonicalBody(value).hash;
const clone = (v) => JSON.parse(JSON.stringify(v));

// --- contract resolution + OpenAPI ---------------------------------------
export function resolveOperation(method, path) {
  if (typeof method !== "string" || typeof path !== "string" || path.length > 512) {
    fail("operation_not_found", "unknown operation");
  }
  const clean = path.split("?")[0];
  const seg = clean.split("/").filter(Boolean);
  if (seg[0] !== "v1") {
    if (/^v\d+$/.test(seg[0] || "")) fail("unsupported_version", `API version ${seg[0]} not supported; use v1`);
    fail("operation_not_found", "unknown operation");
  }
  for (const o of API_OPERATIONS) {
    if (o.method !== method.toUpperCase()) continue;
    const t = o.path.split("/").filter(Boolean);
    if (t.length !== seg.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < t.length; i++) {
      if (t[i].startsWith("{")) {
        let v;
        try { v = decodeURIComponent(seg[i]); } catch { ok = false; break; }
        if (!ID_RE.test(v)) { ok = false; break; }
        params[t[i].slice(1, -1)] = v;
      } else if (t[i] !== seg[i]) { ok = false; break; }
    }
    if (ok) return { ...o, params };
  }
  fail("operation_not_found", "unknown operation");
}

export function openApiDocument() {
  const paths = {};
  for (const o of API_OPERATIONS) {
    paths[o.path] ||= {};
    paths[o.path][o.method.toLowerCase()] = {
      operationId: o.operation,
      summary: `${o.resource} ${o.operation.split(".")[1]}`,
      security: [{ apiKey: [o.scope] }],
      parameters: [
        ...[...o.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
          name: m[1], in: "path", required: true, schema: { type: "string" },
        })),
        ...(o.requiresIdempotencyKey ? [{
          name: "Idempotency-Key", in: "header", required: true,
          schema: { type: "string", maxLength: API_LIMITS.maxIdempotencyKeyChars },
          description: "Replay with the same key+body returns the original result; same key, different body is a 409 conflict.",
        }] : []),
      ],
      responses: {
        200: { description: "Verified envelope {state,data}" },
        400: { description: "Failed envelope {state,error{code,message,retryable}}" },
        401: { description: "Invalid/expired/revoked API key" },
        403: { description: "Insufficient scope" },
        409: { description: "Idempotency conflict or in-progress (UNCERTAIN)" },
        429: { description: "Rate limited; honor Retry-After" },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "Winkit API", version: "v1", description: "Runs, trajectory, checkpoints, contexts, providers. Honest states: Verified / UNCERTAIN / Failed / Degraded." },
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", description: "Scoped Winkit API key (wk_live_…), shown once at issuance, hashed at rest." },
      },
    },
  };
}

// --- envelopes ------------------------------------------------------------
export function successEnvelope(data, { requestId, state } = {}) {
  if (state !== undefined && state !== "Verified") fail("invalid_envelope", "success envelope is Verified only; use errorEnvelope for honest non-success states");
  return { state: "Verified", data, ...(requestId ? { requestId: String(requestId).slice(0, 80) } : {}) };
}
export function errorEnvelope(err, { requestId } = {}) {
  if (err instanceof ApiError) {
    return {
      state: err.honesty,
      error: { code: err.code, message: err.message, retryable: err.retryable, ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}) },
      ...(requestId ? { requestId: String(requestId).slice(0, 80) } : {}),
    };
  }
  return { state: "Failed", error: { code: "internal_error", message: "internal error", retryable: false }, ...(requestId ? { requestId: String(requestId).slice(0, 80) } : {}) };
}

// --- service --------------------------------------------------------------
export class ApiService {
  #keys = new Map(); // keyId -> record (hash only)
  #keysByAccount = new Map(); // accountId -> Set<keyId> (no O(n) scans)
  #idem = new Map(); // account\0op\0keyHash -> record
  #audit = [];
  #nowFn;
  #lastPrune = 0;
  #rateLimitHook;

  constructor({ now = Date.now, integrityKey, rateLimitHook = null } = {}) {
    if (typeof now !== "function") fail("invalid_clock", "now must be a function");
    this.#nowFn = now;
    let key;
    if (integrityKey === undefined) key = randomBytes(32);
    else if (typeof integrityKey === "string" && integrityKey.length >= 16) key = Buffer.from(integrityKey, "utf8");
    else if (integrityKey instanceof Uint8Array && integrityKey.length >= 16) key = Buffer.from(integrityKey);
    else fail("invalid_integrity_key", "integrityKey must be >=16 bytes");
    Object.defineProperty(this, "_integrityKey", { value: key, enumerable: false });
    this.#rateLimitHook = rateLimitHook;
  }
  #now() {
    const t = this.#nowFn();
    if (!Number.isFinite(t) || t < 0 || t > 4102444800000) {
      fail("invalid_clock", "now() must return epoch ms in [0, 2100-01-01]");
    }
    return t;
  }
  #mac(payload) { return createHmac("sha256", this._integrityKey).update(payload).digest("hex"); }
  #auditLog(action, accountId) {
    const prev = this.#audit.length ? this.#audit[this.#audit.length - 1].hash : "0".repeat(64);
    const entry = { seq: this.#audit.length ? this.#audit[this.#audit.length - 1].seq + 1 : 1, at: this.#now(), action, accountHash: sha256(String(accountId)).slice(0, 16), prev };
    entry.hash = sha256(JSON.stringify(entry));
    this.#audit.push(entry);
    if (this.#audit.length > API_LIMITS.auditMax) this.#audit.splice(0, this.#audit.length - API_LIMITS.auditMax);
  }

  // API keys ---------------------------------------------------------------
  issueKey(accountId, { label = "", scopes, expiresInMs = API_LIMITS.defaultKeyTtlMs } = {}) {
    if (!validAccount(accountId)) fail("invalid_account", "invalid account id");
    if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > API_SCOPES.length
      || scopes.some((s) => !API_SCOPES.includes(s)) || new Set(scopes).size !== scopes.length) {
      fail("invalid_scope", "scopes must be a non-empty subset of the scope allowlist (no wildcard)");
    }
    if (!Number.isInteger(expiresInMs) || expiresInMs < 1000 || expiresInMs > API_LIMITS.maxKeyTtlMs) {
      fail("invalid_expiry", "expiresInMs out of bounds");
    }
    if (typeof label !== "string" || label.length > API_LIMITS.maxLabelChars) fail("invalid_label", "label too long");
    const nowMs = this.#now();
    let mine = this.#keysByAccount.get(accountId);
    if (!mine) {
      if (this.#keysByAccount.size >= API_LIMITS.maxAccounts) fail("key_limit", "account capacity reached");
      mine = new Set();
      this.#keysByAccount.set(accountId, mine);
    }
    // Inactive (revoked/expired) keys are retained for listing up to
    // the active cap, then oldest are pruned: issue/revoke cycles
    // must not grow state without bound.
    const inactive = [...mine].map((id) => this.#keys.get(id))
      .filter((k) => k.revokedAt || nowMs >= k.expiresAt);
    for (const k of inactive.slice(0, Math.max(0,
        inactive.length - API_LIMITS.maxKeysPerAccount + 1))) {
      this.#keys.delete(k.keyId);
      mine.delete(k.keyId);
    }
    const active = [...mine].filter((id) => !this.#keys.get(id).revokedAt).length;
    if (active >= API_LIMITS.maxKeysPerAccount) fail("key_limit", "too many active keys for account");
    // Prefix guarantees the ID_RE shape restore() validates: raw base64url
    // can start with "-" or "_" (~3% of keys), which made snapshot/restore
    // reject legitimately issued keys and flaked CI.
    let keyId = "k" + randomBytes(9).toString("base64url");
    while (this.#keys.has(keyId)) keyId = "k" + randomBytes(9).toString("base64url");
    const secret = randomBytes(24).toString("base64url");
    const now = nowMs;
    const record = {
      keyId, accountId, label: redactString(label), scopes: [...scopes],
      secretHash: sha256(secret), createdAt: now, expiresAt: now + expiresInMs,
      revokedAt: null, lastUsedAt: null,
    };
    this.#keys.set(keyId, record);
    mine.add(keyId);
    this.#auditLog("key.issue", accountId);
    return { apiKey: `wk_live_${keyId}.${secret}`, keyId, scopes: [...scopes], expiresAt: record.expiresAt };
  }
  #keyStatus(k) {
    if (k.revokedAt) return "revoked";
    if (this.#now() >= k.expiresAt) return "expired";
    return "active";
  }
  listKeys(accountId) {
    if (!validAccount(accountId)) fail("invalid_account", "invalid account id");
    return [...(this.#keysByAccount.get(accountId) ?? [])]
      .map((id) => this.#keys.get(id))
      .map((k) => ({
        keyId: k.keyId, label: k.label, scopes: [...k.scopes], status: this.#keyStatus(k),
        createdAt: k.createdAt, expiresAt: k.expiresAt, lastUsedAt: k.lastUsedAt,
      }));
  }
  revokeKey(accountId, keyId) {
    const k = this.#keys.get(keyId);
    if (!k || k.accountId !== accountId) fail("not_found", "key not found");
    if (!k.revokedAt) { k.revokedAt = this.#now(); this.#auditLog("key.revoke", accountId); }
    return { keyId, status: "revoked" };
  }
  authenticate(apiKey, requiredScope) {
    const m = typeof apiKey === "string" && apiKey.match(/^wk_live_([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{1,128})$/);
    if (!m) fail("invalid_key", "invalid API key");
    const k = this.#keys.get(m[1]);
    const presented = Buffer.from(sha256(m[2]), "hex");
    const stored = Buffer.from(k ? k.secretHash : sha256("absent"), "hex");
    if (!k || !timingSafeEqual(presented, stored)) fail("invalid_key", "invalid API key");
    if (k.revokedAt) fail("key_revoked", "API key revoked");
    if (this.#now() >= k.expiresAt) fail("key_expired", "API key expired");
    if (requiredScope !== undefined && !k.scopes.includes(requiredScope)) {
      fail("insufficient_scope", "key lacks the required scope");
    }
    k.lastUsedAt = this.#now();
    return { accountId: k.accountId, keyId: k.keyId, scopes: [...k.scopes] };
  }

  // Idempotency ------------------------------------------------------------
  #idemSlot(accountId, operation, key) {
    if (!validAccount(accountId)) fail("invalid_account", "invalid account id");
    if (!OP_BY_NAME.has(operation)) fail("operation_not_found", "unknown operation");
    if (typeof key !== "string" || key.length === 0 || key.length > API_LIMITS.maxIdempotencyKeyChars || /[\u0000-\u001f\u007f]/.test(key)) {
      fail("invalid_idempotency_key", "idempotency key out of bounds");
    }
    return `${accountId}\u0000${operation}\u0000${sha256(key)}`;
  }
  #pruneIdem() {
    // Amortized: a full scan on every begin is quadratic at capacity.
    // Per-slot expiry is checked explicitly on every lookup, so the
    // sweep only reclaims space.
    const now = this.#now();
    if (now - this.#lastPrune < 60_000
        && this.#idem.size < API_LIMITS.maxIdempotencyRecords) return;
    this.#lastPrune = now;
    for (const [slot, r] of this.#idem) if (now >= r.expiresAt) this.#idem.delete(slot);
  }
  #liveIdem(slot) {
    const seen = this.#idem.get(slot);
    if (seen && this.#now() >= seen.expiresAt) { this.#idem.delete(slot); return null; }
    return seen ?? null;
  }
  beginIdempotent(accountId, operation, key, body) {
    const slot = this.#idemSlot(accountId, operation, key);
    const bodyHash = canonicalBodyHash(body);
    this.#pruneIdem();
    const seen = this.#liveIdem(slot);
    if (seen) {
      if (seen.bodyHash !== bodyHash) fail("idempotency_conflict", "idempotency key reused with a different body");
      if (seen.state === "completed") return { state: "replay", result: clone(seen.result) };
      return { state: "in_progress", honesty: "UNCERTAIN", retryable: true };
    }
    if (this.#idem.size >= API_LIMITS.maxIdempotencyRecords) {
      fail("idempotency_capacity", "idempotency store full", { honesty: "Degraded", retryable: true });
    }
    const now = this.#now();
    this.#idem.set(slot, {
      accountId, operation, keyHash: sha256(key), bodyHash, state: "in_progress",
      result: null, createdAt: now, expiresAt: now + API_LIMITS.idempotencyTtlMs,
    });
    return { state: "new" };
  }
  completeIdempotent(accountId, operation, key, result) {
    const slot = this.#idemSlot(accountId, operation, key);
    const seen = this.#liveIdem(slot);
    if (!seen) fail("not_found", "no in-flight idempotency record");
    if (seen.state === "completed") fail("already_completed", "idempotency record already completed");
    if (!result || typeof result !== "object" || !Number.isInteger(result.status) || result.status < 100 || result.status > 599) {
      fail("invalid_result", "result must carry an HTTP status");
    }
    const canon = canonicalBody(result.body === undefined ? null : result.body);
    if (canon.json.length > API_LIMITS.maxResultBytes) fail("invalid_result", "result too large");
    seen.state = "completed";
    seen.result = { status: result.status, body: canon.value };
    this.#auditLog("idempotency.complete", accountId);
    return { state: "completed" };
  }
  releaseIdempotent(accountId, operation, key) {
    const slot = this.#idemSlot(accountId, operation, key);
    const seen = this.#liveIdem(slot);
    if (!seen) fail("not_found", "no idempotency record");
    if (seen.state === "completed") fail("already_completed", "completed records cannot be released");
    this.#idem.delete(slot);
    return { released: true };
  }

  // Cursors + pagination ---------------------------------------------------
  #cursorCrypt(nonce, buf) {
    const out = Buffer.alloc(buf.length);
    for (let off = 0; off < buf.length; off += 32) {
      const block = createHmac("sha256", this._integrityKey).update(nonce).update(String(off / 32)).digest();
      for (let i = 0; i < Math.min(32, buf.length - off); i++) out[off + i] = buf[off + i] ^ block[i];
    }
    return out;
  }
  encodeCursor({ resource, after, accountId } = {}) {
    if (!RESOURCES.has(resource) || typeof after !== "string" || !ID_RE.test(after)
        || (accountId !== undefined && !validAccount(accountId))) {
      fail("invalid_cursor", "cursor needs a known resource and a bounded id");
    }
    const plain = Buffer.from(JSON.stringify({ r: resource, a: after, iat: this.#now(),
      ...(accountId !== undefined
        ? { ah: sha256(accountId).slice(0, 16) } : {}) }), "utf8");
    const nonce = randomBytes(12);
    const cipher = this.#cursorCrypt(nonce, plain);
    const body = `${nonce.toString("base64url")}.${cipher.toString("base64url")}`;
    return `v1.${body}.${this.#mac(body)}`;
  }
  decodeCursor(cursor, resource, accountId) {
    if (typeof cursor !== "string" || cursor.length > API_LIMITS.maxCursorChars) fail("invalid_cursor", "invalid cursor");
    const parts = cursor.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") fail("invalid_cursor", "invalid cursor");
    const body = `${parts[1]}.${parts[2]}`;
    const expected = Buffer.from(this.#mac(body), "hex");
    let presented;
    try { presented = Buffer.from(parts[3], "hex"); } catch { fail("invalid_cursor", "invalid cursor"); }
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) fail("invalid_cursor", "invalid cursor");
    let payload;
    try {
      const nonce = Buffer.from(parts[1], "base64url");
      const cipher = Buffer.from(parts[2], "base64url");
      const plain = this.#cursorCrypt(nonce, cipher);
      payload = JSON.parse(plain.toString("utf8"));
    } catch { fail("invalid_cursor", "invalid cursor"); }
    if (!payload || payload.r !== resource || typeof payload.a !== "string" || !ID_RE.test(payload.a)
      || !Number.isFinite(payload.iat)) fail("invalid_cursor", "invalid cursor");
    // Account-bound cursors never replay under another account (or none).
    if (payload.ah !== undefined
        && (typeof accountId !== "string" || sha256(accountId).slice(0, 16) !== payload.ah)) {
      fail("invalid_cursor", "invalid cursor");
    }
    if (this.#now() - payload.iat > API_LIMITS.cursorTtlMs || payload.iat > this.#now() + 60_000) {
      fail("cursor_expired", "cursor expired; restart pagination");
    }
    return { resource: payload.r, after: payload.a };
  }
  pageParams({ limit, cursor, resource, accountId } = {}) {
    let lim = API_LIMITS.defaultPageSize;
    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit < 1 || limit > API_LIMITS.maxPageSize) {
        fail("invalid_pagination", `limit must be 1..${API_LIMITS.maxPageSize}`);
      }
      lim = limit;
    }
    const after = cursor === undefined || cursor === null ? null : this.decodeCursor(cursor, resource, accountId).after;
    return { limit: lim, after };
  }

  // Rate-limit seam ----------------------------------------------------------
  async checkRateLimit({ accountId, operation } = {}) {
    if (!this.#rateLimitHook) return { allowed: true, state: "Degraded", reason: "rate_limit_unwired" };
    let out;
    try { out = await this.#rateLimitHook({ accountId, operation }); }
    catch { return { allowed: false, state: "UNCERTAIN", reason: "rate_limit_hook_failed", retryable: true }; }
    if (!out || typeof out.allowed !== "boolean") {
      return { allowed: false, state: "UNCERTAIN", reason: "rate_limit_hook_malformed", retryable: true };
    }
    const retryAfterMs = Number.isFinite(out.retryAfterMs) && out.retryAfterMs >= 0
      ? Math.min(Math.floor(out.retryAfterMs), 3600_000) : undefined;
    return { allowed: out.allowed, state: out.allowed ? "Verified" : "Failed", ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }

  // Composed request validation (the wiring slice's front door) ------------
  validateRequest({ method, path, apiKey, idempotencyKey, body } = {}) {
    const resolved = resolveOperation(method, path);
    const auth = this.authenticate(apiKey, resolved.scope);
    if (resolved.requiresIdempotencyKey && (idempotencyKey === undefined || idempotencyKey === null || idempotencyKey === "")) {
      fail("idempotency_key_required", `${resolved.operation} requires an Idempotency-Key header`);
    }
    if (idempotencyKey !== undefined && idempotencyKey !== null) {
      // format-check only; beginIdempotent owns the record lifecycle
      this.#idemSlot(auth.accountId, resolved.operation, idempotencyKey);
    }
    const canon = body === undefined ? null : canonicalBody(body);
    return {
      operation: resolved.operation, resource: resolved.resource, params: resolved.params,
      accountId: auth.accountId, keyId: auth.keyId, scopes: auth.scopes,
      bodyHash: canon ? canon.hash : null,
    };
  }

  // Snapshot / restore -------------------------------------------------------
  snapshot() {
    const body = {
      version: 1,
      keys: [...this.#keys.values()].map((k) => ({ ...k, scopes: [...k.scopes] })),
      idempotency: [...this.#idem.values()].map((r) => ({ ...r, result: r.result ? clone(r.result) : null })),
      audit: clone(this.#audit),
    };
    return { ...body, integrity: this.#mac(JSON.stringify(body)) };
  }
  restore(snap) {
    const bad = () => fail("invalid_snapshot", "snapshot failed validation");
    try { snap = structuredClone(snap); } catch { bad(); }
    if (!snap || typeof snap !== "object" || snap.version !== 1
      || !Array.isArray(snap.keys) || !Array.isArray(snap.idempotency) || !Array.isArray(snap.audit)
      || typeof snap.integrity !== "string") bad();
    const { integrity, ...body } = snap;
    const expected = Buffer.from(this.#mac(JSON.stringify(body)), "hex");
    let presented;
    try { presented = Buffer.from(integrity, "hex"); } catch { bad(); }
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) bad();
    if (snap.keys.length > API_LIMITS.maxAccounts * API_LIMITS.maxKeysPerAccount
      || snap.idempotency.length > API_LIMITS.maxIdempotencyRecords
      || snap.audit.length > API_LIMITS.auditMax) bad();
    const keys = new Map();
    const perAccount = new Map();
    for (const k of snap.keys) {
      if (!k || typeof k.keyId !== "string" || !ID_RE.test(k.keyId) || keys.has(k.keyId)
        || !validAccount(k.accountId) || typeof k.label !== "string" || k.label.length > API_LIMITS.maxLabelChars
        || !Array.isArray(k.scopes) || k.scopes.length === 0 || k.scopes.some((s) => !API_SCOPES.includes(s)) || new Set(k.scopes).size !== k.scopes.length
        || !/^[0-9a-f]{64}$/.test(k.secretHash || "")
        || !Number.isFinite(k.createdAt) || !Number.isFinite(k.expiresAt) || k.expiresAt <= k.createdAt
        || k.expiresAt - k.createdAt > API_LIMITS.maxKeyTtlMs
        || !(k.revokedAt === null || Number.isFinite(k.revokedAt))
        || !(k.lastUsedAt === null || Number.isFinite(k.lastUsedAt))) bad();
      if (!k.revokedAt) {
        const n = (perAccount.get(k.accountId) || 0) + 1;
        if (n > API_LIMITS.maxKeysPerAccount) bad();
        perAccount.set(k.accountId, n);
      }
      keys.set(k.keyId, { keyId: k.keyId, accountId: k.accountId,
        label: redactString(k.label), scopes: [...k.scopes],
        secretHash: k.secretHash, createdAt: k.createdAt, expiresAt: k.expiresAt,
        revokedAt: k.revokedAt, lastUsedAt: k.lastUsedAt });
    }
    const idem = new Map();
    for (const r of snap.idempotency) {
      if (!r || !validAccount(r.accountId) || !OP_BY_NAME.has(r.operation)
        || !/^[0-9a-f]{64}$/.test(r.keyHash || "") || !/^[0-9a-f]{64}$/.test(r.bodyHash || "")
        || !["in_progress", "completed"].includes(r.state)
        || !Number.isFinite(r.createdAt) || !Number.isFinite(r.expiresAt)
        || r.expiresAt <= r.createdAt || r.expiresAt - r.createdAt > API_LIMITS.idempotencyTtlMs) bad();
      let result = null;
      if (r.state === "completed") {
        if (!r.result || !Number.isInteger(r.result.status) || r.result.status < 100 || r.result.status > 599) bad();
        try { result = { status: r.result.status, body: canonicalBody(r.result.body ?? null).value }; }
        catch { bad(); }
      }
      const slot = `${r.accountId}\u0000${r.operation}\u0000${r.keyHash}`;
      if (idem.has(slot)) bad();
      idem.set(slot, { accountId: r.accountId, operation: r.operation, keyHash: r.keyHash, bodyHash: r.bodyHash, state: r.state, result, createdAt: r.createdAt, expiresAt: r.expiresAt });
    }
    let prev = null, prevSeq = 0;
    for (const e of snap.audit) {
      if (Number.isInteger(e?.seq) && e.seq <= prevSeq) bad();
      if (Number.isInteger(e?.seq)) prevSeq = e.seq;
      if (!e || !Number.isInteger(e.seq) || !Number.isFinite(e.at)
        || typeof e.action !== "string" || e.action.length > 64
        || Object.keys(e).some((f) => !["seq", "at", "action", "accountHash", "prev", "hash"].includes(f))
        || !/^[0-9a-f]{16}$/.test(e.accountHash || "") || !/^[0-9a-f]{64}$/.test(e.prev || "")
        || !/^[0-9a-f]{64}$/.test(e.hash || "")) bad();
      if (prev !== null && e.prev !== prev) bad();
      const { hash, ...rest } = e;
      if (sha256(JSON.stringify(rest)) !== hash) bad();
      prev = hash;
    }
    this.#keys = keys;
    this.#keysByAccount = new Map();
    for (const k of keys.values()) {
      if (!this.#keysByAccount.has(k.accountId)) this.#keysByAccount.set(k.accountId, new Set());
      this.#keysByAccount.get(k.accountId).add(k.keyId);
    }
    this.#idem = idem;
    this.#audit = clone(snap.audit);
    return { restored: true, keys: keys.size, idempotency: idem.size };
  }
}

// --- SDK client core --------------------------------------------------------
export class ApiClientError extends Error {
  constructor(code, message, { status = null, honesty = "Failed", retryable = false } = {}) {
    super(message || code);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
    this.honesty = honesty;
    this.retryable = retryable;
  }
}

export function createApiClient({ baseUrl, apiKey, fetchImpl, sleep, maxRetries = 2, idempotencyKeyFn } = {}) {
  let base;
  try { base = new URL(baseUrl); } catch { fail("invalid_base_url", "baseUrl must be a URL"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if ((base.protocol !== "https:" && !(local && base.protocol === "http:")) || base.username || base.password) {
    fail("invalid_base_url", "baseUrl must be https (http only for localhost) without credentials");
  }
  if (typeof apiKey !== "string" || apiKey.length === 0 || apiKey.length > 512) fail("invalid_key", "apiKey required");
  if (typeof fetchImpl !== "function") fail("invalid_fetch", "fetchImpl required (dependency-free core)");
  const retries = Number.isInteger(maxRetries) ? Math.min(Math.max(maxRetries, 0), API_LIMITS.sdkMaxRetries) : 2;
  const doSleep = typeof sleep === "function" ? sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const genKey = typeof idempotencyKeyFn === "function" ? idempotencyKeyFn : () => randomBytes(16).toString("hex");
  const origin = base.origin + base.pathname.replace(/\/$/, "");

  async function request(operation, { params = {}, query = {}, body, idempotencyKey } = {}) {
    const o = OP_BY_NAME.get(operation);
    if (!o) fail("operation_not_found", `unknown operation ${operation}`);
    let path = o.path;
    for (const m of path.matchAll(/\{(\w+)\}/g)) {
      const v = params[m[1]];
      if (typeof v !== "string" || !ID_RE.test(v)) fail("invalid_params", `missing/invalid path param ${m[1]}`);
      path = path.replace(`{${m[1]}}`, encodeURIComponent(v));
    }
    if (body !== undefined && o.method === "GET") fail("invalid_body", "GET operations take no body");
    const queryEntries = Object.entries(query || {});
    if (queryEntries.length > 32) fail("invalid_query", "too many query parameters");
    const qs = new URLSearchParams();
    for (const [k, v] of queryEntries) {
      if (v === undefined || v === null) continue;
      const value = String(v);
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(k) || value.length > 1024) {
        fail("invalid_query", "query parameter out of bounds");
      }
      qs.set(k, value);
    }
    const url = origin + path + (qs.size ? `?${qs}` : "");
    // Mutating non-idempotent ops get an auto key unless caller opted out
    // explicitly with null (then the call is never retried).
    let key = idempotencyKey;
    if (key === undefined && o.requiresIdempotencyKey) key = genKey();
    if (key !== undefined && key !== null && (typeof key !== "string" || key.length === 0 || key.length > API_LIMITS.maxIdempotencyKeyChars)) {
      fail("invalid_idempotency_key", "idempotency key out of bounds");
    }
    const retrySafe = o.idempotent || (typeof key === "string" && key.length > 0);
    const payload = body === undefined ? undefined : canonicalBody(body).json;
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        if (!retrySafe) break;
        const hinted = lastErr && Number.isFinite(lastErr.retryAfterMs) ? lastErr.retryAfterMs : 0;
        await doSleep(Math.min(Math.max(hinted, API_LIMITS.sdkRetryBaseMs * 2 ** (attempt - 1)), API_LIMITS.sdkRetryCapMs));
      }
      let res;
      try {
        res = await fetchImpl(url, {
          method: o.method,
          headers: {
            authorization: `Bearer ${apiKey}`,
            ...(payload !== undefined ? { "content-type": "application/json" } : {}),
            ...(key ? { "idempotency-key": key } : {}),
          },
          ...(payload !== undefined ? { body: payload } : {}),
        });
      } catch {
        lastErr = new ApiClientError("network_uncertain", "network failure; outcome unknown", { honesty: "UNCERTAIN", retryable: retrySafe });
        if (retrySafe && attempt < retries) continue;
        throw lastErr;
      }
      let json = null;
      try { json = await res.json(); } catch { json = null; /* non-JSON handled by envelope check below */ }
      if (res.status >= 200 && res.status < 300) {
        if (json && json.state === "Verified" && "data" in json) return json.data;
        throw new ApiClientError("invalid_response", "2xx without a Verified envelope; outcome not trusted", { status: res.status, honesty: "UNCERTAIN" });
      }
      const env = json && json.error && typeof json.error.code === "string" ? json : null;
      const retryable = env ? env.error.retryable === true : [429, 502, 503, 504].includes(res.status);
      lastErr = new ApiClientError(
        env ? env.error.code : `http_${res.status}`,
        env ? String(env.error.message || env.error.code).slice(0, 300) : `HTTP ${res.status}`,
        { status: res.status, honesty: env && ["UNCERTAIN", "Degraded"].includes(env.state) ? env.state : "Failed", retryable },
      );
      if (env && Number.isFinite(env.error.retryAfterMs)) lastErr.retryAfterMs = env.error.retryAfterMs;
      if (retryable && retrySafe && attempt < retries) continue;
      throw lastErr;
    }
    throw lastErr;
  }

  return Object.freeze({
    request,
    createRun: (body, opts = {}) => request("runs.create", { ...opts, body }),
    listRuns: (query = {}, opts = {}) => request("runs.list", { ...opts, query }),
    getRun: (runId, opts = {}) => request("runs.get", { ...opts, params: { runId } }),
    cancelRun: (runId, opts = {}) => request("runs.cancel", { ...opts, params: { runId }, body: opts.body ?? {} }),
    getTrajectory: (runId, opts = {}) => request("trajectory.get", { ...opts, params: { runId } }),
    listCheckpoints: (query = {}, opts = {}) => request("checkpoints.list", { ...opts, query }),
    createCheckpoint: (body, opts = {}) => request("checkpoints.create", { ...opts, body }),
    restoreCheckpoint: (checkpointId, body = {}, opts = {}) => request("checkpoints.restore", { ...opts, params: { checkpointId }, body }),
    listContexts: (query = {}, opts = {}) => request("contexts.list", { ...opts, query }),
    createContext: (body, opts = {}) => request("contexts.create", { ...opts, body }),
    deleteContext: (contextId, opts = {}) => request("contexts.delete", { ...opts, params: { contextId } }),
    listProviders: (query = {}, opts = {}) => request("providers.list", { ...opts, query }),
  });
}
