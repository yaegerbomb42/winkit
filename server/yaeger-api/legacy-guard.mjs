/* Shared safety layer for the legacy game namespaces (/ , /puckoff, /stickshot,
 * /gamewithfam, …). The `/mp` hub has its own stricter limits in mp.mjs; these
 * helpers keep the older per-game relays from being an easy DoS or grief vector.
 *
 * Everything here treats the client as hostile but stays permissive enough for
 * normal play: numbers are clamped, text is stripped/length-capped, unknown
 * shapes are dropped, and floods are throttled rather than disconnected.
 */
import { ROOM_ALPHABET, byteSize } from "./mp.mjs";
import { note } from "./metrics.mjs";

export const LEGACY_LIMITS = Object.freeze({
  default: { burst: 60, refill: 30 },
  relay: { burst: 240, refill: 120 }, // positions/inputs/snapshots
  chat: { burst: 8, refill: 1 }, // global chat + emotes
  llm: { burst: 3, refill: 0.1 }, // paid provider calls (6/minute sustained)
  room: { burst: 20, refill: 2 }, // create/join/matchmaking
  economy: { burst: 10, refill: 1 }, // quests/shop/contributions
  presence: { burst: 10, refill: 1 },
});

export const LEGACY_CAPS = Object.freeze({
  maxPuckRooms: 200,
  maxFamRooms: 200,
  maxRaidRooms: 100,
  maxStickRooms: 500,
  maxPuckPlayers: 4,
  maxFamPlayers: 16,
  maxPuckUsers: 5000,
  maxApiKeyEntries: 500,
  maxChatHistory: 50,
});

export function safeText(value, max = 200) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** IDs are socket ids / uids / room ids: short, printable, no separators we don't use. */
export function safeId(value, max = 64) {
  const id = String(value ?? "").trim();
  if (!id || id.length > max) return "";
  return /^[A-Za-z0-9_:-]+$/.test(id) ? id : "";
}

export function safeEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  if (!email || email.length > 120) return "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

export function clampNumber(value, min, max, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampVec3(value, limit = 1000) {
  if (!Array.isArray(value) || value.length < 3) return null;
  return [
    clampNumber(value[0], -limit, limit, 0),
    clampNumber(value[1], -limit, limit, 0),
    clampNumber(value[2], -limit, limit, 0),
  ];
}

export function safeColor(value, fallback = "#ffffff") {
  const color = String(value ?? "");
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : fallback;
}

/** "" when absent or invalid (legacy rooms use uppercase 4-8 char codes). */
export function normalizeRoomCode(value) {
  const code = String(value ?? "").trim().toUpperCase();
  if (code.length < 4 || code.length > 8) return "";
  for (const ch of code) if (!ROOM_ALPHABET.includes(ch)) return "";
  return code;
}

export function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Returns the value only if it serializes under maxBytes (circular → null). */
export function safeJson(value, maxBytes) {
  if (value === undefined || value === null) return {};
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > maxBytes) return null;
    return value;
  } catch {
    return null;
  }
}

export function createLegacyGuard({ now = () => Date.now(), limits = LEGACY_LIMITS, log = console } = {}) {
  function bucketFor(socket, name) {
    const cfg = limits[name] || limits.default;
    const buckets = socket.data.legacyBuckets || (socket.data.legacyBuckets = {});
    let bucket = buckets[name];
    if (!bucket) bucket = buckets[name] = { tokens: cfg.burst, last: now(), warnedAt: 0 };
    return { bucket, cfg };
  }

  return {
    /** true when the event is allowed; false when the caller should stop. */
    allow(socket, name = "default", cost = 1) {
      const { bucket, cfg } = bucketFor(socket, name);
      const at = now();
      const elapsed = Math.max(0, at - bucket.last) / 1000;
      bucket.last = at;
      bucket.tokens = Math.min(cfg.burst, bucket.tokens + elapsed * cfg.refill);
      if (bucket.tokens >= cost) {
        bucket.tokens -= cost;
        return true;
      }
      return false;
    },

    /**
     * Throttle helper: emits at most one warning per 2s and fails an ack if
     * present. `okKey` matches the ack shape of the event ("success" for room
     * ops, "ok" for chat/contribute callbacks).
     */
    limit(socket, name, event, ack, okKey = "success") {
      if (this.allow(socket, name)) return false;
      note("legacy_rate_limited_total", { scope: name });
      const { bucket } = bucketFor(socket, name);
      const at = now();
      if (at - bucket.warnedAt > 2000) {
        bucket.warnedAt = at;
        socket.emit("rate_limited", { event, message: "Too many messages. Slow down." });
      }
      if (typeof ack === "function") {
        ack({ [okKey]: false, error: "rate_limited", message: "Too many messages." });
      }
      return true;
    },
  };
}
