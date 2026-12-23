// Step 85 — outbound signed webhooks + integrations core: endpoint
// registry with SSRF-guarded URLs, event subscriptions (Zapier/Make/
// n8n-style subscribe/unsubscribe + test ping + catalog), HMAC-SHA256
// signing with rotation overlap, retry/backoff, dead-letter + replay,
// per-endpoint circuit breaker, delivery metrics.
//
// Gap this closes (measured on origin/main 0e08dd43): the only outbound
// webhook was runs/notify-sender.mjs — one env-var URL for run
// notifications, no registry/subscriptions/rotation/DLQ/breaker/
// metrics; billing/webhook-events.mjs is inbound-only. Users could not
// register their own endpoints or integrate Zapier/Make/n8n at all.
//
// Design: deterministic in-memory core, transport INJECTED. With no
// transport, dispatchDue is honest UNCERTAIN and nothing is marked
// sent — this module never pretends a delivery happened. Signing is
// Stripe-style: header "t=<unixSec>,v1=<hmac>" over "<t>.<rawBody>",
// constant-time verify, timestamp tolerance = replay protection.
// Redirects are permanent failures (never followed: SSRF). Secrets are
// never echoed in listings/audit/metrics (fingerprint only); a
// generated secret is returned exactly once at register/rotate.
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam; the snapshot CONTAINS signing secrets and
// its integrity hash is unkeyed, so snapshot+restore are operator
// authority — authenticate the caller, never expose raw). URL verdicts
// do not resolve DNS (dnsChecked:false): a public name resolving to a
// private address must be caught by the wired transport's pinned
// fetch (see runtime web.fetch SSRF pinning). Owner auth is the
// caller's job; ownerId is an already-authenticated account id.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const WEBHOOK_LIMITS = Object.freeze({
  maxEndpointsPerOwner: 50,
  maxEventTypesPerEndpoint: 32,
  maxDeliveriesPerOwner: 10000,
  maxIdempotencyPerOwner: 10000,
  maxAuditEntries: 10000,
  maxPayloadBytes: 65536,
  maxPayloadDepth: 32,
  maxUrlChars: 2048,
  maxDescriptionChars: 200,
  minSecretChars: 16,
  maxSecretChars: 512,
  defaultMaxAttempts: 8,
  maxAttemptsCap: 12,
  backoffBaseMs: 1000,
  backoffCapMs: 3600000,
  retryAfterCapMs: 3600000,
  breakerThreshold: 5,
  breakerCooldownMs: 60000,
  signatureToleranceSec: 300,
  maxRotationGraceMs: 604800000, // 7 days
});

export const EVENT_CATALOG = Object.freeze([
  { type: "run.done", description: "A run finished successfully" },
  { type: "run.failed", description: "A run failed" },
  { type: "run.uncertain", description: "A run outcome is UNCERTAIN; check before retrying" },
  { type: "checkpoint.created", description: "A run checkpoint was recorded" },
  { type: "connector.health", description: "A connector health state changed" },
  { type: "quota.warning", description: "Provider quota is nearing its limit" },
  { type: "webhook.ping", description: "Test ping sent when an endpoint is registered or probed" },
].map((e) => Object.freeze(e)));

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EVENT_TYPE_RE = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class WebhookError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WebhookError";
    this.code = code;
  }
}
const fail = (code, msg) => { throw new WebhookError(code, msg); };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const fingerprint = (secret) => sha256(secret).slice(0, 12);
const byCodeUnit = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};
const validId = (v) => typeof v === "string" && ID_RE.test(v) && !FORBIDDEN_KEYS.has(v);
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;

/* ---------------- canonical JSON (hostile-input safe) ---------------- */

export function canonicalJson(value, maxBytes = Infinity) {
  return encode(value, 0, new Set(), { bytes: 0, maxBytes });
}
function encode(v, depth, seen, budget) {
  if (depth > WEBHOOK_LIMITS.maxPayloadDepth) fail("invalid_payload", "payload nested too deep");
  if (++budget.bytes > budget.maxBytes && typeof v !== "object") {
    fail("invalid_payload", "payload exceeds size cap");
  }
  if (v === null) return "null";
  if (typeof v === "string") {
    budget.bytes += v.length;
    if (budget.bytes > budget.maxBytes) fail("invalid_payload", "payload exceeds size cap");
    return JSON.stringify(v);
  }
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) fail("invalid_payload", "non-finite numbers are not JSON");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return encodeArray(v, depth, seen, budget);
  if (typeof v === "object") return encodeObject(v, depth, seen, budget);
  return fail("invalid_payload", `unsupported payload value: ${typeof v}`);
}
function encodeArray(v, depth, seen, budget) {
  if (seen.has(v)) fail("invalid_payload", "circular payload");
  if (v.length > 100000) fail("invalid_payload", "payload array too long");
  seen.add(v);
  const parts = v.map((item) => encode(item, depth + 1, seen, budget));
  seen.delete(v);
  return `[${parts.join(",")}]`;
}
function encodeObject(v, depth, seen, budget) {
  if (seen.has(v)) fail("invalid_payload", "circular payload");
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) {
    fail("invalid_payload", "non-plain object in payload");
  }
  seen.add(v);
  let keys;
  try { keys = Object.keys(v).sort(byCodeUnit); } catch {
    fail("invalid_payload", "unreadable payload");
  }
  if (keys.length > 10000) fail("invalid_payload", "payload object too wide");
  const parts = [];
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k)) fail("invalid_payload", `forbidden payload key: ${k}`);
    budget.bytes += k.length;
    let val;
    try { val = v[k]; } catch { fail("invalid_payload", "throwing getter in payload"); }
    parts.push(`${JSON.stringify(k)}:${encode(val, depth + 1, seen, budget)}`);
  }
  seen.delete(v);
  return `{${parts.join(",")}}`;
}

/* ---------------- URL / SSRF verdicts ---------------- */

