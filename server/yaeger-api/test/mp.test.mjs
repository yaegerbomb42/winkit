/* Tests for the shared /mp multiplayer core.
 *
 * Run: npm test  (from server/yaeger-api)
 * Uses a real socket.io server + socket.io-client so the wire behaviour
 * (acks, broadcasts, rate limiting, reconnects) is exercised end to end.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { io as ioClient } from "socket.io-client";

process.env.MP_MAX_CONNECTIONS_PER_IP = "500"; // this suite keeps many clients open

import { setupRealtime } from "../realtime.mjs";
import { MP_LIMITS, isAllowedOrigin, normalizeCode, sanitizeName } from "../mp.mjs";

let server;
let rt;
let url;
const clients = [];

function gameTag(label) {
  return `t_${label}_${Math.random().toString(36).slice(2, 7)}`.slice(0, 32);
}

async function connect(origin) {
  const socket = ioClient(`${url}/mp`, {
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
    timeout: 3000,
    extraHeaders: origin ? { Origin: origin } : undefined,
  });
  socket.lastRoom = null;
  socket.errors = [];
  socket.msgQueue = [];
  socket.states = [];
  socket.on("mp:room", (room) => { socket.lastRoom = room; });
  socket.on("mp:state", (msg) => socket.states.push(msg));
  socket.on("mp:error", (err) => socket.errors.push(err));
  socket.on("mp:msg", (msg) => socket.msgQueue.push(msg));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("client connect timeout")), 4000);
    socket.once("connect", () => { clearTimeout(timer); resolve(); });
    socket.once("connect_error", (err) => { clearTimeout(timer); reject(err); });
  });
  clients.push(socket);
  return socket;
}

function emitAck(socket, event, payload, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout: ${event}`)), timeout);
    socket.emit(event, payload, (res) => { clearTimeout(timer); resolve(res); });
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeout = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function createRoom(socket, overrides = {}) {
  const game = overrides.game || gameTag("room");
  const res = await emitAck(socket, "mp:create", { game, name: "Host", maxPlayers: 4, ...overrides });
  assert.equal(res.ok, true, `create failed: ${JSON.stringify(res)}`);
  return { ...res, game };
}

before(async () => {
  server = http.createServer();
  rt = setupRealtime(server, {
    state: {},
    saveState() {},
    callLiteLLM: async () => ({ content: "" }),
    ALLOWED_ORIGINS: new Set(["https://yaegerbomb42.github.io"]),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  for (const socket of clients) {
    try { socket.disconnect(); } catch {}
  }
  rt.mp.close();
  await new Promise((resolve) => rt.io.close(resolve));
});

describe("mp room lifecycle", () => {
  it("creates a room with a well-formed code and host", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("create") });
    assert.match(room.code, /^[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(room.room.hostId, room.playerId);
    assert.equal(room.room.players.length, 1);
    assert.equal(room.room.players[0].host, true);
    assert.equal(room.room.players[0].connected, true);
    assert.ok(rt.getRoomCount() >= 1, "health room count includes /mp rooms");
  });

  it("quick-joins into a fresh room as host when none are open", async () => {
    const a = await connect();
    const res = await emitAck(a, "mp:join", { game: gameTag("quick"), name: "Quick", maxPlayers: 3 });
    assert.equal(res.ok, true);
    assert.equal(res.room.hostId, res.playerId);
    assert.equal(res.room.players[0].host, true);
    assert.equal(res.room.maxPlayers, 3);
  });

  it("joins by code and broadcasts the two-player roster", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("join") });
    const b = await connect();
    const joined = await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "Guest" });
    assert.equal(joined.ok, true);
    assert.equal(joined.room.players.length, 2);
    assert.equal(joined.room.hostId, room.playerId);
    await waitFor(() => a.lastRoom && a.lastRoom.players.length === 2, "host roster update");
    assert.equal(a.lastRoom.hostId, room.playerId);
  });

  it("rejects a third player when maxPlayers is 2", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("full"), maxPlayers: 2 });
    const b = await connect();
    assert.equal((await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" })).ok, true);
    const c = await connect();
    const res = await emitAck(c, "mp:join", { game: room.game, code: room.code, name: "C" });
    assert.equal(res.ok, false);
    assert.equal(res.error, "full");
  });

  it("is idempotent when the same socket re-joins its room", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("idem") });
    const again = await emitAck(a, "mp:join", { game: room.game, code: room.code, name: "Host" });
    assert.equal(again.ok, true);
    assert.equal(again.playerId, room.playerId);
    assert.equal(again.room.players.length, 1);
  });

  it("deletes a solo room on explicit leave", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("leave") });
    const key = `${room.game}:${room.code}`;
    assert.equal(rt.mp.rooms.has(key), true);
    assert.deepEqual(await emitAck(a, "mp:leave", {}), { ok: true });
    assert.equal(rt.mp.rooms.has(key), false);
  });

  it("promotes the next player when the host explicitly leaves", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("promote") });
    const b = await connect();
    const joined = await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });
    const hostLeft = new Promise((resolve) => b.once("mp:host-left", resolve));
    await emitAck(a, "mp:leave", {});
    const event = await hostLeft;
    assert.equal(event.newHostId, joined.playerId);
    await waitFor(() => b.lastRoom && b.lastRoom.hostId === joined.playerId, "new host broadcast");
  });
});

describe("mp authority and payload limits", () => {
  it("only the host can publish state, and late joiners receive it", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("state") });
    const b = await connect();
    await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });

    const denied = await emitAck(b, "mp:state", { state: { hacked: true } });
    assert.equal(denied.ok, false);
    assert.equal(denied.error, "not_host");

    const snapshot = { tick: 7, units: [{ id: 1, x: 3 }] };
    assert.equal((await emitAck(a, "mp:state", { state: snapshot })).ok, true);
    await waitFor(() => b.states.some((m) => m.state && m.state.tick === 7), "state relay");

    const c = await connect();
    const late = await emitAck(c, "mp:join", { game: room.game, code: room.code, name: "C" });
    assert.deepEqual(late.state, snapshot);
    // The join ack carries the room snapshot (stateAt set); the mp:room
    // broadcast is asynchronous, so wait for it instead of racing the ack.
    assert.ok(late.room && late.room.stateAt != null, "join ack room carries stateAt");
    await waitFor(() => c.lastRoom && c.lastRoom.stateAt != null, "late joiner room broadcast carries stateAt");
    assert.equal(c.lastRoom.stateAt, late.room.stateAt);
  });

  it("rejects oversized state and keeps the previous snapshot", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("bigstate") });
    assert.equal((await emitAck(a, "mp:state", { state: { ok: 1 } })).ok, true);
    const huge = { blob: "x".repeat(MP_LIMITS.maxStateBytes + 1024) };
    const res = await emitAck(a, "mp:state", { state: huge });
    assert.equal(res.ok, false);
    assert.equal(res.error, "state_too_large");

    const b = await connect();
    const late = await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });
    assert.deepEqual(late.state, { ok: 1 });
  });

  it("drops oversized game messages", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("bigmsg") });
    const b = await connect();
    await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });
    a.emit("mp:msg", { event: "boom", data: { blob: "y".repeat(MP_LIMITS.maxMessageBytes + 1024) } });
    await waitFor(() => a.errors.some((e) => e.code === "msg_too_large"), "msg_too_large error");
    await delay(80);
    assert.equal(b.msgQueue.length, 0);
  });

  it("rejects oversized room metadata", async () => {
    const a = await connect();
    const res = await emitAck(a, "mp:create", {
      game: gameTag("meta"),
      name: "A",
      meta: { blob: "z".repeat(MP_LIMITS.maxMetaBytes + 256) },
    });
    assert.equal(res.ok, false);
    assert.equal(res.error, "meta_too_large");
  });

  it("keeps mp:status host-authoritative", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("status") });
    const b = await connect();
    await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });
    b.emit("mp:status", { status: "hijacked" });
    await delay(80);
    assert.notEqual(a.lastRoom?.status, "hijacked");

    a.emit("mp:status", { status: "playing" });
    await waitFor(() => b.lastRoom && b.lastRoom.status === "playing", "host status broadcast");
  });

  it("rate limits game-message floods per socket", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("flood") });
    const b = await connect();
    await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });
    b.msgQueue = [];
    for (let i = 0; i < 300; i++) a.emit("mp:msg", { event: "tick", data: { i } });
    await waitFor(() => a.errors.some((e) => e.code === "rate_limited"), "rate_limited error");
    await delay(250);
    assert.ok(b.msgQueue.length > 0, "some legitimate messages got through");
    assert.ok(b.msgQueue.length < 150, `flood was throttled (received ${b.msgQueue.length})`);
  });
});

describe("mp reconnect and cleanup", () => {
  it("reclaims the same player and host role after a transport drop", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("recon") });
    const token = room.token;
    const playerId = room.playerId;
    a.disconnect();
    await delay(60);

    const a2 = await connect();
    const back = await emitAck(a2, "mp:join", { game: room.game, code: room.code, token, playerId, name: "Host" });
    assert.equal(back.ok, true);
    assert.equal(back.playerId, playerId);
    assert.equal(back.room.hostId, playerId);
    assert.equal(back.room.players.length, 1);
  });

  it("keeps a room during the reconnect grace window, then expires it", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("grace") });
    const key = `${room.game}:${room.code}`;
    a.disconnect();
    await delay(60);

    rt.mp.sweep(Date.now() + 10_000);
    assert.equal(rt.mp.rooms.has(key), true, "room survives brief drops");

    rt.mp.sweep(Date.now() + MP_LIMITS.reconnectGraceMs + 5_000);
    assert.equal(rt.mp.rooms.has(key), false, "abandoned room is reclaimed");
  });

  it("promotes the next player as soon as the host disconnects, then prunes ghosts", async () => {
    const a = await connect();
    const room = await createRoom(a, { game: gameTag("hostloss") });
    const b = await connect();
    const joined = await emitAck(b, "mp:join", { game: room.game, code: room.code, name: "B" });
    const hostLeft = new Promise((resolve) => b.once("mp:host-left", resolve));
    a.disconnect();
    const event = await hostLeft;
    assert.equal(event.newHostId, joined.playerId);
    const live = rt.mp.rooms.get(`${room.game}:${room.code}`);
    assert.equal(live.hostId, joined.playerId);
    assert.equal(live.players.filter((p) => p.connected).length, 1);

    // The disconnected host ghost is pruned after the grace window; the live player keeps the room.
    rt.mp.sweep(Date.now() + MP_LIMITS.reconnectGraceMs + 5_000);
    assert.equal(rt.mp.rooms.get(`${room.game}:${room.code}`).players.length, 1);

    b.disconnect();
    await delay(60);
    rt.mp.sweep(Date.now() + 5 * 60_000);
    assert.equal(rt.mp.rooms.has(`${room.game}:${room.code}`), false);
  });
});

describe("mp validation and origin policy", () => {
  it("sanitizes names and rejects malformed or unknown codes", async () => {
    const a = await connect();
    const res = await emitAck(a, "mp:create", {
      game: gameTag("names"),
      name: "\u0000Evi<l>\nNameThatIsWayTooLong",
    });
    assert.equal(res.ok, true);
    assert.equal(res.room.players[0].name, "EvilNameThatIsWayTooLong".slice(0, MP_LIMITS.maxNameLength));
    assert.equal(res.room.players[0].name.includes("<"), false);

    const bad = await emitAck(a, "mp:join", { game: res.game, code: "!!", name: "X" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "bad_code");

    const missing = await emitAck(a, "mp:join", { game: res.game, code: "ZZZZ", name: "X" });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, "not_found");
  });

  it("allow-lists browser origins but always allows non-browser clients", () => {
    const policy = { allowedOrigins: new Set(["https://yaegerbomb42.github.io"]) };
    assert.equal(isAllowedOrigin(undefined, policy), true);
    assert.equal(isAllowedOrigin("https://yaegerbomb42.github.io", policy), true);
    assert.equal(isAllowedOrigin("http://localhost:5173", policy), true);
    assert.equal(isAllowedOrigin("http://127.0.0.1:3099", policy), true);
    assert.equal(isAllowedOrigin("https://abc123.e2b.app", policy), true);
    assert.equal(isAllowedOrigin("https://evil.example", policy), false);
    assert.equal(isAllowedOrigin("http://yaegerbomb42.github.io", policy), false, "https only for the site");
    assert.equal(isAllowedOrigin("https://evil.example", { ...policy, allowAny: true }), true);
  });

  it("exports the shared helpers consistently", () => {
    assert.equal(sanitizeName("  a\u0000b  "), "ab");
    assert.equal(normalizeCode("ab2c"), "AB2C");
    assert.equal(normalizeCode("I0"), null);
  });
});
