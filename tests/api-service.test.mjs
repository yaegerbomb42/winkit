/* Step 84 API + SDK core: versioned public contract (runs/trajectory/
   checkpoints/contexts/providers), scoped API keys hashed at rest,
   idempotency-key semantics, tamper-evident cursors, honest error
   envelopes, rate-limit hook seam, dependency-free SDK client core.
   Failing-first: server/winkit/daemon/platform/api-service.mjs did not
   exist before this lane (only internal /platform/* routes; idempotency
   existed only inside billing; no SDK/OpenAPI/API-key model on main).
   Run: node --test tests/api-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import {
  ApiService, ApiError, API_LIMITS, API_SCOPES, API_OPERATIONS,
  resolveOperation, openApiDocument, successEnvelope, errorEnvelope,
  createApiClient, ApiClientError, canonicalBodyHash,
} from "../server/winkit/daemon/platform/api-service.mjs";

const T0 = 1700000000000;
const IKEY = "test-integrity-key-0123456789abcdef";
function svc(extra = {}) {
  let t = T0;
  const s = new ApiService({ now: () => t, integrityKey: IKEY, ...extra });
  s.advance = (ms) => { t += ms; };
  s.at = () => t;
  return s;
}
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ApiError, String(e)); return e.code; } assert.fail("expected throw"); };
async function acode(fn) { try { await fn(); } catch (e) { assert.ok(e instanceof ApiClientError, String(e)); return e.code; } assert.fail("expected throw"); }

test("contract registry: versioned resources, scopes, idempotency flags, OpenAPI export", () => {
  assert.ok(Object.isFrozen(API_LIMITS) && Object.isFrozen(API_OPERATIONS));
  const resources = new Set(API_OPERATIONS.map((o) => o.resource));
  for (const r of ["runs", "trajectory", "checkpoints", "contexts", "providers"]) assert.ok(resources.has(r), r);
  for (const op of API_OPERATIONS) {
    assert.match(op.path, /^\/v1\//);
    assert.ok(API_SCOPES.includes(op.scope), op.scope);
    assert.equal(typeof op.idempotent, "boolean");
  }
  const create = resolveOperation("POST", "/v1/runs");
  assert.equal(create.operation, "runs.create");
  assert.equal(create.idempotent, false);
  assert.equal(create.requiresIdempotencyKey, true);
  const get = resolveOperation("GET", "/v1/runs/run_123");
  assert.equal(get.operation, "runs.get");
  assert.deepEqual(get.params, { runId: "run_123" });
  assert.equal(resolveOperation("GET", "/v1/trajectory/run_123").resource, "trajectory");
  assert.equal(code(() => resolveOperation("GET", "/v2/runs")), "unsupported_version");
  assert.equal(code(() => resolveOperation("DELETE", "/v1/providers")), "operation_not_found");
  assert.equal(code(() => resolveOperation("GET", "/v1/runs/%2e%2e%2fetc")), "operation_not_found");
  const doc = openApiDocument();
  assert.equal(doc.openapi, "3.1.0");
  assert.ok(doc.paths["/v1/runs"].post);
  assert.ok(doc.components.securitySchemes.apiKey);
  assert.equal(JSON.parse(JSON.stringify(doc)).info.version, "v1");
});

test("api keys: shown once, hash-only at rest, scope + expiry + revoke enforced", () => {
  const s = svc();
  const issued = s.issueKey("acct_a", { label: "ci", scopes: ["runs:read", "runs:write"], expiresInMs: 3600_000 });
  assert.match(issued.apiKey, /^wk_live_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const snapBlob = JSON.stringify(s.snapshot());
  assert.ok(!snapBlob.includes(issued.apiKey), "plaintext in snapshot");
  assert.ok(!snapBlob.includes(issued.apiKey.split(".")[1]), "secret part in snapshot");
  const listed = s.listKeys("acct_a");
  assert.equal(listed.length, 1);
  assert.ok(!JSON.stringify(listed).includes(issued.apiKey.split(".")[1]));
  assert.equal(listed[0].status, "active");
  const auth = s.authenticate(issued.apiKey, "runs:read");
  assert.equal(auth.accountId, "acct_a");
  assert.equal(auth.keyId, issued.keyId);
  assert.equal(s.listKeys("acct_a")[0].lastUsedAt, T0);
  assert.equal(code(() => s.authenticate(issued.apiKey, "contexts:write")), "insufficient_scope");
  // bad secret / unknown id: identical generic refusal (no enumeration)
  const bad = issued.apiKey.slice(0, -2) + "zz";
  assert.equal(code(() => s.authenticate(bad, "runs:read")), "invalid_key");
  assert.equal(code(() => s.authenticate("wk_live_nope.nope", "runs:read")), "invalid_key");
  assert.equal(code(() => s.authenticate("", "runs:read")), "invalid_key");
  assert.equal(code(() => s.authenticate(null, "runs:read")), "invalid_key");
  // expiry
  s.advance(3600_001);
  assert.equal(code(() => s.authenticate(issued.apiKey, "runs:read")), "key_expired");
  assert.equal(s.listKeys("acct_a")[0].status, "expired");
  // revoke (idempotent) + stranger cannot revoke/list
  const k2 = s.issueKey("acct_a", { scopes: ["providers:read"] });
  assert.equal(code(() => s.revokeKey("acct_b", k2.keyId)), "not_found");
  assert.equal(code(() => s.revokeKey("acct_a", "key_missing")), "not_found");
  assert.equal(s.revokeKey("acct_a", k2.keyId).status, "revoked");
  assert.equal(s.revokeKey("acct_a", k2.keyId).status, "revoked");
  assert.equal(code(() => s.authenticate(k2.apiKey, "providers:read")), "key_revoked");
  assert.deepEqual(s.listKeys("acct_b"), []);
});

test("api keys: hostile issuance refused (wildcard/unknown scopes, bad expiry, caps)", () => {
  const s = svc();
  assert.equal(code(() => s.issueKey("a", { scopes: ["*"] })), "invalid_scope");
  assert.equal(code(() => s.issueKey("a", { scopes: ["runs:admin"] })), "invalid_scope");
  assert.equal(code(() => s.issueKey("a", { scopes: [] })), "invalid_scope");
  assert.equal(code(() => s.issueKey("a", { scopes: "runs:read" })), "invalid_scope");
  assert.equal(code(() => s.issueKey("a", { scopes: ["runs:read"], expiresInMs: NaN })), "invalid_expiry");
  assert.equal(code(() => s.issueKey("a", { scopes: ["runs:read"], expiresInMs: Infinity })), "invalid_expiry");
  assert.equal(code(() => s.issueKey("a", { scopes: ["runs:read"], expiresInMs: -5 })), "invalid_expiry");
  assert.equal(code(() => s.issueKey("a", { scopes: ["runs:read"], expiresInMs: API_LIMITS.maxKeyTtlMs + 1 })), "invalid_expiry");
  assert.equal(code(() => s.issueKey("", { scopes: ["runs:read"] })), "invalid_account");
  assert.equal(code(() => s.issueKey("a", { scopes: ["runs:read"], label: "x".repeat(500) })), "invalid_label");
  // secret-shaped label never stored raw
  const k = s.issueKey("a", { scopes: ["runs:read"], label: "sk-abcdefghijklmnopqrstuvwx" });
  assert.ok(!JSON.stringify(s.listKeys("a")).includes("sk-abcdefghijklmnopqrstuvwx"));
  assert.ok(k.keyId);
});

test("idempotency: replay returns original, body conflict refused, in-progress is UNCERTAIN", () => {
  const s = svc();
  const body = { task: "ship", opts: { n: 1 } };
  const first = s.beginIdempotent("acct_a", "runs.create", "idem-1", body);
  assert.equal(first.state, "new");
  // duplicate while in progress: honest UNCERTAIN, never a second execution grant
  const dup = s.beginIdempotent("acct_a", "runs.create", "idem-1", body);
  assert.equal(dup.state, "in_progress");
  assert.equal(dup.honesty, "UNCERTAIN");
  s.completeIdempotent("acct_a", "runs.create", "idem-1", { status: 201, body: { runId: "run_1" } });
  const replay = s.beginIdempotent("acct_a", "runs.create", "idem-1", { opts: { n: 1 }, task: "ship" });
  assert.equal(replay.state, "replay");
  assert.deepEqual(replay.result, { status: 201, body: { runId: "run_1" } });
  // replay result is a copy, not an alias
  replay.result.body.runId = "hacked";
  assert.equal(s.beginIdempotent("acct_a", "runs.create", "idem-1", body).result.body.runId, "run_1");
  // same key, different body -> conflict
  assert.equal(code(() => s.beginIdempotent("acct_a", "runs.create", "idem-1", { task: "other" })), "idempotency_conflict");
  // scoped per account + operation: same key elsewhere is independent
  assert.equal(s.beginIdempotent("acct_b", "runs.create", "idem-1", { task: "other" }).state, "new");
  assert.equal(s.beginIdempotent("acct_a", "contexts.create", "idem-1", { task: "other" }).state, "new");
  // completing unknown / double-complete refused
  assert.equal(code(() => s.completeIdempotent("acct_a", "runs.create", "nope", { status: 200, body: {} })), "not_found");
  assert.equal(code(() => s.completeIdempotent("acct_a", "runs.create", "idem-1", { status: 200, body: {} })), "already_completed");
  // failed execution can be released for retry; completed cannot
  s.beginIdempotent("acct_a", "runs.create", "idem-2", body);
  assert.equal(s.releaseIdempotent("acct_a", "runs.create", "idem-2").released, true);
  assert.equal(s.beginIdempotent("acct_a", "runs.create", "idem-2", body).state, "new");
  assert.equal(code(() => s.releaseIdempotent("acct_a", "runs.create", "idem-1")), "already_completed");
});

test("idempotency: TTL expiry frees key; hostile bodies/keys refused", () => {
  const s = svc();
  s.beginIdempotent("a", "runs.create", "k1", { x: 1 });
  s.completeIdempotent("a", "runs.create", "k1", { status: 201, body: { ok: true } });
  s.advance(API_LIMITS.idempotencyTtlMs + 1);
  assert.equal(s.beginIdempotent("a", "runs.create", "k1", { x: 2 }).state, "new");
  // hostile bodies
  assert.equal(code(() => canonicalBodyHash(JSON.parse('{"__proto__":{"polluted":1}}'))), "invalid_body");
  assert.equal({}.polluted, undefined);
  assert.equal(code(() => canonicalBodyHash({ n: NaN })), "invalid_body");
  assert.equal(code(() => canonicalBodyHash({ n: Infinity })), "invalid_body");
  const cyclic = {}; cyclic.self = cyclic;
  assert.equal(code(() => canonicalBodyHash(cyclic)), "invalid_body");
  let deep = {}; let cur = deep;
  for (let i = 0; i < 100; i++) { cur.next = {}; cur = cur.next; }
  assert.equal(code(() => canonicalBodyHash(deep)), "invalid_body");
  assert.equal(code(() => canonicalBodyHash({ blob: "x".repeat(API_LIMITS.maxBodyBytes + 1) })), "invalid_body");
  assert.equal(code(() => canonicalBodyHash({ get boom() { throw new Error("x"); } })), "invalid_body");
  assert.equal(code(() => canonicalBodyHash(new Array(1e8))), "invalid_body");
  assert.equal(code(() => canonicalBodyHash({ ["k".repeat(100000)]: 1 })), "invalid_body");
  assert.equal(code(() => s.beginIdempotent("a", "runs.create", "", {})), "invalid_idempotency_key");
  assert.equal(code(() => s.beginIdempotent("a", "runs.create", "k".repeat(500), {})), "invalid_idempotency_key");
  assert.equal(code(() => s.beginIdempotent("a", "bogus.op", "k", {})), "operation_not_found");
  // canonical hash is key-order independent
  assert.equal(canonicalBodyHash({ a: 1, b: [2, { c: 3 }] }), canonicalBodyHash({ b: [2, { c: 3 }], a: 1 }));
});

test("cursor codec: roundtrip, tamper/foreign/expired refused, page params bounded", () => {
  const s = svc();
  const cursor = s.encodeCursor({ resource: "runs", after: "run_42" });
  assert.equal(typeof cursor, "string");
  assert.ok(!cursor.includes("run_42"), "cursor leaks raw id");
  assert.deepEqual(s.decodeCursor(cursor, "runs"), { resource: "runs", after: "run_42" });
  const tampered = cursor.slice(0, -2) + (cursor.endsWith("aa") ? "bb" : "aa");
  assert.equal(code(() => s.decodeCursor(tampered, "runs")), "invalid_cursor");
  assert.equal(code(() => s.decodeCursor(cursor, "contexts")), "invalid_cursor");
  assert.equal(code(() => s.decodeCursor("not-a-cursor", "runs")), "invalid_cursor");
  assert.equal(code(() => s.decodeCursor("", "runs")), "invalid_cursor");
  const other = svc({ integrityKey: "other-integrity-key-0123456789ab" });
  assert.equal(code(() => other.decodeCursor(cursor, "runs")), "invalid_cursor");
  s.advance(API_LIMITS.cursorTtlMs + 1);
  assert.equal(code(() => s.decodeCursor(cursor, "runs")), "cursor_expired");
  assert.deepEqual(s.pageParams({}), { limit: API_LIMITS.defaultPageSize, after: null });
  assert.equal(s.pageParams({ limit: 5 }).limit, 5);
  assert.equal(code(() => s.pageParams({ limit: 0 })), "invalid_pagination");
  assert.equal(code(() => s.pageParams({ limit: API_LIMITS.maxPageSize + 1 })), "invalid_pagination");
  assert.equal(code(() => s.pageParams({ limit: 1.5 })), "invalid_pagination");
  assert.equal(code(() => s.pageParams({ limit: NaN })), "invalid_pagination");
});

test("envelopes: honest states only, errors never Verified, request ids bounded", () => {
  const ok = successEnvelope({ runId: "r1" }, { requestId: "req_1" });
  assert.equal(ok.state, "Verified");
  assert.deepEqual(ok.data, { runId: "r1" });
  const err = errorEnvelope(new ApiError("invalid_key", "bad key"));
  assert.equal(err.state, "Failed");
  assert.equal(err.error.code, "invalid_key");
  assert.equal(err.error.retryable, false);
  const unc = errorEnvelope(new ApiError("idempotency_in_progress", "in flight", { honesty: "UNCERTAIN", retryable: true }));
  assert.equal(unc.state, "UNCERTAIN");
  assert.equal(unc.error.retryable, true);
  // unknown throwables become a generic Failed, never echo internals/secrets
  const generic = errorEnvelope(new Error("db password hunter2 exploded"));
  assert.equal(generic.state, "Failed");
  assert.ok(!JSON.stringify(generic).includes("hunter2"));
  assert.equal(code(() => successEnvelope({}, { state: "UNCERTAIN" })), "invalid_envelope");
});

test("rate-limit hook seam: unwired is Degraded-honest, hook failure denies UNCERTAIN", async () => {
  const s = svc();
  const unwired = await s.checkRateLimit({ accountId: "a", operation: "runs.create" });
  assert.equal(unwired.allowed, true);
  assert.equal(unwired.state, "Degraded");
  assert.equal(unwired.reason, "rate_limit_unwired");
  const limited = svc({ rateLimitHook: async () => ({ allowed: false, retryAfterMs: 5000 }) });
  const denied = await limited.checkRateLimit({ accountId: "a", operation: "runs.create" });
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterMs, 5000);
  const broken = svc({ rateLimitHook: async () => { throw new Error("down"); } });
  const unc = await broken.checkRateLimit({ accountId: "a", operation: "runs.create" });
  assert.equal(unc.allowed, false);
  assert.equal(unc.state, "UNCERTAIN");
  const garbage = svc({ rateLimitHook: async () => ({ allowed: "yes" }) });
  assert.equal((await garbage.checkRateLimit({ accountId: "a", operation: "runs.create" })).allowed, false);
});

test("validateRequest: version, auth scope, idempotency requirement, body bounds composed", () => {
  const s = svc();
  const { apiKey } = s.issueKey("acct_a", { scopes: ["runs:read", "runs:write"] });
  const ok = s.validateRequest({ method: "POST", path: "/v1/runs", apiKey, idempotencyKey: "k-1", body: { task: "x" } });
  assert.equal(ok.operation, "runs.create");
  assert.equal(ok.accountId, "acct_a");
  assert.equal(code(() => s.validateRequest({ method: "POST", path: "/v1/runs", apiKey, body: {} })), "idempotency_key_required");
  assert.equal(code(() => s.validateRequest({ method: "GET", path: "/v1/contexts", apiKey })), "insufficient_scope");
  assert.equal(code(() => s.validateRequest({ method: "GET", path: "/v1/runs", apiKey: "wk_live_x.y" })), "invalid_key");
  assert.equal(code(() => s.validateRequest({ method: "POST", path: "/v1/runs", apiKey, idempotencyKey: "k", body: { n: NaN } })), "invalid_body");
});

test("snapshot/restore: integrity-keyed, revalidated, atomic, no plaintext", () => {
  const s = svc();
  const { apiKey, keyId } = s.issueKey("acct_a", { scopes: ["runs:read"] });
  s.beginIdempotent("acct_a", "runs.create", "k1", { x: 1 });
  s.completeIdempotent("acct_a", "runs.create", "k1", { status: 201, body: { runId: "r1" } });
  const snap = s.snapshot();
  assert.ok(!JSON.stringify(snap).includes(apiKey.split(".")[1]));
  const restored = svc();
  restored.restore(JSON.parse(JSON.stringify(snap)));
  assert.equal(restored.authenticate(apiKey, "runs:read").keyId, keyId);
  assert.equal(restored.beginIdempotent("acct_a", "runs.create", "k1", { x: 1 }).state, "replay");
  // tampered snapshot refused, live state untouched
  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.keys[0].scopes = ["runs:read", "contexts:write"];
  assert.equal(code(() => restored.restore(tampered)), "invalid_snapshot");
  assert.equal(code(() => restored.authenticate(apiKey, "contexts:write")), "insufficient_scope");
  // foreign integrity key cannot restore
  const foreign = svc({ integrityKey: "foreign-integrity-key-0123456789" });
  assert.equal(code(() => foreign.restore(JSON.parse(JSON.stringify(snap)))), "invalid_snapshot");
  // snapshot is a deep copy
  snap.keys[0].scopes.push("contexts:write");
  assert.equal(code(() => s.authenticate(apiKey, "contexts:write")), "insufficient_scope");
  assert.equal(code(() => svc().restore(null)), "invalid_snapshot");
  assert.equal(code(() => svc().restore({ version: 99 })), "invalid_snapshot");
});

test("sdk client: auth header, auto idempotency key, retries only safe ops, error envelope parsed", async () => {
  const calls = [];
  let failures = 2;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (failures > 0) { failures--; return { status: 503, json: async () => errorEnvelope(new ApiError("upstream", "down", { retryable: true })) }; }
    return { status: 201, json: async () => successEnvelope({ runId: "run_9" }) };
  };
  const client = createApiClient({ baseUrl: "https://api.example.com", apiKey: "wk_live_id.secret", fetchImpl, sleep: async () => {}, idempotencyKeyFn: () => "auto-key-1" });
  const out = await client.createRun({ task: "ship" });
  assert.deepEqual(out, { runId: "run_9" });
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.url, "https://api.example.com/v1/runs");
    assert.equal(c.init.headers.authorization, "Bearer wk_live_id.secret");
    assert.equal(c.init.headers["idempotency-key"], "auto-key-1", "same key across retries");
  }
  // non-retryable error: no retry, typed error with honest state
  let n = 0;
  const client2 = createApiClient({
    baseUrl: "https://api.example.com", apiKey: "k", sleep: async () => {},
    fetchImpl: async () => { n++; return { status: 401, json: async () => errorEnvelope(new ApiError("invalid_key", "bad")) }; },
  });
  assert.equal(await acode(() => client2.listRuns()), "invalid_key");
  assert.equal(n, 1);
  // network failure on a mutating call WITHOUT idempotency protection is not retried:
  // createRun always auto-generates a key, so use raw request with explicit opt-out
  let m = 0;
  const client3 = createApiClient({
    baseUrl: "https://api.example.com", apiKey: "k", sleep: async () => {},
    fetchImpl: async () => { m++; throw new Error("socket reset"); },
  });
  assert.equal(await acode(() => client3.request("runs.create", { body: {}, idempotencyKey: null })), "network_uncertain");
  assert.equal(m, 1);
  // GET network failure retries (idempotent), then surfaces UNCERTAIN
  assert.equal(await acode(() => client3.listRuns()), "network_uncertain");
  assert.ok(m > 2);
  // base URL hygiene
  assert.equal(code(() => createApiClient({ baseUrl: "http://api.example.com", apiKey: "k", fetchImpl })), "invalid_base_url");
  assert.equal(code(() => createApiClient({ baseUrl: "https://user:pass@api.example.com", apiKey: "k", fetchImpl })), "invalid_base_url");
  assert.ok(createApiClient({ baseUrl: "http://localhost:7777", apiKey: "k", fetchImpl }));
});

test("audit 0915: revoked keys pruned, clock/account validated", () => {
  const s = svc();
  for (let i = 0; i < 200; i++) {
    const k = s.issueKey("acct", { scopes: ["runs:read"] });
    s.revokeKey("acct", k.keyId);
  }
  assert.ok(s.listKeys("acct").length <= API_LIMITS.maxKeysPerAccount * 2,
    `retained ${s.listKeys("acct").length}`);
  assert.equal(code(() => s.issueKey("a\u0000b@c", { scopes: ["runs:read"] })), "invalid_account");
  assert.equal(code(() => s.issueKey("acct", { scopes: ["runs:read"], expiresInMs: 0.5 })),
    "invalid_expiry");
  const nan = new ApiService({ now: () => NaN, integrityKey: IKEY });
  assert.equal(code(() => nan.issueKey("acct", { scopes: ["runs:read"] })), "invalid_clock");
});

test("audit 0915: expired idempotency record cannot complete; cursor account-bound", () => {
  const s = svc();
  assert.equal(s.beginIdempotent("acct", "runs.create", "k1", {}).state, "new");
  s.advance(API_LIMITS.idempotencyTtlMs + 1);
  assert.equal(code(() => s.completeIdempotent("acct", "runs.create", "k1",
    { status: 201, body: {} })), "not_found");
  assert.equal(s.beginIdempotent("acct", "runs.create", "k1", {}).state, "new");
  const cursor = s.encodeCursor({ resource: "runs", after: "run_42", accountId: "acct" });
  assert.equal(s.decodeCursor(cursor, "runs", "acct").after, "run_42");
  assert.equal(code(() => s.decodeCursor(cursor, "runs", "other")), "invalid_cursor");
  assert.equal(code(() => s.decodeCursor(cursor, "runs")), "invalid_cursor");
});

test("audit 0915: SDK rejects oversized query and GET body instead of truncating", async () => {
  const fetchImpl = async () => ({ status: 200,
    json: async () => successEnvelope({ ok: true }) });
  const client = createApiClient({ baseUrl: "https://api.example.com",
    apiKey: "wk_live_id.secret", fetchImpl, sleep: async () => {} });
  await assert.rejects(client.listRuns({ cursor: "x".repeat(2000) }),
    (e) => e.code === "invalid_query");
  await assert.rejects(client.request("runs.list", { body: { a: 1 } }),
    (e) => e.code === "invalid_body");
});

test("issued keyIds always match the restore ID shape (no leading -/_ flake)", () => {
  const s = svc();
  for (let i = 0; i < 200; i++) {
    const { keyId } = s.issueKey(`acct_${i}`, { scopes: ["runs:read"] });
    assert.match(keyId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
  }
  const restored = svc();
  restored.restore(JSON.parse(JSON.stringify(s.snapshot())));
});
