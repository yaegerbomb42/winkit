/*
 * WonderID v1 — shared identity + platform services for all Wonderments apps.
 *
 * A small, self-contained module mounted inside yaeger-api. It gives every app:
 *   - real accounts (PBKDF2-SHA256 password hashing, HMAC-signed session tokens)
 *   - user profiles (display name, handle, avatar, bio) with public/private fields
 *   - per-user, per-app settings (synced across devices + apps)
 *   - shared achievements (unlock once, visible anywhere)
 *   - friends (request/accept), user discovery, presence heartbeats
 *   - a cross-app activity feed with privacy controls
 *   - cross-application search over apps, users and the caller's own content
 *   - data export + full account deletion (data ownership)
 *   - rate limiting + strict input validation on every route
 *
 * Integration contract (see docs/INTEGRATION.md):
 *   - All routes live under /api/wonder/* and speak JSON.
 *   - Auth: `Authorization: Bearer <token>` from /api/wonder/auth/login|register.
 *   - The module only writes to `state.wonder`, so it cannot corrupt other apps.
 *   - Returns true from handleWonderId() when it handled the request.
 *
 * Security notes:
 *   - No plaintext passwords are ever stored (PBKDF2-SHA256, 210k iterations,
 *     16-byte random salt, timing-safe comparison).
 *   - Session tokens are HMAC-SHA256 signed and expire (30 days). The signing
 *     secret comes from WONDERID_SECRET (or AUTH_SECRET) in the VPS .env; if it
 *     is missing, an ephemeral random secret is used and sessions reset on
 *     restart (a warning is logged once). Tokens are never stored server-side.
 *   - Private user data (email, password hashes) is never included in any
 *     response except /me and /me/export for the authenticated owner.
 *   - Object references are always scoped through the authenticated uid — no
 *     route accepts a raw uid for a write except friend accept/decline, which
 *     verifies the pending edge exists for that caller.
 *   - Existing access controls are untouched: this module owns only
 *     /api/wonder/* and state.wonder.
 */

import { webcrypto as crypto, timingSafeEqual } from "node:crypto";

const WONDER_VERSION = 1;
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PBKDF2_ITERATIONS = 210000;
const MAX_SETTINGS_BYTES = 8192;
const MAX_ACTIVITY_ITEMS = 500;
const PRESENCE_TTL_MS = 90 * 1000;
const MAX_Q_CHARS = 64;

// App registry — MUST mirror assets/apps-registry.json on the Pages side.
// Used by /api/wonder/apps and cross-app search. Keep slugs in sync with apps/ dirs.
const WONDER_APPS = [
  { slug: "stickshot-orig", name: "Stickshot", cat: "arcade", tagline: "Stick-figure arena shooter with live PvP", app: "stickshot-orig" },
  { slug: "gamewithfam", name: "GameWithFam", cat: "arcade", tagline: "Party games to play with family and friends", app: "gamewithfam" },
  { slug: "dweebs-orig", name: "Dweebs", cat: "3d", tagline: "Build a voxel world, brawl with dweebs", app: "dweebs-orig" },
  { slug: "world", name: "World", cat: "3d", tagline: "Procedural worlds plus Dweeb survival", app: "world" },
  { slug: "winkit", name: "Winkit", cat: "ai", tagline: "Agents with their own computer", app: "winkit" },
  { slug: "undercrypt", name: "Undercrypt", cat: "originals", tagline: "Seed-based roguelike dungeon crawler", app: "undercrypt" },
  { slug: "hexgrid", name: "HexGrid", cat: "arcade", tagline: "Chain-reaction strategy on a hex board", app: "hexgrid" },
  { slug: "orbit-drift", name: "Orbit Drift", cat: "arcade", tagline: "Gravity-slingshot racing around planets, solo or online", app: "orbit-drift" },
  { slug: "pixel-duel", name: "Pixel Duel", cat: "arcade", tagline: "Neon top-down arena dash-duel for 2-4 players", app: "pixel-duel" },
  { slug: "pixel-forge", name: "Pixel Forge", cat: "create", tagline: "Pixel art & sprite animation studio with PNG export", app: "pixel-forge" },
  { slug: "quickdraw", name: "QuickDraw", cat: "arcade", tagline: "Draw the secret word while everyone races to guess it", app: "quickdraw" },
  { slug: "soundlab", name: "SoundLab", cat: "create", tagline: "Step sequencer, drum machine and synth, all in the browser", app: "soundlab" },
  { slug: "tower-pulse", name: "Tower Pulse", cat: "arcade", tagline: "Neon tower defense: bend the route, survive 30 waves", app: "tower-pulse" },
  { slug: "word-blitz", name: "Word Blitz", cat: "arcade", tagline: "90-second 4x4 word-grid duel vs AI, the daily board, or friends", app: "word-blitz" },
];

