/* MP server core — the shared `/mp` namespace.
 *
 * Contract (COORDINATION-VNEXT.md): mp:create / mp:join / mp:leave / mp:ready /
 * mp:state / mp:status / mp:msg / mp:ping. No bundled client library ships with the site.
 *
 * Browser clients are untrusted. This module is the single place that decides
 * what a room accepts:
 *   - every event is rate limited per socket (token bucket, cost per event)
 *   - every payload is bounded (state 32 KB, game message 8 KB, meta 2 KB)
 *   - names/codes/status are sanitized and validated
 *   - mp:state and mp:status are host-authoritative
 *   - rooms are capped per game and globally; empty rooms and ghost slots are
 *     reclaimed by a sweep (a short grace keeps reconnect-with-token working)
 *
 * The hub is transport-injected (`nsp`) so tests can run it against a real
 * socket.io server without the rest of the API.
 */
import crypto from "node:crypto";
import { note } from "./metrics.mjs";

export const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const MP_LIMITS = Object.freeze({
  maxRooms: 200,
  maxRoomsPerGame: 60,
  maxStateBytes: 32 * 1024,
  maxMessageBytes: 8 * 1024,
  maxMetaBytes: 2 * 1024,
  maxNameLength: 20,
  maxGhostsPerRoom: 8,
  reconnectGraceMs: 30_000,
  hostGraceMs: 0,
  sweepIntervalMs: 5_000,
  rateCapacity: 48,
  rateRefillPerSec: 24,
});

// Token cost per event. Expensive room mutations are throttled harder than relays.
const EVENT_COST = Object.freeze({
  "mp:create": 8,
  "mp:join": 6,
  "mp:leave": 1,
  "mp:ready": 2,
  "mp:status": 2,
  "mp:state": 3,
  "mp:msg": 1,
  "mp:ping": 1,
});

export function byteSize(value) {
  if (value === undefined || value === null) return 0;
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? Buffer.byteLength(text, "utf8") : Infinity;
  } catch {
    return Infinity;
  }
}

export function sanitizeName(value, fallback = "Player", maxLength = MP_LIMITS.maxNameLength) {
  const clean = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
  if (clean) return clean;
  return fallback ? String(fallback).slice(0, maxLength) : "";
}

export function normalizeGame(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 32);
}

/** Returns "" when absent, null when invalid. */
export function normalizeCode(value) {
  const code = String(value ?? "").trim().toUpperCase();
  if (!code) return "";
  if (code.length < 4 || code.length > 8) return null;
  // Lookups accept any letter/digit code so a mistyped invite says not_found;
  // generated codes still avoid ambiguous characters (ROOM_ALPHABET).
  if (!/^[A-Z0-9]+$/.test(code)) return null;
  return code;
}

// Room statuses a host may publish (PR #14 allowlist). Anything else is
// ignored rather than coerced to "open", so a garbage status mid-game can
// never make a playing room quick-joinable again.
export const MP_STATUS_ALLOW = new Set(["open", "playing", "closed", "lobby", "waiting", "in-game"]);

export function normalizeMaxPlayers(value) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return 4;
  return Math.min(8, Math.max(2, n));
}

export function genRoomCode(length = 4) {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  return out;
}

function cleanToken(value) {
  const token = String(value ?? "").trim();
  return token && token.length <= 128 && /^[A-Za-z0-9_-]+$/.test(token) ? token : "";
}

function cleanPlayerId(value) {
  const id = String(value ?? "").trim();
  return id && id.length <= 64 && /^[A-Za-z0-9_-]+$/.test(id) ? id : "";
}

/**
 * Origin policy for socket.io connections. Native clients send no Origin;
 * browsers must come from the Pages site, a local dev server, the VPS itself,
 * or a sandbox preview. Override with MP_ALLOWED_ORIGINS / MP_ALLOW_ANY_ORIGIN=1.
 */
