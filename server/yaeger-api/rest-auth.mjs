/* Signed anonymous/user sessions for REST writes.
 *
 * A browser asks POST /api/session once, keeps the token in localStorage and
 * sends `Authorization: Bearer <token>` on writes. The token is a small
 * HMAC-SHA256 envelope — no database lookup, no cookies, no third-party auth.
 *
 * REST_AUTH_MODE:
 *   off     - never look at tokens (legacy behaviour)
 *   warn    - accept missing/invalid tokens, but reply with X-REST-Auth and
 *             count the event (default; safe to roll out before enforcing)
 *   enforce - writes need a valid, unexpired token
 *
 * REST_SESSION_SECRET must be identical across instances. If it is unset a
 * random secret is generated at boot (tokens stop working on restart), which
 * is fine for a single dev box but wrong for production.
 */
import crypto from "node:crypto";
import { note } from "./metrics.mjs";
import { logEvent } from "./log.mjs";
import { safeText } from "./rest-guard.mjs";

export const AUTH_MODES = Object.freeze(["off", "warn", "enforce"]);
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SUBJECT = 64;

export function authMode(env = process.env) {
  const raw = String(env.REST_AUTH_MODE || "warn").toLowerCase();
  return AUTH_MODES.includes(raw) ? raw : "warn";
}

function resolveSecret(env = process.env) {
  const configured = String(env.REST_SESSION_SECRET || "");
  if (configured.length >= 16) return { secret: Buffer.from(configured, "utf8"), generated: false };
  return { secret: crypto.randomBytes(32), generated: true };
}

function sign(secret, body) {
  return crypto.createHmac("sha256", secret).update(body).digest("base64url");
}

function sanitizeSubject(value) {
  return safeText(value, MAX_SUBJECT).replace(/[^A-Za-z0-9._:@-]/g, "");
}

/**
 * @param {object} [opts]
 * @param {string} [opts.mode]
 * @param {string} [opts.secret] raw secret (tests)
 * @param {number} [opts.ttlMs]
 * @param {() => number} [opts.now]
 */
export function createSessionAuth({ mode = authMode(), secret, ttlMs = DEFAULT_TTL_MS, now = () => Date.now(), log = null } = {}) {
  let key;
  if (secret) {
    key = Buffer.from(secret, "utf8");
  } else {
    const resolved = resolveSecret();
    key = resolved.secret;
    if (resolved.generated) {
      (log || { warn: (event, fields) => logEvent("warn", event, fields) }).warn?.("rest_auth.secret_generated", {
        hint: "set REST_SESSION_SECRET (>=16 chars) for stable sessions",
      });
    }
  }

  function issue({ userId, username } = {}) {
    const subject = sanitizeSubject(userId) || sanitizeSubject(username) || `anon-${crypto.randomBytes(6).toString("hex")}`;
    const issuedAt = now();
    const claims = {
      v: 1,
      sub: subject,
      name: safeText(username, 40) || undefined,
      iat: Math.floor(issuedAt / 1000),
      exp: Math.floor((issuedAt + ttlMs) / 1000),
      jti: crypto.randomBytes(8).toString("hex"),
    };
    const body = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    return {
      token: `${body}.${sign(key, body)}`,
      sub: subject,
      expiresAt: new Date(issuedAt + ttlMs).toISOString(),
      expiresAtMs: issuedAt + ttlMs,
      mode,
    };
  }

  function check(req) {
    if (mode === "off") return { ok: false, reason: "disabled", sub: null };
    const header = String(req.headers?.authorization || "");
    if (!header.startsWith("Bearer ")) return { ok: false, reason: "missing", sub: null };
    const token = header.slice(7).trim();
    const [body, signature] = token.split(".");
    if (!body || !signature) return { ok: false, reason: "invalid", sub: null };
    const expected = sign(key, body);
    const given = Buffer.from(signature);
    const wanted = Buffer.from(expected);
    if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) {
      return { ok: false, reason: "invalid", sub: null };
    }
    let claims;
    try {
      claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return { ok: false, reason: "invalid", sub: null };
    }
    if (!claims || claims.v !== 1 || typeof claims.sub !== "string") return { ok: false, reason: "invalid", sub: null };
    if (Number(claims.exp) * 1000 <= now()) return { ok: false, reason: "expired", sub: null };
    if (claims.exp - claims.iat > Math.ceil(ttlMs / 1000) + 60) return { ok: false, reason: "invalid", sub: null };
    return { ok: true, reason: "ok", sub: claims.sub, name: claims.name, claims };
  }

  function gate(req) {
    const result = check(req);
    if (result.ok) return { allowed: true, sub: result.sub, reason: "ok", mode };
    const allowed = mode !== "enforce";
    if (mode !== "off") note("rest_auth_events_total", { mode, reason: result.reason, allowed: String(allowed) });
    return { allowed, sub: null, reason: result.reason, mode };
  }

  return { mode, issue, check, gate, ttlMs };
}