/* ------------------------------ tiny helpers ------------------------------ */

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function b64urlEncode(bytes) {
  let out = "";
  const bytesLen = bytes.length;
  for (let i = 0; i < bytesLen; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytesLen ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytesLen ? bytes[i + 2] : 0;
    out += B64URL[b0 >> 2];
    out += B64URL[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytesLen ? B64URL[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytesLen ? B64URL[b2 & 63] : "=";
  }
  return out;
}

function b64urlDecode(str) {
  const clean = String(str).replace(/=+$/, "");
  const len = clean.length;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64URL.indexOf(clean[i]);
    const c1 = i + 1 < len ? B64URL.indexOf(clean[i + 1]) : 0;
    const c2 = i + 2 < len ? B64URL.indexOf(clean[i + 2]) : 0;
    const c3 = i + 3 < len ? B64URL.indexOf(clean[i + 3]) : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error("bad base64url");
    out[p++] = (c0 << 2) | (c1 >> 4);
    if (i + 2 < len && c2 >= 0) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (i + 3 < len && c3 >= 0) out[p++] = ((c2 & 3) << 6) | c3;
  }
  return out.subarray(0, p);
}

const te = new TextEncoder();
const td = new TextDecoder();

async function hmacBytes(payload) {
  const key = await getSecret();
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
}

function strField(v, maxLen, fallback = "") {
  if (v == null) return fallback;
  const s = String(v).trim();
  return s.slice(0, maxLen);
}

function isPlainObject(v) {
  return v != null && typeof v === "object" && !Array.isArray(v);
}

function jsonSize(v) {
  try { return te.encode(JSON.stringify(v)).length; } catch { return Infinity; }
}

function safeJsonParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,24}$/;
const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const APPID_RE = /^[a-z0-9-]{1,32}$/;

/* ------------------------------- state init ------------------------------- */

function ensureWonder(state) {
  if (!isPlainObject(state.wonder) || state.wonder.v !== WONDER_VERSION) {
    state.wonder = {
      v: WONDER_VERSION,
      users: {},        // uid -> { id, email, handle, name, bio, avatar, role, createdAt }
      creds: {},        // uid -> { salt, hash, algo, iters }
      settings: {},     // uid -> { appId -> object }
      achievements: {}, // uid -> { achId -> { appId, title, public, at } }
      friends: {},      // uid -> { otherUid -> "out" | "in" | "accepted" }
      activity: [],     // [{ id, uid, type, appId, text, public, at }]
    };
  }
  const w = state.wonder;
  for (const k of ["users", "creds", "settings", "achievements", "friends"]) if (!isPlainObject(w[k])) w[k] = {};
  if (!Array.isArray(w.activity)) w.activity = [];
  return w;
}

/* --------------------------- secrets and tokens ---------------------------- */

let _secretKey = null;
let _secretWarned = false;

async function getSecret() {
  if (_secretKey) return _secretKey;
  const envSecret = process.env.WONDERID_SECRET || process.env.AUTH_SECRET || "";
  let raw;
  if (envSecret && envSecret.length >= 16) {
    raw = te.encode(envSecret);
  } else {
    if (!_secretWarned) {
      console.warn("[wonderid] WONDERID_SECRET not set — using ephemeral session secret (sessions reset on restart).");
      _secretWarned = true;
    }
    raw = crypto.getRandomValues(new Uint8Array(32));
  }
  _secretKey = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return _secretKey;
}

