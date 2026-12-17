import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { setupRealtime, getOrCreatePuckUser } from "./realtime.mjs";
import { handleWonderId } from "./wonderid.mjs";

const PORT = Number(process.env.PORT || 3099);
const LITELLM_URL = process.env.LITELLM_URL || "http://litellm:4000";
const LITELLM_KEY = process.env.LITELLM_MASTER_KEY || "";
const DATA_FILE = "/data/state.json";
const MAX_BODY = 2e6;
const MAX_TOKENS_CAP = 4096;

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
    fs.mkdirSync("/data", { recursive: true });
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
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Requested-With,x-roadmap-ai-key,x-user-email,x-is-admin,api-key,x-api-key,x-goog-api-key,anthropic-version,openai-beta");
  res.setHeader("Access-Control-Max-Age", "86400");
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
    if (path === "/api/mp/rooms" && req.method === "GET") {
      const game = (url.searchParams.get("game") || "").toLowerCase();
      const rooms = [...(globalThis.__wonderMpRooms?.values() || [])]
        .filter((r) => !game || r.game === game)
        .map((r) => ({
          code: r.code, game: r.game, status: r.status, maxPlayers: r.maxPlayers,
          players: r.players.filter((p) => p.connected).map((p) => ({ name: p.name, host: p.id === r.hostId, ready: Boolean(p.ready) })),
          createdAt: r.createdAt,
        }));
      return json(res, 200, { rooms, count: rooms.length });
    }

    // Games: Scores & AI Mission Director
    if (path === "/api/games/scores" && req.method === "GET") {
      const game = url.searchParams.get("game");
      const list = game ? state.scores.filter((s) => s.game === game) : state.scores;
      return json(res, 200, { scores: list.slice(0, 30) });
    }
    if (path === "/api/games/scores" && req.method === "POST") {
      const body = await readBody(req);
      const entry = {
        id: crypto.randomUUID().slice(0, 8),
        game: String(body.game || "stickshot"),
        player: String(body.player || "anonymous").slice(0, 24),
        score: Number(body.score || 0),
        meta: String(body.meta || "").slice(0, 40),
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
      const nodeId = decodeURIComponent(path.split("/").pop());
      const body = await readBody(req);
      state.adaptiveProgress[nodeId] = { ...(state.adaptiveProgress[nodeId] || {}), ...body, nodeId, updatedAt: new Date().toISOString() };
      saveState();
      return json(res, 200, state.adaptiveProgress[nodeId]);
    }
    if (path === "/api/progress/nodes/has-catalog") return json(res, 200, { hasCatalog: Object.keys(state.adaptiveProgress).length > 0 });
    if (path === "/api/progress/nodes/seed-catalog" && req.method === "POST") return json(res, 200, { ok: true, seeded: true });
    if (path === "/api/progress/nodes/reset" && req.method === "POST") { state.adaptiveProgress = {}; saveState(); return json(res, 200, { ok: true }); }
    if (path === "/api/progress/sessions" && req.method === "GET") return json(res, 200, state.adaptiveSessions);
    if (path === "/api/progress/sessions" && req.method === "POST") {
      const body = await readBody(req);
      const s = { id: "sess-" + Date.now(), ...body, createdAt: new Date().toISOString() };
      state.adaptiveSessions.unshift(s);
      saveState();
      return json(res, 201, s);
    }
    if (path === "/api/dashboard/stats") {
      if (req.method === "PUT") { state.adaptiveStats = { ...state.adaptiveStats, ...(await readBody(req)) }; saveState(); }
      return json(res, 200, state.adaptiveStats);
    }
    if (path === "/api/dashboard/achievements") {
      if (req.method === "POST") { state.adaptiveAchievements.unshift(await readBody(req)); saveState(); }
      return json(res, 200, state.adaptiveAchievements);
    }
    if (path === "/api/dashboard/analytics") {
      if (req.method === "PUT") { state.adaptiveAnalytics = { ...state.adaptiveAnalytics, ...(await readBody(req)) }; saveState(); }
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
