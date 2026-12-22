// VPS relay: authenticated per-user session/workspace/snapshot metadata.
// Compute stays on the user's machine; the relay only persists the small
// records needed to resume a session anywhere (session id, workspace id,
// machine id, workspace path, snapshot pointer, status) plus per-user tokens.
//
// Isolation contract:
// - every lookup/update/delete is filtered by the authenticated userId from
//   the bearer token; another user's ids are indistinguishable from missing
//   (uniform 404 / null).
// - tokens are stored as SHA-256 hashes only.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync, readJsonStoreSync, storeCorruptError } from "../core/atomic-files.mjs";
import { redactTelemetryValue } from "../../shared/telemetry-events.mjs";

export const RELAY_TOKEN_PREFIX = "wkr_";
export const RELAY_TOKEN_RE = /^wkr_[A-Za-z0-9_-]{32,}$/;
export const RELAY_SESSION_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const MAX_SESSIONS_PER_USER = 20;
const MAX_SESSIONS_TOTAL = 2000;

export const relayTokenHash = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

export function mintRelayToken(randomBytes = crypto.randomBytes) {
  return RELAY_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

function codedError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
export const RELAY_SNAPSHOT_KEYS_MAX = 32;
const cleanSnapshot = (snap) => {
  if (!snap || typeof snap !== "object" || Array.isArray(snap)) return {};
  const out = {};
  // Bounded + redacted: the snapshot persists on the VPS relay, so it must
  // never become an unbounded blob or a plaintext secret store.
  for (const [k, v] of Object.entries(snap).slice(0, RELAY_SNAPSHOT_KEYS_MAX)) {
    if (typeof k !== "string" || !k || k.length > 60) continue;
    if (typeof v === "string") out[k] = redactTelemetryValue({ [k]: v.slice(0, 600) })[k];
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
  }
  return out;
};

export class RelayStore {
  constructor({ dir, now = Date.now, maxSessions = MAX_SESSIONS_PER_USER, randomBytes = crypto.randomBytes } = {}) {
    if (!dir) throw new Error("RelayStore requires a dir");
    this.dir = dir;
    this.file = path.join(dir, "relay.json");
    this.now = now;
    this.maxSessions = maxSessions;
    this.randomBytes = randomBytes;
  }

  read() {
    const data = readJsonStoreSync(this.file, { maxBytes: 32 * 1024 * 1024, label: "relay store" });
    if (data === null) return { v: 1, users: [], sessions: [] };
    const okRow = (r) => r && typeof r === "object" && !Array.isArray(r);
    if (!okRow(data) || !Array.isArray(data.users) || !Array.isArray(data.sessions) ||
        !data.users.every(okRow) || !data.sessions.every(okRow)) throw storeCorruptError("relay store");
    return { v: 1, users: data.users, sessions: data.sessions };
  }

  write(data) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(this.file, JSON.stringify(data));
  }

  /** Register (or re-token) a user. Returns { userId, token } — token shown once. */
  registerUser(email) {
    const normalized = String(email || "").trim().toLowerCase();
    if (normalized.length > 254 || !EMAIL_RE.test(normalized)) throw codedError("invalid_email", "a valid email is required");
    const data = this.read();
    const existing = data.users.find((u) => u.email === normalized);
    const token = mintRelayToken(this.randomBytes);
    const now = this.now();
    let userId;
    if (existing) {
      userId = existing.id;
      existing.tokens = [...(existing.tokens || []), { hash: relayTokenHash(token), createdAt: now }].slice(-10);
      existing.updatedAt = now;
    } else {
      userId = "u_" + crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
      data.users.push({ id: userId, email: normalized, tokens: [{ hash: relayTokenHash(token), createdAt: now }], createdAt: now, updatedAt: now });
      if (data.users.length > MAX_SESSIONS_TOTAL) throw codedError("capacity", "relay user capacity reached");
    }
    this.write(data);
    return { userId, token };
  }

  /** Resolve a bearer token to its userId, or null. Read-only. */
  verify(token) {
    if (typeof token !== "string" || !RELAY_TOKEN_RE.test(token)) return null;
    const presented = Buffer.from(relayTokenHash(token), "hex");
    for (const user of this.read().users) {
      for (const rec of user.tokens || []) {
        const stored = Buffer.from(String(rec?.hash || ""), "hex");
        if (stored.length === presented.length && crypto.timingSafeEqual(stored, presented)) return user.id;
      }
    }
    return null;
  }

  listSessions(userId) {
    return this.read()
      .sessions.filter((s) => s.userId === userId)
      .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
  }

  getSession(userId, sessionId) {
    if (!RELAY_SESSION_ID_RE.test(String(sessionId || ""))) return null;
    return this.read().sessions.find((s) => s.userId === userId && s.sessionId === sessionId) || null;
  }

  upsertSession(userId, input = {}) {
    if (typeof userId !== "string" || !userId) throw codedError("invalid_user", "userId is required");
    const sessionId = String(input.sessionId || "");
    if (!RELAY_SESSION_ID_RE.test(sessionId)) throw codedError("invalid_session", "valid sessionId is required");
    const data = this.read();
    const idx = data.sessions.findIndex((s) => s.userId === userId && s.sessionId === sessionId);
    if (idx < 0) {
      const otherOwner = data.sessions.find((s) => s.sessionId === sessionId);
      if (otherOwner) throw codedError("session_owned_by_other", "session belongs to another user");
    }
    const now = this.now();
    const existing = idx >= 0 ? data.sessions[idx] : null;
    const record = {
      userId,
      sessionId,
      workspaceId: str(input.workspaceId, 80) || existing?.workspaceId || null,
      machineId: str(input.machineId, 80) || existing?.machineId || null,
      // workspacePath stays verbatim: resume-anywhere needs the real path,
      // and it is only ever returned to its authenticated owner.
      workspacePath: str(input.workspacePath, 600) || existing?.workspacePath || null,
      status: ["active", "paused", "stopped", "error"].includes(input.status) ? input.status : existing?.status || "active",
      // Re-clean the stored snapshot too, so a pre-cap/secret-bearing record
      // shrinks and redacts on its next upsert instead of living forever.
      snapshot: cleanSnapshot({ ...(existing?.snapshot || {}), ...(input.snapshot && typeof input.snapshot === "object" && !Array.isArray(input.snapshot) ? input.snapshot : {}) }),
      compute: "local",
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    let sessions = idx >= 0 ? data.sessions.map((s, i) => (i === idx ? record : s)) : [...data.sessions, record];
    // Per-user cap: evict this user's oldest (updatedAt, then insertion order;
    // the just-updated record always survives ties).
    const mine = sessions
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.userId === userId)
      .sort((a, b) => Number(b.s.updatedAt) - Number(a.s.updatedAt) || (b.s.sessionId === sessionId ? 1 : 0) - (a.s.sessionId === sessionId ? 1 : 0) || b.i - a.i);
    if (mine.length > this.maxSessions) {
      const drop = new Set(mine.slice(this.maxSessions).map(({ s }) => s.sessionId));
      sessions = sessions.filter((s) => !(s.userId === userId && drop.has(s.sessionId)));
    }
    this.write({ ...data, sessions });
    return record;
  }

  deleteSession(userId, sessionId) {
    if (!RELAY_SESSION_ID_RE.test(String(sessionId || ""))) return false;
    const data = this.read();
    const next = data.sessions.filter((s) => !(s.userId === userId && s.sessionId === sessionId));
    if (next.length === data.sessions.length) return false;
    this.write({ ...data, sessions: next });
    return true;
  }

  /** Resume-anywhere payload: metadata + snapshot pointer, compute stays local. */
  resumePayload(userId, sessionId) {
    const session = this.getSession(userId, sessionId);
    if (!session) return null;
    const { userId: _u, ...safe } = session;
    return { ok: true, compute: "local", session: safe };
  }
}