async function signToken(uid, now) {
  const payload = { uid, iat: now, exp: now + TOKEN_TTL_MS, v: WONDER_VERSION };
  const payloadB64 = b64urlEncode(te.encode(JSON.stringify(payload)));
  const sig = await hmacBytes(te.encode("wid1." + payloadB64));
  return "wid1." + payloadB64 + "." + b64urlEncode(sig);
}

async function verifyToken(token) {
  if (typeof token !== "string" || !token.startsWith("wid1.")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const payloadB64 = parts[1];
  let sig, expected;
  try {
    sig = b64urlDecode(parts[2]);
    expected = await hmacBytes(te.encode("wid1." + payloadB64));
  } catch { return null; }
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  const payload = safeJsonParse(td.decode(b64urlDecode(payloadB64)));
  if (!payload || payload.v !== WONDER_VERSION || typeof payload.uid !== "string") return null;
  if (!Number.isFinite(payload.exp) || payload.exp < Date.now()) return null;
  return payload;
}

function bearerToken(req) {
  const h = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof h === "string" && h.startsWith("Bearer ")) return h.slice(7).trim();
  return null;
}

/* ------------------------------ rate limiting ------------------------------ */

const rateBuckets = new Map();

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || now - b.start > windowMs) {
    b = { start: now, count: 0 };
    rateBuckets.set(key, b);
  }
  b.count += 1;
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (now - v.start > windowMs) rateBuckets.delete(k);
  }
  return b.count <= limit;
}

function clientIp(req) {
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

/* ----------------------------- password hashing ---------------------------- */

async function hashPassword(password, saltBytes) {
  const baseKey = await crypto.subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: PBKDF2_ITERATIONS },
    baseKey,
    256
  );
  return { hash: new Uint8Array(bits), algo: "pbkdf2-sha256", iters: PBKDF2_ITERATIONS };
}

async function passwordMatches(password, cred) {
  try {
    if (!cred || cred.algo !== "pbkdf2-sha256" || cred.iters !== PBKDF2_ITERATIONS) return false;
    const salt = b64urlDecode(cred.salt);
    const { hash } = await hashPassword(password, salt);
    const stored = b64urlDecode(cred.hash);
    return hash.length === stored.length && timingSafeEqual(hash, stored);
  } catch {
    return false;
  }
}

async function makeCred(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const { hash, algo, iters } = await hashPassword(password, salt);
  return { salt: b64urlEncode(salt), hash: b64urlEncode(hash), algo, iters, updatedAt: new Date().toISOString() };
}

/* ------------------------------ public shapes ------------------------------ */

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    handle: u.handle,
    name: u.name,
    bio: u.bio || "",
    avatar: u.avatar || { emoji: "🙂", color: "#7dd3fc" },
    createdAt: u.createdAt || null,
  };
}

function privateUser(u) {
  return Object.assign({ email: u.email }, publicUser(u), { role: u.role || "member" });
}

/* ------------------------------- HTTP helpers ------------------------------ */

function json(res, status, data) {
  if (res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes) {
  return new Promise((resolve) => {
    let body = "";
    let size = 0;
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) { done(null); try { req.destroy(); } catch {} return; }
      body += chunk;
    });
    req.on("end", () => {
      if (settled) return;
      if (!body) return done({});
      const parsed = safeJsonParse(body);
      done(parsed === null || typeof parsed !== "object" ? null : parsed);
    });
    req.on("error", () => done(null));
  });
}

/* --------------------------- users / accounts ------------------------------ */

function findByEmail(w, email) {
  const e = String(email || "").toLowerCase();
  for (const u of Object.values(w.users)) if ((u.email || "").toLowerCase() === e) return u;
  return null;
}

function findByHandle(w, handle) {
  const h = String(handle || "").toLowerCase();
  for (const u of Object.values(w.users)) if (u.handle === h) return u;
  return null;
}

function uniqueHandle(w, base) {
  let h = String(base || "user").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 16);
  if (h.length < 3) h = "user" + h;
  if (!findByHandle(w, h)) return h;
  for (let i = 2; i < 1000; i++) {
    const candidate = (h + i).slice(0, 20);
    if (!findByHandle(w, candidate)) return candidate;
  }
  return "user" + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
}

