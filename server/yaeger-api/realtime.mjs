import crypto from "node:crypto";
import { Server as SocketIOServer } from "socket.io";
import { WebSocketServer } from "ws";

const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const SLOT_COLORS = ["#f3f0e8", "#80ceff", "#ffb347", "#b48cff"];
const PUCK_COLORS = ["#00d4ff", "#ff4757", "#2ed573", "#ffa502"];
const DEFAULT_QUESTS = [
  { id: "dash_20", title: "Dash 20 times in combat", goal: 20, progress: 0, reward: 150, completed: false },
  { id: "power_10", title: "Collect 10 arena powerups", goal: 10, progress: 0, reward: 200, completed: false },
  { id: "ko_5", title: "Score 5 arena knockouts", goal: 5, progress: 0, reward: 300, completed: false },
];
const DEFAULT_SHOP = [
  { id: 1002, name: "Neon Ion Core", tier: 1, cost: 250 },
  { id: 1003, name: "Glacier Prism", tier: 2, cost: 600 },
  { id: 1004, name: "Solar Flare", tier: 3, cost: 1200 },
  { id: 1005, name: "Void Singularity", tier: 4, cost: 2500 },
];
const CRAFT_RECIPES = {
  forge_rare: { count: 5, cost: 100, tierOut: 2, name: "Rare Forge" },
  forge_epic: { count: 3, cost: 250, tierOut: 3, name: "Epic Forge" },
  forge_legendary: { count: 2, cost: 500, tierOut: 4, name: "Legendary Forge" },
  disenchant: { count: 1, cost: 0, zoinsOut: 50, name: "Recycle" },
};

function genCode(len = 4) {
  let out = "";
  for (let i = 0; i < len; i++) out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  return out;
}

// ── Shared MP hardening helpers (Arena 2026-12-17) ──────────────────────────
// Assume the client is hostile: every name/code/payload from the wire is
// sanitized, size-capped, and rate-limited. Mirrors dweebs Balance.js NET
// (reconnectHoldMs 20s, rateInput 90/s, rateOther 40/s) for /mp.
const MP_MAX_ROOMS = 500;
// Reconnect hold: how long a dropped player's slot is kept for token rejoin.
// Defaults to 20s (mirrors dweebs reconnectHoldMs). Tunable via env so tests
// can exercise expiry in seconds instead of waiting 20+; clamped to [100ms, 10min].
const MP_RECONNECT_HOLD_MS = (() => {
  const v = Number(process.env.MP_RECONNECT_HOLD_MS);
  return Number.isFinite(v) && v > 0 ? Math.min(v, 600000) : 20000;
})();
const MP_STATE_MAX_BYTES = 32768;
const MP_MSG_MAX_BYTES = 16384;
const MP_META_MAX_BYTES = 4096;
const MP_SNAP_MAX_BYTES = 16384;
const MP_INPUT_MAX_BYTES = 2048;
const MP_STATUS_ALLOW = new Set(["open", "playing", "closed", "lobby", "waiting", "in-game"]);

function mpJsonBytes(v) {
  try {
    const s = JSON.stringify(v);
    return s == null ? 0 : Buffer.byteLength(s, "utf8");
  } catch {
    return Infinity;
  }
}

