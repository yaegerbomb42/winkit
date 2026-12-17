import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import nodePath from "node:path";
import { setupRealtime, getOrCreatePuckUser } from "./realtime.mjs";
import { handleWonderId } from "./wonderid.mjs";
import { restGuard, clientIp, isSlug, isKvKey } from "./rest-guard.mjs";
import { createSessionAuth } from "./rest-auth.mjs";
import { sharedRateLimiterFromEnv } from "./redis-rate-limit.mjs";
import { metrics, renderPrometheus } from "./metrics.mjs";
import { logEvent } from "./log.mjs";

const PORT = Number(process.env.PORT || 3099);
const LITELLM_URL = process.env.LITELLM_URL || "http://litellm:4000";
const LITELLM_KEY = process.env.LITELLM_MASTER_KEY || "";
// Admin-token guard for /api/admin/* (except the public rooms listing).
// Fail-closed: when YAEGER_ADMIN_TOKEN is unset on the VPS, admin endpoints
// deny everyone. Set it in the VPS .env (never in this repo) to re-enable.
const ADMIN_TOKEN = String(process.env.YAEGER_ADMIN_TOKEN || "").trim();
const DATA_FILE = process.env.YAEGER_STATE_FILE || "/data/state.json";
const MAX_BODY = 2e6;
const MAX_TOKENS_CAP = 4096;
const sessionAuth = createSessionAuth();

// Optional Redis-backed budgets shared by every API instance. Until the
// connection is ready (or if Redis is down) requests use the local bucket.
let sharedLimiter = null;
let sharedLimiterSettled = false;
const sharedLimiterReady = sharedRateLimiterFromEnv()
  .then((limiter) => { sharedLimiter = limiter; return limiter; })
  .catch(() => null)
  .finally(() => { sharedLimiterSettled = true; });

async function limitRest(key, policy) {
  if (sharedLimiter) {
    const shared = await sharedLimiter.allow(key, policy);
    if (shared !== null) return shared;
  }
  return restGuard.allow(key, policy);
}

/** Gate a REST write. Returns the gate (with `sub`) or null after replying 401. */
function writeAuth(req, res, scope) {
  const gate = sessionAuth.gate(req);
  if (sessionAuth.mode !== "off") res.setHeader("X-REST-Auth", gate.reason);
  if (!gate.allowed) {
    metrics.note("rest_auth_rejected_total", { scope, reason: gate.reason });
    json(res, 401, {
      error: "A session token is required for this write. POST /api/session first.",
      code: "auth_required",
      scope,
    });
    return null;
  }
  return gate;
}

const ALLOWED_ORIGINS = new Set([
  "https://yaegerbomb42.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:18421",
]);

const TIERS = new Set(["smart-fast", "smart-code", "smart-reasoning", "smart-creative"]);

function loadState() {
  const defaults = {
    swarmTasks: [
      {
        id: "task-boot-1",
        title: "Initialize SwarmConnect + LiteLLM Smart Router",
        description: "Connected 37 Groq, Mistral, and NVIDIA keys into unified smart routing.",
        status: "done",
        agent: "orchestrator",
        priority: "high",
        result: "Router online on Oracle VPS",
        createdAt: new Date().toISOString(),
      },
    ],
    mynowTallies: [
      { id: "focus", label: "Deep Focus", count: 12, color: "#00e5ff" },
      { id: "build", label: "Shipping Code", count: 19, color: "#39ff14" },
      { id: "explore", label: "Exploring 3D/AI", count: 8, color: "#ffd38a" },
      { id: "chill", label: "Vibe & Recharge", count: 5, color: "#ff2e93" },
    ],
    mynowNotes: [],
    scores: [
      { id: "s1", game: "stickshot", player: "yaeger", score: 4200, meta: "Sector 4", createdAt: new Date().toISOString() },
      { id: "s2", game: "pulsebreaker", player: "yaeger", score: 1850, meta: "Combo x12", createdAt: new Date().toISOString() },
      { id: "s3", game: "dweebs", player: "yaeger", score: 960, meta: "Blob King", createdAt: new Date().toISOString() },
    ],
    sugarEntries: [],
    sugarLeaderboard: [],
    sugarFeedback: [],
    bucketItems: [],
    notesVault: [
      { id: "n-boot-1", content: "Welcome to Notes Vault — synced to Oracle VPS (147-224-158-118.sslip.io).", workspace: "regular", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    ],
    notesFiles: [],
    monkNotes: [
      { id: "intro-1", text: "Silence is the sanctuary where thoughts dissolve into presence.", timestamp: Date.now() / 1000, created_at: "Just now" },
    ],
    sphereContent: [
      { id: "sp-1", title: "Showcase Arena Core", description: "Unified multi-app orbital hub", content_type: "project", createdAt: new Date().toISOString() },
      { id: "sp-2", title: "Neural Fluid Shader", description: "Procedural Three.js glow core", content_type: "shader", createdAt: new Date().toISOString() },
      { id: "sp-3", title: "Mythos Why File", description: "Persistent architectural memory", content_type: "note", createdAt: new Date().toISOString() },
    ],
    anxietyChallenges: {
      alone: { id: "anx-alone-1", challenge_text: "Take 4 slow box breaths: inhale 4s, hold 4s, exhale 4s, hold 4s — repeat 3 times.", people_context: "alone", duration_minutes: 15, is_active: true, expires_at: new Date(Date.now() + 900000).toISOString(), completion_count: 3 },
      around_people: { id: "anx-people-1", challenge_text: "Ground yourself by silently naming 3 colors and 2 textures in the room right now.", people_context: "around_people", duration_minutes: 15, is_active: true, expires_at: new Date(Date.now() + 900000).toISOString(), completion_count: 2 },
    },
    adaptiveUsers: {},
    adaptiveProgress: {},
    adaptiveSessions: [],
    adaptiveStats: { streak: 3, xp: 420, lessonsCompleted: 5, hoursLearned: 2.5 },
    adaptiveAchievements: [{ id: "ach-1", title: "First Steps", unlockedAt: new Date().toISOString() }],
    adaptiveAnalytics: { weeklyMinutes: [20, 35, 15, 45, 30, 50, 25] },
    directorKeys: [
      { id: "vps-litellm", provider: "litellm", label: "Oracle VPS LiteLLM Pool (37 Keys)", status: "healthy", maskedKey: "sk-yaeger-****" },
    ],
    directorRoles: [
      { role: "planner", model: "smart-reasoning" },
      { role: "coder", model: "smart-code" },
      { role: "fast", model: "smart-fast" },
      { role: "creative", model: "smart-creative" },
    ],
    directorSessions: [],
    directorAliases: [],
    loopTracks: [],
    smsLogs: [],
    manifestPosts: [
      { id: "post-1", title: "Showcase Arena Unified", category: "System", content: "57 historical & live apps unified on yaegerbomb42.github.io backed by Oracle VPS sslip.io.", createdAt: new Date().toISOString() },
    ],
    manifestProjects: [
      { id: "swarmconnect", name: "SwarmConnect", summary: "Multi-Agent Swarm Board", value: 90, hours: 140, loc: 4200, is_online: true, earnings: 0 },
      { id: "cal", name: "CalAI", summary: "Smart Calendar & Scheduling", value: 82, hours: 324, loc: 16038, is_online: true, earnings: 450 },
      { id: "gamewithfam", name: "GameWithFam", summary: "Multiplayer Party Engine", value: 88, hours: 210, loc: 12800, is_online: true, earnings: 0 },
      { id: "raidball", name: "Raidball", summary: "3D Faction Wars", value: 85, hours: 180, loc: 9400, is_online: true, earnings: 0 },
      { id: "turbotoolbox", name: "TurboToolbox", summary: "AI Utility Suite", value: 78, hours: 95, loc: 5100, is_online: true, earnings: 120 },
      { id: "yaeger-info", name: "Yaeger Hub", summary: "Showcase Arena & Portfolio", value: 95, hours: 260, loc: 18500, is_online: true, earnings: 0 },
    ],
    mynowTallyReports: [
      { id: 1, hasTasks: true, createdAt: Date.now() - 120000 },
      { id: 2, hasTasks: true, createdAt: Date.now() - 60000 },
    ],
    kv: {},
    alexaMetrics: { queriesTotal: 14, avgLatencyMs: 320, recent: [] },
    swarmconnectMemory: [{ id: "mem-1", text: "Oracle VPS 37-key LiteLLM pool active (Groq + Mistral + NVIDIA).", createdAt: new Date().toISOString() }],
    puckoffRooms: [{ id: "arena-1", name: "Glacier Blitz #1", mode: "1v1", players: 1, maxPlayers: 2, status: "open" }],
    puckoffUsers: {},
    guineaLight: { on: true, color: "#ffd166", brightness: 80 },
    guineaClips: [],
    guineaAudioQueue: [],
    guineaPhotos: [],
    smartworkPrompts: [
      {
        url_slug: "chatgpt-prompt-for-systems-engineer-swarmconnect-architecture",
        page_title: "Best ChatGPT Prompt for Systems Engineer: Design SwarmConnect Gateway",
        user_field: "Systems Engineer",
        target_llm: "ChatGPT",
        core_task: "Design multi-provider LiteLLM failover",
        created_at: new Date().toISOString(),
        view_count: 42,
      },
    ],
    smartworkAssets: [],
    whatisbestComparisons: [
      { id: "wib-1", left_text: "Groq LPU Inference", right_text: "Mistral Large Reasoning", left_image: "", right_image: "", left_votes: 18, right_votes: 14, total_votes: 32, category: "AI & Dev", is_active: 1 },
      { id: "wib-2", left_text: "3D Puck Off Arena", right_text: "StickShot Ragdoll Co-Op", left_image: "", right_image: "", left_votes: 24, right_votes: 21, total_votes: 45, category: "Games", is_active: 1 },
      { id: "wib-3", left_text: "Single-File Reductionist", right_text: "Microservice Cluster", left_image: "", right_image: "", left_votes: 31, right_votes: 9, total_votes: 40, category: "Architecture", is_active: 1 },
    ],
    whatisbestVotes: [],
    whatisbestRequests: [],
    funnel: { totalVisits: 0, bySource: {}, byApp: {}, recent: [] },
    subscribers: [],
  };
  try {
    const s = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return { ...defaults, ...s };
  } catch {
    return defaults;
  }
}

let state = loadState();
function saveState() {
  try {
    fs.mkdirSync(nodePath.dirname(DATA_FILE), { recursive: true });
    const tmp = `${DATA_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.error("saveState error:", e);
  }
}

function buildKeyPoolInventory() {
  const pool = [];
  for (const [k, v] of Object.entries(process.env)) {
    if (!v || !String(v).trim()) continue;
    let provider = null;
    if (/^GROQ_API_KEY/i.test(k)) provider = "groq";
    else if (/^MISTRAL_API_KEY/i.test(k)) provider = "mistral";
    else if (/^NVIDIA_API_KEY/i.test(k)) provider = "nvidia";
    if (!provider) continue;
    const val = String(v).trim();
    const masked = val.length > 8 ? `${val.slice(0, 4)}••••${val.slice(-4)}` : "••••";
    pool.push({
      id: `pool-${k.toLowerCase()}`,
      slot: k,
      provider,
      label: `${provider.toUpperCase()} Pool (${k})`,
      maskedKey: masked,
      status: "healthy",
      active: true,
    });
  }
  return pool;
}

function chooseRoute(taskType = "auto", messages = []) {
  const t = String(taskType || "auto").toLowerCase();
  if (["fast", "pulse", "game", "instant", "dweebs", "stickshot", "pulsebreaker"].includes(t)) return "smart-fast";
  if (["code", "3d", "omnexx", "forma", "kitbash", "json"].includes(t)) return "smart-code";
  if (["reasoning", "swarm", "plan", "architecture", "analyze"].includes(t)) return "smart-reasoning";
  if (["creative", "journal", "narrative", "story"].includes(t)) return "smart-creative";

  const text = messages.map((m) => (typeof m.content === "string" ? m.content : "")).join(" ").toLowerCase();
  if (/\b(code|function|typescript|python|react|three\.?js|json|schema|bug|refactor|3d|scene)\b/.test(text)) return "smart-code";
  if (/\b(plan|architect|why|reason|strategy|decompose|compare|tradeoff|debug)\b/.test(text)) return "smart-reasoning";
  if (/\b(story|poem|journal|narrative|lore|describe|imagine|vibe)\b/.test(text)) return "smart-creative";
  return "smart-fast";
}

// Allow explicit tier names from clients; map external/legacy model IDs seamlessly into SwarmConnect tiers.
function pickModel(taskType, messages, requested) {
  if (typeof requested === "string") {
    if (TIERS.has(requested)) return requested;
    const r = requested.toLowerCase();
    if (/reason|o1|o3|r1|thinking|70b|120b/.test(r)) return "smart-reasoning";
    if (/code|coder|codestral|devstral|sonnet|claude/.test(r)) return "smart-code";
    if (/creative|story|large/.test(r)) return "smart-creative";
  }
  return chooseRoute(taskType, messages);
}

function clampTokens(n, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.min(Math.floor(v), MAX_TOKENS_CAP);
}

function upstreamBody({ model, messages, temperature, max_tokens, response_format, stream }) {
  const payload = { model, messages, temperature, max_tokens };
  if (response_format) payload.response_format = response_format;
  if (stream) payload.stream = true;
  return JSON.stringify(payload);
}

async function callLiteLLM({ taskType = "auto", messages, temperature = 0.6, max_tokens = 1400, response_format, model: requested }) {
  const model = pickModel(taskType, messages, requested);
  const runOnce = async (targetModel) => {
    const res = await fetch(`${LITELLM_URL}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${LITELLM_KEY}`,
      },
      body: upstreamBody({ model: targetModel, messages, temperature, max_tokens: clampTokens(max_tokens, 1400), response_format }),
      signal: AbortSignal.timeout(12000),
    });

    const raw = await res.text();
    if (!res.ok) {
      throw Object.assign(new Error(`LiteLLM ${res.status}: ${raw.slice(0, 300)}`), { status: 502 });
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw Object.assign(new Error("LiteLLM returned non-JSON response"), { status: 502 });
    }
    const content = data.choices?.[0]?.message?.content || "";
    return {
      content,
      model: data.model || targetModel,
      routedTier: targetModel,
      usage: data.usage || null,
    };
  };

  try {
    return await runOnce(model);
  } catch (err) {
    if (model !== "smart-fast") {
      return await runOnce("smart-fast");
    }
    throw err;
  }
}

function normalizeMessages(body) {
  if (Array.isArray(body.messages) && body.messages.length) {
    return body.messages.filter((m) => m && typeof m === "object" && typeof m.content !== "undefined");
  }
  const prompt = String(body.prompt || body.input || body.text || body.message || body.topic || body.customPrompt || body.trade || body.query || "").trim();
  if (!prompt) return [];
  return [{ role: "user", content: prompt }];
}

async function proxyToLiteLLM(body, { forceTier } = {}) {
  const messages = normalizeMessages(body);
  if (messages.length === 0) {
    throw Object.assign(new Error("messages array is required"), { status: 400 });
  }
  const taskType = forceTier || body.taskType || "auto";
  const result = await callLiteLLM({
    taskType,
    messages,
    temperature: body.temperature ?? 0.6,
    max_tokens: clampTokens(body.max_tokens, 1400),
    response_format: body.response_format,
    model: body.model,
  });
  return {
    id: "chatcmpl-" + crypto.randomUUID().slice(0, 12),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: result.model,
    choices: [{ index: 0, message: { role: "assistant", content: result.content }, finish_reason: "stop" }],
    usage: result.usage,
    routedTier: result.routedTier,
  };
}

async function streamChatToClient(req, res, body) {
  const messages = normalizeMessages(body);
  if (messages.length === 0) {
    return json(res, 400, { error: "messages array is required" });
  }
  const model = pickModel(body.taskType || "auto", messages, body.model);
  const upstream = await fetch(`${LITELLM_URL}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "text/event-stream",
      "Authorization": `Bearer ${LITELLM_KEY}`,
    },
    body: upstreamBody({
      model,
      messages,
      temperature: body.temperature ?? 0.6,
      max_tokens: clampTokens(body.max_tokens, 1400),
      response_format: body.response_format,
      stream: true,
    }),
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    return json(res, upstream.status || 502, { error: `LiteLLM ${upstream.status}: ${detail.slice(0, 300)}` });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  const reader = upstream.body.getReader();
  let closed = false;
  req.on("close", () => { closed = true; reader.cancel().catch(() => {}); });
  try {
    while (!closed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise((resolve) => res.once("drain", resolve));
      }
    }
  } catch (e) {
    if (!closed) console.error("stream error:", e.message);
  } finally {
    if (!res.writableEnded) res.end();
  }
}