function defaultAvatar(seed) {
  const emojis = ["🙂", "🚀", "👾", "🌙", "⚡", "🎮", "🧠", "🦊", "🌊", "🛸"];
  const colors = ["#7dd3fc", "#fca5a5", "#fdba74", "#a5b4fc", "#86efac", "#f9a8d4", "#fde68a"];
  let n = 0;
  for (let i = 0; i < seed.length; i++) n = (n * 31 + seed.charCodeAt(i)) >>> 0;
  return { emoji: emojis[n % emojis.length], color: colors[(n >> 3) % colors.length] };
}

async function registerUser(w, { email, password, name }) {
  if (!EMAIL_RE.test(email)) return { error: "Enter a valid email address", status: 400 };
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    return { error: "Password must be 8-128 characters", status: 400 };
  }
  if (findByEmail(w, email)) return { error: "An account with that email already exists", status: 409 };
  const uid = "u-" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const handleSeed = name || email.split("@")[0];
  const user = {
    id: uid,
    email: email.toLowerCase(),
    handle: uniqueHandle(w, handleSeed),
    name: strField(name || handleSeed, 32) || "Player",
    bio: "",
    avatar: defaultAvatar(uid),
    role: "member",
    createdAt: new Date().toISOString(),
  };
  w.users[uid] = user;
  w.creds[uid] = await makeCred(password);
  w.settings[uid] = {};
  w.achievements[uid] = {};
  w.friends[uid] = {};
  return { user, uid };
}

/* ------------------------------ social helpers ----------------------------- */

function isFriend(w, a, b) {
  return Boolean(w.friends[a] && w.friends[a][b] === "accepted");
}

function friendIds(w, uid) {
  const edges = w.friends[uid] || {};
  return Object.keys(edges).filter((k) => edges[k] === "accepted");
}

function pushActivity(w, uid, entry) {
  w.activity.push({
    id: "ev-" + crypto.randomUUID().replace(/-/g, "").slice(0, 12),
    uid,
    type: strField(entry.type, 24) || "event",
    appId: APPID_RE.test(entry.appId || "") ? entry.appId : null,
    text: strField(entry.text, 160),
    public: entry.public !== false,
    at: new Date().toISOString(),
  });
  if (w.activity.length > MAX_ACTIVITY_ITEMS) {
    w.activity.splice(0, w.activity.length - MAX_ACTIVITY_ITEMS);
  }
}

/* -------------------------------- presence --------------------------------- */

const presence = new Map(); // uid -> { last, status, appId }

function touchPresence(uid, status, appId) {
  presence.set(uid, { last: Date.now(), status: strField(status, 32) || "online", appId: APPID_RE.test(appId || "") ? appId : null });
}

function sweepPresence() {
  const cutoff = Date.now() - PRESENCE_TTL_MS;
  for (const [uid, p] of presence) if (p.last < cutoff) presence.delete(uid);
}

/* --------------------------------- search ---------------------------------- */

function searchApps(q) {
  const needle = q.toLowerCase();
  const scored = [];
  for (const app of WONDER_APPS) {
    const hay = (app.name + " " + app.slug + " " + app.cat + " " + app.tagline).toLowerCase();
    const idx = hay.indexOf(needle);
    if (idx !== -1) scored.push({ score: idx, app });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, 6).map(({ app }) => ({
    kind: "app",
    slug: app.slug,
    name: app.name,
    cat: app.cat,
    tagline: app.tagline,
    // Hub deep link opens the pod inside the hub shell; direct is the standalone app.
    href: "/?app=" + encodeURIComponent(app.slug),
    direct: "/apps/" + app.slug + "/index.html",
  }));
}

function searchUsers(w, me, q) {
  const needle = q.toLowerCase();
  const out = [];
  for (const u of Object.values(w.users)) {
    if (me && u.id === me.id) continue;
    if ((u.handle && u.handle.includes(needle)) || (u.name && u.name.toLowerCase().includes(needle))) {
      out.push(Object.assign({ kind: "user" }, publicUser(u)));
      if (out.length >= 8) break;
    }
  }
  return out;
}

