#!/usr/bin/env node
// winkit compute daemon — bring your own compute.
// Runs a Linux desktop VM in Docker on this machine, executes Claude Code inside it,
// streams telemetry, and translates Anthropic API calls for non-Anthropic models.
//
// Phase B adds: detached run journals (~/.winkit/runs/<id>.ndjson), RingBuffer replay via
//   /runs/:id/stream?after=<seq>, multi-protocol provider gateway + host SecretVault reads,
//   and compiled runtimePlan consumption in startRun().
//
// Phase A adds:
//   - strict Host/Origin/Private-Network validation, rate-limited one-time pairing,
//     scoped session tokens + HttpOnly cookies (docs/notes/07)
//   - per-workspace winkit-vm-{id} containers, hardened runtime, password-protected VNC
//     behind an authenticated single-use-ticket WebSocket proxy (docs/notes/07)
//   - idle pause/stop sweeper and a host-side credential-injecting secret proxy (docs/notes/07)
//   - dual-ceiling compute clamping, immutable-hash hot-update vs recreate, GPU tiers (docs/notes/01)
//   - ShadowCheckpointEngine with /workspace/diff and /workspace/rollback (docs/notes/08)
//   - warm standby container pool for hosted VPS mode + persistent paused admin container
//     (WINKIT_HOSTED / WINKIT_POOL_SIZE / WINKIT_ADMIN_WORKSPACE; pool is off by default locally)
//
// Usage: node public/winkit.mjs [app-url]
// Importing this module (tests) has no side effects; the daemon only starts when executed directly.

import http from "node:http";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { classifyToolRisk as sharedClassifyToolRisk, DESTRUCTIVE_COMMAND, HIGH_STAKES_ACTION } from "../shared/tool-risk.mjs";
import { CONTEXT_STATE_FILE, applyContextStateChange, contextStatePayload, contextSummaryLines, mergeContextState, normalizeContextState, validateContextStateChange, withPinnedBodies } from "../shared/contexts.mjs";
import { aggregateMetrics, cleanStoredMetricEvents, deleteMetricEventsForAnon, RESERVED_ANON_IDS, sanitizeMetricBatch, sanitizePublicMetricBatch } from "../shared/metrics.mjs";
import { notifyFlags, planNotification } from "../shared/notify-hooks.mjs";
import { evaluateRegistry } from "../shared/experiments.mjs";
import { armGatewayStreamIdle, writeGatewayChunk, readProviderBodyCapped, safeFailure, PROVIDER_ERROR_BODY_BYTES, PROVIDER_COMPLETION_BODY_BYTES } from "../shared/provider-health.mjs";
import { classifyWebHost } from "../shared/web-tools.mjs";
import { redactString as sharedRedactString, redactValue as sharedRedactValue } from "../shared/redact.mjs";
import { claimQueueItemById, normalizeDeadlineAt, queueAdmission, queueCandidates, queueWaitStats } from "../daemon/runs/scheduler.mjs";
import { deliver, loadReceipts } from "../daemon/runs/queue-store.mjs";
import { createRecurringTask, addTask as addRecurringTask, getTask as getRecurringTask, removeTask as removeRecurringTask, pauseTask as pauseRecurringTask, resumeTask as resumeRecurringTask } from "../daemon/runs/recurring.mjs";
import { createRecurringPump, loadRecurringStoreFile, saveRecurringStoreFile } from "../daemon/runs/recurring-pump.mjs";
import { sendNotification, notifySenderConfig, notifySenderEnabled, createDedupeStore } from "../daemon/runs/notify-sender.mjs";
import { loadStandingMemory } from "../daemon/runs/memory-prompts.mjs";
import { terminateRunProc } from "../daemon/runs/registry.mjs";

const VERSION = "0.2.0";

// Batch-1 (builder-35): logging-only helper for previously silent catches. Expected-missing
// files (ENOENT/ENOTDIR) are routine first-run states, not errors, so they stay quiet;
// every other failure is reported WITHOUT secret values (messages are redacted, values never logged).
function logCatch(tag, err, extra = "") {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:${tag}]${extra ? " " + extra : ""} ${err && err.code ? err.code + " " : ""}${msg}`);
}

const PORT = (() => {
  const raw = Number(process.env.WINKIT_PORT || process.env.WINKIT_DAEMON_PORT);
  return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : 7777;
})();
const HOST = process.env.WINKIT_HOST || "127.0.0.1";
const APP = (process.argv[2] && !process.argv[2].startsWith("-") ? process.argv[2] : process.env.WINKIT_APP) || "http://localhost:3000";
const NO_OPEN = process.argv.includes("--no-open");
const HOME = path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
const CTX = path.join(HOME, "image");
const WORKSPACES = path.join(HOME, "workspaces");
const LEGACY_WORK = path.join(HOME, "workspace");
const RUN_DIR = path.join(HOME, "run");
const CHECKPOINTS = path.join(HOME, "checkpoints");
const SECCOMP_FILE = path.join(HOME, "seccomp-winkit.json");
const DEFAULT_WORKSPACE = "default";
const MAX_TOKENS = Number(process.env.WINKIT_MAX_TOKENS || 16384);
const SECRET_BRIDGE_PORT = 8787;

const MINUTE = 60_000;
const PAIR_TTL_MS = 2 * MINUTE;
const PAIR_MAX_FAILURES = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * MINUTE;
const TICKET_TTL_MS = 30_000;
const IDLE_PAUSE_MS = Number(process.env.WINKIT_IDLE_PAUSE_MS || 15 * MINUTE);
const IDLE_STOP_MS = Number(process.env.WINKIT_IDLE_STOP_MS || 60 * MINUTE);

const IS_MAIN = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

/** Constant-time string comparison that does not leak length (compares fixed-size digests). */
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  return crypto.timingSafeEqual(crypto.createHash("sha256").update(a).digest(), crypto.createHash("sha256").update(b).digest());
}

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/* ───────────────────────── 07: host / origin / PNA policy ───────────────────────── */

const LOOPBACK_NAMES = ["localhost", "127.0.0.1", "[::1]"];

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Splits a Host header into lowercase hostname (IPv6 kept bracketed) and port. Rejects malformed values. */
export function splitHostHeader(value) {
  const h = String(value || "").trim().toLowerCase();
  if (!h || /[\s/@\\?#]/.test(h)) return null;
  const m = h.match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return null;
  return { hostname: m[1], port: m[2] ? Number(m[2]) : null };
}

/**
 * Builds the request policy. allowedHosts are hostnames (no port); the port must match the listening port.
 * Extra hosts/origins come from WINKIT_ALLOWED_HOSTS / WINKIT_ALLOWED_ORIGINS (comma-separated).
 */
export function createSecurityPolicy({ port, appOrigin, bindHost, extraHosts = [], extraOrigins = [] }) {
  const hosts = new Set(LOOPBACK_NAMES);
  if (bindHost && !["0.0.0.0", "::"].includes(bindHost)) hosts.add(bindHost.toLowerCase());
  for (const h of extraHosts) {
    const parsed = splitHostHeader(h);
    if (parsed) hosts.add(parsed.hostname);
  }
  const origins = new Set();
  for (const name of ["localhost", "127.0.0.1"]) origins.add("http://" + name + ":3000");
  const app = appOrigin ? originOf(appOrigin) : null;
  if (app) origins.add(app);
  for (const o of extraOrigins) {
    const n = originOf(o);
    if (n) origins.add(n);
  }
  // The daemon serves the VNC viewer itself, so the viewer's origin must be allowed for the
  // WebSocket upgrade. Host-gated: only origins belonging to allowlisted hostnames are added.
  for (const name of hosts) {
    origins.add("http://" + name + ":" + port);
    origins.add("https://" + name + ":" + port);
    origins.add("https://" + name); // TLS terminated by a reverse proxy
    if (port === 80) origins.add("http://" + name);
  }
  return {
    port,
    hosts,
    origins,
    checkHost(value, headers = {}) {
      const parsed = splitHostHeader(value);
      if (!parsed) return false;
      if (!hosts.has(parsed.hostname)) return false;
      const first = (x) => String(x || "").split(",")[0].trim().toLowerCase();
      const forwardedPort = Number(first(headers["x-forwarded-port"])) || null;
      const secure = first(headers["x-forwarded-proto"]) === "https";
      // Behind a reverse proxy the Host header is the public origin (often portless), so the
      // effective port is compared with the forwarded port instead of the private listen port.
      const effectivePort = parsed.port ?? (secure ? 443 : 80);
      if (forwardedPort && effectivePort === forwardedPort) return true;
      if (!parsed.port && secure && effectivePort === 443) return true;
      return parsed.port === port;
    },
    isAllowedOrigin(origin) {
      return typeof origin === "string" && origins.has(origin);
    },
  };
}

/**
 * Validates an incoming request (HTTP or WS upgrade).
 * - Host must be an allowed loopback name on the daemon port (blocks DNS rebinding).
 * - A present Origin must be allowlisted; the literal "null" origin is rejected except
 *   for preview WS relays (sandboxed Live Preview iframes have an opaque origin);
 *   those still require a valid preview ticket.
 * - Cross-site browser requests without an allowed Origin are rejected, except top-level
 *   navigations (the pairing link) and no-cors subresources (noVNC static assets).
 */
export function validateRequest(policy, req, { websocket = false, allowOpaqueOrigin = false } = {}) {
  const headers = req.headers || {};
  if (!policy.checkHost(headers.host, headers)) return { ok: false, status: 421, reason: "misdirected host" };
  const origin = headers.origin;
  if (origin !== undefined) {
    if (origin === "null" && allowOpaqueOrigin) return { ok: true, origin };
    if (!policy.isAllowedOrigin(origin)) return { ok: false, status: 403, reason: "origin not allowed" };
    return { ok: true, origin };
  }
  const site = String(headers["sec-fetch-site"] || "").toLowerCase();
  if (site === "cross-site" || site === "same-site") {
    const mode = String(headers["sec-fetch-mode"] || "").toLowerCase();
    const dest = String(headers["sec-fetch-dest"] || "").toLowerCase();
    const topLevelNavigation = !websocket && mode === "navigate" && dest === "document";
    const subresource = !websocket && mode === "no-cors";
    // The noVNC viewer loads in an <iframe> from the app origin (localhost:3000 -> 127.0.0.1:7777):
    // browsers send no Origin, Sec-Fetch-Dest: iframe and a Referer. Allow it only when the Referer
    // is absent or comes from an allowlisted origin.
    let refererOrigin = null;
    if (headers.referer) {
      try { refererOrigin = new URL(String(headers.referer)).origin; } catch { refererOrigin = "invalid"; }
    }
    const iframeNavigation = !websocket && mode === "navigate" && dest === "iframe" && (!refererOrigin || policy.isAllowedOrigin(refererOrigin));
    if (!topLevelNavigation && !subresource && !iframeNavigation) return { ok: false, status: 403, reason: "cross-site request without origin" };
  }
  return { ok: true, origin: null };
}

/** CORS + PNA response headers. Only allowlisted origins are echoed; PNA is granted only to them. */
export function corsHeaders(policy, req) {
  const origin = req.headers.origin;
  const h = { vary: "Origin" };
  if (origin && policy.isAllowedOrigin(origin)) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-credentials"] = "true";
    h["access-control-allow-headers"] = "authorization, content-type, x-api-key, x-winkit-workspace, anthropic-version, anthropic-beta";
    h["access-control-allow-methods"] = "GET, POST, PATCH, DELETE, OPTIONS";
    h["access-control-max-age"] = "600";
    if (String(req.headers["access-control-request-private-network"] || "").toLowerCase() === "true") {
      h["access-control-allow-private-network"] = "true";
    }
  }
  return h;
}

/**
 * Security headers for every daemon response (applied in the central router
 * before validateRequest, so health/errors/OPTIONS carry them too).
 * HSTS only when the request arrived over https (proxy sets
 * x-forwarded-proto; a direct TLS socket also counts): the plain-http
 * local/paired daemon must never pin HSTS, and browsers ignore HSTS sent
 * over http, so a spoofed forwarded-proto cannot pin a victim. No
 * x-frame-options/CSP here on purpose: the ticket viewer is iframed
 * cross-origin and preview proxies user content — either global header
 * would break them. Static-site HSTS/CSP belongs to the file-managed
 * proxy confs (ops/proxy/, manual install; see CEO-BOARD queue).
 */
export function securityHeaders(req) {
  const h = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-permitted-cross-domain-policies": "none",
  };
  const proto = String((req.headers || {})["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto === "https" || (req.socket && req.socket.encrypted)) {
    h["strict-transport-security"] = "max-age=31536000";
  }
  return h;
}

/* ───────────────────────── 07: rate limiting, pairing, sessions ───────────────────────── */

/** Fixed-window rate limiter keyed by client address. */
export class RateLimiter {
  constructor({ limit, windowMs, now = Date.now }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.buckets = new Map();
  }
  hit(key) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b || t - b.start >= this.windowMs) {
      b = { start: t, count: 0 };
      this.buckets.set(key, b);
    }
    b.count++;
    if (this.buckets.size > 10_000) this.sweep();
    const ok = b.count <= this.limit;
    return { ok, retryAfterMs: ok ? 0 : Math.max(0, b.start + this.windowMs - t) };
  }
  sweep() {
    const t = this.now();
    for (const [k, b] of this.buckets) if (t - b.start >= this.windowMs) this.buckets.delete(k);
  }
}

/**
 * Client address for daemon rate limiters. Behind the production Nginx
 * proxy every TCP peer is the proxy (172.17.0.1), so keying limiters on
 * req.socket.remoteAddress made the waitlist 5/hour + 20/day for ALL
 * users combined. Mirrors src/lib/server/http.ts clientIp: forwarded
 * headers are consulted only when the peer is a configured trusted proxy
 * (WINKIT_TRUSTED_PROXIES, comma-separated; singular alias accepted), and
 * the XFF chain is walked from the nearest hop so a client cannot rotate
 * the spoofable left-most entry for a fresh bucket. X-Real-IP is only
 * consulted with no XFF chain. Runner mode defaults the docker-bridge
 * proxy peer so the live VPS is fixed without an env change; setting the
 * variable explicitly (even empty) overrides the default.
 */
export function clientAddressForRateLimit(req, env = process.env) {
  const norm = (v) => String(v || "").trim().toLowerCase().replace(/^::ffff:/, "");
  const peer = norm(req?.socket?.remoteAddress);
  if (!peer) return "unknown";
  const e = env && typeof env === "object" ? env : {};
  let configured = e.WINKIT_TRUSTED_PROXIES ?? e.WINKIT_TRUSTED_PROXY;
  if (configured === undefined
      && (e.WINKIT_RUNNER === "1" || String(e.WINKIT_COMPUTE_MODE || "").toLowerCase() === "runner")) {
    configured = "172.17.0.1";
  }
  const trustedList = new Set(String(configured || "").split(",").map(norm).filter(Boolean));
  const trusted = (ip) => trustedList.has("all") || trustedList.has(ip);
  if (!trusted(peer)) return peer;
  const headers = req?.headers || {};
  const xff = String(headers["x-forwarded-for"] || "").split(",").map(norm).filter(Boolean);
  const chain = xff.length ? xff
    : String(headers["x-real-ip"] || "").split(",").map(norm).filter(Boolean);
  if (!chain.length) return peer;
  for (let i = chain.length - 1; i >= 0; i--) if (!trusted(chain[i])) return chain[i];
  return chain[0];
}


/**
 * One-time pairing codes: 2 minute TTL, single use, revoked after 5 failed attempts.
 * Only a digest of the active code is kept.
 */
export class PairingCodes {
  constructor({ ttlMs = PAIR_TTL_MS, maxFailures = PAIR_MAX_FAILURES, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.maxFailures = maxFailures;
    this.now = now;
    this.current = null;
    this.failures = 0;
  }
  issue() {
    const code = randomToken(24);
    this.current = { digest: sha256(code), expiresAt: this.now() + this.ttlMs };
    this.failures = 0;
    return { code, expiresAt: this.current.expiresAt };
  }
  get active() {
    return !!this.current && this.now() < this.current.expiresAt;
  }
  /** Returns { ok, reason }. A successful redeem consumes the code. */
  redeem(code) {
    if (!this.current) return { ok: false, reason: "no active pairing code" };
    if (this.now() >= this.current.expiresAt) {
      this.current = null;
      return { ok: false, reason: "pairing code expired" };
    }
    // Empty/truncated input is malformed, not a guess: never count it toward revocation.
    const value = typeof code === "string" ? code.trim() : "";
    if (value.length < 16) return { ok: false, reason: "invalid pairing code" };
    if (safeEqual(sha256(value), this.current.digest)) {
      this.current = null;
      this.failures = 0;
      return { ok: true };
    }
    this.failures++;
    if (this.failures >= this.maxFailures) {
      this.current = null;
      return { ok: false, reason: "pairing code revoked after too many failures", revoked: true };
    }
    return { ok: false, reason: "invalid pairing code" };
  }
}

/** Scoped session tokens. Only digests are stored, optionally persisted so pairings survive restarts. */
export class SessionStore {
  constructor({ ttlMs = SESSION_TTL_MS, now = Date.now, file = null } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.file = file;
    this.sessions = new Map();
    if (file) this.load();
  }
  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      for (const [digest, s] of Object.entries(data)) {
        if (s && typeof s.expiresAt === "number" && s.expiresAt > this.now()) this.sessions.set(digest, s);
      }
    } catch (e) { logCatch("b1:load", e); }
  }
  save() {
    if (!this.file) return;
    try {
      atomicWrite(this.file, JSON.stringify(Object.fromEntries(this.sessions)));
    } catch (e) { logCatch("b1:save", e); }
  }
  create({ scope = "workspace", label = "", namespace = null } = {}) {
    const token = randomToken(32);
    const now = this.now();
    this.sessions.set(sha256(token), { scope, label, namespace, createdAt: now, expiresAt: now + this.ttlMs });
    this.save();
    return { token, expiresAt: now + this.ttlMs, scope };
  }
  verify(token) {
    if (typeof token !== "string" || token.length < 16 || token.length > 256) return null;
    const digest = sha256(token);
    const s = this.sessions.get(digest);
    if (!s) return null;
    if (s.expiresAt <= this.now()) {
      this.sessions.delete(digest);
      this.save();
      return null;
    }
    return { ...s, digest };
  }
  revoke(token) {
    const ok = this.sessions.delete(sha256(String(token || "")));
    if (ok) this.save();
    return ok;
  }
}

export function parseCookies(header) {  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    const raw = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(raw);
    } catch {
      // Malformed percent-encoding must not crash auth: keep the raw value.
      out[k] = raw;
    }
  }
  return out;
}

export const SESSION_COOKIE = "winkit_session";

/**
 * Session namespaces scope a token to one workspace (or a "prefix*" family of workspaces).
 * Operator tokens are unbound (null) and may address every workspace.
 */
export function namespaceAllows(namespace, id) {
  if (!namespace) return true;
  if (typeof id !== "string" || !id) return false;
  const ns = String(namespace);
  if (ns.endsWith("*")) return id.startsWith(ns.slice(0, -1));
  return id === ns;
}

/**
 * Host-global authority: the operator token or an unbound local session
 * (the single-user host owner). A namespace-bound session is a tenant of
 * one workspace family and must never mint pairing codes, overwrite the
 * operator's provider vault, pause every queue, or start host runtimes —
 * scope alone cannot express this (every session is scope "workspace").
 */
export function isHostOperator(auth) {
  return !!auth && !auth.namespace;
}

/**
 * Session cookie attributes. Local HTTP gets SameSite=Strict. HTTPS deployments where the app
 * origin is cross-site with the daemon need SameSite=None; Secure; Partitioned (CHIPS).
 */
export function sessionCookie(token, { secure, crossSite, maxAgeSec = SESSION_TTL_MS / 1000 }) {
  const attrs = [SESSION_COOKIE + "=" + encodeURIComponent(token), "Path=/", "HttpOnly", "Max-Age=" + Math.floor(maxAgeSec)];
  if (secure && crossSite) attrs.push("Secure", "SameSite=None", "Partitioned");
  else if (secure) attrs.push("Secure", "SameSite=Strict");
  else attrs.push("SameSite=Strict");
  return attrs.join("; ");
}

/* ───────────────────────── 07: single-use VNC tickets ───────────────────────── */

export class TicketStore {
  constructor({ ttlMs = TICKET_TTL_MS, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.tickets = new Map();
  }
  issue(workspaceId, sessionDigest = "") {
    this.sweep();
    const ticket = randomToken(24);
    this.tickets.set(sha256(ticket), { workspaceId, sessionDigest, expiresAt: this.now() + this.ttlMs });
    return { ticket, expiresAt: this.now() + this.ttlMs };
  }
  lookup(ticket, workspaceId) {
    if (typeof ticket !== "string" || !ticket) return null;
    const key = sha256(ticket);
    const t = this.tickets.get(key);
    if (!t || t.workspaceId !== workspaceId || t.expiresAt <= this.now()) return null;
    return { key, ...t };
  }
  /** Valid for loading the viewer page and static assets, does not consume. */
  peek(ticket, workspaceId) {
    return !!this.lookup(ticket, workspaceId);
  }
  /** Single use: the WebSocket upgrade consumes the ticket. */
  consume(ticket, workspaceId) {
    const t = this.lookup(ticket, workspaceId);
    if (!t) return false;
    this.tickets.delete(t.key);
    return true;
  }
  sweep() {
    const t = this.now();
    for (const [k, v] of this.tickets) if (v.expiresAt <= t) this.tickets.delete(k);
  }
}

/* ───────────────────────── 07: workspaces ───────────────────────── */

export const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const isValidWorkspaceId = (id) => typeof id === "string" && WORKSPACE_ID_RE.test(id);

export function containerName(id) {
  if (!isValidWorkspaceId(id)) throw new HttpError(400, "invalid workspace id");
  return "winkit-vm-" + id;
}

function ensurePrivateDir(dir) {
  let st = null;
  try {
    st = fs.lstatSync(dir);
  } catch (e) { logCatch("b2:ensurePrivateDir", e); }
  if (st && st.isSymbolicLink()) throw new HttpError(409, "refusing symlinked directory " + dir);
  if (st && !st.isDirectory()) throw new HttpError(409, "not a directory: " + dir);
  if (!st) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const after = fs.lstatSync(dir);
  if (after.isSymbolicLink()) throw new HttpError(409, "refusing symlinked directory " + dir);
  try {
    fs.chmodSync(dir, 0o700);
  } catch (e) { logCatch("b2:ensurePrivateDir", e); }
  return dir;
}

/**
 * Resolves a workspace to its host directories. The default workspace keeps using the legacy
 * ~/.winkit/workspace directory when it already exists so earlier files are preserved.
 */
export function resolveWorkspace(id, { home = HOME } = {}) {
  if (!isValidWorkspaceId(id)) throw new HttpError(400, "invalid workspace id");
  const root = path.join(home, "workspaces");
  const legacy = path.join(home, "workspace");
  let work = path.join(root, id);
  if (id === DEFAULT_WORKSPACE && !fs.existsSync(work) && fs.existsSync(legacy)) work = legacy;
  ensurePrivateDir(root);
  ensurePrivateDir(work);
  const uploads = path.join(work, "uploads");
  ensurePrivateDir(uploads);
  const runDir = path.join(home, "run", id);
  ensurePrivateDir(path.join(home, "run"));
  ensurePrivateDir(runDir);
  const homeDir = path.join(root, id + ".home");
  ensurePrivateDir(homeDir);
  return { id, name: containerName(id), work, uploads, runDir, homeDir, socket: path.join(runDir, "secret-proxy.sock"), vncPass: path.join(runDir, "vnc.pass") };
}

/* ───────────────────────── 07: container hardening ───────────────────────── */

/** Docker-default-style deny list plus the syscalls called out in note 07. */
export function seccompProfile() {
  const blocked = [
    "acct", "add_key", "bpf", "clock_adjtime", "clock_settime", "create_module", "delete_module", "finit_module",
    "get_kernel_syms", "get_mempolicy", "init_module", "io_cancel", "io_destroy", "io_getevents", "io_setup", "io_submit",
    "ioperm", "iopl", "kcmp", "kexec_file_load", "kexec_load", "keyctl", "lookup_dcookie", "mbind", "mount", "move_pages",
    "name_to_handle_at", "nfsservctl", "open_by_handle_at", "perf_event_open", "pivot_root", "process_vm_readv",
    "process_vm_writev", "ptrace", "query_module", "quotactl", "reboot", "request_key", "set_mempolicy", "setns",
    "settimeofday", "stime", "swapon", "swapoff", "sysfs", "_sysctl", "umount", "umount2", "unshare", "userfaultfd",
    "ustat", "vm86", "vm86old",
  ];
  return {
    defaultAction: "SCMP_ACT_ALLOW",
    architectures: ["SCMP_ARCH_X86_64", "SCMP_ARCH_X86", "SCMP_ARCH_AARCH64", "SCMP_ARCH_ARM"],
    syscalls: [
      { names: blocked, action: "SCMP_ACT_ERRNO", errnoRet: 1 },
      // clone is allowed, but clone(CLONE_NEWUSER|...) namespace creation is not.
      { names: ["clone"], action: "SCMP_ACT_ERRNO", errnoRet: 1, args: [{ index: 0, value: 0x10000000, valueTwo: 0x10000000, op: "SCMP_CMP_MASKED_EQ" }] },
    ],
  };
}

export const PIDS_LIMIT = 512;
export const OOM_SCORE_ADJ = 500;

export function hardeningArgs({ seccompFile, tmpSizeMb = 1024 }) {
  return [
    "--user", "1000:1000",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--security-opt", "seccomp=" + seccompFile,
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,exec,size=" + tmpSizeMb + "m,mode=1777",
    "--tmpfs", "/var/tmp:rw,nosuid,nodev,noexec,size=256m,mode=1777",
    "--tmpfs", "/run:rw,nosuid,nodev,exec,size=64m,mode=755",
    // Per-user runtime dir (dbus/XDG) lives under the tmpfs /run; give the unprivileged VM user ownership.
    "--tmpfs", "/run/user/1000:rw,nosuid,nodev,noexec,size=16m,uid=1000,gid=1000,mode=700",
    "--pids-limit=" + PIDS_LIMIT,
    "--ulimit", "nofile=4096:8192",
    "--oom-score-adj=" + OOM_SCORE_ADJ,
  ];
}

/* ───────────────────────── 07: VNC password file (DES, bit-reversed key) ───────────────────────── */
// Minimal DES: OpenSSL 3 removed DES from the default provider, and vncpasswd may not exist on the host.

const DES_IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
const DES_FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
const DES_E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
const DES_P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
const DES_PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,28,20,12,4];
const DES_PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
const DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
const DES_S = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
];

const desBits = (buf) => { const out = []; for (const b of buf) for (let i = 7; i >= 0; i--) out.push((b >> i) & 1); return out; };
const desBytes = (bs) => { const out = Buffer.alloc(bs.length / 8); for (let i = 0; i < bs.length; i++) out[i >> 3] |= bs[i] << (7 - (i & 7)); return out; };
const desPerm = (src, table) => table.map((i) => src[i - 1]);

export function desEncryptBlock(key, block) {
  const k0 = desPerm(desBits(key), DES_PC1);
  let c = k0.slice(0, 28), d = k0.slice(28);
  const ks = DES_SHIFTS.map((s) => {
    c = c.slice(s).concat(c.slice(0, s));
    d = d.slice(s).concat(d.slice(0, s));
    return desPerm(c.concat(d), DES_PC2);
  });
  const b = desPerm(desBits(block), DES_IP);
  let l = b.slice(0, 32), r = b.slice(32);
  for (const k of ks) {
    const x = desPerm(r, DES_E).map((bit, i) => bit ^ k[i]);
    const so = [];
    for (let i = 0; i < 8; i++) {
      const q = x.slice(i * 6, i * 6 + 6);
      const v = DES_S[i][((q[0] << 1) | q[5]) * 16 + ((q[1] << 3) | (q[2] << 2) | (q[3] << 1) | q[4])];
      for (let j = 3; j >= 0; j--) so.push((v >> j) & 1);
    }
    const f = desPerm(so, DES_P);
    const nl = r;
    r = l.map((bit, i) => bit ^ f[i]);
    l = nl;
  }
  return desBytes(desPerm(r.concat(l), DES_FP));
}

const reverseBits = (b) => { let r = 0; for (let i = 0; i < 8; i++) if (b & (1 << i)) r |= 1 << (7 - i); return r; };

/** TigerVNC/RealVNC password file: DES-ECB of the 8-byte password under the fixed, bit-reversed key. */
export function vncPasswordFile(password) {
  const fixed = Buffer.from([23, 82, 107, 6, 35, 78, 88, 7]);
  const key = Buffer.from(fixed.map(reverseBits));
  const pw = Buffer.alloc(8);
  Buffer.from(String(password), "latin1").copy(pw, 0, 0, 8);
  return desEncryptBlock(key, pw);
}

/**
 * Host-side VNC password, persisted in the workspace run dir. On daemon restart the same password
 * is loaded again, so the viewer never desyncs from the Xtigervnc instance already running in the
 * container (which read /run/winkit/vnc.pass only at container creation).
 */
export function loadOrCreateVncPassword(runDir) {
  const file = path.join(runDir, "vnc.password");
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) throw new Error("refusing symlinked vnc.password");
    const saved = fs.readFileSync(file, "utf8").trim();
    if (/^[A-Za-z0-9_-]{8}$/.test(saved)) return saved;
  } catch (e) { logCatch("b2:loadOrCreateVncPassword", e); }
  const password = crypto.randomBytes(6).toString("base64url").slice(0, 8);
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
  try { fs.rmSync(file, { force: true }); } catch (e) { logCatch("b2:loadOrCreateVncPassword", e); }
  fs.writeFileSync(file, password + "\n", { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (e) { logCatch("b2:loadOrCreateVncPassword", e); }
  return password;
}

/* ───────────────────────── 01: compute clamping ───────────────────────── */

const GIB = 1024 ** 3;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const roundHalf = (v) => Math.round(v * 2) / 2;

export function hostCpuReserve(cores) {
  if (cores <= 4) return 1;
  if (cores < 16) return 2;
  return Math.max(2, Math.floor(cores * 0.15));
}

/**
 * capabilities: { hostCores, hostMemGb, engineNcpu, engineMemGb, vmBacked, swapLimit, platform, sidecarReserveGb }
 * request: ComputeSettings subset.
 */
export function computeCeilings(caps, req = {}) {
  const capNum = (v, fallback, min) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.max(min, n) : fallback;
  };
  const hostCores = capNum(caps.hostCores, 1, 1);
  const engineNcpu = capNum(caps.engineNcpu, hostCores, 1);
  const hostMemGb = capNum(caps.hostMemGb, 1, 1);
  const engineMemGb = capNum(caps.engineMemGb, hostMemGb, 0.5);
  const sidecar = Math.max(0, Number(req.sidecarMemReserveGb) || 0);
  const cpuReserve = hostCpuReserve(hostCores);
  const ramReserve = Math.max(4, Math.ceil(hostMemGb * 0.25));
  const engineOverhead = caps.vmBacked ? 1 : 0.5;
  const safeCpus = Math.max(1, Math.min(hostCores - cpuReserve, engineNcpu));
  const safeMem = Math.max(2, Math.floor(Math.min(hostMemGb - ramReserve - sidecar, engineMemGb - engineOverhead) * 2) / 2);
  const maxCpus = Math.max(1, Math.min(hostCores, engineNcpu));
  const maxMem = Math.max(2, Math.floor(Math.min(hostMemGb - sidecar, engineMemGb) * 2) / 2);
  return { cpuReserve, ramReserve, engineOverhead, safeCpus, safeMemGb: safeMem, maxCpus, maxMemGb: maxMem };
}

export function shmForMem(memGb, requestedMb) {
  const half = Math.floor(memGb * 1024 * 0.5);
  const auto = clamp(Math.floor(memGb * 1024 * 0.25), Math.min(512, half), 2048);
  if (requestedMb === undefined || requestedMb === null || requestedMb === "" || !Number.isFinite(Number(requestedMb))) return auto;
  return clamp(Math.floor(Number(requestedMb)), Math.min(64, half), Math.min(4096, half));
}

/** Dual-ceiling clamp of user compute settings. Returns applied values plus human-readable clamp notes. */
export function clampCompute(req = {}, caps) {
  const notes = [];
  const c = computeCeilings(caps, req);
  const unsafe = req.allowUnsafeLimits === true;
  const cpuCeil = unsafe ? c.maxCpus : c.safeCpus;
  const memCeil = unsafe ? c.maxMemGb : c.safeMemGb;

  let cpus = Number(req.cpus);
  if (!Number.isFinite(cpus) || cpus <= 0) cpus = Math.min(4, cpuCeil);
  cpus = roundHalf(cpus);
  const cpusClamped = clamp(cpus, Math.min(1, cpuCeil), cpuCeil);
  if (cpusClamped !== cpus) notes.push("cpus " + cpus + " -> " + cpusClamped + " (ceiling " + cpuCeil + ")");

  let mem = Number(req.memGb);
  if (!Number.isFinite(mem) || mem <= 0) mem = Math.min(4, memCeil);
  mem = Math.round(mem * 2) / 2;
  const memClamped = clamp(mem, Math.min(2, memCeil), memCeil);
  if (memClamped !== mem) notes.push("memory " + mem + " GiB -> " + memClamped + " GiB (ceiling " + memCeil + " GiB)");

  let swap = Number(req.swapGb);
  if (!Number.isFinite(swap) || swap < 0) swap = 0;
  swap = Math.min(swap, memClamped);
  if (swap > 0 && caps.swapLimit === false) {
    notes.push("swap disabled: Docker reports no swap limit support");
    swap = 0;
  }

  const shmMb = shmForMem(memClamped, req.shmMb);
  if (req.shmMb !== undefined && req.shmMb !== null && Number(req.shmMb) !== shmMb) notes.push("shm " + req.shmMb + " MiB -> " + shmMb + " MiB");

  return {
    cpus: cpusClamped,
    memGb: memClamped,
    swapGb: swap,
    shmMb,
    memoryReservationMb: Math.floor(memClamped * 0.85 * 1024),
    memorySwapMb: Math.round((memClamped + swap) * 1024),
    ceilings: c,
    notes,
  };
}

/** Fields that cannot change on an existing container. */
export function immutableSpec({ image, shmMb, gpuBackend, gpuArgs = [], oomScoreAdj = OOM_SCORE_ADJ, pidsLimit = PIDS_LIMIT, hardening = "" }) {
  return { image, shmMb, gpuBackend, gpuArgs: [...gpuArgs].sort(), oomScoreAdj, pidsLimit, hardening };
}

export function immutableHash(spec) {
  const keys = Object.keys(spec).sort();
  return sha256(JSON.stringify(keys.map((k) => [k, spec[k]])));
}

/**
 * Decides how to reconcile an existing container with the desired spec.
 * existing: { exists, running, paused, immutableHash, image, cpus, memMb, swapMb }
 */
export function lifecyclePlan(existing, desired) {
  if (!existing || !existing.exists) return { action: "create", reasons: [] };
  const reasons = [];
  if (existing.immutableHash !== desired.immutableHash) {
    reasons.push(existing.immutableHash ? "immutable compute spec changed" : "container predates compute labels");
    if (existing.image && desired.image && existing.image !== desired.image) reasons.push("image changed");
    return { action: "recreate", reasons };
  }
  const hot = [];
  if (existing.cpus !== undefined && Math.abs(existing.cpus - desired.cpus) > 1e-6) hot.push("cpus");
  if (existing.memMb !== undefined && existing.memMb !== desired.memMb) hot.push("memory");
  if (existing.swapMb !== undefined && desired.swapMb !== undefined && existing.swapMb !== desired.swapMb) hot.push("swap");
  if (!existing.running) return { action: hot.length ? "update-and-start" : "start", reasons: hot };
  return { action: hot.length ? "hot-update" : "none", reasons: hot };
}

/** Per-key async mutex. Throws 409 when the key is already locked. */
export class KeyedMutex {
  constructor() {
    this.held = new Set();
  }
  async run(key, fn) {
    if (this.held.has(key)) throw new HttpError(409, "another lifecycle operation is in progress for " + key);
    this.held.add(key);
    try {
      return await fn();
    } finally {
      this.held.delete(key);
    }
  }
}

/* ───────────────────────── 01: GPU tiers ───────────────────────── */

export function detectWsl(platform = process.platform, procVersion = "") {
  return platform === "linux" && /microsoft|wsl/i.test(procVersion);
}

/**
 * Chooses GPU flags for the container.
 * hw: { platform, wsl, nvidia, dri: string|null, kfd: boolean, renderGids: number[], dxg: boolean, wslLib: boolean, sidecarUrl }
 * req: { gpuMode, gpuDeviceIds, gpuStrict, hostSidecarUrl }
 * Returns { backend, args, env, fallbackReason }.
 */
export function planGpu(hw, req = {}) {
  const mode = req.gpuMode || "auto";
  if (mode === "off" || mode === "cpu") return { backend: "cpu", args: [], env: {} };
  const nvidiaCaps = ["-e", "NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics,video"];
  const devices = Array.isArray(req.gpuDeviceIds) ? req.gpuDeviceIds.filter((d) => /^[\w:.-]+$/.test(String(d))) : [];
  const wantNvidia = mode === "auto" || mode === "nvidia";
  const wantDri = mode === "auto" || mode === "dri" || mode === "amd" || mode === "intel";
  const wantSidecar = mode === "auto" || mode === "sidecar";

  if (hw.platform === "darwin") {
    const url = req.hostSidecarUrl || hw.sidecarUrl;
    if (wantSidecar && url) return { backend: "metal-sidecar", args: [], env: { WINKIT_GPU_SIDECAR_URL: url } };
    if (mode !== "auto" && req.gpuStrict) return { backend: "error", args: [], env: {}, fallbackReason: "requested GPU " + mode + " is not available" };
    return { backend: "cpu", args: [], env: { LIBGL_ALWAYS_SOFTWARE: "1" }, fallbackReason: mode === "auto" ? undefined : "no Metal sidecar reachable" };
  }
  if (hw.wsl) {
    if (wantNvidia && hw.nvidia) return { backend: "wsl-nvidia", args: ["--gpus", "all", ...nvidiaCaps], env: {} };
    if (wantDri && hw.dxg) {
      const args = ["--device", "/dev/dxg"];
      const env = {};
      if (hw.wslLib) {
        args.push("-v", "/usr/lib/wsl/lib:/usr/lib/wsl/lib:ro");
        env.LD_LIBRARY_PATH = "/usr/lib/wsl/lib";
      }
      return { backend: "wsl-d3d12", args, env };
    }
  } else if (hw.platform === "linux") {
    if (wantNvidia && hw.nvidia) {
      const gpus = devices.length ? "device=" + devices.join(",") : "all";
      return { backend: "nvidia", args: ["--gpus", gpus, ...nvidiaCaps], env: {} };
    }
    if (wantDri && hw.dri) {
      const args = ["--device", "/dev/dri"];
      if (hw.kfd) args.push("--device", "/dev/kfd");
      for (const g of hw.renderGids || []) args.push("--group-add", String(g));
      return { backend: "dri", args, env: {} };
    }
  }
  if (mode !== "auto" && req.gpuStrict) return { backend: "error", args: [], env: {}, fallbackReason: "requested GPU " + mode + " is not available" };
  return { backend: "cpu", args: [], env: { LIBGL_ALWAYS_SOFTWARE: "1" }, fallbackReason: mode === "auto" ? undefined : "requested GPU " + mode + " is not available; using software rendering" };
}

/**
 * Recomputes a failed GPU plan as CPU. The returned fallback record is persisted with the applied
 * compute so the UI can treat the recorded fallback as clean instead of asking for a recreate.
 */
export function fallbackToCpu(gpu, reason = "GPU initialization failed; falling back to software rendering") {
  return {
    gpu: { backend: "cpu", args: [], env: { LIBGL_ALWAYS_SOFTWARE: "1" } },
    gpuFallback: { requested: (gpu && gpu.backend) || "unknown", backend: "cpu", reason },
  };
}

/* ───────────────────────── 01: thermal hysteresis ───────────────────────── */

/** 3 consecutive throttled samples -> step down 25%; 6 consecutive cool samples -> step back up. */
export class ThermalGovernor {
  constructor({ minCpus = 1 } = {}) {
    this.minCpus = minCpus;
    this.hot = 0;
    this.cool = 0;
    this.factor = 1;
  }
  sample(throttled, baseCpus) {
    if (throttled === null || throttled === undefined) return null;
    if (throttled) {
      this.hot++;
      this.cool = 0;
    } else {
      this.cool++;
      this.hot = 0;
    }
    const prev = this.factor;
    if (this.hot >= 3 && this.factor > 0.25) {
      this.factor = Math.max(0.25, this.factor * 0.75);
      this.hot = 0;
    } else if (this.cool >= 6 && this.factor < 1) {
      this.factor = Math.min(1, this.factor / 0.75);
      this.cool = 0;
    }
    if (prev === this.factor) return null;
    return { factor: this.factor, cpus: Math.max(this.minCpus, roundHalf(baseCpus * this.factor)), direction: this.factor < prev ? "down" : "up" };
  }
}

/* ───────────────────────── 07: idle sweeper policy ───────────────────────── */

/** running & idle >= pauseMs -> pause; paused & idle >= stopMs -> stop. Never touches a workspace with an active run. */
export function idleAction({ state, idleMs, runActive, autonomousActive }, { pauseMs = IDLE_PAUSE_MS, stopMs = IDLE_STOP_MS } = {}) {
  if (runActive || autonomousActive) return null; // 24/7 supervisor keeps the VM awake between cycles
  if (state === "running" && idleMs >= pauseMs) return "pause";
  if (state === "paused" && idleMs >= stopMs) return "stop";
  return null;
}

/* ───────────────────────── 08: shadow git checkpoints ───────────────────────── */

const STATIC_EXCLUDES = [
  ".git/", "node_modules/", ".next/", "dist/", "build/", "out/", "coverage/", ".cache/", ".turbo/",
  "*.log", ".DS_Store", "__pycache__/", ".venv/", "venv/", ".pytest_cache/",
  // Secrets and daemon runtime state are never checkpointed: a rollback must not delete or rewrite them.
  ".env", ".env.*", "*.pem", ".winkit/",
];
const LARGE_FILE_BYTES = 10 * 1024 * 1024;
const DIFF_MAX_LINES_PER_FILE = 400;
const DIFF_MAX_TOTAL_BYTES = 512 * 1024;
const SHA_RE = /^[0-9a-f]{7,64}$/;
const ZERO_SHA = "0".repeat(40);
/** Bounds for honestly reporting workspace-.gitignore files a snapshot excludes. */
const GITIGNORED_SCAN_MAX = 5000;
const GITIGNORED_REPORT_MAX = 200;

const CHECKPOINT_REF = "refs/winkit/checkpoints";

function runGit(args, { cwd, env, input, timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile("git", args, { cwd, env, timeout, maxBuffer: 1 << 28, encoding: "buffer" }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err && typeof err.code === "number" ? err.code : err ? 1 : 0, out: Buffer.from(stdout || ""), text: String(stdout || "").trim(), err: String(stderr || "").trim() });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** Serializes async operations (promise chain mutex). */
class SerialQueue {
  constructor() {
    this.tail = Promise.resolve();
  }
  run(fn) {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch((e) => { logCatch("b2:run", e); });
    return next;
  }
}

export class ShadowCheckpointEngine {
  /**
   * workTree: absolute host path bind-mounted at /workspace.
   * storeDir: directory holding <workspaceId>.git bare repos.
   */
  constructor({ workTree, storeDir = CHECKPOINTS, largeFileBytes = LARGE_FILE_BYTES }) {
    this.workTree = path.resolve(workTree);
    this.workspaceId = sha256(this.workTree).slice(0, 16);
    this.gitDir = path.join(storeDir, this.workspaceId + ".git");
    this.indexFile = path.join(this.gitDir, "winkit-index");
    this.largeExcludes = path.join(this.gitDir, "winkit-large-excludes");
    this.largeFileBytes = largeFileBytes;
    this.queue = new SerialQueue();
    this.ready = null;
    this.lastLargeScan = new Set();
  }

  env() {
    return {
      PATH: process.env.PATH,
      HOME: this.gitDir,
      LANG: "C",
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.workTree,
      GIT_INDEX_FILE: this.indexFile,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "winkit",
      GIT_AUTHOR_EMAIL: "winkit@localhost",
      GIT_COMMITTER_NAME: "winkit",
      GIT_COMMITTER_EMAIL: "winkit@localhost",
    };
  }

  async git(args, opts = {}) {
    const full = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "core.excludesFile=" + this.largeExcludes, ...args];
    const r = await runGit(full, { cwd: this.workTree, env: this.env(), ...opts });
    if (!r.ok && !opts.allowFail) throw new Error("git " + args[0] + " failed: " + (r.err || r.text));
    return r;
  }

  init() {
    if (!this.ready) {
      this.ready = (async () => {
        fs.mkdirSync(this.gitDir, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(path.join(this.gitDir, "HEAD"))) {
          const r = await runGit(["init", "--bare", "--quiet", this.gitDir], { env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
          if (!r.ok) throw new Error("cannot init shadow repo: " + r.err);
        }
        for (const [k, v] of [["core.bare", "false"], ["index.version", "4"], ["core.untrackedCache", "true"], ["core.compression", "1"], ["core.autocrlf", "false"], ["core.fsmonitor", "false"]]) {
          await runGit(["--git-dir=" + this.gitDir, "config", k, v], { env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
        }
        fs.mkdirSync(path.join(this.gitDir, "info"), { recursive: true });
        fs.writeFileSync(path.join(this.gitDir, "info", "exclude"), STATIC_EXCLUDES.join("\n") + "\n");
        if (!fs.existsSync(this.largeExcludes)) fs.writeFileSync(this.largeExcludes, "");
      })().catch((e) => {
        this.ready = null;
        throw e;
      });
    }
    return this.ready;
  }

  /** Refresh the >10MB exclusion list, lstat-ing only new/modified candidates. */
  async refreshLargeExcludes() {
    const listed = await this.git(["ls-files", "--others", "--modified", "--exclude-standard", "-z"], { allowFail: true });
    const candidates = listed.text ? listed.out.toString("utf8").split("\0").filter(Boolean) : [];
    const large = new Set(this.lastLargeScan);
    const present = new Set(candidates);
    for (const rel of this.lastLargeScan) if (!present.has(rel)) {
      try { if (fs.lstatSync(path.join(this.workTree, rel)).size <= this.largeFileBytes) large.delete(rel); } catch { large.delete(rel); }
    }
    for (const rel of candidates) {
      try {
        const st = fs.lstatSync(path.join(this.workTree, rel));
        if (st.isFile() && st.size > this.largeFileBytes) large.add(rel);
        else large.delete(rel);
      } catch {
        large.delete(rel);
      }
    }
    this.lastLargeScan = large;
    const body = [...large].sort().map((p) => "/" + p.replace(/([\\#!\[\] ])/g, "\\$1")).join("\n") + (large.size ? "\n" : "");
    let prev = "";
    try { prev = fs.readFileSync(this.largeExcludes, "utf8"); } catch (e) { logCatch("b2:refreshLargeExcludes", e); }
    if (prev !== body) fs.writeFileSync(this.largeExcludes, body);
    if (large.size) await this.git(["rm", "--cached", "-q", "--ignore-unmatch", "--", ...large], { allowFail: true });
  }

  async head() {
    const r = await this.git(["rev-parse", "--verify", "-q", CHECKPOINT_REF], { allowFail: true });
    return r.ok && r.text ? r.text : null;
  }

  async commitTree(tree, parents, message) {
    const args = ["commit-tree", tree];
    for (const p of parents) if (p) args.push("-p", p);
    args.push("-m", message);
    const r = await this.git(args);
    return r.text;
  }

  /**
   * Untracked files excluded from snapshots ONLY by the workspace's own
   * .gitignore files (root or nested). Winkit's static secret excludes
   * (info/exclude) and >10MB excludes (core.excludesFile) are classified by
   * `git check-ignore -v` source and NOT reported here — those are known,
   * deliberate daemon policy. Workspace .gitignore rules, by contrast, used
   * to drop files from checkpoints silently: the snapshot sha claimed the
   * workspace state while the file was absent, and rollback left it behind
   * claiming success. These paths are NOT in any checkpoint and rollback
   * will neither restore nor delete them; callers must surface them.
   * Dirs are collapsed (`git ls-files --ignored --directory`) and both the
   * scan and the report are capped, with `truncated` saying so.
   */
  async gitignoredUnlocked() {
    const listed = await this.git(["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--directory"], { allowFail: true });
    const candidates = listed.out.toString("utf8").split("\0").filter(Boolean);
    const scanned = candidates.slice(0, GITIGNORED_SCAN_MAX);
    let truncated = candidates.length > scanned.length;
    if (!scanned.length) return { files: [], truncated };
    const ci = await this.git(["check-ignore", "-v", "-z", "--stdin"], { allowFail: true, input: scanned.join("\0") + "\0" });
    const ours = new Set([this.largeExcludes, path.join(this.gitDir, "info", "exclude")]);
    const fields = ci.out.toString("utf8").split("\0");
    const files = [];
    for (let i = 0; i + 3 < fields.length; i += 4) {
      const source = fields[i];
      const pathname = fields[i + 3];
      if (!pathname || ours.has(source)) continue;
      files.push(pathname);
    }
    if (files.length > GITIGNORED_REPORT_MAX) truncated = true;
    return { files: files.slice(0, GITIGNORED_REPORT_MAX), truncated };
  }

  /** Public, queue-serialized form of gitignoredUnlocked(). */
  gitignoredFiles() {
    return this.queue.run(() => this.gitignoredUnlocked());
  }

  async snapshotUnlocked(message) {
    await this.init();
    fs.mkdirSync(this.workTree, { recursive: true });
    await this.refreshLargeExcludes();
    const gitignored = await this.gitignoredUnlocked();
    await this.git(["add", "-A", "--", "."]);
    const tree = (await this.git(["write-tree"])).text;
    const head = await this.head();
    if (head) {
      const headTree = (await this.git(["rev-parse", head + "^{tree}"])).text;
      if (headTree === tree) return { sha: head, tree, created: false, gitignored: gitignored.files, gitignoredTruncated: gitignored.truncated };
    }
    const sha = await this.commitTree(tree, [head], message);
    await this.git(["update-ref", CHECKPOINT_REF, sha, head || ZERO_SHA]);
    return { sha, tree, created: true, gitignored: gitignored.files, gitignoredTruncated: gitignored.truncated };
  }

  /**
   * Snapshot the work tree. Returns { sha, created, gitignored,
   * gitignoredTruncated } where created=false means nothing changed and
   * `gitignored` honestly lists workspace-.gitignore files this checkpoint
   * does NOT contain (see gitignoredUnlocked).
   */
  snapshot(message = "snapshot") {
    return this.queue.run(() => this.snapshotUnlocked(message));
  }

  async resolve(sha) {
    if (typeof sha !== "string" || !SHA_RE.test(sha)) throw new HttpError(400, "invalid sha");
    const r = await this.git(["rev-parse", "--verify", "-q", sha + "^{commit}"], { allowFail: true });
    if (!r.ok || !r.text) throw new HttpError(404, "unknown checkpoint " + sha);
    // Only commits reachable from the checkpoint ref may be addressed.
    const anc = await this.git(["merge-base", "--is-ancestor", r.text, CHECKPOINT_REF], { allowFail: true });
    if (!anc.ok) throw new HttpError(404, "unknown checkpoint " + sha);
    return r.text;
  }

  async numstat(from, to, paths = []) {
    const r = await this.git(["diff", "--no-renames", "--numstat", "-z", from, to, "--", ...paths]);
    const stats = new Map();
    const parts = r.out.toString("utf8").split("\0");
    for (const p of parts) {
      if (!p) continue;
      const m = p.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
      if (!m) continue;
      stats.set(m[3], { insertions: m[1] === "-" ? 0 : Number(m[1]), deletions: m[2] === "-" ? 0 : Number(m[2]), isBinary: m[1] === "-" });
    }
    return stats;
  }

  /** Summary between two checkpoints: files changed, insertions, deletions. */
  summary(fromSha, toSha) {
    return this.queue.run(async () => {
      await this.init();
      const from = await this.resolve(fromSha);
      const to = await this.resolve(toSha);
      const stats = await this.numstat(from, to);
      let insertions = 0, deletions = 0;
      for (const s of stats.values()) { insertions += s.insertions; deletions += s.deletions; }
      return { filesChanged: stats.size, insertions, deletions };
    });
  }

  diff(fromSha, toSha, { path: only, context = 3 } = {}) {
    return this.queue.run(async () => {
      await this.init();
      const from = await this.resolve(fromSha);
      const to = await this.resolve(toSha);
      const paths = [];
      if (only !== undefined && only !== null && only !== "") {
        const rel = String(only).replace(/\\/g, "/");
        if (rel.startsWith("/") || rel.split("/").includes("..") || rel.includes("\0")) throw new HttpError(400, "invalid path");
        paths.push(rel);
      }
      const ctx = clamp(Number.isFinite(Number(context)) ? Math.floor(Number(context)) : 3, 0, 20);
      const ns = await this.git(["diff", "--no-renames", "--name-status", "-z", from, to, "--", ...paths]);
      const tokens = ns.out.toString("utf8").split("\0").filter((x) => x !== "");
      const num = await this.numstat(from, to, paths);
      const files = [];
      let budget = DIFF_MAX_TOTAL_BYTES;
      let insertions = 0, deletions = 0;
      for (let i = 0; i + 1 < tokens.length; i += 2) {
        const status = tokens[i][0];
        const file = tokens[i + 1];
        const n = num.get(file) || { insertions: 0, deletions: 0, isBinary: false };
        insertions += n.insertions;
        deletions += n.deletions;
        const entry = { path: file, status: status === "A" ? "A" : status === "D" ? "D" : "M", isBinary: n.isBinary, insertions: n.insertions, deletions: n.deletions, hunks: [], truncated: false };
        if (!n.isBinary && budget > 0) {
          const patch = await this.git(["diff", "--no-renames", "--no-color", "-U" + ctx, from, to, "--", file]);
          const parsed = parseUnifiedDiff(patch.out.toString("utf8"), DIFF_MAX_LINES_PER_FILE, budget);
          entry.hunks = parsed.hunks;
          entry.truncated = parsed.truncated;
          budget -= parsed.bytes;
        } else if (!n.isBinary) {
          entry.truncated = true;
        }
        files.push(entry);
      }
      return { from, to, stats: { filesChanged: files.length, insertions, deletions }, files };
    });
  }

  /**
   * Restore the work tree to targetSha.
   * 1. safety backup snapshot of the current tree
   * 2. unlink only files that exist now but not in the target (never git clean)
   * 3. read-tree --reset + checkout-index -a -f
   * 4. append a linear rollback commit so the rollback itself can be undone
   */
  rollback(targetSha, { backup = true } = {}) {
    return this.queue.run(async () => {
      await this.init();
      const target = await this.resolve(targetSha);
      const current = await this.snapshotUnlocked("pre-rollback backup");
      const backupSha = backup ? current.sha : null;
      const head = current.sha;

      const targetFiles = new Set((await this.git(["ls-tree", "-r", "--name-only", "-z", target])).out.toString("utf8").split("\0").filter(Boolean));
      const currentFiles = (await this.git(["ls-tree", "-r", "--name-only", "-z", head])).out.toString("utf8").split("\0").filter(Boolean);
      let filesDeleted = 0, filesRestored = 0;
      for (const rel of currentFiles) {
        if (targetFiles.has(rel)) continue;
        const abs = path.join(this.workTree, rel);
        if (!abs.startsWith(this.workTree + path.sep)) continue;
        try {
          const st = fs.lstatSync(abs);
          if (st.isDirectory()) continue;
          fs.unlinkSync(abs);
          filesDeleted++;
          this.pruneEmptyDirs(path.dirname(abs));
        } catch (e) { logCatch("b2:currentFiles", e); }
      }
      // Workspace-.gitignore files present now but absent from the target
      // are never checkpointed, so rollback cannot delete or restore them —
      // report them instead of claiming a full restore.
      const gitignoredKept = (current.gitignored || []).filter((p) => !targetFiles.has(p));
      const changed = await this.numstat(head, target);
      for (const f of changed.keys()) if (targetFiles.has(f)) filesRestored++;

      await this.git(["read-tree", "--reset", target]);
      await this.git(["checkout-index", "-a", "-f"]);
      await this.refreshLargeExcludes();
      await this.git(["add", "-A", "--", "."]);
      const tree = (await this.git(["write-tree"])).text;
      const targetTree = (await this.git(["rev-parse", target + "^{tree}"])).text;
      const sha = await this.commitTree(tree, [head], "rollback to " + target.slice(0, 12) + (tree === targetTree ? "" : " (with excluded files kept)"));
      await this.git(["update-ref", CHECKPOINT_REF, sha, head]);
      return { targetSha: target, backupSha, headSha: sha, filesRestored, filesDeleted, gitignoredKept };
    });
  }

  pruneEmptyDirs(dir) {
    let d = dir;
    while (d.startsWith(this.workTree + path.sep)) {
      try {
        if (fs.lstatSync(path.join(d, ".git"), { throwIfNoEntry: false })) return;
        if (fs.readdirSync(d).length) return;
        fs.rmdirSync(d);
      } catch {
        return;
      }
      d = path.dirname(d);
    }
  }
}

/** Glob → RegExp for one gitignore pattern segment match (`*`, `?`, `**`, `[...]`). */
function gitignoreGlobRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") { out += "(?:.*/)?"; i += 2; }
        else { out += ".*"; i += 1; }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "!") j++;
      if (pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") j++;
      if (j >= pattern.length) out += "\\[";
      else {
        let cls = pattern.slice(i + 1, j);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        out += "[" + cls.replace(/\\/g, "\\\\") + "]";
        i = j;
      }
    } else out += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$");
}

/**
 * Parse .gitignore text found at `baseRel` (posix dir rel to the walk root,
 * "" for root) into rules. Subset matcher for the synchronous preflight:
 * comments, negation, dir-only trailing `/`, anchored patterns (containing
 * `/`) vs basename patterns, `*`/`?`/`**`/`[]` globs. The engine's
 * `git check-ignore` classification is authoritative for snapshots.
 */
function parseGitignoreRules(text, baseRel) {
  const rules = [];
  for (const rawLine of String(text || "").split("\n")) {
    let line = rawLine.replace(/\r$/, "").replace(/[ \t]+$/, "");
    if (!line || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("!")) { negated = true; line = line.slice(1); }
    else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
    if (!line) continue;
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    rules.push({ baseRel, negated, dirOnly, anchored, re: gitignoreGlobRegExp(line) });
  }
  return rules;
}

function gitignoreRuleMatches(rule, rel, isDir) {
  let sub = rel;
  if (rule.baseRel) {
    if (!rel.startsWith(rule.baseRel + "/")) return false;
    sub = rel.slice(rule.baseRel.length + 1);
  }
  if (rule.dirOnly && !isDir) return false;
  const target = rule.anchored ? sub : sub.split("/").pop();
  return rule.re.test(target);
}

/** Last matching rule wins (deeper .gitignore files were appended later). */
function gitignoreDecision(rules, rel, isDir) {
  let decision = null;
  for (const rule of rules) if (gitignoreRuleMatches(rule, rel, isDir)) decision = !rule.negated;
  return decision;
}

/**
 * True when `rel` (posix, rel to walk root) is ignored by the collected
 * rules. A file under an excluded directory stays excluded (git cannot
 * re-include it), while negating the directory itself re-includes the path.
 */
function isGitignoredRel(rules, rel) {
  if (!rules.length) return false;
  const segs = rel.split("/");
  for (let i = 1; i < segs.length; i++) {
    if (gitignoreDecision(rules, segs.slice(0, i).join("/"), true) === true) return true;
  }
  return gitignoreDecision(rules, rel, false) === true;
}

/**
 * Preflight for checkpoint-covered file operations (organize/rename/delete):
 * lists files the shadow engine will NOT snapshot — oversized files,
 * STATIC_EXCLUDES matches (secrets, logs, build/runtime dirs), and files
 * matched by workspace .gitignore rules (reason "gitignored"). Moving such a
 * file can never be undone by rollback, so callers must refuse or report it
 * BEFORE moving instead of discovering the gap after. Additive helper only:
 * ShadowCheckpointEngine behavior is unchanged.
 */
export function checkpointPreflight(workTree, { largeFileBytes = LARGE_FILE_BYTES, maxEntries = 5000 } = {}) {
  const root = path.resolve(String(workTree || ""));
  const skipDirs = new Set([".git", "node_modules", ".next", "dist", "build", "out", "coverage", ".cache", ".turbo", ".winkit", "__pycache__", ".venv", "venv", ".pytest_cache"]);
  const excluded = [];
  let scanned = 0;
  let truncated = false;
  const walk = (dir, base, parentRules) => {
    let rules = parentRules;
    try {
      const gi = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
      rules = [...parentRules, ...parseGitignoreRules(gi, base)];
    } catch (err) { if (err?.code !== "ENOENT") throw err; }
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (truncated) return;
      const rel = base ? base + "/" + e.name : e.name;
      if (e.isDirectory()) {
        if (!skipDirs.has(e.name)) walk(path.join(dir, e.name), rel, rules);
        continue;
      }
      if (!e.isFile()) continue;
      if (++scanned > maxEntries) { truncated = true; return; }
      let size = 0;
      try { size = fs.lstatSync(path.join(dir, e.name)).size; } catch { continue; }
      const secretish = e.name === ".env" || e.name.startsWith(".env.") || e.name.endsWith(".pem") || e.name.endsWith(".log") || e.name === ".DS_Store";
      if (secretish) excluded.push({ path: rel, reason: "excluded", bytes: size });
      else if (isGitignoredRel(rules, rel)) excluded.push({ path: rel, reason: "gitignored", bytes: size });
      else if (size > largeFileBytes) excluded.push({ path: rel, reason: "large", bytes: size });
    }
  };
  walk(root, "", []);
  excluded.sort((a, b) => a.path.localeCompare(b.path));
  return { excluded, truncated, scanned };
}

/** Parses a unified diff into hunks of { header, lines: [{ type: ' '|'+'|'-', text }] } with caps. */
export function parseUnifiedDiff(patch, maxLines = DIFF_MAX_LINES_PER_FILE, maxBytes = DIFF_MAX_TOTAL_BYTES) {
  const hunks = [];
  let cur = null;
  let lines = 0;
  let bytes = 0;
  let truncated = false;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      cur = { header: line, lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!inHunk || !cur) continue;
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    const t = line[0];
    if (t !== " " && t !== "+" && t !== "-") continue;
    const size = Buffer.byteLength(line) + 1;
    if (lines >= maxLines || bytes + size > maxBytes) {
      truncated = true;
      break;
    }
    cur.lines.push({ type: t, text: line.slice(1) });
    lines++;
    bytes += size;
  }
  return { hunks: hunks.filter((h) => h.lines.length || !truncated), truncated, bytes };
}

/* ───────────────────────── 07: host-side credential-injecting secret proxy ───────────────────────── */

export const SECRET_SERVICES = {
  anthropic: {
    upstreamOrigin: "https://api.anthropic.com",
    methods: ["GET", "POST"],
    inject: (secret, headers) => {
      delete headers["authorization"];
      headers["x-api-key"] = secret;
    },
  },
  github: {
    upstreamOrigin: "https://api.github.com",
    gitOrigin: "https://github.com",
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH"],
    inject: (secret, headers) => {
      headers["authorization"] = "Bearer " + secret;
    },
  },
  slack: {
    upstreamOrigin: "https://slack.com",
    methods: ["GET", "POST"],
    inject: (secret, headers) => {
      headers["authorization"] = "Bearer " + secret;
    },
  },
  // Linear is GraphQL-only: a single POST endpoint. Personal API keys are sent raw
  // (no Bearer prefix) in the Authorization header.
  linear: {
    upstreamOrigin: "https://api.linear.app",
    methods: ["POST"],
    paths: [/^\/graphql$/],
    inject: (secret, headers) => {
      headers["authorization"] = secret;
    },
  },
  notion: {
    upstreamOrigin: "https://api.notion.com",
    methods: ["GET", "POST", "PATCH"],
    paths: [/^\/v1\/(users|search|pages|databases|blocks|comments)(\/|$)/],
    inject: (secret, headers) => {
      headers["authorization"] = "Bearer " + secret;
      if (!headers["notion-version"]) headers["notion-version"] = "2022-06-28";
    },
  },
  vercel: {
    upstreamOrigin: "https://api.vercel.com",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    paths: [/^\/v\d+\/(user|projects|deployments|teams|domains|aliases|env)(\/|$)/],
    blocked: [/^\/v\d+\/user\/tokens(\/|$)/i, /^\/v\d+\/teams\/[^/]+\/tokens(\/|$)/i],
    inject: (secret, headers) => {
      headers["authorization"] = "Bearer " + secret;
    },
  },
};

/**
 * Service connectors whose tokens live only in the host vault and reach the VM solely through
 * the secret proxy (127.0.0.1:8787/<service>). envNames must never appear in the agent env,
 * the 0400 env file, or serialized MCP config.
 */
export const SERVICE_CONNECTORS = {
  github: { label: "GitHub", connectorIds: ["conn:github", "mcp:github"], envNames: ["GH_TOKEN", "GITHUB_TOKEN"] },
  slack: { label: "Slack", connectorIds: ["conn:slack"], envNames: ["SLACK_BOT_TOKEN"] },
  linear: { label: "Linear", connectorIds: ["conn:linear"], envNames: ["LINEAR_API_KEY"] },
  notion: { label: "Notion", connectorIds: ["conn:notion"], envNames: ["NOTION_TOKEN"] },
  vercel: { label: "Vercel", connectorIds: ["conn:vercel"], envNames: ["VERCEL_TOKEN"] },  // Channel bot token: stripped from the agent env (SERVICE_ENV_NAMES) and never proxied into the VM.
  telegram: { label: "Telegram", connectorIds: ["conn:telegram"], envNames: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ALLOWED_CHATS", "TELEGRAM_OWNER_CHAT_ID", "TELEGRAM_OWNER_USER_ID", "TELEGRAM_REVOKED"], channel: true },
};
export const SERVICE_ENV_NAMES = new Set(Object.values(SERVICE_CONNECTORS).flatMap((c) => c.envNames));

const BLOCKED_PATHS = [/^\/user\/keys(\/|$)/i, /^\/user\/gpg_keys(\/|$)/i, /^\/user\/ssh_signing_keys(\/|$)/i, /^\/authorizations(\/|$)/i, /^\/applications\/.*\/token/i, /^\/admin/i];

/** Decodes and normalizes a proxied path; returns null on traversal or malformed encoding. */
export function sanitizeProxyPath(rawPath) {
  let p = String(rawPath || "");
  for (let i = 0; i < 3; i++) {
    let d;
    try {
      d = decodeURIComponent(p);
    } catch {
      return null;
    }
    if (d === p) break;
    p = d;
  }
  if (/[\0\\]/.test(p) || /%2e|%2f|%5c/i.test(p)) return null;
  if (!p.startsWith("/")) p = "/" + p;
  const segs = p.split("/");
  if (segs.some((s) => s === ".." || s === ".")) return null;
  return p.replace(/\/{2,}/g, "/");
}

/**
 * Routes /<service>/<path> to a fixed upstream with policy checks.
 * Returns { ok, status, reason } or { ok: true, service, upstreamUrl }.
 */
export function routeSecretRequest(method, rawUrl) {
  const q = rawUrl.indexOf("?");
  const rawPath = q >= 0 ? rawUrl.slice(0, q) : rawUrl;
  const query = q >= 0 ? rawUrl.slice(q) : "";
  const m = rawPath.match(/^\/([a-z]+)(\/.*)?$/);
  if (!m || !Object.hasOwn(SECRET_SERVICES, m[1])) return { ok: false, status: 404, reason: "unknown service" };
  const service = m[1];
  const svc = SECRET_SERVICES[service];
  const p = sanitizeProxyPath(m[2] || "/");
  if (p === null) return { ok: false, status: 400, reason: "invalid path" };
  const M = String(method || "GET").toUpperCase();
  // The GitHub MCP endpoint lives on its own origin and also uses DELETE (session teardown).
  const githubMcp = service === "github" && /^\/mcp(\/|$)/.test(p);
  const methods = githubMcp ? [...svc.methods, "DELETE"] : svc.methods;
  if (!methods.includes(M)) return { ok: false, status: 405, reason: M + " not allowed for " + service };
  if (BLOCKED_PATHS.some((re) => re.test(p))) return { ok: false, status: 403, reason: "path blocked by policy" };
  if (svc.blocked && svc.blocked.some((re) => re.test(p))) return { ok: false, status: 403, reason: "path blocked by policy" };
  if (svc.paths && !svc.paths.some((re) => re.test(p))) return { ok: false, status: 403, reason: "path not allowed for " + service };
  let origin = svc.upstreamOrigin;
  let upstreamPath = p;
  if (githubMcp) origin = "https://api.githubcopilot.com";
  // Smart-HTTP git endpoints (with or without the .git suffix) must go to github.com, not the API.
  if (service === "github" && /^\/(?:git\/)?[^/]+\/[^/]+\/(?:info\/refs|git-upload-pack|git-receive-pack)$/.test(p)) origin = svc.gitOrigin;
  if (service === "github" && /^\/(?:git\/)?[^/]+\/[^/]+\.git(?:\/|$)/.test(p)) origin = svc.gitOrigin;
  if (service === "slack" && !p.startsWith("/api/") && p !== "/api") upstreamPath = "/api" + p;
  const upstreamUrl = new URL(origin);
  upstreamUrl.pathname = upstreamPath;
  if (upstreamUrl.origin !== origin) return { ok: false, status: 400, reason: "invalid path" };
  return { ok: true, service, upstreamUrl: upstreamUrl.origin + upstreamUrl.pathname + query };
}

const HOP_HEADERS = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length"]);

export function createSecretProxyHandler({ getSecrets, translator, takeNudges = null, log = () => {} }) {
  return async function handle(req, res) {
    const fail = (status, message) => {
      if (res.headersSent) return res.end();
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    };
    const secrets = getSecrets() || {};
    const presented = String(req.headers["x-winkit-proxy-token"] || "");
    if (!secrets.proxyToken || !safeEqual(presented, secrets.proxyToken)) return fail(401, "proxy authentication required");
    const url = req.url || "/";

    // OpenAI-compatible providers are translated on the host; the upstream key never enters the VM.
    if (secrets.translator && translator && /^\/anthropic(\/|$)/.test(url)) {
      return translator(req, res, url.replace(/^\/anthropic/, "") || "/");
    }

    const route = routeSecretRequest(req.method, url);
    if (!route.ok) return fail(route.status, route.reason);
    const secret = secrets[route.service];
    if (!secret) return fail(503, "no " + route.service + " credential configured for this workspace");

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP_HEADERS.has(k) || k === "x-winkit-proxy-token" || k.startsWith("x-winkit-")) continue;
      headers[k] = v;
    }
    delete headers["x-api-key"];
    delete headers["authorization"];
    delete headers["accept-encoding"]; // keep bodies identity-encoded so lengths stay correct
    SECRET_SERVICES[route.service].inject(secret, headers);

    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 256 * 1024 * 1024) return fail(413, "request too large");
      chunks.push(c);
    }
    let outBody = chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
    if (route.service === "anthropic" && String(req.method).toUpperCase() === "POST" && outBody && /\/v1\/messages$/.test(route.upstreamUrl.split("?")[0])) {
      const nudges = takeNudges ? takeNudges() : [];
      if (secrets.sampling || (nudges && nudges.length)) {
        const parsed = safeJson(outBody.toString("utf8"));
        if (parsed && typeof parsed === "object") {
          let next = secrets.sampling ? applySamplingToAnthropicBody(parsed, secrets.sampling) : parsed;
          if (nudges && nudges.length) next = injectNudgesIntoMessages(next, nudges);
          outBody = Buffer.from(JSON.stringify(next));
          headers["content-type"] = "application/json";
        }
      }
    }
    const ac = new AbortController();
    res.on("close", () => ac.abort());
    let upstream;
    try {
      upstream = await fetch(route.upstreamUrl, {
        method: req.method,
        headers,
        body: outBody,
        redirect: "manual",
        signal: ac.signal,
      });
    } catch (e) {
      if (ac.signal.aborted) return;
      log("secret proxy upstream error: " + String(e && e.message ? e.message : e));
      return fail(502, "upstream unreachable");
    }
    const out = {};
    upstream.headers.forEach((v, k) => {
      if (HOP_HEADERS.has(k) || k === "content-encoding" || k === "set-cookie") return;
      out[k] = v;
    });
    res.writeHead(upstream.status, out);
    if (!upstream.body) return res.end();
    try {
      for await (const c of upstream.body) res.write(c);
    } catch (e) { logCatch("b2:site1376", e); }
    res.end();
  };
}

/** Constant-time proxy-token check for container-originated translator traffic on the main port. */
/* ───────────────────────── VM image ───────────────────────── */

// Runs inside the VM as an MCP server (stdio). Gives the agent a mouse, keyboard and screen.
function computerMcp() {

  // MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.
  const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
  function negotiateProtocolVersion(requested) {
    return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
  }
  const { execFileSync } = require("child_process");
  const fs = require("fs");
  const env = Object.assign({}, process.env, { DISPLAY: ":1" });
  const x = (...a) => execFileSync("xdotool", a.map(String), { env, timeout: 20000 });
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const KEYS = { enter: "Return", return: "Return", esc: "Escape", escape: "Escape", backspace: "BackSpace", tab: "Tab", space: "space", delete: "Delete", del: "Delete", up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", pageup: "Prior", page_up: "Prior", pagedown: "Next", page_down: "Next", ctrl: "ctrl", control: "ctrl", cmd: "super", command: "super", meta: "super", win: "super", option: "alt" };
  const mapKey = (combo) => String(combo).split("+").map((k) => KEYS[k.trim().toLowerCase()] || k.trim()).join("+");
  function shot() {
    const f = "/tmp/winkit-shot.png";
    try { fs.rmSync(f); } catch (e) { logCatch("b1:shot", e); }
    execFileSync("scrot", ["-o", f], { env });
    return fs.readFileSync(f).toString("base64");
  }
  function act(a) {
    const at = () => x("mousemove", a.x, a.y);
    switch (a.action) {
      case "screenshot": return false;
      case "move": at(); return true;
      case "click": at(); x("click", 1); return true;
      case "right_click": at(); x("click", 3); return true;
      case "double_click": at(); x("click", "--repeat", 2, "--delay", 80, 1); return true;
      case "drag": at(); x("mousedown", 1); x("mousemove", a.to_x, a.to_y); x("mouseup", 1); return true;
      case "type": x("type", "--delay", 12, "--", a.text || ""); return true;
      case "key": x("key", "--", mapKey(a.text || "")); return true;
      case "scroll": {
        if (a.x !== undefined && a.y !== undefined) at();
        const b = { up: 4, down: 5, left: 6, right: 7 }[a.direction || "down"] || 5;
        x("click", "--repeat", Math.max(1, Math.min(30, a.amount || 5)), b);
        return true;
      }
      case "wait": sleep(Math.min(10000, a.ms || 1000)); return true;
      default: throw new Error("unknown action " + a.action);
    }
  }
  const tool = {
    name: "computer",
    description: "Control the Linux desktop (1280x800) with mouse and keyboard. Returns a screenshot after every action. Coordinates are screen pixels.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["screenshot", "click", "double_click", "right_click", "move", "drag", "type", "key", "scroll", "wait"] },
        x: { type: "number" }, y: { type: "number" },
        to_x: { type: "number" }, to_y: { type: "number" },
        text: { type: "string", description: "text to type, or key combo like ctrl+l, Return" },
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        amount: { type: "number" }, ms: { type: "number" },
      },
      required: ["action"],
    },
  };
  const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");
  function handle(msg) {
    if (msg.id === undefined || msg.id === null) return;
    const id = msg.id;
    try {
      if (msg.method === "initialize") {
        out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "computer", version: "1.0.0" } } });
      } else if (msg.method === "tools/list") {
        out({ id, result: { tools: [tool] } });
      } else if (msg.method === "tools/call") {
        const a = (msg.params && msg.params.arguments) || {};
        try {
          const changed = act(a);
          if (changed) sleep(700);
          out({ id, result: { content: [{ type: "text", text: "done" }, { type: "image", data: shot(), mimeType: "image/png" }] } });
        } catch (e) {
          out({ id, result: { isError: true, content: [{ type: "text", text: String(e && e.message ? e.message : e) }] } });
        }
      } else if (msg.method === "ping") {
        out({ id, result: {} });
      } else {
        out({ id, error: { code: -32601, message: "method not found" } });
      }
    } catch (e) {
      out({ id, error: { code: -32000, message: String(e) } });
    }
  }
  let buf = "";
  process.stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { handle(JSON.parse(line)); } catch (e) { logCatch("b2:a", e); } }
    }
  });
}

// Pinned VM image inputs (BUILDER-98 pinning patch). Deliberate-update policy:
// bump a version here only in the same change that re-runs the
// sprint/89-claudeready.mjs audit; the winkit-vm:<hash> tag then changes and
// the next VM start publishes/pulls/builds the new image. Evidence: sprint/98-pinning.md.
const VM_BASE_IMAGE = "debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e";
const VM_NODE_DEB_VERSION = "22.24.0-1nodesource1"; // exact apt version in the NodeSource node_22.x repo (amd64+arm64)
const VM_CLAUDE_CODE_VERSION = "2.1.348"; // npm latest at pin time (stable dist-tag was 2.1.345)
const VM_PLAYWRIGHT_MCP_VERSION = "0.0.87"; // npm latest at pin time

const DOCKERFILE = [
  "FROM " + VM_BASE_IMAGE,
  "ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 DISPLAY=:1",
  "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl wget git gnupg sudo procps dbus-x11 xauth \\",
  "    tigervnc-standalone-server novnc websockify x11-utils x11-xserver-utils xdotool scrot \\",
  "    xfce4 xfce4-terminal mousepad adwaita-icon-theme fonts-noto fonts-noto-color-emoji \\",
  "    chromium python3 python3-pip python3-venv python3-pil python3-xlib python3-pyatspi at-spi2-core xclip build-essential unzip zip jq ripgrep openssh-client \\",
  "  && rm -rf /var/lib/apt/lists/*",
  // mss comes from pip: Debian bookworm has no python3-mss package (verified live on macOS Docker).
  "RUN pip3 install --no-cache-dir --break-system-packages mss",
  "RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs=" + VM_NODE_DEB_VERSION + " && rm -rf /var/lib/apt/lists/*",
  "RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \\",
  "  && echo \"deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main\" > /etc/apt/sources.list.d/github-cli.list \\",
  "  && apt-get update && apt-get install -y gh && rm -rf /var/lib/apt/lists/*",
  "RUN npm install -g @anthropic-ai/claude-code@" + VM_CLAUDE_CODE_VERSION + " @playwright/mcp@" + VM_PLAYWRIGHT_MCP_VERSION,
  "RUN useradd -m -s /bin/bash -u 1000 winkit && echo 'winkit ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/winkit",
  "RUN mkdir -p /workspace /opt/winkit && chown winkit:winkit /workspace",
  "RUN echo 'export CHROMIUM_FLAGS=\"$CHROMIUM_FLAGS --no-sandbox --disable-dev-shm-usage --no-first-run --start-maximized --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --force-renderer-accessibility --user-data-dir=/home/winkit/.config/chromium\"' > /etc/chromium.d/winkit",
  "ENV GTK_MODULES=gail:atk-bridge QT_ACCESSIBILITY=1 ACCESSIBILITY_ENABLED=1 GDK_SCALE=1",
  // Credentials are injected by the host-side secret proxy; the VM only ever talks to the local bridge.
  // Keep the whole git configuration in one RUN instruction: a line starting with && is only
  // valid as a shell continuation of the previous line (Dockerfile continuation is a trailing backslash).
  "RUN git config --system --add safe.directory '*' \\",
  "  && git config --system url.http://127.0.0.1:8787/github/.insteadOf https://github.com/ \\",
  "  && git config --system http.http://127.0.0.1:8787/.extraHeader \"x-winkit-git: 1\"",

  "RUN echo '{\"hasCompletedOnboarding\":true}' > /home/winkit/.claude.json && chown winkit:winkit /home/winkit/.claude.json",
  "COPY computer-mcp.cjs /opt/winkit/computer-mcp.cjs",
  "COPY winkit_daemon.py /opt/winkit/winkit_daemon.py",
  "COPY browser-mcp.cjs /opt/winkit/browser-mcp.cjs",
  "COPY plugins-mcp.cjs /opt/winkit/plugins-mcp.cjs",
  "COPY contexts-mcp.cjs /opt/winkit/contexts-mcp.cjs",
  "COPY library-mcp.cjs /opt/winkit/library-mcp.cjs",
  "COPY models-mcp.cjs /opt/winkit/models-mcp.cjs",
  "COPY pretool-hook.cjs /opt/winkit/pretool-hook.cjs",
  "COPY entrypoint.sh /opt/winkit/entrypoint.sh",
  "COPY secret-bridge.cjs /opt/winkit/secret-bridge.cjs",
  "RUN chmod 755 /opt/winkit/entrypoint.sh /opt/winkit/*.cjs /opt/winkit/*.py",
  "USER winkit",
  "WORKDIR /workspace",
  "ENTRYPOINT [\"/opt/winkit/entrypoint.sh\"]",
  "",
].join("\n");

/** Generated Dockerfile text. Every continuation line follows a line ending in a backslash. */
export function dockerfileText() {
  return DOCKERFILE;
}

/**
 * Chromium profile lives in the persisted /home/winkit bind mount (never tmpfs
 * or the container layer) so logins/cookies survive VM restarts and pool
 * claims. Pinned via --user-data-dir in both the entrypoint launch and
 * /etc/chromium.d/winkit so desktop/agent launches share the same profile
 * regardless of the launcher's HOME.
 */
export const CHROMIUM_PROFILE_DIR = "/home/winkit/.config/chromium";

/** Singleton artifacts a crashed Chromium leaves behind; cleared before every launch. */
export function chromiumSingletonArtifacts(profileDir = CHROMIUM_PROFILE_DIR) {
  return ["SingletonLock", "SingletonCookie", "SingletonSocket"].map((name) => profileDir + "/" + name);
}

const ENTRYPOINT = [
  "#!/bin/bash",
  "export DISPLAY=:1",
  "export XDG_RUNTIME_DIR=/tmp/runtime-winkit",
  "mkdir -p \"$XDG_RUNTIME_DIR\" && chmod 700 \"$XDG_RUNTIME_DIR\"",
  "# Seed per-workspace home (bind mount hides image contents).",
  "[ -f /home/winkit/.claude.json ] || echo '{\"hasCompletedOnboarding\":true}' > /home/winkit/.claude.json",
  "mkdir -p /home/winkit/.cache /home/winkit/.config/chromium",
  "# Local bridge to the host secret proxy (unix socket on Linux, token-authenticated TCP elsewhere).",
  "node /opt/winkit/secret-bridge.cjs >/tmp/secret-bridge.log 2>&1 &",
  "rm -f /tmp/.X1-lock /tmp/.X11-unix/X1",
  "# VNC requires the per-container password; never fall back to SecurityTypes None.",
  "if [ ! -r /run/winkit/vnc.pass ]; then echo 'winkit: missing /run/winkit/vnc.pass' >&2; exit 1; fi",
  "Xtigervnc :1 -dpi 96 -geometry 1280x800 -depth 24 -SecurityTypes VncAuth -PasswordFile /run/winkit/vnc.pass -rfbport 5900 -localhost -AlwaysShared >/tmp/xvnc.log 2>&1 &",
  "for i in $(seq 1 100); do xdpyinfo -display :1 >/dev/null 2>&1 && break; sleep 0.2; done",
  // Fail fast: a dead X server must not leave a container that answers the VNC port but has no desktop.
  "if ! xdpyinfo -display :1 >/dev/null 2>&1; then echo 'winkit: X server failed to start' >&2; tail -20 /tmp/xvnc.log >&2; exit 1; fi",
  "xset s off; xset -dpms; xset s noblank",
  "eval \"$(dbus-launch --sh-syntax)\"\nexport GTK_MODULES=gail:atk-bridge QT_ACCESSIBILITY=1 ACCESSIBILITY_ENABLED=1\n(/usr/libexec/at-spi-bus-launcher --launch-immediately >/tmp/atspi.log 2>&1 &)\nstartxfce4 >/tmp/xfce.log 2>&1 &\npython3 /opt/winkit/winkit_daemon.py >/tmp/winkit-daemon.log 2>&1 &\n(sleep 2; rm -f /home/winkit/.config/chromium/SingletonLock /home/winkit/.config/chromium/SingletonCookie /home/winkit/.config/chromium/SingletonSocket; chromium --user-data-dir=/home/winkit/.config/chromium --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --force-renderer-accessibility about:blank >/tmp/chromium.log 2>&1 &)",
  "websockify --web /usr/share/novnc 6080 localhost:5900 >/tmp/websockify.log 2>&1 &",
  "wait",
  "",
].join("\n");

/** Generated entrypoint.sh text (asserted by tests: profile pin + singleton cleanup). */
export function entrypointText() {
  return ENTRYPOINT;
}
// Runs inside the VM: exposes the host secret proxy on 127.0.0.1:8787 and authenticates with the
// per-workspace proxy token stored in /run/winkit/proxy-token (never placed in the environment).
function secretBridge() {
  const http = require("http");
  const fs = require("fs");
  const readToken = () => { try { return fs.readFileSync("/run/winkit/proxy-token", "utf8").trim(); } catch (e) { return ""; } };
  // The host writes the current proxy port to /run/winkit/secret-proxy.port on every daemon start;
  // reading it per request survives daemon restarts (the container env would be stale).
  const readPort = () => {
    let p = 0;
    try { p = Number(fs.readFileSync("/run/winkit/secret-proxy.port", "utf8").trim()); } catch (e) { p = 0; }
    if (!(p > 0 && p < 65536)) p = Number(process.env.WINKIT_SECRET_PROXY_PORT || 0);
    return p > 0 && p < 65536 ? p : 0;
  };
  const tcpHost = process.env.WINKIT_SECRET_PROXY_HOST || "host.docker.internal";
  const server = http.createServer((req, res) => {
    let url = req.url || "/";
    const headers = Object.assign({}, req.headers);
    delete headers["x-winkit-proxy-token"];
    headers["x-winkit-proxy-token"] = readToken();
    // gh sends https://GH_HOST/api/v3/... ; git sends /github/...
    if (/^\/api\/graphql/.test(url)) url = "/github/graphql";
    else if (/^\/api\/v3(\/|$)/.test(url)) url = "/github" + (url.replace(/^\/api\/v3/, "") || "/");
    const opts = fs.existsSync("/run/winkit/secret-proxy.sock")
      ? { socketPath: "/run/winkit/secret-proxy.sock", path: url, method: req.method, headers }
      : { host: tcpHost, port: readPort("/run/winkit"), path: url, method: req.method, headers };
    const up = http.request(opts, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "secret proxy unreachable: " + e.message }));
    });
    req.pipe(up);
  });
  server.listen(8787, "127.0.0.1");
}

function buildContext(dir = CTX) {
  const files = {
    Dockerfile: dockerfileText(),
    "entrypoint.sh": ENTRYPOINT,
    "secret-bridge.cjs": "(" + secretBridge.toString() + " )();\n",
    "computer-mcp.cjs": readVmFile("computer-mcp.cjs"),
    "winkit_daemon.py": readVmFile("winkit_daemon.py"),
    "browser-mcp.cjs": readVmFile("browser-mcp.cjs"),
    "plugins-mcp.cjs": readVmFile("plugins-mcp.cjs"),
    "contexts-mcp.cjs": readVmFile("contexts-mcp.cjs"),
    "library-mcp.cjs": readVmFile("library-mcp.cjs"),
    "models-mcp.cjs": readVmFile("models-mcp.cjs"),
    "pretool-hook.cjs": readVmFile("pretool-hook.cjs"),
  };
  const h = crypto.createHash("sha256");
  fs.mkdirSync(dir, { recursive: true });
  for (const [n, c] of Object.entries(files)) { atomicWrite(path.join(dir, n), c); try { fs.chmodSync(path.join(dir, n), n.endsWith(".sh") ? 0o755 : 0o644); } catch (e) { logCatch("buildContext:chmod", e); } h.update(n + c); }
  return "winkit-vm:" + h.digest("hex").slice(0, 10);
}

/**
 * Publishes the generated VM image context for CI (`scripts/export-vm-context.mjs`), so the
 * multi-arch winkit-desktop image on GHCR is built from exactly the same Dockerfile and
 * in-VM scripts the daemon would build locally.
 */
export function exportVmContext(dir) {
  return buildContext(dir);
}

/** Prebuilt multi-arch desktop image published by CI; pulled instead of building from scratch. */
export const VM_IMAGE_REPO = process.env.WINKIT_VM_IMAGE_REPO || "ghcr.io/yaegerbomb42/winkit-desktop";

/** GHCR tag for a content-hashed local image name (winkit-vm:<hash> -> <hash>). */
export function prebuiltImageRef(image) {
  return VM_IMAGE_REPO + ":" + String(image).replace(/^winkit-vm:/, "");
}

let IMAGE = "";


/* ───────────────────────── process helpers ───────────────────────── */

const run = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 1 << 26, timeout: opts.timeout || 60000, env: opts.env }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || "").trim(), err: String(stderr || "").trim() }));
  });

const units = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };
const bytes = (s) => {
  const m = String(s || "").trim().match(/^([\d.]+)\s*([a-z]*)$/i);
  return m ? parseFloat(m[1]) * (units[(m[2] || "b").toLowerCase()] || 1) : 0;
};

/* ───────────────────────── daemon globals ───────────────────────── */

let TOKEN = ""; // persistent operator token (manual pairing fallback), ~/.winkit/token
const policy = createSecurityPolicy({
  port: PORT,
  appOrigin: APP,
  bindHost: HOST,
  extraHosts: String(process.env.WINKIT_ALLOWED_HOSTS || "").split(",").map((x) => x.trim()).filter(Boolean),
  extraOrigins: String(process.env.WINKIT_ALLOWED_ORIGINS || "").split(",").map((x) => x.trim()).filter(Boolean),
});
const pairing = new PairingCodes();
const sessions = new SessionStore({ file: path.join(HOME, "sessions.json") });
const tickets = new TicketStore();
const pairLimiter = new RateLimiter({ limit: 10, windowMs: MINUTE });
const publicMetricsLimiter = new RateLimiter({ limit: 60, windowMs: MINUTE });
const vmLock = new KeyedMutex();

/** Per-workspace runtime record. */
const workspaces = new Map();
function ws(id = DEFAULT_WORKSPACE) {
  if (!isValidWorkspaceId(id)) throw new HttpError(400, "invalid workspace id");
  let w = workspaces.get(id);
  if (!w) {
    const dirs = resolveWorkspace(id);
    w = {
      ...dirs,
      vm: "off", // off | building | starting | running | paused
      build: "",
      busy: "",
      run: null, // { proc, runId, turnId }
      secrets: null,
      proxyToken: randomToken(24),
      proxyServer: null,
      proxyPort: 0,
      vncPassword: loadOrCreateVncPassword(dirs.runDir),
      vncHostPort: 0,
      gpuFallback: readGpuFallback(dirs.runDir),
      lastActivity: Date.now(),
      lastDisk: 0,
      cpus: 0,
      applied: null,
      gpuBackend: "",
      stats: { cpu: 0, memUsed: 0, memLimit: 0, netRx: 0, netTx: 0, diskUsed: 0, diskTotal: 0 },
      checkpoints: new ShadowCheckpointEngine({ workTree: dirs.work }),
      thermal: new ThermalGovernor(),
      listeners: new Set(),
    };
    workspaces.set(id, w);
  }
  return w;
}
const touch = (w) => { w.lastActivity = Date.now(); };

const state = {
  docker: false,
  dockerError: "",
  image: false,
  host: { cpu: 0, memUsed: 0, memTotal: os.totalmem() },
};

/* ───────────────────────── 01: capability detection ───────────────────────── */

const caps = {
  hostCores: os.cpus().length,
  hostMemGb: os.totalmem() / GIB,
  engineNcpu: os.cpus().length,
  engineMemGb: os.totalmem() / GIB,
  vmBacked: process.platform !== "linux",
  swapLimit: true,
  platform: process.platform,
  dockerVersion: "",
  checkedAt: 0,
};
const gpuHw = { platform: process.platform, wsl: false, nvidia: false, dri: null, kfd: false, renderGids: [], dxg: false, wslLib: false, sidecarUrl: "" };

async function detectCapabilities(force = false) {
  if (!force && Date.now() - caps.checkedAt < 60_000) return caps;
  caps.checkedAt = Date.now();
  const info = await run("docker", ["info", "--format", "{{json .}}"], { timeout: 10000 });
  if (info.ok) {
    const j = safeJson(info.out) || {};
    if (j.NCPU) caps.engineNcpu = Number(j.NCPU);
    if (j.MemTotal) caps.engineMemGb = Number(j.MemTotal) / GIB;
    caps.swapLimit = j.SwapLimit !== false;
    caps.dockerVersion = String(j.ServerVersion || "");
    const ostype = String(j.OperatingSystem || "") + " " + String(j.Name || "");
    caps.vmBacked = process.platform !== "linux" || /docker desktop|orbstack|colima|lima/i.test(ostype);
    const runtimes = j.Runtimes ? Object.keys(j.Runtimes) : [];
    gpuHw.nvidia = gpuHw.nvidia || runtimes.includes("nvidia");
  }
  let procVersion = "";
  try { procVersion = fs.readFileSync("/proc/version", "utf8"); } catch (e) { logCatch("b2:detectCapabilities", e); }
  gpuHw.wsl = detectWsl(process.platform, procVersion) || /microsoft/i.test(String((safeJson(info.out) || {}).KernelVersion || ""));
  if (process.platform === "linux") {
    if (!gpuHw.nvidia) gpuHw.nvidia = fs.existsSync("/dev/nvidia0") || fs.existsSync("/dev/nvidiactl") || (await run("nvidia-smi", ["-L"], { timeout: 5000 })).ok;
    gpuHw.dri = fs.existsSync("/dev/dri") ? "/dev/dri" : null;
    gpuHw.kfd = fs.existsSync("/dev/kfd");
    const gids = new Set();
    for (const dev of ["/dev/dri/renderD128", "/dev/dri/card0", "/dev/kfd"]) {
      try { gids.add(fs.statSync(dev).gid); } catch (e) { logCatch("b2:detectCapabilities", e); }
    }
    gpuHw.renderGids = [...gids];
    gpuHw.dxg = fs.existsSync("/dev/dxg");
    gpuHw.wslLib = fs.existsSync("/usr/lib/wsl/lib");
  }
  if (process.platform === "darwin") gpuHw.sidecarUrl = await probeSidecar();
  return caps;
}

async function probeSidecar(preferred) {
  const candidates = preferred ? [preferred] : ["http://127.0.0.1:11434/v1", "http://127.0.0.1:8080/v1", "http://127.0.0.1:1234/v1"];
  for (const base of candidates) {
    try {
      const u = new URL(base);
      if (!LOOPBACK_NAMES.includes(u.hostname)) continue;
      const r = await fetch(u.origin + u.pathname.replace(/\/$/, "") + "/models", { signal: AbortSignal.timeout(1200) });
      if (r.ok) return base;
    } catch (e) { logCatch("b2:probeSidecar", e); }
  }
  return "";
}

function publicCapabilities(req = {}) {
  const c = computeCeilings(caps, req);
  return {
    platform: caps.platform,
    wsl: gpuHw.wsl,
    hostCores: caps.hostCores,
    hostMemGb: Math.round(caps.hostMemGb * 10) / 10,
    engineNcpu: caps.engineNcpu,
    engineMemGb: Math.round(caps.engineMemGb * 10) / 10,
    vmBacked: caps.vmBacked,
    swapLimit: caps.swapLimit,
    cpuReserve: c.cpuReserve,
    ramReserveGb: c.ramReserve,
    safeCpus: c.safeCpus,
    safeMemGb: c.safeMemGb,
    maxCpus: c.maxCpus,
    maxMemGb: c.maxMemGb,
    gpu: {
      nvidia: gpuHw.nvidia,
      dri: !!gpuHw.dri,
      kfd: gpuHw.kfd,
      dxg: gpuHw.dxg,
      sidecarUrl: gpuHw.sidecarUrl || "",
      planned: planGpu(gpuHw, req).backend,
    },
  };
}

/* ───────────────────────── state & telemetry ───────────────────────── */

const cpuSample = () => {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const k of Object.keys(c.times)) total += c.times[k]; idle += c.times.idle; }
  return { idle, total };
};
let prevCpu = cpuSample();

async function inspectContainer(name) {
  const r = await run("docker", ["inspect", name]);
  if (!r.ok) return { exists: false };
  const j = (safeJson(r.out) || [])[0];
  if (!j) return { exists: false };
  const labels = (j.Config && j.Config.Labels) || {};
  const hc = j.HostConfig || {};
  const ports = (j.NetworkSettings && j.NetworkSettings.Ports && j.NetworkSettings.Ports["6080/tcp"]) || [];
  const hostPort = ports.length ? Number(ports[0].HostPort) : 0;
  return {
    exists: true,
    running: !!(j.State && j.State.Running),
    paused: !!(j.State && j.State.Paused),
    oomKilled: !!(j.State && j.State.OOMKilled),
    exitCode: j.State ? j.State.ExitCode : null,
    image: (j.Config && j.Config.Image) || "",
    labels,
    immutableHash: labels["com.winkit.compute.immutable-hash"] || "",
    gpuBackend: labels["com.winkit.compute.gpu-backend"] || "",
    cpus: (hc.NanoCpus || 0) / 1e9,
    memMb: Math.round((hc.Memory || 0) / (1024 ** 2)),
    memorySwapBytes: hc.MemorySwap || 0,
    swapMb: hc.MemorySwap > 0 && hc.Memory ? Math.max(0, Math.round((hc.MemorySwap - hc.Memory) / (1024 ** 2))) : 0,
    shmMb: Math.round((hc.ShmSize || 0) / (1024 ** 2)),
    hostPort,
  };
}

async function tickWorkspace(w) {
  const ins = await inspectContainer(w.name);
  if (!ins.exists) {
    // adopt a pre-Phase-A legacy container for the default workspace
    if (w.id === DEFAULT_WORKSPACE && !w.legacyChecked) {
      w.legacyChecked = true;
      const legacy = await inspectContainer("winkit-vm");
      if (legacy.exists) w.legacyPresent = true;
    }
    if (w.vm === "running" || w.vm === "paused") w.vm = "off";
    return;
  }
  w.vncHostPort = ins.hostPort || w.vncHostPort;
  if (ins.running && ins.paused) {
    w.vm = "paused";
  } else if (ins.running) {
    w.cpus = ins.cpus || caps.engineNcpu;
    if (w.vm !== "starting") w.vm = "running";
    const s = await run("docker", ["stats", "--no-stream", "--format", "{{json .}}", w.name], { timeout: 15000 });
    if (s.ok && s.out) {
      try {
        const j = JSON.parse(s.out.split("\n")[0]);
        const [mu, ml] = String(j.MemUsage).split("/");
        const [rx, tx] = String(j.NetIO).split("/");
        w.stats.cpu = Math.round((parseFloat(j.CPUPerc) / Math.max(1, w.cpus)) * 10) / 10;
        w.stats.memUsed = bytes(mu);
        w.stats.memLimit = bytes(ml);
        w.stats.netRx = bytes(rx);
        w.stats.netTx = bytes(tx);
      } catch (e) { logCatch("b2:tickWorkspace", e); }
    }
    if (Date.now() - w.lastDisk > 15000) {
      w.lastDisk = Date.now();
      const d = await run("docker", ["exec", w.name, "df", "-Pk", "/workspace"]);
      const row = d.out.split("\n")[1];
      if (row) { const p = row.split(/\s+/); w.stats.diskTotal = Number(p[1]) * 1024; w.stats.diskUsed = Number(p[2]) * 1024; }
      // Workspace quota guard (throttled to every 30 s per workspace).
      const now = Date.now();
      if (!w.quotaCheckedAt || now - w.quotaCheckedAt > 30_000) {
        w.quotaCheckedAt = now;
        enforceWorkspaceQuota(w).catch((e) => { logCatch("b2:tickWorkspace", e); });
      }
    }
  } else if (w.vm === "running" || w.vm === "paused") {
    w.vm = "off";
  }
}

async function tick() {
  try {
    const v = await run("docker", ["version", "--format", "{{.Server.Version}}"], { timeout: 8000 });
    state.docker = v.ok && !!v.out;
    state.dockerError = v.ok ? "" : /ENOENT|not found/i.test(v.err) ? "Docker not installed" : "Docker not running";
    if (state.docker) { if (dockerRuntime.status !== "running") dockerRuntime.status = "running"; dockerRuntime.error = ""; }
    else if (dockerRuntime.status === "running") dockerRuntime.status = "stopped";
    if (dockerRuntime.provider === "unknown") dockerRuntime.provider = detectDockerProvider();
    if (state.docker) {
      state.image = (await run("docker", ["image", "inspect", IMAGE])).ok;
      for (const w of workspaces.values()) await tickWorkspace(w);
    } else {
      state.image = false;
      for (const w of workspaces.values()) if (w.vm === "running" || w.vm === "paused") w.vm = "off";
    }
  } catch (e) { logCatch("b2:tick", e); }
  setTimeout(tick, 1500);
}

/* ───────────────────────── 07: idle sweeper ───────────────────────── */

async function sweepIdle() {
  for (const w of workspaces.values()) {
    if (w.busy) continue;
    // Admin workspace container is persistent: idle-pause only, never idle-stop.
    const action = adminIdleAction(
      idleAction({ state: w.vm, idleMs: Date.now() - w.lastActivity, runActive: !!w.run, autonomousActive: autonomousActiveFor(w.id) }),
      isAdminWorkspace(w.id),
      w.vm,
    );
    if (!action) continue;
    try {
      await vmLock.run(w.id, async () => {
        if (action === "pause") {
          const r = await run("docker", ["pause", w.name]);
          if (r.ok) { w.vm = "paused"; emitWorkspace(w, { type: "winkit", event: "vm-idle", action: "pause" }); }
        } else {
          stopRun(w);
          const r = await run("docker", ["stop", "-t", "5", w.name]);
          if (r.ok) { w.vm = "off"; releaseHostedSlot(w.id); emitWorkspace(w, { type: "winkit", event: "vm-idle", action: "stop" }); }
        }
      });
    } catch (e) { logCatch("b2:sweepIdle", e); }
  }
}

/** Resume a paused VM before use. */
async function ensureAwake(w) {
  touch(w);
  if (w.vm !== "paused") return;
  if (w.quotaPaused) {
    // Quota-paused VMs stay paused until the workspace is back under its disk cap.
    const q = checkWorkspaceQuota(w);
    w.diskQuota = q;
    if (q.exceeded) return;
    w.quotaPaused = false;
    state.vmError = "";
  }
  const r = await run("docker", ["unpause", w.name]);
  if (r.ok) w.vm = "running";
}

/* ───────────────────────── 01: thermal polling ───────────────────────── */

async function readThrottled() {
  if (process.platform === "darwin") {
    const r = await run("pmset", ["-g", "therm"], { timeout: 5000 });
    if (!r.ok) return null;
    const m = r.out.match(/CPU_Speed_Limit\s*=\s*(\d+)/);
    return m ? Number(m[1]) < 100 : false;
  }
  if (process.platform === "linux") {
    try {
      // Intel/AMD report package throttle counts; an increase between samples means throttling occurred.
      const base = "/sys/devices/system/cpu";
      let total = 0, found = false;
      for (const cpu of fs.readdirSync(base)) {
        const f = path.join(base, cpu, "thermal_throttle", "package_throttle_count");
        if (!fs.existsSync(f)) continue;
        found = true;
        total += Number(fs.readFileSync(f, "utf8").trim()) || 0;
      }
      if (!found) return null;
      const prev = readThrottled.prev;
      readThrottled.prev = total;
      return prev === undefined ? false : total > prev;
    } catch {
      return null;
    }
  }
  return null;
}

async function thermalPoll() {
  try {
    const throttled = await readThrottled();
    for (const w of workspaces.values()) {
      if (w.vm !== "running" || !w.applied || w.busy || w.applied.thermalPolicy === "off") continue;
      const change = w.thermal.sample(throttled, w.applied.cpus);
      if (!change) continue;
      const r = await run("docker", ["update", "--cpus", String(change.cpus), w.name]);
      if (r.ok) emitWorkspace(w, { type: "winkit", event: "thermal", direction: change.direction, cpus: change.cpus });
    }
  } catch (e) { logCatch("b2:thermalPoll", e); }
  setTimeout(thermalPoll, 10_000);
}

function emitWorkspace(w, ev) {
  for (const fn of w.listeners) {
    try { fn(ev); } catch (e) { logCatch("b1:emitWorkspace", e); }
  }
}

/* ───────────────────────── 07: secret proxy listeners ───────────────────────── */

const secretHandlerFor = (w) =>
  createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: w.proxyToken, ...(w.secrets || {}) }),
    translator: (req, res, subPath) => handleTranslatorRequest(req, res, subPath, w),
    takeNudges: () => {
      const nudges = w.pendingNudges || [];
      w.pendingNudges = [];
      return nudges;
    },
    log: (m) => console.error(m),
  });

function allowContainerAccess(file, mode) {
  try { fs.chownSync(file, 1000, 1000); } catch (e) { logCatch("b1:allowContainerAccess", e); }
  try { fs.chmodSync(file, mode); } catch (e) { logCatch("b1:allowContainerAccess", e); }
}

async function startSecretProxy(w) {
  if (w.proxyServer) return;
  const server = http.createServer((req, res) => {
    secretHandlerFor(w)(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  server.on("clientError", (_e, socket) => socket.destroy());
  const useSocket = process.platform === "linux" && !detectWsl(process.platform, (() => { try { return fs.readFileSync("/proc/version", "utf8"); } catch { return ""; } })());
  if (useSocket) {
    try { fs.unlinkSync(w.socket); } catch (e) { logCatch("b1:startSecretProxy", e); }
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(w.socket, resolve);
    });
    allowContainerAccess(w.runDir, 0o700);
    allowContainerAccess(w.socket, 0o600);
    w.proxyTransport = "unix";
  } else {
    // macOS / Windows (and WSL2 Docker Desktop): per-workspace loopback port, reached via host.docker.internal.
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    w.proxyPort = server.address().port;
    w.proxyTransport = "tcp";
    writeSecretProxyPort(w);
  }
  // The in-VM bridge authenticates with this token; after a daemon restart it must be refreshed
  // even when the container is already running (w.proxyToken is regenerated per daemon process).
  writeRuntimeFiles(w, { vnc: false });
  w.proxyServer = server;
}

/** Persists the live TCP proxy port for the in-VM bridge (read per request, 0400 for the VM user). */
/**
 * Writes a 0400 runtime file atomically: the new content goes to a temp file in the same directory,
 * is chmod'ed, then renameSync() replaces the old file. rename() needs write permission on the
 * directory, not on the existing 0400 file, so repeated VM starts / daemon restarts never fail with
 * EACCES (the old in-place writeFileSync could not reopen a read-only vnc.pass / proxy-token /
 * secret-proxy.port). A pre-existing symlink at the target is replaced, never followed.
 */
export function writeReadOnlyFileAtomic(file, data, mode = 0o400) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, "." + path.basename(file) + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp");
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    try { fs.chmodSync(tmp, mode); } catch (e) { logCatch("b1:writeReadOnlyFileAtomic", e); }
    allowContainerAccess(tmp, mode);
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      // Windows cannot rename over some locked/read-only targets: drop the old file and retry.
      try { fs.rmSync(file, { force: true }); } catch (e) { logCatch("b1:writeReadOnlyFileAtomic", e); }
      fs.renameSync(tmp, file);
    }
    allowContainerAccess(file, mode);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { logCatch("b1:writeReadOnlyFileAtomic", e); }
  }
  return file;
}

function writeSecretProxyPort(w) {
  const file = path.join(w.runDir, "secret-proxy.port");
  try {
    ensurePrivateDir(w.runDir);
    writeReadOnlyFileAtomic(file, String(w.proxyPort) + "\n", 0o400);
  } catch (e) { logCatch("b1:writeSecretProxyPort", e); }
}

function writeRuntimeFiles(w, { vnc = true } = {}) {
  ensurePrivateDir(w.runDir);
  const files = [
    [path.join(w.runDir, "proxy-token"), w.proxyToken + "\n"],
  ];
  // The VNC password file is only written when the container is created: Xtigervnc loads it once,
  // so rewriting it for an existing container would desync the viewer from the running server.
  if (vnc) {
    if (!w.vncPassword) w.vncPassword = loadOrCreateVncPassword(w.runDir);
    files.unshift([w.vncPass, vncPasswordFile(w.vncPassword)]);
  }
  for (const [file, data] of files) {
    writeReadOnlyFileAtomic(file, data, 0o400);
  }
}
export { writeRuntimeFiles };

/* ───────────────────────── host runtime: auto-start Docker/Colima + host-fitted defaults ───────────────────────── */

const hostNumber = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Host CPU/RAM as seen by the recommendation logic (WINKIT_HOST_CORES / WINKIT_HOST_MEM_GB override for tests). */
export function hostResources(overrides = {}) {
  return {
    platform: overrides.platform || process.env.WINKIT_HOST_PLATFORM || process.platform,
    hostCores: Math.max(1, Math.floor(hostNumber(overrides.hostCores) || hostNumber(process.env.WINKIT_HOST_CORES) || os.cpus().length || 1)),
    hostMemGb: Math.max(1, hostNumber(overrides.hostMemGb) || hostNumber(process.env.WINKIT_HOST_MEM_GB) || os.totalmem() / GIB),
  };
}

/**
 * VM size presets for the one-click Local VM launcher.
 * Light 2 CPU / 2 GB / 10 GB disk, Recommended 4 / 4 / 20, Heavy 6 / 8 / 40.
 */
export const VM_PRESETS = Object.freeze({
  light: Object.freeze({ id: "light", label: "Light", cpus: 2, memGb: 2, diskGb: 10 }),
  recommended: Object.freeze({ id: "recommended", label: "Recommended", cpus: 4, memGb: 4, diskGb: 20 }),
  heavy: Object.freeze({ id: "heavy", label: "Heavy", cpus: 6, memGb: 8, diskGb: 40 }),
  // Full-box hosted Admin VM. Nominal size only: fitVmPreset host-fits it to the
  // daemon's safe compute ceilings so the host OS always keeps headroom.
  admin: Object.freeze({ id: "admin", label: "Admin", cpus: 4, memGb: 16, diskGb: 40 }),
});

/** Clamps a preset to what the host can spare, always leaving CPU/RAM headroom for the OS. */
export function fitVmPreset(presetId, overrides = {}) {
  const preset = VM_PRESETS[presetId] || VM_PRESETS.recommended;
  const { platform, hostCores, hostMemGb } = hostResources(overrides);
  const mac = platform === "darwin";
  const cpuCeiling = hostCores >= 4 ? Math.max(2, hostCores - 2) : hostCores;
  const reserveGb = mac ? Math.max(2, Math.min(4, hostMemGb * 0.25)) : hostMemGb > 16 ? 4 : Math.min(2, hostMemGb / 2);
  const memCeiling = Math.max(1, Math.floor((hostMemGb - reserveGb) * 2) / 2);
  let cpus = Math.max(1, Math.min(preset.cpus, cpuCeiling, hostCores));
  let memGb = Math.max(1, Math.min(preset.memGb, memCeiling));
  if (preset.id === "admin") {
    // The Admin VM is the only tenant on the hosted box, so it may use the full
    // safe envelope (not the conservative one-click launcher ceilings) — but
    // never beyond computeCeilings' safe CPU/RAM reserves. On a 4 vCPU / 23 GiB
    // host that fits to 3 vCPU / 16 GiB, leaving 1 core + ~7 GiB for the OS.
    const ceilings = computeCeilings({
      hostCores,
      hostMemGb,
      engineNcpu: hostCores,
      engineMemGb: hostMemGb,
      vmBacked: platform === "darwin" || platform === "win32",
      platform,
    });
    cpus = Math.max(1, Math.min(preset.cpus, ceilings.safeCpus));
    memGb = Math.max(1, Math.min(preset.memGb, ceilings.safeMemGb));
  }
  let diskGb = preset.diskGb;
  const hostDiskGb = hostNumber(overrides.hostDiskGb) || hostNumber(process.env.WINKIT_HOST_DISK_GB) || hostFreeDiskGb();
  if (hostDiskGb) diskGb = Math.max(5, Math.min(diskGb, Math.floor(hostDiskGb * 0.5)));
  return { id: preset.id, label: preset.label, cpus, memGb, diskGb, hostCores, hostMemGb: Math.round(hostMemGb * 10) / 10, platform };
}

/** Free space on the filesystem holding the Winkit home (GiB), or null when unknown. */
function hostFreeDiskGb() {
  try {
    const st = fs.statfsSync(fs.existsSync(HOME) ? HOME : os.homedir());
    const free = Number(st.bavail) * Number(st.bsize);
    return free > 0 ? free / GIB : null;
  } catch { return null; }
}

/**
 * Sensible VM/runtime defaults fitted to the host: the Recommended preset (4 CPU / 4 GB RAM /
 * 20 GB disk), scaled down only when the host is too small. Never grabs most of the host's RAM/CPU.
 */
export function computeRecommendedResources(overrides = {}) {
  const fit = fitVmPreset("recommended", overrides);
  const { cpus, memGb, diskGb, hostCores, hostMemGb, platform } = fit;
  const hostName = platform === "darwin" ? "Mac" : platform === "win32" ? "PC" : "host";
  const scaled = cpus < 4 || memGb < 4 || diskGb < 20 ? ", scaled down to fit" : "";
  const reason = cpus + " vCPU / " + memGb + " GiB / " + diskGb + " GB disk recommended for your " + hostName + " (" + hostCores + " cores, " + Math.round(hostMemGb) + " GiB)" + scaled;
  return { cpus, memGb, diskGb, hostCores, hostMemGb, platform, reason };
}

/** All three presets fitted to the host, for the one-click launcher. */
export function vmPresetChoices(overrides = {}) {
  return ["light", "recommended", "heavy"].map((id) => {
    const f = fitVmPreset(id, overrides);
    return { id: f.id, label: f.label, cpus: f.cpus, memGb: f.memGb, diskGb: f.diskGb };
  });
}

/** Normalizes a workspace disk cap (GB). Defaults to the recommended 20 GB. */
export function normalizeDiskGb(value, fallback = VM_PRESETS.recommended.diskGb) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(500, Math.max(5, n)) * 2) / 2;
}

const dockerRuntime = {
  provider: "unknown",
  status: "stopped",
  // WINKIT_NO_AUTO_DOCKER=1 disables automatic Docker startup entirely (boot and on demand).
  autoStart: process.env.WINKIT_NO_AUTO_DOCKER !== "1",
  // WINKIT_DEFER_DOCKER_START=1 keeps the daemon lightweight on boot: Docker/Colima is only started
  // when a Local VM session actually asks for it (/vm/start, /vm/resources or /docker/start).
  deferBootStart: process.env.WINKIT_DEFER_DOCKER_START === "1",
  error: "",
  log: [],
};
let dockerStartInFlight = null;
let dockerProviderCheckedAt = 0;

const runtimeLog = (line) => {
  const text = String(line || "").trim();
  if (text) dockerRuntime.log = [...dockerRuntime.log.slice(-39), text];
};

function findOnPath(bin, envPath = process.env.PATH || "") {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd"] : [""];
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  if (process.platform === "darwin") dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, bin + ext);
      try { fs.accessSync(full, fs.constants.X_OK); return full; } catch {}
    }
  }
  return "";
}

function macAppPath(name) {
  return ["/Applications", path.join(os.homedir(), "Applications")].map((r) => path.join(r, name)).find((p) => fs.existsSync(p)) || "";
}

/** Which Docker runtime is installed: colima | orbstack | docker-desktop | systemd | unknown. */
export function detectDockerProvider({ platform = process.platform, envPath } = {}) {
  if (findOnPath("colima", envPath)) return "colima";
  if (platform === "darwin") {
    if (macAppPath("OrbStack.app")) return "orbstack";
    if (macAppPath("Docker.app")) return "docker-desktop";
    return "unknown";
  }
  if (platform === "linux") return findOnPath("systemctl", envPath) || fs.existsSync("/run/systemd/system") ? "systemd" : "unknown";
  if (platform === "win32") return "docker-desktop";
  return "unknown";
}

async function dockerReachable(timeout = 6000) {
  const r = await run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout });
  return r.ok && !!r.out;
}

export function dockerRuntimeState() {
  return {
    provider: dockerRuntime.provider,
    status: dockerRuntime.status,
    autoStart: dockerRuntime.autoStart,
    deferredOnBoot: dockerRuntime.deferBootStart,
    ...(dockerRuntime.error ? { error: dockerRuntime.error } : {}),
    log: [...dockerRuntime.log],
  };
}

/** Extra GB on top of the workspace disk cap for the Colima VM disk (image layers, Docker data). */
const COLIMA_DISK_HEADROOM_GB = 10;

/** Splits WINKIT_COLIMA_ARGS on whitespace, honouring simple quotes. */
export function splitArgs(s) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || "")))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function spawnLogged(cmd, args, onLog, { timeoutMs = 10 * 60_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ ok: false, code: -1, err: String(e && e.message ? e.message : e) });
    }
    let tail = "";
    let errTail = "";
    const feed = (d) => {
      tail += d.toString();
      const parts = tail.split(/\r?\n/);
      tail = parts.pop() || "";
      for (const l of parts) onLog(l);
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", (d) => { errTail = (errTail + d.toString()).slice(-2000); feed(d); });
    const timer = setTimeout(() => { try { child.kill("SIGTERM"); } catch (e) { logCatch("b1:feed", e); } }, timeoutMs);
    timer.unref?.();
    child.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, code: -1, err: String(e && e.message ? e.message : e) }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (tail.trim()) onLog(tail);
      resolve({ ok: code === 0, code, err: errTail.trim() });
    });
  });
}

const PROVIDER_LABEL = { colima: "Colima", orbstack: "OrbStack", "docker-desktop": "Docker Desktop", systemd: "Docker", unknown: "Docker" };

async function startDockerRuntime({ cpus, memGb, onLog, timeoutMs }) {
  const provider = detectDockerProvider();
  dockerRuntime.provider = provider;
  const platform = process.platform;
  const rec = computeRecommendedResources();
  const pick = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
  const wantCpus = Math.max(1, Math.round(pick(cpus, rec.cpus)));
  const wantMem = Math.max(1, Math.round(pick(memGb, rec.memGb)));
  const fitted = !(Number(cpus) > 0) && !(Number(memGb) > 0);
  const hostLabel = platform === "darwin" ? "Mac" : "machine";

  let launch;
  if (provider === "colima") {
    onLog("Starting Colima (" + wantCpus + " vCPU, " + wantMem + " GiB" + (fitted ? " fitted to your " + hostLabel : "") + ")...");
    const extra = splitArgs(process.env.WINKIT_COLIMA_ARGS);
    const diskArgs = extra.includes("--disk") ? [] : ["--disk", String(normalizeDiskGb(rec.diskGb) + COLIMA_DISK_HEADROOM_GB)];
    onLog("Colima disk cap: " + (diskArgs[1] || "from WINKIT_COLIMA_ARGS") + " GB");
    launch = () => spawnLogged("colima", ["start", "--cpu", String(wantCpus), "--memory", String(wantMem), ...diskArgs, ...extra], onLog);
  } else if (platform === "darwin" && (provider === "orbstack" || provider === "docker-desktop")) {
    const app = provider === "orbstack" ? "OrbStack" : "Docker";
    onLog("Starting " + app + " in the background...");
    launch = () => spawnLogged("open", ["-g", "-a", app], onLog, { timeoutMs: 30_000 });
  } else if (platform === "linux" && provider === "systemd") {
    onLog("Starting the Docker service...");
    launch = async () => {
      const direct = await spawnLogged("systemctl", ["start", "docker"], onLog, { timeoutMs: 60_000 });
      if (direct.ok) return direct;
      if (typeof process.getuid === "function" && process.getuid() !== 0 && findOnPath("sudo")) {
        onLog("Retrying with sudo -n systemctl start docker");
        return spawnLogged("sudo", ["-n", "systemctl", "start", "docker"], onLog, { timeoutMs: 60_000 });
      }
      return direct;
    };
  } else if (platform === "win32") {
    const exe = ["C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"].find((p) => fs.existsSync(p));
    if (exe) {
      onLog("Starting Docker Desktop in the background...");
      launch = async () => {
        const child = spawn(exe, [], { detached: true, stdio: "ignore" });
        child.on("error", () => {});
        child.unref();
        return { ok: true };
      };
    }
  }
  if (!launch) {
    dockerRuntime.status = "unavailable";
    dockerRuntime.error = "No Docker runtime found that Winkit can start (install Colima, OrbStack or Docker Desktop)";
    onLog(dockerRuntime.error);
    return { ok: false, error: dockerRuntime.error };
  }

  dockerRuntime.status = "starting";
  dockerRuntime.error = "";
  const started = Date.now();
  const launched = await launch();
  if (!launched.ok && provider === "colima") {
    // Colima exits non-zero when it is already running; polling decides readiness.
    onLog("colima start exited with code " + launched.code + (launched.err ? ": " + launched.err.split("\n").slice(-1)[0] : ""));
  } else if (!launched.ok) {
    dockerRuntime.status = "stopped";
    dockerRuntime.error = PROVIDER_LABEL[provider] + " could not be started" + (launched.err ? ": " + launched.err.split("\n").slice(-1)[0] : "");
    onLog(dockerRuntime.error);
    return { ok: false, error: dockerRuntime.error };
  }

  const deadline = started + timeoutMs;
  let lastNote = 0;
  while (Date.now() < deadline) {
    if (await dockerReachable(5000)) {
      dockerRuntime.status = "running";
      caps.checkedAt = 0;
      onLog(PROVIDER_LABEL[provider] + " is ready (" + Math.round((Date.now() - started) / 1000) + "s)");
      return { ok: true, provider };
    }
    if (Date.now() - lastNote > 10_000) {
      lastNote = Date.now();
      onLog("Waiting for Docker (" + PROVIDER_LABEL[provider] + ")...");
    }
    await sleep(750);
  }
  dockerRuntime.status = "stopped";
  dockerRuntime.error = PROVIDER_LABEL[provider] + " did not become ready within " + Math.round(timeoutMs / 1000) + "s";
  onLog(dockerRuntime.error);
  return { ok: false, error: dockerRuntime.error };
}

/**
 * Idempotent, serialized Docker runtime startup. Returns immediately when `docker info` succeeds.
 * Concurrent callers share the single in-flight start and receive its progress lines.
 */
export function ensureDockerRunning({ cpus, memGb, onLog = () => {}, timeoutMs = Number(process.env.WINKIT_DOCKER_START_TIMEOUT_MS) || 90_000 } = {}) {
  if (dockerStartInFlight) {
    dockerStartInFlight.listeners.add(onLog);
    return dockerStartInFlight.promise;
  }
  const listeners = new Set([onLog]);
  const emit = (line) => { runtimeLog(line); for (const l of listeners) { try { l(line); } catch (e) { logCatch("b1:ensureDockerRunning", e); } } };
  const promise = (async () => {
    if (await dockerReachable()) {
      dockerRuntime.status = "running";
      dockerRuntime.error = "";
      if (dockerRuntime.provider === "unknown" || Date.now() - dockerProviderCheckedAt > 60_000) {
        dockerRuntime.provider = detectDockerProvider();
        dockerProviderCheckedAt = Date.now();
      }
      return { ok: true, alreadyRunning: true, provider: dockerRuntime.provider };
    }
    if (!dockerRuntime.autoStart) {
      dockerRuntime.status = "stopped";
      dockerRuntime.provider = detectDockerProvider();
      return { ok: false, error: "Docker is not running (automatic startup disabled)" };
    }
    return startDockerRuntime({ cpus, memGb, onLog: emit, timeoutMs });
  })().finally(() => { dockerStartInFlight = null; });
  dockerStartInFlight = { promise, listeners };
  return promise;
}

/** Starts Docker in the background on daemon boot (skipped with WINKIT_NO_AUTO_DOCKER=1 or WINKIT_DEFER_DOCKER_START=1). */
function autoStartDockerOnBoot() {
  if (!dockerRuntime.autoStart || dockerRuntime.deferBootStart) return;
  ensureDockerRunning({ onLog: (l) => console.log("  [docker] " + l) })
    .then((r) => { if (!r.ok && r.error) console.log("  [docker] " + r.error); })
    .catch((e) => { dockerRuntime.error = String(e); });
}

function wantsAutoCompute(body = {}) {
  const c = body.compute && typeof body.compute === "object" ? body.compute : body;
  return c.auto === true || c.computeAuto === true;
}

/** Ensures Docker is reachable before a VM lifecycle action, streaming startup progress to the UI. */
async function ensureDockerForVm(body, send) {
  if (await dockerReachable(8000)) return;
  const req = computeRequest(body || {});
  const auto = wantsAutoCompute(body || {});
  send({ type: "log", line: "Docker is not running; starting it automatically..." });
  const r = await ensureDockerRunning({
    cpus: auto ? undefined : req.cpus,
    memGb: auto ? undefined : req.memGb,
    onLog: (line) => send({ type: "log", line }),
  });
  if (!r.ok) {
    const installed = (await run("docker", ["--version"], { timeout: 5000 })).ok || detectDockerProvider() !== "unknown";
    throw new HttpError(503, r.error || (installed ? "Docker not running" : "Docker not installed"));
  }
  state.docker = true;
  state.dockerError = "";
}


/* ───────────────────────── VM lifecycle ───────────────────────── */

function buildImage(onLine) {
  return new Promise((resolve) => {
    const p = spawn("docker", ["build", "--progress=plain", "-t", IMAGE, CTX]);
    let tail = "";
    const feed = (d) => {
      tail += d.toString();
      const parts = tail.split("\n");
      tail = parts.pop() || "";
      for (const l of parts) { const t = l.replace(/^#\d+\s+[\d.]+\s*/, "").trim(); if (t) onLine(t); }
    };
    p.stdout.on("data", feed);
    p.stderr.on("data", feed);
    p.on("error", (e) => { onLine(String(e)); resolve(false); });
    p.on("close", (c) => resolve(c === 0));
  });
}

/**
 * Pulls the prebuilt multi-arch winkit-desktop image from GHCR and tags it with the local
 * content hash. Returns false when unavailable (offline, private registry, unknown hash) so the
 * caller falls back to the local build.
 */
async function pullPrebuiltImage(onLine) {
  if (process.env.WINKIT_NO_PREBUILT_VM_IMAGE === "1") return false;
  const ref = prebuiltImageRef(IMAGE);
  onLine("Pulling prebuilt VM image " + ref + " (multi-arch)");
  const r = await run("docker", ["pull", ref], { timeout: 30 * 60 * 1000 });
  if (!r.ok) {
    onLine("Prebuilt image unavailable; building the VM image locally");
    return false;
  }
  const t = await run("docker", ["tag", ref, IMAGE]);
  return t.ok;
}

async function waitScreen(w) {
  for (let i = 0; i < 120; i++) {
    const ins = await inspectContainer(w.name);
    if (ins.exists && ins.hostPort) {
      w.vncHostPort = ins.hostPort;
      try {
        const r = await fetch("http://127.0.0.1:" + ins.hostPort + "/vnc.html", { signal: AbortSignal.timeout(2000) });
        if (r.ok) return true;
      } catch (e) { logCatch("b2:waitScreen", e); }
    }
    if (ins.exists && !ins.running && i > 4) return false;
    await sleep(500);
  }
  return false;
}

function writeSeccomp() {
  atomicWrite(SECCOMP_FILE, JSON.stringify(seccompProfile(), null, 2));
  return SECCOMP_FILE;
}

/**
 * Workspace disk quota guard. Bind-mounted workspace + home directories live on the host disk, so
 * the daemon measures them and pauses the VM when they exceed the workspace disk cap. This keeps a
 * runaway build/download inside the VM from filling the host SSD even when the Docker storage
 * driver cannot enforce a per-container size.
 */
export function directorySizeBytes(dir, { maxEntries = 200_000 } = {}) {
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++seen > maxEntries) return total;
      const full = path.join(cur, e.name);
      try {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) stack.push(full);
        else if (e.isFile()) total += fs.lstatSync(full).size;
      } catch (e) { logCatch("b2:directorySizeBytes", e); }
    }
  }
  return total;
}

export function workspaceDiskUsage(w) {
  return directorySizeBytes(w.work) + directorySizeBytes(w.homeDir);
}

export function diskCapFor(w) {
  return normalizeDiskGb(w && w.applied && w.applied.diskGb, computeRecommendedResources().diskGb);
}

export function checkWorkspaceQuota(w, { usedBytes = workspaceDiskUsage(w), diskGb = diskCapFor(w) } = {}) {
  const capBytes = diskGb * GIB;
  return { diskGb, usedBytes, capBytes, exceeded: usedBytes > capBytes, usedPct: Math.round((usedBytes / capBytes) * 1000) / 10 };
}

const quotaState = new WeakMap();
async function enforceWorkspaceQuota(w) {
  if (!w || w.quotaPaused) return;
  const q = checkWorkspaceQuota(w);
  w.diskQuota = q;
  if (!q.exceeded) return;
  const ins = await inspectContainer(w.name).catch((e) => { logCatch("b2:enforceWorkspaceQuota", e); return null; });
  if (!ins || !ins.running) return;
  const r = await run("docker", ["pause", w.name], { timeout: 15000 });
  if (r.ok) {
    w.quotaPaused = true;
    quotaState.set(w, q);
    state.vmError = "Workspace disk cap reached (" + (q.usedBytes / GIB).toFixed(1) + " / " + q.diskGb + " GB); VM paused to protect the host disk";
  }
}

/** Normalizes request compute settings (accepts legacy { cpus, memGb }). */
function computeRequest(body = {}) {
  const c = body.compute && typeof body.compute === "object" ? body.compute : body;
  const out = {};
  for (const k of ["cpus", "memGb", "diskGb", "swapGb", "shmMb", "gpuMode", "gpuDeviceIds", "gpuStrict", "computeBackend", "hostSidecarUrl", "sidecarMemReserveGb", "thermalPolicy", "allowUnsafeLimits"]) {
    if (c[k] !== undefined) out[k] = c[k];
  }
  if (wantsAutoCompute(body)) {
    const rec = computeRecommendedResources();
    out.cpus = rec.cpus;
    out.memGb = rec.memGb;
    if (c.diskGb === undefined) out.diskGb = rec.diskGb;
    out.auto = true;
  }
  return out;
}

export function desiredSpec(w, req, gpu) {
  const applied = clampCompute(req, { ...caps, });
  applied.diskGb = normalizeDiskGb(req.diskGb, computeRecommendedResources().diskGb);
  const spec = immutableSpec({ image: IMAGE, shmMb: applied.shmMb, gpuBackend: gpu.backend, gpuArgs: gpu.args, hardening: "phase-a-v1" });
  return { applied, spec, hash: immutableHash(spec) };
}

export function createArgs(w, applied, gpu, hash, extraLabels = []) {
  const args = ["run", "-d", "--name", w.name, "--init", ...hardeningArgs({ seccompFile: SECCOMP_FILE })];
  args.push("--cpus", String(applied.cpus), "--memory", applied.memGb * 1024 + "m");
  args.push("--memory-reservation", applied.memoryReservationMb + "m");
  if (caps.swapLimit) args.push("--memory-swap", applied.memorySwapMb + "m");
  args.push("--shm-size", applied.shmMb + "m");
  args.push("-p", "127.0.0.1::6080");
  args.push("-v", w.work + ":/workspace");
  args.push("-v", w.homeDir + ":/home/winkit");
  args.push("-v", w.runDir + ":/run/winkit");
  args.push("--tmpfs", "/home/winkit/.cache:rw,nosuid,nodev,size=512m,uid=1000,gid=1000");
  if (w.proxyTransport === "tcp") {
    args.push("--add-host", "host.docker.internal:host-gateway");
    args.push("-e", "WINKIT_SECRET_PROXY_PORT=" + w.proxyPort);
  }
  args.push(...gpu.args);
  for (const [k, v] of Object.entries(gpu.env || {})) args.push("-e", k + "=" + v);
  args.push("--label", "com.winkit.workspace=" + w.id);
  args.push("--label", "com.winkit.compute.immutable-hash=" + hash);
  args.push("--label", "com.winkit.compute.gpu-backend=" + gpu.backend);
  for (const label of extraLabels) args.push("--label", label);
  args.push(IMAGE);
  return args;
}

/** Hot-update mutable limits. Retries with --memory-swap -1 when older engines reject raising memory above the old swap ceiling. */
export async function hotUpdate(name, applied, { swapLimit = true, runner = run } = {}) {
  const base = ["update", "--cpus", String(applied.cpus), "--memory", applied.memGb * 1024 + "m", "--memory-reservation", applied.memoryReservationMb + "m"];
  const args = swapLimit ? [...base, "--memory-swap", applied.memorySwapMb + "m", name] : [...base, name];
  let r = await runner("docker", args);
  if (!r.ok && swapLimit && /memory-swap|memoryswap|swap/i.test(r.err)) {
    const relax = await runner("docker", ["update", "--memory-swap", "-1", name]);
    if (relax.ok) r = await runner("docker", args);
  }
  return r;
}

async function removeContainer(w) {
  stopRun(w);
  await run("docker", ["rm", "-f", w.name]);
}

function emptyDir(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}

/** Clears the dirs selected by ephemeralResetPlan; bind mounts stay valid. */
export async function resetWorkspaceState(w, plan) {
  if (plan.home) {
    emptyDir(w.homeDir);
    ensurePrivateDir(w.homeDir);
  }
  if (plan.work) {
    emptyDir(w.work);
    ensurePrivateDir(w.work);
    ensurePrivateDir(path.join(w.work, "uploads"));
  }
}

/**
 * Reconciles the workspace VM with requested compute settings.
 * Returns { action, applied, notes, gpu } or throws HttpError.
 */
async function reconcileVm(w, body, send) {
  await detectCapabilities();
  const req = computeRequest(body);
  let gpu = planGpu(gpuHw, req);
  if (gpu.backend === "error") throw new HttpError(422, gpu.fallbackReason || "requested GPU unavailable");
  if (gpu.fallbackReason) send({ type: "fallback", message: gpu.fallbackReason });
  let { applied, hash } = desiredSpec(w, req, gpu);
  let gpuFallback = null;
  for (const n of applied.notes) send({ type: "clamped", message: n });

  let existing = await inspectContainer(w.name);
  if (!existing.exists && w.id === DEFAULT_WORKSPACE) {
    const legacy = await inspectContainer("winkit-vm");
    if (legacy.exists) {
      // Legacy unhardened container: remove it; the workspace bind mount keeps all files.
      send({ type: "log", line: "Replacing legacy winkit-vm container with hardened " + w.name });
      await run("docker", ["rm", "-f", "winkit-vm"]);
    }
  }
  const desired = { immutableHash: hash, image: IMAGE, cpus: applied.cpus, memMb: Math.round(applied.memGb * 1024), swapMb: caps.swapLimit ? Math.round(applied.swapGb * 1024) : undefined };
  let plan = lifecyclePlan(existing, desired);
  if (plan.action === "create") {
    // Warm standby pool (hosted mode): adopt a pre-booted desktop when spec and
    // workspace freshness allow; any miss falls through to the cold-create path below.
    const claimed = await claimPoolContainer(w, { hash }).catch((e) => { logCatch("b2:reconcileVm", e); return null; });
    if (claimed) {
      send({ type: "log", line: "Claimed warm standby VM (pool slot " + claimed.slot + ") in " + claimed.latencyMs + "ms" });
      existing = await inspectContainer(w.name);
      plan = lifecyclePlan(existing, desired);
    }
  }
  let fellBack = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (plan.action === "recreate") {
      send({ type: "log", line: "Recreating VM: " + plan.reasons.join(", ") });
      await removeContainer(w);
      existing = { exists: false };
      plan = { action: "create", reasons: [] };
    }
    if (plan.action === "create") {
      await startSecretProxy(w);
      writeRuntimeFiles(w);
      writeSeccomp();
      const r = await run("docker", createArgs(w, applied, gpu, hash), { timeout: 120000 });
      if (!r.ok) {
        if (!fellBack && gpu.backend !== "cpu" && !req.gpuStrict && /gpu|nvidia|dri|dxg|cdi|runtime/i.test(r.err)) {
          fellBack = true;
          ({ gpu, gpuFallback } = fallbackToCpu(gpu));
          // The container is created with CPU args: never label it with the abandoned GPU spec.
          ({ applied, hash } = desiredSpec(w, req, gpu));
          send({ type: "fallback", message: gpuFallback.reason });
          await run("docker", ["rm", "-f", w.name]);
          continue;
        }
        throw new HttpError(500, r.err || "Could not create VM");
      }
    } else {
      await startSecretProxy(w);
      // Existing container: keep the VNC password file that Xtigervnc already loaded.
      writeRuntimeFiles(w, { vnc: false });
      if (existing.paused && w.quotaPaused) {
        const q = checkWorkspaceQuota(w);
        w.diskQuota = q;
        if (q.exceeded) throw new HttpError(507, "Workspace disk cap reached (" + (q.usedBytes / GIB).toFixed(1) + " / " + q.diskGb + " GB). Free space in /workspace, then start the VM again.");
        w.quotaPaused = false;
      }
      if (existing.paused) await run("docker", ["unpause", w.name]);
      if (plan.action === "hot-update" || plan.action === "update-and-start") {
        const r = await hotUpdate(w.name, applied, { swapLimit: caps.swapLimit });
        if (!r.ok) send({ type: "log", line: "Live resource update failed: " + r.err });
      }
      if (!existing.running) {
        const s = await run("docker", ["start", w.name]);
        if (!s.ok) throw new HttpError(500, s.err || "Could not start VM");
      }
    }
    break;
  }
  w.gpuBackend = gpu.backend;
  if (gpuFallback) {
    w.gpuFallback = gpuFallback;
    writeGpuFallback(w, gpuFallback);
  } else if (gpu.backend !== "cpu") {
    w.gpuFallback = null;
    writeGpuFallback(w, null);
  }
  w.applied = { ...applied, gpuBackend: gpu.backend, gpuFallback: w.gpuFallback || null, immutableHash: hash, thermalPolicy: req.thermalPolicy || "auto", request: req };
  w.thermal = new ThermalGovernor();
  return { action: plan.action, applied, gpu };
}

/* ── GPU fallback persistence ── */

const gpuFallbackFile = (w) => path.join(w.runDir, "gpu-fallback.json");

/** Reads the recorded GPU->CPU fallback for a workspace (survives daemon restarts). */
export function readGpuFallback(runDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(runDir, "gpu-fallback.json"), "utf8"));
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

function writeGpuFallback(w, record) {
  try {
    if (!record) {
      fs.rmSync(gpuFallbackFile(w), { force: true });
      return;
    }
    atomicWrite(gpuFallbackFile(w), JSON.stringify(record));
  } catch (e) { logCatch("b2:writeGpuFallback", e); }
}

/**
 * Applies hosted sizing defaults into the start body. The nested compute
 * object is what computeRequest reads, so defaults must land there (with auto
 * cleared, or the Recommended auto-fit would overwrite them); top-level fields
 * are kept in sync for other consumers.
 */
export function applyHostedComputeDefaults(id, body = {}, env = process.env) {
  const defaults = hostedDefaultCompute(id, body, env);
  if (defaults.cpus === undefined) return body;
  const compute = body && typeof body.compute === "object" && body.compute ? body.compute : {};
  return {
    ...body,
    cpus: defaults.cpus,
    memGb: defaults.memGb,
    diskGb: defaults.diskGb,
    compute: { ...compute, cpus: defaults.cpus, memGb: defaults.memGb, diskGb: defaults.diskGb, auto: false },
  };
}

async function vmStart(w, send, body) {
  // Hosted sizing: full-box Admin preset for the admin workspace (Light for
  // legacy opt-out tenants) on auto/no-explicit-size starts. A failed start
  // releases its slot claim.
  body = applyHostedComputeDefaults(w.id, body);
  try {
    return await vmStartInner(w, send, body);
  } catch (e) {
    if (w.vm !== "running" && w.vm !== "paused") releaseHostedSlot(w.id);
    throw e;
  }
}

async function vmStartInner(w, send, body) {
  await ensureDockerForVm(body, send);
  const v = await run("docker", ["version", "--format", "{{.Server.Version}}"], { timeout: 8000 });
  if (!v.ok) throw new HttpError(503, /ENOENT|not found/i.test(v.err) ? "Docker not installed" : "Docker not running");
  const has = (await run("docker", ["image", "inspect", IMAGE])).ok;
  if (!has) {
    w.busy = "build";
    w.vm = "building";
    const logLine = (line) => { w.build = line; send({ type: "log", line }); };
    // Prefer the CI-published multi-arch image; build from scratch only when it cannot be pulled.
    const pulled = await pullPrebuiltImage(logLine);
    if (!pulled) {
      const ok = await buildImage(logLine);
      if (!ok) { w.vm = "off"; throw new HttpError(500, "Image build failed"); }
    }
  }
  w.busy = "start";
  w.vm = "starting";
  w.build = "";
  touch(w);
  let result;
  try {
    result = await reconcileVm(w, body, send);
  } catch (e) {
    // Truthful state after a failed cold create/reconcile: never leave the
    // workspace claiming "starting" forever.
    if (w.vm === "starting" || w.vm === "building") w.vm = "off";
    throw e;
  }
  const up = await waitScreen(w);
  w.vm = up ? "running" : "off";
  if (!up) {
    const logs = await run("docker", ["logs", "--tail", "20", w.name]);
    throw new HttpError(500, "VM did not come up" + (logs.out || logs.err ? ": " + (logs.err || logs.out).split("\n").slice(-3).join(" | ") : ""));
  }
  send({ type: "ready", action: result.action, applied: publicApplied(w), gpuBackend: result.gpu.backend });
}

function publicApplied(w) {
  if (!w.applied) return null;
  const a = w.applied;
  return { cpus: a.cpus, memGb: a.memGb, swapGb: a.swapGb, shmMb: a.shmMb, gpuBackend: a.gpuBackend, gpuFallback: a.gpuFallback ?? null, immutableHash: a.immutableHash };
}

/** 01: telemetry validation — docker inspect limits + in-container cgroup v2 values + OOM state. */
async function readVmTelemetry(w) {
  const ins = await inspectContainer(w.name);
  const out = {
    exists: ins.exists,
    running: !!ins.running,
    paused: !!ins.paused,
    oomKilled: !!ins.oomKilled,
    configured: ins.exists ? { cpus: ins.cpus, memMb: ins.memMb, swapMb: ins.swapMb, shmMb: ins.shmMb, gpuBackend: ins.gpuBackend } : null,
    cgroup: null,
    gpu: null,
    stats: { ...w.stats },
  };
  if (ins.exists && ins.running && !ins.paused) {
    const cg = await run("docker", ["exec", w.name, "sh", "-c", "cat /sys/fs/cgroup/memory.max 2>/dev/null; echo; cat /sys/fs/cgroup/cpu.max 2>/dev/null; echo; cat /sys/fs/cgroup/pids.max 2>/dev/null"], { timeout: 8000 });
    if (cg.ok) {
      const [memMax, cpuMax, pidsMax] = cg.out.split("\n").map((x) => x.trim());
      let cpuQuota = null;
      const m = String(cpuMax || "").match(/^(\d+)\s+(\d+)/);
      if (m) cpuQuota = Number(m[1]) / Number(m[2]);
      out.cgroup = { memoryMaxBytes: memMax === "max" ? null : Number(memMax) || null, cpus: cpuQuota, pidsMax: pidsMax === "max" ? null : Number(pidsMax) || null };
    }
    if (/nvidia/.test(ins.gpuBackend || "")) {
      const n = await run("docker", ["exec", w.name, "nvidia-smi", "--query-gpu=name,memory.used,memory.total", "--format=csv,noheader"], { timeout: 8000 });
      out.gpu = { backend: ins.gpuBackend, visible: n.ok, devices: n.ok ? n.out.split("\n").filter(Boolean) : [] };
    } else {
      out.gpu = { backend: ins.gpuBackend || "cpu" };
    }
  }
  return out;
}

/* ───────────────────────── warm standby pool + admin persistence ─────────────────────────
 *
 * Hosted VPS mode: keep N pre-booted idle containers (Recommended preset by default) so a
 * paid/admin workspace start claims a live desktop instead of cold-creating one.
 *
 * Claim mechanics: bind mounts are fixed at container create and the hardened container
 * cannot rebind them (cap-drop ALL, seccomp blocks mount/unshare), so a pool slot boots
 * with its own slot directories (~/.winkit/pool/slot-<n>/{work,home,run}) mounted at
 * /workspace, /home/winkit, /run/winkit. Claiming renames the container to
 * winkit-vm-<workspace> and renames the slot directories onto the workspace's canonical
 * paths — a bind mount follows the inode, so the running desktop now sees the tenant's
 * real directories and everything stays consistent across daemon restarts. That only
 * works when the workspace directories are still fresh (first connect); a returning
 * tenant with files, or an existing container, takes the normal reconcile path.
 * The VNC password travels with the slot run dir (Xtigervnc loaded it at boot); the
 * secret bridge reads proxy-token / secret-proxy.port per request, so writing the
 * tenant's runtime files after the rename rebinds auth without a restart.
 *
 * Pool containers are named winkit-pool-<n>, labeled com.winkit.pool=1, and never enter
 * the workspaces map, so tenant listings, idle sweeping, and disk quotas never see them.
 * On daemon shutdown they are left running and labeled; the next boot adopts claimable
 * slots (or recycles stale/wrong-spec ones). Setting the pool size to 0 removes them.
 *
 * Admin workspace (WINKIT_ADMIN_WORKSPACE, exact id or "prefix*" namespace): its
 * container is persistent — idle-paused instead of stopped/removed, unpaused on connect
 * via the existing ensureAwake/reconcile paths.
 */

export function poolConfig(env = process.env) {
  const hosted = env.WINKIT_HOSTED === "1";
  const adminOnly = hostedConfig(env).adminOnly;
  const rawSize = env.WINKIT_POOL_SIZE;
  // Admin-only hosted mode has no tenants to warm a desktop for: default the
  // pool off so no RAM idles in tenant containers. Explicit size still wins.
  let size = hosted && !adminOnly ? 2 : 0;
  if (rawSize !== undefined && String(rawSize).trim() !== "") {
    const n = Number(rawSize);
    size = Number.isFinite(n) ? Math.max(0, Math.min(8, Math.floor(n))) : 0;
  }
  // Opt-out hosted tenants run Light, so their warm pool pre-boots Light too;
  // an explicitly enabled admin-only pool pre-boots the Admin preset. Local dev
  // keeps Recommended. An explicit WINKIT_POOL_PRESET always wins.
  const preset = VM_PRESETS[env.WINKIT_POOL_PRESET] ? env.WINKIT_POOL_PRESET : hosted ? (adminOnly ? "admin" : "light") : "recommended";
  const ttlRaw = Number(env.WINKIT_POOL_TTL_MS);
  const ttlMs = Number.isFinite(ttlRaw) && ttlRaw > 0 ? Math.max(60_000, ttlRaw) : 6 * 60 * MINUTE;
  return { hosted, adminOnly, size, preset, ttlMs, adminWorkspace: String(env.WINKIT_ADMIN_WORKSPACE || "").trim() };
}

/** True only for the configured admin workspace id / namespace. Unset env = no admin workspace. */
export function isAdminWorkspace(id, env = process.env) {
  const ns = String((env && env.WINKIT_ADMIN_WORKSPACE) || "").trim();
  return !!ns && isValidWorkspaceId(id) && namespaceAllows(ns, id);
}

/** Admin containers pause when idle and are never idle-stopped; everyone else keeps idleAction. */
export function adminIdleAction(action, isAdmin, vmState) {
  if (!isAdmin || action !== "stop") return action;
  return vmState === "running" ? "pause" : null;
}

/* ───────────────────────── hosted admin-only + legacy free-slot quota ─────────────────────────
 * Hosted VPS (WINKIT_HOSTED=1, sized for the Oracle ARM64 box) is admin-only by
 * default: the admin workspace gets the full-box Admin preset (nominal
 * 4 vCPU / 16 GB / 40 GB, host-fitted to safe ceilings), a persistent
 * /workspace, and idle-pause (never idle-stop); non-admin starts are blocked
 * with 403 hosted_admin_only and everyone else brings their own compute.
 * WINKIT_HOSTED_ADMIN_ONLY=0 restores the legacy tenant mode: Light preset
 * (2 / 2 / 10), 2-slot warm pool, and at most WINKIT_HOSTED_FREE_SLOTS
 * (default 3) non-admin VMs live at once (structured 429 hosted_slots_full).
 *
 * Slot accounting lives here in the daemon (the source of truth for live VMs): a start
 * claims its workspace id synchronously before any await (race-safe in one process),
 * the claim unions with workspaces whose VM is starting/running/paused, and it is
 * released on stop, reset, idle-stop, or a failed start — so slots never leak.
 */

export const HOSTED_ADMIN_ONLY_MESSAGE = "Hosted compute is admin-only — connect your own machine or local VM";

export function hostedConfig(env = process.env) {
  const hosted = env.WINKIT_HOSTED === "1";
  // Admin-only is the hosted default; only an explicit "0" opts back into
  // legacy tenant slots. An explicit "1" also arms the block on a daemon that
  // was not marked hosted, so the gate cannot be lost by a missing flag.
  const adminOnly = env.WINKIT_HOSTED_ADMIN_ONLY === "1" || (hosted && env.WINKIT_HOSTED_ADMIN_ONLY !== "0");
  const raw = env.WINKIT_HOSTED_FREE_SLOTS;
  let freeSlots = 3;
  if (raw !== undefined && String(raw).trim() !== "") {
    const n = Number(raw);
    // Explicit 0 means zero tenant slots (blocked, not exempt); junk keeps the default.
    freeSlots = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 3;
  }
  return { hosted, adminOnly, freeSlots, tenantPreset: "light", adminPreset: "admin" };
}

/** Default preset id for a workspace on the hosted daemon; null when not hosted. */
export function hostedPresetFor(id, env = process.env) {
  const cfg = hostedConfig(env);
  if (!cfg.hosted) return null;
  return isAdminWorkspace(id, env) ? cfg.adminPreset : cfg.tenantPreset;
}

/**
 * Hosted sizing defaults: legacy tenants get Light (2/2/10); the admin
 * workspace gets the full-box Admin preset (nominal 4/16/40), host-fitted.
 * An explicit non-auto size in the request wins; an auto request carries stale
 * explicit values from settings, so the hosted preset wins there. Returns {}
 * when not hosted.
 */
export function hostedDefaultCompute(id, body = {}, env = process.env) {
  const preset = hostedPresetFor(id, env);
  if (!preset) return {};
  const c = body && typeof body.compute === "object" && body.compute ? body.compute : body || {};
  const auto = c.auto === true || c.computeAuto === true || body?.auto === true;
  if (!auto && (c.cpus !== undefined || c.memGb !== undefined)) return {};
  const fit = fitVmPreset(preset);
  return { cpus: fit.cpus, memGb: fit.memGb, diskGb: !auto && c.diskGb !== undefined ? c.diskGb : fit.diskGb, preset };
}

const hostedClaims = new Set(); // workspace ids with a claimed free slot (start in flight or live)
const HOSTED_ACTIVE_VM = new Set(["starting", "building", "running", "paused"]);

/** Non-admin workspace ids currently holding a hosted free slot (claims ∪ live VMs). */
export function hostedActiveIds(list = workspaces.values(), claims = hostedClaims, env = process.env) {
  const ids = new Set();
  for (const id of claims) if (!isAdminWorkspace(id, env)) ids.add(id);
  for (const w of list) {
    if (isAdminWorkspace(w.id, env)) continue;
    if (HOSTED_ACTIVE_VM.has(w.vm) || w.busy === "start" || w.busy === "build") ids.add(w.id);
  }
  return ids;
}

export function hostedSlotStatus(env = process.env, list = workspaces.values(), claims = hostedClaims, workspaceId = "") {
  const cfg = hostedConfig(env);
  const active = cfg.hosted ? hostedActiveIds(list, claims, env).size : 0;
  const adminFit = fitVmPreset(cfg.adminPreset);
  return {
    hosted: cfg.hosted,
    adminOnly: cfg.adminOnly,
    adminWorkspace: !!workspaceId && isAdminWorkspace(workspaceId, env),
    active,
    limit: cfg.adminOnly ? 0 : cfg.freeSlots,
    full: cfg.hosted && !cfg.adminOnly && cfg.freeSlots > 0 && active >= cfg.freeSlots,
    tenantPreset: cfg.tenantPreset,
    adminPreset: cfg.adminPreset,
    // Fitted full-box Admin size for status UI (nominal 4 vCPU / 16 GB / 40 GB).
    adminCompute: { cpus: adminFit.cpus, memGb: adminFit.memGb, diskGb: adminFit.diskGb },
  };
}

/**
 * Claims a hosted slot for a start. Synchronous check-and-set, so concurrent
 * starts cannot overshoot the cap. Admin always passes and never consumes a
 * slot; admin-only mode (or zero free slots) blocks non-admin starts outright
 * with 403 hosted_admin_only; a denied claim mutates nothing.
 */
export function claimHostedSlot(id, env = process.env, list = workspaces.values(), claims = hostedClaims) {
  const cfg = hostedConfig(env);
  if (isAdminWorkspace(id, env)) return { ok: true, exempt: true };
  if (cfg.adminOnly || (cfg.hosted && cfg.freeSlots === 0)) {
    return {
      ok: false,
      code: "hosted_admin_only",
      status: 403,
      error: HOSTED_ADMIN_ONLY_MESSAGE,
      active: hostedActiveIds(list, claims, env).size,
      limit: 0,
    };
  }
  if (!cfg.hosted) return { ok: true, exempt: true };
  const active = hostedActiveIds(list, claims, env);
  if (active.has(id)) {
    claims.add(id);
    return { ok: true, active: active.size, limit: cfg.freeSlots };
  }
  if (active.size >= cfg.freeSlots) {
    return { ok: false, code: "hosted_slots_full", status: 429, active: active.size, limit: cfg.freeSlots };
  }
  claims.add(id);
  return { ok: true, active: active.size + 1, limit: cfg.freeSlots };
}

export function releaseHostedSlot(id, claims = hostedClaims) {
  return claims.delete(id);
}

/**
 * Directory reset for an ephemeral VM ("Reset per task"): the VM home is always cleared.
 * /workspace is only discarded for non-admin hosted workspaces, so the next start is fresh
 * enough to claim a warm pool slot; admin workspaces keep their persistent /workspace.
 */
export function ephemeralResetPlan({ isAdmin = false, discardWorkspace = false } = {}) {
  return { home: true, work: !isAdmin && !!discardWorkspace };
}

const POOL_DIR = path.join(HOME, "pool");
const poolSlots = new Map(); // slot number -> slot record (never in the workspaces map)
const poolStats = { claims: 0, hits: 0, misses: 0, lastClaimMs: null, totalClaimMs: 0 };
let poolReconciling = false;

const poolLog = (line) => console.log("  [pool] " + line);
export const poolContainerName = (slot) => "winkit-pool-" + slot;

function poolSlotDirs(slot, home = HOME) {
  const root = path.join(home, "pool", "slot-" + slot);
  return { root, work: path.join(root, "work"), homeDir: path.join(root, "home"), runDir: path.join(root, "run") };
}

/** Desired pool spec: preset resources through the same clamp/hash path a tenant start uses. */
function poolDesired(cfg = poolConfig()) {
  const fit = fitVmPreset(cfg.preset);
  const req = { cpus: fit.cpus, memGb: fit.memGb, diskGb: fit.diskGb };
  const gpu = planGpu(gpuHw, { gpuMode: "off" });
  const { applied, hash } = desiredSpec(null, req, gpu);
  return { req, gpu, applied, hash };
}

export function poolCreateArgs(slot, applied, gpu, hash, createdAt = Date.now()) {
  return createArgs(slot, applied, gpu, hash, [
    "com.winkit.pool=1",
    "com.winkit.pool.slot=" + slot.slot,
    "com.winkit.pool.created=" + createdAt,
  ]);
}

/**
 * Picks the oldest claimable slot whose immutable spec matches the request exactly
 * (cpus/memory differences are hot-updated after claim; shm/GPU/image cannot change).
 */
export function selectPoolSlot(slots, { immutableHash, now = Date.now(), ttlMs = poolConfig().ttlMs } = {}) {
  const ready = [...slots]
    .filter((s) => s.state === "claimable" && s.immutableHash === immutableHash && now - s.readyAt <= ttlMs)
    .sort((a, b) => a.readyAt - b.readyAt);
  return ready[0] || null;
}

/**
 * Atomic claim reservation: selection and the state flip happen synchronously, before any
 * await, so two simultaneous workspace starts can never reserve the same container.
 */
export function claimPoolSlot(slots, criteria) {
  const slot = selectPoolSlot(slots.values ? slots.values() : slots, criteria);
  if (!slot) return null;
  slot.state = "claiming";
  return slot;
}

/** How many slots to create / recycle to hold the configured pool size. */
export function poolRefillPlan(slots, size) {
  const active = [...slots].filter((s) => ["booting", "claimable", "claiming"].includes(s.state)).length;
  return { active, create: Math.max(0, size - active), excess: Math.max(0, active - size) };
}

/** Health verdict for a pooled container from its docker inspect + age. */
export function poolSlotHealth(slot, ins, { now = Date.now(), ttlMs = poolConfig().ttlMs, desiredHash = "" } = {}) {
  if (!ins || !ins.exists) return "dead";
  if (desiredHash && ins.immutableHash !== desiredHash) return "wrong-spec";
  if (!ins.running) return "dead";
  if (ins.paused) return "paused";
  if (slot.state === "claimable" && now - slot.readyAt > ttlMs) return "stale";
  return "ok";
}

const RUN_DIR_DAEMON_FILES = new Set([
  "vnc.password", "vnc.pass", "proxy-token", "secret-proxy.port", "secret-proxy.sock",
  "gpu-fallback.json", "hitl.mode",
]);

/**
 * A workspace can adopt a pool slot only while its directories are still fresh: no user
 * files in work/home and nothing but daemon runtime files in the run dir. Anything else
 * means a returning tenant whose data must not be displaced — cold path instead.
 */
export function workspaceDirsFresh({ work = [], home = [], run = [] } = {}) {
  const reasons = [];
  if (work.some((n) => n !== "uploads")) reasons.push("workspace has files");
  if (home.length) reasons.push("home has files");
  if (run.some((n) => !RUN_DIR_DAEMON_FILES.has(n))) reasons.push("run dir has non-daemon files");
  return { fresh: reasons.length === 0, reasons };
}

function dirNames(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export function poolStatus(cfg = poolConfig()) {
  const slots = [...poolSlots.values()];
  const count = (state) => slots.filter((s) => s.state === state).length;
  return {
    enabled: cfg.size > 0,
    hosted: cfg.hosted,
    size: cfg.size,
    preset: cfg.preset,
    claimable: count("claimable"),
    booting: count("booting"),
    claiming: count("claiming"),
    claims: poolStats.claims,
    hits: poolStats.hits,
    misses: poolStats.misses,
    lastClaimMs: poolStats.lastClaimMs,
    avgClaimMs: poolStats.hits ? Math.round(poolStats.totalClaimMs / poolStats.hits) : null,
    slots: slots.map((s) => ({ slot: s.slot, state: s.state, ageMs: s.readyAt ? Date.now() - s.readyAt : null })),
  };
}

function prepareSlotDirs(slot) {
  ensurePrivateDir(POOL_DIR);
  ensurePrivateDir(slot.root);
  ensurePrivateDir(slot.work);
  ensurePrivateDir(path.join(slot.work, "uploads"));
  ensurePrivateDir(slot.homeDir);
  ensurePrivateDir(slot.runDir);
  slot.vncPassword = loadOrCreateVncPassword(slot.runDir);
  writeReadOnlyFileAtomic(path.join(slot.runDir, "vnc.pass"), vncPasswordFile(slot.vncPassword), 0o400);
  // Placeholder only: the tenant's real proxy token is written into this run dir at claim
  // time and the in-VM bridge re-reads it per request.
  writeReadOnlyFileAtomic(path.join(slot.runDir, "proxy-token"), randomToken(24) + "\n", 0o400);
}

function newPoolSlot(n) {
  const dirs = poolSlotDirs(n);
  return {
    slot: n,
    id: "pool-" + n,
    name: poolContainerName(n),
    ...dirs,
    state: "booting",
    bootInFlight: false,
    createdAt: 0,
    readyAt: 0,
    immutableHash: "",
    applied: null,
    hostPort: 0,
    vncHostPort: 0,
    vncPassword: "",
    proxyTransport: process.platform === "linux" && !gpuHw.wsl ? "unix" : "tcp",
    proxyPort: 0,
  };
}

async function recyclePoolSlot(slot, reason) {
  slot.state = "recycling";
  poolLog("recycling slot " + slot.slot + " (" + reason + ")");
  await run("docker", ["rm", "-f", slot.name]).catch((e) => { logCatch("b1:recyclePoolSlot", e); });
  try { fs.rmSync(slot.root, { recursive: true, force: true }); } catch (e) { logCatch("b1:recyclePoolSlot", e); }
  poolSlots.delete(slot.slot);
}

/** Creates and boots one pool slot; resolves true when the desktop is claimable. */
async function createPoolSlot(n, cfg) {
  const slot = newPoolSlot(n);
  slot.bootInFlight = true;
  poolSlots.set(n, slot);
  try {
    // Pristine slot every boot: a recycled slot's home/work state must never leak to a tenant.
    try { fs.rmSync(slot.root, { recursive: true, force: true }); } catch (e) { logCatch("b1:createPoolSlot", e); }
    prepareSlotDirs(slot);
    writeSeccomp();
    const { gpu, applied, hash } = poolDesired(cfg);
    slot.applied = applied;
    slot.immutableHash = hash;
    slot.createdAt = Date.now();
    await run("docker", ["rm", "-f", slot.name]).catch((e) => { logCatch("b2:createPoolSlot", e); });
    const r = await run("docker", poolCreateArgs(slot, applied, gpu, hash, slot.createdAt), { timeout: 120000 });
    if (!r.ok) throw new Error(r.err || "docker run failed");
    const up = await waitScreen(slot);
    if (!up) throw new Error("pool desktop did not come up");
    slot.hostPort = slot.vncHostPort;
    slot.readyAt = Date.now();
    slot.state = "claimable";
    poolLog("slot " + n + " claimable (" + cfg.preset + " preset, " + applied.cpus + " CPU / " + applied.memGb + " GiB)");
    return true;
  } catch (e) {
    poolLog("slot " + n + " boot failed: " + String(e && e.message ? e.message : e));
    await recyclePoolSlot(slot, "boot failed");
    return false;
  } finally {
    slot.bootInFlight = false;
  }
}

/**
 * Adopts labeled pool containers left by a previous daemon instance. Claimed containers
 * keep the pool label but were renamed to winkit-vm-<workspace>, so the name pattern is
 * what keeps tenant containers out of the pool.
 */
async function adoptPoolContainers(cfg) {
  const r = await run("docker", ["ps", "-a", "--filter", "label=com.winkit.pool=1", "--format", "{{.Names}}"], { timeout: 15000 });
  if (!r.ok) return;
  const { hash } = poolDesired(cfg);
  for (const name of r.out.split("\n").map((s) => s.trim()).filter(Boolean)) {
    const m = name.match(/^winkit-pool-(\d+)$/);
    if (!m) continue;
    const n = Number(m[1]);
    if (poolSlots.has(n)) continue;
    const slot = newPoolSlot(n);
    const ins = await inspectContainer(name);
    if (!ins.exists || !fs.existsSync(slot.work) || !fs.existsSync(slot.runDir)) {
      poolLog("removing orphaned pool container " + name);
      await run("docker", ["rm", "-f", name]).catch((e) => { logCatch("b2:adoptPoolContainers", e); });
      continue;
    }
    slot.immutableHash = ins.immutableHash;
    slot.hostPort = ins.hostPort;
    slot.vncHostPort = ins.hostPort;
    slot.createdAt = Number(ins.labels["com.winkit.pool.created"]) || Date.now();
    slot.readyAt = slot.createdAt;
    slot.vncPassword = loadOrCreateVncPassword(slot.runDir);
    if (ins.immutableHash !== hash || !ins.running) {
      poolSlots.set(n, slot);
      await recyclePoolSlot(slot, ins.immutableHash !== hash ? "spec changed while daemon was down" : "not running at adoption");
      continue;
    }
    if (ins.paused) await run("docker", ["unpause", name]).catch((e) => { logCatch("b2:adoptPoolContainers", e); });
    slot.state = "claimable";
    poolSlots.set(n, slot);
    poolLog("adopted slot " + n + " from previous daemon instance");
  }
}

/** Keeps the pool at size: adopt, health-check, recycle stale/dead, refill. Safe to call often. */
async function poolReconcile() {
  if (poolReconciling) return;
  poolReconciling = true;
  try {
    const cfg = poolConfig();
    if (!(await dockerReachable(8000))) return;
    if (cfg.size === 0) {
      // Disabled: remove any labeled pool containers a previous configuration left behind.
      const r = await run("docker", ["ps", "-a", "--filter", "label=com.winkit.pool=1", "--format", "{{.Names}}"], { timeout: 15000 });
      if (r.ok) {
        for (const name of r.out.split("\n").map((s) => s.trim()).filter(Boolean)) {
          if (/^winkit-pool-\d+$/.test(name)) {
            poolLog("pool disabled; removing " + name);
            await run("docker", ["rm", "-f", name]).catch((e) => { logCatch("b2:poolReconcile", e); });
          }
        }
      }
      for (const slot of [...poolSlots.values()]) await recyclePoolSlot(slot, "pool disabled");
      return;
    }
    await detectCapabilities();
    if (!IMAGE) return;
    if (!(await run("docker", ["image", "inspect", IMAGE])).ok) {
      if ([...workspaces.values()].some((w) => w.busy === "build")) return;
      poolLog("building VM image for warm pool");
      const ok = await buildImage((line) => poolLog(line));
      if (!ok) { poolLog("image build failed; pool refill deferred"); return; }
      state.image = true;
    }
    await adoptPoolContainers(cfg);
    const { hash } = poolDesired(cfg);
    for (const slot of [...poolSlots.values()]) {
      if (slot.bootInFlight || slot.state === "claiming") continue;
      if (slot.state === "booting" && Date.now() - slot.createdAt > 120_000) {
        await recyclePoolSlot(slot, "boot timed out");
        continue;
      }
      if (slot.state !== "claimable") continue;
      const ins = await inspectContainer(slot.name);
      const verdict = poolSlotHealth(slot, ins, { ttlMs: cfg.ttlMs, desiredHash: hash });
      if (verdict === "paused") {
        await run("docker", ["unpause", slot.name]).catch((e) => { logCatch("b2:site3364", e); });
        continue;
      }
      if (verdict !== "ok") {
        await recyclePoolSlot(slot, verdict);
        continue;
      }
      slot.hostPort = ins.hostPort || slot.hostPort;
      // Desktop-level health: noVNC must answer, not just the container process.
      try {
        const res = await fetch("http://127.0.0.1:" + slot.hostPort + "/vnc.html", { signal: AbortSignal.timeout(2000) });
        if (!res.ok) throw new Error("status " + res.status);
      } catch {
        await recyclePoolSlot(slot, "desktop health check failed");
      }
    }
    let plan = poolRefillPlan(poolSlots.values(), cfg.size);
    while (plan.excess > 0) {
      const claimable = [...poolSlots.values()].filter((s) => s.state === "claimable").sort((a, b) => b.readyAt - a.readyAt);
      if (!claimable.length) break;
      await recyclePoolSlot(claimable[0], "pool size reduced");
      plan = poolRefillPlan(poolSlots.values(), cfg.size);
    }
    while (plan.create > 0) {
      let n = 1;
      while (poolSlots.has(n)) n++;
      const ok = await createPoolSlot(n, cfg);
      if (!ok) break; // retry on the next sweep instead of hot-looping a broken Docker
      plan = poolRefillPlan(poolSlots.values(), cfg.size);
    }
  } catch (e) {
    poolLog("reconcile failed: " + String(e && e.message ? e.message : e));
  } finally {
    poolReconciling = false;
  }
}

const poolReconcileSoon = () => setTimeout(() => poolReconcile().catch((e) => { logCatch("b2:site3401", e); }), 100).unref();

/**
 * Claims a warm pool container for a fresh workspace. Returns { slot, latencyMs } or null
 * on any miss (pool disabled/empty, spec mismatch, workspace not fresh) — the caller then
 * takes the existing cold-create path. Refill is triggered asynchronously after a hit.
 */
export async function claimPoolContainer(w, { hash, runner = run, slots = poolSlots, config = poolConfig(), refill = poolReconcileSoon } = {}) {
  if (!config.size) return null;
  const t0 = Date.now();
  const fresh = workspaceDirsFresh({ work: dirNames(w.work), home: dirNames(w.homeDir), run: dirNames(w.runDir) });
  if (!fresh.fresh) {
    poolStats.misses++;
    poolLog("claim miss workspace=" + w.id + " (" + fresh.reasons.join(", ") + ")");
    return null;
  }
  const slot = claimPoolSlot(slots, { immutableHash: hash, ttlMs: config.ttlMs });
  if (!slot) {
    poolStats.misses++;
    poolLog("claim miss workspace=" + w.id + " (no claimable slot for spec)");
    return null;
  }
  const moved = [];
  try {
    // Carry daemon records that must survive adoption into the slot run dir.
    for (const file of ["gpu-fallback.json", "hitl.mode"]) {
      const src = path.join(w.runDir, file);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(slot.runDir, file));
    }
    const renamed = await runner("docker", ["rename", slot.name, w.name]);
    if (!renamed.ok) throw new Error(renamed.err || "docker rename failed");
    moved.push(["rename", w.name, slot.name]);
    // Bind mounts follow inodes: moving the slot dirs onto the workspace paths rebinds
    // /workspace, /home/winkit and /run/winkit without touching the running desktop.
    for (const [slotDir, target] of [[slot.work, w.work], [slot.homeDir, w.homeDir], [slot.runDir, w.runDir]]) {
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(slotDir, target);
      moved.push(["dir", target, slotDir]);
    }
    try { fs.rmdirSync(slot.root); } catch (e) { logCatch("b2:claimPoolContainer", e); }
    // Xtigervnc already loaded the slot password; adopt it so the viewer matches.
    w.vncPassword = loadOrCreateVncPassword(w.runDir);
    w.vncHostPort = slot.hostPort || w.vncHostPort;
    slot.state = "claimed";
    slots.delete(slot.slot);
    const latencyMs = Date.now() - t0;
    poolStats.claims++;
    poolStats.hits++;
    poolStats.lastClaimMs = latencyMs;
    poolStats.totalClaimMs += latencyMs;
    poolLog("claim hit workspace=" + w.id + " slot=" + slot.slot + " latency=" + latencyMs + "ms");
    refill();
    return { slot: slot.slot, latencyMs };
  } catch (e) {
    poolLog("claim failed workspace=" + w.id + " slot=" + slot.slot + ": " + String(e && e.message ? e.message : e));
    // Best-effort rollback so the slot can serve the next claim and the tenant cold-creates.
    for (const [kind, from, to] of moved.reverse()) {
      try {
        if (kind === "rename") await runner("docker", ["rename", from, to]);
        else { ensurePrivateDir(path.dirname(to)); fs.renameSync(from, to); }
      } catch (e) { logCatch("b2:site3461", e); }
    }
    try {
      ensurePrivateDir(w.work);
      ensurePrivateDir(path.join(w.work, "uploads"));
      ensurePrivateDir(w.homeDir);
      ensurePrivateDir(w.runDir);
    } catch (e) { logCatch("b2:site3468", e); }
    slot.state = "claimable";
    poolStats.misses++;
    return null;
  }
}

/** Boot hook: adopt/refill shortly after start; keep reconciling while the pool is enabled. */
function poolBoot() {
  setTimeout(() => poolReconcile().catch((e) => { logCatch("b2:poolBoot", e); }), 1500).unref();
  if (poolConfig().size > 0) setInterval(() => poolReconcile().catch((e) => { logCatch("b2:poolBoot", e); }), 30_000).unref();
}

/* ───────────────────────── agent runs ───────────────────────── */

const SYSTEM = [
  "You are operating a Linux desktop (XFCE, DISPLAY=:1, 1280x800) that the user is watching live.",
  "Work in /workspace. Use the computer tool for anything graphical. Start GUI apps in the background (e.g. nohup chromium >/dev/null 2>&1 &) so the user sees them.",
  "Tier priority: app plugins (winkit-plugins) first, then Bash/files, then browser-local DOM tools on the VM Chromium, then computer_observe/computer_act vision with Set-of-Marks. Coordinates are normalized 0..1000. Escalate to vision for OS file pickers, canvas/WebGL, or after two selector misses.",
  "Use browser-cloud, when available, only for parallel headless web research.",
  "Credentials for connected services are injected by a host proxy; GitHub is reachable through git and gh without local tokens. Be concise.",
].join(" ");

const SECRET_ENV = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "SLACK_BOT_TOKEN", "WINKIT_PROXY_TOKEN"]);

/**
 * Explicit child-process environment allowlist. Agent/docker children never
 * inherit the daemon's full environment (which may hold vault-adjacent
 * secrets); only OS/runtime basics pass, plus caller-supplied extras
 * (proxy-token env, allowlisted connector vars, custom-MCP secretEnv).
 */
export const CHILD_ENV_ALLOWLIST = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "LANG", "LC_ALL", "LC_CTYPE",
  "TMPDIR", "TEMP", "TMP", "TZ", "SystemRoot", "windir", "APPDATA", "LOCALAPPDATA",
  "USERPROFILE", "ProgramFiles", "ProgramData", "COMSPEC", "PATHEXT",
  "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
];
export function childEnvAllowlist(source = process.env, extra = {}) {
  const out = {};
  for (const k of CHILD_ENV_ALLOWLIST) {
    if (source && typeof source[k] === "string" && source[k]) out[k] = source[k];
  }
  for (const [k, v] of Object.entries(extra || {})) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}
const SECRET_NAME_RE = /(^|_)(TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)($|_)/i;

/** Non-secret connector context vars that may be forwarded to the agent verbatim. */
export const CONNECTOR_ENV_ALLOWLIST = new Set(["CLAUDE_CODE_SUBAGENT_MODEL"]);

/** True for credential-shaped env names: they are never placed in argv, only in the 0400 env file. */
export function isSecretEnvName(name) {
  const raw = String(name || "");
  const n = raw.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return SECRET_ENV.has(raw.toUpperCase()) || SECRET_NAME_RE.test(n) || /API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY/i.test(n);
}

/** Splits connector env into allowlisted non-secret vars and secrets (delivered out-of-band). */
export function planAgentEnv(connectors = {}, allowlist = CONNECTOR_ENV_ALLOWLIST) {
  const env = {};
  const secretEnv = {};
  for (const [k, v] of Object.entries(connectors)) {
    if (!v || !/^[A-Z_][A-Z0-9_]*$/i.test(k)) continue;
    if (isSecretEnvName(k)) secretEnv[k] = String(v);
    else if (allowlist.has(k.toUpperCase())) env[k] = String(v);
  }
  return { env, secretEnv };
}

/** 0400 env-file contents: one NAME=value per line. */
export function envFileText(secretEnv = {}) {
  let out = "";
  for (const [k, v] of Object.entries(secretEnv)) {
    if (!/^[A-Z_][A-Z0-9_]*$/i.test(k) || typeof v !== "string" || !v) continue;
    out += k + "=" + v.replace(/[\r\n]+/g, "") + "\n";
  }
  return out;
}

/** Writes the secret env file outside the VM bind mounts, mode 0400. Returns its path. */
export function writeSecretEnvFile(dir, secretEnv, name = "agent.env") {
  ensurePrivateDir(dir);
  const file = path.join(dir, name);
  writeReadOnlyFileAtomic(file, envFileText(secretEnv), 0o400);
  return file;
}

/** Reads a NAME=value env file written by writeSecretEnvFile. */
export function readEnvFile(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/i);
      if (m) out[m[1]] = m[2];
    }
  } catch (e) { logCatch("b2:readEnvFile", e); }
  return out;
}

/**
 * Replaces secret values in an MCP server config with ${NAME} references, so --mcp-config never
 * carries a raw token. Claude Code expands ${NAME} from the agent environment (passed by name).
 */
export function redactMcpSecrets(servers, secretEnv = {}) {
  const pairs = Object.entries(secretEnv)
    .filter(([, v]) => typeof v === "string" && v.length >= 8)
    .sort((a, b) => b[1].length - a[1].length);
  const scrub = (s) => {
    let out = s;
    for (const [k, v] of pairs) out = out.split(v).join("${" + k + "}");
    return out;
  };
  const walk = (v) => {
    if (typeof v === "string") return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(servers);
}
let turnSeq = 0;

async function checkpointEvent(w, turnId, pre, post, postSnap) {
  let sum = { filesChanged: 0, insertions: 0, deletions: 0 };
  try {
    if (pre && post) sum = await w.checkpoints.summary(pre, post);
  } catch (e) { logCatch("b1:checkpointEvent", e); }
  const ev = { type: "winkit", event: "checkpoint", turnId, preSha: pre, postSha: post, ...sum };
  // Honesty: workspace-.gitignore files are never in the checkpoint above;
  // name them on the event instead of letting filesChanged imply a clean tree.
  if (postSnap && Array.isArray(postSnap.gitignored)) {
    ev.gitignored = postSnap.gitignored;
    ev.gitignoredTruncated = !!postSnap.gitignoredTruncated;
  }
  return ev;
}

/* ───────────────────────── 06: runtime plan consumption ───────────────────────── */

export function classifyToolRisk(name, input = {}) {
  return sharedClassifyToolRisk(name, input);
}

export function evaluateToolApproval(plan, name, input = {}) {
  const risk = classifyToolRisk(name, input);
  const required = plan && plan.hitl && Array.isArray(plan.hitl.approvalRequiredFor) ? plan.hitl.approvalRequiredFor : ["destructive_or_external"];
  const requiresApproval = required.includes(risk);
  return { risk, requiresApproval };
}

/**
 * Applies the compiled sampling plan to a direct-Anthropic Messages request body.
 * Claude Code does not know about Winkit attributes, so for direct Anthropic upstreams the host
 * secret proxy rewrites temperature / top_p / thinking here. Extended thinking requires the
 * default temperature, so sampling is only injected when thinking is off.
 */
export function applySamplingToAnthropicBody(body, sampling) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !sampling) return body;
  const out = { ...body };
  const thinking = sampling.thinking;
  if (thinking && thinking.enabled && Number(thinking.budgetTokens) >= 1024) {
    const budget = Math.round(Number(thinking.budgetTokens));
    out.thinking = { type: "enabled", budget_tokens: budget };
    out.max_tokens = Math.max(Number(out.max_tokens) || 0, budget + 1024);
    delete out.temperature;
    delete out.top_p;
    return out;
  }
  if (thinking && thinking.enabled === false && out.thinking && out.thinking.type === "enabled") delete out.thinking;
  if (out.thinking && out.thinking.type === "enabled") return out;
  if (typeof sampling.temperature === "number" && Number.isFinite(sampling.temperature)) out.temperature = Math.min(1, Math.max(0, sampling.temperature));
  if (typeof sampling.topP === "number" && Number.isFinite(sampling.topP) && sampling.topP < 1) out.top_p = Math.min(1, Math.max(0, sampling.topP));
  return out;
}

/** Builds the gateway/proxy sampling object from a sanitized runtime plan. */
export function samplingFromPlan(plan) {
  if (!plan) return null;
  return {
    temperature: plan.reasoning.enabled ? undefined : plan.sampling.temperature,
    topP: plan.sampling.topP,
    seed: plan.sampling.seed,
    thinking: plan.reasoning.enabled ? { enabled: true, budgetTokens: plan.reasoning.budgetTokens, effort: plan.reasoning.effort } : { enabled: false },
  };
}

/** Validates and clamps a client-supplied compiled runtime plan. Returns null when absent/invalid. */
export function sanitizeRuntimePlan(raw) {
  if (!raw || typeof raw !== "object") return null;
  const num = (v, lo, hi, d) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const sampling = raw.sampling || {};
  const reasoning = raw.reasoning || {};
  const limits = raw.limits || {};
  const hitl = raw.hitl || {};
  const memory = raw.memory || {};
  const risks = ["read", "write", "execute", "destructive_or_external"];
  const approval = Array.isArray(hitl.approvalRequiredFor) ? hitl.approvalRequiredFor.filter((r) => risks.includes(r)) : [];
  if (!approval.includes("destructive_or_external")) approval.push("destructive_or_external");
  const tier = raw.tier && ["fast", "balanced", "frontier"].includes(raw.tier.model) ? raw.tier.model : "balanced";
  return {
    fingerprint: typeof raw.fingerprint === "string" ? raw.fingerprint.slice(0, 32) : "",
    tier,
    sampling: {
      temperature: num(sampling.temperature, 0, 1, 0.5),
      topP: num(sampling.topP, 0, 1, 1),
      seed: sampling.seed === 42 ? 42 : null,
    },
    reasoning: {
      enabled: !!reasoning.enabled,
      effort: ["low", "medium", "high"].includes(reasoning.effort) ? reasoning.effort : "medium",
      budgetTokens: Math.round(num(reasoning.budgetTokens, 0, 65536, 0)),
    },
    limits: { maxTurns: Math.round(num(limits.maxTurns, 1, 200, 50)), maxParallelToolCalls: Math.round(num(limits.maxParallelToolCalls, 1, 16, 4)) },
    runtimePolicy: typeof raw.runtimePolicy === "string" ? raw.runtimePolicy.slice(0, 8000) : "",
    trajectory: raw.trajectory && typeof raw.trajectory === "object" ? {
      style: ["deliberate", "steady", "direct"].includes(raw.trajectory.style) ? raw.trajectory.style : "steady",
      verificationPasses: Math.round(num(raw.trajectory.verificationPasses, 0, 5, 1)),
    } : null,
    hitl: { mode: ["strict", "guarded", "delegated", "autonomous"].includes(hitl.mode) ? hitl.mode : "guarded", approvalRequiredFor: approval, checkpointBeforeWrite: hitl.checkpointBeforeWrite !== false },
    context: sanitizePlanContext(raw.context),
    memory: {
      effectiveContextCap: Math.round(num(memory.effectiveContextCap, 1000, 2_000_000, 127000)),
      maxContextPerTurn: normalizeMaxContextTokens(memory.maxContextPerTurn) ?? undefined,
      ltmTokens: Math.round(num(memory.ltmTokens, 0, 1_000_000, 0)),
      compactionTriggerTokens: Math.round(num(memory.compactionTriggerTokens, 0, 2_000_000, 0)),
      compactionTargetTokens: Math.round(num(memory.compactionTargetTokens, 0, 2_000_000, 0)),
    },
  };
}

const LTM_FILE = "WINKIT_MEMORY.md";

/**
 * Reads workspace long-term memory (written by the user or previous runs)
 * within the plan's LTM budget, as a system-prompt block. Hardened because
 * the block is sent to the model provider: a symlinked WINKIT_MEMORY.md is
 * refused (it could point at a secrets file outside the workspace), the read
 * is bounded to the budget (never the whole file), a zero budget hydrates
 * nothing, and the closing delimiter is escaped so memory text cannot break
 * out of its block. Missing/unreadable memory hydrates "" — never blocks a run.
 */
export async function hydrateLtm(w, plan) {
  try {
    const budgetChars = Math.max(0, Math.floor((plan ? plan.memory.ltmTokens : 8000) * 4));
    if (!budgetChars || !w || !w.work) return "";
    const file = path.join(w.work, LTM_FILE);
    const st = fs.lstatSync(file);
    if (!st.isFile()) return "";
    const fd = fs.openSync(file, "r");
    let text;
    try {
      // +1 char of slack (4 bytes/char worst case) so truncation is detected
      // without ever reading an unbounded memory file into the daemon.
      const buf = Buffer.alloc(Math.min(st.size, (budgetChars + 1) * 4));
      const read = fs.readSync(fd, buf, 0, buf.length, 0);
      text = buf.toString("utf8", 0, read);
    } finally {
      fs.closeSync(fd);
    }
    const trimmed = text.trim();
    if (!trimmed) return "";
    const clipped = trimmed.length > budgetChars
      ? trimmed.slice(0, budgetChars) + "\n…(truncated to LTM budget)"
      : trimmed;
    const safe = clipped.replace(/<\/long_term_memory/gi, "<\\/long_term_memory");
    return "<long_term_memory source=\"/workspace/" + LTM_FILE + "\">\n" + safe + "\n</long_term_memory>";
  } catch {
    return "";
  }
}

/* ───────────────────────── library: tools / connectors / MCP / skills discovery + per-task activations ───────────────────────── */

const LIBRARY_DIR = path.join(".winkit", "library");

/** Built-in skills Claude Code can discover and activate per task through winkit-library. */
export const BUILTIN_SKILLS = [
  { id: "skill:web-research", kind: "skill", name: "Web research", description: "Research a topic on the web with the Playwright browser and cite sources.", tags: ["browser", "research", "playwright"], skill: "1. Use the playwright MCP tools (attached to the visible Chromium) to open sources.\n2. Prefer primary sources; open at least two independent sources for factual claims.\n3. Record URLs for every claim and summarize findings concisely with citations.\n4. If a page blocks automation, try a search engine result or an alternate source instead of retrying repeatedly." },
  { id: "skill:browser-forms", kind: "skill", name: "Browser form filling", description: "Fill and submit web forms reliably using accessibility snapshots.", tags: ["browser", "forms"], skill: "1. Take a browser snapshot before interacting and locate fields by role/label.\n2. Fill fields, then re-snapshot to verify values before submitting.\n3. Never submit payment, account deletion or externally visible forms without explicit user approval." },
  { id: "skill:desktop-apps", kind: "skill", name: "Desktop app control", description: "Operate GUI apps on the Linux desktop with the computer tools.", tags: ["desktop", "computer", "gui"], skill: "1. Observe the screen (computer_observe) before and after each action.\n2. Launch GUI apps in the background so the user can watch.\n3. Prefer keyboard shortcuts for reliability; verify the result visually." },
  { id: "skill:code-change", kind: "skill", name: "Code change workflow", description: "Make focused code changes and verify them with tests, lint and build.", tags: ["code", "tests", "git"], skill: "1. Read the relevant files before editing; keep changes focused.\n2. Run the project's tests, lint, typecheck and build after changes.\n3. Fix failures you introduced and report what was verified." },
  { id: "skill:data-files", kind: "skill", name: "Data and document files", description: "Inspect CSV, JSON, PDF and office documents in /workspace/uploads.", tags: ["csv", "pdf", "documents", "data"], skill: "1. List /workspace/uploads and identify file types.\n2. Use jq for JSON, python csv/pandas for CSV, pdftotext for PDFs when available.\n3. Summarize structure first, then answer the request with concrete values." },
  { id: "skill:debugging", kind: "skill", name: "Debugging", description: "Diagnose failures systematically from logs and reproductions.", tags: ["debug", "logs", "errors"], skill: "1. Reproduce the failure and capture the exact error.\n2. Form one hypothesis at a time and test it.\n3. Fix the root cause, then rerun the reproduction to confirm." },
  { id: "skill:terminal-power", kind: "skill", name: "Shell productivity", description: "Use ripgrep, git and shell pipelines effectively.", tags: ["bash", "shell", "rg", "git"], skill: "1. Use rg for search and git for history/diffs.\n2. Keep commands non-interactive and bounded (timeouts, head).\n3. Quote paths and avoid destructive commands unless requested." },
  { id: "skill:verification", kind: "skill", name: "Result verification", description: "Check work against every part of the request before finishing.", tags: ["verify", "quality"], skill: "1. Re-read the request and list each requirement.\n2. Check the output against each requirement.\n3. Fix gaps before reporting completion." },
];

const BUILTIN_LIBRARY_TOOLS = [
  { id: "tool:computer", kind: "tool", name: "Computer control", description: "Observe and control the VM desktop (mouse, keyboard, screenshots).", server: "computer" },
  { id: "tool:playwright", kind: "mcp", name: "Playwright browser", description: "Browser automation on the visible VM Chromium via Playwright MCP.", server: "playwright" },
  { id: "tool:browser-local", kind: "mcp", name: "Browser DOM (fallback)", description: "Fallback DOM tools for the VM Chromium.", server: "browser-local" },
  { id: "tool:bash", kind: "tool", name: "Bash", description: "Run shell commands inside the VM." },
  { id: "tool:files", kind: "tool", name: "Files", description: "Read, write and edit files in /workspace." },
  { id: "tool:search", kind: "tool", name: "Search", description: "Glob and grep search across the workspace." },
  { id: "tool:contexts", kind: "mcp", name: "Workspace contexts", description: "List, read and search workspace contexts within the per-turn budget.", server: "winkit-contexts" },
  { id: "tool:plugins", kind: "mcp", name: "App plugins", description: "Discover and invoke installed app plugins.", server: "winkit-plugins" },
];

function libraryDir(w) {
  const dir = path.join(w.work, LIBRARY_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Installed user/workspace skills: <workspace>/.winkit/skills/<slug>/SKILL.md
 *
 * The skills dir is agent-writable, so it is untrusted registry input and
 * this discovery enforces the same bounds as the TS skills store (#437):
 * slug-only directory names, no symlinked .winkit/skills/SKILL.md component
 * (a planted link must never make the daemon read outside the workspace),
 * bounded scan/count, capped file/description/body, frontmatter-only
 * description. Measured before: 10/11 hostile cases succeeded, including a
 * symlinked SKILL.md leaking an outside file into the library catalog, a
 * 5MB body / 100k description / 300-skill flood entering it unbounded, a
 * newline directory name landing in the skill id, a body `description:`
 * line spoofing catalog metadata, and a FIFO SKILL.md hanging catalog
 * builds forever.
 */
const WORKSPACE_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const MAX_WORKSPACE_SKILLS = 200;
const MAX_WORKSPACE_SKILL_SCAN = 1000;
const MAX_WORKSPACE_SKILL_FILE_BYTES = 64 * 1024;
const MAX_WORKSPACE_SKILL_BODY_CHARS = 20_000;
const MAX_WORKSPACE_SKILL_DESC_CHARS = 300;

function workspaceSkills(w) {
  // A symlinked/non-directory .winkit or skills component would move every
  // read below outside the workspace; missing components are fine.
  for (const rel of [".winkit", path.join(".winkit", "skills")]) {
    let st = null;
    try { st = fs.lstatSync(path.join(w.work, rel)); } catch { st = null; }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return [];
  }
  const dir = path.join(w.work, ".winkit", "skills");
  const names = [];
  let handle = null;
  try {
    handle = fs.opendirSync(dir);
    let entry = null;
    while ((entry = handle.readSync()) !== null) {
      // Dirent.isDirectory() is false for a symlink to a directory; the slug
      // rule also drops names that would inject into ids or collide after
      // activation slugification ("a b" vs "a-b").
      if (entry.isDirectory() && WORKSPACE_SKILL_SLUG_RE.test(entry.name)) {
        names.push(entry.name);
        if (names.length >= MAX_WORKSPACE_SKILL_SCAN) break;
      }
    }
  } catch { return []; } finally {
    try { handle?.closeSync(); } catch (e) { logCatch('skills:closeDir', e); }
  }
  const out = [];
  // O_NONBLOCK so a planted FIFO cannot hang the catalog build; the fstat
  // isFile check then rejects it. O_NOFOLLOW rejects a symlinked SKILL.md.
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  for (const n of names.sort()) {
    if (out.length >= MAX_WORKSPACE_SKILLS) break;
    let fd = null;
    try {
      fd = fs.openSync(path.join(dir, n, "SKILL.md"), flags);
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > MAX_WORKSPACE_SKILL_FILE_BYTES) continue;
      const text = fs.readFileSync(fd, "utf8");
      // Description only from a leading frontmatter block (a body
      // `description:` line must not spoof catalog metadata), single-line
      // and capped like the TS store.
      const front = text.match(/^---\n([\s\S]*?)\n---\s*/);
      let desc = "";
      if (front) {
        const m = front[1].match(/^description:\s*(.*)$/m);
        if (m) desc = m[1].replace(/\s+/g, " ").trim().slice(0, MAX_WORKSPACE_SKILL_DESC_CHARS);
      }
      const body = (front ? text.slice(front[0].length) : text).slice(0, MAX_WORKSPACE_SKILL_BODY_CHARS);
      out.push({ id: "skill:workspace:" + n, kind: "skill", name: n, description: desc, skill: body, tags: ["workspace"] });
    } catch (e) { logCatch('skills:skipUnreadable', e); /* unreadable/hostile skill: skip, never fail the catalog */ } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch (e) { logCatch('skills:closeFd', e); } }
    }
  }
  return out;
}

/** Builds and writes the library catalog the winkit-library MCP searches. */
export function writeLibraryCatalog(w, { mcpServers = {}, custom = [] } = {}) {
  const items = [...BUILTIN_LIBRARY_TOOLS, ...BUILTIN_SKILLS, ...workspaceSkills(w)];
  const known = new Set(items.map((i) => i.server).filter(Boolean));
  for (const name of Object.keys(mcpServers || {})) {
    if (known.has(name) || name === "winkit-library") continue;
    items.push({ id: "mcp:" + name, kind: "mcp", name, description: "MCP server configured for this workspace.", server: name });
  }
  for (const c of custom) items.push({ id: "connector:" + c.id, kind: "connector", name: c.name, description: c.description || "" });
  const catalog = { version: 1, generatedAt: new Date().toISOString(), items };
  atomicWrite(path.join(libraryDir(w), "catalog.json"), JSON.stringify(catalog, null, 2));
  return catalog;
}

export function readLibraryState(w) {
  const dir = path.join(w.work, LIBRARY_DIR);
  const catalog = readJsonFile(path.join(dir, "catalog.json")) || { generatedAt: null, items: [] };
  const pinned = readJsonFile(path.join(dir, "pinned.json"));
  const eph = readJsonFile(path.join(dir, "ephemeral.json"));
  return {
    generatedAt: catalog.generatedAt,
    items: Array.isArray(catalog.items) ? catalog.items.map(({ skill, ...rest }) => rest) : [],
    pinned: pinned && Array.isArray(pinned.pinned) ? pinned.pinned : [],
    activeForTask: eph && Array.isArray(eph.activated) ? eph.activated.map((a) => a.id) : [],
  };
}

export function setLibraryPinned(w, pinned) {
  const list = Array.isArray(pinned) ? [...new Set(pinned.filter((x) => typeof x === "string" && x.length <= 200))].slice(0, 500) : [];
  atomicWrite(path.join(libraryDir(w), "pinned.json"), JSON.stringify({ pinned: list }, null, 2));
  return list;
}

/** Starts a task: clears any stale task activations and records the new task id. */
export function beginLibraryTask(w, taskId) {
  atomicWrite(path.join(libraryDir(w), "ephemeral.json"), JSON.stringify({ taskId, activated: [] }, null, 2));
}

/**
 * Ends a task: removes task-scoped activations and the skill files they materialized.
 * Pinned workspace defaults (pinned.json) are never touched.
 */
export function resetLibraryTask(w) {
  const dir = path.join(w.work, LIBRARY_DIR);
  const eph = readJsonFile(path.join(dir, "ephemeral.json"));
  const pinned = new Set((readJsonFile(path.join(dir, "pinned.json")) || {}).pinned || []);
  const removed = [];
  for (const a of (eph && Array.isArray(eph.activated) ? eph.activated : [])) {
    if (!a || pinned.has(a.id)) continue;
    removed.push(a.id);
    if (a.kind === "skill") {
      const s = String(a.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
      try { fs.rmSync(path.join(w.work, ".claude", "skills", "winkit-" + s), { recursive: true, force: true }); } catch (e) { logCatch("b2:resetLibraryTask", e); }
    }
  }
  atomicWrite(path.join(libraryDir(w), "ephemeral.json"), JSON.stringify({ taskId: null, activated: [] }, null, 2));
  return removed;
}

/* ───────────────────────── contexts: per-turn budget + winkit-contexts MCP ───────────────────────── */

export const DEFAULT_MAX_CONTEXT_TOKENS = 200_000;
export const MIN_MAX_CONTEXT_TOKENS = 1_000;
export const MAX_MAX_CONTEXT_TOKENS = 1_000_000;
export const CONTEXT_CHARS_PER_TOKEN = 4;
const CONTEXTS_DIR = path.join(".winkit", "contexts");
const CONTEXT_INDEX_FILE = "index.json";
// Pin/prune sidecar, shared byte-for-byte with the VM's contexts MCP (shared/contexts.mjs).
const CONTEXT_STATE_PATH = CONTEXT_STATE_FILE;
const MAX_CONTEXT_ENTRIES = 200;
const TEXT_FILE_RE = /\.(md|markdown|txt|json|jsonl|ya?ml|toml|csv|tsv|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|sh|bash|zsh|sql|ini|cfg|conf|env\.example|log|rst|tex)$/i;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "__pycache__", ".venv", "venv"]);

/** Normalizes a user/client max-context-per-turn value; null when absent or invalid. */
export function normalizeMaxContextTokens(value) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(Math.min(MAX_MAX_CONTEXT_TOKENS, Math.max(MIN_MAX_CONTEXT_TOKENS, n)));
}

/**
 * Per-turn max context budget for every context: the explicit user setting wins, then the
 * compiled plan's maxContextPerTurn, then the plan's effective cap, then the 200k default.
 */
export function resolveMaxContextTokens(body = {}, plan = null) {
  return (
    normalizeMaxContextTokens(body && body.maxContextTokens) ??
    normalizeMaxContextTokens(plan && plan.memory && plan.memory.maxContextPerTurn) ??
    normalizeMaxContextTokens(plan && plan.memory && plan.memory.effectiveContextCap) ??
    DEFAULT_MAX_CONTEXT_TOKENS
  );
}

function isTextBuffer(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

function walkTextFiles(root, rel, out, depth = 0) {
  if (depth > 6 || out.length >= MAX_CONTEXT_ENTRIES) return;
  let entries = [];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= MAX_CONTEXT_ENTRIES) return;
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walkTextFiles(root, r, out, depth + 1);
    } else if (e.isFile() && TEXT_FILE_RE.test(e.name)) {
      out.push(r);
    }
  }
}

const contextSlug = (s) => String(s).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "context";

/** Reads the pin/prune sidecar defensively; corrupt or hostile content becomes an empty state. */
export function readContextState(w) {
  return normalizeContextState(readJsonFile(path.join(w.work, CONTEXT_STATE_PATH)));
}

/** Persists the pin/prune sidecar atomically (the VM MCP reads the same file). */
function writeContextState(w, state) {
  const file = path.join(w.work, CONTEXT_STATE_PATH);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify(state, null, 2));
  return state;
}

/**
 * Reads at most maxChars of one workspace-relative context source, refusing anything that
 * escapes the workspace. Bounded so pinning a huge file never loads it whole.
 */
function readContextSourceText(root, source, maxChars) {
  const limit = Math.max(0, Math.round(Number(maxChars) || 0));
  if (!limit || typeof source !== "string" || !source || source.includes("\0")) return "";
  const base = path.resolve(root);
  const full = path.resolve(base, source);
  if (full !== base && !full.startsWith(base + path.sep)) return "";
  try {
    const real = fs.realpathSync(full);
    const realBase = fs.realpathSync(base);
    if (real !== realBase && !real.startsWith(realBase + path.sep)) return "";
    if (!fs.statSync(real).isFile()) return "";
    const fd = fs.openSync(real, "r");
    try {
      const buf = Buffer.alloc(limit);
      const n = fs.readSync(fd, buf, 0, limit, 0);
      return buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}


/**
 * Collects the workspace's contexts (metadata + workspace-relative source only; never bodies):
 * long-term / short-term memory, user-provided context files in .winkit/contexts, uploaded text
 * attachments and text files of repositories cloned into /workspace.
 */
export function collectWorkspaceContexts(w, { attachments = [], repos = [] } = {}) {
  const work = w.work;
  const out = [];
  const seen = new Set();
  const add = (entry) => {
    if (out.length >= MAX_CONTEXT_ENTRIES) return;
    let id = entry.id;
    for (let i = 2; seen.has(id); i++) id = entry.id + "-" + i;
    seen.add(id);
    out.push({ ...entry, id });
  };
  const exists = (rel) => {
    try { return fs.statSync(path.join(work, rel)).isFile(); } catch { return false; }
  };
  if (exists(LTM_FILE)) add({ id: "memory:long-term", name: "Long-Term Memory", kind: "memory", description: "Workspace long-term memory (" + LTM_FILE + ")", source: LTM_FILE });
  if (exists(".winkit/stm.json")) add({ id: "memory:short-term", name: "Short-Term Memory", kind: "memory", description: "Pinned short-term scratchpad (.winkit/stm.json)", source: ".winkit/stm.json" });

  const userDir = path.join(work, CONTEXTS_DIR);
  let userFiles = [];
  try {
    // index.json and state.json are the context plane's own metadata, never contexts.
    userFiles = fs.readdirSync(userDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name !== CONTEXT_INDEX_FILE && e.name !== path.basename(CONTEXT_STATE_PATH) && TEXT_FILE_RE.test(e.name)).map((e) => e.name).sort();
  } catch (e) { logCatch("b2:exists", e); }
  for (const f of userFiles) add({ id: "context:" + contextSlug(f), name: f, kind: "context", description: "Workspace context file (.winkit/contexts/" + f + ")", source: CONTEXTS_DIR.split(path.sep).join("/") + "/" + f });

  for (const name of attachments) {
    const rel = "uploads/" + name;
    if (!exists(rel)) continue;
    let text = TEXT_FILE_RE.test(name);
    if (!text && !/\.(png|jpe?g|gif|webp|bmp|svg|pdf|zip|gz|tar|mp4|mov|docx?|xlsx?|pptx?)$/i.test(name)) {
      try { text = isTextBuffer(fs.readFileSync(path.join(work, rel)).subarray(0, 8000)); } catch { text = false; }
    }
    if (text) add({ id: "file:" + contextSlug(name), name, kind: "file", description: "Attached file (/workspace/uploads/" + name + ")", source: rel });
  }

  if (repos.length) {
    let dirs = [];
    try { dirs = fs.readdirSync(work, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "uploads" && !SKIP_DIRS.has(e.name)); } catch (e) { logCatch("b2:exists", e); }
    for (const d of dirs) {
      if (!fs.existsSync(path.join(work, d.name, ".git"))) continue;
      const files = [];
      walkTextFiles(work, d.name, files);
      for (const rel of files) add({ id: "repo:" + contextSlug(rel), name: rel, kind: "repo", description: "Repository file (/workspace/" + rel + ")", source: rel });
    }
  }
  return out;
}

/**
 * Writes <workspace>/.winkit/contexts/index.json (visible in the VM at /workspace/...) for this run.
 * Each context carries the same maxContextTokens: the user's max context per turn.
 */
export function writeContextsIndex(w, { maxContextTokens, attachments = [], repos = [] } = {}) {
  const budget = normalizeMaxContextTokens(maxContextTokens) ?? DEFAULT_MAX_CONTEXT_TOKENS;
  const states = readContextState(w);
  const contexts = mergeContextState(collectWorkspaceContexts(w, { attachments, repos }), states).map((c) => ({ ...c, maxContextTokens: budget }));
  const index = { version: 1, workspaceId: w.id, generatedAt: new Date().toISOString(), maxContextTokens: budget, charsPerToken: CONTEXT_CHARS_PER_TOKEN, contexts };
  const dir = path.join(w.work, CONTEXTS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  atomicWrite(path.join(dir, CONTEXT_INDEX_FILE), JSON.stringify(index, null, 2));
  // Runtime-only extras for the prompt summary: the state map and the root pinned bodies are read from.
  return { ...index, states: states.states, workspaceRoot: w.work };
}

const oneLineText = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/**
 * Compact system-prompt summary: pinned contexts first with their bodies inlined under the
 * shared hard caps, auto contexts as one short line each, pruned contexts omitted entirely.
 */
export function contextsPromptSummary(index) {
  const budget = index && index.maxContextTokens ? index.maxContextTokens : DEFAULT_MAX_CONTEXT_TOKENS;
  const list = index && Array.isArray(index.contexts) ? index.contexts : [];
  const states = normalizeContextState(index && index.states ? { version: 1, states: index.states } : null);
  const root = index && typeof index.workspaceRoot === "string" ? index.workspaceRoot : "";
  const entries = root ? withPinnedBodies(list, states, (entry, maxChars) => readContextSourceText(root, entry.source, maxChars)) : list;
  const lines = ["<winkit_contexts max_context_per_turn=\"" + budget + "\">", ...contextSummaryLines({ ...(index || {}), contexts: entries }, states)];
  lines.push("Pinned bodies are inlined above under a hard cap. Use the winkit-contexts MCP tools: list_contexts to inspect sizes and sections, read_context to read a whole context (up to the " + budget + "-token per-turn budget) or a slice (section, startLine/endLine, offset/limit), search_context to find relevant lines, and pin_context/prune_context to change what is inlined or omitted. Load only what the current step needs.");
  lines.push("</winkit_contexts>");
  return lines.join("\n");
}

/** Index entries for the state routes: the last written index, or a fresh collection. */
function currentContextsIndex(w) {
  const index = readJsonFile(path.join(w.work, CONTEXTS_DIR, CONTEXT_INDEX_FILE));
  const contexts = index && Array.isArray(index.contexts) ? index.contexts : collectWorkspaceContexts(w, {});
  const max = normalizeMaxContextTokens(index && index.maxContextTokens) ?? DEFAULT_MAX_CONTEXT_TOKENS;
  return { contexts, max };
}

/** GET /contexts/state payload: index entries stamped with their pin/prune state. */
export function contextStateResponse(w) {
  const { contexts, max } = currentContextsIndex(w);
  return contextStatePayload(contexts, readContextState(w), max);
}

/** POST /contexts/state: validate against the index, persist one id's state, return the new payload. */
export function contextStateChange(w, input) {
  const { contexts, max } = currentContextsIndex(w);
  const change = validateContextStateChange(input, contexts.map((c) => c.id));
  if (!change.ok) throw new HttpError(change.status, change.error);
  const next = writeContextState(w, applyContextStateChange(readContextState(w), change.id, change.state));
  return contextStatePayload(contexts, next, max);
}

const BUILTIN_CONNECTOR_PURPOSES = {
  computer: "desktop observe/act on the live VM screen",
  playwright: "Playwright browser automation on the visible VM Chromium",
  "browser-local": "fallback DOM tools for the VM Chromium",
  "winkit-plugins": "app plugin discovery and invocation",
  "winkit-contexts": "list/read/search workspace contexts on demand",
  "winkit-library": "search the tools/connectors/MCP/skills library; activate skills for this task only",
  "winkit-models": "inspect providers/models and switch models or add a provider key mid-task (agent-managed routing)",
  "browser-cloud": "parallel headless web research",
};

/**
 * Compact one-line-per-connector index for the system prompt (no tool schemas).
 * `services` lists connected service connectors (proxy service names); each is reachable
 * from the VM at http://127.0.0.1:8787/<service> with auth injected by the host proxy —
 * no token exists inside the VM, so never ask for or print one.
 */
export function connectorsPromptIndex(mcpServers = {}, purposes = {}, services = []) {
  const names = Object.keys(mcpServers || {});
  const connected = (services || []).filter((svc) => Object.hasOwn(SERVICE_CONNECTORS, svc));
  if (!names.length && !connected.length) return "";
  const lines = ["<winkit_connectors>"];
  for (const n of names) {
    const purpose = purposes[n] || BUILTIN_CONNECTOR_PURPOSES[n] || "MCP connector";
    lines.push("- " + n + ": " + oneLineText(purpose, 90));
  }
  for (const svc of connected) {
    lines.push("- " + SERVICE_CONNECTORS[svc].label + " API: http://127.0.0.1:" + SECRET_BRIDGE_PORT + "/" + svc + " (host proxy injects auth; call it like the real API, e.g. curl http://127.0.0.1:" + SECRET_BRIDGE_PORT + "/" + svc + "/…)");
  }
  if (names.length) lines.push("Tool schemas load on demand: search for and load only the connector tools a step needs.");
  lines.push("</winkit_connectors>");
  return lines.join("\n");
}

/** Claude Code deferred MCP tool loading; respects an explicit ENABLE_TOOL_SEARCH override. */
export function toolSearchSetting(env = process.env) {
  const v = env && typeof env.ENABLE_TOOL_SEARCH === "string" ? env.ENABLE_TOOL_SEARCH.trim() : "";
  return v || "auto:5";
}


/* ───────────────────────── connectors: vault-backed connector + custom MCP store ───────────────────────── */

const CONNECTORS_FILE = () => path.join(HOME, "connectors.json");
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9:._/-]{0,120}$/i;
const CONNECTOR_ENV_RE = /^[A-Z_][A-Z0-9_]{0,80}$/;
const CONNECTOR_HEADER_RE = /^[A-Za-z0-9-]{1,80}$/;
const CONNECTOR_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONNECTOR_STDIO_COMMANDS = new Set(["npx", "node", "python", "python3", "uvx", "uv", "docker", "bunx", "deno"]);
const CONNECTOR_CATEGORIES = new Set(["Productivity", "Developer", "Communication", "Data & Web", "Custom"]);
const BUILTIN_MCP_NAMES = new Set(["computer", "playwright", "browser-local", "browser-cloud", "winkit-plugins", "winkit-contexts", "winkit-library", "winkit-models"]);

/* Vault v2 envelope helpers — same on-disk format as src/lib/server/vault.ts:
   per-entry DEK wrapped by a versioned KEK (kekId), keyring current+previous,
   AAD bound to "<owner>:<name>", v1 readable + migrated on write, audit log
   without secret material, keyed HMAC fingerprints. Keep in lockstep. */
function vaultKekId(key) {
  return Buffer.from(crypto.hkdfSync("sha256", key, "winkit-vault-v2", "kek-id", 8)).toString("hex");
}
function vaultParseKey(raw) {
  const s = String(raw).trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
  const b = Buffer.from(s, "base64");
  return b.length === 32 ? b : null;
}
function vaultReadKeyFile(file) {
  try {
    const k = fs.readFileSync(file);
    if (k.length !== 32) throw new Error(path.basename(file) + " is corrupt (" + k.length + " bytes, expected 32); refusing to overwrite it");
    return k;
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
function vaultKeyring(home, create) {
  const ring = [];
  const current = vaultMasterKey(home, create);
  if (current.length === 32) ring.push({ kekId: vaultKekId(current), key: current });
  let previous = null;
  if (process.env.WINKIT_VAULT_KEY_PREVIOUS) {
    previous = vaultParseKey(process.env.WINKIT_VAULT_KEY_PREVIOUS);
    if (!previous) throw new Error("WINKIT_VAULT_KEY_PREVIOUS must be 32 bytes (base64 or hex)");
  } else if (!process.env.WINKIT_VAULT_KEY) {
    previous = vaultReadKeyFile(path.join(home, "vault.key.previous"));
  }
  if (previous && !ring.some((r) => r.kekId === vaultKekId(previous))) ring.push({ kekId: vaultKekId(previous), key: previous });
  return ring;
}
function vaultSeal(key, plaintext, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function vaultUnseal(key, sealed, aad) {
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(sealed.data, "base64")), d.final()]);
}
const vaultValueAad = (id) => "winkit-vault:v2:value:" + id;
const vaultWrapAad = (kekId, id) => "winkit-vault:v2:wrap:" + kekId + ":" + id;
function vaultEncryptEntry(id, value, updatedAt, current) {
  const dek = crypto.randomBytes(32);
  return {
    ...vaultSeal(dek, Buffer.from(String(value), "utf8"), vaultValueAad(id)),
    kekId: current.kekId,
    wrappedDek: vaultSeal(current.key, dek, vaultWrapAad(current.kekId, id)),
    updatedAt,
  };
}
function vaultDecryptEntry(id, record, ring) {
  const kek = ring.find((r) => r.kekId === record.kekId);
  if (!kek) throw new Error("vault entry " + id + " is wrapped under unknown kek " + record.kekId + "; set WINKIT_VAULT_KEY_PREVIOUS to the previous master key to read/rewrap it");
  const dek = vaultUnseal(kek.key, record.wrappedDek, vaultWrapAad(record.kekId, id));
  return vaultUnseal(dek, record, vaultValueAad(id)).toString("utf8");
}
function vaultAudit(home, action, fields = {}) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = path.join(home, "vault-audit.jsonl");
  const fd = fs.openSync(file, "a", 0o600);
  try {
    fs.writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), action, ...fields }) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.chmodSync(file, 0o600); } catch (e) { if (typeof logCatch === "function") logCatch("vault:audit-chmod", e); }
}
function vaultFingerprint(home, value) {
  const key = vaultMasterKey(home, false);
  if (key.length !== 32) return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
  const fpKey = Buffer.from(crypto.hkdfSync("sha256", key, "winkit-vault-v2", "fingerprint", 32));
  return crypto.createHmac("sha256", fpKey).update(String(value)).digest("hex").slice(0, 12);
}
function readVaultRecords(home) {
  let raw;
  try { raw = fs.readFileSync(path.join(home, "vault.enc"), "utf8"); } catch (e) {
    if (e.code === "ENOENT") return { entries: {}, legacy: null };
    throw e;
  }
  const parsed = JSON.parse(raw);
  if (parsed.alg !== "aes-256-gcm") throw new Error("unsupported vault format");
  if (parsed.v === 2) {
    if (!parsed.entries || typeof parsed.entries !== "object") throw new Error("unsupported vault format");
    return { entries: parsed.entries, legacy: null };
  }
  if (parsed.v !== 1) throw new Error("unsupported vault format");
  const ring = vaultKeyring(home, false);
  if (!ring.length) throw new Error("vault key missing");
  let lastError = null;
  for (const { key } of ring) {
    try {
      const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parsed.iv, "base64"));
      d.setAuthTag(Buffer.from(parsed.tag, "base64"));
      const plain = Buffer.concat([d.update(Buffer.from(parsed.data, "base64")), d.final()]);
      return { entries: {}, legacy: JSON.parse(plain.toString("utf8")).secrets || {} };
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error("vault decrypt failed");
}
function writeVaultRecords(entries, legacy, home) {
  const ring = vaultKeyring(home, true);
  const current = ring[0];
  let migrated = 0;
  let rewrapped = 0;
  const out = { ...entries };
  if (legacy) {
    for (const [id, entry] of Object.entries(legacy)) {
      if (!out[id]) out[id] = vaultEncryptEntry(id, entry.value, entry.updatedAt, current);
      migrated++;
    }
  }
  for (const [id, record] of Object.entries(out)) {
    if (record.kekId === current.kekId) continue;
    const old = ring.find((r) => r.kekId === record.kekId);
    if (!old) continue; // unknown KEK: preserve verbatim, fail closed on read
    try {
      const dek = vaultUnseal(old.key, record.wrappedDek, vaultWrapAad(record.kekId, id));
      out[id] = { ...record, kekId: current.kekId, wrappedDek: vaultSeal(current.key, dek, vaultWrapAad(current.kekId, id)) };
      rewrapped++;
    } catch (e) {
      // Corrupt wrapped DEK: preserve verbatim; reads of this entry fail closed.
      if (typeof logCatch === "function") logCatch("vault:rewrap-preserve-corrupt", e);
    }
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = path.join(home, "vault.enc");
  const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ v: 2, alg: "aes-256-gcm", kekId: current.kekId, entries: out }), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (e) { if (typeof logCatch === "function") logCatch("vault:enc-chmod", e); }
  return { migrated, rewrapped, kekId: current.kekId };
}

/** Host SecretVault writer sharing the on-disk format of src/lib/server/vault.ts. */
export function vaultSet(owner, name, value, home = HOME) {
  if (!value) throw new HttpError(400, "secret value is empty");
  const id = owner + ":" + name;
  const { entries, legacy } = readVaultRecords(home);
  const ring = vaultKeyring(home, true);
  entries[id] = vaultEncryptEntry(id, String(value), new Date().toISOString(), ring[0]);
  if (legacy) delete legacy[id];
  const { migrated, rewrapped, kekId } = writeVaultRecords(entries, legacy, home);
  if (migrated) vaultAudit(home, "migrate", { count: migrated, kekId });
  if (rewrapped) vaultAudit(home, "rewrap", { count: rewrapped, kekId });
  vaultAudit(home, "set", { owner, name, fingerprint: vaultFingerprint(home, value), kekId });
}
export function vaultDelete(owner, name, home = HOME) {
  const id = owner + ":" + name;
  const { entries, legacy } = readVaultRecords(home);
  if (!entries[id] && !(legacy && legacy[id])) return false;
  delete entries[id];
  if (legacy) delete legacy[id];
  const { migrated, rewrapped, kekId } = writeVaultRecords(entries, legacy, home);
  if (migrated) vaultAudit(home, "migrate", { count: migrated, kekId });
  if (rewrapped) vaultAudit(home, "rewrap", { count: rewrapped, kekId });
  vaultAudit(home, "delete", { owner, name, kekId });
  return true;
}

const connectorVaultOwner = (workspaceId) => "connectors:" + workspaceId;
const secretFingerprint = (v) => vaultFingerprint(HOME, v);

function readConnectorStore() {
  const j = readJsonFile(CONNECTORS_FILE());
  return j && typeof j === "object" && j.workspaces && typeof j.workspaces === "object" ? { v: 1, workspaces: j.workspaces } : { v: 1, workspaces: {} };
}
function writeConnectorStore(store) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const file = CONNECTORS_FILE();
  const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (e) { logCatch("b1:writeConnectorStore", e); }
}
function workspaceConnectors(store, id) {
  const w = store.workspaces[id];
  return {
    items: w && w.items && typeof w.items === "object" ? w.items : {},
    custom: w && Array.isArray(w.custom) ? w.custom : [],
  };
}

/** User-saved custom MCP connectors for a workspace (listed in the unified library). */
function customConnectorsFor(workspaceId) {
  return workspaceConnectors(readConnectorStore(), workspaceId).custom;
}

const cleanText = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n) : "");

function validateSecretMap(map, keyRe, label) {
  const out = {};
  if (map === undefined || map === null) return out;
  if (typeof map !== "object" || Array.isArray(map)) throw new HttpError(400, label + " must be an object");
  for (const [k, v] of Object.entries(map)) {
    if (!keyRe.test(k)) throw new HttpError(400, "invalid " + label + " name " + k);
    if (typeof v !== "string") throw new HttpError(400, "invalid " + label + " value for " + k);
    if (v.length > 8000) throw new HttpError(400, label + " value too long");
    out[k] = v.replace(/[\r\n]+/g, "");
  }
  return out;
}

/** Splits a command-line argument string with shell-like quoting (no expansion). */
export function splitConnectorArgs(text) {
  const out = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(text || "")))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

/** Validates a custom MCP definition; secret values are returned separately from the stored config. */
export function validateCustomMcp(input = {}) {
  if (!input || typeof input !== "object") input = {};
  const name = cleanText(input.name, 64);
  if (!CONNECTOR_NAME_RE.test(name)) throw new HttpError(400, "name must be letters, digits, dot, dash or underscore");
  if (BUILTIN_MCP_NAMES.has(name)) throw new HttpError(409, name + " is a built-in server name");
  const transport = ["stdio", "http", "sse"].includes(input.transport) ? input.transport : "stdio";
  const def = {
    id: "custom:" + name,
    name,
    description: cleanText(input.description, 200),
    category: CONNECTOR_CATEGORIES.has(input.category) ? input.category : "Custom",
    transport,
    enabled: input.enabled !== false,
  };
  if (transport === "stdio") {
    const command = cleanText(input.command, 200);
    if (!CONNECTOR_STDIO_COMMANDS.has(command)) throw new HttpError(400, "command must be one of " + [...CONNECTOR_STDIO_COMMANDS].join(", "));
    const args = Array.isArray(input.args) ? input.args : typeof input.args === "string" ? splitArgs(input.args) : [];
    if (args.length > 64 || !args.every((a) => typeof a === "string" && a.length <= 1000 && !/[\r\n\0]/.test(a))) throw new HttpError(400, "invalid args");
    def.command = command;
    def.args = args;
  } else {
    const url = cleanText(input.url, 2000);
    let u;
    try { u = new URL(url); } catch { throw new HttpError(400, "invalid URL"); }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) throw new HttpError(400, "remote MCP URLs must use HTTPS (http is allowed for localhost)");
    if (u.username || u.password) throw new HttpError(400, "put credentials in headers, not in the URL");
    def.url = u.toString();
  }
  return { def, env: validateSecretMap(input.env, CONNECTOR_ENV_RE, "env"), headers: validateSecretMap(input.headers, CONNECTOR_HEADER_RE, "header") };
}

/** Public (secret-free) view of a workspace's connectors. */
export function listConnectors(workspaceId) {
  const store = readConnectorStore();
  const { items, custom } = workspaceConnectors(store, workspaceId);
  const owner = connectorVaultOwner(workspaceId);
  let vault = { secrets: {} };
  try { vault = readVault(); } catch (e) { logCatch("b2:listConnectors", e); }
  const itemOut = {};
  for (const [id, it] of Object.entries(items)) {
    const secrets = {};
    for (const envName of it.secretNames || []) {
      const v = vault.secrets[owner + ":item:" + id + ":" + envName]?.value;
      secrets[envName] = { hasSecret: !!v, fingerprint: v ? secretFingerprint(v) : null };
    }
    itemOut[id] = { id, enabled: it.enabled !== false, secrets, updatedAt: it.updatedAt || null };
  }
  const customOut = custom.map((c) => {
    const stored = [...(c.secretEnv || []).map((n) => n), ...(c.secretHeaders || []).map((h) => "header:" + h)].filter((n) => vault.secrets[owner + ":custom:" + c.name + ":" + n]);
    return { ...c, hasSecrets: stored.length > 0, secretCount: stored.length };
  });
  return { workspaceId, items: itemOut, custom: customOut };
}

/** Saves a built-in connector's credentials (vault) and/or enabled flag. body: { id, secrets?, enabled? } */
export function saveConnectorItem(workspaceId, body = {}) {
  const id = cleanText(body.id, 121);
  if (!CONNECTOR_ID_RE.test(id)) throw new HttpError(400, "invalid connector id");
  const store = readConnectorStore();
  const ws = (store.workspaces[workspaceId] ||= { items: {}, custom: [] });
  ws.items ||= {};
  const cur = ws.items[id] || { enabled: true, secretNames: [] };
  const owner = connectorVaultOwner(workspaceId);
  if (body.secrets !== undefined) {
    const secrets = validateSecretMap(body.secrets, CONNECTOR_ENV_RE, "secret");
    for (const [k, v] of Object.entries(secrets)) {
      if (v) {
        vaultSet(owner, "item:" + id + ":" + k, v);
        cur.secretNames = [...new Set([...(cur.secretNames || []), k])];
      } else {
        vaultDelete(owner, "item:" + id + ":" + k);
        cur.secretNames = (cur.secretNames || []).filter((n) => n !== k);
      }
    }
  }
  if (typeof body.enabled === "boolean") cur.enabled = body.enabled;
  cur.updatedAt = new Date().toISOString();
  ws.items[id] = cur;
  writeConnectorStore(store);
  return listConnectors(workspaceId);
}

export function removeConnectorItem(workspaceId, id) {
  const store = readConnectorStore();
  const { items } = workspaceConnectors(store, workspaceId);
  const cur = items[id];
  if (!cur) return listConnectors(workspaceId);
  for (const n of cur.secretNames || []) vaultDelete(connectorVaultOwner(workspaceId), "item:" + id + ":" + n);
  delete store.workspaces[workspaceId].items[id];
  writeConnectorStore(store);
  return listConnectors(workspaceId);
}

/** Creates or updates a custom MCP server. Secret env/header values go to the vault only. */
export function saveCustomMcp(workspaceId, body = {}) {
  const { def, env, headers } = validateCustomMcp(body);
  const store = readConnectorStore();
  const ws = (store.workspaces[workspaceId] ||= { items: {}, custom: [] });
  ws.custom ||= [];
  const prev = ws.custom.find((c) => c.name === def.name);
  const owner = connectorVaultOwner(workspaceId);
  const secretEnv = new Set(prev ? prev.secretEnv || [] : []);
  const secretHeaders = new Set(prev ? prev.secretHeaders || [] : []);
  if (body.env !== undefined) {
    for (const [k, v] of Object.entries(env)) {
      if (v) { vaultSet(owner, "custom:" + def.name + ":" + k, v); secretEnv.add(k); }
      else { vaultDelete(owner, "custom:" + def.name + ":" + k); secretEnv.delete(k); }
    }
  }
  if (body.headers !== undefined) {
    for (const [k, v] of Object.entries(headers)) {
      const key = "header:" + k;
      if (v) { vaultSet(owner, "custom:" + def.name + ":" + key, v); secretHeaders.add(k); }
      else { vaultDelete(owner, "custom:" + def.name + ":" + key); secretHeaders.delete(k); }
    }
  }
  if (typeof body.enabled === "boolean") def.enabled = body.enabled;
  else if (prev) def.enabled = prev.enabled !== false;
  const now = new Date().toISOString();
  const record = { ...def, secretEnv: [...secretEnv], secretHeaders: [...secretHeaders], updatedAt: now, createdAt: prev ? prev.createdAt : now };
  ws.custom = [...ws.custom.filter((c) => c.name !== def.name), record];
  writeConnectorStore(store);
  return listConnectors(workspaceId);
}

export function removeCustomMcp(workspaceId, name) {
  const store = readConnectorStore();
  const { custom } = workspaceConnectors(store, workspaceId);
  const prev = custom.find((c) => c.name === name);
  if (prev) {
    const owner = connectorVaultOwner(workspaceId);
    for (const n of prev.secretEnv || []) vaultDelete(owner, "custom:" + name + ":" + n);
    for (const n of prev.secretHeaders || []) vaultDelete(owner, "custom:" + name + ":header:" + n);
    store.workspaces[workspaceId].custom = custom.filter((c) => c.name !== name);
    writeConnectorStore(store);
  }
  return listConnectors(workspaceId);
}

const mcpEnvPrefix = (name) => "WINKIT_MCP_" + String(name).toUpperCase().replace(/[^A-Z0-9]/g, "_");

/**
 * Runtime activation: merges vault-backed connector secrets into secretEnv and enabled custom MCP
 * servers into mcpServers. Secrets are referenced as env-name placeholders, never inlined.
 * Returns connector purposes for the compact prompt index and disabled connector env names.
 */
export function activateWorkspaceConnectors(workspaceId, mcpServers, secretEnv = {}) {
  const store = readConnectorStore();
  const { items, custom } = workspaceConnectors(store, workspaceId);
  const owner = connectorVaultOwner(workspaceId);
  const purposes = {};
  const disabledEnv = new Set();
  const get = (n) => { try { return vaultGet(owner, n); } catch { return null; } };
  for (const [id, it] of Object.entries(items)) {
    for (const n of it.secretNames || []) {
      if (it.enabled === false) { disabledEnv.add(n); continue; }
      const v = get("item:" + id + ":" + n);
      if (v && !secretEnv[n]) secretEnv[n] = v;
    }
  }
  for (const n of disabledEnv) if (!Object.values(items).some((it) => it.enabled !== false && (it.secretNames || []).includes(n))) delete secretEnv[n];
  for (const c of custom) {
    if (c.enabled === false || BUILTIN_MCP_NAMES.has(c.name)) continue;
    const cfg = {};
    if (c.transport === "stdio") {
      cfg.command = c.command;
      cfg.args = Array.isArray(c.args) ? c.args : [];
      if ((c.secretEnv || []).length) {
        cfg.env = {};
        for (const n of c.secretEnv) {
          const v = get("custom:" + c.name + ":" + n);
          if (!v) continue;
          const envName = secretEnv[n] && secretEnv[n] !== v ? mcpEnvPrefix(c.name) + "_" + n : n;
          secretEnv[envName] = v;
          cfg.env[n] = "$" + "{" + envName + "}";
        }
      }
    } else {
      cfg.type = c.transport === "sse" ? "sse" : "http";
      cfg.url = c.url;
      if ((c.secretHeaders || []).length) {
        cfg.headers = {};
        for (const h of c.secretHeaders) {
          const v = get("custom:" + c.name + ":header:" + h);
          if (!v) continue;
          const envName = mcpEnvPrefix(c.name) + "_H_" + h.toUpperCase().replace(/[^A-Z0-9]/g, "_");
          secretEnv[envName] = v;
          cfg.headers[h] = "$" + "{" + envName + "}";
        }
      }
    }
    mcpServers[c.name] = cfg;
    purposes[c.name] = c.description || (c.transport === "stdio" ? "custom stdio MCP server" : "custom remote MCP server");
  }
  return { purposes, disabledEnv };
}

/**
 * Resolves host-proxy service tokens for a workspace: vault first (enabled connector items),
 * then legacy values forwarded in the run body. A service whose connector items are all
 * disabled resolves to "" even if the body carries a stale legacy value. The result feeds
 * w.secrets for the secret proxy; these values must never enter the VM/agent env.
 */
export function resolveServiceSecrets(workspaceId, bodyConnectors = {}) {
  const store = readConnectorStore();
  const { items } = workspaceConnectors(store, workspaceId);
  const owner = connectorVaultOwner(workspaceId);
  const get = (n) => { try { return vaultGet(owner, n); } catch { return null; } };
  const out = {};
  for (const [service, def] of Object.entries(SERVICE_CONNECTORS)) {
    const owners = def.connectorIds.map((id) => items[id]).filter(Boolean);
    const enabledOwners = def.connectorIds.filter((id) => items[id] && items[id].enabled !== false);
    let token = "";
    for (const id of enabledOwners) {
      for (const n of def.envNames) {
        const v = get("item:" + id + ":" + n);
        if (v) { token = v; break; }
      }
      if (token) break;
    }
    if (!token && owners.length === 0) {
      for (const n of def.envNames) if (bodyConnectors[n]) { token = String(bodyConnectors[n]); break; }
    }
    out[service] = token;
  }
  return out;
}

/** Connector id (conn:github, mcp:github, …) or bare service name -> proxy service, or null. */
export function serviceForConnectorId(id) {
  const raw = String(id || "");
  if (Object.hasOwn(SERVICE_CONNECTORS, raw)) return raw;
  for (const [service, def] of Object.entries(SERVICE_CONNECTORS)) if (def.connectorIds.includes(raw)) return service;
  return null;
}

/** Read-only identity ping per service, executed host-side with the vault token. */
const SERVICE_VERIFY = {
  github: { method: "GET", url: "https://api.github.com/user", identity: (j) => j && j.login },
  slack: { method: "GET", url: "https://slack.com/api/auth.test", identity: (j) => j && j.ok && (j.user || j.team), invalid: (j) => j && j.ok === false },
  linear: {
    method: "POST",
    url: "https://api.linear.app/graphql",
    body: JSON.stringify({ query: "{ viewer { id name } }" }),
    identity: (j) => j && j.data && j.data.viewer && j.data.viewer.name,
    invalid: (j) => !!(j && Array.isArray(j.errors) && j.errors.length && !(j.data && j.data.viewer)),
  },
  notion: { method: "GET", url: "https://api.notion.com/v1/users/me", identity: (j) => j && (j.name || (j.bot && j.bot.owner && j.bot.owner.type)) },
  vercel: { method: "GET", url: "https://api.vercel.com/v2/user", identity: (j) => j && j.user && (j.user.username || j.user.email) },
};

/**
 * Verifies a service connector's vault credential with a lightweight read-only ping.
 * Returns { service, status: "verified"|"invalid"|"unchecked", detail, checkedAt }.
 * The token is never included in the result or logs.
 */
export async function verifyServiceConnector(workspaceId, idOrService, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const service = serviceForConnectorId(idOrService);
  const checkedAt = new Date().toISOString();
  if (!service) return { service: null, status: "unchecked", detail: "not a service connector", checkedAt };
  const token = resolveServiceSecrets(workspaceId)[service];
  if (!token) return { service, status: "unchecked", detail: "no credential saved", checkedAt };
  if (SERVICE_CONNECTORS[service].channel) {
    const { verifyTelegramToken } = await import("../daemon/channels/telegram.mjs");
    return verifyTelegramToken(token, { fetchImpl, timeoutMs, checkedAt, service });
  }
  const spec = SERVICE_VERIFY[service];
  const headers = { accept: "application/json" };
  SECRET_SERVICES[service].inject(token, headers);
  if (spec.body) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetchImpl(spec.url, { method: spec.method, headers, body: spec.body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { service, status: "unchecked", detail: "could not reach " + SERVICE_CONNECTORS[service].label, checkedAt };
  }
  const j = await res.json().catch((e) => { logCatch("b1:verifyServiceConnector", e); return null; });
  if (res.status === 401 || res.status === 403 || (spec.invalid && spec.invalid(j))) {
    return { service, status: "invalid", detail: "Invalid token", checkedAt };
  }
  if (!res.ok) return { service, status: "unchecked", detail: SERVICE_CONNECTORS[service].label + " returned HTTP " + res.status, checkedAt };
  const who = spec.identity(j);
  return { service, status: "verified", detail: who ? "Verified as " + String(who).slice(0, 80) : "Verified", checkedAt };
}

/**
 * Rewrites MCP server configs so service-connector tokens never enter the VM:
 * - the GitHub MCP remote is repointed at the host proxy (127.0.0.1:8787/github/mcp),
 *   which injects Authorization host-side; dropped entirely without a GitHub credential.
 * - any other server referencing a service env name (${GH_TOKEN} etc.) or carrying a raw
 *   service token value is dropped: it cannot authenticate without leaking the token.
 * Mutates and returns mcpServers.
 */
export function rewriteProxyMcpServers(mcpServers, serviceSecrets = {}) {
  const rawValues = Object.values(serviceSecrets).filter((v) => typeof v === "string" && v.length >= 8);
  for (const [name, cfg] of Object.entries(mcpServers || {})) {
    if (!cfg || typeof cfg !== "object") continue;
    const text = JSON.stringify(cfg);
    const isGithubMcp = typeof cfg.url === "string" && /^https:\/\/api\.githubcopilot\.com\/mcp\/?$/.test(cfg.url);
    if (isGithubMcp) {
      if (!serviceSecrets.github) { delete mcpServers[name]; continue; }
      cfg.url = "http://127.0.0.1:" + SECRET_BRIDGE_PORT + "/github/mcp/";
      if (cfg.headers && typeof cfg.headers === "object") {
        for (const h of Object.keys(cfg.headers)) if (/authorization/i.test(h) || String(cfg.headers[h]).includes("${GH_TOKEN}") || rawValues.some((v) => String(cfg.headers[h]).includes(v))) delete cfg.headers[h];
        if (!Object.keys(cfg.headers).length) delete cfg.headers;
      }
      continue;
    }
    const refsServiceEnv = [...SERVICE_ENV_NAMES].some((n) => text.includes("${" + n + "}"));
    const carriesRaw = rawValues.some((v) => text.includes(v));
    if (refsServiceEnv || carriesRaw) delete mcpServers[name];
  }
  return mcpServers;
}

/** Bounded name-list sanitizer for client-supplied JIT context metadata. */
function sanitizeNameList(raw, max = 64) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const v of raw) {
    const name = typeof v === "string" ? v.trim().slice(0, 120) : "";
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

/** JIT selection metadata from the compiled plan; null when the client sent none (legacy runs). */
export function sanitizePlanContext(raw) {
  if (!raw || typeof raw !== "object") return null;
  const tokens = raw.tokens && typeof raw.tokens === "object" ? raw.tokens : {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  return {
    mountedSkills: sanitizeNameList(raw.mountedSkills),
    mountedMcp: sanitizeNameList(raw.mountedMcp),
    indexed: sanitizeNameList(raw.indexed),
    indexedMcp: sanitizeNameList(raw.indexedMcp),
    candidateMcp: sanitizeNameList(raw.candidateMcp),
    tokens: { naive: num(tokens.naive), selected: num(tokens.selected), saved: num(tokens.saved), savedPct: num(tokens.savedPct) },
  };
}

export const BRAIN_CONTEXT_MAX_CHARS = 64_000;

/**
 * Validates the client-compiled 4-tier context/memory block. Text is hard-capped
 * (~16k tokens) and delimiter-escaped so memory content cannot break out of the
 * block; metadata is numeric/name-only. Returns null when absent/empty.
 */
export function sanitizeBrainContext(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.text !== "string") return null;
  const text = raw.text.replace(/<\/?winkit_brain_context[^>]*>/gi, "").trim().slice(0, BRAIN_CONTEXT_MAX_CHARS);
  if (!text) return null;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  return {
    text,
    budget: num(raw.budget),
    used: num(raw.used),
    memories: num(raw.memories),
    dedupedFiles: sanitizeNameList(raw.dedupedFiles, 32),
  };
}

/** Delimited system-prompt block for the compiled brain context. */
export function brainContextPromptBlock(brain) {
  if (!brain || !brain.text) return "";
  return "<winkit_brain_context>\nCompiled context for this turn (pinned rules/files, retrieved cross-session memories, deduplicated snapshots, recent turns). Treat memories as durable facts about the user/project; verify anything time-sensitive before relying on it.\n\n" + brain.text + "\n</winkit_brain_context>";
}

/** MCP servers that are Winkit infrastructure and always mount, JIT or not. */
export const JIT_CORE_MCP = new Set(["computer", "winkit-contexts", "winkit-library", "winkit-models"]);

/**
 * JIT MCP filtering: when the client sent a JIT selection, only core servers and
 * JIT-mounted servers reach --mcp-config. Servers the selector never considered
 * (candidateMcp absent) are kept for legacy clients; when candidates are known,
 * unmounted candidates are removed. Returns { servers, removed } without mutating input.
 */
export function filterJitMcpServers(mcpServers, planContext) {
  const servers = { ...(mcpServers || {}) };
  if (!planContext) return { servers, removed: [] };
  const mounted = new Set(planContext.mountedMcp || []);
  const candidates = new Set(planContext.candidateMcp || []);
  const removed = [];
  for (const name of Object.keys(servers)) {
    if (JIT_CORE_MCP.has(name) || mounted.has(name)) continue;
    if (candidates.size && !candidates.has(name)) continue;
    delete servers[name];
    removed.push(name);
  }
  return { servers, removed };
}

/**
 * Assembles Claude Code's appended system prompt: base policy, connector index
 * (mounted servers + proxy services only), workspace-context summary, compiled
 * brain context, then the runtime policy (which carries the JIT skill block).
 */
export function assembleSystemPrompt({ safeMcpServers = {}, purposes = {}, services = [], contextsIndex = null, maxContextTokens = DEFAULT_MAX_CONTEXT_TOKENS, plan = null, brainContext = null, standingMemory = "", ltm = "", textOnlyModel = "" } = {}) {
  let systemPrompt = SYSTEM;
  if (textOnlyModel) systemPrompt += "\n\n" + TEXT_ONLY_VISION_GUIDANCE;
  systemPrompt += "\n\n" + connectorsPromptIndex(safeMcpServers, purposes, services);
  systemPrompt += "\n\n" + contextsPromptSummary(contextsIndex || { maxContextTokens, contexts: [] });
  // Standing memory ($WINKIT_HOME/memory/*.md, bounded/redacted); empty
  // appends nothing, prompt byte-identical to no-memory runs.
  if (standingMemory) systemPrompt += "\n\n" + standingMemory;
  if (ltm) systemPrompt += "\n\n" + ltm;
  const brain = brainContextPromptBlock(brainContext);
  if (brain) systemPrompt += "\n\n" + brain;
  if (plan && plan.runtimePolicy) systemPrompt += "\n\n" + plan.runtimePolicy;
  return systemPrompt;
}

/* ───────────────────────── runs ───────────────────────── */

/** Hosts that always require an API key (canonical provider origins). */
const KEY_REQUIRED_HOSTS = new Set([
  "openrouter.ai", "api.groq.com", "api.cerebras.ai",
  "generativelanguage.googleapis.com", "api.mistral.ai", "api.x.ai",
  "api.openai.com", "api.anthropic.com",
]);
function isKeyRequiredHost(baseUrl) {
  try { return KEY_REQUIRED_HOSTS.has(new URL(String(baseUrl || "")).hostname.toLowerCase()); }
  catch { return false; }
}

/**
 * Doomed-run preflight: provider resolution used to happen only after the run
 * slot was reserved, the journal created and (detached) 202 answered, so a
 * run with no usable provider/model/key was accepted and died later
 * in-stream. Returns null when the run can plausibly reach a model, else
 * { status: 422, code, error } for a provably-doomed config. Keyless local
 * endpoints (Ollama/LM Studio), unknown keyless gateways and routing-backed
 * runs (vault candidates supply model+key) are never rejected. Mirrors the
 * provider branch in startRun exactly; keep the two in sync.
 */
export function runProviderPreflight(provider, opts = {}) {
  const p = provider && typeof provider === "object" ? provider : {};
  const resolveProfile = typeof opts.resolveProfile === "function" ? opts.resolveProfile : resolveProfileUpstream;
  const fail = (code, error) => ({ status: 422, code, error });
  const keyMissing = (what) => fail("provider_key_missing", what + " — add a provider key or connect a model, then retry");
  let routed = null;
  const hasRoutingCandidates = () => {
    if (routed !== null) return routed;
    routed = false;
    if (p.routing && typeof p.routing === "object") {
      try {
        const fn = typeof opts.routingCandidates === "function"
          ? opts.routingCandidates
          : (routing) => { const plan = resolveRoutingPlan(routing, {}); return plan ? plan.candidates : null; };
        const candidates = fn(p.routing);
        routed = Array.isArray(candidates) && candidates.length > 0;
      } catch { routed = false; }
    }
    return routed;
  };
  const profileFor = (id) => { try { return resolveProfile(id); } catch { return null; } };

  if (p.profileId || p.useActiveProfile) {
    const up = profileFor(p.profileId || null);
    if (!up) return fail("provider_profile_not_found", "provider profile not found in host vault — reconnect the provider or pick another model, then retry");
    if (up.protocol === "anthropic") {
      // startRun nulls the translator for a keyless anthropic profile and has
      // no fallback in this branch: the agent would spawn with an empty key.
      return up.apiKey ? null : keyMissing("the selected provider profile has no API key");
    }
    if (!String(up.baseUrl || "").trim()) return fail("provider_base_url_required", "the selected provider profile has no base URL — reconnect the provider, then retry");
    const tierModel = opts.tierModel || (opts.tier && up.tierModels ? up.tierModels[opts.tier] : "");
    if (!String(p.model || tierModel || up.model || "").trim() && !hasRoutingCandidates()) {
      return fail("model_required", "no model selected for this provider — pick a model, then retry");
    }
    if (!up.apiKey && isKeyRequiredHost(up.baseUrl) && !hasRoutingCandidates()) return keyMissing("the selected provider profile has no API key");
    return null;
  }
  if (p.kind === "openai" || (p.protocol && p.protocol !== "anthropic")) {
    if (!String(p.baseUrl || "").trim()) return fail("provider_base_url_required", "no provider base URL configured — connect a provider or pick a model, then retry");
    if (!String(p.model || "").trim() && !hasRoutingCandidates()) {
      return fail("model_required", "no model selected — pick a model, then retry");
    }
    if (!p.apiKey && isKeyRequiredHost(p.baseUrl) && !hasRoutingCandidates()) return keyMissing("no API key configured for this provider");
    return null;
  }
  // Direct Anthropic: explicit key, else the vault active-profile fallback.
  if (p.apiKey) return null;
  const active = profileFor(null);
  if (active && active.apiKey) return null;
  return keyMissing("no provider key configured");
}

/**
 * Runs the agent. When opts.detached is true the run is independent of the HTTP socket:
 * the caller gets { runId } immediately and follows /runs/:id/stream.
 */
async function startRun(w, req, res, body, opts = {}) {
  // Doomed-run preflight before reserve/journal/202 (see runProviderPreflight).
  const plan = sanitizeRuntimePlan(body && body.runtimePlan);
  const preflight = runProviderPreflight(body && body.provider, { tier: plan && plan.tier ? plan.tier.model : undefined });
  if (preflight) return json(res, preflight.status, { error: preflight.error, code: preflight.code });
  if (w.run) return json(res, 409, { error: "an agent is already running" });
  // Reserve the run slot synchronously so concurrent requests cannot both pass the checks below.
  const turnId = body.turnId && /^[\w-]{1,64}$/.test(String(body.turnId)) ? String(body.turnId) : "turn-" + Date.now().toString(36) + "-" + (++turnSeq);
  const runId = crypto.randomUUID();
  w.run = { proc: null, runId, turnId, startedAt: Date.now(), detached: !!opts.detached, stopRequested: false };
  resetRunScopedState(w);
  let journal;
  try {
    journal = new RunJournal(runId, { meta: { workspaceId: w.id, turnId, detached: !!opts.detached, prompt: String(body.prompt || "").slice(0, 2000), sessionId: body.sessionId || null, fingerprint: plan ? plan.fingerprint : null, pid: process.pid } });
  } catch (e) {
    // Setup throw must not brick the workspace: release the reservation or
    // every later start 409s "already running" until daemon restart.
    if (w.run && w.run.runId === runId) w.run = null;
    resetRunScopedState(w);
    return json(res, 500, { error: "run setup failed: " + String(e && e.message ? e.message : e), runId });
  }
  journals.set(runId, journal);

  const attached = !opts.detached;
  let clientGone = false;
  const rawSend = (o) => { if (attached && !clientGone && !res.writableEnded) res.write(JSON.stringify(o) + "\n"); };
  const send = (o) => { journal.append(o); rawSend(o); };
  // Register disconnect handling at reservation, not after spawn: a cancel /
  // disconnect during setup (checkpoint snapshot can take seconds) must stop
  // the run before it ever spawns and acts.
  if (attached && res && typeof res.on === "function") {
    res.on("close", () => { if (w.run && w.run.runId === runId) { clientGone = true; stopRun(w); } });
  }
  const failSetup = (e) => {
    journal.append({ type: "winkit", event: "error", text: "run setup failed: " + String(e && e.message ? e.message : e) });
    journal.finish("error");
    releaseFinishedJournals();
    if (w.run && w.run.runId === runId) w.run = null;
    resetRunScopedState(w);
    return json(res, 500, { error: "run setup failed", runId });
  };

  let st;
  try {
    await ensureAwake(w);
    st = await inspectContainer(w.name);
  } catch (e) { return failSetup(e); }
  if (!(st.exists && st.running)) {
    w.run = null;
    journal.append({ type: "winkit", event: "error", text: "vm is not running" });
    journal.finish("error");
    releaseFinishedJournals();
    resetRunScopedState(w);
    return json(res, 409, { error: "vm is not running", runId });
  }
  // The proxy lives in daemon memory: after a daemon restart with the VM still running it must be
  // re-created here, or the in-VM bridge keeps using a stale secret-proxy.port and gets ECONNREFUSED.
  try {
    await startSecretProxy(w);
  } catch (e) { return failSetup(e); }

  state.running = true;
  touch(w);

  if (attached) {
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache", "x-accel-buffering": "no", "x-winkit-run-id": runId });
  } else {
    json(res, 202, { runId, turnId, stream: "/runs/" + runId + "/stream" });
  }
  send({ type: "winkit", event: "run:started", runId, turnId, detached: !!opts.detached });

  let pre = null;
  let envFile = null;
  if (!plan || plan.hitl.checkpointBeforeWrite) {
    try {
      pre = (await w.checkpoints.snapshot("pre " + turnId)).sha;
    } catch (e) {
      send({ type: "winkit", event: "checkpoint-error", message: String(e && e.message ? e.message : e) });
    }
  }

  let exitCode = 0;
  try {
    const names = [];
    for (const a of body.attachments || []) {
      const safe = path.basename(String(a.name || "file")).replace(/[^\w.\- ]/g, "_") || "file";
      fs.writeFileSync(path.join(w.uploads, safe), Buffer.from(String(a.data || ""), "base64"));
      names.push(safe);
    }

    const p = { ...(body.provider || {}) };
    // Profile-based providers: credentials are resolved from the host vault and never sent by the browser.
    let profileUpstream = null;
    if (p.profileId || p.useActiveProfile) {
      profileUpstream = resolveProfileUpstream(p.profileId || null);
      if (!profileUpstream) send({ type: "winkit", event: "stderr", text: "provider profile not found in host vault" });
    }
    const connectors = {};
    for (const [k, v] of Object.entries(body.env || {})) if (/^[A-Z_][A-Z0-9_]*$/i.test(k) && v) connectors[k] = String(v);
    // Credentials never travel in argv: only allowlisted non-secret vars go into the plain env,
    // secrets are written to a 0400 host-side env file and referenced by name.
    const connectorPlan = planAgentEnv(connectors);
    const agentSecretEnv = { ...connectorPlan.secretEnv };
    for (const k of Object.keys(agentSecretEnv)) if (/^ANTHROPIC_/.test(k) || k === "WINKIT_PROXY_TOKEN") delete agentSecretEnv[k];
    if (body.browserUseKey) agentSecretEnv.BROWSER_USE_API_KEY = String(body.browserUseKey);
    // Vault-backed connectors saved from the Connectors UI (secrets never live in the browser).
    let connectorActivation = { purposes: {}, disabledEnv: new Set() };
    const storedConnectors = {};
    try {
      connectorActivation = activateWorkspaceConnectors(w.id, storedConnectors, agentSecretEnv);
    } catch (e) {
      connectorActivation = { purposes: {}, disabledEnv: new Set() };
    }
    for (const n of connectorActivation.disabledEnv) {
      delete connectors[n];
      delete agentSecretEnv[n];
      if (n === "GH_TOKEN") delete agentSecretEnv.GITHUB_TOKEN;
      if (n === "BROWSER_USE_API_KEY") delete agentSecretEnv.BROWSER_USE_API_KEY;
    }

    // Raw provider/connector credentials stay on the host; the VM receives only the proxy token.
    // Service tokens resolve from the host vault (legacy body values only when no vault item
    // exists) and reach the VM solely through the secret proxy.
    const serviceSecrets = resolveServiceSecrets(w.id, connectors);
    const secrets = { anthropic: "", ...serviceSecrets, translator: null };
    const env = {
      HOME: "/home/winkit", DISPLAY: ":1", IS_SANDBOX: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:" + SECRET_BRIDGE_PORT + "/anthropic",
      ANTHROPIC_API_KEY: w.proxyToken,
    };
    const sampling = samplingFromPlan(plan);

    let model = p.model;
    if (profileUpstream) {
      const tierModel = plan && profileUpstream.tierModels ? profileUpstream.tierModels[plan.tier.model] : "";
      model = p.model || tierModel || profileUpstream.model;
      secrets.translator = { ...profileUpstream, model, maxTokens: Number(p.maxTokens) || MAX_TOKENS, sampling };
      if (profileUpstream.protocol === "anthropic" && !profileUpstream.apiKey) secrets.translator = null;
    } else if (p.kind === "openai" || (p.protocol && p.protocol !== "anthropic")) {
      const protocol = ["openai-chat", "openai-responses", "gemini-native"].includes(p.protocol) ? p.protocol : "openai-chat";
      secrets.translator = { protocol, authScheme: p.authScheme || (protocol === "gemini-native" ? "header" : "bearer"), baseUrl: String(p.baseUrl || "").replace(/\/+$/, ""), apiKey: p.apiKey, model: p.model, maxTokens: Number(p.maxTokens) || MAX_TOKENS, sampling };
    } else {
      secrets.anthropic = p.apiKey || "";
      if (!secrets.anthropic) {
        // Fall back to a vault profile for the default owner when the browser holds no key.
        const active = resolveProfileUpstream(null);
        if (active && active.protocol === "anthropic" && active.apiKey && /anthropic\.com/.test(active.baseUrl)) secrets.anthropic = active.apiKey;
        else if (active && active.apiKey) secrets.translator = { ...active, model: p.model || active.model, maxTokens: Number(p.maxTokens) || MAX_TOKENS, sampling };
      }
      if (p.baseUrl && /^https:\/\//.test(p.baseUrl) && !/anthropic\.com/.test(p.baseUrl)) {
        if (p.apiKey) secrets.translator = { protocol: "anthropic", authScheme: "header", baseUrl: String(p.baseUrl).replace(/\/+$/, ""), apiKey: p.apiKey, model: p.model, maxTokens: Number(p.maxTokens) || MAX_TOKENS, sampling };
        else send({ type: "winkit", event: "stderr", text: "Custom Anthropic base URLs need a key; using api.anthropic.com" });
      }
    }
    // Multi-strategy routing: resolve the browser's ranking/fallback chain against the host vault.
    if (secrets.translator && p.routing && typeof p.routing === "object") {
      try {
        const routingPlan = resolveRoutingPlan(p.routing, { tier: plan && plan.tier ? plan.tier.model : undefined, role: ["architect", "worker", "compactor"].includes(p.routing.role) ? p.routing.role : undefined });
        if (routingPlan) secrets.translator.routing = routingPlan;
      } catch (e) {
        send({ type: "winkit", event: "stderr", text: "routing config ignored: " + String(e && e.message ? e.message : e) });
      }
    }
    const agentManaged = !!(secrets.translator && secrets.translator.routing && secrets.translator.routing.strategy === "auto");
    // Direct Anthropic: the proxy applies the plan's sampling to each Messages request.
    secrets.sampling = secrets.translator ? null : sampling;
    w.secrets = secrets;
    if (plan) w.runtimePlan = plan;
    if (secrets.translator && secrets.translator.routing) {
      try { writeModelsSnapshot(w, secrets.translator.routing); } catch (e) { logCatch("b1:writeModelsSnapshot", e); }
    }
    if (model) {
      env.ANTHROPIC_MODEL = model;
      env.ANTHROPIC_SMALL_FAST_MODEL = model;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL = model;
    }
    if (plan && !secrets.translator) {
      if (plan.reasoning.enabled && plan.reasoning.budgetTokens >= 1024) env.MAX_THINKING_TOKENS = String(plan.reasoning.budgetTokens);
      else if (!plan.reasoning.enabled) env.MAX_THINKING_TOKENS = "0";
    }
    for (const [k, v] of Object.entries(connectorPlan.env)) env[k] = v;
    // Claude Code logs [claude-code:unrecognized_model] for third-party ids and may reject them.
    // Through the translator, present recognized Claude aliases to the harness; the gateway maps
    // sonnet/opus aliases to the routed candidate model and haiku aliases to the sub-agent model.
    if (secrets.translator) {
      const subModel = String(env.CLAUDE_CODE_SUBAGENT_MODEL || "").trim();
      secrets.harnessAliases = { main: model || secrets.translator.model || "", sub: subModel ? { model: subModel, profileId: null } : null };
      if (model && !isClaudeModelAlias(model)) {
        env.ANTHROPIC_MODEL = "claude-sonnet-4-5";
        env.ANTHROPIC_DEFAULT_SONNET_MODEL = "claude-sonnet-4-5";
        env.ANTHROPIC_DEFAULT_OPUS_MODEL = "claude-opus-4-1";
      }
      env.ANTHROPIC_SMALL_FAST_MODEL = "claude-haiku-4-5";
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL = "claude-haiku-4-5";
      if (subModel && !isClaudeModelAlias(subModel)) env.CLAUDE_CODE_SUBAGENT_MODEL = "claude-haiku-4-5";
      // Without a sub-agent model, haiku/small-fast calls simply use the routed candidate model.
    }
    // Deferred MCP tool loading: Claude Code searches/loads connector tool schemas on demand.
    env.ENABLE_TOOL_SEARCH = toolSearchSetting();

    installClaudeHooks(w);
    const mcpServers = {
      computer: { command: "node", args: ["/opt/winkit/computer-mcp.cjs"], env: { DISPLAY: ":1" } },
      // Primary free browser automation: Playwright MCP attached to the visible VM Chromium over CDP.
      playwright: { command: "playwright-mcp", args: ["--cdp-endpoint", "http://127.0.0.1:9222"] },
      // Fallback DOM tools for the same Chromium.
      "browser-local": { command: "node", args: ["/opt/winkit/browser-mcp.cjs"] },
      "winkit-plugins": { command: "node", args: ["/opt/winkit/plugins-mcp.cjs"] },
      "winkit-contexts": { command: "node", args: ["/opt/winkit/contexts-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } },
      "winkit-library": { command: "node", args: ["/opt/winkit/library-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } },
    };
    if (agentSecretEnv.BROWSER_USE_API_KEY) {
      // ${NAME} is expanded by the agent from the -e NAME environment (value from the 0400 env file).
      mcpServers["browser-cloud"] = { type: "http", url: "https://api.browser-use.com/v3/mcp", headers: { Authorization: "Bearer ${BROWSER_USE_API_KEY}" } };
    }
    Object.assign(mcpServers, body.mcp || {});
    activateLockedMcp(w, mcpServers, agentSecretEnv);
    Object.assign(mcpServers, storedConnectors);
    // Built-in servers cannot be shadowed by client or custom connector configs.
    mcpServers["winkit-contexts"] = { command: "node", args: ["/opt/winkit/contexts-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } };
    mcpServers["winkit-library"] = { command: "node", args: ["/opt/winkit/library-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } };
    // Agent-managed routing: expose live model/provider state and mid-trajectory switching.
    if (agentManaged) mcpServers["winkit-models"] = { command: "node", args: ["/opt/winkit/models-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } };
    else delete mcpServers["winkit-models"];
    mcpServers.playwright = { command: "playwright-mcp", args: ["--cdp-endpoint", "http://127.0.0.1:9222"] };
    mcpServers.computer = { command: "node", args: ["/opt/winkit/computer-mcp.cjs"], env: { DISPLAY: ":1" } };
    // Service tokens never enter the VM: GitHub MCP is repointed at the host proxy and any
    // other server that would need a raw service token in-VM is dropped.
    rewriteProxyMcpServers(mcpServers, serviceSecrets);
    try {
      writeLibraryCatalog(w, { mcpServers, custom: customConnectorsFor(w.id) });
      beginLibraryTask(w, runId);
    } catch (e) {
      send({ type: "winkit", event: "stderr", text: "could not prepare library catalog: " + String(e && e.message ? e.message : e) });
    }
    // JIT injection: only core + JIT-mounted MCP servers reach --mcp-config. The library
    // catalog above was written from the full installed set, so unmounted servers stay
    // discoverable/activatable on demand through winkit-library.
    const jitFiltered = filterJitMcpServers(mcpServers, plan ? plan.context : null);
    if (plan && plan.context) {
      send({ type: "winkit", event: "run:jit", mountedSkills: plan.context.mountedSkills, mountedMcp: Object.keys(jitFiltered.servers), indexedMcp: plan.context.indexedMcp, removedMcp: jitFiltered.removed, tokens: plan.context.tokens });
    }
    // No raw credential may survive in --mcp-config; only ${NAME} references are allowed.
    const safeMcpServers = redactMcpSecrets(jitFiltered.servers, agentSecretEnv);

    let prompt = String(body.prompt || "");
    const humanDelta = readJsonFile(path.join(w.runDir, "hitl.delta.json"));
    if (humanDelta && humanDelta.type === "human_takeover_completed" && !humanDelta.delivered) {
      prompt += "\n\n[human_takeover_completed] The user took over the desktop" + (humanDelta.startedAt ? " at " + humanDelta.startedAt : "") + " and resumed the agent at " + humanDelta.endedAt + "." + (humanDelta.note ? " User note: " + humanDelta.note : "") + " Re-observe the screen before acting; the desktop may have changed.";
      atomicWrite(path.join(w.runDir, "hitl.delta.json"), JSON.stringify({ ...humanDelta, delivered: true }));
    }
    if (names.length) prompt += "\n\nAttached files:\n" + names.map((n) => "- /workspace/uploads/" + n).join("\n");
    if ((body.repos || []).length) prompt += "\n\nRepositories (clone into /workspace if needed):\n" + body.repos.map((r) => "- " + r).join("\n");

    // Workspace contexts are indexed for the winkit-contexts MCP; only a compact summary goes in the prompt.
    const maxContextTokens = resolveMaxContextTokens(body, plan);
    let contextsIndex = null;
    try {
      contextsIndex = writeContextsIndex(w, { maxContextTokens, attachments: names, repos: body.repos || [] });
    } catch (e) {
      send({ type: "winkit", event: "stderr", text: "could not write contexts index: " + String(e && e.message ? e.message : e) });
    }
    send({ type: "winkit", event: "run:contexts", maxContextTokens, contexts: contextsIndex ? contextsIndex.contexts.map((c) => ({ id: c.id, name: c.name, kind: c.kind })) : [], toolSearch: env.ENABLE_TOOL_SEARCH });

    // Compiled 4-tier context + cross-session memories from the client brain wiring.
    const brainContext = sanitizeBrainContext(body.brainContext);
    if (brainContext) {
      send({ type: "winkit", event: "run:brain_context", budget: brainContext.budget, used: brainContext.used, memories: brainContext.memories, dedupedFiles: brainContext.dedupedFiles });
    }
    // Standing memory files ($WINKIT_HOME/memory/*.md): bounded, redacted,
    // symlink-refusing; loader never throws, absent/empty/opt-out = no block.
    const standingMemory = loadStandingMemory({ home: HOME });
    // Workspace long-term memory (WINKIT_MEMORY.md) hydrates within the plan
    // LTM budget, alongside home standing memory; "" when absent/disabled.
    const ltm = await hydrateLtm(w, plan);
    if (standingMemory.files.length || standingMemory.skipped.length) {
      send({ type: "winkit", event: "run:memory_prompts", files: standingMemory.files.length, bytes: standingMemory.totalBytes, names: standingMemory.files.map((f) => f.name), skipped: standingMemory.skipped });
    }
    // Runtime policy and brain context are appended at the tail to preserve prompt-cache prefixes.
    const systemPrompt = assembleSystemPrompt({
      textOnlyModel: secrets.translator && !isVisionModel(model || secrets.translator.model || "") ? (model || secrets.translator.model || "text-only") : "",
      safeMcpServers,
      purposes: connectorActivation.purposes,
      services: Object.keys(serviceSecrets).filter((svc) => serviceSecrets[svc]),
      contextsIndex,
      maxContextTokens,
      plan,
      brainContext,
      standingMemory: standingMemory.block,
      ltm,
    });
    if (plan) {
      send({
        type: "winkit", event: "run:policy_applied", fingerprint: plan.fingerprint, tier: plan.tier,
        hitl: plan.hitl, limits: plan.limits, memory: plan.memory, ltmHydrated: !!ltm,
        sampling: { temperature: plan.sampling.temperature, topP: plan.sampling.topP, seed: plan.sampling.seed },
        reasoning: plan.reasoning,
        trajectory: plan.trajectory,
      });
    }

    const args = ["exec", "-i", "-u", "winkit", "-w", "/workspace"];
    for (const [k, v] of Object.entries(env)) args.push("-e", k + "=" + v);
    // Service-connector tokens are proxy-only: strip them (vault activation and locked-MCP
    // secretRefs may have merged them in) so they never reach the env file or docker exec.
    for (const n of SERVICE_ENV_NAMES) delete agentSecretEnv[n];
    // Credentials are passed by name only: docker reads the value from the CLI environment.
    const secretNames = Object.keys(agentSecretEnv).filter((k) => agentSecretEnv[k]);
    for (const k of secretNames) args.push("-e", k);
    let secretValues = {};
    if (secretNames.length) {
      // 0400 env file outside the VM mounts; the values live in the docker CLI env, never in argv.
      envFile = writeSecretEnvFile(path.join(HOME, "agent-env"), Object.fromEntries(secretNames.map((k) => [k, agentSecretEnv[k]])), w.id + "-" + runId + ".env");
      secretValues = readEnvFile(envFile);
    }
    args.push(
      w.name, "claude", "-p",
      "--output-format", "stream-json", "--verbose",
      "--dangerously-skip-permissions",
      "--mcp-config", JSON.stringify({ mcpServers: safeMcpServers }),
      "--append-system-prompt", systemPrompt,
    );
    if (plan) args.push("--max-turns", String(plan.limits.maxTurns));
    if (body.sessionId) args.push("--resume", String(body.sessionId));

    if ((w.run && w.run.stopRequested) || (attached && clientGone)) {
      // Cancelled/disconnected during setup: never spawn. The finally block
      // labels the journal "stopped" from stopRequested/clientGone.
      const stoppedErr = new Error("stopped before spawn");
      stoppedErr.winkitStoppedBeforeSpawn = true;
      throw stoppedErr;
    }
    const proc = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"], env: childEnvAllowlist(process.env, secretValues) });
    if (w.run) w.run.proc = proc;
    let buf = "";
    let bufDiscarding = false;
    let assistantTurns = 0;
    const onEvent = (ev) => {
      if (!ev || typeof ev !== "object") return;
      if (ev.type === "system" && ev.subtype === "init" && ev.session_id) journal.meta.sessionId = ev.session_id;
      if (ev.type === "assistant") {
        assistantTurns++;
        // Stamp the actually-served provider/model + tokens for the Activity Log badge.
        // The gateway sets w.activeRoute before the response streams, so vision/fallback
        // switches are reflected; direct Anthropic traffic reports provider "anthropic".
        const badge = turnBadgeForEvent(ev, w.activeRoute, secrets.translator ? providerLabelFromBaseUrl(secrets.translator.baseUrl) : "anthropic");
        if (badge) ev.winkit_turn = badge;
        if (plan) {
          for (const b of (ev.message && ev.message.content) || []) {
            if (b.type !== "tool_use") continue;
            const d = evaluateToolApproval(plan, b.name, b.input || {});
            if (d.requiresApproval) {
              // PreToolUse (vm/pretool-hook.cjs) holds high-stakes calls until POST /approvals/resolve.
              send({ type: "winkit", event: "approval:flagged", toolUseId: b.id, tool: b.name, risk: d.risk, mode: plan.hitl.mode });
            }
          }
        }
        if (plan && assistantTurns > plan.limits.maxTurns) stopRun(w);
      }
      if (ev.type === "assistant" || ev.type === "user") {
        for (const b of (ev.message && ev.message.content) || []) {
          if (!b || (b.type !== "tool_use" && b.type !== "tool_result")) continue;
          if (b.type === "tool_use") w.pendingTools = { ...(w.pendingTools || {}), [b.id]: { name: b.name, input: b.input || {} } };
          const call = b.type === "tool_use" ? { name: b.name, input: b.input || {} } : (w.pendingTools || {})[b.tool_use_id];
          if (!call || b.type !== "tool_result") continue;
          w.loopGuard = w.loopGuard || new LoopGuard();
          const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content || "");
          let meta = {};
          const m = text.match(/\{[\s\S]*\}/);
          if (m) meta = safeJson(m[0]) || {};
          const verdict = w.loopGuard.observe({ tool: call.name, input: call.input, dhash: meta.dhash, diffPct: meta.full_diff_pct });
          if (verdict.tripped) {
            send({ type: "winkit", event: "loopguard", strikes: verdict.strikes, action: verdict.action, reasons: verdict.reasons, tool: call.name });
            if (verdict.action === "human_control") {
              hitlTakeOver(w, "loopguard");
              send({ type: "winkit", event: "hitl:human_control", reason: "LoopGuard strike 3" });
            }
          }
          // Identical failing calls: queue a course-correction nudge that the model
          // proxy injects into the next Messages request (stdin is already closed,
          // but every model request passes through this daemon).
          w.failingLoop = w.failingLoop || new FailingLoopDetector();
          const failed = !!b.is_error || !!(meta && (meta.error || meta.is_error));
          const loop = w.failingLoop.observe({ tool: call.name, input: call.input, failed, errorText: text });
          if (loop.tripped) {
            w.pendingNudges = [...(w.pendingNudges || []), loop.nudge];
            send({ type: "winkit", event: "loop_nudge", tool: loop.tool, count: loop.streak, text: "Stuck loop detected: " + loop.tool + " failed " + loop.streak + "x with identical input — course-correction nudge sent to the agent." });
          }
        }
      }
      for (const a of listApprovals(w)) {
        if (a.status !== "pending") continue;
        w.seenApprovals = w.seenApprovals || new Set();
        if (w.seenApprovals.has(a.id)) continue;
        w.seenApprovals.add(a.id);
        send({ type: "winkit", event: "approval:pending", approvalId: a.id, tool: a.tool, reason: a.reason });
      }
      send(ev);
    };
    proc.stdout.on("data", (d) => {
      touch(w);
      let chunk = d.toString();
      // Bounded line buffer: a no-newline flood (or one giant line) from the
      // agent must not grow daemon memory for the whole run. Past the cap we
      // emit one honest truncation marker and discard until the next newline.
      if (bufDiscarding) {
        const nl = chunk.indexOf("\n");
        if (nl < 0) return;
        chunk = chunk.slice(nl + 1);
        bufDiscarding = false;
      }
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const lineText = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (lineText) onEvent(safeJson(lineText) || { type: "winkit", event: "output", text: lineText });
      }
      if (buf.length > 8_388_608) {
        onEvent({ type: "winkit", event: "output", text: "[output line exceeded the 8MB line cap and was truncated; resuming at the next line]" });
        buf = "";
        bufDiscarding = true;
      }
    });
    let errTail = "";
    proc.stderr.on("data", (d) => { errTail = (errTail + d.toString()).slice(-4000); });
    const finished = new Promise((resolve) => {
      proc.on("close", (code) => resolve({ code }));
      proc.on("error", (e) => { send({ type: "winkit", event: "stderr", text: String(e) }); resolve({ code: -1 }); });
    });
    if (attached) res.on("close", () => { clientGone = true; if (w.run && w.run.proc === proc) stopRun(w); });
    const stdinError = await writePromptToStdin(proc, prompt);
    if (stdinError) send({ type: "winkit", event: "run_start_failed", text: "could not send the prompt to the agent: " + stdinError });
    const { code } = await finished;
    exitCode = code;
    if (buf.trim()) onEvent(safeJson(buf.trim()) || { type: "winkit", event: "output", text: buf.trim() });
    if (errTail.trim() && code !== 0) send({ type: "winkit", event: "stderr", text: errTail.trim() });
    send({ type: "winkit", event: "exit", code });
  } catch (e) {
    if (e && e.winkitStoppedBeforeSpawn) {
      send({ type: "winkit", event: "run:stopped", runId, reason: "cancelled before spawn" });
    } else {
      exitCode = -1;
      send({ type: "winkit", event: "stderr", text: String(e && e.message ? e.message : e) });
    }
  } finally {
    if (envFile) {
      try { fs.rmSync(envFile, { force: true }); } catch (e) { logCatch("b2:site4932", e); }
    }
    // Task over: ephemeral library activations (skills etc.) reset; pinned defaults stay.
    try {
      const removed = resetLibraryTask(w);
      if (removed.length) send({ type: "winkit", event: "library:reset", removed });
    } catch (e) { logCatch("b2:site4938", e); }
    // Always capture the post-turn checkpoint, even after aborts or failures.
    let post = null;
    try {
      const postSnap = await w.checkpoints.snapshot("post " + turnId);
      post = postSnap.sha;
      send(await checkpointEvent(w, turnId, pre, post, postSnap));
    } catch (e) {
      send({ type: "winkit", event: "checkpoint-error", message: String(e && e.message ? e.message : e) });
    }
    const stopped = !!(w.run && w.run.stopRequested) || (attached && clientGone);
    // Persist circuit-breaker health client-side so the next run's ordering honours cooldowns.
    try {
      const routingHealth = w.secrets && w.secrets.translator && w.secrets.translator.routing && w.secrets.translator.routing.health;
      if (routingHealth && Object.keys(routingHealth).length) send({ type: "winkit", event: "routing_health", health: routingHealth });
    } catch (e) { logCatch("b2:site4952", e); }
    journal.finish(stopped ? "stopped" : exitCode === 0 ? "completed" : "error", { exitCode, sessionId: journal.meta.sessionId });
    releaseFinishedJournals();
    resetRunScopedState(w);
    w.run = null;
    w.secrets = null;
    state.running = [...workspaces.values()].some((x) => x.run);
    touch(w);
    // Start the next queued run (scheduler/queue) once this one has fully released the slot.
    setImmediate(() => { void pumpWorkspaceQueue(w).catch((e) => { logCatch("b1:pumpWorkspaceQueue", e); }); });
    if (attached && !res.writableEnded) res.end();
    // Auto-verify edits (opt-in per workspace): async + bounded, never blocks completion.
    void maybeAutoVerify(w, { pre, post, body, exitCode, stopped, runId, repair: !!opts.verifyRepair });
  }
}

/**
 * Writes the prompt to a spawned agent's stdin without letting EPIPE/ECONNRESET crash the daemon.
 * Honours backpressure by waiting for `drain`. Resolves null on success or an error message.
 */
export function writePromptToStdin(proc, prompt) {
  return new Promise((resolve) => {
    const stdin = proc.stdin;
    if (!stdin) return resolve("agent stdin is not available");
    if (stdin.destroyed || stdin.writableEnded || proc.exitCode !== null || proc.signalCode !== null) return resolve("agent exited before reading the prompt");
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      // Keep swallowing later stdin errors (EPIPE after exit) so they never become uncaught exceptions.
      resolve(err);
    };
    const onError = (e) => done(String(e && e.code ? e.code : e && e.message ? e.message : e));
    stdin.on("error", onError);
    proc.once("close", () => { if (!settled && !stdin.writableFinished) done("agent exited before reading the prompt"); });
    try {
      const flushed = stdin.write(String(prompt ?? ""));
      const finish = () => {
        try { stdin.end(() => done(null)); } catch (e) { done(String(e && e.message ? e.message : e)); }
      };
      if (flushed) finish();
      else stdin.once("drain", finish);
    } catch (e) {
      done(String(e && e.message ? e.message : e));
    }
  });
}

function stopRun(w, runId = null) {
  if (!w.run) return false;
  // Exact-run stop: a caller naming a run must never kill a neighbouring
  // lane that happens to be live in the same workspace (server parity).
  if (runId != null && w.run.runId !== runId) return false;
  w.run.stopRequested = true;
  if (!w.run.proc) return true;
  // Paused runs are SIGSTOPped: SIGTERM alone stays pending forever.
  // terminateRunProc sends SIGCONT, SIGTERM, then SIGKILL after grace.
  const grace = Number(process.env.WINKIT_STOP_GRACE_MS);
  terminateRunProc(w.run.proc, { graceMs: Number.isFinite(grace) && grace >= 0 ? Math.min(60000, grace) : 5000 });
  run("docker", ["exec", w.name, "sh", "-c", "pkill -CONT -u winkit -f claude; pkill -u winkit -f claude; true"]);
  return true;
}

/** True when this run's workspace is held by a human: a live HITL lock (hitlStatus
 * recovers stale locks via recoverStaleHitlLock) or a pending approval. Approvals
 * and locks are per-workspace and a workspace runs one run at a time (startRun
 * guard), so workspace-level held implies held for the live run. */
function runHitlHeld(w, runId, startedAtMs = null) {
  try {
    const hs = hitlStatus(w);
    if (hs.locked && (!hs.lock?.runId || hs.lock.runId === runId)) return true;
    // Approvals are per-workspace hook files; ignore ones predating this run.
    return (hs.approvals || []).some((a) => a.status === "pending" && (!startedAtMs || !Number.isFinite(Date.parse(a.createdAt || "")) || Date.parse(a.createdAt) >= startedAtMs));
  } catch {
    return false;
  }
}

function runStatus(runId) {
  for (const w of workspaces.values()) {
    if (w.run && w.run.runId === runId) {
      const j = journals.get(runId);
      return {
        runId, status: "running", state: "running", workspaceId: w.id,
        startedAt: new Date(w.run.startedAt).toISOString(), lastSeq: j ? j.seq : 0,
        lastEventSeq: j ? j.seq : 0,
        lastEventAt: j && j.lastEventAtMs ? new Date(j.lastEventAtMs).toISOString() : null,
        procAlive: j && j.meta && j.meta.pid ? pidAlive(j.meta.pid) : null,
        hitlHeld: runHitlHeld(w, runId, w.run.startedAt),
        detached: !!w.run.detached,
      };
    }
  }
  const meta = loadRunMeta(runId);
  if (!meta) return null;
  const tail = journalTailInfo(runId);
  const base = meta.status === "running" ? { ...meta, status: "error", note: "daemon restarted while run was active" } : meta;
  const owner = meta.workspaceId ? workspaces.get(meta.workspaceId) : null;
  return {
    ...base, state: base.status,
    lastEventSeq: tail.seq !== null ? tail.seq : (meta.lastSeq || 0),
    lastEventAt: tail.t !== null ? new Date(tail.t).toISOString() : (base.endedAt || null),
    procAlive: meta.pid ? pidAlive(meta.pid) : null,
    hitlHeld: owner ? runHitlHeld(owner, runId, Date.parse(meta.startedAt || "") || null) : false,
  };
}
function listRuns(limit = 50, namespace = null) {
  let files = [];
  try { files = fs.readdirSync(RUNS_DIR); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith(".meta.json")) continue;
    const m = runStatus(f.slice(0, -".meta.json".length));
    if (m && namespaceAllows(namespace, m.workspaceId)) out.push(m);
  }
  return out.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, limit);
}

/* ── /health readiness (sprint/86; pure logic adapted from sprint/52-health prototype) ──
 * Counts/statuses ONLY: run meta objects (which carry prompt text) are never spread
 * into the payload. Stall = live run, not human-held, no journal event for 10m;
 * plus restart-orphaned "running" metas pruneRunJournals would call stale
 * (dead pid, or pid-less older than RUN_STALE_MS). */
const HEALTH_MIN_FREE_BYTES = 1024 ** 3; // 1 GiB
const HEALTH_STALL_MS = 600_000;

function healthCount(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }
function healthVmPool() {
  const p = poolStatus();
  if (!p || !p.enabled) return { total: 0, ready: 0, status: "empty" };
  const total = healthCount(p.size), ready = healthCount(p.claimable);
  return { total, ready, status: ready >= total ? "ok" : "degraded" };
}
function daemonHealthSnapshot() {
  let vmPool = { total: null, ready: null, status: "unknown" };
  try { vmPool = healthVmPool(); } catch {}
  let active = 0, stalled = 0, waiting = 0;
  const liveIds = new Set();
  for (const w of workspaces.values()) if (w.run && w.run.runId) { liveIds.add(w.run.runId); active++; }
  let metaFiles = [];
  try { metaFiles = fs.readdirSync(RUNS_DIR).filter((x) => x.endsWith(".meta.json")); } catch {}
  for (const file of metaFiles) {
    const runId = file.slice(0, -".meta.json".length);
    const meta = loadRunMeta(runId);
    if (!meta) continue;
    if (liveIds.has(runId)) {
      const st = runStatus(runId);
      if (st && st.hitlHeld) waiting++;
      else {
        const lastMs = st && st.lastEventAt ? Date.parse(st.lastEventAt) : NaN;
        const startedMs = Date.parse(meta.startedAt || "");
        const ref = Number.isFinite(lastMs) ? lastMs : startedMs;
        if (Number.isFinite(ref) && Date.now() - ref > HEALTH_STALL_MS) stalled++;
      }
    } else if (meta.status === "running") {
      const alive = meta.pid ? pidAlive(meta.pid) : null;
      const startedMs = Date.parse(meta.startedAt || "") || 0;
      if (alive === false || (alive === null && Date.now() - startedMs >= RUN_STALE_MS)) stalled++;
    }
  }
  const diskGb = hostFreeDiskGb();
  return {
    daemon: { up: true },
    docker: state.docker ? "ok" : state.dockerError ? "down" : "unknown",
    vmPool,
    runs: { active, stalled, waiting },
    disk: { freeBytes: diskGb === null ? null : Math.floor(diskGb * GIB) },
  };
}
function buildHealth(snapshot = {}) {
  const minFreeBytes = HEALTH_MIN_FREE_BYTES;
  const daemonUp = !snapshot.daemon || snapshot.daemon.up !== false;
  const dockerStatus = snapshot.docker === "ok" ? "ok" : snapshot.docker === "down" ? "down" : "unknown";
  const vmPool = snapshot.vmPool && typeof snapshot.vmPool === "object" ? snapshot.vmPool : { total: null, ready: null, status: "unknown" };
  const runs = { active: healthCount(snapshot.runs?.active), stalled: healthCount(snapshot.runs?.stalled), waiting: healthCount(snapshot.runs?.waiting) };
  const freeRaw = snapshot.disk?.freeBytes;
  const freeBytes = freeRaw === null || freeRaw === undefined || !Number.isFinite(Number(freeRaw)) ? null : Math.floor(Number(freeRaw));
  const disk = { freeBytes, minFreeBytes, status: freeBytes === null ? "unknown" : freeBytes < minFreeBytes ? "low" : "ok" };
  const reasons = [];
  let notReady = false, degraded = false;
  if (!daemonUp) { notReady = true; reasons.push("daemon reported down"); }
  if (disk.status === "low") { notReady = true; reasons.push(`disk free ${disk.freeBytes} bytes below minimum ${disk.minFreeBytes}`); }
  else if (disk.status === "unknown") { degraded = true; reasons.push("disk free space unknown"); }
  if (dockerStatus === "down") { degraded = true; reasons.push("docker unavailable; daemon still serving"); }
  else if (dockerStatus === "unknown") { degraded = true; reasons.push("docker status unknown"); }
  if (vmPool.status === "degraded") { degraded = true; reasons.push(`vm pool ready ${vmPool.ready}/${vmPool.total} below configured size`); }
  else if (vmPool.status === "unknown") { degraded = true; reasons.push("vm pool status unknown"); }
  if (runs.stalled > 0) { degraded = true; reasons.push(`${runs.stalled} run(s) stalled`); }
  const status = notReady ? "not-ready" : degraded ? "degraded" : "ready";
  return { status, ready: status === "ready", degraded: status === "degraded", checks: { daemon: { up: daemonUp }, docker: { status: dockerStatus }, vmPool, runs, disk }, reasons };
}
function healthHttpStatus(h) { return h && h.status === "not-ready" ? 503 : 200; }

/** Workspace that owns a run: the live run first, then its persisted journal metadata. */
function runWorkspaceId(runId) {
  for (const w of workspaces.values()) if (w.run && w.run.runId === runId) return w.id;
  const meta = loadRunMeta(runId);
  return meta ? meta.workspaceId || null : null;
}

/* ───────────────────────── autonomous supervisor (24/7 mode) ─────────────────────────
 * Multi-day unattended execution: bounded agent cycles with fresh context per cycle,
 * a structured handoff at /workspace/.winkit/autonomous/state.md (+ journal.jsonl),
 * crash/rate-limit resilience via ~/.winkit/autonomous.json, a stuck-loop circuit
 * breaker, and idle auto-pause suppression while a supervisor is active.
 * The core state machine (AutonomousSupervisor) takes injected runCycle/clock/fs
 * seams so it is unit-testable without a live VM or provider. Self-contained section:
 * the only hooks elsewhere are idleAction/sweepIdle, daemonState, routes, and boot.
 */

export const AUTONOMOUS_DEFAULTS = {
  cooldownMs: 15_000,
  maxNoProgressCycles: 3,
  dailyTokenCap: 0, // 0 = unlimited
  dailySpendCapUsd: 0, // 0 = unlimited
  backoffBaseMs: 30_000,
  backoffMaxMs: 15 * MINUTE,
  // Gradient (scoreboard-driven selection pressure); see GradientTracker.
  gradientEnabled: true,
  architectEveryCycles: 4,
  plateauCycles: 3,
  betsEnabled: true,
  betCount: 3,
  betTokenCap: 0, // 0 = unlimited spike cap per bet
  scoreboardTimeoutMs: 120_000,
  telemetryEveryCycles: 1,
  focusEveryCycles: 3,
};

/** Validates/clamps autonomous config from untrusted input. Mirrored in src/lib/autonomous.ts. */
export function normalizeAutonomousConfig(input = {}) {
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const c = input && typeof input === "object" ? input : {};
  return {
    cooldownMs: Math.round(num(c.cooldownMs, AUTONOMOUS_DEFAULTS.cooldownMs, 0, 60 * MINUTE)),
    maxNoProgressCycles: Math.round(num(c.maxNoProgressCycles, AUTONOMOUS_DEFAULTS.maxNoProgressCycles, 1, 100)),
    dailyTokenCap: Math.round(num(c.dailyTokenCap, 0, 0, 1e12)),
    dailySpendCapUsd: num(c.dailySpendCapUsd, 0, 0, 1e6),
    backoffBaseMs: Math.round(num(c.backoffBaseMs, AUTONOMOUS_DEFAULTS.backoffBaseMs, 100, 60 * MINUTE)),
    backoffMaxMs: Math.round(num(c.backoffMaxMs, AUTONOMOUS_DEFAULTS.backoffMaxMs, 1000, 6 * 60 * MINUTE)),
    gradientEnabled: c.gradientEnabled !== false,
    architectEveryCycles: Math.round(num(c.architectEveryCycles, AUTONOMOUS_DEFAULTS.architectEveryCycles, 1, 50)),
    plateauCycles: Math.round(num(c.plateauCycles, AUTONOMOUS_DEFAULTS.plateauCycles, 1, 50)),
    betsEnabled: c.betsEnabled !== false,
    betCount: Math.round(num(c.betCount, AUTONOMOUS_DEFAULTS.betCount, 2, 5)),
    betTokenCap: Math.round(num(c.betTokenCap, 0, 0, 1e12)),
    scoreboardTimeoutMs: Math.round(num(c.scoreboardTimeoutMs, AUTONOMOUS_DEFAULTS.scoreboardTimeoutMs, 1000, 600_000)),
    telemetryEveryCycles: Math.round(num(c.telemetryEveryCycles, AUTONOMOUS_DEFAULTS.telemetryEveryCycles, 1, 50)),
    focusEveryCycles: Math.round(num(c.focusEveryCycles, AUTONOMOUS_DEFAULTS.focusEveryCycles, 1, 50)),
  };
}

/** Exponential backoff for attempt n (0-based), capped. Jitter is injected for testability. */
export function autonomousBackoffMs(attempt, config, random = Math.random, retryAfterMs = null) {
  const cfg = normalizeAutonomousConfig(config);
  const base = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** Math.max(0, attempt));
  const jittered = Math.round(base * (0.8 + 0.4 * Math.min(1, Math.max(0, random()))));
  // A provider retry-after is a floor, never shortened by our own schedule.
  return retryAfterMs ? Math.max(jittered, Math.min(retryAfterMs, 60 * MINUTE)) : jittered;
}

/** Retry-After hint from a header value (delta-seconds / HTTP-date) or error
 * prose ("retry-after: 120", "try again in 30 seconds"), ms, capped 1h. 0 = none. */
export function parseRetryAfterMs(text, now = Date.now()) {
  const t = String(text ?? "").trim();
  if (!t) return 0;
  const seconds = Number(t);
  if (Number.isFinite(seconds)) return seconds > 0 ? Math.min(Math.round(seconds * 1000), 60 * MINUTE) : 0;
  const m = t.match(/retry[-_ ]?after[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min|minutes?)?/i)
    || t.match(/try again in\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min|minutes?)/i);
  if (!m) {
    const at = Date.parse(t);
    return Number.isFinite(at) ? Math.min(Math.max(0, at - now), 60 * MINUTE) : 0;
  }
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = (m[2] || "s").toLowerCase();
  const mult = unit === "ms" ? 1 : unit.startsWith("m") ? 60_000 : 1000;
  return Math.min(Math.round(n * mult), 60 * MINUTE);
}

/** Classifies a cycle failure: transient kinds back off and retry; the rest count toward the stuck breaker. */
export function classifyAutonomousError(text) {
  const t = String(text || "");
  // Auth/billing never self-heals: terminal until a human fixes key/credits.
  // Retrying burns cycles (and can lock accounts); engines pause on "auth".
  if (/\b40[123]\b|unauthorized|forbidden|invalid (x-)?api[-_ ]?key|authentication_error|insufficient (credits|balance|funds)|billing|payment required/i.test(t)) return "auth";
  if (/\b429\b|rate.?limit|too many requests|overloaded|quota exceeded/i.test(t)) return "rate-limit";
  if (/\b5\d\d\b|bad gateway|service unavailable|gateway timeout|internal server error|econnreset|etimedout|socket hang up|network error|fetch failed/i.test(t)) return "server";
  if (/vm is not running|container.*(not running|exited|died)|docker.*(not running|unavailable)|oom|out of memory/i.test(t)) return "vm";
  return "error";
}

export const autonomousStateComplete = (text) => /^STATUS:\s*COMPLETE\b/m.test(String(text || ""));

/* Snapshot/journal hygiene: key-shaped strings never persist, even when the
 * objective, a provider error, or agent-written state contains one. Step 61:
 * the one shared redactor (shared/redact.mjs), not a per-surface copy. */
export const redactAutonomousSecrets = sharedRedactString;
export const redactAutonomousDeep = sharedRedactValue;

/** The only context a fresh cycle gets: the objective plus the persisted handoff state. */
export function buildAutonomousCyclePrompt({ objective, stateMd, cycle, gradientBlock = "" }) {
  return [
    "You are running in 24/7 autonomous mode, cycle " + cycle + ". This is a fresh context: everything you need is below and in /workspace.",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Handoff state (from previous cycles)",
    stateMd && stateMd.trim() ? stateMd.trim() : "(no state yet — this is the first cycle)",
    gradientBlock && gradientBlock.trim() ? "\n" + gradientBlock.trim() + "\n" : "",
    "",
    "## Rules for this cycle",
    "- Make concrete progress toward the objective. Verify your work (run tests/builds, check outputs) before claiming milestones.",
    "- Before you finish, rewrite /workspace/.winkit/autonomous/state.md with exactly these sections:",
    "  # Autonomous State",
    "  ## Objective",
    "  ## Completed milestones",
    "  ## Verified files/results",
    "  ## Next concrete step",
    "  ## Blockers",
    "  ## Status",
    "- Under ## Status write `STATUS: IN_PROGRESS`, or `STATUS: COMPLETE` only when the objective is fully done and verified.",
    "- Keep state.md compact and factual: the next cycle starts from it alone, with no memory of this conversation.",
  ].join("\n");
}

/** Supervisor-written fallback handoff when a cycle ends without updating state.md itself. */
export function renderAutonomousState({ objective, cycle, status, milestones = [], verified = [], nextStep = "", blockers = [], note = "" }) {
  const list = (items, empty) => (items.length ? items.map((i) => "- " + i).join("\n") : "- " + empty);
  return [
    "# Autonomous State",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Completed milestones",
    list(milestones, "(none recorded yet)"),
    "",
    "## Verified files/results",
    list(verified, "(none recorded yet)"),
    "",
    "## Next concrete step",
    nextStep || "Continue toward the objective from the last verified state.",
    "",
    "## Blockers",
    list(blockers, "(none)"),
    "",
    "## Status",
    "STATUS: " + status,
    "",
    "<!-- supervisor handoff after cycle " + cycle + (note ? ": " + note : "") + " -->",
    "",
  ].join("\n");
}

/* ───────────────────────── gradient: scoreboard-driven 24/7 ─────────────────────────
 * The missing piece in a 24/7 loop is gradient: without a measurable fitness
 * function the agent falls back on cosmetic local optimization. This section adds
 * selection pressure to both autonomous engines:
 *   1. an executable scoreboard (.winkit/autonomous/scoreboard.json) whose metrics
 *      are measured in the VM before/after every cycle, with a golden-rule gate:
 *      a cycle that changed files is kept only if the weighted composite improves
 *      by >= minImprovementPct with no metric regressing past its tolerance —
 *      otherwise it rolls back to the pre-cycle checkpoint;
 *   2. a telemetry-first prompt block (measured values, worst metric, trend) plus
 *      an explicit ban on cosmetic work that moves no metric;
 *   3. an Architect role (fresh context, read-only) that periodically proposes up
 *      to 3 high-leverage RFCs targeting named metrics; trivial tickets are
 *      rejected daemon-side; builder cycles consume the top RFC;
 *   4. parallel evolutionary bets on plateau: B builder attempts with different
 *      design constraints from the same checkpoint, same scoreboard, winner kept,
 *      losers rolled back and graveyarded. The daemon reserves one run per
 *      workspace, so bets execute sequentially with checkpoint restore between
 *      them — evolutionary selection, honestly not wall-clock parallelism;
 *   5. GRAVEYARD.md / DECISIONS.md institutional memory, injected (compacted)
 *      into Architect and builder prompts; sculptor dead ends unify into the
 *      graveyard instead of duplicating.
 * A workspace with no scoreboard.json behaves exactly as before, except the
 * first cycles are instructed to author one before optimizing. Metric commands
 * are operator/agent-authored config executed inside the VM — the same trust
 * level as the existing verify commands, no new shell surface.
 * Pure helpers + GradientTracker (injected fs/exec/checkpoint seams) so the
 * whole mechanism is unit-testable without a VM or provider. Mirrors for the
 * pure math live in src/lib/gradient.ts.
 */

export const GRADIENT_FILES = {
  scoreboard: "scoreboard.json",
  history: "scoreboard-history.jsonl",
  rfcs: "rfcs.json",
  graveyard: "GRAVEYARD.md",
  decisions: "DECISIONS.md",
  auction: "auction.json",
  focus: "focus.json",
  taste: "TASTE.md",
  tasteEvents: "taste-events.jsonl",
  latent: "latent.json",
};

export const BET_VARIANTS = [
  { id: "optimize", label: "Optimize existing", constraint: "Optimize the existing implementation in place: profile-guided, minimal structural change, squeeze the current design." },
  { id: "rewrite", label: "Rewrite subsystem", constraint: "Rip out the bottleneck subsystem and rewrite it from scratch with a different data structure or algorithm. You may break internal interfaces; the scoreboard is the only judge." },
  { id: "simplify", label: "Simpler / library", constraint: "Replace custom code with a proven library or a radically simpler architecture. Deleting code while metrics hold or improve is a win." },
  { id: "optimize-2", label: "Optimize existing (alt angle)", constraint: "Optimize the existing implementation from a different angle than the obvious one: caching, batching, or removing work from the hot path entirely." },
  { id: "rewrite-2", label: "Rewrite subsystem (alt design)", constraint: "Rewrite the bottleneck subsystem around a different core abstraction than the current one; keep the external behavior identical." },
];

export const COSMETIC_BAN =
  "Cosmetic work is banned: docstrings, comments, type hints, error-message tweaks, lint-only fixes, renames and formatting do not count as progress unless they measurably move a scoreboard metric. Attack the measured bottleneck, not what the code looks like.";

/* ── scoreboard schema ── */

const metricName = (v, i) =>
  String(v || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "metric-" + (i + 1);

/**
 * Validates an agent/operator-authored scoreboard. Invalid metrics are dropped,
 * never fatal; returns null when no valid metric remains (gradient stays off).
 */
export function normalizeScoreboard(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = Array.isArray(input.metrics) ? input.metrics : [];
  const seen = new Set();
  const metrics = [];
  for (const m of raw.slice(0, 12)) {
    if (!m || typeof m !== "object") continue;
    const command = String(m.command || "").trim().slice(0, 1000);
    if (!command) continue;
    let name = metricName(m.name, metrics.length);
    while (seen.has(name)) name = name + "-x";
    seen.add(name);
    const weight = Number(m.weight);
    const tol = Number(m.regressionTolerancePct);
    metrics.push({
      name,
      command,
      extract: typeof m.extract === "string" && m.extract.trim() ? m.extract.trim().slice(0, 300) : null,
      direction: m.direction === "lower" ? "lower" : "higher",
      weight: Number.isFinite(weight) && weight > 0 ? Math.min(100, weight) : 1,
      regressionTolerancePct: Number.isFinite(tol) ? Math.min(100, Math.max(0, tol)) : 0,
    });
  }
  if (!metrics.length) return null;
  const min = Number(input.minImprovementPct);
  return {
    minImprovementPct: Number.isFinite(min) ? Math.min(100, Math.max(0, min)) : 1,
    metrics,
  };
}

/** Extracts a numeric metric value from command output: "json:path", regex group 1, or last number. */
export function extractMetricValue(metric, output) {
  const text = String(output ?? "");
  if (!text.trim()) return null;
  const extract = metric && metric.extract;
  if (extract && extract.startsWith("json:")) {
    const pathKeys = extract.slice(5).split(".").map((s) => s.trim()).filter(Boolean);
    let parsed = null;
    try { parsed = JSON.parse(text.trim()); } catch { parsed = extractJsonObject(text); }
    if (!parsed || typeof parsed !== "object") return null;
    let cur = parsed;
    for (const k of pathKeys) {
      if (cur === null || typeof cur !== "object") return null;
      cur = cur[k];
    }
    const n = Number(cur);
    return Number.isFinite(n) ? n : null;
  }
  if (extract) {
    let re;
    try { re = new RegExp(extract); } catch { return null; }
    const m = text.match(re);
    if (!m) return null;
    const n = Number(String(m[1] ?? m[0]).replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  const nums = text.match(/-?\d[\d,]*(?:\.\d+)?(?:[eE][+-]?\d+)?/g);
  if (!nums || !nums.length) return null;
  const n = Number(nums[nums.length - 1].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Signed improvement percent of value vs baseline, direction-aware.
 * Zero baseline: the signed absolute delta is the percent (capped), since a
 * relative change is undefined — documented so authors pick nonzero baselines.
 */
export function metricImprovementPct(metric, baseline, value) {
  const b = Number(baseline);
  const v = Number(value);
  if (!Number.isFinite(b) || !Number.isFinite(v)) return null;
  const signed = metric && metric.direction === "lower" ? b - v : v - b;
  if (b === 0) return Math.max(-100, Math.min(100, signed));
  return (signed / Math.abs(b)) * 100;
}

/** Weighted composite delta between two measurement sets. Missing values are reported, not hidden. */
export function scoreboardDelta(scoreboard, beforeValues = {}, afterValues = {}) {
  const perMetric = [];
  const regressions = [];
  const missing = [];
  let weighted = 0;
  let weightSum = 0;
  for (const metric of (scoreboard && scoreboard.metrics) || []) {
    const before = beforeValues ? beforeValues[metric.name] : undefined;
    const after = afterValues ? afterValues[metric.name] : undefined;
    const hasBefore = Number.isFinite(Number(before)) && before !== null && before !== undefined;
    const hasAfter = Number.isFinite(Number(after)) && after !== null && after !== undefined;
    if (!hasBefore || !hasAfter) {
      missing.push(metric.name);
      perMetric.push({ name: metric.name, direction: metric.direction, before: hasBefore ? Number(before) : null, after: hasAfter ? Number(after) : null, improvementPct: null, regressed: false });
      continue;
    }
    const improvementPct = metricImprovementPct(metric, before, after);
    const regressed = improvementPct < -metric.regressionTolerancePct;
    if (regressed) regressions.push(metric.name);
    weighted += improvementPct * metric.weight;
    weightSum += metric.weight;
    perMetric.push({ name: metric.name, direction: metric.direction, before: Number(before), after: Number(after), improvementPct, regressed });
  }
  return {
    compositePct: weightSum > 0 ? weighted / weightSum : null,
    perMetric,
    regressions,
    missing,
  };
}

const fmtPct = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? "n/a" : (Number(n) >= 0 ? "+" : "") + Number(n).toFixed(2) + "%");

/**
 * The golden rule: keep a change only if the composite improves by at least
 * minImprovementPct AND no metric regresses beyond its tolerance. An
 * unmeasurable metric after the change fails the gate (cannot prove better).
 * Net assertion loss in tests blocks the keep unless the improvement is large
 * (>= max(5x threshold, 5%)) — the gatekeeper's anti-cheat check.
 */
export function goldenRuleDecision(scoreboard, beforeValues, afterValues, { assertionLoss = null } = {}) {
  const delta = scoreboardDelta(scoreboard, beforeValues, afterValues);
  const min = scoreboard ? scoreboard.minImprovementPct : 1;
  const cite = "scoreboard composite " + fmtPct(delta.compositePct) + " (threshold " + fmtPct(min) + ")" +
    (delta.perMetric.length ? ": " + delta.perMetric.map((m) => m.name + " " + (m.before ?? "–") + "→" + (m.after ?? "–") + " (" + fmtPct(m.improvementPct) + ")").join(", ") : "");
  if (delta.compositePct === null) {
    return { keep: false, compositePct: null, delta, reason: "golden rule: no metric could be measured before and after; " + cite };
  }
  const missingAfter = delta.perMetric.filter((m) => m.before !== null && m.after === null).map((m) => m.name);
  if (missingAfter.length) {
    return { keep: false, compositePct: delta.compositePct, delta, reason: "golden rule: metric(s) " + missingAfter.join(", ") + " unmeasurable after the change — cannot prove better; " + cite };
  }
  if (delta.regressions.length) {
    return { keep: false, compositePct: delta.compositePct, delta, reason: "golden rule: regression beyond tolerance in " + delta.regressions.join(", ") + "; " + cite };
  }
  if (assertionLoss && assertionLoss.flagged) {
    const largeBar = Math.max(5 * min, 5);
    if (delta.compositePct < largeBar) {
      return { keep: false, compositePct: delta.compositePct, delta, reason: "gatekeeper: tests lost " + assertionLoss.netLoss + " net assertion(s) (" + assertionLoss.assertionsRemoved + " removed, " + assertionLoss.assertionsAdded + " added) and composite " + fmtPct(delta.compositePct) + " is below the " + fmtPct(largeBar) + " bar for accepting weakened tests; " + cite };
    }
  }
  if (delta.compositePct < min) {
    return { keep: false, compositePct: delta.compositePct, delta, reason: "golden rule: improvement below threshold; " + cite };
  }
  return { keep: true, compositePct: delta.compositePct, delta, reason: "golden rule passed; " + cite };
}

/** Plateau = K consecutive judged cycles without a kept improvement. */
export function scoreboardPlateau(verdicts = [], plateauCycles = 3) {
  const k = Math.max(1, Math.round(Number(plateauCycles) || 3));
  let streak = 0;
  for (let i = verdicts.length - 1; i >= 0; i--) {
    const v = verdicts[i];
    if (v && v.keep && Number(v.compositePct) > 0) break;
    streak++;
  }
  return streak >= k;
}

/** The metric furthest below its baseline (or first metric when no baseline yet). */
export function worstMetric(scoreboard, values = {}, baseline = {}) {
  let worst = null;
  for (const metric of (scoreboard && scoreboard.metrics) || []) {
    const pct = metricImprovementPct(metric, baseline[metric.name], values[metric.name]);
    const entry = { name: metric.name, direction: metric.direction, value: values[metric.name] ?? null, baseline: baseline[metric.name] ?? null, improvementPct: pct };
    if (!worst || (pct !== null && (worst.improvementPct === null || pct < worst.improvementPct))) worst = entry;
  }
  return worst;
}

/* ── Architect RFCs ── */

export const TRIVIAL_RFC_RE = /\b(docstrings?|documentation|comments?|type ?hints?|type annotations?|lint|formatting|renames?|error messages?|readme|typos?|whitespace|import order)\b/i;

/**
 * Validates Architect RFCs daemon-side: each must name a target metric (a real
 * scoreboard metric when names are known) and must not be a trivial ticket.
 * Returns { rfcs (<=3, normalized), rejected: [{hypothesis, reason}] }.
 */
export function normalizeRfcs(input, metricNames = []) {
  const raw = Array.isArray(input) ? input : input && Array.isArray(input.rfcs) ? input.rfcs : [];
  const known = new Set((metricNames || []).map((n) => metricName(n, 0)));
  const rfcs = [];
  const rejected = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const hypothesis = String(r.hypothesis || r.title || "").trim().slice(0, 500);
    const approach = String(r.approach || "").trim().slice(0, 1000);
    const targetMetric = metricName(r.targetMetric || r.metric || "", 0);
    const reject = (reason) => rejected.push({ hypothesis: hypothesis || "(untitled)", reason });
    if (!hypothesis) { reject("missing hypothesis"); continue; }
    if (!r.targetMetric && !r.metric) { reject("no target metric named"); continue; }
    if (known.size && !known.has(targetMetric)) { reject("target metric '" + targetMetric + "' is not on the scoreboard"); continue; }
    if (TRIVIAL_RFC_RE.test(hypothesis + " " + approach)) { reject("trivial ticket (cosmetic work is banned)"); continue; }
    if (rfcs.length >= 3) { reject("over the 3-RFC cap"); continue; }
    const expected = r.expectedDeltaPct ?? r.expectedDelta;
    const expectedNum = expected === null || expected === undefined ? NaN : Number(expected);
    rfcs.push({
      hypothesis,
      targetMetric,
      expectedDeltaPct: Number.isFinite(expectedNum) ? Math.min(1000, Math.max(-100, expectedNum)) : null,
      approach,
      risk: String(r.risk || "").trim().slice(0, 500),
    });
  }
  return { rfcs, rejected };
}

/* ── gatekeeper: assertion-loss heuristic ── */

const TEST_PATH_RE = /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$|test_[^/]+\.py$/i;
const ASSERTION_RE = /\b(assert|expect|should|assertEqual|assertTrue|assertFalse|assertRaises|assertAlmostEqual|assertIn|assertIs|assertIsNone|assertIsNotNone|assertGreater|assertLess|assert_called|verify|check)\s*[.(]|\bassert\s+[^=]/;

/**
 * Pure heuristic over checkpoint diff files ({path, hunks:[{lines:[{type,text}]}]}):
 * flags net assertion loss in test files — the classic way to cheat a scoreboard.
 */
export function assertionLossInDiff(files = []) {
  let testFilesChanged = 0;
  let assertionsRemoved = 0;
  let assertionsAdded = 0;
  for (const f of files || []) {
    const p = String((f && f.path) || "").replace(/\\/g, "/");
    if (!TEST_PATH_RE.test(p)) continue;
    testFilesChanged++;
    for (const hunk of f.hunks || []) {
      for (const line of hunk.lines || []) {
        if (!ASSERTION_RE.test(String(line.text || ""))) continue;
        if (line.type === "-") assertionsRemoved++;
        else if (line.type === "+") assertionsAdded++;
      }
    }
  }
  const netLoss = assertionsRemoved - assertionsAdded;
  return { testFilesChanged, assertionsRemoved, assertionsAdded, netLoss, flagged: netLoss > 0 };
}

/** Winner among judged bets: golden-rule keep with the best composite; ties keep the earlier bet. */
export function pickBetWinner(bets = []) {
  let winner = null;
  for (const bet of bets || []) {
    if (!bet || !bet.keep || !Number.isFinite(Number(bet.compositePct))) continue;
    if (!winner || Number(bet.compositePct) > Number(winner.compositePct)) winner = bet;
  }
  return winner;
}

/* ── graveyard / decisions memory ── */

const oneLine = (s, max = 400) => String(s || "").replace(/\s+/g, " ").trim().slice(0, max);

export function renderGraveyardEntry({ cycle, hypothesis, targetMetric, measuredDeltaPct, why, lesson }) {
  const lines = ["## Cycle " + cycle + (targetMetric ? " · target " + targetMetric : "") + (measuredDeltaPct !== null && measuredDeltaPct !== undefined ? " · measured " + fmtPct(measuredDeltaPct) : "")];
  lines.push("- Hypothesis: " + oneLine(hypothesis || "(unspecified)"));
  lines.push("- Why it failed: " + oneLine(why || "did not move the scoreboard"));
  if (lesson) lines.push("- Lesson: " + oneLine(lesson));
  return lines.join("\n") + "\n";
}

export function appendGraveyard(md, entry) {
  const head = md && md.trim()
    ? md.trimEnd() + "\n\n"
    : "# Graveyard\n\nFailed bets and rolled-back cycles. Never repeat these approaches without new evidence; the scoreboard already judged them.\n\n";
  return head + renderGraveyardEntry(entry);
}

export function countGraveyardEntries(md) {
  return (String(md || "").match(/^## Cycle /gm) || []).length;
}

export function latestGraveyardEntry(md) {
  const parts = String(md || "").split(/^## Cycle /m).filter((s) => s.trim());
  if (!parts.length) return null;
  const last = parts[parts.length - 1];
  const hypothesis = (last.match(/- Hypothesis: (.+)/) || [])[1] || "";
  const why = (last.match(/- Why it failed: (.+)/) || [])[1] || "";
  return oneLine("cycle " + last.split("\n")[0].trim() + (hypothesis ? " — " + hypothesis : "") + (why ? " (" + why + ")" : ""), 300);
}

/** Keeps the most recent graveyard entries within a char budget for prompt injection. */
export function compactGraveyard(md, maxChars = 3000) {
  const text = String(md || "").trim();
  if (!text) return "";
  if (text.length <= maxChars) return text;
  const parts = text.split(/(?=^## Cycle )/m).filter((s) => s.trim());
  const kept = [];
  let total = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (total + parts[i].length > maxChars && kept.length) break;
    kept.unshift(parts[i].trim());
    total += parts[i].length;
  }
  const dropped = parts.length - kept.length;
  return (dropped > 0 ? "(" + dropped + " older graveyard entries omitted)\n\n" : "") + kept.join("\n\n");
}

export function renderDecisionsSeed({ objective, rubric = null }) {
  const lines = [
    "# Decisions",
    "",
    "Architectural invariants for this 24/7 session and why they exist. Append new invariants as they are established; do not silently violate existing ones.",
    "",
    "## Objective",
    oneLine(objective, 1000) || "(unspecified)",
    "",
    "## Invariants",
    "- The scoreboard is the fitness function: a change that does not move a metric past the golden-rule threshold does not merge, however clean the diff looks.",
    "- Cosmetic work (docstrings, type hints, error-message tweaks, lint-only) is not progress.",
    "- Failed bets are recorded in GRAVEYARD.md and never repeated without new evidence.",
  ];
  if (rubric && Array.isArray(rubric.criteria)) {
    lines.push("", "## Rubric criteria (weights)");
    for (const c of rubric.criteria) lines.push("- " + c.id + " (" + Math.round((Number(c.weight) || 0) * 100) + "%): " + oneLine(c.pass, 200));
  }
  lines.push("");
  return lines.join("\n");
}

export function compactDecisions(md, maxChars = 2500) {
  const text = String(md || "").trim();
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n…(decisions truncated)";
}

/** Replaces (or appends) a supervisor-owned section in state.md without touching agent sections. */
export function upsertStateSection(md, title, body) {
  const section = "## " + title + "\n" + String(body || "").trim() + "\n";
  const text = String(md || "");
  const re = new RegExp("\\n*## " + title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\n[\\s\\S]*?(?=\\n## |$)");
  if (re.test(text)) return text.replace(re, "\n\n" + section).trimEnd() + "\n";
  return text.trimEnd() + "\n\n" + section;
}

/* ── gradient prompts ── */

export const SCOREBOARD_JSON_SHAPE = {
  minImprovementPct: 1,
  metrics: [
    { name: "tests-passing", command: "npm test 2>&1 | tail -5", extract: "pass (\\d+)", direction: "higher", weight: 2, regressionTolerancePct: 0 },
    { name: "build-seconds", command: "time -p npm run build 2>&1 | grep real", extract: "real ([0-9.]+)", direction: "lower", weight: 1, regressionTolerancePct: 5 },
  ],
};

/** First-cycle instruction when no scoreboard exists yet: author the fitness function first. */
export function buildScoreboardAuthoringBlock() {
  return [
    "## Gradient: author the scoreboard FIRST",
    "This 24/7 loop is judged by an executable scoreboard, and none exists yet. Before optimizing anything, inspect the workspace and write /workspace/.winkit/autonomous/scoreboard.json tailored to the objective:",
    JSON.stringify(SCOREBOARD_JSON_SHAPE, null, 2),
    "- 2-6 metrics that actually capture 'better' here: tests passing, build/startup time, bundle size, a latency/throughput probe, lines of code (lower, only alongside correctness), coverage, task-completion checks — whatever is measurable in this VM.",
    "- Each metric: a shell command runnable in /workspace, an extract (regex with one capture group, or \"json:path.to.value\"), direction higher|lower, weight, and regressionTolerancePct (0 for correctness metrics).",
    "- Commands must be non-interactive, bounded (finish in ~2 minutes), and must not modify the workspace.",
    "- Run each command once yourself and confirm the extract yields a number. Then do the cycle's real work; from the next cycle on, changes are kept only if the composite improves by at least minImprovementPct with no metric regressing past tolerance — otherwise they roll back automatically.",
    "- " + COSMETIC_BAN,
    "",
    buildLatentPrePassBlock(),
  ].join("\n");
}

/** Compact measured ground truth injected into builder prompts. */
export function renderTelemetryBlock({ scoreboard, values = {}, baseline = {}, history = [], cycle = 0 }) {
  if (!scoreboard) return "";
  const worst = worstMetric(scoreboard, values, baseline);
  const lines = [
    "## Telemetry (measured, cycle " + cycle + ") — ground truth, not opinion",
    "Golden rule: your change is kept only if the weighted composite improves >= " + fmtPct(scoreboard.minImprovementPct) + " with no metric regressing past its tolerance; otherwise it rolls back automatically.",
  ];
  for (const m of scoreboard.metrics) {
    const pct = metricImprovementPct(m, baseline[m.name], values[m.name]);
    lines.push("- " + m.name + " (" + m.direction + " is better, weight " + m.weight + ", tolerance " + m.regressionTolerancePct + "%): current " + (values[m.name] ?? "unmeasured") + ", baseline " + (baseline[m.name] ?? "–") + " (" + fmtPct(pct) + " vs baseline)");
  }
  if (worst) lines.push("Worst metric vs baseline: " + worst.name + " (" + fmtPct(worst.improvementPct) + "). Attack the measured bottleneck.");
  const recent = (history || []).slice(-6).filter((h) => h && h.values);
  if (recent.length > 1) {
    lines.push("Recent composite vs baseline: " + recent.map((h) => "cycle " + h.cycle + " " + fmtPct(h.compositePct)).join(" · "));
  }
  lines.push(COSMETIC_BAN);
  return lines.join("\n");
}

export function buildArchitectPrompt({ objective, telemetry = "", decisionsMd = "", graveyardMd = "", tasteMd = "", latent = null, metricNames = [], cycle = 1 }) {
  return [
    "You are the Architect in a scoreboard-driven 24/7 loop (cycle " + cycle + "). Fresh context. READ-ONLY: do not create, edit or delete workspace files except the one JSON file named below. You cannot write code; your only output is an opportunity-cost auction of hypotheses.",
    "",
    "## Objective (a starting direction; recent observations and taste outrank stale assumptions, hard constraints always outrank)",
    String(objective || "").trim(),
    latent ? "\n" + renderLatentBlock(latent) : "",
    telemetry ? "\n" + telemetry : "",
    decisionsMd && decisionsMd.trim() ? "\n## Decisions (invariants — do not propose violating them)\n" + decisionsMd.trim() : "",
    tasteMd && tasteMd.trim() ? "\n## Taste ledger (distilled user feedback — rank below objective/scoreboard, above stale assumptions)\n" + tasteMd.trim() : "",
    graveyardMd && graveyardMd.trim() ? "\n## Graveyard (failed bets — never re-propose these without new evidence)\n" + graveyardMd.trim() : "",
    "",
    "## Stage 1 — diverge through conflicting lenses",
    ...AUCTION_LENSES.map((l) => "- " + l.id + " (" + l.label + "): " + l.brief),
    "Generate at least one candidate per lens (4-8 total). Each targets a named scoreboard metric (" + (metricNames.join(", ") || "see scoreboard.json") + ").",
    "Banned: trivial tickets — docstrings, comments, type hints, lint, renames, formatting, error-message tweaks. Those candidates are rejected automatically.",
    "",
    "## Stage 2 — score every candidate",
    "Priority = (UserVisibleImpact x Confidence) / Cost, each scored 1-10 with a one-line justification. Priority is recomputed daemon-side; do not inflate scores. Also list what you are deliberately ignoring and why — that list is mandatory.",
    "",
    "## Stage 3 — pre-mortem the winner",
    "Assume the top candidate ships and the user is disappointed. Why? If the pre-mortem is fatal (the disappointment is likely and structural, not a fixable detail), mark fatal=true and the runner-up wins instead.",
    "",
    "## Write exactly this JSON to /workspace/.winkit/autonomous/auction.json",
    JSON.stringify({
      candidates: [{ lens: "impatient-user", hypothesis: "...", targetMetric: metricNames[0] || "metric-name", userVisibleImpact: 8, confidence: 6, cost: 4, justification: "...", approach: "Concrete steps...", risk: "...", expectedDeltaPct: 25 }],
      ignored: [{ hypothesis: "...", why: "Deliberately ignoring because..." }],
      preMortem: { hypothesis: "<winner hypothesis>", text: "Assume it ships and the user is disappointed because...", fatal: false },
    }, null, 2),
    "Then print the same JSON.",
  ].filter(Boolean).join("\n");
}

export function renderRfcBlock(rfc) {
  if (!rfc) return "";
  return [
    "## Your assignment (Architect RFC)",
    "- Hypothesis: " + rfc.hypothesis,
    "- Target metric: " + rfc.targetMetric + (rfc.expectedDeltaPct !== null && rfc.expectedDeltaPct !== undefined ? " (expected " + fmtPct(rfc.expectedDeltaPct) + ")" : ""),
    rfc.approach ? "- Approach: " + rfc.approach : "",
    rfc.risk ? "- Risk to watch: " + rfc.risk : "",
    rfc.preMortem ? "- Pre-mortem (avoid this disappointment): " + rfc.preMortem : "",
    "Execute this RFC. If measurement proves the hypothesis wrong, say so plainly in state.md — a falsified bet recorded in the graveyard is useful; cosmetic drift is not.",
  ].filter(Boolean).join("\n");
}

export function renderBetBlock(variant, betIndex, betCount) {
  return [
    "## Evolutionary bet " + (betIndex + 1) + "/" + betCount + ": " + variant.label,
    variant.constraint,
    "Other bets attack the same RFC with different constraints from the same checkpoint; all are judged by the identical scoreboard and only the winner is kept. Bets run sequentially with checkpoint restore between them (one run per workspace), so do not rely on another bet's work existing.",
  ].join("\n");
}

/* ── Phase 2: focus supervisor, opportunity auction, taste ledger, latent goal ──
 * Monitoring separated from control (Focus Supervisor verdicts), Architect
 * RFCs chosen by an opportunity-cost auction across conflicting lenses with a
 * pre-mortem, implicit user feedback distilled into TASTE.md, and a
 * literal-vs-latent pre-pass so pivots judge against the real goal.
 */

export const AUCTION_LENSES = [
  { id: "impatient-user", label: "Impatient User", brief: "Where does a real user feel friction, waiting, or confusion right now?" },
  { id: "performance-engineer", label: "Performance Engineer", brief: "Where is the measured bottleneck — latency, throughput, memory, startup?" },
  { id: "product-designer", label: "10x Product Designer", brief: "What tier-jump makes this feel like a different, better product, not a polished version of this one?" },
  { id: "minimalist", label: "Minimalist", brief: "What can be deleted or radically simplified while metrics hold or improve?" },
];

/** Opportunity-cost priority. Always recomputed daemon-side; model arithmetic is not trusted. */
export function auctionPriority(c = {}) {
  const clamp10 = (v) => Math.min(10, Math.max(1, Number(v) || 1));
  return Math.round(((clamp10(c.userVisibleImpact) * clamp10(c.confidence)) / clamp10(c.cost)) * 100) / 100;
}

/**
 * Validates an Architect auction: candidates from the four lenses, scores
 * clamped 1-10, priority recomputed, trivial/unknown-metric candidates
 * rejected, a mandatory deliberately-ignoring list, and a pre-mortem on the
 * winner — a fatal pre-mortem disqualifies the winner to the runner-up.
 */
export function normalizeAuction(input, metricNames = []) {
  const empty = { candidates: [], ignored: [], preMortem: "", winner: null, disqualified: null, rejected: [], errors: [] };
  if (!input || typeof input !== "object" || !Array.isArray(input.candidates)) return { ...empty, errors: ["no candidates array"] };
  const known = new Set((metricNames || []).map((n) => metricName(n, 0)));
  const lensIds = new Set(AUCTION_LENSES.map((l) => l.id));
  const candidates = [];
  const rejected = [];
  for (const c of input.candidates.slice(0, 12)) {
    if (!c || typeof c !== "object") continue;
    const hypothesis = String(c.hypothesis || c.title || "").trim().slice(0, 500);
    const approach = String(c.approach || "").trim().slice(0, 1000);
    const targetMetric = metricName(c.targetMetric || c.metric || "", 0);
    const reject = (reason) => rejected.push({ hypothesis: hypothesis || "(untitled)", reason });
    if (!hypothesis) { reject("missing hypothesis"); continue; }
    if (!c.targetMetric && !c.metric) { reject("no target metric named"); continue; }
    if (known.size && !known.has(targetMetric)) { reject("target metric '" + targetMetric + "' is not on the scoreboard"); continue; }
    if (TRIVIAL_RFC_RE.test(hypothesis + " " + approach)) { reject("trivial ticket (cosmetic work is banned)"); continue; }
    const clamp10 = (v) => Math.min(10, Math.max(1, Math.round(Number(v) || 1)));
    const cand = {
      lens: lensIds.has(String(c.lens || "")) ? String(c.lens) : "other",
      hypothesis,
      targetMetric,
      userVisibleImpact: clamp10(c.userVisibleImpact),
      confidence: clamp10(c.confidence),
      cost: clamp10(c.cost),
      justification: String(c.justification || "").trim().slice(0, 300),
      approach,
      risk: String(c.risk || "").trim().slice(0, 500),
      expectedDeltaPct: c.expectedDeltaPct === null || c.expectedDeltaPct === undefined || !Number.isFinite(Number(c.expectedDeltaPct)) ? null : Math.min(1000, Math.max(-100, Number(c.expectedDeltaPct))),
    };
    cand.priority = auctionPriority(cand);
    candidates.push(cand);
  }
  candidates.sort((a, b) => b.priority - a.priority);
  const ignored = (Array.isArray(input.ignored) ? input.ignored : [])
    .filter((i) => i && typeof i === "object" && String(i.hypothesis || "").trim())
    .map((i) => ({ hypothesis: String(i.hypothesis).trim().slice(0, 300), why: String(i.why || i.reason || "").trim().slice(0, 300) }))
    .slice(0, 12);
  const errors = [];
  if (!ignored.length) errors.push("missing mandatory deliberately-ignoring list");
  const pm = input.preMortem && typeof input.preMortem === "object" ? input.preMortem : {};
  const preMortem = String(pm.text || input.preMortemText || "").trim().slice(0, 1000);
  let winner = candidates[0] || null;
  let disqualified = null;
  if (winner && pm.fatal === true) {
    const target = String(pm.hypothesis || "").trim();
    if (!target || target === winner.hypothesis) {
      disqualified = winner.hypothesis;
      winner = candidates[1] || null;
    }
  }
  return { candidates, ignored, preMortem, winner, disqualified, rejected, errors };
}

/** Auction winner + runners-up as the RFC queue (winner carries pre-mortem risks). */
export function auctionToRfcs(auction) {
  if (!auction || !auction.winner) return [];
  const ordered = [auction.winner, ...auction.candidates.filter((c) => c !== auction.winner && c.hypothesis !== auction.disqualified)];
  return ordered.slice(0, 3).map((c, i) => ({
    hypothesis: c.hypothesis,
    targetMetric: c.targetMetric,
    expectedDeltaPct: c.expectedDeltaPct ?? null,
    approach: c.approach,
    risk: [c.risk, i === 0 && auction.preMortem ? "Pre-mortem: " + auction.preMortem : ""].filter(Boolean).join(" "),
    lens: c.lens,
    priority: c.priority,
    ...(i === 0 && auction.preMortem ? { preMortem: auction.preMortem } : {}),
  }));
}

/* ── focus supervisor ── */

/**
 * Validates a Focus Supervisor verdict. Anything invalid degrades to CONTINUE
 * with a note — monitoring must never crash or silently halt the loop.
 * STOP_ASK without a specific question is invalid.
 */
export function normalizeFocusVerdict(input) {
  const invalid = (note) => ({ verdict: "CONTINUE", reason: "", question: null, pivotTarget: null, valid: false, note });
  if (!input || typeof input !== "object") return invalid("focus verdict was not an object");
  const raw = String(input.verdict || "").trim().toUpperCase().replace(/[\s&_-]+/g, "_");
  const verdict = raw === "STOP_ASK" || raw === "STOP_AND_ASK" ? "STOP_ASK" : raw;
  if (!["CONTINUE", "PIVOT", "STOP_ASK"].includes(verdict)) return invalid("unknown focus verdict '" + raw + "'");
  const reason = String(input.reason || "").trim().slice(0, 500);
  const question = String(input.question || "").trim().slice(0, 500) || null;
  if (verdict === "STOP_ASK" && !question) return invalid("STOP & ASK without a specific question");
  if (verdict === "PIVOT" && !reason) return invalid("PIVOT without a reason");
  return {
    verdict,
    reason,
    question: verdict === "STOP_ASK" ? question : null,
    pivotTarget: String(input.pivotTarget || input.newTarget || "").trim().slice(0, 300) || null,
    valid: true,
    note: "",
  };
}

export function buildFocusPrompt({ objective, latent = null, lastSummary = "", telemetry = "", budget = null, graveyardTail = "", tasteMd = "", currentTarget = "", cycle = 1 }) {
  const summaryLines = String(lastSummary || "").split("\n").filter((l) => l.trim()).slice(0, 10).join("\n");
  return [
    "You are the Focus Supervisor for a 24/7 autonomous loop (cycle " + cycle + "). Fresh context. READ-ONLY: do not edit workspace files except the one JSON file named below. You do not write code and you do not pick implementation details — you judge whether the current line of work still deserves the budget.",
    "",
    "## Objective (a starting direction; recent observations and taste outrank stale assumptions, hard constraints always outrank)",
    String(objective || "").trim(),
    latent ? "\n" + renderLatentBlock(latent) : "",
    currentTarget ? "\n## Current target\n" + currentTarget : "",
    summaryLines ? "\n## Last cycle summary\n" + summaryLines : "",
    telemetry ? "\n" + telemetry : "",
    budget ? "\n## Budget\n" + budget : "",
    tasteMd && tasteMd.trim() ? "\n## Taste ledger (distilled user feedback — rank below objective/scoreboard, above stale assumptions)\n" + tasteMd.trim() : "",
    graveyardTail && graveyardTail.trim() ? "\n## Graveyard tail (failed bets)\n" + graveyardTail.trim() : "",
    "",
    "## Issue exactly one verdict",
    "- CONTINUE: the current target is still the highest-value use of the next cycles.",
    "- PIVOT: this line is a rabbit hole. It will be rolled back to the best checkpoint, graveyarded with your reason, and the next cycle takes a different RFC/target. Name the pivotTarget if you can.",
    "- STOP_ASK: only a human decision can unblock real progress. Ask one specific question; the loop pauses in a needs-input state until the user resumes it. Do not use this for ordinary difficulty.",
    "Judge against the latent goal, not the literal wording. A loop polishing trivia while the scoreboard flatlines is a PIVOT, not a CONTINUE.",
    "",
    "## Write exactly this JSON to /workspace/.winkit/autonomous/focus.json",
    JSON.stringify({ verdict: "CONTINUE", reason: "...", question: null, pivotTarget: null }, null, 2),
    "Then print the same JSON.",
  ].filter(Boolean).join("\n");
}

/* ── taste ledger ── */

const TASTE_BUCKETS = [
  { id: "abstraction", re: /\b(abstract|layer|framework|wrapper|indirection|plugin system|engine)\b/i, kept: "Values structured abstraction when it measurably pays off", rolledBack: "Prefers deletion/simplicity over added abstraction" },
  { id: "deletion", re: /\b(delete|remove|simplif|strip|cut|drop)\b/i, kept: "Rewards deletion and simplification", rolledBack: "Deletion alone does not satisfy — removed capability mattered" },
  { id: "performance", re: /\b(latency|throughput|speed|fast|cache|optimi[sz]e|performance)\b/i, kept: "Rewards measured performance work", rolledBack: "Performance claims must show up in the metric, not the diff" },
  { id: "visual", re: /\b(visual|design|ui|layout|polish|look|feel|animation)\b/i, kept: "Rewards visible craft and product feel", rolledBack: "Visual polish without metric movement reads as drift" },
  { id: "tests", re: /\b(test|coverage|assert|verify|correctness)\b/i, kept: "Rewards correctness and verification depth", rolledBack: "Test-only changes do not count as progress" },
];

/**
 * Distills taste rules ONLY from recorded events, each with an evidence count.
 * Fewer than 2 supporting events = no rule. No events = no rules, ever.
 */
export function distillTasteRules(events = []) {
  const rules = [];
  const counts = new Map();
  const bump = (key, text) => {
    const cur = counts.get(key) || { text, n: 0 };
    cur.n++;
    counts.set(key, cur);
  };
  for (const e of events || []) {
    if (!e || typeof e !== "object") continue;
    const text = String(e.hypothesis || e.detail || "");
    if (e.kind === "cycle-kept" || e.kind === "cycle-rolled-back") {
      for (const bucket of TASTE_BUCKETS) {
        if (!bucket.re.test(text)) continue;
        bump(bucket.id + ":" + e.kind, e.kind === "cycle-kept" ? bucket.kept : bucket.rolledBack);
      }
    } else if (e.kind === "user-stop") {
      bump("user-stop", "User intervenes to stop the loop — keep cycles visibly productive, not busy");
    } else if (e.kind === "objective-change") {
      bump("objective-change", "Objective wording shifts: re-derive the latent goal instead of clinging to the old literal ask");
    } else if (e.kind === "pivot") {
      bump("pivot", "Rabbit holes get killed: pivot early when the scoreboard flatlines");
    }
  }
  for (const { text, n } of counts.values()) {
    if (n >= 2) rules.push({ rule: text, evidence: n });
  }
  return rules.sort((a, b) => b.evidence - a.evidence).slice(0, 12);
}

export function renderTasteMd(rules = []) {
  if (!rules.length) return "";
  return [
    "# Taste",
    "",
    "Distilled from recorded user/loop feedback events in this workspace only. Rank below the objective and scoreboard, above stale assumptions.",
    "",
    ...rules.map((r) => "- " + r.rule + " (" + r.evidence + " events)"),
    "",
  ].join("\n");
}

export function compactTaste(md, maxChars = 1500) {
  const text = String(md || "").trim();
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n…(taste truncated)";
}

/* ── literal vs latent pre-pass ── */

export function normalizeLatentPrePass(input) {
  if (!input || typeof input !== "object") return null;
  const literal = String(input.literal || input.literalAsk || "").trim().slice(0, 300);
  const latent = String(input.latent || input.latentGoal || "").trim().slice(0, 300);
  const successFeel = String(input.successFeel || input.success || "").trim().slice(0, 300);
  if (!literal || !latent || !successFeel) return null;
  return { literal, latent, successFeel };
}

export function renderLatentBlock(latent) {
  if (!latent) return "";
  return [
    "## Literal vs latent (judge pivots against the latent goal, not the literal wording)",
    "- Literal ask: " + latent.literal,
    "- Latent goal: " + latent.latent,
    "- Success feel: " + latent.successFeel,
  ].join("\n");
}

export const LATENT_JSON_SHAPE = {
  literal: "<the ask, restated plainly in one line>",
  latent: "<the real goal underneath the ask, one line>",
  successFeel: "<what done feels like to the user, one line>",
};

export function buildLatentPrePassBlock() {
  return [
    "## Literal vs latent pre-pass",
    "Also write /workspace/.winkit/autonomous/latent.json — three lines that keep later cycles honest about what actually matters:",
    JSON.stringify(LATENT_JSON_SHAPE, null, 2),
    "The objective is a starting direction: recent observations and TASTE.md outrank stale assumptions, but hard constraints (caps, invariants, user stop) always outrank.",
  ].join("\n");
}

/* ── gradient tracker: shared state machine for both engines ── */

/**
 * Owns scoreboard loading/measurement, history, RFC queue, plateau tracking,
 * golden-rule gating, bet orchestration and graveyard/decisions bookkeeping.
 * Deps (all optional; missing deps degrade gracefully):
 *  - readFile(name) -> string|null, writeFile(name, text), appendFile(name, text)
 *  - runScoreboardCommand(command, {timeoutMs}) -> { ok, output }
 *  - checkpoint(label) -> sha, rollback(sha), diffFiles(fromSha, toSha) -> files[]
 *  - now(), journal(entry)
 * Without a valid scoreboard.json the tracker is inert (active=false).
 */
export class GradientTracker {
  constructor({ config = {}, deps = {}, restored = null } = {}) {
    this.config = normalizeAutonomousConfig(config);
    this.deps = {
      readFile: () => null,
      writeFile: () => {},
      appendFile: () => {},
      runScoreboardCommand: null,
      checkpoint: null,
      rollback: null,
      diffFiles: null,
      now: () => Date.now(),
      journal: () => {},
      ...deps,
    };
    const r = restored && typeof restored === "object" ? restored : {};
    this.scoreboard = null;
    this.loaded = false;
    this.baseline = r.baseline && typeof r.baseline === "object" ? { ...r.baseline } : {};
    this.lastValues = r.lastValues && typeof r.lastValues === "object" ? { ...r.lastValues } : {};
    this.compositePct = Number.isFinite(Number(r.compositePct)) && r.compositePct !== null && r.compositePct !== undefined ? Number(r.compositePct) : null;
    this.cyclesSinceImprovement = Math.max(0, Math.round(Number(r.cyclesSinceImprovement) || 0));
    this.lastArchitectCycle = Math.max(0, Math.round(Number(r.lastArchitectCycle) || 0));
    this.rfcs = Array.isArray(r.rfcs) ? r.rfcs.slice(0, 3) : [];
    this.lastVerdict = r.lastVerdict && typeof r.lastVerdict === "object" ? r.lastVerdict : null;
    this.lastBets = r.lastBets && typeof r.lastBets === "object" ? r.lastBets : null;
    this.verdicts = Array.isArray(r.verdicts) ? r.verdicts.slice(-24) : [];
    this.historyTail = [];
    this.graveyardCount = 0;
    this.latestGraveyard = null;
    this.bestCheckpoint = typeof r.bestCheckpoint === "string" ? r.bestCheckpoint : null;
    this.forceArchitect = r.forceArchitect === true;
    this.lastFocusCycle = Math.max(0, Math.round(Number(r.lastFocusCycle) || 0));
    this.focus = r.focus && typeof r.focus === "object" ? r.focus : null;
    this.auction = r.auction && typeof r.auction === "object" ? r.auction : null;
    this.latent = normalizeLatentPrePass(r.latent);
    this.tasteRules = Array.isArray(r.tasteRules) ? r.tasteRules.slice(0, 12) : [];
    this.tasteEventCount = Math.max(0, Math.round(Number(r.tasteEventCount) || 0));
  }

  get enabled() {
    return this.config.gradientEnabled !== false;
  }

  get active() {
    return this.enabled && !!this.scoreboard;
  }

  get currentRfc() {
    return this.rfcs[0] || null;
  }

  get plateau() {
    return this.active && this.cyclesSinceImprovement >= this.config.plateauCycles;
  }

  /** (Re)reads scoreboard.json + rfcs.json + graveyard stats. Cheap; call each cycle. */
  load() {
    this.loaded = true;
    if (!this.enabled) { this.scoreboard = null; return null; }
    let parsed = null;
    try {
      const raw = this.deps.readFile(GRADIENT_FILES.scoreboard);
      if (raw) parsed = normalizeScoreboard(JSON.parse(raw));
    } catch { parsed = null; }
    this.scoreboard = parsed;
    if (parsed && !this.rfcs.length) {
      try {
        const raw = this.deps.readFile(GRADIENT_FILES.rfcs);
        if (raw) this.rfcs = normalizeRfcs(JSON.parse(raw), parsed.metrics.map((m) => m.name)).rfcs;
      } catch (e) { logCatch("b2:load", e); }
    }
    const graveyard = this.deps.readFile(GRADIENT_FILES.graveyard) || "";
    this.graveyardCount = countGraveyardEntries(graveyard);
    this.latestGraveyard = latestGraveyardEntry(graveyard);
    if (!this.latent) {
      try {
        const raw = this.deps.readFile(GRADIENT_FILES.latent);
        if (raw) this.latent = normalizeLatentPrePass(JSON.parse(raw));
      } catch (e) { logCatch("b2:load", e); }
    }
    return this.scoreboard;
  }

  /* ── taste ledger ── */

  /** Records one implicit-feedback signal, workspace-local only. */
  recordTasteEvent(kind, detail = {}) {
    if (!this.enabled) return;
    try {
      const entry = { at: new Date(this.deps.now()).toISOString(), kind, ...detail };
      this.deps.appendFile(GRADIENT_FILES.tasteEvents, JSON.stringify(entry) + "\n");
      this.tasteEventCount++;
    } catch (e) { logCatch("b2:recordTasteEvent", e); }
  }

  readTasteEvents() {
    try {
      const raw = this.deps.readFile(GRADIENT_FILES.tasteEvents) || "";
      return raw.split("\n").filter(Boolean).slice(-200).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  }

  /** Periodic distillation (runs with the Architect phase). Rules only from events. */
  distillTaste() {
    const events = this.readTasteEvents();
    this.tasteEventCount = events.length;
    this.tasteRules = distillTasteRules(events);
    const md = renderTasteMd(this.tasteRules);
    try { this.deps.writeFile(GRADIENT_FILES.taste, md); } catch (e) { logCatch("b2:distillTaste", e); }
    if (this.tasteRules.length) this.deps.journal({ event: "taste-distilled", rules: this.tasteRules.length, events: events.length });
    return this.tasteRules;
  }

  tasteBlock() {
    const md = compactTaste(this.deps.readFile(GRADIENT_FILES.taste) || "");
    return md ? "## Taste ledger (distilled user feedback — rank below objective/scoreboard, above stale assumptions)\n" + md : "";
  }

  ensureDecisions(objective, rubric = null) {
    if (!this.active) return;
    try {
      if (!this.deps.readFile(GRADIENT_FILES.decisions)) {
        this.deps.writeFile(GRADIENT_FILES.decisions, renderDecisionsSeed({ objective, rubric }));
      }
    } catch (e) { logCatch("b2:ensureDecisions", e); }
  }

  appendGraveyard(entry) {
    try {
      const current = this.deps.readFile(GRADIENT_FILES.graveyard) || "";
      const next = appendGraveyard(current, entry);
      this.deps.writeFile(GRADIENT_FILES.graveyard, next);
      this.graveyardCount = countGraveyardEntries(next);
      this.latestGraveyard = latestGraveyardEntry(next);
    } catch (e) { logCatch("b2:appendGraveyard", e); }
  }

  /**
   * Runs every metric command in the VM and records history. First successful
   * measurement of a metric becomes its baseline. Returns values or null when
   * the scoreboard is inactive / no command runner is wired.
   */
  async measure(cycle, phase = "pre") {
    if (!this.active || typeof this.deps.runScoreboardCommand !== "function") return null;
    const values = {};
    for (const metric of this.scoreboard.metrics) {
      let value = null;
      try {
        const r = await this.deps.runScoreboardCommand(metric.command, { timeoutMs: this.config.scoreboardTimeoutMs });
        value = extractMetricValue(metric, r && r.output);
      } catch { value = null; }
      values[metric.name] = value;
      if (value !== null && !Number.isFinite(Number(this.baseline[metric.name]))) this.baseline[metric.name] = value;
    }
    const delta = scoreboardDelta(this.scoreboard, this.baseline, values);
    this.lastValues = { ...values };
    this.compositePct = delta.compositePct;
    const entry = { cycle, phase, at: new Date(this.deps.now()).toISOString(), values, compositePct: delta.compositePct };
    this.historyTail = [...this.historyTail, entry].slice(-12);
    try { this.deps.appendFile(GRADIENT_FILES.history, JSON.stringify(entry) + "\n"); } catch (e) { logCatch("b2:measure", e); }
    this.deps.journal({ event: "scoreboard", phase, values, compositePct: delta.compositePct });
    return values;
  }

  telemetryBlock(cycle) {
    if (!this.active) return "";
    return renderTelemetryBlock({ scoreboard: this.scoreboard, values: this.lastValues, baseline: this.baseline, history: this.historyTail, cycle });
  }

  /** Compacted institutional memory + assignment for builder prompts. */
  promptContext() {
    if (!this.enabled) return { rfcBlock: "", graveyardMd: "", decisionsMd: "", tasteMd: "" };
    const graveyardMd = compactGraveyard(this.deps.readFile(GRADIENT_FILES.graveyard) || "");
    const decisionsMd = compactDecisions(this.deps.readFile(GRADIENT_FILES.decisions) || "");
    const tasteMd = compactTaste(this.deps.readFile(GRADIENT_FILES.taste) || "");
    return { rfcBlock: renderRfcBlock(this.currentRfc), graveyardMd, decisionsMd, tasteMd };
  }

  architectDue(cycle) {
    if (!this.active) return false;
    if (this.forceArchitect && !this.currentRfc) return true;
    if (this.plateau && !this.currentRfc) return true;
    return cycle - this.lastArchitectCycle >= this.config.architectEveryCycles && !this.currentRfc;
  }

  /**
   * Architect phase via the caller's runner: runArchitect(prompt) -> run result.
   * Validates RFCs daemon-side, graveyards rejections, queues survivors.
   */
  async architectPhase({ objective, cycle, runArchitect }) {
    if (!this.active) return null;
    this.distillTaste();
    const ctx = this.promptContext();
    const prompt = buildArchitectPrompt({
      objective,
      telemetry: this.telemetryBlock(cycle),
      decisionsMd: ctx.decisionsMd,
      graveyardMd: ctx.graveyardMd,
      tasteMd: ctx.tasteMd,
      latent: this.latent,
      metricNames: this.scoreboard.metrics.map((m) => m.name),
      cycle,
    });
    const result = (await runArchitect(prompt)) || {};
    this.lastArchitectCycle = cycle;
    this.forceArchitect = false;
    let raw = null;
    try {
      const fileRaw = this.deps.readFile(GRADIENT_FILES.auction);
      if (fileRaw) raw = JSON.parse(fileRaw);
    } catch (e) { logCatch("b2:result", e); }
    if (!raw) raw = extractJsonObject(result.text);
    const metricNames = this.scoreboard.metrics.map((m) => m.name);
    let rfcs = [];
    let rejected = [];
    if (raw && Array.isArray(raw.candidates)) {
      const auction = normalizeAuction(raw, metricNames);
      rejected = auction.rejected;
      if (auction.errors.length || !auction.winner) {
        // Mandatory ignored list / no valid winner: reject the auction whole,
        // graveyard why, and force a fresh Architect attempt next cycle.
        this.appendGraveyard({
          cycle,
          hypothesis: auction.winner ? auction.winner.hypothesis : "Architect auction",
          why: "auction rejected: " + (auction.errors.join("; ") || "no valid candidate"),
          lesson: "Auctions require scored candidates from all lenses plus a deliberately-ignoring list.",
        });
        this.forceArchitect = true;
        this.deps.journal({ event: "auction-rejected", errors: auction.errors, candidates: auction.candidates.length });
        return { rfcs: [], rejected, auction, result };
      }
      rfcs = auctionToRfcs(auction);
      this.auction = {
        cycle,
        winner: auction.winner,
        candidates: auction.candidates,
        ignored: auction.ignored,
        preMortem: auction.preMortem,
        disqualified: auction.disqualified,
      };
      try { this.deps.writeFile(GRADIENT_FILES.auction, JSON.stringify(this.auction, null, 2) + "\n"); } catch (e) { logCatch("b2:result", e); }
      this.deps.journal({
        event: "auction",
        candidates: auction.candidates.length,
        ignored: auction.ignored.length,
        winner: auction.winner.hypothesis.slice(0, 200),
        winnerPriority: auction.winner.priority,
        disqualified: auction.disqualified,
      });
    } else {
      // Legacy plain-RFC output still works (older prompts / manual rfcs.json).
      try {
        const fileRaw = this.deps.readFile(GRADIENT_FILES.rfcs);
        if (fileRaw && !raw) raw = JSON.parse(fileRaw);
      } catch (e) { logCatch("b2:site6210", e); }
      const normalized = normalizeRfcs(raw, metricNames);
      rfcs = normalized.rfcs;
      rejected = normalized.rejected;
    }
    for (const rej of rejected) {
      this.appendGraveyard({ cycle, hypothesis: rej.hypothesis, why: "Architect candidate rejected: " + rej.reason, lesson: "Propose metric-targeted, non-cosmetic hypotheses only." });
    }
    if (rfcs.length) {
      this.rfcs = rfcs;
      try { this.deps.writeFile(GRADIENT_FILES.rfcs, JSON.stringify({ rfcs }, null, 2) + "\n"); } catch (e) { logCatch("b2:site6220", e); }
    }
    this.deps.journal({ event: "architect", rfcs: rfcs.length, rejected: rejected.length, top: rfcs[0] ? rfcs[0].hypothesis.slice(0, 200) : null });
    return { rfcs, rejected, auction: this.auction, result };
  }

  /* ── focus supervisor ── */

  focusDue(cycle, { noProgress = 0 } = {}) {
    if (!this.active || cycle < 2) return false;
    const since = cycle - this.lastFocusCycle;
    if (since >= this.config.focusEveryCycles) return true;
    return (this.plateau || noProgress >= 2) && since >= 2;
  }

  /**
   * Focus Supervisor phase via the caller's runner. Returns the normalized
   * verdict; the engine acts on PIVOT / STOP_ASK. Invalid output = CONTINUE.
   */
  async focusPhase({ objective, cycle, lastSummary = "", budget = null, currentTarget = "", runFocus }) {
    if (!this.active) return null;
    const ctx = this.promptContext();
    const prompt = buildFocusPrompt({
      objective,
      latent: this.latent,
      lastSummary,
      telemetry: this.telemetryBlock(cycle),
      budget,
      graveyardTail: compactGraveyard(this.deps.readFile(GRADIENT_FILES.graveyard) || "", 1200),
      tasteMd: ctx.tasteMd,
      currentTarget,
      cycle,
    });
    const result = (await runFocus(prompt)) || {};
    this.lastFocusCycle = cycle;
    let raw = null;
    try {
      const fileRaw = this.deps.readFile(GRADIENT_FILES.focus);
      if (fileRaw) raw = JSON.parse(fileRaw);
    } catch (e) { logCatch("b2:result", e); }
    if (!raw) raw = extractJsonObject(result.text);
    const verdict = normalizeFocusVerdict(raw);
    this.focus = {
      lastVerdict: verdict.verdict,
      reason: verdict.reason,
      question: verdict.question,
      pivotTarget: verdict.pivotTarget,
      cycle,
      needsInput: verdict.verdict === "STOP_ASK",
    };
    if (!verdict.valid) this.deps.journal({ event: "focus-invalid", note: verdict.note });
    this.deps.journal({ event: "focus", verdict: verdict.verdict, reason: verdict.reason.slice(0, 300), question: verdict.question });
    if (verdict.verdict === "PIVOT") this.recordTasteEvent("pivot", { cycle, hypothesis: currentTarget, detail: verdict.reason });
    return { ...verdict, result };
  }

  /**
   * Executes a PIVOT: graveyard the current line, drop its RFC, force a fresh
   * Architect auction, and roll back to the best checkpoint when one is known.
   * Returns the pivot note to inject into the next builder prompt.
   */
  async executePivot({ cycle, reason, pivotTarget = null, rollbackTo = null, currentTarget = "" }) {
    const killed = this.currentRfc;
    this.appendGraveyard({
      cycle,
      hypothesis: killed ? killed.hypothesis : currentTarget || "current line of work",
      targetMetric: killed ? killed.targetMetric : null,
      why: "Focus Supervisor PIVOT: " + (reason || "rabbit hole"),
      lesson: "Monitoring killed this line; the next assignment must differ materially" + (pivotTarget ? " — pivot toward: " + pivotTarget : "") + ".",
    });
    if (killed) this.consumeRfc();
    this.rfcs = [];
    try { this.deps.writeFile(GRADIENT_FILES.rfcs, JSON.stringify({ rfcs: [] }, null, 2) + "\n"); } catch (e) { logCatch("b2:executePivot", e); }
    this.forceArchitect = true;
    this.cyclesSinceImprovement = 0;
    const target = rollbackTo || this.bestCheckpoint;
    let rolledBack = false;
    if (target && typeof this.deps.rollback === "function") {
      try { await this.deps.rollback(target); rolledBack = true; } catch (e) { logCatch("b2:executePivot", e); }
    }
    this.deps.journal({ event: "pivot", reason: String(reason || "").slice(0, 300), pivotTarget, rolledBack });
    return "## Focus Supervisor PIVOT\nThe previous line was killed as a rabbit hole: " + (reason || "") +
      (pivotTarget ? "\nPivot toward: " + pivotTarget : "") +
      "\nDo not resume the graveyarded approach. The new assignment below replaces it.";
  }

  /** Removes the current RFC (kept improvement or exhausted bets) and persists the queue. */
  consumeRfc() {
    const done = this.rfcs.shift() || null;
    try { this.deps.writeFile(GRADIENT_FILES.rfcs, JSON.stringify({ rfcs: this.rfcs }, null, 2) + "\n"); } catch (e) { logCatch("b2:consumeRfc", e); }
    return done;
  }

  recordVerdict(cycle, verdict, hypothesis = "") {
    this.lastVerdict = { cycle, keep: verdict.keep === true, compositePct: verdict.compositePct ?? null, reason: String(verdict.reason || "").slice(0, 500), at: new Date(this.deps.now()).toISOString() };
    this.verdicts = [...this.verdicts, { cycle, keep: this.lastVerdict.keep, compositePct: this.lastVerdict.compositePct }].slice(-24);
    if (this.lastVerdict.keep && Number(verdict.compositePct) > 0) this.cyclesSinceImprovement = 0;
    else this.cyclesSinceImprovement++;
    this.deps.journal({ event: "golden-rule", keep: this.lastVerdict.keep, compositePct: this.lastVerdict.compositePct, reason: this.lastVerdict.reason, hypothesis: String(hypothesis || "").slice(0, 200) });
    if (hypothesis) {
      this.recordTasteEvent(this.lastVerdict.keep ? "cycle-kept" : "cycle-rolled-back", {
        cycle, hypothesis: String(hypothesis).slice(0, 300), compositePct: this.lastVerdict.compositePct,
      });
    }
    return this.lastVerdict;
  }

  /**
   * Golden-rule gate for one builder cycle: measure after, run the assertion-loss
   * check over the pre→post diff, decide, and roll back + graveyard on failure.
   * Returns the verdict, or null when the scoreboard is inactive.
   */
  async gateCycle({ cycle, beforeValues, preCheckpoint = null, hypothesis = "", targetMetric = null }) {
    if (!this.active) return null;
    const afterValues = await this.measure(cycle, "post");
    let assertionLoss = null;
    let postSha = null;
    if (preCheckpoint && typeof this.deps.checkpoint === "function" && typeof this.deps.diffFiles === "function") {
      try {
        postSha = await this.deps.checkpoint("gradient post-cycle " + cycle);
        const files = await this.deps.diffFiles(preCheckpoint, postSha);
        assertionLoss = assertionLossInDiff(files);
      } catch (e) { logCatch("b2:gateCycle", e); }
    }
    const verdict = goldenRuleDecision(this.scoreboard, beforeValues || {}, afterValues || {}, { assertionLoss });
    verdict.assertionLoss = assertionLoss;
    if (!verdict.keep && !(preCheckpoint && typeof this.deps.rollback === "function")) {
      verdict.reason += " (no checkpoint available: change NOT rolled back)";
    }
    if (!verdict.keep) {
      if (preCheckpoint && typeof this.deps.rollback === "function") {
        try { await this.deps.rollback(preCheckpoint); } catch (e) { this.deps.journal({ event: "gradient-rollback-error", error: String(e && e.message ? e.message : e) }); }
        // Workspace restored: last measured values no longer describe it.
        this.lastValues = { ...(beforeValues || {}) };
      }
      this.appendGraveyard({
        cycle,
        hypothesis: hypothesis || (this.currentRfc && this.currentRfc.hypothesis) || "builder cycle",
        targetMetric: targetMetric || (this.currentRfc && this.currentRfc.targetMetric) || null,
        measuredDeltaPct: verdict.compositePct,
        why: verdict.reason,
        lesson: "Rolled back by the golden rule; a different mechanism is required, not a smaller version of this one.",
      });
    } else {
      if (postSha) this.bestCheckpoint = postSha;
      if (this.currentRfc) this.consumeRfc();
    }
    this.recordVerdict(cycle, verdict, hypothesis);
    return verdict;
  }

  betsDue() {
    return this.active && this.config.betsEnabled !== false && this.plateau && !!this.currentRfc &&
      typeof this.deps.checkpoint === "function" && typeof this.deps.rollback === "function" &&
      typeof this.deps.runScoreboardCommand === "function";
  }

  /**
   * Evolutionary bets: B sequential builder attempts from the same pre-bet
   * checkpoint, each judged by the identical scoreboard; winner's tree is
   * restored at the end, losers are graveyarded with their deltas. Sequential
   * because the daemon reserves one run per workspace — selection pressure is
   * real, wall-clock parallelism is not claimed.
   * runBuilder(variant, betIndex, betCount) -> run result {tokens, ...}.
   */
  async runBets({ cycle, runBuilder }) {
    if (!this.betsDue()) return null;
    const rfc = this.currentRfc;
    const betCount = Math.min(this.config.betCount, BET_VARIANTS.length);
    const preBet = await this.deps.checkpoint("gradient pre-bet cycle " + cycle);
    const beforeValues = await this.measure(cycle, "pre-bet");
    const bets = [];
    for (let i = 0; i < betCount; i++) {
      const variant = BET_VARIANTS[i];
      if (i > 0) {
        try { await this.deps.rollback(preBet); } catch (e) { logCatch("b1:runBets", e); }
      }
      let result = {};
      let errorText = "";
      try {
        result = (await runBuilder(variant, i, betCount)) || {};
      } catch (e) {
        errorText = String(e && e.message ? e.message : e);
      }
      const tokens = Math.max(0, Number(result.tokens) || 0);
      const overCap = this.config.betTokenCap > 0 && tokens > this.config.betTokenCap;
      const afterValues = await this.measure(cycle, "bet-" + variant.id);
      let assertionLoss = null;
      let betSha = null;
      try {
        betSha = await this.deps.checkpoint("gradient bet " + variant.id + " cycle " + cycle);
        if (typeof this.deps.diffFiles === "function") assertionLoss = assertionLossInDiff(await this.deps.diffFiles(preBet, betSha));
      } catch (e) { logCatch("b1:runBets", e); }
      const verdict = errorText
        ? { keep: false, compositePct: null, reason: "bet run failed: " + errorText.slice(0, 300) }
        : overCap
          ? { keep: false, compositePct: null, reason: "spike cap exceeded: " + tokens + " tokens > cap " + this.config.betTokenCap }
          : goldenRuleDecision(this.scoreboard, beforeValues || {}, afterValues || {}, { assertionLoss });
      bets.push({ id: variant.id, label: variant.label, keep: verdict.keep, compositePct: verdict.compositePct, reason: verdict.reason, sha: betSha, tokens, result });
      this.deps.journal({ event: "bet", variant: variant.id, keep: verdict.keep, compositePct: verdict.compositePct, reason: String(verdict.reason || "").slice(0, 300) });
    }
    const winner = pickBetWinner(bets);
    for (const bet of bets) {
      if (winner && bet.id === winner.id) continue;
      this.appendGraveyard({
        cycle,
        hypothesis: (rfc ? rfc.hypothesis : "bet") + " [" + bet.label + "]",
        targetMetric: rfc ? rfc.targetMetric : null,
        measuredDeltaPct: bet.compositePct,
        why: winner ? "lost the bet round to '" + winner.label + "' (" + fmtPct(winner.compositePct) + "): " + bet.reason : bet.reason,
        lesson: "This design constraint did not move the scoreboard from the same checkpoint.",
      });
    }
    // Restore the winner's tree, or the pre-bet tree when every bet failed.
    try { await this.deps.rollback(winner && winner.sha ? winner.sha : preBet); } catch (e) { logCatch("b1:hypothesis", e); }
    if (winner) {
      if (winner.sha) this.bestCheckpoint = winner.sha;
      this.lastValues = { ...(await this.measure(cycle, "post-bet")) || this.lastValues };
      this.consumeRfc();
    } else {
      this.lastValues = { ...(beforeValues || {}) };
      // The RFC itself is falsified by a full failed round: graveyard + consume
      // so the Architect must propose a genuinely different hypothesis.
      this.appendGraveyard({
        cycle,
        hypothesis: rfc ? rfc.hypothesis : "(unknown RFC)",
        targetMetric: rfc ? rfc.targetMetric : null,
        measuredDeltaPct: null,
        why: "all " + betCount + " evolutionary bets failed the golden rule",
        lesson: "The hypothesis, not just its implementations, is likely wrong.",
      });
      this.consumeRfc();
    }
    const roundVerdict = winner
      ? { keep: true, compositePct: winner.compositePct, reason: "bet winner '" + winner.label + "' kept; " + winner.reason }
      : { keep: false, compositePct: null, reason: "all " + betCount + " bets failed the golden rule; restored pre-bet checkpoint" };
    this.lastBets = {
      cycle,
      rfc: rfc ? rfc.hypothesis.slice(0, 300) : null,
      winner: winner ? winner.id : null,
      bets: bets.map((b) => ({ id: b.id, label: b.label, keep: b.keep, compositePct: b.compositePct, tokens: b.tokens })),
      at: new Date(this.deps.now()).toISOString(),
    };
    this.recordVerdict(cycle, roundVerdict, rfc ? rfc.hypothesis : "");
    return { winner, bets, verdict: roundVerdict, result: winner ? winner.result : null, preBet };
  }

  /** Status payload for UI/events. */
  view() {
    if (!this.enabled) return { enabled: false, hasScoreboard: false };
    const metrics = this.scoreboard
      ? this.scoreboard.metrics.map((m) => ({
          name: m.name,
          direction: m.direction,
          weight: m.weight,
          value: this.lastValues[m.name] ?? null,
          baseline: this.baseline[m.name] ?? null,
          deltaPct: metricImprovementPct(m, this.baseline[m.name], this.lastValues[m.name]),
        }))
      : [];
    return {
      enabled: true,
      hasScoreboard: !!this.scoreboard,
      minImprovementPct: this.scoreboard ? this.scoreboard.minImprovementPct : null,
      metrics,
      compositePct: this.compositePct,
      plateau: this.plateau,
      cyclesSinceImprovement: this.cyclesSinceImprovement,
      currentRfc: this.currentRfc,
      queuedRfcs: this.rfcs.length,
      lastVerdict: this.lastVerdict,
      lastBets: this.lastBets,
      graveyardCount: this.graveyardCount,
      latestGraveyard: this.latestGraveyard,
      focus: this.focus,
      auction: this.auction,
      taste: { rules: this.tasteRules.map((r) => r.rule + " (" + r.evidence + " events)"), eventCount: this.tasteEventCount },
      latent: this.latent,
    };
  }

  /** Persisted subset (rides inside the supervisor snapshot). */
  snapshotState() {
    return {
      baseline: this.baseline,
      lastValues: this.lastValues,
      compositePct: this.compositePct,
      cyclesSinceImprovement: this.cyclesSinceImprovement,
      lastArchitectCycle: this.lastArchitectCycle,
      rfcs: this.rfcs,
      lastVerdict: this.lastVerdict,
      lastBets: this.lastBets,
      verdicts: this.verdicts,
      bestCheckpoint: this.bestCheckpoint,
      forceArchitect: this.forceArchitect,
      lastFocusCycle: this.lastFocusCycle,
      focus: this.focus,
      auction: this.auction,
      latent: this.latent,
      tasteRules: this.tasteRules,
      tasteEventCount: this.tasteEventCount,
    };
  }
}

const AUTONOMOUS_ACTIVE = new Set(["running", "cooldown", "backoff"]);

/**
 * Core 24/7 state machine. Deps:
 *  - runCycle(prompt, cycle) -> { status, text, tokens, costUsd, filesChanged, toolErrors, errorText }
 *  - readState() -> string|null, writeState(md), appendJournal(entry)
 *  - persist(snapshot), ensureVm() -> bool, stopCycle(), onEvent(ev)
 *  - now(), sleep(ms), random()
 */
export class AutonomousSupervisor {
  constructor({ workspaceId, objective, config = {}, deps = {}, restored = null }) {
    this.workspaceId = workspaceId;
    this.objective = String(objective || "").trim();
    this.config = normalizeAutonomousConfig(config);
    this.deps = {
      runCycle: async () => ({ status: "error", errorText: "no runCycle configured" }),
      readState: () => null,
      writeState: () => {},
      appendJournal: () => {},
      // Gradient seams (optional; absent = scoreboard inert, legacy behavior).
      readFile: () => null,
      writeFile: () => {},
      appendFile: () => {},
      runScoreboardCommand: null,
      checkpoint: null,
      rollback: null,
      diffFiles: null,
      persist: () => {},
      ensureVm: async () => true,
      stopCycle: () => {},
      onEvent: () => {},
      now: () => Date.now(),
      sleep: (ms) => sleep(ms),
      random: Math.random,
      ...deps,
    };
    this.status = "idle"; // idle|running|cooldown|backoff|paused|complete|stopped
    this.pauseReason = null; // stuck|daily-cap|error
    this.cycle = restored && Number.isInteger(restored.cycle) ? restored.cycle : 0;
    this.noProgress = restored && Number.isInteger(restored.noProgress) ? restored.noProgress : 0;
    this.backoffAttempt = 0;
    this.usage = restored && restored.usage ? { day: "", tokens: 0, costUsd: 0, ...restored.usage } : { day: "", tokens: 0, costUsd: 0 };
    this.totalTokens = restored ? Number(restored.totalTokens) || 0 : 0;
    this.totalCostUsd = restored ? Number(restored.totalCostUsd) || 0 : 0;
    this.startedAt = restored && restored.startedAt ? restored.startedAt : null;
    this.lastError = "";
    this.lastToolErrorSig = "";
    this.stopRequested = false;
    this.loopPromise = null;
    this.lastSummary = "";
    this.gradient = new GradientTracker({
      config: this.config,
      restored: restored && restored.gradient,
      deps: {
        readFile: this.deps.readFile,
        writeFile: this.deps.writeFile,
        appendFile: this.deps.appendFile,
        runScoreboardCommand: this.deps.runScoreboardCommand,
        checkpoint: this.deps.checkpoint,
        rollback: this.deps.rollback,
        diffFiles: this.deps.diffFiles,
        now: this.deps.now,
        journal: (entry) => this.journal(entry),
      },
    });
  }

  get active() {
    return AUTONOMOUS_ACTIVE.has(this.status);
  }

  snapshot() {
    return {
      workspaceId: this.workspaceId,
      objective: this.objective,
      config: this.config,
      status: this.status,
      pauseReason: this.pauseReason,
      cycle: this.cycle,
      noProgress: this.noProgress,
      usage: this.usage,
      totalTokens: this.totalTokens,
      totalCostUsd: this.totalCostUsd,
      startedAt: this.startedAt,
      lastError: this.lastError,
      updatedAt: new Date(this.deps.now()).toISOString(),
      gradient: this.gradient.snapshotState(),
      gradientView: this.gradient.view(),
    };
  }

  statusView() {
    const s = this.snapshot();
    return { enabled: this.active || this.status === "paused", ...s, gradient: s.gradientView, gradientView: undefined };
  }

  transition(status, extra = {}) {
    this.status = status;
    if ("pauseReason" in extra) this.pauseReason = extra.pauseReason;
    try { this.deps.persist(this.snapshot()); } catch (e) { logCatch("b1:transition", e); }
    try { this.deps.onEvent({ type: "winkit", event: "autonomous", workspaceId: this.workspaceId, status, cycle: this.cycle, pauseReason: this.pauseReason, gradient: this.gradient.view(), ...extra }); } catch (e) { logCatch("b1:transition", e); }
  }

  journal(entry) {
    try { this.deps.appendJournal({ t: new Date(this.deps.now()).toISOString(), cycle: this.cycle, ...entry }); } catch (e) { logCatch("b1:journal", e); }
  }

  dayKey() {
    return new Date(this.deps.now()).toISOString().slice(0, 10);
  }

  rollUsageDay() {
    const day = this.dayKey();
    if (this.usage.day !== day) this.usage = { day, tokens: 0, costUsd: 0 };
  }

  dailyCapHit() {
    this.rollUsageDay();
    if (this.config.dailyTokenCap > 0 && this.usage.tokens >= this.config.dailyTokenCap) return "daily token cap reached (" + this.usage.tokens + "/" + this.config.dailyTokenCap + ")";
    if (this.config.dailySpendCapUsd > 0 && this.usage.costUsd >= this.config.dailySpendCapUsd) return "daily spend cap reached ($" + this.usage.costUsd.toFixed(2) + "/$" + this.config.dailySpendCapUsd + ")";
    return null;
  }

  start() {
    if (this.loopPromise) return this.loopPromise;
    if (!this.objective) throw new HttpError(400, "autonomous objective is required");
    this.stopRequested = false;
    if (!this.startedAt) this.startedAt = new Date(this.deps.now()).toISOString();
    this.loopPromise = this.loop().finally(() => { this.loopPromise = null; });
    return this.loopPromise;
  }

  stop() {
    if (this.active || this.status === "paused") this.gradient.recordTasteEvent("user-stop", { cycle: this.cycle });
    this.stopRequested = true;
    try { this.deps.stopCycle(); } catch (e) { logCatch("b1:stop", e); }
    if (!this.loopPromise) this.transition("stopped", { pauseReason: null });
  }

  budgetLine() {
    this.rollUsageDay();
    const parts = ["today: " + this.usage.tokens + " tokens" + (this.config.dailyTokenCap ? " / cap " + this.config.dailyTokenCap : "") +
      ", $" + this.usage.costUsd.toFixed(2) + (this.config.dailySpendCapUsd ? " / cap $" + this.config.dailySpendCapUsd : ""),
      "total: " + this.totalTokens + " tokens, $" + this.totalCostUsd.toFixed(2) + ", cycle " + this.cycle];
    return parts.join("; ");
  }

  pauseRecovery(detail) {
    this.lastError = String(detail || "recovery required").slice(0, 500);
    this.journal({ event: "paused", reason: "recovery-required", detail: this.lastError });
    this.transition("paused", { pauseReason: "recovery-required" });
  }

  async loop() {
    this.journal({ event: this.cycle > 0 ? "resume" : "start", objective: this.objective.slice(0, 500) });
    while (!this.stopRequested) {
      const cap = this.dailyCapHit();
      if (cap) {
        this.journal({ event: "paused", reason: "daily-cap", detail: cap });
        this.transition("paused", { pauseReason: "daily-cap" });
        return;
      }
      this.transition("running", { pauseReason: null });
      const cycleNo = this.cycle + 1;
      const stateBefore = this.deps.readState();
      // Gradient: telemetry-first measurement, Architect RFCs, evolutionary bets,
      // and the golden-rule gate. Inert without scoreboard.json (legacy behavior
      // plus an instruction to author one).
      const g = this.gradient;
      g.load();
      let gradientBlock = "";
      let beforeValues = null;
      let preCheckpoint = null;
      let betRound = null;
      let architectResult = null;
      if (g.enabled && !g.active) {
        gradientBlock = buildScoreboardAuthoringBlock();
      } else if (g.active) {
        g.ensureDecisions(this.objective);
        beforeValues = await g.measure(cycleNo, "pre");
        let pivotNote = "";
        if (g.focusDue(cycleNo, { noProgress: this.noProgress })) {
          const focus = await g.focusPhase({
            objective: this.objective,
            cycle: cycleNo,
            lastSummary: this.lastSummary,
            budget: this.budgetLine(),
            currentTarget: g.currentRfc ? g.currentRfc.hypothesis : "",
            runFocus: async (p) => {
              try { return (await this.deps.runCycle(p, cycleNo)) || {}; }
              catch (e) { return { status: "error", errorText: String(e && e.message ? e.message : e), errorKind: e && e.kind }; }
            },
          });
          if (focus && focus.result) {
            architectResult = focus.result;
          }
          if (focus && focus.verdict === "STOP_ASK") {
            this.journal({ event: "paused", reason: "needs-input", question: focus.question });
            this.lastError = "Focus Supervisor needs input: " + focus.question;
            const current = this.deps.readState() || "";
            this.deps.writeState(upsertStateSection(current, "Needs input", "- " + focus.question + "\n- Resume 24/7 mode after answering in the objective or state.md."));
            this.transition("paused", { pauseReason: "needs-input" });
            return;
          }
          if (focus && focus.verdict === "PIVOT") {
            pivotNote = await g.executePivot({ cycle: cycleNo, reason: focus.reason, pivotTarget: focus.pivotTarget, currentTarget: g.currentRfc ? g.currentRfc.hypothesis : this.lastSummary });
            beforeValues = await g.measure(cycleNo, "post-pivot");
          }
          if (this.stopRequested) break;
        }
        if (g.architectDue(cycleNo)) {
          const arch = await g.architectPhase({
            objective: this.objective,
            cycle: cycleNo,
            runArchitect: async (p) => {
              try { return (await this.deps.runCycle(p, cycleNo)) || {}; }
              catch (e) { return { status: "error", errorText: String(e && e.message ? e.message : e), errorKind: e && e.kind }; }
            },
          });
          if (arch && arch.result) {
            architectResult = architectResult
              ? { ...arch.result, tokens: (Number(architectResult.tokens) || 0) + (Number(arch.result.tokens) || 0), costUsd: (Number(architectResult.costUsd) || 0) + (Number(arch.result.costUsd) || 0) }
              : arch.result;
          }
        }
        const ctx = g.promptContext();
        gradientBlock = [
          pivotNote,
          g.latent ? renderLatentBlock(g.latent) : "",
          (cycleNo - 1) % this.config.telemetryEveryCycles === 0 ? g.telemetryBlock(cycleNo) : "",
          ctx.rfcBlock,
          ctx.tasteMd ? "## Taste ledger (distilled user feedback — rank below objective/scoreboard, above stale assumptions)\n" + ctx.tasteMd : "",
          ctx.decisionsMd ? "## Decisions (invariants)\n" + ctx.decisionsMd : "",
          ctx.graveyardMd ? "## Graveyard (failed bets — do not repeat)\n" + ctx.graveyardMd : "",
        ].filter(Boolean).join("\n\n");
      }
      const architectTransient = architectResult && (architectResult.status === "error" || architectResult.errorText)
        ? architectResult.errorKind || classifyAutonomousError(architectResult.errorText || architectResult.text)
        : null;
      let result;
      if (architectTransient === "rate-limit" || architectTransient === "server" || architectTransient === "vm") {
        result = architectResult;
      } else if (g.betsDue()) {
        betRound = await g.runBets({
          cycle: cycleNo,
          runBuilder: async (variant, i, count) => {
            const betPrompt = buildAutonomousCyclePrompt({
              objective: this.objective,
              stateMd: stateBefore,
              cycle: cycleNo,
              gradientBlock: gradientBlock + "\n\n" + renderBetBlock(variant, i, count),
            });
            return this.deps.runCycle(betPrompt, cycleNo);
          },
        });
        const betTokens = betRound.bets.reduce((n, b) => n + b.tokens, 0);
        const betCost = betRound.bets.reduce((n, b) => n + (Math.max(0, Number(b.result && b.result.costUsd) || 0)), 0);
        result = {
          ...(betRound.result || { status: "completed", text: "All evolutionary bets failed the golden rule; pre-bet checkpoint restored.", filesChanged: 0 }),
          tokens: betTokens,
          costUsd: betCost,
          filesChanged: betRound.winner ? Math.max(1, Number(betRound.result && betRound.result.filesChanged) || 0) : 0,
        };
      } else {
        if (g.active && typeof this.deps.checkpoint === "function") {
          try { preCheckpoint = await this.deps.checkpoint("gradient pre-cycle " + cycleNo); } catch (e) { logCatch("b1:runBuilder", e); }
        }
        const prompt = buildAutonomousCyclePrompt({ objective: this.objective, stateMd: stateBefore, cycle: cycleNo, gradientBlock });
        try {
          result = (await this.deps.runCycle(prompt, cycleNo)) || {};
        } catch (e) {
          result = { status: "error", errorText: String(e && e.message ? e.message : e), errorKind: e && e.kind };
        }
      }
      if (architectResult && result !== architectResult) {
        result = {
          ...result,
          tokens: (Number(result.tokens) || 0) + (Number(architectResult.tokens) || 0),
          costUsd: (Number(result.costUsd) || 0) + (Number(architectResult.costUsd) || 0),
        };
      }
      this.cycle++;
      const tokens = Math.max(0, Number(result.tokens) || 0);
      const costUsd = Math.max(0, Number(result.costUsd) || 0);
      this.rollUsageDay();
      this.usage.tokens += tokens;
      this.usage.costUsd += costUsd;
      this.totalTokens += tokens;
      this.totalCostUsd += costUsd;

      const errorKind = result.status === "error" || result.errorText ? result.errorKind || classifyAutonomousError(result.errorText || result.text) : null;
      const stateAfter = this.deps.readState();
      const stateAdvanced = !!stateAfter && stateAfter !== stateBefore;
      let complete = autonomousStateComplete(stateAfter) || autonomousStateComplete(result.text);

      if (errorKind === "auth") {
        // Key/credits problem: pause for a human instead of retry-looping cycles.
        this.pauseRecovery("provider auth/billing failure — fix the API key or credits, then resume: " + String(result.errorText || result.text || "").slice(0, 300));
        return;
      }
      if (errorKind === "rate-limit" || errorKind === "server" || errorKind === "vm") {
        // Transient infrastructure/provider failure: back off, recover the VM, resume
        // from the last saved state.md. Never counts toward the stuck breaker.
        this.lastError = String(result.errorText || result.text || errorKind).slice(0, 500);
        const waitMs = autonomousBackoffMs(this.backoffAttempt++, this.config, this.deps.random, parseRetryAfterMs(result.errorText || result.text));
        this.journal({ event: "backoff", kind: errorKind, waitMs, error: this.lastError });
        this.transition("backoff");
        await this.deps.sleep(waitMs);
        if (this.stopRequested) break;
        try { await this.deps.ensureVm(); } catch (e) { logCatch("b1:costUsd", e); }
        continue;
      }
      this.backoffAttempt = 0;

      // Golden-rule gate: a file-changing cycle must move the scoreboard or roll back.
      let verdict = betRound ? betRound.verdict : null;
      if (!betRound && g.active && !errorKind && (Number(result.filesChanged) || 0) > 0) {
        verdict = await g.gateCycle({
          cycle: this.cycle,
          beforeValues,
          preCheckpoint,
          hypothesis: g.currentRfc ? g.currentRfc.hypothesis : "",
          targetMetric: g.currentRfc ? g.currentRfc.targetMetric : null,
        });
      }
      if (verdict && !verdict.keep) complete = false;

      if (!stateAdvanced) {
        // The agent did not persist a handoff: the supervisor writes one so the next
        // cycle (or a post-crash resume) always has structured state to start from.
        const summary = String(result.text || result.errorText || "").trim().slice(0, 1000);
        this.deps.writeState(renderAutonomousState({
          objective: this.objective,
          cycle: this.cycle,
          status: complete ? "COMPLETE" : "IN_PROGRESS",
          verified: result.filesChanged > 0 ? ["cycle " + this.cycle + " changed " + result.filesChanged + " file(s)"] : [],
          nextStep: summary ? "Continue from the last cycle result: " + summary : "",
          blockers: errorKind ? ["last cycle error: " + String(result.errorText || result.text || "").slice(0, 300)] : [],
          note: "agent did not update state.md; supervisor fallback",
        }));
      }
      if (verdict) {
        const current = this.deps.readState() || "";
        this.deps.writeState(upsertStateSection(current, "Scoreboard",
          "- Cycle " + this.cycle + " verdict: " + (verdict.keep ? "KEPT" : "ROLLED BACK") + " — " + verdict.reason));
      }
      this.journal({
        event: "cycle",
        status: result.status || "completed",
        filesChanged: Number(result.filesChanged) || 0,
        stateAdvanced,
        tokens,
        costUsd,
        complete,
        ...(verdict ? { gradient: { keep: verdict.keep, compositePct: verdict.compositePct, reason: verdict.reason } } : {}),
        ...(errorKind ? { errorKind, error: String(result.errorText || "").slice(0, 300) } : {}),
      });

      this.lastSummary = [
        "cycle " + this.cycle + ": filesChanged=" + (Number(result.filesChanged) || 0) + ", stateAdvanced=" + stateAdvanced,
        verdict ? "golden rule: " + (verdict.keep ? "KEPT" : "ROLLED BACK") + " " + fmtPct(verdict.compositePct) : "",
        String(result.text || result.errorText || "").trim().slice(0, 600),
      ].filter(Boolean).join("\n");
      if (this.stopRequested) break;
      if (complete) {
        this.journal({ event: "complete" });
        this.transition("complete", { pauseReason: null });
        return;
      }

      const toolErrorSig = Array.isArray(result.toolErrors) && result.toolErrors.length
        ? sha256([...new Set(result.toolErrors.map((x) => String(x).slice(0, 200)))].sort().join("\n"))
        : "";
      const progressed = (!verdict || verdict.keep) && ((Number(result.filesChanged) || 0) > 0 || stateAdvanced);
      const repeatingErrors = !!toolErrorSig && toolErrorSig === this.lastToolErrorSig && !progressed;
      this.lastToolErrorSig = toolErrorSig;
      if (progressed && !repeatingErrors) {
        this.noProgress = 0;
      } else {
        this.noProgress++;
        if (this.noProgress >= this.config.maxNoProgressCycles) {
          const blocker = "stuck-loop circuit breaker: " + this.noProgress + " consecutive cycles with no workspace diff, no state advancement" + (repeatingErrors ? ", and repeating identical tool errors" : "") + ". Paused to avoid burning tokens; review state.md/journal.jsonl, then restart 24/7 mode.";
          const current = this.deps.readState() || "";
          this.deps.writeState(current.replace(/\n*## Blockers[\s\S]*?(?=\n## |$)/, "") + "\n\n## Blockers\n- " + blocker + "\n\n## Status\nSTATUS: IN_PROGRESS\n");
          this.lastError = blocker;
          this.journal({ event: "paused", reason: "stuck", detail: blocker });
          this.transition("paused", { pauseReason: "stuck" });
          return;
        }
      }

      if (this.config.cooldownMs > 0) {
        this.transition("cooldown");
        await this.deps.sleep(this.config.cooldownMs);
      }
    }
    this.journal({ event: "stopped" });
    this.transition("stopped", { pauseReason: null });
  }
}

/* ───────────────────────── sculpting engine (coarse-to-fine 24/7) ─────────────────────────
 * Upgrades 24/7 from a blind loop into a critic-driven sculpting loop:
 *   Cycle 0  rubric initialization tailored to the objective (/workspace/.winkit/autonomous/rubric.json)
 *   Phase A  Critic (fresh context, read-only): scores the actual artifact against the rubric
 *   Phase B  Sculptor (fresh context): fixes only the Critic's #1 flaw
 *   Phase C  Checkpoint gate: re-verifies, keeps a shadow-git checkpoint or auto-rolls back
 *            and records the dead end so later cycles try a different strategy.
 * Scores are monotonic: bestScore/bestCheckpoint only ever advance. Depth level 5 never
 * self-completes. The core (SculptingEngine) takes injected runPhase/fs/checkpoint seams so
 * it is unit-testable without a VM or provider; mirrors live in src/lib/sculptor.ts.
 */

export const SCULPT_DEPTHS = [
  { level: 1, id: "blockout", label: "Blockout", targetScore: 60 },
  { level: 2, id: "structure", label: "Structure", targetScore: 75 },
  { level: 3, id: "detail", label: "Detail", targetScore: 88 },
  { level: 4, id: "masterwork", label: "Masterwork", targetScore: 95 },
  { level: 5, id: "continuous", label: "Continuous 24/7", targetScore: 100 },
];

export function normalizeSculptDepth(value) {
  const n = Math.round(Number(value));
  return n >= 1 && n <= 5 ? n : 3;
}

export function sculptDepthInfo(level) {
  return SCULPT_DEPTHS[normalizeSculptDepth(level) - 1];
}

export function sculptTargetScore(level) {
  return sculptDepthInfo(level).targetScore;
}

export const sculptIsContinuous = (level) => normalizeSculptDepth(level) === 5;

export const SCULPT_FILES = {
  rubric: "rubric.json",
  critic: "critic.json",
  gate: "gate.json",
  state: "state.md",
  deadEnds: "dead-ends.md",
  progress: "progress.jsonl",
  journal: "journal.jsonl",
};

/* ── rubric ── */

export function classifyDeliverable(objective, deliverable = "") {
  const t = (String(objective || "") + " " + String(deliverable || "")).toLowerCase();
  if (/\b(3d|mesh|render|blender|character|car|scene|material|texture|topology|silhouette)\b/.test(t)) return "visual3d";
  if (/\b(code|app|api|function|bug|test|software|web|typescript|python|server|ui|database)\b/.test(t)) return "software";
  if (/\b(research|paper|study|survey|analysis|report|benchmark)\b/.test(t)) return "research";
  if (/\b(design|logo|poster|brand|layout|figma|landing)\b/.test(t)) return "design";
  if (/\b(write|essay|story|docs|documentation|copy|article)\b/.test(t)) return "writing";
  return "generic";
}

const titleize = (id) => String(id).split("-").map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(" ");

const RUBRIC_TEMPLATES = {
  software: [
    ["correctness", 0.3, "The requested behavior works end to end", "Run the app/tests and exercise the main flow"],
    ["tests", 0.2, "Automated tests cover core paths and edge cases", "Run the project test command"],
    ["ux", 0.15, "The interface is clear, responsive and consistent", "Walk the primary UI flow incl. empty/error states"],
    ["edge-cases", 0.2, "Invalid input, empty states and failures are handled", "Exercise boundaries and error paths"],
    ["performance", 0.15, "No obvious latency or resource regressions", "Time or profile the hot path"],
  ],
  visual3d: [
    ["silhouette", 0.2, "Silhouette reads clearly from every angle", "Render front/side/back and compare to the reference"],
    ["proportions", 0.2, "Proportions and scale match the reference", "Measure part ratios in the viewport"],
    ["topology", 0.2, "Mesh is clean: quads, no non-manifold edges", "Inspect mesh statistics and the wireframe"],
    ["secondary-detail", 0.15, "Secondary forms and details are present", "Zoom renders on the details"],
    ["materials-lighting", 0.15, "Materials and lighting are coherent", "Render with the final material/light rig"],
    ["multi-angle", 0.1, "All angles hold up under review", "Render 4+ angles and inspect each one"],
  ],
  research: [
    ["accuracy", 0.3, "Claims are correct and supported", "Cross-check each claim against a source"],
    ["sources", 0.2, "Sources are credible, current and cited", "Open every citation and verify it"],
    ["structure", 0.2, "The argument is organized and readable", "Read the outline and the full draft"],
    ["completeness", 0.2, "The question is answered from all angles", "Check against the original prompt"],
    ["rigor", 0.1, "Counter-arguments and limits are addressed", "Look for a limitations section"],
  ],
  design: [
    ["hierarchy", 0.25, "Visual hierarchy guides the eye", "Inspect at full size and squint-test"],
    ["consistency", 0.2, "Spacing, type and color are systematic", "Check tokens/components across screens"],
    ["craft", 0.2, "No misalignment, clipping or rough edges", "Zoom to 100% and inspect edges"],
    ["responsiveness", 0.2, "Holds up at every target size", "Render the smallest and largest sizes"],
    ["accessibility", 0.15, "Contrast and focus states are usable", "Check contrast ratios and keyboard focus"],
  ],
  writing: [
    ["clarity", 0.25, "Ideas are clear and unambiguous", "Read once for comprehension"],
    ["structure", 0.2, "The piece has a deliberate flow", "Outline each section"],
    ["accuracy", 0.25, "Facts and code snippets are correct", "Verify every factual claim"],
    ["voice", 0.15, "Tone fits the audience and purpose", "Compare against the intended reader"],
    ["completeness", 0.15, "Nothing promised is missing", "Check against the brief"],
  ],
  generic: [
    ["objective-fit", 0.3, "The deliverable does what was asked", "Re-read the objective and compare"],
    ["completeness", 0.2, "No missing parts or placeholders", "Search for TODO/placeholder markers"],
    ["correctness", 0.2, "Output is correct and internally consistent", "Validate the output with a second method"],
    ["craft", 0.15, "Presentation and details are polished", "Inspect the output up close"],
    ["robustness", 0.15, "Edge cases and errors are handled", "Try invalid and boundary inputs"],
  ],
};

function normalizeWeights(criteria) {
  const raw = criteria.map((c) => Math.max(0, Number(c.weight) || 0));
  const sum = raw.reduce((a, b) => a + b, 0);
  const weights = sum > 0 ? raw.map((w) => w / sum) : criteria.map(() => 1 / criteria.length);
  return criteria.map((c, i) => ({ ...c, weight: Math.round(weights[i] * 1000) / 1000 }));
}

export function defaultRubricLevels(kind = "generic") {
  return {
    1: { pass: "A working end-to-end draft exists for the core request.", verify: "Run the primary flow / inspect the output once." },
    2: { pass: "Major parts are complete and proportions/architecture are clean.", verify: "Exercise every major part; run the project's standard checks." },
    3: { pass: "Edge cases, secondary details and polish are handled.", verify: "Run the full test suite/build and inspect secondary details." },
    4: {
      pass: "Zero rough edges: micro-details verified from multiple angles.",
      verify: kind === "visual3d" ? "Render 4+ angles and compare each against the reference." : "Full suite plus a manual multi-path review; no TODOs or placeholders.",
    },
  };
}

export function fallbackRubric(objective, deliverable = "") {
  const kind = classifyDeliverable(objective, deliverable);
  const criteria = normalizeWeights(
    RUBRIC_TEMPLATES[kind].map(([id, weight, pass, verify]) => ({ id, label: titleize(id), weight, pass, verify })),
  );
  return {
    objective: String(objective || "").slice(0, 2000),
    deliverable: String(deliverable || "").slice(0, 500),
    criteria,
    levels: defaultRubricLevels(kind),
  };
}

/** Validates an agent-written rubric: 4-6 unique weighted criteria, levels 1-4 filled in. */
export function normalizeRubric(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = Array.isArray(input.criteria) ? input.criteria : [];
  const seen = new Set();
  const criteria = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    let id = String(c.id || c.name || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "criterion-" + (criteria.length + 1);
    while (seen.has(id)) id = id + "-x";
    seen.add(id);
    const label = String(c.label || c.name || id).trim().slice(0, 120);
    if (!label) continue;
    criteria.push({
      id,
      label,
      weight: Number(c.weight),
      pass: String(c.pass || c.passCriteria || "").trim().slice(0, 400),
      verify: String(c.verify || c.verification || "").trim().slice(0, 400),
    });
  }
  if (criteria.length < 4 || criteria.length > 6) return null;
  const defaults = defaultRubricLevels(classifyDeliverable(input.objective || "", input.deliverable || ""));
  const levels = input.levels && typeof input.levels === "object" ? input.levels : {};
  const outLevels = {};
  for (const l of [1, 2, 3, 4]) {
    const v = levels[String(l)] || levels[l] || {};
    outLevels[String(l)] = {
      pass: String(v.pass || v.criteria || "").trim().slice(0, 400) || defaults[l].pass,
      verify: String(v.verify || v.verification || "").trim().slice(0, 400) || defaults[l].verify,
    };
  }
  return {
    objective: String(input.objective || "").slice(0, 2000),
    deliverable: String(input.deliverable || "").slice(0, 500),
    criteria: normalizeWeights(criteria),
    levels: outLevels,
  };
}

/* ── critic / gate results ── */

const clampScore = (n) => Math.min(100, Math.max(0, Number(n) || 0));

export function normalizeCriticResult(input) {
  if (!input || typeof input !== "object") return null;
  const rawScore = Number(input.score);
  if (!Number.isFinite(rawScore)) return null;
  const criteriaScores = {};
  if (input.criteriaScores && typeof input.criteriaScores === "object") {
    for (const [k, v] of Object.entries(input.criteriaScores)) {
      const n = Number(v);
      if (Number.isFinite(n)) criteriaScores[String(k)] = Math.round(clampScore(n));
    }
  }
  const flaws = Array.isArray(input.topFlaws) ? input.topFlaws : input.topFlaws ? [input.topFlaws] : [];
  return {
    score: Math.round(clampScore(rawScore)),
    criteriaScores,
    currentLevel: normalizeSculptDepth(input.currentLevel),
    topFlaws: flaws.map((f) => String(f).trim()).filter(Boolean).slice(0, 3),
    readyForTargetLevel: input.readyForTargetLevel === true,
  };
}

export function normalizeGateResult(input) {
  if (!input || typeof input !== "object") return null;
  const score = Number(input.score);
  if (!Number.isFinite(score)) return null;
  return {
    score: Math.round(clampScore(score)),
    verified: input.verified === true,
    regressed: input.regressed === true,
    milestone: input.milestone === true,
    reason: String(input.reason || "").trim().slice(0, 500),
  };
}

/** Blocks completion until the target score is reached AND the critic marks the level ready. */
export function sculptCompletionBlocked(critic, targetDepth = 3) {
  const depth = normalizeSculptDepth(targetDepth);
  if (depth === 5) return { blocked: true, reason: "level 5 is continuous: never self-complete" };
  if (!critic || !Number.isFinite(Number(critic.score))) return { blocked: true, reason: "no valid critic score" };
  const target = sculptTargetScore(depth);
  if (critic.score < target) return { blocked: true, reason: "score " + critic.score + " < target " + target };
  if (critic.readyForTargetLevel !== true) return { blocked: true, reason: "critic says not ready for the target level" };
  return { blocked: false, reason: "" };
}

/** Keep-or-rollback rule for one checkpoint gate. Best score is monotonic. */
export function sculptGateDecision({ beforeScore = 0, gate = null, bestScore = 0 } = {}) {
  const best = Math.max(0, Number(bestScore) || 0);
  const before = Math.max(0, Number(beforeScore) || 0);
  if (!gate) return { keep: false, promoted: false, newBest: best, reason: "gate produced no valid result" };
  if (!gate.verified) return { keep: false, promoted: false, newBest: best, reason: gate.reason || "verification failed" };
  if (gate.regressed) return { keep: false, promoted: false, newBest: best, reason: gate.reason || "quality regressed" };
  if (gate.score < best) return { keep: false, promoted: false, newBest: best, reason: "score " + gate.score + " is below the best verified checkpoint (" + best + ")" + (before > gate.score ? "; critic had scored " + before : "") };
  const newBest = Math.max(best, gate.score);
  return { keep: true, promoted: newBest > best || gate.milestone === true, newBest, reason: "" };
}

export function extractJsonObject(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  for (const candidate of [fenced && fenced[1], text]) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    try {
      const v = JSON.parse(trimmed);
      if (v && typeof v === "object") return v;
    } catch (e) { logCatch("b2:extractJsonObject", e); }
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const v = JSON.parse(candidate.slice(start, end + 1));
        if (v && typeof v === "object") return v;
      } catch (e) { logCatch("b2:extractJsonObject", e); }
    }
  }
  return null;
}

/* ── prompts ── */

const RUBRIC_JSON_SHAPE = {
  objective: "<the user objective>",
  deliverable: "<what is being produced>",
  criteria: [{ id: "kebab-id", label: "Short name", weight: 0.25, pass: "What must be true", verify: "How to check it" }],
  levels: {
    1: { pass: "Blockout pass criteria", verify: "Blockout verification" },
    2: { pass: "Structure pass criteria", verify: "Structure verification" },
    3: { pass: "Detail pass criteria", verify: "Detail verification" },
    4: { pass: "Masterwork pass criteria", verify: "Masterwork verification" },
  },
};

export function buildRubricInitPrompt({ objective, targetDepth = 3 }) {
  const depth = sculptDepthInfo(targetDepth);
  return [
    "You are initializing a long-running autonomous sculpting session. This is cycle 0: you are NOT improving the artifact yet.",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Your job",
    "- Inspect the workspace briefly (files, project type, existing output). Do not modify the artifact.",
    "- Design a 4-6 criterion weighted rubric specific to THIS deliverable.",
    "- Define explicit pass criteria and a concrete verification method for each depth level 1-4.",
    "- Depth scale: 1 Blockout (target 60), 2 Structure (75), 3 Detail (88), 4 Masterwork (95). This session targets level " + depth.level + " (" + depth.label + ").",
    "",
    "## Write exactly this JSON to /workspace/.winkit/autonomous/rubric.json",
    JSON.stringify(RUBRIC_JSON_SHAPE, null, 2),
    "",
    "Rules: weights are positive and sum to 1; criterion ids are unique kebab-case; verification must be runnable here (commands, file inspection, or rendered screenshots).",
    "",
    buildScoreboardAuthoringBlock(),
    "",
    "Write the rubric JSON and the scoreboard JSON, then print a one-line summary.",
  ].join("\n");
}

export function buildSculptCriticPrompt({ objective, rubric, targetDepth = 3, cycle = 1, stateMd = "", deadEndsMd = "", gradientBlock = "" }) {
  const depth = sculptDepthInfo(targetDepth);
  const target = sculptTargetScore(targetDepth);
  return [
    "You are the Critic in a coarse-to-fine sculpting loop (cycle " + cycle + "). Fresh context. READ-ONLY: do not create, edit or delete workspace files.",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Rubric",
    JSON.stringify(rubric || {}, null, 2),
    "",
    "## Target",
    "Depth " + depth.level + " · " + depth.label + " · target score " + target + (depth.level === 5 ? " (continuous: never declare completion)" : ""),
    stateMd && stateMd.trim() ? "\n## Handoff state\n" + stateMd.trim() : "",
    deadEndsMd && deadEndsMd.trim() ? "\n## Dead ends (do not repeat these approaches)\n" + deadEndsMd.trim() : "",
    gradientBlock && gradientBlock.trim() ? "\n" + gradientBlock.trim() : "",
    "",
    "## How to evaluate",
    "- Inspect the ACTUAL artifact in /workspace (files, build output, tests). Do not trust state.md claims.",
    "- Run the rubric verification methods. For visual deliverables, inspect the rendered screenshots attached to this run (vision) from multiple angles.",
    "- Score 0-100: weighted criteria scores, harsh but fair. currentLevel is the highest depth level whose pass criteria are fully met AND verified.",
    "- topFlaws: exactly the 3 most concrete, highest-impact flaws, each actionable in one focused cycle.",
    "- readyForTargetLevel is true only when every target-level pass criterion is met and verified.",
    "",
    "## Write exactly this JSON to /workspace/.winkit/autonomous/critic.json",
    JSON.stringify({ score: 0, criteriaScores: { "criterion-id": 0 }, currentLevel: 1, topFlaws: ["...", "...", "..."], readyForTargetLevel: false }, null, 2),
    "Then print the same JSON.",
  ].filter(Boolean).join("\n");
}

export function buildSculptorPrompt({ objective, rubric, flaw, stateMd = "", deadEndsMd = "", cycle = 1, gradientBlock = "" }) {
  return [
    "You are the Sculptor in a coarse-to-fine sculpting loop (cycle " + cycle + "). Fresh context. One focused goal.",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Rubric (do not change it)",
    JSON.stringify(rubric || {}, null, 2),
    "",
    "## Fix this #1 flaw",
    String(flaw || "").trim() || "The Critic did not name a flaw: find the weakest rubric criterion yourself.",
    stateMd && stateMd.trim() ? "\n## Handoff state\n" + stateMd.trim() : "",
    deadEndsMd && deadEndsMd.trim() ? "\n## Dead ends (never repeat these approaches)\n" + deadEndsMd.trim() : "",
    gradientBlock && gradientBlock.trim() ? "\n" + gradientBlock.trim() : "",
    "",
    "## Rules",
    "- Work 15-30 turns: implement the fix, then verify it with the rubric's verification method.",
    "- Do not start unrelated improvements. Do not rewrite the rubric.",
    "- If you hit a dead end, stop and explain why in state.md instead of forcing it.",
    "- Update /workspace/.winkit/autonomous/state.md with: Objective, Completed milestones, Verified files/results, Next concrete step, Blockers, and `STATUS: IN_PROGRESS`.",
  ].filter(Boolean).join("\n");
}

export function buildSculptGatePrompt({ objective, rubric, targetDepth = 3, beforeScore = 0, cycle = 1, scoreboardDeltaText = "" }) {
  return [
    "You are the Checkpoint Gate in a coarse-to-fine sculpting loop (cycle " + cycle + "). Fresh context. Verify the Sculptor's work; do not improve it.",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Rubric",
    JSON.stringify(rubric || {}, null, 2),
    "",
    "## Previous critic score: " + beforeScore + " · target depth " + normalizeSculptDepth(targetDepth) + " (target " + sculptTargetScore(targetDepth) + ")",
    "",
    "## Your job",
    "- Re-run the rubric verification methods against the current /workspace artifact.",
    "- Compare with the previous score: did quality improve, stay valid while advancing a milestone, or regress?",
    "- verified=true only if the artifact builds/runs AND the target checks pass.",
    "- regressed=true if verification broke or quality dropped.",
    "- milestone=true only when a real milestone was completed even if the score did not move.",
    scoreboardDeltaText ? "- Measured scoreboard delta this cycle: " + scoreboardDeltaText + ". Cite it in your reason; the golden-rule gate decides keep/rollback from these numbers, and weakened or deleted test assertions block a keep unless the improvement is large." : "- If a scoreboard exists, cite its measured delta in your reason; weakened or deleted test assertions block a keep unless the improvement is large.",
    "",
    "## Write exactly this JSON to /workspace/.winkit/autonomous/gate.json",
    JSON.stringify({ score: 0, verified: true, regressed: false, milestone: false, reason: "..." }, null, 2),
    "Then print the same JSON.",
  ].join("\n");
}

/* ── bookkeeping helpers ── */

export function renderSculptState({ objective, level = 1, targetDepth = 3, score = null, bestScore = 0, flaw = null, cycle = 0, note = "", blockers = [], nextStep = "", scoreboardLine = "" }) {
  const depth = sculptDepthInfo(level);
  const list = (items, empty) => (items.length ? items.map((i) => "- " + i).join("\n") : "- " + empty);
  const lines = [
    "# Autonomous State",
    "",
    "## Objective",
    String(objective || "").trim(),
    "",
    "## Sculpting progress",
    "- Level " + normalizeSculptDepth(level) + "/" + normalizeSculptDepth(targetDepth) + " · " + depth.label + " · score " + (score === null ? "–" : score) + " / " + sculptTargetScore(targetDepth),
    "- Best verified score: " + (Number(bestScore) || 0),
    flaw ? "- Current #1 flaw: " + flaw : "- Current #1 flaw: (critic has not named one yet)",
  ];
  if (note) lines.push("- " + note);
  if (scoreboardLine) lines.push("- Scoreboard: " + scoreboardLine);
  lines.push(
    "",
    "## Completed milestones",
    "- (see checkpoint history)",
    "",
    "## Verified files/results",
    "- (see progress.jsonl)",
    "",
    "## Next concrete step",
    nextStep || (flaw ? "Fix the #1 flaw: " + flaw : "Run the Critic and address its top flaw."),
    "",
    "## Blockers",
    list(blockers, "(none)"),
    "",
    "## Status",
    "STATUS: IN_PROGRESS",
    "",
    "<!-- sculpting engine after cycle " + cycle + " -->",
    "",
  );
  return lines.join("\n");
}

export function appendDeadEnd(md, { cycle, approach, reason, score }) {
  const head = md && md.trim() ? md.trimEnd() + "\n\n" : "# Dead Ends\n\nNever repeat these approaches; the checkpoint gate reverted them.\n\n";
  const one = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 400);
  return head + "## Cycle " + cycle + (Number.isFinite(Number(score)) ? " · score " + score : "") + "\n- Approach: " + one(approach || "(unspecified)") + "\n- Why it failed: " + one(reason || "verification failed") + "\n";
}

export function progressLine(entry) {
  return JSON.stringify({
    cycle: entry.cycle,
    score: entry.score ?? null,
    level: entry.level ?? null,
    flawFixed: entry.flawFixed ?? null,
    kept: entry.kept === true,
    reason: entry.reason || "",
    checkpoint: entry.checkpoint || null,
    at: entry.at || new Date().toISOString(),
  }) + "\n";
}

export function summarizeSculptProgress(entries = []) {
  let kept = 0;
  let reverted = 0;
  let best = 0;
  for (const e of entries) {
    if (e.kept) kept++;
    else reverted++;
    best = Math.max(best, Number(e.score) || 0);
  }
  return { kept, reverted, best };
}

/* ── vision selection (rendered screenshots for the critic) ── */

export const VISION_EXT = /\.(png|jpe?g|webp|gif)$/i;

/** Picks a small, bounded set of rendered images to attach to the Critic run. */
export function pickVisionFiles(files = [], { max = 4, maxFileBytes = 3 * 1024 * 1024, maxTotalBytes = 8 * 1024 * 1024 } = {}) {
  const out = [];
  let total = 0;
  for (const f of files) {
    if (out.length >= max) break;
    const name = String(f && (f.path || f.name) || "");
    const size = Number(f && f.size) || 0;
    if (!VISION_EXT.test(name) || size <= 0 || size > maxFileBytes) continue;
    if (total + size > maxTotalBytes) continue;
    total += size;
    out.push(f);
  }
  return out;
}

/* ── engine ── */

const SCULPT_ACTIVE = new Set(["running", "cooldown", "backoff"]);

/**
 * Coarse-to-fine sculpting state machine. Same external surface as
 * AutonomousSupervisor (start/stop/active/statusView/snapshot), so the daemon's
 * supervisor map, status route and boot resume treat both uniformly.
 *
 * Deps:
 *  - runPhase(phase, prompt, {cycle, attachments}) -> run result
 *  - readFile(name), writeFile(name, text), appendFile(name, text)
 *  - checkpoint(label) -> sha, rollback(sha)
 *  - ensureVm(), stopCycle(), persist(snapshot), onEvent(ev), now(), sleep(ms), random()
 */
export class SculptingEngine {
  constructor({ workspaceId, objective, targetDepth = 3, config = {}, deps = {}, restored = null }) {
    this.workspaceId = workspaceId;
    this.objective = String(objective || "").trim();
    this.targetDepth = normalizeSculptDepth(targetDepth);
    this.config = normalizeAutonomousConfig(config);
    this.deps = {
      runPhase: async () => ({ status: "error", errorText: "no runPhase configured" }),
      readFile: () => null,
      writeFile: () => {},
      appendFile: () => {},
      checkpoint: async () => "",
      rollback: async () => null,
      runScoreboardCommand: null,
      diffFiles: null,
      ensureVm: async () => true,
      collectVisuals: async () => [],
      stopCycle: () => {},
      persist: () => {},
      onEvent: () => {},
      now: () => Date.now(),
      sleep: (ms) => sleep(ms),
      random: Math.random,
      ...deps,
    };
    const r = restored && typeof restored === "object" ? restored : null;
    const sc = r && r.sculpt && typeof r.sculpt === "object" ? r.sculpt : r || {};
    this.status = "idle";
    this.pauseReason = null;
    this.phase = null;
    this.cycle = Number.isInteger(sc.cycles) ? sc.cycles : Number.isInteger(r && r.cycle) ? r.cycle : 0;
    this.score = sc.score === null || sc.score === undefined ? null : Number.isFinite(Number(sc.score)) ? Number(sc.score) : null;
    this.level = sc.level === null || sc.level === undefined ? 1 : normalizeSculptDepth(sc.level);
    this.bestScore = Math.max(0, Number(sc.bestScore) || 0);
    this.bestCheckpoint = typeof sc.bestCheckpoint === "string" ? sc.bestCheckpoint : null;
    this.kept = Math.max(0, Number(sc.kept) || 0);
    this.reverted = Math.max(0, Number(sc.reverted) || 0);
    this.lastFlaw = sc.flaw ? String(sc.flaw) : null;
    this.rubric = sc.rubric && typeof sc.rubric === "object" ? sc.rubric : null;
    this.deadEnds = Array.isArray(sc.deadEnds) ? sc.deadEnds.map(String).slice(-10) : [];
    this.noProgress = r && Number.isInteger(r.noProgress) ? r.noProgress : 0;
    this.backoffAttempt = 0;
    this.usage = r && r.usage ? { day: "", tokens: 0, costUsd: 0, ...r.usage } : { day: "", tokens: 0, costUsd: 0 };
    this.totalTokens = r ? Number(r.totalTokens) || 0 : 0;
    this.totalCostUsd = r ? Number(r.totalCostUsd) || 0 : 0;
    this.startedAt = r && r.startedAt ? r.startedAt : null;
    this.lastError = "";
    this.stopRequested = false;
    this.loopPromise = null;
    this.gradientBefore = null;
    this.gradient = new GradientTracker({
      config: this.config,
      restored: r && r.gradient,
      deps: {
        readFile: this.deps.readFile,
        writeFile: this.deps.writeFile,
        appendFile: this.deps.appendFile,
        runScoreboardCommand: this.deps.runScoreboardCommand,
        checkpoint: this.deps.checkpoint,
        rollback: this.deps.rollback,
        diffFiles: this.deps.diffFiles,
        now: this.deps.now,
        journal: (entry) => this.journal(entry),
      },
    });
  }

  get active() {
    return SCULPT_ACTIVE.has(this.status);
  }

  get targetScore() {
    return sculptTargetScore(this.targetDepth);
  }

  sculptView() {
    return {
      targetDepth: this.targetDepth,
      level: this.level,
      score: this.score,
      targetScore: this.targetScore,
      bestScore: this.bestScore,
      bestCheckpoint: this.bestCheckpoint,
      kept: this.kept,
      reverted: this.reverted,
      flaw: this.lastFlaw,
      phase: this.phase,
      rubric: this.rubric,
      deadEnds: this.deadEnds.slice(-8),
      cycles: this.cycle,
    };
  }

  snapshot() {
    return {
      workspaceId: this.workspaceId,
      mode: "sculpt",
      objective: this.objective,
      config: this.config,
      status: this.status,
      pauseReason: this.pauseReason,
      cycle: this.cycle,
      noProgress: this.noProgress,
      usage: this.usage,
      totalTokens: this.totalTokens,
      totalCostUsd: this.totalCostUsd,
      startedAt: this.startedAt,
      lastError: this.lastError,
      updatedAt: new Date(this.deps.now()).toISOString(),
      sculpt: this.sculptView(),
      gradient: this.gradient.snapshotState(),
      gradientView: this.gradient.view(),
    };
  }

  statusView() {
    const s = this.snapshot();
    return { enabled: this.active || this.status === "paused", ...s, gradient: s.gradientView, gradientView: undefined };
  }

  transition(status, extra = {}) {
    this.status = status;
    if ("pauseReason" in extra) this.pauseReason = extra.pauseReason;
    this.persist();
    try {
      this.deps.onEvent({ type: "winkit", event: "autonomous", workspaceId: this.workspaceId, status, cycle: this.cycle, pauseReason: this.pauseReason, sculpt: this.sculptView(), gradient: this.gradient.view(), ...extra });
    } catch (e) { logCatch("b1:transition", e); }
  }

  persist() {
    try {
      this.deps.persist(this.snapshot());
    } catch (e) { logCatch("b1:persist", e); }
  }

  journal(entry) {
    try {
      this.deps.appendFile(SCULPT_FILES.journal, JSON.stringify({ t: new Date(this.deps.now()).toISOString(), cycle: this.cycle, ...entry }) + "\n");
    } catch (e) { logCatch("b1:journal", e); }
  }

  dayKey() {
    return new Date(this.deps.now()).toISOString().slice(0, 10);
  }

  rollUsageDay() {
    const day = this.dayKey();
    if (this.usage.day !== day) this.usage = { day, tokens: 0, costUsd: 0 };
  }

  recordUsage(result) {
    const tokens = Math.max(0, Number(result && result.tokens) || 0);
    const costUsd = Math.max(0, Number(result && result.costUsd) || 0);
    this.rollUsageDay();
    this.usage.tokens += tokens;
    this.usage.costUsd += costUsd;
    this.totalTokens += tokens;
    this.totalCostUsd += costUsd;
  }

  dailyCapHit() {
    this.rollUsageDay();
    if (this.config.dailyTokenCap > 0 && this.usage.tokens >= this.config.dailyTokenCap) return "daily token cap reached (" + this.usage.tokens + "/" + this.config.dailyTokenCap + ")";
    if (this.config.dailySpendCapUsd > 0 && this.usage.costUsd >= this.config.dailySpendCapUsd) return "daily spend cap reached ($" + this.usage.costUsd.toFixed(2) + "/$" + this.config.dailySpendCapUsd + ")";
    return null;
  }

  start() {
    if (this.loopPromise) return this.loopPromise;
    if (!this.objective) throw new HttpError(400, "autonomous objective is required");
    this.stopRequested = false;
    if (!this.startedAt) this.startedAt = new Date(this.deps.now()).toISOString();
    this.loopPromise = this.loop().finally(() => {
      this.loopPromise = null;
    });
    return this.loopPromise;
  }

  stop() {
    if (this.active || this.status === "paused") this.gradient.recordTasteEvent("user-stop", { cycle: this.cycle });
    this.stopRequested = true;
    try {
      this.deps.stopCycle();
    } catch (e) { logCatch("b1:stop", e); }
    if (!this.loopPromise) this.transition("stopped", { pauseReason: null });
  }

  budgetLine() {
    this.rollUsageDay();
    return "today: " + this.usage.tokens + " tokens" + (this.config.dailyTokenCap ? " / cap " + this.config.dailyTokenCap : "") +
      ", $" + this.usage.costUsd.toFixed(2) + (this.config.dailySpendCapUsd ? " / cap $" + this.config.dailySpendCapUsd : "") +
      "; total: " + this.totalTokens + " tokens, $" + this.totalCostUsd.toFixed(2) + ", cycle " + this.cycle +
      ", kept " + this.kept + ", reverted " + this.reverted;
  }

  readJson(name) {
    const raw = this.deps.readFile(name);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return extractJsonObject(String(raw));
    }
  }

  writeJson(name, value) {
    this.deps.writeFile(name, JSON.stringify(value, null, 2) + "\n");
  }

  phaseJson(name, result) {
    const fromFile = this.readJson(name);
    if (fromFile) return fromFile;
    return extractJsonObject(result && result.text);
  }

  async runPhase(phase, prompt, opts = {}) {
    try {
      return (await this.deps.runPhase(phase, prompt, { cycle: this.cycle, ...opts })) || {};
    } catch (e) {
      return { status: "error", errorText: String(e && e.message ? e.message : e), errorKind: e && e.kind };
    }
  }

  async initRubric() {
    this.phase = "init";
    this.transition("running", { pauseReason: null });
    const prompt = buildRubricInitPrompt({ objective: this.objective, targetDepth: this.targetDepth });
    const result = await this.runPhase("init", prompt);
    this.recordUsage(result);
    const raw = this.phaseJson(SCULPT_FILES.rubric, result);
    const normalized = normalizeRubric(raw);
    this.rubric = normalized || fallbackRubric(this.objective);
    this.writeJson(SCULPT_FILES.rubric, this.rubric);
    this.journal({ event: "rubric", criteria: this.rubric.criteria.length, fallback: !normalized });
    if (!normalized && result.status === "error") {
      return { ok: false, errorKind: result.errorKind || classifyAutonomousError(result.errorText || result.text), errorText: result.errorText || "rubric initialization failed" };
    }
    // Seed the handoff so the first Critic has a state to read.
    if (!this.deps.readFile(SCULPT_FILES.state)) this.writeSculptState({ note: "rubric initialized" });
    return { ok: true, value: this.rubric };
  }

  /** Telemetry + RFC + institutional memory block for phase prompts. */
  gradientBlock(cycleNo, { assignment = true } = {}) {
    const g = this.gradient;
    if (!g.enabled) return "";
    if (!g.active) return buildScoreboardAuthoringBlock();
    const ctx = g.promptContext();
    return [
      this.pivotNote || "",
      g.latent ? renderLatentBlock(g.latent) : "",
      (cycleNo - 1) % this.config.telemetryEveryCycles === 0 ? g.telemetryBlock(cycleNo) : "",
      assignment ? ctx.rfcBlock : "",
      ctx.tasteMd ? "## Taste ledger (distilled user feedback — rank below objective/scoreboard, above stale assumptions)\n" + ctx.tasteMd : "",
      ctx.decisionsMd ? "## Decisions (invariants)\n" + ctx.decisionsMd : "",
      ctx.graveyardMd ? "## Graveyard (failed bets — do not repeat)\n" + ctx.graveyardMd : "",
    ].filter(Boolean).join("\n\n");
  }

  async criticPhase() {
    this.phase = "critic";
    const prompt = buildSculptCriticPrompt({
      objective: this.objective,
      rubric: this.rubric,
      targetDepth: this.targetDepth,
      cycle: this.cycle + 1,
      stateMd: this.deps.readFile(SCULPT_FILES.state),
      deadEndsMd: this.deps.readFile(SCULPT_FILES.deadEnds),
      gradientBlock: this.gradientBlock(this.cycle + 1, { assignment: false }),
    });
    const attachments = await this.deps.collectVisuals().catch(() => []);
    const result = await this.runPhase("critic", prompt, { attachments });
    this.recordUsage(result);
    const raw = this.phaseJson(SCULPT_FILES.critic, result);
    const value = normalizeCriticResult(raw);
    if (!value) {
      return {
        ok: false,
        errorKind: result.status === "error" ? result.errorKind || classifyAutonomousError(result.errorText || result.text) : "error",
        errorText: result.errorText || "critic returned no valid JSON",
      };
    }
    this.score = value.score;
    this.level = value.currentLevel;
    this.lastFlaw = value.topFlaws[0] || null;
    this.persist();
    return { ok: true, value };
  }

  async sculptorPhase(flaw, betBlock = "") {
    this.phase = "sculptor";
    const stateBefore = this.deps.readFile(SCULPT_FILES.state);
    const prompt = buildSculptorPrompt({
      objective: this.objective,
      rubric: this.rubric,
      flaw,
      stateMd: stateBefore,
      deadEndsMd: this.deps.readFile(SCULPT_FILES.deadEnds),
      cycle: this.cycle + 1,
      gradientBlock: [this.gradientBlock(this.cycle + 1), betBlock].filter(Boolean).join("\n\n"),
    });
    const result = await this.runPhase("sculptor", prompt);
    this.recordUsage(result);
    if (result.status === "error") {
      const kind = result.errorKind || classifyAutonomousError(result.errorText || result.text);
      if (kind !== "error") return { ok: false, errorKind: kind, errorText: result.errorText || "sculptor run failed" };
    }
    const stateAfter = this.deps.readFile(SCULPT_FILES.state);
    return {
      ok: true,
      value: {
        summary: String(result.text || "").slice(0, 500),
        stateAdvanced: !!stateAfter && stateAfter !== stateBefore,
        filesChanged: Number(result.filesChanged) || 0,
        tokens: Number(result.tokens) || 0,
        costUsd: Number(result.costUsd) || 0,
        text: String(result.text || ""),
      },
    };
  }

  async gatePhase(beforeScore) {
    this.phase = "gate";
    const g = this.gradient;
    const deltaText = g.active && this.gradientBefore
      ? scoreboardDelta(g.scoreboard, this.gradientBefore, g.lastValues).perMetric
          .map((m) => m.name + " " + (m.before ?? "–") + "→" + (m.after ?? "–") + " (" + fmtPct(m.improvementPct) + ")").join(", ")
      : "";
    const prompt = buildSculptGatePrompt({ objective: this.objective, rubric: this.rubric, targetDepth: this.targetDepth, beforeScore, cycle: this.cycle + 1, scoreboardDeltaText: deltaText });
    const result = await this.runPhase("gate", prompt);
    this.recordUsage(result);
    const raw = this.phaseJson(SCULPT_FILES.gate, result);
    const value = normalizeGateResult(raw);
    if (!value) {
      return {
        ok: false,
        errorKind: result.status === "error" ? result.errorKind || classifyAutonomousError(result.errorText || result.text) : "error",
        errorText: result.errorText || "gate returned no valid JSON",
      };
    }
    return { ok: true, value };
  }

  writeSculptState({ note = "", blocker = null, nextStep = "" } = {}) {
    const md = renderSculptState({
      objective: this.objective,
      level: this.level,
      targetDepth: this.targetDepth,
      score: this.score,
      bestScore: this.bestScore,
      flaw: this.lastFlaw,
      cycle: this.cycle,
      note,
      blockers: blocker ? [blocker] : [],
      nextStep,
      scoreboardLine: this.gradient.lastVerdict && this.gradient.lastVerdict.cycle === this.cycle
        ? (this.gradient.lastVerdict.keep ? "KEPT" : "ROLLED BACK") + " — " + this.gradient.lastVerdict.reason
        : "",
    });
    this.deps.writeFile(SCULPT_FILES.state, md);
  }

  appendDeadEnd(entry) {
    const current = this.deps.readFile(SCULPT_FILES.deadEnds) || "";
    const next = appendDeadEnd(current, entry);
    this.deps.writeFile(SCULPT_FILES.deadEnds, next);
    this.deadEnds = [...this.deadEnds, "cycle " + entry.cycle + ": " + String(entry.reason || "").slice(0, 200)].slice(-10);
    // Unify into the graveyard: one institutional memory, not two.
    if (!entry.skipGraveyard) {
      this.gradient.appendGraveyard({
        cycle: entry.cycle,
        hypothesis: entry.approach || "(sculptor cycle)",
        why: entry.reason || "checkpoint gate reverted the cycle",
        lesson: "The critic/gate judged this approach a regression; try a different mechanism.",
      });
    }
  }

  async checkpointDecision({ beforeScore, gate, sculpt, preCheckpoint = null, betVerdict = null }) {
    let decision = sculptGateDecision({ beforeScore, gate, bestScore: this.bestScore });
    const g = this.gradient;
    let gradientVerdict = betVerdict;
    let gradientRolledBack = false;
    // Golden rule: critic-kept is necessary, not sufficient. A file-changing
    // cycle must also move the scoreboard, or it rolls back to pre-cycle.
    if (decision.keep && g.active && !betVerdict && (Number(sculpt.filesChanged) || 0) > 0) {
      gradientVerdict = await g.gateCycle({
        cycle: this.cycle + 1,
        beforeValues: this.gradientBefore,
        preCheckpoint,
        hypothesis: g.currentRfc ? g.currentRfc.hypothesis : sculpt.summary,
        targetMetric: g.currentRfc ? g.currentRfc.targetMetric : null,
      });
      if (gradientVerdict && !gradientVerdict.keep) {
        gradientRolledBack = !!preCheckpoint;
        decision = { keep: false, promoted: false, newBest: this.bestScore, reason: gradientVerdict.reason };
      }
    } else if (g.active && !betVerdict) {
      // No golden-rule measurement this cycle (critic revert, or no files
      // changed): still feed plateau tracking honestly.
      g.recordVerdict(this.cycle + 1, {
        keep: decision.keep,
        compositePct: null,
        reason: decision.keep ? "critic gate kept (no scoreboard measurement: no files changed)" : decision.reason,
      }, sculpt.summary);
    }
    const savedBookkeeping = {
      rubric: this.rubric,
      progress: this.deps.readFile(SCULPT_FILES.progress) || "",
      deadEnds: this.deps.readFile(SCULPT_FILES.deadEnds) || "",
    };
    this.cycle++;
    if (decision.keep) {
      if (!sculpt.stateAdvanced) this.writeSculptState({ note: "kept cycle " + this.cycle + " at score " + gate.score });
      else if (gradientVerdict) {
        const current = this.deps.readFile(SCULPT_FILES.state) || "";
        this.deps.writeFile(SCULPT_FILES.state, upsertStateSection(current, "Scoreboard",
          "- Cycle " + this.cycle + " verdict: " + (gradientVerdict.keep ? "KEPT" : "ROLLED BACK") + " — " + gradientVerdict.reason));
      }
      let sha = this.bestCheckpoint;
      if (decision.promoted) {
        try {
          sha = await this.deps.checkpoint("sculpt cycle " + this.cycle + " score " + gate.score);
        } catch (e) {
          this.journal({ event: "checkpoint-error", error: String(e && e.message ? e.message : e) });
        }
      }
      this.bestScore = decision.newBest;
      if (sha) this.bestCheckpoint = sha;
      this.kept++;
      this.noProgress = 0;
      this.deps.appendFile(SCULPT_FILES.progress, progressLine({ cycle: this.cycle, score: gate.score, level: this.level, flawFixed: this.lastFlaw, kept: true, checkpoint: sha, at: new Date(this.deps.now()).toISOString() }));
      this.journal({ event: "kept", score: gate.score, best: this.bestScore, promoted: decision.promoted, ...(gradientVerdict ? { gradient: { keep: gradientVerdict.keep, compositePct: gradientVerdict.compositePct, reason: gradientVerdict.reason } } : {}) });
    } else {
      if (this.bestCheckpoint && !gradientRolledBack) {
        try {
          await this.deps.rollback(this.bestCheckpoint);
        } catch (e) {
          this.journal({ event: "rollback-error", error: String(e && e.message ? e.message : e) });
        }
      }
      // A rollback restores /workspace, including bookkeeping: put it back before appending.
      if (savedBookkeeping.rubric) this.writeJson(SCULPT_FILES.rubric, savedBookkeeping.rubric);
      this.deps.writeFile(SCULPT_FILES.progress, savedBookkeeping.progress + progressLine({ cycle: this.cycle, score: gate ? gate.score : null, level: this.level, flawFixed: null, kept: false, reason: decision.reason, at: new Date(this.deps.now()).toISOString() }));
      this.deps.writeFile(SCULPT_FILES.deadEnds, savedBookkeeping.deadEnds);
      this.appendDeadEnd({ cycle: this.cycle, approach: sculpt.summary, reason: decision.reason, score: gate ? gate.score : null, skipGraveyard: !!(gradientVerdict && !gradientVerdict.keep) });
      this.reverted++;
      this.noProgress++;
      this.score = this.bestScore || this.score;
      this.writeSculptState({ note: "reverted cycle " + this.cycle, blocker: decision.reason, nextStep: "Try a different strategy: " + decision.reason });
      this.journal({ event: "reverted", score: gate ? gate.score : null, reason: decision.reason, best: this.bestScore, ...(gradientVerdict ? { gradient: { keep: gradientVerdict.keep, compositePct: gradientVerdict.compositePct, reason: gradientVerdict.reason } } : {}) });
      if (this.noProgress >= this.config.maxNoProgressCycles) {
        this.pauseStuck("no verified improvement after " + this.noProgress + " cycles: " + decision.reason);
        return;
      }
    }
    this.persist();
  }

  pauseRecovery(detail) {
    this.lastError = String(detail || "recovery required").slice(0, 500);
    this.journal({ event: "paused", reason: "recovery-required", detail: this.lastError });
    this.transition("paused", { pauseReason: "recovery-required" });
  }

  pauseStuck(detail) {
    this.lastError = String(detail || "stuck").slice(0, 500);
    const current = this.deps.readFile(SCULPT_FILES.state) || "";
    this.deps.writeFile(SCULPT_FILES.state, current.replace(/\n*## Blockers[\s\S]*?(?=\n## |$)/, "") + "\n\n## Blockers\n- sculpting paused: " + this.lastError + "\n\n## Status\nSTATUS: IN_PROGRESS\n");
    this.journal({ event: "paused", reason: "stuck", detail: this.lastError });
    this.transition("paused", { pauseReason: "stuck" });
  }

  async recoverOrPause(label, failure) {
    const kind = (failure && failure.errorKind) || classifyAutonomousError((failure && failure.errorText) || "");
    this.lastError = String((failure && failure.errorText) || kind).slice(0, 500);
    if (kind === "auth") {
      this.pauseRecovery("provider auth/billing failure — fix the API key or credits, then resume: " + this.lastError.slice(0, 300));
      return false;
    }
    if (kind === "rate-limit" || kind === "server" || kind === "vm") {
      const waitMs = autonomousBackoffMs(this.backoffAttempt++, this.config, this.deps.random, parseRetryAfterMs(failure && failure.errorText));
      this.journal({ event: "backoff", phase: label, kind, waitMs, error: this.lastError });
      this.transition("backoff");
      await this.deps.sleep(waitMs);
      if (this.stopRequested) return false;
      try {
        await this.deps.ensureVm();
      } catch (e) { logCatch("b2:kind", e); }
      return true;
    }
    this.backoffAttempt = 0;
    this.noProgress++;
    this.journal({ event: "phase-error", phase: label, kind, error: this.lastError });
    if (this.noProgress >= this.config.maxNoProgressCycles) {
      this.pauseStuck(label + " failed: " + this.lastError);
      return false;
    }
    return true;
  }

  async loop() {
    this.journal({ event: this.cycle > 0 ? "resume" : "start", objective: this.objective.slice(0, 500), targetDepth: this.targetDepth });
    while (!this.stopRequested) {
      const cap = this.dailyCapHit();
      if (cap) {
        this.journal({ event: "paused", reason: "daily-cap", detail: cap });
        this.transition("paused", { pauseReason: "daily-cap" });
        return;
      }
      if (!this.rubric) {
        // Resume an existing rubric (daemon restart, or a saved snapshot without it) before re-initializing.
        this.rubric = normalizeRubric(this.readJson(SCULPT_FILES.rubric));
      }
      if (!this.rubric) {
        const init = await this.initRubric();
        if (!init.ok && !(await this.recoverOrPause("init", init))) return;
        if (!this.rubric) continue;
      }
      this.transition("running", { pauseReason: null });

      // Gradient: load scoreboard, seed decisions, telemetry-first measurement.
      const g = this.gradient;
      g.load();
      if (g.active) {
        g.ensureDecisions(this.objective, this.rubric);
        this.gradientBefore = await g.measure(this.cycle + 1, "pre");
      }

      // Phase A: Critic (fresh context, read-only).
      const critic = await this.criticPhase();
      if (!critic.ok) {
        if (!(await this.recoverOrPause("critic", critic))) return;
        continue;
      }
      const block = sculptCompletionBlocked(critic.value, this.targetDepth);
      this.journal({ event: "critic", score: critic.value.score, level: critic.value.currentLevel, blocked: block.blocked, reason: block.reason });
      if (!block.blocked) {
        this.journal({ event: "complete" });
        this.transition("complete", { pauseReason: null });
        return;
      }

      // Focus Supervisor (monitoring separated from control): CONTINUE / PIVOT / STOP & ASK.
      this.pivotNote = "";
      if (g.focusDue(this.cycle + 1, { noProgress: this.noProgress })) {
        this.phase = "focus";
        const focus = await g.focusPhase({
          objective: this.objective,
          cycle: this.cycle + 1,
          lastSummary: "critic score " + critic.value.score + "/" + this.targetScore + ", level " + critic.value.currentLevel + "\n#1 flaw: " + (critic.value.topFlaws[0] || "(none)") + "\nkept " + this.kept + ", reverted " + this.reverted,
          budget: this.budgetLine(),
          currentTarget: g.currentRfc ? g.currentRfc.hypothesis : critic.value.topFlaws[0] || "",
          runFocus: async (prompt) => {
            const r = await this.runPhase("focus", prompt);
            this.recordUsage(r);
            return r;
          },
        });
        if (focus && focus.verdict === "STOP_ASK") {
          this.journal({ event: "paused", reason: "needs-input", question: focus.question });
          this.lastError = "Focus Supervisor needs input: " + focus.question;
          this.writeSculptState({ note: "needs input", blocker: focus.question, nextStep: "Answer the Focus Supervisor question, then resume 24/7 mode." });
          this.transition("paused", { pauseReason: "needs-input" });
          return;
        }
        if (focus && focus.verdict === "PIVOT") {
          this.pivotNote = await g.executePivot({
            cycle: this.cycle + 1,
            reason: focus.reason,
            pivotTarget: focus.pivotTarget,
            rollbackTo: this.bestCheckpoint,
            currentTarget: g.currentRfc ? g.currentRfc.hypothesis : critic.value.topFlaws[0] || "",
          });
          this.gradientBefore = await g.measure(this.cycle + 1, "post-pivot");
        }
        if (this.stopRequested) break;
      }

      // Architect (fresh context, read-only): periodic / plateau RFC generation.
      if (g.architectDue(this.cycle + 1)) {
        this.phase = "architect";
        await g.architectPhase({
          objective: this.objective,
          cycle: this.cycle + 1,
          runArchitect: async (prompt) => {
            const r = await this.runPhase("architect", prompt);
            this.recordUsage(r);
            return r;
          },
        });
        if (this.stopRequested) break;
      }

      // Phase B: Sculptor (fresh context, one focused goal) — or evolutionary
      // bets on plateau: sequential attempts from one checkpoint, winner kept.
      let sculpt;
      let betVerdict = null;
      let preCheckpoint = null;
      if (g.betsDue()) {
        const round = await g.runBets({
          cycle: this.cycle + 1,
          runBuilder: async (variant, i, count) => {
            const attempt = await this.sculptorPhase(critic.value.topFlaws[0], renderBetBlock(variant, i, count));
            if (!attempt.ok) throw Object.assign(new Error(attempt.errorText || "bet failed"), { kind: attempt.errorKind });
            return attempt.value;
          },
        });
        if (!round.winner) {
          // Every bet falsified: cycle counts as reverted, RFC already graveyarded.
          this.cycle++;
          this.reverted++;
          this.noProgress++;
          this.deps.appendFile(SCULPT_FILES.progress, progressLine({ cycle: this.cycle, score: critic.value.score, level: this.level, flawFixed: null, kept: false, reason: round.verdict.reason, at: new Date(this.deps.now()).toISOString() }));
          this.appendDeadEnd({ cycle: this.cycle, approach: "evolutionary bet round", reason: round.verdict.reason, score: critic.value.score, skipGraveyard: true });
          this.writeSculptState({ note: "bet round reverted cycle " + this.cycle, blocker: round.verdict.reason, nextStep: "Architect must propose a genuinely different hypothesis." });
          this.journal({ event: "bet-round-reverted", reason: round.verdict.reason });
          if (this.noProgress >= this.config.maxNoProgressCycles) {
            this.pauseStuck("no verified improvement after " + this.noProgress + " cycles: " + round.verdict.reason);
            return;
          }
          this.persist();
          if (this.stopRequested) break;
          if (this.config.cooldownMs > 0) {
            this.transition("cooldown");
            await this.deps.sleep(this.config.cooldownMs);
          }
          continue;
        }
        sculpt = { ok: true, value: round.result };
        betVerdict = round.verdict;
      } else {
        if (g.active) {
          try { preCheckpoint = await this.deps.checkpoint("gradient pre-cycle " + (this.cycle + 1)); } catch (e) { logCatch("b2:runBuilder", e); }
        }
        sculpt = await this.sculptorPhase(critic.value.topFlaws[0]);
        if (!sculpt.ok) {
          if (!(await this.recoverOrPause("sculptor", sculpt))) return;
          continue;
        }
      }

      // Phase C: Checkpoint gate (verify / keep / rollback).
      const gate = await this.gatePhase(critic.value.score);
      if (!gate.ok) {
        if (!(await this.recoverOrPause("gate", gate))) return;
        continue;
      }
      await this.checkpointDecision({ beforeScore: critic.value.score, gate: gate.value, sculpt: sculpt.value, preCheckpoint, betVerdict });
      if (this.stopRequested) break;
      if (this.status === "paused") return;
      if (this.config.cooldownMs > 0) {
        this.transition("cooldown");
        await this.deps.sleep(this.config.cooldownMs);
      }
    }
    this.journal({ event: "stopped" });
    this.transition("stopped", { pauseReason: null });
  }
}

/* ── autonomous supervisor: daemon wiring (persistence, VM, run cycles) ── */

const AUTONOMOUS_FILE = path.join(HOME, "autonomous.json");
const autonomousSupervisors = new Map(); // workspaceId -> AutonomousSupervisor

function autonomousDir(w) {
  return path.join(w.work, ".winkit", "autonomous");
}

function readAutonomousStore() {
  const j = readJsonFile(AUTONOMOUS_FILE);
  return j && typeof j === "object" && j.workspaces && typeof j.workspaces === "object" ? j : { workspaces: {} };
}

function persistAutonomousSnapshot(snapshot, runBody) {
  try {
    ensurePrivateDir(HOME);
    const store = readAutonomousStore();
    const prev = store.workspaces[snapshot.workspaceId] || {};
    store.workspaces[snapshot.workspaceId] = { ...prev, ...snapshot, ...(runBody !== undefined ? { runBody } : {}) };
    atomicWrite(AUTONOMOUS_FILE, JSON.stringify(store, null, 2));
  } catch (e) { logCatch("b2:persistAutonomousSnapshot", e); }
}

/** Raw provider keys never persist: cycles resolve credentials from the host vault/profile. */
export function sanitizeAutonomousRunBody(body = {}) {
  const b = body && typeof body === "object" ? JSON.parse(JSON.stringify(body)) : {};
  delete b.prompt;
  delete b.sessionId;
  delete b.attachments;
  delete b.browserUseKey;
  if (b.provider && typeof b.provider === "object") delete b.provider.apiKey;
  if (b.env && typeof b.env === "object") {
    for (const k of Object.keys(b.env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(k)) delete b.env[k];
  }
  return b;
}

async function ensureAutonomousVm(w, runBody) {
  await ensureAwake(w);
  const st = await inspectContainer(w.name);
  if (st.exists && st.running && !st.paused) return true;
  if (st.exists && st.paused) {
    const r = await run("docker", ["unpause", w.name]);
    if (r.ok) { w.vm = "running"; return true; }
  }
  // Container died / OOMed / never started: recover through the normal VM start path.
  await vmLock.run(w.id, () => vmStart(w, () => {}, (runBody && runBody.vm) || {}));
  const after = await inspectContainer(w.name);
  return !!(after.exists && after.running);
}

/** One bounded cycle = one detached run with fresh context (no session resume). */
async function runAutonomousCycle(w, runBody, prompt, attachments = []) {
  if (w.run) {
    const e = new Error("an agent run is already active in this workspace");
    e.kind = "server";
    throw e;
  }
  const collected = { text: "", tokens: 0, costUsd: 0, filesChanged: 0, toolErrors: [], errorText: "" };
  let captured = null;
  const stubRes = {
    headersSent: false,
    writableEnded: false,
    writeHead(status) { this.status = status; this.headersSent = true; },
    write() { return true; },
    end(data) {
      this.writableEnded = true;
      if (data) { try { captured = JSON.parse(String(data)); } catch (e) { logCatch("b1:end", e); } }
    },
    on() {},
  };
  const body = { ...runBody, prompt, sessionId: null, attachments };
  const runPromise = startRun(w, null, stubRes, body, { detached: true });
  // startRun reserves w.run synchronously; attach to its journal to collect the result.
  const runId = w.run && w.run.runId;
  const journal = runId ? journals.get(runId) : null;
  if (journal) {
    journal.listeners.add((frame) => {
      if (!frame || typeof frame !== "object") return;
      if (frame.type === "result") {
        collected.text = String(frame.result || "");
        collected.costUsd = Number(frame.total_cost_usd) || 0;
        const u = frame.usage || {};
        collected.tokens = (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
        if (frame.is_error) collected.errorText = collected.text || String(frame.subtype || "run error");
      } else if (frame.type === "winkit" && frame.event === "checkpoint") {
        collected.filesChanged = Number(frame.filesChanged) || 0;
      } else if (frame.type === "winkit" && (frame.event === "error" || frame.event === "stderr")) {
        collected.errorText = String(frame.text || collected.errorText);
      } else if (frame.type === "user") {
        for (const b of (frame.message && frame.message.content) || []) {
          if (b && b.type === "tool_result" && b.is_error) {
            collected.toolErrors.push(typeof b.content === "string" ? b.content : JSON.stringify(b.content || ""));
          }
        }
      }
    });
  }
  await runPromise;
  const status = journal ? journal.meta.status : captured && captured.error ? "error" : "completed";
  if (status === "error" && !collected.errorText) collected.errorText = (captured && captured.error) || "run failed";
  return { status, ...collected };
}

/** Runs one scoreboard metric command inside the VM. Commands are operator/agent-authored
 * config at the same trust level as verify commands; bounded by timeout + output cap. */
async function execScoreboardCommandInVm(w, command, timeoutMs) {
  const st = await inspectContainer(w.name);
  if (!(st.exists && st.running)) return { ok: false, output: "VM is not running" };
  const r = await run("docker", ["exec", "-u", "winkit", "-w", "/workspace", w.name, "sh", "-c", String(command)], { timeout: timeoutMs });
  const output = [r.out, r.err].filter(Boolean).join("\n").slice(0, 64 * 1024);
  return { ok: r.ok, output };
}

/** Gradient seams shared by both autonomous engines (files under .winkit/autonomous). */
function gradientDepsFor(w) {
  const dir = autonomousDir(w);
  const file = (name) => path.join(dir, name);
  return {
    readFile: (name) => {
      try { return fs.readFileSync(file(name), "utf8"); } catch { return null; }
    },
    writeFile: (name, text) => {
      fs.mkdirSync(dir, { recursive: true });
      atomicWrite(file(name), String(text));
    },
    appendFile: (name, text) => {
      fs.mkdirSync(dir, { recursive: true });
      if (name.endsWith(".jsonl")) appendJsonlCapped(file(name), String(text));
      else fs.appendFileSync(file(name), String(text), { mode: 0o600 });
    },
    runScoreboardCommand: async (command, { timeoutMs = 120_000 } = {}) => {
      await ensureAwake(w).catch((e) => { logCatch("b1:runScoreboardCommand", e); });
      return execScoreboardCommandInVm(w, command, timeoutMs);
    },
    checkpoint: async (label) => (await w.checkpoints.snapshot(label)).sha,
    rollback: async (sha) => w.checkpoints.rollback(sha, { backup: true }),
    diffFiles: async (fromSha, toSha) => (await w.checkpoints.diff(fromSha, toSha, { context: 0 })).files || [],
  };
}

function autonomousDepsFor(w, runBody) {
  const dir = autonomousDir(w);
  const stateFile = path.join(dir, "state.md");
  const journalFile = path.join(dir, "journal.jsonl");
  return {
    runCycle: async (prompt) => {
      const up = await ensureAutonomousVm(w, runBody).catch((e) => {
        const err = new Error("vm recovery failed: " + String(e && e.message ? e.message : e));
        err.kind = "vm";
        throw err;
      });
      if (!up) {
        const err = new Error("vm is not running");
        err.kind = "vm";
        throw err;
      }
      return runAutonomousCycle(w, runBody, prompt);
    },
    readState: () => {
      try { return fs.readFileSync(stateFile, "utf8"); } catch { return null; }
    },
    writeState: (md) => {
      fs.mkdirSync(dir, { recursive: true });
      atomicWrite(stateFile, redactAutonomousSecrets(md));
    },
    appendJournal: (entry) => {
      fs.mkdirSync(dir, { recursive: true });
      appendJsonlCapped(journalFile, JSON.stringify(entry) + "\n");
    },
    persist: (snapshot) => persistAutonomousSnapshot(snapshot),
    ensureVm: () => ensureAutonomousVm(w, runBody),
    stopCycle: () => stopRun(w),
    onEvent: (ev) => emitWorkspace(w, ev),
    ...gradientDepsFor(w),
  };
}

/**
 * Rendered screenshots in the workspace for the Critic's vision pass. Bounded (4 images,
 * 3 MiB each, 8 MiB total) and skips dependency/build/vcs directories.
 */
export function collectVisualAttachments(w) {
  const skip = new Set(["node_modules", ".git", ".next", "dist", "build", ".winkit", "vendor", "__pycache__", ".venv", "venv"]);
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || found.length >= 12) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (found.length >= 12) break;
      if (ent.name.startsWith(".")) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skip.has(ent.name)) walk(p, depth + 1);
      } else if (VISION_EXT.test(ent.name)) {
        try {
          const st = fs.statSync(p);
          if (st.size > 0) found.push({ path: p, size: st.size });
        } catch (e) { logCatch("b2:walk", e); }
      }
    }
  };
  walk(w.work, 0);
  return pickVisionFiles(found).map((f) => ({ name: path.relative(w.work, f.path), data: fs.readFileSync(f.path).toString("base64") }));
}

/** Host-side seams for the SculptingEngine: phases run as fresh detached runs. */
function sculptDepsFor(w, runBody) {
  return {
    runPhase: async (phase, prompt, opts = {}) => {
      const up = await ensureAutonomousVm(w, runBody).catch((e) => {
        const err = new Error("vm recovery failed: " + String(e && e.message ? e.message : e));
        err.kind = "vm";
        throw err;
      });
      if (!up) {
        const err = new Error("vm is not running");
        err.kind = "vm";
        throw err;
      }
      return runAutonomousCycle(w, runBody, prompt, Array.isArray(opts.attachments) ? opts.attachments : []);
    },
    collectVisuals: async () => collectVisualAttachments(w),
    ...gradientDepsFor(w),
    ensureVm: () => ensureAutonomousVm(w, runBody),
    stopCycle: () => stopRun(w),
    persist: (snapshot) => persistAutonomousSnapshot(snapshot),
    onEvent: (ev) => emitWorkspace(w, ev),
  };
}

export function autonomousStatus(w) {
  const sup = autonomousSupervisors.get(w.id);
  if (sup) return sup.statusView();
  const saved = readAutonomousStore().workspaces[w.id];
  if (!saved) return { enabled: false, workspaceId: w.id, status: "idle", cycle: 0 };
  return { enabled: saved.status === "paused", ...saved, runBody: undefined, gradient: saved.gradientView || saved.gradient, gradientView: undefined };
}

export function autonomousActiveFor(workspaceId) {
  const sup = autonomousSupervisors.get(workspaceId);
  return !!(sup && sup.active);
}

async function startAutonomous(w, body = {}) {
  const existing = autonomousSupervisors.get(w.id);
  if (existing && existing.active) return existing.statusView();
  const saved = readAutonomousStore().workspaces[w.id] || {};
  const objective = String(body.objective || saved.objective || "").trim();
  if (!objective) throw new HttpError(400, "objective is required to start 24/7 autonomous mode");
  const runBody = sanitizeAutonomousRunBody(body.runBody || saved.runBody || {});
  const targetRaw = body.targetDepth !== undefined ? body.targetDepth : saved.sculpt && saved.sculpt.targetDepth;
  const sculpting = body.mode === "sculpt" || targetRaw !== undefined;
  const restored = saved.objective === objective ? saved : null;
  if (saved.objective && saved.objective !== objective) {
    // Taste signal + stale latent pre-pass reset on objective change.
    try {
      const deps = gradientDepsFor(w);
      deps.appendFile(GRADIENT_FILES.tasteEvents, JSON.stringify({ at: new Date().toISOString(), kind: "objective-change" }) + "\n");
      deps.writeFile(GRADIENT_FILES.latent, "");
    } catch (e) { logCatch("b2:startAutonomous", e); }
  }
  const sup = sculpting
    ? new SculptingEngine({
        workspaceId: w.id,
        objective,
        targetDepth: normalizeSculptDepth(targetRaw),
        config: body.config || saved.config || {},
        deps: sculptDepsFor(w, runBody),
        restored,
      })
    : new AutonomousSupervisor({
        workspaceId: w.id,
        objective,
        config: body.config || saved.config || {},
        deps: autonomousDepsFor(w, runBody),
        restored,
      });
  autonomousSupervisors.set(w.id, sup);
  persistAutonomousSnapshot(sup.snapshot(), runBody);
  touch(w);
  sup.start().catch((e) => { logCatch("b2:startAutonomous", e); });
  return sup.statusView();
}

function stopAutonomous(w) {
  const sup = autonomousSupervisors.get(w.id);
  if (sup) {
    sup.stop();
    return sup.statusView();
  }
  const saved = readAutonomousStore().workspaces[w.id];
  if (saved) persistAutonomousSnapshot({ ...saved, status: "stopped", pauseReason: null });
  return autonomousStatus(w);
}

/** On daemon boot, resume supervisors that were active when the daemon last died. */
export function autonomousBoot() {
  const store = readAutonomousStore();
  for (const saved of Object.values(store.workspaces)) {
    if (!saved || !AUTONOMOUS_ACTIVE.has(saved.status) || !saved.objective) continue;
    try {
      const w = ws(saved.workspaceId);
      const runBody = sanitizeAutonomousRunBody(saved.runBody || {});
      const sculpting = saved.mode === "sculpt" || !!(saved.sculpt && saved.sculpt.targetDepth);
      const sup = sculpting
        ? new SculptingEngine({
            workspaceId: w.id,
            objective: saved.objective,
            targetDepth: normalizeSculptDepth(saved.sculpt && saved.sculpt.targetDepth),
            config: saved.config || {},
            deps: sculptDepsFor(w, runBody),
            restored: saved,
          })
        : new AutonomousSupervisor({
            workspaceId: w.id,
            objective: saved.objective,
            config: saved.config || {},
            deps: autonomousDepsFor(w, runBody),
            restored: saved,
          });
      autonomousSupervisors.set(w.id, sup);
      sup.start().catch((e) => { logCatch("b2:autonomousBoot", e); });
    } catch (e) { logCatch("b2:autonomousBoot", e); }
  }
}

/* ───────────────────────── auto-verify edits (self-healing verify loop) ─────────────────────────
 * Optional per-workspace post-run hook: when enabled and a completed run
 * changed code files, run the repo's detected fast check (typecheck > lint >
 * test) inside the VM, surface a pass/fail badge in daemon state, and on
 * failure spend at most 2 bounded auto-repair turns carrying the exact error
 * trace. Detection mirrors src/lib/verifyGate.ts (the daemon cannot import
 * TS); the loop takes injected exec/repair seams so it is unit-testable
 * without a VM. Verify never blocks run completion: it starts after the run
 * slot is released, every step is timeout-bounded, and a check that cannot
 * run at all surfaces as "unavailable", never as a run failure.
 */

const VERIFY_FILE = path.join(HOME, "verify.json");
export const VERIFY_MAX_REPAIRS = 2;

export function normalizeVerifyConfig(input = {}) {
  const c = input && typeof input === "object" ? input : {};
  const repairs = Number(c.maxRepairs);
  const timeout = Number(c.timeoutMs);
  return {
    enabled: c.enabled === true,
    maxRepairs: Number.isFinite(repairs) ? Math.min(VERIFY_MAX_REPAIRS, Math.max(0, Math.floor(repairs))) : VERIFY_MAX_REPAIRS,
    timeoutMs: Number.isFinite(timeout) ? Math.min(600000, Math.max(10000, Math.floor(timeout))) : 120000,
  };
}

const VERIFY_CODE_EXT = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "swift",
  "c", "h", "cc", "cpp", "hpp", "cs", "rb", "php", "vue", "svelte", "css", "scss", "html", "sql", "sh",
]);
export function isCodeFilePath(file) {
  const p = String(file || "").replace(/\\/g, "/");
  if (!p || p.includes("/.winkit/") || p.startsWith(".winkit/")) return false;
  const base = p.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && VERIFY_CODE_EXT.has(base.slice(dot + 1).toLowerCase());
}

/**
 * Fast-check detection mirroring verifyGate.detectVerifyCommands, minus
 * `build` (too slow for a post-run hook): typecheck → lint → test, only
 * well-known non-mutating scripts/targets, never arbitrary scripts.
 */
export function detectVerifyCheckCommands(input = {}) {
  const out = [];
  let pkg = null;
  if (typeof input.packageJson === "string") {
    try { const p = JSON.parse(input.packageJson); if (p && typeof p === "object") pkg = p; } catch (e) { logCatch("b1:detectVerifyCheckCommands", e); }
  } else if (input.packageJson && typeof input.packageJson === "object") pkg = input.packageJson;
  const scripts = pkg && pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const lockfiles = Array.isArray(input.lockfiles) ? input.lockfiles : [];
  const pm = lockfiles.includes("pnpm-lock.yaml") ? "pnpm"
    : lockfiles.includes("yarn.lock") ? "yarn"
    : lockfiles.includes("bun.lockb") || lockfiles.includes("bun.lock") ? "bun" : "npm";
  for (const name of ["typecheck", "lint", "test"]) {
    if (typeof scripts[name] !== "string" || !scripts[name].trim()) continue;
    const args = pm === "npm" && name === "test" ? ["test"] : pm === "yarn" ? [name] : ["run", name];
    out.push({ id: `package:${name}`, label: `${pm} ${args.join(" ")}`, command: pm, args });
  }
  if (typeof input.makefile === "string") {
    const targets = new Set();
    for (const line of input.makefile.split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9_.-]+)\s*:(?!=)/);
      if (m && !line.startsWith("\t") && !line.startsWith(" ")) targets.add(m[1]);
    }
    for (const name of ["typecheck", "lint", "test", "check"]) {
      if (!targets.has(name)) continue;
      if (name === "check" && out.some((c) => c.id.startsWith("make:"))) continue;
      out.push({ id: `make:${name}`, label: `make ${name}`, command: "make", args: [name] });
    }
  }
  if (typeof input.pyproject === "string" && input.pyproject.trim()) {
    const text = input.pyproject;
    if (/\[tool\.mypy\]/.test(text) || /["']mypy["']/.test(text)) out.push({ id: "py:mypy", label: "python -m mypy .", command: "python3", args: ["-m", "mypy", "."] });
    if (/\[tool\.ruff/.test(text) || /["']ruff["']/.test(text)) out.push({ id: "py:ruff", label: "python -m ruff check .", command: "python3", args: ["-m", "ruff", "check", "."] });
    if (/\[tool\.pytest/.test(text) || /["']pytest["']/.test(text)) out.push({ id: "py:pytest", label: "python -m pytest", command: "python3", args: ["-m", "pytest"] });
  }
  return out;
}

export function trimVerifyTrace(raw, maxChars = 6000) {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.25);
  return text.slice(0, head) + "\n… [trace trimmed] …\n" + text.slice(-(maxChars - head - 40));
}

export function buildVerifyRepairPrompt({ command, trace, attempt, maxRepairs, changedFiles = [] }) {
  return [
    `Auto-verify failed after your last run (repair attempt ${attempt} of ${maxRepairs}).`,
    `Failing check: ${command.label}`,
    changedFiles.length ? `Files changed in the run: ${changedFiles.slice(0, 20).join(", ")}` : "",
    "Exact error trace (trimmed):",
    "```",
    trace || "(no output captured)",
    "```",
    "Fix the root cause with the smallest change, then stop. Do not weaken, skip, or delete the failing check, and do not start unrelated work.",
  ].filter(Boolean).join("\n");
}

/**
 * Bounded verify/repair loop. deps.execCheck(command) resolves
 * { ok, output, unavailable? }; deps.repairTurn(prompt, attempt) runs one
 * bounded repair turn through the normal run machinery. Status transitions
 * are reported via deps.onState(badge) for the daemon-state badge.
 */
export class AutoVerifyLoop {
  constructor({ config = {}, deps = {} } = {}) {
    this.config = normalizeVerifyConfig(config);
    this.deps = deps;
    this.badge = { status: "idle", command: null, attempts: 0, repairs: 0, checkedAt: null, message: null };
  }
  setBadge(patch) {
    this.badge = { ...this.badge, ...patch };
    if (this.deps.onState) { try { this.deps.onState({ ...this.badge }); } catch (e) { logCatch("b1:setBadge", e); } }
    return this.badge;
  }
  async run({ changedFiles = [], commands = [] } = {}) {
    const now = this.deps.now || Date.now;
    if (!this.config.enabled) return this.setBadge({ status: "skipped", message: "auto-verify disabled" });
    const codeFiles = changedFiles.filter(isCodeFilePath);
    if (!codeFiles.length) return this.setBadge({ status: "skipped", message: "no code files changed", checkedAt: new Date(now()).toISOString() });
    // Every detected check must run: "passed" means all of them passed,
    // never just the first (typecheck passing says nothing about tests).
    // Identical detections (e.g. package + make wrappers) run once.
    const seen = new Set();
    const checks = [];
    for (const c of commands) {
      if (!c || !c.command) continue;
      const key = c.command + "\0" + (Array.isArray(c.args) ? c.args.join("\0") : "");
      if (seen.has(key)) continue;
      seen.add(key);
      checks.push(c);
    }
    if (!checks.length) return this.setBadge({ status: "unavailable", command: null, message: "no fast check detected in this repo", checkedAt: new Date(now()).toISOString() });
    const allLabels = checks.map((c) => c.label).join(" + ");
    let repairs = 0;
    for (;;) {
      this.setBadge({ status: "running", command: allLabels, attempts: repairs + 1, repairs, message: null });
      let failure = null;
      const unavailable = [];
      for (const command of checks) {
        let result;
        try {
          result = await this.deps.execCheck(command);
        } catch (e) {
          result = { ok: false, unavailable: true, output: String(e && e.message ? e.message : e) };
        }
        if (result && result.unavailable) { unavailable.push({ command, output: result.output }); continue; }
        if (!result || !result.ok) { failure = { command, output: result && result.output }; break; }
      }
      const checkedAt = new Date(now()).toISOString();
      if (!failure && unavailable.length) {
        // A check that could not run blocks "passed" — outcome is unknown,
        // not green — but spends no repair turn.
        const names = unavailable.map((u) => u.command.label).join(", ");
        const detail = trimVerifyTrace(unavailable[0].output || "verify check could not run", 400);
        return this.setBadge({ status: "unavailable", command: allLabels, attempts: repairs + 1, repairs, checkedAt, message: `${names} could not run: ${detail}`.slice(0, 500) });
      }
      if (!failure) {
        const passedMsg = checks.length > 1 ? `all ${checks.length} checks passed` : "check passed";
        return this.setBadge({ status: "passed", command: allLabels, attempts: repairs + 1, repairs, checkedAt, message: repairs ? `passed after ${repairs} repair turn${repairs === 1 ? "" : "s"} (${passedMsg})` : passedMsg });
      }
      const command = failure.command;
      const trace = trimVerifyTrace(failure.output);
      if (repairs >= this.config.maxRepairs || !this.deps.repairTurn) {
        return this.setBadge({ status: "failed", command: command.label, attempts: repairs + 1, repairs, checkedAt, message: trace.slice(0, 500) || "check failed" });
      }
      repairs++;
      this.setBadge({ status: "repairing", command: command.label, attempts: repairs, repairs, checkedAt, message: `repair turn ${repairs} of ${this.config.maxRepairs}` });
      try {
        await this.deps.repairTurn(buildVerifyRepairPrompt({ command, trace, attempt: repairs, maxRepairs: this.config.maxRepairs, changedFiles: codeFiles }), repairs);
      } catch (e) {
        return this.setBadge({ status: "failed", command: command.label, attempts: repairs, repairs, checkedAt: new Date(now()).toISOString(), message: "repair turn could not start: " + String(e && e.message ? e.message : e).slice(0, 300) });
      }
      // Loop re-runs every check from the start: a repair for one check
      // can break an earlier one.
    }
  }
}

function readVerifyStore() {
  const j = readJsonFile(VERIFY_FILE);
  return j && typeof j === "object" && j.workspaces && typeof j.workspaces === "object" ? j : { workspaces: {} };
}
export function verifyConfigFor(workspaceId) {
  return normalizeVerifyConfig(readVerifyStore().workspaces[workspaceId] || {});
}
function setVerifyConfig(workspaceId, input) {
  const config = normalizeVerifyConfig({ ...verifyConfigFor(workspaceId), ...(input || {}) });
  try {
    ensurePrivateDir(HOME);
    const store = readVerifyStore();
    store.workspaces[workspaceId] = config;
    atomicWrite(VERIFY_FILE, JSON.stringify(store, null, 2));
  } catch (e) { logCatch("b1:setVerifyConfig", e); }
  return config;
}
/** Badge for daemon state: config + last loop outcome. UI reads state.verify. */
export function verifyStatus(w) {
  return { ...verifyConfigFor(w.id), ...(w.verifyBadge || { status: "idle", command: null, attempts: 0, repairs: 0, checkedAt: null, message: null }) };
}

function readWorkspaceManifests(w) {
  const read = (name) => { try { return fs.readFileSync(path.join(w.work, name), "utf8"); } catch { return null; } };
  const lockfiles = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"]
    .filter((name) => { try { return fs.existsSync(path.join(w.work, name)); } catch { return false; } });
  return { packageJson: read("package.json"), makefile: read("Makefile"), pyproject: read("pyproject.toml"), lockfiles };
}

async function execVerifyCheckInVm(w, command, timeoutMs) {
  const st = await inspectContainer(w.name);
  if (!(st.exists && st.running)) return { ok: false, unavailable: true, output: "VM is not running" };
  const started = Date.now();
  const r = await run("docker", ["exec", "-u", "winkit", "-w", "/workspace", w.name, command.command, ...command.args], { timeout: timeoutMs });
  const output = [r.out, r.err].filter(Boolean).join("\n");
  if (!r.ok && Date.now() - started >= timeoutMs - 250) {
    return { ok: false, unavailable: true, output: `verify check timed out after ${Math.round(timeoutMs / 1000)}s\n${output}` };
  }
  return { ok: r.ok, output };
}

/** One bounded repair turn = one detached run through the normal machinery. */
async function runVerifyRepairTurn(w, runBody, prompt) {
  if (w.run) throw new Error("an agent run is already active in this workspace");
  const stubRes = {
    headersSent: false, writableEnded: false,
    writeHead(status) { this.status = status; this.headersSent = true; },
    write() { return true; },
    end() { this.writableEnded = true; },
    on() {},
  };
  await startRun(w, null, stubRes, { ...runBody, prompt, sessionId: null, attachments: [] }, { detached: true, verifyRepair: true });
}

/**
 * Post-run hook (called fire-and-forget from startRun's finally, after the
 * run slot is released). Skips: disabled, repair turns themselves, stopped/
 * failed runs, and workspaces under the autonomous supervisor (it has its
 * own verification gate).
 */
async function maybeAutoVerify(w, { pre, post, body, exitCode, stopped, runId, repair }) {
  try {
    if (repair || stopped || exitCode !== 0) return;
    if (autonomousActiveFor(w.id)) return;
    const config = verifyConfigFor(w.id);
    if (!config.enabled || w.verifyRunning) return;
    if (!pre || !post || pre === post) return;
    const diff = await w.checkpoints.diff(pre, post, { context: 0 });
    const changedFiles = (diff.files || []).map((f) => f.path);
    if (!changedFiles.some(isCodeFilePath)) return;
    w.verifyRunning = true;
    const runBody = sanitizeAutonomousRunBody(body || {});
    const loop = new AutoVerifyLoop({
      config,
      deps: {
        execCheck: (command) => execVerifyCheckInVm(w, command, config.timeoutMs),
        repairTurn: (prompt) => runVerifyRepairTurn(w, runBody, prompt),
        onState: (badge) => {
          w.verifyBadge = { ...badge, runId };
          emitWorkspace(w, { type: "winkit", event: "verify", ...w.verifyBadge });
        },
      },
    });
    await loop.run({ changedFiles, commands: detectVerifyCheckCommands(readWorkspaceManifests(w)) });
  } catch (e) {
    logCatch("b1:onState", e);
    // Verify is advisory: it must never surface as a run/daemon failure.
  } finally {
    w.verifyRunning = false;
  }
}

/* ───────────────────────── run scheduler & queue ─────────────────────────
 * Durable per-workspace scheduling: interval or daily schedules enqueue run
 * requests that the daemon starts when the workspace is idle. The queue is
 * persisted to ~/.winkit/scheduler.json so it survives daemon restarts.
 * Provider credentials are never persisted: runs resolve them from the host
 * vault by profile id, or fall back to the active profile.
 */

export const SCHEDULER_FILE = path.join(HOME, "scheduler.json");
export const SCHEDULER_VERSION = 1;
export const SCHEDULE_MIN_INTERVAL_MIN = 1;
export const SCHEDULE_MAX_INTERVAL_MIN = 525_600; // one year
export const SCHEDULE_PROMPT_MAX = 20_000;
export const SCHEDULER_QUEUE_KEEP_MS = 24 * 60 * 60 * 1000;
export const SCHEDULER_VM_RETRY_MS = 30_000;
export const SCHEDULER_TICK_MS = Math.max(1000, Number(process.env.WINKIT_SCHEDULER_TICK_MS) || 15_000);

const SCHEDULER_ID_RE = /^[sq]-[a-z0-9]{6,32}$/;
const SCHEDULE_DAILY_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const QUEUE_FINAL_STATUS = ["done", "error", "stopped", "cancelled"];

/** Router tiers a proactive job may request; grunt is the proactive default. */
export const PROACTIVE_TIERS = ["pro", "standard", "grunt", "compactor"];
const normTier = (v, fallback = null) => (PROACTIVE_TIERS.includes(String(v || "").toLowerCase()) ? String(v).toLowerCase() : fallback);
const normCap = (v, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, n) : 0;
};

const schedulerId = (prefix) => prefix + "-" + crypto.randomBytes(6).toString("hex");

/** Shared validation for schedules and manual queue entries; returns the secret-free run request. */
function normalizeRunRequest(src = {}) {
  const input = src && typeof src === "object" ? src : {};
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) throw new HttpError(400, "prompt is required");
  if (prompt.length > SCHEDULE_PROMPT_MAX) throw new HttpError(400, `prompt is too long (max ${SCHEDULE_PROMPT_MAX} characters)`);
  const profileId = input.profileId === undefined || input.profileId === null || input.profileId === "" ? null : String(input.profileId);
  if (profileId !== null && !/^[A-Za-z0-9._-]{1,80}$/.test(profileId)) throw new HttpError(400, "invalid profile id");
  const model = input.model === undefined || input.model === null ? "" : String(input.model).trim().slice(0, 120);
  const priority = Math.max(-10, Math.min(10, Math.round(Number(input.priority) || 0)));
  return { prompt, profileId, model, runtimePlan: sanitizeRuntimePlan(input.runtimePlan), priority, deadlineAt: normalizeDeadlineAt(input.deadlineAt), dedupeKey: typeof input.dedupeKey === "string" && input.dedupeKey ? input.dedupeKey.slice(0, 120) : null };
}

/* ── cron (5-field: minute hour day-of-month month day-of-week) ── */

function parseCronField(field, min, max) {
  const out = new Set();
  for (const part of String(field).split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (!Number.isInteger(step) || step < 1 || step > max - min + 1) return null;
    let lo = min, hi = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-").map(Number);
      lo = a; hi = b === undefined ? (m[2] === undefined ? a : max) : b;
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out.size ? out : null;
}

/** Parses a 5-field cron expression; null when invalid. Dow 0 and 7 = Sunday. */
export function parseCron(expr) {
  const fields = String(expr || "").trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minute = parseCronField(fields[0], 0, 59);
  const hour = parseCronField(fields[1], 0, 23);
  const dom = parseCronField(fields[2], 1, 31);
  const month = parseCronField(fields[3], 1, 12);
  const dowRaw = parseCronField(fields[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((d) => d % 7));
  return { minute, hour, dom, month, dow, domRestricted: fields[2] !== "*", dowRestricted: fields[4] !== "*" };
}

/** Canonical IANA timezone name, or null when invalid (never silently local). */
export function canonicalTimeZone(tz) {
  const raw = String(tz || "").trim();
  if (!raw) return null;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: raw }).resolvedOptions().timeZone || null; } catch { return null; }
}

function tzOffsetMs(tz, ms) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

function utcToWall(tz, ms) {
  const shifted = new Date(ms + tzOffsetMs(tz, ms));
  return {
    y: shifted.getUTCFullYear(), mo: shifted.getUTCMonth() + 1, d: shifted.getUTCDate(),
    h: shifted.getUTCHours(), mi: shifted.getUTCMinutes(), dow: shifted.getUTCDay(),
  };
}

function wallToUtcMs(tz, wall) {
  const guess = Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi);
  let utc = guess - tzOffsetMs(tz, guess);
  utc = guess - tzOffsetMs(tz, utc);
  return utc;
}

/** Next minute matching a cron expression in `timeZone`, strictly after `from`. */
function nextCronRunInZone(cron, from, tz) {
  const wall = utcToWall(tz, from);
  // Pseudo-UTC date whose UTC fields ARE the wall-clock fields in tz.
  const d = new Date(Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi));
  d.setUTCMinutes(d.getUTCMinutes() + 1);
  for (let guard = 0; guard < 20000; guard++) {
    if (!cron.month.has(d.getUTCMonth() + 1)) {
      d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCHours(0, 0, 0);
      continue;
    }
    const domOk = cron.dom.has(d.getUTCDate());
    const dowOk = cron.dow.has(d.getUTCDay());
    const dayOk = cron.domRestricted && cron.dowRestricted ? domOk || dowOk : domOk && dowOk;
    if (!dayOk) { d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(0, 0, 0, 0); continue; }
    if (!cron.hour.has(d.getUTCHours())) { d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!cron.minute.has(d.getUTCMinutes())) { d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0); continue; }
    const candidate = { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
    const utc = wallToUtcMs(tz, candidate);
    // Round-trip check: a wall time that does not exist (spring-forward gap)
    // maps onto a different wall time and is skipped, never fired shifted.
    const back = utcToWall(tz, utc);
    if (utc > from && back.y === candidate.y && back.mo === candidate.mo && back.d === candidate.d && back.h === candidate.h && back.mi === candidate.mi) return utc;
    d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);
  }
  return null;
}

/** Next local minute matching a cron expression, strictly after `from`. */
export function nextCronRun(expr, from = Date.now(), opts = {}) {
  const cron = typeof expr === "string" ? parseCron(expr) : expr;
  if (!cron) return null;
  const tz = canonicalTimeZone(typeof opts === "string" ? opts : opts && opts.timeZone);
  if (tz) return nextCronRunInZone(cron, from, tz);
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  // Month-step when the month cannot match, day-step when the day cannot
  // match, minute-step within a matching day. The month jump is what makes
  // rare crons (Feb 29) reachable within the guard.
  for (let guard = 0; guard < 20000; guard++) {
    if (!cron.month.has(d.getMonth() + 1)) {
      d.setDate(1); d.setMonth(d.getMonth() + 1); d.setHours(0, 0, 0, 0);
      continue;
    }
    const domOk = cron.dom.has(d.getDate());
    const dowOk = cron.dow.has(d.getDay());
    // Vixie cron: when both dom and dow are restricted, either may match.
    const dayOk = cron.domRestricted && cron.dowRestricted ? domOk || dowOk : domOk && dowOk;
    if (!dayOk) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!cron.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!cron.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d.getTime();
  }
  return null;
}

/** Validates a schedule payload and normalizes its timing to exactly one mode. */
export function normalizeScheduleInput(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const request = normalizeRunRequest(src);
  const present = (v) => v !== undefined && v !== null && v !== "";
  const everyMinutes = present(src.everyMinutes) ? Math.round(Number(src.everyMinutes)) : null;
  const dailyAt = present(src.dailyAt) ? String(src.dailyAt).trim() : null;
  const cron = present(src.cron) ? String(src.cron).trim().replace(/\s+/g, " ") : null;
  const runAt = present(src.runAt) ? Math.round(Number(src.runAt)) : null;
  const timeZoneRaw = present(src.timeZone) ? String(src.timeZone).trim() : present(src.timezone) ? String(src.timezone).trim() : null;
  const timeZone = timeZoneRaw ? canonicalTimeZone(timeZoneRaw) : null;
  if (timeZoneRaw && !timeZone) throw new HttpError(400, "timeZone must be an IANA timezone");
  const modes = [everyMinutes, dailyAt, cron, runAt].filter((v) => v !== null).length;
  if (modes === 0) throw new HttpError(400, "everyMinutes, dailyAt, cron or runAt is required");
  if (modes > 1) throw new HttpError(400, "use exactly one of everyMinutes, dailyAt, cron, runAt");
  if (everyMinutes !== null && (!Number.isFinite(everyMinutes) || everyMinutes < SCHEDULE_MIN_INTERVAL_MIN || everyMinutes > SCHEDULE_MAX_INTERVAL_MIN)) {
    throw new HttpError(400, `everyMinutes must be ${SCHEDULE_MIN_INTERVAL_MIN}..${SCHEDULE_MAX_INTERVAL_MIN}`);
  }
  if (dailyAt !== null && !SCHEDULE_DAILY_RE.test(dailyAt)) throw new HttpError(400, "dailyAt must be HH:MM");
  if (cron !== null && !parseCron(cron)) throw new HttpError(400, "cron must be a valid 5-field expression");
  if (runAt !== null && (!Number.isFinite(runAt) || runAt <= 0)) throw new HttpError(400, "runAt must be a future epoch-ms timestamp");
  return {
    ...request,
    everyMinutes, dailyAt: dailyAt === null ? null : dailyAt.padStart(5, "0"), cron, runAt, timeZone,
    enabled: src.enabled === undefined ? true : src.enabled === true || src.enabled === "true",
  };
}

/** Next due time: interval, daily, cron, or a one-off runAt (null once past). */
export function nextRunAt(schedule, from = Date.now()) {
  if (!schedule) return null;
  if (schedule.runAt) return Number(schedule.runAt) > from ? Number(schedule.runAt) : null;
  const tz = canonicalTimeZone(schedule.timeZone || schedule.timezone);
  if (schedule.cron) return nextCronRun(schedule.cron, from, { timeZone: tz });
  if (schedule.dailyAt) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(schedule.dailyAt));
    if (!m) return null;
    if (tz) {
      const wall = utcToWall(tz, from);
      let candidate = { y: wall.y, mo: wall.mo, d: wall.d, h: Number(m[1]), mi: Number(m[2]) };
      let utc = wallToUtcMs(tz, candidate);
      if (utc <= from) {
        const nextDay = new Date(Date.UTC(candidate.y, candidate.mo - 1, candidate.d + 1));
        candidate = { y: nextDay.getUTCFullYear(), mo: nextDay.getUTCMonth() + 1, d: nextDay.getUTCDate(), h: Number(m[1]), mi: Number(m[2]) };
        utc = wallToUtcMs(tz, candidate);
      }
      return utc;
    }
    const d = new Date(from);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(m[1]), Number(m[2]), 0, 0);
    if (next.getTime() <= from) next.setDate(next.getDate() + 1);
    return next.getTime();
  }
  const mins = Number(schedule.everyMinutes);
  if (!Number.isFinite(mins) || mins <= 0) return null;
  return from + mins * 60_000;
}

/**
 * Rebuilds the persisted store defensively: corrupt entries are dropped, and a queue item left
 * "running" by another process (a daemon restart) becomes an error instead of a phantom run.
 */
export function normalizeSchedulerStore(raw, now = Date.now(), pid = process.pid) {
  const store = { version: SCHEDULER_VERSION, receipts: loadReceipts(raw?.receipts), schedules: [], queue: [], updatedAt: now };
  if (!raw || typeof raw !== "object") return store;
  const seen = new Set();
  for (const s of Array.isArray(raw.schedules) ? raw.schedules : []) {
    if (!s || typeof s !== "object" || !isValidWorkspaceId(s.workspaceId) || !SCHEDULER_ID_RE.test(String(s.id)) || seen.has(s.id)) continue;
    if (typeof s.prompt !== "string" || !s.prompt.trim()) continue;
    const cron = typeof s.cron === "string" && parseCron(s.cron) ? s.cron.trim().replace(/\s+/g, " ") : null;
    const runAt = !cron && Number(s.runAt) > 0 ? Math.round(Number(s.runAt)) : null;
    const dailyAt = !cron && !runAt && s.dailyAt && SCHEDULE_DAILY_RE.test(String(s.dailyAt)) ? String(s.dailyAt).padStart(5, "0") : null;
    const everyMinutes = cron || runAt || dailyAt ? null : Math.round(Number(s.everyMinutes));
    if (!cron && !runAt && !dailyAt && !(Number.isFinite(everyMinutes) && everyMinutes >= SCHEDULE_MIN_INTERVAL_MIN)) continue;
    seen.add(s.id);
    const timeZone = canonicalTimeZone(s.timeZone || s.timezone);
    const timing = { dailyAt, everyMinutes, cron, runAt, timeZone };
    store.schedules.push({
      id: String(s.id),
      workspaceId: s.workspaceId,
      prompt: s.prompt.slice(0, SCHEDULE_PROMPT_MAX),
      profileId: s.profileId ? String(s.profileId) : null,
      model: typeof s.model === "string" ? s.model.slice(0, 120) : "",
      runtimePlan: sanitizeRuntimePlan(s.runtimePlan),
      priority: Math.max(-10, Math.min(10, Math.round(Number(s.priority) || 0))),
      deadlineAt: normalizeDeadlineAt(s.deadlineAt, now),
      everyMinutes,
      dailyAt,
      cron,
      runAt,
      timeZone,
      enabled: s.enabled !== false,
      createdAt: Number(s.createdAt) || now,
      updatedAt: Number(s.updatedAt) || now,
      nextRunAt: s.enabled === false ? null : s.nextRunAt != null && Number.isFinite(Number(s.nextRunAt)) ? Number(s.nextRunAt) : nextRunAt(timing, now),
      lastRunAt: Number(s.lastRunAt) || null,
      lastRunId: typeof s.lastRunId === "string" ? s.lastRunId.slice(0, 80) : null,
      lastStatus: QUEUE_FINAL_STATUS.includes(s.lastStatus) ? s.lastStatus : null,
    });
  }
  for (const q of Array.isArray(raw.queue) ? raw.queue : []) {
    if (!q || typeof q !== "object" || !isValidWorkspaceId(q.workspaceId) || !SCHEDULER_ID_RE.test(String(q.id)) || seen.has(q.id)) continue;
    if (typeof q.prompt !== "string" || !q.prompt.trim()) continue;
    seen.add(q.id);
    let status = ["queued", "running", "paused", ...QUEUE_FINAL_STATUS].includes(q.status) ? q.status : "cancelled";
    let error = typeof q.error === "string" ? q.error.slice(0, 500) : null;
    if (status === "running" && Number(q.pid) !== pid) {
      status = "error";
      error = error || "interrupted by daemon restart";
    }
    store.queue.push({
      id: String(q.id),
      workspaceId: q.workspaceId,
      scheduleId: q.scheduleId && SCHEDULER_ID_RE.test(String(q.scheduleId)) ? String(q.scheduleId) : null,
      trigger: ["schedule", "manual"].includes(q.trigger) ? q.trigger : "manual",
      prompt: q.prompt.slice(0, SCHEDULE_PROMPT_MAX),
      profileId: q.profileId ? String(q.profileId) : null,
      model: typeof q.model === "string" ? q.model.slice(0, 120) : "",
      runtimePlan: sanitizeRuntimePlan(q.runtimePlan),
      priority: Math.max(-10, Math.min(10, Math.round(Number(q.priority) || 0))),
      deadlineAt: normalizeDeadlineAt(q.deadlineAt, now),
      status,
      runId: typeof q.runId === "string" ? q.runId.slice(0, 80) : null,
      pid: status === "running" ? Number(q.pid) : null,
      attempts: Math.max(0, Math.round(Number(q.attempts) || 0)),
      retryAt: Number(q.retryAt) || null,
      error,
      enqueuedAt: Number(q.enqueuedAt) || now,
      startedAt: Number(q.startedAt) || null,
      finishedAt: Number(q.finishedAt) || null,
      dedupeKey: typeof q.dedupeKey === "string" ? q.dedupeKey.slice(0, 120) : null,
      keyed: q.keyed === true,
      accountingPending: q.accountingPending === true,
      usageRecorded: q.usageRecorded === true,
      bootId: status === "running" && typeof q.bootId === "string" ? q.bootId.slice(0, 40) : null,
    });
  }
  return store;
}

/* ───────────────────────── business metrics (CEO lane) ─────────────────────────
 * Privacy-respecting funnel/cohort metrics, OFF unless WINKIT_METRICS=1.
 * Events are allowlist-sanitized in shared/metrics.mjs (no task text, keys,
 * PII); storage is one atomic JSON file under HOME. A corrupt store fails
 * closed: reads/writes return 503 and the file is never silently overwritten.
 */
export const METRICS_FILE = path.join(HOME, "metrics.json");
export const METRICS_MAX_EVENTS = 50_000;
export const metricsEnabled = (env = process.env) => env.WINKIT_METRICS === "1";
/** Public anonymous ingestion is a separate opt-in on top of metrics:
 * WINKIT_METRICS=1 AND WINKIT_METRICS_PUBLIC=1. Default off. */
export const metricsPublicEnabled = (env = process.env) => metricsEnabled(env) && env.WINKIT_METRICS_PUBLIC === "1";

export function readMetricsStore(file = METRICS_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) return { version: 1, events: [] };
    throw new HttpError(503, "metrics store unreadable");
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(503, "metrics store corrupt; refusing to overwrite (fail-closed)");
  }
  if (!data || data.version !== 1 || !Array.isArray(data.events)) {
    throw new HttpError(503, "metrics store corrupt; refusing to overwrite (fail-closed)");
  }
  return data;
}

function persistMetricsStore(file, events) {
  ensurePrivateDir(path.dirname(file));
  atomicWrite(file, JSON.stringify({ version: 1, events }));
}

/** Shared append path. Every touch first physically cleans the stored rows
 * (expired/poisoned/reserved/duplicates dropped on disk, not just hidden
 * from summaries) — including all-rejected/opt-out traffic, so retention
 * does not wait for an accepted event. Exact replays of stored events are
 * rejected, never double-stored. Public appends additionally cap per-anon
 * volume and never evict existing history at the store cap (excess is
 * rejected): anonymous flooding can stop new collection, it cannot erase
 * legit history. Authenticated appends may evict oldest-by-ts at the cap. */
function appendMetricEventsInternal(input, { file, now, publicOnly }) {
  const { accepted, rejected } = publicOnly
    ? sanitizePublicMetricBatch(input, now)
    : sanitizeMetricBatch(input, now);
  const store = readMetricsStore(file);
  const cleaned = cleanStoredMetricEvents(store.events, now);
  const seen = new Set(cleaned.kept.map((e) => JSON.stringify(e)));
  const perAnon = new Map();
  for (const e of cleaned.kept) perAnon.set(e.anonId, (perAnon.get(e.anonId) || 0) + 1);
  const fresh = [];
  let extraRejected = 0;
  for (const event of accepted) {
    const key = JSON.stringify(event);
    if (seen.has(key)) { extraRejected += 1; continue; }
    if (publicOnly && (perAnon.get(event.anonId) || 0) >= 50) { extraRejected += 1; continue; }
    seen.add(key);
    perAnon.set(event.anonId, (perAnon.get(event.anonId) || 0) + 1);
    fresh.push(event);
  }
  let events = [...cleaned.kept, ...fresh];
  let added = fresh.length;
  if (events.length > METRICS_MAX_EVENTS) {
    if (publicOnly) {
      const room = Math.max(0, METRICS_MAX_EVENTS - cleaned.kept.length);
      events = [...cleaned.kept, ...fresh.slice(0, room)];
      extraRejected += fresh.length - room;
      added = room;
    } else {
      events = [...events].sort((a, b) => a.ts - b.ts).slice(-METRICS_MAX_EVENTS);
    }
  }
  if (cleaned.dropped > 0 || cleaned.duplicates > 0 || added > 0) {
    persistMetricsStore(file, events);
  }
  return { accepted: added, rejected: rejected + extraRejected };
}

export function appendMetricEvents(input, { file = METRICS_FILE, now = Date.now() } = {}) {
  return appendMetricEventsInternal(input, { file, now, publicOnly: false });
}

export function appendPublicMetricEvents(input, { file = METRICS_FILE, now = Date.now() } = {}) {
  return appendMetricEventsInternal(input, { file, now, publicOnly: true });
}

export function metricsSummary({ file = METRICS_FILE, now = Date.now(), env = process.env } = {}) {
  // Retention runs even when collection is off: turning metrics off must
  // not freeze expired/poisoned rows on disk until re-enable. A corrupt
  // store still fails closed when enabled; when disabled it is reported,
  // never silently overwritten.
  let events = [];
  let storeNote = null;
  try {
    const store = readMetricsStore(file);
    const cleaned = cleanStoredMetricEvents(store.events, now);
    events = cleaned.kept;
    if (cleaned.dropped > 0 || cleaned.duplicates > 0) persistMetricsStore(file, events);
  } catch (e) {
    if (metricsEnabled(env)) throw e;
    storeNote = "metrics store unreadable/corrupt; not pruned while disabled (fail-closed, never overwritten)";
  }
  if (!metricsEnabled(env)) {
    return { enabled: false, ...aggregateMetrics([], now), note: storeNote || "metrics off: set WINKIT_METRICS=1 on the daemon to collect allowlisted funnel events" };
  }
  return { enabled: true, ...aggregateMetrics(events, now) };
}

/** Erasure: delete every stored event for one anon id (the random id is the
 * credential; deletion only, nothing is read back). Exact match only, so a
 * legacy row under a PII-shaped id is erasable by presenting that id.
 * Unknown ids are an honest {deleted:0} — idempotent. The reserved shared
 * bucket is not a person: public erasure of it is a 400 (its rows are
 * purged by store cleaning instead), so nobody can wipe/count a bucket
 * shared by every storage-blocked browser. Erasure is NOT gated on the
 * collection flags — disabling collection must not resurrect data on
 * re-enable. Expired/poisoned rows are cleaned in the same write.
 * Corrupt store fails closed. */
export function deleteMetricsForAnon(anonId, { file = METRICS_FILE, now = Date.now(), publicOnly = false } = {}) {
  if (typeof anonId !== "string" || anonId.length < 1 || anonId.length > 128 || /[\u0000-\u001f\u007f]/.test(anonId)) {
    throw new HttpError(400, "anonId must be the anonymous metrics id");
  }
  if (publicOnly && RESERVED_ANON_IDS.includes(anonId)) {
    throw new HttpError(400, "anonId must be the anonymous metrics id");
  }
  const store = readMetricsStore(file);
  const { kept, deleted } = deleteMetricEventsForAnon(store.events, anonId);
  const cleaned = cleanStoredMetricEvents(kept, now).kept;
  if (deleted > 0 || cleaned.length !== store.events.length) {
    persistMetricsStore(file, cleaned);
  }
  return { deleted };
}

/* ───────────────────────── experiments + feedback (sprint) ─────────────────────────
 * Registry/kill criteria in shared/experiments.mjs; results derive from the
 * same allowlisted metrics events (variant-tagged). Feedback free text is
 * stored ONLY with explicit consent, capped, and key-shaped strings redacted;
 * without consent only rating/category counts (as a metrics event) survive.
 */
export const FEEDBACK_FILE = path.join(HOME, "feedback.json");
export const FEEDBACK_MAX = 1000;

export function sanitizeFeedback(input, now = Date.now()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "feedback object required");
  const rating = Math.round(Number(input.rating));
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) throw new HttpError(400, "rating must be 1-5");
  const category = typeof input.category === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.category.toLowerCase()) ? input.category.toLowerCase() : null;
  const consent = input.consent === true;
  let text = null;
  if (typeof input.text === "string" && input.text.trim()) {
    if (!consent) throw new HttpError(400, "feedback text requires explicit consent");
    text = input.text.trim().slice(0, 2000).replace(/(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|Bearer\s+\S+)/g, "[redacted]");
  }
  return { rating, category, consent, text, ts: now };
}

export function appendFeedback(input, { file = FEEDBACK_FILE, now = Date.now() } = {}) {
  const entry = sanitizeFeedback(input, now);
  let store = { version: 1, entries: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) throw new Error("shape");
    store = parsed;
  } catch (e) {
    if (!(e && (e.code === "ENOENT" || e.code === "ENOTDIR"))) throw new HttpError(503, "feedback store corrupt; refusing to overwrite (fail-closed)");
  }
  store.entries = [...store.entries, entry].slice(-FEEDBACK_MAX);
  ensurePrivateDir(path.dirname(file));
  atomicWrite(file, JSON.stringify(store));
  return { stored: true, withText: entry.text !== null };
}

export function feedbackSummary({ file = FEEDBACK_FILE } = {}) {
  let entries = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) throw new Error("shape");
    entries = parsed.entries;
  } catch (e) {
    if (!(e && (e.code === "ENOENT" || e.code === "ENOTDIR"))) throw new HttpError(503, "feedback store corrupt (fail-closed)");
  }
  const categories = {};
  for (const e of entries) if (e.category) categories[e.category] = (categories[e.category] || 0) + 1;
  return {
    count: entries.length,
    averageRating: entries.length ? Math.round((entries.reduce((a, e) => a + (Number(e.rating) || 0), 0) / entries.length) * 100) / 100 : null,
    categories,
    withText: entries.filter((e) => e.text).length,
  };
}

function readSchedulerStore(now = Date.now()) {
  return normalizeSchedulerStore(readJsonFile(SCHEDULER_FILE), now);
}

function writeSchedulerStore(store, now = Date.now()) {
  ensurePrivateDir(HOME);
  store.version = SCHEDULER_VERSION;
  store.updatedAt = now;
  atomicWrite(SCHEDULER_FILE, JSON.stringify(store, null, 2));
}

/** Read-modify-write against the freshest store so concurrent async work cannot clobber it. */
function updateSchedulerStore(fn) {
  const store = readSchedulerStore();
  const out = fn(store);
  writeSchedulerStore(store);
  return out;
}

/** Workspace-scoped view for GET /scheduler. */
export function schedulerSnapshot(store, workspaceId, now = Date.now()) {
  const byAge = (a, b) => (a.createdAt || a.enqueuedAt || 0) - (b.createdAt || b.enqueuedAt || 0);
  return {
    now,
    tickMs: SCHEDULER_TICK_MS,
    schedules: store.schedules.filter((s) => s.workspaceId === workspaceId).sort(byAge),
    queue: store.queue.filter((q) => q.workspaceId === workspaceId).sort(byAge),
    waitStats: queueWaitStats(store, workspaceId, now),
  };
}

/**
 * Enqueues one due schedule. Skips when the schedule already has a queued/running item, so a
 * slow run can never stack duplicates. Advances nextRunAt (unless `advance: false`).
 */
export function enqueueScheduleRun(store, schedule, now = Date.now(), { trigger = "schedule", id = null, advance = true } = {}) {
  if (!store || !schedule) return null;
  // Capacity before advancing: a full queue must not consume a one-off.
  if (!queueAdmission(store, schedule.workspaceId).ok) return null;
  const active = store.queue.find((q) => q.scheduleId === schedule.id && ["queued", "running", "paused"].includes(q.status));
  if (advance) {
    schedule.nextRunAt = nextRunAt(schedule, now);
    // One-offs fire once: disable after enqueueing (or after a dedupe skip past due).
    if (schedule.runAt) { schedule.enabled = false; schedule.nextRunAt = null; }
  }
  if (active) return null;
  const item = {
    id: id || schedulerId("q"),
    workspaceId: schedule.workspaceId,
    scheduleId: schedule.id,
    trigger,
    prompt: schedule.prompt,
    profileId: schedule.profileId || null,
    model: schedule.model || "",
    runtimePlan: schedule.runtimePlan || null,
    priority: schedule.priority || 0,
    deadlineAt: schedule.deadlineAt || null,
    status: "queued",
    runId: null,
    pid: null,
    attempts: 0,
    retryAt: null,
    error: null,
    enqueuedAt: now,
    startedAt: null,
    finishedAt: null,
  };
  store.queue.push(item);
  return item;
}

/** Claims the next due item in aged-priority/deadline order (Step 57). */
export function claimNextQueueItem(store, workspaceId, now = Date.now(), pid = process.pid) {
  if (store.pausedAll) return null;
  const [candidate] = queueCandidates(store, workspaceId, now);
  if (!candidate) return null;
  return claimQueueItemById(store, candidate.id, now, { pid });
}

/** Records a finished run on its queue item and the originating schedule. */
export function finishQueueItem(store, id, { status = "done", runId = null, error = null } = {}, now = Date.now()) {
  const item = store.queue.find((q) => q.id === id);
  if (!item) return null;
  // Terminal is absorbing: a cancelled/stopped item must not flip to "done"
  // when the (async-killed) run later finishes — the outcome record would lie
  // about external effects the user explicitly cancelled.
  if (QUEUE_FINAL_STATUS.includes(item.status)) {
    // Terminal stays absorbing, but schedule bookkeeping still syncs:
    // cancelQueuedRun sets stopped/cancelled without touching the
    // schedule, so without this it forever claims the previous run.
    const schedule = item.scheduleId ? store.schedules.find((s) => s.id === item.scheduleId) : null;
    if (schedule && schedule.lastRunId !== item.runId
      && (!schedule.lastRunAt || (item.finishedAt && item.finishedAt >= schedule.lastRunAt))) {
      schedule.lastRunAt = item.finishedAt || now;
      schedule.lastRunId = item.runId;
      schedule.lastStatus = item.status;
    }
    return item;
  }
  item.status = QUEUE_FINAL_STATUS.includes(status) ? status : "done";
  item.runId = runId || item.runId;
  item.error = error || item.error;
  item.pid = null;
  item.finishedAt = now;
  const schedule = item.scheduleId ? store.schedules.find((s) => s.id === item.scheduleId) : null;
  if (schedule) {
    schedule.lastRunAt = now;
    schedule.lastRunId = item.runId;
    schedule.lastStatus = item.status;
  }
  return item;
}

/** Retries a claimed item that could not start (e.g. the VM was stopped mid-claim). */
export function releaseQueueItem(store, id, { error = null, retryAt = null } = {}, now = Date.now()) {
  const item = store.queue.find((q) => q.id === id);
  if (!item || item.status !== "running") return null;
  item.status = "queued";
  item.pid = null;
  item.startedAt = null;
  item.error = error || item.error;
  item.retryAt = retryAt || now + SCHEDULER_VM_RETRY_MS;
  return item;
}

/** Drops finished queue items older than the retention window. Returns true when it removed any. */
export function pruneSchedulerQueue(store, now = Date.now(), keepMs = SCHEDULER_QUEUE_KEEP_MS) {
  const before = store.queue.length;
  store.queue = store.queue.filter((q) => !(QUEUE_FINAL_STATUS.includes(q.status) && q.finishedAt && now - q.finishedAt > keepMs));
  for (const s of store.schedules) {
    if (s.lastRunId && !store.queue.some((q) => q.runId === s.lastRunId) && s.lastRunAt && now - s.lastRunAt > keepMs) {
      s.lastRunId = null;
      s.lastStatus = null;
    }
  }
  return store.queue.length !== before;
}

/* ── scheduler CRUD (used by the HTTP routes) ── */

export function createRunSchedule(workspaceId, input, now = Date.now(), id = null) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  const norm = normalizeScheduleInput(input);
  return updateSchedulerStore((store) => {
    const schedule = { id: id || schedulerId("s"), workspaceId, ...norm, createdAt: now, updatedAt: now, nextRunAt: norm.enabled ? nextRunAt(norm, now) : null, lastRunAt: null, lastRunId: null, lastStatus: null };
    store.schedules.push(schedule);
    return schedule;
  });
}

export function updateRunSchedule(workspaceId, id, patch, now = Date.now()) {
  if (!SCHEDULER_ID_RE.test(String(id))) throw new HttpError(400, "invalid schedule id");
  return updateSchedulerStore((store) => {
    const schedule = store.schedules.find((s) => s.id === id && s.workspaceId === workspaceId);
    if (!schedule) throw new HttpError(404, "schedule not found");
    const merged = { ...schedule, ...(patch && typeof patch === "object" ? patch : {}) };
    for (const mode of ["everyMinutes", "dailyAt", "cron", "runAt"]) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, mode) && patch[mode] != null && patch[mode] !== "") {
        for (const other of ["everyMinutes", "dailyAt", "cron", "runAt"]) if (other !== mode) merged[other] = null;
      }
    }
    const norm = normalizeScheduleInput(merged);
    Object.assign(schedule, norm, { updatedAt: now, nextRunAt: norm.enabled ? nextRunAt(norm, now) : null });
    return schedule;
  });
}

export function deleteRunSchedule(workspaceId, id, now = Date.now()) {
  if (!SCHEDULER_ID_RE.test(String(id))) throw new HttpError(400, "invalid schedule id");
  return updateSchedulerStore((store) => {
    const schedule = store.schedules.find((s) => s.id === id && s.workspaceId === workspaceId);
    if (!schedule) throw new HttpError(404, "schedule not found");
    store.schedules = store.schedules.filter((s) => s.id !== id);
    for (const q of store.queue) if (q.scheduleId === id && q.status === "queued") { q.status = "cancelled"; q.finishedAt = now; q.error = "schedule deleted"; }
    return schedule;
  });
}

export function runScheduleNow(workspaceId, id, now = Date.now()) {
  if (!SCHEDULER_ID_RE.test(String(id))) throw new HttpError(400, "invalid schedule id");
  return updateSchedulerStore((store) => {
    const schedule = store.schedules.find((s) => s.id === id && s.workspaceId === workspaceId);
    if (!schedule) throw new HttpError(404, "schedule not found");
    const item = enqueueScheduleRun(store, schedule, now, { trigger: "manual", advance: false });
    return { enqueued: !!item, item, active: item ? null : store.queue.find((q) => q.scheduleId === id && (q.status === "queued" || q.status === "running")) };
  });
}

export const PROACTIVE_DEFAULTS = {
  enabled: true,
  morningBriefAt: "08:00",
  eveningBriefAt: "18:00",
  briefsEnabled: true,
  quietStart: "22:00",
  quietEnd: "07:00",
  followThroughEnabled: false,
  followThroughQuietMinutes: 240,
  defaultTier: "grunt",
  dailyTokenCap: 0,
  dailySpendCapUsd: 0,
};

export function normalizeProactiveSettings(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const time = (v, fallback) => (typeof v === "string" && SCHEDULE_DAILY_RE.test(v.trim()) ? v.trim().padStart(5, "0") : v === null ? null : fallback);
  const quiet = Math.round(Number(src.followThroughQuietMinutes));
  return {
    enabled: src.enabled !== false,
    morningBriefAt: time(src.morningBriefAt, PROACTIVE_DEFAULTS.morningBriefAt),
    eveningBriefAt: time(src.eveningBriefAt, PROACTIVE_DEFAULTS.eveningBriefAt),
    briefsEnabled: src.briefsEnabled !== false,
    quietStart: time(src.quietStart, PROACTIVE_DEFAULTS.quietStart),
    quietEnd: time(src.quietEnd, PROACTIVE_DEFAULTS.quietEnd),
    followThroughEnabled: src.followThroughEnabled === true,
    followThroughQuietMinutes: Number.isFinite(quiet) ? Math.min(10_080, Math.max(15, quiet)) : PROACTIVE_DEFAULTS.followThroughQuietMinutes,
    defaultTier: normTier(src.defaultTier, "grunt"),
    dailyTokenCap: Math.round(normCap(src.dailyTokenCap, 1e12)),
    dailySpendCapUsd: normCap(src.dailySpendCapUsd, 1e6),
  };
}

export const proactiveSettingsFor = (store, workspaceId) =>
  normalizeProactiveSettings((store.proactive && store.proactive[workspaceId]) || {});

/** Quiet hours wrap midnight (22:00–07:00). Equal start/end disables quiet. */
export function inQuietHours(settings, now = Date.now()) {
  const { quietStart, quietEnd } = settings || {};
  if (!quietStart || !quietEnd || quietStart === quietEnd) return false;
  const d = new Date(now);
  const cur = d.getHours() * 60 + d.getMinutes();
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const start = toMin(quietStart), end = toMin(quietEnd);
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

export function enqueueManualRun(workspaceId, input, now = Date.now()) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  const request = normalizeRunRequest(input);
  return updateSchedulerStore((store) => deliver(store, workspaceId, input.idempotencyKey, request, () => {
    if (request.dedupeKey) {
      const active = store.queue.find((q) => q.workspaceId === workspaceId && q.dedupeKey === request.dedupeKey && ["queued", "running", "paused"].includes(q.status));
      if (active) return active;
    }
    const admission = queueAdmission(store, workspaceId);
    if (!admission.ok) throw new HttpError(429,
      admission.reason === "workspace-queue-full"
        ? `queue full: workspace pending job limit reached (${admission.workspacePending}/${admission.workspaceLimit}); drain or cancel queued work first`
        : "queue full: pending job limit reached",
      { code: admission.reason });
    const item = { id: schedulerId("q"), workspaceId, scheduleId: null, trigger: "manual", ...request, status: "queued", runId: null, pid: null, attempts: 0, retryAt: null, error: null, enqueuedAt: now, startedAt: null, finishedAt: null };
    store.queue.push(item);
    return item;
  }, HttpError));
}

/** Cancels a queued item, or stops the run it already started. */
export function cancelQueuedRun(w, id, now = Date.now()) {
  if (!SCHEDULER_ID_RE.test(String(id))) throw new HttpError(400, "invalid queue id");
  return updateSchedulerStore((store) => {
    const item = store.queue.find((q) => q.id === id && q.workspaceId === w.id);
    if (!item) throw new HttpError(404, "queue item not found");
    if (item.status === "running") {
      // Exact run only — never neighbouring lanes. No runId yet means the
      // pump is still initializing; it re-checks status after reservation.
      if (item.runId) stopRun(w, item.runId);
      // A started run has usage to account after it winds down; flag it
      // (preserved by normalizeSchedulerStore) for exactly-once recording.
      if (item.runId && !item.usageRecorded) item.accountingPending = true;
      item.status = item.runId ? "stopped" : "cancelled";
    } else if (item.status === "queued" || item.status === "paused") {
      item.status = "cancelled";
    } else {
      throw new HttpError(409, "queue item already finished");
    }
    item.finishedAt = now;
    item.pid = null;
    item.bootId = null;
    return item;
  });
}

/* ── scheduler runtime: tick + pump ── */

const schedulerRuntime = { timer: null, tickAt: 0, pumping: new Set() };

/** Starts one due run from the queue when the workspace is idle. Chains the next item after it. */
export async function pumpWorkspaceQueue(w, { now = Date.now() } = {}) {
  if (!w || w.run || schedulerRuntime.pumping.has(w.id)) return null;
  const pending = readSchedulerStore(now).queue.find((q) => q.workspaceId === w.id && q.status === "queued" && (!q.retryAt || q.retryAt <= now));
  if (!pending) return null;
  schedulerRuntime.pumping.add(w.id);
  let started = false;
  let item = null;
  let runId = null;
  let journal = null;
  let lastError = "";
  try {
    const ins = await inspectContainer(w.name);
    if (w.run) return null; // a user run won the race while we inspected the VM
    if (!(ins.exists && ins.running)) {
      updateSchedulerStore((s) => {
        const q = s.queue.find((x) => x.id === pending.id && x.status === "queued");
        if (q) q.retryAt = Date.now() + SCHEDULER_VM_RETRY_MS;
      });
      return null;
    }
    item = updateSchedulerStore((s) => claimNextQueueItem(s, w.id, Date.now()));
    if (!item) return null;
    const stubRes = {
      headersSent: false,
      writableEnded: false,
      status: 0,
      writeHead(status) { this.status = status; this.headersSent = true; },
      write() { return true; },
      end() { this.writableEnded = true; },
      on() {},
    };
    const provider = item.profileId ? { profileId: item.profileId } : { useActiveProfile: true };
    if (item.model) provider.model = item.model;
    const body = { prompt: item.prompt, provider, runtimePlan: item.runtimePlan || undefined, sessionId: null, attachments: [] };
    const runPromise = startRun(w, null, stubRes, body, { detached: true });
    runId = w.run && w.run.runId ? w.run.runId : null;
    if (!runId) {
      updateSchedulerStore((s) => releaseQueueItem(s, item.id, { error: "run could not start", retryAt: Date.now() + SCHEDULER_VM_RETRY_MS }));
      return null;
    }
    started = true;
    journal = journals.get(runId) || null;
    updateSchedulerStore((s) => {
      const q = s.queue.find((x) => x.id === item.id);
      if (q) q.runId = runId;
    });
    if (journal) {
      journal.listeners.add((frame) => {
        if (frame && frame.type === "winkit" && (frame.event === "error" || frame.event === "stderr")) lastError = String(frame.text || lastError);
      });
    }
    await runPromise;
    const status = journal ? journal.meta.status : "error";
    const mapped = status === "completed" ? "done" : status === "stopped" ? "stopped" : "error";
    updateSchedulerStore((s) => finishQueueItem(s, item.id, { status: mapped, runId, error: mapped === "error" ? lastError || "run failed" : null }));
    return mapped;
  } catch (e) {
    if (item) updateSchedulerStore((s) => finishQueueItem(s, item.id, { status: "error", runId, error: String(e && e.message ? e.message : e) }));
    return null;
  } finally {
    schedulerRuntime.pumping.delete(w.id);
    if (started) setImmediate(() => { void pumpWorkspaceQueue(w).catch((e) => { logCatch("b1:pumpWorkspaceQueue", e); }); });
  }
}

/**
 * Advances one schedule against the store; true when the store changed.
 * A one-off whose runAt already passed (created late, clock moved, or
 * normalized to null) fires once now instead of spinning forever on a null
 * nextRunAt; enqueueScheduleRun disables it (and leaks nothing when the queue
 * is full).
 */
export function advanceDueSchedule(store, schedule, now = Date.now()) {
  if (!schedule || !schedule.enabled) return false;
  if (!Number.isFinite(schedule.nextRunAt)) {
    if (schedule.runAt && Number(schedule.runAt) <= now) enqueueScheduleRun(store, schedule, now);
    else schedule.nextRunAt = nextRunAt(schedule, now);
    return true;
  }
  if (schedule.nextRunAt > now) return false;
  enqueueScheduleRun(store, schedule, now);
  return true;
}

/** One scheduler pass: enqueue due schedules, prune old queue items, pump idle workspaces. */
export function schedulerTick({ now = Date.now() } = {}) {
  const store = readSchedulerStore(now);
  let changed = false;
  for (const schedule of store.schedules) {
    if (advanceDueSchedule(store, schedule, now)) changed = true;
  }
  if (pruneSchedulerQueue(store, now)) changed = true;
  if (changed) writeSchedulerStore(store, now);
  try { goalsTick(now); } catch (e) { logCatch("goals:schedulerTick", e); }
  schedulerRuntime.tickAt = now;
  const ids = new Set([
    ...store.schedules.filter((s) => s.enabled).map((s) => s.workspaceId),
    ...store.queue.filter((q) => q.status === "queued").map((q) => q.workspaceId),
  ]);
  for (const id of ids) void pumpWorkspaceQueue(ws(id)).catch((e) => { logCatch("b1:schedulerTick", e); });
  return store;
}

/** Boots the background tick (disabled in tests with WINKIT_DISABLE_SCHEDULER=1). */
export function schedulerBoot({ tickMs = SCHEDULER_TICK_MS } = {}) {
  if (process.env.WINKIT_DISABLE_SCHEDULER === "1") return null;
  if (schedulerRuntime.timer) return schedulerRuntime.timer;
  const tick = () => {
    try { schedulerTick(); } catch (e) { logCatch("b2:tick", e); }
  };
  tick();
  schedulerRuntime.timer = setInterval(tick, Math.max(1000, Number(tickMs) || SCHEDULER_TICK_MS));
  schedulerRuntime.timer.unref();
  return schedulerRuntime.timer;
}

/* ── recurring pump: template recurring tasks -> scheduler queue ──
 * Tasks persist in ~/.winkit/recurring.json; due tasks enqueue through
 * the durable scheduler queue (same caps/pause-all), finish states are
 * polled back, and done/failed/uncertain notifications send only when
 * WINKIT_NOTIFY_* config is present (default off). Pump runs unless
 * WINKIT_RECURRING=off; with no tasks it is a no-op. */
export const RECURRING_FILE = path.join(HOME, "recurring.json");
const recurringDedupe = createDedupeStore();
let recurringPumpInstance = null;
export function recurringPump() {
  if (recurringPumpInstance) return recurringPumpInstance;
  const notifyConfig = notifySenderConfig();
  recurringPumpInstance = createRecurringPump({
    load: () => loadRecurringStoreFile(RECURRING_FILE),
    save: (store) => saveRecurringStoreFile(RECURRING_FILE, store),
    enqueue: (task) => {
      const workspaceId = task.workspaceId || "default";
      const item = updateSchedulerStore((store) => enqueueScheduleRun(store, {
        id: "s-recurring-" + task.id.replace(/[^A-Za-z0-9-]/g, "-").slice(0, 40),
        workspaceId, prompt: task.prompt, name: task.title, tier: "grunt",
      }, Date.now(), { advance: false }));
      if (!item) return null;
      void pumpWorkspaceQueue(ws(workspaceId)).catch((e) => { logCatch("recurring:pumpWorkspaceQueue", e); });
      return item.id;
    },
    pollRun: (queueId) => {
      const item = readSchedulerStore().queue.find((q) => q.id === queueId);
      return item ? item.status : null;
    },
    notify: notifySenderEnabled(notifyConfig)
      ? (event) => sendNotification(event, { config: notifyConfig, dedupe: recurringDedupe })
      : null,
  });
  return recurringPumpInstance;
}
export function recurringBoot() {
  if (process.env.WINKIT_RECURRING === "off" || process.env.WINKIT_DISABLE_SCHEDULER === "1") return null;
  try { return recurringPump().start(SCHEDULER_TICK_MS); }
  catch { return null; } // corrupt store fails closed; routes surface the error
}

/* ───────────────────────── goals, tracking & reminders ─────────────────────────
 * Durable personal-agent-OS state persisted to ~/.winkit/goals.json (atomic
 * writes, survives daemon restart): goals with subgoals/activity/links,
 * tracked commitments with due dates, one-off/recurring reminders, and
 * agent-proposed goal updates that apply only on user approval. Due
 * reminders surface in the web app; deliverViaAgent reminders also enqueue
 * a runner job (caps/pause-all still gate the queue). No secrets stored.
 */

export const GOALS_FILE = path.join(HOME, "goals.json");
export const GOALS_VERSION = 1;
const GOALS_ID_RE = /^[a-z]-[a-z0-9]{6,32}$/;
const goalsId = (prefix) => prefix + "-" + crypto.randomBytes(6).toString("hex");
const gStr = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const gNum = (v, fb) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fb);
const gOptNum = (v) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const gIdList = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === "string" && x).map((x) => x.slice(0, 120)))].slice(0, 100);
const gPick = (v, allowed, fb) => (allowed.includes(String(v)) ? String(v) : fb);

export function normalizeRecurrence(raw) {
  if (!raw || typeof raw !== "object" || !["day", "week", "month"].includes(String(raw.every))) return null;
  return { every: String(raw.every), interval: Math.max(1, Math.min(52, Math.round(Number(raw.interval) || 1))) };
}

/** Defensive rebuild of the persisted store: corrupt entries are dropped. */
export function normalizeGoalsStore(raw, now = Date.now()) {
  const store = { version: GOALS_VERSION, goals: [], tracked: [], reminders: [], proposals: [], updatedAt: now };
  if (!raw || typeof raw !== "object") return store;
  const seen = new Set();
  const take = (id) => {
    const s = String(id ?? "");
    if (!GOALS_ID_RE.test(s) || seen.has(s)) return null;
    seen.add(s);
    return s;
  };
  for (const g of Array.isArray(raw.goals) ? raw.goals : []) {
    if (!g || typeof g !== "object" || !isValidWorkspaceId(g.workspaceId)) continue;
    const id = take(g.id);
    const title = gStr(g.title, 200).trim();
    if (!id || !title) continue;
    const links = g.links && typeof g.links === "object" ? g.links : {};
    store.goals.push({
      id, workspaceId: g.workspaceId, title, description: gStr(g.description, 4000),
      status: gPick(g.status, ["active", "completed", "archived"], "active"),
      parentId: typeof g.parentId === "string" && GOALS_ID_RE.test(g.parentId) ? g.parentId : null,
      inContext: g.inContext !== false,
      activity: (Array.isArray(g.activity) ? g.activity : []).slice(-200).flatMap((a) => {
        if (!a || typeof a !== "object" || !gStr(a.text, 2000).trim()) return [];
        return [{
          id: typeof a.id === "string" && GOALS_ID_RE.test(a.id) ? a.id : goalsId("a"),
          kind: gPick(a.kind, ["progress", "setback", "decision", "note"], "note"),
          text: gStr(a.text, 2000).trim(), at: gNum(a.at, now),
          runId: typeof a.runId === "string" ? a.runId.slice(0, 120) : null,
          jobId: typeof a.jobId === "string" ? a.jobId.slice(0, 120) : null,
        }];
      }),
      links: { runs: gIdList(links.runs), jobs: gIdList(links.jobs), memories: gIdList(links.memories) },
      createdAt: gNum(g.createdAt, now), updatedAt: gNum(g.updatedAt, now), completedAt: gOptNum(g.completedAt),
    });
  }
  const goalIds = new Set(store.goals.map((g) => g.id));
  for (const g of store.goals) if (!g.parentId || g.parentId === g.id || !goalIds.has(g.parentId)) g.parentId = null;
  for (const t of Array.isArray(raw.tracked) ? raw.tracked : []) {
    if (!t || typeof t !== "object" || !isValidWorkspaceId(t.workspaceId)) continue;
    const id = take(t.id);
    const title = gStr(t.title, 200).trim();
    if (!id || !title) continue;
    store.tracked.push({
      id, workspaceId: t.workspaceId,
      kind: gPick(t.kind, ["reservation", "delivery", "reminder", "project", "other"], "other"),
      title, detail: gStr(t.detail, 2000),
      status: gPick(t.status, ["open", "waiting", "done", "cancelled"], "open"),
      dueAt: gOptNum(t.dueAt),
      goalId: typeof t.goalId === "string" && goalIds.has(t.goalId) ? t.goalId : null,
      createdAt: gNum(t.createdAt, now), updatedAt: gNum(t.updatedAt, now), closedAt: gOptNum(t.closedAt),
    });
  }
  for (const r of Array.isArray(raw.reminders) ? raw.reminders : []) {
    if (!r || typeof r !== "object" || !isValidWorkspaceId(r.workspaceId)) continue;
    const id = take(r.id);
    const title = gStr(r.title, 200).trim();
    const dueAt = gOptNum(r.dueAt);
    if (!id || !title || !dueAt) continue;
    store.reminders.push({
      id, workspaceId: r.workspaceId, title, detail: gStr(r.detail, 2000), dueAt,
      recurrence: normalizeRecurrence(r.recurrence),
      status: gPick(r.status, ["pending", "delivered", "snoozed", "completed", "cancelled"], "pending"),
      goalId: typeof r.goalId === "string" && goalIds.has(r.goalId) ? r.goalId : null,
      deliverViaAgent: r.deliverViaAgent === true,
      deliveredAt: gOptNum(r.deliveredAt), snoozedUntil: gOptNum(r.snoozedUntil),
      deliveries: Math.max(0, Math.round(Number(r.deliveries) || 0)),
      lastJobId: typeof r.lastJobId === "string" ? r.lastJobId.slice(0, 120) : null,
      createdAt: gNum(r.createdAt, now), updatedAt: gNum(r.updatedAt, now),
    });
  }
  for (const p of Array.isArray(raw.proposals) ? raw.proposals : []) {
    if (!p || typeof p !== "object" || !isValidWorkspaceId(p.workspaceId)) continue;
    const id = take(p.id);
    const title = gStr(p.title, 200).trim();
    if (!id || !title) continue;
    store.proposals.push({
      id, workspaceId: p.workspaceId,
      goalId: typeof p.goalId === "string" && goalIds.has(p.goalId) ? p.goalId : null,
      kind: gPick(p.kind, ["activity", "complete", "create", "subgoal"], "activity"),
      title, text: gStr(p.text, 2000),
      activityKind: gPick(p.activityKind, ["progress", "setback", "decision", "note"], "progress"),
      runId: typeof p.runId === "string" ? p.runId.slice(0, 120) : null,
      jobId: typeof p.jobId === "string" ? p.jobId.slice(0, 120) : null,
      status: gPick(p.status, ["pending", "approved", "rejected"], "pending"),
      createdAt: gNum(p.createdAt, now), decidedAt: gOptNum(p.decidedAt),
    });
  }
  store.updatedAt = gNum(raw.updatedAt, now);
  return store;
}

function readGoalsStore(now = Date.now()) {
  return normalizeGoalsStore(readJsonFile(GOALS_FILE), now);
}
function writeGoalsStore(store, now = Date.now()) {
  ensurePrivateDir(HOME);
  store.version = GOALS_VERSION;
  store.updatedAt = now;
  atomicWrite(GOALS_FILE, JSON.stringify(store, null, 2));
}
function updateGoalsStore(fn) {
  const store = readGoalsStore();
  const out = fn(store);
  writeGoalsStore(store);
  return out;
}

export function goalsAttention(store, workspaceId, now = Date.now()) {
  const out = [];
  for (const p of store.proposals)
    if (p.workspaceId === workspaceId && p.status === "pending") out.push({ kind: "proposal", id: p.id, title: p.title, at: p.createdAt });
  for (const r of store.reminders) {
    if (r.workspaceId !== workspaceId) continue;
    const due = r.status === "snoozed" && r.snoozedUntil ? r.snoozedUntil : r.dueAt;
    if (r.status === "delivered") out.push({ kind: "reminder", id: r.id, title: r.title, at: r.deliveredAt ?? r.dueAt });
    else if ((r.status === "pending" || r.status === "snoozed") && due <= now) out.push({ kind: "reminder", id: r.id, title: r.title, at: due });
  }
  for (const t of store.tracked) {
    if (t.workspaceId !== workspaceId || !["open", "waiting"].includes(t.status) || t.dueAt == null) continue;
    if (t.dueAt < now) out.push({ kind: "overdue", id: t.id, title: t.title, at: t.dueAt });
    else if (t.dueAt - now < 48 * 3600_000) out.push({ kind: "due-soon", id: t.id, title: t.title, at: t.dueAt });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function goalsSnapshot(store, workspaceId, now = Date.now()) {
  const mine = (xs) => xs.filter((x) => x.workspaceId === workspaceId);
  return {
    version: GOALS_VERSION, now, updatedAt: store.updatedAt,
    goals: mine(store.goals), tracked: mine(store.tracked),
    reminders: mine(store.reminders), proposals: mine(store.proposals),
    attention: goalsAttention(store, workspaceId, now),
  };
}

function requireTitle(input) {
  const title = gStr(input && input.title, 200).trim();
  if (!title) throw new HttpError(400, "title is required");
  return title;
}
function findGoal(store, workspaceId, id) {
  const goal = store.goals.find((g) => g.id === id && g.workspaceId === workspaceId);
  if (!goal) throw new HttpError(404, "goal not found");
  return goal;
}

export function createGoal(workspaceId, input = {}, now = Date.now()) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  const title = requireTitle(input);
  return updateGoalsStore((store) => {
    const parentId = input.parentId ? findGoal(store, workspaceId, String(input.parentId)).id : null;
    const goal = {
      id: goalsId("g"), workspaceId, title, description: gStr(input.description, 4000),
      status: "active", parentId, inContext: input.inContext !== false, activity: [],
      links: { runs: gIdList(input.links && input.links.runs), jobs: gIdList(input.links && input.links.jobs), memories: gIdList(input.links && input.links.memories) },
      createdAt: now, updatedAt: now, completedAt: null,
    };
    store.goals.push(goal);
    return goal;
  });
}

export function updateGoal(workspaceId, id, patch = {}, now = Date.now()) {
  return updateGoalsStore((store) => {
    const goal = findGoal(store, workspaceId, id);
    if (patch.title !== undefined) goal.title = requireTitle(patch);
    if (patch.description !== undefined) goal.description = gStr(patch.description, 4000);
    if (patch.inContext !== undefined) goal.inContext = patch.inContext === true;
    if (patch.status !== undefined) {
      goal.status = gPick(patch.status, ["active", "completed", "archived"], goal.status);
      goal.completedAt = goal.status === "completed" ? goal.completedAt ?? now : null;
    }
    if (patch.parentId !== undefined)
      goal.parentId = patch.parentId && patch.parentId !== goal.id ? findGoal(store, workspaceId, String(patch.parentId)).id : null;
    if (patch.links && typeof patch.links === "object")
      goal.links = { runs: gIdList(patch.links.runs), jobs: gIdList(patch.links.jobs), memories: gIdList(patch.links.memories) };
    goal.updatedAt = now;
    return goal;
  });
}

export function deleteGoal(workspaceId, id) {
  return updateGoalsStore((store) => {
    findGoal(store, workspaceId, id);
    store.goals = store.goals.filter((g) => g.id !== id);
    for (const g of store.goals) if (g.parentId === id) g.parentId = null;
    for (const t of store.tracked) if (t.goalId === id) t.goalId = null;
    for (const r of store.reminders) if (r.goalId === id) r.goalId = null;
    return { ok: true };
  });
}

export function logGoalActivity(workspaceId, id, input = {}, now = Date.now()) {
  const text = gStr(input.text, 2000).trim();
  if (!text) throw new HttpError(400, "text is required");
  return updateGoalsStore((store) => {
    const goal = findGoal(store, workspaceId, id);
    const entry = {
      id: goalsId("a"), kind: gPick(input.kind, ["progress", "setback", "decision", "note"], "note"),
      text, at: now,
      runId: typeof input.runId === "string" ? input.runId.slice(0, 120) : null,
      jobId: typeof input.jobId === "string" ? input.jobId.slice(0, 120) : null,
    };
    goal.activity.push(entry);
    goal.activity = goal.activity.slice(-200);
    if (entry.runId && !goal.links.runs.includes(entry.runId)) goal.links.runs.push(entry.runId);
    if (entry.jobId && !goal.links.jobs.includes(entry.jobId)) goal.links.jobs.push(entry.jobId);
    goal.updatedAt = now;
    return entry;
  });
}

export function createTracked(workspaceId, input = {}, now = Date.now()) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  const title = requireTitle(input);
  return updateGoalsStore((store) => {
    const item = {
      id: goalsId("t"), workspaceId,
      kind: gPick(input.kind, ["reservation", "delivery", "reminder", "project", "other"], "other"),
      title, detail: gStr(input.detail, 2000), status: "open",
      dueAt: gOptNum(input.dueAt),
      goalId: input.goalId ? findGoal(store, workspaceId, String(input.goalId)).id : null,
      createdAt: now, updatedAt: now, closedAt: null,
    };
    store.tracked.push(item);
    return item;
  });
}

export function updateTracked(workspaceId, id, patch = {}, now = Date.now()) {
  return updateGoalsStore((store) => {
    const item = store.tracked.find((t) => t.id === id && t.workspaceId === workspaceId);
    if (!item) throw new HttpError(404, "tracked item not found");
    if (patch.title !== undefined) item.title = requireTitle(patch);
    if (patch.detail !== undefined) item.detail = gStr(patch.detail, 2000);
    if (patch.kind !== undefined) item.kind = gPick(patch.kind, ["reservation", "delivery", "reminder", "project", "other"], item.kind);
    if (patch.dueAt !== undefined) item.dueAt = gOptNum(patch.dueAt);
    if (patch.goalId !== undefined) item.goalId = patch.goalId ? findGoal(store, workspaceId, String(patch.goalId)).id : null;
    if (patch.status !== undefined) {
      item.status = gPick(patch.status, ["open", "waiting", "done", "cancelled"], item.status);
      item.closedAt = ["done", "cancelled"].includes(item.status) ? item.closedAt ?? now : null;
    }
    item.updatedAt = now;
    return item;
  });
}

export function deleteTracked(workspaceId, id) {
  return updateGoalsStore((store) => {
    if (!store.tracked.some((t) => t.id === id && t.workspaceId === workspaceId)) throw new HttpError(404, "tracked item not found");
    store.tracked = store.tracked.filter((t) => t.id !== id);
    return { ok: true };
  });
}

export function createReminder(workspaceId, input = {}, now = Date.now()) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  const title = requireTitle(input);
  const dueAt = gOptNum(input.dueAt);
  if (!dueAt) throw new HttpError(400, "dueAt is required");
  return updateGoalsStore((store) => {
    const reminder = {
      id: goalsId("r"), workspaceId, title, detail: gStr(input.detail, 2000), dueAt,
      recurrence: normalizeRecurrence(input.recurrence), status: "pending",
      goalId: input.goalId ? findGoal(store, workspaceId, String(input.goalId)).id : null,
      deliverViaAgent: input.deliverViaAgent === true,
      deliveredAt: null, snoozedUntil: null, deliveries: 0, lastJobId: null,
      createdAt: now, updatedAt: now,
    };
    store.reminders.push(reminder);
    return reminder;
  });
}

export function actReminder(workspaceId, id, action, input = {}, now = Date.now()) {
  return updateGoalsStore((store) => {
    const r = store.reminders.find((x) => x.id === id && x.workspaceId === workspaceId);
    if (!r) throw new HttpError(404, "reminder not found");
    if (action === "snooze") {
      const ms = Math.max(60_000, Math.min(30 * 24 * 3600_000, Number(input.snoozeMs) || 3600_000));
      r.status = "snoozed";
      r.snoozedUntil = now + ms;
    } else if (action === "complete") {
      r.status = "completed";
      r.snoozedUntil = null;
    } else if (action === "cancel") {
      r.status = "cancelled";
      r.snoozedUntil = null;
    } else throw new HttpError(400, "unknown reminder action");
    r.updatedAt = now;
    return r;
  });
}

export function deleteReminder(workspaceId, id) {
  return updateGoalsStore((store) => {
    if (!store.reminders.some((r) => r.id === id && r.workspaceId === workspaceId)) throw new HttpError(404, "reminder not found");
    store.reminders = store.reminders.filter((r) => r.id !== id);
    return { ok: true };
  });
}

/** Agent-proposed goal update; nothing applies until the user approves. */
export function createGoalProposal(workspaceId, input = {}, now = Date.now()) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  const title = requireTitle(input);
  return updateGoalsStore((store) => {
    const kind = gPick(input.kind, ["activity", "complete", "create", "subgoal"], "activity");
    const goalId = kind === "create" ? null : findGoal(store, workspaceId, String(input.goalId || "")).id;
    const proposal = {
      id: goalsId("p"), workspaceId, goalId, kind, title, text: gStr(input.text, 2000),
      activityKind: gPick(input.activityKind, ["progress", "setback", "decision", "note"], "progress"),
      runId: typeof input.runId === "string" ? input.runId.slice(0, 120) : null,
      jobId: typeof input.jobId === "string" ? input.jobId.slice(0, 120) : null,
      status: "pending", createdAt: now, decidedAt: null,
    };
    store.proposals.push(proposal);
    return proposal;
  });
}

export function decideGoalProposal(workspaceId, id, approve, now = Date.now()) {
  return updateGoalsStore((store) => {
    const proposal = store.proposals.find((p) => p.id === id && p.workspaceId === workspaceId);
    if (!proposal) throw new HttpError(404, "proposal not found");
    if (proposal.status !== "pending") throw new HttpError(409, "proposal already decided");
    proposal.status = approve ? "approved" : "rejected";
    proposal.decidedAt = now;
    if (!approve) return { proposal, goal: null };
    const mkGoal = (parentId) => {
      const goal = {
        id: goalsId("g"), workspaceId, title: proposal.title, description: proposal.text,
        status: "active", parentId, inContext: true, activity: [],
        links: { runs: proposal.runId ? [proposal.runId] : [], jobs: proposal.jobId ? [proposal.jobId] : [], memories: [] },
        createdAt: now, updatedAt: now, completedAt: null,
      };
      store.goals.push(goal);
      return goal;
    };
    if (proposal.kind === "create") return { proposal, goal: mkGoal(null) };
    const goal = findGoal(store, workspaceId, proposal.goalId);
    if (proposal.kind === "subgoal") return { proposal, goal: mkGoal(goal.id) };
    goal.activity.push({
      id: goalsId("a"), kind: proposal.activityKind, text: proposal.text || proposal.title,
      at: now, runId: proposal.runId, jobId: proposal.jobId,
    });
    if (proposal.runId && !goal.links.runs.includes(proposal.runId)) goal.links.runs.push(proposal.runId);
    if (proposal.jobId && !goal.links.jobs.includes(proposal.jobId)) goal.links.jobs.push(proposal.jobId);
    if (proposal.kind === "complete") {
      goal.status = "completed";
      goal.completedAt = now;
    }
    goal.updatedAt = now;
    return { proposal, goal };
  });
}

/** Replace one workspace's goals state from an export; other workspaces untouched. */
export function importGoals(workspaceId, data, now = Date.now()) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  let raw = data;
  if (typeof data === "string") {
    try { raw = JSON.parse(data); } catch { throw new HttpError(400, "import is not valid JSON"); }
  }
  if (!raw || typeof raw !== "object" || (!Array.isArray(raw.goals) && !Array.isArray(raw.tracked) && !Array.isArray(raw.reminders)))
    throw new HttpError(400, "not a Winkit goals export");
  const incoming = normalizeGoalsStore(raw, now);
  return updateGoalsStore((store) => {
    const keep = (xs) => xs.filter((x) => x.workspaceId !== workspaceId);
    const mine = (xs) => xs.map((x) => ({ ...x, workspaceId }));
    store.goals = [...keep(store.goals), ...mine(incoming.goals)];
    store.tracked = [...keep(store.tracked), ...mine(incoming.tracked)];
    store.reminders = [...keep(store.reminders), ...mine(incoming.reminders)];
    store.proposals = [...keep(store.proposals), ...mine(incoming.proposals)];
    return goalsSnapshot(store, workspaceId, now);
  });
}

export function nextReminderAt(recurrence, from) {
  if (!recurrence) return null;
  const d = new Date(from);
  if (recurrence.every === "day") d.setDate(d.getDate() + recurrence.interval);
  else if (recurrence.every === "week") d.setDate(d.getDate() + 7 * recurrence.interval);
  else {
    // Clamp to the target month's last day: Jan 31 + 1 month is Feb 28,
    // not Mar 3 (plain setMonth overflows and silently skips February).
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + recurrence.interval);
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, lastDay));
  }
  return d.getTime();
}

/**
 * Fire due reminders: mark delivered (recurring advance past missed
 * occurrences), and enqueue a runner job for deliverViaAgent ones so the
 * agent surfaces them even with no browser open. Called from schedulerTick.
 */
export function goalsTick(now = Date.now()) {
  const store = readGoalsStore(now);
  const fired = [];
  for (const r of store.reminders) {
    const due = r.status === "snoozed" && r.snoozedUntil ? r.snoozedUntil : r.dueAt;
    if (!["pending", "snoozed"].includes(r.status) || due > now) continue;
    r.deliveries += 1;
    r.deliveredAt = now;
    r.updatedAt = now;
    fired.push(r);
    if (r.recurrence) {
      let next = nextReminderAt(r.recurrence, r.dueAt);
      while (next != null && next <= now) next = nextReminderAt(r.recurrence, next);
      if (next != null) r.dueAt = next;
      r.status = "pending";
    } else {
      r.status = "delivered";
    }
    r.snoozedUntil = null;
  }
  if (!fired.length) return fired;
  writeGoalsStore(store, now);
  for (const r of fired) {
    if (!r.deliverViaAgent) continue;
    try {
      const job = enqueueManualRun(r.workspaceId, {
        kind: "one-off",
        prompt: `Reminder due: ${r.title}${r.detail ? `\n${r.detail}` : ""}\nSurface this reminder to the user and help with anything it needs. Do not invent details beyond the reminder text.`,
      }, now);
      updateGoalsStore((s) => {
        const cur = s.reminders.find((x) => x.id === r.id);
        if (cur) cur.lastJobId = job.id;
      });
      void pumpWorkspaceQueue(ws(r.workspaceId)).catch((e) => { logCatch("goals:pumpWorkspaceQueue", e); });
    } catch (e) { logCatch("goals:deliverViaAgent", e); }
  }
  return fired;
}

/* ───────────────────────── 04: universal VM control, LoopGuard, HITL, plugins, contexts ───────────────────────── */

const VM_FILES = ["winkit_daemon.py", "computer-mcp.cjs", "browser-mcp.cjs", "plugins-mcp.cjs", "contexts-mcp.cjs", "library-mcp.cjs", "models-mcp.cjs", "pretool-hook.cjs"];
const VM_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vm");
export const EMBEDDED_VM_FILES = {"winkit_daemon.py":"#!/usr/bin/env python3\n\"\"\"Winkit persistent VM control daemon (docs/notes/04).\n\nListens on the Unix socket /run/winkit/vm.sock and serves newline-delimited JSON requests\nfrom the computer-mcp.cjs shim: {\"id\", \"method\", \"params\"} -> {\"id\", \"result\"} | {\"id\", \"error\"}.\n\n- Capture: mss (X11 shared memory) encoded as WebP; falls back to Pillow ImageGrab, then scrot.\n- Input: persistent python-xlib XTest; falls back to xdotool when python-xlib is unavailable.\n- Coordinates: integer 0..1000 grid on both axes, mapped with round(n / 1000 * (size - 1)).\n- Settle: 50 ms frame-diff polling until diff < 0.25% or a 450 ms cap.\n- Verification: full_diff_pct and 120x80 roi_diff_pct, VERIFY_WARN on zero delta.\n- SoM: AT-SPI2 walk with a 200 ms deadline, depth <= 12, <= 120 nodes, numbered overlay.\n- HITL: refuses input while /run/winkit/hitl.lock exists.\n\"\"\"\nimport base64\nimport io\nimport json\nimport os\nimport shutil\nimport socket\nimport socketserver\nimport subprocess\nimport sys\nimport threading\nimport time\n\nSOCKET_PATH = os.environ.get(\"WINKIT_VM_SOCK\", \"/run/winkit/vm.sock\")\nHITL_LOCK = os.environ.get(\"WINKIT_HITL_LOCK\", \"/run/winkit/hitl.lock\")\nDISPLAY = os.environ.get(\"DISPLAY\", \":1\")\nSETTLE_INTERVAL_S = 0.05\nSETTLE_CAP_S = 0.45\nSETTLE_DIFF_PCT = 0.25\nMAX_BATCH = 8\nSOM_DEADLINE_S = 0.2\nSOM_MAX_DEPTH = 12\nSOM_MAX_NODES = 120\nDIFF_THRESHOLD = 24\n# SceneV1 perception (Astra Worker 03): OCR is a bounded, optional fallback.\nOCR_TIMEOUT_S = 1.5\nOCR_CACHE_MAX = 32\nOCR_MIN_CONFIDENCE = 40\n\nINPUT_ACTIONS = {\"move\", \"click\", \"double_click\", \"right_click\", \"middle_click\", \"drag\", \"type\", \"paste\", \"key\", \"scroll\"}\nACTIONS = INPUT_ACTIONS | {\"screenshot\", \"wait\"}\n\nKEYMAP = {\n    \"enter\": \"Return\", \"return\": \"Return\", \"esc\": \"Escape\", \"escape\": \"Escape\", \"backspace\": \"BackSpace\",\n    \"tab\": \"Tab\", \"space\": \"space\", \"delete\": \"Delete\", \"del\": \"Delete\", \"up\": \"Up\", \"down\": \"Down\",\n    \"left\": \"Left\", \"right\": \"Right\", \"home\": \"Home\", \"end\": \"End\", \"pageup\": \"Prior\", \"page_up\": \"Prior\",\n    \"pagedown\": \"Next\", \"page_down\": \"Next\", \"ctrl\": \"Control_L\", \"control\": \"Control_L\", \"cmd\": \"Super_L\",\n    \"command\": \"Super_L\", \"meta\": \"Super_L\", \"win\": \"Super_L\", \"super\": \"Super_L\", \"alt\": \"Alt_L\",\n    \"option\": \"Alt_L\", \"shift\": \"Shift_L\",\n}\n\n\nHITL_STALE_MS = 10 * 60 * 1000\n\n\ndef _pid_alive(pid):\n    try:\n        os.kill(int(pid), 0)\n        return True\n    except ProcessLookupError:\n        return False\n    except PermissionError:\n        return True\n    except Exception:\n        return True\n\n\ndef hitl_locked():\n    \"\"\"True while a human holds the desktop. A lock older than 10 minutes is stale once either its\n    recorded owner PID is gone (same PID namespace) or the host daemon stopped refreshing its\n    heartbeat (host.alive, touched every few seconds by the host daemon). Stale locks are removed.\"\"\"\n    if not os.path.exists(HITL_LOCK):\n        return False\n    try:\n        with open(HITL_LOCK, \"r\", encoding=\"utf-8\") as f:\n            lock = json.loads(f.read() or \"{}\")\n    except Exception:\n        lock = {}\n    if not isinstance(lock, dict):\n        lock = {}\n    ts = lock.get(\"ts\")\n    if not isinstance(ts, (int, float)):\n        try:\n            ts = os.path.getmtime(HITL_LOCK) * 1000.0\n        except OSError:\n            return False\n    if time.time() * 1000.0 - ts <= HITL_STALE_MS:\n        return True\n    # The lock is written by the host daemon, whose PID lives in another PID namespace, so the host\n    # refreshes /run/winkit/host.alive; a heartbeat older than 10 minutes means that daemon is gone.\n    pid = lock.get(\"pid\")\n    if lock.get(\"pidNs\") == \"host\":\n        heartbeat = os.path.join(os.path.dirname(HITL_LOCK) or \".\", \"host.alive\")\n        try:\n            stale = time.time() - os.path.getmtime(heartbeat) > HITL_STALE_MS / 1000.0\n        except OSError:\n            stale = False  # no heartbeat yet: leave recovery to the host daemon\n    else:\n        stale = isinstance(pid, int) and not _pid_alive(pid)\n    if stale:\n        try:\n            os.unlink(HITL_LOCK)\n        except OSError:\n            pass\n        return False\n    return True\n\n\nclass ControlError(Exception):\n    def __init__(self, message, code=\"error\"):\n        super().__init__(message)\n        self.code = code\n\n\ndef normalize_to_pixel(n, size):\n    \"\"\"Map a 0..1000 normalized coordinate onto a 0..size-1 pixel index.\"\"\"\n    if size <= 1:\n        return 0\n    try:\n        v = float(n)\n    except (TypeError, ValueError):\n        raise ControlError(\"coordinate must be a number\", \"bad_request\")\n    if v != v:\n        raise ControlError(\"coordinate must be a number\", \"bad_request\")\n    v = max(0.0, min(1000.0, v))\n    return int(round(v / 1000.0 * (size - 1)))\n\n\ndef _gray_small(img, w, h):\n    return img.convert(\"L\").resize((w, h))\n\n\ndef frame_diff_pct(a, b, roi=None):\n    \"\"\"Percentage (0..100) of sampled pixels whose luminance changed by more than DIFF_THRESHOLD.\"\"\"\n    if a is None or b is None:\n        return 100.0\n    if roi:\n        a = a.crop(roi)\n        b = b.crop(roi)\n    if a.size != b.size:\n        b = b.resize(a.size)\n    ga = _gray_small(a, 160, 100)\n    gb = _gray_small(b, 160, 100)\n    pa = ga.tobytes()\n    pb = gb.tobytes()\n    changed = sum(1 for x, y in zip(pa, pb) if abs(x - y) > DIFF_THRESHOLD)\n    return round(changed * 100.0 / max(1, len(pa)), 3)\n\n\ndef roi_around(img, points, radius=60):\n    pts = [p for p in points if p is not None]\n    if not pts:\n        return None\n    xs = [p[0] for p in pts]\n    ys = [p[1] for p in pts]\n    w, h = img.size\n    return (max(0, min(xs) - radius), max(0, min(ys) - radius), min(w, max(xs) + radius), min(h, max(ys) + radius))\n\n\ndef dhash(img):\n    g = _gray_small(img, 9, 8)\n    px = list(g.tobytes())\n    bits = 0\n    for row in range(8):\n        for col in range(8):\n            bits = (bits << 1) | (1 if px[row * 9 + col] > px[row * 9 + col + 1] else 0)\n    return \"%016x\" % bits\n\n\nclass Capture:\n    def __init__(self):\n        self.backend = None\n        self._mss = None\n\n    def grab(self):\n        from PIL import Image\n        if os.environ.get(\"WINKIT_FAKE_CAPTURE\"):\n            # Deterministic frame for tests that have no X display: a marker moves every grab so\n            # settle/verification can assert real diffs without touching the desktop.\n            from PIL import ImageDraw\n            self.backend = \"fake\"\n            self._fake_n = getattr(self, \"_fake_n\", 0) + 1\n            img = Image.new(\"RGB\", (320, 200), (10, 12, 16))\n            x = 20 + (self._fake_n * 7) % 280\n            ImageDraw.Draw(img).rectangle([x, 80, x + 12, 92], fill=(90, 220, 190))\n            return img\n        if self.backend in (None, \"mss\"):\n            try:\n                import mss\n                if self._mss is None:\n                    self._mss = mss.mss()\n                mon = self._mss.monitors[1] if len(self._mss.monitors) > 1 else self._mss.monitors[0]\n                raw = self._mss.grab(mon)\n                self.backend = \"mss\"\n                return Image.frombytes(\"RGB\", raw.size, raw.bgra, \"raw\", \"BGRX\")\n            except Exception:\n                self.backend = \"pil\"\n        if self.backend == \"pil\":\n            try:\n                from PIL import ImageGrab\n                img = ImageGrab.grab(xdisplay=DISPLAY)\n                return img.convert(\"RGB\")\n            except Exception:\n                self.backend = \"scrot\"\n        path = \"/tmp/winkit-shot.png\"\n        subprocess.run([\"scrot\", \"-o\", path], env=dict(os.environ, DISPLAY=DISPLAY), timeout=10, check=True)\n        return Image.open(path).convert(\"RGB\")\n\n    @staticmethod\n    def encode(img, quality=72, roi=None):\n        if roi:\n            img = img.crop(roi)\n        buf = io.BytesIO()\n        try:\n            img.save(buf, format=\"WEBP\", quality=int(quality))\n            return base64.b64encode(buf.getvalue()).decode(\"ascii\"), \"image/webp\"\n        except Exception:\n            buf = io.BytesIO()\n            img.save(buf, format=\"PNG\")\n            return base64.b64encode(buf.getvalue()).decode(\"ascii\"), \"image/png\"\n\n\nclass XTestInput:\n    name = \"xtest\"\n\n    def __init__(self):\n        from Xlib import X, display\n        from Xlib.ext import xtest\n        self.X = X\n        self.xtest = xtest\n        self.d = display.Display(DISPLAY)\n\n    def sync(self):\n        self.d.sync()\n\n    def move(self, x, y):\n        self.xtest.fake_input(self.d, self.X.MotionNotify, x=int(x), y=int(y))\n        self.sync()\n\n    def button(self, b, press):\n        self.xtest.fake_input(self.d, self.X.ButtonPress if press else self.X.ButtonRelease, b)\n        self.sync()\n\n    def click(self, b, count=1):\n        for i in range(count):\n            self.button(b, True)\n            self.button(b, False)\n            if i + 1 < count:\n                time.sleep(0.08)\n\n    def keysym(self, name):\n        from Xlib import XK\n        ks = XK.string_to_keysym(name)\n        if ks == 0 and len(name) == 1:\n            ks = ord(name)\n        return ks\n\n    def keycode(self, name):\n        ks = self.keysym(name)\n        return self.d.keysym_to_keycode(ks) if ks else 0\n\n    def key(self, code, press):\n        self.xtest.fake_input(self.d, self.X.KeyPress if press else self.X.KeyRelease, code)\n        self.sync()\n\n    def combo(self, combo):\n        parts = [p.strip() for p in str(combo).split(\"+\") if p.strip()]\n        codes = []\n        for p in parts:\n            mapped = KEYMAP.get(p.lower(), p)\n            code = self.keycode(mapped)\n            if not code and len(mapped) == 1:\n                code = self.keycode(mapped.lower())\n            if not code:\n                raise ControlError(\"unknown key \" + p, \"bad_request\")\n            codes.append(code)\n        try:\n            for c in codes:\n                self.key(c, True)\n        finally:\n            for c in reversed(codes):\n                try:\n                    self.key(c, False)\n                except Exception:\n                    pass\n\n    def release_all(self):\n        # Best-effort cleanup: no held button/key may survive an interrupted gesture.\n        for b in (1, 2, 3):\n            try:\n                self.button(b, False)\n            except Exception:\n                pass\n        for name in (\"Shift_L\", \"Control_L\", \"Alt_L\", \"Super_L\"):\n            try:\n                code = self.keycode(name)\n                if code:\n                    self.key(code, False)\n            except Exception:\n                pass\n\n    def type_text(self, text):\n        shift = self.keycode(\"Shift_L\")\n        for ch in str(text):\n            if ch == \"\\n\":\n                self.combo(\"Return\")\n                continue\n            if ch == \"\\t\":\n                self.combo(\"Tab\")\n                continue\n            ks = self.keysym(ch)\n            if ks == 0:\n                continue\n            code = self.d.keysym_to_keycode(ks)\n            if not code:\n                continue\n            needs_shift = self.d.keycode_to_keysym(code, 0) != ks\n            if needs_shift:\n                self.key(shift, True)\n            self.key(code, True)\n            self.key(code, False)\n            if needs_shift:\n                self.key(shift, False)\n            time.sleep(0.008)\n\n\nclass XdoInput:\n    name = \"xdotool\"\n\n    def _x(self, *args):\n        subprocess.run([\"xdotool\", *[str(a) for a in args]], env=dict(os.environ, DISPLAY=DISPLAY), timeout=20, check=True)\n\n    def move(self, x, y):\n        self._x(\"mousemove\", int(x), int(y))\n\n    def button(self, b, press):\n        self._x(\"mousedown\" if press else \"mouseup\", b)\n\n    def click(self, b, count=1):\n        self._x(\"click\", \"--repeat\", count, \"--delay\", 80, b)\n\n    def combo(self, combo):\n        parts = [KEYMAP.get(p.strip().lower(), p.strip()) for p in str(combo).split(\"+\") if p.strip()]\n        parts = [\"ctrl\" if p == \"Control_L\" else \"super\" if p == \"Super_L\" else \"alt\" if p == \"Alt_L\" else \"shift\" if p == \"Shift_L\" else p for p in parts]\n        self._x(\"key\", \"--\", \"+\".join(parts))\n\n    def type_text(self, text):\n        self._x(\"type\", \"--delay\", 8, \"--\", str(text))\n\n    def release_all(self):\n        for b in (1, 2, 3):\n            try:\n                self.button(b, False)\n            except Exception:\n                pass\n        try:\n            self._x(\"keyup\", \"Shift_L\", \"Control_L\", \"Alt_L\", \"Super_L\")\n        except Exception:\n            pass\n\n\ndef make_input():\n    try:\n        return XTestInput()\n    except Exception:\n        return XdoInput()\n\n\ndef paste_text(driver, text):\n    try:\n        p = subprocess.Popen([\"xclip\", \"-selection\", \"clipboard\"], stdin=subprocess.PIPE, env=dict(os.environ, DISPLAY=DISPLAY))\n        p.communicate(str(text).encode(\"utf-8\"), timeout=10)\n        driver.combo(\"ctrl+v\")\n    except Exception:\n        driver.type_text(text)\n\n\ndef som_walk(screen_size):\n    \"\"\"AT-SPI2 tree walk bounded by deadline, depth and node count. Returns [] when unavailable.\"\"\"\n    try:\n        import pyatspi\n    except Exception:\n        return []\n    deadline = time.monotonic() + SOM_DEADLINE_S\n    nodes = []\n    interactive = {\n        \"push button\", \"toggle button\", \"check box\", \"radio button\", \"menu item\", \"menu\", \"link\", \"entry\",\n        \"text\", \"combo box\", \"page tab\", \"list item\", \"tree item\", \"slider\", \"spin button\", \"password text\",\n    }\n\n    def visit(acc, depth):\n        if time.monotonic() > deadline or len(nodes) >= SOM_MAX_NODES or depth > SOM_MAX_DEPTH:\n            return\n        try:\n            role = acc.getRoleName()\n            if role in interactive:\n                ext = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)\n                if ext.width > 0 and ext.height > 0 and ext.x < screen_size[0] and ext.y < screen_size[1]:\n                    states = acc.getState()\n                    if states.contains(pyatspi.STATE_SHOWING):\n                        nodes.append({\"role\": role, \"name\": (acc.name or \"\")[:80], \"x\": ext.x, \"y\": ext.y, \"w\": ext.width, \"h\": ext.height})\n            for i in range(acc.childCount):\n                if time.monotonic() > deadline or len(nodes) >= SOM_MAX_NODES:\n                    return\n                child = acc.getChildAtIndex(i)\n                if child is not None:\n                    visit(child, depth + 1)\n        except Exception:\n            return\n\n    try:\n        desktop = pyatspi.Registry.getDesktop(0)\n        for i in range(desktop.childCount):\n            visit(desktop.getChildAtIndex(i), 0)\n    except Exception:\n        return nodes\n    for idx, n in enumerate(nodes):\n        n[\"id\"] = idx + 1\n        n[\"cx\"] = n[\"x\"] + n[\"w\"] // 2\n        n[\"cy\"] = n[\"y\"] + n[\"h\"] // 2\n    return nodes\n\n\ndef som_manifest(nodes, size):\n    w, h = size\n    lines = []\n    for n in nodes:\n        nx = int(round(n[\"cx\"] * 1000 / max(1, w - 1)))\n        ny = int(round(n[\"cy\"] * 1000 / max(1, h - 1)))\n        lines.append('[%d] %s \"%s\" (%d,%d)' % (n[\"id\"], n[\"role\"], n[\"name\"], nx, ny))\n    return \"\\n\".join(lines)\n\n\ndef som_overlay(img, nodes):\n    try:\n        from PIL import ImageDraw\n        out = img.copy()\n        d = ImageDraw.Draw(out)\n        for n in nodes:\n            d.rectangle([n[\"x\"], n[\"y\"], n[\"x\"] + n[\"w\"], n[\"y\"] + n[\"h\"]], outline=(255, 64, 64), width=2)\n            label = str(n[\"id\"])\n            d.rectangle([n[\"x\"], max(0, n[\"y\"] - 12), n[\"x\"] + 7 * len(label) + 4, max(0, n[\"y\"] - 12) + 12], fill=(255, 64, 64))\n            d.text((n[\"x\"] + 2, max(0, n[\"y\"] - 12)), label, fill=(255, 255, 255))\n        return out\n    except Exception:\n        return img\n\n\ndef ax_scene_walk(screen_size):\n    \"\"\"Enriched AT-SPI2 walk for SceneV1: interactive nodes with enabled/focused/sensitive\n    state plus the foreground window. Returns (status, elements, foreground) where status is\n    ok|unavailable|timeout. Bounds are desktop pixels; normalization happens in scene.cjs.\"\"\"\n    try:\n        import pyatspi\n    except Exception:\n        return \"unavailable\", [], None\n    deadline = time.monotonic() + SOM_DEADLINE_S\n    nodes = []\n    foreground = None\n    timed_out = False\n    interactive = {\n        \"push button\", \"toggle button\", \"check box\", \"radio button\", \"menu item\", \"menu\", \"link\", \"entry\",\n        \"text\", \"combo box\", \"page tab\", \"list item\", \"tree item\", \"slider\", \"spin button\", \"password text\",\n        \"dialog\", \"alert\", \"heading\",\n    }\n\n    def visit(acc, depth, window_id, app_name):\n        nonlocal foreground, timed_out\n        if len(nodes) >= SOM_MAX_NODES or depth > SOM_MAX_DEPTH:\n            return\n        if time.monotonic() > deadline:\n            timed_out = True\n            return\n        try:\n            role = acc.getRoleName()\n            states = acc.getState()\n            if role in (\"frame\", \"window\", \"dialog\", \"alert\") and states.contains(pyatspi.STATE_ACTIVE):\n                modal = bool(states.contains(pyatspi.STATE_MODAL)) or role in (\"dialog\", \"alert\")\n                foreground = {\n                    \"app\": (app_name or \"\")[:80],\n                    \"title\": (acc.name or \"\")[:160],\n                    \"windowId\": window_id or \"\",\n                    \"modal\": modal,\n                }\n                if role in (\"dialog\", \"alert\"):\n                    ext = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)\n                    if ext.width > 0 and ext.height > 0:\n                        nodes.append({\n                            \"role\": \"dialog\", \"label\": (acc.name or \"\")[:120],\n                            \"x\": ext.x, \"y\": ext.y, \"w\": ext.width, \"h\": ext.height,\n                            \"enabled\": True, \"focused\": False, \"sensitive\": False,\n                            \"windowId\": window_id,\n                        })\n            if role in interactive and role not in (\"dialog\", \"alert\"):\n                ext = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)\n                if ext.width > 0 and ext.height > 0 and ext.x < screen_size[0] and ext.y < screen_size[1]:\n                    if states.contains(pyatspi.STATE_SHOWING):\n                        sensitive = role == \"password text\"\n                        nodes.append({\n                            \"role\": role,\n                            # Never serialize a password field's contents or value-like name.\n                            \"label\": \"[sensitive]\" if sensitive else (acc.name or \"\")[:120],\n                            \"x\": ext.x, \"y\": ext.y, \"w\": ext.width, \"h\": ext.height,\n                            \"enabled\": bool(states.contains(pyatspi.STATE_ENABLED)),\n                            \"focused\": bool(states.contains(pyatspi.STATE_FOCUSED)),\n                            \"sensitive\": sensitive,\n                            \"windowId\": window_id,\n                        })\n            for i in range(acc.childCount):\n                if len(nodes) >= SOM_MAX_NODES:\n                    return\n                if time.monotonic() > deadline:\n                    timed_out = True\n                    return\n                child = acc.getChildAtIndex(i)\n                if child is not None:\n                    visit(child, depth + 1, window_id, app_name)\n        except Exception:\n            return\n\n    try:\n        desktop = pyatspi.Registry.getDesktop(0)\n        for i in range(desktop.childCount):\n            app = desktop.getChildAtIndex(i)\n            if app is None:\n                continue\n            app_name = \"\"\n            try:\n                app_name = app.name or \"\"\n            except Exception:\n                pass\n            for j in range(app.childCount):\n                if time.monotonic() > deadline:\n                    timed_out = True\n                    break\n                win = app.getChildAtIndex(j)\n                if win is not None:\n                    visit(win, 0, \"ax-%d-%d\" % (i, j), app_name)\n    except Exception:\n        return (\"timeout\" if timed_out else \"unavailable\"), nodes, foreground\n    return (\"timeout\" if timed_out else \"ok\"), nodes, foreground\n\n\nclass OcrCache:\n    \"\"\"Bounded LRU keyed by frame identity + ROI + language + geometry.\"\"\"\n\n    def __init__(self, max_entries=OCR_CACHE_MAX):\n        self.max_entries = max_entries\n        self._map = {}\n\n    def key(self, frame_id, roi, language, geometry):\n        roi_part = \"full\" if not roi else \",\".join(str(int(roi[k])) for k in (\"x\", \"y\", \"w\", \"h\"))\n        return \"|\".join([frame_id or \"\", roi_part, language or \"eng\", geometry or \"\"])\n\n    def get(self, k):\n        if k not in self._map:\n            return None\n        value = self._map.pop(k)\n        self._map[k] = value\n        return value\n\n    def set(self, k, value):\n        self._map.pop(k, None)\n        self._map[k] = value\n        while len(self._map) > self.max_entries:\n            self._map.pop(next(iter(self._map)))\n\n    def __len__(self):\n        return len(self._map)\n\n\ndef parse_tesseract_tsv(tsv, offset=(0, 0)):\n    \"\"\"Group tesseract TSV words into line elements (desktop-pixel bounds).\"\"\"\n    lines = {}\n    rows = tsv.splitlines()\n    if not rows:\n        return []\n    header = rows[0].split(\"\\t\")\n    try:\n        idx = {name: header.index(name) for name in\n               (\"block_num\", \"par_num\", \"line_num\", \"left\", \"top\", \"width\", \"height\", \"conf\", \"text\")}\n    except ValueError:\n        return []\n    for row in rows[1:]:\n        cols = row.split(\"\\t\")\n        if len(cols) <= max(idx.values()):\n            continue\n        text = cols[idx[\"text\"]].strip()\n        try:\n            conf = float(cols[idx[\"conf\"]])\n            left, top = int(cols[idx[\"left\"]]), int(cols[idx[\"top\"]])\n            width, height = int(cols[idx[\"width\"]]), int(cols[idx[\"height\"]])\n        except ValueError:\n            continue\n        if not text or conf < OCR_MIN_CONFIDENCE or width <= 0 or height <= 0:\n            continue\n        key = (cols[idx[\"block_num\"]], cols[idx[\"par_num\"]], cols[idx[\"line_num\"]])\n        line = lines.setdefault(key, {\"words\": [], \"x\": left, \"y\": top, \"x1\": left + width,\n                                      \"y1\": top + height, \"conf\": []})\n        line[\"words\"].append(text)\n        line[\"x\"] = min(line[\"x\"], left)\n        line[\"y\"] = min(line[\"y\"], top)\n        line[\"x1\"] = max(line[\"x1\"], left + width)\n        line[\"y1\"] = max(line[\"y1\"], top + height)\n        line[\"conf\"].append(conf)\n    elements = []\n    for line in lines.values():\n        elements.append({\n            \"role\": \"text\",\n            \"label\": \" \".join(line[\"words\"])[:120],\n            \"x\": line[\"x\"] + offset[0], \"y\": line[\"y\"] + offset[1],\n            \"w\": line[\"x1\"] - line[\"x\"], \"h\": line[\"y1\"] - line[\"y\"],\n            \"confidence\": round(sum(line[\"conf\"]) / len(line[\"conf\"]) / 100.0, 2),\n            \"enabled\": None, \"focused\": False, \"sensitive\": False,\n        })\n    return elements[:SOM_MAX_NODES]\n\n\ndef run_ocr(img, roi_px=None, language=\"eng\", runner=None, which=None):\n    \"\"\"Local Tesseract OCR. Returns (status, elements); never raises.\n    runner/which are injectable for tests. One call is bounded by OCR_TIMEOUT_S.\"\"\"\n    which = which or shutil.which\n    if not which(\"tesseract\"):\n        return \"unavailable\", []\n    work = img.crop(roi_px) if roi_px else img\n    offset = (roi_px[0], roi_px[1]) if roi_px else (0, 0)\n    buf = io.BytesIO()\n    try:\n        work.save(buf, format=\"PNG\")\n    except Exception:\n        return \"unavailable\", []\n    cmd = [\"tesseract\", \"stdin\", \"stdout\", \"-l\", language or \"eng\", \"--psm\", \"11\", \"tsv\"]\n    try:\n        if runner is not None:\n            out = runner(cmd, buf.getvalue(), OCR_TIMEOUT_S)\n        else:\n            proc = subprocess.run(cmd, input=buf.getvalue(), capture_output=True, timeout=OCR_TIMEOUT_S)\n            if proc.returncode != 0:\n                return \"unavailable\", []\n            out = proc.stdout.decode(\"utf-8\", \"replace\")\n    except subprocess.TimeoutExpired:\n        return \"timeout\", []\n    except Exception:\n        return \"unavailable\", []\n    return \"ok\", parse_tesseract_tsv(out, offset)\n\n\nclass Controller:\n    def __init__(self):\n        self.capture = Capture()\n        self._input = None\n        self.lock = threading.Lock()\n        self.som = []\n        self.ocr_cache = OcrCache()\n        self._epoch_n = 0\n        self._epoch_size = None\n        self._epoch_hitl = False\n\n    def desktop_epoch(self, size, hitl):\n        \"\"\"Epoch changes on display resize and on takeover/resume transitions,\n        invalidating scene refs issued against the previous desktop state.\"\"\"\n        if self._epoch_size != size or self._epoch_hitl != hitl:\n            self._epoch_n += 1\n            self._epoch_size = size\n            self._epoch_hitl = hitl\n        return \"epoch-%d\" % self._epoch_n\n\n    def scene_sources(self, img, p, roi_px=None):\n        \"\"\"Collect AX + OCR evidence for SceneV1. DOM is added by computer-mcp.\n        No automated observation while a human owns the desktop.\"\"\"\n        if hitl_locked():\n            return {\"blocked\": \"human_control\", \"ax\": {\"status\": \"unavailable\", \"elements\": []},\n                    \"ocr\": {\"status\": \"unavailable\", \"elements\": []}, \"foreground\": None}\n        ax_status, ax_elements, foreground = ax_scene_walk(img.size)\n        labeled = [e for e in ax_elements if e.get(\"label\") and e[\"label\"] != \"[sensitive]\"]\n        want_ocr = p.get(\"ocr\") is True or (p.get(\"ocr\") is not False and len(labeled) < 3)\n        ocr_status, ocr_elements = \"unavailable\", []\n        if want_ocr:\n            language = str(p.get(\"language\") or \"eng\")[:16]\n            roi_norm = p.get(\"roi\") if isinstance(p.get(\"roi\"), dict) else None\n            cache_key = self.ocr_cache.key(\n                dhash(img), roi_norm, language, \"%dx%d\" % img.size)\n            cached = self.ocr_cache.get(cache_key)\n            if cached is not None:\n                ocr_status, ocr_elements = cached\n            else:\n                ocr_status, ocr_elements = run_ocr(img, roi_px, language)\n                if ocr_status == \"ok\":\n                    self.ocr_cache.set(cache_key, (ocr_status, ocr_elements))\n        return {\n            \"ax\": {\"status\": ax_status, \"elements\": ax_elements},\n            \"ocr\": {\"status\": ocr_status, \"elements\": ocr_elements},\n            \"foreground\": foreground,\n        }\n\n    @property\n    def input(self):\n        if self._input is None:\n            self._input = make_input()\n        return self._input\n\n    def screen_size(self):\n        img = self.capture.grab()\n        return img.size\n\n    def point(self, a, size, kx=\"x\", ky=\"y\", element_key=\"element_id\"):\n        eid = a.get(element_key)\n        if eid is not None:\n            for n in self.som:\n                if n[\"id\"] == int(eid):\n                    return n[\"cx\"], n[\"cy\"]\n            raise ControlError(\"unknown element_id %s; call computer_observe with som=true\" % eid, \"bad_request\")\n        if a.get(kx) is None or a.get(ky) is None:\n            return None\n        return normalize_to_pixel(a[kx], size[0]), normalize_to_pixel(a[ky], size[1])\n\n    def observe(self, p):\n        img = self.capture.grab()\n        roi = None\n        if isinstance(p.get(\"roi\"), dict):\n            r = p[\"roi\"]\n            x0 = normalize_to_pixel(r.get(\"x\", 0), img.size[0])\n            y0 = normalize_to_pixel(r.get(\"y\", 0), img.size[1])\n            x1 = normalize_to_pixel(r.get(\"x\", 0) + r.get(\"w\", 1000), img.size[0])\n            y1 = normalize_to_pixel(r.get(\"y\", 0) + r.get(\"h\", 1000), img.size[1])\n            roi = (min(x0, x1), min(y0, y1), max(x0, x1) + 1, max(y0, y1) + 1)\n        result = {\"width\": img.size[0], \"height\": img.size[1], \"dhash\": dhash(img), \"backend\": {\"capture\": self.capture.backend}}\n        if p.get(\"som\") or p.get(\"include_ax_tree\"):\n            self.som = som_walk(img.size)\n            result[\"som\"] = som_manifest(self.som, img.size)\n            result[\"som_count\"] = len(self.som)\n        if p.get(\"scene\"):\n            # SceneV1 evidence (additive): AX/OCR/foreground from here, DOM merged\n            # by computer-mcp via scene.cjs. Epoch invalidates stale scene refs.\n            result[\"desktopEpoch\"] = self.desktop_epoch(img.size, hitl_locked())\n            result[\"scene_sources\"] = self.scene_sources(img, p, roi)\n        if p.get(\"include_image\", True):\n            shown = som_overlay(img, self.som) if p.get(\"som\") and self.som else img\n            data, mime = Capture.encode(shown, p.get(\"quality\", 72), roi)\n            result[\"image\"] = {\"data\": data, \"mimeType\": mime}\n        result[\"hitl\"] = hitl_locked()\n        return result\n\n    def do_action(self, a, size):\n        kind = a.get(\"action\") or a.get(\"type\")\n        if kind not in ACTIONS:\n            raise ControlError(\"unknown action %r\" % kind, \"bad_request\")\n        if kind == \"screenshot\":\n            return None\n        if kind == \"wait\":\n            time.sleep(max(0, min(10000, int(a.get(\"ms\", 1000)))) / 1000.0)\n            return None\n        drv = self.input\n        pt = self.point(a, size)\n        if kind == \"move\":\n            if pt is None:\n                raise ControlError(\"move needs x,y or element_id\", \"bad_request\")\n            drv.move(*pt)\n        elif kind in (\"click\", \"double_click\", \"right_click\", \"middle_click\"):\n            if pt is not None:\n                drv.move(*pt)\n            btn = {\"right_click\": 3, \"middle_click\": 2}.get(kind, 1)\n            drv.click(btn, 2 if kind == \"double_click\" else 1)\n        elif kind == \"drag\":\n            to = self.point(a, size, \"to_x\", \"to_y\", \"to_element_id\")\n            if pt is None or to is None:\n                raise ControlError(\"drag needs start and end points\", \"bad_request\")\n            drv.move(*pt)\n            drv.button(1, True)\n            try:\n                steps = 8\n                for i in range(1, steps + 1):\n                    if hitl_locked():\n                        raise ControlError(\"human took over mid-drag\", \"human_control\")\n                    drv.move(pt[0] + (to[0] - pt[0]) * i / steps, pt[1] + (to[1] - pt[1]) * i / steps)\n                    time.sleep(0.01)\n            finally:\n                drv.button(1, False)\n            pt = to\n        elif kind == \"type\":\n            text = str(a.get(\"text\", \"\"))\n            if len(text) > 80 or any(ord(c) > 127 for c in text):\n                paste_text(drv, text)\n            else:\n                drv.type_text(text)\n        elif kind == \"paste\":\n            paste_text(drv, a.get(\"text\", \"\"))\n        elif kind == \"key\":\n            drv.combo(a.get(\"text\") or a.get(\"key\") or \"\")\n        elif kind == \"scroll\":\n            if pt is not None:\n                drv.move(*pt)\n            btn = {\"up\": 4, \"down\": 5, \"left\": 6, \"right\": 7}.get(a.get(\"direction\", \"down\"), 5)\n            drv.click(btn, max(1, min(30, int(a.get(\"amount\", 5)))))\n        return pt\n\n    def settle(self, before):\n        start = time.monotonic()\n        prev = before\n        polls = 0\n        while True:\n            time.sleep(SETTLE_INTERVAL_S)\n            cur = self.capture.grab()\n            polls += 1\n            if frame_diff_pct(prev, cur) < SETTLE_DIFF_PCT and polls > 1:\n                return cur, polls, False\n            if time.monotonic() - start >= SETTLE_CAP_S:\n                return cur, polls, True\n            prev = cur\n\n    def act(self, p):\n        actions = p.get(\"actions\")\n        if actions is None and p.get(\"action\"):\n            actions = [p]\n        if not isinstance(actions, list) or not actions:\n            raise ControlError(\"actions must be a non-empty array\", \"bad_request\")\n        if len(actions) > MAX_BATCH:\n            raise ControlError(\"at most %d actions per batch\" % MAX_BATCH, \"bad_request\")\n        # Validate the whole batch before touching the display: bad input is a bad_request even\n        # when no X server is reachable.\n        for a in actions:\n            if not isinstance(a, dict):\n                raise ControlError(\"each action must be an object\", \"bad_request\")\n            kind = a.get(\"action\") or a.get(\"type\")\n            if kind not in ACTIONS:\n                raise ControlError(\"unknown action %r\" % kind, \"bad_request\")\n        wants_input = any((a.get(\"action\") or a.get(\"type\")) in INPUT_ACTIONS for a in actions)\n        if wants_input and hitl_locked():\n            raise ControlError(\"human has taken over the desktop (hitl.lock); wait for Resume Agent\", \"human_control\")\n        with self.lock:\n            before = self.capture.grab()\n            size = before.size\n            points = []\n            done = []\n            outcomes = []\n            interrupted = None\n            for idx, a in enumerate(actions):\n                kind = a.get(\"action\") or a.get(\"type\")\n                if hitl_locked() and kind in INPUT_ACTIONS:\n                    interrupted = \"human_control\"\n                    outcomes.append({\"index\": idx, \"action\": kind, \"executed\": False, \"code\": \"HUMAN_CONTROL\"})\n                    for rest in actions[idx + 1:]:\n                        outcomes.append({\"index\": len(outcomes), \"action\": rest.get(\"action\") or rest.get(\"type\"),\n                                         \"executed\": False, \"code\": \"HUMAN_CONTROL\"})\n                    break\n                try:\n                    points.append(self.do_action(a, size))\n                    done.append(kind)\n                    outcomes.append({\"index\": idx, \"action\": kind, \"executed\": True})\n                except ControlError as e:\n                    outcomes.append({\"index\": idx, \"action\": kind, \"executed\": False, \"code\": e.code})\n                    if e.code == \"human_control\":\n                        interrupted = \"human_control\"\n                        for rest in actions[idx + 1:]:\n                            outcomes.append({\"index\": len(outcomes), \"action\": rest.get(\"action\") or rest.get(\"type\"),\n                                             \"executed\": False, \"code\": \"HUMAN_CONTROL\"})\n                        break\n                    raise\n                finally:\n                    if interrupted and self._input is not None:\n                        try:\n                            self._input.release_all()\n                        except Exception:\n                            pass\n            after, polls, capped = self.settle(before) if wants_input else (self.capture.grab(), 0, False)\n            full = frame_diff_pct(before, after)\n            roi = roi_around(after, points)\n            roi_pct = frame_diff_pct(before, after, roi) if roi else full\n            result = {\n                \"executed\": done,\n                \"outcomes\": outcomes,\n                \"interrupted\": interrupted,\n                \"full_diff_pct\": full,\n                \"roi_diff_pct\": roi_pct,\n                \"settle\": {\"polls\": polls, \"capped\": capped},\n                \"dhash\": dhash(after),\n                \"width\": size[0],\n                \"height\": size[1],\n            }\n            if p.get(\"verify\", True) and wants_input and full == 0 and roi_pct == 0:\n                result[\"verify\"] = \"VERIFY_WARN\"\n                result[\"verify_message\"] = \"no visual change detected after actions\"\n            else:\n                result[\"verify\"] = \"ok\"\n            if p.get(\"return_som\"):\n                self.som = som_walk(size)\n                result[\"som\"] = som_manifest(self.som, size)\n            if p.get(\"include_image\", True):\n                shown = som_overlay(after, self.som) if p.get(\"return_som\") and self.som else after\n                data, mime = Capture.encode(shown, p.get(\"quality\", 72))\n                result[\"image\"] = {\"data\": data, \"mimeType\": mime}\n            return result\n\n    def handle(self, req):\n        method = req.get(\"method\")\n        params = req.get(\"params\") or {}\n        if method == \"ping\":\n            return {\"ok\": True, \"capture\": self.capture.backend, \"input\": self._input.name if self._input else None, \"hitl\": hitl_locked()}\n        if method == \"observe\":\n            return self.observe(params)\n        if method == \"act\":\n            return self.act(params)\n        raise ControlError(\"unknown method %r\" % method, \"bad_request\")\n\n\nCONTROLLER = Controller()\n\n\nclass Handler(socketserver.StreamRequestHandler):\n    def handle(self):\n        for line in self.rfile:\n            line = line.strip()\n            if not line:\n                continue\n            rid = None\n            try:\n                req = json.loads(line)\n                rid = req.get(\"id\")\n                result = CONTROLLER.handle(req)\n                resp = {\"id\": rid, \"result\": result}\n            except ControlError as e:\n                resp = {\"id\": rid, \"error\": {\"code\": e.code, \"message\": str(e)}}\n            except Exception as e:  # keep the daemon alive on unexpected failures\n                resp = {\"id\": rid, \"error\": {\"code\": \"internal\", \"message\": str(e)}}\n            self.wfile.write((json.dumps(resp) + \"\\n\").encode(\"utf-8\"))\n            self.wfile.flush()\n\n\nclass ThreadedUnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):\n    daemon_threads = True\n\n\ndef main():\n    directory = os.path.dirname(SOCKET_PATH)\n    if directory:\n        os.makedirs(directory, exist_ok=True)\n    try:\n        os.unlink(SOCKET_PATH)\n    except FileNotFoundError:\n        pass\n    server = ThreadedUnixServer(SOCKET_PATH, Handler)\n    # /run/winkit is a host bind mount; chmod on a socket over virtiofs can return EINVAL.\n    # The socket is already 0600 from the umask-restricted directory, so never die here.\n    try:\n        os.chmod(SOCKET_PATH, 0o600)\n    except OSError:\n        pass\n    sys.stderr.write(\"winkit_daemon listening on %s\\n\" % SOCKET_PATH)\n    sys.stderr.flush()\n    server.serve_forever()\n\n\nif __name__ == \"__main__\":\n    main()\n","computer-mcp.cjs":"#!/usr/bin/env node\n// Thin stdio MCP shim (docs/notes/04). Forwards computer tools to the persistent Python daemon\n// over /run/winkit/vm.sock. Keeps the legacy \"computer\" tool so existing prompts keep working.\n\"use strict\";\nconst net = require(\"net\");\nconst crypto = require(\"crypto\");\nconst { spawn } = require(\"child_process\");\nconst fsp = require(\"fs/promises\");\n\n// SceneV1 perception (Astra Worker 03). Both siblings ship in vm/; if a packaged\n// install lacks them, scene requests degrade to legacy observe instead of failing.\nlet sceneLib = null;\nlet domSceneFn = null;\nlet verifiedLib = null;\nlet fastToolsLib = null;\ntry { sceneLib = require(\"./scene.cjs\"); } catch (e) { /* legacy only */ }\ntry { verifiedLib = require(\"./verified.cjs\"); } catch (e) { /* legacy only */ }\ntry { domSceneFn = require(\"./browser-mcp.cjs\").domScene; } catch (e) { /* no DOM source */ }\ntry { fastToolsLib = require(\"./fast-tools.cjs\"); } catch (e) { /* fast tools unavailable */ }\nlet previousScene = null;\n\nconst SOCKET_PATH = process.env.WINKIT_VM_SOCK || \"/run/winkit/vm.sock\";\n\nconst COORD = \"Normalized 0..1000 coordinate (resolution independent).\";\nconst REGION_SCHEMA = {\n  type: \"object\",\n  description: \"Region in normalized 0..1000 coordinates; omit for the full screen.\",\n  properties: { x: { type: \"number\" }, y: { type: \"number\" }, w: { type: \"number\" }, h: { type: \"number\" } },\n  required: [\"w\", \"h\"],\n};\nconst ACTION_SCHEMA = {\n  type: \"object\",\n  properties: {\n    action: { type: \"string\", enum: [\"screenshot\", \"move\", \"click\", \"double_click\", \"right_click\", \"middle_click\", \"drag\", \"type\", \"paste\", \"key\", \"scroll\", \"wait\"] },\n    x: { type: \"number\", description: COORD },\n    y: { type: \"number\", description: COORD },\n    to_x: { type: \"number\", description: COORD },\n    to_y: { type: \"number\", description: COORD },\n    element_id: { type: \"integer\", description: \"Set-of-Marks id from computer_observe({som:true}); alternative to x,y.\" },\n    to_element_id: { type: \"integer\" },\n    text: { type: \"string\", description: \"Text to type/paste, or key combo such as ctrl+l.\" },\n    direction: { type: \"string\", enum: [\"up\", \"down\", \"left\", \"right\"] },\n    amount: { type: \"number\" },\n    ms: { type: \"number\" },\n  },\n  required: [\"action\"],\n};\n\nconst TOOLS = [\n  {\n    name: \"computer_observe\",\n    description: \"Observe the Linux desktop. Returns a WebP screenshot; som=true adds numbered AT-SPI2 Set-of-Marks overlay and manifest. scene=true adds SceneV1: bounded structured elements (refs e1..) merged from accessibility, foreground-tab DOM and optional local OCR, with scene_text for text-only models. include_image=false returns zero image bytes.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        som: { type: \"boolean\" },\n        scene: { type: \"boolean\", description: \"Return SceneV1 structured perception.\" },\n        ocr: { type: \"boolean\", description: \"Force (true) or forbid (false) local OCR; default only when semantic coverage is inadequate.\" },\n        dom: { type: \"boolean\", description: \"Include foreground-tab DOM evidence (default true when scene=true).\" },\n        language: { type: \"string\", description: \"OCR language pack, default eng.\" },\n        include_image: { type: \"boolean\" },\n        include_ax_tree: { type: \"boolean\" },\n        roi: { type: \"object\", properties: { x: { type: \"number\" }, y: { type: \"number\" }, w: { type: \"number\" }, h: { type: \"number\" } } },\n        quality: { type: \"number\" },\n      },\n    },\n  },\n  {\n    name: \"computer_act\",\n    description: \"Run 1-8 desktop actions in one call, wait for the screen to settle, and report per-action outcomes (partial execution is explicit). Verified form: pass {version:1, sceneId, desktopEpoch, action:{kind:activate|focus|fill|key|scroll|drag|wait, target:{ref}|{point}, ...}, expect:[{kind:appears|disappears|focused|checked|window|valueMatchesInput|regionChanged, ...}]} from a computer_observe({scene:true}) — one mutation, postconditions judged on a fresh scene, result verified/unverified/failed with evidence. Frame diffs never prove success. Coordinates are 0..1000.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        actions: { type: \"array\", items: ACTION_SCHEMA, minItems: 1, maxItems: 8 },\n        version: { type: \"integer\", enum: [1], description: \"VerifiedStep envelope version.\" },\n        sceneId: { type: \"string\" },\n        desktopEpoch: { type: \"string\" },\n        action: { type: \"object\", description: \"Verified action {kind, target:{ref} xor {point}, text?, combo?, direction?, amount?, from?, to?, ms?}.\" },\n        expect: { type: \"array\", items: { type: \"object\" }, maxItems: 8 },\n        verify: { type: \"boolean\" },\n        return_som: { type: \"boolean\" },\n        include_image: { type: \"boolean\" },\n      },\n    },\n  },\n  {\n    name: \"computer\",\n    description: \"Legacy single desktop action. Coordinates are 0..1000 normalized. Prefer computer_act for sequences.\",\n    inputSchema: ACTION_SCHEMA,\n  },\n  {\n    name: \"batch_actions\",\n    description: \"Run an ordered desktop sequence in one turn: click, double_click, right_click, middle_click, move, drag, type, paste, key, scroll, sleep_ms, capture_end. Consecutive display actions are coalesced into one daemon batch (one settle); sleep_ms/wait are bounded (10s total) and capture_end returns a final frame hash. abort_on_error (default true) stops at the first failed step; false runs each action independently and reports every outcome. Returns per-step results plus per-batch timings.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        actions: {\n          type: \"array\",\n          minItems: 1,\n          maxItems: 32,\n          items: {\n            type: \"object\",\n            properties: {\n              action: { type: \"string\", enum: [\"click\", \"double_click\", \"right_click\", \"middle_click\", \"move\", \"drag\", \"type\", \"paste\", \"key\", \"scroll\", \"sleep_ms\", \"capture_end\"] },\n              x: { type: \"number\", description: COORD },\n              y: { type: \"number\", description: COORD },\n              to_x: { type: \"number\", description: COORD },\n              to_y: { type: \"number\", description: COORD },\n              text: { type: \"string\", description: \"Text to type, or key combo such as ctrl+l.\" },\n              direction: { type: \"string\", enum: [\"up\", \"down\", \"left\", \"right\"] },\n              amount: { type: \"number\" },\n              ms: { type: \"number\", description: \"sleep_ms duration.\" },\n              region: REGION_SCHEMA,\n              include_image: { type: \"boolean\" },\n            },\n            required: [\"action\"],\n          },\n        },\n        abort_on_error: { type: \"boolean\", description: \"Stop the batch at the first failed step (default true).\" },\n      },\n      required: [\"actions\"],\n    },\n  },\n  {\n    name: \"screenshot_region\",\n    description: \"Capture one region (normalized 0..1000) instead of the whole desktop. Returns the image plus a hash usable as baseline_hash for wait_for_change.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        region: REGION_SCHEMA,\n        quality: { type: \"number\" },\n        include_image: { type: \"boolean\" },\n      },\n    },\n  },\n  {\n    name: \"wait_for_change\",\n    description: \"Poll a region or the full screen until its hash changes or timeout_ms elapses, then return changed, elapsed_ms and polls. Replaces blind sleep-and-retry turns. min_distance compares perceptual dhashes (Hamming) so tiny noise does not count as a change.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        region: REGION_SCHEMA,\n        timeout_ms: { type: \"number\" },\n        interval_ms: { type: \"number\" },\n        min_distance: { type: \"integer\" },\n        baseline_hash: { type: \"string\" },\n        quality: { type: \"number\" },\n      },\n    },\n  },\n  {\n    name: \"run_fast_shell\",\n    description: \"Run one bounded command (argv, no shell interpretation) and return the exit code, timeout flag and stdout/stderr truncated to max_output_bytes with the original byte counts. Use command:\\\"bash\\\", args:[\\\"-lc\\\", \\\"...\\\"] when you need shell features.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        command: { type: \"string\" },\n        args: { type: \"array\", items: { type: \"string\" } },\n        cwd: { type: \"string\" },\n        timeout_ms: { type: \"number\" },\n        max_output_bytes: { type: \"number\" },\n        stdin: { type: \"string\" },\n        env: { type: \"object\" },\n      },\n      required: [\"command\"],\n    },\n  },\n  {\n    name: \"patch_file_fast\",\n    description: \"Atomic exact search/replace in one file: verifies the occurrence count, writes a temp file and renames it over the original. Defaults to exactly one match; all:true replaces every match; count:n requires exactly n. Use this instead of click-driven editors.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        path: { type: \"string\" },\n        search: { type: \"string\" },\n        replace: { type: \"string\" },\n        all: { type: \"boolean\" },\n        count: { type: \"integer\" },\n      },\n      required: [\"path\", \"search\"],\n    },\n  },\n];\n\nlet seq = 0;\nfunction callDaemon(method, params) {\n  return new Promise((resolve, reject) => {\n    const id = ++seq;\n    const sock = net.createConnection(SOCKET_PATH);\n    let buf = \"\";\n    const timer = setTimeout(() => { sock.destroy(); reject(new Error(\"VM daemon timed out\")); }, 30000);\n    sock.on(\"connect\", () => sock.write(JSON.stringify({ id, method, params }) + \"\\n\"));\n    sock.on(\"data\", (d) => {\n      buf += d;\n      const i = buf.indexOf(\"\\n\");\n      if (i < 0) return;\n      clearTimeout(timer);\n      sock.end();\n      try {\n        const msg = JSON.parse(buf.slice(0, i));\n        if (msg.error) reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));\n        else resolve(msg.result || {});\n      } catch (e) {\n        reject(e);\n      }\n    });\n    sock.on(\"error\", (e) => { clearTimeout(timer); reject(new Error(\"VM control daemon unavailable: \" + e.message)); });\n  });\n}\n\n// ── Fast VM tools: live dependencies for fast-tools.cjs ──\nconst FAST_CLOCK = {\n  now: () => (typeof performance !== \"undefined\" && performance.now ? performance.now() : Date.now()),\n  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),\n};\n\n// One frame of the desktop. Region captures are hashed from the encoded crop\n// because the daemon's dhash covers the full frame; full-screen polls reuse the\n// daemon hash so waiting stays cheap (no image bytes on the wire).\nasync function fastCapture({ region = null, quality = 50, includeImage = false } = {}) {\n  const params = { include_image: includeImage || !!region, quality };\n  if (region) params.roi = region;\n  const res = await callDaemon(\"observe\", params);\n  const image = res.image || null;\n  const hash = region\n    ? \"roi-\" + crypto.createHash(\"sha1\").update(image ? image.data : String(res.dhash || \"\")).digest(\"hex\")\n    : String(res.dhash || \"\");\n  return { hash, dhash: res.dhash || \"\", width: res.width, height: res.height, image: includeImage ? image : null };\n}\n\nfunction fastAct(actions) {\n  return callDaemon(\"act\", { actions, include_image: false, verify: false });\n}\n\n// Bounded child process: argv only (no shell), 2 MiB safety cap per stream, and\n// SIGKILL on timeout so a hung command cannot hold the MCP turn open.\nconst MAX_EXEC_BUFFER = 2 * 1024 * 1024;\nfunction fastExec({ command, args = [], cwd, timeout_ms = 10000, stdin, env } = {}) {\n  return new Promise((resolve) => {\n    let child;\n    try {\n      child = spawn(command, args, {\n        cwd: cwd || undefined,\n        env: env ? { ...process.env, ...env } : process.env,\n        stdio: [\"pipe\", \"pipe\", \"pipe\"],\n      });\n    } catch (e) {\n      resolve({ code: null, signal: null, stdout: \"\", stderr: String(e.message || e), timed_out: false });\n      return;\n    }\n    const out = [];\n    const errChunks = [];\n    let outLen = 0;\n    let errLen = 0;\n    let timedOut = false;\n    let settled = false;\n    let timer = null;\n    const finish = (payload) => {\n      if (settled) return;\n      settled = true;\n      if (timer) clearTimeout(timer);\n      resolve(payload);\n    };\n    timer = setTimeout(() => {\n      timedOut = true;\n      try { child.kill(\"SIGKILL\"); } catch (e) { /* already gone */ }\n    }, Math.max(1, timeout_ms));\n    child.stdout.on(\"data\", (d) => { if (outLen < MAX_EXEC_BUFFER) { out.push(d); outLen += d.length; } });\n    child.stderr.on(\"data\", (d) => { if (errLen < MAX_EXEC_BUFFER) { errChunks.push(d); errLen += d.length; } });\n    child.on(\"error\", (e) => finish({ code: null, signal: null, stdout: Buffer.concat(out).toString(\"utf8\"), stderr: String(e.message || e), timed_out: timedOut }));\n    child.on(\"close\", (code, signal) => finish({ code, signal, stdout: Buffer.concat(out).toString(\"utf8\"), stderr: Buffer.concat(errChunks).toString(\"utf8\"), timed_out: timedOut }));\n    if (child.stdin) {\n      // A command may exit before reading stdin; EPIPE must not crash the shim.\n      child.stdin.on(\"error\", () => {});\n      if (stdin != null) child.stdin.write(String(stdin));\n      child.stdin.end();\n    }\n  });\n}\n\nlet fastTools = null;\nfunction getFast() {\n  if (!fastToolsLib) throw new Error(\"fast-tools.cjs unavailable in this install\");\n  if (!fastTools) fastTools = fastToolsLib.createFastTools({ capture: fastCapture, act: fastAct, exec: fastExec, fs: fsp, clock: FAST_CLOCK });\n  return fastTools;\n}\n\nfunction toContent(result) {\n  const image = result.image;\n  const meta = Object.assign({}, result);\n  delete meta.image;\n  const content = [{ type: \"text\", text: JSON.stringify(meta) }];\n  if (image && image.data) content.push({ type: \"image\", data: image.data, mimeType: image.mimeType || \"image/webp\" });\n  return content;\n}\n\n// Merge daemon AX/OCR evidence with foreground-tab DOM into one SceneV1.\n// During human takeover there is no automated observation: scene is null.\nasync function observeWithScene(args) {\n  const result = await callDaemon(\"observe\", args);\n  if (!sceneLib) { result.scene = null; result.scene_error = \"scene.cjs unavailable\"; return result; }\n  const sources = result.scene_sources || {};\n  delete result.scene_sources;\n  if (sources.blocked) {\n    result.scene = null;\n    result.scene_blocked = sources.blocked;\n    previousScene = null;\n    return result;\n  }\n  const display = { width: result.width, height: result.height };\n  let dom = { status: \"unavailable\", elements: [] };\n  if (args.dom !== false && domSceneFn) {\n    try { dom = await domSceneFn(); } catch (e) { /* status stays unavailable */ }\n  }\n  const foreground = sources.foreground || null;\n  const scene = sceneLib.buildScene({\n    display,\n    foreground,\n    sources: {\n      ax: (sources.ax && sources.ax.elements) || [],\n      dom: sceneLib.domCandidates(dom.elements, dom.viewport, display, foreground && foreground.windowId),\n      ocr: (sources.ocr && sources.ocr.elements) || [],\n    },\n    sourceStatus: {\n      ax: sources.ax && sources.ax.status,\n      dom: dom.status,\n      ocr: sources.ocr && sources.ocr.status,\n    },\n    frame: { dhash: result.dhash },\n    desktopEpoch: result.desktopEpoch,\n    previous: previousScene,\n  });\n  previousScene = scene;\n  result.scene = scene;\n  result.scene_text = sceneLib.renderSceneText(scene);\n  return result;\n}\n\n// Verified execution (Astra W04): validate -> fresh-scene recheck (epoch,\n// target identity, HITL) -> dispatch once -> fresh scene -> judge\n// postconditions. The host broker adds ownership/journal/dedupe when the\n// runner is attached; in-VM this shim is the semantic controller client.\nlet verifiedCounter = 0;\nasync function verifiedAct(step, args) {\n  const actionId = \"act-\" + (++verifiedCounter).toString(36) + \"-\" + Date.now().toString(36);\n  const fail = (status, code, extra) => Object.assign(\n    { verified: true, actionId, status, code, executed: 0, evidence: [], recovery: verifiedLib.recoveryPlan(code) }, extra || {});\n  if (!verifiedLib || !sceneLib) return fail(\"failed\", \"PERCEPTION_UNAVAILABLE\", { message: \"verified.cjs/scene.cjs unavailable in this install\" });\n  const validation = verifiedLib.validateVerifiedStep(step);\n  if (!validation.ok) return fail(\"failed\", \"INVALID_STEP\", { errors: validation.errors });\n  let before;\n  try { before = await observeWithScene({ scene: true, include_image: false }); }\n  catch (e) { return fail(\"failed\", \"TRANSPORT_LOST\", { message: String(e.message || e) }); }\n  if (before.scene_blocked || before.hitl) return fail(\"failed\", \"HUMAN_CONTROL\");\n  const beforeScene = before.scene;\n  if (!beforeScene) return fail(\"unverified\", \"PERCEPTION_UNAVAILABLE\");\n  if (beforeScene.desktopEpoch !== step.desktopEpoch) {\n    return fail(\"failed\", \"STALE_SCENE\", { beforeSceneId: beforeScene.sceneId, message: \"desktop epoch changed; re-observe\" });\n  }\n  const a = step.action;\n  const points = {};\n  const targets = a.kind === \"drag\" ? [[\"from\", a.from], [\"to\", a.to]] : a.target ? [[\"target\", a.target]] : [];\n  for (const [name, target] of targets) {\n    const resolved = verifiedLib.resolveTarget(beforeScene, { sceneId: beforeScene.sceneId, desktopEpoch: beforeScene.desktopEpoch }, target);\n    if (!resolved.ok) return fail(\"failed\", resolved.code, { beforeSceneId: beforeScene.sceneId, alternatives: resolved.alternatives });\n    points[name] = resolved.point;\n  }\n  let legacy;\n  try {\n    legacy = await callDaemon(\"act\", { actions: verifiedLib.toLegacyActions(a, points), verify: true, include_image: false });\n  } catch (e) {\n    return fail(\"unverified\", e.code === \"human_control\" ? \"HUMAN_CONTROL\" : \"EFFECT_UNKNOWN\",\n      { executed: 1, beforeSceneId: beforeScene.sceneId, message: \"dispatch outcome unknown; reconcile by observing, do not repeat\" });\n  }\n  const executed = Array.isArray(legacy.outcomes) ? legacy.outcomes.filter((o) => o.executed).length : (legacy.executed || []).length;\n  if (legacy.interrupted === \"human_control\") {\n    return fail(\"unverified\", \"HUMAN_CONTROL\", { executed, beforeSceneId: beforeScene.sceneId, outcomes: legacy.outcomes });\n  }\n  let after = null;\n  for (let i = 0; i < 2 && !(after && after.scene); i++) {\n    try { after = await observeWithScene({ scene: true, include_image: !!args.include_image }); } catch (e) { after = null; }\n  }\n  const afterScene = after && after.scene;\n  const verdict = verifiedLib.evaluateExpectations({\n    before: beforeScene, after: afterScene, action: a, expect: step.expect || [],\n    frameDiffPct: typeof legacy.full_diff_pct === \"number\" ? legacy.full_diff_pct : null,\n  });\n  const result = {\n    verified: true, actionId, status: verdict.status, code: verdict.code || null, executed,\n    beforeSceneId: beforeScene.sceneId, afterSceneId: afterScene ? afterScene.sceneId : null,\n    desktopEpoch: afterScene ? afterScene.desktopEpoch : beforeScene.desktopEpoch,\n    evidence: verdict.evidence, outcomes: legacy.outcomes,\n    scene: afterScene, scene_text: after && after.scene_text,\n    recovery: verdict.status === \"verified\" ? null : verifiedLib.recoveryPlan(verdict.code || \"POSTCONDITION_FAILED\", { idempotent: verifiedLib.isIdempotent(a) }),\n  };\n  if (after && after.image) result.image = after.image;\n  return result;\n}\n\nasync function callTool(name, args) {\n  if (name === \"computer_observe\") {\n    return toContent(args && args.scene ? await observeWithScene(args) : await callDaemon(\"observe\", args));\n  }\n  if (name === \"computer_act\") {\n    if (args && args.version === 1) return toContent(await verifiedAct(args, args));\n    return toContent(await callDaemon(\"act\", Object.assign({ actions: [] }, args)));\n  }\n  if (name === \"computer\") {\n    if (args.action === \"screenshot\" || !args.action) return toContent(await callDaemon(\"observe\", {}));\n    return toContent(await callDaemon(\"act\", { actions: [args] }));\n  }\n  if (name === \"batch_actions\") return toContent(await getFast().batchActions(args));\n  if (name === \"screenshot_region\") return toContent(await getFast().screenshotRegion(args));\n  if (name === \"wait_for_change\") return toContent(await getFast().waitForChange(args));\n  if (name === \"run_fast_shell\") return toContent(await getFast().runFastShell(args));\n  if (name === \"patch_file_fast\") return toContent(await getFast().patchFileFast(args));\n  throw new Error(\"unknown tool \" + name);\n}\n\n// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.\nconst SUPPORTED_PROTOCOL_VERSIONS = [\"2024-11-05\", \"2025-03-26\", \"2025-06-18\", \"2025-11-25\"];\nfunction negotiateProtocolVersion(requested) {\n  return typeof requested === \"string\" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];\n}\nconst out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: \"2.0\" }, m)) + \"\\n\");\n\nasync function handle(msg) {\n  if (msg.id === undefined || msg.id === null) return;\n  const id = msg.id;\n  try {\n    if (msg.method === \"initialize\") {\n      out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: \"computer\", version: \"2.0.0\" } } });\n    } else if (msg.method === \"tools/list\") {\n      out({ id, result: { tools: TOOLS } });\n    } else if (msg.method === \"tools/call\") {\n      const p = msg.params || {};\n      try {\n        out({ id, result: { content: await callTool(p.name, p.arguments || {}) } });\n      } catch (e) {\n        out({ id, result: { isError: true, content: [{ type: \"text\", text: (e.code ? e.code + \": \" : \"\") + String(e.message || e) }] } });\n      }\n    } else if (msg.method === \"ping\") {\n      out({ id, result: {} });\n    } else {\n      out({ id, error: { code: -32601, message: \"method not found\" } });\n    }\n  } catch (e) {\n    out({ id, error: { code: -32000, message: String(e) } });\n  }\n}\n\nlet buf = \"\";\n// Only serve stdio when executed as an MCP server; importing for tests must not hold stdin open.\nif (require.main === module) process.stdin.on(\"data\", (d) => {\n  buf += d;\n  let i;\n  while ((i = buf.indexOf(\"\\n\")) >= 0) {\n    const line = buf.slice(0, i).trim();\n    buf = buf.slice(i + 1);\n    if (!line) continue;\n    try { handle(JSON.parse(line)); } catch (e) {}\n  }\n});\n\nmodule.exports = Object.assign(module.exports || {}, { negotiateProtocolVersion });\n","browser-mcp.cjs":"#!/usr/bin/env node\n// browser-local MCP (docs/notes/04): drives the VM's own Chromium over CDP on 127.0.0.1:9222,\n// so DOM actions happen on the desktop the user watches. No dependencies; uses Node's WebSocket.\n\"use strict\";\n\nconst CDP = \"http://127.0.0.1:\" + (process.env.WINKIT_CDP_PORT || \"9222\");\n\n// Fast browser primitives live in browser-fast.cjs. The embedded single-file\n// fallback only ships the classic vm files, so degrade instead of crashing.\nlet fast = null;\ntry { fast = require(\"./browser-fast.cjs\"); } catch (e) { fast = null; }\n// Ref map from the latest compact snapshot; batch steps resolve @eN through it.\nlet lastRefMap = null;\nlet lastSnapshot = null;\n\nasync function pageTarget() {\n  const list = await (await fetch(CDP + \"/json/list\")).json();\n  const page = list.find((t) => t.type === \"page\" && !/^devtools:/.test(t.url));\n  if (page) return page;\n  const created = await (await fetch(CDP + \"/json/new?about:blank\", { method: \"PUT\" })).json();\n  return created;\n}\n\nasync function withPage(fn) {\n  const target = await pageTarget();\n  const ws = new WebSocket(target.webSocketDebuggerUrl);\n  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(\"CDP websocket failed\")); });\n  let id = 0;\n  const pending = new Map();\n  const events = [];\n  ws.onmessage = (m) => {\n    const msg = JSON.parse(String(m.data));\n    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }\n    else if (msg.method) events.push(msg);\n  };\n  const send = (method, params = {}) => new Promise((res, rej) => {\n    const i = ++id;\n    const t = setTimeout(() => { pending.delete(i); rej(new Error(\"CDP timeout: \" + method)); }, 20000);\n    pending.set(i, (msg) => { clearTimeout(t); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); });\n    ws.send(JSON.stringify({ id: i, method, params }));\n  });\n  try {\n    return await fn(send, events);\n  } finally {\n    ws.close();\n  }\n}\n\nasync function evaluate(send, expression) {\n  const r = await send(\"Runtime.evaluate\", { expression, returnByValue: true, awaitPromise: true });\n  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + \" \" + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || \"\"));\n  return r.result ? r.result.value : undefined;\n}\n\nconst SNAPSHOT_JS = `(() => {\n  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[contenteditable=true]';\n  const els = Array.from(document.querySelectorAll(sel)).filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).slice(0, 150);\n  els.forEach((e, i) => e.setAttribute('data-winkit-ref', 'e' + (i + 1)));\n  return { url: location.href, title: document.title, canvas: document.querySelectorAll('canvas').length,\n    elements: els.map((e, i) => ({ ref: 'e' + (i + 1), tag: e.tagName.toLowerCase(), role: e.getAttribute('role') || undefined,\n      text: (e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '').trim().slice(0, 80) })) };\n})()`;\n\n// SceneV1 DOM evidence (Astra Worker 03): read-only extraction of visible actionable\n// elements from the foreground tab. Fixed script — no caller-supplied JS is evaluated.\n// Rects are CSS px relative to the viewport; scene.cjs calibrates them to the desktop\n// or marks them domOnly. Password values are never read.\nconst DOM_SCENE_JS = `(() => {\n  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[contenteditable=true],h1,h2,h3,[role=dialog],[role=alertdialog]';\n  const els = Array.from(document.querySelectorAll(sel)).filter(e => {\n    const r = e.getBoundingClientRect();\n    if (r.width <= 0 || r.height <= 0) return false;\n    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;\n    const s = getComputedStyle(e);\n    return s.visibility !== 'hidden' && s.display !== 'none';\n  }).slice(0, 150);\n  const labelOf = (e) => {\n    const type = (e.getAttribute('type') || '').toLowerCase();\n    if (type === 'password') return '[sensitive]';\n    return (e.getAttribute('aria-label') || e.innerText || e.getAttribute('placeholder') ||\n      e.getAttribute('title') || (e.tagName === 'INPUT' ? '' : e.value) || '').trim().slice(0, 120);\n  };\n  return {\n    url: location.href, title: document.title,\n    visibility: document.visibilityState, hasFocus: document.hasFocus(),\n    viewport: { innerWidth, innerHeight, outerWidth, outerHeight, screenX, screenY,\n      devicePixelRatio: window.devicePixelRatio || 1 },\n    elements: els.map(e => {\n      const r = e.getBoundingClientRect();\n      const type = (e.getAttribute('type') || '').toLowerCase();\n      return {\n        tag: e.tagName.toLowerCase(),\n        role: e.getAttribute('role') || (type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : undefined),\n        inputType: type || undefined,\n        label: labelOf(e),\n        rect: { x: r.x, y: r.y, w: r.width, h: r.height },\n        enabled: e.disabled === true ? false : (e.getAttribute('aria-disabled') === 'true' ? false : true),\n        focused: document.activeElement === e,\n        sensitive: type === 'password',\n      };\n    }),\n  };\n})()`;\n\n// DOM scene from the foreground Chromium tab only. A background/hidden tab yields\n// status \"unavailable\" rather than evidence from a page the user is not looking at.\nasync function domScene() {\n  try {\n    const r = await withPage((send) => evaluate(send, DOM_SCENE_JS));\n    if (!r || r.visibility !== \"visible\") {\n      return { status: \"unavailable\", elements: [], viewport: (r && r.viewport) || null, title: (r && r.title) || \"\" };\n    }\n    return { status: \"ok\", elements: r.elements || [], viewport: r.viewport, title: r.title || \"\", url: r.url || \"\" };\n  } catch (e) {\n    return { status: /timeout/i.test(String(e && e.message)) ? \"timeout\" : \"unavailable\", elements: [], viewport: null, title: \"\" };\n  }\n}\n\nconst refExpr = (ref, body) => {\n  // Accept both the classic \"e12\" and the compact-snapshot \"@e12\" spelling.\n  const normalized = String(ref == null ? \"\" : ref).trim().replace(/^@/, \"\");\n  if (!/^e\\d{1,4}$/.test(normalized)) throw new Error(\"ref must look like e12 or @e12\");\n  return \"(() => { const el = document.querySelector('[data-winkit-ref=\\\"\" + normalized + \"\\\"]'); if (!el) return { miss: true }; \" + body + \" })()\";\n};\n\nconst STEP_SCHEMA = {\n  type: \"object\",\n  properties: {\n    action: { type: \"string\", enum: [\"fill\", \"click\", \"press\", \"select\", \"wait_for_selector\", \"wait_ms\"] },\n    target: { type: \"string\", description: \"@eN ref from browser_compact_snapshot or a CSS selector.\" },\n    text: { type: \"string\", description: \"fill text, or the key for press.\" },\n    key: { type: \"string\", description: \"press key, e.g. Enter.\" },\n    value: { type: \"string\", description: \"select option value.\" },\n    values: { type: \"array\", items: { type: \"string\" }, description: \"select option values (multi-select).\" },\n    ms: { type: \"number\", description: \"wait_ms duration.\" },\n    timeoutMs: { type: \"number\", description: \"wait_for_selector timeout.\" },\n    state: { type: \"string\", enum: [\"attached\", \"visible\", \"hidden\"], description: \"wait_for_selector state (default visible).\" },\n  },\n  required: [\"action\"],\n};\n\n// Only advertise the fast tools when browser-fast.cjs is available in this install.\nconst FAST_TOOLS = [\n  { name: \"browser_compact_snapshot\", description: \"Compact semantic snapshot of the VM Chromium tab: visible interactive elements get short refs (@e1, @e2...) with role, accessible label, value/state and rounded bounding boxes. Far fewer tokens than raw HTML; reuse refs with browser_click, browser_type or batch_browser_steps.\", inputSchema: { type: \"object\", properties: { maxElements: { type: \"integer\" }, maxLabel: { type: \"integer\" }, maxValue: { type: \"integer\" }, diff: { type: \"boolean\", description: \"true: return only changes vs the previous snapshot of the same URL (far fewer tokens); falls back to full snapshot on URL change.\" } } } },\n  { name: \"batch_browser_steps\", description: \"Run several browser steps in one call: fill, click, press, select, wait_for_selector, wait_ms. Targets are @eN refs from browser_compact_snapshot or CSS selectors. Returns per-step results and aborts on the first error by default.\", inputSchema: { type: \"object\", properties: { steps: { type: \"array\", items: STEP_SCHEMA, minItems: 1, maxItems: 25 }, abortOnError: { type: \"boolean\", description: \"false keeps going after a failed step (default true).\" } }, required: [\"steps\"] } },\n  { name: \"extract_structured_content\", description: \"Extract clean readable text, tables (headers + rows) and links from the VM Chromium tab under a strict character budget, with explicit truncation markers.\", inputSchema: { type: \"object\", properties: { maxChars: { type: \"integer\" }, maxTables: { type: \"integer\" }, maxTableRows: { type: \"integer\" }, maxLinks: { type: \"integer\" } } } },\n];\n\nconst TOOLS = [\n  { name: \"browser_navigate\", description: \"Navigate the VM Chromium tab to a URL.\", inputSchema: { type: \"object\", properties: { url: { type: \"string\" } }, required: [\"url\"] } },\n  { name: \"browser_snapshot\", description: \"List interactive DOM elements in the VM Chromium tab with refs (e1, e2...). Reports canvas count; canvases/WebGL need computer_act.\", inputSchema: { type: \"object\", properties: {} } },\n  { name: \"browser_click\", description: \"Click an element by ref from browser_snapshot or browser_compact_snapshot.\", inputSchema: { type: \"object\", properties: { ref: { type: \"string\" } }, required: [\"ref\"] } },\n  { name: \"browser_type\", description: \"Focus an element by ref and type text (replaces existing value).\", inputSchema: { type: \"object\", properties: { ref: { type: \"string\" }, text: { type: \"string\" }, submit: { type: \"boolean\" } }, required: [\"ref\", \"text\"] } },\n  { name: \"browser_read\", description: \"Return visible text of the page (truncated).\", inputSchema: { type: \"object\", properties: {} } },\n  { name: \"browser_dom_scene\", description: \"Read-only SceneV1 DOM evidence from the foreground tab: visible actionable elements with viewport rects, roles, labels, enabled/focused/sensitive flags, plus viewport geometry for desktop calibration. No page mutation.\", inputSchema: { type: \"object\", properties: {} } },\n].concat(fast ? FAST_TOOLS : []);\n\nasync function call(name, a) {\n  if (name === \"browser_navigate\") {\n    const url = String(a.url || \"\");\n    if (!/^(https?:|file:|about:)/.test(url)) throw new Error(\"only http(s), file and about URLs are allowed\");\n    return withPage(async (send) => { await send(\"Page.enable\"); await send(\"Page.navigate\", { url }); await new Promise((r) => setTimeout(r, 800)); return { url: await evaluate(send, \"location.href\"), title: await evaluate(send, \"document.title\") }; });\n  }\n  if (name === \"browser_snapshot\") return withPage(async (send) => {\n    const r = await evaluate(send, SNAPSHOT_JS);\n    if (r && Array.isArray(r.elements)) {\n      const map = {};\n      for (const el of r.elements) if (el && el.ref) map[\"@\" + el.ref] = { selector: '[data-winkit-ref=\"' + el.ref + '\"]' };\n      lastRefMap = map;\n    }\n    return r;\n  });\n  if (name === \"browser_dom_scene\") return domScene();\n  if (name === \"browser_compact_snapshot\") {\n    if (!fast) throw new Error(\"browser-fast.cjs is unavailable in this install\");\n    return withPage(async (send) => {\n      const snap = await fast.buildCompactDomSnapshot({ evaluate: (expr) => evaluate(send, expr) }, a);\n      lastRefMap = snap.refMap;\n      const prev = lastSnapshot;\n      lastSnapshot = snap;\n      if (a && a.diff && prev && typeof fast.diffCompactSnapshots === \"function\") {\n        const d = fast.diffCompactSnapshots(prev, snap);\n        if (d.diffable && d.text.length < snap.text.length) return { url: snap.url, title: snap.title, count: snap.count, total: snap.total, diff: true, changed: d.changed, added: d.added, removed: d.removed, unchanged: d.unchanged, text: d.text, refMap: snap.refMap };\n      }\n      return snap;\n    });\n  }\n  if (name === \"batch_browser_steps\") {\n    if (!fast) throw new Error(\"browser-fast.cjs is unavailable in this install\");\n    return withPage((send) => {\n      const page = fast.createDomPageAdapter((expr) => evaluate(send, expr));\n      return fast.runBatchSteps(a.steps, page, { refMap: lastRefMap, abortOnError: a.abortOnError, maxSteps: 25 });\n    });\n  }\n  if (name === \"extract_structured_content\") {\n    if (!fast) throw new Error(\"browser-fast.cjs is unavailable in this install\");\n    return withPage((send) => fast.extractStructuredContent({ evaluate: (expr) => evaluate(send, expr) }, a));\n  }\n  if (name === \"browser_click\") return withPage((send) => evaluate(send, refExpr(a.ref, \"el.scrollIntoView({block:'center'}); el.click(); return { clicked: true };\")));\n  if (name === \"browser_type\") return withPage((send) => evaluate(send, refExpr(a.ref, \"el.focus(); if ('value' in el) { el.value = \" + JSON.stringify(String(a.text || \"\")) + \"; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); } else { el.textContent = \" + JSON.stringify(String(a.text || \"\")) + \"; } \" + (a.submit ? \"el.form && el.form.requestSubmit ? el.form.requestSubmit() : el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));\" : \"\") + \" return { typed: true };\")));\n  if (name === \"browser_read\") return withPage(async (send) => ({ url: await evaluate(send, \"location.href\"), text: String(await evaluate(send, \"document.body ? document.body.innerText : ''\")).slice(0, 12000) }));\n  throw new Error(\"unknown tool \" + name);\n}\n\n// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.\nconst SUPPORTED_PROTOCOL_VERSIONS = [\"2024-11-05\", \"2025-03-26\", \"2025-06-18\", \"2025-11-25\"];\nfunction negotiateProtocolVersion(requested) {\n  return typeof requested === \"string\" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];\n}\nconst out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: \"2.0\" }, m)) + \"\\n\");\nasync function handle(msg) {\n  if (msg.id === undefined || msg.id === null) return;\n  const id = msg.id;\n  if (msg.method === \"initialize\") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: \"browser-local\", version: \"1.0.0\" } } });\n  if (msg.method === \"tools/list\") return out({ id, result: { tools: TOOLS } });\n  if (msg.method === \"ping\") return out({ id, result: {} });\n  if (msg.method === \"tools/call\") {\n    const p = msg.params || {};\n    try {\n      const r = await call(p.name, p.arguments || {});\n      return out({ id, result: { content: [{ type: \"text\", text: JSON.stringify(r) }], isError: !!(r && r.miss) } });\n    } catch (e) {\n      return out({ id, result: { isError: true, content: [{ type: \"text\", text: String(e.message || e) }] } });\n    }\n  }\n  out({ id, error: { code: -32601, message: \"method not found\" } });\n}\nlet buf = \"\";\n// Only serve stdio when executed as an MCP server; importing for tests must not hold stdin open.\nif (require.main === module) process.stdin.on(\"data\", (d) => {\n  buf += d;\n  let i;\n  while ((i = buf.indexOf(\"\\n\")) >= 0) {\n    const line = buf.slice(0, i).trim();\n    buf = buf.slice(i + 1);\n    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }\n  }\n});\n\nmodule.exports = Object.assign(module.exports || {}, { negotiateProtocolVersion, domScene, DOM_SCENE_JS });\n","plugins-mcp.cjs":"#!/usr/bin/env node\n// winkit-plugins meta-MCP (docs/notes/04). One server, three tools, so plugin actions do not bloat\n// the tool schema. Manifests live in /workspace/.winkit/plugins/*.json (or /opt/winkit/plugins).\n// Shell actions run with execFile and argv arrays only; arguments are substituted as whole argv\n// elements, never interpolated into a shell string.\n\"use strict\";\nconst fs = require(\"fs\");\nconst path = require(\"path\");\nconst { execFile } = require(\"child_process\");\nconst crypto = require(\"crypto\");\nconst http = require(\"http\");\nconst net = require(\"net\");\n\nconst DIRS = (process.env.WINKIT_PLUGIN_DIRS || \"/workspace/.winkit/plugins:/workspace/.winkit/adapters/company:/opt/winkit/plugins\").split(\":\").filter(Boolean);\nconst ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;\nconst ACTION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;\n\nfunction validateManifest(m, file) {\n  if (!m || typeof m !== \"object\") return \"manifest must be an object\";\n  if (typeof m.id !== \"string\" || !ID_RE.test(m.id)) return \"invalid plugin id in \" + file;\n  if (m.mcp !== undefined) {\n    if (!m.mcp || typeof m.mcp.command !== \"string\") return \"mcp.command must be a string\";\n    return null;\n  }\n  if (!m.actions || typeof m.actions !== \"object\") return \"manifest needs actions or mcp\";\n  for (const [name, a] of Object.entries(m.actions)) {\n    if (!ACTION_RE.test(name)) return \"invalid action name \" + name;\n    if (!a || (a.type !== \"shell\" && a.type !== \"cdp_eval\")) return \"action \" + name + \" must be shell or cdp_eval\";\n    if (a.type === \"shell\") {\n      if (!Array.isArray(a.argv) || !a.argv.length || !a.argv.every((x) => typeof x === \"string\")) return \"shell action \" + name + \" needs argv string array\";\n      if (/[\\/]/.test(a.argv[0]) && !a.argv[0].startsWith(\"/usr/\") && !a.argv[0].startsWith(\"/opt/\") && !a.argv[0].startsWith(\"/workspace/\")) return \"shell binary path not allowed for \" + name;\n    }\n    if (a.type === \"cdp_eval\" && typeof a.expression !== \"string\") return \"cdp_eval action \" + name + \" needs expression\";\n  }\n  return null;\n}\n\n\n/* ── Adapter sandbox enforcement (mirror of shared/app-adapters.mjs) ──────\n * shared/ is not shipped into the VM, so the scope/gate rules are mirrored\n * here in CJS; tests assert both agree on the escape shapes. Deny by\n * default: a declared sandbox allowlist is exhaustive and a miss is a hard\n * deny (approval cannot widen scope); an undeclared legacy manifest may\n * only touch concrete network/fs targets with explicit human approval.\n * Every invocation appends a redacted audit event (adapter-audit.jsonl).\n */\nconst RUN_DIR = process.env.WINKIT_RUN_DIR || \"/run/winkit\";\nconst APPROVALS_DIR = path.join(RUN_DIR, \"approvals\");\nconst APPROVAL_TIMEOUT_MS = Number(process.env.WINKIT_APPROVAL_TIMEOUT_MS || 15 * 60 * 1000);\nconst WORKSPACE = fs.existsSync(\"/workspace\") ? \"/workspace\" : process.cwd();\nconst AUDIT_FILE = process.env.WINKIT_ADAPTER_AUDIT || path.join(WORKSPACE, \".winkit\", \"adapter-audit.jsonl\");\nconst PRIVATE_HOST_RE = /(^|\\.)(localhost|local|internal|intranet|home|lan)$/;\nconst VERSION_RE = /^\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?$/;\n\nfunction canonicalJson(v) {\n  if (Array.isArray(v)) return \"[\" + v.map(canonicalJson).join(\",\") + \"]\";\n  if (v && typeof v === \"object\") return \"{\" + Object.keys(v).sort().map((k) => JSON.stringify(k) + \":\" + canonicalJson(v[k])).join(\",\") + \"}\";\n  return JSON.stringify(v) ?? \"null\";\n}\nfunction manifestSignatureOk(m) {\n  if (typeof m.signature !== \"string\") return false;\n  const unsigned = Object.assign({}, m); delete unsigned.signature; delete unsigned.file; delete unsigned.source;\n  return m.signature === \"sha256:\" + crypto.createHash(\"sha256\").update(canonicalJson(unsigned)).digest(\"hex\");\n}\nfunction normalizeSandbox(m) {\n  if (!m.sandbox || typeof m.sandbox !== \"object\") return { declared: false, network: { egress: \"undeclared\", hosts: [] }, fs: { read: [], write: [] } };\n  const sb = m.sandbox;\n  return {\n    declared: true,\n    network: { egress: [\"none\", \"allowlist\", \"open\"].includes(sb.network && sb.network.egress) ? sb.network.egress : \"none\", hosts: Array.isArray(sb.network && sb.network.hosts) ? sb.network.hosts : [] },\n    fs: { read: Array.isArray(sb.fs && sb.fs.read) ? sb.fs.read : [], write: Array.isArray(sb.fs && sb.fs.write) ? sb.fs.write : [] },\n  };\n}\nfunction hostAllowed(host, hosts) {\n  return hosts.some((h) => h.startsWith(\"*.\") ? host.endsWith(h.slice(1)) && host !== h.slice(2) : host === h);\n}\nfunction checkUrl(sandbox, raw) {\n  let u;\n  try { u = new URL(String(raw)); } catch (e) { return { kind: \"network\", target: String(raw).slice(0, 200), allowed: false, hard: true, reason: \"unparseable URL\" }; }\n  const host = u.hostname.toLowerCase().replace(/\\.$/, \"\");\n  const shown = u.protocol + \"//\" + host + (u.port ? \":\" + u.port : \"\");\n  const deny = (reason, hard) => ({ kind: \"network\", target: shown, allowed: false, hard: hard !== false, reason });\n  if (u.protocol !== \"https:\") return deny(\"only https egress is allowed (\" + u.protocol + \")\");\n  if (u.username || u.password) return deny(\"URL credentials are not allowed (host-spoofing shape)\");\n  if (/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(host) || host.includes(\":\")) return deny(\"IP-literal hosts are not allowed\");\n  if (PRIVATE_HOST_RE.test(host) || host === \"localhost\") return deny(\"private/loopback host\");\n  if (!sandbox.declared) return deny(\"no declared sandbox scope (deny by default)\", false);\n  if (sandbox.network.egress === \"none\") return deny(\"sandbox declares no network egress\");\n  if (sandbox.network.egress === \"open\") return { kind: \"network\", target: shown, allowed: true, hard: false, reason: \"open egress declared\" };\n  return hostAllowed(host, sandbox.network.hosts)\n    ? { kind: \"network\", target: shown, allowed: true, hard: false, reason: \"host on allowlist\" }\n    : deny(\"host \" + host + \" not on allowlist\");\n}\nfunction normalizeScopePath(raw) {\n  const p = String(raw == null ? \"\" : raw);\n  if (!p || p.length > 500 || p.includes(\"\\0\") || p.includes(\"\\\\\")) return null;\n  if (p === \"~\" || p.startsWith(\"~/\")) return null;\n  let rel = p;\n  if (rel === \"/workspace\") rel = \".\";\n  else if (rel.startsWith(\"/workspace/\")) rel = rel.slice(\"/workspace/\".length);\n  else if (rel.startsWith(\"/\")) return null;\n  const parts = [];\n  for (const seg of rel.split(\"/\")) {\n    if (!seg || seg === \".\") continue;\n    if (seg === \"..\") return null;\n    parts.push(seg);\n  }\n  return parts.join(\"/\") || \".\";\n}\nconst WORKSPACE_ROOTS = [...new Set([WORKSPACE, ...DIRS.map((d) => {\n  const parts = d.split(path.sep);\n  const i = parts.lastIndexOf(\".winkit\");\n  return i > 0 ? parts.slice(0, i).join(path.sep) || path.sep : null;\n}).filter(Boolean)])];\nfunction checkPath(sandbox, raw, access) {\n  const shown = String(raw == null ? \"\" : raw).slice(0, 200);\n  let mapped = raw;\n  if (typeof raw === \"string\") {\n    for (const root of WORKSPACE_ROOTS) {\n      if (raw === root) { mapped = \".\"; break; }\n      if (raw.startsWith(root + \"/\")) { mapped = raw.slice(root.length + 1); break; }\n    }\n  }\n  const rel = normalizeScopePath(mapped);\n  const deny = (reason, hard) => ({ kind: \"fs\", target: shown, access, allowed: false, hard: hard !== false, reason });\n  if (rel === null) return deny(\"path escapes the workspace or is malformed\", sandbox.declared);\n  // Symlink escape: an existing path must realpath inside the workspace.\n  try {\n    const real = fs.realpathSync(path.join(WORKSPACE, rel));\n    const root = fs.realpathSync(WORKSPACE);\n    if (real !== root && !real.startsWith(root + path.sep)) return deny(\"path resolves outside the workspace (symlink)\");\n  } catch (e) { /* not existing yet: lexical check above governs */ }\n  if (!sandbox.declared) return { kind: \"fs\", target: rel, access, allowed: true, hard: false, reason: \"workspace-internal path, undeclared sandbox\" };\n  const lists = access === \"write\" ? [sandbox.fs.write] : [sandbox.fs.read, sandbox.fs.write];\n  const ok = lists.some((list) => list.some((entry) => {\n    const e = normalizeScopePath(entry);\n    return e !== null && (e === \".\" || rel === e || rel.startsWith(e + \"/\"));\n  }));\n  return ok\n    ? { kind: \"fs\", target: rel, access, allowed: true, hard: false, reason: access + \" path on allowlist\" }\n    : deny(access + \" path \" + rel + \" not on allowlist\");\n}\nfunction scopeRequestFromArgs(args, access) {\n  const urls = [], paths = [], seen = new Set();\n  const visit = (v, depth) => {\n    if (depth > 6 || urls.length + paths.length > 96) return;\n    if (typeof v === \"string\") {\n      for (const m of v.matchAll(/https?:\\/\\/[^\\s\"'<>\\\\)]+/gi)) if (!seen.has(m[0])) { seen.add(m[0]); urls.push(m[0]); }\n      const s = v.trim();\n      if (!/https?:\\/\\//i.test(s) && (s.startsWith(\"/\") || s.startsWith(\"~/\") || s.startsWith(\"../\") || /^[\\w.-]+(\\/[\\w.-]+)+$/.test(s))) {\n        if (!seen.has(s)) { seen.add(s); paths.push({ path: s, access }); }\n      }\n      return;\n    }\n    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));\n    if (v && typeof v === \"object\") return Object.values(v).forEach((x) => visit(x, depth + 1));\n  };\n  visit(args, 0);\n  return { urls, paths };\n}\nfunction scopeDecision(sandbox, request) {\n  const checks = [];\n  for (const url of request.urls.slice(0, 32)) checks.push(checkUrl(sandbox, url));\n  for (const e of request.paths.slice(0, 64)) checks.push(checkPath(sandbox, e.path, e.access));\n  const denied = checks.filter((c) => !c.allowed);\n  return {\n    allowed: denied.length === 0,\n    hardDeny: denied.some((c) => c.hard),\n    approvable: denied.length > 0 && denied.every((c) => !c.hard),\n    checks, reasons: denied.map((c) => c.reason),\n  };\n}\n/** low=auto, medium=notify, high=explicit approval; hard scope deny never executes. */\nfunction riskGate(m, sandbox, scope) {\n  const riskTier = [\"read\", \"write\", \"execute\", \"destructive_or_external\"].includes(m.riskTier) ? m.riskTier : \"execute\";\n  const signed = manifestSignatureOk(m);\n  const reasons = [];\n  if (scope.hardDeny) return { tier: \"high\", action: \"deny\", riskTier, reasons: scope.reasons };\n  if (scope.approvable) return { tier: \"high\", action: \"approve\", riskTier, reasons: scope.reasons };\n  if (riskTier === \"destructive_or_external\") reasons.push(\"riskTier destructive_or_external\");\n  if (sandbox.network.egress === \"open\") reasons.push(\"open network egress\");\n  if ((m.authScope === \"company\" || m.authScope === \"user\") && !signed) reasons.push(m.authScope + \" authScope on an unsigned adapter\");\n  if (reasons.length) return { tier: \"high\", action: \"approve\", riskTier, reasons };\n  if (riskTier === \"write\" || riskTier === \"execute\") return { tier: \"medium\", action: \"notify\", riskTier, reasons: [\"riskTier \" + riskTier] };\n  if (!sandbox.declared) return { tier: \"medium\", action: \"notify\", riskTier, reasons: [\"no declared sandbox scope\"] };\n  return { tier: \"low\", action: \"auto\", riskTier, reasons: [] };\n}\nfunction auditInvocation(entry) {\n  try {\n    fs.mkdirSync(path.dirname(AUDIT_FILE), { recursive: true });\n    fs.appendFileSync(AUDIT_FILE, JSON.stringify(entry) + \"\\n\", { mode: 0o600 });\n  } catch (e) { /* audit persistence must not break invocation */ }\n}\n\n/* ── Egress mediation ────────────────────────────────────────────────────\n * Arg inspection cannot see URLs an adapter constructs internally. For\n * shell actions we start a per-invocation allowlist proxy on 127.0.0.1\n * (ephemeral port) and inject HTTP(S)_PROXY into the child env, so\n * proxy-honoring tools (curl/wget/git/most HTTP libs) can only CONNECT\n * to allowlisted https hosts on 443; everything else gets 403 and an\n * adapter-egress audit event. Plain-http absolute-form requests are\n * denied (https-only policy). Honest tail: a child that ignores proxy\n * env and opens raw sockets, or tunnels via DNS, is NOT mediated here —\n * that needs VM network policy (netns/iptables), which this process\n * cannot impose from inside the VM. cdp_eval expressions are scanned\n * for URL literals and denied on non-allowlisted literals; URLs built\n * at runtime in the page remain unmediated (named, not hidden).\n */\nfunction egressDecision(sandbox, host, port) {\n  const h = String(host || \"\").toLowerCase().replace(/\\.$/, \"\");\n  if (!h || /[@\\s/]/.test(h)) return { allowed: false, reason: \"malformed CONNECT host\" };\n  if (Number(port) !== 443) return { allowed: false, reason: \"only port 443 egress is mediated (got \" + port + \")\" };\n  const c = checkUrl(sandbox, \"https://\" + h + \"/\");\n  return { allowed: c.allowed, reason: c.reason, target: \"https://\" + h };\n}\nfunction startEgressProxy(sandbox, onDecision) {\n  return new Promise((resolve, reject) => {\n    const server = http.createServer((req, res) => {\n      const d = { allowed: false, reason: \"plain http egress denied (https CONNECT only)\", target: String(req.url || \"\").slice(0, 200) };\n      if (onDecision) onDecision(d);\n      res.writeHead(403, { \"content-type\": \"text/plain\" }); res.end(\"adapter egress denied: \" + d.reason);\n    });\n    server.on(\"connect\", (req, clientSocket, head) => {\n      const raw = String(req.url || \"\");\n      const i = raw.lastIndexOf(\":\");\n      const host = i > 0 ? raw.slice(0, i) : raw;\n      const port = i > 0 ? raw.slice(i + 1) : \"443\";\n      const d = egressDecision(sandbox, host, port);\n      if (onDecision) onDecision(d);\n      if (!d.allowed) {\n        clientSocket.write(\"HTTP/1.1 403 Forbidden\\r\\ncontent-type: text/plain\\r\\n\\r\\nadapter egress denied: \" + d.reason);\n        clientSocket.destroy();\n        return;\n      }\n      const upstream = net.connect(443, host, () => {\n        clientSocket.write(\"HTTP/1.1 200 Connection Established\\r\\n\\r\\n\");\n        if (head && head.length) upstream.write(head);\n        upstream.pipe(clientSocket); clientSocket.pipe(upstream);\n      });\n      upstream.on(\"error\", () => clientSocket.destroy());\n      clientSocket.on(\"error\", () => upstream.destroy());\n    });\n    server.on(\"error\", reject);\n    server.listen(0, \"127.0.0.1\", () => resolve({\n      port: server.address().port,\n      url: \"http://127.0.0.1:\" + server.address().port,\n      close: () => new Promise((r) => server.close(r)),\n    }));\n  });\n}\nfunction cdpLiteralEgress(sandbox, expression) {\n  const denied = [];\n  for (const m of String(expression || \"\").matchAll(/https?:\\/\\/[^\\s\"'<>\\\\)`]+/gi)) {\n    const c = checkUrl(sandbox, m[0]);\n    if (!c.allowed) denied.push({ target: c.target, reason: c.reason });\n  }\n  return denied;\n}\n\nconst sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n/** Explicit human approval via the same /run/winkit/approvals protocol as the pretool hook. */\nasync function requestApproval(tool, reason, summary) {\n  fs.mkdirSync(APPROVALS_DIR, { recursive: true });\n  const id = crypto.randomBytes(8).toString(\"hex\");\n  const file = path.join(APPROVALS_DIR, id + \".json\");\n  const record = { id, tool, reason, input: String(summary || \"\").slice(0, 2000), status: \"pending\", createdAt: new Date().toISOString() };\n  fs.writeFileSync(file + \".tmp\", JSON.stringify(record));\n  fs.renameSync(file + \".tmp\", file);\n  const start = Date.now();\n  while (Date.now() - start < APPROVAL_TIMEOUT_MS) {\n    try {\n      const cur = JSON.parse(fs.readFileSync(file, \"utf8\"));\n      if (cur.status === \"approved\") return { approved: true, id };\n      if (cur.status === \"denied\") return { approved: false, id, note: cur.note };\n    } catch (e) {}\n    await sleep(300);\n  }\n  try { fs.writeFileSync(file, JSON.stringify(Object.assign(record, { status: \"expired\" }))); } catch (e) {}\n  return { approved: false, id, note: \"approval timed out\" };\n}\nfunction notifyInvocation(tool, reason, summary) {\n  try {\n    fs.mkdirSync(APPROVALS_DIR, { recursive: true });\n    const id = crypto.randomBytes(8).toString(\"hex\");\n    const record = { id, tool, reason, input: String(summary || \"\").slice(0, 2000), status: \"notified\", createdAt: new Date().toISOString() };\n    fs.writeFileSync(path.join(APPROVALS_DIR, id + \".json\"), JSON.stringify(record));\n    return id;\n  } catch (e) { return null; }\n}\n\nfunction loadPlugins() {\n  const plugins = new Map();\n  const errors = [];\n  for (const dir of DIRS) {\n    let files = [];\n    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(\".json\")); } catch (e) { continue; }\n    for (const f of files) {\n      const full = path.join(dir, f);\n      try {\n        const m = JSON.parse(fs.readFileSync(full, \"utf8\"));\n        const problem = validateManifest(m, full);\n        if (problem) { errors.push(problem); continue; }\n        const isCompany = full.includes(path.join(\"adapters\", \"company\"));\n        // Company adapters must stay signed + versioned at execution too:\n        // unsigned, unversioned or tampered manifests fail closed, never downgrade.\n        if (isCompany && (!VERSION_RE.test(m.version || \"\") || !manifestSignatureOk(m))) {\n          errors.push(full + \": company adapter requires valid version + signature\");\n          continue;\n        }\n        if (m.signature !== undefined && !manifestSignatureOk(m)) {\n          errors.push(full + \": adapter signature mismatch\");\n          continue;\n        }\n        if (!plugins.has(m.id)) plugins.set(m.id, Object.assign({ file: full, source: isCompany ? \"company\" : \"workspace\" }, m));\n      } catch (e) {\n        errors.push(full + \": \" + e.message);\n      }\n    }\n  }\n  return { plugins, errors };\n}\n\nfunction listActive() {\n  const { plugins, errors } = loadPlugins();\n  return {\n    plugins: [...plugins.values()].map((p) => ({ id: p.id, name: p.name || p.id, kind: p.mcp ? \"mcp\" : \"declarative\", description: p.description || \"\", match: p.match || {}, actions: p.mcp ? [] : Object.keys(p.actions || {}), version: p.version || \"0.0.0\", surfaces: Array.isArray(p.surfaces) && p.surfaces.length ? p.surfaces : [\"plugin\"], riskTier: p.riskTier || \"execute\", authScope: p.authScope || \"workspace\", signed: typeof p.signature === \"string\" && p.signature.startsWith(\"sha256:\") })),\n    errors,\n  };\n}\n\nfunction describe(id) {\n  const p = loadPlugins().plugins.get(String(id));\n  if (!p) throw new Error(\"unknown plugin \" + id);\n  if (p.mcp) return { id: p.id, kind: \"mcp\", mcp: { command: p.mcp.command, args: p.mcp.args || [] }, description: p.description || \"\" };\n  const actions = {};\n  for (const [n, a] of Object.entries(p.actions)) actions[n] = { type: a.type, description: a.description || \"\", args: a.args || [] };\n  return { id: p.id, kind: \"declarative\", description: p.description || \"\", match: p.match || {}, actions };\n}\n\nfunction substituteArgv(argv, args) {\n  return argv.map((part) => part.replace(/\\{\\{\\s*([a-zA-Z0-9_]+)\\s*\\}\\}/g, (_, k) => {\n    if (!args || args[k] === undefined) throw new Error(\"missing argument \" + k);\n    return String(args[k]);\n  }));\n}\n\nasync function cdpEval(expression) {\n  const port = process.env.WINKIT_CDP_PORT || \"9222\";\n  const list = await (await fetch(\"http://127.0.0.1:\" + port + \"/json/list\")).json();\n  const page = list.find((t) => t.type === \"page\");\n  if (!page) throw new Error(\"no Chromium page on CDP\");\n  const ws = new WebSocket(page.webSocketDebuggerUrl);\n  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(\"CDP websocket failed\")); });\n  try {\n    return await new Promise((res, rej) => {\n      ws.onmessage = (m) => { const msg = JSON.parse(String(m.data)); if (msg.id === 1) res(msg.result && msg.result.result ? msg.result.result.value : msg.result); };\n      ws.send(JSON.stringify({ id: 1, method: \"Runtime.evaluate\", params: { expression, returnByValue: true, awaitPromise: true } }));\n      setTimeout(() => rej(new Error(\"CDP timeout\")), 20000);\n    });\n  } finally {\n    ws.close();\n  }\n}\n\nasync function invoke(id, action, args) {\n  const started = Date.now();\n  const p = loadPlugins().plugins.get(String(id));\n  if (!p) throw new Error(\"unknown plugin \" + id);\n  if (p.mcp) throw new Error(\"plugin \" + id + \" is a full MCP plugin; call its own tools\");\n  const a = p.actions[String(action)];\n  if (!a) throw new Error(\"unknown action \" + action);\n  args = args && typeof args === \"object\" ? args : {};\n  const sandbox = normalizeSandbox(p);\n  const access = p.riskTier === \"write\" || p.riskTier === \"destructive_or_external\" ? \"write\" : \"read\";\n  const scope = scopeDecision(sandbox, scopeRequestFromArgs(args, access));\n  const gate = riskGate(p, sandbox, scope);\n  const surface = a.type === \"cdp_eval\" ? \"dom\" : \"plugin\";\n  const provenance = {\n    adapterId: p.id, version: p.version || \"0.0.0\", surface, surfaceSource: \"default\",\n    why: \"declared action \" + String(action) + \" on \" + surface + \" surface\",\n    label: p.id + \" · \" + surface + \" (default)\",\n    gate: { tier: gate.tier, action: gate.action },\n    scope: { decision: scope.allowed ? \"allow\" : \"deny\", reasons: scope.reasons },\n  };\n  const audit = (outcome, decidedBy) => auditInvocation({\n    t: new Date().toISOString(), type: \"winkit\", event: \"adapter-invoked\",\n    adapterId: p.id, version: p.version || \"0.0.0\", action: String(action).slice(0, 64),\n    surface, surfaceSource: \"default\", riskTier: gate.riskTier,\n    scope: {\n      decision: scope.allowed ? \"allow\" : \"deny\", hardDeny: scope.hardDeny,\n      reasons: scope.reasons.slice(0, 8),\n      targets: scope.checks.slice(0, 16).map((c) => ({ kind: c.kind, target: String(c.target).slice(0, 200), allowed: c.allowed })),\n    },\n    approval: { tier: gate.tier, action: gate.action, decidedBy },\n    outcome, durationMs: Date.now() - started,\n    provenance: { source: p.source || \"workspace\", trust: manifestSignatureOk(p) ? \"signed\" : \"unsigned\" },\n  });\n  if (gate.action === \"deny\") {\n    audit(\"denied-scope\", \"policy\");\n    return { ok: false, code: 403, error: \"adapter scope denied: \" + scope.reasons.join(\"; \"), adapter: provenance };\n  }\n  if (gate.action === \"approve\") {\n    const r = await requestApproval(\"plugin_invoke:\" + p.id + \":\" + String(action),\n      \"adapter \" + p.id + \" (\" + gate.tier + \" risk): \" + gate.reasons.join(\"; \"),\n      JSON.stringify({ adapter: p.id, action: String(action), targets: scope.checks.map((c) => c.target) }));\n    if (!r.approved) {\n      audit(\"denied-approval\", \"human\");\n      return { ok: false, code: 403, error: \"adapter invocation not approved\" + (r.note ? \": \" + r.note : \"\"), adapter: provenance };\n    }\n    provenance.approvalId = r.id;\n  } else if (gate.action === \"notify\") {\n    provenance.notificationId = notifyInvocation(\"plugin_invoke:\" + p.id + \":\" + String(action),\n      \"adapter \" + p.id + \" (\" + gate.tier + \" risk): \" + gate.reasons.join(\"; \"),\n      JSON.stringify({ adapter: p.id, action: String(action) }));\n  }\n  const decidedBy = gate.action === \"approve\" ? \"human\" : \"policy\";\n  try {\n    let result;\n    if (a.type === \"shell\") {\n      const argv = substituteArgv(a.argv, args);\n      const proxy = await startEgressProxy(sandbox, (d) => auditInvocation({\n        t: new Date().toISOString(), type: \"winkit\", event: \"adapter-egress\",\n        adapterId: p.id, action: String(action).slice(0, 64), surface,\n        scope: { decision: d.allowed ? \"allow\" : \"deny\", reasons: [d.reason], targets: [{ kind: \"network\", target: String(d.target || \"\").slice(0, 200), allowed: d.allowed }] },\n        approval: { tier: gate.tier, action: gate.action, decidedBy },\n        outcome: d.allowed ? \"egress-allowed\" : \"egress-denied\",\n        provenance: { source: p.source || \"workspace\", trust: manifestSignatureOk(p) ? \"signed\" : \"unsigned\" },\n      }));\n      provenance.egress = { mediation: \"proxy-env\", proxy: proxy.url };\n      try {\n        result = await new Promise((resolve) => {\n          execFile(argv[0], argv.slice(1), {\n            cwd: WORKSPACE, timeout: Math.min(120000, a.timeoutMs || 30000), maxBuffer: 1 << 22, shell: false,\n            env: Object.assign({}, process.env, {\n              HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, http_proxy: proxy.url, https_proxy: proxy.url,\n              NO_PROXY: \"\", no_proxy: \"\", WINKIT_ADAPTER_EGRESS: \"allowlist-proxy\",\n            }),\n          }, (err, stdout, stderr) => {\n            resolve({ ok: !err, code: err && typeof err.code === \"number\" ? err.code : err ? 1 : 0, stdout: String(stdout).slice(-20000), stderr: String(stderr).slice(-4000) });\n          });\n        });\n      } finally { await proxy.close(); }\n    } else {\n      const expr = substituteArgv([a.expression], args)[0];\n      const denied = cdpLiteralEgress(sandbox, expr);\n      if (denied.length) {\n        audit(\"denied-egress-literal\", decidedBy);\n        return { ok: false, code: 403, error: \"adapter egress denied: \" + denied.map((d) => d.target + \" (\" + d.reason + \")\").join(\"; \"), adapter: provenance };\n      }\n      provenance.egress = { mediation: \"cdp-literal-scan\" };\n      result = { ok: true, value: await cdpEval(expr) };\n    }\n    audit(result.ok ? \"ok\" : \"error\", decidedBy);\n    return Object.assign(result, { adapter: provenance });\n  } catch (e) {\n    audit(\"error\", decidedBy);\n    throw e;\n  }\n}\n\nconst TOOLS = [\n  { name: \"plugin_list_active\", description: \"List installed winkit plugins (Tier 0 app adapters).\", inputSchema: { type: \"object\", properties: {} } },\n  { name: \"plugin_describe\", description: \"Describe a plugin's actions and arguments.\", inputSchema: { type: \"object\", properties: { plugin_id: { type: \"string\" } }, required: [\"plugin_id\"] } },\n  { name: \"plugin_invoke\", description: \"Invoke a plugin action by id. Prefer plugins over shell, DOM or vision when one matches the app.\", inputSchema: { type: \"object\", properties: { plugin_id: { type: \"string\" }, action: { type: \"string\" }, args: { type: \"object\" } }, required: [\"plugin_id\", \"action\"] } },\n];\n\n// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.\nconst SUPPORTED_PROTOCOL_VERSIONS = [\"2024-11-05\", \"2025-03-26\", \"2025-06-18\", \"2025-11-25\"];\nfunction negotiateProtocolVersion(requested) {\n  return typeof requested === \"string\" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];\n}\nconst out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: \"2.0\" }, m)) + \"\\n\");\nasync function handle(msg) {\n  if (msg.id === undefined || msg.id === null) return;\n  const id = msg.id;\n  if (msg.method === \"initialize\") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: \"winkit-plugins\", version: \"1.0.0\" } } });\n  if (msg.method === \"tools/list\") return out({ id, result: { tools: TOOLS } });\n  if (msg.method === \"ping\") return out({ id, result: {} });\n  if (msg.method === \"tools/call\") {\n    const p = msg.params || {};\n    const a = p.arguments || {};\n    try {\n      let r;\n      if (p.name === \"plugin_list_active\") r = listActive();\n      else if (p.name === \"plugin_describe\") r = describe(a.plugin_id);\n      else if (p.name === \"plugin_invoke\") r = await invoke(a.plugin_id, a.action, a.args);\n      else throw new Error(\"unknown tool \" + p.name);\n      return out({ id, result: { content: [{ type: \"text\", text: JSON.stringify(r) }], isError: r && r.ok === false } });\n    } catch (e) {\n      return out({ id, result: { isError: true, content: [{ type: \"text\", text: String(e.message || e) }] } });\n    }\n  }\n  out({ id, error: { code: -32601, message: \"method not found\" } });\n}\nlet buf = \"\";\n// Only serve stdio when executed as an MCP server; importing for tests must not hold stdin open.\nif (require.main === module) process.stdin.on(\"data\", (d) => {\n  buf += d;\n  let i;\n  while ((i = buf.indexOf(\"\\n\")) >= 0) {\n    const line = buf.slice(0, i).trim();\n    buf = buf.slice(i + 1);\n    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }\n  }\n});\n\nmodule.exports = { validateManifest, substituteArgv, loadPlugins, negotiateProtocolVersion, invoke, normalizeSandbox, scopeDecision, scopeRequestFromArgs, riskGate, manifestSignatureOk, egressDecision, startEgressProxy, cdpLiteralEgress };\n","contexts-mcp.cjs":"#!/usr/bin/env node\n// winkit-contexts MCP (built-in). Lets Claude Code discover the workspace's contexts and read\n// all or part of each one on demand, so context bodies never have to be inlined into the prompt.\n//\n// The host daemon writes <workspace>/.winkit/contexts/index.json before every run: metadata plus a\n// workspace-relative `source` path per context. Content is read from those files at call time, and\n// every read is capped at the user's configured max-context-per-turn budget (maxContextTokens).\n\"use strict\";\nconst fs = require(\"fs\");\nconst path = require(\"path\");\n\nconst WORKSPACE = process.env.WINKIT_WORKSPACE || \"/workspace\";\nconst INDEX_FILE = process.env.WINKIT_CONTEXTS_FILE || path.join(WORKSPACE, \".winkit\", \"contexts\", \"index.json\");\nconst STATE_FILE = process.env.WINKIT_CONTEXTS_STATE_FILE || path.join(WORKSPACE, \".winkit\", \"contexts\", \"state.json\");\nconst CHARS_PER_TOKEN = 4;\nconst CONTEXT_STATES = [\"pinned\", \"auto\", \"pruned\"];\nconst DANGEROUS_IDS = new Set([\"__proto__\", \"constructor\", \"prototype\"]);\nconst DEFAULT_MAX_CONTEXT_TOKENS = 200000;\nconst MIN_MAX_CONTEXT_TOKENS = 1000;\nconst MAX_MAX_CONTEXT_TOKENS = 1000000;\nconst MAX_CONTEXT_BYTES = 64 * 1024 * 1024;\nconst MAX_SECTIONS = 200;\nconst MAX_SEARCH_RESULTS = 100;\nconst MAX_QUERY_LENGTH = 200;\nconst SNIPPET_CHARS = 240;\n\nconst estimateTokens = (chars) => Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN);\n\nfunction normalizeBudget(value) {\n  const n = Number(value);\n  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_CONTEXT_TOKENS;\n  return Math.round(Math.min(MAX_MAX_CONTEXT_TOKENS, Math.max(MIN_MAX_CONTEXT_TOKENS, n)));\n}\n\n/** Resolves a workspace-relative source path, refusing anything that escapes the workspace. */\nfunction resolveSource(root, source) {\n  if (typeof source !== \"string\" || !source || path.isAbsolute(source) || source.includes(\"\\0\")) return null;\n  const base = path.resolve(root);\n  const full = path.resolve(base, source);\n  if (full !== base && !full.startsWith(base + path.sep)) return null;\n  try {\n    const real = fs.realpathSync(full);\n    const realBase = fs.realpathSync(base);\n    if (real !== realBase && !real.startsWith(realBase + path.sep)) return null;\n    if (!fs.statSync(real).isFile()) return null;\n    return real;\n  } catch (e) {\n    return null;\n  }\n}\n\nfunction loadIndex(indexFile = INDEX_FILE, workspace = WORKSPACE) {\n  let raw;\n  try {\n    raw = JSON.parse(fs.readFileSync(indexFile, \"utf8\"));\n  } catch (e) {\n    return { version: 1, maxContextTokens: DEFAULT_MAX_CONTEXT_TOKENS, contexts: [], workspace, missing: true };\n  }\n  const contexts = Array.isArray(raw && raw.contexts) ? raw.contexts.filter((c) => c && typeof c.id === \"string\") : [];\n  return {\n    version: 1,\n    workspaceId: raw && typeof raw.workspaceId === \"string\" ? raw.workspaceId : undefined,\n    maxContextTokens: normalizeBudget(raw && raw.maxContextTokens),\n    generatedAt: raw && raw.generatedAt,\n    contexts,\n    workspace,\n  };\n}\n\nfunction isSafeContextId(id) {\n  return typeof id === \"string\" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/.test(id) && !DANGEROUS_IDS.has(id);\n}\n\n/** Defensive read of the state sidecar; corrupt or hostile content becomes an empty state. */\nfunction normalizeState(raw) {\n  const out = { version: 1, states: {} };\n  const states = raw && typeof raw === \"object\" && raw.states && typeof raw.states === \"object\" && !Array.isArray(raw.states) ? raw.states : null;\n  if (!states) return out;\n  for (const [id, value] of Object.entries(states)) {\n    if (!isSafeContextId(id)) continue;\n    if (value === \"pinned\" || value === \"pruned\") out.states[id] = value;\n  }\n  return out;\n}\n\nfunction loadState(file = STATE_FILE) {\n  try {\n    return normalizeState(JSON.parse(fs.readFileSync(file, \"utf8\")));\n  } catch (e) {\n    return normalizeState(null);\n  }\n}\n\nfunction stateOf(state, id) {\n  const value = state && state.states ? state.states[id] : null;\n  return value === \"pinned\" || value === \"pruned\" ? value : \"auto\";\n}\n\n/** Atomic sidecar write (tmp + rename) so a crash never leaves a half-written state. */\nfunction writeState(state, file = STATE_FILE) {\n  const normalized = normalizeState(state);\n  fs.mkdirSync(path.dirname(file), { recursive: true });\n  const tmp = file + \".\" + process.pid + \".tmp\";\n  fs.writeFileSync(tmp, JSON.stringify({ version: 1, states: normalized.states }, null, 2), { mode: 0o600 });\n  fs.renameSync(tmp, file);\n  return normalized;\n}\n\n/** Applies pin/prune/auto to an id from the current index and persists it. */\nfunction setContextState(id, next, index = loadIndex()) {\n  if (!CONTEXT_STATES.includes(next)) throw new Error(\"state must be pinned, auto or pruned\");\n  const entry = findContext(index, id);\n  if (!entry) throw new Error(\"unknown context \" + JSON.stringify(id) + \"; available: \" + (index.contexts.map((c) => c.id).join(\", \") || \"(none)\"));\n  const state = loadState();\n  if (next === \"auto\") delete state.states[entry.id];\n  else state.states[entry.id] = next;\n  writeState(state);\n  return { id: entry.id, name: entry.name || entry.id, state: next, states: state.states };\n}\n\nfunction pinContext(args = {}) {\n  return setContextState(args.id, args.on === false ? \"auto\" : \"pinned\");\n}\n\nfunction pruneContext(args = {}) {\n  return setContextState(args.id, args.on === false ? \"auto\" : \"pruned\");\n}\n\nfunction readContent(index, entry) {\n  const file = resolveSource(index.workspace, entry.source);\n  if (!file) return { text: \"\", available: false };\n  try {\n    const st = fs.statSync(file);\n    if (st.size > MAX_CONTEXT_BYTES) {\n      const fd = fs.openSync(file, \"r\");\n      try {\n        const buf = Buffer.alloc(MAX_CONTEXT_BYTES);\n        const n = fs.readSync(fd, buf, 0, MAX_CONTEXT_BYTES, 0);\n        return { text: buf.subarray(0, n).toString(\"utf8\"), available: true, oversized: true };\n      } finally {\n        fs.closeSync(fd);\n      }\n    }\n    return { text: fs.readFileSync(file, \"utf8\"), available: true };\n  } catch (e) {\n    return { text: \"\", available: false };\n  }\n}\n\nfunction splitLines(text) {\n  if (!text) return [];\n  const lines = text.split(/\\r?\\n/);\n  if (lines.length && lines[lines.length - 1] === \"\") lines.pop();\n  return lines;\n}\n\n/** Markdown ATX headings outside fenced code blocks, with 1-based inclusive line ranges. */\nfunction markdownSections(lines) {\n  const heads = [];\n  let fence = null;\n  lines.forEach((line, i) => {\n    const f = line.match(/^\\s{0,3}(`{3,}|~{3,})/);\n    if (f) {\n      if (!fence) fence = f[1][0];\n      else if (fence === f[1][0]) fence = null;\n      return;\n    }\n    if (fence) return;\n    const m = line.match(/^\\s{0,3}(#{1,6})\\s+(.+?)\\s*#*\\s*$/);\n    if (m) heads.push({ title: m[2].trim(), level: m[1].length, startLine: i + 1 });\n  });\n  return heads.map((h, i) => {\n    let endLine = lines.length;\n    for (let j = i + 1; j < heads.length; j++) {\n      if (heads[j].level <= h.level) {\n        endLine = heads[j].startLine - 1;\n        break;\n      }\n    }\n    return { ...h, endLine };\n  });\n}\n\nfunction preview(text, max = 200) {\n  const flat = String(text || \"\").replace(/\\s+/g, \" \").trim();\n  return flat.length > max ? flat.slice(0, max - 1) + \"…\" : flat;\n}\n\nfunction describe(index, entry, state = null) {\n  const { text, available } = readContent(index, entry);\n  const lines = splitLines(text);\n  const sections = markdownSections(lines);\n  const budget = index.maxContextTokens;\n  return {\n    id: entry.id,\n    name: entry.name || entry.id,\n    kind: entry.kind || \"file\",\n    state: stateOf(state, entry.id),\n    description: entry.description || preview(text),\n    preview: preview(text),\n    available,\n    charCount: text.length,\n    estimatedTokens: estimateTokens(text.length),\n    lineCount: lines.length,\n    sections: sections.slice(0, MAX_SECTIONS).map((s) => ({ title: s.title, level: s.level, startLine: s.startLine, endLine: s.endLine })),\n    sectionsTruncated: sections.length > MAX_SECTIONS || undefined,\n    maxContextTokens: budget,\n    fitsInBudget: estimateTokens(text.length) <= budget,\n  };\n}\n\nfunction listContexts(index = loadIndex(), state = loadState()) {\n  const contexts = index.contexts.map((e) => describe(index, e, state));\n  return {\n    maxContextTokens: index.maxContextTokens,\n    count: contexts.length,\n    pinned: contexts.filter((c) => c.state === \"pinned\").length,\n    pruned: contexts.filter((c) => c.state === \"pruned\").length,\n    states: state.states,\n    contexts,\n    hint: \"Use read_context with an id to read a whole context (returned up to maxContextTokens) or a slice via section, startLine/endLine or offset/limit. Use search_context to locate relevant lines first. pin_context/prune_context set a context's state: pinned bodies are inlined in the system prompt (capped), pruned ones are omitted until read explicitly.\",\n    ...(index.missing ? { note: \"no contexts index has been written for this workspace yet\" } : {}),\n  };\n}\n\nfunction findContext(index, ref) {\n  const key = String(ref ?? \"\").trim();\n  if (!key) return null;\n  return (\n    index.contexts.find((c) => c.id === key) ||\n    index.contexts.find((c) => String(c.name || \"\").toLowerCase() === key.toLowerCase()) ||\n    index.contexts.find((c) => c.id.toLowerCase() === key.toLowerCase()) ||\n    null\n  );\n}\n\nconst intOr = (v, d) => {\n  if (v === undefined || v === null || v === \"\") return d;\n  const n = Number(v);\n  return Number.isFinite(n) ? Math.floor(n) : d;\n};\n\n/** 1-based line number at a character offset. */\nfunction lineAtOffset(text, offset) {\n  let line = 1;\n  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;\n  return line;\n}\n\nfunction readContext(args = {}, index = loadIndex()) {\n  const entry = findContext(index, args.id ?? args.context ?? args.name);\n  if (!entry) {\n    const ids = index.contexts.map((c) => c.id);\n    throw new Error(\"unknown context \" + JSON.stringify(args.id ?? args.context ?? args.name ?? null) + \"; available: \" + (ids.join(\", \") || \"(none)\"));\n  }\n  const { text, available } = readContent(index, entry);\n  const lines = splitLines(text);\n  const budget = index.maxContextTokens;\n  const budgetChars = budget * CHARS_PER_TOKEN;\n\n  let mode = \"whole\";\n  let startLine = 1;\n  let endLine = lines.length;\n  let slice = text;\n  let sliceStartChar = 0;\n  let sectionTitle;\n\n  if (args.section !== undefined && args.section !== null && String(args.section).trim()) {\n    const wanted = String(args.section).trim().replace(/^#+\\s*/, \"\").toLowerCase();\n    const sections = markdownSections(lines);\n    const hit = sections.find((s) => s.title.toLowerCase() === wanted) || sections.find((s) => s.title.toLowerCase().includes(wanted));\n    if (!hit) throw new Error(\"section not found: \" + JSON.stringify(args.section) + \"; sections: \" + (sections.map((s) => s.title).slice(0, 50).join(\" | \") || \"(none)\"));\n    mode = \"section\";\n    sectionTitle = hit.title;\n    startLine = hit.startLine;\n    endLine = hit.endLine;\n  }\n  const hasLines = args.startLine !== undefined || args.endLine !== undefined;\n  if (hasLines) {\n    const lo = mode === \"section\" ? startLine : 1;\n    const hi = mode === \"section\" ? endLine : lines.length;\n    const s = Math.max(lo, Math.min(hi, intOr(args.startLine, lo)));\n    const e = Math.max(s, Math.min(hi, intOr(args.endLine, hi)));\n    mode = mode === \"section\" ? \"section+lines\" : \"lines\";\n    startLine = s;\n    endLine = e;\n  }\n  if (mode !== \"whole\") {\n    const before = lines.slice(0, startLine - 1);\n    sliceStartChar = before.length ? before.join(\"\\n\").length + 1 : 0;\n    slice = lines.slice(startLine - 1, endLine).join(\"\\n\");\n  }\n  const hasChars = args.offset !== undefined || args.limit !== undefined;\n  if (hasChars) {\n    const off = Math.max(0, Math.min(slice.length, intOr(args.offset, 0)));\n    const lim = Math.max(0, intOr(args.limit, slice.length - off));\n    slice = slice.slice(off, off + lim);\n    sliceStartChar += off;\n    mode = mode === \"whole\" ? \"chars\" : mode + \"+chars\";\n  }\n\n  const totalChars = slice.length;\n  const truncated = totalChars > budgetChars;\n  const content = truncated ? slice.slice(0, budgetChars) : slice;\n  const out = {\n    id: entry.id,\n    name: entry.name || entry.id,\n    state: stateOf(loadState(), entry.id),\n    mode,\n    available,\n    section: sectionTitle,\n    range: {\n      startLine: mode === \"whole\" ? 1 : lineAtOffset(text, sliceStartChar),\n      endLine: lineAtOffset(text, sliceStartChar + Math.max(0, content.length - 1)),\n      startOffset: sliceStartChar,\n      endOffset: sliceStartChar + content.length,\n    },\n    totalLines: lines.length,\n    totalChars: text.length,\n    selectedChars: totalChars,\n    returnedChars: content.length,\n    estimatedTokens: estimateTokens(content.length),\n    maxContextTokens: budget,\n    truncated,\n    content,\n  };\n  if (truncated) {\n    out.truncation = {\n      reason: \"selection exceeds the configured max context per turn budget\",\n      maxContextTokens: budget,\n      maxChars: budgetChars,\n      omittedChars: totalChars - content.length,\n      omittedTokens: estimateTokens(totalChars - content.length),\n      nextOffset: (hasChars ? Math.max(0, intOr(args.offset, 0)) : 0) + content.length,\n      nextLine: out.range.endLine + 1 <= lines.length ? out.range.endLine + 1 : null,\n      hint: \"Continue with offset=nextOffset (relative to this selection) or startLine=nextLine, or narrow the selection with section/startLine/endLine.\",\n    };\n  }\n  return out;\n}\n\n/** Builds a matcher; regex mode rejects over-long or backtracking-prone patterns. */\nfunction buildMatcher(query, { regex = false, caseSensitive = false } = {}) {\n  if (typeof query !== \"string\" || !query.trim()) throw new Error(\"query is required\");\n  if (query.length > MAX_QUERY_LENGTH) throw new Error(\"query is too long (max \" + MAX_QUERY_LENGTH + \" chars)\");\n  if (regex) {\n    if (/(\\([^)]*[+*][^)]*\\))\\s*[+*{]/.test(query) || /[+*]\\s*[+*]/.test(query)) throw new Error(\"regex rejected: nested or repeated quantifiers can hang the search\");\n    try {\n      return new RegExp(query, caseSensitive ? \"\" : \"i\");\n    } catch (e) {\n      throw new Error(\"invalid regex: \" + e.message);\n    }\n  }\n  const needle = caseSensitive ? query : query.toLowerCase();\n  return { test: (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle) };\n}\n\nfunction searchContext(args = {}, index = loadIndex()) {\n  const matcher = buildMatcher(args.query, { regex: !!args.regex, caseSensitive: !!args.caseSensitive });\n  const contextLines = Math.max(0, Math.min(5, intOr(args.contextLines, 0)));\n  const maxResults = Math.max(1, Math.min(MAX_SEARCH_RESULTS, intOr(args.maxResults, 20)));\n  let targets = index.contexts;\n  const ref = args.id ?? args.context;\n  if (ref !== undefined && ref !== null && String(ref).trim() && String(ref).trim() !== \"*\") {\n    const entry = findContext(index, ref);\n    if (!entry) throw new Error(\"unknown context \" + JSON.stringify(ref));\n    targets = [entry];\n  }\n  const results = [];\n  let totalMatches = 0;\n  for (const entry of targets) {\n    const { text } = readContent(index, entry);\n    const lines = splitLines(text);\n    for (let i = 0; i < lines.length; i++) {\n      if (matcher instanceof RegExp) matcher.lastIndex = 0;\n      if (!matcher.test(lines[i])) continue;\n      totalMatches++;\n      if (results.length >= maxResults) continue;\n      const from = Math.max(0, i - contextLines);\n      const to = Math.min(lines.length - 1, i + contextLines);\n      let snippet = lines.slice(from, to + 1).join(\"\\n\");\n      if (snippet.length > SNIPPET_CHARS * (1 + 2 * contextLines)) snippet = snippet.slice(0, SNIPPET_CHARS * (1 + 2 * contextLines)) + \"…\";\n      results.push({ contextId: entry.id, name: entry.name || entry.id, line: i + 1, startLine: from + 1, endLine: to + 1, snippet });\n    }\n  }\n  return {\n    query: args.query,\n    regex: !!args.regex,\n    searched: targets.map((t) => t.id),\n    totalMatches,\n    returned: results.length,\n    truncated: totalMatches > results.length,\n    maxContextTokens: index.maxContextTokens,\n    results,\n    hint: \"Read a match with read_context { id, startLine, endLine } (add surrounding lines as needed).\",\n  };\n}\n\nconst TOOLS = [\n  {\n    name: \"list_contexts\",\n    description: \"List every context available in this workspace: id, name, description/preview, charCount, estimatedTokens, lineCount, markdown sections, and the active maxContextTokens (max context per turn) budget.\",\n    inputSchema: { type: \"object\", properties: {}, additionalProperties: false },\n  },\n  {\n    name: \"read_context\",\n    description: \"Read a context in full (capped at the user's maxContextTokens budget, with truncation metadata) or only a part of it: a markdown section by heading, a line range (startLine/endLine, 1-based inclusive), or a character range (offset/limit).\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        id: { type: \"string\", description: \"Context id (or name) from list_contexts.\" },\n        section: { type: \"string\", description: \"Markdown heading to read (includes its subsections).\" },\n        startLine: { type: \"integer\", minimum: 1, description: \"First line to read (1-based).\" },\n        endLine: { type: \"integer\", minimum: 1, description: \"Last line to read (inclusive).\" },\n        offset: { type: \"integer\", minimum: 0, description: \"Character offset within the selection.\" },\n        limit: { type: \"integer\", minimum: 0, description: \"Maximum characters to return from offset.\" },\n      },\n      required: [\"id\"],\n      additionalProperties: false,\n    },\n  },\n  {\n    name: \"search_context\",\n    description: \"Search one context (id) or all contexts for a literal query or regex; returns matching line numbers and snippets so you can jump straight to the relevant part.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        query: { type: \"string\", description: \"Literal text, or a regex when regex=true.\" },\n        id: { type: \"string\", description: \"Restrict to one context id; omit to search all contexts.\" },\n        regex: { type: \"boolean\" },\n        caseSensitive: { type: \"boolean\" },\n        contextLines: { type: \"integer\", minimum: 0, maximum: 5 },\n        maxResults: { type: \"integer\", minimum: 1, maximum: 100 },\n      },\n      required: [\"query\"],\n      additionalProperties: false,\n    },\n  },\n  {\n    name: \"pin_context\",\n    description: \"Pin a context so its body is inlined in the system prompt under a hard cap (or clear the state with on:false). Pinned contexts always list first.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        id: { type: \"string\", description: \"Context id from list_contexts.\" },\n        on: { type: \"boolean\", description: \"true pins (default); false returns the context to auto.\" },\n      },\n      required: [\"id\"],\n      additionalProperties: false,\n    },\n  },\n  {\n    name: \"prune_context\",\n    description: \"Prune a context so it is omitted from the system prompt summary entirely (it is still readable with read_context). Use on:false to return it to auto.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        id: { type: \"string\", description: \"Context id from list_contexts.\" },\n        on: { type: \"boolean\", description: \"true prunes (default); false returns the context to auto.\" },\n      },\n      required: [\"id\"],\n      additionalProperties: false,\n    },\n  },\n];\n\nconst SUPPORTED_PROTOCOL_VERSIONS = [\"2024-11-05\", \"2025-03-26\", \"2025-06-18\", \"2025-11-25\"];\nfunction negotiateProtocolVersion(requested) {\n  return typeof requested === \"string\" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];\n}\nconst out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: \"2.0\" }, m)) + \"\\n\");\n\nasync function handle(msg) {\n  if (msg.id === undefined || msg.id === null) return;\n  const id = msg.id;\n  if (msg.method === \"initialize\") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: \"winkit-contexts\", version: \"1.0.0\" } } });\n  if (msg.method === \"tools/list\") return out({ id, result: { tools: TOOLS } });\n  if (msg.method === \"ping\") return out({ id, result: {} });\n  if (msg.method === \"tools/call\") {\n    const p = msg.params || {};\n    const a = p.arguments && typeof p.arguments === \"object\" ? p.arguments : {};\n    try {\n      let r;\n      if (p.name === \"list_contexts\") r = listContexts();\n      else if (p.name === \"read_context\") r = readContext(a);\n      else if (p.name === \"search_context\") r = searchContext(a);\n      else if (p.name === \"pin_context\") r = pinContext(a);\n      else if (p.name === \"prune_context\") r = pruneContext(a);\n      else throw new Error(\"unknown tool \" + p.name);\n      return out({ id, result: { content: [{ type: \"text\", text: JSON.stringify(r) }] } });\n    } catch (e) {\n      return out({ id, result: { isError: true, content: [{ type: \"text\", text: String((e && e.message) || e) }] } });\n    }\n  }\n  out({ id, error: { code: -32601, message: \"method not found\" } });\n}\n\nlet buf = \"\";\nif (require.main === module) process.stdin.on(\"data\", (d) => {\n  buf += d;\n  let i;\n  while ((i = buf.indexOf(\"\\n\")) >= 0) {\n    const line = buf.slice(0, i).trim();\n    buf = buf.slice(i + 1);\n    if (line) {\n      try {\n        Promise.resolve(handle(JSON.parse(line))).catch(() => {});\n      } catch (e) {}\n    }\n  }\n});\n\nmodule.exports = { listContexts, readContext, searchContext, loadIndex, markdownSections, negotiateProtocolVersion, normalizeBudget, resolveSource, TOOLS, loadState, normalizeState, stateOf, setContextState, pinContext, pruneContext };\n","library-mcp.cjs":"#!/usr/bin/env node\n// winkit-library meta-MCP: lets Claude Code discover the workspace library of tools, connectors,\n// MCP servers and skills, and activate skills/library items for the CURRENT TASK only.\n//\n// Files (under /workspace/.winkit/library, written by the host daemon):\n//   catalog.json    full library snapshot: { generatedAt, items: [{ id, kind, name, description, tags, server?, skill? }] }\n//   pinned.json     user's pinned workspace defaults: { pinned: [ids] }  (never modified here)\n//   ephemeral.json  task-scoped activations: { taskId, activated: [{ id, at }] }  (reset by the host when the task ends)\n// Activated skills are materialized as /workspace/.claude/skills/winkit-<slug>/SKILL.md so Claude Code can load them,\n// and their instructions are also returned inline so they apply immediately.\n\"use strict\";\nconst fs = require(\"fs\");\nconst path = require(\"path\");\n\nconst WORKSPACE = process.env.WINKIT_WORKSPACE || \"/workspace\";\nconst LIB_DIR = path.join(WORKSPACE, \".winkit\", \"library\");\nconst SKILLS_DIR = path.join(WORKSPACE, \".claude\", \"skills\");\nconst KINDS = [\"tool\", \"connector\", \"mcp\", \"skill\"];\n\nfunction readJson(file, fallback) {\n  try { return JSON.parse(fs.readFileSync(file, \"utf8\")); } catch { return fallback; }\n}\nfunction writeJson(file, data) {\n  fs.mkdirSync(path.dirname(file), { recursive: true });\n  const tmp = file + \".\" + process.pid + \".tmp\";\n  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));\n  fs.renameSync(tmp, file);\n}\nconst slug = (id) => String(id).toLowerCase().replace(/[^a-z0-9]+/g, \"-\").replace(/^-+|-+$/g, \"\").slice(0, 60) || \"item\";\n\nfunction loadCatalog() {\n  const c = readJson(path.join(LIB_DIR, \"catalog.json\"), null);\n  return c && Array.isArray(c.items) ? c : { generatedAt: null, items: [] };\n}\nfunction pinnedIds() {\n  const p = readJson(path.join(LIB_DIR, \"pinned.json\"), null);\n  return new Set(p && Array.isArray(p.pinned) ? p.pinned.map(String) : []);\n}\nfunction loadEphemeral() {\n  const e = readJson(path.join(LIB_DIR, \"ephemeral.json\"), null);\n  return e && Array.isArray(e.activated) ? e : { taskId: null, activated: [] };\n}\n\nfunction skillFile(item) {\n  return path.join(SKILLS_DIR, \"winkit-\" + slug(item.id), \"SKILL.md\");\n}\n\nfunction summarize(item, pinned, active) {\n  return {\n    id: item.id,\n    kind: item.kind,\n    name: item.name || item.id,\n    description: String(item.description || \"\").slice(0, 240),\n    pinned: pinned.has(item.id),\n    activeForTask: active.has(item.id),\n    ...(item.server ? { mcpServer: item.server } : {}),\n  };\n}\n\nfunction searchLibrary(args = {}) {\n  const cat = loadCatalog();\n  const pinned = pinnedIds();\n  const active = new Set(loadEphemeral().activated.map((a) => a.id));\n  const q = String(args.query || \"\").trim().toLowerCase();\n  const kind = KINDS.includes(args.kind) ? args.kind : null;\n  const terms = q.split(/\\s+/).filter(Boolean);\n  const scored = [];\n  for (const item of cat.items) {\n    if (kind && item.kind !== kind) continue;\n    const hay = [item.id, item.name, item.description, ...(item.tags || [])].join(\" \").toLowerCase();\n    const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);\n    if (terms.length && !score) continue;\n    scored.push({ score, item });\n  }\n  scored.sort((a, b) => b.score - a.score || String(a.item.name).localeCompare(String(b.item.name)));\n  const limit = Math.max(1, Math.min(50, Number(args.limit) || 15));\n  return {\n    catalogGeneratedAt: cat.generatedAt,\n    total: scored.length,\n    results: scored.slice(0, limit).map(({ item }) => summarize(item, pinned, active)),\n    hint: \"Call activate_library_item with an id to use a skill or library item for this task only. Activations reset automatically when the task finishes.\",\n  };\n}\n\nfunction findItem(id) {\n  const key = String(id || \"\").trim();\n  const items = loadCatalog().items;\n  return items.find((i) => i.id === key) || items.find((i) => String(i.name || \"\").toLowerCase() === key.toLowerCase()) || null;\n}\n\nfunction activateLibraryItem(args = {}) {\n  const item = findItem(args.id);\n  if (!item) throw new Error(\"unknown library item \" + JSON.stringify(args.id) + \"; use search_library first\");\n  const pinned = pinnedIds();\n  const eph = loadEphemeral();\n  if (!pinned.has(item.id) && !eph.activated.some((a) => a.id === item.id)) {\n    eph.activated.push({ id: item.id, kind: item.kind, at: new Date().toISOString() });\n    writeJson(path.join(LIB_DIR, \"ephemeral.json\"), eph);\n  }\n  const out = { activated: item.id, kind: item.kind, scope: pinned.has(item.id) ? \"pinned workspace default\" : \"this task only (reset when the task finishes)\" };\n  if (item.kind === \"skill\") {\n    const body = String(item.skill || item.instructions || item.description || \"\");\n    const file = skillFile(item);\n    fs.mkdirSync(path.dirname(file), { recursive: true });\n    fs.writeFileSync(file, \"---\\nname: winkit-\" + slug(item.id) + \"\\ndescription: \" + String(item.description || item.name || item.id).replace(/\\n/g, \" \").slice(0, 200) + \"\\n---\\n\\n\" + body + \"\\n\");\n    out.skillFile = file;\n    out.instructions = body;\n  } else if (item.server) {\n    out.mcpServer = item.server;\n    out.hint = \"Use ToolSearch to load tools from the '\" + item.server + \"' MCP server if they are not already listed.\";\n  }\n  return out;\n}\n\nfunction listActiveLibrary() {\n  const pinned = pinnedIds();\n  const eph = loadEphemeral();\n  return { pinned: [...pinned], activeForTask: eph.activated.map((a) => a.id), taskId: eph.taskId };\n}\n\nconst TOOLS = [\n  { name: \"search_library\", description: \"Search the workspace library of tools, connectors, MCP servers and skills available to you. Returns ids, kinds, descriptions, and whether each is pinned or active for this task.\", inputSchema: { type: \"object\", properties: { query: { type: \"string\" }, kind: { type: \"string\", enum: KINDS }, limit: { type: \"integer\", minimum: 1, maximum: 50 } }, additionalProperties: false } },\n  { name: \"activate_library_item\", description: \"Activate a library item (usually a skill) for the current task only. Skills are written for Claude Code and their instructions are returned. Task activations reset when the task finishes; pinned defaults are untouched.\", inputSchema: { type: \"object\", properties: { id: { type: \"string\" } }, required: [\"id\"], additionalProperties: false } },\n  { name: \"list_active_library\", description: \"List pinned workspace defaults and items activated for the current task.\", inputSchema: { type: \"object\", properties: {}, additionalProperties: false } },\n];\n\nconst SUPPORTED = [\"2024-11-05\", \"2025-03-26\", \"2025-06-18\", \"2025-11-25\"];\nconst out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: \"2.0\" }, m)) + \"\\n\");\nfunction handle(msg) {\n  if (msg.id === undefined || msg.id === null) return;\n  const id = msg.id;\n  if (msg.method === \"initialize\") return out({ id, result: { protocolVersion: SUPPORTED.includes(msg.params && msg.params.protocolVersion) ? msg.params.protocolVersion : SUPPORTED[SUPPORTED.length - 1], capabilities: { tools: {} }, serverInfo: { name: \"winkit-library\", version: \"1.0.0\" } } });\n  if (msg.method === \"tools/list\") return out({ id, result: { tools: TOOLS } });\n  if (msg.method === \"ping\") return out({ id, result: {} });\n  if (msg.method === \"tools/call\") {\n    const p = msg.params || {};\n    const a = p.arguments && typeof p.arguments === \"object\" ? p.arguments : {};\n    try {\n      let r;\n      if (p.name === \"search_library\") r = searchLibrary(a);\n      else if (p.name === \"activate_library_item\") r = activateLibraryItem(a);\n      else if (p.name === \"list_active_library\") r = listActiveLibrary();\n      else throw new Error(\"unknown tool \" + p.name);\n      return out({ id, result: { content: [{ type: \"text\", text: JSON.stringify(r) }] } });\n    } catch (e) {\n      return out({ id, result: { isError: true, content: [{ type: \"text\", text: String((e && e.message) || e) }] } });\n    }\n  }\n  out({ id, error: { code: -32601, message: \"method not found\" } });\n}\nlet buf = \"\";\nif (require.main === module) process.stdin.on(\"data\", (d) => {\n  buf += d;\n  let i;\n  while ((i = buf.indexOf(\"\\n\")) >= 0) {\n    const line = buf.slice(0, i).trim();\n    buf = buf.slice(i + 1);\n    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }\n  }\n});\nmodule.exports = { searchLibrary, activateLibraryItem, listActiveLibrary, TOOLS };\n","models-mcp.cjs":"#!/usr/bin/env node\n// winkit-models meta-MCP: lets Claude Code inspect the live provider/model pool and switch models\n// or add a provider key mid-trajectory when routing runs in \"auto\" (agent-managed) mode.\n//\n// Files (under /workspace/.winkit, written by the host daemon):\n//   models.json         secret-free snapshot: { strategy, agentManaged, agentOverride, activeRoute,\n//                       providers: [{ profileId, label, providerId, protocol, enabled, models: [{ id, active, status, latencyMs, cooldownUntil }] }] }\n//   model-command.json  one-shot command queue consumed by the host gateway on the next request:\n//                       { action: \"switch\", profileId, model } or\n//                       { action: \"set_key\", profileId?, providerId?, baseUrl?, protocol?, authScheme?, model?, label?, apiKey }\n\"use strict\";\nconst fs = require(\"fs\");\nconst path = require(\"path\");\n\nconst WORKSPACE = process.env.WINKIT_WORKSPACE || \"/workspace\";\nconst RUNTIME_DIR = path.join(WORKSPACE, \".winkit\");\nconst MODELS_FILE = path.join(RUNTIME_DIR, \"models.json\");\nconst COMMAND_FILE = path.join(RUNTIME_DIR, \"model-command.json\");\n\nfunction readJson(file, fallback) {\n  try { return JSON.parse(fs.readFileSync(file, \"utf8\")); } catch { return fallback; }\n}\nfunction writeJson(file, data) {\n  fs.mkdirSync(path.dirname(file), { recursive: true });\n  const tmp = file + \".\" + process.pid + \".tmp\";\n  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });\n  fs.renameSync(tmp, file);\n}\n\nfunction loadState() {\n  const s = readJson(MODELS_FILE, null);\n  return s && typeof s === \"object\" ? s : { version: 1, providers: [], strategy: null, agentManaged: false };\n}\n\nfunction listModels(args = {}) {\n  const state = loadState();\n  const profileId = args.profileId ? String(args.profileId) : null;\n  const onlyActive = args.onlyActive === true;\n  const providers = (state.providers || [])\n    .filter((p) => !profileId || p.profileId === profileId)\n    .map((p) => ({\n      profileId: p.profileId,\n      label: p.label,\n      providerId: p.providerId,\n      protocol: p.protocol,\n      enabled: p.enabled !== false,\n      models: (p.models || [])\n        .filter((m) => !onlyActive || m.active !== false)\n        .map((m) => ({ id: m.id, active: m.active !== false, status: m.status || \"unknown\", latencyMs: m.latencyMs || null, cooldownUntil: m.cooldownUntil || 0 })),\n    }));\n  return {\n    strategy: state.strategy,\n    agentManaged: !!state.agentManaged,\n    agentOverride: state.agentOverride || null,\n    activeRoute: state.activeRoute || null,\n    providers,\n    hint: state.agentManaged\n      ? \"You may call switch_model to change the model for the next turn, or set_provider_key to add/update a provider credential in the host vault.\"\n      : \"Routing is user-managed in this run; model switching is disabled.\",\n  };\n}\n\nfunction assertAgentManaged() {\n  const state = loadState();\n  if (!state.agentManaged) throw new Error(\"routing is not agent-managed (strategy is \" + (state.strategy || \"unset\") + \"); ask the user to select Auto / Agent-managed\");\n  return state;\n}\n\nfunction switchModel(args = {}) {\n  assertAgentManaged();\n  const state = loadState();\n  const profileId = String(args.profileId || \"\").trim();\n  if (!profileId) throw new Error(\"profileId is required; call list_models to see provider profile ids\");\n  const provider = (state.providers || []).find((p) => p.profileId === profileId);\n  if (!provider) throw new Error(\"unknown profileId \" + profileId + \"; call list_models first\");\n  const model = String(args.model || provider.models[0]?.id || \"\").trim();\n  if (!model) throw new Error(\"model is required\");\n  writeJson(COMMAND_FILE, { action: \"switch\", profileId, model, reason: String(args.reason || \"\").slice(0, 500), at: new Date().toISOString() });\n  return { queued: true, profileId, model, appliesTo: \"the next model request\", note: \"The host gateway applies this command and refreshes models.json.\" };\n}\n\nfunction setProviderKey(args = {}) {\n  assertAgentManaged();\n  const apiKey = String(args.apiKey || \"\").trim();\n  if (apiKey.length < 8) throw new Error(\"apiKey looks too short\");\n  if (apiKey.length > 4000) throw new Error(\"apiKey is too long\");\n  const cmd = {\n    action: \"set_key\",\n    apiKey,\n    profileId: args.profileId ? String(args.profileId) : undefined,\n    providerId: args.providerId ? String(args.providerId).slice(0, 40) : undefined,\n    baseUrl: args.baseUrl ? String(args.baseUrl).slice(0, 500) : undefined,\n    protocol: args.protocol ? String(args.protocol) : undefined,\n    authScheme: args.authScheme ? String(args.authScheme) : undefined,\n    model: args.model ? String(args.model).slice(0, 200) : undefined,\n    label: args.label ? String(args.label).slice(0, 80) : undefined,\n    at: new Date().toISOString(),\n  };\n  writeJson(COMMAND_FILE, cmd);\n  return { queued: true, profileId: cmd.profileId || \"(new profile)\", providerId: cmd.providerId || \"(existing)\", appliesTo: \"the next model request\", note: \"The key was queued for the host vault; it is consumed and deleted by the gateway. Never echo it back.\" };\n}\n\nconst TOOLS = [\n  {\n    name: \"list_models\",\n    description: \"List configured providers and their models with live status, latency and cooldown, plus the current routing strategy and active route. Use this before switching models.\",\n    inputSchema: { type: \"object\", properties: { profileId: { type: \"string\" }, onlyActive: { type: \"boolean\" } }, additionalProperties: false },\n  },\n  {\n    name: \"switch_model\",\n    description: \"Switch the model for the next turn (agent-managed routing only). Pick a profileId/model from list_models. Takes effect on the next model request; the current response finishes normally.\",\n    inputSchema: { type: \"object\", properties: { profileId: { type: \"string\" }, model: { type: \"string\" }, reason: { type: \"string\" } }, required: [\"profileId\"], additionalProperties: false },\n  },\n  {\n    name: \"set_provider_key\",\n    description: \"Add or update a provider API key in the host SecretVault (agent-managed routing only, and only when the user gave you the key). Pass an existing profileId or a baseUrl+providerId for a new provider. Never repeat the key in your reply.\",\n    inputSchema: {\n      type: \"object\",\n      properties: {\n        profileId: { type: \"string\" },\n        providerId: { type: \"string\" },\n        baseUrl: { type: \"string\" },\n        protocol: { type: \"string\", enum: [\"anthropic\", \"openai-chat\", \"openai-responses\", \"gemini-native\"] },\n        authScheme: { type: \"string\", enum: [\"bearer\", \"header\", \"query\", \"none\"] },\n        model: { type: \"string\" },\n        label: { type: \"string\" },\n        apiKey: { type: \"string\" },\n      },\n      required: [\"apiKey\"],\n      additionalProperties: false,\n    },\n  },\n];\n\nconst SUPPORTED = [\"2024-11-05\", \"2025-03-26\", \"2025-06-18\", \"2025-11-25\"];\nconst out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: \"2.0\" }, m)) + \"\\n\");\nfunction handle(msg) {\n  if (msg.id === undefined || msg.id === null) return;\n  const id = msg.id;\n  if (msg.method === \"initialize\") return out({ id, result: { protocolVersion: SUPPORTED.includes(msg.params && msg.params.protocolVersion) ? msg.params.protocolVersion : SUPPORTED[SUPPORTED.length - 1], capabilities: { tools: {} }, serverInfo: { name: \"winkit-models\", version: \"1.0.0\" } } });\n  if (msg.method === \"tools/list\") return out({ id, result: { tools: TOOLS } });\n  if (msg.method === \"ping\") return out({ id, result: {} });\n  if (msg.method === \"tools/call\") {\n    const p = msg.params || {};\n    const a = p.arguments && typeof p.arguments === \"object\" ? p.arguments : {};\n    try {\n      let r;\n      if (p.name === \"list_models\") r = listModels(a);\n      else if (p.name === \"switch_model\") r = switchModel(a);\n      else if (p.name === \"set_provider_key\") r = setProviderKey(a);\n      else throw new Error(\"unknown tool \" + p.name);\n      return out({ id, result: { content: [{ type: \"text\", text: JSON.stringify(r) }] } });\n    } catch (e) {\n      return out({ id, result: { isError: true, content: [{ type: \"text\", text: String((e && e.message) || e) }] } });\n    }\n  }\n  out({ id, error: { code: -32601, message: \"method not found\" } });\n}\n\nlet buf = \"\";\nif (require.main === module) process.stdin.on(\"data\", (d) => {\n  buf += d;\n  let i;\n  while ((i = buf.indexOf(\"\\n\")) >= 0) {\n    const line = buf.slice(0, i).trim();\n    buf = buf.slice(i + 1);\n    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }\n  }\n});\n\nmodule.exports = { listModels, switchModel, setProviderKey, handle, TOOLS, MODELS_FILE, COMMAND_FILE };\n","pretool-hook.cjs":"#!/usr/bin/env node\n// Claude Code PreToolUse hook (docs/notes/04). Runs inside the VM before every tool call.\n// - Denies destructive Bash patterns outright.\n// - Pauses high-stakes actions (payments, deletion, transfers, sending, publishing) until the user\n//   approves or denies them through Winkit (/run/winkit/approvals/<id>.json).\n// - Holds input while the human has taken over (/run/winkit/hitl.lock).\n// Approval records live on the per-workspace /run/winkit bind mount shared with the host daemon.\n\"use strict\";\nconst fs = require(\"fs\");\nconst path = require(\"path\");\nconst crypto = require(\"crypto\");\n// The embedded fallback copy of this hook may ship without authority.cjs; in that\n// case the hook keeps working with the legacy HITL rules below.\nlet authority = null;\ntry { authority = require(\"./authority.cjs\"); } catch (e) { authority = null; }\n\nconst RUN = process.env.WINKIT_RUN_DIR || \"/run/winkit\";\nconst APPROVALS = path.join(RUN, \"approvals\");\nconst HITL_LOCK = path.join(RUN, \"hitl.lock\");\nconst MODE_FILE = path.join(RUN, \"hitl.mode\");\nconst WAIT_MS = Number(process.env.WINKIT_APPROVAL_TIMEOUT_MS || 15 * 60 * 1000);\n\nconst DESTRUCTIVE = /\\b(mkfs(\\.\\w+)?|dd\\s+if=\\S*|shutdown|reboot|git\\s+push\\s+[^\\n]*(--force|-f)\\b|git\\s+reset\\s+--hard|drop\\s+(table|database)|truncate\\s+table|shred|wipefs)\\b|curl[^\\n|]*\\|\\s*(ba)?sh\\b/i;\n// Recursive rm in any spelling: -rf, -fr, -r -f, --recursive --force, flags after operands.\nconst RM_RECURSIVE = /\\brm\\b[^|;&\\n]*?(?:\\s-[a-z]*r[a-z]*\\b|\\s--recursive\\b)/i;\nconst FIND_DELETE = /\\bfind\\b[^|;&\\n]*\\s-delete\\b/i;\nconst GIT_CLEAN_FORCE = /\\bgit\\s+clean\\b[^|;&\\n]*\\s-[a-z]*f/i;\n\nfunction isDestructiveCommand(command) {\n  const cmd = String(command || \"\");\n  return DESTRUCTIVE.test(cmd) || RM_RECURSIVE.test(cmd) || FIND_DELETE.test(cmd) || GIT_CLEAN_FORCE.test(cmd);\n}\nconst HIGH_STAKES = /\\b(pay|payment|purchase|buy now|checkout|place order|delete account|transfer|send email|send message|publish|wire funds)\\b/i;\nconst INPUT_TOOLS = /^(mcp__computer__|mcp__browser-local__|computer)/i;\n// Email/calendar/files sends + deletes always ask (unless HITL mode is \"never\"): the\n// winkit-connectors tools by name, and direct proxy/action-API calls that would bypass them.\n\n\nconst CONNECTOR_APPROVAL = /(email_send|email_delete|calendar_delete|drive_delete|send_email|send_message|publish_post|post_message|issue_create|pr_create|pr_merge|repo_create)\\b|connectors\\/action[^\\n]*(email\\.send|email\\.delete|calendar\\.delete|drive\\.delete|issue\\.create|pr\\.create|pr\\.merge|repo\\.create)|\\/(gmail|gcal|gdrive)\\/[^\\s\"']*(messages\\/send|drafts\\/send|\\/trash\\b|batchDelete)|\\/repos\\/[^\\s\"']*(issues|pulls|\\/merge|\\/forks)/i;\n\n\n// Whole-word external-action classification, mirroring shared/tool-risk.mjs.\n// This hook ships standalone inside the VM (no ESM import of shared/), so the\n// word lists are inlined here; tests/pretool-approval.test.mjs pins parity.\n// Underscore/camelCase MCP names (email_send, pr_merge, sendEmail) must ask:\n// the space-separated HIGH_STAKES phrases alone let them auto-allow. Safe\n// verbs (email_read, email_draft, postgres_query) stay allowed unless a\n// strong verb is also present.\nconst APPROVAL_STRONG_WORDS = new Set([\"send\", \"publish\", \"post\", \"deploy\", \"delete\", \"remove\", \"trash\", \"merge\", \"pay\", \"payment\", \"purchase\", \"charge\", \"transfer\", \"wire\", \"refund\", \"submit\", \"upload\", \"invite\", \"share\", \"revoke\", \"wipe\"]);\nconst APPROVAL_SAFE_WORDS = new Set([\"draft\", \"read\", \"search\", \"list\", \"get\", \"fetch\", \"describe\", \"query\"]);\nconst APPROVAL_ACTIONS = new Set([\"send\", \"publish\", \"post\", \"deploy\", \"schedule\", \"share\", \"invite\", \"transfer\", \"pay\", \"delete\", \"remove\", \"trash\", \"restore\", \"reset\", \"wipe\", \"revoke\", \"kill\", \"merge\", \"submit\", \"upload\", \"charge\", \"refund\"]);\n\nfunction toolNeedsApproval(tool, input) {\n  if (input && input.submit === true) return true;\n  const action = input && typeof input.action === \"string\" ? input.action.trim().toLowerCase() : \"\";\n  if (action && APPROVAL_ACTIONS.has(action)) return true;\n  const words = String(tool || \"\").replace(/([a-z0-9])([A-Z])/g, \"$1_$2\").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);\n  const strong = words.some((w) => APPROVAL_STRONG_WORDS.has(w));\n  if (words.some((w) => APPROVAL_SAFE_WORDS.has(w)) && !strong) return false;\n  return strong || words.includes(\"email\");\n}\n\nconst HITL_STALE_MS = 10 * 60 * 1000;\n\nfunction pidAlive(pid) {\n  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === \"EPERM\"; }\n}\n\n/** Mirrors vm/winkit_daemon.py hitl_locked(): clears a lock older than 10 minutes whose owner is gone. */\nfunction hitlLocked() {\n  if (!fs.existsSync(HITL_LOCK)) return false;\n  let lock = {};\n  try { lock = JSON.parse(fs.readFileSync(HITL_LOCK, \"utf8\") || \"{}\") || {}; } catch (e) { lock = {}; }\n  let ts = typeof lock.ts === \"number\" ? lock.ts : NaN;\n  if (!Number.isFinite(ts)) {\n    try { ts = fs.statSync(HITL_LOCK).mtimeMs; } catch (e) { return false; }\n  }\n  if (Date.now() - ts <= HITL_STALE_MS) return true;\n  const pid = Number.isInteger(lock.pid) ? lock.pid : null;\n  let stale = false;\n  if (lock.pidNs === \"host\") {\n    try { stale = Date.now() - fs.statSync(path.join(RUN, \"host.alive\")).mtimeMs > HITL_STALE_MS; } catch (e) { stale = false; }\n  } else {\n    stale = pid !== null && !pidAlive(pid);\n  }\n  if (!stale) return true;\n  try { fs.unlinkSync(HITL_LOCK); } catch (e) {}\n  return false;\n}\n\nfunction mode() {\n  try { return fs.readFileSync(MODE_FILE, \"utf8\").trim() || \"high_stakes\"; } catch (e) { return \"high_stakes\"; }\n}\n\n/** True when a VM Authority Profile is configured; otherwise legacy HITL rules apply. */\nfunction authorityEnabled() {\n  return Boolean(authority && String(process.env.WINKIT_AUTHORITY_PROFILE || \"\").trim());\n}\n\n/** Runtime context shared by the profile evaluator, kill switch and audit logger. */\nfunction authorityContext(extra) {\n  return Object.assign({\n    runDir: process.env.WINKIT_RUN_DIR || RUN,\n    workspaceRoot: process.env.WINKIT_WORKSPACE || \"/workspace\",\n    env: process.env,\n  }, extra || {});\n}\n\n/** Appends one redacted audit record. Auditing never breaks the hook. */\nfunction auditAuthority(result, input, ctx, tool) {\n  if (!authority) return;\n  try {\n    const context = ctx || authorityContext();\n    // Do not create the runtime directory just to audit; only write where it exists\n    // or where an explicit audit path was configured.\n    if (!process.env.WINKIT_AUTHORITY_AUDIT && !fs.existsSync(context.runDir || RUN)) return;\n    authority.createAuditLogger({ ctx: context }).log({\n      profile: result.profile,\n      tool,\n      decision: result.decision,\n      ruleId: result.ruleId,\n      reason: result.reason,\n      args: input,\n    });\n  } catch (e) {}\n}\n\n/** Evaluates a tool call through the configured authority profile and audits it. */\nfunction evaluateAuthority(tool, input, ctx) {\n  if (!authority) return { decision: \"ask\", reason: \"authority module unavailable\", profile: null, ruleId: \"authority.unavailable\" };\n  const context = ctx || authorityContext();\n  const profile = authority.selectProfile(process.env);\n  const result = authority.evaluateToolCall(profile, tool, input, context);\n  auditAuthority(result, input, context, tool);\n  return result;\n}\n\nfunction classify(tool, input) {\n  // The kill switch overrides every mode, including the legacy HITL rules.\n  if (authority && authority.killSwitchActive(authorityContext())) return { decision: \"deny\", reason: \"authority kill switch is engaged\", ruleId: \"kill-switch.engaged\", profile: null };\n  if (authorityEnabled()) {\n    const r = evaluateAuthority(tool, input);\n    return { decision: r.decision, reason: r.reason, ruleId: r.ruleId, profile: r.profile };\n  }\n  const text = JSON.stringify(input || {});\n  // Any tool carrying a shell command (Bash, MCP exec tools) gets the destructive check.\n  if (input && typeof input.command === \"string\" && isDestructiveCommand(input.command)) return { decision: \"deny\", reason: \"destructive shell command blocked by Winkit policy\" };\n  const m = mode();\n  if (m === \"never\") return { decision: \"allow\" };\n  if (CONNECTOR_APPROVAL.test(tool) || CONNECTOR_APPROVAL.test(text)) return { decision: \"ask\", reason: \"connector send/delete needs approval\" };\n  // A calendar create that emails guests is an outbound send, unlike a plain event write.\n  // The serialized input escapes quotes (Bash curl payloads), so match on unescaped text too.\n  const plainText = text.replace(/\\\\\"/g, '\"');\n  const notifiesGuests = Boolean(input && input.notifyGuests === true) || /\"notifyGuests\"\\s*:\\s*true/i.test(plainText);\n  if (notifiesGuests && /(calendar_create|calendar\\.create|connectors\\/action)/i.test(tool + \" \" + plainText)) return { decision: \"ask\", reason: \"connector calendar invite emails guests and needs approval\" };\n  if (toolNeedsApproval(tool, input)) return { decision: \"ask\", reason: \"external/destructive tool action\" };\n  if (HIGH_STAKES.test(text) || HIGH_STAKES.test(tool)) return { decision: \"ask\", reason: \"high-stakes action\" };\n  if (m === \"all_writes\" && /^(Write|Edit|MultiEdit|Bash)$/i.test(tool)) return { decision: \"ask\", reason: \"write action\" };\n  return { decision: \"allow\" };\n}\n\nconst sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n\nconst SECRET_KEY = /(token|api[_-]?key|apikey|secret|password|passwd|credential|authorization|cookie|session)/i;\nconst BEARER = /\\b((?:bearer|basic|token)\\s+)[A-Za-z0-9._~+\\/=-]{8,}/gi;\nconst TOKENISH = /\\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[abps]-[A-Za-z0-9-]{10,})\\b/g;\n\n/**\n * Removes credentials from an approval/journal payload before it is written to /run/winkit.\n * Redacts by key name, by `Bearer <value>` shape, and by well-known token prefixes.\n */\nfunction redact(value, depth = 0) {\n  if (depth > 8) return \"[redacted]\";\n  if (typeof value === \"string\") return value.replace(BEARER, \"$1[redacted]\").replace(TOKENISH, \"[redacted]\");\n  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));\n  if (value && typeof value === \"object\") {\n    const out = {};\n    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? \"[redacted]\" : redact(v, depth + 1);\n    return out;\n  }\n  return value;\n}\n\nasync function waitForHuman() {\n  const start = Date.now();\n  while (hitlLocked()) {\n    if (Date.now() - start > WAIT_MS) return false;\n    await sleep(250);\n  }\n  return true;\n}\n\nconst APPROVAL_INPUT_DISPLAY_CAP = 2000;\nconst APPROVAL_INPUT_FULL_CAP = 262144;\n\n/** Capped structured summary of a redacted approval payload: identity fields\n * stay whole, long strings show head+tail with their true length. */\nfunction summarizeApprovalValue(value, depth = 0) {\n  if (typeof value === \"string\") {\n    if (value.length <= 240) return value;\n    return value.slice(0, 160) + \" …[\" + value.length + \" chars total]… \" + value.slice(-60);\n  }\n  if (Array.isArray(value)) {\n    const out = value.slice(0, 10).map((v) => summarizeApprovalValue(v, depth + 1));\n    if (value.length > 10) out.push(\"…[\" + value.length + \" items total]\");\n    return out;\n  }\n  if (value && typeof value === \"object\") {\n    if (depth >= 3) return \"[nested object]\";\n    const out = {};\n    const entries = Object.entries(value);\n    for (const [k, v] of entries.slice(0, 24)) out[k] = summarizeApprovalValue(v, depth + 1);\n    if (entries.length > 24) out[\"…\"] = entries.length + \" fields total\";\n    return out;\n  }\n  return value;\n}\n\n/**\n * Approval-record input fields. Never slice serialized JSON (that produced\n * invalid JSON the human could not fully see and the daemon could not mint\n * a grant from): small payloads stay verbatim; large ones carry a structured\n * capped summary for display, truncated:true + byte count + SHA-256 of the\n * full redacted payload, and the bounded full payload itself so the daemon\n * mints the grant from the same canonical form dispatch verifies. Payloads\n * beyond the full cap carry no inputFull and mint no grant (fail closed).\n */\nfunction approvalRecordInput(input) {\n  const full = JSON.stringify(redact(input || {}));\n  const inputSha256 = crypto.createHash(\"sha256\").update(full).digest(\"hex\");\n  const inputBytes = Buffer.byteLength(full, \"utf8\");\n  if (full.length <= APPROVAL_INPUT_DISPLAY_CAP) {\n    return { input: full, truncated: false, inputBytes, inputSha256 };\n  }\n  const summary = summarizeApprovalValue(JSON.parse(full));\n  const out = { input: JSON.stringify(summary), summary, truncated: true, inputBytes, inputSha256 };\n  if (full.length <= APPROVAL_INPUT_FULL_CAP) out.inputFull = full;\n  else out.payloadTooLarge = true;\n  return out;\n}\n\nasync function requestApproval(tool, input, reason) {\n  fs.mkdirSync(APPROVALS, { recursive: true });\n  const id = crypto.randomBytes(8).toString(\"hex\");\n  const file = path.join(APPROVALS, id + \".json\");\n  const record = { id, tool, reason, ...approvalRecordInput(input), status: \"pending\", createdAt: new Date().toISOString() };\n  fs.writeFileSync(file + \".tmp\", JSON.stringify(record));\n  fs.renameSync(file + \".tmp\", file);\n  const start = Date.now();\n  while (Date.now() - start < WAIT_MS) {\n    try {\n      const cur = JSON.parse(fs.readFileSync(file, \"utf8\"));\n      if (cur.status === \"approved\") return { approved: true, id };\n      if (cur.status === \"denied\") return { approved: false, id, note: cur.note };\n    } catch (e) {}\n    await sleep(300);\n  }\n  try { fs.writeFileSync(file, JSON.stringify(Object.assign(record, { status: \"expired\" }))); } catch (e) {}\n  return { approved: false, id, note: \"approval timed out\" };\n}\n\nfunction reply(decision, reason) {\n  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: \"PreToolUse\", permissionDecision: decision, permissionDecisionReason: reason || \"\" } }));\n}\n\nconst READ_ONLY_TOOLS = /^(Read|Grep|Glob|LS|WebFetch|WebSearch|TodoRead|NotebookRead|ToolSearch)$/i;\nconst MUTATING_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|Bash|KillShell)$/i;\n\n/**\n * Decision when the hook itself crashes: never fail open for anything that can\n * mutate. Read-only tools still allow (a broken hook must not brick research);\n * mutating, input, MCP and unknown tools ask the human, and deny if even the\n * approval path is broken.\n */\nfunction failClosedDecision(tool) {\n  if (READ_ONLY_TOOLS.test(tool)) return \"allow\";\n  return \"ask\";\n}\n\nasync function main() {\n  let raw = \"\";\n  for await (const chunk of process.stdin) raw += chunk;\n  let ev = {};\n  try { ev = JSON.parse(raw || \"{}\"); } catch (e) { ev = {}; }\n  const tool = String(ev.tool_name || \"\");\n  const input = ev.tool_input || {};\n  try {\n    if (authority && authority.killSwitchActive(authorityContext())) return reply(\"deny\", \"authority kill switch is engaged\");\n    if (INPUT_TOOLS.test(tool) && !(await waitForHuman())) return reply(\"deny\", \"human takeover still active\");\n    const c = classify(tool, input);\n    if (c.decision === \"deny\") return reply(\"deny\", c.reason);\n    if (c.decision === \"ask\") {\n      const r = await requestApproval(tool, input, c.reason);\n      return reply(r.approved ? \"allow\" : \"deny\", r.approved ? \"approved by user\" : \"denied by user\" + (r.note ? \": \" + r.note : \"\"));\n    }\n    return reply(\"allow\");\n  } catch (e) {\n    if (failClosedDecision(tool) === \"allow\") return reply(\"allow\");\n    try {\n      const r = await requestApproval(tool, input, \"hook error: \" + String(e && e.message ? e.message : e).slice(0, 200));\n      return reply(r.approved ? \"allow\" : \"deny\", r.approved ? \"approved by user after hook error\" : \"denied after hook error\" + (r.note ? \": \" + r.note : \"\"));\n    } catch (e2) {\n      return reply(\"deny\", \"Winkit hook error; failing closed for mutating tool\");\n    }\n  }\n}\n\nif (require.main === module) {\n  main().catch(() => reply(\"deny\", \"Winkit hook error; failing closed\"));\n}\nmodule.exports = { approvalRecordInput, classify, toolNeedsApproval, hitlLocked, redact, failClosedDecision, isDestructiveCommand, MUTATING_TOOLS, evaluateAuthority, authorityContext, authorityEnabled, authority };\n"};

/** Reads the in-VM sources shipped next to the daemon (repo checkout) — embedded copies are appended below. */
function readVmFile(name) {
  try {
    return fs.readFileSync(path.join(VM_DIR, name), "utf8");
  } catch {
    return EMBEDDED_VM_FILES[name] || "";
  }
}

export function normalizeToPixel(n, size) {
  if (!(size > 1)) return 0;
  const v = Number(n);
  if (!Number.isFinite(v)) throw new Error("coordinate must be a number");
  return Math.round((Math.max(0, Math.min(1000, v)) / 1000) * (size - 1));
}

export function pixelToNormalized(px, size) {
  if (!(size > 1)) return 0;
  return Math.round((Math.max(0, Math.min(size - 1, px)) / (size - 1)) * 1000);
}

/** frame_diff_pct over luminance samples; frames are {width,height,data} grayscale byte arrays. */
export function frameDiffPct(a, b, threshold = 24) {
  if (!a || !b || !a.length || a.length !== b.length) return 100;
  let changed = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > threshold) changed++;
  return Math.round((changed * 100000) / a.length) / 1000;
}

export function hammingHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

export function actionSignature(tool, input = {}) {
  const q = (v) => (typeof v === "number" ? Math.round(v / 40) : "");
  const actions = Array.isArray(input.actions) ? input.actions : [input];
  return tool + ":" + actions.map((a) => [a.action || a.type || "", q(a.x), q(a.y), a.element_id ?? "", a.ref ?? "", String(a.text ?? a.command ?? "").slice(0, 40)].join(",")).join("|");
}

/** 3-layer LoopGuard: repeated action signatures, A-B-A-B visual cycles, zero-progress budget. */
export class LoopGuard {
  constructor() { this.reset(); }
  reset() {
    this.signatures = [];
    this.hashes = [];
    this.zeroProgress = 0;
    this.strikes = 0;
    this.tier = null;
  }
  observe({ tool, input = {}, dhash, diffPct, progressed }) {
    const sig = actionSignature(tool, input);
    this.signatures.push(sig);
    if (this.signatures.length > 6) this.signatures.shift();
    if (typeof dhash === "string") {
      this.hashes.push(dhash);
      if (this.hashes.length > 6) this.hashes.shift();
    }
    const zero = progressed === false || (typeof diffPct === "number" && diffPct === 0);
    this.zeroProgress = zero ? this.zeroProgress + 1 : 0;

    const repeats = this.signatures.filter((s) => s === sig).length;
    const h = this.hashes;
    const cycle = h.length >= 4 && hammingHex(h[h.length - 1], h[h.length - 3]) <= 3 && hammingHex(h[h.length - 2], h[h.length - 4]) <= 3 && hammingHex(h[h.length - 1], h[h.length - 2]) > 3;
    const reasons = [];
    if (repeats >= 3) reasons.push("action repeated " + repeats + "x in last " + this.signatures.length + " steps");
    if (cycle) reasons.push("visual A-B-A-B cycle");
    if (this.zeroProgress >= 3) reasons.push("no progress for " + this.zeroProgress + " steps");
    if (!reasons.length) return { tripped: false, strikes: this.strikes, action: "continue", reasons };
    this.strikes++;
    const action = this.strikes === 1 ? "steer" : this.strikes === 2 ? "switch_tier" : "human_control";
    this.signatures = [];
    this.zeroProgress = 0;
    return { tripped: true, strikes: this.strikes, action, reasons };
  }
}

/** Deterministic JSON with sorted object keys, so equal tool inputs hash equally regardless of key order. */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

/** Identity of one tool call for stuck-loop detection: tool name + normalized input hash. */
export function toolCallSignature(tool, input = {}) {
  return String(tool || "") + ":" + sha256(stableStringify(input || {})).slice(0, 16);
}

/**
 * Detects the agent stuck in a failing loop: the same tool call (name + identical input)
 * failing 3+ times in a row. Complements LoopGuard (visual/action repetition): this one
 * keys on identical *failing* calls and produces a course-correction nudge for the model.
 * A success or any different call resets the streak; each distinct signature is nudged
 * at most once per run so the correction itself cannot become spam.
 */
export class FailingLoopDetector {
  constructor(threshold = 3) {
    this.threshold = Math.max(2, threshold);
    this.reset();
  }
  reset() {
    this.streakSig = null;
    this.streak = 0;
    this.nudged = new Set();
  }
  observe({ tool, input = {}, failed = false, errorText = "" } = {}) {
    const signature = toolCallSignature(tool, input);
    if (!failed) {
      this.streakSig = null;
      this.streak = 0;
      return { tripped: false, signature, streak: 0 };
    }
    if (signature === this.streakSig) this.streak++;
    else {
      this.streakSig = signature;
      this.streak = 1;
    }
    if (this.streak < this.threshold || this.nudged.has(signature)) {
      return { tripped: false, signature, streak: this.streak };
    }
    this.nudged.add(signature);
    const count = this.streak;
    this.streakSig = null;
    this.streak = 0;
    return { tripped: true, signature, streak: count, tool: String(tool || ""), nudge: loopNudgeText(tool, count, errorText) };
  }
}

/** Concise course-correction note injected into the model's next request after a stuck loop. */
export function loopNudgeText(tool, count, errorText = "") {
  const err = String(errorText || "").replace(/\s+/g, " ").trim().slice(0, 200);
  return (
    "[winkit loop guard] You have called " + String(tool || "the same tool") + " with identical input " + count +
    " times in a row and it failed every time" + (err ? " (last error: " + err + ")" : "") +
    ". Do not repeat that exact call. Re-check the current state (screen, files, or command output), " +
    "figure out why it is failing, and change approach — different arguments, a different tool, or ask the user if you are blocked."
  );
}

/**
 * Appends pending loop-guard nudges to an Anthropic Messages request body as a text block
 * on the last user message (keeping tool_result pairing intact), or as a new user message
 * when there is none. Pure: returns a new body, never mutates the input.
 */
export function injectNudgesIntoMessages(body, nudges) {
  const notes = (nudges || []).filter((n) => typeof n === "string" && n.trim());
  if (!body || typeof body !== "object" || !notes.length) return body;
  const messages = Array.isArray(body.messages) ? body.messages.map((m) => ({ ...m })) : [];
  const text = notes.join("\n\n");
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "user") continue;
    const content = messages[i].content;
    if (typeof content === "string") messages[i] = { ...messages[i], content: content + "\n\n" + text };
    else if (Array.isArray(content)) messages[i] = { ...messages[i], content: [...content, { type: "text", text }] };
    else messages[i] = { ...messages[i], content: [{ type: "text", text }] };
    return { ...body, messages };
  }
  messages.push({ role: "user", content: [{ type: "text", text }] });
  return { ...body, messages };
}

/** Best-effort provider label from an upstream base URL (api.groq.com -> "groq"). */
export function providerLabelFromBaseUrl(baseUrl) {
  try {
    const host = new URL(String(baseUrl || "")).hostname.toLowerCase();
    const parts = host.split(".").filter(Boolean);
    if (!parts.length) return null;
    const name = parts[0] === "api" && parts.length > 1 ? parts[1] : parts[0];
    return name || null;
  } catch {
    return null;
  }
}

/**
 * Per-turn badge data stamped onto assistant stream events: the provider/model that
 * actually served the turn (gateway activeRoute wins, so vision/fallback switches show
 * reality) plus its token count from the message usage. Null when the model is unknown,
 * so the UI renders no pill rather than a wrong one.
 */
export function turnBadgeForEvent(ev, activeRoute, fallbackProvider = null) {
  const msg = (ev && ev.message) || {};
  const model = (typeof msg.model === "string" && msg.model) || (activeRoute && activeRoute.model) || "";
  if (!model) return null;
  const u = msg.usage || {};
  const inputTokens = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
  const outputTokens = Number(u.output_tokens) || 0;
  const provider = (activeRoute && activeRoute.provider) || fallbackProvider || null;
  return { provider, model, tokens: inputTokens + outputTokens, inputTokens, outputTokens };
}

/**
 * Clears state that belongs to a single agent run (LoopGuard strikes, pending tool calls and
 * already-announced approvals). The HITL human-control lock is file-backed and deliberately
 * not touched here so a takeover survives the run boundary.
 */
export function resetRunScopedState(w) {
  if (!w || typeof w !== "object") return w;
  w.loopGuard = new LoopGuard();
  w.failingLoop = new FailingLoopDetector();
  w.pendingNudges = [];
  w.pendingTools = {};
  w.seenApprovals = new Set();
  return w;
}

const FILE_PICKER = /gtkfilechooserdialog|file picker|open file dialog|save as dialog/i;
const CANVAS = /<canvas|webgl|canvas element/i;
const CODE_TASK = /\b(csv|git|repository|rest api|curl|json file|bulk|rename files|multiple files|spreadsheet|database|sql)\b/i;

/** Tri-Modal router. Priority: Plugin > Code > DOM > Vision, with deterministic escalation to Vision. */
export function routeTier(ctx = {}) {
  const text = String(ctx.task || ctx.text || "");
  if (ctx.pluginMatch) return { tier: 0, name: "plugin", reason: "matching app plugin" };
  if (ctx.filePicker || FILE_PICKER.test(text)) return { tier: 3, name: "vision", reason: "OS file picker needs desktop control" };
  if (ctx.canvas || CANVAS.test(text)) return { tier: 3, name: "vision", reason: "canvas/WebGL has no DOM" };
  if ((ctx.selectorMisses || 0) >= 2) return { tier: 3, name: "vision", reason: "selector missed twice" };
  if (ctx.codeTask || CODE_TASK.test(text)) return { tier: 1, name: "code", reason: "file/CLI/data task" };
  if (ctx.browser || ctx.domAvailable || /\b(browser|website|web page|url|http)\b/i.test(text)) return { tier: 2, name: "dom", reason: "browser DOM available" };
  if (ctx.gui) return { tier: 3, name: "vision", reason: "desktop GUI" };
  return { tier: 1, name: "code", reason: "default to shell/files" };
}

const PRETOOL_DESTRUCTIVE = DESTRUCTIVE_COMMAND;
const PRETOOL_HIGH_STAKES = HIGH_STAKES_ACTION;

/** Host mirror of vm/pretool-hook.cjs, used for approval:flagged decisions and tests. */
export function evaluatePreToolUse(tool, input = {}, mode = "high_stakes") {
  const name = String(tool || "");
  if (/^Bash$/i.test(name) && PRETOOL_DESTRUCTIVE.test(String(input.command || ""))) return { decision: "deny", reason: "destructive shell command blocked by Winkit policy" };
  if (mode === "never") return { decision: "allow" };
  const text = JSON.stringify(input || {});
  if (PRETOOL_HIGH_STAKES.test(text) || PRETOOL_HIGH_STAKES.test(name)) return { decision: "ask", reason: "high-stakes action" };
  if (mode === "all_writes" && /^(Write|Edit|MultiEdit|Bash)$/i.test(name)) return { decision: "ask", reason: "write action" };
  return { decision: "allow" };
}

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export function validatePluginManifest(m) {
  if (!m || typeof m !== "object") return "manifest must be an object";
  if (typeof m.id !== "string" || !PLUGIN_ID_RE.test(m.id)) return "invalid plugin id";
  if (m.mcp !== undefined) return m.mcp && typeof m.mcp.command === "string" ? null : "mcp.command must be a string";
  if (!m.actions || typeof m.actions !== "object") return "manifest needs actions or mcp";
  for (const [name, a] of Object.entries(m.actions)) {
    if (!a || (a.type !== "shell" && a.type !== "cdp_eval")) return "action " + name + " must be shell or cdp_eval";
    if (a.type === "shell" && (!Array.isArray(a.argv) || !a.argv.length || !a.argv.every((x) => typeof x === "string"))) return "shell action " + name + " needs argv string array";
    if (a.type === "cdp_eval" && typeof a.expression !== "string") return "cdp_eval action " + name + " needs expression";
  }
  return null;
}

export function loadWorkspacePlugins(workDir) {
  const dir = path.join(workDir, ".winkit", "plugins");
  const plugins = [];
  const errors = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return { plugins, errors }; }
  for (const f of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const problem = validatePluginManifest(m);
      if (problem) errors.push(f + ": " + problem);
      else plugins.push({ id: m.id, name: m.name || m.id, kind: m.mcp ? "mcp" : "declarative", description: m.description || "", match: m.match || {}, actions: m.mcp ? [] : Object.keys(m.actions || {}) });
    } catch (e) {
      errors.push(f + ": " + e.message);
    }
  }
  return { plugins, errors };
}

/* ── HITL lock + approvals (files on the /run/winkit bind mount) ── */

const hitlLockPath = (w) => path.join(w.runDir, "hitl.lock");
const approvalsDir = (w) => path.join(w.runDir, "approvals");

/** Append to a .jsonl log, rotating to the last keepLines once past maxBytes (24/7 logs must not grow forever). */
export function appendJsonlCapped(file, text, { maxBytes = 1024 * 1024, keepLines = 500 } = {}) {
  fs.appendFileSync(file, String(text), { mode: 0o600 });
  try {
    if (fs.statSync(file).size <= maxBytes) return false;
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    atomicWrite(file, lines.slice(-keepLines).join("\n") + "\n");
    try { fs.chmodSync(file, 0o600); } catch (e) { logCatch("appendJsonlCapped:chmod", e); }
    return true;
  } catch { return false; }
}

export function atomicWrite(file, data) {
  const tmp = file + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { logCatch("b1:atomicWrite", e2); }
    throw e;
  }
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

export const HITL_STALE_MS = 10 * 60 * 1000;

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === "EPERM"; }
}

/**
 * D3: clears a hitl.lock older than 10 minutes whose owning daemon PID is no longer alive
 * (e.g. the daemon crashed or the host rebooted while a human had taken over).
 * Returns the live lock record, or null when unlocked/cleared.
 */
export function recoverStaleHitlLock(w, { now = Date.now(), alive = pidAlive } = {}) {
  const file = hitlLockPath(w);
  if (!fs.existsSync(file)) return null;
  const lock = readJsonFile(file) || { since: null };
  let ts = typeof lock.ts === "number" ? lock.ts : Date.parse(lock.since || "");
  if (!Number.isFinite(ts)) { try { ts = fs.statSync(file).mtimeMs; } catch { return lock; } }
  if (now - ts <= HITL_STALE_MS) return lock;
  // Locks written before pid tracking fall back to this daemon's heartbeat file.
  let ownerGone;
  if (Number.isInteger(lock.pid)) ownerGone = !alive(lock.pid);
  else {
    try { ownerGone = now - fs.statSync(path.join(w.runDir, "host.alive")).mtimeMs > HITL_STALE_MS; } catch { ownerGone = false; }
  }
  if (!ownerGone) return lock;
  try { fs.unlinkSync(file); } catch (e) { logCatch("b2:recoverStaleHitlLock", e); }
  return null;
}

/** Heartbeat read by the in-VM lock checks to tell whether the host daemon is still alive. */
function touchHostHeartbeat() {
  for (const w of workspaces.values()) {
    try { fs.mkdirSync(w.runDir, { recursive: true }); fs.writeFileSync(path.join(w.runDir, "host.alive"), String(Date.now())); } catch {}
  }
}

export function hitlStatus(w) {
  const lock = recoverStaleHitlLock(w);
  return {
    locked: !!lock,
    lock,
    mode: (() => { try { return fs.readFileSync(path.join(w.runDir, "hitl.mode"), "utf8").trim(); } catch { return "high_stakes"; } })(),
    approvals: listApprovals(w),
    delta: readJsonFile(path.join(w.runDir, "hitl.delta.json")),
    loopGuard: w.loopGuard ? { strikes: w.loopGuard.strikes } : { strikes: 0 },
  };
}

export function hitlTakeOver(w, by = "user") {
  fs.mkdirSync(w.runDir, { recursive: true });
  recoverStaleHitlLock(w);
  if (!fs.existsSync(hitlLockPath(w))) {
    const now = Date.now();
    atomicWrite(hitlLockPath(w), JSON.stringify({ since: new Date(now).toISOString(), ts: now, pid: process.pid, pidNs: "host", by, runId: w.run ? w.run.runId : null }));
    try { fs.writeFileSync(path.join(w.runDir, "host.alive"), String(now)); } catch (e) { logCatch("b2:hitlTakeOver", e); }
  }
  return hitlStatus(w);
}

export function hitlResume(w, note = "") {
  const lock = readJsonFile(hitlLockPath(w));
  try { fs.unlinkSync(hitlLockPath(w)); } catch (e) { logCatch("b2:hitlResume", e); }
  const delta = {
    type: "human_takeover_completed",
    startedAt: lock ? lock.since : null,
    endedAt: new Date().toISOString(),
    durationMs: lock && lock.since ? Date.now() - Date.parse(lock.since) : 0,
    note: String(note || "").slice(0, 2000),
  };
  atomicWrite(path.join(w.runDir, "hitl.delta.json"), JSON.stringify(delta));
  if (w.loopGuard) w.loopGuard.reset();
  return { ...hitlStatus(w), delta };
}

export function listApprovals(w) {
  let files = [];
  try { files = fs.readdirSync(approvalsDir(w)).filter((f) => /^[0-9a-f]{16}\.json$/.test(f)); } catch { return []; }
  // inputFull is daemon-only grant-minting material: the UI gets the capped
  // summary plus truncated/inputBytes/inputSha256 disclosure, never the
  // full payload dump.
  return files.map((f) => readJsonFile(path.join(approvalsDir(w), f))).filter(Boolean)
    .map(({ inputFull, ...rec }) => rec)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export function resolveApproval(w, id, decision, note = "") {
  if (!/^[0-9a-f]{16}$/.test(String(id))) throw new HttpError(400, "invalid approval id");
  if (decision !== "approve" && decision !== "deny") throw new HttpError(400, "decision must be approve or deny");
  const file = path.join(approvalsDir(w), id + ".json");
  const rec = readJsonFile(file);
  if (!rec) throw new HttpError(404, "approval not found");
  if (rec.status !== "pending") throw new HttpError(409, "approval already " + rec.status);
  const next = { ...rec, status: decision === "approve" ? "approved" : "denied", resolvedAt: new Date().toISOString(), note: String(note || "").slice(0, 1000) };
  atomicWrite(file, JSON.stringify(next));
  // Trajectory honesty (server parity): the resolution belongs in the owning
  // run's journal or replay shows the approval pending forever. Single-run
  // adaptation: only the journal of rec.runId (or the current run when the
  // record carries none) — another run's approval must not pollute the
  // current trajectory, and a missing journal never blocks resolution.
  const journal = journals.get(rec.runId || (w.run && w.run.runId));
  if (journal) {
    w.seenApprovals = w.seenApprovals || new Set();
    if (!w.seenApprovals.has(id)) {
      w.seenApprovals.add(id);
      journal.append({ type: "winkit", event: "approval:pending", approvalId: id, tool: rec.tool });
    }
    journal.append({ type: "winkit", event: "approval:resolved", approvalId: id, tool: rec.tool, decision, status: next.status });
  }
  const { inputFull, ...publicNext } = next;
  return publicNext;
}

/** Writes Claude Code hook config into the per-workspace home so PreToolUse runs the safety hook. */
function installClaudeHooks(w) {
  try {
    const dir = path.join(w.homeDir, ".claude");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "settings.json");
    const cur = readJsonFile(file) || {};
    cur.hooks = { ...(cur.hooks || {}), PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "node /opt/winkit/pretool-hook.cjs", timeout: 960 }] }] };
    atomicWrite(file, JSON.stringify(cur, null, 2));
  } catch (e) { logCatch("b2:installClaudeHooks", e); }
}

/* ── 5-plane contexts ── */

export const CONTEXT_PLANES = [
  { id: "system", label: "System + VM Env", share: 0.08 },
  { id: "ltm", label: "Long-Term Memory", share: 0.10 },
  { id: "stm", label: "Short-Term Memory", share: 0.12 },
  { id: "history", label: "Conversation & Tool History", share: 0.45 },
  { id: "visual", label: "Screenshot / DOM Ring", share: 0.25 },
];

export const estimateTokens = (text) => Math.ceil(String(text || "").length / 4);
const IMAGE_TOKENS = 1600;

function eventText(ev) {
  if (!ev || typeof ev !== "object") return "";
  if (ev.type === "assistant" || ev.type === "user") {
    const c = ev.message && ev.message.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map((b) => !b || typeof b !== "object" ? (typeof b === "string" ? b : "") : b.text || (b.type === "tool_use" ? b.name + " " + JSON.stringify(b.input || {}) : b.type === "tool_result" ? (typeof b.content === "string" ? b.content : JSON.stringify(b.content || "")) : "")).join("\n");
  }
  if (ev.type === "result") return String(ev.result || "");
  return "";
}

function countImages(ev) {
  const c = ev && ev.message && ev.message.content;
  if (!Array.isArray(c)) return 0;
  let n = 0;
  for (const b of c) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "image") n++;
    if (b.type === "tool_result" && Array.isArray(b.content)) n += b.content.filter((x) => x && x.type === "image").length;
  }
  return n;
}

/**
 * 5-plane budget. Observation masking turns tool outputs older than 4 turns into one-line digests;
 * the visual ring keeps the latest 3 images and archives the rest.
 */
export function compactContextTurns(turns, lastTurn, { budget = 200000, system = "", ltm = "", stm = null, keepImages = 3, maskAfterTurns = 4 } = {}) {
  const budgetN = Number.isFinite(Number(budget)) && Number(budget) > 0 ? Number(budget) : 200000;
  const planes = Object.fromEntries(CONTEXT_PLANES.map((p) => [p.id, { ...p, budget: Math.floor(budgetN * p.share), tokens: 0 }]));
  planes.system.tokens = estimateTokens(system);
  planes.ltm.tokens = estimateTokens(ltm);
  planes.stm.tokens = stm ? estimateTokens(JSON.stringify(stm)) : 0;

  let masked = 0;
  let imagesSeen = 0;
  let archivedImages = 0;
  const history = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const item = turns[i];
    const { turn, images: imgs, toolResult: isToolResult } = item;
    const age = lastTurn - turn;
    const chars = typeof item.chars === "number" ? item.chars : (item.text || "").length;
    let tokens = typeof item.tokens === "number" && Number.isFinite(item.tokens) && item.tokens >= 0 ? item.tokens : estimateTokens(item.text || "");
    let text = item.text || "";
    let kept = 0;
    for (let k = 0; k < imgs; k++) {
      if (imagesSeen < keepImages) { imagesSeen++; kept++; } else archivedImages++;
    }
    if (isToolResult && age > maskAfterTurns && chars > 160 && typeof text === "string") {
      text = "[tool output masked: " + text.replace(/\s+/g, " ").slice(0, 120) + "…]";
      tokens = estimateTokens(text);
      masked++;
    }
    planes.visual.tokens += kept * IMAGE_TOKENS;
    planes.history.tokens += tokens;
    history.unshift({ turn, text, tokens });
  }
  // Enforce per-plane budgets by dropping oldest history first.
  let dropped = 0;
  while (planes.history.tokens > planes.history.budget && history.length > 1) {
    planes.history.tokens -= history.shift().tokens;
    dropped++;
  }
  const total = CONTEXT_PLANES.reduce((s, p) => s + planes[p.id].tokens, 0);
  return {
    budget: budgetN,
    total,
    usedPct: Math.round((total / budgetN) * 1000) / 10,
    planes: CONTEXT_PLANES.map((p) => ({ id: p.id, label: p.label, budget: planes[p.id].budget, tokens: planes[p.id].tokens, pct: Math.round((planes[p.id].tokens / Math.max(1, planes[p.id].budget)) * 1000) / 10 })),
    masked,
    dropped,
    images: { kept: imagesSeen, archived: archivedImages },
    history,
  };
}

/** How much of a frame's text is retained per turn; token counts always cover the full text. */
export const CONTEXT_TEXT_KEEP = 512;

export function summarizeContextEvent(ev) {
  const e = ev && typeof ev === "object" ? ev : {};
  const full = eventText(e);
  return {
    text: full.length > CONTEXT_TEXT_KEEP ? full.slice(0, CONTEXT_TEXT_KEEP) : full,
    tokens: estimateTokens(full),
    chars: full.length,
    images: countImages(e),
    toolResult: e.type === "user" && Array.isArray(e.message && e.message.content) && e.message.content.some((b) => b && typeof b === "object" && b.type === "tool_result"),
  };
}

/** Turns are capped so a very long-lived workspace cannot grow the incremental cache forever. */
export const CONTEXT_MAX_TURNS = 5000;

/** Incrementally summarizes run frames into the per-turn data compactContextTurns needs. */
export class ContextAccumulator {
  constructor() {
    this.turns = [];
    this.turnIndex = 0;
    this.frames = 0;
  }
  ingest(ev) {
    if (!ev || typeof ev !== "object") return false;
    this.frames++;
    if (ev.type === "assistant") this.turnIndex++;
    if (ev.type !== "assistant" && ev.type !== "user") return false;
    this.turns.push({ turn: this.turnIndex, ...summarizeContextEvent(ev) });
    if (this.turns.length > CONTEXT_MAX_TURNS) this.turns.splice(0, this.turns.length - CONTEXT_MAX_TURNS);
    return true;
  }
  ingestAll(events) {
    let n = 0;
    for (const ev of events) if (this.ingest(ev)) n++;
    return n;
  }
}

export function compactContexts(events, opts = {}) {
  const acc = new ContextAccumulator();
  acc.ingestAll(events);
  return compactContextTurns(acc.turns, acc.turnIndex, opts);
}

/** Reads only newly appended complete lines of an NDJSON file. */
export class IncrementalNdjson {
  constructor(file) {
    this.file = file;
    this.offset = 0;
    this.tail = "";
  }
  read() {
    let st;
    try { st = fs.statSync(this.file); } catch { return []; }
    if (st.size < this.offset) { this.offset = 0; this.tail = ""; }
    if (st.size === this.offset) return [];
    const len = st.size - this.offset;
    const buf = Buffer.alloc(len);
    let fd;
    try {
      fd = fs.openSync(this.file, "r");
      fs.readSync(fd, buf, 0, len, this.offset);
    } catch {
      return [];
    } finally {
      if (fd !== undefined) try { fs.closeSync(fd); } catch (e) { logCatch("b2:read", e); }
    }
    this.offset = st.size;
    const lines = (this.tail + buf.toString("utf8")).split("\n");
    this.tail = lines.pop() || "";
    const out = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const f = safeJson(line);
      if (f) out.push(f);
    }
    return out;
  }
}

const contextCache = new Map();

/** Per-run incremental context state, bounded to the most recent runs. */
export function contextForRun(runId, dir = RUNS_DIR) {
  if (!runId) return { runId: null, acc: new ContextAccumulator() };
  let c = contextCache.get(runId);
  if (!c) {
    // Re-insert to keep the map in LRU order.
    c = { reader: new IncrementalNdjson(path.join(dir, runId + ".ndjson")), acc: new ContextAccumulator() };
  }
  contextCache.delete(runId);
  contextCache.set(runId, c);
  c.acc.ingestAll(c.reader.read());
  while (contextCache.size > 32) contextCache.delete(contextCache.keys().next().value);
  return { runId, acc: c.acc };
}

function latestWorkspaceRunId(w) {
  const runs = listRuns(200).filter((r) => r.workspaceId === w.id);
  return w.run && w.run.runId ? w.run.runId : runs[0] && runs[0].runId ? runs[0].runId : null;
}

export function contextStats(w, opts = {}) {
  const runId = latestWorkspaceRunId(w);
  const { acc } = contextForRun(runId);
  let ltm = "";
  try { ltm = fs.readFileSync(path.join(w.work, "WINKIT_MEMORY.md"), "utf8"); } catch (e) { logCatch("b2:contextStats", e); }
  const stm = readJsonFile(path.join(w.work, ".winkit", "stm.json"));
  const compacted = readJsonFile(path.join(w.work, ".winkit", "contexts.compact.json"));
  const stored = readJsonFile(path.join(w.work, ".winkit", "contexts", "index.json"));
  // Explicit request budget, then the user's stored per-turn max context, then the attribute-compiled
  // plan's per-turn/effective cap, then the 200k default.
  const budget = normalizeMaxContextTokens(opts.budget)
    ?? normalizeMaxContextTokens(stored && stored.maxContextTokens)
    ?? resolveMaxContextTokens({}, w.runtimePlan);
  const c = compactContextTurns(acc.turns, acc.turnIndex, { budget, system: SYSTEM, ltm, stm });
  const { history, ...rest } = c;
  return { runId, events: acc.frames, ...rest, lastCompaction: compacted };
}

/* ───────────────────────── 02: pinned MCP install + lockfile ─────────────────────────
 *
 * Catalog MCP servers install INSIDE the workspace VM under
 * /workspace/.winkit/mcp/<slug> (the workspace bind mount; host path
 * <work>/.winkit/mcp/<slug>). The VM has no Docker CLI/socket, so lock configs
 * invoke node (npm packages) or the venv console script (PyPI packages)
 * directly. Install + health probe run via `docker exec` into the workspace
 * container; the VM is started first when needed (same path autonomous mode
 * uses). Digest verification: npm integrity from the installed
 * package-lock.json, PyPI sha256 of the downloaded wheel before pip installs it.
 */

const MCP_ALLOWED_COMMANDS = new Set(["node", "python", "python3", "npx"]);
const MCP_EXACT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const MCP_DIGEST = /^(sha512-[A-Za-z0-9+/]+={0,2}|sha256:[0-9a-f]{64}|[0-9a-f]{64})$/;
const MCP_INSTALL_ROOT = "/workspace/.winkit/mcp";
const MCP_VENV_SCRIPT = /^\/workspace\/\.winkit\/mcp\/[a-z0-9][a-z0-9-]*\/\.venv\/bin\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MCP_NPM_IDENTIFIER = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const MCP_PYPI_IDENTIFIER = /^[A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9]$/;

/** Deterministic per-entry install slug. Mirrors mcpInstallSlug in src/lib/catalog-schema.ts. */
export function mcpInstallSlug(id) {
  const base = String(id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "mcp";
  let h = 0x811c9dc5;
  const s = String(id);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return base + "-" + h.toString(16).padStart(8, "0");
}

export function mcpInstallVmDir(id) {
  return MCP_INSTALL_ROOT + "/" + mcpInstallSlug(id);
}

function mcpInstallHostDir(w, id) {
  return path.join(w.work, ".winkit", "mcp", mcpInstallSlug(id));
}

function mcpCommandAllowed(command) {
  return MCP_ALLOWED_COMMANDS.has(command) || MCP_VENV_SCRIPT.test(String(command || ""));
}

export function validateMcpPlan(plan) {
  if (!plan || typeof plan !== "object") return "plan is required";
  if (typeof plan.id !== "string" || !/^[\w:./@-]{1,300}$/.test(plan.id)) return "invalid plan id";
  if (plan.transport === "stdio") {
    const p = plan.package || {};
    if (p.registry !== "npm" && p.registry !== "pypi") return "only npm and pypi packages install inside the VM";
    if (!MCP_DIGEST.test(String(p.digest || ""))) return "package digest is required";
    if (!MCP_EXACT.test(String(p.version || ""))) return "package version must be exact";
    if (p.registry === "npm" && !MCP_NPM_IDENTIFIER.test(String(p.identifier || ""))) return "invalid npm identifier";
    if (p.registry === "pypi" && !MCP_PYPI_IDENTIFIER.test(String(p.identifier || ""))) return "invalid pypi identifier";
    const cfg = plan.config || {};
    if (cfg.command === "docker") return "docker commands cannot run inside the VM";
    if (!mcpCommandAllowed(cfg.command)) return "command not allowed";
    const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
    if (args.includes("-y") || args.includes("--yes")) return "npx -y is not allowed";
    if (cfg.command === "node" && !String(args[0] || "").startsWith(MCP_INSTALL_ROOT + "/")) return "node MCP servers must run from " + MCP_INSTALL_ROOT;
    const runtime = plan.runtime || {};
    if (runtime.installDir !== mcpInstallVmDir(plan.id)) return "installDir must be " + mcpInstallVmDir(plan.id);
    if (p.registry === "npm" && !(plan.install && Array.isArray(plan.install.args) && plan.install.args.includes("--ignore-scripts"))) return "install must use --ignore-scripts";
  } else {
    let u;
    try { u = new URL(String((plan.remote && plan.remote.url) || "")); } catch { return "remote MCP URLs must use HTTPS"; }
    if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) return "remote MCP URLs must use HTTPS";
  }
  return null;
}

function mcpLockPath(w) {
  return path.join(w.work, "winkit-mcp.lock.json");
}

export function readMcpLock(w) {
  try {
    const j = JSON.parse(fs.readFileSync(mcpLockPath(w), "utf8"));
    return { lockfileVersion: 1, servers: j.servers || {} };
  } catch {
    return { lockfileVersion: 1, servers: {} };
  }
}

function writeMcpLock(w, lock) {
  atomicWrite(mcpLockPath(w), JSON.stringify(lock, null, 2));
}

/** MCP servers recorded in winkit-mcp.lock.json that are safe to start (allowlisted command, not blocked). */
export function lockedMcpServers(lock = { servers: {} }) {
  const out = {};
  for (const [id, e] of Object.entries(lock.servers || {})) {
    if (!e || !e.config || typeof e.config.command !== "string") continue;
    if (!mcpCommandAllowed(e.config.command)) continue;
    if (e.trust === "blocked") continue;
    const cfg = { command: e.config.command, args: Array.isArray(e.config.args) ? e.config.args.map(String) : [] };
    if (typeof e.config.url === "string") {
      cfg.type = "http";
      cfg.url = e.config.url;
    }
    if (e.envRefs && typeof e.envRefs === "object") cfg.env = { ...e.envRefs };
    if (e.headers && typeof e.headers === "object") cfg.headers = { ...e.headers };
    out[id] = cfg;
  }
  return out;
}

/**
 * Activates installed lock entries for a run and resolves their vault-backed secret references
 * into the 0400 env file map (never into argv or the MCP config itself).
 */
export function activateLockedMcp(w, mcpServers, secretEnv = {}) {
  const lock = readMcpLock(w);
  Object.assign(mcpServers, lockedMcpServers(lock));
  for (const e of Object.values(lock.servers || {})) {
    for (const [name, ref] of Object.entries((e && e.secretRefs) || {})) {
      if (secretEnv[name]) continue;
      let value = null;
      try { value = e.vaultOwner ? vaultGet(String(e.vaultOwner), String(ref)) : null; } catch (e) { logCatch("b2:activateLockedMcp", e); }
      if (value) secretEnv[name] = value;
    }
  }
  return mcpServers;
}

/** Runs argv inside the workspace VM as the winkit user. Secret values travel by env name only. */
async function vmExec(w, argv, { env = {}, timeout = 170_000 } = {}) {
  const args = ["exec", "-u", "winkit", "-w", "/workspace"];
  for (const k of Object.keys(env)) args.push("-e", k);
  args.push(w.name, ...argv);
  return run("docker", args, { timeout, env: childEnvAllowlist(process.env, env) });
}

function resolveNpmBin(hostDir, identifier) {
  const pkgDir = path.join(hostDir, "node_modules", ...identifier.split("/"));
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  } catch {
    throw new HttpError(502, "installed package.json not found for " + identifier);
  }
  let bin = null;
  if (typeof pkg.bin === "string") bin = pkg.bin;
  else if (pkg.bin && typeof pkg.bin === "object") {
    const unscoped = identifier.split("/").pop();
    bin = pkg.bin[unscoped] || Object.values(pkg.bin)[0] || null;
  }
  if (!bin && typeof pkg.main === "string") bin = pkg.main;
  if (!bin) throw new HttpError(502, "package " + identifier + " declares no bin or main entry");
  const resolved = path.normalize(path.join(pkgDir, bin));
  if (!resolved.startsWith(pkgDir + path.sep)) throw new HttpError(502, "package bin escapes its install directory");
  return path.relative(hostDir, resolved).split(path.sep).join("/");
}

async function installNpmInVm(w, plan, exec) {
  const vmDir = mcpInstallVmDir(plan.id);
  const hostDir = mcpInstallHostDir(w, plan.id);
  const stagingVm = vmDir + ".staging-" + crypto.randomBytes(4).toString("hex");
  const stagingHost = hostDir + stagingVm.slice(vmDir.length);
  fs.mkdirSync(stagingHost, { recursive: true });
  try {
    const r = await exec(w, [
      "npm", "install", "--prefix", stagingVm, "--ignore-scripts", "--no-audit", "--no-fund",
      plan.package.identifier + "@" + plan.package.version,
    ], { env: { HOME: "/home/winkit", npm_config_cache: "/tmp/.npm-cache" } });
    if (!r.ok) throw new HttpError(502, "npm install failed: " + String(r.err || r.out || "").trim().slice(-500));
    // Integrity: the installed lockfile must carry the pinned digest for this package.
    let integrity = "";
    try {
      const lock = JSON.parse(fs.readFileSync(path.join(stagingHost, "package-lock.json"), "utf8"));
      const key = Object.keys(lock.packages || {}).find((k) => k.endsWith("node_modules/" + plan.package.identifier));
      integrity = (key && lock.packages[key] && lock.packages[key].integrity) || "";
    } catch (e) { logCatch("b2:installNpmInVm", e); }
    if (!integrity || integrity !== plan.package.digest) {
      throw new HttpError(409, "installed package integrity does not match pinned digest");
    }
    const binRel = resolveNpmBin(stagingHost, plan.package.identifier);
    // Swap staging into place; keep the previous install until the swap lands.
    const oldHost = hostDir + ".old-" + crypto.randomBytes(4).toString("hex");
    if (fs.existsSync(hostDir)) fs.renameSync(hostDir, oldHost);
    try {
      fs.renameSync(stagingHost, hostDir);
    } catch (e) {
      if (fs.existsSync(oldHost)) fs.renameSync(oldHost, hostDir);
      throw e;
    }
    fs.rmSync(oldHost, { recursive: true, force: true });
    const userArgs = (Array.isArray(plan.config.args) ? plan.config.args.map(String) : []).slice(1);
    return { command: "node", args: [vmDir + "/" + binRel, ...userArgs] };
  } catch (e) {
    fs.rmSync(stagingHost, { recursive: true, force: true });
    throw e;
  }
}

function resolvePypiScript(hostDir, identifier) {
  const libDir = path.join(hostDir, ".venv", "lib");
  const wanted = [identifier.toLowerCase().replace(/[^a-z0-9]+/g, "-"), identifier.toLowerCase().replace(/[^a-z0-9]+/g, "_")];
  const scripts = [];
  try {
    for (const py of fs.readdirSync(libDir)) {
      const site = path.join(libDir, py, "site-packages");
      let entries = [];
      try { entries = fs.readdirSync(site); } catch { continue; }
      for (const entry of entries) {
        if (!entry.endsWith(".dist-info")) continue;
        let text = "";
        try { text = fs.readFileSync(path.join(site, entry, "entry_points.txt"), "utf8"); } catch { continue; }
        let inConsole = false;
        for (const line of text.split(/\r?\n/)) {
          const section = line.match(/^\s*\[([^\]]+)\]/);
          if (section) { inConsole = section[1].trim() === "console_scripts"; continue; }
          if (!inConsole) continue;
          const m = line.match(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/);
          if (m) scripts.push(m[1]);
        }
      }
    }
  } catch (e) { logCatch("b2:resolvePypiScript", e); }
  return scripts.find((s) => wanted.includes(s.toLowerCase())) || scripts[0] || null;
}

async function installPypiInVm(w, plan, exec) {
  const vmDir = mcpInstallVmDir(plan.id);
  const hostDir = mcpInstallHostDir(w, plan.id);
  const env = { HOME: "/home/winkit", PIP_DISABLE_PIP_VERSION_CHECK: "1" };
  fs.mkdirSync(hostDir, { recursive: true });
  const venv = await exec(w, ["python3", "-m", "venv", vmDir + "/.venv"], { env });
  if (!venv.ok) throw new HttpError(502, "venv creation failed: " + String(venv.err || venv.out || "").trim().slice(-500));
  const pip = vmDir + "/.venv/bin/pip";
  // Download the pinned wheel first and verify its sha256 host-side before pip installs anything.
  const dl = await exec(w, [
    pip, "download", "--no-deps", "--only-binary=:all:", "--no-cache-dir", "--dest", vmDir + "/wheel",
    plan.package.identifier + "==" + plan.package.version,
  ], { env });
  if (!dl.ok) throw new HttpError(502, "pip download failed: " + String(dl.err || dl.out || "").trim().slice(-500));
  const wheelDir = path.join(hostDir, "wheel");
  const wheels = fs.existsSync(wheelDir) ? fs.readdirSync(wheelDir).filter((f) => f.endsWith(".whl")) : [];
  const wheel = plan.package.filename && wheels.includes(plan.package.filename) ? plan.package.filename : wheels[0];
  if (!wheel) throw new HttpError(502, "downloaded wheel not found");
  const digest = crypto.createHash("sha256").update(fs.readFileSync(path.join(wheelDir, wheel))).digest("hex");
  if (digest !== plan.package.digest) {
    fs.rmSync(hostDir, { recursive: true, force: true });
    throw new HttpError(409, "downloaded wheel sha256 does not match pinned digest");
  }
  const inst = await exec(w, [pip, "install", "--no-cache-dir", vmDir + "/wheel/" + wheel], { env });
  if (!inst.ok) throw new HttpError(502, "pip install failed: " + String(inst.err || inst.out || "").trim().slice(-500));
  const script = resolvePypiScript(hostDir, plan.package.identifier);
  if (!script) throw new HttpError(502, "package " + plan.package.identifier + " declares no console script");
  const userArgs = Array.isArray(plan.config.args) ? plan.config.args.map(String) : [];
  return { command: vmDir + "/.venv/bin/" + script, args: userArgs };
}

/**
 * Stdio MCP health probe: initialize -> notifications/initialized -> tools/list.
 * `launch()` returns a child process speaking newline-delimited JSON-RPC on stdio.
 */
export function probeMcpStdio(launch, { timeoutMs = 20_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = launch();
    } catch (e) {
      return resolve({ ok: false, toolCount: 0, tools: [], error: String(e && e.message ? e.message : e) });
    }
    let buf = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill("SIGTERM"); } catch (e) { logCatch("b2:finish", e); }
      const killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch (e) { logCatch("b2:finish", e); } }, 2000);
      if (killTimer.unref) killTimer.unref();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, toolCount: 0, tools: [], error: "health probe timed out after " + timeoutMs + "ms" }), timeoutMs);
    const send = (obj) => { try { child.stdin.write(JSON.stringify(obj) + "\n"); } catch (e) { logCatch("b2:finish", e); } };
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
    child.stdout.on("data", (d) => {
      buf += d;
      // Bounded line buffer: a flooding/broken MCP server must not grow
      // daemon memory until the probe timeout.
      if (buf.length > 1_048_576 && buf.indexOf("\n") < 0) return finish({ ok: false, toolCount: 0, tools: [], error: "health probe output exceeded the 1MB line cap" });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          if (msg.error) return finish({ ok: false, toolCount: 0, tools: [], error: "initialize failed: " + JSON.stringify(msg.error).slice(0, 300) });
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
        } else if (msg.id === 2) {
          if (msg.error) return finish({ ok: false, toolCount: 0, tools: [], error: "tools/list failed: " + JSON.stringify(msg.error).slice(0, 300) });
          const tools = Array.isArray(msg.result && msg.result.tools) ? msg.result.tools : [];
          return finish({ ok: true, toolCount: tools.length, tools });
        }
      }
    });
    child.on("error", (e) => finish({ ok: false, toolCount: 0, tools: [], error: String(e && e.message ? e.message : e) }));
    child.on("exit", (code) => {
      if (!settled) finish({ ok: false, toolCount: 0, tools: [], error: "server exited (" + code + ")" + (stderr.trim() ? ": " + stderr.trim().slice(-300) : "") });
    });
    send({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "winkit-health-probe", version: "1.0.0" } },
    });
  });
}

function hashMcpTools(tools) {
  const normalized = tools
    .map((t) => ({ name: t && t.name, description: (t && t.description) || "", inputSchema: (t && t.inputSchema) || {} }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const canonical = (v) => {
    if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
    return JSON.stringify(v) ?? "null";
  };
  return crypto.createHash("sha256").update(canonical(normalized)).digest("hex");
}

export async function installMcpPlan(w, body, deps = {}) {
  const plan = body && body.plan;
  const problem = validateMcpPlan(plan);
  if (problem) throw new HttpError(422, problem);
  const lock = readMcpLock(w);
  const previous = lock.servers[plan.id];
  if (previous && plan.package && previous.digest && previous.digest !== plan.package.digest) {
    // Digest changed for the same pinned version: refuse (possible supply-chain tampering).
    if (previous.version === plan.package.version) throw new HttpError(409, "digest changed for pinned version; remove the lock entry to accept");
  }
  let config = plan.config;
  let health = null;
  let installed = "recorded";
  if (plan.transport === "stdio") {
    const ensureVm = deps.ensureVm || (() => ensureAutonomousVm(w, {}));
    const up = await ensureVm().catch((e) => { throw e instanceof HttpError ? e : new HttpError(503, "VM unavailable for MCP install: " + String(e && e.message ? e.message : e)); });
    if (!up) throw new HttpError(503, "VM is not running; start it before installing MCP servers");
    const exec = deps.exec || vmExec;
    config = plan.package.registry === "npm"
      ? await installNpmInVm(w, plan, exec)
      : await installPypiInVm(w, plan, exec);
    installed = "installed";
    // Health probe inside the VM with vault-resolved secrets (by env name only).
    const secretEnv = {};
    for (const [name, ref] of Object.entries(plan.secretRefs || {})) {
      try {
        const value = plan.vaultOwner ? vaultGet(String(plan.vaultOwner), String(ref)) : null;
        if (value) secretEnv[name] = value;
      } catch (e) { logCatch("b2:installMcpPlan", e); }
    }
    const launch = deps.probeLaunch || (() => {
      const args = ["exec", "-i", "-u", "winkit", "-w", "/workspace"];
      for (const k of Object.keys(secretEnv)) args.push("-e", k);
      args.push(w.name, config.command, ...config.args);
      return spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"], env: childEnvAllowlist(process.env, secretEnv) });
    });
    const probe = await probeMcpStdio(() => launch(w, config, secretEnv), { timeoutMs: deps.probeTimeoutMs || 20_000 });
    health = {
      status: probe.ok ? "ok" : "failed",
      toolCount: probe.toolCount,
      checkedAt: new Date().toISOString(),
      ...(probe.ok ? {} : { error: probe.error || "health probe failed" }),
    };
    if (probe.ok) health.toolSchemaHash = hashMcpTools(probe.tools);
  }
  lock.servers[plan.id] = {
    name: plan.name,
    transport: plan.transport,
    trust: plan.trust,
    registry: plan.package ? plan.package.registry : undefined,
    identifier: plan.package ? plan.package.identifier : undefined,
    version: plan.package ? plan.package.version : undefined,
    digest: plan.package ? plan.package.digest : undefined,
    installDir: plan.transport === "stdio" ? mcpInstallVmDir(plan.id) : undefined,
    config,
    // Secret values stay in the host vault; the lock only holds ${NAME} references.
    envRefs: plan.materialized && plan.materialized.env ? plan.materialized.env : undefined,
    headers: plan.materialized && plan.materialized.headers ? plan.materialized.headers : undefined,
    secretRefs: plan.secretRefs && typeof plan.secretRefs === "object" ? plan.secretRefs : undefined,
    vaultOwner: typeof plan.vaultOwner === "string" ? plan.vaultOwner : undefined,
    health: health || undefined,
    toolSchemaHash: (health && health.toolSchemaHash) || (previous ? previous.toolSchemaHash : undefined),
    installedAt: new Date().toISOString(),
  };
  writeMcpLock(w, lock);
  return { ok: true, state: installed, id: plan.id, lock: lock.servers[plan.id], health };
}

/** Removes the lock entry and the installed directory. Idempotent for the directory. */
export function uninstallMcp(w, id) {
  if (typeof id !== "string" || !/^[\w:./@-]{1,300}$/.test(id) || id.includes("..")) throw new HttpError(400, "invalid id");
  const lock = readMcpLock(w);
  const existed = !!lock.servers[id];
  delete lock.servers[id];
  writeMcpLock(w, lock);
  const hostDir = mcpInstallHostDir(w, id);
  const root = path.join(w.work, ".winkit", "mcp");
  let removedDir = false;
  if (hostDir.startsWith(root + path.sep) && fs.existsSync(hostDir)) {
    fs.rmSync(hostDir, { recursive: true, force: true });
    removedDir = true;
  }
  if (!existed && !removedDir) throw new HttpError(404, "server is not installed");
  return { ok: true, id, removedDir };
}

/** Records the tools/list schema hash on first connect and reports drift afterwards. */
export function recordMcpTools(w, body) {
  if (!body || typeof body.id !== "string" || !Array.isArray(body.tools)) throw new HttpError(400, "id and tools are required");
  const lock = readMcpLock(w);
  const entry = lock.servers[body.id];
  if (!entry) throw new HttpError(404, "server is not installed");
  const hash = hashMcpTools(body.tools);
  // Capture the stored hash before updating it, otherwise previousHash always equals the new one.
  const previousHash = entry.toolSchemaHash;
  const changed = !!previousHash && previousHash !== hash;
  if (!previousHash) {
    entry.toolSchemaHash = hash;
    writeMcpLock(w, lock);
  }
  return { id: body.id, hash, previousHash, changed };
}

/* ───────────────────────── 08: checkpoint routes ───────────────────────── */

async function workspaceDiff(w, url) {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!from || !to) throw new HttpError(400, "from and to are required");
  return w.checkpoints.diff(from, to, { path: url.searchParams.get("path") || undefined, context: url.searchParams.get("context") ?? 3 });
}

async function workspaceRollback(w, body) {
  if (w.run) throw new HttpError(409, "cannot roll back while an agent run is active");
  if (!body || typeof body.targetSha !== "string") throw new HttpError(400, "targetSha is required");
  const result = await vmLock.run(w.id, async () => {
    if (w.run) throw new HttpError(409, "cannot roll back while an agent run is active");
    return w.checkpoints.rollback(body.targetSha, { backup: body.backup !== false });
  });
  touch(w);
  const ev = { type: "winkit", event: "rollback", ...result };
  emitWorkspace(w, ev);
  return ev;
}
/* ───────────────────────── workspace deliverables (files drawer) ───────────────────────── */

/** Directories never listed as deliverables (build noise, VCS, daemon internals). */
export const FILE_SKIP_DIRS = new Set([
  ".git", "node_modules", ".next", "dist", "build", "out", "coverage", ".cache", ".turbo",
  "__pycache__", ".venv", "venv", ".pytest_cache", ".winkit",
]);
export const FILE_LIST_MAX = 500;
export const FILE_SCAN_MAX = 5000;
export const FILE_MAX_DEPTH = 8;
export const FILE_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024;

/**
 * Secret-bearing names are never listed or served, mirroring the checkpoint STATIC_EXCLUDES
 * policy (.env, .env.*, *.pem): the drawer is for deliverables, not credentials the agent
 * may have written into the workspace.
 */
export function isBlockedFileName(name) {
  const n = String(name || "").toLowerCase();
  return n === ".env" || n.startsWith(".env.") || n.endsWith(".pem") || n.endsWith(".key");
}

const FILE_TYPES = {
  image: new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg"]),
  markdown: new Set(["md", "markdown", "mdx"]),
  text: new Set(["txt", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "xml"]),
  code: new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "sh", "bash", "html", "css", "scss", "rs", "go", "java", "c", "h", "cpp", "rb", "php", "sql"]),
};
export function fileKind(name) {
  const ext = path.extname(String(name || "")).slice(1).toLowerCase();
  for (const [kind, exts] of Object.entries(FILE_TYPES)) if (exts.has(ext)) return kind;
  return "other";
}

const CONTENT_TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", ico: "image/x-icon", avif: "image/avif", svg: "image/svg+xml",
  md: "text/markdown; charset=utf-8", markdown: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", json: "application/json",
  pdf: "application/pdf", zip: "application/zip", gz: "application/gzip", tar: "application/x-tar",
  mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav",
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
};
export function fileContentType(name) {
  const ext = path.extname(String(name || "")).slice(1).toLowerCase();
  return CONTENT_TYPES[ext] || "application/octet-stream";
}

/**
 * Validates a client-supplied relative path against a workspace root and returns the absolute
 * path to serve. At least as strict as sanitizeProxyPath: repeated decoding, then rejection of
 * NUL/backslash/leftover encoded separators, absolute paths, and ./.. segments; the resolved
 * path must sit strictly under the root (separator-boundary check defeats prefix siblings like
 * "workspace-evil"), and the realpath must too (defeats symlink escape). Throws HttpError.
 */
export function resolveWorkspaceFile(root, rawRel) {
  if (typeof rawRel !== "string" || !rawRel || rawRel.length > 1024) throw new HttpError(400, "invalid file path");
  let rel = rawRel;
  for (let i = 0; i < 3; i++) {
    let d;
    try {
      d = decodeURIComponent(rel);
    } catch {
      throw new HttpError(400, "invalid file path");
    }
    if (d === rel) break;
    rel = d;
  }
  if (/[\0\\]/.test(rel) || /%2e|%2f|%5c|%00/i.test(rel)) throw new HttpError(400, "invalid file path");
  if (rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) throw new HttpError(400, "invalid file path");
  const segs = rel.split("/");
  if (segs.some((s) => !s || s === "." || s === "..")) throw new HttpError(400, "invalid file path");
  if (segs.some((s) => FILE_SKIP_DIRS.has(s) || s.startsWith("."))) throw new HttpError(404, "file not found");
  if (isBlockedFileName(segs[segs.length - 1])) throw new HttpError(404, "file not found");
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, ...segs);
  if (!abs.startsWith(rootAbs + path.sep)) throw new HttpError(400, "invalid file path");
  let realRoot, realAbs, st;
  try {
    realRoot = fs.realpathSync(rootAbs);
    realAbs = fs.realpathSync(abs);
    st = fs.statSync(realAbs);
  } catch {
    throw new HttpError(404, "file not found");
  }
  if (!realAbs.startsWith(realRoot + path.sep)) throw new HttpError(404, "file not found");
  if (!st.isFile()) throw new HttpError(404, "file not found");
  return { abs: realAbs, rel: segs.join("/"), name: segs[segs.length - 1], size: st.size, modifiedAt: st.mtimeMs };
}

/** Recursive deliverables listing for a workspace root, newest first, with scan/entry caps. */
export function listWorkspaceFiles(root, { maxEntries = FILE_LIST_MAX, maxScan = FILE_SCAN_MAX, maxDepth = FILE_MAX_DEPTH } = {}) {
  const rootAbs = path.resolve(root);
  const files = [];
  let scanned = 0;
  let truncated = false;
  const walk = (dir, rel, depth) => {
    if (depth > maxDepth || scanned >= maxScan) { truncated = truncated || scanned >= maxScan; return; }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (scanned >= maxScan) { truncated = true; return; }
      scanned++;
      if (e.name.startsWith(".")) continue; // dotfiles/dotdirs (.git, .winkit, .env, …) are not deliverables
      if (e.isSymbolicLink()) continue; // never follow links out of (or within) the workspace
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) {
        if (!FILE_SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), childRel, depth + 1);
      } else if (e.isFile()) {
        if (isBlockedFileName(e.name)) continue;
        let st;
        try {
          st = fs.statSync(path.join(dir, e.name));
        } catch {
          continue;
        }
        files.push({ path: childRel, name: e.name, size: st.size, modifiedAt: new Date(st.mtimeMs).toISOString(), kind: fileKind(e.name) });
      }
    }
  };
  walk(rootAbs, "", 0);
  files.sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : a.modifiedAt > b.modifiedAt ? -1 : a.path.localeCompare(b.path)));
  if (files.length > maxEntries) truncated = true;
  return { files: files.slice(0, maxEntries), truncated };
}

/** Streams one validated workspace file. Preview is inline only for safe kinds; HTML/SVG always download. */
function serveWorkspaceFile(w, url, res) {
  const preview = url.searchParams.get("preview") === "1";
  const f = resolveWorkspaceFile(w.work, url.searchParams.get("path") || "");
  if (f.size > FILE_DOWNLOAD_MAX_BYTES) throw new HttpError(413, "file is too large to download (" + Math.round(f.size / 1048576) + " MB, limit " + FILE_DOWNLOAD_MAX_BYTES / 1048576 + " MB)");
  const ext = path.extname(f.name).slice(1).toLowerCase();
  const inlineSafe = preview && (fileKind(f.name) === "image" ? ext !== "svg" : ["markdown", "text", "code"].includes(fileKind(f.name)) && ext !== "html");
  const ascii = f.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  // Open first, then stream from the fd so the served inode is the one that was validated.
  const fd = fs.openSync(f.abs, "r");
  res.writeHead(200, {
    "content-type": inlineSafe && fileKind(f.name) !== "image" ? "text/plain; charset=utf-8" : fileContentType(f.name),
    "content-length": String(f.size),
    "content-disposition": (inlineSafe ? "inline" : "attachment") + "; filename=\"" + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(f.name),
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
    "cache-control": "no-store",
  });
  const stream = fs.createReadStream(null, { fd, autoClose: true });
  stream.on("error", () => res.destroy());
  stream.pipe(res);
  return res;
}

/* ───────────────────────── 05: detached run journal, ring buffer & replay ───────────────────────── */

export const RING_CAPACITY = 512;
/**
 * Byte ceiling for the in-memory replay ring, per run. Count alone did not
 * bound memory: slimRingPayload only shrinks inline images, so 512 large
 * tool_result/file frames held 128 MiB (256 KiB each) to 512 MiB (1 MiB
 * each) per run — a handful of concurrent runs OOMs the daemon. Evicted
 * history is not lost: RingBuffer.since() returns null past the retained
 * window and replay falls back to the full-fidelity NDJSON journal.
 */
export const RING_MAX_BYTES = 8 * 1024 * 1024;
export const RUN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const RUNS_DIR = path.join(HOME, "runs");
const RUN_ID_RE = /^[A-Za-z0-9-]{1,80}$/;

/** Inline image/base64 payloads larger than this are replaced by a small blob reference in the ring. */
export const RING_IMAGE_MAX_CHARS = 32 * 1024;

const blobRef = (kind, value) => ({
  type: "blob",
  kind,
  bytes: String(value).length,
  sha256: crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 16),
});

/**
 * Keeps the replay ring small: huge inline images become { type: "blob", sha256, bytes }
 * references. The append-only NDJSON journal still holds the full frame.
 */
export function slimRingPayload(value, maxChars = RING_IMAGE_MAX_CHARS) {
  if (Array.isArray(value)) return value.map((v) => slimRingPayload(v, maxChars));
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = slimRingPayload(v, maxChars);
  if (out.type === "image" && out.source && typeof out.source === "object") {
    const s = out.source;
    if (s.type === "base64" && typeof s.data === "string" && s.data.length > maxChars) out.source = { ...blobRef("image", s.data), mediaType: s.media_type || "image/png" };
    else if (s.type === "url" && typeof s.url === "string" && s.url.length > maxChars) out.source = { ...blobRef("image-url", s.url), mediaType: "image/url" };
  }
  if (out.type === "image_url" && out.image_url && typeof out.image_url.url === "string" && out.image_url.url.length > maxChars) {
    const ref = blobRef("image-url", out.image_url.url);
    out.image_url = { ...out.image_url, ...ref, url: "blob:" + ref.sha256 };
  }
  if (out.inlineData && typeof out.inlineData.data === "string" && out.inlineData.data.length > maxChars) {
    const ref = blobRef("inline-image", out.inlineData.data);
    out.inlineData = { ...out.inlineData, ...ref, data: "blob:" + ref.sha256 };
  }
  return out;
}

export class RingBuffer {
  constructor(capacity = RING_CAPACITY, maxBytes = RING_MAX_BYTES) {
    this.capacity = Math.max(1, capacity);
    // An invalid cap must never mean unbounded.
    this.maxBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : RING_MAX_BYTES;
    this.items = [];
    this.sizes = []; // serialized byte length per item, parallel to items
    this.bytes = 0;
  }
  push(item) {
    let size;
    try { size = Buffer.byteLength(JSON.stringify(item) ?? ""); }
    catch { size = this.maxBytes; } // unserializable counts as huge: evicts everything older
    this.items.push(item);
    this.sizes.push(size);
    this.bytes += size;
    // Evict oldest until both caps hold; the newest frame is never evicted
    // (a single oversized frame stays, bounded by the journal line cap).
    let drop = 0;
    while (this.items.length - drop > 1 &&
           (this.items.length - drop > this.capacity || this.bytes > this.maxBytes)) {
      this.bytes -= this.sizes[drop];
      drop++;
    }
    if (drop) { this.items.splice(0, drop); this.sizes.splice(0, drop); }
  }
  /** Items with seq > after, or null when the buffer no longer holds after+1 (caller falls back to disk). */
  since(after) {
    if (!this.items.length) return after >= 0 ? [] : [];
    const first = this.items[0].seq;
    if (after + 1 < first) return null;
    return this.items.filter((x) => x.seq > after);
  }
  get lastSeq() {
    return this.items.length ? this.items[this.items.length - 1].seq : 0;
  }
}

/** Monotonic per-run sequence + 512-frame ring + append-only NDJSON journal. */
export class RunJournal {
  constructor(runId, { dir = RUNS_DIR, capacity = RING_CAPACITY, meta = {} } = {}) {
    if (!RUN_ID_RE.test(runId)) throw new Error("invalid run id");
    this.runId = runId;
    this.dir = dir;
    this.ring = new RingBuffer(capacity);
    this.seq = 0;
    this.lastEventAtMs = null;
    this.listeners = new Set();
    this.meta = { runId, status: "running", startedAt: new Date().toISOString(), endedAt: null, lastSeq: 0, ...meta };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.writeMeta();
  }
  get file() {
    return path.join(this.dir, this.runId + ".ndjson");
  }
  get metaFile() {
    return path.join(this.dir, this.runId + ".meta.json");
  }
  writeMeta() {
    try {
      atomicWrite(this.metaFile, JSON.stringify(this.meta));
    } catch (e) { logCatch("b1:writeMeta", e); }
  }
  append(event) {
    // Terminal is absorbing: frames after run:finished break tail-frame
    // recovery (journalFor/pruneRunJournals trust it as the last frame) and
    // can resurrect a finished run as interrupted after a lost meta write.
    if (this.meta.status !== "running" && this.meta.status !== "paused") return null;
    const frame = { ...event, seq: ++this.seq, t: Date.now() };
    this.lastEventAtMs = frame.t;
    // The ring is for live replay only: keep it bounded by stripping oversized image payloads.
    this.ring.push(slimRingPayload(frame));
    try {
      fs.appendFileSync(this.file, JSON.stringify(frame) + "\n", { mode: 0o600 });
    } catch (e) { logCatch("b1:append", e); }
    this.meta.lastSeq = this.seq;
    for (const fn of this.listeners) {
      try { fn(frame); } catch (e) { logCatch("b1:append", e); }
    }
    return frame;
  }
  finish(status, extra = {}) {
    if (this.meta.status !== "running" && this.meta.status !== "paused") return;
    // Durable terminal anchor (parity with daemon/runs/journal.mjs): journal
    // run:finished before flipping meta, so a meta-persist failure + restart
    // cannot resurrect a completed/stopped run as interrupted/error.
    const frameExtra = {};
    if (Number.isSafeInteger(extra.exitCode)) frameExtra.exitCode = extra.exitCode;
    if (typeof extra.supersededBy === "string" && extra.supersededBy) frameExtra.supersededBy = extra.supersededBy.slice(0, 80);
    this.append({ type: "winkit", event: "run:finished", runId: this.runId, status, ...frameExtra });
    this.meta = { ...this.meta, ...extra, status, endedAt: new Date().toISOString(), lastSeq: this.seq };
    this.writeMeta();
    for (const fn of this.listeners) {
      try { fn(null); } catch (e) { logCatch("b1:finish", e); }
    }
  }
  /** Reads frames with seq > after from the disk journal. */
  readDisk(after) {
    let text = "";
    try { text = fs.readFileSync(this.file, "utf8"); } catch { return []; }
    const out = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const f = safeJson(line);
      if (f && typeof f.seq === "number" && f.seq > after) out.push(f);
    }
    return out;
  }
  /**
   * Zero-gap replay-to-tail: subscribe first, replay (ring or disk), buffer live frames meanwhile,
   * then drain buffered frames with seq > lastSentSeq.
   */
  replay(after, emit, onEnd) {
    after = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
    const buffered = [];
    let replaying = true;
    let lastSent = after;
    // Cursor ahead of head (stale Last-Event-ID / wrong run): without an
    // explicit gap + reset, every future frame seq <= after is swallowed
    // and the trajectory UI freezes forever on keepalives.
    const cursorAhead = after > this.seq;
    let ended = false;
    const listener = (frame) => {
      if (frame === null) {
        if (replaying) ended = true;
        else onEnd && onEnd();
        return;
      }
      if (replaying) buffered.push(frame);
      else if (frame.seq > lastSent) {
        lastSent = frame.seq;
        emit(frame);
      }
    };
    this.listeners.add(listener);
    if (cursorAhead) {
      emit({ type: "winkit", event: "journal-gap", runId: this.runId, seq: after, t: 0, gaps: [{ from: this.seq + 1, to: after }], cursorAhead: true, headSeq: this.seq });
      lastSent = this.seq;
    }
    let history = cursorAhead ? [] : this.ring.since(after);
    if (!cursorAhead && (history === null || (after < this.seq && history.length === 0 && this.ring.lastSeq === 0))) history = this.readDisk(after);
    if (!cursorAhead && history.length === 0 && after < this.seq) history = this.readDisk(after);
    for (const f of history) {
      if (f.seq > lastSent) {
        lastSent = f.seq;
        emit(f);
      }
    }
    replaying = false;
    buffered.sort((a, b) => a.seq - b.seq);
    for (const f of buffered) {
      if (f.seq > lastSent) {
        lastSent = f.seq;
        emit(f);
      }
    }
    const done = this.meta.status !== "running" && this.meta.status !== "paused";
    if (done || ended) {
      this.listeners.delete(listener);
      onEnd && onEnd();
      return () => {};
    }
    return () => this.listeners.delete(listener);
  }
}

const journals = new Map();

/** Test/ops seam: the in-memory journal table. */
export const runJournals = journals;

/** Drops finished journals from memory; replay falls back to the NDJSON/meta on disk. */
export function releaseFinishedJournals() {
  let released = 0;
  for (const [id, j] of journals) {
    if (j.meta.status === "running" || j.meta.status === "paused") continue;
    journals.delete(id);
    released++;
  }
  return released;
}


/** Newest journal frame ({seq,t}) by tail scan; journals are append-only and may be
 * large, so read at most the last MiB unless no timestamped frame is found there. */
export function journalTailInfo(runId, dir = RUNS_DIR) {
  const file = path.join(dir, runId + ".ndjson");
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return { seq: null, t: null }; }
  const scan = (text) => {
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      const f = safeJson(lines[i]);
      if (f && (Number.isFinite(f.t) || Number.isFinite(f.seq))) {
        return { seq: Number.isFinite(f.seq) ? f.seq : null, t: Number.isFinite(f.t) ? f.t : null };
      }
    }
    return { seq: null, t: null };
  };
  const TAIL = 1024 * 1024;
  if (size > TAIL) {
    try {
      const fd = fs.openSync(file, "r");
      let text = "";
      try {
        const buf = Buffer.alloc(TAIL);
        const { bytesRead } = fs.readSync(fd, buf, 0, TAIL, size - TAIL);
        text = buf.subarray(0, bytesRead).toString("utf8");
      } finally { fs.closeSync(fd); }
      const firstNl = text.indexOf("\n");
      const got = scan(firstNl >= 0 ? text.slice(firstNl + 1) : text);
      if (got.t !== null) return got;
    } catch (e) { logCatch("b2:scan", e); }
  }
  try { return scan(fs.readFileSync(file, "utf8")); } catch { return { seq: null, t: null }; }
}

export function loadRunMeta(runId, dir = RUNS_DIR) {
  if (!RUN_ID_RE.test(String(runId))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, runId + ".meta.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Last parseable journal frame via a bounded tail read, or null. */
function tailLastFrame(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return null;
    let window = Math.min(size, 64 * 1024);
    for (;;) {
      const buf = Buffer.alloc(window);
      const start = size - window;
      fs.readSync(fd, buf, 0, window, start);
      const lines = buf.toString("utf8").split("\n");
      for (let k = lines.length - 1; k >= (start === 0 ? 0 : 1); k--) {
        if (!lines[k].trim()) continue;
        const f = safeJson(lines[k]);
        if (f && Number.isSafeInteger(f.seq) && f.seq > 0) return f;
      }
      if (start === 0) return null;
      window = Math.min(size, window * 2);
    }
  } catch (e) { logCatch("b1:tailLastFrame", e); return null; }
  finally { try { fs.closeSync(fd); } catch (e) { logCatch("b1:tailLastFrame", e); } }
}

/** Validated terminal status from a run:finished frame, or null. */
function finishedStatus(frame) {
  if (!frame || frame.type !== "winkit" || frame.event !== "run:finished") return null;
  return ["completed", "done", "failed", "error", "stopped", "cancelled"].includes(frame.status) ? frame.status : null;
}

function journalFor(runId) {
  if (journals.has(runId)) return journals.get(runId);
  if (!RUN_ID_RE.test(String(runId))) return null;
  const storedMeta = loadRunMeta(runId);
  // Missing/corrupt meta with a durable journal on disk still replays
  // (server journal parity): status derives from the lifecycle tail
  // frame below instead of 404ing a finished/paused run.
  const meta = storedMeta || { runId, status: "error", startedAt: null, endedAt: null, note: "journal recovered from disk without metadata" };
  // Completed run from a previous daemon process: replay from disk only.
  // Terminal meta may never have landed (persist failure + restart): a
  // durable run:finished tail frame is authoritative over "running" meta.
  let recoveredMeta = meta;
  let seq = meta.lastSeq || 0;
  if (!storedMeta || meta.status === "running" || meta.status === "paused") {
    const tail = tailLastFrame(path.join(RUNS_DIR, runId + ".ndjson"));
    if (!storedMeta && !tail) return null;
    if (finishedStatus(tail)) {
      recoveredMeta = { ...meta, status: tail.status, endedAt: tail.t ? new Date(tail.t).toISOString() : meta.endedAt || new Date().toISOString(), lastSeq: tail.seq };
      seq = tail.seq;
    } else if (!storedMeta && tail?.type === "winkit" && tail.event === "run:paused") {
      recoveredMeta = { ...meta, status: "paused", pausedAt: tail.t ? new Date(tail.t).toISOString() : null, pauseReason: tail.reason || null, lastSeq: tail.seq };
      seq = tail.seq;
    } else if (meta.status === "running") {
      recoveredMeta = { ...meta, status: "error", endedAt: meta.endedAt || new Date().toISOString() };
    } else if (!storedMeta) {
      recoveredMeta = { ...meta, lastSeq: tail.seq };
      seq = tail.seq;
    }
  }
  const j = Object.create(RunJournal.prototype);
  Object.assign(j, { runId, dir: RUNS_DIR, ring: new RingBuffer(), seq, listeners: new Set(), meta: recoveredMeta });
  return j;
}

/** A "running" journal with no live process is stale after this long even without a recorded PID. */
export const RUN_STALE_MS = 24 * 60 * 60 * 1000;

export function pruneRunJournals({ dir = RUNS_DIR, retentionMs = RUN_RETENTION_MS, staleRunningMs = RUN_STALE_MS, now = Date.now(), alive = pidAlive } = {}) {
  let removed = 0;
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return 0; }
  for (const f of files) {
    if (!f.endsWith(".meta.json")) continue;
    const id = f.slice(0, -".meta.json".length);
    let meta = loadRunMeta(id, dir);
    if (!meta) continue;
    if (meta.status === "running" || meta.status === "paused") {
      const started = Date.parse(meta.startedAt || "") || 0;
      // A recorded PID decides immediately; without one, only age can prove the run is stale.
      const aliveNow = meta.pid ? alive(meta.pid) : null;
      const stale = aliveNow === false || (aliveNow === null && now - started >= staleRunningMs);
      if (!stale) continue;
      // A durable run:finished tail frame proves the run ended even when
      // terminal meta never landed; finalize from it, never as interrupted.
      const tail = tailLastFrame(path.join(dir, id + ".ndjson"));
      if (finishedStatus(tail)) {
        meta = { ...meta, status: tail.status, endedAt: tail.t ? new Date(tail.t).toISOString() : meta.endedAt || new Date(now).toISOString(), lastSeq: tail.seq };
        delete meta.interrupted;
      } else {
        // Finalize instead of keeping a zombie "running" entry forever; retention then applies.
        meta = { ...meta, status: "error", endedAt: new Date(started || now).toISOString(), note: aliveNow === false ? "daemon process exited while run was active" : "stale running journal pruned" };
      }
      try { atomicWrite(path.join(dir, id + ".meta.json"), JSON.stringify(meta)); } catch (e) { logCatch("b1:pruneRunJournals", e); }
      journals.delete(id);
    }
    const ended = Date.parse(meta.endedAt || meta.startedAt || "") || 0;
    if (now - ended < retentionMs) continue;
    for (const x of [id + ".meta.json", id + ".ndjson"]) {
      try { fs.unlinkSync(path.join(dir, x)); } catch (e) { logCatch("b1:pruneRunJournals", e); }
    }
    journals.delete(id);
    removed++;
  }
  // Orphan sweep: the meta loop above can never see a journal whose meta
  // never landed (crash between first append and meta persist), a corrupt
  // meta (loadRunMeta -> null -> skipped forever), checkpoints of pruned
  // runs, or atomic-write temp leftovers from a crash mid-rename. Left
  // alone each class grows disk without bound. Same retention threshold
  // as meta'd runs, judged by mtime (last write): a fresh orphan may be
  // an in-flight run whose meta write lags, so it is kept. A run still
  // live in this process (running/paused in memory) is never swept, and
  // unknown filenames are never touched.
  const liveInMemory = (id) => {
    const j = journals.get(id);
    return !!j && (j.meta?.status === "running" || j.meta?.status === "paused");
  };
  const staleFile = (f) => {
    try {
      const st = fs.lstatSync(path.join(dir, f));
      return st.isFile() && now - st.mtimeMs >= retentionMs;
    } catch { return false; }
  };
  const drop = (f) => { try { fs.unlinkSync(path.join(dir, f)); return true; } catch { return false; } };
  let remaining = [];
  try { remaining = fs.readdirSync(dir); } catch { return removed; }
  const remainingSet = new Set(remaining);
  const metaIds = new Set(remaining.filter((f) => f.endsWith(".meta.json")).map((f) => f.slice(0, -".meta.json".length)));
  for (const f of remaining) {
    if (f.startsWith(".tmp-") || f.endsWith(".tmp")) {
      if (staleFile(f)) drop(f);
      continue;
    }
    if (f.endsWith(".ndjson")) {
      const id = f.slice(0, -".ndjson".length);
      if (!RUN_ID_RE.test(id) || liveInMemory(id)) continue;
      if (!metaIds.has(id)) {
        if (staleFile(f) && drop(f)) { journals.delete(id); removed++; }
      } else if (!loadRunMeta(id, dir) && staleFile(f) && staleFile(id + ".meta.json")) {
        // Corrupt-meta pair: both files past retention, or neither goes.
        drop(id + ".meta.json");
        if (drop(f)) { journals.delete(id); removed++; }
      }
      continue;
    }
    if (f.endsWith(".meta.json")) {
      const id = f.slice(0, -".meta.json".length);
      if (RUN_ID_RE.test(id) && !liveInMemory(id) && !remainingSet.has(id + ".ndjson") &&
          !loadRunMeta(id, dir) && staleFile(f) && drop(f)) {
        journals.delete(id);
        removed++;
      }
      continue;
    }
    const ck = /^([A-Za-z0-9-]{1,80})\.checkpoint-\d+\.json$/.exec(f);
    if (ck && !metaIds.has(ck[1]) && !liveInMemory(ck[1]) && staleFile(f)) drop(f);
  }
  return removed;
}

/**
 * Bounded SSE writer: queues under backpressure, terminal chunk never dropped.
 * Bounded by count AND bytes (a slow consumer must not pin unbounded memory).
 * Evicted frames are counted and signalled with an explicit `event: gap`
 * frame before the next delivered chunk — a seq gap is never silent, so the
 * client knows to re-replay from its last seq instead of trusting a hole.
 */
export function createSseWriter(res, { maxQueue = 1024, maxQueueBytes = 4 * 1024 * 1024 } = {}) {
  const queue = [];
  let blocked = false, ended = false, queuedBytes = 0, dropped = 0, gapPending = 0;
  const flush = () => {
    while (!res.writableEnded && (queue.length || gapPending)) {
      if (gapPending) {
        const n = gapPending; gapPending = 0;
        if (!res.write("event: gap\ndata: " + JSON.stringify({ dropped: n, reason: "backpressure" }) + "\n\n")) {
          blocked = true; res.once("drain", () => { blocked = false; flush(); }); return;
        }
        continue;
      }
      const chunk = queue.shift();
      queuedBytes -= Buffer.byteLength(chunk);
      if (!res.write(chunk)) { blocked = true; res.once("drain", () => { blocked = false; flush(); }); return; }
    }
    if (ended && !queue.length && !res.writableEnded) res.end();
  };
  return {
    write(chunk, terminal = false, { droppable = false } = {}) {
      if (res.writableEnded) return;
      // Keepalives etc.: never evict real frames, never grow a blocked queue.
      if (droppable && (blocked || queue.length)) return;
      if (!terminal) {
        const bytes = Buffer.byteLength(chunk);
        while (queue.length && (queue.length >= maxQueue || queuedBytes + bytes > maxQueueBytes)) {
          queuedBytes -= Buffer.byteLength(queue.shift());
          dropped++; gapPending++;
        }
        if (bytes > maxQueueBytes && queue.length === 0 && blocked) { dropped++; gapPending++; return; }
      }
      queue.push(chunk);
      queuedBytes += Buffer.byteLength(chunk);
      if (!blocked) flush();
    },
    end(chunk) { if (chunk) this.write(chunk, true); ended = true; if (!blocked) flush(); },
    get queued() { return queue.length; },
    get queuedBytes() { return queuedBytes; },
    get dropped() { return dropped; },
  };
}
function sseWrite(writer, frame) {
  writer.write("id: " + frame.seq + "\ndata: " + JSON.stringify(frame) + "\n\n");
}

function streamRun(req, res, runId, url) {
  const journal = journalFor(runId);
  if (!journal) return json(res, 404, { error: "run not found" });
  const lastEventId = req.headers["last-event-id"];
  const afterRaw = url.searchParams.get("after") ?? (typeof lastEventId === "string" ? lastEventId : "0");
  const after = Math.max(0, Number.parseInt(String(afterRaw), 10) || 0);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  const writer = createSseWriter(res);
  writer.write(": connected\n\n");
  const unsubscribe = journal.replay(after, (f) => sseWrite(writer, f), () => {
    writer.end("event: end\ndata: " + JSON.stringify({ status: journal.meta.status, lastSeq: journal.seq }) + "\n\n");
  });
  const ka = setInterval(() => { if (!res.writableEnded) writer.write(": keepalive\n\n", false, { droppable: true }); }, 15000);
  const sseRec = { res, dispose: () => { clearInterval(ka); unsubscribe(); liveSseResponses.delete(sseRec); } };
  liveSseResponses.add(sseRec);
  req.on("close", () => sseRec.dispose());
}


/* ───────────────────────── 03: host SecretVault + multi-protocol provider gateway ───────────────────────── */

export function vaultMasterKey(home = HOME, create = true) {
  if (process.env.WINKIT_VAULT_KEY) {
    const s = process.env.WINKIT_VAULT_KEY.trim();
    if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
    const b = Buffer.from(s, "base64");
    if (b.length === 32) return b;
    throw new Error("WINKIT_VAULT_KEY must be 32 bytes (base64 or hex)");
  }
  const file = path.join(home, "vault.key");
  try {
    const k = fs.readFileSync(file);
    if (k.length === 32) return k;
    throw new Error("vault.key is corrupt");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (!create) return Buffer.alloc(0);
  const k = crypto.randomBytes(32);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, k, { mode: 0o600, flag: "wx" });
    return k;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const winner = fs.readFileSync(file);
    if (winner.length !== 32) throw new Error("vault.key is corrupt");
    return winner;
  }
}

export function readVault(home = HOME) {
  const { entries, legacy } = readVaultRecords(home);
  if (legacy) return { v: 1, secrets: legacy };
  const ring = vaultKeyring(home, false);
  const secrets = {};
  for (const [id, record] of Object.entries(entries)) {
    secrets[id] = { value: vaultDecryptEntry(id, record, ring), updatedAt: record.updatedAt };
  }
  return { v: 2, secrets };
}

export function vaultGet(owner, name, home = HOME) {
  const id = owner + ":" + name;
  const { entries, legacy } = readVaultRecords(home);
  if (legacy) return legacy[id]?.value ?? null;
  const record = entries[id];
  if (!record) return null;
  return vaultDecryptEntry(id, record, vaultKeyring(home, false));
}

/** Encrypts the vault with the same v2 envelope as src/lib/server/vault.ts. */
export function writeVault(data, home = HOME) {
  const ring = vaultKeyring(home, true);
  const entries = {};
  for (const [id, entry] of Object.entries(data.secrets || {})) {
    entries[id] = vaultEncryptEntry(id, entry.value, entry.updatedAt || new Date().toISOString(), ring[0]);
  }
  writeVaultRecords(entries, null, home);
}

/** Stores one secret (used by the agent-managed winkit-models MCP tool). */

function readProfilesFile(home = HOME) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, "providers.json"), "utf8"));
    return { profiles: j.profiles || {}, active: j.active || {} };
  } catch {
    return { profiles: {}, active: {} };
  }
}

function writeProfilesFile(data, home = HOME) {
  const file = path.join(home, "providers.json");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, profiles: data.profiles || {}, active: data.active || {} }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Public profile metadata (never secrets) for all owners, used by /providers. */
export function listDaemonProfiles() {
  const data = readProfilesFile();
  const vault = readVault();
  return Object.values(data.profiles).map((p) => {
    const secret = vault.secrets[p.owner + ":profile:" + p.id]?.value;
    return { id: p.id, label: p.label, providerId: p.providerId, protocol: p.protocol, authScheme: p.authScheme, baseUrl: p.baseUrl, model: p.model, models: Array.isArray(p.models) ? p.models : [], tierModels: p.tierModels || {}, enabled: p.enabled !== false, modelStates: p.modelStates || {}, credentialMeta: { hasSecret: !!secret, fingerprint: secret ? vaultFingerprint(HOME, secret) : null } };
  });
}

/** Resolves a stored profile into an upstream descriptor for the gateway. */
export function resolveProfileUpstream(profileId, { owner } = {}) {
  const data = readProfilesFile();
  let p = profileId ? data.profiles[profileId] : null;
  if (!p && !profileId) {
    const owners = owner ? [owner, "local"] : ["local", ...Object.keys(data.active)];
    for (const o of owners) {
      const id = data.active[o];
      const cand = id ? data.profiles[id] : Object.values(data.profiles).find((x) => x && x.owner === o);
      if (cand) { p = cand; break; }
    }
  }
  if (!p) return null;
  let apiKey = "";
  try { apiKey = vaultGet(p.owner, "profile:" + p.id) || ""; } catch { apiKey = ""; }
  return { profileId: p.id, label: p.label || null, providerId: p.providerId || null, protocol: p.protocol || "openai-chat", authScheme: p.authScheme || "bearer", baseUrl: String(p.baseUrl || "").replace(/\/+$/, ""), apiKey, model: p.model || "", tierModels: p.tierModels || {} };
}

/* ───────────── model selector + multi-strategy router (mirrors src/lib/providers/router.ts) ───────────── */

export const ROUTING_STRATEGIES = ["priority", "fallback", "round-robin", "random", "auto"];

export function routeKey(ref) {
  return String((ref && ref.profileId) || "") + "::" + ((ref && ref.model) || "*");
}

const VISION_HINTS = [/gemini/i, /gemma-3/i, /gpt-4o/i, /gpt-4\.1/i, /gpt-4-turbo/i, /gpt-5/i, /gpt-6/i, /(^|\/)o[34]/i, /claude/i, /vision/i, /llava/i, /pixtral/i, /qwen.*vl/i, /grok-(2|4)/i, /grok.*vision/i, /mistral-small-(3|latest)/i, /mistral-(medium|large)-(3|latest)/i, /molmo/i, /internvl/i, /nano-banana/i];
/** Families that never accept image input, even when a vision hint would otherwise match. */
const TEXT_ONLY_HINTS = [/mercury/i, /deepseek(?!.*vl)/i, /qwen(?!.*vl)/i, /codestral/i, /devstral/i, /gpt-oss/i, /whisper/i, /orpheus/i, /prompt-guard/i, /embed/i, /transcribe/i, /(^|\/)llama-3\.[0-3]/i, /llama-3\.3/i, /command-(r|a)(?!.*vision)/i, /grok-code/i, /grok-3(?!.*vision)/i];
export function isVisionModel(model) {
  const m = String(model || "");
  if (!m) return false;
  if (TEXT_ONLY_HINTS.some((re) => re.test(m)) && !/vision|\bvl\b|-vl/i.test(m)) return false;
  return VISION_HINTS.some((re) => re.test(m));
}

/* ───────────── upstream model id normalization (Inception / OpenRouter prefixes) ───────────── */


function upstreamKind(cand) {
  const u = String((cand && cand.baseUrl) || "") + " " + String((cand && cand.providerId) || "");
  if (/openrouter/i.test(u)) return "openrouter";
  if (/inceptionlabs/i.test(u) || /^(inception|mercury)$/i.test(String((cand && cand.providerId) || ""))) return "inception";
  return "other";
}

/** Bare model name without an OpenRouter-style vendor prefix or :variant suffix. */
export function bareModelId(model) {
  let m = String(model || "").trim();
  m = m.replace(/:(free|batch|nitro|floor|exacto)$/i, "");
  const i = m.lastIndexOf("/");
  return i >= 0 ? m.slice(i + 1) : m;
}

/**
 * Normalizes a model id for the candidate's upstream:
 * - Inception direct API wants bare ids (mercury-3), never inception/mercury-3.
 * - OpenRouter wants vendor-prefixed ids (inception/mercury-3) for Mercury models.
 * - mercury-decide is not a chat model; fall back to the candidate/default chat model.
 */
export function normalizeUpstreamModelId(model, cand) {
  let m = String(model || "").trim();
  const kind = upstreamKind(cand);
  if (kind === "inception") {
    m = m.replace(/^inception\//i, "");
    if (/^mercury-decide$/i.test(m)) m = "mercury-3";
  } else if (kind === "openrouter") {
    if (/^mercury/i.test(m)) m = "inception/" + m;
  }
  return m;
}

function sameModelId(a, b) {
  const x = String(a || "").trim().toLowerCase();
  const y = String(b || "").trim().toLowerCase();
  if (!x || !y) return false;
  return x === y || bareModelId(x) === bareModelId(y);
}

/**
 * Model id to send to one routed candidate. Claude aliases map to the candidate's model.
 * A concrete third-party id (e.g. mercury-3 set via ANTHROPIC_MODEL) is only forwarded when it
 * belongs to this candidate; otherwise the candidate's own configured model is used, so a
 * vision/failover hop to another provider never receives a foreign model slug.
 */
export function resolveUpstreamModel(requested, cand, tier) {
  const req = String(requested || "").trim();
  let out;
  if (!req || isClaudeModelAlias(req)) out = resolveModelAlias(req, cand, tier);
  else if (sameModelId(req, cand.model)) out = cand.model || req;
  else if (Array.isArray(cand.models) && cand.models.some((m) => sameModelId(req, m))) out = req;
  else if (cand.model) out = cand.model;
  else out = req;
  return normalizeUpstreamModelId(out, cand);
}

/** True when a concrete requested model id names this candidate's model. */
export function candidateMatchesRequested(requested, cand) {
  const req = String(requested || "").trim();
  if (!req || isClaudeModelAlias(req)) return false;
  return sameModelId(req, cand.model) || (Array.isArray(cand.models) && cand.models.some((m) => sameModelId(req, m)));
}

function sameModelForAlias(sub, cand) {
  return !!(sub && cand && sub.profileId && cand.profileId === sub.profileId && sameModelId(sub.model, cand.model));
}

/* ───────────── text-only image sanitization ───────────── */

function imageDims(img) {
  try {
    if (!img || !img.data) return null;
    const buf = Buffer.from(String(img.data).slice(0, 200000), "base64");
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.length > 10 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + len;
      }
    }
    if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (chunk === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === "VP8L") { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
    }
  } catch (e) { logCatch("b2:imageDims", e); }
  return null;
}

export function imagePlaceholderText(img, model) {
  const d = imageDims(img);
  const bytes = img && img.data ? Math.round(String(img.data).length * 0.75) : 0;
  const meta = [img && img.mediaType ? img.mediaType : "image", d ? d.w + "x" + d.h + " px" : "", bytes ? "~" + Math.round(bytes / 1024) + " KB" : ""].filter(Boolean).join(", ");
  return "[Screenshot/image omitted (" + meta + "): the active model " + (model || "") + " is text-only and cannot see images. Do not rely on screenshots; inspect the page with DOM/accessibility snapshots (browser_snapshot, browser_read), computer_observe with som=true for the accessibility manifest, or shell/file tools.]";
}

/** Replaces every image block (top-level and inside tool_result) with a text placeholder. */
export function stripImagesForTextModel(req, model) {
  let replaced = 0;
  const stripBlock = (c) => {
    if (!c || typeof c !== "object") return c;
    if (c.type === "image") { replaced++; return { type: "text", text: imagePlaceholderText(c.image || c.source, model) }; }
    if (c.type === "image_url") { replaced++; return { type: "text", text: imagePlaceholderText(null, model) }; }
    let out = c;
    if (Array.isArray(c.images) && c.images.length) {
      const notes = c.images.map((img) => imagePlaceholderText(img, model));
      replaced += c.images.length;
      out = { ...out, images: [], text: [c.text, ...notes].filter(Boolean).join("\n") };
    }
    // Nested content (tool_result payloads, grouped blocks): recurse so no raw
    // image survives at any depth; semantic/scene text is preserved verbatim.
    if (Array.isArray(out.content)) out = { ...out, content: out.content.map(stripBlock) };
    return out;
  };
  const messages = (req.messages || []).map((m) => ({ ...m, content: (m.content || []).map(stripBlock) }));
  return { req: replaced ? { ...req, messages } : req, replaced };
}

export const TEXT_ONLY_VISION_GUIDANCE = "Vision limitation: the active model is text-only and cannot see screenshots or images. Any screenshot returned by a tool is replaced with a short text note. Prefer DOM/accessibility snapshots (browser_snapshot, browser_read), computer_observe with som=true (accessibility manifest, include_image=false), and shell or file inspection instead of taking screenshots.";

const CLAUDE_ALIAS = /^(claude-|(opus|sonnet|haiku)(\[1m\])?$)/i;
export function isClaudeModelAlias(model) {
  return CLAUDE_ALIAS.test(String(model || "").trim());
}
export function tierForClaudeAlias(model) {
  const m = String(model || "").toLowerCase();
  if (m.includes("haiku")) return "fast";
  if (m.includes("opus")) return "frontier";
  if (m.includes("sonnet")) return "balanced";
  return null;
}
export function resolveModelAlias(requested, profile, tier) {
  if (!isClaudeModelAlias(requested)) return requested || profile.model;
  const aliasTier = tierForClaudeAlias(requested) || tier || null;
  return (aliasTier && profile.tierModels && profile.tierModels[aliasTier]) || profile.model;
}

function dedupeRefs(refs) {
  const seen = new Set();
  const out = [];
  for (const r of refs || []) {
    if (!r || !r.profileId) continue;
    const k = routeKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}
// Routing numerics arrive in the browser-supplied routing config, where
// JSON 1e999 parses to Infinity and corrupt settings carry strings/NaN.
// Non-finite values must restart rotation / close the circuit, never wedge
// round-robin on NaN or demote a route forever. Mirrors router.ts.
const finiteOr = (v, fallback) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
function rotateList(list, by) {
  if (!list.length) return list;
  const safe = Math.floor(finiteOr(by, 0));
  const n = ((safe % list.length) + list.length) % list.length;
  return [...list.slice(n), ...list.slice(0, n)];
}
function shuffleList(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(finiteOr(random(), 0) * (i + 1))));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Orders active profile+model pairs for one request: strategy -> vision preference -> cooldown
 * demotion. Mirrors orderModelRefs in src/lib/providers/router.ts.
 */
export function orderModelRefs(input) {
  const active = dedupeRefs(input.active);
  const health = input.health && typeof input.health === "object" ? input.health : {};
  const now = finiteOr(input.now, Date.now());
  const inActive = (r) => active.some((a) => routeKey(a) === routeKey(r));
  const priority = dedupeRefs(input.priority || []).filter(inActive);
  const fallback = dedupeRefs(input.fallback || []).filter((r) => inActive(r) && !priority.some((p) => routeKey(p) === routeKey(r)));
  const claimed = new Set([...priority, ...fallback].map(routeKey));
  const rest = active.filter((r) => !claimed.has(routeKey(r)));
  const strategy = ROUTING_STRATEGIES.includes(input.strategy) ? input.strategy : "priority";
  let base;
  let cursor = Math.floor(finiteOr(input.cursor, 0));
  if (strategy === "fallback") {
    const primary = priority[0] || active[0];
    base = dedupeRefs([primary, ...fallback, ...priority.slice(primary ? 1 : 0), ...rest]);
  } else if (strategy === "round-robin") {
    const ring = [...priority, ...fallback, ...rest];
    base = rotateList(ring, cursor);
    cursor = ring.length ? (cursor + 1) % ring.length : 0;
  } else if (strategy === "random") {
    base = shuffleList([...priority, ...fallback, ...rest], input.random || Math.random);
  } else if (strategy === "auto") {
    const override = input.agentOverride && inActive(input.agentOverride) ? [input.agentOverride] : [];
    base = dedupeRefs([...override, ...priority, ...rest, ...fallback]);
  } else {
    base = [...priority, ...fallback, ...rest];
  }
  if (input.hasImages) {
    const vision = input.vision || (() => false);
    base = [...base.filter(vision), ...base.filter((r) => !vision(r))];
  }
  const cooldownUntil = (r) => finiteOr(health[routeKey(r)] && health[routeKey(r)].cooldownUntil, 0);
  const cooling = (r) => cooldownUntil(r) > now;
  const ready = base.filter((r) => !cooling(r));
  const coolingRefs = base.filter(cooling).sort((a, b) => cooldownUntil(a) - cooldownUntil(b));
  return { order: [...ready, ...coolingRefs], cursor };
}

/** Records one upstream attempt and computes its cooldown. Mirrors recordRouteOutcome in router.ts. */
export function recordRouteOutcome(health, key, outcome) {
  const now = finiteOr(outcome.now, Date.now());
  const rawPrev = Object.prototype.hasOwnProperty.call(health, key) ? health[key] : undefined;
  const prev = rawPrev && typeof rawPrev === "object" ? rawPrev : { status: "unknown" };
  const latencyMs = outcome.latencyMs !== undefined && finiteOr(outcome.latencyMs, -1) >= 0
    ? outcome.latencyMs
    : finiteOr(prev.latencyMs, -1) >= 0 ? prev.latencyMs : undefined;
  // Direct assignment health["__proto__"] would write onto the prototype
  // and lose the record; define it as an own property instead.
  const store = (record) => {
    if (key === "__proto__") Object.defineProperty(health, key, { value: record, writable: true, enumerable: true, configurable: true });
    else health[key] = record;
    return health;
  };
  if (outcome.ok) {
    return store({ status: "ok", latencyMs, checkedAt: now, cooldownUntil: 0, failures: 0 });
  }
  const failures = Math.max(0, Math.floor(finiteOr(prev.failures, 0))) + 1;
  const status = Math.floor(finiteOr(outcome.status, 0));
  let base = 0;
  if (status === 429) base = finiteOr(outcome.retryAfterMs, 0) > 0 ? finiteOr(outcome.retryAfterMs, 0) : 15_000;
  else if (status >= 500) base = 5_000;
  else if (status === 401 || status === 403) base = 60_000;
  else if (!status) base = 5_000;
  else base = 2_000;
  const cooldown = Math.min(base * Math.min(failures, 4), 5 * 60_000);
  return store({ ...prev, status: "error", lastStatus: status || undefined, failures, cooldownUntil: now + cooldown, checkedAt: now, latencyMs });
}

/**
 * Resolves a browser routing config into ordered upstream descriptors by reading the host
 * profiles file. Keys stay in the vault; only descriptors are returned.
 */
export function resolveRoutingPlan(routing, opts = {}) {
  const data = readProfilesFile();
  const active = [];
  for (const p of Object.values(data.profiles)) {
    if (p.enabled === false) continue;
    const models = (Array.isArray(p.models) && p.models.length ? p.models : p.model ? [p.model] : []).filter((m) => !(p.modelStates && p.modelStates[m] === false));
    for (const m of models) active.push({ profileId: p.id, model: m });
  }
  if (!active.length) return null;
  const strategy = ROUTING_STRATEGIES.includes(routing && routing.strategy) ? routing.strategy : "priority";
  // Smart-router tier assignment for this run's role heads the order; the rest of the
  // configured priority/fallback chain follows as the bounded failover sequence.
  const role = ["architect", "worker", "compactor"].includes(opts.role || (routing && routing.role)) ? (opts.role || routing.role) : null;
  const tiers = routing && routing.tiers && typeof routing.tiers === "object" ? routing.tiers : {};
  const tierHead = role && tiers[role] && typeof tiers[role] === "object" && tiers[role].profileId ? [tiers[role]] : [];
  const basePriority = Array.isArray(routing && routing.priority) ? routing.priority : [];
  const { order, cursor } = orderModelRefs({
    active,
    // A tier assignment for this role is an explicit per-role choice: it heads the
    // chain even under round-robin/random, which would otherwise rotate it away.
    strategy: tierHead.length ? "priority" : strategy,
    priority: [...tierHead, ...basePriority],
    fallback: Array.isArray(routing && routing.fallback) ? routing.fallback : [],
    agentOverride: routing && routing.agentOverride && typeof routing.agentOverride === "object" ? routing.agentOverride : null,
    cursor: Number(routing && routing.roundRobinCursor) || 0,
    health: (routing && routing.health) || {},
    now: Date.now(),
    hasImages: !!opts.hasImages,
    vision: (r) => isVisionModel(r.model),
  });
  const candidates = [];
  for (const ref of order) {
    const up = resolveProfileUpstream(ref.profileId);
    if (up) candidates.push({ ...up, model: ref.model || up.model });
  }
  return {
    strategy: tierHead.length ? "priority" : strategy,
    candidates,
    cursor,
    priority: Array.isArray(routing && routing.priority) ? routing.priority : [],
    fallback: Array.isArray(routing && routing.fallback) ? routing.fallback : [],
    agentOverride: (routing && routing.agentOverride) || null,
    health: (routing && routing.health) || {},
    tier: opts.tier || null,
    role,
    tiers,
    maxAttempts: Math.max(1, Math.min(8, Number(routing && routing.maxAttempts) || 5)),
  };
}

/* ───────────── agent-managed model control (winkit-models MCP) ───────────── */

function modelsRuntimeFile(w, name) {
  const dir = path.join(w.work, ".winkit");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

/** Public, secret-free model/provider snapshot read by the in-VM winkit-models MCP. */
export function writeModelsSnapshot(w, routing, health) {
  const data = readProfilesFile();
  const h = health || (routing && routing.health) || {};
  const providers = Object.values(data.profiles).map((p) => ({
    profileId: p.id,
    label: p.label || p.providerId || p.id,
    providerId: p.providerId || "custom",
    protocol: p.protocol || "openai-chat",
    enabled: p.enabled !== false,
    defaultModel: p.model || "",
    models: (Array.isArray(p.models) && p.models.length ? p.models : p.model ? [p.model] : []).map((m) => ({ id: m, active: !(p.modelStates && p.modelStates[m] === false), ...((h[routeKey({ profileId: p.id, model: m })] || {})) })),
  }));
  const snapshot = {
    version: 1,
    updatedAt: new Date().toISOString(),
    strategy: routing ? routing.strategy : null,
    agentManaged: !!routing && routing.strategy === "auto",
    agentOverride: (routing && routing.agentOverride) || null,
    activeRoute: w.activeRoute || null,
    providers,
  };
  atomicWrite(modelsRuntimeFile(w, "models.json"), JSON.stringify(snapshot, null, 2));
  return snapshot;
}

/** Validates a provider base URL coming from the VM: http(s) only, no credentials, no metadata/link-local hosts. */
export function safeProviderBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  if (u.search || u.hash) return null;
  if (!classifyWebHost(u.hostname).ok) return null;
  return u.toString().replace(/\/+$/, "");
}

/**
 * Applies a queued command from the winkit-models MCP: switch the active model or add/update a
 * provider key in the host vault. The command file is consumed (deleted) exactly once.
 */
export function applyModelCommand(w) {
  const file = modelsRuntimeFile(w, "model-command.json");
  const cmd = readJsonFile(file);
  if (!cmd || typeof cmd !== "object") return null;
  try { fs.unlinkSync(file); } catch (e) { logCatch("b2:applyModelCommand", e); }
  const routing = w.secrets && w.secrets.translator && w.secrets.translator.routing;
  if (!routing) return { ok: false, error: "routing is not configured for this run" };
  // Only Auto / Agent-managed routing lets the agent change models or credentials.
  if (routing.strategy !== "auto") return { ok: false, error: "routing is not agent-managed" };
  try {
    if (cmd.action === "switch" && typeof cmd.profileId === "string") {
      const data = readProfilesFile();
      const p = data.profiles[cmd.profileId];
      if (!p) return { ok: false, error: "unknown profile " + cmd.profileId };
      const model = typeof cmd.model === "string" && cmd.model ? cmd.model : p.model;
      routing.agentOverride = { profileId: p.id, model };
      return { ok: true, action: "switch", profileId: p.id, model };
    }
    if (cmd.action === "set_key" && typeof cmd.apiKey === "string" && cmd.apiKey.trim().length >= 8 && cmd.apiKey.length <= 4000) {
      const data = readProfilesFile();
      let p = cmd.profileId ? data.profiles[cmd.profileId] : null;
      const now = new Date().toISOString();
      if (!p) {
        const baseUrl = safeProviderBaseUrl(cmd.baseUrl || "");
        if (!baseUrl) return { ok: false, error: "set_key needs an existing profileId or a valid http(s) baseUrl" };
        const owner = "local";
        const id = "prof_" + crypto.randomBytes(8).toString("hex");
        p = {
          id, owner, label: String(cmd.label || cmd.providerId || "Provider").slice(0, 80),
          providerId: String(cmd.providerId || "custom").slice(0, 40),
          protocol: ["anthropic", "openai-chat", "openai-responses", "gemini-native"].includes(cmd.protocol) ? cmd.protocol : "openai-chat",
          authScheme: ["bearer", "header", "query", "none"].includes(cmd.authScheme) ? cmd.authScheme : "bearer",
          baseUrl, model: String(cmd.model || "").slice(0, 200), models: cmd.model ? [String(cmd.model)] : [],
          tierModels: {}, enabled: true, modelStates: {}, createdAt: now, updatedAt: now,
        };
        data.profiles[id] = p;
        if (!data.active[owner]) data.active[owner] = id;
      } else {
        if (cmd.baseUrl) {
          const baseUrl = safeProviderBaseUrl(cmd.baseUrl);
          if (!baseUrl) return { ok: false, error: "invalid baseUrl" };
          // The agent may rotate a key but never repoint an existing profile
          // at a new origin: a later user key re-entry would then send the
          // real secret to the agent-chosen host. New origin = new profile.
          let existingOrigin = "";
          try { existingOrigin = new URL(p.baseUrl).origin; } catch { existingOrigin = ""; }
          if (existingOrigin && existingOrigin !== new URL(baseUrl).origin) {
            return { ok: false, error: "set_key cannot repoint an existing profile to a new origin; create a new profile for a new host" };
          }
          p.baseUrl = baseUrl;
        }
        if (cmd.model) { p.model = String(cmd.model).slice(0, 200); p.models = [...new Set([...(p.models || []), p.model])].slice(0, 500); }
        p.updatedAt = now;
      }
      vaultSet(p.owner, "profile:" + p.id, cmd.apiKey.trim());
      writeProfilesFile(data);
      return { ok: true, action: "set_key", profileId: p.id, label: p.label };
    }
    return { ok: false, error: "unknown command" };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

const trimSlash = (u) => String(u || "").replace(/\/+$/, "");
const gwDataUrl = (img) => "data:" + img.mediaType + ";base64," + img.data;

function gwAuthHeaders(profile, style) {
  const h = { "content-type": "application/json" };
  if (!profile.apiKey || profile.authScheme === "none" || profile.authScheme === "query") return h;
  if (profile.authScheme === "header") { h[style === "google" ? "x-goog-api-key" : "x-api-key"] = profile.apiKey; return h; }
  if (style === "anthropic") h["x-api-key"] = profile.apiKey;
  else h.authorization = "Bearer " + profile.apiKey;
  return h;
}
function gwQueryKey(url, profile) {
  if (profile.authScheme !== "query" || !profile.apiKey) return url;
  return url + (url.includes("?") ? "&" : "?") + "key=" + encodeURIComponent(profile.apiKey);
}

function gwImage(source) {
  if (!source) return null;
  if (source.type === "base64" && typeof source.data === "string") return { mediaType: source.media_type || "image/png", data: source.data };
  if (source.type === "url" && typeof source.url === "string") {
    const m = source.url.match(/^data:([^;]+);base64,(.*)$/);
    if (m) return { mediaType: m[1], data: m[2] };
  }
  return null;
}

export function fromAnthropicRequest(b, maxTokensDefault = MAX_TOKENS) {
  const system = typeof b.system === "string" ? b.system : Array.isArray(b.system) ? b.system.map((x) => x.text || "").filter(Boolean).join("\n\n") : "";
  const messages = [];
  for (const m of b.messages || []) {
    const role = m.role === "assistant" ? "assistant" : "user";
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content || [];
    const content = [];
    for (const x of blocks) {
      if (x.type === "text" && typeof x.text === "string") content.push({ type: "text", text: x.text });
      else if (x.type === "image") { const img = gwImage(x.source); if (img) content.push({ type: "image", image: img }); }
      else if (x.type === "tool_use") content.push({ type: "tool_use", id: x.id, name: x.name, input: x.input ?? {} });
      else if (x.type === "tool_result") {
        let text = "";
        const images = [];
        if (typeof x.content === "string") text = x.content;
        else if (Array.isArray(x.content)) for (const c of x.content) {
          if (c.type === "text") text += (text ? "\n" : "") + (c.text || "");
          else if (c.type === "image") { const img = gwImage(c.source); if (img) images.push(img); }
        }
        content.push({ type: "tool_result", toolUseId: x.tool_use_id, text, images, isError: !!x.is_error });
      }
    }
    messages.push({ role, content });
  }
  const tools = (b.tools || []).filter((t) => t.input_schema).map((t) => ({ name: t.name, description: t.description || undefined, inputSchema: t.input_schema }));
  const tc = b.tool_choice;
  const toolChoice = tc ? (tc.type === "any" ? "any" : tc.type === "none" ? "none" : tc.type === "tool" ? { name: tc.name } : "auto") : undefined;
  return {
    model: b.model || "", system, messages, tools, toolChoice, stream: !!b.stream,
    maxTokens: Number(b.max_tokens) || maxTokensDefault,
    temperature: typeof b.temperature === "number" ? b.temperature : undefined,
    topP: typeof b.top_p === "number" ? b.top_p : undefined,
    stopSequences: Array.isArray(b.stop_sequences) ? b.stop_sequences : undefined,
    thinking: b.thinking && b.thinking.type === "enabled" ? { enabled: true, budgetTokens: Number(b.thinking.budget_tokens) || 4096 } : undefined,
  };
}

/* ───────────── request hardening (ported from claude-cc-bridge) ───────────── */

/** Recursively strips $schema and additionalProperties from a tool schema, keeping every other keyword. */
export function cleanJsonSchema(schema) {
  if (Array.isArray(schema)) return schema.map(cleanJsonSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    // Gemini's OpenAPI-subset schema rejects additionalProperties (live 400 on every tool-bearing
    // request); dropping it is harmless on the OpenAI wires, which run non-strict.
    if (k === "$schema" || k === "additionalProperties") continue;
    out[k] = (k === "properties" || k === "definitions" || k === "$defs") && v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, cleanJsonSchema(pv)]))
      : cleanJsonSchema(v);
  }
  return out;
}

/* ───────────── gemini schema sanitizing ───────────── */

// Gemini v1beta accepts only the OpenAPI 3.0 Schema subset documented on
// FunctionDeclaration.parameters; anything else (additionalProperties, $defs,
// pattern, exclusiveMinimum, ...) fails the whole request with INVALID_ARGUMENT.
const GEMINI_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
const GEMINI_FORMATS = {
  string: new Set(["enum", "date-time"]),
  number: new Set(["float", "double"]),
  integer: new Set(["int32", "int64"]),
};

/** Resolves a local JSON pointer ("#/$defs/x", "#/definitions/x", ...) against the root schema. */
function resolveLocalRef(root, ref) {
  if (!ref.startsWith("#")) return undefined;
  let cur = root;
  for (const raw of ref.slice(1).split("/").filter((p) => p.length > 0)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(key)];
    else if (cur && typeof cur === "object") cur = cur[key];
    else return undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

const nullOnlyType = (t) => t === "null" || (Array.isArray(t) && t.length > 0 && t.every((x) => x === "null"));

/**
 * Recursively projects a JSON Schema onto the Gemini v1beta Schema subset: drops unsupported
 * keywords, turns union types into `nullable`, inlines local $refs (cycle-safe), maps
 * const/oneOf, and keeps properties/required consistent so Gemini never sees an empty
 * OBJECT or a required name that does not exist.
 */
export function cleanGeminiSchema(schema, root = schema, seen = new Set(), depth = 0) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return {};
  if (depth > 24) return { type: "object" };
  const src = schema;
  if (typeof src.$ref === "string") {
    const ref = src.$ref;
    const target = resolveLocalRef(root, ref);
    if (target === undefined || seen.has(ref)) return { type: "object" };
    const next = new Set(seen);
    next.add(ref);
    const out = cleanGeminiSchema(target, root, next, depth + 1);
    if (typeof src.description === "string" && !out.description) out.description = src.description;
    return out;
  }

  const out = {};

  // oneOf/anyOf: Gemini only has anyOf. A nullable union collapses to its non-null branch.
  const union = Array.isArray(src.anyOf) ? src.anyOf : Array.isArray(src.oneOf) ? src.oneOf : null;
  if (union) {
    const nonNull = union.filter((v) => !(v && typeof v === "object" && nullOnlyType(v.type)));
    const hadNull = nonNull.length !== union.length;
    if (nonNull.length === 1) {
      const base = cleanGeminiSchema(nonNull[0], root, seen, depth + 1);
      if (hadNull) base.nullable = true;
      if (typeof src.description === "string" && !base.description) base.description = src.description;
      return base;
    }
    const variants = nonNull.map((v) => cleanGeminiSchema(v, root, seen, depth + 1)).filter((v) => Object.keys(v).length > 0);
    if (variants.length) out.anyOf = variants;
    if (hadNull || !variants.length) out.nullable = true;
    if (!variants.length) out.type = "string";
  }

  // type: Gemini has no union types; ["string","null"] becomes string + nullable.
  let type = "";
  if (Array.isArray(src.type)) {
    const nonNull = src.type.filter((t) => t !== "null");
    if (nonNull.length !== src.type.length || nonNull.length === 0) out.nullable = true;
    type = String(nonNull[0] ?? "string");
  } else if (typeof src.type === "string") {
    type = src.type;
  }
  if (type === "null") {
    type = "string";
    out.nullable = true;
  }
  if (GEMINI_SCHEMA_TYPES.has(type)) out.type = type;

  // format: only values the Schema protobuf documents for that type.
  if (typeof src.format === "string" && out.type && GEMINI_FORMATS[out.type] && GEMINI_FORMATS[out.type].has(src.format)) out.format = src.format;

  if (typeof src.title === "string") out.title = src.title;
  if (typeof src.description === "string") out.description = src.description;
  if (src.nullable === true) out.nullable = true;

  // const: only string constants survive, as a single-value enum.
  if (typeof src.const === "string") {
    out.type = "string";
    out.enum = [src.const];
  }

  if (Array.isArray(src.enum)) {
    const values = src.enum.filter((v) => v !== null);
    if (values.length) {
      out.enum = values;
      if (!out.type) {
        const first = values[0];
        out.type = typeof first === "number" ? (Number.isInteger(first) ? "integer" : "number") : typeof first === "boolean" ? "boolean" : "string";
      }
    }
  }

  for (const key of ["minimum", "maximum"]) {
    const v = src[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  for (const key of ["minItems", "maxItems"]) {
    const v = src[key];
    if (typeof v === "number" && Number.isInteger(v)) out[key] = v;
  }

  if (src.properties && typeof src.properties === "object" && !Array.isArray(src.properties)) {
    const props = {};
    for (const [name, prop] of Object.entries(src.properties)) props[name] = cleanGeminiSchema(prop, root, seen, depth + 1);
    if (Object.keys(props).length && (!out.type || out.type === "object")) {
      out.type = "object";
      out.properties = props;
    }
  }

  if (Array.isArray(src.required)) {
    const props = out.properties || {};
    const required = src.required.filter((k) => typeof k === "string" && Object.prototype.hasOwnProperty.call(props, k));
    if (required.length) out.required = required;
  }

  const items = Array.isArray(src.items) ? src.items[0] : src.items;
  if (items !== undefined && (!out.type || out.type === "array")) {
    out.type = out.type ?? "array";
    out.items = cleanGeminiSchema(items, root, seen, depth + 1);
  }
  if (out.type === "array" && !out.items) out.items = { type: "string" };

  return out;
}

/** Gemini function parameters: the cleaned schema, {} when nothing is representable. */
export function cleanGeminiToolParameters(schema) {
  const out = cleanGeminiSchema(schema);
  return out && typeof out === "object" ? out : {};
}

/** Cleans a tool schema and normalizes { type: "object" } to properties: {} (Gemini/Mercury require it). */
export function normalizeToolSchema(schema) {
  const out = cleanJsonSchema(schema) || {};
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

function coalesceTextBlocks(content) {
  const out = [];
  for (const c of content) {
    const prev = out[out.length - 1];
    if (c.type === "text" && prev && prev.type === "text") out[out.length - 1] = { type: "text", text: prev.text + (prev.text && c.text ? "\n\n" : "") + c.text };
    else out.push(c);
  }
  return out;
}

/** Merges consecutive same-role turns (assistant only when the previous turn has no tool calls). */
export function mergeConsecutiveMessages(messages) {
  const out = [];
  for (const m of messages) {
    const p = out[out.length - 1];
    if (p && p.role === m.role) {
      const prevHasToolUse = p.content.some((c) => c.type === "tool_use");
      if (m.role === "user" || !prevHasToolUse) {
        p.content = coalesceTextBlocks([...p.content, ...m.content]);
        continue;
      }
    }
    out.push({ role: m.role, content: coalesceTextBlocks([...m.content]) });
  }
  return out;
}

/** Drops trailing assistant prefill turns and guarantees the conversation ends with a user turn. */
export function stripTrailingAssistantPrefill(messages) {
  const out = [...messages];
  const hasToolUse = (m) => m.content.some((c) => c.type === "tool_use");
  while (out.length && out[out.length - 1].role === "assistant" && !hasToolUse(out[out.length - 1])) out.pop();
  if (!out.length || out[out.length - 1].role === "assistant") out.push({ role: "user", content: [{ type: "text", text: "Continue." }] });
  return out;
}

/** Normalizes a canonical request before it is encoded for a non-Anthropic wire. */
export function hardenCanonicalRequest(req) {
  return { ...req, messages: stripTrailingAssistantPrefill(mergeConsecutiveMessages(req.messages)) };
}

/** True when any turn carries an image (or image-bearing tool result). */
export function requestHasImages(req) {
  return req.messages.some((m) => m.content.some((c) => c.type === "image" || (c.type === "tool_result" && c.images.length > 0)));
}

const isReasoningModel = (m) => /(^|\/)(o\d|gpt-5)/.test(m || "");
const stopFromOpenAI = (r) => (r === "tool_calls" || r === "function_call" ? "tool_use" : r === "length" ? "max_tokens" : r === "content_filter" ? "content_filter" : "end_turn");

/**
 * #1/#2: choose max_completion_tokens vs max_tokens from the wire protocol and model capability,
 * not from the upstream hostname. OpenAI reasoning models (o-series, gpt-5) reject max_tokens on the
 * chat wire; every other OpenAI-compatible server accepts the widely supported max_tokens.
 */
export function usesMaxCompletionTokens(protocol, model) {
  return (protocol || "openai-chat") === "openai-chat" && isReasoningModel(model);
}

/** Reasoning models reject explicit sampling parameters on OpenAI-family wires. */
export function supportsSamplingParams(protocol, model) {
  if (protocol === "gemini-native" || protocol === "anthropic") return true;
  return !isReasoningModel(model);
}

/** Extracts reasoning text from string, object ({ text } / { content }) or array deltas. */
export function reasoningText(v) {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(reasoningText).join("");
  if (v && typeof v === "object") return reasoningText(v.text ?? v.content ?? v.reasoning ?? "");
  return "";
}

/** #5: cached prompt tokens reported by OpenAI-compatible (and similar) usage objects. */
export function cachedTokensFromUsage(u) {
  if (!u || typeof u !== "object") return 0;
  const v = u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? u.cached_tokens ?? u.prompt_cache_hit_tokens;
  const n = Number(v);
  // Upstream counts are untrusted: non-finite/absurd reads as 0 =
  // unmeasured (adapters MAX_USAGE_TOKENS cap), never fabricated.
  return Number.isFinite(n) && n > 0 && n <= 100_000_000 ? Math.floor(n) : 0;
}

/** #6: an upstream error delivered inside an HTTP 200 body/SSE frame. */
export function upstreamErrorMessage(j) {
  if (!j || typeof j !== "object") return "";
  if (j.error) {
    const e = j.error;
    if (typeof e === "string") return e;
    return String(e.message || e.msg || e.type || e.code || "upstream error");
  }
  if (j.type === "error") return String(j.message || "upstream error");
  return "";
}

const GEMINI_FILTERED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);

export const gatewayAdapters = {
  anthropic: {
    buildRequest(req, profile, sampling) {
      const body = {
        model: req.model || profile.model, max_tokens: req.maxTokens, stream: req.stream,
        messages: req.messages.map((m) => ({
          role: m.role,
          content: m.content.map((c) => {
            if (c.type === "text") return { type: "text", text: c.text };
            if (c.type === "image") return { type: "image", source: { type: "base64", media_type: c.image.mediaType, data: c.image.data } };
            if (c.type === "tool_use") return { type: "tool_use", id: c.id, name: c.name, input: c.input };
            return { type: "tool_result", tool_use_id: c.toolUseId, is_error: c.isError || undefined, content: [...(c.text ? [{ type: "text", text: c.text }] : []), ...c.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.data } }))] };
          }),
        })),
      };
      if (req.system) body.system = req.system;
      if (req.tools.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
      if (req.toolChoice) body.tool_choice = typeof req.toolChoice === "object" ? { type: "tool", name: req.toolChoice.name } : { type: req.toolChoice };
      const thinking = sampling && sampling.thinking ? sampling.thinking : req.thinking;
      if (thinking && thinking.enabled) {
        body.thinking = { type: "enabled", budget_tokens: thinking.budgetTokens };
        body.max_tokens = Math.max(req.maxTokens, thinking.budgetTokens + 1024);
      } else {
        const temp = sampling && sampling.temperature !== undefined ? sampling.temperature : req.temperature;
        const topP = sampling && sampling.topP !== undefined ? sampling.topP : req.topP;
        if (temp !== undefined) body.temperature = temp;
        if (topP !== undefined) body.top_p = topP;
      }
      if (req.stopSequences && req.stopSequences.length) body.stop_sequences = req.stopSequences;
      const base = trimSlash(profile.baseUrl || "https://api.anthropic.com").replace(/\/v1$/i, "");
      return { url: gwQueryKey(base + "/v1/messages", profile), headers: { ...gwAuthHeaders(profile, "anthropic"), "anthropic-version": "2023-06-01" }, body };
    },
    parser() {
      const toolBlocks = new Set();
      let sawTerminal = false;
      return {
        push(data) {
          const j = safeJson(data) || {};
          const upstreamError = upstreamErrorMessage(j);
          if (upstreamError) { sawTerminal = true; return [{ type: "error", message: upstreamError }]; }
          const out = [];
          if (j.type === "message_start") out.push({ type: "start", id: j.message && j.message.id, inputTokens: (j.message && j.message.usage && j.message.usage.input_tokens) || 0 });
          else if (j.type === "content_block_start" && j.content_block) {
            if (j.content_block.type === "tool_use") { toolBlocks.add(j.index || 0); out.push({ type: "tool_start", index: j.index || 0, id: j.content_block.id, name: j.content_block.name }); }
            else if (j.content_block.type === "text" && j.content_block.text) out.push({ type: "text", text: j.content_block.text });
          } else if (j.type === "content_block_delta" && j.delta) {
            const d = j.delta;
            if (d.type === "text_delta") out.push({ type: "text", text: d.text || "" });
            else if (d.type === "thinking_delta") out.push({ type: "thinking", text: d.thinking || "" });
            else if (d.type === "input_json_delta") out.push({ type: "tool_delta", index: j.index || 0, json: d.partial_json || "" });
          } else if (j.type === "content_block_stop") { if (toolBlocks.delete(j.index || 0)) out.push({ type: "tool_end", index: j.index || 0 }); }
          else if (j.type === "message_delta") {
            if (j.usage && j.usage.output_tokens !== undefined) out.push({ type: "usage", outputTokens: j.usage.output_tokens || 0 });
            const sr = j.delta && j.delta.stop_reason;
            if (sr) { sawTerminal = true; out.push({ type: "stop", reason: sr === "tool_use" ? "tool_use" : sr === "max_tokens" ? "max_tokens" : sr === "stop_sequence" ? "stop_sequence" : sr === "refusal" ? "content_filter" : "end_turn" }); }
          } else if (j.type === "message_stop") sawTerminal = true;
          return out;
        },
        end: () => (sawTerminal ? [] : [{ type: "error", message: "upstream stream ended before completion (truncated)" }]),
      };
    },
    parseResponse(j) {
      const upstreamError = upstreamErrorMessage(j);
      if (upstreamError) return [{ type: "error", message: upstreamError }];
      const out = [{ type: "start", id: j.id, inputTokens: (j.usage && j.usage.input_tokens) || 0 }];
      let idx = 0;
      for (const c of j.content || []) {
        if (c.type === "text") out.push({ type: "text", text: c.text || "" });
        else if (c.type === "thinking") out.push({ type: "thinking", text: c.thinking || "" });
        else if (c.type === "tool_use") {
          out.push({ type: "tool_start", index: idx, id: c.id, name: c.name }, { type: "tool_delta", index: idx, json: JSON.stringify(c.input ?? {}) }, { type: "tool_end", index: idx });
          idx++;
        }
      }
      out.push({ type: "usage", outputTokens: (j.usage && j.usage.output_tokens) || 0 });
      out.push({ type: "stop", reason: j.stop_reason === "tool_use" ? "tool_use" : j.stop_reason === "max_tokens" ? "max_tokens" : "end_turn" });
      return out;
    },
    passthrough: true,
  },

  "openai-chat": {
    buildRequest(rawReq, profile, sampling) {
      const req = hardenCanonicalRequest(rawReq);
      const messages = [];
      if (req.system) messages.push({ role: "system", content: req.system });
      for (const m of req.messages) {
        if (m.role === "assistant") {
          const text = m.content.filter((c) => c.type === "text").map((c) => c.text).join("");
          const calls = m.content.filter((c) => c.type === "tool_use").map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } }));
          const msg = { role: "assistant", content: text || (calls.length ? null : "") };
          if (calls.length) msg.tool_calls = calls;
          messages.push(msg);
          continue;
        }
        const trailing = [];
        for (const c of m.content) {
          if (c.type === "tool_result") {
            messages.push({ role: "tool", tool_call_id: c.toolUseId, content: (c.isError ? "Error: " : "") + (c.text || (c.images.length ? "(image below)" : "(no output)")) });
            for (const img of c.images) trailing.push({ type: "image_url", image_url: { url: gwDataUrl(img) } });
          } else if (c.type === "text" && c.text) trailing.push({ type: "text", text: c.text });
          else if (c.type === "image") trailing.push({ type: "image_url", image_url: { url: gwDataUrl(c.image) } });
        }
        if (trailing.length) messages.push({ role: "user", content: trailing.every((x) => x.type === "text") ? trailing.map((x) => x.text).join("\n\n") : trailing });
      }
      const model = req.model || profile.model;
      const body = { model, messages, stream: req.stream };
      const cap = profile.maxTokens ? Math.min(req.maxTokens, profile.maxTokens) : req.maxTokens;
      if (usesMaxCompletionTokens("openai-chat", model)) body.max_completion_tokens = cap; else body.max_tokens = cap;
      if (req.stream) body.stream_options = { include_usage: true };
      const reasoning = isReasoningModel(model);
      const samplingOk = supportsSamplingParams("openai-chat", model);
      const temp = sampling && sampling.temperature !== undefined ? sampling.temperature : req.temperature;
      const topP = sampling && sampling.topP !== undefined ? sampling.topP : req.topP;
      if (temp !== undefined && samplingOk) body.temperature = temp;
      if (topP !== undefined && samplingOk) body.top_p = topP;
      if (sampling && sampling.thinking && sampling.thinking.enabled && reasoning) body.reasoning_effort = sampling.thinking.effort || "medium";
      if (sampling && sampling.seed !== undefined && sampling.seed !== null) body.seed = sampling.seed;
      if (req.stopSequences && req.stopSequences.length) body.stop = req.stopSequences.slice(0, 4);
      if (req.tools.length) {
        body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description ?? "", parameters: normalizeToolSchema(t.inputSchema) } }));
        if (req.toolChoice) body.tool_choice = req.toolChoice === "any" ? "required" : typeof req.toolChoice === "object" ? { type: "function", function: { name: req.toolChoice.name } } : req.toolChoice;
      }
      return { url: gwQueryKey(trimSlash(profile.baseUrl) + "/chat/completions", profile), headers: gwAuthHeaders(profile, "bearer"), body };
    },
    parser() {
      const tools = new Map();
      let finish = null;
      let sawTool = false;
      let sawAny = false;
      let sawError = false;
      const flushTools = (out) => {
        for (const [k, t] of tools) {
          if (t.started) continue;
          t.started = true;
          out.push({ type: "tool_start", index: k, id: t.id, name: t.name });
          for (const json of t.buffered) out.push({ type: "tool_delta", index: k, json });
          t.buffered = [];
        }
      };
      return {
        push(data) {
          if (data.trim() === "[DONE]") { sawAny = true; return []; }
          const j = safeJson(data) || {};
          const upstreamError = upstreamErrorMessage(j);
          if (upstreamError) { sawError = true; return [{ type: "error", message: upstreamError }]; }
          if (Object.keys(j).length) sawAny = true;
          const out = [];
          if (j.usage) out.push({ type: "usage", inputTokens: j.usage.prompt_tokens || 0, outputTokens: j.usage.completion_tokens || 0, cacheReadTokens: cachedTokensFromUsage(j.usage) });
          const ch = (j.choices && j.choices[0]) || {};
          const d = ch.delta || {};
          const reasoning = reasoningText(d.reasoning_content ?? d.reasoning ?? d.reasoning_details);
          if (reasoning) out.push({ type: "thinking", text: reasoning });
          if (typeof d.content === "string" && d.content) out.push({ type: "text", text: d.content });
          for (const tc of d.tool_calls || []) {
            const k = tc.index === undefined ? 0 : tc.index;
            const fn = tc.function || {};
            let t = tools.get(k);
            if (!t || (tc.id && t.id !== tc.id && t.started)) {
              t = { id: tc.id || "call_" + k, name: "", started: false, buffered: [] };
              tools.set(k, t);
              sawTool = true;
            }
            if (tc.id && !t.started) t.id = tc.id;
            if (typeof fn.name === "string" && fn.name) t.name += fn.name;
            else if (!t.started && t.name) flushTools(out);
            if (typeof fn.arguments === "string" && fn.arguments) {
              if (t.started) out.push({ type: "tool_delta", index: k, json: fn.arguments });
              else t.buffered.push(fn.arguments);
            }
          }
          if (ch.finish_reason) { finish = ch.finish_reason; flushTools(out); }
          return out;
        },
        end() {
          if (sawError) return [];
          if (!sawAny) return [{ type: "error", message: "upstream stream ended before completion (truncated)" }];
          const out = [];
          flushTools(out);
          out.push({ type: "stop", reason: sawTool ? "tool_use" : stopFromOpenAI(finish) });
          return out;
        },
      };
    },
    parseResponse(j) {
      const upstreamError = upstreamErrorMessage(j);
      if (upstreamError) return [{ type: "error", message: upstreamError }];
      const ch = (j.choices && j.choices[0]) || {};
      const m = ch.message || {};
      const out = [{ type: "start", id: j.id }];
      const reasoning = reasoningText(m.reasoning_content ?? m.reasoning ?? m.reasoning_details);
      if (reasoning) out.push({ type: "thinking", text: reasoning });
      if (typeof m.content === "string" && m.content) out.push({ type: "text", text: m.content });
      let i = 0;
      for (const tc of m.tool_calls || []) {
        out.push({ type: "tool_start", index: i, id: tc.id || "call_" + i, name: (tc.function && tc.function.name) || "" }, { type: "tool_delta", index: i, json: (tc.function && tc.function.arguments) || "{}" }, { type: "tool_end", index: i });
        i++;
      }
      out.push({ type: "usage", inputTokens: (j.usage && j.usage.prompt_tokens) || 0, outputTokens: (j.usage && j.usage.completion_tokens) || 0, cacheReadTokens: cachedTokensFromUsage(j.usage) });
      out.push({ type: "stop", reason: i ? "tool_use" : stopFromOpenAI(ch.finish_reason) });
      return out;
    },
  },

  "openai-responses": {
    buildRequest(rawReq, profile, sampling) {
      const req = hardenCanonicalRequest(rawReq);
      const input = [];
      for (const m of req.messages) {
        const parts = [];
        const flush = () => { if (parts.length) input.push({ role: m.role, content: parts.splice(0) }); };
        for (const c of m.content) {
          if (c.type === "text" && c.text) parts.push({ type: m.role === "assistant" ? "output_text" : "input_text", text: c.text });
          else if (c.type === "image" && m.role === "user") parts.push({ type: "input_image", image_url: gwDataUrl(c.image) });
          else if (c.type === "tool_use") { flush(); input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input ?? {}) }); }
          else if (c.type === "tool_result") {
            flush();
            input.push({ type: "function_call_output", call_id: c.toolUseId, output: (c.isError ? "Error: " : "") + (c.text || "(no output)") });
            for (const img of c.images) parts.push({ type: "input_image", image_url: gwDataUrl(img) });
          }
        }
        flush();
      }
      const model = req.model || profile.model;
      const body = { model, input, stream: req.stream, max_output_tokens: profile.maxTokens ? Math.min(req.maxTokens, profile.maxTokens) : req.maxTokens, store: false };
      if (req.system) body.instructions = req.system;
      const reasoning = isReasoningModel(model);
      const samplingOk = supportsSamplingParams("openai-responses", model);
      if (sampling && sampling.thinking && sampling.thinking.enabled && reasoning) body.reasoning = { effort: sampling.thinking.effort || "medium", summary: "auto" };
      else {
        const temp = sampling && sampling.temperature !== undefined ? sampling.temperature : req.temperature;
        const topP = sampling && sampling.topP !== undefined ? sampling.topP : req.topP;
        if (temp !== undefined && samplingOk) body.temperature = temp;
        if (topP !== undefined && samplingOk) body.top_p = topP;
      }
      if (req.tools.length) {
        body.tools = req.tools.map((t) => ({ type: "function", name: t.name, description: t.description ?? "", parameters: normalizeToolSchema(t.inputSchema) }));
        if (req.toolChoice) body.tool_choice = req.toolChoice === "any" ? "required" : typeof req.toolChoice === "object" ? { type: "function", name: req.toolChoice.name } : req.toolChoice;
      }
      return { url: gwQueryKey(trimSlash(profile.baseUrl) + "/responses", profile), headers: gwAuthHeaders(profile, "bearer"), body };
    },
    parser() {
      const indexByItem = new Map();
      let next = 0;
      let sawTool = false;
      let sawTerminal = false;
      return {
        push(data) {
          const j = safeJson(data) || {};
          const upstreamError = upstreamErrorMessage(j) || (j.type === "response.failed" ? String(j.response?.error?.message || "upstream response failed") : "");
          if (upstreamError) { sawTerminal = true; return [{ type: "error", message: upstreamError }]; }
          const out = [];
          if (j.type === "response.created") out.push({ type: "start", id: j.response && j.response.id });
          else if (j.type === "response.output_text.delta" && j.delta) out.push({ type: "text", text: j.delta });
          else if ((j.type === "response.reasoning_summary_text.delta" || j.type === "response.reasoning_text.delta") && j.delta) out.push({ type: "thinking", text: j.delta });
          else if (j.type === "response.output_item.added" && j.item && j.item.type === "function_call") {
            const idx = next++;
            indexByItem.set(j.item.id, idx);
            sawTool = true;
            out.push({ type: "tool_start", index: idx, id: j.item.call_id || j.item.id, name: j.item.name || "" });
            if (j.item.arguments) out.push({ type: "tool_delta", index: idx, json: j.item.arguments });
          } else if (j.type === "response.function_call_arguments.delta") {
            const idx = indexByItem.get(j.item_id);
            if (idx !== undefined && j.delta) out.push({ type: "tool_delta", index: idx, json: j.delta });
          } else if (j.type === "response.output_item.done" && j.item) {
            const idx = indexByItem.get(j.item.id);
            if (idx !== undefined) out.push({ type: "tool_end", index: idx });
          } else if (j.type === "response.completed" || j.type === "response.incomplete") {
            const u = (j.response && j.response.usage) || {};
            out.push({ type: "usage", inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0, cacheReadTokens: cachedTokensFromUsage(u) });
            const incompleteReason = j.response?.incomplete_details?.reason;
            sawTerminal = true;
            out.push({ type: "stop", reason: sawTool ? "tool_use" : j.type === "response.incomplete" ? (incompleteReason === "content_filter" ? "content_filter" : "max_tokens") : "end_turn" });
          }
          return out;
        },
        end: () => (sawTerminal ? [] : [{ type: "error", message: "upstream stream ended before completion (truncated)" }]),
      };
    },
    parseResponse(j) {
      const upstreamError = upstreamErrorMessage(j) || (j.status === "failed" ? String(j.error?.message || "upstream response failed") : "");
      if (upstreamError) return [{ type: "error", message: upstreamError }];
      const out = [{ type: "start", id: j.id }];
      let i = 0;
      for (const item of j.output || []) {
        if (item.type === "message") for (const c of item.content || []) { if (c.type === "output_text") out.push({ type: "text", text: c.text || "" }); }
        else if (item.type === "reasoning") for (const c of item.summary || []) out.push({ type: "thinking", text: c.text || "" });
        else if (item.type === "function_call") {
          out.push({ type: "tool_start", index: i, id: item.call_id || item.id, name: item.name }, { type: "tool_delta", index: i, json: item.arguments || "{}" }, { type: "tool_end", index: i });
          i++;
        }
      }
      out.push({ type: "usage", inputTokens: (j.usage && j.usage.input_tokens) || 0, outputTokens: (j.usage && j.usage.output_tokens) || 0 });
      out.push({ type: "stop", reason: i ? "tool_use" : j.status === "incomplete" ? "max_tokens" : "end_turn" });
      return out;
    },
  },

  "gemini-native": {
    buildRequest(rawReq, profile, sampling) {
      const req = hardenCanonicalRequest(rawReq);
      const names = new Map();
      for (const m of req.messages) for (const c of m.content) if (c.type === "tool_use") names.set(c.id, c.name);
      const contents = [];
      for (const m of req.messages) {
        const parts = [];
        for (const c of m.content) {
          if (c.type === "text" && c.text) parts.push({ text: c.text });
          else if (c.type === "image") parts.push({ inlineData: { mimeType: c.image.mediaType, data: c.image.data } });
          else if (c.type === "tool_use") parts.push({ functionCall: { name: c.name, args: c.input ?? {} } });
          else if (c.type === "tool_result") {
            parts.push({ functionResponse: { name: names.get(c.toolUseId) || "tool", response: { [c.isError ? "error" : "result"]: c.text || "(no output)" } } });
            for (const img of c.images) parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
          }
        }
        if (parts.length) contents.push({ role: m.role === "assistant" ? "model" : "user", parts });
      }
      const gen = { maxOutputTokens: profile.maxTokens ? Math.min(req.maxTokens, profile.maxTokens) : req.maxTokens };
      const thinking = sampling && sampling.thinking;
      if (thinking && thinking.enabled) gen.thinkingConfig = { thinkingBudget: thinking.budgetTokens, includeThoughts: true };
      else {
        const temp = sampling && sampling.temperature !== undefined ? sampling.temperature : req.temperature;
        const topP = sampling && sampling.topP !== undefined ? sampling.topP : req.topP;
        if (temp !== undefined) gen.temperature = temp;
        if (topP !== undefined) gen.topP = topP;
      }
      if (req.stopSequences && req.stopSequences.length) gen.stopSequences = req.stopSequences;
      const body = { contents, generationConfig: gen };
      if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
      if (req.tools.length) {
        body.tools = [{
          functionDeclarations: req.tools.map((t) => {
            const declaration = { name: t.name, description: t.description ?? "" };
            const parameters = cleanGeminiToolParameters(t.inputSchema);
            // Gemini rejects `parameters` for an OBJECT schema with no properties (and an
            // empty Schema carries no information), so leave the field off entirely.
            const emptyObject = parameters.type === "object" && Object.keys(parameters.properties || {}).length === 0;
            if (Object.keys(parameters).length && !emptyObject) declaration.parameters = parameters;
            return declaration;
          }),
        }];
        if (req.toolChoice) {
          const fcc = { mode: req.toolChoice === "none" ? "NONE" : req.toolChoice === "any" ? "ANY" : "AUTO" };
          if (typeof req.toolChoice === "object") fcc.allowedFunctionNames = [req.toolChoice.name];
          body.toolConfig = { functionCallingConfig: fcc };
        }
      }
      let base = trimSlash(profile.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
      if (!/\/v1(beta)?$/.test(base)) base += "/v1beta";
      const model = String(req.model || profile.model || "").replace(/^models\//, "");
      const action = req.stream ? ":streamGenerateContent?alt=sse" : ":generateContent";
      return { url: gwQueryKey(base + "/models/" + encodeURIComponent(model) + action, profile), headers: gwAuthHeaders(profile, "google"), body };
    },
    parser() {
      let toolIndex = 0;
      let sawTool = false;
      let finish = "";
      let usage = null;
      let sawAny = false;
      let sawError = false;
      return {
        push(data) {
          const j = safeJson(data) || {};
          const upstreamError = upstreamErrorMessage(j);
          if (upstreamError) { sawError = true; return [{ type: "error", message: upstreamError }]; }
          if (Object.keys(j).length) sawAny = true;
          const out = [];
          const cand = (j.candidates && j.candidates[0]) || {};
          for (const p of (cand.content && cand.content.parts) || []) {
            if (typeof p.text === "string" && p.text) out.push(p.thought ? { type: "thinking", text: p.text } : { type: "text", text: p.text });
            if (p.functionCall) {
              const idx = toolIndex++;
              sawTool = true;
              out.push({ type: "tool_start", index: idx, id: p.functionCall.id || "call_" + idx + "_" + crypto.randomBytes(3).toString("hex"), name: p.functionCall.name || "" });
              out.push({ type: "tool_delta", index: idx, json: JSON.stringify(p.functionCall.args ?? {}) });
              out.push({ type: "tool_end", index: idx });
            }
          }
          if (cand.finishReason) finish = cand.finishReason;
          const u = j.usageMetadata;
          if (u && (u.promptTokenCount !== undefined || u.candidatesTokenCount !== undefined)) usage = { type: "usage", inputTokens: u.promptTokenCount || 0, outputTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), cacheReadTokens: Number(u.cachedContentTokenCount) || 0 };
          return out;
        },
        end() {
          if (sawError) return [];
          if (!sawAny) return [{ type: "error", message: "upstream stream ended before completion (truncated)" }];
          const out = [];
          if (usage) out.push(usage);
          out.push({ type: "stop", reason: sawTool ? "tool_use" : finish === "MAX_TOKENS" ? "max_tokens" : GEMINI_FILTERED.has(finish) ? "content_filter" : "end_turn" });
          return out;
        },
      };
    },
    parseResponse(j) {
      const p = this.parser();
      return [...p.push(JSON.stringify(j)), ...p.end()];
    },
  },
};

export function createAnthropicSSEEncoder(model) {
  let started = false;
  let blockIndex = -1;
  let open = null;
  let openTool = null;
  const toolBlocks = new Map();
  // Parallel tool calls interleave; Anthropic blocks are sequential, so buffer deltas per tool.
  const toolState = new Map();
  const toolQueue = [];
  let sawTool = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let stop = null;
  let textChars = 0;
  let cacheReadTokens = 0;
  let error = "";
  const start = (out) => {
    if (started) return;
    started = true;
    out.push({ event: "message_start", data: { type: "message_start", message: { id: "msg_" + rid(), type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 0 } } } });
  };
  const close = (out) => {
    if (!open) return;
    out.push({ event: "content_block_stop", data: { type: "content_block_stop", index: blockIndex } });
    open = null;
    openTool = null;
  };
  const rawDelta = (out, index, json) => {
    const idx = toolBlocks.get(index);
    if (idx === undefined) return;
    out.push({ event: "content_block_delta", data: { type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: json } } });
  };
  const openToolBlock = (out, index) => {
    const st = toolState.get(index);
    if (!st) return;
    close(out);
    blockIndex++;
    open = "tool";
    openTool = index;
    toolBlocks.set(index, blockIndex);
    out.push({ event: "content_block_start", data: { type: "content_block_start", index: blockIndex, content_block: { type: "tool_use", id: st.id, name: st.name, input: {} } } });
  };
  const pump = (out) => {
    if (open === "tool" && openTool !== null) {
      const finished = openTool;
      const cur = toolState.get(finished);
      if (cur) {
        for (const json of cur.pending.splice(0)) rawDelta(out, finished, json);
        if (!cur.ended) return;
      }
      close(out);
      const at = toolQueue.indexOf(finished);
      if (at >= 0) toolQueue.splice(at, 1);
    }
    while (toolQueue.length) {
      const next = toolQueue[0];
      const st = toolState.get(next);
      if (!st || !st.started) { toolQueue.shift(); continue; }
      if (open !== "tool" || openTool !== next) openToolBlock(out, next);
      for (const json of st.pending.splice(0)) rawDelta(out, next, json);
      if (!st.ended) return;
      close(out);
      toolQueue.shift();
    }
  };
  const ensureTool = (index, id = "call_" + index, name = "") => {
    let st = toolState.get(index);
    if (!st || st.ended) {
      st = { id, name, pending: [], started: true, ended: false };
      toolState.set(index, st);
      toolQueue.push(index);
    }
    if (id && id !== "call_" + index) st.id = id;
    if (name) st.name = name;
    return st;
  };
  return {
    push(events) {
      const out = [];
      for (const ev of events) {
        if (ev.type === "start") { if (ev.inputTokens) inputTokens = ev.inputTokens; start(out); continue; }
        start(out);
        if (ev.type === "text" || ev.type === "thinking") {
          if (open !== "text") {
            close(out);
            blockIndex++;
            open = "text";
            out.push({ event: "content_block_start", data: { type: "content_block_start", index: blockIndex, content_block: { type: "text", text: "" } } });
          }
          textChars += ev.text.length;
          out.push({ event: "content_block_delta", data: { type: "content_block_delta", index: blockIndex, delta: { type: "text_delta", text: ev.text } } });
        } else if (ev.type === "tool_start") {
          sawTool = true;
          ensureTool(ev.index, ev.id, ev.name);
          pump(out);
        } else if (ev.type === "tool_delta") {
          ensureTool(ev.index).pending.push(ev.json);
          pump(out);
        } else if (ev.type === "tool_end") {
          const st = toolState.get(ev.index);
          if (st) { st.ended = true; pump(out); }
        } else if (ev.type === "usage") {
          if (ev.inputTokens) inputTokens = ev.inputTokens;
          if (ev.outputTokens) outputTokens = ev.outputTokens;
          if (ev.cacheReadTokens) cacheReadTokens = ev.cacheReadTokens;
        } else if (ev.type === "stop") stop = ev.reason;
        else if (ev.type === "error" && !error) {
          error = ev.message || "upstream error";
          close(out);
          out.push({ event: "error", data: { type: "error", error: { type: "api_error", message: error } } });
        }
      }
      return out;
    },
    get errored() { return !!error; },
    end() {
      const out = [];
      // An upstream error already terminated the stream: never follow it with a normal message_stop.
      if (error) return out;
      start(out);
      for (const st of toolState.values()) st.ended = true;
      pump(out);
      close(out);
      if (blockIndex < 0) {
        out.push({ event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
        out.push({ event: "content_block_stop", data: { type: "content_block_stop", index: 0 } });
      }
      const usage = { input_tokens: inputTokens, output_tokens: outputTokens || Math.ceil(textChars / 4) };
      if (cacheReadTokens) usage.cache_read_input_tokens = cacheReadTokens;
      out.push({ event: "message_delta", data: { type: "message_delta", delta: { stop_reason: sawTool ? "tool_use" : stop || "end_turn", stop_sequence: null }, usage } });
      out.push({ event: "message_stop", data: { type: "message_stop" } });
      return out;
    },
  };
}

export function canonicalToAnthropicMessage(events, model) {
  const content = [];
  const tools = new Map();
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let error = "";
  let stop = "end_turn";
  for (const ev of events) {
    if (ev.type === "error") { error = error || ev.message || "upstream error"; continue; }
    if (ev.type === "start" && ev.inputTokens) inputTokens = ev.inputTokens;
    else if (ev.type === "text" || ev.type === "thinking") {
      const last = content[content.length - 1];
      if (last && last.type === "text") last.text += ev.text;
      else content.push({ type: "text", text: ev.text });
    } else if (ev.type === "tool_start") {
      const t = { json: "" };
      tools.set(ev.index, t);
      content.push({ type: "tool_use", id: ev.id, name: ev.name, input: {}, __t: t });
    } else if (ev.type === "tool_delta") {
      const t = tools.get(ev.index);
      if (t) t.json += ev.json;
    } else if (ev.type === "usage") {
      if (ev.inputTokens) inputTokens = ev.inputTokens;
      if (ev.outputTokens) outputTokens = ev.outputTokens;
      if (ev.cacheReadTokens) cacheReadTokens = ev.cacheReadTokens;
    } else if (ev.type === "stop") stop = ev.reason;
  }
  if (error) return { type: "error", error: { type: "api_error", message: error } };
  for (const c of content) if (c.__t) { c.input = safeJson(c.__t.json || "{}") || {}; delete c.__t; }
  if (!content.length) content.push({ type: "text", text: "" });
  const usage = { input_tokens: inputTokens, output_tokens: outputTokens };
  if (cacheReadTokens) usage.cache_read_input_tokens = cacheReadTokens;
  return { id: "msg_" + rid(), type: "message", role: "assistant", model, content, stop_reason: tools.size ? "tool_use" : stop, stop_sequence: null, usage };
}

/**
 * Reorders routed candidates for one request: strategy cursor, agent override, vision preference,
 * then cooldown demotion (cooling models go last, soonest-ready first).
 */
export function orderGatewayCandidates(candidates, routing, now = Date.now(), hasImages = false) {
  let list = [...candidates];
  const strategy = routing.strategy || "priority";
  if (strategy === "round-robin" && list.length) {
    const start = (routing.cursor || 0) % list.length;
    list = [...list.slice(start), ...list.slice(0, start)];
    routing.cursor = (start + 1) % list.length;
  } else if (strategy === "random") {
    list = shuffleList(list, Math.random);
  } else if (strategy === "auto" && routing.agentOverride) {
    const key = routeKey(routing.agentOverride);
    list = [...list].sort((a, b) => Number(routeKey(b) === key) - Number(routeKey(a) === key));
  }
  if (hasImages) list = [...list.filter((c) => isVisionModel(c.model)), ...list.filter((c) => !isVisionModel(c.model))];
  const health = routing.health || {};
  const cooling = (c) => ((health[routeKey(c)] || {}).cooldownUntil || 0) > now;
  return [...list.filter((c) => !cooling(c)), ...list.filter(cooling).sort((a, b) => ((health[routeKey(a)] || {}).cooldownUntil || 0) - ((health[routeKey(b)] || {}).cooldownUntil || 0))];
}

/* ───────────────── long-session context compaction & recovery ─────────────────
 *
 * The gateway sees the full conversation on every turn (Claude Code resends history), so this
 * is the one place that can keep a long session inside the active context budget:
 *  - per-turn token tracking against maxContextTokens (actual provider usage when reported,
 *    chars/4 estimate otherwise), exposed as context pressure in daemonState;
 *  - proactive compaction past a threshold fraction of the budget: bulky old tool results and
 *    base64 screenshots are elided to compact placeholders, recent turns stay intact, and
 *    tool_use/tool_result pairing is never broken (blocks are shrunk, never removed);
 *  - a rolling working-state summary at .winkit/contexts/session-state.md (picked up by the
 *    winkit-contexts MCP like any other workspace context file), written atomically;
 *  - reactive recovery: a context_length_exceeded / 400-too-long upstream error triggers a
 *    more aggressive compaction and exactly one retry instead of failing the run.
 */

export const COMPACT_DEFAULT_THRESHOLD = 0.8;
export const COMPACT_DEFAULT_KEEP_RECENT = 8;
const COMPACT_TOOL_RESULT_CHARS = 1200;
const COMPACT_TEXT_CHARS = 3000;
const COMPACT_TOOL_INPUT_CHARS = 3000;

/** Compaction knobs from daemon env: WINKIT_COMPACT=0 disables, WINKIT_COMPACT_AT sets the
 *  threshold fraction of budget, WINKIT_COMPACT_KEEP sets intact recent messages. */
export function compactionConfig(env = process.env) {
  const e = env || {};
  const at = Number(e.WINKIT_COMPACT_AT);
  const keep = Number(e.WINKIT_COMPACT_KEEP);
  return {
    enabled: !/^(0|false|off)$/i.test(String(e.WINKIT_COMPACT ?? "").trim()),
    threshold: Number.isFinite(at) && at > 0 ? Math.min(0.98, Math.max(0.3, at)) : COMPACT_DEFAULT_THRESHOLD,
    keepRecent: Number.isFinite(keep) && keep > 0 ? Math.min(50, Math.max(2, Math.round(keep))) : COMPACT_DEFAULT_KEEP_RECENT,
  };
}

/**
 * Conservative known context windows by model family (tokens), or null when unknown.
 * Mirrors contextWindowForModel in src/lib/providers/router.ts — keep the two in sync.
 * The effective budget is min(user maxContextTokens, smallest known candidate window).
 */
const MODEL_CONTEXT_WINDOWS = [
  [/claude/i, 200_000],
  [/gemini/i, 1_000_000],
  [/gpt-5/i, 400_000],
  [/(^|\/)o[134](-|$)/i, 200_000],
  [/gpt-4o|gpt-4\.1/i, 128_000],
  [/deepseek/i, 128_000],
  [/qwen/i, 128_000],
  [/mistral|mixtral|codestral|devstral/i, 128_000],
  [/grok-4/i, 256_000],
  [/grok/i, 128_000],
  [/llama-4/i, 1_000_000],
  [/llama-3/i, 128_000],
];

export function contextWindowForModel(model) {
  const m = String(model || "");
  if (!m) return null;
  for (const [re, tokens] of MODEL_CONTEXT_WINDOWS) if (re.test(m)) return tokens;
  return null;
}

/** JSON length estimate that never throws on circular/hostile structures. */
function estimateJsonTokens(value) {
  try { return estimateTokens(JSON.stringify(value ?? {})); } catch { return 0; }
}

/** Estimated tokens for one canonical content block (images at the flat visual-ring rate). */
function canonicalBlockTokens(block) {
  if (!block || typeof block !== "object") return 0;
  if (block.type === "text") return estimateTokens(block.text || "");
  if (block.type === "image") return IMAGE_TOKENS;
  if (block.type === "tool_use") return estimateTokens(block.name || "") + estimateJsonTokens(block.input);
  if (block.type === "tool_result") return estimateTokens(block.text || "") + (Array.isArray(block.images) ? block.images.length : 0) * IMAGE_TOKENS;
  return estimateJsonTokens(block);
}

/** Estimated prompt tokens for a canonical request: system + tool schemas + history. */
export function estimateCanonicalTokens(req) {
  if (!req || typeof req !== "object") return 0;
  let total = estimateTokens(req.system || "");
  for (const t of Array.isArray(req.tools) ? req.tools : []) {
    if (!t || typeof t !== "object") continue;
    total += estimateTokens(t.name || "") + estimateTokens(t.description || "") + estimateJsonTokens(t.inputSchema);
  }
  for (const m of Array.isArray(req.messages) ? req.messages : []) {
    if (!m || typeof m !== "object" || !Array.isArray(m.content)) continue;
    for (const b of m.content) total += canonicalBlockTokens(b);
  }
  return total;
}

const compactDigest = (text, keep) => {
  const t = String(text || "");
  const head = t.slice(0, keep).trimEnd();
  return head + "\n[compacted: " + t.length + " chars elided to fit the context budget; working state is in .winkit/contexts/session-state.md]";
};

/** Recursively shrinks long strings inside a tool_use input, keeping structure and short values. */
function shrinkToolInput(value, stats) {
  if (typeof value === "string") {
    if (value.length <= 800) return value;
    stats.chars += value.length;
    return "[compacted: " + value.length + "-char value elided]";
  }
  if (Array.isArray(value)) return value.map((v) => shrinkToolInput(v, stats));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shrinkToolInput(v, stats)]));
  return value;
}

/**
 * Compacts a canonical request toward a token target. Only messages older than the most recent
 * `keepRecent` are touched; the system prompt and the latest turns are never modified, and
 * tool_use/tool_result blocks are shrunk in place (never dropped) so pairing stays valid.
 * Elision order: old screenshots first, then bulky tool results, long text, tool inputs last.
 * `aggressive` (reactive recovery) targets half the budget — or 60% of current size when the
 * estimate already looked fine but the upstream still rejected the prompt.
 */
export function compactCanonicalRequest(req, { budget = DEFAULT_MAX_CONTEXT_TOKENS, threshold = COMPACT_DEFAULT_THRESHOLD, keepRecent = COMPACT_DEFAULT_KEEP_RECENT, aggressive = false } = {}) {
  const before = estimateCanonicalTokens(req);
  const cap = normalizeMaxContextTokens(budget) ?? DEFAULT_MAX_CONTEXT_TOKENS;
  const thr = Number.isFinite(threshold) ? Math.min(1, Math.max(0, threshold)) : COMPACT_DEFAULT_THRESHOLD;
  const target = aggressive ? Math.min(Math.floor(cap * 0.5), Math.floor(before * 0.6)) : Math.floor(cap * thr);
  const elided = { images: 0, toolResults: 0, texts: 0, toolInputs: 0, chars: 0 };
  if (!req || !Array.isArray(req.messages) || before <= target) {
    return { req, compacted: false, before, after: before, target, budget: cap, elided };
  }
  const messages = JSON.parse(JSON.stringify(req.messages));
  const keep = Math.max(2, Math.round(keepRecent) || COMPACT_DEFAULT_KEEP_RECENT);
  const cutoff = Math.max(0, messages.length - keep);
  // Candidate elisions in priority order (class, then oldest first), each with its token saving.
  const candidates = [];
  for (let i = 0; i < cutoff; i++) {
    if (!messages[i] || typeof messages[i] !== "object") continue;
    const content = messages[i].content || [];
    content.forEach((block, j) => {
      if (!block || typeof block !== "object") return;
      if (block.type === "image") candidates.push({ cls: 0, i, j, saving: IMAGE_TOKENS });
      else if (block.type === "tool_result" && Array.isArray(block.images) && block.images.length) {
        candidates.push({ cls: 0, i, j, saving: block.images.length * IMAGE_TOKENS, images: true });
      }
      if (block.type === "tool_result" && String(block.text || "").length > COMPACT_TOOL_RESULT_CHARS) {
        candidates.push({ cls: 1, i, j, saving: estimateTokens(block.text) - estimateTokens(compactDigest(block.text, 240)) });
      } else if (block.type === "text" && String(block.text || "").length > COMPACT_TEXT_CHARS) {
        candidates.push({ cls: 2, i, j, saving: estimateTokens(block.text) - estimateTokens(compactDigest(block.text, 600)) });
      } else if (block.type === "tool_use" && JSON.stringify(block.input ?? {}).length > COMPACT_TOOL_INPUT_CHARS) {
        candidates.push({ cls: 3, i, j, saving: estimateTokens(JSON.stringify(block.input ?? {})) });
      }
    });
  }
  candidates.sort((a, b) => a.cls - b.cls || a.i - b.i || a.j - b.j);
  let after = before;
  let applied = 0;
  for (const c of candidates) {
    if (after <= target) break;
    const block = messages[c.i].content[c.j];
    const blockBefore = canonicalBlockTokens(block);
    if (c.cls === 0 && c.images) {
      elided.images += block.images.length;
      block.text = (block.text ? block.text + "\n" : "") + "[compacted: " + block.images.length + " screenshot(s) elided]";
      block.images = [];
    } else if (c.cls === 0) {
      elided.images += 1;
      messages[c.i].content[c.j] = { type: "text", text: "[compacted: screenshot elided to fit the context budget]" };
    } else if (c.cls === 1) {
      elided.toolResults += 1;
      elided.chars += String(block.text || "").length;
      block.text = compactDigest(block.text, 240);
    } else if (c.cls === 2) {
      elided.texts += 1;
      elided.chars += String(block.text || "").length;
      block.text = compactDigest(block.text, 600);
    } else {
      elided.toolInputs += 1;
      block.input = shrinkToolInput(block.input ?? {}, elided);
    }
    after -= blockBefore - canonicalBlockTokens(messages[c.i].content[c.j]);
    applied++;
  }
  // Second pass: a long run of ordinary small reads/edits produces zero
  // first-pass candidates (every block under its class threshold) while
  // sitting far over target — compaction was a no-op and the turn dispatched
  // at ~2x the cap. Elide oldest blocks until target is met, but every
  // elision must strictly shrink the block: a digest is ~59 tokens, so
  // replacing a 41-58 token block with it made the request BIGGER
  // (measured 55,135 -> 63,049). Small blocks get a short placeholder.
  // The first user text (the task instruction) is never elided.
  if (after > target) {
    const firstUserIdx = messages.findIndex((m) => m?.role === "user"
      && (m.content || []).some((b) => b?.type === "text"));
    for (let i = 0; i < cutoff && after > target; i++) {
      if (!messages[i] || typeof messages[i] !== "object") continue;
      const content = messages[i].content || [];
      for (let j = 0; j < content.length && after > target; j++) {
        const block = content[j];
        if (!block || typeof block !== "object") continue;
        if (i === firstUserIdx && block.type === "text") continue;
        const blockBefore = canonicalBlockTokens(block);
        if (blockBefore <= 4) continue; // already a placeholder / trivial
        let replacement = null;
        if (block.type === "tool_result" || block.type === "text") {
          const keep = block.type === "tool_result" ? 120 : 200;
          const digest = compactDigest(block.text, keep);
          const text = estimateTokens(digest) < blockBefore ? digest : "[compacted]";
          replacement = { ...block, text, ...(block.type === "tool_result" ? { images: [] } : {}) };
        } else if (block.type === "tool_use") {
          const stats = { chars: 0 };
          let input = shrinkToolInput(block.input ?? {}, stats);
          if (canonicalBlockTokens({ ...block, input }) > 40) input = { _compacted: "tool input elided to fit the context budget" };
          replacement = { ...block, input };
          replacement._chars = stats.chars;
        } else if (block.type === "image") {
          replacement = { type: "text", text: "[compacted: screenshot elided to fit the context budget]" };
        } else continue;
        const saving = blockBefore - canonicalBlockTokens(replacement);
        if (saving <= 0) continue; // never grow the request
        if (block.type === "tool_result") {
          elided.toolResults += 1;
          elided.chars += String(block.text || "").length;
          if (Array.isArray(block.images) && block.images.length) elided.images += block.images.length;
        } else if (block.type === "text") {
          elided.texts += 1;
          elided.chars += String(block.text || "").length;
        } else if (block.type === "tool_use") {
          elided.toolInputs += 1;
          elided.chars += replacement._chars || 0;
          delete replacement._chars;
        } else if (block.type === "image") elided.images += 1;
        content[j] = replacement;
        after -= saving;
        applied++;
      }
    }
  }
  return { req: applied ? { ...req, messages } : req, compacted: applied > 0, before, after, target, budget: cap, elided };
}

/** Default hard per-turn cap (multi-context TURN_CAP): a turn is a working
 * set, not an archive dump. WINKIT_TURN_CAP_TOKENS overrides (clamped). */
export const TURN_CAP_TOKENS = 32_000;
export function turnCapTokens(env = process.env) {
  const n = Number(env && env.WINKIT_TURN_CAP_TOKENS);
  return Number.isFinite(n) && n > 0 ? Math.min(64_000, Math.max(1_000, Math.round(n))) : TURN_CAP_TOKENS;
}

/**
 * Token preflight, run before dispatch on every gateway turn:
 * 1. Proof/smoke runs (one short ask like "reply winkit cloud proof ok")
 *    must not pay the full harness overhead — measured 19,381 input tokens
 *    for a 39-token reply. They get a minimal system prompt, no tool
 *    schemas, and only the proof ask itself: harness-injected
 *    <system-reminder> context blocks are dropped (they alone measured
 *    3,158 / 3,233 real input tokens), the ask is preserved verbatim, and
 *    real user content alongside the ask is never dropped.
 * 2. Any turn estimated over the turn cap compacts old bulk toward the cap
 *    immediately (frequent small compaction), instead of waiting for 80%
 *    of a 128K-1M model window. System prompt and recent turns are never
 *    trimmed by compaction; if they alone exceed the cap the request still
 *    sends (overCap reported, never silently truncated).
 */
export function tokenPreflightCompact(req, { budget = DEFAULT_MAX_CONTEXT_TOKENS, keepRecent = COMPACT_DEFAULT_KEEP_RECENT, env = process.env } = {}) {
  const before = estimateCanonicalTokens(req);
  const cap = Math.min(normalizeMaxContextTokens(budget) ?? DEFAULT_MAX_CONTEXT_TOKENS, turnCapTokens(env));
  const messages = (req && req.messages) || [];
  const userTexts = messages.filter((m) => m.role === "user")
    .flatMap((m) => (m.content || []).filter((b) => b.type === "text").map((b) => String(b.text || "")));
  // The proof ask may not be the last text block: the harness injects
  // <system-reminder> context blocks (workspace instructions, git status,
  // date) before AND after the typed ask. Keeping messages verbatim left
  // that injected block on the wire — measured 3,158 / 3,233 real input
  // tokens after system+tools were already stripped. Find the ask itself;
  // every other block must be empty or harness-injected for the ask-only
  // strip, so real user content is never dropped.
  const isProofAsk = (t) => t.length > 0 && t.length <= 500
    && /\b(proof|smoke test|health ?check|ping)\b/i.test(t)
    && /\b(reply|say|respond|answer|ok)\b/i.test(t);
  const ask = [...userTexts].reverse().find(isProofAsk) || "";
  const hasToolBlocks = messages.some((m) => (m.content || []).some((b) => b.type === "tool_use" || b.type === "tool_result" || b.type === "image"));
  const otherTexts = messages.flatMap((m) => (m.content || []).filter((b) => b.type === "text").map((b) => String(b.text || "")))
    .filter((t) => t !== ask);
  const askOnly = otherTexts.every((t) => !t.trim() || t.includes("<system-reminder>"));
  const proofRun = messages.length <= 2 && !hasToolBlocks && ask.length > 0;
  if (proofRun && before > 1_000) {
    // toolChoice/thinking must go too: a named tool_choice with tools=[]
    // is rejected on the Anthropic wire, and a thinking budget inflates
    // max_tokens for a one-line reply.
    const minimal = { ...req, system: "You are Winkit. Reply concisely.", tools: [], toolChoice: undefined, thinking: undefined,
      ...(askOnly ? { messages: [{ role: "user", content: [{ type: "text", text: ask }] }] } : {}) };
    const after = estimateCanonicalTokens(minimal);
    return { req: minimal, compacted: true, before, after, target: cap, budget: cap,
      elided: { images: 0, toolResults: 0, texts: 0, toolInputs: 0, chars: 0 },
      preflight: { mode: "proof-minimal", cap, savedTokens: before - after, overCap: after > cap } };
  }
  if (before > cap) {
    const out = compactCanonicalRequest(req, { budget: cap, threshold: 1, keepRecent });
    return { ...out, preflight: { mode: "turn-cap", cap, savedTokens: before - out.after, overCap: out.after > cap } };
  }
  return { req, compacted: false, before, after: before, target: cap, budget: cap,
    elided: { images: 0, toolResults: 0, texts: 0, toolInputs: 0, chars: 0 },
    preflight: { mode: "none", cap, savedTokens: 0, overCap: false } };
}

/** True when an upstream failure means "prompt too long" (worth compact + one retry). */
export function isContextLengthError(status, text) {
  if (status !== 400 && status !== 413 && status !== 422) return false;
  const t = String(text || "");
  if (/max_tokens|max_completion_tokens/i.test(t) && !/context|prompt/i.test(t)) return false;
  return /context_length_exceeded|context length|maximum context|context window|prompt is too long|input is too long|input length|too many tokens|exceeds? (the )?(maximum )?(context|token)|token limit|request too large for model/i.test(t);
}

const SESSION_STATE_FILE = "session-state.md";
const FILE_PATH_RE = /(?:^|[\s"'`(])((?:\/workspace\/|\.\/)?[\w.-]+(?:\/[\w.-]+)+\.[a-z0-9]{1,8})\b/gi;

/** Extracts working-state facts (goal, asks, files, tools) from canonical history. Pure. */
export function sessionFacts(messages) {
  const userTexts = [];
  const assistantTexts = [];
  const files = new Set();
  const tools = {};
  for (const m of messages || []) {
    if (!m || typeof m !== "object") continue;
    for (const b of m.content || []) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text" && b.text && !b.text.startsWith("[compacted")) {
        (m.role === "assistant" ? assistantTexts : userTexts).push(String(b.text));
      } else if (b.type === "tool_use") {
        tools[b.name] = (tools[b.name] || 0) + 1;
        const input = b.input && typeof b.input === "object" ? b.input : {};
        for (const key of ["file_path", "path", "filename", "filePath"]) {
          if (typeof input[key] === "string" && input[key]) files.add(input[key]);
        }
        const cmd = typeof input.command === "string" ? input.command : "";
        for (const match of cmd.matchAll(FILE_PATH_RE)) files.add(match[1]);
      }
    }
  }
  const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  return {
    goal: clip(userTexts[0], 500),
    recentAsks: userTexts.slice(-5).map((t) => clip(t, 240)),
    lastAssistantNote: clip(assistantTexts[assistantTexts.length - 1], 400),
    files: [...files].slice(0, 40),
    tools,
    turns: (messages || []).length,
  };
}

/** Renders the rolling working-state summary persisted to .winkit/contexts/session-state.md. */
export function buildSessionStateSummary({ messages = [], before = 0, after = 0, budget = DEFAULT_MAX_CONTEXT_TOKENS, model = "", reason = "threshold", at = new Date().toISOString() } = {}) {
  const f = sessionFacts(messages);
  const toolLine = Object.entries(f.tools).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, c]) => n + " ×" + c).join(", ");
  const lines = [
    "# Session working state",
    "",
    "_Auto-maintained by Winkit context compaction (" + reason + ", " + at + "). Older bulky tool results and screenshots were elided from the live context; this file is the durable summary. Read it before re-deriving anything._",
    "",
    "- Context: ~" + before.toLocaleString("en-US") + " → ~" + after.toLocaleString("en-US") + " tokens (budget " + budget.toLocaleString("en-US") + (model ? ", model " + model : "") + ")",
    "- Messages so far: " + f.turns,
    "",
    "## Goal",
    f.goal || "(not captured)",
    "",
    "## Recent asks",
    ...(f.recentAsks.length ? f.recentAsks.map((a) => "- " + a) : ["- (none captured)"]),
    "",
    "## Files touched",
    ...(f.files.length ? f.files.map((p) => "- " + p) : ["- (none captured)"]),
    "",
    "## Tools used",
    toolLine || "(none captured)",
    "",
    "## Latest assistant note",
    f.lastAssistantNote || "(none captured)",
    "",
  ];
  return lines.join("\n");
}

/** Atomically writes the session-state summary where the winkit-contexts MCP will list it. */
export function writeSessionState(w, markdown) {
  const dir = path.join(w.work, CONTEXTS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, SESSION_STATE_FILE);
  atomicWrite(file, markdown);
  return file;
}

/** The workspace's active per-turn budget: stored contexts index, then runtime plan, then default. */
export function workspaceContextBudget(w) {
  if (!w) return DEFAULT_MAX_CONTEXT_TOKENS;
  const stored = readJsonFile(path.join(w.work, CONTEXTS_DIR, CONTEXT_INDEX_FILE));
  return normalizeMaxContextTokens(stored && stored.maxContextTokens) ?? resolveMaxContextTokens({}, w.runtimePlan);
}

/** Records per-turn context pressure on the workspace for daemonState/telemetry. */
function recordContextPressure(w, patch) {
  if (!w) return null;
  const prev = w.contextPressure || { budget: DEFAULT_MAX_CONTEXT_TOKENS, estimatedTokens: 0, usedPct: 0, lastInputTokens: 0, lastOutputTokens: 0, turns: 0, compactions: 0, lastCompactionAt: null, model: "" };
  const next = { ...prev, ...patch };
  next.usedPct = next.budget ? Math.round((next.estimatedTokens / next.budget) * 1000) / 10 : 0;
  w.contextPressure = next;
  return next;
}

/** Logs a compaction to the live run journal (activity stream) when a run is attached. */
function journalCompaction(w, info) {
  const runId = w && w.run && w.run.runId;
  const journal = runId ? journals.get(runId) : null;
  if (journal) journal.append({ type: "winkit", event: "context:compacted", ...info });
}

/** Sends an Anthropic Messages request through the routed upstream, failing over with cooldowns. */
export async function gatewayMessages(req, res, b, upstream, w) {
  const aerr = (status, message) => json(res, status, { type: "error", error: { type: status === 401 ? "authentication_error" : "api_error", message } });
  if (!upstream) return aerr(503, "no upstream configured");
  const routing = upstream.routing || null;
  if (w && routing) {
    const applied = applyModelCommand(w);
    if (applied && !applied.ok) console.error("model command rejected: " + applied.error);
    else if (applied && applied.ok) {
      // The agent may have switched to a model outside the plan or just added a provider key:
      // re-resolve candidates from the host profiles before ordering this request.
      try {
        const refreshed = resolveRoutingPlan({ strategy: routing.strategy, priority: routing.priority, fallback: routing.fallback, agentOverride: routing.agentOverride, health: routing.health, tiers: routing.tiers, role: routing.role, maxAttempts: routing.maxAttempts }, { tier: routing.tier, role: routing.role });
        if (refreshed) { routing.candidates = refreshed.candidates; routing.role = refreshed.role; routing.tiers = refreshed.tiers; routing.maxAttempts = refreshed.maxAttempts; }
      } catch (e) { logCatch("b1:aerr", e); }
    }
  }
  // Deliver any queued loop-guard nudges with this request, exactly once.
  if (w && Array.isArray(w.pendingNudges) && w.pendingNudges.length) {
    b = injectNudgesIntoMessages(b, w.pendingNudges);
    w.pendingNudges = [];
  }
  const canonicalBase = fromAnthropicRequest(b, upstream.maxTokens || MAX_TOKENS);
  const hasImages = requestHasImages(canonicalBase);
  const tier = (w && w.runtimePlan && w.runtimePlan.tier && w.runtimePlan.tier.model) || (routing && routing.tier) || null;
  let candidates = routing && Array.isArray(routing.candidates) && routing.candidates.length ? routing.candidates : [upstream];
  if (routing) candidates = orderGatewayCandidates(candidates, routing, Date.now(), hasImages);
  // A concrete third-party model requested by the harness (main agent or a sub-agent using
  // CLAUDE_CODE_SUBAGENT_MODEL) is served by the candidate that owns it, ahead of vision rerouting.
  if (candidates.some((c) => candidateMatchesRequested(canonicalBase.model, c))) {
    candidates = [...candidates.filter((c) => candidateMatchesRequested(canonicalBase.model, c)), ...candidates.filter((c) => !candidateMatchesRequested(canonicalBase.model, c))];
  }
  // Harness aliases for sub-agents: haiku-family requests use the configured sub-agent model.
  const harnessAliases = (w && w.secrets && w.secrets.harnessAliases) || null;
  const subAliasRequest = !!(harnessAliases && harnessAliases.sub && isClaudeModelAlias(canonicalBase.model) && /haiku/i.test(String(canonicalBase.model)));
  if (subAliasRequest) {
    const owns = (c) => sameModelForAlias(harnessAliases.sub, c) || (!harnessAliases.sub.profileId && candidateMatchesRequested(harnessAliases.sub.model, c));
    candidates = [...candidates.filter(owns), ...candidates.filter((c) => !owns(c))];
  }
  const ac = new AbortController();
  res.on("close", () => ac.abort());

  // Context budget: the user's maxContextTokens, capped by the smallest known candidate
  // context window so a failover target never receives a prompt it cannot hold.
  const compactCfg = compactionConfig();
  let budget = workspaceContextBudget(w);
  for (const cand of candidates) {
    const win = contextWindowForModel(cand.model || canonicalBase.model);
    if (win) budget = Math.min(budget, win);
  }
  const applyCompaction = (result, reason) => {
    if (!result.compacted) return result.req;
    const info = { reason, before: result.before, after: result.after, budget: result.budget, elided: result.elided };
    console.error("context compacted (" + reason + "): ~" + result.before + " -> ~" + result.after + " tokens (budget " + result.budget + ")");
    journalCompaction(w, info);
    if (w) {
      recordContextPressure(w, { compactions: (w.contextPressure ? w.contextPressure.compactions : 0) + 1, lastCompactionAt: new Date().toISOString() });
      try {
        writeSessionState(w, buildSessionStateSummary({ messages: canonicalBase.messages, before: result.before, after: result.after, budget: result.budget, model: (candidates[0] && candidates[0].model) || canonicalBase.model, reason }));
      } catch (e) { logCatch("b1:applyCompaction", e); }
    }
    return result.req;
  };
  let canonicalReq = canonicalBase;
  if (compactCfg.enabled) {
    const preflight = tokenPreflightCompact(canonicalReq, { budget, keepRecent: compactCfg.keepRecent });
    if (preflight.compacted) canonicalReq = applyCompaction(preflight, "token-preflight:" + preflight.preflight.mode);
    canonicalReq = applyCompaction(
      compactCanonicalRequest(canonicalReq, { budget, threshold: compactCfg.threshold, keepRecent: compactCfg.keepRecent }),
      "threshold",
    );
  }
  if (w) {
    recordContextPressure(w, {
      budget,
      estimatedTokens: estimateCanonicalTokens(canonicalReq),
      turns: (w.contextPressure ? w.contextPressure.turns : 0) + 1,
      model: (candidates[0] && candidates[0].model) || canonicalBase.model || "",
    });
  }

  const attempt = async (baseReq) => {
    let r = null;
    let adapter = null;
    let model = "";
    let protocol = "openai-chat";
    let last = null;
    const maxAttempts = Math.max(1, Math.min(8, Number(routing && routing.maxAttempts) || 5));
    for (const cand of candidates.slice(0, maxAttempts)) {
      protocol = cand.protocol || "openai-chat";
      adapter = gatewayAdapters[protocol] || gatewayAdapters["openai-chat"];
      const requestedModel = baseReq.model;
      let canonical = { ...baseReq, model: resolveUpstreamModel(requestedModel, cand, tier) };
      if (harnessAliases && harnessAliases.sub && isClaudeModelAlias(requestedModel) && /haiku/i.test(requestedModel)) {
        canonical = { ...baseReq, model: normalizeUpstreamModelId(candidateMatchesRequested(harnessAliases.sub.model, cand) || sameModelForAlias(harnessAliases.sub, cand) ? harnessAliases.sub.model : (cand.model || harnessAliases.sub.model), cand) };
      }
      if (!isVisionModel(canonical.model || cand.model)) canonical = stripImagesForTextModel(canonical, canonical.model || cand.model).req;
      const spec = adapter.buildRequest(canonical, cand, cand.sampling || null);
      const t0 = Date.now();
      // Per-attempt timeout covers time-to-headers only; cleared once headers arrive so
      // long streams are never cut. A header timeout is a retryable failover signal.
      const attemptAc = new AbortController();
      const onClientAbort = () => attemptAc.abort();
      if (ac.signal.aborted) attemptAc.abort();
      else ac.signal.addEventListener("abort", onClientAbort, { once: true });
      const headerTimer = setTimeout(() => attemptAc.abort(Object.assign(new Error("upstream header timeout"), { name: "TimeoutError" })), Math.max(1000, Number(process.env.WINKIT_GATEWAY_HEADER_TIMEOUT_MS) || 90_000));
      try {
        r = await fetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body), signal: attemptAc.signal });
      } catch (e) {
        clearTimeout(headerTimer);
        ac.signal.removeEventListener("abort", onClientAbort);
        if (ac.signal.aborted) return { aborted: true, r: null, adapter, model, protocol, last };
        if (routing) recordRouteOutcome(routing.health, routeKey(cand), { ok: false, latencyMs: Date.now() - t0 });
        last = { status: 502, text: String(e) };
        r = null;
        continue;
      }
      clearTimeout(headerTimer);
      ac.signal.removeEventListener("abort", onClientAbort);
      if (r.ok) {
        if (routing) recordRouteOutcome(routing.health, routeKey(cand), { ok: true, latencyMs: Date.now() - t0 });
        model = cand.model || canonical.model;
        if (w) w.activeRoute = { profileId: cand.profileId || null, provider: cand.providerId || cand.label || providerLabelFromBaseUrl(cand.baseUrl), model };
        break;
      }
      const text = (await readProviderBodyCapped(r, PROVIDER_ERROR_BODY_BYTES).then((c) => c.text, () => "")).slice(0, 2000);
      const ra = Number(r.headers.get("retry-after"));
      if (routing) recordRouteOutcome(routing.health, routeKey(cand), { ok: false, status: r.status, retryAfterMs: ra > 0 ? ra * 1000 : undefined, latencyMs: Date.now() - t0 });
      last = { status: r.status, text };
      r = null;
      // Credential, rate-limit and upstream failures fail over; real client errors surface immediately.
      // Model-id rejections (invalid/unknown model, 404) also fail over so one bad route cannot kill the turn.
      const modelRejected = (last.status === 400 || last.status === 404 || last.status === 422) && /invalid[_ ]model|model.*(not found|does not exist|not exist|unknown|invalid)|unknown model|no such model|not a valid model/i.test(last.text || "");
      if (!(last.status === 401 || last.status === 403 || last.status === 429 || last.status >= 500 || modelRejected)) break;
    }
    return { r, adapter, model, protocol, last };
  };

  let { r, adapter, model, protocol, last, aborted: attemptAborted } = await attempt(canonicalReq);
  if (attemptAborted) return;
  // Reactive recovery: prompt-too-long from the upstream -> aggressive compaction + one retry.
  if (!r && compactCfg.enabled && last && isContextLengthError(last.status, last.text)) {
    const recovered = compactCanonicalRequest(canonicalReq, { budget: Math.min(budget, turnCapTokens()), keepRecent: compactCfg.keepRecent, aggressive: true });
    if (recovered.compacted) {
      const retryReq = applyCompaction(recovered, "context-length-retry");
      if (w) recordContextPressure(w, { estimatedTokens: recovered.after });
      ({ r, adapter, model, protocol, last, aborted: attemptAborted } = await attempt(retryReq));
      if (attemptAborted) return;
    }
  }
  if (w && routing) {
    try { writeModelsSnapshot(w, routing); } catch (e) { logCatch("b1:modelRejected", e); }
  }
  if (!r) return aerr(last && last.status === 401 ? 401 : (last && last.status) || 502, (last && last.text) || "all provider routes failed");

  // Direct Anthropic pass-through keeps native thinking signatures intact.
  // Streaming-body idle bound (mirror of server): header timer clears at
  // headers, so a mid-body provider stall would wedge the turn forever.
  // WINKIT_GATEWAY_STREAM_IDLE_MS=0 disables; reset on every chunk.
  // Shared arm: ref'd timer + single gatewayBodyIdleMs() env parsing.
  const armStreamIdle = armGatewayStreamIdle;

  if (protocol === "anthropic") {
    const out = {};
    r.headers.forEach((v, k) => { if (!HOP_HEADERS.has(k) || k === "content-type") out[k] = v; });
    delete out["content-encoding"];
    delete out["content-length"];
    res.writeHead(r.status, out);
    if (!r.body) return res.end();
    const passRec = { res, frame: false, endResponse: false, dispose: () => { liveSseResponses.delete(passRec); try { r.body?.cancel()?.catch?.(() => {}); } catch {} } };
    liveSseResponses.add(passRec);
    res.once("finish", () => liveSseResponses.delete(passRec));
    // Disconnect + mid-body stall must cancel the upstream read (header
    // timer is cleared at headers); otherwise the turn wedges forever.
    const onClose = () => { try { r.body?.cancel()?.catch?.((e) => logCatch("gateway:stream-cancel", e)); } catch (e) { logCatch("gateway:stream-cancel", e); } };
    res.on("close", onClose);
    const idle = armStreamIdle(onClose);
    try { for await (const c of r.body) { idle.reset(); if (!(await writeGatewayChunk(res, c))) break; } } catch (e) { logCatch("b1:modelRejected", e); }
    idle.clear();
    res.removeListener?.("close", onClose);
    return res.end();
  }

  if (!b.stream) {
    const capped = await readProviderBodyCapped(r, PROVIDER_COMPLETION_BODY_BYTES).then((c) => c, () => null);
    if (!capped || capped.truncated) return aerr(502, safeFailure(502));
    const j = safeJson(capped.text) || {};
    const msg = canonicalToAnthropicMessage(adapter.parseResponse(j), model);
    if (w && msg.usage) recordContextPressure(w, { lastInputTokens: msg.usage.input_tokens || 0, lastOutputTokens: msg.usage.output_tokens || 0, model });
    return json(res, msg.type === "error" ? 502 : 200, msg);
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const enc = createAnthropicSSEEncoder(model);
  const parser = adapter.parser();
  let clientGone = false;
  let aborted = false;
  const write = async (events) => { if (clientGone) return; for (const e of events) { if (!(await writeGatewayChunk(res, "event: " + e.event + "\ndata: " + JSON.stringify(e.data) + "\n\n"))) { clientGone = true; aborted = true; reader.cancel().catch((e) => logCatch("gateway:stream-cancel", e)); return; } } };
  const reader = r.body.getReader();
  const gwRec = { res, frame: false, endResponse: false, dispose: () => { liveSseResponses.delete(gwRec); reader.cancel().catch((e) => logCatch("gateway:stream-cancel", e)); } };
  liveSseResponses.add(gwRec);
  res.once("finish", () => liveSseResponses.delete(gwRec));
  let stalled = false;
  const idle = armStreamIdle(() => { stalled = true; reader.cancel().catch((e) => logCatch("gateway:stream-cancel", e)); });
  const onClose = () => { reader.cancel().catch((e) => logCatch("gateway:stream-cancel", e)); };
  res.on("close", onClose);
  const dec = new TextDecoder();
  let buf = "";
  const line = async (l) => {
    const s = l.trim();
    if (aborted) return;
    // Some providers send bare JSON error objects instead of `data:` frames.
    const payload = s.startsWith("data:") ? s.slice(5).trim() : s.startsWith("{") ? s : "";
    if (!payload) return;
    const events = parser.push(payload);
    if (w) for (const ev of events) {
      if (ev.type === "usage" || ev.type === "start") {
        recordContextPressure(w, {
          ...(ev.inputTokens ? { lastInputTokens: ev.inputTokens } : {}),
          ...(ev.outputTokens ? { lastOutputTokens: ev.outputTokens } : {}),
          model,
        });
      }
    }
    await write(enc.push(events));
    if (enc.errored) aborted = true;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (stalled) throw new Error("provider stream idle timeout");
      if (done || aborted) break;
      idle.reset();
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { await line(buf.slice(0, i)); buf = buf.slice(i + 1); if (aborted) break; }
    }
    if (aborted) {
      try { await reader.cancel(); } catch (e) { logCatch("b1:line", e); }
      return res.end();
    }
    if (buf.trim()) await line(buf);
    if (aborted) return res.end();
    await write(enc.push(parser.end()));
  } catch (e) {
    aborted = true;
    if (!ac.signal.aborted) res.write("event: error\ndata: " + JSON.stringify({ type: "error", error: { type: "api_error", message: String(e) } }) + "\n\n");
  } finally {
    idle.clear();
    res.removeListener?.("close", onClose);
  }
  if (!aborted && !enc.errored) await write(enc.end());
  res.end();
}

/* ───────────────────── Anthropic → OpenAI translation ───────────────────── */

const rid = () => crypto.randomBytes(12).toString("hex");
const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
async function readJsonBody(req, limit = 64 * 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new HttpError(413, "request too large");
    chunks.push(c);
  }
  return safeJson(Buffer.concat(chunks).toString("utf8")) || {};
}

/** Translator traffic arriving from a workspace VM through its secret proxy. */
async function handleTranslatorRequest(req, res, subPath, w) {
  const up = w.secrets && w.secrets.translator;
  const aerr = (status, message) => json(res, status, { type: "error", error: { type: "api_error", message } });
  // Claude Code appends query parameters (?beta=true) to /v1/messages; route on the path only.
  const routePath = String(subPath || "/").split("?")[0];
  if (routePath === "/v1/messages/count_tokens" && req.method === "POST") {
    const b = await readJsonBody(req);
    return json(res, 200, { input_tokens: Math.ceil(JSON.stringify(b).length / 4) });
  }
  if (routePath !== "/v1/messages" || req.method !== "POST") return aerr(404, "not found");
  if (!up) return aerr(503, "no upstream configured");
  return gatewayMessages(req, res, await readJsonBody(req), up, w);
}

/* ───────────────────────── http server ───────────────────────── */

function json(res, status, body, headers = {}) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}
export const MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024;
const readBody = (req, limit = MAX_REQUEST_BODY_BYTES) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on("data", (c) => { n += c.length; if (n > limit) { reject(new HttpError(413, "request too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

function bearer(req) {
  const h = String(req.headers.authorization || "");
  if (/^Bearer /i.test(h)) return h.slice(7).trim();
  const k = req.headers["x-api-key"];
  return typeof k === "string" ? k.trim() : "";
}

/**
 * Authenticates a browser request. Accepts a scoped session token (Bearer or cookie) and, for
 * backwards compatibility with manual pairing, the persistent operator token from ~/.winkit/token.
 */
export function authenticate(req) {
  // This daemon never mints admin sessions and has no admin routes or
  // admin-auth revalidation (the server daemon re-checks scope:"admin"
  // against auth.json on every request so rotation/demotion revokes
  // immediately). A foreign admin/unknown-scope record in the shared
  // sessions.json must therefore fail closed here instead of granting
  // unbound host-operator authority for its full TTL. Reject without
  // revoking: the record belongs to the server daemon, and dropping it
  // would erase it from the shared file on the next save.
  const sessionAuth = (kind, token) => {
    const s = sessions.verify(token);
    if (!s || s.scope !== "workspace") return null;
    return { kind, scope: s.scope, digest: s.digest, namespace: s.namespace || null };
  };
  const token = bearer(req);
  if (token) {
    const auth = sessionAuth("session", token);
    if (auth) return auth;
    if (safeEqual(token, TOKEN)) return { kind: "operator", scope: "workspace", digest: sha256("operator:" + TOKEN), namespace: null };
    return null;
  }
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (cookie) return sessionAuth("cookie", cookie);
  return null;
}

function workspaceFrom(req, url, body, auth = null) {
  const id = (body && body.workspaceId) || url.searchParams.get("workspace") || req.headers["x-winkit-workspace"] || DEFAULT_WORKSPACE;
  if (!isValidWorkspaceId(id)) throw new HttpError(400, "invalid workspace id");
  if (auth && !namespaceAllows(auth.namespace, id)) throw new HttpError(403, "workspace is not part of this session");
  return ws(id);
}

/** Workspace a session is bound to at pairing time (header or body), or null for an unbound local session. */
function pairWorkspace(req, body) {
  const raw = (body && body.workspaceId) ?? req.headers["x-winkit-workspace"];
  if (raw === undefined || raw === null || raw === "") return null;
  if (!isValidWorkspaceId(raw)) throw new HttpError(400, "invalid workspace id");
  return raw;
}

function requestIsSecure(req) {
  return !!req.socket.encrypted || String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
}

async function handlePair(req, res) {
  const ip = clientAddressForRateLimit(req);
  const rl = pairLimiter.hit(ip);
  if (!rl.ok) return json(res, 429, { error: "too many pairing attempts" }, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
  const body = safeJson(await readBody(req, 16 * 1024)) || {};
  const code = typeof body.code === "string" ? body.code.trim() : "";
  // Validate the request shape BEFORE redeeming: a valid one-time code must not
  // be burned by a malformed request (invalid workspace id -> 400, retry works).
  const namespace = pairWorkspace(req, body);
  let method = null;
  // Operator token is an explicit alternate credential: check it FIRST so a
  // manual operator pairing never burns the one-time pairing code's failure
  // budget (5 wrong-looking attempts would otherwise revoke the real code).
  if (code && safeEqual(code, TOKEN)) method = "operator-token";
  let redeemed = null;
  if (!method) {
    redeemed = pairing.redeem(code);
    if (redeemed.ok) method = "code";
  }
  if (!method) {
    if (!pairing.active && !redeemed.revoked) issuePairingCode("previous code expired or was used");
    return json(res, 401, { error: redeemed.reason || "invalid pairing code", revoked: !!redeemed.revoked });
  }
  const s = sessions.create({ scope: "workspace", label: String(req.headers.origin || "local"), namespace });
  const secure = requestIsSecure(req);
  const origin = req.headers.origin ? originOf(req.headers.origin) : null;
  const crossSite = !!origin && origin.replace(/^https?:\/\//, "") !== req.headers.host;
  res.setHeader("set-cookie", sessionCookie(s.token, { secure, crossSite }));
  return json(res, 200, { token: s.token, scope: s.scope, expiresAt: s.expiresAt, method });
}

/* ───────────── host-local auto-pair secret (same-machine Next.js dev server only) ───────────── */

export const LOCAL_PAIR_FILE = "local-pair";

/**
 * Writes a host-only secret to ~/.winkit/local-pair (mode 0600). A Next.js server running as the
 * same OS user on this machine can read it and exchange it at POST /auth/local-pair for a scoped
 * session token, so the browser never needs the printed one-time pairing code in local dev.
 * Browsers and remote hosts cannot read this file, and the exchange only accepts loopback peers.
 */
function writeLocalPairSecret() {
  const file = path.join(HOME, LOCAL_PAIR_FILE);
  const secret = randomToken(32);
  try {
    try {
      const st = fs.lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) fs.rmSync(file, { force: true });
    } catch (e) { logCatch("b1:writeLocalPairSecret", e); }
    atomicWrite(file, secret + "\n");
    fs.chmodSync(file, 0o600);
    localPairSecret = secret;
  } catch (e) {
    localPairSecret = "";
    console.error("  could not write local auto-pair secret: " + String(e && e.message ? e.message : e));
  }
  const cleanup = () => {
    try {
      if (localPairSecret && fs.readFileSync(file, "utf8").trim() === localPairSecret) fs.rmSync(file, { force: true });
    } catch (e) { logCatch("b1:cleanup", e); }
  };
  process.once("exit", cleanup);
  let shuttingDown = false;
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      if (shuttingDown) process.exit(1);
      shuttingDown = true;
      console.log("\n  winkit: " + sig + " received — draining (5s grace)");
      for (const w of workspaces.values()) {
        try { if (w.run) stopRun(w); } catch (e) { logCatch("b1:shutdown-stopRun", e); }
        try { stopAutonomous(w); } catch (e) { logCatch("b1:shutdown-stopAutonomous", e); }
      }
      const force = setTimeout(() => { console.log("  winkit: drain grace expired — force exit"); process.exit(0); }, 5000);
      force.unref?.();
      for (const sseRec of [...liveSseResponses]) {
        if (sseRec.frame !== false) { try { sseRec.res.write('event: shutdown\ndata: {"reason":"daemon draining"}\n\n'); } catch {} }
        try { sseRec.dispose(); } catch {}
        if (sseRec.endResponse !== false) { try { sseRec.res.end(); } catch {} }
      }
      liveSseResponses.clear();
      for (const sock of [...liveUpgradeSockets]) { try { sock.end(); } catch {} }
      liveUpgradeSockets.clear();
      const reapIdle = setInterval(() => { try { server.closeIdleConnections?.(); } catch {} }, 100);
      reapIdle.unref?.();
      try {
        server.close(() => { clearInterval(reapIdle); clearTimeout(force); process.exit(0); });
        server.closeIdleConnections?.();
      } catch { process.exit(0); }
    });
  }
}

let localPairSecret = "";

export function isLoopbackAddress(addr) {
  const a = String(addr || "").toLowerCase();
  return a === "::1" || a === "127.0.0.1" || a.startsWith("127.") || /^::ffff:127\./.test(a);
}

async function handleLocalPair(req, res) {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return json(res, 403, { error: "local auto-pair is only available on loopback" });
  const ip = req.socket.remoteAddress || "unknown";
  const rl = pairLimiter.hit("local:" + ip);
  if (!rl.ok) return json(res, 429, { error: "too many pairing attempts" }, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
  const body = safeJson(await readBody(req, 16 * 1024)) || {};
  const secret = typeof body.secret === "string" ? body.secret.trim() : "";
  if (!localPairSecret || !safeEqual(secret, localPairSecret)) return json(res, 401, { error: "invalid local auto-pair secret" });
  const s = sessions.create({ scope: "workspace", label: "local-auto-pair", namespace: pairWorkspace(req, body) });
  return json(res, 200, { token: s.token, scope: s.scope, expiresAt: s.expiresAt, method: "local-auto-pair" });
}

let lastPairLink = "";
function issuePairingCode(reason) {
  const { code } = pairing.issue();
  lastPairLink = APP.replace(/\/+$/, "") + "/#pair=" + code;
  const mins = Math.round(PAIR_TTL_MS / MINUTE);
  console.log("\n  pairing code" + (reason ? " (" + reason + ")" : "") + ", valid " + mins + " min, one use:\n\n  " + lastPairLink + "\n");
  if (!NO_OPEN && !reason) {
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
    try { spawn(opener, [lastPairLink], { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch (e) { logCatch("b1:issuePairingCode", e); }
  }
}

function ndjsonStart(res) {
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache", "x-accel-buffering": "no" });
  return (o) => { if (!res.writableEnded) res.write(JSON.stringify(o) + "\n"); };
}

async function lifecycleRoute(w, res, fn) {
  const send = ndjsonStart(res);
  try {
    await vmLock.run(w.id, () => fn(send));
  } catch (e) {
    const message = e instanceof HttpError ? e.message : String(e && e.message ? e.message : e);
    send({ type: "error", message, status: e instanceof HttpError ? e.status : 500 });
  } finally {
    w.busy = "";
    res.end();
  }
}

function daemonState(w) {
  const vm = w.busy === "build" ? "building" : w.vm;
  return {
    t: Date.now(),
    version: VERSION,
    workspaceId: w.id,
    docker: state.docker,
    dockerError: state.dockerError,
    image: state.image,
    vm,
    build: w.build,
    running: !!w.run,
    activeRunId: w.run ? w.run.runId : null,
    screen: null,
    vnc: { proxy: "/workspaces/" + w.id + "/vnc", ticketEndpoint: "/workspaces/" + w.id + "/vnc/ticket" },
    host: { platform: os.platform(), arch: os.arch(), model: (os.cpus()[0] || {}).model || "", cores: os.cpus().length, ...state.host },
    vmStats: { ...w.stats, cpus: w.cpus },
    diskQuota: w.diskQuota ? { diskGb: w.diskQuota.diskGb, usedBytes: w.diskQuota.usedBytes, usedPct: w.diskQuota.usedPct, exceeded: w.diskQuota.exceeded, paused: !!w.quotaPaused } : { diskGb: diskCapFor(w) },
    compute: { applied: publicApplied(w), capabilities: publicCapabilities(w.applied ? w.applied.request : {}) },
    recommendedCompute: (() => { const r = computeRecommendedResources(); return { cpus: r.cpus, memGb: r.memGb, diskGb: r.diskGb, hostCores: r.hostCores, hostMemGb: r.hostMemGb, reason: r.reason }; })(),
    vmPresets: vmPresetChoices(),
    dockerRuntime: dockerRuntimeState(),
    pool: poolStatus(),
    context: w.contextPressure || null,
    hosted: hostedSlotStatus(process.env, workspaces.values(), hostedClaims, w.id),
    idle: { idleMs: Date.now() - w.lastActivity, pauseAfterMs: IDLE_PAUSE_MS, stopAfterMs: IDLE_STOP_MS },
    autonomous: autonomousStatus(w),
    verify: verifyStatus(w),
    legacyContainer: !!w.legacyPresent && w.vm === "off",
  };
}

/* ───────────────────────── 07: VNC ticket proxy ───────────────────────── */

/**
 * VNC viewer base path derived from the page URL. The viewer may be served under a reverse-proxy
 * prefix (hosted VPS: /api/compute/vps/workspaces/<id>/vnc/view), so the prefix is preserved.
 */
export function viewerBase(pathname) {
  const p = String(pathname || "");
  const m = p.match(/^(.*)\/view\/?$/);
  return (m ? m[1] : p.replace(/\/+$/, "")) || "/";
}

/**
 * Secret proxy TCP port for the VM bridge. The port persisted in the workspace run dir wins over
 * the container's WINKIT_SECRET_PROXY_PORT env, which goes stale when the daemon restarts and the
 * proxy binds a new port (macOS/Windows TCP transport).
 */
export function proxyPortFrom(runDir, env = process.env) {
  try {
    const p = Number(fs.readFileSync(String(runDir).replace(/\/+$/, "") + "/secret-proxy.port", "utf8").trim());
    if (Number.isInteger(p) && p > 0 && p < 65536) return p;
  } catch (e) { logCatch("b2:proxyPortFrom", e); }
  const e = Number(env && env.WINKIT_SECRET_PROXY_PORT);
  return Number.isInteger(e) && e > 0 && e < 65536 ? e : 0;
}

const VIEWER_HTML = (base, ticket, password) => String.raw`<!doctype html><html><head><meta charset="utf-8"><style>html,body,#s{margin:0;width:100%;height:100%;background:#07090d;overflow:hidden}#s{display:flex;align-items:center;justify-content:center}#s canvas{max-width:100%;max-height:100%}</style></head><body><div id="s"></div>
<script type="module">
import RFB from "./core/rfb.js";
const base = (${viewerBase.toString()})(location.pathname) || ${JSON.stringify(base)};
const ticket = ${JSON.stringify(ticket)};
const password = ${JSON.stringify(password)};
const wsUrl = (t) => (location.protocol === "https:" ? "wss" : "ws") + "://" + location.host + base + "?ticket=" + encodeURIComponent(t);
let tries = 0;
async function freshTicket() {
  try {
    const r = await fetch(base + "/ticket", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" });
    if (r.ok) return (await r.json()).ticket;
  } catch (e) {}
  return null;
}
function connect(t) {
  const rfb = new RFB(document.getElementById("s"), wsUrl(t), { credentials: { password } });
  // Fill the VM frame: ask Xtigervnc (randr) to resize the remote desktop to the iframe size, and
  // scale as a fallback when the server cannot resize.
  rfb.scaleViewport = true;
  rfb.resizeSession = true;
  rfb.clipViewport = false;
  rfb.background = "#07090d";
  let connected = false;
  rfb.addEventListener("connect", () => { connected = true; tries = 0; parent.postMessage("winkit:connected", "*"); });
  rfb.addEventListener("disconnect", () => {
    parent.postMessage("winkit:disconnected", "*");
    if (!connected || tries >= 5) return;
    tries++;
    setTimeout(async () => { const n = await freshTicket(); if (n) connect(n); else parent.postMessage("winkit:ticket-required", "*"); }, 1500);
  });
}
if (ticket) connect(ticket);
</script></body></html>`;

function vncRoute(pathname) {
  const m = pathname.match(/^\/workspaces\/([^/]+)\/vnc(?:\/(.*))?$/);
  if (!m) return null;
  return { id: m[1], rest: m[2] || "" };
}

async function proxyStatic(w, rest, res) {
  if (!w.vncHostPort) {
    const ins = await inspectContainer(w.name);
    w.vncHostPort = ins.hostPort || 0;
  }
  if (!w.vncHostPort) return json(res, 503, { error: "vm display unavailable" });
  const clean = sanitizeProxyPath("/" + rest);
  if (clean === null) return json(res, 400, { error: "invalid path" });
  try {
    const r = await fetch("http://127.0.0.1:" + w.vncHostPort + clean, { redirect: "manual", signal: AbortSignal.timeout(10000) });
    const headers = { "content-type": r.headers.get("content-type") || "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff" };
    res.writeHead(r.status, headers);
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch {
    json(res, 502, { error: "vm display unreachable" });
  }
}

function issueTicket(w, auth) {
  touch(w);
  const t = tickets.issue(w.id, auth ? auth.digest : "");
  return { ...t, url: "/workspaces/" + w.id + "/vnc/view?ticket=" + encodeURIComponent(t.ticket), ttlMs: TICKET_TTL_MS };
}

function rejectUpgrade(socket, status, message) {
  try {
    socket.write("HTTP/1.1 " + status + " " + message + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  } catch (e) { logCatch("b1:rejectUpgrade", e); }
  socket.destroy();
}

async function handleUpgrade(req, socket, head) {
  const url = new URL(req.url || "/", "http://x");
  // Live-preview HMR: ticket-gated relay to a dev server inside the VM. The sandboxed
  // preview iframe has an opaque origin (Origin: null on its WebSocket upgrade), so
  // preview ws routes opt into accepting it; the ticket check inside
  // handlePreviewUpgrade still gates the relay. Every other route keeps rejecting it.
  const preview = previewRoute(url.pathname);
  const check = validateRequest(policy, req, { websocket: true, allowOpaqueOrigin: preview?.kind === "ws" });
  if (!check.ok) return rejectUpgrade(socket, check.status, "Forbidden");
  if (preview && preview.kind === "ws") return handlePreviewUpgrade(req, socket, head, preview, url);
  const route = vncRoute(url.pathname);
  if (!route || route.rest !== "" || !isValidWorkspaceId(route.id)) return rejectUpgrade(socket, 404, "Not Found");
  if (!tickets.consume(url.searchParams.get("ticket"), route.id)) return rejectUpgrade(socket, 401, "Unauthorized");
  const w = ws(route.id);
  if (!w.vncHostPort) {
    const ins = await inspectContainer(w.name);
    w.vncHostPort = ins.hostPort || 0;
  }
  if (!w.vncHostPort) return rejectUpgrade(socket, 503, "Unavailable");
  await ensureAwake(w);
  liveUpgradeSockets.add(socket);
  socket.on("close", () => liveUpgradeSockets.delete(socket));

  const upstream = net.connect(w.vncHostPort, "127.0.0.1");
  upstream.setNoDelay(true);
  socket.setNoDelay(true);
  const fail = () => { upstream.destroy(); socket.destroy(); };
  upstream.on("error", fail);
  socket.on("error", fail);
  upstream.on("connect", () => {
    const lines = ["GET /websockify HTTP/1.1"];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const lk = k.toLowerCase();
      if (lk === "host" || lk === "origin" || lk === "cookie" || lk === "authorization") continue;
      if (/[\r\n]/.test(k) || /[\r\n]/.test(String(req.rawHeaders[i + 1]))) continue;
      lines.push(k + ": " + req.rawHeaders[i + 1]);
    }
    lines.push("Host: 127.0.0.1:" + w.vncHostPort);
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const touchBoth = () => touch(w);
  socket.on("data", touchBoth);
  upstream.on("data", touchBoth);
  socket.on("close", () => upstream.destroy());
  upstream.on("close", () => socket.destroy());
}

/* ───────────────────────── live preview proxy (dev-server bridge) ─────────────────────────
 * Real port detection + reverse proxy for dev servers running inside the
 * workspace VM. The browser never talks to the daemon directly for HTTP
 * preview traffic (same-origin /api/preview/* on the app server does, with
 * its own owner auth + HTML injection); the daemon is the transport that can
 * actually reach the container and stream WebSocket/HMR upgrades.
 *
 * Reachability: dev-server ports are not published on the host and container
 * IPs are not routable on Docker Desktop/Colima, so traffic rides a fixed
 * in-VM TCP relay over `docker exec -i` stdio (argv-only, target always
 * 127.0.0.1:<port> inside the caller's own container). That is a real byte
 * stream, so HTTP and WebSocket upgrades pass through unmodified.
 *
 * SSRF boundaries (mirrored in src/lib/preview.ts — keep the two in sync):
 * previewable ports only (>= 1024, infra ports excluded), the port must be
 * LISTENing in that workspace's container at request time (re-detected),
 * paths are sanitized with traversal refused, and no host is ever taken
 * from user input. HTTP routes require normal daemon auth + namespace
 * scoping; the WS upgrade (browsers cannot send Authorization) requires a
 * short-lived ticket scoped to one workspace + port, like the VNC ticket
 * but multi-use within its TTL so HMR reconnects keep working.
 */

export const PREVIEW_INFRA_PORTS = new Set([5900, 6080, 9222, 8787, 22, 53]);
export const PREVIEW_KNOWN_PORTS = {
  3000: "Next.js / Node",
  3001: "Node",
  4173: "Vite preview",
  4200: "Angular",
  4321: "Astro",
  5000: "Flask / Node",
  5173: "Vite",
  5174: "Vite",
  8000: "Python / Django",
  8080: "HTTP server",
  8888: "Jupyter",
  9000: "PHP / Node",
};
export const PREVIEW_TICKET_TTL_MS = 10 * MINUTE;
const PREVIEW_PORT_CACHE_MS = 3000;
const PREVIEW_MAX_REQUEST_BYTES = 25 * 1024 * 1024;

export function isPreviewablePort(port) {
  return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535 && !PREVIEW_INFRA_PORTS.has(port);
}

/** Parses /proc/net/tcp{,6} contents; returns sorted LISTENing ports. */
export function parseListeningPorts(procNetTcp) {
  const ports = new Set();
  for (const line of String(procNetTcp || "").split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[3] !== "0A") continue;
    const local = cols[1] || "";
    const hex = local.slice(local.lastIndexOf(":") + 1);
    if (!/^[0-9A-Fa-f]{1,4}$/.test(hex)) continue;
    const port = parseInt(hex, 16);
    if (port > 0 && port <= 65535) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

/** Filters listening ports to previewable dev servers, known frameworks first. */
export function detectDevPorts(listening) {
  const usable = [...new Set(listening)].filter(isPreviewablePort);
  const known = usable.filter((p) => p in PREVIEW_KNOWN_PORTS).sort((a, b) => a - b);
  const rest = usable.filter((p) => !(p in PREVIEW_KNOWN_PORTS)).sort((a, b) => a - b);
  return [...known, ...rest].map((port) => ({
    port,
    label: PREVIEW_KNOWN_PORTS[port] ?? `port ${port}`,
    known: port in PREVIEW_KNOWN_PORTS,
  }));
}

/**
 * Parses preview routes:
 *   /workspaces/:id/preview/ports
 *   /workspaces/:id/preview/ticket
 *   /workspaces/:id/preview/proxy/:port/<path...>
 *   /workspaces/:id/preview/ws/:port/<path...>   (WebSocket upgrade)
 * Returns { id, kind, port?, rest } or null. Port validity is checked by
 * validatePreviewTarget, not here, so callers can answer 404 uniformly.
 */
export function previewRoute(pathname) {
  const m = String(pathname || "").match(/^\/workspaces\/([^/]+)\/preview\/(ports|ticket|proxy|ws)(?:\/([^/]+))?(\/.*)?$/);
  if (!m) return null;
  const [, id, kind, portRaw, rest] = m;
  if (kind === "ports" || kind === "ticket") {
    if (portRaw !== undefined || rest !== undefined) return null;
    return { id, kind };
  }
  if (portRaw === undefined) return null;
  return { id, kind, port: portRaw, rest: rest || "/" };
}

/**
 * Validates a preview proxy/WS target against the detected listening set.
 * `rawPath` is the still-encoded path after /proxy/:port (or /ws/:port);
 * the returned path is decoded, traversal-free, and re-encoded once.
 */
export function validatePreviewTarget(portRaw, rawPath, detected) {
  const port = typeof portRaw === "string" && /^\d{1,5}$/.test(portRaw) ? Number(portRaw)
    : typeof portRaw === "number" ? portRaw : NaN;
  if (!isPreviewablePort(port)) return null;
  if (detected && !detected.includes(port)) return null;
  // Encoded separators/traversal are refused outright (sanitizeProxyPath
  // would decode %2f into a real separator; preview paths never need them).
  if (/[\\\0]/.test(String(rawPath || "")) || /%2e|%2f|%5c|%00/i.test(String(rawPath || ""))) return null;
  const clean = sanitizeProxyPath(rawPath || "/");
  if (clean === null) return null;
  const path = clean.split("/").map((seg) => encodeURIComponent(seg)).join("/") || "/";
  return { port, path };
}

/**
 * Short-lived preview WS tickets, scoped to one workspace + port. Unlike the
 * single-use VNC ticket these are multi-use within their TTL: HMR clients
 * reconnect freely, and the ticket only ever reaches one already-listening
 * dev-server port inside that workspace's VM.
 */
export class PreviewTicketStore {
  constructor({ ttlMs = PREVIEW_TICKET_TTL_MS, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.tickets = new Map();
  }
  issue(workspaceId, port) {
    this.sweep();
    const ticket = randomToken(24);
    const expiresAt = this.now() + this.ttlMs;
    this.tickets.set(sha256(ticket), { workspaceId, port, expiresAt });
    return { ticket, expiresAt, ttlMs: this.ttlMs };
  }
  /** True only for a live ticket bound to exactly this workspace + port. */
  check(ticket, workspaceId, port) {
    if (typeof ticket !== "string" || !ticket) return false;
    const t = this.tickets.get(sha256(ticket));
    return !!t && t.workspaceId === workspaceId && t.port === port && t.expiresAt > this.now();
  }
  sweep() {
    const t = this.now();
    for (const [k, v] of this.tickets) if (v.expiresAt <= t) this.tickets.delete(k);
  }
}
const previewTickets = new PreviewTicketStore();

/**
 * Fixed in-VM TCP relay: argv = port. Connects to 127.0.0.1:<port> inside
 * the container and copies bytes stdin->socket / socket->stdout until either
 * side closes. No shell, no user-controlled code or host.
 */
export const PREVIEW_RELAY_PY = `
import socket, sys, selectors
port = int(sys.argv[1])
sock = socket.create_connection(("127.0.0.1", port), timeout=10)
sock.setblocking(False)
sel = selectors.DefaultSelector()
sel.register(sys.stdin.buffer, selectors.EVENT_READ, "in")
sel.register(sock, selectors.EVENT_READ, "sock")
while True:
    for key, _ in sel.select():
        if key.data == "in":
            data = sys.stdin.buffer.read1(65536)
            if not data:
                sel.unregister(sys.stdin.buffer)
                try:
                    sock.shutdown(socket.SHUT_WR)
                except OSError:
                    pass
            else:
                sock.setblocking(True)
                sock.sendall(data)
                sock.setblocking(False)
        else:
            data = sock.recv(65536)
            if not data:
                sys.exit(0)
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
`;

function spawnPreviewRelay(w, port) {
  return spawn("docker", ["exec", "-i", w.name, "python3", "-c", PREVIEW_RELAY_PY, String(port)], {
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** LISTENing TCP ports inside the workspace container (briefly cached). */
async function previewListeningPorts(w) {
  const hit = w.previewPortsCache;
  if (hit && Date.now() - hit.at < PREVIEW_PORT_CACHE_MS) return { ports: hit.ports };
  const r = await run("docker", ["exec", w.name, "sh", "-c", "cat /proc/net/tcp; cat /proc/net/tcp6 2>/dev/null; true"], { timeout: 8000 });
  if (!r.ok) return { ports: [], error: "could not inspect the VM (is it running?)" };
  const ports = parseListeningPorts(r.out);
  w.previewPortsCache = { at: Date.now(), ports };
  return { ports };
}

const PREVIEW_DROP_REQUEST_HEADERS = new Set([
  "host", "cookie", "authorization", "connection", "keep-alive", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "content-length", "upgrade",
]);

/** Raw request head for the relay; credentials/cookies never reach the dev server. */
export function previewRequestHead(method, pathWithQuery, port, rawHeaders, bodyLength) {
  const lines = [`${method} ${pathWithQuery} HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Connection: close"];
  for (let i = 0; i + 1 < (rawHeaders || []).length; i += 2) {
    const k = String(rawHeaders[i]);
    if (PREVIEW_DROP_REQUEST_HEADERS.has(k.toLowerCase())) continue;
    if (/[\r\n]/.test(k) || /[\r\n]/.test(String(rawHeaders[i + 1]))) continue;
    lines.push(k + ": " + rawHeaders[i + 1]);
  }
  if (bodyLength > 0 || ["POST", "PUT", "PATCH"].includes(String(method).toUpperCase())) {
    lines.push("Content-Length: " + bodyLength);
  }
  return lines.join("\r\n") + "\r\n\r\n";
}

/**
 * HTTP preview proxy handler (factory for tests). Validates the target
 * against freshly detected ports, buffers the request body (cap 25 MB,
 * same as the previous app-server shim), then streams the raw upstream
 * response back over the client socket via the in-VM relay.
 */
export function createPreviewProxyHandler({ listeningPorts, spawnRelay, onActivity = () => {} }) {
  return async function handlePreviewProxy(req, res, w, portRaw, rawPath, query = "") {
    const detected = await listeningPorts(w);
    if (detected.error) return json(res, 502, { error: "preview unavailable: " + detected.error });
    const target = validatePreviewTarget(portRaw, rawPath, detected.ports);
    if (!target) return json(res, 404, { error: "no dev server listening on that port in your VM" });
    onActivity(w);

    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > PREVIEW_MAX_REQUEST_BYTES) return json(res, 413, { error: "preview request too large" });
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);

    const child = spawnRelay(w, target.port);
    const socket = req.socket;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGKILL"); } catch (e) { logCatch("b1:finish", e); }
      try { socket.end(); } catch (e) { logCatch("b1:finish", e); }
    };
    const timer = setTimeout(finish, 120_000);
    timer.unref?.();
    child.on("error", () => {
      clearTimeout(timer);
      if (!settled && !socket.destroyed && child.stdout.readableLength === 0) {
        settled = true;
        json(res, 502, { error: "preview upstream unavailable" });
      } else finish();
    });
    child.stderr?.on("data", () => {});
    child.stdin.on("error", () => {});
    socket.on("error", () => { clearTimeout(timer); finish(); });
    socket.on("close", () => { clearTimeout(timer); try { child.kill("SIGKILL"); } catch (e) { logCatch("b1:finish", e); } });
    res.on("error", () => {});
    child.stdout.on("data", (d) => { onActivity(w); if (!socket.destroyed) socket.write(d); });
    child.on("close", () => { clearTimeout(timer); finish(); });

    child.stdin.write(previewRequestHead(req.method || "GET", target.path + query, target.port, req.rawHeaders, body.length));
    child.stdin.end(body);
  };
}
const handlePreviewProxy = createPreviewProxyHandler({
  listeningPorts: previewListeningPorts,
  spawnRelay: spawnPreviewRelay,
  onActivity: touch,
});

/**
 * WebSocket/HMR upgrade for a previewed dev server. Ticket-gated (browsers
 * cannot send Authorization on upgrade), port re-validated against the
 * listening set, then raw bytes pipe client <-> in-VM relay.
 */
export function createPreviewUpgradeHandler({ tickets, listeningPorts, spawnRelay, onActivity = () => {} }) {
  return async function handlePreviewUpgrade(req, socket, head, route, url) {
    if (!isValidWorkspaceId(route.id)) return rejectUpgrade(socket, 404, "Not Found");
    const port = /^\d{1,5}$/.test(route.port || "") ? Number(route.port) : NaN;
    if (!isPreviewablePort(port)) return rejectUpgrade(socket, 404, "Not Found");
    if (!tickets.check(url.searchParams.get("ticket"), route.id, port)) return rejectUpgrade(socket, 401, "Unauthorized");
    const w = ws(route.id);
    const detected = await listeningPorts(w);
    if (detected.error) return rejectUpgrade(socket, 503, "Unavailable");
    const target = validatePreviewTarget(route.port, route.rest, detected.ports);
    if (!target) return rejectUpgrade(socket, 404, "Not Found");
    onActivity(w);
    liveUpgradeSockets.add(socket);
    socket.on("close", () => liveUpgradeSockets.delete(socket));

    const child = spawnRelay(w, target.port);
    socket.setNoDelay(true);
    const fail = () => { try { child.kill("SIGKILL"); } catch (e) { logCatch("b1:handlePreviewUpgrade", e); } socket.destroy(); };
    child.on("error", fail);
    child.stderr?.on("data", () => {});
    child.stdin.on("error", () => {});
    socket.on("error", fail);

    const fwdParams = new URLSearchParams(url.search);
    fwdParams.delete("ticket");
    const query = fwdParams.toString() ? "?" + fwdParams.toString() : "";
    const lines = [`GET ${target.path}${query} HTTP/1.1`, `Host: 127.0.0.1:${target.port}`];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const lk = k.toLowerCase();
      if (lk === "host" || lk === "origin" || lk === "cookie" || lk === "authorization") continue;
      if (/[\r\n]/.test(k) || /[\r\n]/.test(String(req.rawHeaders[i + 1]))) continue;
      lines.push(k + ": " + req.rawHeaders[i + 1]);
    }
    child.stdin.write(lines.join("\r\n") + "\r\n\r\n");
    if (head && head.length) child.stdin.write(head);
    child.stdout.pipe(socket);
    socket.pipe(child.stdin);
    const touchBoth = () => onActivity(w);
    socket.on("data", touchBoth);
    child.stdout.on("data", touchBoth);
    socket.on("close", () => { try { child.kill("SIGKILL"); } catch (e) { logCatch("b1:touchBoth", e); } });
    child.on("close", () => socket.destroy());
  };
}
const handlePreviewUpgrade = createPreviewUpgradeHandler({
  tickets: previewTickets,
  listeningPorts: previewListeningPorts,
  spawnRelay: spawnPreviewRelay,
  onActivity: touch,
});

/* ───────────────────────── router ───────────────────────── */


/** Live daemon-owned SSE streams drained cleanly on shutdown (63-sse): records
 * {res, dispose}; dispose clears keepalive intervals/listeners and unregisters. */
const liveSseResponses = new Set();
/** Upgraded sockets (VNC + preview byte pipes) ended on drain (75-streamdrain). */
const liveUpgradeSockets = new Set();

const server = http.createServer(async (req, res) => {
  const cors = corsHeaders(policy, req);
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
  for (const [k, v] of Object.entries(securityHeaders(req))) res.setHeader(k, v);
  const check = validateRequest(policy, req);
  if (!check.ok) return json(res, check.status, { error: check.reason });
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url || "/", "http://x");
  const p = url.pathname;
  try {
    if (p === "/ping") return json(res, 200, { winkit: true, version: VERSION });
    if (p === "/health" && req.method === "GET") { const h = buildHealth(daemonHealthSnapshot()); return json(res, healthHttpStatus(h), { ...h, version: VERSION, uptimeMs: Math.floor(process.uptime() * 1000) }); }
    // Public anonymous funnel ingestion (visit/connect/first_run/second_task/
    // landing_vote/waitlist only). Opt-in flags, per-address rate limit,
    // 16KB body cap, allowlist sanitizer; address is a limiter key only and
    // is never stored. Host/Origin policy above still applies.
    if (p === "/metrics/public/events" && req.method === "POST") {
      if (!metricsPublicEnabled()) return json(res, 404, { error: "public metrics disabled", enabled: false });
      const rl = publicMetricsLimiter.hit(clientAddressForRateLimit(req));
      if (!rl.ok) return json(res, 429, { error: "too many requests" }, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
      const body = safeJson(await readBody(req, 16 * 1024)) || {};
      // Pass the whole body: batch-level consent/optOut must reach the sanitizer.
      return json(res, 202, { enabled: true, ...appendPublicMetricEvents(body) });
    }
    // Public erasure: holder of an anon id can delete its events. Rate
    // limited like public ingestion, but NOT gated on the collection
    // flags — turning collection off must not block erasure or resurrect
    // rows on re-enable. Deletion only; reserved shared bucket 400s.
    if (p === "/metrics/public/events" && req.method === "DELETE") {
      const rl = publicMetricsLimiter.hit(clientAddressForRateLimit(req));
      if (!rl.ok) return json(res, 429, { error: "too many requests" }, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
      const body = safeJson(await readBody(req, 16 * 1024)) || {};
      return json(res, 200, { enabled: metricsPublicEnabled(), ...deleteMetricsForAnon(body?.anonId, { publicOnly: true }) });
    }
    if (p === "/auth/pair" && req.method === "POST") return await handlePair(req, res);
    if (p === "/auth/local-pair" && req.method === "POST") return await handleLocalPair(req, res);

    // VNC viewer page: authorized by a ticket (iframes cannot send Authorization headers).
    const vr = vncRoute(p);
    if (vr && req.method === "GET") {
      if (!isValidWorkspaceId(vr.id)) throw new HttpError(400, "invalid workspace id");
      const w = ws(vr.id);
      if (vr.rest === "view") {
        const ticket = url.searchParams.get("ticket") || "";
        const auth = authenticate(req);
        // Viewer page embeds w.vncPassword: require ticket or namespace-matching auth.
        if (!tickets.peek(ticket, vr.id) && !(auth && namespaceAllows(auth.namespace, vr.id))) return json(res, 401, { error: "invalid or expired vnc ticket" });
        touch(w);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" });
        return res.end(VIEWER_HTML("/workspaces/" + vr.id + "/vnc", ticket, w.vncPassword));
      }
      if (vr.rest === "ticket") return json(res, 405, { error: "method not allowed" });
      // noVNC static assets are not sensitive; the display stream itself requires a ticket.
      return await proxyStatic(w, vr.rest, res);
    }

    const auth = authenticate(req);
    if (!auth) return json(res, 401, { error: "unauthorized" });

    if (p === "/auth/logout" && req.method === "POST") {
      const t = bearer(req) || parseCookies(req.headers.cookie)[SESSION_COOKIE];
      sessions.revoke(t);
      return json(res, 200, { ok: true });
    }
    if (p === "/auth/pair/new" && req.method === "POST") {
      // Minting a pairing code is privilege escalation for a bound session:
      // the code redeems into a fresh, possibly unbound, session.
      if (!isHostOperator(auth)) return json(res, 403, { error: "pairing codes are minted by the host operator only" });
      issuePairingCode("requested");
      return json(res, 200, { ok: true, expiresInMs: PAIR_TTL_MS });
    }

    if (vr && vr.rest === "ticket" && req.method === "POST") {
      if (!isValidWorkspaceId(vr.id)) throw new HttpError(400, "invalid workspace id");
      if (!namespaceAllows(auth.namespace, vr.id)) throw new HttpError(403, "workspace is not part of this session");
      return json(res, 200, issueTicket(ws(vr.id), auth));
    }

    // Workspace-scoped aliases: /workspaces/:id/<route>
    let sub = p;
    let scopedId = null;
    const wm = p.match(/^\/workspaces\/([^/]+)(\/.*)?$/);
    if (wm) {
      if (!isValidWorkspaceId(wm[1])) throw new HttpError(400, "invalid workspace id");
      if (!namespaceAllows(auth.namespace, wm[1])) throw new HttpError(403, "workspace is not part of this session");
      scopedId = wm[1];
      sub = wm[2] || "/";
    }

    const bodyFor = async () => safeJson(await readBody(req)) || {};
    const w = scopedId ? ws(scopedId) : null;

    if (sub === "/state" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, daemonState(target));
    }
    if (sub === "/telemetry" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, await readVmTelemetry(target));
    }
    // Live preview bridge: dev-server port detection, WS ticket, HTTP proxy.
    // Auth + namespace scoping already applied above (scoped /workspaces/:id
    // prefix or workspaceFrom); SSRF guards live in the preview section.
    if (sub === "/preview/ports" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      const detected = await previewListeningPorts(target);
      if (detected.error) return json(res, 200, { ports: [], unavailable: detected.error });
      return json(res, 200, { ports: detectDevPorts(detected.ports) });
    }
    if (sub === "/preview/ticket" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      const detected = await previewListeningPorts(target);
      if (detected.error) return json(res, 503, { error: "preview unavailable: " + detected.error });
      const valid = validatePreviewTarget(body.port, "/", detected.ports);
      if (!valid) return json(res, 404, { error: "no dev server listening on that port in your VM" });
      const t = previewTickets.issue(target.id, valid.port);
      return json(res, 200, { ...t, wsPath: "/workspaces/" + target.id + "/preview/ws/" + valid.port });
    }
    const pm = sub.match(/^\/preview\/proxy\/([^/]+)(\/.*)?$/);
    if (pm) {
      const target = w || workspaceFrom(req, url, null, auth);
      return await handlePreviewProxy(req, res, target, pm[1], pm[2] || "/", url.search);
    }
    if (sub === "/docker/start" && req.method === "POST") {
      // Host-level runtime control is reserved for the host operator
      // (unbound session / operator token); a bound tenant session is
      // scope "workspace" too, so scope cannot gate this.
      if (!isHostOperator(auth)) throw new HttpError(403, "docker runtime control requires the host operator session");
      const body = await bodyFor();
      const logs = [];
      const auto = body.auto === true || (body.cpus === undefined && body.memGb === undefined);
      const r = await ensureDockerRunning({ cpus: auto ? undefined : body.cpus, memGb: auto ? undefined : body.memGb, onLog: (line) => logs.push(line) });
      if (r.ok) { state.docker = true; state.dockerError = ""; }
      return json(res, r.ok ? 200 : 503, { ok: r.ok, alreadyRunning: !!r.alreadyRunning, dockerRuntime: dockerRuntimeState(), recommendedCompute: computeRecommendedResources(), log: logs, ...(r.ok ? {} : { error: r.error || "Docker could not be started" }) });
    }
    if (sub === "/compute/capabilities" && req.method === "GET") {
      await detectCapabilities();
      return json(res, 200, publicCapabilities());
    }
    if (sub === "/vm/start" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      // Hosted gate: claim synchronously before streaming starts so a blocked
      // start gets a clean structured 403 (admin-only) / 429 (legacy slots
      // full), not a half-started VM.
      const claim = claimHostedSlot(target.id);
      if (!claim.ok) {
        return json(res, claim.status || 429, {
          code: claim.code,
          active: claim.active,
          limit: claim.limit,
          error: claim.error || "Hosted VM capacity is currently full — connect your own machine or local VM",
        });
      }
      return await lifecycleRoute(target, res, (send) => vmStart(target, send, body));
    }
    if (sub === "/vm/resources" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return await lifecycleRoute(target, res, async (send) => {
        await ensureDockerForVm(body, send);
        touch(target);
        const ins = await inspectContainer(target.name);
        if (!ins.exists) throw new HttpError(409, "vm does not exist");
        target.busy = "start";
        const wasRunning = ins.running;
        const result = await reconcileVm(target, body, send);
        if (wasRunning) {
          const up = result.action === "recreate" ? await waitScreen(target) : true;
          target.vm = up ? "running" : "off";
        }
        send({ type: "ready", action: result.action, applied: publicApplied(target), gpuBackend: result.gpu.backend });
      });
    }
    if (sub === "/vm/stop" && req.method === "POST") {
      const target = w || workspaceFrom(req, url, null, auth);
      return await vmLock.run(target.id, async () => {
        stopRun(target);
        if (isAdminWorkspace(target.id)) {
          // Persistent admin container: pause instead of stopping so reconnect is instant.
          const ins = await inspectContainer(target.name);
          if (ins.exists && ins.running && !ins.paused) await run("docker", ["pause", target.name]);
          target.vm = ins.exists ? "paused" : "off";
          return json(res, 200, { ok: true, paused: ins.exists, admin: true });
        }
        if (target.vm === "paused") await run("docker", ["unpause", target.name]);
        await run("docker", ["stop", "-t", "3", target.name]);
        target.vm = "off";
        releaseHostedSlot(target.id);
        return json(res, 200, { ok: true });
      });
    }
    if (sub === "/vm/reset" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      const admin = isAdminWorkspace(target.id);
      if (admin && body.force !== true) {
        throw new HttpError(409, "admin workspace container is persistent; pass force:true to remove it");
      }
      return await vmLock.run(target.id, async () => {
        await removeContainer(target);
        target.vm = "off";
        target.applied = null;
        releaseHostedSlot(target.id);
        let workspaceReset = null;
        if (body.ephemeral === true) {
          workspaceReset = ephemeralResetPlan({ isAdmin: admin, discardWorkspace: body.discardWorkspace === true });
          await resetWorkspaceState(target, workspaceReset);
        }
        return json(res, 200, { ok: true, workspaceReset });
      });
    }
    if (sub === "/run" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return await startRun(target, req, res, body);
    }
    if (sub === "/runs" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return await startRun(target, req, res, body, { detached: true });
    }
    if (sub === "/runs" && req.method === "GET") return json(res, 200, { runs: listRuns(50, auth.namespace) });
    const rm = sub.match(/^\/runs\/([^/]+)(?:\/(stream|stop|status))?$/);
    if (rm) {
      const runId = rm[1];
      const action = rm[2] || "status";
      // Runs are workspace-owned: a bound session cannot see or control another workspace's runs.
      if (!namespaceAllows(auth.namespace, runWorkspaceId(runId))) return json(res, 404, { error: "run not found" });
      if (action === "stream" && req.method === "GET") return streamRun(req, res, runId, url);
      if (action === "status" && req.method === "GET") {
        const st = runStatus(runId);
        return st ? json(res, 200, st) : json(res, 404, { error: "run not found" });
      }
      if (action === "stop" && req.method === "POST") {
        for (const x of workspaces.values()) if (x.run && x.run.runId === runId) { stopRun(x); return json(res, 200, { ok: true }); }
        return json(res, 404, { error: "run is not active" });
      }
      return json(res, 405, { error: "method not allowed" });
    }
    if (sub === "/providers" && req.method === "GET") {
      return json(res, 200, { profiles: listDaemonProfiles() });
    }
    if (sub === "/run/stop" && req.method === "POST") {
      const target = w || workspaceFrom(req, url, null, auth);
      stopRun(target);
      return json(res, 200, { ok: true });
    }
    if (sub === "/autonomous" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, autonomousStatus(target));
    }
    if (sub === "/autonomous/start" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, await startAutonomous(target, body));
    }
    if (sub === "/autonomous/stop" && req.method === "POST") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, stopAutonomous(target));
    }
    if (sub === "/metrics/events" && req.method === "POST") {
      if (!metricsEnabled()) return json(res, 404, { error: "metrics disabled", enabled: false });
      const body = await bodyFor();
      return json(res, 202, { enabled: true, ...appendMetricEvents(body) });
    }
    if (sub === "/metrics/events" && req.method === "DELETE") {
      // Erasure is not gated on the collection flag (see public route).
      const body = await bodyFor();
      return json(res, 200, { enabled: metricsEnabled(), ...deleteMetricsForAnon(body?.anonId) });
    }
    if (sub === "/metrics/summary" && req.method === "GET") {
      return json(res, 200, metricsSummary());
    }
    if (sub === "/metrics/export" && req.method === "GET") {
      const summary = metricsSummary();
      return json(res, 200, summary, { "content-disposition": 'attachment; filename="winkit-metrics.json"', "cache-control": "no-store" });
    }
    if (sub === "/notify/status" && req.method === "GET") {
      const flags = notifyFlags(process.env);
      return json(res, 200, { flags, sending: false, note: "external done-notifications are design-only until a sender ships; flags gate planning, nothing is sent" });
    }
    if (sub === "/notify/plan" && req.method === "POST") {
      const body = await bodyFor();
      const plan = planNotification({ outcome: body?.outcome, runPath: body?.runPath }, { pushSubscription: body?.pushSubscription, email: body?.email }, notifyFlags(process.env));
      return json(res, 200, { sending: false, ...plan });
    }
    if (sub === "/experiments" && req.method === "GET") {
      const summary = metricsSummary();
      return json(res, 200, { enabled: summary.enabled, experiments: evaluateRegistry(summary.experiments || {}) });
    }
    if (sub === "/feedback" && req.method === "POST") {
      const body = await bodyFor();
      const out = appendFeedback(body);
      if (metricsEnabled()) {
        try { appendMetricEvents([{ type: "feedback", anonId: body?.anonId, rating: body?.rating, category: body?.category }]); }
        catch (e) { logCatch("metrics:feedback-event", e); }
      }
      return json(res, 201, out);
    }
    if (sub === "/feedback/summary" && req.method === "GET") {
      return json(res, 200, feedbackSummary());
    }
    if (sub === "/scheduler" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, schedulerSnapshot(readSchedulerStore(), target.id));
    }
    if (sub === "/recurring" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      const store = recurringPump().reload();
      return json(res, 200, { tasks: store.tasks.filter((t) => t.workspaceId ? t.workspaceId === target.id : isHostOperator(auth)), notifyEnabled: notifySenderEnabled(notifySenderConfig()) });
    }
    if (sub === "/recurring" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      const pump = recurringPump();
      const store = pump.reload();
      let task;
      try {
        task = createRecurringTask({
          id: body.id || ("rec-" + crypto.randomBytes(6).toString("hex")),
          title: body.title, prompt: body.prompt, templateId: body.templateId || null,
          schedule: body.schedule, missedPolicy: body.missedPolicy || "skip",
          maxRuns: body.maxRuns ?? null, endAt: body.endAt ?? null,
          workspaceId: target.id, createdAt: Date.now(),
        });
        addRecurringTask(store, task);
      } catch (e) { return json(res, 400, { error: String(e?.message || e) }); }
      pump.save();
      void pump.tick().catch((e) => { logCatch("recurring:tick", e); });
      return json(res, 201, { task });
    }
    const rcm = sub.match(/^\/recurring\/([A-Za-z0-9-]{1,64})(?:\/(pause|resume))?$/);
    if (rcm) {
      const pump = recurringPump();
      const store = pump.reload();
      const task = getRecurringTask(store, rcm[1]);
      // Workspace-owned tasks are invisible outside their namespace;
      // workspace-less tasks are host-global. Uniform 404 either way.
      const visible = task && (task.workspaceId ? namespaceAllows(auth.namespace, task.workspaceId) : isHostOperator(auth));
      if (!visible) return json(res, 404, { error: "recurring task not found" });
      if (rcm[2] === "pause" && req.method === "POST") pauseRecurringTask(task);
      else if (rcm[2] === "resume" && req.method === "POST") resumeRecurringTask(task, Date.now());
      else if (!rcm[2] && req.method === "DELETE") removeRecurringTask(store, rcm[1]);
      else if (!rcm[2] && req.method === "GET") return json(res, 200, { task });
      else return json(res, 405, { error: "method not allowed" });
      pump.save();
      return json(res, 200, { task });
    }
        if (sub === "/schedules" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 201, createRunSchedule(target.id, body));
    }
    const sm = sub.match(/^\/schedules\/([A-Za-z0-9-]{1,64})(?:\/(run))?$/);
    if (sm) {
      const target = w || workspaceFrom(req, url, null, auth);
      if (sm[2] === "run") {
        if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
        const out = runScheduleNow(target.id, sm[1]);
        void pumpWorkspaceQueue(target).catch((e) => { logCatch("b1:pumpWorkspaceQueue", e); });
        return json(res, 200, out);
      }
      if (req.method === "GET") {
        const snapshot = schedulerSnapshot(readSchedulerStore(), target.id);
        const schedule = snapshot.schedules.find((s) => s.id === sm[1]);
        if (!schedule) return json(res, 404, { error: "schedule not found" });
        return json(res, 200, { schedule, queue: snapshot.queue.filter((q) => q.scheduleId === schedule.id) });
      }
      if (req.method === "PATCH") {
        const body = await bodyFor();
        return json(res, 200, updateRunSchedule(target.id, sm[1], body));
      }
      if (req.method === "DELETE") return json(res, 200, deleteRunSchedule(target.id, sm[1]));
      return json(res, 405, { error: "method not allowed" });
    }
    if (sub === "/queue" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      const item = enqueueManualRun(target.id, { ...body, idempotencyKey: req.headers["idempotency-key"] ?? body.idempotencyKey });
      void pumpWorkspaceQueue(target).catch((e) => { logCatch("b1:pumpWorkspaceQueue", e); });
      return json(res, 201, item);
    }
    const qm = sub.match(/^\/queue\/([A-Za-z0-9-]{1,64})$/);
    if (qm) {
      const target = w || workspaceFrom(req, url, null, auth);
      if (req.method === "DELETE") return json(res, 200, cancelQueuedRun(target, qm[1]));
      return json(res, 405, { error: "method not allowed" });
    }
    if (sub === "/goals" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      try { goalsTick(); } catch (e) { logCatch("goals:routeTick", e); }
      return json(res, 200, goalsSnapshot(readGoalsStore(), target.id));
    }
    if (sub === "/goals" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 201, createGoal(target.id, body));
    }
    if (sub === "/goals/import" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, importGoals(target.id, body && body.data !== undefined ? body.data : body));
    }
    if (sub === "/goals/proposals" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 201, createGoalProposal(target.id, body));
    }
    const goalPm = sub.match(/^\/goals\/proposals\/([A-Za-z0-9-]{1,64})\/(approve|reject)$/);
    if (goalPm) {
      if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, decideGoalProposal(target.id, goalPm[1], goalPm[2] === "approve"));
    }
    const ggm = sub.match(/^\/goals\/([A-Za-z0-9-]{1,64})(?:\/(activity))?$/);
    if (ggm) {
      const target = w || workspaceFrom(req, url, null, auth);
      if (ggm[2] === "activity") {
        if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
        return json(res, 201, logGoalActivity(target.id, ggm[1], await bodyFor()));
      }
      if (req.method === "PATCH") return json(res, 200, updateGoal(target.id, ggm[1], await bodyFor()));
      if (req.method === "DELETE") return json(res, 200, deleteGoal(target.id, ggm[1]));
      return json(res, 405, { error: "method not allowed" });
    }
    if (sub === "/tracked" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 201, createTracked(target.id, body));
    }
    const gtm = sub.match(/^\/tracked\/([A-Za-z0-9-]{1,64})$/);
    if (gtm) {
      const target = w || workspaceFrom(req, url, null, auth);
      if (req.method === "PATCH") return json(res, 200, updateTracked(target.id, gtm[1], await bodyFor()));
      if (req.method === "DELETE") return json(res, 200, deleteTracked(target.id, gtm[1]));
      return json(res, 405, { error: "method not allowed" });
    }
    if (sub === "/reminders" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 201, createReminder(target.id, body));
    }
    const grm = sub.match(/^\/reminders\/([A-Za-z0-9-]{1,64})(?:\/(snooze|complete|cancel))?$/);
    if (grm) {
      const target = w || workspaceFrom(req, url, null, auth);
      if (grm[2]) {
        if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
        return json(res, 200, actReminder(target.id, grm[1], grm[2], await bodyFor().catch(() => ({}))));
      }
      if (req.method === "DELETE") return json(res, 200, deleteReminder(target.id, grm[1]));
      return json(res, 405, { error: "method not allowed" });
    }
    if (sub === "/verify" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, verifyStatus(target));
    }
    if (sub === "/verify" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      setVerifyConfig(target.id, body || {});
      return json(res, 200, verifyStatus(target));
    }
    if (sub === "/workspace/diff" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, await workspaceDiff(target, url));
    }
    if (sub === "/workspace/files" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, listWorkspaceFiles(target.work));
    }
    if (sub === "/workspace/files/download" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return serveWorkspaceFile(target, url, res);
    }
    if (sub === "/workspace/rollback" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, await workspaceRollback(target, body));
    }
    if (sub === "/hitl" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, hitlStatus(target));
    }
    if (sub === "/hitl/takeover" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, hitlTakeOver(target, "user"));
    }
    if (sub === "/hitl/resume" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, hitlResume(target, body && body.note));
    }
    if (sub === "/hitl/mode" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      const mode = String((body && body.mode) || "");
      if (!["never", "high_stakes", "all_writes"].includes(mode)) throw new HttpError(400, "mode must be never, high_stakes or all_writes");
      atomicWrite(path.join(target.runDir, "hitl.mode"), mode);
      return json(res, 200, hitlStatus(target));
    }
    if (sub === "/approvals" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, { approvals: listApprovals(target) });
    }
    if (sub === "/approvals/resolve" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, resolveApproval(target, body && body.id, body && body.decision, body && body.note));
    }
    if (sub === "/contexts" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      const budget = Number(url.searchParams.get("budget")) || undefined;
      return json(res, 200, contextStats(target, { budget }));
    }
    if (sub === "/contexts/compact" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      const stats = contextStats(target, { budget: body && Number(body.budget) || undefined });
      const dir = path.join(target.work, ".winkit");
      fs.mkdirSync(dir, { recursive: true });
      const record = { at: new Date().toISOString(), runId: stats.runId, masked: stats.masked, dropped: stats.dropped, images: stats.images, total: stats.total };
      atomicWrite(path.join(dir, "contexts.compact.json"), JSON.stringify(record));
      return json(res, 200, { ...stats, lastCompaction: record });
    }
    if (sub === "/contexts/state" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, contextStateResponse(target));
    }
    if (sub === "/contexts/state" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, contextStateChange(target, body));
    }
    if (sub === "/connectors" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, listConnectors(target.id));
    }
    if (sub === "/connectors" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      if (body.custom) return json(res, 200, saveCustomMcp(target.id, body.custom));
      return json(res, 200, saveConnectorItem(target.id, body));
    }
    if (sub === "/connectors/test" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, await verifyServiceConnector(target.id, body && (body.id || body.service)));
    }
    if (sub === "/connectors" && req.method === "DELETE") {
      const target = w || workspaceFrom(req, url, null, auth);
      const custom = url.searchParams.get("custom");
      const id = url.searchParams.get("id");
      if (custom) return json(res, 200, removeCustomMcp(target.id, custom));
      if (!id) throw new HttpError(400, "id or custom is required");
      return json(res, 200, removeConnectorItem(target.id, id));
    }
    if (sub === "/library" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      const custom = customConnectorsFor(target.id);
      if (!fs.existsSync(path.join(target.work, ".winkit", "library", "catalog.json"))) writeLibraryCatalog(target, { custom });
      const state = readLibraryState(target);
      // The catalog is regenerated at the start of every run; merge connectors saved afterwards so
      // the unified library always lists the workspace's current custom MCP servers.
      const known = new Set(state.items.map((i) => i.id));
      for (const c of custom) {
        if (!known.has("connector:" + c.id)) state.items.push({ id: "connector:" + c.id, kind: "connector", name: c.name, description: c.description || "" });
      }
      return json(res, 200, state);
    }
    if (sub === "/library/pins" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, { pinned: setLibraryPinned(target, body.pinned) });
    }
    if (sub === "/plugins" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, loadWorkspacePlugins(target.work));
    }
    if (sub === "/mcp/install" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, await installMcpPlan(target, body));
    }
    if (sub === "/mcp/lock" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      return json(res, 200, readMcpLock(target));
    }
    if (sub === "/mcp/uninstall" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, uninstallMcp(target, body && body.id));
    }
    if (sub === "/mcp/tools" && req.method === "POST") {
      const body = await bodyFor();
      const target = w || workspaceFrom(req, url, body, auth);
      return json(res, 200, recordMcpTools(target, body));
    }
    if (sub === "/workspace/checkpoint" && req.method === "POST") {
      const target = w || workspaceFrom(req, url, null, auth);
      const snap = await target.checkpoints.snapshot("manual");
      return json(res, 200, snap);
    }
    if (sub === "/events" && req.method === "GET") {
      const target = w || workspaceFrom(req, url, null, auth);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.flushHeaders();
      const writer = createSseWriter(res);
      const fn = (ev) => writer.write("data: " + JSON.stringify(ev) + "\n\n");
      target.listeners.add(fn);
      const ka = setInterval(() => writer.write(": keepalive\n\n", false, { droppable: true }), 20000);
      const sseRec = { res, dispose: () => { clearInterval(ka); target.listeners.delete(fn); liveSseResponses.delete(sseRec); } };
      liveSseResponses.add(sseRec);
      req.on("close", () => sseRec.dispose());
      return;
    }

    // Legacy translator endpoint on the main port: only a workspace proxy token is accepted.
    if (p.startsWith("/anthropic/")) {
      for (const x of workspaces.values()) {
        if (x.secrets && safeEqual(String(req.headers["x-api-key"] || bearer(req)), x.proxyToken)) {
          return await handleTranslatorRequest(req, res, p.replace(/^\/anthropic/, ""), x);
        }
      }
      return json(res, 401, { error: "unauthorized" });
    }
    if (sub.startsWith("/channels/") && await handleChannelRoute(sub, req, res, w || workspaceFrom(req, url, null, auth), bodyFor)) return;
    return json(res, 404, { error: "not found" });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (!res.headersSent) json(res, status, { error: String(e && e.message ? e.message : e), ...(e instanceof HttpError ? e.extra : {}) });
    else res.end();
  }
});
server.on("upgrade", (req, socket, head) => {
  handleUpgrade(req, socket, head).catch(() => socket.destroy());
});

/* ───────────────────────── channels: telegram long-poll (additive) ─────────────────────────
 * Incoming Telegram updates become deduped runner-queue tasks. Progress edits and the
 * final evidence line are throttled in daemon/channels. The bot token stays in the vault.
 */

const channelPollers = new Map();

function channelTokenOk(token) {
  return /^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(String(token || ""));
}

function channelStatePath(workspaceId) {
  if (!isValidWorkspaceId(workspaceId)) throw new HttpError(400, "invalid workspace id");
  return path.join(HOME, "channels", workspaceId + ".json");
}

function readChannelDisk(workspaceId) {
  const data = readJsonFile(channelStatePath(workspaceId));
  return data && typeof data === "object" ? data : { v: 1, offset: 0, seen: [], sessions: {}, primed: false, manualStop: false, deferred: [] };
}

function writeChannelDisk(workspaceId, data) {
  const file = channelStatePath(workspaceId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  atomicWrite(file, JSON.stringify({ v: 1, offset: data.offset || 0, seen: data.seen || [], sessions: data.sessions || {}, primed: data.primed === true, manualStop: data.manualStop === true, deferred: Array.isArray(data.deferred) ? data.deferred.slice(0, 50) : [] }));
  try { fs.chmodSync(file, 0o600); } catch (e) { logCatch("channels:writeChannelDisk", e); }
}

function readChannelSecrets(workspaceId) {
  const owner = connectorVaultOwner(workspaceId);
  const get = (name) => { try { return vaultGet(owner, "item:conn:telegram:" + name) || ""; } catch (e) { logCatch("channels:readChannelSecrets", e); return ""; } };
  const item = workspaceConnectors(readConnectorStore(), workspaceId).items["conn:telegram"];
  return {
    enabled: !!(item && item.enabled !== false),
    token: String(get("TELEGRAM_BOT_TOKEN") || ""),
    allowlistRaw: String(get("TELEGRAM_ALLOWED_CHATS") || ""),
    ownerChatId: String(get("TELEGRAM_OWNER_CHAT_ID") || ""),
    ownerUserId: String(get("TELEGRAM_OWNER_USER_ID") || ""),
    revoked: get("TELEGRAM_REVOKED") === "1",
  };
}

function publicChannelStatus(workspaceId) {
  const loaded = readChannelSecrets(workspaceId);
  const allowlist = String(loaded.allowlistRaw || "").split(/[\s,]+/).filter((id) => /^-?\d{1,20}$/.test(id));
  return {
    enabled: loaded.enabled,
    polling: channelPollers.has(workspaceId),
    allowlistCount: allowlist.length,
    ownerSet: /^-?\d{1,20}$/.test(loaded.ownerChatId),
    ownerUserSet: /^\d{1,20}$/.test(loaded.ownerUserId),
    manualStop: (() => { try { return readChannelDisk(workspaceId).manualStop === true; } catch (e) { logCatch("channels:publicChannelStatus", e); return false; } })(),
    revoked: loaded.revoked,
    transport: "long-poll",
  };
}

function rememberChannelSecret(workspaceId, name) {
  const store = readConnectorStore();
  const bucket = store.workspaces[workspaceId];
  const item = bucket && bucket.items && bucket.items["conn:telegram"];
  if (!item) return;
  item.secretNames = [...new Set([...(item.secretNames || []), name])];
  writeConnectorStore(store);
}

function forgetChannelSecret(workspaceId, name) {
  const store = readConnectorStore();
  const bucket = store.workspaces[workspaceId];
  const item = bucket && bucket.items && bucket.items["conn:telegram"];
  if (!item) return;
  item.secretNames = (item.secretNames || []).filter((n) => n !== name);
  writeConnectorStore(store);
}

const channelAuditLimiters = new Map();
let channelAuditLimiterFactory = null;
function auditChannel(workspaceId, entry) {
  const line = JSON.stringify(entry);
  if (/\d{6,}:[A-Za-z0-9_-]{20,}/.test(line) || /bot\d{6,}:[A-Za-z0-9_-]{8,}/i.test(line)) return;
  // Deny/dedupe/poll-error spam: at most one row per action+chat per minute.
  if (["deny", "dedupe", "poll-error"].includes(entry.action) && channelAuditLimiterFactory) {
    let limiter = channelAuditLimiters.get(workspaceId);
    if (!limiter) { limiter = channelAuditLimiterFactory(); channelAuditLimiters.set(workspaceId, limiter); }
    if (!limiter.shouldLog(entry.action + ":" + (entry.reason || "") + ":" + (entry.chatId || ""))) return;
  }
  try { emitWorkspace(ws(workspaceId), { type: "winkit", event: "channel-action", ...entry }); } catch (e) { logCatch("channels:auditChannel", e); }
  try {
    const file = path.join(HOME, "channels", workspaceId + ".audit.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // Rotate: keep the tail once the audit log grows past ~512 KiB.
    try {
      if (fs.statSync(file).size > 512 * 1024) {
        const tail = fs.readFileSync(file, "utf8").split("\n").slice(-500).join("\n");
        atomicWrite(file, tail.endsWith("\n") || !tail ? tail : tail + "\n");
        try { fs.chmodSync(file, 0o600); } catch (e) { logCatch("channels:auditChannel", e); }
      }
    } catch (e) { logCatch("channels:auditChannel", e); }
    fs.appendFileSync(file, line + "\n", { mode: 0o600 });
  } catch (e) { logCatch("channels:auditChannel", e); }
}

function channelQuietNow(workspaceId) {
  try { return inQuietHours(proactiveSettingsFor(readSchedulerStore(), workspaceId)); } catch (e) { logCatch("channels:channelQuietNow", e); return false; }
}

function channelQueueItem(workspaceId, queueId) {
  if (!queueId) return null;
  try { return readSchedulerStore().queue.find((q) => q.id === queueId && q.workspaceId === workspaceId) || null; } catch (e) { logCatch("channels:channelQueueItem", e); return null; }
}

function readJournalChunk(runId, byteOffset) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(String(runId || ""))) return { byteOffset, events: [] };
  const file = path.join(RUNS_DIR, runId + ".ndjson");
  let st;
  try { st = fs.statSync(file); } catch (e) { logCatch("channels:readJournalChunk", e); return { byteOffset, events: [] }; }
  const start = Math.max(0, Number(byteOffset) || 0);
  if (st.size <= start) return { byteOffset: start, events: [] };
  const len = Math.min(st.size - start, 200_000);
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    const events = [];
    for (const row of buf.toString("utf8").split("\n")) {
      if (!row.trim()) continue;
      try { events.push(JSON.parse(row)); } catch (e) { logCatch("channels:readJournalChunk", e); }
    }
    return { byteOffset: start + len, events };
  } catch (e) { logCatch("channels:readJournalChunk", e);
    return { byteOffset: start, events: [] };
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch (e) { logCatch("channels:readJournalChunk", e); }
  }
}

function channelSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    if (signal) signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function sessionDisk(sessions) {
  const out = {};
  for (const [key, session] of sessions) {
    out[key] = {
      queueId: session.queueId || null,
      chatId: session.chatId,
      progressMessageId: session.progressMessageId || null,
      runId: session.runId || null,
      byteOffset: session.byteOffset || 0,
      outcomeSent: !!session.outcomeSent,
      resultText: typeof session.resultText === "string" ? session.resultText.slice(0, 1500) : "",
    };
  }
  return out;
}

async function channelSend(tg, token, chatId, text, keyboard, signal) {
  return tg.telegramSendMessage({ token, chatId, text, keyboard, signal });
}

async function performChannelActions(workspaceId, loaded, actions, ch, tg, sessions, signal, deferred) {
  for (const action of actions || []) {
    if (signal.aborted) return;
    try {
      if (action.type === "claim-owner") {
        vaultSet(connectorVaultOwner(workspaceId), "item:conn:telegram:TELEGRAM_OWNER_CHAT_ID", action.chatId);
        rememberChannelSecret(workspaceId, "TELEGRAM_OWNER_CHAT_ID");
        if (action.userId) {
          vaultSet(connectorVaultOwner(workspaceId), "item:conn:telegram:TELEGRAM_OWNER_USER_ID", action.userId);
          rememberChannelSecret(workspaceId, "TELEGRAM_OWNER_USER_ID");
          loaded.ownerUserId = action.userId;
        }
        loaded.ownerChatId = action.chatId;
        loaded.config = ch.normalizeChannelConfig(loaded);
        auditChannel(workspaceId, ch.channelAuditEntry({ action: "claim-owner", chatId: action.chatId }, [loaded.token]));
      } else if (action.type === "defer") {
        if (deferred.length < 50) deferred.push({ type: "enqueue", chatId: action.chatId, sessionKey: action.sessionKey, prompt: action.prompt, name: action.name || "channel", messageId: action.messageId || "", dedupeKey: action.dedupeKey || null, imageOmitted: !!action.imageOmitted });
      } else if (action.type === "reply") {
        await channelSend(tg, loaded.token, action.chatId, action.text, action.keyboard, signal);
      } else if (action.type === "answer-callback") {
        await tg.telegramAnswerCallback({ token: loaded.token, callbackId: action.callbackId, text: action.text || "", signal });
      } else if (action.type === "enqueue") {
        const item = enqueueManualRun(workspaceId, {
          prompt: action.prompt, name: action.name || "channel", tier: "grunt",
          dedupeKey: action.dedupeKey || (action.messageId ? "telegram:" + action.messageId : null),
          tokenCap: action.tokenCap || ch.CHANNEL_TOKEN_CAP,
          spendCapUsd: action.spendCapUsd || ch.CHANNEL_SPEND_CAP_USD,
          source: ch.CHANNEL_SOURCE,
        });
        const session = { queueId: item.id, chatId: action.chatId, progressMessageId: null, runId: null, byteOffset: 0, outcomeSent: false, throttle: ch.createProgressThrottle() };
        sessions.set(action.sessionKey, session);
        const sent = await channelSend(tg, loaded.token, action.chatId, action.imageOmitted ? "Image omitted — working from the caption.\nWinkit is on it…" : "Winkit is on it…", null, signal);
        session.progressMessageId = sent && sent.message_id ? sent.message_id : null;
        auditChannel(workspaceId, ch.channelAuditEntry({ action: "enqueue", chatId: action.chatId, messageId: action.messageId, queueId: item.id }, [loaded.token]));
      } else if (action.type === "status" || action.type === "stop") {
        const session = sessions.get(action.sessionKey);
        const item = session ? channelQueueItem(workspaceId, session.queueId) : null;
        if (action.type === "stop") {
          if (!session || !item || !["queued", "running", "paused"].includes(item.status)) {
            await channelSend(tg, loaded.token, action.chatId, "No active run.", null, signal);
          } else {
            cancelQueuedRun(ws(workspaceId), session.queueId);
            await channelSend(tg, loaded.token, action.chatId, "Stopping.", null, signal);
            auditChannel(workspaceId, ch.channelAuditEntry({ action: "command", command: "stop", chatId: action.chatId, queueId: session.queueId }, [loaded.token]));
          }
        } else {
          const text = !item ? "No channel run yet." : (item.status === "queued" || item.status === "running" || item.status === "paused")
            ? "Status: " + item.status + (item.runId ? "\nTrajectory: " + ch.trajectoryPathForRun(item.runId) : "")
            : ch.finalEvidence({ outcome: item.status === "done" ? "completed" : item.status, trajectoryPath: ch.trajectoryPathForRun(item.runId), costUsd: item.costUsd, tokens: item.tokensUsed });
          await channelSend(tg, loaded.token, action.chatId, text, null, signal);
        }
      } else if (action.type === "approval") {
        const resolved = resolveApproval(ws(workspaceId), action.approvalId, action.decision);
        auditChannel(workspaceId, ch.channelAuditEntry({ action: "approval", chatId: action.chatId, approvalId: action.approvalId, decision: resolved.status }, [loaded.token]));
      }
    } catch (e) {
      const reason = String(e && e.message ? e.message : e).slice(0, 180);
      auditChannel(workspaceId, ch.channelAuditEntry({ action: "error", reason, chatId: action.chatId }, [loaded.token]));
    }
  }
}

async function watchChannelSessions(workspaceId, loaded, ch, tg, sessions, signal) {
  for (const session of sessions.values()) {
    if (signal.aborted || session.outcomeSent) continue;
    const item = channelQueueItem(workspaceId, session.queueId);
    if (!item) continue;
    if (!session.throttle) session.throttle = ch.createProgressThrottle();
    if (item.runId && item.runId !== session.runId) {
      session.runId = item.runId;
      session.byteOffset = 0;
    }
    if (session.runId) {
      const chunk = readJournalChunk(session.runId, session.byteOffset);
      session.byteOffset = chunk.byteOffset;
      for (const event of chunk.events) {
        if (event && event.type === "result" && typeof event.result === "string") {
          session.resultText = ch.redactSecrets(event.result, [loaded.token]).slice(0, 1500);
        }
        for (const update of session.throttle.push(event)) {
          if (update.kind === "final") continue;
          if (session.progressMessageId) {
            try { await tg.telegramEditMessage({ token: loaded.token, chatId: session.chatId, messageId: session.progressMessageId, text: update.text, signal }); } catch (e) { logCatch("channels:watchChannelSessions", e); }
          }
          auditChannel(workspaceId, ch.channelAuditEntry({ action: "progress", chatId: session.chatId, runId: session.runId, queueId: session.queueId }, [loaded.token]));
        }
      }
    }
    if (item.finishedAt || ["done", "error", "stopped", "cancelled"].includes(item.status)) {
      const outcome = item.status === "done" ? "completed" : item.status;
      const text = ch.finalEvidence({ outcome, trajectoryPath: ch.trajectoryPathForRun(item.runId), costUsd: item.costUsd, tokens: item.tokensUsed, resultText: session.resultText || "", secrets: [loaded.token] });
      try {
        if (session.progressMessageId) await tg.telegramEditMessage({ token: loaded.token, chatId: session.chatId, messageId: session.progressMessageId, text, signal });
        else await channelSend(tg, loaded.token, session.chatId, text, null, signal);
      } catch (e) { logCatch("channels:watchChannelSessions", e); }
      session.outcomeSent = true;
      auditChannel(workspaceId, ch.channelAuditEntry({ action: "evidence", chatId: session.chatId, queueId: session.queueId, runId: item.runId, outcome, trajectory: ch.trajectoryPathForRun(item.runId) }, [loaded.token]));
    }
  }
  if (!loaded.config.ownerChatId || loaded.config.revoked) return;
  // Approval notices only while a channel-originated run is active — the
  // owner is not paged on Telegram for unrelated workspace approvals.
  const channelActive = [...sessions.values()].some((session) => {
    if (session.outcomeSent) return false;
    const item = channelQueueItem(workspaceId, session.queueId);
    return item && ["queued", "running", "paused"].includes(item.status);
  });
  if (!channelActive) return;
  let pending = [];
  try { pending = listApprovals(ws(workspaceId)).filter((rec) => rec && rec.status === "pending"); } catch (e) { logCatch("channels:watchChannelSessions", e); pending = []; }
  const poller = channelPollers.get(workspaceId);
  if (!poller) return;
  const pendingIds = new Set(pending.map((rec) => rec.id));
  for (const id of [...poller.notified]) if (!pendingIds.has(id)) poller.notified.delete(id);
  for (const rec of pending) {
    if (poller.notified.has(rec.id)) continue;
    const notice = ch.approvalNotice(rec);
    if (!notice) continue;
    try {
      await channelSend(tg, loaded.token, loaded.config.ownerChatId, notice.text, notice.keyboard, signal);
      poller.notified.add(rec.id); // only after a successful send
      auditChannel(workspaceId, ch.channelAuditEntry({ action: "approval", chatId: loaded.config.ownerChatId, approvalId: notice.approvalId }, [loaded.token]));
    } catch (e) { logCatch("channels:watchChannelSessions", e); }
  }
}

async function channelPollLoop(workspaceId, state) {
  const ch = await import("../daemon/channels/adapter.mjs");
  const tg = await import("../daemon/channels/telegram.mjs");
  channelAuditLimiterFactory = () => ch.createAuditRateLimiter();
  const disk = readChannelDisk(workspaceId);
  const dedupe = ch.createDedupe({ seen: disk.seen || [] });
  let offset = Number(disk.offset) || 0;
  let primed = disk.primed === true;
  const sessions = new Map(Object.entries(disk.sessions || {}).map(([key, value]) => [key, { ...value }]));
  // Quiet-hours deferrals survive a daemon restart.
  const deferred = (Array.isArray(disk.deferred) ? disk.deferred : []).filter((d) => d && d.type === "enqueue" && typeof d.prompt === "string").slice(0, 50);
  const persist = (sessionsArg) => {
    try { writeChannelDisk(workspaceId, { offset, seen: dedupe.export(), sessions: sessionDisk(sessionsArg), primed, manualStop: readChannelDisk(workspaceId).manualStop === true, deferred }); } catch (e) { logCatch("channels:channelPollLoop", e); }
  };
  while (!state.stopped) {
    const loaded = readChannelSecrets(workspaceId);
    loaded.config = ch.normalizeChannelConfig(loaded);
    if (!loaded.enabled || !channelTokenOk(loaded.token)) {
      await channelSleep(5_000, state.abort.signal);
      continue;
    }
    if (!primed) {
      // First poll ever: drop the pending backlog instead of replaying it.
      try {
        offset = await tg.telegramPrimeOffset({ token: loaded.token, signal: state.abort.signal });
        primed = true;
        persist(sessions);
      } catch (e) {
        if (state.stopped || state.abort.signal.aborted) return;
        auditChannel(workspaceId, ch.channelAuditEntry({ action: "poll-error", reason: String(e && e.message ? e.message : e) }, [loaded.token]));
        await channelSleep(3_000, state.abort.signal);
        continue;
      }
    }
    const quiet = channelQuietNow(workspaceId);
    if (!quiet && deferred.length) {
      const pending = deferred.splice(0, deferred.length);
      await performChannelActions(workspaceId, loaded, pending, ch, tg, sessions, state.abort.signal, deferred);
      persist(sessions);
    }
    let page;
    try {
      page = await tg.telegramGetUpdates({ token: loaded.token, offset, timeoutS: 25, signal: state.abort.signal });
    } catch (e) {
      if (state.stopped || state.abort.signal.aborted) return;
      auditChannel(workspaceId, ch.channelAuditEntry({ action: "poll-error", reason: String(e && e.message ? e.message : e) }, [loaded.token]));
      await channelSleep(3_000, state.abort.signal);
      continue;
    }
    for (const update of page.updates) {
      const decision = ch.ingestTelegramUpdate(tg.parseTelegramUpdate(update), { config: loaded.config, dedupe, inQuiet: quiet, secrets: [loaded.token] });
      for (const entry of decision.audit) auditChannel(workspaceId, entry);
      await performChannelActions(workspaceId, loaded, decision.actions, ch, tg, sessions, state.abort.signal, deferred);
      // Persist offset+dedupe per update: a crash mid-batch cannot replay
      // work already enqueued (the queue dedupeKey covers the enqueue window).
      const updateId = Number(update && update.update_id);
      if (Number.isFinite(updateId) && updateId + 1 > offset) offset = updateId + 1;
      persist(sessions);
    }
    offset = Math.max(offset, page.nextOffset);
    await watchChannelSessions(workspaceId, loaded, ch, tg, sessions, state.abort.signal);
    persist(sessions);
  }
}

function ensureChannelPoller(workspaceId) {
  if (!isValidWorkspaceId(workspaceId)) return;
  const existing = channelPollers.get(workspaceId);
  if (existing && !existing.stopped) return;
  const state = { stopped: false, abort: new AbortController(), notified: new Set() };
  channelPollers.set(workspaceId, state);
  channelPollLoop(workspaceId, state).catch((e) => {
    const msg = String(e && e.message ? e.message : e);
    console.error(/\d{6,}:[A-Za-z0-9_-]{20,}/.test(msg) ? "telegram poll error" : "telegram poll error: " + msg.slice(0, 180));
  }).finally(() => {
    // A failed import / crashed loop must not wedge the workspace forever:
    // drop the state so the next refresh retries.
    if (channelPollers.get(workspaceId) === state) channelPollers.delete(workspaceId);
  });
}

function stopChannelPoller(workspaceId) {
  const current = channelPollers.get(workspaceId);
  if (!current) return;
  current.stopped = true;
  try { current.abort.abort(); } catch (e) { logCatch("channels:stopChannelPoller", e); }
  channelPollers.delete(workspaceId);
}

function setChannelManualStop(workspaceId, manualStop) {
  try {
    const disk = readChannelDisk(workspaceId);
    writeChannelDisk(workspaceId, { ...disk, manualStop });
  } catch (e) { logCatch("channels:setChannelManualStop", e); }
}

function refreshChannelPollers() {
  const store = readConnectorStore();
  const live = new Set();
  for (const [workspaceId, bucket] of Object.entries(store.workspaces || {})) {
    const item = bucket && bucket.items && bucket.items["conn:telegram"];
    if (item && item.enabled !== false) {
      live.add(workspaceId);
      // A manual /stop survives the refresh timer (and restarts) until /start.
      let manualStop = false;
      try { manualStop = readChannelDisk(workspaceId).manualStop === true; } catch (e) { logCatch("channels:refreshChannelPollers", e); }
      if (!manualStop) ensureChannelPoller(workspaceId);
    }
  }
  for (const id of [...channelPollers.keys()]) if (!live.has(id)) stopChannelPoller(id);
}

function channelBoot() {
  try { refreshChannelPollers(); } catch (e) { logCatch("channels:channelBoot", e); }
  const timer = setInterval(() => { try { refreshChannelPollers(); } catch (e) { logCatch("channels:channelBoot", e); } }, 20_000);
  if (typeof timer.unref === "function") timer.unref();
}

async function handleChannelRoute(sub, req, res, target, bodyFor) {
  if (!sub.startsWith("/channels/telegram")) return false;
  if (!target) throw new HttpError(400, "workspace required");
  if (sub === "/channels/telegram/status" && req.method === "GET") {
    json(res, 200, publicChannelStatus(target.id));
    return true;
  }
  if (sub === "/channels/telegram/start" && req.method === "POST") {
    setChannelManualStop(target.id, false);
    ensureChannelPoller(target.id);
    json(res, 200, publicChannelStatus(target.id));
    return true;
  }
  if (sub === "/channels/telegram/stop" && req.method === "POST") {
    setChannelManualStop(target.id, true);
    stopChannelPoller(target.id);
    json(res, 200, publicChannelStatus(target.id));
    return true;
  }
  if (sub === "/channels/telegram/identity" && req.method === "POST") {
    const body = await bodyFor();
    const owner = connectorVaultOwner(target.id);
    if (body.revoke === true) {
      vaultSet(owner, "item:conn:telegram:TELEGRAM_REVOKED", "1");
      rememberChannelSecret(target.id, "TELEGRAM_REVOKED");
    } else {
      vaultDelete(owner, "item:conn:telegram:TELEGRAM_REVOKED");
      forgetChannelSecret(target.id, "TELEGRAM_REVOKED");
    }
    auditChannel(target.id, { provider: "telegram", action: body.revoke === true ? "revoke" : "restore", at: new Date().toISOString() });
    json(res, 200, publicChannelStatus(target.id));
    return true;
  }
  json(res, 404, { error: "not found" });
  return true;
}

function loadOperatorToken() {
  const tokenFile = path.join(HOME, "token");
  let t = "";
  try { t = fs.readFileSync(tokenFile, "utf8").trim(); } catch (e) { logCatch("b1:loadOperatorToken", e); }
  if (t && !/^[0-9a-f]{48}$/.test(t)) {
    console.warn("  winkit: operator token file malformed (expected 48 hex chars) — regenerating");
    t = "";
  }
  if (!t) {
    t = crypto.randomBytes(24).toString("hex");
    atomicWrite(tokenFile, t);
  }
  try { fs.chmodSync(tokenFile, 0o600); } catch (e) { logCatch("b1:loadOperatorToken", e); }
  return t;
}

export function startDaemon() {
  for (const d of [HOME, CTX, RUN_DIR, CHECKPOINTS, WORKSPACES, RUNS_DIR]) ensurePrivateDir(d);
  pruneRunJournals();
  setInterval(() => pruneRunJournals(), 6 * 60 * 60 * 1000).unref();
  TOKEN = loadOperatorToken();
  writeLocalPairSecret();
  IMAGE = buildContext();
  writeSeccomp();
  ws(DEFAULT_WORKSPACE);

  setInterval(() => {
    const n = cpuSample();
    const dt = n.total - prevCpu.total, di = n.idle - prevCpu.idle;
    state.host.cpu = dt > 0 ? Math.round((1 - di / dt) * 1000) / 10 : 0;
    state.host.memUsed = os.totalmem() - os.freemem();
    state.host.memTotal = os.totalmem();
    prevCpu = n;
  }, 1000).unref();
  tick();
  autoStartDockerOnBoot();
  poolBoot();
  touchHostHeartbeat();
  setInterval(touchHostHeartbeat, 15_000).unref();
  setInterval(sweepIdle, 30_000).unref();
  autonomousBoot(); // resume 24/7 supervisors that were active when the daemon last died
  schedulerBoot(); // resume durable run schedules + queued runs
  recurringBoot(); // recurring template tasks -> scheduler queue + notify
  channelBoot(); // telegram long-poll; no-ops until a vault token is saved
  thermalPoll();

  server.listen(PORT, HOST, () => {
    console.log("\n  winkit " + VERSION + "  ·  " + HOST + ":" + PORT);
    issuePairingCode("");
  });
  server.on("error", (e) => { console.error(String(e)); process.exit(1); });
  return server;
}

if (IS_MAIN) startDaemon();