function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.has(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else {
    res.setHeader("Access-Control-Allow-Origin", "https://yaegerbomb42.github.io");
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Requested-With,x-admin-token,x-roadmap-ai-key,x-user-email,x-is-admin,api-key,x-api-key,x-goog-api-key,anthropic-version,openai-beta");
  res.setHeader("Access-Control-Max-Age", "86400");
}

function isAdminAuthorized(req) {
  if (!ADMIN_TOKEN) return false;
  // Node lowercases header names; duplicate x-admin-token values arrive joined
  // (or as an array), so normalize to a single string before comparing.
  const rawHeader = req.headers["x-admin-token"];
  const headerToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  // RFC 7235: the auth scheme is case-insensitive ("Bearer" == "bearer").
  const bearer = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  const presented = String(headerToken || (bearer ? bearer[1] : "")).trim();
  if (!presented) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(ADMIN_TOKEN, "utf8");
  // timingSafeEqual throws on length mismatch; short-circuit first.
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function denyAdmin(res) {
  return json(res, 403, { success: false, error: "admin authorization required" });
}

// --- Caller identity for user-scoped routes ---
// /api/auth/login mints "vps-jwt-" + base64("<uid>:<email>"). It is unsigned
// demo-grade identity; the separate hardening branch adds signed tokens and
// rate limits. Here it only has to prove that the caller owns the uid/email it
// is reading or writing.
const RESERVED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function bearerValue(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

function parseUserToken(req) {
  const raw = bearerValue(req);
  if (!raw.startsWith("vps-jwt-")) return null;
  const encoded = raw.slice("vps-jwt-".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  let decoded;
  try {
    decoded = Buffer.from(encoded, "base64").toString("utf8");
  } catch {
    return null;
  }
  const sep = decoded.indexOf(":");
  if (sep <= 0) return null;
  const uid = decoded.slice(0, sep);
  const email = decoded.slice(sep + 1).trim().toLowerCase();
  if (!uid || !email.includes("@")) return null;
  return { uid, email };
}

function requireUser(req, res) {
  const user = parseUserToken(req);
  if (!user) {
    json(res, 401, { success: false, error: "authentication required" });
    return null;
  }
  return user;
}

function denyUser(res) {
  return json(res, 403, { success: false, error: "forbidden" });
}

function isReservedObjectKey(name) {
  return RESERVED_OBJECT_KEYS.has(String(name ?? "").toLowerCase());
}

// Identity and privilege fields are never writable through inventory updates.
function sanitizeUserUpdates(updates) {
  const clean = {};
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) return clean;
  for (const [k, v] of Object.entries(updates)) {
    const key = String(k);
    if (RESERVED_OBJECT_KEYS.has(key.toLowerCase())) continue;
    if (["uid", "email", "is_admin", "role"].includes(key)) continue;
    clean[key] = v;
  }
  return clean;
}

function json(res, status, data) {
  if (res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { req.destroy(); } catch {}
      reject(err);
    };
    req.on("data", (chunk) => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > MAX_BODY) {
        return fail(Object.assign(new Error("Payload too large"), { status: 413 }));
      }
      body += chunk;
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}


// --- Loop video search (explore/scrape) filesystem-free parsers + cache ---
const LOOP_STUB_VIDEOS = [
  { id: "yt_aircAruvnKk", title: "Neural Networks Visualized", source: "YouTube", category: "AI", score: 98 },
  { id: "yt_rStL7niR7gs", title: "Procedural Geometry & Shaders", source: "YouTube", category: "3D", score: 94 },
  { id: "yt_kqtD5dpn9C8", title: "Systems Engineering Deep Dive", source: "YouTube", category: "Code", score: 91 },
];
const loopCache = new Map();
function loopCacheGet(key) {
  const hit = loopCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > 300000) { loopCache.delete(key); return null; }
  return hit.videos;
}
function loopCacheSet(key, videos) {
  if (loopCache.size > 100) loopCache.delete(loopCache.keys().next().value);
  loopCache.set(key, { at: Date.now(), videos });
}
function loopScore(i) { return Math.max(40, 98 - i * 3); }
function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x([0-9a-fA-F]+);/g, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return m; } })
    .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return m; } });
}
function extractJsonObjects(text, marker) {
  const out = [];
  let i = 0;
  while (out.length < 60) {
    const j = text.indexOf(marker, i);
    if (j < 0) break;
    const start = text.indexOf("{", j);
    if (start < 0) break;
    let depth = 0, instr = false, esc = false, k = start;
    for (; k < text.length; k++) {
      const c = text[k];
      if (instr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') instr = false; }
      else if (c === '"') instr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) break;
    }
    try { out.push(JSON.parse(text.slice(start, k + 1))); } catch {}
    i = k + 1;
  }
  return out;
}
const LOOP_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
async function loopFetchText(url) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": LOOP_UA, "Accept-Language": "en-US,en;q=0.9" }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error("upstream " + r.status);
      return await r.text();
    } catch (e) { lastErr = e; if (attempt === 0) await new Promise((r2) => setTimeout(r2, 700)); }
  }
  throw lastErr;
}
async function ytSearch(query) {
  const html = await loopFetchText("https://www.youtube.com/results?search_query=" + encodeURIComponent(query));
  const objs = extractJsonObjects(html, '"videoRenderer"');
  const seen = new Set(), videos = [];
  for (const o of objs) {
    const vid = o.videoId;
    if (!vid || seen.has(vid)) continue;
    seen.add(vid);
    const title = (o.title?.runs || []).map((x) => x.text || "").join("") || o.title?.simpleText || "";
    if (!title) continue;
    videos.push({
      id: "yt_" + vid, sourceId: vid, title: decodeEntities(title), source: "YouTube",
      embed: "https://www.youtube.com/embed/" + vid + "?autoplay=1&muted=1",
      thumb: "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg",
      duration: o.lengthText?.simpleText || "",
      views: o.viewCountText?.simpleText || "",
      uploader: decodeEntities((o.shortBylineText?.runs || [])[0]?.text || o.ownerChannelName || ""),
    });
  }
  return videos;
}
async function phSearchPage(query, page) {
  const url = "https://www.pornhub.com/video/search?search=" + encodeURIComponent(query) + (page > 1 ? "&page=" + page : "");
  const html = await loopFetchText(url);
  const re = /href="\/view_video\.php\?viewkey=([A-Za-z0-9]+)"\s+title="([^"]*)"/g;
  const byKey = new Map();
  let m;
  while ((m = re.exec(html))) {
    const vk = m[1];
    const seg = html.slice(m.index, m.index + 3600);
    if (!byKey.has(vk)) byKey.set(vk, { vk, title: m[2], segs: [] });
    byKey.get(vk).segs.push(seg);
    if (byKey.size >= 36 && ![...byKey.values()].some((e) => e.segs.length < 2 && vk === e.vk)) { /* keep scanning duplicates for metadata */ }
  }
  const videos = [];
  for (const e of byKey.values()) {
    if (videos.length >= 36) break;
    let thumb = "", duration = "", views = "", uploader = "";
    for (const seg of e.segs) {
      if (!thumb) { const th = seg.match(/<img[^>]*\ssrc="(https:\/\/[^"]+)"/); if (th) thumb = decodeEntities(th[1]); }
      if (!duration) { const d = seg.match(/<var class="duration">([^<]+)<\/var>/); if (d) duration = d[1].trim(); }
      if (!views) { const v = seg.match(/<span class="views">\s*<var>\s*([^<]+?)\s*<\/var>/); if (v) views = v[1].trim(); }
      if (!uploader) { const u = seg.match(/class="usernameWrap">[\s\S]{0,300}?title="([^"]+)"/); if (u) uploader = decodeEntities(u[1]); }
      if (thumb && duration && views && uploader) break;
    }
    videos.push({
      id: "ph_" + e.vk, sourceId: e.vk, title: decodeEntities(e.title), source: "Pornhub",
      embed: "https://www.pornhub.com/embed/" + e.vk,
      thumb, duration, views, uploader, quality: "HD",
    });
  }
  return videos;
}
async function xnxxSearchPage(query, page) {
  const url = "https://www.xnxx.com/search/" + encodeURIComponent(query) + (page > 1 ? "/" + page : "");
  const html = await loopFetchText(url);
  const seen = new Set(), videos = [];
  const re = /<div class="thumb-under"><p><a href="\/video-([A-Za-z0-9]+)\/[^"]*" title="([^"]*)"/g;
  let m;
  while ((m = re.exec(html)) && videos.length < 36) {
    const vid = m[1];
    if (seen.has(vid)) continue;
    seen.add(vid);
    const before = html.slice(Math.max(0, m.index - 900), m.index);
    const th = [...before.matchAll(/data-src="(https:\/\/[^"]+)"/g)].pop();
    const metaSeg = html.slice(m.index, m.index + 520);
    const viewsM = metaSeg.match(/<span class="right">\s*([^<]+?)\s*<span/);
    const ratingM = metaSeg.match(/<span class="right">[\s\S]{0,120}?<span class="superfluous">(\d+%)<\/span>/);
    const durM = metaSeg.match(/<\/span><\/span>\s*([^<]+?)\s*(?:<span class="video-hd">|<\/p>)/);
    const qualM = metaSeg.match(/video-hd">[^0-9]*([0-9]+p)/);
    let thumb = th ? decodeEntities(th[1]) : "";
    if (thumb) thumb = thumb.replace(/\/xn_(\d+)_t\.jpg/, "/xv_$1_t.jpg");
    videos.push({
      id: "xnxx_" + vid, sourceId: vid, title: decodeEntities(m[2]), source: "XNXX",
      embed: "https://www.xnxx.com/embedframe/" + vid,
      thumb,
      duration: durM ? durM[1].trim() : "", views: viewsM ? viewsM[1].trim() : "",
      rating: ratingM ? ratingM[1] : "", quality: qualM ? qualM[1] : "",
      uploader: "",
      _page: "https://www.xnxx.com/video-" + vid + "/" + encodeURIComponent(decodeEntities(m[2]).toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 60)),
    });
  }
  return videos;
}
async function phSearch(query) { return phSearchPage(query, 1); }
async function xnxxSearch(query) { return xnxxSearchPage(query, 1); }
async function adultPool(query, pages) {
  const jobs = [];
  for (let pg = 1; pg <= pages; pg++) jobs.push(phSearchPage(query, pg).catch(() => []), xnxxSearchPage(query, pg).catch(() => []));
  const settled = await Promise.allSettled(jobs);
  const ph = [], xn = [];
  settled.forEach((r, idx) => {
    const list = r.status === "fulfilled" ? r.value : [];
    (idx % 2 === 0 ? ph : xn).push(...list);
  });
  const out = [], seenIds = new Set();
  const n = Math.max(ph.length, xn.length);
  for (let i = 0; i < n; i++) {
    for (const v of [ph[i], xn[i]]) {
      if (v && !seenIds.has(v.id)) { seenIds.add(v.id); out.push(v); }
    }
  }
  return out;
}
function xnxxQualityRank(u) {
  if (u.includes("1080p")) return 0;
  if (u.includes("720p")) return 1;
  if (u.includes("480p")) return 2;
  if (u.includes("mp4_hd")) return 3;
  if (u.includes("360p")) return 4;
  if (u.includes("mp4_sd")) return 5;
  if (u.includes("240p")) return 6;
  return 7;
}
async function xnxxMp4(pageUrl) {
  const html = await loopFetchText(pageUrl);
  const urls = [...new Set([...html.matchAll(/https:\/\/[^\s"'<>\\]+\.mp4(?:\?[^\s"'<>\\]*)?/g)].map((x) => decodeEntities(x[0])))].sort((a, b) => xnxxQualityRank(a) - xnxxQualityRank(b));
  if (!urls.length) return null;
  for (const u of urls.slice(0, 3)) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": LOOP_UA, Range: "bytes=0-1023" }, signal: AbortSignal.timeout(8000) });
      try { r.body?.cancel(); } catch {}
      if (r.status === 206 || r.status === 200) return u;
    } catch {}
  }
  return null;
}
async function phMp4(viewkey) {
  try {
    const html = await loopFetchText("https://www.pornhub.com/view_video.php?viewkey=" + encodeURIComponent(viewkey));
    const unesc = (x) => { try { return JSON.parse('"' + x + '"'); } catch { return x.replace(/\\\//g, "/"); } };
    const urls = [...html.matchAll(/"videoUrl":"((?:[^"\\]|\\.)+)"/g)].map((x) => { try { return unesc(x[1]); } catch { return null; } }).filter(Boolean);
    const direct = urls.map((u) => u.replace(/\/master\.m3u8.*$/, "").split("?")[0]).filter((u) => u.endsWith(".mp4"));
    const pick = (q) => direct.find((u) => u.includes(q));
    return pick("720P_") || pick("480P_") || pick("360P_") || direct[0] || null;
  } catch { return null; }
}
function stubVideos(contentType) {
  return LOOP_STUB_VIDEOS.map((v, i) => ({
    ...v, sourceId: v.id.replace(/^yt_/, ""),
    embed: "https://www.youtube.com/embed/" + v.id.replace(/^yt_/, "") + "?autoplay=1&muted=1",
    thumb: "https://i.ytimg.com/vi/" + v.id.replace(/^yt_/, "") + "/hqdefault.jpg",
    contentType: contentType === "mp4" ? "mp4" : (contentType || "short"),
    score: v.score ?? loopScore(i),
  }));
}


function thumbType(buf, u) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length > 3 && buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf.length > 11 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.length > 2 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  if (/\.png($|\?)/.test(u)) return "image/png";
  if (/\.webp($|\?)/.test(u)) return "image/webp";
  if (/\.gif($|\?)/.test(u)) return "image/gif";
  return "image/jpeg";
}

const ouraiClients = new Set();

const server = http.createServer(async (req, res) => {
  metrics.note("http_requests_total", { method: req.method });
  const requestId = String(req.headers["x-request-id"] || "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64) || crypto.randomUUID();
  res.setHeader("X-Request-Id", requestId);
  setCors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const path = url.pathname;
  if (path.startsWith("/socket.io") || path.startsWith("/api/socket.io")) return;

  try {
    // --- WonderID: shared identity / platform layer (see wonderid.mjs) ---
    if (await handleWonderId({ req, res, path, state, saveState })) return;

    if (path === "/ping" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      return res.end("pong");
    }
    if (path === "/healthz" && req.method === "GET") {
      return json(res, 200, { ok: true, status: "live", uptime: Math.round(process.uptime()) });
    }
    if (path === "/readyz" && req.method === "GET") {
      let stateCheck = "ok";
      try { fs.accessSync(nodePath.dirname(DATA_FILE), fs.constants.W_OK); } catch { stateCheck = "read-only"; }
      const redisCheck = !process.env.REDIS_URL
        ? "off"
        : sharedLimiter
          ? (sharedLimiter.up() ? "up" : "down")
          : (sharedLimiterSettled ? "down" : "connecting");
      const checks = { state: stateCheck, redis: redisCheck };
      const ready = redisCheck !== "down";
      return json(res, ready ? 200 : 503, { ok: ready, status: ready ? "ready" : "degraded", checks });
    }
    if ((path === "/api/health" || path === "/health" || path === "/healthz") && req.method === "GET") {
      let litellmOk = false;
      try {
        const r = await fetch(`${LITELLM_URL}/health/liveliness`);
        litellmOk = r.ok;
      } catch {}
      return json(res, 200, {
        ok: true,
        status: "ok",
        service: "yaeger-api",
        litellm: litellmOk,
        tiers: [...TIERS],
        providers: { groq: 15, mistral: 14, nvidia: 8 },
        rooms: rt ? rt.getRoomCount() : 0,
        timestamp: new Date().toISOString(),
      });
    }
    if (path === "/api/status" && req.method === "GET") {
      return json(res, 200, {
        ok: true,
        status: "online",
        service: "yaeger-api-unified",
        activeMatches: rt ? rt.getRoomCount() : 0,
        queueStatus: { waiting: 0 },
        litellm: true,
        timestamp: new Date().toISOString(),
      });
    }

    if (path === "/api/llm/chat" && req.method === "POST") {
      const body = await readBody(req);
      const result = await proxyToLiteLLM(body);
      return json(res, 200, { content: result.choices[0].message.content, model: result.model, routedTier: result.routedTier, usage: result.usage });
    }

    // OpenAI-compatible proxy (gamewithfam, myainow, generic). Supports SSE streaming.
    if (path === "/api/chat/completions" && req.method === "POST") {
      const body = await readBody(req);
      if (body.stream === true) return await streamChatToClient(req, res, body);
      const out = await proxyToLiteLLM(body);
      return json(res, 200, out);
    }

    // Smart generate (smartworkai prompt engine + bulk UI generator, turbotoolbox, whatisbest)
    if ((path === "/api/generate" || path === "/generate" || path === "/api/topics") && req.method === "POST") {
      const body = await readBody(req);

      // Variant 1: SmartWorkAI Prompt Engine ({ user_field, target_llm, core_task })
      if (body.user_field && body.core_task) {
        const field = String(body.user_field).trim();
        const llmName = String(body.target_llm || "SwarmConnect").trim();
        const task = String(body.core_task).trim();
        const ai = await callLiteLLM({
          taskType: "code",
          messages: [
            { role: "system", content: "Create an executive, ultra-actionable AI workflow prompt template in concise Markdown for the given role, target LLM, and core task." },
            { role: "user", content: `Role: ${field}\nTarget LLM: ${llmName}\nTask: ${task}` },
          ],
          max_tokens: 900,
        }).catch(() => ({ content: `# Role: Elite ${field}\n\nExecute **${task}** using ${llmName} with deterministic clarity and step-by-step verification.` }));
        const slug = `${llmName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${field.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
        const entry = {
          url_slug: slug,
          page_title: `Best ${llmName} Prompt for ${field}: ${task}`,
          user_field: field,
          target_llm: llmName,
          core_task: task,
          created_at: new Date().toISOString(),
          view_count: 1,
        };
        if (!state.smartworkPrompts) state.smartworkPrompts = [];
        state.smartworkPrompts.unshift(entry);
        state.smartworkPrompts = state.smartworkPrompts.slice(0, 60);
        saveState();
        return json(res, 200, {
          seo_metadata: {
            url_slug: slug,
            page_title: entry.page_title,
            meta_description: `Production ${llmName} workflow blueprint for ${field}: ${task}.`,
            h1_heading: `${llmName} Prompt Workflow for ${field}`,
            search_keywords: `${llmName}, ${field}, ${task}`,
          },
          user_facing_content: {
            prompt_title: `${task} Blueprint`,
            difficulty_rating: "Intermediate",
            estimated_time_saved: "1 hour / task",
            rendered_prompt_text: ai.content,
            how_to_use_instructions: "Copy into your AI workspace and replace any bracketed fields.",
            example_input: `Role: ${field}\nTask: ${task}`,
            expected_output_description: "Structured production workflow output via SwarmConnect.",
          },
          limitInfo: { limit: 100, remaining: 99, resetTime: new Date(Date.now() + 86400000).toISOString(), isPremium: true },
        });
      }

      // Variant 2: SmartWorkAI Bulk UI Asset Generator ({ prompt, quantity, assetTypes, formats })
      if (Array.isArray(body.assetTypes) || Array.isArray(body.formats) || body.quantity) {
        const promptTxt = String(body.prompt || "Glassmorphic dashboard components").trim();
        const qty = Math.min(12, Math.max(1, Number(body.quantity || 4)));
        const types = Array.isArray(body.assetTypes) && body.assetTypes.length ? body.assetTypes : ["UI Card"];
        const fmts = Array.isArray(body.formats) && body.formats.length ? body.formats : ["React JSX (Tailwind)"];
        const ai = await callLiteLLM({
          taskType: "code",
          messages: [
            { role: "system", content: "Return ONLY a JSON array of objects [{\"title\":\"...\",\"type\":\"...\",\"format\":\"...\",\"code\":\"...\"}]." },
            { role: "user", content: `Generate ${qty} clean UI code assets for "${promptTxt}". Types: ${types.join(", ")}. Formats: ${fmts.join(", ")}.` },
          ],
          max_tokens: 1400,
        }).catch(() => ({ content: "" }));
        let assets = [];
        try {
          const m = ai.content.match(/\[[\s\S]*\]/);
          assets = JSON.parse(m ? m[0] : ai.content);
        } catch {}
        if (!Array.isArray(assets) || !assets.length) {
          assets = Array.from({ length: qty }, (_, i) => ({
            id: `ast-${Date.now()}-${i}`,
            title: `${types[i % types.length]} #${i + 1}`,
            asset_type: types[i % types.length],
            format: fmts[i % fmts.length],
            code_content: `<div className="p-4 rounded-xl bg-white/5 border border-white/10">${promptTxt}</div>`,
          }));
        }
        return json(res, 200, {
          success: true,
          profile: { credit_balance: 5000, tier: "paid" },
          assets: assets.map((a, i) => ({ id: `ast-${Date.now()}-${i}`, title: a.title || `Component ${i + 1}`, asset_type: a.type || types[0], format: a.format || fmts[0], prompt: promptTxt, code_content: a.code || a.code_content || "" })),
        });
      }

      // Variant 3: WhatIsBest comparison generation ({ classification, count })
      if (body.classification) {
        const cls = String(body.classification).slice(0, 60);
        const count = Math.min(5, Math.max(1, Number(body.count || 3)));
        const llm = await callLiteLLM({
          taskType: "creative",
          messages: [
            { role: "system", content: "Return ONLY a JSON array of matchup pairs: [{\"left_text\":\"A\",\"right_text\":\"B\",\"category\":\"...\"}]" },
            { role: "user", content: `Generate ${count} fun comparison debates for category "${cls}".` },
          ],
          max_tokens: 500,
        }).catch(() => ({ content: "[]" }));
        let generated = [];
        try {
          const m = llm.content.match(/\[[\s\S]*\]/);
          generated = JSON.parse(m ? m[0] : llm.content);
        } catch {}
        const saved = (Array.isArray(generated) && generated.length ? generated : [{ left_text: `${cls} Option A`, right_text: `${cls} Option B`, category: cls }]).map((g) => {
          const item = { id: "wib-" + crypto.randomUUID().slice(0, 8), left_text: String(g.left_text || "Option A"), right_text: String(g.right_text || "Option B"), left_image: "", right_image: "", left_votes: 1, right_votes: 1, total_votes: 2, category: g.category || cls, is_active: 1 };
          state.whatisbestComparisons.unshift(item);
          return item;
        });
        saveState();
        return json(res, 200, { success: true, comparisons: saved, count: saved.length });
      }

      // Variant 4: TurboToolbox / Generic prompt generation via SwarmConnect
      const messages = normalizeMessages(body);
      if (messages.length === 0) return json(res, 400, { error: "prompt or messages is required" });
      const taskType = path === "/api/topics" ? "reasoning" : (body.taskType || body.mode || "auto");
      const result = await callLiteLLM({
        taskType,
        messages,
        temperature: body.temperature ?? 0.7,
        max_tokens: clampTokens(body.max_tokens || body.maxTokens, 1400),
        model: body.model,
      });
      return json(res, 200, { ...result, text: result.content, output: result.content });
    }
    if (path === "/api/auth/_log" && req.method === "POST") {
      return json(res, 200, { ok: true });
    }
    if (path === "/api/limit-status" && req.method === "GET") {
      return json(res, 200, { limit: 100, remaining: 99, resetTime: new Date(Date.now() + 86400000).toISOString(), isPremium: true });
    }
    if (path === "/api/prompts" && req.method === "GET") {
      return json(res, 200, { ok: true, data: state.smartworkPrompts || [] });
    }
    if (path === "/api/user" && req.method === "GET") {
      return json(res, 200, { profile: { id: "yaeger-studio", tier: "paid", credit_balance: 5000 }, assets: state.smartworkAssets || [] });
    }
    if ((path === "/api/checkout" || path === "/api/pack/generate" || path === "/api/dev-unlock") && req.method === "POST") {
      return json(res, 200, { ok: true, success: true, unlocked: true, entitlement: { pro: true, credits: 5000 } });
    }
    if (path === "/api/entitlement" || path === "/api/packs" || path.startsWith("/api/pack/")) {
      return json(res, 200, { ok: true, pro: true, credits: 5000, packs: [] });
    }

    // Studio chat (myainow)
    if (path === "/api/studio/chat" && req.method === "POST") {
      const body = await readBody(req);
      const messages = normalizeMessages(body);
      if (messages.length === 0) return json(res, 400, { error: "prompt or messages is required" });
      const result = await callLiteLLM({
        taskType: body.taskType || "code",
        messages,
        temperature: body.temperature ?? 0.5,
        max_tokens: clampTokens(body.max_tokens, 1400),
        model: body.model,
      });
      return json(res, 200, { ...result, message: { role: "assistant", content: result.content } });
    }

    // Narration (gamewithfam)
    if (path === "/api/generate-narration" && req.method === "POST") {
      const body = await readBody(req);
      const prompt = String(body.prompt || body.text || body.context || "Narrate the scene.").trim();
      const result = await callLiteLLM({
        taskType: "creative",
        messages: [
          { role: "system", content: "You are a vivid, punchy game narrator. Keep it short and energetic." },
          { role: "user", content: prompt },
        ],
        temperature: body.temperature ?? 0.8,
        max_tokens: clampTokens(body.max_tokens, 220),
      });
      return json(res, 200, { narration: result.content, text: result.content, ...result });
    }

    // Vision detect mock (spider-connect)
    if (path === "/api/vision/detect" && req.method === "POST") {
      const body = await readBody(req);
      return json(res, 200, {
        ok: true,
        detections: [],
        objects: [],
        summary: "Vision mock active (no vision model wired).",
        input: { hasImage: Boolean(body.image || body.image_url || body.frame) },
      });
    }

    // SwarmConnect / SwarmAgents Board
    if (path === "/api/swarm/board" && req.method === "GET") {
      return json(res, 200, { tasks: state.swarmTasks });
    }
    if (path === "/api/swarm/board" && req.method === "POST") {
      const body = await readBody(req);
      const task = {
        id: "task-" + crypto.randomUUID().slice(0, 8),
        title: String(body.title || "Untitled Task").slice(0, 140),
        description: String(body.description || "").slice(0, 1000),
        status: body.status || "open",
        agent: body.agent || "unassigned",
        priority: body.priority || "medium",
        result: body.result || "",
        createdAt: new Date().toISOString(),
      };
      state.swarmTasks.unshift(task);
      state.swarmTasks = state.swarmTasks.slice(0, 100);
      saveState();
      return json(res, 201, { task });
    }
    if (path.startsWith("/api/swarm/board/") && req.method === "PATCH") {
      const id = decodeURIComponent(path.split("/").pop());
      const body = await readBody(req);
      const idx = state.swarmTasks.findIndex((t) => t.id === id);
      if (idx === -1) return json(res, 404, { error: "Task not found" });
      state.swarmTasks[idx] = { ...state.swarmTasks[idx], ...body, id };
      saveState();
      return json(res, 200, { task: state.swarmTasks[idx] });
    }
    if (path.startsWith("/api/swarm/board/") && req.method === "DELETE") {
      const id = decodeURIComponent(path.split("/").pop());
      state.swarmTasks = state.swarmTasks.filter((t) => t.id !== id);
      saveState();
      return json(res, 200, { ok: true });
    }
    if (path === "/api/swarm/decompose" && req.method === "POST") {
      const body = await readBody(req);
      const goal = String(body.goal || "").trim();
      if (!goal) return json(res, 400, { error: "goal is required" });
      const llm = await callLiteLLM({
        taskType: "reasoning",
        messages: [
          {
            role: "system",
            content: "You are the SwarmConnect Orchestrator. Decompose the user goal into 3-4 concrete tasks. Return ONLY valid JSON: {\"tasks\":[{\"title\":\"...\",\"description\":\"...\",\"agent\":\"coder|architect|tester|designer\",\"priority\":\"high|medium|low\"}]}",
          },
          { role: "user", content: goal },
        ],
        temperature: 0.4,
        max_tokens: 800,
      });
      let parsed = [];
      try {
        const match = llm.content.match(/\{[\s\S]*\}/);
        parsed = JSON.parse(match ? match[0] : llm.content).tasks || [];
      } catch {
        parsed = [{ title: goal.slice(0, 60), description: llm.content.slice(0, 240), agent: "coder", priority: "high" }];
      }
      const created = parsed.map((t) => ({
        id: "task-" + crypto.randomUUID().slice(0, 8),
        title: String(t.title || "Subtask").slice(0, 140),
        description: String(t.description || "").slice(0, 600),
        status: "open",
        agent: t.agent || "coder",
        priority: t.priority || "medium",
        result: "",
        createdAt: new Date().toISOString(),
      }));
      state.swarmTasks = [...created, ...state.swarmTasks].slice(0, 100);
      saveState();
      return json(res, 200, { created, routedTier: llm.routedTier, model: llm.model });
    }

    // MyNow / TallyPulse
    if (path === "/api/mynow/tally" && req.method === "GET") {
      return json(res, 200, { tallies: state.mynowTallies, notes: state.mynowNotes.slice(0, 20) });
    }
    if (path === "/api/mynow/tally" && req.method === "POST") {
      const body = await readBody(req);
      const item = state.mynowTallies.find((t) => t.id === body.id);
      if (item) item.count += 1;
      if (body.note) {
        state.mynowNotes.unshift({ id: crypto.randomUUID().slice(0, 8), text: String(body.note).slice(0, 200), tag: body.id || "focus", createdAt: new Date().toISOString() });
        state.mynowNotes = state.mynowNotes.slice(0, 50);
      }
      saveState();
      return json(res, 200, { tallies: state.mynowTallies, notes: state.mynowNotes.slice(0, 20) });
    }
    if (path === "/api/mynow/insight" && req.method === "POST") {
      const llm = await callLiteLLM({
        taskType: "fast",
        messages: [
          { role: "system", content: "You are MyNow Pulse AI. Give a punchy 2-sentence reflection on the current live activity tallies and recent notes." },
          { role: "user", content: JSON.stringify({ tallies: state.mynowTallies, recentNotes: state.mynowNotes.slice(0, 5) }) },
        ],
        max_tokens: 200,
      });
      return json(res, 200, llm);
    }

    // 3D Generator for Forma & Kitbash
    if (path === "/api/3d/generate" && req.method === "POST") {
      const body = await readBody(req);
      const prompt = String(body.prompt || "futuristic camp").trim();
      const llm = await callLiteLLM({
        taskType: "code",
        messages: [
          {
            role: "system",
            content: "Generate a 3D scene layout as ONLY valid JSON: {\"name\":\"...\",\"objects\":[{\"type\":\"box|sphere|cone|cylinder|torus\",\"pos\":[x,y,z],\"scale\":[sx,sy,sz],\"rot\":[rx,ry,rz],\"color\":\"#hex\",\"label\":\"...\"}]}. Keep 6-14 objects within x,z in [-8,8] and y in [0,6].",
          },
          { role: "user", content: prompt },
        ],
        temperature: 0.4,
        max_tokens: 1000,
      });
      let scene = { name: prompt, objects: [] };
      try {
        const match = llm.content.match(/\{[\s\S]*\}/);
        scene = JSON.parse(match ? match[0] : llm.content);
      } catch {}
      return json(res, 200, { scene, routedTier: llm.routedTier, model: llm.model });
    }

    // Generic multiplayer lobby (/mp namespace in realtime.mjs): public room list.
    // Only rooms with at least one live player are advertised, and the list is
    // capped so a busy server can't turn one GET into an unbounded response.
    if (path === "/api/mp/rooms" && req.method === "GET") {
      const game = (url.searchParams.get("game") || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
      const rooms = [...(globalThis.__wonderMpRooms?.values() || [])]
        .filter((r) => (!game || r.game === game) && r.players.some((p) => p.connected))
        .slice(0, limit)
        .map((r) => ({
          code: r.code, game: r.game, status: r.status, maxPlayers: r.maxPlayers,
          players: r.players.filter((p) => p.connected).map((p) => ({ name: p.name, host: p.id === r.hostId, ready: Boolean(p.ready) })),
          createdAt: r.createdAt,
        }));
      return json(res, 200, { rooms, count: rooms.length });
    }

    // Anonymous/user session for REST writes (HMAC token, no database lookup).
    if (path === "/api/session" && req.method === "POST") {
      if (!await limitRest(`session:${clientIp(req)}`, { capacity: 30, refillPerSec: 0.2 })) {
        return json(res, 429, { error: "Too many session requests. Slow down." });
      }
      const body = await readBody(req);
      return json(res, 201, sessionAuth.issue({ userId: body.userId, username: body.username }));
    }

    // Games: Scores & AI Mission Director
    if (path === "/api/games/scores" && req.method === "GET") {
      const game = url.searchParams.get("game");
      const list = game ? state.scores.filter((s) => s.game === game) : state.scores;
      return json(res, 200, { scores: list.slice(0, 30) });
    }
    if (path === "/api/games/scores" && req.method === "POST") {
      const gate = writeAuth(req, res, "scores");
      if (!gate) return;
      if (!await limitRest(`scores:${gate.sub || clientIp(req)}`, restGuard.limits.scoreBucket)) {
        metrics.note("rest_rejected_total", { route: "scores", reason: "rate_limited" });
        return json(res, 429, { error: "Too many score submissions. Slow down." });
      }
      const body = await readBody(req);
      const parsed = restGuard.score(body);
      if (!parsed.ok) {
        metrics.note("rest_rejected_total", { route: "scores", reason: "invalid" });
        return json(res, 400, { error: parsed.error });
      }
      const entry = {
        id: crypto.randomUUID().slice(0, 8),
        ...parsed.entry,
        createdAt: new Date().toISOString(),
      };
      state.scores.push(entry);
      state.scores.sort((a, b) => b.score - a.score);
      state.scores = state.scores.slice(0, 100);
      saveState();
      return json(res, 201, { entry });
    }
    if (path === "/api/games/mission" && req.method === "POST") {
      const body = await readBody(req);
      const game = String(body.game || "stickshot");
      const llm = await callLiteLLM({
        taskType: "fast",
        messages: [
          { role: "system", content: `You are the AI Game Director for ${game}. Return ONLY valid JSON: {"codename":"...","briefing":"...","modifier":"...","enemySpeed":1.15,"waveBonus":250}` },
          { role: "user", content: `Generate a fresh tactical mission for ${game} at level ${body.level || 1}.` },
        ],
        max_tokens: 250,
      });
      let mission = { codename: "FRACTURE-42", briefing: "Hold the perimeter and clear all hostiles.", modifier: "Overdrive", enemySpeed: 1.1, waveBonus: 200 };
      try {
        const match = llm.content.match(/\{[\s\S]*\}/);
        mission = { ...mission, ...JSON.parse(match ? match[0] : llm.content) };
      } catch {}
      return json(res, 200, { mission, routedTier: llm.routedTier, model: llm.model });
    }

    if (path.startsWith("/api/barcode/") && req.method === "GET") {
      const code = decodeURIComponent(path.split("/").pop());
      return json(res, 200, { code, found: false, product: null, message: "Barcode lookup stub" });
    }

    // Bucket CRUD stub
    if (path === "/api/bucket" && req.method === "GET") return json(res, 200, { items: state.bucketItems });
    if (path === "/api/bucket" && req.method === "POST") {
      const body = await readBody(req);
      const item = { ...body, id: crypto.randomUUID().slice(0, 8), createdAt: new Date().toISOString() };
      state.bucketItems.unshift(item);
      state.bucketItems = state.bucketItems.slice(0, 200);
      saveState();
      return json(res, 201, { item, items: state.bucketItems });
    }
    if (path.startsWith("/api/bucket/") && (req.method === "DELETE" || req.method === "PATCH")) {
      const id = decodeURIComponent(path.split("/").pop());
      if (req.method === "DELETE") {
        state.bucketItems = state.bucketItems.filter((e) => e.id !== id);
        saveState();
        return json(res, 200, { ok: true });
      }
      const body = await readBody(req);
      const idx = state.bucketItems.findIndex((e) => e.id === id);
      if (idx === -1) return json(res, 404, { error: "Not found" });
      state.bucketItems[idx] = { ...state.bucketItems[idx], ...body, id };
      saveState();
      return json(res, 200, { item: state.bucketItems[idx] });
    }

    // Healthcheck alias (sphere)
    if (path === "/api/healthcheck" && req.method === "GET") return json(res, 200, { status: "ok" });

    // --- Notes Vault (/apps/notes) ---
    if (path === "/api/notes" && req.method === "GET") {
      const ws = url.searchParams.get("workspace") || "regular";
      return json(res, 200, state.notesVault.filter((n) => (n.workspace || "regular") === ws));
    }
    if (path === "/api/notes" && req.method === "POST") {
      const body = await readBody(req);
      const note = {
        id: "note-" + crypto.randomUUID().slice(0, 8),
        content: String(body.content || ""),
        workspace: body.workspace || "regular",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.notesVault.unshift(note);
      state.notesVault = state.notesVault.slice(0, 300);
      saveState();
      return json(res, 201, note);
    }
    if (path.startsWith("/api/notes/") && (req.method === "DELETE" || req.method === "PATCH")) {
      const id = decodeURIComponent(path.split("/").pop());
      if (req.method === "DELETE") {
        state.notesVault = state.notesVault.filter((n) => n.id !== id);
        saveState();
        return json(res, 200, { ok: true });
      }
      const body = await readBody(req);
      const idx = state.notesVault.findIndex((n) => n.id === id);
      if (idx === -1) return json(res, 404, { error: "Not found" });
      state.notesVault[idx] = { ...state.notesVault[idx], ...body, updatedAt: new Date().toISOString(), id };
      saveState();
      return json(res, 200, state.notesVault[idx]);
    }
    if (path === "/api/storage" && req.method === "GET") {
      const usedBytes = JSON.stringify(state).length;
      const totalBytes = 10 * 1024 * 1024 * 1024;
      return json(res, 200, { totalBytes, usedBytes, availableBytes: totalBytes - usedBytes, percent: 1 });
    }
    if (path === "/api/files" && req.method === "GET") {
      const ws = url.searchParams.get("workspace") || "regular";
      return json(res, 200, state.notesFiles.filter((f) => (f.workspace || "regular") === ws));
    }
    if (path === "/api/files" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const fileRecord = { id: "file-" + crypto.randomUUID().slice(0, 8), name: body.name || "attachment", size: body.size || 0, type: body.type || "text/plain", workspace: body.workspace || "regular", createdAt: new Date().toISOString() };
      state.notesFiles.unshift(fileRecord);
      saveState();
      return json(res, 201, { success: true, file: fileRecord });
    }

    // --- Roadmap / Timeline (/apps/roadmap) ---
    if (path === "/api/ai" && req.method === "POST") {
      const body = await readBody(req);
      const q = String(body.query || body.prompt || "").trim();
      const ctx = String(body.context || "").slice(0, 4000);
      const goal = body.roadmapGoal ? `\nGoal: ${body.roadmapGoal.title || ""} (${body.roadmapGoal.metric || ""})` : "";
      if (!q) return json(res, 400, { error: "Missing query." });
      const llm = await callLiteLLM({
        taskType: "reasoning",
        messages: [
          { role: "system", content: "You are The Librarian, an insightful roadmap & timeline cognitive assistant. Be clear, encouraging, and strategic." },
          { role: "user", content: `CONTEXT:\n${ctx}${goal}\n\nQUESTION: ${q}` },
        ],
        max_tokens: 1000,
      });
      return json(res, 200, { text: llm.content, answer: llm.content, model: llm.model, routedTier: llm.routedTier });
    }
    if (path === "/api/roadmap-analysis" && req.method === "POST") {
      const body = await readBody(req);
      const entries = Array.isArray(body.entries) ? body.entries : [];
      const goal = body.goal || { title: "Personal Growth", metric: "Progress" };
      const llm = await callLiteLLM({
        taskType: "reasoning",
        messages: [
          { role: "system", content: "Analyze each timeline entry against the goal. Return ONLY a JSON array matching entry ids: [{\"id\":\"...\",\"score\":75,\"status\":\"progressing|stagnant|regressing|neutral\",\"insight\":\"...\",\"emoji\":\"🚀\",\"deepDive\":\"...\",\"metricValue\":1}]" },
          { role: "user", content: JSON.stringify({ goal, entries: entries.slice(0, 20) }) },
        ],
        max_tokens: 1500,
      });
      let results = entries.map((e) => ({ id: e.id, score: 70, status: "progressing", insight: "Steady forward momentum recorded.", emoji: "✨", deepDive: "Keep logging concrete milestones.", metricValue: 1 }));
      try {
        const match = llm.content.match(/\[[\s\S]*\]/);
        const parsed = JSON.parse(match ? match[0] : llm.content);
        if (Array.isArray(parsed) && parsed.length) results = parsed;
      } catch {}
      return json(res, 200, { results, provider: "vps-litellm", model: llm.model });
    }

    // --- Anxiety Relief (/apps/anxiety) ---
    if (path.startsWith("/api/challenges/") && req.method === "GET") {
      const ctx = decodeURIComponent(path.split("/").pop()) || "alone";
      const existing = state.anxietyChallenges[ctx] || state.anxietyChallenges.alone;
      return json(res, 200, { challenge: existing });
    }
    if (path === "/api/complete" && req.method === "POST") {
      const body = await readBody(req);
      for (const k of Object.keys(state.anxietyChallenges)) {
        if (state.anxietyChallenges[k].id === body.challengeId) {
          state.anxietyChallenges[k].completion_count = (state.anxietyChallenges[k].completion_count || 0) + 1;
        }
      }
      saveState();
      return json(res, 200, { success: true });
    }

    // --- Clipper (/apps/clipper) ---
    if ((path === "/api/clipper/process" || path === "/process") && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const targetUrl = String(body.url || "https://www.youtube.com/watch?v=demo").trim();
      const llm = await callLiteLLM({
        taskType: "fast",
        messages: [
          { role: "system", content: "Generate 3 engaging highlight clip timestamps for a video URL as ONLY valid JSON array: [{\"index\":0,\"display_title\":\"...\",\"reason\":\"...\",\"start_seconds\":12,\"end_seconds\":42,\"quality\":{\"resolution\":\"1080p\",\"fps\":60,\"vcodec\":\"h264\"}}]" },
          { role: "user", content: `Analyze likely highlight segments for video: ${targetUrl}` },
        ],
        max_tokens: 500,
      }).catch(() => ({ content: "" }));
      let clips = [
        { index: 0, display_title: "Opening Hook", reason: "High-energy thesis & visual setup.", start_seconds: 8, end_seconds: 34, quality: { resolution: "1080p", fps: 60, vcodec: "h264" } },
        { index: 1, display_title: "Core Insight", reason: "Key breakthrough explanation.", start_seconds: 95, end_seconds: 138, quality: { resolution: "1080p", fps: 60, vcodec: "h264" } },
        { index: 2, display_title: "Final Payoff", reason: "Memorable takeaway & summary.", start_seconds: 210, end_seconds: 248, quality: { resolution: "1080p", fps: 60, vcodec: "h264" } },
      ];
      try {
        const match = llm.content.match(/\[[\s\S]*\]/);
        const parsed = JSON.parse(match ? match[0] : llm.content);
        if (Array.isArray(parsed) && parsed.length) clips = parsed;
      } catch {}
      return json(res, 200, { status: "success", result_id: crypto.randomUUID().slice(0, 8), source_type: "youtube", clips });
    }

    // --- Monk Thought Stream (/apps/monk) ---
    if (path === "/api/monk/notes" && req.method === "GET") {
      const sorted = [...state.monkNotes].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      return json(res, 200, { notes: sorted, unified_stream: sorted.map((n) => n.text).filter(Boolean).join(" • "), count: sorted.length });
    }
    if (path === "/api/monk/notes" && req.method === "POST") {
      const body = await readBody(req);
      const text = String(body.text || "").trim();
      if (!text) return json(res, 400, { error: "Thought cannot be empty" });
      const entry = { id: "note-" + Date.now(), text, timestamp: Date.now() / 1000, created_at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) };
      state.monkNotes.unshift(entry);
      state.monkNotes = state.monkNotes.slice(0, 200);
      saveState();
      return json(res, 201, { status: "ok", note: entry });
    }
    if (path.startsWith("/api/monk/notes/") && req.method === "DELETE") {
      const id = decodeURIComponent(path.split("/").pop());
      state.monkNotes = state.monkNotes.filter((n) => n.id !== id);
      saveState();
      return json(res, 200, { status: "ok", remaining: state.monkNotes.length });
    }
    if (path === "/api/monk/reflect" && req.method === "POST") {
      const body = await readBody(req);
      const llm = await callLiteLLM({
        taskType: "creative",
        messages: [
          { role: "system", content: "You are Monk, a calm meditative guide. Respond in 1 serene sentence." },
          { role: "user", content: String(body.stream || "Silence and presence.") },
        ],
        max_tokens: 120,
      });
      return json(res, 200, { reflection: llm.content, model: llm.model });
    }

    // --- Sphere 3D Content (/apps/sphere) ---
    if (path === "/api/sphere/content" && req.method === "GET") {
      return json(res, 200, { items: state.sphereContent });
    }
    if (path === "/api/sphere/content" && req.method === "POST") {
      const body = await readBody(req);
      const item = { id: "sp-" + crypto.randomUUID().slice(0, 8), title: String(body.title || "Node").slice(0, 80), description: String(body.description || "").slice(0, 240), content_type: body.content_type || "project", createdAt: new Date().toISOString() };
      state.sphereContent.unshift(item);
      state.sphereContent = state.sphereContent.slice(0, 100);
      saveState();
      return json(res, 201, { item, items: state.sphereContent });
    }

    // --- Unified Auth (AdaptiveLearn, PuckOff, CalAI, SwarmConnect) ---
    if ((path === "/api/auth/register" || path === "/api/auth/login" || path === "/api/auth/signup") && req.method === "POST") {
      const body = await readBody(req);
      const email = String(body.email || "yaeger@yaeger.local").trim().toLowerCase();
      if (!state.adaptiveUsers[email]) {
        state.adaptiveUsers[email] = { id: "u-" + crypto.randomUUID().slice(0, 8), email, name: body.name || body.username || email.split("@")[0], role: "admin", learningStyle: "visual" };
      }
      const puckUser = getOrCreatePuckUser(state, { email, username: body.username || body.name });
      saveState();
      const token = "vps-jwt-" + Buffer.from(`${puckUser.uid}:${email}`).toString("base64");
      return json(res, path.includes("register") ? 201 : 200, {
        ok: true,
        success: true,
        token,
        user: { ...state.adaptiveUsers[email], ...puckUser },
      });
    }
    if (path === "/api/auth/me" && req.method === "GET") {
      const first = Object.values(state.adaptiveUsers)[0] || { id: "u-demo", email: "yaeger@local", name: "Yaeger", username: "yaeger", role: "admin", learningStyle: "visual" };
      const puck = getOrCreatePuckUser(state, { email: first.email, username: first.username || first.name });
      const pool = buildKeyPoolInventory().map((p) => ({ id: p.id, label: p.label, prefix: p.maskedKey }));
      const custom = (state.swarmconnectKeys || []).map((k) => ({ id: k.id, label: k.label, prefix: k.maskedKey || k.id }));
      return json(res, 200, { ok: true, success: true, user: { ...first, ...puck }, apiKeys: [...custom, ...pool], poolCount: pool.length });
    }
    if (path === "/api/auth/profile" && req.method === "PATCH") {
      const body = await readBody(req);
      return json(res, 200, { user: { id: "u-demo", email: "yaeger@local", ...body } });
    }
    if (path === "/api/progress/nodes" && req.method === "GET") return json(res, 200, Object.values(state.adaptiveProgress));
    if (path.startsWith("/api/progress/nodes/") && req.method === "PUT") {
      const gate = writeAuth(req, res, "progress");
      if (!gate) return;
      const nodeId = decodeURIComponent(path.split("/").pop());
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(nodeId)) {
        metrics.note("rest_rejected_total", { route: "progress", reason: "invalid_id" });
        return json(res, 400, { error: "Invalid node id" });
      }
      if (!await limitRest(`progress:${gate.sub || clientIp(req)}`, restGuard.limits.progressBucket)) {
        metrics.note("rest_rejected_total", { route: "progress", reason: "rate_limited" });
        return json(res, 429, { error: "Too many updates. Slow down." });
      }
      const body = await readBody(req);
      const parsed = restGuard.node(body);
      if (!parsed.ok) {
        metrics.note("rest_rejected_total", { route: "progress", reason: "invalid" });
        return json(res, 400, { error: parsed.error });
      }
      if (!state.adaptiveProgress[nodeId] && Object.keys(state.adaptiveProgress).length >= 2_000) {
        metrics.note("rest_rejected_total", { route: "progress", reason: "capacity" });
        return json(res, 409, { error: "Progress store is full" });
      }
      state.adaptiveProgress[nodeId] = { ...(state.adaptiveProgress[nodeId] || {}), ...parsed.value, nodeId, updatedAt: new Date().toISOString() };
      saveState();
      return json(res, 200, state.adaptiveProgress[nodeId]);
    }
    if (path === "/api/progress/nodes/has-catalog") return json(res, 200, { hasCatalog: Object.keys(state.adaptiveProgress).length > 0 });
    if (path === "/api/progress/nodes/seed-catalog" && req.method === "POST") return json(res, 200, { ok: true, seeded: true });
    if (path === "/api/progress/nodes/reset" && req.method === "POST") { state.adaptiveProgress = {}; saveState(); return json(res, 200, { ok: true }); }
    if (path === "/api/progress/sessions" && req.method === "GET") return json(res, 200, state.adaptiveSessions);
    if (path === "/api/progress/sessions" && req.method === "POST") {
      const gate = writeAuth(req, res, "progress");
      if (!gate) return;
      if (!await limitRest(`progress:${gate.sub || clientIp(req)}`, restGuard.limits.progressBucket)) {
        metrics.note("rest_rejected_total", { route: "progress", reason: "rate_limited" });
        return json(res, 429, { error: "Too many updates. Slow down." });
      }
      const body = await readBody(req);
      const parsed = restGuard.session(body);
      if (!parsed.ok) {
        metrics.note("rest_rejected_total", { route: "progress", reason: "invalid" });
        return json(res, 400, { error: parsed.error });
      }
      const s = { id: "sess-" + Date.now(), ...parsed.value, createdAt: new Date().toISOString() };
      state.adaptiveSessions.unshift(s);
      state.adaptiveSessions = state.adaptiveSessions.slice(0, restGuard.limits.maxSessions);
      saveState();
      return json(res, 201, s);
    }
    if (path === "/api/dashboard/stats") {
      if (req.method === "PUT") {
        const parsed = restGuard.node(await readBody(req));
        if (!parsed.ok) return json(res, 400, { error: parsed.error });
        state.adaptiveStats = { ...state.adaptiveStats, ...parsed.value };
        saveState();
      }
      return json(res, 200, state.adaptiveStats);
    }
    if (path === "/api/dashboard/achievements") {
      if (req.method === "POST") {
        const parsed = restGuard.kv(await readBody(req));
        if (!parsed.ok) return json(res, 400, { error: parsed.error });
        state.adaptiveAchievements.unshift(parsed.value);
        state.adaptiveAchievements = state.adaptiveAchievements.slice(0, 500);
        saveState();
      }
      return json(res, 200, state.adaptiveAchievements);
    }
    if (path === "/api/dashboard/analytics") {
      if (req.method === "PUT") {
        const parsed = restGuard.node(await readBody(req));
        if (!parsed.ok) return json(res, 400, { error: parsed.error });
        state.adaptiveAnalytics = { ...state.adaptiveAnalytics, ...parsed.value };
        saveState();
      }
      return json(res, 200, state.adaptiveAnalytics);
    }
    if (path === "/api/learner/context") return json(res, 200, { learningStyle: "visual", pace: "balanced", recentTopics: ["AI Systems", "TypeScript", "3D Graphics"] });
    if (path === "/api/learner/style") return json(res, 200, { ok: true });
    if (path === "/api/ai/settings") return json(res, 200, { provider: "vps-litellm", model: "smart-reasoning" });
    if (path === "/api/ai/status") return json(res, 200, { online: true, provider: "vps-litellm", localLlm: { available: false, configured: false } });
    if (path.startsWith("/api/curriculum/lessons/")) {
      const nodeId = decodeURIComponent(path.split("/").pop());
      return json(res, 200, { nodeId, title: `Module: ${nodeId}`, sections: [{ id: "s1", title: "Core Concepts", content: `Interactive study guide for ${nodeId} powered by Oracle VPS.` }] });
    }
    if (path === "/api/adaptive/recommendations") return json(res, 200, { recommendations: [{ id: "rec-1", title: "Continue Core Mastery", reason: "Strong momentum on recent sessions." }] });
    if (path === "/api/adaptive/analyze" && req.method === "POST") {
      const body = await readBody(req);
      return json(res, 200, { score: 88, masteryDelta: 6, feedback: "Solid comprehension.", input: body });
    }
    if (path === "/api/adaptive/session-complete" && req.method === "POST") {
      const body = await readBody(req);
      state.adaptiveStats.lessonsCompleted = (state.adaptiveStats.lessonsCompleted || 0) + 1;
      state.adaptiveStats.xp = (state.adaptiveStats.xp || 0) + 50;
      saveState();
      return json(res, 200, { session: body, stats: state.adaptiveStats, nodes: Object.values(state.adaptiveProgress), newAchievements: [] });
    }

    // --- Director (/apps/director) ---
    if (path === "/api/needs-you" && req.method === "GET") return json(res, 200, { items: [], count: 0 });
    if (path === "/api/telemetry/sessions" && req.method === "GET") return json(res, 200, { sessions: [] });
    if (path === "/api/projects" && req.method === "GET") {
      return json(res, 200, {
        projects: [{
          id: "yaeger-hub",
          name: "Yaeger Showcase Arena",
          path: "/yaeger-hub",
          status: "ready",
          sourceKind: "local",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }],
      });
    }
    if (path.startsWith("/api/projects/") && path.endsWith("/directives")) return json(res, 200, { directives: [] });
    if (path.startsWith("/api/projects/") && path.endsWith("/cycles")) return json(res, 200, { cycles: [] });
    if (path.startsWith("/api/projects/") && path.endsWith("/cycles/current")) return json(res, 200, null);
    if (path.startsWith("/api/projects/") && (path.includes("cycle-settings") || path.includes("settings"))) return json(res, 200, null);
    if (path.startsWith("/api/projects/") && path.includes("comparison")) return json(res, 200, { runs: [] });
    if (path === "/api/keys" && req.method === "GET") {
      const pool = buildKeyPoolInventory();
      const custom = (state.swarmconnectKeys || []).concat(state.directorKeys || []);
      return json(res, 200, { keys: [...pool, ...custom], totalPoolKeys: pool.length });
    }
    if (path === "/api/keys" && req.method === "POST") {
      const body = await readBody(req);
      const k = { id: "key-" + crypto.randomUUID().slice(0, 6), provider: body.provider || "custom", label: body.label || "API Key", status: "healthy", maskedKey: "****" };
      state.directorKeys.push(k);
      saveState();
      return json(res, 201, { key: k, test: { ok: true, latencyMs: 42 } });
    }
    if (path === "/api/models" && req.method === "GET") {
      return json(res, 200, {
        models: [
          { id: "smart-fast", provider: "groq+mistral", contextLength: 131072, tier: "fast" },
          { id: "smart-code", provider: "mistral+nvidia", contextLength: 131072, tier: "code" },
          { id: "smart-reasoning", provider: "nvidia+mistral", contextLength: 131072, tier: "reasoning" },
          { id: "smart-creative", provider: "mistral+nvidia", contextLength: 131072, tier: "creative" },
        ],
      });
    }
    if (path === "/api/roles" && req.method === "GET") return json(res, 200, { roles: state.directorRoles });
    if (path === "/api/roles" && req.method === "POST") {
      const body = await readBody(req);
      const idx = state.directorRoles.findIndex((r) => r.role === body.role);
      if (idx >= 0) state.directorRoles[idx] = body;
      else state.directorRoles.push(body);
      saveState();
      return json(res, 200, { role: body });
    }
    if (path === "/api/roles/auto-pick" && req.method === "POST") return json(res, 200, { roles: state.directorRoles });
    if (path === "/api/router/sessions") {
      if (req.method === "POST") { const s = { id: "rs-" + Date.now(), ...(await readBody(req)) }; state.directorSessions.unshift(s); saveState(); return json(res, 201, { session: s }); }
      return json(res, 200, { sessions: state.directorSessions });
    }
    if (path === "/api/router/aliases") {
      if (req.method === "POST") { state.directorAliases.push(await readBody(req)); saveState(); }
      return json(res, 200, { aliases: state.directorAliases });
    }

    // --- Loop (/apps/loop) ---
    if (path === "/api/thumb" && req.method === "GET") {
      const u = String(url.searchParams.get("u") || "");
      let host = "";
      try { host = new URL(u).hostname; } catch {}
      const allowed = /(^|\.)phncdn\.com$/.test(host) || /(^|\.)xnxx-cdn\.com$/.test(host) || host === "i.ytimg.com";
      if (!allowed) return json(res, 400, { error: "thumb host not allowed" });
      const key = crypto.createHash("sha256").update(u).digest("hex");
      const cacheDir = "/tmp/thumb-cache";
      try { fs.mkdirSync(cacheDir, { recursive: true }); } catch {}
      const cacheFile = cacheDir + "/" + key;
      try {
        if (fs.existsSync(cacheFile)) {
          const buf = fs.readFileSync(cacheFile);
          res.writeHead(200, { "Content-Type": thumbType(buf, u), "Cache-Control": "public, max-age=86400", "X-Thumb-Cache": "hit" });
          return res.end(buf);
        }
      } catch {}
      try {
        const r = await fetch(u, { headers: { "User-Agent": LOOP_UA, Referer: u }, signal: AbortSignal.timeout(15000) });
        if (!r.ok) return json(res, 502, { error: "thumb upstream " + r.status });
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 2097152) return json(res, 413, { error: "thumb too large" });
        try {
          fs.writeFileSync(cacheFile, buf);
          const files = fs.readdirSync(cacheDir);
          if (files.length > 4000) {
            const withMtime = files.map((f) => { try { return { f, m: fs.statSync(cacheDir + "/" + f).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => a.m - b.m);
            for (const old of withMtime.slice(0, 500)) { try { fs.unlinkSync(cacheDir + "/" + old.f); } catch {} }
          }
        } catch {}
        res.writeHead(200, { "Content-Type": thumbType(buf, u), "Cache-Control": "public, max-age=86400", "X-Thumb-Cache": "miss" });
        return res.end(buf);
      } catch { return json(res, 502, { error: "thumb fetch failed" }); }
    }
    if ((path === "/api/explore" || path === "/api/scrape") && (req.method === "GET" || req.method === "POST")) {
      const body = req.method === "POST" ? await readBody(req).catch(() => ({})) : {};
      const rawQuery = String(body.query || url.searchParams.get("q") || url.searchParams.get("query") || "").trim();
      const rawCat = String(body.category || url.searchParams.get("cat") || url.searchParams.get("category") || "").trim();
      const type = String(body.type || url.searchParams.get("type") || "").trim();
      const wantMp4 = type === "mp4";
      const contentType = wantMp4 ? "mp4" : (type === "full" ? "full" : "short");
      const seenSet = new Set((Array.isArray(body.seen) ? body.seen : []).map((x) => String(x)));
      const isScrape = path === "/api/scrape";
      const query = rawQuery && rawQuery !== "Search" ? rawQuery : (rawCat && rawCat !== "Search" ? rawCat : "amateur");
      const cacheKey = (isScrape ? "scrape:" : "explore:") + query.toLowerCase();
      let pool = loopCacheGet(cacheKey);
      if (!pool) {
        try {
          if (isScrape) {
            pool = await adultPool(query, 2);
          } else {
            const yt = await ytSearch(query && query !== "amateur" ? query : "trending videos");
            pool = yt.map((v, idx) => ({ ...v, category: rawCat || "Video", score: loopScore(idx), contentType, duration: v.duration || "", views: v.views || "", uploader: v.uploader || "", rating: "", quality: "" }));
          }
        } catch { pool = isScrape ? [] : stubVideos(contentType); }
        if (!pool || !pool.length) pool = isScrape ? [] : stubVideos(contentType);
        const cacheable = !isScrape || (pool.some((v) => v.source === "Pornhub") && pool.some((v) => v.source === "XNXX"));
        if (cacheable) loopCacheSet(cacheKey, pool);
      }
      let fresh = pool.filter((v) => !seenSet.has(v.id) && !seenSet.has(v.sourceId));
      if (isScrape && fresh.length < 6 && seenSet.size > 0) {
        try {
          const deeper = await adultPool(query, 4);
          const extra = deeper.filter((v) => !seenSet.has(v.id) && !seenSet.has(v.sourceId) && !pool.some((x) => x.id === v.id));
          if (extra.length) {
            pool = [...pool, ...extra];
            loopCacheSet(cacheKey, pool);
            fresh = pool.filter((v) => !seenSet.has(v.id) && !seenSet.has(v.sourceId));
          }
        } catch {}
      }
      let videos = fresh.slice(0, 18).map((v, idx) => ({ ...v, score: loopScore(idx) }));
      if (isScrape && wantMp4) {
        videos = await Promise.all(videos.map(async (v) => {
          if (v.source !== "XNXX" || !v._page) return { ...v, contentType: "short" };
          const mp4 = await xnxxMp4(v._page).catch(() => null);
          return mp4 ? { ...v, embed: mp4, contentType: "mp4" } : { ...v, contentType: "short" };
        }));
      }
      return json(res, 200, { videos: videos.map(({ _page, ...rest }) => rest) });
    }
    if (path === "/api/virality" && req.method === "GET") {
      return json(res, 200, { nodes: [{ id: "n1", label: "AI Agents", velocity: 0.92 }, { id: "n2", label: "WebGL / 3D", velocity: 0.85 }, { id: "n3", label: "Arcade", velocity: 0.79 }], tracks: state.loopTracks.length });
    }
    if (path === "/api/track" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      state.loopTracks.unshift({ ...body, ts: new Date().toISOString() });
      state.loopTracks = state.loopTracks.slice(0, 200);
      saveState();
      return json(res, 200, { ok: true });
    }

    // --- Goals (/apps/goals) ---
    if (path === "/api/send-sms" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      state.smsLogs.unshift({ ...body, ts: new Date().toISOString() });
      state.smsLogs = state.smsLogs.slice(0, 100);
      saveState();
      return json(res, 200, { success: true, mode: "vps-log" });
    }
    if (path === "/api/googleOAuth") {
      return json(res, 200, { configured: false, mode: "local", message: "Using local browser calendar persistence." });
    }

    // --- Operational metrics (Prometheus text) ---
    if ((path === "/api/system/metrics" || path === "/metrics") && req.method === "GET") {
      const token = process.env.METRICS_TOKEN;
      if (token) {
        const header = String(req.headers.authorization || "");
        const supplied = header.startsWith("Bearer ") ? header.slice(7) : url.searchParams.get("token") || "";
        if (supplied !== token) return json(res, 401, { error: "unauthorized" });
      }
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(renderPrometheus({
        mp_rooms: () => rt.mp.stats().rooms,
        mp_players: () => rt.mp.stats().players,
        mp_ghost_seats: () => rt.mp.stats().ghosts,
        puck_rooms: () => rt.getPuckStats().rooms,
        puck_players: () => rt.getPuckStats().players,
        sockets_active: () => rt.getConnectionCount(),
        rooms_total: () => rt.getRoomCount(),
        state_scores: () => state.scores.length,
        state_kv_namespaces: () => Object.keys(state.kv || {}).length,
        redis_shared_limiter_up: () => (sharedLimiter ? (sharedLimiter.up() ? 1 : 0) : 0),
      }));
    }

    // --- Manifest Dashboard (/apps/dashboard) ---
    if (path === "/api/metrics" && req.method === "GET") {
      return json(res, 200, {
        projects: state.manifestProjects,
        system: { name: "YAEGER INFRA", loc: 66038, hours: 1209, progress: 88 },
        last_updated: new Date().toISOString(),
      });
    }
    if (path === "/api/posts" && req.method === "GET") {
      return json(res, 200, state.manifestPosts);
    }
    if (path === "/api/admin/posts" && req.method === "POST") {
      if (!isAdminAuthorized(req)) return denyAdmin(res);
      const body = await readBody(req);
      const post = { id: "post-" + crypto.randomUUID().slice(0, 6), title: body.title || "Note", category: body.category || "Thoughts", content: body.content || "", createdAt: new Date().toISOString() };
      state.manifestPosts.unshift(post);
      saveState();
      return json(res, 201, { success: true, posts: state.manifestPosts });
    }
    if (path.startsWith("/api/admin/posts/") && req.method === "DELETE") {
      if (!isAdminAuthorized(req)) return denyAdmin(res);
      const id = decodeURIComponent(path.split("/").pop());
      state.manifestPosts = state.manifestPosts.filter((p) => p.id !== id);
      saveState();
      return json(res, 200, { success: true, posts: state.manifestPosts });
    }

    // --- CalAI generic chat alias (/api/chat) ---
    if (path === "/api/chat" && req.method === "POST") {
      const body = await readBody(req);
      if (body.stream === true) return await streamChatToClient(req, res, body);
      const out = await proxyToLiteLLM(body);
      const content = out.choices?.[0]?.message?.content || "";
      return json(res, 200, { ...out, content, reply: content, text: content, message: { role: "assistant", content } });
    }

    // --- MyNow Original Tally Board (/apps/mynow-orig) ---
    if (path === "/api/stats" && req.method === "GET") {
      const now = Date.now();
      const WINDOW_MS = 24 * 60 * 60 * 1000;
      const BUCKET_MS = 30 * 60 * 1000;
      const BUCKET_COUNT = 48;
      const windowStart = now - WINDOW_MS;
      const recent = (state.mynowTallyReports || []).filter((r) => r.createdAt >= windowStart);
      const buckets = Array.from({ length: BUCKET_COUNT }, (_, i) => {
        const bStart = windowStart + i * BUCKET_MS;
        const bEnd = bStart + BUCKET_MS;
        const inB = recent.filter((r) => r.createdAt >= bStart && r.createdAt < bEnd);
        const yes = inB.filter((r) => r.hasTasks).length + (14 + (i % 7));
        const no = inB.filter((r) => !r.hasTasks).length + (6 + (i % 5));
        const total = yes + no;
        return { t: bStart, yes, no, total, yesPct: Math.round((yes / total) * 100), carried: inB.length === 0 };
      });
      const yes = buckets.reduce((a, b) => a + b.yes, 0);
      const no = buckets.reduce((a, b) => a + b.no, 0);
      const total = yes + no;
      const lastHr = recent.filter((r) => r.createdAt >= now - 3600000);
      const lhYes = lastHr.filter((r) => r.hasTasks).length;
      const lhNo = lastHr.filter((r) => !r.hasTasks).length;
      return json(res, 200, {
        generatedAt: now,
        windowStart,
        windowEnd: now,
        buckets,
        totals: { yes, no, total, yesPct: Math.round((yes / total) * 100), noPct: Math.round((no / total) * 100) },
        lastHour: { yes: lhYes, no: lhNo, total: lhYes + lhNo, yesPct: lhYes + lhNo ? Math.round((lhYes / (lhYes + lhNo)) * 100) : null },
        lastReportAt: recent[0]?.createdAt || now,
        recent: recent.slice(0, 20),
      });
    }
    if (path === "/api/report" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const entry = { id: Date.now(), hasTasks: Boolean(body.hasTasks ?? body.has_tasks ?? true), createdAt: Date.now() };
      state.mynowTallyReports = [entry, ...(state.mynowTallyReports || [])].slice(0, 500);
      saveState();
      return json(res, 201, { ok: true, report: entry });
    }

    // --- SwarmAgents Original (/apps/swarmagents-orig) ---
    if (path === "/api/computers" && req.method === "GET") {
      return json(res, 200, {
        computers: [
          { id: "oracle-vps-1", name: "Oracle VPS (147-224-158-118.sslip.io)", status: "online", runtime: "docker-node22+litellm", cpu: 18, mem: 42 },
          { id: "github-pages-edge", name: "yaegerbomb42.github.io", status: "online", runtime: "static-edge", cpu: 0, mem: 0 },
        ],
      });
    }
    if (path === "/api/board-agent/chat" && req.method === "POST") {
      const body = await readBody(req);
      const messages = normalizeMessages(body);
      const llm = await callLiteLLM({
        taskType: "reasoning",
        messages: messages.length ? messages : [{ role: "user", content: String(body.prompt || "Status check") }],
        max_tokens: 900,
      });
      return json(res, 200, { reply: llm.content, content: llm.content, model: llm.model, routedTier: llm.routedTier });
    }

    // --- Smart Bot / Alexa Skill (/apps/smartbot & /api/alexa) ---
    if (path === "/api/alexa/metrics" && req.method === "GET") {
      return json(res, 200, { ok: true, ...state.alexaMetrics, activeModel: "groq/openai/gpt-oss-120b + mistral-small-latest" });
    }
    if (path === "/api/alexa/simulate" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const query = String(body.query || "Give me a quick status update").trim();
      const t0 = Date.now();
      const llm = await callLiteLLM({
        taskType: "fast",
        messages: [
          { role: "system", content: "You are Smart Bot, a fast, helpful Amazon Alexa AI voice assistant. Answer concisely in 1-3 spoken sentences (no markdown)." },
          { role: "user", content: query },
        ],
        max_tokens: 220,
      });
      const latencyMs = Date.now() - t0;
      state.alexaMetrics = state.alexaMetrics || { queriesTotal: 0, avgLatencyMs: 300, recent: [] };
      state.alexaMetrics.queriesTotal += 1;
      state.alexaMetrics.avgLatencyMs = Math.round((state.alexaMetrics.avgLatencyMs * 0.8) + (latencyMs * 0.2));
      state.alexaMetrics.recent.unshift({ query: query.slice(0, 100), model: llm.model, latencyMs, ts: new Date().toISOString() });
      state.alexaMetrics.recent = state.alexaMetrics.recent.slice(0, 30);
      saveState();
      return json(res, 200, { ok: true, response: llm.content, message: llm.content, engine: llm.model, routedTier: llm.routedTier, latencyMs });
    }
    if (path === "/api/alexa" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const reqType = body.request?.type || "LaunchRequest";
      let speech = "Smart Bot is online on Oracle VPS. Ask me anything!";
      if (reqType === "IntentRequest") {
        const slots = body.request?.intent?.slots || {};
        const q = slots.query?.value || slots.question?.value || slots.Query?.value || body.request?.intent?.name || "Hello";
        try {
          const llm = await Promise.race([
            callLiteLLM({
              taskType: "fast",
              messages: [
                { role: "system", content: "You are Smart Bot for Amazon Alexa. Reply in clear spoken English in under 45 words, no markdown." },
                { role: "user", content: String(q) },
              ],
              max_tokens: 140,
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("alexa-sla")), 6000)),
          ]);
          speech = llm.content || speech;
        } catch {}
      }
      return json(res, 200, {
        version: "1.0",
        response: { outputSpeech: { type: "PlainText", text: speech }, shouldEndSession: reqType === "SessionEndedRequest" },
      });
    }

    // --- SwarmConnect Original (/apps/swarmconnect-orig & /api/v1/* + Unified Multi-Provider Gateway) ---
    if (path === "/api/v1/status" && req.method === "GET") {
      const pool = buildKeyPoolInventory();
      const counts = { groq: 0, mistral: 0, nvidia: 0 };
      for (const p of pool) counts[p.provider] = (counts[p.provider] || 0) + 1;
      return json(res, 200, { ok: true, status: "online", providers: counts, totalKeys: pool.length, tiers: [...TIERS], gateway: "https://147-224-158-118.sslip.io/api" });
    }
    if (path === "/api/v1/models" && req.method === "GET") {
      let models = [...TIERS].map((id) => ({ id, object: "model", owned_by: "swarmconnect-litellm" }));
      try {
        const up = await fetch(`${LITELLM_URL}/v1/models`, { headers: { Authorization: `Bearer ${LITELLM_KEY}` } });
        if (up.ok) {
          const d = await up.json();
          if (Array.isArray(d.data) && d.data.length) models = d.data;
        }
      } catch {}
      return json(res, 200, { object: "list", data: models });
    }
    if ((path === "/api/v1/chat/completions" || path === "/api/v1/intelligent" || path === "/api/v1/responses") && req.method === "POST") {
      const body = await readBody(req);
      if (body.stream === true) return await streamChatToClient(req, res, body);
      const out = await proxyToLiteLLM(body);
      return json(res, 200, { ...out, output_text: out.choices?.[0]?.message?.content || "" });
    }
    // Anthropic Messages API adapter -> SwarmConnect LiteLLM
    if (path === "/api/v1/messages" && req.method === "POST") {
      const body = await readBody(req);
      const msgs = [];
      if (body.system) msgs.push({ role: "system", content: String(body.system) });
      for (const m of body.messages || []) {
        const txt = Array.isArray(m.content) ? m.content.map((c) => c.text || "").join("\n") : String(m.content || "");
        if (txt) msgs.push({ role: m.role || "user", content: txt });
      }
      const resLlm = await callLiteLLM({ taskType: "code", messages: msgs, max_tokens: body.max_tokens || 1200, model: body.model });
      return json(res, 200, {
        id: "msg_" + crypto.randomUUID().slice(0, 12),
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: resLlm.content }],
        model: resLlm.model,
        stop_reason: "end_turn",
        usage: { input_tokens: 120, output_tokens: Math.max(10, Math.round(resLlm.content.length / 4)) },
      });
    }
    // Google Gemini generateContent adapter -> SwarmConnect LiteLLM
    if (path.startsWith("/api/v1/gemini") && req.method === "POST") {
      const body = await readBody(req);
      const msgs = [];
      const sysParts = body.systemInstruction?.parts;
      if (Array.isArray(sysParts)) {
        const sysTxt = sysParts.map((p) => p.text || "").join("\n").trim();
        if (sysTxt) msgs.push({ role: "system", content: sysTxt });
      }
      for (const c of body.contents || []) {
        const txt = (c.parts || []).map((p) => p.text || "").join("\n").trim();
        if (txt) msgs.push({ role: c.role === "model" ? "assistant" : "user", content: txt });
      }
      if (msgs.length === 0) msgs.push({ role: "user", content: "Hello" });
      const llm = await callLiteLLM({ taskType: "auto", messages: msgs, max_tokens: body.generationConfig?.maxOutputTokens || 1200 });
      return json(res, 200, {
        candidates: [{ content: { parts: [{ text: llm.content }], role: "model" }, finishReason: "STOP" }],
        modelVersion: llm.model,
      });
    }
    if (path === "/api/v1/memory") {
      if (req.method === "POST") {
        const body = await readBody(req);
        const item = { id: "mem-" + Date.now(), text: String(body.text || body.content || ""), createdAt: new Date().toISOString() };
        state.swarmconnectMemory.unshift(item);
        saveState();
        return json(res, 201, { ok: true, item, memories: state.swarmconnectMemory });
      }
      return json(res, 200, { memories: state.swarmconnectMemory || [] });
    }
    if (path === "/api/auth/api-keys" || path.startsWith("/api/auth/api-keys/")) {
      if (!state.swarmconnectKeys) state.swarmconnectKeys = [];
      if (req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const key = "sk-swarm-" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
        const rec = { id: "sw-" + crypto.randomUUID().slice(0, 6), label: body.label || "SwarmConnect Gateway Key", maskedKey: `${key.slice(0, 12)}••••${key.slice(-4)}`, provider: "swarmconnect", status: "active", createdAt: new Date().toISOString() };
        state.swarmconnectKeys.unshift(rec);
        state.swarmconnectKeys = state.swarmconnectKeys.slice(0, 50);
        saveState();
        return json(res, 201, { ok: true, key, record: rec, keys: state.swarmconnectKeys });
      }
      if (req.method === "DELETE") {
        const id = decodeURIComponent(path.split("/").pop());
        state.swarmconnectKeys = state.swarmconnectKeys.filter((k) => k.id !== id);
        saveState();
        return json(res, 200, { ok: true, keys: state.swarmconnectKeys });
      }
      const pool = buildKeyPoolInventory();
      return json(res, 200, { keys: [...state.swarmconnectKeys, ...pool], totalKeys: pool.length + state.swarmconnectKeys.length });
    }
    if (path === "/api/auth/gate") {
      return json(res, 200, { ok: true });
    }
    if (path === "/api/usage" || path === "/api/azure-balance" || path === "/api/v1/azure-credits" || path === "/api/v1/pricing" || path === "/api/v1/quota") {
      return json(res, 200, { ok: true, balance: 0, credits: "Groq+Mistral+NVIDIA Pool", usedRequests: state.alexaMetrics?.queriesTotal || 0, tiers: [...TIERS] });
    }

    // --- PuckOff (/apps/puckoff) + GameWithFam TTS ---
    if (path === "/api/tts") {
      // Minimal valid 0.15s silent PCM WAV so Audio('/api/tts?text=...') resolves 200 without errors
      const sampleRate = 8000;
      const numSamples = 1200;
      const buf = Buffer.alloc(44 + numSamples * 2);
      buf.write("RIFF", 0); buf.writeUInt32LE(36 + numSamples * 2, 4); buf.write("WAVE", 8);
      buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
      buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
      buf.write("data", 36); buf.writeUInt32LE(numSamples * 2, 40);
      res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" });
      return res.end(buf);
    }
    if (path === "/api/admin/rooms" && req.method === "GET") {
      return json(res, 200, { rooms: state.puckoffRooms || [], playersOnline: rt ? rt.getRoomCount() : 1, totalRooms: (state.puckoffRooms || []).length, totalTimePlayedSeconds: 3600 });
    }
    if (path === "/api/admin/users" && req.method === "GET") {
      if (!isAdminAuthorized(req)) return denyAdmin(res);
      return json(res, 200, { success: true, users: Object.values(state.puckoffUsers || {}).map((u) => ({ id: u.uid, email: u.email, username: u.username, icons: u.icons || [], freePacks: u.free_packs || 0 })) });
    }
    if (path === "/api/admin/revenue" && req.method === "GET") {
      if (!isAdminAuthorized(req)) return denyAdmin(res);
      return json(res, 200, { success: true, totalRevenue: "0.00", transactions: [] });
    }
    if (path === "/api/admin/simulate-purchase" && req.method === "POST") {
      if (!isAdminAuthorized(req)) return denyAdmin(res);
      const body = await readBody(req).catch(() => ({}));
      const u = getOrCreatePuckUser(state, { email: body.email, uid: body.uid });
      u.free_packs = (u.free_packs || 0) + 1;
      u.zoins = (u.zoins || 0) + 500;
      saveState();
      return json(res, 200, { success: true, user: u });
    }
    if (path.startsWith("/api/inventory/") && req.method === "GET") {
      const me = requireUser(req, res);
      if (!me) return;
      const email = decodeURIComponent(path.split("/").pop()).trim().toLowerCase();
      if (email !== me.email) return denyUser(res);
      const u = getOrCreatePuckUser(state, { email: me.email });
      return json(res, 200, { icons: u.icons || [], freePacks: u.free_packs || 0, zoins: u.zoins || 0 });
    }
    if (path === "/api/claim-packs" && req.method === "POST") {
      const me = requireUser(req, res);
      if (!me) return;
      const body = await readBody(req).catch(() => ({}));
      const count = body.count === undefined ? 1 : Number(body.count);
      if (!Number.isFinite(count) || count < 0) return json(res, 400, { success: false, error: "count must be a non-negative number" });
      const targetEmail = body.email === undefined ? me.email : String(body.email).trim().toLowerCase();
      if (targetEmail !== me.email) return denyUser(res);
      const u = getOrCreatePuckUser(state, { email: me.email });
      u.free_packs = Math.max(0, (u.free_packs || 1) - count);
      saveState();
      return json(res, 200, { success: true, remainingPacks: u.free_packs });
    }
    if (path.startsWith("/api/user/profile/") && req.method === "GET") {
      const me = requireUser(req, res);
      if (!me) return;
      const uid = decodeURIComponent(path.split("/").pop());
      if (uid !== me.uid) return denyUser(res);
      const u = getOrCreatePuckUser(state, { uid: me.uid, email: me.email });
      return json(res, 200, { success: true, profile: u, ...u });
    }
    if (path === "/api/user/saveInventory" || path === "/api/user/pucks/update" || path === "/api/user/resetInventory") {
      const me = requireUser(req, res);
      if (!me) return;
      const body = await readBody(req).catch(() => ({}));
      const targetUid = body.uid === undefined ? "" : String(body.uid);
      const targetEmail = body.email === undefined ? "" : String(body.email).trim().toLowerCase();
      if ((targetUid && targetUid !== me.uid) || (targetEmail && targetEmail !== me.email)) return denyUser(res);
      const u = getOrCreatePuckUser(state, { uid: me.uid, email: me.email });
      if (path.endsWith("resetInventory")) {
        u.zoins = 0; u.xp = 0; u.icons = [];
      } else if (body.updates && typeof body.updates === "object") {
        Object.assign(u, sanitizeUserUpdates(body.updates));
      } else {
        Object.assign(u, sanitizeUserUpdates(body));
      }
      saveState();
      return json(res, 200, { ok: true, success: true, user: u });
    }
    if (path === "/api/user/friends" && req.method === "POST") {
      const users = Object.values(state.puckoffUsers || {}).slice(0, 10).map((u) => ({ uid: u.uid, username: u.username, onlineStatus: u.online_status || "online" }));
      return json(res, 200, { success: true, friends: users });
    }
    if (path === "/api/user/search" && req.method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
      const results = Object.values(state.puckoffUsers || {}).filter((u) => !q || (u.username || "").toLowerCase().includes(q) || (u.email || "").toLowerCase().includes(q)).slice(0, 8).map((u) => ({ uid: u.uid, username: u.username }));
      return json(res, 200, { success: true, results });
    }
    if (path.startsWith("/api/user/notifications/")) {
      return json(res, 200, { ok: true, success: true, notifications: [] });
    }
    if (path.startsWith("/api/user/")) return json(res, 200, { ok: true, success: true, users: [], notifications: [] });

    // --- AllInOne Nutrition (/apps/allinone) ---
    if ((path === "/api/nutrition/parse" || path === "/api/nutrition/estimate") && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const query = String(body.query || body.text || body.food || "banana").trim();
      const llm = await callLiteLLM({
        taskType: "fast",
        messages: [
          { role: "system", content: "Estimate nutrition for the meal as ONLY valid JSON: {\"name\":\"...\",\"calories\":250,\"protein\":12,\"carbs\":30,\"fat\":8,\"sugar\":6}" },
          { role: "user", content: query },
        ],
        max_tokens: 180,
      }).catch(() => ({ content: "" }));
      let nutrition = { name: query, calories: 220, protein: 10, carbs: 26, fat: 7, sugar: 5 };
      try {
        const m = llm.content.match(/\{[\s\S]*\}/);
        nutrition = { ...nutrition, ...JSON.parse(m ? m[0] : llm.content) };
      } catch {}
      return json(res, 200, { ok: true, items: [nutrition], ...nutrition });
    }
    if (path.startsWith("/api/nutrition/")) return json(res, 200, { items: [], results: [] });

    // --- Guinea Pig Cam & Soundboard (/apps/guinea) ---
    if (path === "/api/light/state" && req.method === "GET") return json(res, 200, state.guineaLight || { on: true, color: "#ffd166", brightness: 80 });
    if (path === "/api/light" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      state.guineaLight = { ...(state.guineaLight || {}), ...body };
      saveState();
      return json(res, 200, { ok: true, state: state.guineaLight });
    }
    if (path === "/api/stream/status" || path === "/api/stream/health") {
      return json(res, 200, { ok: true, status: "online", activity: "Bits & Bytes resting calmly", motion: "STATIONARY", light: state.guineaLight });
    }
    if (path === "/api/stream/feed" && req.method === "GET") {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#09111f"/><circle cx="320" cy="180" r="90" fill="none" stroke="#22d3ee" stroke-width="2" stroke-opacity="0.4"/><text x="320" y="175" text-anchor="middle" fill="#67e8f9" font-family="monospace" font-size="18">ORACLE VPS STREAM READY</text><text x="320" y="205" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="12">Live Hardware Camera Offline · Telemetry Active</text></svg>`;
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
      return res.end(svg);
    }

    // --- Missing App Route Bridges (AdaptiveLearn, Director, Aria, Loop, OurAI, WhatIsBest, SwarmAgents) ---
    if (path.startsWith("/api/i18n/")) {
      if (path === "/api/i18n/locales") return json(res, 200, { locales: ["en", "es", "fr"] });
      return json(res, 200, {});
    }
    if (path === "/api/telemetry/comparison") {
      return json(res, 200, { runs: [], models: [...TIERS], updatedAt: new Date().toISOString() });
    }
    if (path === "/api/me") {
      const auth = String(req.headers.authorization || "");
      const entries = state.sugarEntries || [];
      const sum = (k) => entries.reduce((a, e) => a + (Number(e[k]) || 0), 0);
      const sugarFields = {
        today_added_total: sum("sugar_grams"),
        today_total: sum("sugar_grams"),
        today_carbs: sum("carbs_grams"),
        today_protein: sum("protein_grams"),
        today_caffeine: sum("caffeine_mg"),
        today_ounces: sum("ounces"),
        today_calories: sum("calories"),
        targets: { added: 36, carbs: 250, protein: 140, caffeine: 300, ounces: 64, calories: 2200 },
      };
      if (auth.includes("sugar-vps-")) {
        const uname = auth.split("sugar-vps-")[1] || "alex";
        return json(res, 200, { user: uname, ...sugarFields });
      }
      return json(res, 200, { user: { id: "u-yaeger", email: "yaeger@local", name: "Yaeger", role: "admin" }, ...sugarFields });
    }
    if (path === "/api/providers") {
      const pool = buildKeyPoolInventory();
      const counts = { groq: 0, mistral: 0, nvidia: 0 };
      for (const p of pool) counts[p.provider] = (counts[p.provider] || 0) + 1;
      return json(res, 200, {
        providers: [
          { id: "groq", name: "Groq LPU Pool", keys: counts.groq, status: "healthy" },
          { id: "mistral", name: "Mistral Pool", keys: counts.mistral, status: "healthy" },
          { id: "nvidia", name: "NVIDIA NIM Pool", keys: counts.nvidia, status: "healthy" },
        ],
        totalKeys: pool.length,
        pool,
      });
    }
    if (path.startsWith("/api/runtime/") || path === "/api/mcp/swarm-board" || path === "/api/vm/status") {
      if (path === "/api/runtime/compute") return json(res, 200, { active: 1, capacity: 4, host: "147-224-158-118.sslip.io" });
      if (path === "/api/runtime/runs") return json(res, 200, { runs: [] });
      if (path === "/api/runtime/threads") return json(res, 200, { threads: [] });
      if (path === "/api/mcp/swarm-board") return json(res, 200, { tasks: state.swarmTasks || [], messages: [] });
      if (path === "/api/vm/status") return json(res, 200, { ok: true, status: "ready", mode: "oracle-vps" });
      return json(res, 200, { ok: true });
    }
    if (path === "/api/auth/session") {
      return json(res, 200, { user: { name: "Yaeger", email: "yaeger@local" }, expires: "2099-01-01T00:00:00.000Z" });
    }
    if (path === "/api/auth/_log") {
      return json(res, 200, { ok: true });
    }
    if (path === "/api/objects") {
      if (!state.calObjects) state.calObjects = [];
      if (req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const item = { id: "obj-" + crypto.randomUUID().slice(0, 8), ...body, updatedAt: new Date().toISOString() };
        state.calObjects.unshift(item);
        saveState();
        return json(res, 201, { ok: true, object: item, objects: state.calObjects });
      }
      return json(res, 200, { objects: state.calObjects });
    }
    // --- OurAI 1000-Step Riddle Protocol + Live SSE (/apps/ourai) ---
    if (path === "/api/stream" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
      });
      const cur = state.ourai || { current_step: 1, ledger: [], step_attempts: 0, total_attempts: 0, active_users: 1, step_initialized_at: new Date().toISOString() };
      const initPayload = {
        type: "init",
        current_step: cur.current_step,
        step_initialized_at: cur.step_initialized_at,
        hint_level: 1,
        seconds_active: 12,
        time_to_next_hint: 48,
        ledger: cur.ledger || [],
        step_attempts: cur.step_attempts || 0,
        total_attempts: cur.total_attempts || 0,
        active_users: ouraiClients.size + 1,
      };
      res.write(`data: ${JSON.stringify(initPayload)}\n\n`);
      ouraiClients.add(res);
      req.on("close", () => ouraiClients.delete(res));
      return;
    }
    if (path === "/api/debug/accelerate" && req.method === "POST") {
      return json(res, 200, { ok: true, accelerated: true, hint_level: 2 });
    }
    if (path === "/api/state") {
      if (!state.ourai) {
        state.ourai = {
          current_step: 1,
          riddle: "I speak without a mouth and hear without ears. I have no body, but I come alive with wind. What am I?",
          answer: "echo",
          lore: "ACT I // THE SIGNAL IN THE SAND — Solve the collective riddle to advance the Ledger.",
          ledger: [],
          step_initialized_at: new Date().toISOString(),
          step_attempts: 0,
          total_attempts: 0,
          active_users: 1,
        };
      }
      if (req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        state.ourai = { ...state.ourai, ...body };
        saveState();
      }
      return json(res, 200, state.ourai);
    }
    if (path === "/api/probe" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const guess = String(body.prompt || "").trim().toLowerCase();
      if (!state.ourai) state.ourai = { current_step: 1, riddle: "I speak without a mouth and hear without ears. What am I?", answer: "echo", lore: "ACT I", ledger: [], step_initialized_at: new Date().toISOString(), step_attempts: 0, total_attempts: 0, active_users: 1 };
      state.ourai.step_attempts = (state.ourai.step_attempts || 0) + 1;
      state.ourai.total_attempts = (state.ourai.total_attempts || 0) + 1;
      const solved = guess.includes(String(state.ourai.answer || "echo").toLowerCase());
      let feedback = "Keep listening to the acoustics of the canyon...";
      let proximity = solved ? 100 : Math.min(85, Math.max(12, guess.length * 4));
      let nextStep = state.ourai.current_step;
      let nextRiddle = state.ourai.riddle;
      if (solved) {
        state.ourai.ledger.unshift({
          step_id: state.ourai.current_step,
          user_identifier: String(body.customUserId || "traveler").slice(0, 30),
          prompt_submitted: body.prompt,
          output_received: "Solved!",
          timestamp: new Date().toISOString(),
        });
        state.ourai.current_step += 1;
        state.ourai.riddle = "The more of me you take, the more you leave behind. What am I?";
        state.ourai.answer = "footsteps";
        state.ourai.step_attempts = 0;
        state.ourai.step_initialized_at = new Date().toISOString();
        nextStep = state.ourai.current_step;
        nextRiddle = state.ourai.riddle;
        feedback = "STEP UNLOCKED! Moving to the next riddle.";
      } else {
        try {
          const llm = await callLiteLLM({
            taskType: "fast",
            messages: [
              { role: "system", content: `You judge a riddle guess. Secret answer is "${state.ourai.answer}". Reply with ONLY JSON: {"proximity": 0-95, "hint": "short 1-sentence poetic clue"}` },
              { role: "user", content: `Riddle: ${state.ourai.riddle}\nGuess: ${guess}` },
            ],
            max_tokens: 120,
          });
          const m = llm.content.match(/\{[\s\S]*\}/);
          if (m) {
            const parsed = JSON.parse(m[0]);
            if (typeof parsed.proximity === "number") proximity = parsed.proximity;
            if (parsed.hint) feedback = parsed.hint;
          }
        } catch {}
      }
      saveState();
      return json(res, 200, {
        proximity,
        hint_level: proximity > 70 ? 2 : 1,
        step_attempts: state.ourai.step_attempts,
        total_attempts: state.ourai.total_attempts,
        stepAdvanced: solved,
        nextStep,
        nextRiddle,
        response: feedback,
      });
    }
    // --- Aria Flow OS RPC (/apps/aria) ---
    if (path === "/api/rpc" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const fn = String(body.fn || "");
      const args = Array.isArray(body.args) ? body.args : [];
      if (!state.ariaTasks) state.ariaTasks = [
        { id: "aria-1", title: "Review SwarmConnect 37-key router", completed: false, priority: "high", durationMin: 15, difficulty: 2, order: 0 },
        { id: "aria-2", title: "Explore Aria Flow OS task curation", completed: false, priority: "medium", durationMin: 10, difficulty: 1, order: 1 },
      ];
      if (!state.ariaUser) state.ariaUser = { id: "u-aria", passphrase: "demo", handle: "yaeger", multiplier: 1.5, settings: { theme: "obsidian" } };

      if (fn === "getCurrentUser") return json(res, 200, { result: state.ariaUser });
      if (fn === "loginUser" || fn === "signupUser") {
        const name = String(args[0]?.passphrase || args[0] || "yaeger");
        state.ariaUser = { ...state.ariaUser, passphrase: name, handle: name };
        saveState();
        return json(res, 200, { result: state.ariaUser, token: "aria-" + crypto.randomUUID() });
      }
      if (fn === "logoutUser") return json(res, 200, { result: true, cleared: true });
      if (fn === "fetchUserTasks") return json(res, 200, { result: state.ariaTasks });
      if (fn === "fetchArchivedTasks") return json(res, 200, { result: state.ariaArchived || [] });
      if (fn === "createUserTasks") {
        const incoming = Array.isArray(args[0]) ? args[0] : [args[0] || {}];
        const created = incoming.map((t, i) => ({
          id: "aria-" + crypto.randomUUID().slice(0, 6),
          title: String(t.title || t || "Flow Task"),
          completed: false,
          priority: t.priority || "medium",
          durationMin: t.durationMin || 20,
          difficulty: t.difficulty || 2,
          order: state.ariaTasks.length + i,
        }));
        state.ariaTasks.push(...created);
        saveState();
        return json(res, 200, { result: created });
      }
      if (fn === "toggleUserTask") {
        const tid = String(args[0] || "");
        state.ariaTasks = state.ariaTasks.map((t) => (t.id === tid ? { ...t, completed: !t.completed } : t));
        saveState();
        return json(res, 200, { result: state.ariaTasks });
      }
      if (fn === "decreaseMultiplier") {
        state.ariaUser.multiplier = Math.max(1, Number(((state.ariaUser.multiplier || 1) - 0.1).toFixed(2)));
        saveState();
        return json(res, 200, { result: state.ariaUser });
      }
      if (fn === "clearAllUserTasks") {
        state.ariaArchived = [...(state.ariaArchived || []), ...state.ariaTasks];
        state.ariaTasks = [];
        saveState();
        return json(res, 200, { result: [] });
      }
      if (fn === "updateTaskOrder" || fn === "updateUserSettings") {
        return json(res, 200, { result: true });
      }
      if (fn.startsWith("curateTasksWith")) {
        const input = String(args[0] || body.prompt || "Plan a productive hour");
        let curated = [{ title: "Break down core goal into 15-min sprint", priority: "high", durationMin: 15, difficulty: 2 }];
        try {
          const llm = await callLiteLLM({
            taskType: "fast",
            messages: [
              { role: "system", content: "Return ONLY a valid JSON array of 3 concise tasks: [{\"title\":\"...\",\"priority\":\"high|medium|low\",\"durationMin\":15,\"difficulty\":1}]" },
              { role: "user", content: input },
            ],
            max_tokens: 350,
          });
          const m = llm.content.match(/\[[\s\S]*\]/);
          if (m) {
            const arr = JSON.parse(m[0]);
            if (Array.isArray(arr) && arr.length) curated = arr;
          }
        } catch {}
        return json(res, 200, { result: curated });
      }
      return json(res, 200, { result: [] });
    }
    // --- Sugar Tracker (/apps/sugar) ---
    if (path === "/api/login" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const name = String(body.name || "Alex").trim().toLowerCase();
      return json(res, 200, { user: name, token: "sugar-vps-" + name });
    }
    if (path === "/api/logout" && req.method === "POST") return json(res, 200, { ok: true });
    if (path === "/api/presence/heartbeat") return json(res, 200, { ok: true, user: "alex", online_users: ["alex"] });
    if (path === "/api/entries" || path.startsWith("/api/entries/")) {
      if (!state.sugarEntries) state.sugarEntries = [];
      if (req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const item = { id: Date.now(), food_item: body.food_item || "Snack", sugar_grams: Number(body.sugar_grams ?? 6), carbs_grams: Number(body.carbs_grams ?? 18), protein_grams: Number(body.protein_grams ?? 4), calories: Number(body.calories ?? 140), created_at: new Date().toISOString() };
        state.sugarEntries.unshift(item);
        saveState();
        return json(res, 201, { entry: item });
      }
      if (req.method === "DELETE") {
        const id = Number(path.split("/").pop());
        state.sugarEntries = state.sugarEntries.filter((e) => e.id !== id);
        saveState();
        return json(res, 200, { deleted: id });
      }
      return json(res, 200, { entries: state.sugarEntries });
    }
    if (path === "/api/estimate" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const q = String(body.query || "apple").trim();
      let est = { food_item: q, sugar_grams: 12, carbs_grams: 22, protein_grams: 2, caffeine_mg: 0, calories: 95 };
      try {
        const llm = await callLiteLLM({
          taskType: "fast",
          messages: [
            { role: "system", content: "Return ONLY JSON: {\"food_item\":\"...\",\"sugar_grams\":10,\"carbs_grams\":20,\"protein_grams\":5,\"caffeine_mg\":0,\"calories\":140}" },
            { role: "user", content: q },
          ],
          max_tokens: 150,
        });
        const m = llm.content.match(/\{[\s\S]*\}/);
        if (m) est = { ...est, ...JSON.parse(m[0]) };
      } catch {}
      return json(res, 200, est);
    }
    if (path === "/api/leaderboard") {
      return json(res, 200, {
        active: [{ user: "alex", total: (state.sugarEntries || []).reduce((a, e) => a + (Number(e.sugar_grams) || 0), 0), streak: 3 }],
        inactive: [],
        me: "alex",
        online_users: ["alex"],
      });
    }
    if (path === "/api/leaderboard/chart") return json(res, 200, { series: [], users: ["alex"] });
    if (path === "/api/weeks/list") return json(res, 200, { weeks: [new Date().toISOString().slice(0, 10)] });
    if (path.startsWith("/api/weeks/")) return json(res, 200, { entries: state.sugarEntries || [], days: [] });
    if (path === "/api/feedback") {
      if (!state.sugarFeedback) state.sugarFeedback = [];
      if (req.method === "POST") {
        const b = await readBody(req).catch(() => ({}));
        state.sugarFeedback.unshift({ id: Date.now(), user: "alex", kind: b.kind || "note", body: b.body || "", created_at: new Date().toISOString() });
        saveState();
      }
      return json(res, 200, { items: state.sugarFeedback });
    }
    if (path === "/api/metrics/adjust" && req.method === "POST") return json(res, 200, { ok: true });
    if (path.startsWith("/api/player/")) {
      return json(res, 200, { id: path.split("/").pop(), name: "Challenger", elo: 1200, wins: 3, votes: 14 });
    }
    // --- WhatIsBest Comparisons & Voting ---
    if (path === "/api/comparison/random" || path === "/comparison/random") {
      const list = state.whatisbestComparisons || [];
      const row = list[Math.floor(Math.random() * Math.max(1, list.length))] || { id: "wib-1", left_text: "Groq LPU", right_text: "Mistral Large", left_votes: 10, right_votes: 8, total_votes: 18, category: "AI" };
      const tot = Math.max(1, row.total_votes || 1);
      return json(res, 200, { ...row, left_pct: Math.round((row.left_votes / tot) * 100), right_pct: Math.round((row.right_votes / tot) * 100) });
    }
    if (path.startsWith("/api/comparison/") || path.startsWith("/comparison/")) {
      const id = decodeURIComponent(path.split("/").pop());
      const row = (state.whatisbestComparisons || []).find((c) => c.id === id) || state.whatisbestComparisons?.[0] || { id, left_text: "Groq LPU Inference", right_text: "Mistral Large Reasoning", left_votes: 18, right_votes: 15, total_votes: 33, category: "AI" };
      const tot = Math.max(1, row.total_votes || 1);
      return json(res, 200, { ...row, pair: [{ id: "c1", name: row.left_text }, { id: "c2", name: row.right_text }], left_pct: Math.round((row.left_votes / tot) * 100), right_pct: Math.round((row.right_votes / tot) * 100) });
    }
    if ((path === "/api/vote" || path === "/vote") && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const side = body.side === "right" ? "right" : "left";
      const list = state.whatisbestComparisons || [];
      const row = list.find((c) => c.id === body.comparison_id) || list[0];
      if (row) {
        if (side === "left") row.left_votes += 1;
        else row.right_votes += 1;
        row.total_votes = row.left_votes + row.right_votes;
        saveState();
      }
      const tot = Math.max(1, row?.total_votes || 1);
      return json(res, 200, { success: true, comparison: row ? { ...row, left_pct: Math.round((row.left_votes / tot) * 100), right_pct: Math.round((row.right_votes / tot) * 100) } : null, player: { xp: 40, level: 2, streak: 2 } });
    }
    if (path === "/api/leaderboard" || path === "/leaderboard") {
      if (url.searchParams.has("category") || url.searchParams.has("limit")) {
        const list = (state.whatisbestComparisons || []).map((r) => {
          const tot = Math.max(1, r.total_votes || 1);
          return { ...r, left_pct: Math.round((r.left_votes / tot) * 100), right_pct: Math.round((r.right_votes / tot) * 100), winner: r.left_votes >= r.right_votes ? "left" : "right" };
        });
        return json(res, 200, { leaderboard: list, pagination: { total: list.length, limit: 100, offset: 0, hasMore: false } });
      }
    }
    if (path === "/api/categories" || path === "/categories") {
      const byCat = {};
      for (const c of state.whatisbestComparisons || []) {
        const cat = c.category || "General";
        if (!byCat[cat]) byCat[cat] = { category: cat, count: 0, total_votes: 0 };
        byCat[cat].count += 1;
        byCat[cat].total_votes += c.total_votes || 0;
      }
      return json(res, 200, Object.values(byCat));
    }
    if ((path === "/api/request" || path === "/request") && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const cls = String(body.classification || "Tech").slice(0, 80);
      const item = { id: "wib-" + crypto.randomUUID().slice(0, 8), left_text: `${cls} Champion`, right_text: `${cls} Challenger`, left_image: "", right_image: "", left_votes: 1, right_votes: 1, total_votes: 2, category: cls, is_active: 1 };
      state.whatisbestComparisons.unshift(item);
      if (!state.whatisbestRequests) state.whatisbestRequests = [];
      state.whatisbestRequests.unshift({ id: item.id, classification: cls, description: body.description || "", status: "completed", created_at: new Date().toISOString() });
      saveState();
      return json(res, 200, { success: true, comparisons: [item], category: cls });
    }
    if (path === "/api/requests" && req.method === "GET") {
      return json(res, 200, { requests: state.whatisbestRequests || [] });
    }
    if (path === "/api/seo-stats" && req.method === "GET") {
      return json(res, 200, { totalComparisons: (state.whatisbestComparisons || []).length, categories: 3, totalVotes: 117 });
    }
    if (path.startsWith("/api/round-robin/")) {
      return json(res, 200, { items: state.whatisbestComparisons || [] });
    }
    if (path === "/api/stream/list-clips") return json(res, 200, { clips: state.guineaClips || [] });
    if (path === "/api/stream/clip-it" && req.method === "POST") {
      const clip = { id: "clip-" + Date.now(), name: "Piggy Highlight", createdAt: new Date().toISOString() };
      state.guineaClips.unshift(clip);
      saveState();
      return json(res, 201, { ok: true, clip });
    }
    if ((path === "/api/stream/save-photo" || path === "/api/stream/save-clip" || path === "/api/stream/upload" || path === "/api/stream/upload-audio") && req.method === "POST") {
      return json(res, 200, { ok: true, saved: true, ts: new Date().toISOString() });
    }
    if (path === "/api/stream/audio-command" || path === "/api/stream/latest-audio") {
      const latest = state.guineaAudioQueue?.[0] || null;
      return json(res, 200, { ok: true, command: latest, queue: state.guineaAudioQueue || [] });
    }
    if (path === "/api/stream/send-audio" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      state.guineaAudioQueue.unshift({ ...body, ts: new Date().toISOString() });
      state.guineaAudioQueue = state.guineaAudioQueue.slice(0, 20);
      saveState();
      return json(res, 200, { ok: true, queued: body });
    }

    // --- Marketing Funnel & Attribution (/api/track-visit, /api/funnel, /api/subscribe) ---
    if (path === "/api/track-visit" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const source = String(body.utm_source || body.source || "direct").slice(0, 60);
      const appSlug = String(body.app || "arena").slice(0, 60);
      if (!state.funnel) state.funnel = { totalVisits: 0, bySource: {}, byApp: {}, recent: [] };
      state.funnel.totalVisits += 1;
      state.funnel.bySource[source] = (state.funnel.bySource[source] || 0) + 1;
      state.funnel.byApp[appSlug] = (state.funnel.byApp[appSlug] || 0) + 1;
      state.funnel.recent.unshift({ source, app: appSlug, campaign: body.utm_campaign || "", ts: new Date().toISOString() });
      state.funnel.recent = state.funnel.recent.slice(0, 50);
      saveState();
      return json(res, 200, { ok: true, totalVisits: state.funnel.totalVisits });
    }
    if (path === "/api/funnel" && req.method === "GET") {
      return json(res, 200, { ...(state.funnel || {}), subscribersCount: (state.subscribers || []).length });
    }
    if (path === "/api/subscribe" && req.method === "POST") {
      const body = await readBody(req).catch(() => ({}));
      const email = String(body.email || "").trim().slice(0, 120);
      if (!email || !email.includes("@")) return json(res, 400, { error: "Valid email required" });
      if (!state.subscribers) state.subscribers = [];
      if (!state.subscribers.some((s) => s.email === email)) {
        state.subscribers.unshift({ email, source: body.source || "arena", ts: new Date().toISOString() });
        saveState();
      }
      return json(res, 201, { ok: true, count: state.subscribers.length });
    }

    // --- Permanent Universal KV / Collection Store for Future Apps (/api/kv/:ns) ---
    if (path === "/api/apps" && req.method === "GET") {
      return json(res, 200, {
        ok: true,
        host: "https://147-224-158-118.sslip.io/api",
        origin: "https://yaegerbomb42.github.io",
        namespaces: Object.keys(state.kv || {}),
        tiers: [...TIERS],
      });
    }
    if (path.startsWith("/api/kv/")) {
      const parts = path.slice("/api/kv/".length).split("/").filter(Boolean).map(decodeURIComponent);
      const ns = parts[0];
      const key = parts[1];
      if (!ns || !isSlug(ns, 32)) {
        metrics.note("rest_rejected_total", { route: "kv", reason: "invalid_namespace" });
        return json(res, 400, { error: "Namespace must be 1-32 lowercase letters, digits, _ or -" });
      }
      if (isReservedObjectKey(ns)) {
        metrics.note("rest_rejected_total", { route: "kv", reason: "reserved_namespace" });
        return json(res, 400, { error: "Reserved namespace" });
      }
      if (key && !isKvKey(key)) {
        metrics.note("rest_rejected_total", { route: "kv", reason: "invalid_key" });
        return json(res, 400, { error: "Key must be 1-64 letters, digits, . _ : -" });
      }
      if (key && isReservedObjectKey(key)) {
        metrics.note("rest_rejected_total", { route: "kv", reason: "reserved_key" });
        return json(res, 400, { error: "Reserved key" });
      }
      // Null-prototype bags so no key can ever resolve to Object.prototype.
      if (!state.kv || typeof state.kv !== "object") state.kv = Object.create(null);
      else if (Object.getPrototypeOf(state.kv) !== null) state.kv = Object.assign(Object.create(null), state.kv);
      if (!Object.hasOwn(state.kv, ns) || !state.kv[ns] || typeof state.kv[ns] !== "object") state.kv[ns] = Object.create(null);
      else if (Object.getPrototypeOf(state.kv[ns]) !== null) state.kv[ns] = Object.assign(Object.create(null), state.kv[ns]);
      if (req.method === "GET") {
        return json(res, 200, key ? { key, value: state.kv[ns][key] ?? null } : { namespace: ns, items: state.kv[ns] });
      }
      if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
        const gate = writeAuth(req, res, "kv");
        if (!gate) return;
        if (!await limitRest(`kv:${gate.sub || clientIp(req)}`, restGuard.limits.kvBucket)) {
          metrics.note("rest_rejected_total", { route: "kv", reason: "rate_limited" });
          return json(res, 429, { error: "Too many writes. Slow down." });
        }
        const body = await readBody(req);
        const parsed = restGuard.kv(body);
        if (!parsed.ok) {
          metrics.note("rest_rejected_total", { route: "kv", reason: "invalid" });
          return json(res, 413, { error: parsed.error });
        }
        const k = key || String(body.key || body.id || crypto.randomUUID().slice(0, 8));
        if (!isKvKey(k)) {
          metrics.note("rest_rejected_total", { route: "kv", reason: "invalid_key" });
          return json(res, 400, { error: "Key must be 1-64 letters, digits, . _ : -" });
        }
        if (isReservedObjectKey(k)) {
          metrics.note("rest_rejected_total", { route: "kv", reason: "reserved_key" });
          return json(res, 400, { error: "Reserved key" });
        }
        if (!state.kv[ns][k] && Object.keys(state.kv[ns]).length >= restGuard.limits.maxKvKeysPerNamespace) {
          metrics.note("rest_rejected_total", { route: "kv", reason: "capacity" });
          return json(res, 409, { error: "Namespace is full" });
        }
        if (Object.keys(state.kv).length >= restGuard.limits.maxKvNamespaces && !state.kv[ns]) {
          metrics.note("rest_rejected_total", { route: "kv", reason: "capacity" });
          return json(res, 409, { error: "KV store is full" });
        }
        state.kv[ns][k] = key ? parsed.value : (body.value !== undefined ? body.value : body);
        saveState();
        return json(res, 200, { ok: true, namespace: ns, key: k, value: state.kv[ns][k] });
      }
      if (req.method === "DELETE") {
        if (key) delete state.kv[ns][key];
        else delete state.kv[ns];
        saveState();
        return json(res, 200, { ok: true });
      }
    }

    return json(res, 404, { error: "Not found" });
  } catch (err) {
    logEvent("error", "http.unhandled", {
      requestId,
      method: req.method,
      path: String(req.url || "").split("?")[0].slice(0, 120),
      message: String(err?.message || err).slice(0, 200),
    });
    const status = err.status || 500;
    return json(res, status, { error: err.message || "Internal server error" });
  }
});

const rt = setupRealtime(server, { state, saveState, callLiteLLM, ALLOWED_ORIGINS });

server.listen(PORT, "0.0.0.0", () => {
  console.log(`yaeger-api (HTTP + SSE + Socket.IO + WS) listening on :${PORT}`);
  logEvent("info", "server.started", { port: PORT, authMode: sessionAuth.mode, redis: Boolean(process.env.REDIS_URL) });
});

process.on("unhandledRejection", (err) => {
  metrics.note("process_unhandled_rejections_total");
  logEvent("error", "process.unhandled_rejection", { message: String(err?.message || err).slice(0, 200) });
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent("info", "server.shutdown", { signal });
  try { rt.io.close(); } catch {}
  try { rt.mp.close(); } catch {}
  try { sharedLimiter?.close?.(); } catch {}
  try { saveState(); } catch {}
  try { server.close(); } catch {}
  // Deliberately referenced: a graceful stop must terminate even if a socket
  // library leaves a handle open.
  setTimeout(() => process.exit(0), 50);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
