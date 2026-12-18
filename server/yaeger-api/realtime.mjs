import crypto from "node:crypto";
import { Server as SocketIOServer } from "socket.io";
import { WebSocketServer } from "ws";
import { createMpHub, isAllowedOrigin, MP_LIMITS } from "./mp.mjs";
import { createPuckAuthority, PUCK_LIMITS } from "./puck-authority.mjs";
import { metrics } from "./metrics.mjs";
import { logEvent } from "./log.mjs";
import {
  createLegacyGuard,
  LEGACY_CAPS,
  asObject,
  clampNumber,
  clampVec3,
  normalizeRoomCode,
  safeColor,
  safeEmail,
  safeId,
  safeJson,
  safeText,
} from "./legacy-guard.mjs";

const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const SLOT_COLORS = ["#f3f0e8", "#80ceff", "#ffb347", "#b48cff"];
const PUCK_COLORS = ["#00d4ff", "#ff4757", "#2ed573", "#ffa502"];
const LEADERBOARD_CATEGORIES = new Set(["rankPoints", "wins", "knockouts", "damageDealt", "stomps", "highestCombo", "xp"]);
const PRO_REWARD_COOLDOWN_MS = 20 * 60 * 60 * 1000; // once per ~day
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
  // Origin policy for realtime connections (see mp.mjs). Extra origins can be
  // allowed without a code change via MP_ALLOWED_ORIGINS=a,b; MP_ALLOW_ANY_ORIGIN=1
  // restores the old permissive behaviour (escape hatch only).
  const extraOrigins = String(process.env.MP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const originPolicy = {
    allowedOrigins: new Set([...(ALLOWED_ORIGINS || []), ...extraOrigins]),
    allowAny: process.env.MP_ALLOW_ANY_ORIGIN === "1",
  };
  const legacyGuard = createLegacyGuard();
  let mpHubRef = null;
  const maxConnectionsPerIp = Math.max(1, Number(process.env.MP_MAX_CONNECTIONS_PER_IP) || 24);
  const connectionsByIp = new Map();
  const ipOf = (req) => {
    const forwarded = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
    return forwarded || req?.socket?.remoteAddress || "unknown";
  };
  const originOk = (origin, cb) => cb(null, isAllowedOrigin(origin, originPolicy));

  const io = new SocketIOServer(server, {
    path: "/socket.io",
    cors: { origin: originOk, methods: ["GET", "POST"] },
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      if (!isAllowedOrigin(origin, originPolicy)) {
        mpHubRef?.noteRejectedOrigin(origin);
        metrics.note("socket_rejected_total", { reason: "origin" });
        return cb("origin_not_allowed", false);
      }
      // Per-IP connection budget: one tab is a handful of sockets at most, and
      // dozens of namespaces share one Engine.IO connection.
      if ((connectionsByIp.get(ipOf(req)) || 0) >= maxConnectionsPerIp) {
        metrics.note("socket_rejected_total", { reason: "ip_cap" });
        return cb("ip_cap", false);
      }
      return cb(null, true);
    },
    // Realtime payloads are JSON snapshots; 256 KB is enough for the largest
    // legitimate snapshot and well below the old 512 KB free-for-all.
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 15000,
    pingTimeout: 10000,
  });

  // Count transport connections (all namespaces, including /mp) for the per-IP
  // budget checked in allowRequest above.
  io.engine.on("connection", (engineSocket) => {
    const ip = ipOf(engineSocket.request);
    connectionsByIp.set(ip, (connectionsByIp.get(ip) || 0) + 1);
    metrics.note("socket_connections_total");
    engineSocket.once("close", () => {
      const next = (connectionsByIp.get(ip) || 1) - 1;
      if (next > 0) connectionsByIp.set(ip, next);
      else connectionsByIp.delete(ip);
    });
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
  const puckAuthorities = new Map();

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
    const puckAuthority = createPuckAuthority({
      onEvent: (event) => {
        if (event.type === "respawn") {
          nsp.to(`puck:${event.code}`).emit("playerHealth", { playerId: event.playerId, hp: event.hp, respawned: true });
          metrics.note("puck_respawns_total");
        }
      },
    });
    puckAuthorities.set(nsp.name, puckAuthority);

    nsp.on("connection", (socket) => {
      const count = nsp.sockets instanceof Map ? nsp.sockets.size : (nsp.sockets?.sockets?.size ?? nsp.server?.engine?.clientsCount ?? 1);
      nsp.emit("presence", { onlineCount: count });
      nsp.emit("serverStats", { onlinePlayers: count, activeRooms: puckRooms.size + raidRooms.size });
      socket.emit("shop_update", { items: DEFAULT_SHOP, lastRotation: Date.now() });
      emitMyAISnapshot(socket);

      // Legacy handlers are wrapped so a null/odd payload can never throw out
      // of socket.io's emitter (a TypeError there takes the whole process down)
      // and so each event has a per-socket budget. See legacy-guard.mjs.
      const safeOn = (event, handler) => {
        socket.on(event, (...args) => {
          try {
            if (args.length && (args[0] === null || args[0] === undefined)) args[0] = {};
            handler(...args);
          } catch (err) {
            metrics.note("socket_handler_errors_total", { event });
            logEvent("error", "realtime.handler_failed", { event, message: String(err?.message || err).slice(0, 200) });
          }
        });
      };

      const puckMember = () => {
        const code = socket.data.puckRoom;
        const room = code ? puckRooms.get(code) : null;
        const player = room ? room.players.get(socket.id) : null;
        return { code, room, player };
      };

      const leavePuckRoom = () => {
        const code = socket.data.puckRoom;
        socket.data.puckRoom = null;
        if (!code) return;
        socket.leave(`puck:${code}`);
        const room = puckRooms.get(code);
        puckAuthority.leave(code, socket.id);
        if (!room) return;
        const wasPlayer = room.players.delete(socket.id);
        room.spectators.delete(socket.id);
        if (room.players.size === 0 && room.spectators.size === 0) {
          puckRooms.delete(code);
          return;
        }
        if (wasPlayer) nsp.to(`puck:${code}`).emit("playerLeft", socket.id);
        nsp.to(`puck:${code}`).emit("playerUpdate", puckPlayersList(room));
      };

      const leaveFamRoom = () => {
        const code = socket.data.famCode;
        socket.data.famCode = null;
        if (!code) return;
        socket.leave(`fam:${code}`);
        const room = famRooms.get(code);
        if (!room) return;
        room.players = room.players.filter((p) => p.id !== socket.id);
        if (room.players.length === 0) famRooms.delete(code);
        else nsp.to(`fam:${code}`).emit("gameState", room);
        nsp.emit("public_rooms_update", Array.from(famRooms.values()).filter((r) => r.isPublic));
      };

      const raidRoomFor = () => {
        const roomId = socket.data.raidRoom;
        if (!roomId) return null;
        const room = raidRooms.get(roomId);
        return room && room.players.includes(socket.id) ? roomId : null;
      };

      const leaveRaidRoom = () => {
        const roomId = socket.data.raidRoom;
        socket.data.raidRoom = null;
        if (!roomId) return;
        socket.leave(`rb:${roomId}`);
        const room = raidRooms.get(roomId);
        if (!room) return;
        room.players = room.players.filter((id) => id !== socket.id);
        if (room.players.length === 0) raidRooms.delete(roomId);
        else nsp.to(`rb:${roomId}`).emit("player_left", { playerId: socket.id });
      };

      // One persistent puck profile per socket, capped so anonymous clients
      // can't mint unbounded users (each one is saved to disk).
      const puckUserFor = (email, uid) => {
        const cleanEmail = safeEmail(email);
        const requestedUid = safeId(uid, 64);
        if (!requestedUid && !socket.data.puckUid && !cleanEmail && Object.keys(state.puckoffUsers || {}).length >= LEGACY_CAPS.maxPuckUsers) {
          return null;
        }
        const user = getOrCreatePuckUser(state, { email: cleanEmail, uid: requestedUid || socket.data.puckUid });
        socket.data.puckUid = user.uid;
        return user;
      };

      // ================= STICKSHOT MP RELAY =================
      const stickLeave = () => {
        const pid = socket.data.stickPid;
        if (!pid) return;
        const room = stickByPid.get(pid);
        stickByPid.delete(pid);
        socket.data.stickPid = null;
        if (!room) return;
        socket.leave(`ss:${room.code}`);
        room.players = room.players.filter((p) => p.id !== pid);
        if (room.players.length === 0) {
          nsp.to(`ss:${room.code}`).emit("room:closed", { reason: "host_left" });
          stickRooms.delete(room.code);
        } else {
          // PR #14: host leave migrates the crown instead of closing the room
          // out from under the remaining players.
          if (room.hostId === pid) {
            room.hostId = room.players[0].id;
            nsp.to(`ss:${room.code}`).emit("room:host-left", { code: room.code, newHostId: room.hostId });
          }
          nsp.to(`ss:${room.code}`).emit("room:state", stickRoomState(room));
        }
      };

      safeOn("room:create", (req = {}, ack) => {
        if (legacyGuard.limit(socket, "room", "room:create", ack)) return;
        stickLeave();
        if (stickRooms.size >= LEGACY_CAPS.maxStickRooms) {
          return typeof ack === "function" && ack({ ok: false, error: "busy", message: "Too many rooms right now." });
        }
        let code = genCode(4);
        for (let i = 0; i < 8 && stickRooms.has(code); i++) code = genCode(4);
        const pid = crypto.randomUUID().slice(0, 12);
        const token = crypto.randomBytes(12).toString("base64url");
        const name = safeText(req.name, 16) || "Host";
        const room = { code, hostId: pid, players: [{ id: pid, token, slot: 0, name, connected: true, socket }], createdAt: Date.now() };
        stickRooms.set(code, room);
        stickByPid.set(pid, room);
        socket.data.stickPid = pid;
        socket.join(`ss:${code}`);
        const st = stickRoomState(room);
        if (typeof ack === "function") ack({ ok: true, code, playerId: pid, token, slot: 0, rejoined: false, state: st });
        nsp.to(`ss:${code}`).emit("room:state", st);
      });

      safeOn("room:auto", (req = {}, ack) => {
        if (legacyGuard.limit(socket, "room", "room:auto", ack)) return;
        stickLeave();
        const pref = normalizeRoomCode(req.code);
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
          target = { code, hostId: pid, players: [{ id: pid, token, slot: 0, name: safeText(req.name, 16) || "Host", connected: true, socket }], createdAt: Date.now() };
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
        target.players.push({ id: pid, token, slot, name: safeText(req.name, 16) || `Guest ${slot}`, connected: true, socket });
        stickByPid.set(pid, target);
        socket.data.stickPid = pid;
        socket.join(`ss:${target.code}`);
        const st = stickRoomState(target);
        if (typeof ack === "function") ack({ ok: true, code: target.code, playerId: pid, token, slot, rejoined: false, state: st });
        nsp.to(`ss:${target.code}`).emit("room:state", st);
      });

      safeOn("room:join", (req = {}, ack) => {
        if (legacyGuard.limit(socket, "room", "room:join", ack)) return;
        const code = normalizeRoomCode(req.code);
        if (!code) return typeof ack === "function" && ack({ ok: false, error: "bad_code", message: "Invalid room code." });
        const room = stickRooms.get(code);
        if (!room) return typeof ack === "function" && ack({ ok: false, error: "not_found", message: "Room not found." });
        if (room.players.length >= 4) return typeof ack === "function" && ack({ ok: false, error: "full", message: "Room full." });
        stickLeave();
        const used = new Set(room.players.map((p) => p.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        const pid = crypto.randomUUID().slice(0, 12);
        const token = crypto.randomBytes(12).toString("base64url");
        room.players.push({ id: pid, token, slot, name: safeText(req.name, 16) || `Player ${slot + 1}`, connected: true, socket });
        stickByPid.set(pid, room);
        socket.data.stickPid = pid;
        socket.join(`ss:${code}`);
        const st = stickRoomState(room);
        if (typeof ack === "function") ack({ ok: true, code, playerId: pid, token, slot, rejoined: false, state: st });
        nsp.to(`ss:${code}`).emit("room:state", st);
      });

      safeOn("room:leave", (ack) => {
        stickLeave();
        if (typeof ack === "function") ack();
      });

      safeOn("mp:input", (inp) => {
        if (legacyGuard.limit(socket, "relay", "mp:input")) return;
        const pid = socket.data.stickPid;
        const room = pid && stickByPid.get(pid);
        if (!room || room.hostId === pid) return;
        const me = room.players.find((p) => p.id === pid);
        const host = room.players.find((p) => p.id === room.hostId);
        const payload = safeJson(asObject(inp), 2048);
        if (host?.socket && me && payload) host.socket.emit("mp:input", { slot: me.slot, inp: payload });
      });

      safeOn("mp:snap", (snap) => {
        if (legacyGuard.limit(socket, "relay", "mp:snap")) return;
        const pid = socket.data.stickPid;
        const room = pid && stickByPid.get(pid);
        if (!room || room.hostId !== pid) return;
        const payload = safeJson(snap, 64 * 1024);
        if (!payload) return;
        socket.to(`ss:${room.code}`).volatile.emit("mp:snap", payload);
      });

      safeOn("mp:ping", (_t, ack) => {
        if (typeof ack === "function") ack(Date.now());
      });

      // Legacy StickShot co-op events (gamewithfam compat)
      safeOn("stickshot:find_match", () => {
        if (legacyGuard.limit(socket, "room", "stickshot:find_match")) return;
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
      safeOn("stickshot:input", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "stickshot:input")) return;
        const body = asObject(payload);
        const sessionId = safeId(body.sessionId, 32);
        const input = safeJson(asObject(body.inp), 2048);
        if (!sessionId || !input || !socket.rooms.has(sessionId)) return;
        socket.to(sessionId).emit("stickshot:input", input);
      });
      safeOn("stickshot:snapshot", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "stickshot:snapshot")) return;
        const body = asObject(payload);
        const sessionId = safeId(body.sessionId, 32);
        const snap = safeJson(body.snap, 64 * 1024);
        if (!sessionId || !snap || !socket.rooms.has(sessionId)) return;
        socket.to(sessionId).volatile.emit("stickshot:snapshot", snap);
      });
      safeOn("stickshot:leave", (payload = {}) => {
        stickCoopWaiters.delete(socket.id);
        const sessionId = safeId(asObject(payload).sessionId, 32);
        if (sessionId && socket.rooms.has(sessionId)) {
          socket.to(sessionId).emit("stickshot:p2_left");
          socket.leave(sessionId);
        }
      });

      // ================= PUCKOFF + GAMEWITHFAM ROOM/GAME EVENTS =================
      const joinPuckRoom = (rawCode, options = {}, cb) => {
        const { playerName, name, userEmail, skinData, isSpectator = false } = asObject(options);
        const skins = asObject(skinData);
        const code = normalizeRoomCode(rawCode);
        if (!code) return cb?.({ success: false, error: "bad_code", message: "Invalid room code." });
        if (socket.data.puckRoom && socket.data.puckRoom !== code) leavePuckRoom();
        let room = puckRooms.get(code);
        if (!room) {
          if (isSpectator) return cb?.({ success: false, error: "not_found", message: "Room not found." });
          if (puckRooms.size >= LEGACY_CAPS.maxPuckRooms) {
            return cb?.({ success: false, error: "busy", message: "Arena at capacity." });
          }
          room = {
            code, players: new Map(), spectators: new Set(), hostId: socket.id,
            gameState: "waiting", selectedMap: "SAWBLADE CITY", mode: "deathmatch",
          };
          puckRooms.set(code, room);
        }
        socket.data.puckRoom = code;
        socket.join(`puck:${code}`);
        if (isSpectator) {
          room.spectators.add(socket.id);
          nsp.to(`puck:${code}`).emit("spectatorUpdate", { count: room.spectators.size });
          return cb?.({ success: true, roomCode: code, playerId: socket.id, isSpectator: true, players: puckPlayersList(room), gameState: room.gameState });
        }
        const prev = room.players.get(socket.id);
        if (!prev && room.players.size >= LEGACY_CAPS.maxPuckPlayers) {
          socket.leave(`puck:${code}`);
          socket.data.puckRoom = null;
          return cb?.({ success: false, error: "full", message: "Room is full." });
        }
        const idx = prev ? (prev.playerIndex ?? room.players.size) : room.players.size;
        const player = {
          id: socket.id,
          playerIndex: idx,
          name: safeText(playerName || name, 24) || `Player ${idx + 1}`,
          email: safeEmail(userEmail) || null,
          color: safeColor(skins.color, PUCK_COLORS[idx % PUCK_COLORS.length]),
          skinId: Math.trunc(clampNumber(skins.skinId, 1, 100000, 1001)),
          skinTier: Math.trunc(clampNumber(skins.skinTier, 0, 10, 0)),
          position: prev?.position || [idx % 2 === 0 ? -4 : 4, 0.5, 0],
          velocity: [0, 0, 0],
          ready: Boolean(prev?.ready),
          score: clampNumber(prev?.score, 0, 1e9, 0),
        };
        room.players.set(socket.id, player);
        const authority = puckAuthority.join(code, socket.id);
        cb?.({ success: true, roomCode: code, playerId: socket.id, playerIndex: idx, color: player.color, players: puckPlayersList(room), selectedMap: room.selectedMap, hp: authority.hp });
        socket.to(`puck:${code}`).emit("playerJoined", player);
        nsp.to(`puck:${code}`).emit("playerUpdate", puckPlayersList(room));
      };

      safeOn("createRoom", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "room", "createRoom", cb)) return;
        payload = asObject(payload);
        // Disambiguate PuckOff createRoom vs GameWithFam createRoom
        const looksPuck = "playerName" in payload || "skinData" in payload;
        const looksFam = "roomName" in payload || "isPublic" in payload;
        if (looksPuck || (!looksFam && typeof cb === "function")) {
          const code = genCode(4);
          return joinPuckRoom(code, payload, cb);
        }
        if (famRooms.size >= LEGACY_CAPS.maxFamRooms) return;
        leaveFamRoom();
        const code = genCode(4);
        const hostName = safeText(payload.name, 24) || "Host";
        const room = {
          code,
          roomName: safeText(payload.roomName, 40) || `${hostName}'s Room`,
          isPublic: Boolean(payload.isPublic),
          hostId: socket.id,
          players: [{ id: socket.id, name: hostName, isHost: true, score: 0, avatar: safeText(payload.avatar, 16), color: safeColor(payload.color) }],
        };
        famRooms.set(code, room);
        socket.join(`fam:${code}`);
        socket.data.famCode = code;
        socket.emit("roomJoined", room);
        socket.emit("gameState", room);
        nsp.emit("public_rooms_update", Array.from(famRooms.values()).filter((r) => r.isPublic));
      });

      safeOn("joinRoom", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "room", "joinRoom", cb)) return;
        payload = asObject(payload);
        const looksPuck = payload.roomCode || "playerName" in payload || "skinData" in payload;
        const looksFam = "code" in payload && !looksPuck;
        if (looksPuck || (typeof cb === "function" && !looksFam)) {
          const code = payload.roomCode ? normalizeRoomCode(payload.roomCode) : genCode(4);
          if (!code) return cb?.({ success: false, error: "bad_code", message: "Invalid room code." });
          return joinPuckRoom(code, payload, cb);
        }
        const code = normalizeRoomCode(payload.code);
        if (!code) return typeof cb === "function" && cb({ success: false, error: "bad_code" });
        if (famRooms.size >= LEGACY_CAPS.maxFamRooms && !famRooms.has(code)) return;
        leaveFamRoom();
        const room = famRooms.get(code) || { code, roomName: `Room ${code}`, isPublic: true, hostId: socket.id, players: [] };
        famRooms.set(code, room);
        if (room.players.length >= LEGACY_CAPS.maxFamPlayers && !room.players.some((p) => p.id === socket.id)) return;
        room.players = room.players.filter((p) => p.id !== socket.id);
        room.players.push({ id: socket.id, name: safeText(payload.name, 24) || "Player", avatar: safeText(payload.avatar, 16), color: safeColor(payload.color), score: 0 });
        socket.join(`fam:${code}`);
        socket.data.famCode = code;
        socket.emit("roomJoined", room);
        nsp.to(`fam:${code}`).emit("gameState", room);
        nsp.emit("public_rooms_update", Array.from(famRooms.values()).filter((r) => r.isPublic));
      });

      safeOn("quickJoin", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "room", "quickJoin", cb)) return;
        payload = asObject(payload);
        for (const [code, r] of puckRooms.entries()) {
          if (r.players.size < LEGACY_CAPS.maxPuckPlayers && r.gameState === "waiting") return joinPuckRoom(code, payload, cb);
        }
        return joinPuckRoom(genCode(4), payload, cb);
      });

      safeOn("joinAsSpectator", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "room", "joinAsSpectator", cb)) return;
        const code = normalizeRoomCode(asObject(payload).roomCode);
        if (!code) return cb?.({ success: false, error: "bad_code", message: "Invalid room code." });
        joinPuckRoom(code, { ...asObject(payload), isSpectator: true }, cb);
      });

      safeOn("reconnectPlayer", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "room", "reconnectPlayer", cb)) return;
        const roomCode = normalizeRoomCode(asObject(payload).roomCode);
        const room = roomCode ? puckRooms.get(roomCode) : null;
        if (room) {
          cb?.({ success: true, gameState: room.gameState, selectedMap: room.selectedMap, players: puckPlayersList(room), roomCode });
          socket.emit("reconnectSuccess", { gameState: room.gameState, players: puckPlayersList(room), roomCode, playerId: socket.id });
        } else {
          cb?.({ success: false, message: "Room expired" });
        }
      });

      safeOn("startMatchmaking", (payload = {}) => {
        if (legacyGuard.limit(socket, "room", "startMatchmaking")) return;
        const { playerName, userEmail, skinData } = asObject(payload);
        const wagerAmount = Math.trunc(clampNumber(asObject(payload).wagerAmount, 0, 1e6, 0));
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

      safeOn("cancelMatchmaking", () => {
        puckQueue.delete(socket.id);
        socket.emit("matchmakingUpdate", { status: "idle" });
      });

      safeOn("playerReady", (payload = {}) => {
        if (legacyGuard.limit(socket, "default", "playerReady")) return;
        const { room } = puckMember();
        if (!room) return;
        const p = room.players.get(socket.id);
        if (!p) return;
        const body = asObject(payload);
        p.ready = Boolean(body.ready ?? body.isReady ?? true);
        nsp.to(`puck:${room.code}`).emit("playerUpdate", puckPlayersList(room));
      });

      safeOn("voteMap", (payload = {}) => {
        if (legacyGuard.limit(socket, "default", "voteMap")) return;
        const { room } = puckMember();
        const mapName = safeText(asObject(payload).mapName, 40);
        if (!room || !mapName) return;
        room.selectedMap = mapName;
        nsp.to(`puck:${room.code}`).emit("mapVoted", { mapName, votes: { [mapName]: 1 } });
      });

      safeOn("selectMode", (payload = {}) => {
        if (legacyGuard.limit(socket, "default", "selectMode")) return;
        const { room } = puckMember();
        const mode = safeText(asObject(payload).mode, 20);
        if (!room || !mode) return;
        room.mode = mode;
        nsp.to(`puck:${room.code}`).emit("modeSelected", { mode });
      });

      // Gameplay relays: sender must be a live player in the room, the client
      // cannot choose its own playerId, and payloads are size-capped.
      safeOn("playerPosition", (data) => {
        if (legacyGuard.limit(socket, "relay", "playerPosition")) return;
        const { code, room, player } = puckMember();
        if (!room || !player) return;
        const body = asObject(data);
        let position = null;
        if (Array.isArray(body.position)) {
          const move = puckAuthority.move(code, socket.id, body.position);
          if (!move.ok) {
            metrics.note("puck_position_rejected_total", { reason: move.reason });
            if ((move.reason === "too_fast" || move.reason === "out_of_bounds") && move.position) {
              socket.emit("positionCorrection", { position: move.position });
            }
            if (move.reason === "too_fast" || move.reason === "out_of_bounds" || move.reason === "bad_position") return;
          } else {
            position = move.position;
          }
        }
        const payload = safeJson({ ...body, playerId: socket.id, ...(position ? { position } : {}) }, 2048);
        if (!payload) return;
        socket.to(`puck:${code}`).volatile.emit("playerMoved", payload);
      });

      safeOn("playerInput", (input) => {
        if (legacyGuard.limit(socket, "relay", "playerInput")) return;
        const { code, room, player } = puckMember();
        if (!room || !player) return;
        const payload = safeJson({ input: asObject(input), playerId: socket.id }, 2048);
        if (!payload) return;
        socket.to(`puck:${code}`).emit("playerInput", payload);
      });

      safeOn("playerDamage", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "playerDamage")) return;
        const { room } = puckMember();
        if (!room) return;
        const body = asObject(payload);
        const targetId = safeId(body.targetId, 64);
        if (!targetId) {
          // Old clients only sent an amount; keep the relay for compatibility.
          nsp.to(`puck:${room.code}`).emit("damageUpdate", {
            playerId: socket.id,
            damage: clampNumber(body.damage, 0, 10000, 0),
          });
          return;
        }
        if (!room.players.has(targetId)) return;
        const hit = puckAuthority.damage(room.code, socket.id, targetId, body.damage);
        if (!hit.ok) {
          metrics.note("puck_damage_rejected_total", { reason: hit.reason });
          if (hit.reason === "target_down" || hit.reason === "attacker_down") {
            socket.emit("damageRejected", { targetId, reason: hit.reason });
          }
          return;
        }
        nsp.to(`puck:${room.code}`).emit("damageUpdate", {
          playerId: socket.id,
          targetId,
          damage: hit.applied,
          hp: hit.hp,
          knockedOut: hit.knockedOut,
        });
        nsp.to(`puck:${room.code}`).emit("playerHealth", { playerId: targetId, hp: hit.hp });
        if (hit.knockedOut) {
          metrics.note("puck_knockouts_total");
          nsp.to(`puck:${room.code}`).emit("knockout", {
            scorerId: socket.id,
            knockedOutId: targetId,
            scores: hit.scores,
          });
        }
      });

      safeOn("playerKnockout", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "playerKnockout")) return;
        const { room } = puckMember();
        if (!room) return;
        const knockedOutId = safeId(asObject(payload).knockedOutId, 64);
        if (!knockedOutId || !room.players.has(knockedOutId)) return;
        const ringOut = puckAuthority.environmentalKnockout(room.code, knockedOutId, socket.id);
        if (!ringOut.ok) {
          metrics.note("puck_knockout_rejected_total", { reason: ringOut.reason });
          return;
        }
        metrics.note("puck_knockouts_total");
        nsp.to(`puck:${room.code}`).emit("knockout", {
          scorerId: socket.id,
          knockedOutId,
          scores: ringOut.scores,
        });
      });

      safeOn("reportStomp", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "reportStomp")) return;
        const { room } = puckMember();
        if (!room) return;
        const body = asObject(payload);
        const targetId = safeId(body.targetId, 64);
        if (!targetId || !room.players.has(targetId)) return;
        const hit = puckAuthority.damage(room.code, socket.id, targetId, body.damage);
        if (!hit.ok) {
          metrics.note("puck_damage_rejected_total", { reason: hit.reason });
          return;
        }
        nsp.to(`puck:${room.code}`).emit("stomp", {
          attackerId: socket.id,
          targetId,
          damage: hit.applied,
          hp: hit.hp,
        });
        nsp.to(`puck:${room.code}`).emit("playerHealth", { playerId: targetId, hp: hit.hp });
      });

      safeOn("powerupCollected", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "powerupCollected")) return;
        const { room } = puckMember();
        const powerupId = safeText(asObject(payload).powerupId, 40);
        if (!room || !powerupId) return;
        nsp.to(`puck:${room.code}`).emit("powerupCollected", { powerupId, playerId: socket.id });
      });

      safeOn("usePowerup", (payload = {}) => {
        if (legacyGuard.limit(socket, "relay", "usePowerup")) return;
        const { room } = puckMember();
        if (!room) return;
        const body = asObject(payload);
        const powerupId = safeText(body.powerupId, 40);
        if (!powerupId) return;
        const position = safeJson(Array.isArray(body.targetPosition) ? clampVec3(body.targetPosition, 10000) : asObject(body.targetPosition), 512);
        if (!position) return;
        nsp.to(`puck:${room.code}`).emit("powerupUsed", { playerId: socket.id, powerupId, position });
      });

      safeOn("reportGameEnd", (payload = {}) => {
        if (legacyGuard.limit(socket, "default", "reportGameEnd")) return;
        const { room } = puckMember();
        if (!room) return;
        const body = asObject(payload);
        const winnerId = safeId(body.winnerId, 64);
        const scores = Object.create(null);
        for (const [rawId, rawScore] of Object.entries(asObject(body.scores)).slice(0, LEGACY_CAPS.maxPuckPlayers + 2)) {
          const id = safeId(rawId, 64);
          if (!id || (!room.players.has(id) && !room.spectators.has(id))) continue;
          scores[id] = clampNumber(rawScore, 0, 1e6, 0);
        }
        const honors = safeJson(body.stats, 2048) || {};
        const snap = puckAuthority.snapshot(room.code);
        const serverWinner = puckAuthority.winner(room.code);
        nsp.to(`puck:${room.code}`).emit("gameOver", {
          winnerId: serverWinner || (room.players.has(winnerId) ? winnerId : ""),
          scores: { ...scores, ...snap.scores },
          honors: { ...honors, server: { damage: snap.damage, eliminations: snap.eliminations } },
          authoritative: Boolean(serverWinner || Object.keys(snap.scores).length),
        });
      });

      safeOn("requestRematch", () => {
        if (legacyGuard.limit(socket, "room", "requestRematch")) return;
        const { room } = puckMember();
        if (room) {
          puckAuthority.reset(room.code, [...room.players.keys()]);
          for (const id of room.players.keys()) {
            nsp.to(`puck:${room.code}`).emit("playerHealth", { playerId: id, hp: PUCK_LIMITS.maxHp, respawned: true });
          }
          nsp.to(`puck:${room.code}`).emit("gameStart", { players: puckPlayersList(room), selectedMap: room.selectedMap, seed: Date.now(), mode: room.mode });
        }
      });

      safeOn("registerPresence", (payload = {}) => {
        if (legacyGuard.limit(socket, "presence", "registerPresence")) return;
        const body = asObject(payload);
        if (!safeId(body.uid, 64) && !safeEmail(body.email) && !socket.data.puckUid) return;
        const user = puckUserFor(body.email, body.uid);
        if (!user) return;
        user.online_status = "online";
        user.last_seen = new Date().toISOString();
        saveState();
      });

      safeOn("getQuests", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "presence", "getQuests", cb)) return;
        const user = puckUserFor(asObject(payload).email);
        if (!user) return cb?.({ success: false, error: "unavailable" });
        cb?.({ success: true, quests: user.daily_quests || DEFAULT_QUESTS });
      });

      safeOn("trackGameplayStat", (payload = {}) => {
        if (legacyGuard.limit(socket, "economy", "trackGameplayStat")) return;
        const body = asObject(payload);
        const statType = String(body.statType || "");
        if (!["dash", "powerup", "knockout"].includes(statType)) return;
        const user = puckUserFor(body.email);
        if (!user) return;
        let changed = false;
        let zoinsGained = 0;
        user.daily_quests = (user.daily_quests || DEFAULT_QUESTS).map((q) => {
          if (q.completed) return q;
          if ((statType === "dash" && q.id === "dash_20") || (statType === "powerup" && q.id === "power_10") || (statType === "knockout" && q.id === "ko_5")) {
            q.progress += 1;
            changed = true;
            if (q.progress >= q.goal) {
              q.completed = true;
              user.zoins = (user.zoins || 0) + q.reward;
              zoinsGained += q.reward;
            }
          }
          return q;
        });
        if (changed) {
          saveState();
          socket.emit("questsUpdated", { quests: user.daily_quests, zoinsGained });
        }
      });

      safeOn("getLeaderboard", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "presence", "getLeaderboard", cb)) return;
        const requested = String(asObject(payload).category || "rankPoints");
        const category = LEADERBOARD_CATEGORIES.has(requested) ? requested : "rankPoints";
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

      safeOn("sendChatMessage", (payload = {}) => {
        if (legacyGuard.limit(socket, "chat", "sendChatMessage")) return;
        const body = asObject(payload);
        const text = safeText(body.message, 150);
        if (!text) return;
        const msg = {
          id: `c_${Date.now()}`,
          uid: safeId(body.uid, 64) || null,
          username: safeText(body.username, 24) || "Player",
          skinTier: Math.trunc(clampNumber(body.skinTier, 0, 10, 0)),
          message: text,
          timestamp: Date.now(),
        };
        puckChat.push(msg);
        if (puckChat.length > LEGACY_CAPS.maxChatHistory) puckChat.shift();
        nsp.emit("chatMessage", msg);
      });

      safeOn("getChatHistory", (cb) => cb?.({ history: puckChat.slice(-LEGACY_CAPS.maxChatHistory) }));

      safeOn("purchaseShopItem", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "economy", "purchaseShopItem", cb)) return;
        const user = puckUserFor();
        if (!user) return cb?.({ success: false, error: "unavailable" });
        const itemId = Math.trunc(clampNumber(asObject(payload).itemId, 0, 1e9, 0));
        const item = DEFAULT_SHOP.find((i) => i.id === itemId);
        if (!item) return cb?.({ success: false, error: "Item not found" });
        if ((user.zoins || 0) < item.cost) return cb?.({ success: false, error: "Insufficient Zoins" });
        user.zoins -= item.cost;
        user.icons = [...(user.icons || []), { id: item.id, name: item.name, xp: 0, level: 1, unlockedAt: Date.now() }];
        saveState();
        socket.emit("inventoryUpdate", user);
        cb?.({ success: true });
      });

      safeOn("craft_item", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "economy", "craft_item", cb)) return;
        const user = puckUserFor();
        if (!user) return cb?.({ success: false, error: "unavailable" });
        const recipeId = safeText(asObject(payload).recipeId, 32);
        const recipe = CRAFT_RECIPES[recipeId];
        if (!recipe) return cb?.({ success: false, error: "Unknown recipe" });
        if ((user.zoins || 0) < (recipe.cost || 0)) return cb?.({ success: false, error: "Insufficient Zoins" });
        user.zoins -= recipe.cost || 0;
        if (recipe.zoinsOut) user.zoins += recipe.zoinsOut;
        const reward = recipe.zoinsOut ? `+${recipe.zoinsOut} Zoins` : `Forged ${recipe.name}!`;
        saveState();
        socket.emit("inventoryUpdate", user);
        cb?.({ success: true, reward });
      });

      safeOn("claim_pro_reward", (cb) => {
        if (legacyGuard.limit(socket, "economy", "claim_pro_reward", cb)) return;
        const user = puckUserFor();
        if (!user) return cb?.({ success: false, error: "unavailable" });
        const now = Date.now();
        if (user.last_pro_reward && now - user.last_pro_reward < PRO_REWARD_COOLDOWN_MS) {
          return cb?.({ success: false, error: "Already claimed", nextAt: user.last_pro_reward + PRO_REWARD_COOLDOWN_MS });
        }
        user.zoins = (user.zoins || 0) + 1000;
        user.last_pro_reward = now;
        saveState();
        socket.emit("inventoryUpdate", user);
        cb?.({ success: true, reward: "Claimed 1,000 Zoins!" });
      });

      // ================= MYAINOW SHARED EVOLVING AI =================
      safeOn("profile:set", (payload = {}) => {
        if (legacyGuard.limit(socket, "presence", "profile:set")) return;
        const body = asObject(payload);
        const name = safeText(body.name, 24);
        if (name) socket.data.myaiProfile = { name, color: safeColor(body.color, "#a855f7") };
      });

      safeOn("chat:send", async (payload = {}, cb) => {
        const body = asObject(payload);
        const trimmed = safeText(body.text, 500);
        if (!trimmed) return cb?.({ ok: false, error: "Empty message" });
        if (legacyGuard.limit(socket, "llm", "chat:send", cb, "ok")) return;
        const m = ensureMyAIState(state);
        const userMsg = {
          id: `m_${Date.now()}`,
          role: "user",
          name: safeText(body.name, 24) || "Explorer",
          avatar: safeText(body.avatar, 8) || "🧠",
          color: safeColor(body.color, "#38bdf8"),
          text: trimmed,
          at: Date.now(),
        };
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
          const fallbackMsg = { id: `sys_${Date.now()}`, role: "system", name: "SwarmConnect", avatar: "⚡", color: "#f59e0b", text: `Model busy (${String(err?.message || "provider error").slice(0, 120)}). Try again shortly.`, at: Date.now() };
          nsp.emit("system:message", fallbackMsg);
        } finally {
          nsp.emit("ai:typing", { typing: false });
        }
      });

      safeOn("contribute", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "economy", "contribute", cb, "ok")) return;
        const body = asObject(payload);
        const contribution = asObject(body.contribution);
        if (!safeJson(contribution, 2048)) return cb?.({ ok: false, error: "Contribution too large" });
        const kind = ["memory", "personality", "training"].includes(body.kind) ? body.kind : "memory";
        const editorName = safeText(body.name, 24) || socket.data.myaiProfile?.name || "Contributor";
        const editorColor = safeColor(body.color, socket.data.myaiProfile?.color || "#a855f7");
        const summary = safeText(contribution.text || contribution.label || contribution.trait, 80) || "Shared evolution";
        const m = ensureMyAIState(state);
        const checkpoint = {
          id: `cp_${Date.now()}`,
          at: Date.now(),
          editorName,
          editKind: kind,
          summary,
          snapshot: JSON.parse(JSON.stringify(m.model)),
        };
        m.checkpoints.unshift(checkpoint);
        m.checkpoints = m.checkpoints.slice(0, 20);
        m.model.generation = (m.model.generation || 1) + 1;

        if (kind === "memory") {
          const text = safeText(contribution.text, 280);
          if (text) {
            m.model.memories.unshift({ id: `mem_${Date.now()}`, text, at: Date.now(), by: editorName });
            m.model.memories = m.model.memories.slice(0, 40);
          }
        } else if (kind === "personality") {
          const traitLabel = contribution.random
            ? ["Socratic", "Cosmic Humor", "Ultra-Concise", "Systems Architect"][Math.floor(Math.random() * 4)]
            : safeText(contribution.trait, 60) || "Adaptive";
          m.model.personality.unshift({ label: traitLabel, strength: clampNumber(contribution.strength, 0, 1, 0.75) });
          m.model.personality = m.model.personality.slice(0, 12);
        } else if (contribution.label) {
          m.knowledge.unshift({ id: `k_${Date.now()}`, content: safeText(contribution.preview || contribution.label, 300), source: editorName, at: Date.now(), by: editorName });
          m.knowledge = m.knowledge.slice(0, 40);
        }

        const lora = {
          id: `lora_${Date.now()}`,
          kind,
          title: safeText(summary, 50),
          payload: contribution,
          status: "active",
          createdBy: editorName,
          createdColor: editorColor,
          createdAt: Date.now(),
          strength: clampNumber(contribution.strength, 0, 1, 0.75),
        };
        m.loras.unshift(lora);
        m.loras = m.loras.slice(0, 60);
        m.model.loraCount = m.loras.length;
        saveState();

        nsp.emit("lora:update", lora);
        emitMyAISnapshot(nsp);
        cb?.({ ok: true });
      });

      safeOn("checkpoint:revert", (payload = {}, cb) => {
        if (legacyGuard.limit(socket, "economy", "checkpoint:revert", cb, "ok")) return;
        const body = asObject(payload);
        const id = safeId(body.id, 64);
        const name = safeText(body.name, 24);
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
      safeOn("request_match", (payload = {}) => {
        if (legacyGuard.limit(socket, "room", "request_match")) return;
        if (raidRooms.size >= LEGACY_CAPS.maxRaidRooms) {
          socket.emit("matchmaking_status", { status: "busy" });
          return;
        }
        const clean = safeJson(asObject(payload), 2048);
        if (!clean) return;
        if (raidQueue.size > 500) raidQueue.delete(raidQueue.keys().next().value);
        raidQueue.set(socket.id, { socket, data: clean });
        socket.emit("matchmaking_status", { status: "searching" });
        for (const [otherId, other] of raidQueue.entries()) {
          if (otherId !== socket.id && other.socket.connected) {
            raidQueue.delete(otherId);
            raidQueue.delete(socket.id);
            const roomId = `RB-${genCode(4)}`;
            raidRooms.set(roomId, { id: roomId, players: [otherId, socket.id] });
            other.socket.join(`rb:${roomId}`);
            socket.join(`rb:${roomId}`);
            other.socket.data.raidRoom = roomId;
            socket.data.raidRoom = roomId;
            nsp.to(`rb:${roomId}`).emit("match_found", { roomId, players: [otherId, socket.id] });
            return;
          }
        }
      });
      safeOn("cancel_match", () => raidQueue.delete(socket.id));
      safeOn("join_match", (payload = {}) => {
        if (legacyGuard.limit(socket, "room", "join_match")) return;
        const body = asObject(payload);
        const roomId = safeId(body.roomId, 16);
        const room = roomId ? raidRooms.get(roomId) : null;
        if (!room) return;
        if (socket.data.raidRoom && socket.data.raidRoom !== roomId) leaveRaidRoom();
        socket.join(`rb:${roomId}`);
        socket.data.raidRoom = roomId;
        if (!room.players.includes(socket.id)) room.players.push(socket.id);
        nsp.to(`rb:${roomId}`).emit("player_joined", { playerId: socket.id, faction: safeText(body.faction, 16) || "Attacker" });
      });
      safeOn("launch_ball", (data = {}) => {
        if (legacyGuard.limit(socket, "relay", "launch_ball")) return;
        const rid = raidRoomFor();
        const payload = safeJson(asObject(data), 2048);
        if (!rid || !payload) return;
        socket.to(`rb:${rid}`).emit("ball_launched", payload);
      });
      safeOn("sync_snapshot", (data = {}) => {
        if (legacyGuard.limit(socket, "relay", "sync_snapshot")) return;
        const rid = raidRoomFor();
        const payload = safeJson(asObject(data), 16 * 1024);
        if (!rid || !payload) return;
        socket.to(`rb:${rid}`).volatile.emit("snapshot_sync", payload);
      });
      safeOn("place_spirit_trap", (data = {}) => {
        if (legacyGuard.limit(socket, "relay", "place_spirit_trap")) return;
        const rid = raidRoomFor();
        const payload = safeJson(asObject(data), 1024);
        if (!rid || !payload) return;
        nsp.to(`rb:${rid}`).emit("spirit_trap_placed", { ...payload, playerId: socket.id });
      });
      safeOn("trigger_spirit_trap", (data = {}) => {
        if (legacyGuard.limit(socket, "relay", "trigger_spirit_trap")) return;
        const rid = raidRoomFor();
        const payload = safeJson(asObject(data), 1024);
        if (!rid || !payload) return;
        nsp.to(`rb:${rid}`).emit("spirit_trap_triggered", { ...payload, playerId: socket.id });
      });
      safeOn("trigger_emote", (data = {}) => {
        if (legacyGuard.limit(socket, "chat", "trigger_emote")) return;
        const rid = raidRoomFor();
        const payload = safeJson(asObject(data), 512);
        if (!rid || !payload) return;
        nsp.to(`rb:${rid}`).emit("emote_triggered", { ...payload, playerId: socket.id });
      });

      // ================= GAMEWITHFAM + ANXIETY + HERCULES =================
      safeOn("request_public_rooms", () => {
        socket.emit("public_rooms_update", Array.from(famRooms.values()).filter((r) => r.isPublic));
      });
      safeOn("get_ai_providers", () => {
        socket.emit("ai_providers", ["swarmconnect", "groq", "mistral", "nvidia"]);
      });
      safeOn("generate_ai_game", async (payload = {}) => {
        if (legacyGuard.limit(socket, "llm", "generate_ai_game")) return;
        const prompt = safeText(asObject(payload).prompt, 500);
        try {
          const llm = await callLiteLLM({
            taskType: "creative",
            messages: [
              { role: "system", content: "Create a party game as ONLY JSON: {\"name\":\"...\",\"description\":\"...\",\"rules\":[\"...\"],\"rounds\":[{\"prompt\":\"...\",\"type\":\"TRIVIA\"}],\"timer\":45}" },
              { role: "user", content: prompt || "Fast sci-fi party quiz" },
            ],
            max_tokens: 700,
          });
          const m = llm.content.match(/\{[\s\S]*\}/);
          const game = JSON.parse(m ? m[0] : llm.content);
          socket.emit("ai_game_generated", { ok: true, game });
        } catch (err) {
          socket.emit("ai_game_error", { error: String(err?.message || "generation failed").slice(0, 120) });
        }
      });
      safeOn("save_api_key", (payload = {}) => {
        if (legacyGuard.limit(socket, "economy", "save_api_key")) return;
        const body = asObject(payload);
        const owner = safeText(body.userId, 64).replace(/[^A-Za-z0-9_-]/g, "") || "anon";
        const provider = safeText(body.provider, 32).replace(/[^A-Za-z0-9_-]/g, "") || "swarmconnect";
        const key = safeText(body.apiKey, 256) || "managed";
        if (!gwfKeys.has(`${owner}:${provider}`) && gwfKeys.size >= LEGACY_CAPS.maxApiKeyEntries) {
          const oldest = gwfKeys.keys().next().value;
          if (oldest) gwfKeys.delete(oldest);
        }
        gwfKeys.set(`${owner}:${provider}`, key);
        socket.emit("api_keys_saved", { ok: true });
      });
      safeOn("get_api_keys", (payload = {}) => {
        if (legacyGuard.limit(socket, "presence", "get_api_keys")) return;
        const owner = safeText(asObject(payload).userId, 64).replace(/[^A-Za-z0-9_-]/g, "") || "anon";
        const list = [];
        for (const k of gwfKeys.keys()) if (k.startsWith(`${owner}:`)) list.push({ provider: k.split(":")[1], configured: true });
        if (!list.length) list.push({ provider: "swarmconnect", configured: true });
        socket.emit("api_keys_list", list);
      });
      safeOn("validate_api_key", () => socket.emit("api_key_valid", { valid: true, provider: "swarmconnect" }));
      safeOn("request_analytics", () => {
        if (legacyGuard.limit(socket, "presence", "request_analytics")) return;
        socket.emit("analytics_data", { activeRooms: famRooms.size, onlinePlayers: nsp.sockets.size });
      });
      safeOn("join_room", (payload = {}) => {
        const ctx = typeof payload === "string" ? safeText(payload, 32) : safeText(asObject(payload).ctx, 32);
        socket.join(`anx:${ctx === "around_people" ? "around_people" : "alone"}`);
      });

      safeOn("hercules:start", async (payload = {}) => {
        if (legacyGuard.limit(socket, "llm", "hercules:start")) return;
        const prompt = safeText(asObject(payload).prompt, 2000);
        try {
          const llm = await callLiteLLM({ taskType: "reasoning", messages: [{ role: "user", content: prompt || "Initialize autonomous agent plan" }], max_tokens: 700 });
          socket.emit("hercules:output", { content: llm.content, model: llm.model });
        } catch (err) {
          socket.emit("hercules:output", { error: String(err?.message || "provider error").slice(0, 120) });
        }
      });
      safeOn("hercules:chat", async (payload = {}) => {
        if (legacyGuard.limit(socket, "llm", "hercules:chat")) return;
        const content = safeText(asObject(payload).content, 2000);
        try {
          const llm = await callLiteLLM({ taskType: "reasoning", messages: [{ role: "user", content }], max_tokens: 700 });
          socket.emit("hercules:output", { content: llm.content, model: llm.model });
        } catch (err) {
          socket.emit("hercules:output", { error: String(err?.message || "provider error").slice(0, 120) });
        }
      });
      // No await without a catch here: an unhandled rejection used to be able
      // to take the whole server process down when the provider was failing.
      safeOn("llm_test", async (payload = {}) => {
        if (legacyGuard.limit(socket, "llm", "llm_test")) return;
        const prompt = safeText(asObject(payload).prompt, 500) || "Ping";
        try {
          const llm = await callLiteLLM({ taskType: "fast", messages: [{ role: "user", content: prompt }], max_tokens: 200 });
          socket.emit("llm_test_result", { ok: true, content: llm.content, model: llm.model });
        } catch (err) {
          socket.emit("llm_test_result", { ok: false, error: String(err?.message || "provider error").slice(0, 120) });
        }
      });

      safeOn("disconnect", () => {
        stickLeave();
        puckQueue.delete(socket.id);
        raidQueue.delete(socket.id);
        stickCoopWaiters.delete(socket.id);
        leaveFamRoom();
        leaveRaidRoom();
        leavePuckRoom();
        const remCount = nsp.sockets instanceof Map ? nsp.sockets.size : (nsp.sockets?.sockets?.size ?? 0);
        nsp.emit("presence", { onlineCount: remCount });
      });
    });
  }

  // ================= GENERIC MP (/mp) — one-click rooms for every game =================
  // Contract: COORDINATION-VNEXT.md. Client lib: assets/wonder-mp.js (window.WonderMP).
  // The hardened hub (validation, per-socket rate limits, host-only state, room
  // GC, reconnect grace) lives in mp.mjs and is covered by test/mp.test.mjs.
  // PR #14 env knobs (defaults unchanged): shorten the reconnect hold / sweep
  // in tests or ops without a code change. Invalid values fall back to defaults.
  const mpLimits = { ...MP_LIMITS };
  const holdMs = Number(process.env.MP_RECONNECT_HOLD_MS);
  if (Number.isFinite(holdMs) && holdMs > 0) mpLimits.reconnectGraceMs = Math.trunc(holdMs);
  const sweepMs = Number(process.env.MP_SWEEP_MS);
  if (Number.isFinite(sweepMs) && sweepMs > 0) mpLimits.sweepIntervalMs = Math.trunc(sweepMs);
  const mpHub = createMpHub({ nsp: io.of("/mp"), limits: mpLimits });
  mpHubRef = mpHub;
  // Public lobby listing for hub/lobby pages (also served as REST in server.mjs).
  globalThis.__wonderMpRooms = mpHub.rooms;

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
      // Same browser-origin policy as socket.io; /ws is telemetry-only but a
      // drive-by page still shouldn't be able to park connections here.
      if (!isAllowedOrigin(req.headers.origin, originPolicy)) {
        mpHubRef?.noteRejectedOrigin(req.headers.origin);
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    }
    // /socket.io/* upgrades are handled automatically by SocketIOServer
  });

  return {
    io,
    wss,
    mp: mpHub,
    getRoomCount: () => stickRooms.size + puckRooms.size + raidRooms.size + famRooms.size + mpHub.stats().rooms,
    getConnectionCount: () => [...connectionsByIp.values()].reduce((n, c) => n + c, 0),
    getPuckStats: () => [...puckAuthorities.values()].reduce(
      (acc, authority) => {
        const s = authority.stats();
        return { rooms: acc.rooms + s.rooms, players: acc.players + s.players };
      },
      { rooms: 0, players: 0 },
    ),
  };
}