export function isAllowedOrigin(origin, { allowedOrigins = new Set(), allowAny = false } = {}) {
  if (allowAny) return true;
  if (!origin) return true; // non-browser client
  if (origin === "null") return true; // file:// and sandboxed iframes
  if (allowedOrigins.has(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return false;
    // GitHub Pages (canonical) + the zero-domain API host + ephemeral previews.
    if (url.hostname === "yaegerbomb42.github.io") return true;
    if (url.hostname === "147-224-158-118.sslip.io") return true;
    if (url.hostname.endsWith(".e2b.app")) return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * Create and wire the `/mp` namespace.
 * @param {object} opts
 * @param {import("socket.io").Namespace} opts.nsp
 * @param {() => number} [opts.now] injectable clock (tests use fake time)
 * @param {typeof MP_LIMITS} [opts.limits]
 */
export function createMpHub({ nsp, now = () => Date.now(), limits = MP_LIMITS, log = console } = {}) {
  if (!nsp || typeof nsp.on !== "function") throw new Error("createMpHub requires a socket.io Namespace");
  const rooms = new Map(); // `${game}:${code}` -> room
  const roomOf = new Map(); // socket.id -> room key
  const warnedOrigins = new Set();

  const keyOf = (room) => `${room.game}:${room.code}`;
  const channelOf = (room) => `mp:${room.game}:${room.code}`;
  const connectedPlayers = (room) => room.players.filter((p) => p.connected);

  function publicRoom(room) {
    return {
      code: room.code,
      game: room.game,
      maxPlayers: room.maxPlayers,
      status: room.status,
      hostId: room.hostId,
      meta: room.meta ?? null,
      createdAt: room.createdAt,
      stateAt: room.stateAt || null,
      players: room.players.map((p) => ({
        id: p.id,
        slot: p.slot,
        name: p.name,
        host: p.id === room.hostId,
        ready: Boolean(p.ready),
        connected: p.connected,
      })),
    };
  }

  function emitRoom(room) {
    nsp.to(channelOf(room)).emit("mp:room", publicRoom(room));
  }

  function findRoom(game, code) {
    if (game) return rooms.get(`${game}:${code}`) || null;
    for (const room of rooms.values()) if (room.code === code) return room;
    return null;
  }

  function countGame(game) {
    let n = 0;
    for (const room of rooms.values()) if (room.game === game) n++;
    return n;
  }

  function deleteRoom(room, reason) {
    const key = keyOf(room);
    nsp.to(channelOf(room)).emit("mp:closed", { code: room.code, game: room.game, reason });
    rooms.delete(key);
    for (const p of room.players) {
      if (p.socketId) {
        roomOf.delete(p.socketId);
        nsp.sockets.get(p.socketId)?.leave(channelOf(room));
        p.socketId = null;
      }
    }
  }

  function nextSlot(room) {
    const used = new Set(room.players.map((p) => p.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    return slot;
  }

  function pruneGhosts(room, at) {
    const before = room.players.length;
    const ghosts = room.players
      .filter((p) => !p.connected)
      .sort((a, b) => (a.disconnectedAt || 0) - (b.disconnectedAt || 0));
    let removals = ghosts.filter((p) => p.disconnectedAt && at - p.disconnectedAt >= limits.reconnectGraceMs);
    // Hard cap: a malicious client can otherwise keep parking ghost slots.
    const remainingGhosts = ghosts.length - removals.length;
    if (remainingGhosts > limits.maxGhostsPerRoom) {
      removals = removals.concat(ghosts.slice(removals.length, removals.length + (remainingGhosts - limits.maxGhostsPerRoom)));
    }
    for (const p of removals) {
      room.players = room.players.filter((x) => x !== p);
      if (room.formerHostId === p.id) { room.formerHostId = null; room.formerHostUntil = 0; }
      if (p.socketId) roomOf.delete(p.socketId);
      if (room.hostId === p.id && !room.players.some((x) => x.id === room.hostId)) room.hostId = null;
    }
    return room.players.length !== before;
  }

  function promoteHost(room) {
    const current = room.players.find((p) => p.id === room.hostId);
    if (current && current.connected) return false;
    const next = connectedPlayers(room)[0];
    if (!next) return false;
    room.hostId = next.id;
    room.hostDisconnectedAt = null;
    nsp.to(channelOf(room)).emit("mp:host-left", { code: room.code, newHostId: next.id });
    return true;
  }

  function createRoom(game, maxPlayers, meta) {
    let code = "";
    for (let i = 0; i < 64 && !code; i++) {
      const candidate = genRoomCode(i < 48 ? 4 : 5);
      if (!rooms.has(`${game}:${candidate}`)) code = candidate;
    }
    if (!code) code = genRoomCode(6);
    const room = {
      code,
      game,
      maxPlayers,
      status: "open",
      hostId: null,
      players: [],
      state: null,
      stateAt: null,
      meta: meta ?? null,
      createdAt: now(),
      lastActivity: now(),
      emptySince: null,
      hostDisconnectedAt: null,
      formerHostId: null, // host who dropped (not left); reclaim within grace restores the crown
      formerHostUntil: 0,
    };
    rooms.set(keyOf(room), room);
    return room;
  }

  function addPlayer(room, socket, name) {
    pruneGhosts(room, now());
    // Bound total slots: live players plus a grace reserve for reconnects.
    while (room.players.length >= room.maxPlayers + limits.maxGhostsPerRoom) {
      const victim = room.players.find((p) => !p.connected);
      if (!victim) break;
      room.players = room.players.filter((p) => p !== victim);
      if (victim.socketId) roomOf.delete(victim.socketId);
    }
    const player = {
      id: crypto.randomUUID().slice(0, 12),
      token: crypto.randomBytes(12).toString("base64url"),
      slot: nextSlot(room),
      name: sanitizeName(name, `Player ${room.players.length + 1}`),
      ready: false,
      connected: true,
      socketId: socket.id,
      joinedAt: now(),
      disconnectedAt: null,
    };
    room.players.push(player);
    return player;
  }

  function enterRoom(room, player, socket, ack) {
    // Commit the switch only once admission has succeeded: a rejected join to a
    // full/unknown room must leave the player in their original room.
    const target = keyOf(room);
    const current = roomOf.get(socket.id);
    if (current && current !== target) leaveRoom(socket, { explicit: true });
    // A room can be auto-created by mp:join (quick join with nothing open);
    // the first player to enter always owns an unowned room. A room whose host
    // seat is vacant (disconnected) also hands ownership to the newcomer.
    const host = room.players.find((p) => p.id === room.hostId);
    if (!room.hostId || !host || !host.connected) room.hostId = player.id;
    roomOf.set(socket.id, keyOf(room));
    socket.data.mpPlayerId = player.id;
    socket.join(channelOf(room));
    room.lastActivity = now();
    room.emptySince = null;
    const pub = publicRoom(room);
    if (typeof ack === "function") {
      ack({
        ok: true,
        code: room.code,
        game: room.game,
        playerId: player.id,
        token: player.token,
        slot: player.slot,
        room: pub,
        state: room.state ?? null,
      });
    } else if (room.state != null) {
      // Clients that join without an ack callback still need the snapshot.
      socket.emit("mp:state", { state: room.state, from: room.hostId });
    }
    emitRoom(room);
  }

  function roomForSocket(socket) {
    const key = roomOf.get(socket.id);
    return key ? rooms.get(key) || null : null;
  }

  function activePlayer(room, socket) {
    return room.players.find((p) => p.socketId === socket.id && p.connected) || null;
  }

  function leaveRoom(socket, { explicit = false } = {}) {
    const key = roomOf.get(socket.id);
    roomOf.delete(socket.id);
    socket.data.mpPlayerId = null;
    if (!key) return null;
    const room = rooms.get(key);
    if (!room) return null;
    const me = room.players.find((p) => p.socketId === socket.id);
    socket.leave(channelOf(room));
    if (me) {
      if (explicit) {
        room.players = room.players.filter((p) => p !== me);
      } else {
        me.connected = false;
        me.socketId = null;
        me.disconnectedAt = now();
      }
    }
    room.lastActivity = now();
    if (me && room.hostId === me.id) {
      // Promote straight away so the room keeps a live authority while the
      // old host's slot is held for reconnect. `promoteHost` emits mp:host-left.
      // A transport drop (not an explicit leave) also records the former host:
      // reclaiming inside the grace window restores their crown (PR #14's
      // held-host intent) without leaving the room authority-less meanwhile.
      if (!explicit) {
        room.formerHostId = me.id;
        room.formerHostUntil = now() + limits.reconnectGraceMs;
      } else if (room.formerHostId === me.id) {
        room.formerHostId = null;
        room.formerHostUntil = 0;
      }
      room.hostDisconnectedAt = null;
      promoteHost(room);
      if (room.players.every((p) => p.id !== room.hostId)) room.hostId = null;
    }
    if (connectedPlayers(room).length === 0) {
      if (explicit) {
        deleteRoom(room, "empty");
        return null;
      }
      room.emptySince = room.emptySince || now();
      return room;
    }
    if (!room.hostId) promoteHost(room);
    emitRoom(room);
    return room;
  }

  function sweep(at = now()) {
    for (const [key, room] of [...rooms]) {
      if (!rooms.has(key)) continue;
      let changed = pruneGhosts(room, at);
      if (room.players.length === 0) {
        deleteRoom(room, "expired");
        continue;
      }
      const host = room.players.find((p) => p.id === room.hostId);
      if ((!host || !host.connected) && connectedPlayers(room).length > 0) {
        const since = room.hostDisconnectedAt || room.lastActivity || at;
        if (!host || at - since >= limits.hostGraceMs) {
          if (promoteHost(room)) changed = true;
          room.hostDisconnectedAt = null;
        }
      }
      if (connectedPlayers(room).length === 0) {
        room.emptySince = room.emptySince || at;
        if (at - room.emptySince >= limits.reconnectGraceMs) {
          deleteRoom(room, "expired");
          continue;
        }
      } else {
        room.emptySince = null;
      }
      if (changed) emitRoom(room);
    }
  }

  function takeToken(socket, event) {
    const bucket = socket.data.mpRate || (socket.data.mpRate = { tokens: limits.rateCapacity, last: now(), warnedAt: 0 });
    const at = now();
    const elapsed = Math.max(0, at - bucket.last) / 1000;
    bucket.last = at;
    bucket.tokens = Math.min(limits.rateCapacity, bucket.tokens + elapsed * limits.rateRefillPerSec);
    const cost = EVENT_COST[event] ?? 1;
    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return true;
    }
    return false;
  }

  function guard(handler) {
    return (...args) => {
      try {
        handler(...args);
      } catch (err) {
        log?.error?.("[mp] handler failed", err);
      }
    };
  }

  nsp.on("connection", (socket) => {
    socket.data.mpRate = { tokens: limits.rateCapacity, last: now(), warnedAt: 0 };

    const reject = (ack, error, message) => {
      if (typeof ack === "function") ack({ ok: false, error, message });
    };

    const throttle = (ack, event) => {
      if (takeToken(socket, event)) return false;
      const bucket = socket.data.mpRate;
      const at = now();
      if (at - bucket.warnedAt > 2000) {
        bucket.warnedAt = at;
        socket.emit("mp:error", { code: "rate_limited", event, message: "Too many messages." });
      }
      note("mp_rate_limited_total");
      reject(ack, "rate_limited", "Too many messages. Slow down.");
      return true;
    };

    const badPayload = (ack, code, message) => {
      socket.emit("mp:error", { code, message });
      reject(ack, code, message);
    };

    socket.on("mp:create", guard((req = {}, ack) => {
      if (throttle(ack, "mp:create")) return;
      req = req && typeof req === "object" ? req : {};
      const game = normalizeGame(req.game) || "game";
      const metaBytes = byteSize(req.meta);
      if (metaBytes > limits.maxMetaBytes) return badPayload(ack, "meta_too_large", "Room metadata is too large.");
      if (rooms.size >= limits.maxRooms || countGame(game) >= limits.maxRoomsPerGame) {
        return reject(ack, "busy", "Multiplayer is at capacity right now. Try again shortly.");
      }
      // A socket owns at most one room; enterRoom leaves the previous one.
      const room = createRoom(game, normalizeMaxPlayers(req.maxPlayers), req.meta);
      const player = addPlayer(room, socket, req.name);
      room.hostId = player.id;
      enterRoom(room, player, socket, ack);
    }));

    socket.on("mp:join", guard((req = {}, ack) => {
      if (throttle(ack, "mp:join")) return;
      req = req && typeof req === "object" ? req : {};
      const game = normalizeGame(req.game);
      const code = normalizeCode(req.code);
      if (code === null) return reject(ack, "bad_code", "Room codes are 4-8 letters/digits.");
      const token = cleanToken(req.token);
      const playerId = cleanPlayerId(req.playerId);
      const metaBytes = byteSize(req.meta);
      if (metaBytes > limits.maxMetaBytes) return badPayload(ack, "meta_too_large", "Room metadata is too large.");

      // Idempotent join: already sitting in this room.
      const current = roomForSocket(socket);
      if (current && (!game || current.game === game) && (!code || current.code === code)) {
        const me = activePlayer(current, socket);
        if (me) {
          current.lastActivity = now();
          if (typeof ack === "function") {
            ack({
              ok: true, code: current.code, game: current.game, playerId: me.id, token: me.token,
              slot: me.slot, room: publicRoom(current), state: current.state ?? null,
            });
          }
          return;
        }
      }
      // Reconnect with token + playerId: reclaim the same slot and host role.
      if (code && token && playerId) {
        const room = findRoom(game, code);
        const me = room?.players.find((p) => p.id === playerId && p.token === token);
        if (room && me) {
          if (me.socketId && me.socketId !== socket.id) {
            const previous = nsp.sockets.get(me.socketId);
            roomOf.delete(me.socketId);
            if (previous) {
              previous.leave(channelOf(room));
              previous.data.mpPlayerId = null;
            }
          }
          me.connected = true;
          me.socketId = socket.id;
          me.disconnectedAt = null;
          const name = sanitizeName(req.name, "");
          if (name) me.name = name;
          if (room.hostId === me.id) room.hostDisconnectedAt = null;
          // Former host back inside the grace window: restore the crown from
          // the interim host promoted at drop time.
          const restoreCrown =
            room.formerHostId === me.id && now() <= room.formerHostUntil && room.hostId !== me.id;
          if (room.formerHostId === me.id) { room.formerHostId = null; room.formerHostUntil = 0; }
          if (restoreCrown) room.hostId = me.id;
          enterRoom(room, me, socket, ack);
          if (restoreCrown) {
            nsp.to(channelOf(room)).emit("mp:host-left", { code: room.code, newHostId: me.id, reason: "host-returned" });
            emitRoom(room);
          }
          return;
        }
      }

      let room = null;
      if (code) {
        room = findRoom(game, code);
        if (!room) return reject(ack, "not_found", "Room not found. Check the code or ask for a fresh invite link.");
      } else {
        // Quick join: first open room for this game with a live player and space.
        for (const candidate of rooms.values()) {
          if (game && candidate.game !== game) continue;
          if (candidate.status !== "open") continue;
          const live = connectedPlayers(candidate);
          if (live.length === 0 || live.length >= candidate.maxPlayers) continue;
          room = candidate;
          break;
        }
        if (!room) {
          const g = game || "game";
          if (rooms.size >= limits.maxRooms || countGame(g) >= limits.maxRoomsPerGame) {
            return reject(ack, "busy", "Multiplayer is at capacity right now. Try again shortly.");
          }
          room = createRoom(g, normalizeMaxPlayers(req.maxPlayers), req.meta);
        }
      }

      pruneGhosts(room, now());
      if (room.status === "closed") return reject(ack, "closed", "This room is closed.");
      if (connectedPlayers(room).length >= room.maxPlayers) return reject(ack, "full", "Room is full.");
      // Reconnect seats are only reserved until a new arrival needs one.
      if (room.players.length >= room.maxPlayers) {
        const vacant = room.players.findIndex((p) => !p.connected);
        if (vacant >= 0) room.players.splice(vacant, 1);
      }
      const player = addPlayer(room, socket, req.name);
      enterRoom(room, player, socket, ack);
    }));

    socket.on("mp:leave", guard((...args) => {
      const ack = args.find((a) => typeof a === "function");
      if (!throttle(ack, "mp:leave")) leaveRoom(socket, { explicit: true });
      if (typeof ack === "function") ack({ ok: true });
    }));

    socket.on("mp:ready", guard((req = {}) => {
      if (throttle(null, "mp:ready")) return;
      const room = roomForSocket(socket);
      const me = room && activePlayer(room, socket);
      if (!room || !me) return;
      me.ready = req?.ready === true;
      room.lastActivity = now();
      emitRoom(room);
    }));

    socket.on("mp:status", guard((req = {}) => {
      if (throttle(null, "mp:status")) return;
      const room = roomForSocket(socket);
      const me = room && activePlayer(room, socket);
      if (!room || !me || room.hostId !== me.id) return; // host-authoritative
      const status = String(req?.status ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 16);
      if (!MP_STATUS_ALLOW.has(status)) return;
      room.status = status;
      room.lastActivity = now();
      emitRoom(room);
    }));

    socket.on("mp:state", guard((req = {}, ack) => {
      if (throttle(ack, "mp:state")) return;
      const room = roomForSocket(socket);
      const me = room && activePlayer(room, socket);
      if (!room || !me) return reject(ack, "not_in_room", "Join a room first.");
      if (room.hostId !== me.id) return reject(ack, "not_host", "Only the host can publish room state.");
      const state = req?.state ?? null;
      const bytes = byteSize(state);
      if (bytes > limits.maxStateBytes) {
        socket.emit("mp:error", { code: "state_too_large", maxBytes: limits.maxStateBytes });
        return reject(ack, "state_too_large", `State snapshot exceeds ${limits.maxStateBytes} bytes.`);
      }
      room.state = state;
      room.stateAt = now();
      room.lastActivity = now();
      socket.to(channelOf(room)).volatile.emit("mp:state", { state, from: me.id });
      if (typeof ack === "function") ack({ ok: true, bytes });
    }));

    socket.on("mp:msg", guard((req = {}) => {
      if (throttle(null, "mp:msg")) return;
      const room = roomForSocket(socket);
      const me = room && activePlayer(room, socket);
      if (!room || !me) return;
      const data = req?.data ?? null;
      if (byteSize(data) > limits.maxMessageBytes) {
        const bucket = socket.data.mpRate;
        const at = now();
        if (at - bucket.warnedAt > 2000) {
          bucket.warnedAt = at;
          socket.emit("mp:error", { code: "msg_too_large", maxBytes: limits.maxMessageBytes });
        }
        return;
      }
      const event = String(req?.event ?? "msg").replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 64) || "msg";
      room.lastActivity = now();
      nsp.to(channelOf(room)).emit("mp:msg", { event, data, from: me.id, fromName: me.name });
    }));

    socket.on("mp:ping", guard((_t, ack) => {
      if (throttle(ack, "mp:ping")) return;
      if (typeof ack === "function") ack(Date.now());
    }));

    socket.on("disconnect", guard(() => leaveRoom(socket, { explicit: false })));
  });

  const timer = setInterval(() => {
    try { sweep(); } catch (err) { log?.error?.("[mp] sweep failed", err); }
  }, limits.sweepIntervalMs);
  if (typeof timer.unref === "function") timer.unref();

  return {
    rooms,
    stats() {
      let players = 0;
      let ghosts = 0;
      const byGame = {};
      for (const room of rooms.values()) {
        const live = connectedPlayers(room).length;
        players += live;
        ghosts += room.players.length - live;
        byGame[room.game] = (byGame[room.game] || 0) + 1;
      }
      return { rooms: rooms.size, players, ghosts, byGame };
    },
    sweep,
    close() {
      clearInterval(timer);
      rooms.clear();
      roomOf.clear();
    },
    // exposed for connection-time logging only
    noteRejectedOrigin(origin) {
      if (!origin || warnedOrigins.has(origin) || warnedOrigins.size >= 50) return;
      warnedOrigins.add(origin);
      log?.warn?.(`[mp] rejected socket origin: ${origin}`);
    },
  };
}