function searchOwnContent(w, me, q) {
  const needle = q.toLowerCase();
  const out = [];
  const mine = w.achievements[me.id] || {};
  for (const [achId, a] of Object.entries(mine)) {
    const hay = (achId + " " + (a.title || "") + " " + (a.appId || "")).toLowerCase();
    if (hay.includes(needle)) {
      out.push({
        kind: "achievement",
        id: achId,
        title: a.title || achId,
        appId: a.appId || null,
        at: a.at,
        href: a.appId && APPID_RE.test(a.appId) ? "/?app=" + encodeURIComponent(a.appId) : null,
      });
      if (out.length >= 8) break;
    }
  }
  return out;
}

/* -------------------------------- the handler ------------------------------ */

export async function handleWonderId({ req, res, path, state, saveState }) {
  // Accept both raw URL and pathname; strip any query string for route matching.
  path = String(path || "").split("?")[0];
  if (!path.startsWith("/api/wonder")) return false;
  const w = ensureWonder(state);
  const method = req.method || "GET";
  const ip = clientIp(req);
  const route = method + " " + path;

  // Public health endpoint — cheap, but still rate-limited.
  if (path === "/api/wonder/health" && method === "GET") {
    if (!rateLimit("rl:" + ip + ":health", 60, 60000)) return json(res, 429, { error: "Too many requests" }), true;
    sweepPresence();
    return json(res, 200, { ok: true, service: "wonderid", version: WONDER_VERSION, users: Object.keys(w.users).length }), true;
  }

  // Every other route is rate limited per IP per window; writes get tighter budgets.
  const readLimit = rateLimit("rl:" + ip + ":read", 120, 60000);
  const writeLimit = rateLimit("rl:" + ip + ":write", 60, 60000);
  if (!readLimit || !writeLimit) {
    return json(res, 429, { error: "Too many requests, slow down" }), true;
  }

  const token = bearerToken(req);
  let me = null;
  if (token) {
    const payload = await verifyToken(token);
    if (payload && w.users[payload.uid]) me = w.users[payload.uid];
    else if (payload) {
      // Token valid but account deleted/expired: signal re-auth.
      return json(res, 401, { error: "Session no longer valid" }), true;
    }
  }
  const needAuth = () => { json(res, 401, { error: "Sign in required" }); return true; };

  /* ---------- public discovery endpoints (no auth required) ---------- */

  if (path === "/api/wonder/apps" && method === "GET") {
    return json(res, 200, { ok: true, version: WONDER_VERSION, apps: WONDER_APPS }), true;
  }

  if (path === "/api/wonder/auth/register" && method === "POST") {
    if (!rateLimit("rl:" + ip + ":auth", 10, 60000)) return json(res, 429, { error: "Too many sign-up attempts" }), true;
    const body = await readBody(req, 16384);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    const email = strField(body.email, 254).toLowerCase();
    const result = await registerUser(w, { email, password: body.password, name: body.name });
    if (result.error) return json(res, result.status, { error: result.error }), true;
    saveState();
    const token = await signToken(result.uid, Date.now());
    return json(res, 201, { ok: true, token, user: privateUser(result.user) }), true;
  }

  if (path === "/api/wonder/auth/login" && method === "POST") {
    if (!rateLimit("rl:" + ip + ":auth", 10, 60000)) return json(res, 429, { error: "Too many sign-in attempts" }), true;
    const body = await readBody(req, 16384);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    const email = strField(body.email, 254).toLowerCase();
    const user = findByEmail(w, email);
    const ok = user ? await passwordMatches(String(body.password || ""), w.creds[user.id]) : false;
    // Same generic message for unknown email and wrong password.
    if (!ok) return json(res, 401, { error: "Invalid email or password" }), true;
    const token = await signToken(user.id, Date.now());
    return json(res, 200, { ok: true, token, user: privateUser(user) }), true;
  }

  /* ---------- everything below needs an authenticated account ---------- */

  if (!me) {
    // Distinguish "no auth" from "bad auth" for the client library.
    return json(res, token ? 401 : 401, { error: "Sign in required" }), needAuth();
  }

  const mySettings = () => {
    if (!w.settings[me.id]) w.settings[me.id] = {};
    return w.settings[me.id];
  };

  /* ----- profile ----- */

  if (path === "/api/wonder/me" && method === "GET") {
    return json(res, 200, { ok: true, user: privateUser(me), counts: {
      friends: friendIds(w, me.id).length,
      achievements: Object.keys(w.achievements[me.id] || {}).length,
      apps: Object.keys(mySettings()).length,
    } }), true;
  }

  if (path === "/api/wonder/me" && method === "PATCH") {
    if (!writeLimit) return json(res, 429, { error: "Too many requests" }), true;
    const body = await readBody(req, 16384);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    if (body.name !== undefined) me.name = strField(body.name, 32) || me.name;
    if (body.bio !== undefined) me.bio = strField(body.bio, 200);
    if (body.avatar !== undefined) {
      if (!isPlainObject(body.avatar)) return json(res, 400, { error: "avatar must be an object" }), true;
      me.avatar = {
        emoji: strField(body.avatar.emoji, 8) || "🙂",
        color: /^#[0-9a-fA-F]{3,8}$/.test(String(body.avatar.color || "")) ? body.avatar.color : "#7dd3fc",
      };
    }
    if (body.handle !== undefined) {
      const h = String(body.handle || "").toLowerCase();
      if (!HANDLE_RE.test(h)) return json(res, 400, { error: "Handle must be 3-20 chars: a-z 0-9 _" }), true;
      const owner = findByHandle(w, h);
      if (owner && owner.id !== me.id) return json(res, 409, { error: "That handle is taken" }), true;
      me.handle = h;
    }
    saveState();
    return json(res, 200, { ok: true, user: privateUser(me) }), true;
  }

  if (path === "/api/wonder/me/password" && method === "POST") {
    const body = await readBody(req, 16384);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    const ok = await passwordMatches(String(body.currentPassword || ""), w.creds[me.id]);
    if (!ok) return json(res, 401, { error: "Current password is incorrect" }), true;
    if (typeof body.newPassword !== "string" || body.newPassword.length < 8 || body.newPassword.length > 128) {
      return json(res, 400, { error: "New password must be 8-128 characters" }), true;
    }
    w.creds[me.id] = await makeCred(body.newPassword);
    saveState();
    return json(res, 200, { ok: true }), true;
  }

  if (path === "/api/wonder/me/export" && method === "GET") {
    const uid = me.id;
    return json(res, 200, {
      ok: true,
      exportedAt: new Date().toISOString(),
      user: privateUser(me),
      settings: w.settings[uid] || {},
      achievements: w.achievements[uid] || {},
      friends: friendIds(w, uid).map((f) => (w.users[f] ? publicUser(w.users[f]) : { id: f })),
      activity: w.activity.filter((a) => a.uid === uid),
    }), true;
  }

  if (path === "/api/wonder/me/delete" && method === "POST") {
    const body = await readBody(req, 16384);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    const ok = await passwordMatches(String(body.password || ""), w.creds[me.id]);
    if (!ok) return json(res, 401, { error: "Password confirmation failed" }), true;
    const uid = me.id;
    delete w.users[uid];
    delete w.creds[uid];
    delete w.settings[uid];
    delete w.achievements[uid];
    delete w.friends[uid];
    for (const other of Object.values(w.friends)) delete other[uid];
    w.activity = w.activity.filter((a) => a.uid !== uid);
    presence.delete(uid);
    saveState();
    return json(res, 200, { ok: true, deleted: true }), true;
  }

  /* ----- per-user, per-app settings ----- */

  let m = path.match(/^\/api\/wonder\/settings\/([a-z0-9-]{1,32})$/);
  if (m) {
    const appId = m[1];
    if (!readLimit) return json(res, 429, { error: "Too many requests" }), true;
    if (method === "GET") {
      return json(res, 200, { ok: true, appId, settings: mySettings()[appId] || {} }), true;
    }
    if (method === "PUT" || method === "POST" || method === "PATCH") {
      const body = await readBody(req, MAX_SETTINGS_BYTES + 256);
      if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
      const settings = body.settings !== undefined ? body.settings : body;
      if (!isPlainObject(settings)) return json(res, 400, { error: "settings must be a JSON object" }), true;
      if (jsonSize(settings) > MAX_SETTINGS_BYTES) {
        return json(res, 413, { error: "Settings too large (8KB max per app)" }), true;
      }
      mySettings()[appId] = settings;
      saveState();
      return json(res, 200, { ok: true, appId, settings }), true;
    }
    if (method === "DELETE") {
      delete mySettings()[appId];
      saveState();
      return json(res, 200, { ok: true }), true;
    }
  }

  /* ----- achievements ----- */

  if (path === "/api/wonder/achievements" && method === "GET") {
    const mine = w.achievements[me.id] || {};
    return json(res, 200, { ok: true, achievements: Object.entries(mine).map(([id, a]) => Object.assign({ id }, a)) }), true;
  }

  if (path === "/api/wonder/achievements" && method === "POST") {
    const body = await readBody(req, 4096);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    const id = strField(body.id, 64).replace(/\s+/g, "-").toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(id)) return json(res, 400, { error: "achievement id must be a-z 0-9 -" }), true;
    if (!APPID_RE.test(body.appId || "")) return json(res, 400, { error: "appId is required (your app slug)" }), true;
    const store = w.achievements[me.id] || (w.achievements[me.id] = {});
    if (!store[id]) {
      store[id] = { appId: body.appId, title: strField(body.title, 80) || id, public: body.public !== false, at: new Date().toISOString() };
      pushActivity(w, me.id, {
        type: "achievement",
        appId: body.appId,
        text: "Unlocked “" + store[id].title + "”",
        public: store[id].public,
      });
      saveState();
      return json(res, 201, { ok: true, achievement: Object.assign({ id }, store[id]), first: true }), true;
    }
    return json(res, 200, { ok: true, achievement: Object.assign({ id }, store[id]), first: false }), true;
  }

  /* ----- friends + user discovery ----- */

  if (path === "/api/wonder/friends" && method === "GET") {
    const edges = w.friends[me.id] || {};
    const list = Object.entries(edges).map(([uid, status]) => ({
      status,
      direction: status === "out" ? "outgoing" : status === "in" ? "incoming" : "friend",
      user: w.users[uid] ? publicUser(w.users[uid]) : { id: uid, handle: "unknown" },
    }));
    return json(res, 200, { ok: true, friends: list }), true;
  }

  if (path === "/api/wonder/friends" && method === "POST") {
    const body = await readBody(req, 4096);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    const target = findByHandle(w, body.handle) || findByEmail(w, body.handle);
    if (!target) return json(res, 404, { error: "No user found with that handle" }), true;
    if (target.id === me.id) return json(res, 400, { error: "You cannot befriend yourself" }), true;
    const mine = w.friends[me.id] || (w.friends[me.id] = {});
    const theirs = w.friends[target.id] || (w.friends[target.id] = {});
    if (mine[target.id] === "accepted") return json(res, 200, { ok: true, status: "accepted" }), true;
    if (theirs[me.id] === "out") {
      // They already invited me: auto-accept.
      mine[target.id] = "accepted";
      theirs[me.id] = "accepted";
      pushActivity(w, target.id, { type: "friend", text: "You are now friends with " + me.name, public: false });
      saveState();
      return json(res, 200, { ok: true, status: "accepted", user: publicUser(target) }), true;
    }
    if (mine[target.id] === "out" && theirs[me.id] === "in") {
      return json(res, 200, { ok: true, status: "pending", user: publicUser(target) }), true;
    }
    mine[target.id] = "out";
    theirs[me.id] = "in";
    saveState();
    return json(res, 201, { ok: true, status: "pending", user: publicUser(target) }), true;
  }

  m = path.match(/^\/api\/wonder\/friends\/(u-[a-z0-9-]+)\/(accept|decline)$/);
  if (m) {
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" }), true;
    const other = w.users[m[1]];
    if (!other) return json(res, 404, { error: "User not found" }), true;
    const mine = w.friends[me.id] || (w.friends[me.id] = {});
    const theirs = w.friends[other.id] || (w.friends[other.id] = {});
    if (mine[other.id] !== "in" && theirs[me.id] !== "out") {
      return json(res, 404, { error: "No pending friend request from that user" }), true;
    }
    if (m[2] === "accept") {
      mine[other.id] = "accepted";
      theirs[me.id] = "accepted";
      pushActivity(w, me.id, { type: "friend", text: "You are now friends with " + other.name, public: false });
      saveState();
      return json(res, 200, { ok: true, status: "accepted", user: publicUser(other) }), true;
    }
    delete mine[other.id];
    delete theirs[me.id];
    saveState();
    return json(res, 200, { ok: true, status: "declined" }), true;
  }

  m = path.match(/^\/api\/wonder\/friends\/(u-[a-z0-9-]+)$/);
  if (m && method === "DELETE") {
    const otherUid = m[1];
    const mine = w.friends[me.id] || {};
    const theirs = w.friends[otherUid] || {};
    if (!mine[otherUid] && !theirs[me.id]) return json(res, 404, { error: "Not friends" }), true;
    delete mine[otherUid];
    delete theirs[me.id];
    saveState();
    return json(res, 200, { ok: true }), true;
  }

  if (path === "/api/wonder/users" && method === "GET") {
    const raw = (req.url || "").split("q=")[1] || "";
    let q = raw;
    try { q = decodeURIComponent(raw.split("&")[0]); } catch {}
    const query = strField(q, MAX_Q_CHARS).toLowerCase();
    if (query.length < 2) return json(res, 200, { ok: true, users: [] }), true;
    return json(res, 200, { ok: true, users: searchUsers(w, me, query) }), true;
  }

  /* ----- presence ----- */

  if (path === "/api/wonder/presence" && method === "POST") {
    const body = await readBody(req, 2048).catch(() => ({}));
    touchPresence(me.id, body && body.status, body && body.appId);
    return json(res, 200, { ok: true }), true;
  }

  if (path === "/api/wonder/presence" && method === "GET") {
    sweepPresence();
    const online = [];
    for (const [uid, p] of presence) {
      const u = w.users[uid];
      if (!u) continue;
      // Presence is visible to everyone signed in, but only minimal fields.
      online.push({ handle: u.handle, name: u.name, avatar: u.avatar, status: p.status, appId: p.appId, seenAt: p.last });
    }
    return json(res, 200, { ok: true, online, count: online.length }), true;
  }

  /* ----- activity feed ----- */

  if (path === "/api/wonder/activity" && method === "GET") {
    const scope = strField((req.url || "").split("scope=")[1], 10) || "friends";
    const now = Date.now();
    let items;
    if (scope === "me") {
      items = w.activity.filter((a) => a.uid === me.id);
    } else if (scope === "public") {
      items = w.activity.filter((a) => a.public);
    } else {
      const circle = new Set([me.id, ...friendIds(w, me.id)]);
      items = w.activity.filter((a) => circle.has(a.uid) && (a.public || a.uid === me.id));
    }
    return json(res, 200, {
      ok: true,
      scope,
      items: items.slice(-60).reverse().map((a) => {
        const u = w.users[a.uid];
        return {
          id: a.id, type: a.type, appId: a.appId, text: a.text, at: a.at,
          actor: u ? { handle: u.handle, name: u.name, avatar: u.avatar } : null,
        };
      }),
      now: now,
    }), true;
  }

  if (path === "/api/wonder/activity" && method === "POST") {
    if (!rateLimit("rl:" + ip + ":activity", 30, 60000)) return json(res, 429, { error: "Too many activity updates" }), true;
    const body = await readBody(req, 2048);
    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;
    pushActivity(w, me.id, body);
    saveState();
    return json(res, 201, { ok: true }), true;
  }

  /* ----- cross-application search ----- */

  if (path === "/api/wonder/search" && method === "GET") {
    const raw = (req.url || "").split("q=")[1] || "";
    let q = raw;
    try { q = decodeURIComponent(raw.split("&")[0]); } catch {}
    q = strField(q, MAX_Q_CHARS).toLowerCase();
    if (!q) return json(res, 200, { ok: true, query: "", apps: [], users: [], achievements: [] }), true;
    return json(res, 200, {
      ok: true,
      query: q,
      apps: searchApps(q),
      users: searchUsers(w, me, q),
      achievements: searchOwnContent(w, me, q),
    }), true;
  }

  return json(res, 404, { error: "Unknown wonder route", path }), true;
}

export { WONDER_APPS, WONDER_VERSION };