function ipv4Verdict(parts) {
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return "private_or_loopback";
  if (a === 169 && b === 254) return "link_local_metadata";
  if (a === 172 && b >= 16 && b <= 31) return "private_or_loopback";
  if (a === 192 && b === 168) return "private_or_loopback";
  if (a === 100 && b >= 64 && b <= 127) return "private_or_loopback";
  if (a === 192 && b === 0) return "private_or_loopback";
  if (a === 198 && (b === 18 || b === 19)) return "private_or_loopback";
  if (a >= 224) return "multicast_or_reserved";
  return null;
}
function parseIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : "invalid";
}
function parseIpv6Groups(host) {
  let h = host.toLowerCase();
  if (h.includes(".")) {
    const cut = h.lastIndexOf(":");
    if (cut === -1) return null;
    const v4 = parseIpv4(h.slice(cut + 1));
    if (!Array.isArray(v4)) return null;
    const addr = v4[0] * 16777216 + v4[1] * 65536 + v4[2] * 256 + v4[3];
    h = `${h.slice(0, cut + 1)}${Math.floor(addr / 65536).toString(16)}:${(addr % 65536).toString(16)}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const side = (x) => {
    if (x === "") return [];
    const parts = x.split(":");
    if (parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
    return parts.map((p) => Number.parseInt(p, 16));
  };
  const left = side(halves[0]);
  if (left === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = side(halves[1]);
  if (right === null || left.length + right.length > 7) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}
function ipv6Verdict(host) {
  const g = parseIpv6Groups(host);
  if (g === null) return "invalid_url";
  const embedded = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  const head = (n) => g.slice(0, n).every((x) => x === 0);
  if (head(7) && g[7] <= 1) return "private_or_loopback"; // :: and ::1
  if (head(6)) return ipv4Verdict(embedded) ?? "mapped_ipv4"; // ::a.b.c.d
  if (head(5) && g[5] === 0xffff) return ipv4Verdict(embedded) ?? "mapped_ipv4";
  if (head(4) && g[4] === 0xffff && g[5] === 0) {
    return ipv4Verdict(embedded) ?? "mapped_ipv4"; // ::ffff:0:a.b.c.d
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return "mapped_ipv4"; // NAT64
  if (g[0] === 0x2002) {
    return ipv4Verdict([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]) ?? "mapped_ipv4";
  }
  if (g[0] === 0x2001 && g[1] === 0) return "mapped_ipv4"; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return "private_or_loopback";
  if (g[0] >= 0xfe80 && g[0] <= 0xfebf) return "link_local_metadata";
  if (g[0] >= 0xfec0 && g[0] <= 0xfeff) return "private_or_loopback";
  if (g[0] >= 0xfc00 && g[0] <= 0xfdff) return "private_or_loopback";
  if (g[0] >= 0xff00) return "multicast_or_reserved";
  return null;
}
const isLocalHost = (host) => host === "localhost" || host === "127.0.0.1" || host === "::1";

/**
 * Pure SSRF verdict for a webhook endpoint URL. Does NOT resolve DNS:
 * dnsChecked is always false and the wired transport must pin/verify
 * resolved addresses. allowLocalhost is an explicit dev-only escape
 * for http://localhost / 127.0.0.1 / [::1] and nothing else.
 */
export function validateEndpointUrl(rawUrl, { allowLocalhost = false } = {}) {
  const no = (reason) => ({ ok: false, reason, dnsChecked: false });
  if (typeof rawUrl !== "string" || rawUrl.length === 0
      || rawUrl.length > WEBHOOK_LIMITS.maxUrlChars) return no("invalid_url");
  let url;
  try { url = new URL(rawUrl); } catch { return no("invalid_url"); }
  if (url.username || url.password) return no("credentials_in_url");
  if (url.hash) return no("fragment_not_allowed");
  const host = url.hostname.toLowerCase().replaceAll(/^\[|\]$/g, "");
  if (!host) return no("invalid_url");
  const local = isLocalHost(host);
  if (url.protocol === "http:") {
    if (!(allowLocalhost && local)) return no("https_required");
  } else if (url.protocol !== "https:") return no("https_required");
  if (local) return allowLocalhost ? { ok: true, url: url.href, dnsChecked: false } : no("private_or_loopback");
  if (host === "metadata.google.internal" || host.endsWith(".local") || host.endsWith(".internal")) {
    return no("private_or_loopback");
  }
  // Encoded / short IP forms (decimal int, hex, octal, 127.1): URL
  // parsing normalizes most, but refuse anything IP-shaped that is
  // not a plain dotted quad outright.
  if (/^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host)) return no("encoded_ip");
  const v4 = parseIpv4(host);
  if (v4 === "invalid") return no("invalid_url");
  if (Array.isArray(v4)) {
    const verdict = ipv4Verdict(v4);
    return verdict ? no(verdict) : { ok: true, url: url.href, dnsChecked: false };
  }
  if (/^[\d.]+$/.test(host)) return no("encoded_ip");
  if (host.includes(":")) {
    const verdict = ipv6Verdict(host);
    return verdict ? no(verdict) : { ok: true, url: url.href, dnsChecked: false };
  }
  if (!host.includes(".")) return no("invalid_url");
  return { ok: true, url: url.href, dnsChecked: false };
}

/* ---------------- signing ---------------- */

function hmacHex(secret, signed) {
  return createHmac("sha256", secret).update(signed).digest("hex");
}
export function signDelivery({ secrets, body, timestampSec }) {
  if (!Array.isArray(secrets) || secrets.length === 0) fail("invalid_secret", "at least one secret required");
  if (!isInt(timestampSec, 0, 4102444800)) fail("invalid_timestamp", "timestampSec must be unix seconds");
  const sigs = secrets.map((s) => `v1=${hmacHex(s, `${timestampSec}.${body}`)}`);
  return `t=${timestampSec},${sigs.join(",")}`;
}
export function verifyDeliverySignature({ secrets, body, header, nowSec, toleranceSec } = {}) {
  const tol = toleranceSec ?? WEBHOOK_LIMITS.signatureToleranceSec;
  if (!Number.isFinite(tol) || tol < 0 || tol > 3600) {
    return { ok: false, reason: "invalid_tolerance" };
  }
  if (!Array.isArray(secrets) || secrets.length === 0
      || secrets.some((x) => typeof x !== "string" || x.length === 0 || x.length > 512)) {
    return { ok: false, reason: "no_secret" };
  }
  if (typeof header !== "string" || typeof body !== "string") return { ok: false, reason: "malformed_header" };
  let t = null;
  const sigs = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 1) return { ok: false, reason: "malformed_header" };
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") sigs.push(v);
  }
  if (t === null || !/^\d{1,12}$/.test(t) || sigs.length === 0 || sigs.length > 4) {
    return { ok: false, reason: "malformed_header" };
  }
  const tSec = Number(t);
  if (!Number.isFinite(nowSec) || Math.abs(nowSec - tSec) > tol) {
    return { ok: false, reason: "timestamp_outside_tolerance" };
  }
  for (const secret of secrets) {
    const expected = Buffer.from(hmacHex(secret, `${tSec}.${body}`), "utf8");
    for (const sig of sigs) {
      if (!/^[a-f0-9]{64}$/.test(sig)) continue;
      const given = Buffer.from(sig, "utf8");
      if (given.length === expected.length && timingSafeEqual(given, expected)) {
        return { ok: true, reason: "verified" };
      }
    }
  }
  return { ok: false, reason: "signature_mismatch" };
}

/* ---------------- response classification ---------------- */

export function classifyResponse(status, headers = {}, nowMs = Date.now()) {
  if (!isInt(status, 100, 599)) return { outcome: "retryable", reason: "protocol_error" };
  if (status >= 200 && status < 300) return { outcome: "delivered", reason: "ok" };
  if (status === 429 || status === 408 || status >= 500) {
    return { outcome: "retryable", reason: `http_${status}`, retryAfterMs: retryAfterMs(headers, nowMs) };
  }
  // 3xx included: redirects are never followed (SSRF), so permanent.
  return { outcome: "permanent", reason: `http_${status}` };
}
function retryAfterMs(headers, nowMs) {
  const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
  if (raw === undefined || raw === null) return null;
  const secs = Number(raw);
  let ms = null;
  if (Number.isFinite(secs) && secs >= 0) ms = secs * 1000;
  else {
    const at = Date.parse(String(raw));
    if (Number.isFinite(at)) ms = Math.max(0, at - nowMs);
  }
  return ms === null ? null : Math.min(ms, WEBHOOK_LIMITS.retryAfterCapMs);
}

/* ---------------- service ---------------- */

const DELIVERY_STATES = new Set(["pending", "delivering", "delivered", "failed", "dead"]);

function validEventType(v) {
  return typeof v === "string" && v.length <= 128 && EVENT_TYPE_RE.test(v);
}
function validSecret(v) {
  return typeof v === "string" && v.length >= WEBHOOK_LIMITS.minSecretChars
    && v.length <= WEBHOOK_LIMITS.maxSecretChars && !/[\u0000-\u001f\u007f]/.test(v);
}
function cleanDescription(v) {
  if (v === undefined) return "";
  if (typeof v !== "string") fail("invalid_endpoint", "description must be a string");
  return redactString(v.replaceAll(/[\u0000-\u001f\u007f]/g, " ")).slice(0, WEBHOOK_LIMITS.maxDescriptionChars);
}

export class WebhookService {
  constructor({ now = Date.now, rng = Math.random, transport = null, secretGen = null,
    idGen = null, transportTimeoutMs = 10000 } = {}) {
    if (!isInt(transportTimeoutMs, 1, 120000)) fail("invalid_transport", "transportTimeoutMs out of range");
    this.transportTimeoutMs = transportTimeoutMs;
    this.nowFn = now;
    this.rng = rng;
    this.transport = transport;
    this.secretGen = secretGen ?? (() => `whsec_${randomBytes(24).toString("hex")}`);
    this.idGen = idGen ?? ((p) => `${p}_${randomBytes(12).toString("hex")}`);
    this.endpoints = new Map(); // id -> endpoint (incl. secrets, never listed raw)
    this.events = new Map(); // id -> event
    this.deliveries = new Map(); // id -> delivery
    this.idempotency = new Map(); // owner\0key -> {eventId, payloadHash}
    this.audit = [];
    this.auditAnchor = "genesis";
    this.verifyCounts = { pass: 0, fail: 0 };
    this.dispatching = false;
    this.endpointsByOwner = new Map(); // ownerId -> Set<endpointId>
    this.deliveriesByOwner = new Map(); // ownerId -> Set<deliveryId>
    this.idemCountByOwner = new Map();
    this.eventRefs = new Map(); // eventId -> live delivery count
  }

  nowMs() {
    const t = this.nowFn();
    if (!Number.isFinite(t) || t < 0) fail("invalid_clock", "clock returned a non-finite time");
    return Math.floor(t);
  }
  owner(ownerId) {
    if (!validId(ownerId)) fail("invalid_owner", "ownerId must be a plain id");
    return ownerId;
  }
  recordAudit(action, ownerId, subjectId) {
    const prevHash = this.audit.length > 0 ? this.audit.at(-1).hash : this.auditAnchor;
    const entry = {
      seq: (this.audit.at(-1)?.seq ?? 0) + 1, at: this.nowMs(), action,
      ownerHash: sha256(ownerId).slice(0, 16), subjectId, prevHash,
    };
    entry.hash = sha256(canonicalJson(entry));
    this.audit.push(entry);
    if (this.audit.length > WEBHOOK_LIMITS.maxAuditEntries) {
      const dropped = this.audit.splice(0,
        this.audit.length - WEBHOOK_LIMITS.maxAuditEntries);
      this.auditAnchor = dropped.at(-1).hash;
    }
    return entry;
  }
  auditLog() { return this.auditEntries(); }
  auditEntries() { return this.audit.map((e) => ({ ...e })); }
  verifyAuditChain() {
    let prev = this.auditAnchor;
    for (const e of this.audit) {
      if (e.prevHash !== prev) return { ok: false, atSeq: e.seq };
      const { hash, ...rest } = e;
      if (sha256(canonicalJson(rest)) !== hash) return { ok: false, atSeq: e.seq };
      prev = hash;
    }
    return { ok: true, entries: this.audit.length };
  }

  /* ----- endpoints ----- */

  registerEndpoint(ownerId, input = {}) {
    this.owner(ownerId);
    if (!input || typeof input !== "object" || Array.isArray(input)) fail("invalid_endpoint", "endpoint must be an object");
    const { url, eventTypes, secret, allowLocalhost, maxAttempts, description } = input;
    const verdict = validateEndpointUrl(url, { allowLocalhost: allowLocalhost === true });
    if (!verdict.ok) fail("invalid_url", `endpoint url rejected: ${verdict.reason}`);
    const types = this.checkEventTypes(eventTypes);
    const attempts = maxAttempts ?? WEBHOOK_LIMITS.defaultMaxAttempts;
    if (!isInt(attempts, 1, WEBHOOK_LIMITS.maxAttemptsCap)) fail("invalid_endpoint", "maxAttempts out of range");
    const mine = this.endpointsByOwner.get(ownerId);
    if ((mine?.size ?? 0) >= WEBHOOK_LIMITS.maxEndpointsPerOwner) fail("limit_exceeded", "too many endpoints for owner");
    let generated = null;
    let useSecret = secret;
    if (useSecret === undefined) { generated = this.secretGen(); useSecret = generated; }
    if (!validSecret(useSecret)) fail("invalid_secret", "secret must be 16-512 printable chars");
    const ep = {
      id: this.idGen("whe"), ownerId, url: verdict.url, eventTypes: types,
      secret: useSecret, previousSecret: null, previousSecrets: [], rotationExpiresAt: null,
      allowLocalhost: allowLocalhost === true, enabled: true, maxAttempts: attempts,
      description: cleanDescription(description), createdAt: this.nowMs(),
      breaker: { state: "closed", consecutiveFailures: 0, openedAt: null },
    };
    if (!validId(ep.id) || this.endpoints.has(ep.id)) fail("invalid_id", "generated endpoint id collision");
    this.endpoints.set(ep.id, ep);
    if (!this.endpointsByOwner.has(ownerId)) this.endpointsByOwner.set(ownerId, new Set());
    this.endpointsByOwner.get(ownerId).add(ep.id);
    this.recordAudit("endpoint.registered", ownerId, ep.id);
    const out = { endpoint: this.publicEndpoint(ep) };
    if (generated !== null) out.secret = generated; // returned exactly once
    return out;
  }
  checkEventTypes(eventTypes) {
    if (!Array.isArray(eventTypes) || eventTypes.length === 0
        || eventTypes.length > WEBHOOK_LIMITS.maxEventTypesPerEndpoint) {
      fail("invalid_endpoint", "eventTypes must be a non-empty bounded array");
    }
    const types = [...new Set(eventTypes)];
    for (const t of types) {
      if (t !== "*" && !validEventType(t)) fail("invalid_endpoint", `bad event type: ${String(t).slice(0, 64)}`);
    }
    return types.sort(byCodeUnit);
  }
  findEndpoint(ownerId, endpointId) {
    this.owner(ownerId);
    const ep = this.endpoints.get(endpointId);
    if (!ep || ep.ownerId !== ownerId) fail("not_found", "endpoint not found");
    return ep;
  }
  publicEndpoint(ep) {
    return {
      id: ep.id, url: ep.url, eventTypes: [...ep.eventTypes], enabled: ep.enabled,
      secretFingerprint: fingerprint(ep.secret),
      previousSecretFingerprint: ep.previousSecret ? fingerprint(ep.previousSecret) : null,
      rotationExpiresAt: ep.rotationExpiresAt, maxAttempts: ep.maxAttempts,
      description: ep.description, createdAt: ep.createdAt,
      breaker: { ...ep.breaker },
    };
  }
  getEndpoint(ownerId, endpointId) {
    return this.publicEndpoint(this.findEndpoint(ownerId, endpointId));
  }
  listEndpoints(ownerId) {
    this.owner(ownerId);
    return [...(this.endpointsByOwner.get(ownerId) ?? [])]
      .map((id) => this.endpoints.get(id))
      .sort((a, b) => a.createdAt - b.createdAt || byCodeUnit(a.id, b.id))
      .map((e) => this.publicEndpoint(e));
  }
  subscribe(ownerId, endpointId, eventType) {
    const ep = this.findEndpoint(ownerId, endpointId);
    ep.eventTypes = this.checkEventTypes([...ep.eventTypes, eventType]);
    this.recordAudit("endpoint.subscribed", ownerId, ep.id);
    return this.publicEndpoint(ep);
  }
  unsubscribe(ownerId, endpointId, eventType) {
    const ep = this.findEndpoint(ownerId, endpointId);
    ep.eventTypes = ep.eventTypes.filter((t) => t !== eventType);
    this.recordAudit("endpoint.unsubscribed", ownerId, ep.id);
    return this.publicEndpoint(ep);
  }
  setEndpointEnabled(ownerId, endpointId, enabled) {
    const ep = this.findEndpoint(ownerId, endpointId);
    if (typeof enabled !== "boolean") fail("invalid_endpoint", "enabled must be boolean");
    ep.enabled = enabled;
    this.recordAudit(enabled ? "endpoint.enabled" : "endpoint.disabled", ownerId, ep.id);
    return this.publicEndpoint(ep);
  }
  deleteEndpoint(ownerId, endpointId) {
    const ep = this.findEndpoint(ownerId, endpointId);
    this.endpoints.delete(ep.id);
    this.endpointsByOwner.get(ownerId)?.delete(ep.id);
    for (const d of this.deliveries.values()) {
      if (d.endpointId === ep.id && d.state === "pending") {
        d.state = "failed"; d.failureReason = "endpoint_deleted"; d.nextAttemptAt = null;
      }
    }
    this.recordAudit("endpoint.deleted", ownerId, ep.id);
    return { deleted: true, id: ep.id };
  }
  rotateSecret(ownerId, endpointId, { newSecret, graceMs = 86400000 } = {}) {
    const ep = this.findEndpoint(ownerId, endpointId);
    if (!isInt(graceMs, 0, WEBHOOK_LIMITS.maxRotationGraceMs)) fail("invalid_endpoint", "graceMs out of range");
    let generated = null;
    let useSecret = newSecret;
    if (useSecret === undefined) { generated = this.secretGen(); useSecret = generated; }
    if (!validSecret(useSecret)) fail("invalid_secret", "secret must be 16-512 printable chars");
    if (useSecret === ep.secret) fail("invalid_secret", "new secret must differ from current");
    const now = this.nowMs();
    const kept = (ep.previousSecrets ?? [])
      .filter((x) => x.expiresAt > now).slice(-3);
    if (graceMs > 0) kept.push({ secret: ep.secret, expiresAt: now + graceMs });
    ep.previousSecrets = kept;
    ep.previousSecret = kept.at(-1)?.secret ?? null;
    ep.rotationExpiresAt = kept.at(-1)?.expiresAt ?? null;
    ep.secret = useSecret;
    this.recordAudit("endpoint.secret_rotated", ownerId, ep.id);
    const out = { endpoint: this.publicEndpoint(ep) };
    if (generated !== null) out.secret = generated;
    return out;
  }
  activeSecrets(ep) {
    const now = this.nowMs();
    const secrets = [ep.secret];
    for (const prev of ep.previousSecrets ?? []) {
      if (prev.expiresAt > now && !secrets.includes(prev.secret)) secrets.push(prev.secret);
    }
    if (secrets.length === 1 && ep.previousSecret
        && ep.rotationExpiresAt !== null && now < ep.rotationExpiresAt) {
      secrets.push(ep.previousSecret); // pre-list snapshot shape
    }
    return secrets;
  }
  listEventTypes() { return EVENT_CATALOG.map((e) => ({ ...e })); }

  /* ----- enqueue ----- */

  // Terminal deliveries (and their events/idempotency rows once no
  // delivery references them) evict oldest-first under capacity
  // pressure: the per-owner cap must not brick an owner for life.
  evictTerminal(ownerId, need) {
    const mine = this.deliveriesByOwner.get(ownerId);
    if (!mine || mine.size + need <= WEBHOOK_LIMITS.maxDeliveriesPerOwner) return;
    const terminal = [...mine].map((id) => this.deliveries.get(id))
      .filter((d) => ["delivered", "failed", "dead"].includes(d.state))
      .sort((a, b) => a.createdAt - b.createdAt || byCodeUnit(a.id, b.id));
    for (const d of terminal) {
      if (mine.size + need <= WEBHOOK_LIMITS.maxDeliveriesPerOwner) break;
      this.deliveries.delete(d.id);
      mine.delete(d.id);
      const refs = (this.eventRefs.get(d.eventId) ?? 1) - 1;
      if (refs <= 0) {
        this.eventRefs.delete(d.eventId);
        const event = this.events.get(d.eventId);
        this.events.delete(d.eventId);
        if (event) {
          const key = `${ownerId}\0${event.idempotencyKey}`;
          if (this.idempotency.get(key)?.eventId === d.eventId) {
            this.idempotency.delete(key);
            this.idemCountByOwner.set(ownerId,
              Math.max(0, (this.idemCountByOwner.get(ownerId) ?? 1) - 1));
          }
        }
      } else this.eventRefs.set(d.eventId, refs);
    }
  }
  ensureDeliveryCapacity(ownerId, need) {
    this.evictTerminal(ownerId, need);
    const size = this.deliveriesByOwner.get(ownerId)?.size ?? 0;
    if (size + need > WEBHOOK_LIMITS.maxDeliveriesPerOwner) {
      fail("limit_exceeded", "too many deliveries for owner");
    }
  }

  enqueue(ownerId, input = {}) {
    this.owner(ownerId);
    if (!input || typeof input !== "object" || Array.isArray(input)) fail("invalid_event", "event must be an object");
    const { type, data, idempotencyKey } = input;
    if (!validEventType(type)) fail("invalid_event", "bad event type");
    if (!validId(idempotencyKey)) fail("invalid_event", "idempotencyKey must be a plain id");
    const dataJson = canonicalJson(data ?? {}, WEBHOOK_LIMITS.maxPayloadBytes);
    const payloadHash = sha256(`${type}\n${dataJson}`);
    const idemKey = `${ownerId}\0${idempotencyKey}`;
    const prior = this.idempotency.get(idemKey);
    if (prior) {
      if (prior.payloadHash !== payloadHash) fail("idempotency_conflict", "key reused with a different payload");
      const event = this.events.get(prior.eventId);
      return { event: this.publicEvent(event), deliveries: this.deliveriesFor(event.id), deduped: true };
    }
    const targets = [...(this.endpointsByOwner.get(ownerId) ?? [])]
      .map((id) => this.endpoints.get(id))
      .filter((ep) => ep.enabled
        && (ep.eventTypes.includes("*") || ep.eventTypes.includes(type)));
    this.ensureDeliveryCapacity(ownerId, targets.length);
    if ((this.idemCountByOwner.get(ownerId) ?? 0) >= WEBHOOK_LIMITS.maxIdempotencyPerOwner) {
      fail("limit_exceeded", "too many idempotency keys");
    }
    const event = this.createEvent(ownerId, type, dataJson, idempotencyKey);
    this.idempotency.set(idemKey, { eventId: event.id, payloadHash });
    this.idemCountByOwner.set(ownerId, (this.idemCountByOwner.get(ownerId) ?? 0) + 1);
    const deliveries = targets.map((ep) => this.createDelivery(ownerId, event, ep));
    this.recordAudit("event.enqueued", ownerId, event.id);
    return { event: this.publicEvent(event), deliveries: deliveries.map((d) => this.publicDelivery(d)), deduped: false };
  }
  createEvent(ownerId, type, dataJson, idempotencyKey) {
    const event = {
      id: this.idGen("evt"), ownerId, type, idempotencyKey, createdAt: this.nowMs(), dataJson,
    };
    event.body = canonicalJson({
      id: event.id, type, createdAt: event.createdAt, data: JSON.parse(dataJson),
    });
    if (Buffer.byteLength(event.body, "utf8") > WEBHOOK_LIMITS.maxPayloadBytes) {
      fail("invalid_payload", "payload exceeds size cap");
    }
    if (!validId(event.id) || this.events.has(event.id)) fail("invalid_id", "generated event id collision");
    this.events.set(event.id, event);
    return event;
  }
  createDelivery(ownerId, event, ep) {
    const d = {
      id: this.idGen("whd"), ownerId, eventId: event.id, endpointId: ep.id,
      state: "pending", attempts: [], nextAttemptAt: this.nowMs(),
      idempotencyKey: event.idempotencyKey, failureReason: null, replayedBy: null,
      createdAt: this.nowMs(),
    };
    if (!validId(d.id) || this.deliveries.has(d.id)) fail("invalid_id", "generated delivery id collision");
    this.deliveries.set(d.id, d);
    if (!this.deliveriesByOwner.has(ownerId)) this.deliveriesByOwner.set(ownerId, new Set());
    this.deliveriesByOwner.get(ownerId).add(d.id);
    this.eventRefs.set(event.id, (this.eventRefs.get(event.id) ?? 0) + 1);
    return d;
  }
  sendTestPing(ownerId, endpointId) {
    const ep = this.findEndpoint(ownerId, endpointId);
    if (!ep.enabled) fail("endpoint_disabled", "cannot ping a disabled endpoint");
    this.ensureDeliveryCapacity(ownerId, 1);
    const key = `ping-${ep.id}-${this.nowMs()}-${this.idGen("p")}`;
    const event = this.createEvent(ownerId, "webhook.ping",
      canonicalJson({ ping: true, endpointId: ep.id }), key);
    const delivery = this.createDelivery(ownerId, event, ep);
    this.recordAudit("endpoint.ping", ownerId, ep.id);
    return { event: this.publicEvent(event), deliveries: [this.publicDelivery(delivery)] };
  }
  publicEvent(event) {
    return {
      id: event.id, type: event.type, createdAt: event.createdAt,
      idempotencyKey: event.idempotencyKey,
    };
  }
  publicDelivery(d) {
    return {
      id: d.id, eventId: d.eventId, endpointId: d.endpointId, state: d.state,
      attempts: d.attempts.map((a) => ({ ...a })), nextAttemptAt: d.nextAttemptAt,
      idempotencyKey: d.idempotencyKey, failureReason: d.failureReason,
      replayedBy: d.replayedBy, createdAt: d.createdAt,
    };
  }
  deliveriesFor(eventId) {
    return [...this.deliveries.values()].filter((d) => d.eventId === eventId)
      .map((d) => this.publicDelivery(d));
  }
  listDeliveries(ownerId, { state = null, limit = 100 } = {}) {
    this.owner(ownerId);
    if (state !== null && !DELIVERY_STATES.has(state)) fail("invalid_filter", "unknown delivery state");
    if (!isInt(limit, 1, 1000)) fail("invalid_filter", "limit out of range");
    return [...(this.deliveriesByOwner.get(ownerId) ?? [])]
      .map((id) => this.deliveries.get(id))
      .filter((d) => state === null || d.state === state)
      .sort((a, b) => a.createdAt - b.createdAt || byCodeUnit(a.id, b.id))
      .slice(0, limit).map((d) => this.publicDelivery(d));
  }
  getDelivery(ownerId, deliveryId) {
    this.owner(ownerId);
    const d = this.deliveries.get(deliveryId);
    if (!d || d.ownerId !== ownerId) fail("not_found", "delivery not found");
    return this.publicDelivery(d);
  }
  listDeadLetters(ownerId) { return this.listDeliveries(ownerId, { state: "dead", limit: 1000 }); }
  replayDeadLetter(ownerId, deliveryId) {
    this.owner(ownerId);
    const d = this.deliveries.get(deliveryId);
    if (!d || d.ownerId !== ownerId) fail("not_found", "delivery not found");
    if (d.state !== "dead" && d.state !== "failed") fail("invalid_state", "only dead/failed deliveries replay");
    if (d.replayedBy) fail("invalid_state", "delivery already replayed");
    const ep = this.endpoints.get(d.endpointId);
    if (!ep) fail("not_found", "endpoint no longer exists");
    if (!ep.enabled) fail("endpoint_disabled", "cannot replay to a disabled endpoint");
    this.ensureDeliveryCapacity(ownerId, 1);
    const event = this.events.get(d.eventId);
    const replay = this.createDelivery(ownerId, event, ep); // same event + idempotency key
    d.replayedBy = replay.id;
    this.recordAudit("delivery.replayed", ownerId, replay.id);
    return this.publicDelivery(replay);
  }

  /* ----- dispatch ----- */

  breakerAllows(ep, now) {
    if (ep.breaker.state === "closed") return true;
    if (ep.breaker.state === "open" && now - ep.breaker.openedAt >= WEBHOOK_LIMITS.breakerCooldownMs) {
      ep.breaker.state = "half_open";
      return true;
    }
    return ep.breaker.state === "half_open";
  }
  backoffMs(attemptNumber, retryAfter) {
    const base = Math.min(
      WEBHOOK_LIMITS.backoffCapMs,
      WEBHOOK_LIMITS.backoffBaseMs * 2 ** (attemptNumber - 1),
    );
    const r = this.rng();
    const jitter = Number.isFinite(r) ? Math.floor(Math.min(1, Math.max(0, r)) * WEBHOOK_LIMITS.backoffBaseMs) : 0;
    const delay = base + jitter;
    return retryAfter === null || retryAfter === undefined ? delay : Math.max(delay, retryAfter);
  }
  async dispatchDue({ limit = 50 } = {}) {
    if (!isInt(limit, 1, 1000)) fail("invalid_filter", "limit out of range");
    if (!this.transport) {
      // Honest UNCERTAIN: queued, not sent. Never fake success.
      return { attempted: 0, delivered: 0, uncertain: true, reason: "no_transport" };
    }
    if (this.dispatching) return { attempted: 0, delivered: 0, uncertain: true, reason: "dispatch_in_progress" };
    this.dispatching = true;
    const summary = { attempted: 0, delivered: 0, failed: 0, dead: 0, held: 0, uncertain: false };
    try {
      const now = this.nowMs();
      const due = [...this.deliveries.values()]
        .filter((d) => d.state === "pending" && d.nextAttemptAt !== null && d.nextAttemptAt <= now)
        .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt || byCodeUnit(a.id, b.id));
      for (const d of due) {
        if (summary.attempted >= limit) break;
        const ep = this.endpoints.get(d.endpointId);
        if (!ep || !ep.enabled) { summary.held++; continue; }
        if (!this.breakerAllows(ep, this.nowMs())) { summary.held++; continue; }
        await this.attempt(d, ep, summary);
      }
    } finally {
      this.dispatching = false;
    }
    return summary;
  }
  async attempt(d, ep, summary) {
    const event = this.events.get(d.eventId);
    const at = this.nowMs();
    d.state = "delivering";
    summary.attempted++;
    const headers = {
      "content-type": "application/json",
      "x-winkit-event": event.type,
      "x-winkit-delivery": d.id,
      "x-winkit-idempotency-key": d.idempotencyKey,
      "x-winkit-signature": signDelivery({
        secrets: this.activeSecrets(ep), body: event.body, timestampSec: Math.floor(at / 1000),
      }),
    };
    let outcome;
    let status = null;
    let errorCode = null;
    let retryAfter = null;
    try {
      // Core-enforced timeout: a transport that never resolves must
      // not brick dispatch (dispatching flag) forever.
      let timer;
      const res = await Promise.race([
        this.transport({
          url: ep.url, method: "POST", headers, body: event.body,
          deliveryId: d.id, attempt: d.attempts.length + 1,
          timeoutMs: this.transportTimeoutMs,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error("transport timeout");
            err.code = "timeout";
            reject(err);
          }, this.transportTimeoutMs);
          // No unref: dispatch awaiting this race must observe the
          // timeout even if the hung transport holds no handles; the
          // finally below clears the timer on settle.
        }),
      ]).finally(() => clearTimeout(timer));
      status = res?.status ?? null;
      const verdict = classifyResponse(status, res?.headers ?? {}, at);
      outcome = verdict.outcome;
      retryAfter = verdict.retryAfterMs ?? null;
      if (outcome !== "delivered") errorCode = verdict.reason;
    } catch (err) {
      outcome = "retryable";
      // Never store transport error text: it can echo secrets/URLs.
      errorCode = err?.code === "timeout" || err?.name === "TimeoutError" ? "timeout" : "network_error";
    }
    d.attempts.push({ n: d.attempts.length + 1, at, status, outcome, errorCode });
    this.settleAttempt(d, ep, outcome, retryAfter, summary);
  }
  settleAttempt(d, ep, outcome, retryAfter, summary) {
    const at = this.nowMs();
    if (outcome === "delivered") {
      d.state = "delivered"; d.nextAttemptAt = null; d.failureReason = null;
      ep.breaker = { state: "closed", consecutiveFailures: 0, openedAt: null };
      summary.delivered++;
      this.recordAudit("delivery.delivered", d.ownerId, d.id);
      return;
    }
    ep.breaker.consecutiveFailures++;
    if (ep.breaker.state === "half_open"
        || ep.breaker.consecutiveFailures >= WEBHOOK_LIMITS.breakerThreshold) {
      ep.breaker.state = "open";
      ep.breaker.openedAt = at;
    }
    if (outcome === "permanent") {
      d.state = "failed"; d.nextAttemptAt = null; d.failureReason = "permanent_response";
      summary.failed++;
      this.recordAudit("delivery.failed", d.ownerId, d.id);
      return;
    }
    if (d.attempts.length >= ep.maxAttempts) {
      d.state = "dead"; d.nextAttemptAt = null; d.failureReason = "max_attempts_exhausted";
      summary.dead++;
      this.recordAudit("delivery.dead", d.ownerId, d.id);
      return;
    }
    d.state = "pending";
    d.nextAttemptAt = at + this.backoffMs(d.attempts.length, retryAfter);
    this.recordAudit("delivery.retry_scheduled", d.ownerId, d.id);
  }

  /* ----- receiver verify + metrics ----- */

  verifyInbound(args) {
    const verdict = verifyDeliverySignature(args);
    if (verdict.ok) this.verifyCounts.pass++; else this.verifyCounts.fail++;
    return verdict;
  }
  metrics(ownerId) {
    this.owner(ownerId);
    const mine = [...(this.deliveriesByOwner.get(ownerId) ?? [])]
      .map((id) => this.deliveries.get(id));
    const byState = { pending: 0, delivering: 0, delivered: 0, failed: 0, dead: 0 };
    const attemptsHistogram = {};
    for (const d of mine) {
      byState[d.state]++;
      const k = String(d.attempts.length);
      attemptsHistogram[k] = (attemptsHistogram[k] ?? 0) + 1;
    }
    const terminal = byState.delivered + byState.failed + byState.dead;
    const endpoints = [...(this.endpointsByOwner.get(ownerId) ?? [])]
      .map((id) => this.endpoints.get(id));
    return {
      endpoints: endpoints.length,
      breakersOpen: endpoints.filter((e) => e.breaker.state === "open").length,
      deliveries: byState,
      // null on no terminal data: never a fake 100%.
      successRate: terminal === 0 ? null : byState.delivered / terminal,
      attemptsHistogram,
      signatureVerify: { ...this.verifyCounts },
      signatureVerifyScope: "global", // receiver-side, not per-owner
    };
  }

  /* ----- snapshot / restore (operator authority: contains secrets) ----- */

  snapshot() {
    const snap = {
      version: 1,
      endpoints: [...this.endpoints.values()].map((e) => ({ ...e, eventTypes: [...e.eventTypes], breaker: { ...e.breaker }, previousSecrets: (e.previousSecrets ?? []).map((x) => ({ ...x })) })),
      events: [...this.events.values()].map((e) => ({ ...e })),
      deliveries: [...this.deliveries.values()].map((d) => ({ ...d, attempts: d.attempts.map((a) => ({ ...a })) })),
      idempotency: [...this.idempotency.entries()].map(([k, v]) => ({ key: k, ...v })),
      audit: this.auditEntries(),
      auditAnchor: this.auditAnchor,
      verifyCounts: { ...this.verifyCounts },
    };
    snap.integrity = sha256(canonicalJson(snap));
    return snap;
  }
  restore(snap) {
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) fail("invalid_snapshot", "snapshot must be an object");
    try { snap = structuredClone(snap); } catch { fail("invalid_snapshot", "snapshot must be cloneable data"); }
    const { integrity, ...rest } = snap;
    if (typeof integrity !== "string" || sha256(canonicalJson(rest)) !== integrity) {
      fail("invalid_snapshot", "snapshot integrity mismatch");
    }
    if (rest.version !== 1) fail("invalid_snapshot", "unsupported snapshot version");
    for (const field of ["endpoints", "events", "deliveries", "idempotency", "audit"]) {
      if (!Array.isArray(rest[field])) fail("invalid_snapshot", `snapshot.${field} must be an array`);
    }
    if (rest.audit.length > WEBHOOK_LIMITS.maxAuditEntries
        || rest.endpoints.length > 1000000 || rest.events.length > 1000000
        || rest.deliveries.length > 1000000 || rest.idempotency.length > 1000000) {
      fail("invalid_snapshot", "snapshot exceeds size caps");
    }
    // Build + fully re-validate into fresh maps; swap only on success.
    const endpoints = new Map();
    for (const e of rest.endpoints) endpoints.set(e.id, this.revalidateEndpoint(e, endpoints));
    const events = new Map();
    for (const e of rest.events) events.set(e.id, this.revalidateEvent(e, events));
    const deliveries = new Map();
    for (const d of rest.deliveries) deliveries.set(d.id, this.revalidateDelivery(d, deliveries, endpoints, events));
    const perOwner = (rows, cap, what) => {
      const counts = new Map();
      for (const r of rows) {
        const n = (counts.get(r.ownerId) ?? 0) + 1;
        if (n > cap) fail("invalid_snapshot", `${what} exceeds per-owner cap`);
        counts.set(r.ownerId, n);
      }
      return counts;
    };
    perOwner(endpoints.values(), WEBHOOK_LIMITS.maxEndpointsPerOwner, "endpoints");
    perOwner(deliveries.values(), WEBHOOK_LIMITS.maxDeliveriesPerOwner, "deliveries");
    const idempotency = new Map();
    const idemCounts = new Map();
    for (const row of rest.idempotency) {
      const event = events.get(row?.eventId);
      if (typeof row?.key !== "string" || !event
          || typeof row.payloadHash !== "string" || !/^[0-9a-f]{64}$/.test(row.payloadHash)
          || row.key !== `${event.ownerId}\0${event.idempotencyKey}`
          || idempotency.has(row.key)) fail("invalid_snapshot", "bad idempotency row");
      const n = (idemCounts.get(event.ownerId) ?? 0) + 1;
      if (n > WEBHOOK_LIMITS.maxIdempotencyPerOwner) fail("invalid_snapshot", "idempotency exceeds per-owner cap");
      idemCounts.set(event.ownerId, n);
      idempotency.set(row.key, { eventId: row.eventId, payloadHash: row.payloadHash });
    }
    const audit = rest.audit.map((e) => ({ ...e }));
    const savedAudit = this.audit;
    const savedAnchor = this.auditAnchor;
    this.audit = audit;
    this.auditAnchor = typeof rest.auditAnchor === "string" ? rest.auditAnchor : "genesis";
    if (!this.verifyAuditChain().ok) {
      this.audit = savedAudit; this.auditAnchor = savedAnchor;
      fail("invalid_snapshot", "audit chain does not verify");
    }
    this.endpoints = endpoints;
    this.events = events;
    this.deliveries = deliveries;
    this.idempotency = idempotency;
    this.endpointsByOwner = new Map();
    for (const e of endpoints.values()) {
      if (!this.endpointsByOwner.has(e.ownerId)) this.endpointsByOwner.set(e.ownerId, new Set());
      this.endpointsByOwner.get(e.ownerId).add(e.id);
    }
    this.deliveriesByOwner = new Map();
    this.eventRefs = new Map();
    for (const d of deliveries.values()) {
      if (!this.deliveriesByOwner.has(d.ownerId)) this.deliveriesByOwner.set(d.ownerId, new Set());
      this.deliveriesByOwner.get(d.ownerId).add(d.id);
      this.eventRefs.set(d.eventId, (this.eventRefs.get(d.eventId) ?? 0) + 1);
    }
    this.idemCountByOwner = idemCounts;
    this.verifyCounts = {
      pass: isInt(rest.verifyCounts?.pass, 0, Number.MAX_SAFE_INTEGER) ? rest.verifyCounts.pass : 0,
      fail: isInt(rest.verifyCounts?.fail, 0, Number.MAX_SAFE_INTEGER) ? rest.verifyCounts.fail : 0,
    };
    return { restored: true, endpoints: endpoints.size, deliveries: deliveries.size };
  }
  revalidateEndpoint(e, seen) {
    if (!e || typeof e !== "object" || !validId(e.id) || seen.has(e.id) || !validId(e.ownerId)) {
      fail("invalid_snapshot", "bad endpoint row");
    }
    const verdict = validateEndpointUrl(e.url, { allowLocalhost: e.allowLocalhost === true });
    if (!verdict.ok || verdict.url !== e.url) fail("invalid_snapshot", "endpoint url fails revalidation");
    if (!validSecret(e.secret)) fail("invalid_snapshot", "endpoint secret fails revalidation");
    if (e.previousSecret !== null && e.previousSecret !== undefined
        && !validSecret(e.previousSecret)) fail("invalid_snapshot", "bad previous secret");
    const previousSecrets = e.previousSecrets ?? [];
    if (!Array.isArray(previousSecrets) || previousSecrets.length > 4
        || previousSecrets.some((x) => !x || !validSecret(x.secret)
          || !isInt(x.expiresAt, 0, 4102444800000))) {
      fail("invalid_snapshot", "bad previous secrets");
    }
    if (!isInt(e.createdAt, 0, 4102444800000)) fail("invalid_snapshot", "bad endpoint createdAt");
    const types = Array.isArray(e.eventTypes) && e.eventTypes.length === 0 ? [] : this.checkEventTypes(e.eventTypes);
    if (!isInt(e.maxAttempts, 1, WEBHOOK_LIMITS.maxAttemptsCap)) fail("invalid_snapshot", "bad maxAttempts");
    const breaker = e.breaker ?? {};
    if (!["closed", "open", "half_open"].includes(breaker.state)
        || !isInt(breaker.consecutiveFailures, 0, 1000000)) fail("invalid_snapshot", "bad breaker state");
    return {
      id: e.id, ownerId: e.ownerId, url: e.url, eventTypes: types,
      secret: e.secret, previousSecret: e.previousSecret ?? null,
      previousSecrets: previousSecrets.map((x) => ({ secret: x.secret, expiresAt: x.expiresAt })),
      rotationExpiresAt: isInt(e.rotationExpiresAt, 0, 4102444800000) ? e.rotationExpiresAt : null,
      allowLocalhost: e.allowLocalhost === true, enabled: e.enabled === true,
      maxAttempts: e.maxAttempts, description: cleanDescription(e.description ?? ""),
      createdAt: e.createdAt,
      breaker: { state: breaker.state, consecutiveFailures: breaker.consecutiveFailures,
        openedAt: isInt(breaker.openedAt, 0, 4102444800000) ? breaker.openedAt : null },
    };
  }
  revalidateEvent(e, seen) {
    if (!e || typeof e !== "object" || !validId(e.id) || seen.has(e.id)
        || !validId(e.ownerId) || !validEventType(e.type) || !validId(e.idempotencyKey)
        || typeof e.dataJson !== "string" || typeof e.body !== "string") {
      fail("invalid_snapshot", "bad event row");
    }
    const data = JSON.parse(e.dataJson);
    if (canonicalJson(data) !== e.dataJson) fail("invalid_snapshot", "event data not canonical");
    const body = canonicalJson({ id: e.id, type: e.type, createdAt: e.createdAt, data });
    if (body !== e.body) fail("invalid_snapshot", "event body does not match contents");
    if (Buffer.byteLength(e.body, "utf8") > WEBHOOK_LIMITS.maxPayloadBytes) fail("invalid_snapshot", "event body oversize");
    if (!isInt(e.createdAt, 0, 4102444800000)) fail("invalid_snapshot", "bad event createdAt");
    return { id: e.id, ownerId: e.ownerId, type: e.type,
      idempotencyKey: e.idempotencyKey, createdAt: e.createdAt,
      dataJson: e.dataJson, body: e.body };
  }
  revalidateDelivery(d, seen, endpoints, events) {
    if (!d || typeof d !== "object" || !validId(d.id) || seen.has(d.id)
        || !validId(d.ownerId) || !DELIVERY_STATES.has(d.state)
        || !endpoints.has(d.endpointId) || !events.has(d.eventId)
        || !Array.isArray(d.attempts) || d.attempts.length > WEBHOOK_LIMITS.maxAttemptsCap) {
      fail("invalid_snapshot", "bad delivery row");
    }
    if (endpoints.get(d.endpointId).ownerId !== d.ownerId
        || events.get(d.eventId).ownerId !== d.ownerId
        || !validId(d.idempotencyKey) || !isInt(d.createdAt, 0, 4102444800000)
        || !(d.nextAttemptAt === null || isInt(d.nextAttemptAt, 0, 4102444800000))
        || !(d.failureReason === null
          || (typeof d.failureReason === "string" && d.failureReason.length <= 64))
        || !(d.replayedBy === null || validId(d.replayedBy))) {
      fail("invalid_snapshot", "bad delivery row");
    }
    const attempts = d.attempts.map((a) => {
      if (!a || !isInt(a.n, 1, WEBHOOK_LIMITS.maxAttemptsCap)
          || !isInt(a.at, 0, 4102444800000)
          || !(a.status === null || isInt(a.status, 100, 599))
          || !["delivered", "retryable", "permanent"].includes(a.outcome)
          || !(a.errorCode === null
            || (typeof a.errorCode === "string" && a.errorCode.length <= 64))) {
        fail("invalid_snapshot", "bad attempt row");
      }
      return { n: a.n, at: a.at, status: a.status, outcome: a.outcome, errorCode: a.errorCode };
    });
    // A delivery snapshotted mid-flight is honestly pending again.
    const state = d.state === "delivering" ? "pending" : d.state;
    return { id: d.id, ownerId: d.ownerId, eventId: d.eventId,
      endpointId: d.endpointId, state, attempts,
      nextAttemptAt: d.nextAttemptAt, idempotencyKey: d.idempotencyKey,
      failureReason: d.failureReason, replayedBy: d.replayedBy,
      createdAt: d.createdAt };
  }
}
