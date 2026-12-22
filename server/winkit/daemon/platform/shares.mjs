// Platform replay share links: read-only, expiring, revocable, owner-scoped.
// The raw token is returned once and never stored — only its SHA-256 hash is
// persisted. The shared payload is built from the caller's own events and is
// deep-redacted before it can leave through the public route.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync, readJsonStoreSync, storeCorruptError } from "../core/atomic-files.mjs";
import { reconstructReplay, redactTelemetryValue } from "../../shared/telemetry-events.mjs";

export const SHARE_TTL_DEFAULT_MS = 7 * 24 * 60 * 60 * 1000;
export const SHARE_TTL_MIN_MS = 60 * 60 * 1000;
export const SHARE_TTL_MAX_MS = 30 * 24 * 60 * 60 * 1000;
export const SHARE_TOKEN_RE = /^wkt_[A-Za-z0-9_-]{32,}$/;
export const SHARE_PATH_PREFIX = "/platform/shared/";

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

export const SHARE_MAX_PER_USER = 50; // estimate: live links per user

export class PlatformShareStore {
  constructor({ dir, now = Date.now, ttlMs = SHARE_TTL_DEFAULT_MS, randomBytes = crypto.randomBytes, maxEvents = 500, maxSharesPerUser = SHARE_MAX_PER_USER } = {}) {
    if (!dir) throw new Error("PlatformShareStore requires a dir");
    this.dir = dir;
    this.file = path.join(dir, "shares.json");
    this.now = now;
    this.ttlMs = ttlMs;
    this.randomBytes = randomBytes;
    this.maxEvents = maxEvents;
    const cap = Math.floor(Number(maxSharesPerUser));
    this.maxSharesPerUser = Number.isFinite(cap) && cap >= 1 ? Math.min(1000, cap) : SHARE_MAX_PER_USER;
  }

  read() {
    const data = readJsonStoreSync(this.file, { maxBytes: 128 * 1024 * 1024, label: "shares store" });
    if (data === null) return [];
    if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.shares) ||
        !data.shares.every((s) => s && typeof s === "object" && !Array.isArray(s))) throw storeCorruptError("shares store");
    return data.shares;
  }

  write(shares) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(this.file, JSON.stringify({ v: 1, shares }));
  }

  live(shares = this.read()) {
    const t = this.now();
    return shares.filter((s) => !s.revokedAt && Number(s.expiresAt) > t);
  }

  create(userId, { sessionId = null, events = [], ttlMs = this.ttlMs } = {}) {
    if (typeof userId !== "string" || !userId) throw new TypeError("userId is required");
    if (!Array.isArray(events)) throw new TypeError("events must be an array");
    const ttl = Math.max(SHARE_TTL_MIN_MS, Math.min(SHARE_TTL_MAX_MS, Number(ttlMs) || this.ttlMs));
    const token = "wkt_" + this.randomBytes(32).toString("base64url");
    const snapshot = redactTelemetryValue(events.slice(-this.maxEvents));
    const record = {
      id: this.randomBytes(9).toString("base64url"),
      userId: String(userId),
      sessionId: typeof sessionId === "string" ? sessionId.slice(0, 80) : null,
      tokenHash: hashToken(token),
      events: snapshot,
      createdAt: this.now(),
      expiresAt: this.now() + ttl,
      revokedAt: null,
    };
    // Bound live links per user (oldest evicted first; other users
    // untouched): each record snapshots up to maxEvents events (~0.29MB at
    // the 500-event cap, measured) and create() rewrites the whole store,
    // so unbounded links are unbounded disk + quadratic write/parse cost.
    // Evicted tokens resolve null, exactly like revoked/expired ones.
    const live = this.live();
    const mine = live.filter((s) => s.userId === record.userId)
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    const evict = new Set(mine.slice(0, Math.max(0, mine.length + 1 - this.maxSharesPerUser)).map((s) => s.id));
    this.write([...live.filter((s) => !evict.has(s.id)), record]);
    return {
      id: record.id,
      token,
      path: SHARE_PATH_PREFIX + token,
      sessionId: record.sessionId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    };
  }

  list(userId) {
    return this.live()
      .filter((s) => s.userId === String(userId))
      .map((s) => ({ id: s.id, sessionId: s.sessionId, createdAt: s.createdAt, expiresAt: s.expiresAt }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  revoke(userId, id) {
    const shares = this.read();
    let hit = false;
    const next = shares.map((s) => {
      if (s.id === id && s.userId === String(userId) && !s.revokedAt) {
        hit = true;
        return { ...s, revokedAt: this.now() };
      }
      return s;
    });
    if (hit) this.write(this.live(next));
    return hit;
  }

  /** Resolve a presented token to its redacted, read-only replay, or null. */
  resolve(token) {
    if (!SHARE_TOKEN_RE.test(String(token || ""))) return null;
    const presented = Buffer.from(hashToken(token), "hex");
    for (const s of this.live()) {
      const stored = Buffer.from(String(s.tokenHash || ""), "hex");
      if (stored.length === presented.length && crypto.timingSafeEqual(stored, presented)) {
        return {
          id: s.id,
          sessionId: s.sessionId,
          shared: true,
          readOnly: true,
          expiresAt: s.expiresAt,
          replay: reconstructReplay(Array.isArray(s.events) ? s.events : []),
        };
      }
    }
    return null;
  }
}