// Strip control chars + HTML metachars so a name can never break out of a
// client's textContent/innerHTML render or inject a fake system message.
function cleanPlayerName(v, fallback, max = 20) {
  let s = String(v ?? fallback ?? "Player");
  s = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[<>&"'`]/g, "").trim().replace(/\s+/g, " ").slice(0, max);
  return s || "Player";
}

function cleanGameKey(v) {
  return String(v || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
}

function isValidRoomCode(v) {
  return typeof v === "string" && /^[A-Z0-9]{4}$/.test(v) && [...v].every((c) => ROOM_ALPHABET.includes(c));
}

function cleanMpStatus(v) {
  const s = String(v || "open").toLowerCase().slice(0, 16);
  return MP_STATUS_ALLOW.has(s) ? s : "open";
}

function cleanMpMeta(v) {
  if (v == null) return null;
  if (mpJsonBytes(v) > MP_META_MAX_BYTES) return null;
  return v;
}

// Per-socket sliding-window rate limiter. Returns true if allowed.
// Windows are kept on socket.data so disconnect cleans them up with the socket.
function mpRateOk(socket, bucket, limitPerSec) {
  const now = Date.now();
  const store = socket.data.mpRate || (socket.data.mpRate = {});
  const arr = store[bucket] || (store[bucket] = []);
  while (arr.length && now - arr[0] > 1000) arr.shift();
  if (arr.length >= limitPerSec) return false;
  arr.push(now);
  return true;
}

function defaultMyAIState() {
  return {
    model: {
      name: "MyAI Now",
      generation: 1,
      systemPrompt: "You are MyAI Now, a shared evolving collective intelligence hosted on Oracle VPS + SwarmConnect.",
      memories: [
        { id: "mem-1", text: "Powered by SwarmConnect's 37-key Groq+Mistral+NVIDIA LiteLLM pool.", at: Date.now(), by: "System" },
      ],
      personality: [
        { label: "Curious & Reductionist", strength: 0.85 },
        { label: "Sharp Engineering Wit", strength: 0.72 },
      ],
      layers: [
        { id: "l-core", name: "SwarmConnect Router L0", description: "Smart multi-provider inference", active: true },
        { id: "l-mem", name: "Collective Memory Bank", description: "Persistent VPS state", active: true },
      ],
      knowledge: [
        { id: "k-1", content: "Simple, less is more, reductionist — true novelty has no expectation.", source: "Mantra Core", at: Date.now(), by: "Yaeger" },
      ],
      creativity: 0.65,
      chaos: 0.15,
      corruption: 0,
      baseline: "smart-fast",
      loraCount: 1,
    },
    messages: [
      { id: "msg-boot", role: "ai", name: "MyAI Now", avatar: "🧠", color: "#22d3ee", text: "Collective mind online via SwarmConnect. Contribute a memory, trait, or ask a question.", at: Date.now() },
    ],
    checkpoints: [],
    editors: [{ name: "Yaeger", color: "#22d3ee", edits: 3, impact: 120 }],
    loras: [
      { id: "lora-1", kind: "personality", title: "Reductionist Clarity LoRA", payload: { trait: "Concise insight", strength: 0.85 }, status: "active", createdBy: "Yaeger", createdColor: "#22d3ee", createdAt: Date.now(), strength: 0.85 },
    ],
    knowledge: [
      { id: "k-1", content: "SwarmConnect routes 37 Groq, Mistral & NVIDIA keys behind a unified gateway.", source: "Oracle VPS", at: Date.now(), by: "Yaeger" },
    ],
  };
}

export function getOrCreatePuckUser(state, { email, username, uid } = {}) {
  if (!state.puckoffUsers) state.puckoffUsers = {};
  const cleanEmail = String(email || "").trim().toLowerCase();
  const byEmail = cleanEmail
    ? Object.values(state.puckoffUsers).find((u) => (u.email || "").toLowerCase() === cleanEmail)
    : null;
  if (uid && state.puckoffUsers[uid]) return state.puckoffUsers[uid];
  if (byEmail) return byEmail;

  const newUid = uid || `puck_${crypto.randomUUID().slice(0, 12)}`;
  const uname = String(username || (cleanEmail ? cleanEmail.split("@")[0] : `Puck_${newUid.slice(-4)}`));
  const user = {
    uid: newUid,
    email: cleanEmail || `${newUid}@yaeger.local`,
    username: uname,
    zoins: 1500,
    free_packs: 3,
    equipped_icon: 1001,
    equippedIcon: 1001,
    icons: [{ id: 1001, name: "Standard Striker", xp: 0, level: 1 }],
    skins: ["classic", "neon-cyan"],
    pucks: [{ id: "puck-1", iconId: 1001, tier: 0, xp: 0, stats: { speed: 5, weight: 5 } }],
    loadouts: [["speed_boost", "rocket", "shield"], ["teleport", "bomb_throw", "ghost"], ["giant", "freeze_ray", "grapple"]],
    active_loadout: 0,
    notifications: [],
    friends: [],
    daily_quests: DEFAULT_QUESTS.map((q) => ({ ...q })),
    last_quest_reset: new Date().toISOString().slice(0, 10),
    rank_points: 1000,
    xp: 250,
    wins: 0,
    is_pro: 1,
    last_pro_reward: 0,
    is_admin: 0,
    stats: { gamesPlayed: 0, wins: 0, knockouts: 0, damageDealt: 0, stomps: 0, highestCombo: 0 },
    online_status: "online",
    last_seen: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };
  state.puckoffUsers[newUid] = user;
  return user;
}

export function ensureMyAIState(state) {
  if (!state.myainow || !state.myainow.model) {
    state.myainow = defaultMyAIState();
  }
  return state.myainow;
}

export function setupRealtime(server, { state, saveState, callLiteLLM, ALLOWED_ORIGINS }) {
  const originOk = (origin, cb) => {
    if (!origin || ALLOWED_ORIGINS.has(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return cb(null, true);
    }
    return cb(null, true); // Public GitHub Pages & preview embeds allowed
  };

  const io = new SocketIOServer(server, {
    path: "/socket.io",
    cors: { origin: originOk, methods: ["GET", "POST"] },
    allowRequest: (req, cb) => cb(null, true),
    maxHttpBufferSize: 512 * 1024,
    pingInterval: 15000,
    pingTimeout: 10000,
  });

  // --- Shared runtime room maps ---
  const stickRooms = new Map();
  const stickByPid = new Map();
  const puckRooms = new Map();
  const puckQueue = new Map();
  const puckChat = [
    { id: "chat-boot", username: "ArenaBot", skinTier: 3, message: "PuckOff gateway synced to Oracle VPS.", timestamp: Date.now() },
  ];
  const raidRooms = new Map();
  const raidQueue = new Map();
  const famRooms = new Map();
  const gwfKeys = new Map();
  const gwfPublicRooms = new Map();
  const stickCoopWaiters = new Map();

  ensureMyAIState(state);

  function stickRoomState(room) {
    return {
      code: room.code,
      max: 4,
      players: room.players.map((p) => ({
        id: p.id,
        slot: p.slot,
        name: p.name,
        color: SLOT_COLORS[p.slot % SLOT_COLORS.length],
        connected: p.connected,
        host: p.id === room.hostId,
      })),
    };
  }

  function puckPlayersList(room) {
    return Array.from(room.players.values());
  }

  function emitMyAISnapshot(target) {
    const m = ensureMyAIState(state);
    target.emit("state:full", {
      model: { ...m.model, loraCount: (m.loras || []).length },
      messages: (m.messages || []).slice(-60),
      checkpoints: (m.checkpoints || []).slice(0, 20),
      editors: m.editors || [],
      loras: m.loras || [],
      knowledge: m.knowledge || [],
      loraStats: {
        queued: m.loras.filter((l) => l.status === "queued").length,
        training: m.loras.filter((l) => l.status === "training").length,
        active: m.loras.filter((l) => l.status === "active").length,
        failed: 0,
      },
      baseline: { ollamaBase: "swarmconnect://147-224-158-118.sslip.io", model: "smart-fast" },
      you: { lastContributeAt: null, cooldownMs: 0, cooldownRemainingMs: 0, canContribute: true },
    });
  }

  function wireSocketHandlers(nsp) {
    nsp.on("connection", (socket) => {
      const count = nsp.sockets instanceof Map ? nsp.sockets.size : (nsp.sockets?.sockets?.size ?? nsp.server?.engine?.clientsCount ?? 1);
      nsp.emit("presence", { onlineCount: count });
      nsp.emit("serverStats", { onlinePlayers: count, activeRooms: puckRooms.size + raidRooms.size });
      socket.emit("shop_update", { items: DEFAULT_SHOP, lastRotation: Date.now() });
      emitMyAISnapshot(socket);

      // ================= STICKSHOT MP RELAY =================
      const stickLeave = () => {
        const pid = socket.data.stickPid;
        if (!pid) return;
        const room = stickByPid.get(pid);
        stickByPid.delete(pid);
        socket.data.stickPid = null;
        if (!room) return;
        socket.leave(`ss:${room.code}`);
        const wasHost = room.hostId === pid;
        room.players = room.players.filter((p) => p.id !== pid);
        if (room.players.length === 0) {
          nsp.to(`ss:${room.code}`).emit("room:closed", { reason: "empty" });
          stickRooms.delete(room.code);
          return;
        }
        // Host migration (was: close the room on host leave, which killed
        // co-op for everyone else). Elect the lowest-slot survivor so the
        // session survives a host disconnect, matching /mp behaviour.
        if (wasHost) {
          room.hostId = [...room.players].sort((a, b) => a.slot - b.slot)[0].id;
          nsp.to(`ss:${room.code}`).emit("room:host-left", { code: room.code, newHostId: room.hostId });
        }
        nsp.to(`ss:${room.code}`).emit("room:state", stickRoomState(room));
      };

      socket.on("room:create", (req = {}, ack) => {
        if (!mpRateOk(socket, "stickCreate", 5)) return typeof ack === "function" && ack({ ok: false, error: "rate_limit", message: "Slow down." });
        stickLeave();
        const code = genCode(4);
        const pid = crypto.randomUUID().slice(0, 12);
        const token = crypto.randomBytes(12).toString("base64url");
        const name = cleanPlayerName(req.name, "Host", 16);
        const room = { code, hostId: pid, players: [{ id: pid, token, slot: 0, name, connected: true, socket }], createdAt: Date.now() };
        stickRooms.set(code, room);
        stickByPid.set(pid, room);
        socket.data.stickPid = pid;
        socket.join(`ss:${code}`);
        const st = stickRoomState(room);
        if (typeof ack === "function") ack({ ok: true, code, playerId: pid, token, slot: 0, rejoined: false, state: st });
        nsp.to(`ss:${code}`).emit("room:state", st);
      });

      socket.on("room:auto", (req = {}, ack) => {
        if (!mpRateOk(socket, "stickCreate", 5)) return typeof ack === "function" && ack({ ok: false, error: "rate_limit", message: "Slow down." });
        stickLeave();
        const prefRaw = String(req.code || "").toUpperCase();
        const pref = isValidRoomCode(prefRaw) ? prefRaw : "";
        let target = pref && stickRooms.get(pref);
        if (target && target.players.length >= 4) target = null;
        if (!target) {
          for (const r of stickRooms.values()) {
            if (r.players.length < 4) { target = r; break; }
          }
        }
        if (!target) {
          const code = genCode(4);
          const pid = crypto.randomUUID().slice(0, 12);
          const token = crypto.randomBytes(12).toString("base64url");
          target = { code, hostId: pid, players: [{ id: pid, token, slot: 0, name: cleanPlayerName(req.name, "Host", 16), connected: true, socket }], createdAt: Date.now() };
          stickRooms.set(code, target);
          stickByPid.set(pid, target);
          socket.data.stickPid = pid;
          socket.join(`ss:${code}`);
          const st = stickRoomState(target);
          if (typeof ack === "function") ack({ ok: true, code, playerId: pid, token, slot: 0, rejoined: false, state: st });
          return nsp.to(`ss:${code}`).emit("room:state", st);
        }
        const used = new Set(target.players.map((p) => p.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        const pid = crypto.randomUUID().slice(0, 12);
        const token = crypto.randomBytes(12).toString("base64url");
        target.players.push({ id: pid, token, slot, name: cleanPlayerName(req.name, `Guest ${slot}`, 16), connected: true, socket });
        stickByPid.set(pid, target);
        socket.data.stickPid = pid;
        socket.join(`ss:${target.code}`);
        const st = stickRoomState(target);
        if (typeof ack === "function") ack({ ok: true, code: target.code, playerId: pid, token, slot, rejoined: false, state: st });
        nsp.to(`ss:${target.code}`).emit("room:state", st);
      });

      socket.on("room:join", (req = {}, ack) => {
        if (!mpRateOk(socket, "stickCreate", 5)) return typeof ack === "function" && ack({ ok: false, error: "rate_limit", message: "Slow down." });
        const code = String(req.code || "").toUpperCase();
        if (!isValidRoomCode(code)) return typeof ack === "function" && ack({ ok: false, error: "not_found", message: "Room not found." });
        const room = stickRooms.get(code);
        if (!room) return typeof ack === "function" && ack({ ok: false, error: "not_found", message: "Room not found." });
        if (room.players.length >= 4) return typeof ack === "function" && ack({ ok: false, error: "full", message: "Room full." });
        stickLeave();
        const used = new Set(room.players.map((p) => p.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        const pid = crypto.randomUUID().slice(0, 12);
        const token = crypto.randomBytes(12).toString("base64url");
        room.players.push({ id: pid, token, slot, name: cleanPlayerName(req.name, `Player ${slot + 1}`, 16), connected: true, socket });
        stickByPid.set(pid, room);
        socket.data.stickPid = pid;
        socket.join(`ss:${code}`);
        const st = stickRoomState(room);
        if (typeof ack === "function") ack({ ok: true, code, playerId: pid, token, slot, rejoined: false, state: st });
        nsp.to(`ss:${code}`).emit("room:state", st);
      });

      socket.on("room:leave", (ack) => {
        stickLeave();
        if (typeof ack === "function") ack();
      });

      socket.on("mp:input", (inp) => {
        if (!mpRateOk(socket, "stickInput", 60)) return;
        if (mpJsonBytes(inp) > MP_INPUT_MAX_BYTES) return;
        const pid = socket.data.stickPid;
        const room = pid && stickByPid.get(pid);
        if (!room || room.hostId === pid) return;
        const me = room.players.find((p) => p.id === pid);
        const host = room.players.find((p) => p.id === room.hostId);
        if (host?.socket && me) host.socket.emit("mp:input", { slot: me.slot, inp });
      });

      socket.on("mp:snap", (snap) => {
        if (!mpRateOk(socket, "stickSnap", 30)) return;
        if (mpJsonBytes(snap) > MP_SNAP_MAX_BYTES) return;
        const pid = socket.data.stickPid;
        const room = pid && stickByPid.get(pid);
        if (!room || room.hostId !== pid) return;
        socket.to(`ss:${room.code}`).volatile.emit("mp:snap", snap);
      });

      socket.on("mp:ping", (_t, ack) => {
        if (typeof ack === "function") ack(Date.now());
      });

      // Legacy StickShot co-op events (gamewithfam compat)
      socket.on("stickshot:find_match", () => {
        for (const [sid, hostSock] of stickCoopWaiters.entries()) {
          if (hostSock.id !== socket.id && hostSock.connected) {
            stickCoopWaiters.delete(sid);
            const sessionId = `coop_${genCode(6)}`;
            hostSock.join(sessionId);
            socket.join(sessionId);
            hostSock.emit("stickshot:match_found", { sessionId, role: "P1" });
            socket.emit("stickshot:match_found", { sessionId, role: "P2" });
            return;
          }
        }
        stickCoopWaiters.set(socket.id, socket);
      });
      socket.on("stickshot:input", ({ sessionId, inp } = {}) => {
        if (!mpRateOk(socket, "stickInput", 60)) return;
        if (typeof sessionId !== "string" || sessionId.length > 32 || !socket.rooms.has(sessionId)) return;
        if (mpJsonBytes(inp) > MP_INPUT_MAX_BYTES) return;
        socket.to(sessionId).emit("stickshot:input", inp);
      });
      socket.on("stickshot:snapshot", ({ sessionId, snap } = {}) => {
        if (!mpRateOk(socket, "stickSnap", 30)) return;
        if (typeof sessionId !== "string" || sessionId.length > 32 || !socket.rooms.has(sessionId)) return;
        if (mpJsonBytes(snap) > MP_SNAP_MAX_BYTES) return;
        socket.to(sessionId).volatile.emit("stickshot:snapshot", snap);
      });
      socket.on("stickshot:leave", ({ sessionId } = {}) => {
        stickCoopWaiters.delete(socket.id);
        if (typeof sessionId === "string" && sessionId.length <= 32 && socket.rooms.has(sessionId)) {
          socket.to(sessionId).emit("stickshot:p2_left");
          socket.leave(sessionId);
        }
      });

      // ================= PUCKOFF + GAMEWITHFAM ROOM/GAME EVENTS =================
      const joinPuckRoom = (code, { playerName, userEmail, skinData = {}, isSpectator = false } = {}, cb) => {
        let room = puckRooms.get(code);
        if (!room) {
          room = { code, players: new Map(), spectators: new Set(), hostId: socket.id, gameState: "waiting", selectedMap: "SAWBLADE CITY", mode: "deathmatch" };
          puckRooms.set(code, room);
        }
        socket.data.puckRoom = code;
        socket.join(`puck:${code}`);
        if (isSpectator) {
          room.spectators.add(socket.id);
          nsp.to(`puck:${code}`).emit("spectatorUpdate", { count: room.spectators.size });
          return cb?.({ success: true, roomCode: code, playerId: socket.id, isSpectator: true, players: puckPlayersList(room), gameState: room.gameState });
        }
        const idx = room.players.size;
        const player = {
          id: socket.id,
          name: playerName || `Player ${idx + 1}`,
          email: userEmail || null,
          color: skinData.color || PUCK_COLORS[idx % PUCK_COLORS.length],
          skinId: skinData.skinId || 1001,
          skinTier: skinData.skinTier || 0,
          position: [idx % 2 === 0 ? -4 : 4, 0.5, 0],
          velocity: [0, 0, 0],
          ready: false,
          score: 0,
        };
        room.players.set(socket.id, player);
        cb?.({ success: true, roomCode: code, playerId: socket.id, playerIndex: idx, color: player.color, players: puckPlayersList(room), selectedMap: room.selectedMap });
        socket.to(`puck:${code}`).emit("playerJoined", player);
        nsp.to(`puck:${code}`).emit("playerUpdate", puckPlayersList(room));
      };

      socket.on("createRoom", (payload = {}, cb) => {
        // Disambiguate PuckOff createRoom vs GameWithFam createRoom
        if (typeof cb === "function" || "playerName" in payload || "skinData" in payload) {
          const code = genCode(4);
          return joinPuckRoom(code, payload, cb);
        }
        const code = genCode(4);
        const room = { code, roomName: payload.roomName || `${payload.name || "Host"}'s Room`, isPublic: Boolean(payload.isPublic), hostId: socket.id, players: [{ id: socket.id, name: payload.name || "Host", isHost: true, score: 0 }] };
        famRooms.set(code, room);
        socket.join(`fam:${code}`);
        socket.data.famCode = code;
        socket.emit("roomJoined", room);
        socket.emit("gameState", room);
        nsp.emit("public_rooms_update", Array.from(famRooms.values()).filter((r) => r.isPublic));
      });

      socket.on("joinRoom", (payload = {}, cb) => {
        if (payload.roomCode || typeof cb === "function" || "playerName" in payload) {
          const code = String(payload.roomCode || genCode(4)).toUpperCase();
          return joinPuckRoom(code, payload, cb);
        }
        const code = String(payload.code || "").toUpperCase();
        const room = famRooms.get(code) || { code, roomName: `Room ${code}`, isPublic: true, hostId: socket.id, players: [] };
        famRooms.set(code, room);
        room.players = room.players.filter((p) => p.id !== socket.id);
        room.players.push({ id: socket.id, name: payload.name || "Player", avatar: payload.avatar, color: payload.color, score: 0 });
        socket.join(`fam:${code}`);
        socket.data.famCode = code;
        socket.emit("roomJoined", room);
        nsp.to(`fam:${code}`).emit("gameState", room);
      });

      socket.on("quickJoin", (payload = {}, cb) => {
        for (const [code, r] of puckRooms.entries()) {
          if (r.players.size < 4 && r.gameState === "waiting") return joinPuckRoom(code, payload, cb);
        }
        return joinPuckRoom(genCode(4), payload, cb);
      });

      socket.on("joinAsSpectator", (payload = {}, cb) => {
        const code = String(payload.roomCode || "").toUpperCase();
        joinPuckRoom(code, { ...payload, isSpectator: true }, cb);
      });

      socket.on("reconnectPlayer", ({ playerId, roomCode } = {}, cb) => {
        const room = puckRooms.get(String(roomCode || "").toUpperCase());
        if (room) {
          cb?.({ success: true, gameState: room.gameState, selectedMap: room.selectedMap, players: puckPlayersList(room), roomCode });
          socket.emit("reconnectSuccess", { gameState: room.gameState, players: puckPlayersList(room), roomCode, playerId: socket.id });
        } else {
          cb?.({ success: false, message: "Room expired" });
        }
      });

      socket.on("startMatchmaking", ({ playerName, userEmail, skinData, wagerAmount = 0 } = {}) => {
        puckQueue.set(socket.id, { socket, playerName, userEmail, skinData, wagerAmount, at: Date.now() });
        socket.emit("matchmakingUpdate", { status: "searching" });
        // Pair immediately if another waiter exists, else pair with Swarm Bot after 900ms
        for (const [otherId, other] of puckQueue.entries()) {
          if (otherId !== socket.id && other.socket.connected) {
            puckQueue.delete(otherId);
            puckQueue.delete(socket.id);
            const code = genCode(4);
            joinPuckRoom(code, other);
            joinPuckRoom(code, { playerName, userEmail, skinData });
            const room = puckRooms.get(code);
            room.gameState = "playing";
            nsp.to(`puck:${code}`).emit("matchFound", { roomCode: code, players: puckPlayersList(room) });
            nsp.to(`puck:${code}`).emit("gameStart", { players: puckPlayersList(room), selectedMap: room.selectedMap, seed: Date.now(), mode: room.mode, wagerAmount });
            return;
          }
        }
        setTimeout(() => {
          if (!puckQueue.has(socket.id) || !socket.connected) return;
          puckQueue.delete(socket.id);
          const code = genCode(4);
          joinPuckRoom(code, { playerName, userEmail, skinData });
          const room = puckRooms.get(code);
          if (room) {
            room.players.set("bot-alpha", { id: "bot-alpha", name: "GlacierBot", isBot: true, color: "#ff4757", position: [4, 0.5, 0], velocity: [0, 0, 0], ready: true, score: 0 });
            room.gameState = "playing";
            socket.emit("matchFound", { roomCode: code, players: puckPlayersList(room) });
            socket.emit("gameStart", { players: puckPlayersList(room), selectedMap: room.selectedMap, seed: Date.now(), mode: room.mode, wagerAmount });
          }
        }, 900);
      });

      socket.on("cancelMatchmaking", () => {
        puckQueue.delete(socket.id);
        socket.emit("matchmakingUpdate", { status: "idle" });
      });

      socket.on("playerReady", ({ ready, isReady } = {}) => {
        const code = socket.data.puckRoom;
        const room = code && puckRooms.get(code);
        const p = room?.players.get(socket.id);
        if (!p) return;
        p.ready = Boolean(ready ?? isReady ?? true);
        nsp.to(`puck:${code}`).emit("playerUpdate", puckPlayersList(room));
      });

      socket.on("voteMap", ({ mapName } = {}) => {
        const code = socket.data.puckRoom;
        const room = code && puckRooms.get(code);
        if (!room || !mapName) return;
        room.selectedMap = mapName;
        nsp.to(`puck:${code}`).emit("mapVoted", { mapName, votes: { [mapName]: 1 } });
      });

      socket.on("selectMode", ({ mode } = {}) => {
        const code = socket.data.puckRoom;
        const room = code && puckRooms.get(code);
        if (room && mode) {
          room.mode = mode;
          nsp.to(`puck:${code}`).emit("modeSelected", { mode });
        }
      });

      socket.on("playerPosition", (data) => {
        const code = socket.data.puckRoom;
        if (code) socket.to(`puck:${code}`).volatile.emit("playerMoved", { playerId: socket.id, ...data });
      });

      socket.on("playerInput", (input) => {
        const code = socket.data.puckRoom;
        if (code) socket.to(`puck:${code}`).emit("playerInput", { playerId: socket.id, input });
      });

      socket.on("playerDamage", ({ damage } = {}) => {
        const code = socket.data.puckRoom;
        if (code) nsp.to(`puck:${code}`).emit("damageUpdate", { playerId: socket.id, damage });
      });

      socket.on("playerKnockout", ({ knockedOutId } = {}) => {
        const code = socket.data.puckRoom;
        const room = code && puckRooms.get(code);
        if (room) nsp.to(`puck:${code}`).emit("knockout", { scorerId: socket.id, knockedOutId, scores: {} });
      });

      socket.on("reportStomp", ({ targetId, damage } = {}) => {
        const code = socket.data.puckRoom;
        if (code) nsp.to(`puck:${code}`).emit("stomp", { attackerId: socket.id, targetId, damage });
      });

      socket.on("powerupCollected", ({ powerupId } = {}) => {
        const code = socket.data.puckRoom;
        if (code) nsp.to(`puck:${code}`).emit("powerupCollected", { powerupId, playerId: socket.id });
      });

      socket.on("usePowerup", ({ powerupId, targetPosition } = {}) => {
        const code = socket.data.puckRoom;
        if (code) nsp.to(`puck:${code}`).emit("powerupUsed", { playerId: socket.id, powerupId, position: targetPosition });
      });

      socket.on("reportGameEnd", ({ winnerId, scores, stats } = {}) => {
        const code = socket.data.puckRoom;
        if (code) nsp.to(`puck:${code}`).emit("gameOver", { winnerId, scores: scores || {}, honors: stats || {} });
      });

      socket.on("requestRematch", () => {
        const code = socket.data.puckRoom;
        const room = code && puckRooms.get(code);
        if (room) nsp.to(`puck:${code}`).emit("gameStart", { players: puckPlayersList(room), selectedMap: room.selectedMap, seed: Date.now(), mode: room.mode });
      });

      socket.on("registerPresence", ({ uid, email } = {}) => {
        if (uid || email) {
          const u = getOrCreatePuckUser(state, { uid, email });
          socket.data.puckUid = u.uid;
          u.online_status = "online";
          saveState();
        }
      });

      socket.on("getQuests", ({ email } = {}, cb) => {
        const u = getOrCreatePuckUser(state, { email, uid: socket.data.puckUid });
        cb?.({ success: true, quests: u.daily_quests || DEFAULT_QUESTS });
      });

      socket.on("trackGameplayStat", ({ email, statType } = {}) => {
        const u = getOrCreatePuckUser(state, { email, uid: socket.data.puckUid });
        let changed = false;
        let zoinsGained = 0;
        u.daily_quests = (u.daily_quests || DEFAULT_QUESTS).map((q) => {
          if (q.completed) return q;
          if ((statType === "dash" && q.id === "dash_20") || (statType === "powerup" && q.id === "power_10") || (statType === "knockout" && q.id === "ko_5")) {
            q.progress += 1;
            changed = true;
            if (q.progress >= q.goal) {
              q.completed = true;
              u.zoins = (u.zoins || 0) + q.reward;
              zoinsGained += q.reward;
            }
          }
          return q;
        });
        if (changed) {
          saveState();
          socket.emit("questsUpdated", { quests: u.daily_quests, zoinsGained });
        }
      });

      socket.on("getLeaderboard", ({ category = "rankPoints" } = {}, cb) => {
        const users = Object.values(state.puckoffUsers || {});
        const rows = users.map((u) => ({
          id: u.uid,
          name: u.username,
          [category]: category === "rankPoints" ? (u.rank_points || 1000) : (u.stats?.[category] || 0),
          rankPoints: u.rank_points || 1000,
          xp: u.xp || 0,
        })).sort((a, b) => (b[category] || 0) - (a[category] || 0)).slice(0, 50);
        cb?.({ success: true, leaderboard: rows });
      });

      socket.on("sendChatMessage", ({ username, message, skinTier, uid } = {}) => {
        if (!message || !String(message).trim()) return;
        const msg = { id: `c_${Date.now()}`, uid: uid || null, username: username || "Player", skinTier: skinTier || 0, message: String(message).slice(0, 150), timestamp: Date.now() };
        puckChat.push(msg);
        if (puckChat.length > 50) puckChat.shift();
        nsp.emit("chatMessage", msg);
      });

      socket.on("getChatHistory", (cb) => cb?.({ history: puckChat }));

      socket.on("purchaseShopItem", ({ itemId } = {}, cb) => {
        const u = getOrCreatePuckUser(state, { uid: socket.data.puckUid });
        const item = DEFAULT_SHOP.find((i) => i.id === itemId);
        if (!item) return cb?.({ success: false, error: "Item not found" });
        if ((u.zoins || 0) < item.cost) return cb?.({ success: false, error: "Insufficient Zoins" });
        u.zoins -= item.cost;
        u.icons = [...(u.icons || []), { id: item.id, name: item.name, xp: 0, level: 1, unlockedAt: Date.now() }];
        saveState();
        socket.emit("inventoryUpdate", u);
        cb?.({ success: true });
      });

      socket.on("craft_item", ({ recipeId } = {}, cb) => {
        const u = getOrCreatePuckUser(state, { uid: socket.data.puckUid });
        const recipe = CRAFT_RECIPES[recipeId];
        if (!recipe) return cb?.({ success: false, error: "Unknown recipe" });
        if ((u.zoins || 0) < (recipe.cost || 0)) return cb?.({ success: false, error: "Insufficient Zoins" });
        u.zoins -= recipe.cost || 0;
        if (recipe.zoinsOut) u.zoins += recipe.zoinsOut;
        const reward = recipe.zoinsOut ? `+${recipe.zoinsOut} Zoins` : `Forged ${recipe.name}!`;
        saveState();
        socket.emit("inventoryUpdate", u);
        cb?.({ success: true, reward });
      });

      socket.on("claim_pro_reward", (cb) => {
        const u = getOrCreatePuckUser(state, { uid: socket.data.puckUid });
        u.zoins = (u.zoins || 0) + 1000;
        u.last_pro_reward = Date.now();
        saveState();
        socket.emit("inventoryUpdate", u);
        cb?.({ success: true, reward: "Claimed 1,000 Zoins!" });
      });

      // ================= MYAINOW SHARED EVOLVING AI =================
      socket.on("profile:set", (profile) => {
        if (profile?.name) socket.data.myaiProfile = profile;
      });

      socket.on("chat:send", async ({ text, name, avatar, color } = {}, cb) => {
        const trimmed = String(text || "").trim();
        if (!trimmed) return cb?.({ ok: false, error: "Empty message" });
        const m = ensureMyAIState(state);
        const userMsg = { id: `m_${Date.now()}`, role: "user", name: name || "Explorer", avatar: avatar || "🧠", color: color || "#38bdf8", text: trimmed, at: Date.now() };
        m.messages.push(userMsg);
        m.messages = m.messages.slice(-80);
        nsp.emit("chat:message", userMsg);
        cb?.({ ok: true });

        nsp.emit("ai:typing", { typing: true });
        try {
          const memories = (m.model.memories || []).slice(-6).map((x) => `- ${x.text}`).join("\n");
          const traits = (m.model.personality || []).map((t) => `${t.label} (${Math.round((t.strength || 0.5) * 100)}%)`).join(", ");
          const llm = await callLiteLLM({
            taskType: "fast",
            messages: [
              { role: "system", content: `${m.model.systemPrompt}\nTraits: ${traits}\nShared Memories:\n${memories}` },
              { role: "user", content: trimmed },
            ],
            max_tokens: 450,
          });
          const aiMsg = { id: `ai_${Date.now()}`, role: "ai", name: m.model.name, avatar: "🧠", color: "#22d3ee", text: llm.content, at: Date.now() };
          m.messages.push(aiMsg);
          m.messages = m.messages.slice(-80);
          saveState();
          nsp.emit("chat:message", aiMsg);
        } catch (err) {
          const fallbackMsg = { id: `sys_${Date.now()}`, role: "system", name: "SwarmConnect", avatar: "⚡", color: "#f59e0b", text: `Model busy (${err.message}). Try again shortly.`, at: Date.now() };
          nsp.emit("system:message", fallbackMsg);
        } finally {
          nsp.emit("ai:typing", { typing: false });
        }
      });

      socket.on("contribute", ({ kind, contribution, name, color } = {}, cb) => {
        const m = ensureMyAIState(state);
        const editorName = name || socket.data.myaiProfile?.name || "Contributor";
        const editorColor = color || socket.data.myaiProfile?.color || "#a855f7";
        const checkpoint = {
          id: `cp_${Date.now()}`,
          at: Date.now(),
          editorName,
          editKind: kind || "memory",
          summary: contribution?.text || contribution?.label || contribution?.trait || "Shared evolution",
          snapshot: JSON.parse(JSON.stringify(m.model)),
        };
        m.checkpoints.unshift(checkpoint);
        m.checkpoints = m.checkpoints.slice(0, 20);
        m.model.generation = (m.model.generation || 1) + 1;

        if (kind === "memory" && contribution?.text) {
          m.model.memories.unshift({ id: `mem_${Date.now()}`, text: String(contribution.text).slice(0, 280), at: Date.now(), by: editorName });
          m.model.memories = m.model.memories.slice(0, 40);
        } else if (kind === "personality") {
          const traitLabel = contribution?.random ? ["Socratic", "Cosmic Humor", "Ultra-Concise", "Systems Architect"][Math.floor(Math.random() * 4)] : String(contribution?.trait || "Adaptive").slice(0, 60);
          m.model.personality.unshift({ label: traitLabel, strength: Number(contribution?.strength || 0.75) });
          m.model.personality = m.model.personality.slice(0, 12);
        } else if (kind === "training" && contribution?.label) {
          m.knowledge.unshift({ id: `k_${Date.now()}`, content: String(contribution.preview || contribution.label).slice(0, 300), source: editorName, at: Date.now(), by: editorName });
          m.knowledge = m.knowledge.slice(0, 40);
        }

        const lora = {
          id: `lora_${Date.now()}`,
          kind: kind || "memory",
          title: String(checkpoint.summary).slice(0, 50),
          payload: contribution || {},
          status: "active",
          createdBy: editorName,
          createdColor: editorColor,
          createdAt: Date.now(),
          strength: Number(contribution?.strength || 0.75),
        };
        m.loras.unshift(lora);
        m.loras = m.loras.slice(0, 60);
        m.model.loraCount = m.loras.length;
        saveState();

        nsp.emit("lora:update", lora);
        emitMyAISnapshot(nsp);
        cb?.({ ok: true });
      });

      socket.on("checkpoint:revert", ({ id, name } = {}, cb) => {
        const m = ensureMyAIState(state);
        const cp = m.checkpoints.find((c) => c.id === id);
        if (!cp) return cb?.({ ok: false, error: "Checkpoint not found" });
        m.model = JSON.parse(JSON.stringify(cp.snapshot));
        saveState();
        nsp.emit("system:message", { id: `rev_${Date.now()}`, role: "system", name: "System", avatar: "⏪", color: "#34d399", text: `${name || "Editor"} restored checkpoint ${id}.`, at: Date.now() });
        emitMyAISnapshot(nsp);
        cb?.({ ok: true });
      });

      // ================= RAIDBALL REALTIME =================
      socket.on("request_match", (data = {}) => {
        raidQueue.set(socket.id, { socket, data });
        socket.emit("matchmaking_status", { status: "searching" });
        for (const [otherId, other] of raidQueue.entries()) {
          if (otherId !== socket.id && other.socket.connected) {
            raidQueue.delete(otherId);
            raidQueue.delete(socket.id);
            const roomId = `RB-${genCode(4)}`;
            raidRooms.set(roomId, { id: roomId, players: [otherId, socket.id] });
            other.socket.join(`rb:${roomId}`);
            socket.join(`rb:${roomId}`);
            nsp.to(`rb:${roomId}`).emit("match_found", { roomId, players: [otherId, socket.id] });
            return;
          }
        }
      });
      socket.on("cancel_match", () => raidQueue.delete(socket.id));
      socket.on("join_match", ({ roomId, faction } = {}) => {
        if (!roomId) return;
        socket.join(`rb:${roomId}`);
        socket.data.raidRoom = roomId;
        nsp.to(`rb:${roomId}`).emit("player_joined", { playerId: socket.id, faction: faction || "Attacker" });
      });
      socket.on("launch_ball", (data = {}) => {
        const rid = data.roomId || socket.data.raidRoom;
        if (rid) socket.to(`rb:${rid}`).emit("ball_launched", data);
      });
      socket.on("sync_snapshot", (data = {}) => {
        const rid = data.roomId || socket.data.raidRoom;
        if (rid) socket.to(`rb:${rid}`).volatile.emit("snapshot_sync", data);
      });
      socket.on("place_spirit_trap", (data = {}) => {
        const rid = data.roomId || socket.data.raidRoom;
        if (rid) nsp.to(`rb:${rid}`).emit("spirit_trap_placed", { playerId: socket.id, ...data });
      });
      socket.on("trigger_spirit_trap", (data = {}) => {
        const rid = data.roomId || socket.data.raidRoom;
        if (rid) nsp.to(`rb:${rid}`).emit("spirit_trap_triggered", data);
      });
      socket.on("trigger_emote", (data = {}) => {
        const rid = data.roomId || socket.data.raidRoom;
        if (rid) nsp.to(`rb:${rid}`).emit("emote_triggered", { playerId: socket.id, ...data });
      });

      // ================= GAMEWITHFAM + ANXIETY + HERCULES =================
      socket.on("request_public_rooms", () => {
        socket.emit("public_rooms_update", Array.from(famRooms.values()).filter((r) => r.isPublic));
      });
      socket.on("get_ai_providers", () => {
        socket.emit("ai_providers", ["swarmconnect", "groq", "mistral", "nvidia"]);
      });
      socket.on("generate_ai_game", async ({ prompt } = {}) => {
        try {
          const llm = await callLiteLLM({
            taskType: "creative",
            messages: [
              { role: "system", content: "Create a party game as ONLY JSON: {\"name\":\"...\",\"description\":\"...\",\"rules\":[\"...\"],\"rounds\":[{\"prompt\":\"...\",\"type\":\"TRIVIA\"}],\"timer\":45}" },
              { role: "user", content: String(prompt || "Fast sci-fi party quiz") },
            ],
            max_tokens: 700,
          });
          const m = llm.content.match(/\{[\s\S]*\}/);
          const game = JSON.parse(m ? m[0] : llm.content);
          socket.emit("ai_game_generated", { ok: true, game });
        } catch (err) {
          socket.emit("ai_game_error", { error: err.message });
        }
      });
      socket.on("save_api_key", ({ userId, provider, apiKey } = {}) => {
        gwfKeys.set(`${userId || "anon"}:${provider || "swarmconnect"}`, apiKey || "managed");
        socket.emit("api_keys_saved", { ok: true });
      });
      socket.on("get_api_keys", ({ userId } = {}) => {
        const list = [];
        for (const k of gwfKeys.keys()) if (k.startsWith(`${userId || "anon"}:`)) list.push({ provider: k.split(":")[1], configured: true });
        if (!list.length) list.push({ provider: "swarmconnect", configured: true });
        socket.emit("api_keys_list", list);
      });
      socket.on("validate_api_key", () => socket.emit("api_key_valid", { valid: true, provider: "swarmconnect" }));
      socket.on("request_analytics", () => socket.emit("analytics_data", { activeRooms: famRooms.size, onlinePlayers: nsp.sockets.size }));
      socket.on("join_room", (ctx) => socket.join(`anx:${ctx || "alone"}`));

      socket.on("hercules:start", async ({ prompt } = {}) => {
        try {
          const llm = await callLiteLLM({ taskType: "reasoning", messages: [{ role: "user", content: String(prompt || "Initialize autonomous agent plan") }], max_tokens: 700 });
          socket.emit("hercules:output", { content: llm.content, model: llm.model });
        } catch (err) {
          socket.emit("hercules:output", { error: err.message });
        }
      });
      socket.on("hercules:chat", async ({ content } = {}) => {
        try {
          const llm = await callLiteLLM({ taskType: "reasoning", messages: [{ role: "user", content: String(content || "") }], max_tokens: 700 });
          socket.emit("hercules:output", { content: llm.content, model: llm.model });
        } catch (err) {
          socket.emit("hercules:output", { error: err.message });
        }
      });
      socket.on("llm_test", async ({ prompt } = {}) => {
        const llm = await callLiteLLM({ taskType: "fast", messages: [{ role: "user", content: String(prompt || "Ping") }], max_tokens: 200 });
        socket.emit("llm_test_result", { ok: true, content: llm.content, model: llm.model });
      });

      socket.on("disconnect", () => {
        stickLeave();
        puckQueue.delete(socket.id);
        raidQueue.delete(socket.id);
        stickCoopWaiters.delete(socket.id);
        if (socket.data.puckRoom) {
          const r = puckRooms.get(socket.data.puckRoom);
          if (r) {
            r.players.delete(socket.id);
            r.spectators.delete(socket.id);
            nsp.to(`puck:${r.code}`).emit("playerUpdate", puckPlayersList(r));
            if (r.players.size === 0 && r.spectators.size === 0) puckRooms.delete(r.code);
          }
        }
        const remCount = nsp.sockets instanceof Map ? nsp.sockets.size : (nsp.sockets?.sockets?.size ?? 0);
        nsp.emit("presence", { onlineCount: remCount });
      });
    });
  }

  // ================= GENERIC MP (/mp) — one-click rooms for every game =================
  // Contract: COORDINATION-VNEXT.md. Client lib: assets/wonder-mp.js (window.WonderMP).
  // mp:create/mp:join {game,name,code?,maxPlayers?,meta?,token?,playerId?} -> ack {ok,code,game,playerId,token,room}
  // mp:leave, mp:ready {ready}, mp:state {state} (latest-wins relay + stored for late joiners),
  // mp:msg {event,data} (per-game relay), mp:status {status} (host), mp:ping -> ack ts.
  // Server emits: mp:room (public room), mp:state, mp:msg, mp:host-left, mp:closed.
  const mpRooms = new Map(); // `${game}:${code}` -> room
  const mpRoomOf = new Map(); // socket.id -> room key

  function mpPublicRoom(room) {
    return {
      code: room.code,
      game: room.game,
      maxPlayers: room.maxPlayers,
      status: room.status,
      hostId: room.hostId,
      meta: room.meta || null,
      createdAt: room.createdAt,
      players: room.players.map((p) => ({
        id: p.id, slot: p.slot, name: p.name,
        host: p.id === room.hostId, ready: Boolean(p.ready), connected: p.connected,
      })),
    };
  }

  function mpCleanName(v, fallback) {
    return cleanPlayerName(v, fallback, 20);
  }

  function mpEmitRoom(nsp, room) {
    nsp.to(`mp:${room.game}:${room.code}`).emit("mp:room", mpPublicRoom(room));
    if (room.state != null) nsp.to(`mp:${room.game}:${room.code}`).emit("mp:state", { state: room.state, from: room.hostId });
  }

  // Elect the lowest-slot connected survivor as host. Returns true if migrated.
  function mpMigrateHost(nsp, room, ch) {
    const next = [...room.players].filter((p) => p.connected).sort((a, b) => a.slot - b.slot)[0];
    if (!next) return false;
    room.hostId = next.id;
    nsp.to(ch).emit("mp:host-left", { code: room.code, newHostId: next.id });
    return true;
  }

  function mpLeave(nsp, socket, { silent = false } = {}) {
    const key = mpRoomOf.get(socket.id);
    if (!key) return;
    mpRoomOf.delete(socket.id);
    const room = mpRooms.get(key);
    if (!room) return;
    const ch = `mp:${room.game}:${room.code}`;
    socket.leave(ch);
    const me = room.players.find((p) => p.socketId === socket.id);
    const wasHost = me && room.hostId === me.id;
    if (me && !silent) {
      // Drop (blip/crash): keep the slot for the reconnect hold so the client
      // can reclaim it with its token. Do NOT move the crown yet — a 1-2s
      // network blip must not steal host from someone who is coming back.
      me.connected = false;
      me.socketId = null;
      me.droppedAt = Date.now();
    } else if (me) {
      // Explicit leave: slot is gone immediately (no reconnect hold).
      room.players = room.players.filter((p) => p !== me);
    }
    // Close ONLY when no slots remain. A room whose players are all inside
    // their reconnect hold stays open so they can reclaim (mpSweepExpired
    // removes expired holds and closes whatever is left empty).
    if (room.players.length === 0) {
      nsp.to(ch).emit("mp:closed", { code: room.code, game: room.game, reason: "empty" });
      mpRooms.delete(key);
      return;
    }
    // The crown moves only when the host's SLOT is gone (explicit leave).
    // A dropped host keeps hostId for the hold window; the sweep migrates if
    // their slot expires (mpMigrateHost no-ops when nobody is connected).
    if (wasHost && !room.players.some((p) => p.id === room.hostId)) {
      mpMigrateHost(nsp, room, ch);
    }
    mpEmitRoom(nsp, room);
  }

  // Sweep expired reconnect holds: a disconnected slot lives for
  // MP_RECONNECT_HOLD_MS (20s, mirrors dweebs) so a dropped client can reclaim
  // it with its token, then it is removed. Rooms left with no connected
  // players after the sweep are closed.
  function mpSweepExpired(nsp) {
    const now = Date.now();
    for (const [key, room] of mpRooms) {
      const before = room.players.length;
      room.players = room.players.filter(
        (p) => p.connected || !p.droppedAt || now - p.droppedAt < MP_RECONNECT_HOLD_MS,
      );
      if (room.players.length === before) continue;
      const ch = `mp:${room.game}:${room.code}`;
      if (room.players.length === 0) {
        nsp.to(ch).emit("mp:closed", { code: room.code, game: room.game, reason: "empty" });
        mpRooms.delete(key);
      } else {
        // The host's SLOT expired (or was already gone): crown the lowest-slot
        // connected survivor. A held host (slot still present, within the
        // reconnect window) keeps the crown until their hold runs out.
        if (!room.players.some((p) => p.id === room.hostId)) mpMigrateHost(nsp, room, ch);
        mpEmitRoom(nsp, room);
      }
    }
  }

  function wireMpNamespace(nsp) {
    nsp.on("connection", (socket) => {
      const newPlayer = (room, req) => {
        const used = new Set(room.players.map((p) => p.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        return {
          id: crypto.randomUUID().slice(0, 12),
          token: crypto.randomBytes(12).toString("base64url"),
          slot,
          name: mpCleanName(req.name, `Player ${slot + 1}`),
          ready: false,
          connected: true,
          socketId: socket.id,
          droppedAt: 0,
        };
      };

      const enterRoom = (room, player, ack) => {
        player.connected = true;
        player.socketId = socket.id;
        player.droppedAt = 0;
        mpRoomOf.set(socket.id, `${room.game}:${room.code}`);
        socket.data.mpPlayerId = player.id;
        socket.join(`mp:${room.game}:${room.code}`);
        const pub = mpPublicRoom(room);
        if (typeof ack === "function") {
          ack({ ok: true, code: room.code, game: room.game, playerId: player.id, token: player.token, slot: player.slot, room: pub, state: room.state ?? null });
        }
        mpEmitRoom(nsp, room);
        return pub;
      };

      socket.on("mp:create", (req = {}, ack) => {
        if (!mpRateOk(socket, "mpCreate", 5)) {
          if (typeof ack === "function") ack({ ok: false, error: "rate_limit", message: "Slow down." });
          return;
        }
        if (mpRooms.size >= MP_MAX_ROOMS) {
          if (typeof ack === "function") ack({ ok: false, error: "server_full", message: "Servers are full right now." });
          return;
        }
        mpLeave(nsp, socket, { silent: true });
        const game = cleanGameKey(req.game) || "game";
        let code;
        do { code = genCode(4); } while (mpRooms.has(`${game}:${code}`));
        const maxPlayers = Math.min(8, Math.max(2, Number(req.maxPlayers) || 4));
        const room = {
          code, game, maxPlayers, status: "open", hostId: null,
          players: [], state: null, meta: cleanMpMeta(req.meta), createdAt: Date.now(),
        };
        const player = newPlayer(room, req);
        room.hostId = player.id;
        room.players.push(player);
        mpRooms.set(`${game}:${code}`, room);
        enterRoom(room, player, ack);
      });

      socket.on("mp:join", (req = {}, ack) => {
        const fail = (error, message) => { if (typeof ack === "function") ack({ ok: false, error, message }); };
        if (!mpRateOk(socket, "mpCreate", 5)) return fail("rate_limit", "Slow down.");
        const game = cleanGameKey(req.game);
        mpLeave(nsp, socket, { silent: true });

        // Reconnect with token+playerId: reclaim the same slot.
        if (req.token && req.playerId && req.code) {
          const code = String(req.code).toUpperCase();
          if (isValidRoomCode(code)) {
            const room = mpRooms.get(`${game}:${code}`);
            const me = room?.players.find((p) => p.id === req.playerId && p.token === req.token);
            if (room && me) {
              me.name = mpCleanName(req.name, me.name);
              return enterRoom(room, me, ack);
            }
          }
        }

        let room = null;
        const wanted = String(req.code || "").toUpperCase();
        if (wanted) {
          if (!isValidRoomCode(wanted)) return fail("not_found", "Room not found. Check the code or ask for a fresh invite link.");
          room = (game ? mpRooms.get(`${game}:${wanted}`) : null)
            || [...mpRooms.values()].find((r) => r.code === wanted && (!game || r.game === game));
          if (!room) return fail("not_found", "Room not found. Check the code or ask for a fresh invite link.");
        } else {
          // Quick join: first open, non-full room for this game (or any game).
          room = [...mpRooms.values()].find((r) => r.status !== "closed" && r.players.filter((p) => p.connected).length < r.maxPlayers && (!game || r.game === game));
        }
        if (!room) {
          // Nothing open: create a fresh room so "Play Online" always lands somewhere.
          if (mpRooms.size >= MP_MAX_ROOMS) return fail("server_full", "Servers are full right now.");
          const g = game || "game";
          let code;
          do { code = genCode(4); } while (mpRooms.has(`${g}:${code}`));
          room = { code, game: g, maxPlayers: Math.min(8, Math.max(2, Number(req.maxPlayers) || 4)), status: "open", hostId: null, players: [], state: null, meta: cleanMpMeta(req.meta), createdAt: Date.now() };
          const player = newPlayer(room, req);
          room.hostId = player.id;
          room.players.push(player);
          mpRooms.set(`${g}:${code}`, room);
          return enterRoom(room, player, ack);
        }
        if (room.players.filter((p) => p.connected).length >= room.maxPlayers) return fail("full", "Room is full.");
        const player = newPlayer(room, req);
        room.players.push(player);
        enterRoom(room, player, ack);
      });

      socket.on("mp:leave", (...args) => {
        const ack = args.find((a) => typeof a === "function");
        mpLeave(nsp, socket, { silent: true });
        if (ack) ack({ ok: true });
      });

      socket.on("mp:ready", (req = {}) => {
        if (!mpRateOk(socket, "mpControl", 10)) return;
        const room = mpRooms.get(mpRoomOf.get(socket.id));
        const me = room?.players.find((p) => p.socketId === socket.id);
        if (!room || !me) return;
        me.ready = Boolean(req.ready);
        mpEmitRoom(nsp, room);
      });

      socket.on("mp:status", (req = {}) => {
        if (!mpRateOk(socket, "mpControl", 10)) return;
        const room = mpRooms.get(mpRoomOf.get(socket.id));
        if (!room || room.hostId !== socket.data.mpPlayerId) return;
        room.status = cleanMpStatus(req.status);
        mpEmitRoom(nsp, room);
      });

      socket.on("mp:state", (req = {}) => {
        if (!mpRateOk(socket, "mpState", 30)) return;
        const room = mpRooms.get(mpRoomOf.get(socket.id));
        if (!room) return;
        const state = req.state ?? null;
        // Hostile-client guard: an oversized snapshot would be stored in
        // memory and relayed to every player on every emit. Drop it.
        if (mpJsonBytes(state) > MP_STATE_MAX_BYTES) return;
        room.state = state;
        socket.to(`mp:${room.game}:${room.code}`).volatile.emit("mp:state", { state: room.state, from: socket.data.mpPlayerId });
      });

      socket.on("mp:msg", (req = {}) => {
        if (!mpRateOk(socket, "mpMsg", 30)) return;
        const room = mpRooms.get(mpRoomOf.get(socket.id));
        const me = room?.players.find((p) => p.socketId === socket.id);
        if (!room || !me) return;
        const event = String(req.event || "msg").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64) || "msg";
        const data = req.data ?? null;
        if (mpJsonBytes(data) > MP_MSG_MAX_BYTES) return;
        nsp.to(`mp:${room.game}:${room.code}`).emit("mp:msg", { event, data, from: me.id, fromName: me.name });
      });

      socket.on("mp:ping", (_t, ack) => {
        if (typeof ack === "function") ack(Date.now());
      });

      socket.on("disconnect", () => mpLeave(nsp, socket));
    });
  }

  wireMpNamespace(io.of("/mp"));
  // Public lobby listing for hub/lobby pages (also served as REST in server.mjs).
  globalThis.__wonderMpRooms = mpRooms;
  // Reconnect-hold sweep (unref'd so tests can exit without closing the server).
  // Sweep tick: also env-tunable (MP_SWEEP_MS) so tests can run expiry fast;
  // default 10s, clamped to [100ms, 10min].
  const MP_SWEEP_MS = (() => {
    const v = Number(process.env.MP_SWEEP_MS);
    return Number.isFinite(v) && v > 0 ? Math.min(v, 600000) : 10000;
  })();
  const mpSweepTimer = setInterval(() => mpSweepExpired(io.of("/mp")), MP_SWEEP_MS);
  if (typeof mpSweepTimer.unref === "function") mpSweepTimer.unref();

  wireSocketHandlers(io.of("/"));
  for (const nspName of ["/puckoff", "/myainow", "/raidball", "/gamewithfam", "/stickshot", "/anxiety", "/hercules", "/whatisbest"]) {
    wireSocketHandlers(io.of(nspName));
  }

  // Generic WebSocket endpoint for /ws (Director telemetry & AdaptiveLearn realtime)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  wss.on("connection", (ws) => {
    ws.send(JSON.stringify({ type: "hello", service: "yaeger-api-ws", providers: { groq: 15, mistral: 14, nvidia: 8 }, ts: Date.now() }));
    ws.on("message", (buf) => {
      try {
        const msg = JSON.parse(String(buf));
        if (msg?.type === "ping") ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      } catch {}
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = String(req.url || "").split("?")[0];
    if (pathname.startsWith("/ws")) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    }
    // /socket.io/* upgrades are handled automatically by SocketIOServer
  });

  return { io, wss, getRoomCount: () => stickRooms.size + puckRooms.size + raidRooms.size + famRooms.size };
}
