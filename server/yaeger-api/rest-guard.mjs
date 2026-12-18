/* Validation and rate limiting for REST writes.
 *
 * The realtime namespaces treat browsers as untrusted; the HTTP API has to do
 * the same. This module is deliberately dependency-free:
 *   - schema helpers for scores / KV / progress writes
 *   - per-key (IP + scope) token buckets
 *   - size caps enforced before values reach state or the disk
 */
import { note } from "./metrics.mjs";

/** Plausible per-run ceilings for known games; unknown games use maxScore. */
export const SCORE_CEILINGS = Object.freeze({
  "star-rider": 5_000_000,
  stickshot: 1_000_000,
  puckoff: 100_000,
  "pixel-duel": 250_000,
  hexgrid: 250_000,
});

const SCORE_ALIASES = Object.freeze({
  starrider: "star-rider",
  pixelduel: "pixel-duel",
  puckoff: "puckoff",
});

export const REST_LIMITS = Object.freeze({
  maxGameLength: 32,
  maxPlayerLength: 24,
  maxMetaLength: 40,
  maxScore: 1_000_000_000,
  maxKvValueBytes: 64 * 1024,
  maxKvKeysPerNamespace: 2_000,
  maxKvNamespaces: 200,
  maxNodeBytes: 8 * 1024,
  maxSessionBytes: 32 * 1024,
  maxSessions: 1_000,
  scoreBucket: Object.freeze({ capacity: 60, refillPerSec: 1 }),
  kvBucket: Object.freeze({ capacity: 120, refillPerSec: 2 }),
  progressBucket: Object.freeze({ capacity: 120, refillPerSec: 2 }),
});

const CONTROL = /[\u0000-\u001f\u007f]/g;

export function safeText(value, max) {
  return String(value ?? "")
    .replace(CONTROL, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function byteSize(value) {
  if (value === undefined) return 0;
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? Buffer.byteLength(text, "utf8") : Infinity;
  } catch {
    return Infinity;
  }
}

export function clientIp(req) {
  const forwarded = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket?.remoteAddress || "unknown";
}

export function sanitizeSlug(value, max = 32) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, max);
}

export function isSlug(value, max = 32) {
  return typeof value === "string" && value.length > 0 && value.length <= max && /^[a-z0-9_-]+$/.test(value);
}

export function isKvKey(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 64 && /^[A-Za-z0-9._:-]+$/.test(value);
}

export function validateScore(body, limits = REST_LIMITS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "body must be an object" };
  const raw = Number(body.score);
  if (!Number.isFinite(raw) || raw < 0 || raw > limits.maxScore) {
    return { ok: false, error: `score must be a number between 0 and ${limits.maxScore}` };
  }
  const rawGame = sanitizeSlug(body.game || "stickshot", limits.maxGameLength) || "stickshot";
  const game = SCORE_ALIASES[rawGame] || rawGame;
  const ceiling = SCORE_CEILINGS[game] ?? limits.maxScore;
  if (raw > ceiling) return { ok: false, error: `score exceeds the plausible ceiling for ${game} (${ceiling})` };
  const player = safeText(body.player, limits.maxPlayerLength);
  if (!player) return { ok: false, error: "player is required" };
  const entry = {
    game,
    player,
    score: Math.floor(raw),
    meta: safeText(body.meta, limits.maxMetaLength),
  };
  return { ok: true, entry };
}

export function validateKvWrite({ body, limits = REST_LIMITS } = {}) {
  if (body === undefined) return { ok: false, error: "body is required" };
  if (byteSize(body) > limits.maxKvValueBytes) return { ok: false, error: `value exceeds ${limits.maxKvValueBytes} bytes` };
  return { ok: true, value: body };
}

export function validateProgressNode(body, limits = REST_LIMITS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "body must be an object" };
  if (byteSize(body) > limits.maxNodeBytes) return { ok: false, error: `body exceeds ${limits.maxNodeBytes} bytes` };
  return { ok: true, value: body };
}

export function validateSession(body, limits = REST_LIMITS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "body must be an object" };
  if (byteSize(body) > limits.maxSessionBytes) return { ok: false, error: `body exceeds ${limits.maxSessionBytes} bytes` };
  return { ok: true, value: body };
}

export function createRestGuard({ limits = REST_LIMITS, now = () => Date.now() } = {}) {
  const buckets = new Map();

  function allow(key, policy) {
    const at = now();
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { tokens: policy.capacity, last: at };
      buckets.set(key, bucket);
    }
    const elapsed = Math.max(0, at - bucket.last) / 1000;
    bucket.last = at;
    bucket.tokens = Math.min(policy.capacity, bucket.tokens + elapsed * policy.refillPerSec);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }
    note("rest_rate_limited_total", { bucket: key.split(":")[0] });
    return false;
  }

  return {
    limits,
    allow,
    score: (body) => validateScore(body, limits),
    kv: (body) => validateKvWrite({ body, limits }),
    node: (body) => validateProgressNode(body, limits),
    session: (body) => validateSession(body, limits),
    buckets,
    sweep() {
      // Bound the bucket map: drop idle keys (restart at full capacity).
      if (buckets.size < 5_000) return;
      const at = now();
      for (const [key, bucket] of buckets) {
        if (at - bucket.last > 10 * 60_000) buckets.delete(key);
      }
    },
  };
}

export const restGuard = createRestGuard();