const SESSION_PATH = /^\/platform\/relay\/sessions(?:\/([A-Za-z0-9_.:-]{1,80})(\/resume)?)?$/;

/**
 * HTTP routes for the relay (mounted after the daemon's normal auth gate is
 * bypassed: the relay has its own per-user bearer tokens).
 *   POST   /platform/relay/users        { email }            → { userId, token }  (owner/admin mint)
 *   GET    /platform/relay/sessions                          → { sessions }
 *   POST   /platform/relay/sessions     { sessionId, ... }   → { session }
 *   GET    /platform/relay/sessions/:id                      → { session }
 *   DELETE /platform/relay/sessions/:id                      → { ok: true }
 *   GET    /platform/relay/sessions/:id/resume               → resume payload
 */
export function createRelayRoutes({ store, mintEnabled = () => true } = {}) {
  if (!store) return null;
  const authed = (headers) => {
    const raw = String(headers?.authorization || "");
    const m = raw.match(/^Bearer\s+(\S+)$/i);
    return m ? store.verify(m[1]) : null;
  };
  async function handle({ method, pathname, headers = {}, body = {} } = {}) {
    if (pathname === "/platform/relay/users" && method === "POST") {
      if (!mintEnabled(headers)) return { status: 403, body: { error: "relay user minting is disabled" } };
      try {
        const out = store.registerUser(body?.email);
        return { status: 201, body: { ok: true, userId: out.userId, token: out.token } };
      } catch (e) {
        return { status: e.code === "invalid_email" ? 400 : 503, body: { error: e.message, ...(e.code ? { code: e.code } : {}) } };
      }
    }
    if (!pathname.startsWith("/platform/relay/")) return null;
    let userId;
    try { userId = authed(headers); } catch (e) {
      if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } };
      throw e;
    }
    if (!userId) return { status: 401, body: { error: "unauthorized" } };
    if (pathname === "/platform/relay/sessions" && method === "GET") {
      return { status: 200, body: { ok: true, sessions: store.listSessions(userId).map(({ userId: _u, ...s }) => s) } };
    }
    if (pathname === "/platform/relay/sessions" && method === "POST") {
      try {
        const session = store.upsertSession(userId, body || {});
        const { userId: _u, ...safe } = session;
        return { status: 200, body: { ok: true, session: safe } };
      } catch (e) {
        if (e.code === "session_owned_by_other") return { status: 404, body: { error: "session not found" } };
        return { status: e.code === "invalid_session" ? 400 : 503, body: { error: e.message } };
      }
    }
    const m = pathname.match(SESSION_PATH);
    if (!m) return null;
    const [, sessionId, resume] = m;
    if (resume && method === "GET") {
      const payload = store.resumePayload(userId, sessionId);
      return payload ? { status: 200, body: payload } : { status: 404, body: { error: "session not found" } };
    }
    if (method === "GET") {
      const session = store.getSession(userId, sessionId);
      if (!session) return { status: 404, body: { error: "session not found" } };
      const { userId: _u, ...safe } = session;
      return { status: 200, body: { ok: true, session: safe } };
    }
    if (method === "DELETE") {
      return store.deleteSession(userId, sessionId) ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "session not found" } };
    }
    return { status: 405, body: { error: "method not allowed" } };
  }
  return { handle };
}
