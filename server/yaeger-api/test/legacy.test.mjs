/* Tests for the legacy game namespaces (/ , /puckoff, /gamewithfam, …).
 *
 * These cover the hardening added in legacy-guard.mjs + realtime.mjs:
 * crash-proof payload handling, anti-spoof relays, flood/LLM throttles,
 * room-code validation, room cleanup and raid-room scoping.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import { io as ioClient } from "socket.io-client";

process.env.MP_MAX_CONNECTIONS_PER_IP = "500"; // this suite keeps many clients open

import { setupRealtime } from "../realtime.mjs";
import { LEGACY_LIMITS, clampNumber, normalizeRoomCode, safeId, safeJson, safeText } from "../legacy-guard.mjs";

let server;
let rt;
let url;
const clients = [];

const llm = { calls: 0, fail: false };

async function connect() {
  const socket = ioClient(url, {
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
    timeout: 3000,
  });
  socket.chat = [];
  socket.moved = [];
  socket.moves = [];
  socket.stomps = [];
  socket.knockouts = [];
  socket.balls = [];
  socket.matchFound = [];
  socket.llmResults = [];
  socket.health = [];
  socket.damage = [];
  socket.corrections = [];
  socket.gameOver = [];
  socket.on("chatMessage", (m) => socket.chat.push(m));
  socket.on("playerMoved", (m) => { socket.moved.push(m); socket.moves.push(m); });
  socket.on("stomp", (m) => socket.stomps.push(m));
  socket.on("knockout", (m) => socket.knockouts.push(m));
  socket.on("ball_launched", (m) => socket.balls.push(m));
  socket.on("match_found", (m) => socket.matchFound.push(m));
  socket.on("llm_test_result", (m) => socket.llmResults.push(m));
  socket.on("playerHealth", (m) => socket.health.push(m));
  socket.on("damageUpdate", (m) => socket.damage.push(m));
  socket.on("positionCorrection", (m) => socket.corrections.push(m));
  socket.on("gameOver", (m) => socket.gameOver.push(m));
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
    const done = (res) => { clearTimeout(timer); resolve(res); };
    if (payload === undefined) socket.emit(event, done);
    else socket.emit(event, payload, done);
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function joinPuckPair() {
  const a = await connect();
  const created = await emitAck(a, "createRoom", { playerName: "Alice", skinData: { color: "#00d4ff" } });
  assert.equal(created.success, true, JSON.stringify(created));
  const b = await connect();
  const joined = await emitAck(b, "joinRoom", { roomCode: created.roomCode, playerName: "Bob" });
  assert.equal(joined.success, true, JSON.stringify(joined));
  return { a, b, code: created.roomCode };
}

before(async () => {
  server = http.createServer();
  rt = setupRealtime(server, {
    state: {},
    saveState() {},
    callLiteLLM: async () => {
      llm.calls += 1;
      if (llm.fail) throw new Error("provider down");
      return { content: "stub reply", model: "stub" };
    },
    ALLOWED_ORIGINS: new Set(["https://yaegerbomb42.github.io"]),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  llm.calls = 0;
  llm.fail = false;
});

after(async () => {
  for (const socket of clients) {
    try { socket.disconnect(); } catch {}
  }
  rt.mp.close();
  await new Promise((resolve) => rt.io.close(resolve));
});

describe("legacy payload safety", () => {
  it("survives null payloads on handlers that destructure", async () => {
    const a = await connect();
    a.emit("playerDamage", null);
    a.emit("playerPosition", null);
    a.emit("playerInput", null);
    a.emit("contribute", null);
    a.emit("createRoom", null);
    a.emit("joinRoom", null);
    a.emit("getLeaderboard", null);
    await delay(120);
    // Server is still alive and serving other events.
    const pong = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), 2000);
      a.emit("mp:ping", Date.now(), (ts) => { clearTimeout(timer); resolve(ts); });
    });
    assert.notEqual(pong, "timeout");
    assert.equal(typeof pong, "number");
  });

  it("sanitizes names, chat and numeric fields", async () => {
    const a = await connect();
    const b = await connect();
    const res = await emitAck(a, "createRoom", {
      playerName: "<b>Alice</b>\u0000ThatIsWayTooLongForAName",
      skinData: { color: "javascript:alert(1)", skinTier: 999 },
    });
    assert.equal(res.success, true);
    const alice = res.players.find((p) => p.id === a.id);
    assert.ok(alice);
    assert.equal(alice.name.includes("<"), false);
    assert.ok(alice.name.length <= 24);
    assert.equal(alice.color, "#00d4ff");

    a.emit("sendChatMessage", { username: "<script>x</script>", message: "hi".repeat(2000), skinTier: 1e9, uid: "u1" });
    await waitFor(() => b.chat.length === 1, "chat relay");
    assert.equal(b.chat[0].message.length, 150);
    assert.equal(b.chat[0].username.includes("<"), false);
    assert.ok(b.chat[0].skinTier <= 10);

    a.emit("sendChatMessage", { username: "A", message: "flood" });
    await waitFor(() => b.chat.length === 2, "second chat");
    for (let i = 0; i < 50; i++) a.emit("sendChatMessage", { username: "A", message: `f${i}` });
    await delay(250);
    assert.ok(b.chat.length < 20, `chat flood throttled (received ${b.chat.length})`);
  });
});

describe("legacy relay authority", () => {
  it("cannot spoof another player's id in position relays", async () => {
    const { a, b } = await joinPuckPair();
    b.moves = [];
    a.emit("playerPosition", { playerId: "victim-id", position: [1, 2, 3] });
    await waitFor(() => b.moves.length === 1, "position relay");
    assert.equal(b.moves[0].playerId, a.id);
    assert.deepEqual(b.moves[0].position, { x: 1, y: 2, z: 3 });

    const outsider = await connect();
    b.moves = [];
    outsider.emit("playerPosition", { playerId: a.id, position: [9, 9, 9] });
    await delay(120);
    assert.equal(b.moves.length, 0, "non-members cannot relay into a room");
  });

  it("drops knockout/stomp reports for players outside the room", async () => {
    const { a, b } = await joinPuckPair();
    b.knockouts = [];
    b.stomps = [];
    a.emit("playerKnockout", { knockedOutId: "ghost-player" });
    a.emit("reportStomp", { targetId: "ghost-player", damage: 999999 });
    await delay(120);
    assert.equal(b.knockouts.length, 0);
    assert.equal(b.stomps.length, 0);

    a.emit("reportStomp", { targetId: b.id, damage: 999999 });
    await waitFor(() => b.stomps.length === 1, "valid stomp");
    assert.equal(b.stomps[0].damage, 25, "damage capped by server authority");
    assert.equal(b.stomps[0].hp, 75);
    a.emit("playerKnockout", { knockedOutId: b.id });
    await waitFor(() => b.knockouts.length === 1, "valid knockout");
    assert.equal(b.knockouts[0].scorerId, a.id);
  });

  it("throttles position floods without disconnecting", async () => {
    const { a, b } = await joinPuckPair();
    b.moves = [];
    for (let i = 0; i < 600; i++) a.emit("playerPosition", { position: [i, 0, 0] });
    await waitFor(() => b.moves.length > 0, "some moves");
    await delay(300);
    assert.ok(b.moves.length < 600, `flood throttled (received ${b.moves.length})`);
    assert.equal(a.connected, true);
  });
});

describe("legacy room lifecycle", () => {
  it("rejects malformed codes without creating rooms", async () => {
    const before = rt.getRoomCount();
    const a = await connect();
    const badSpectator = await emitAck(a, "joinAsSpectator", { roomCode: "!!" });
    assert.equal(badSpectator.success, false);
    assert.equal(badSpectator.error, "bad_code");

    // GameWithFam joins are event-based (no ack); an invalid code must not
    // create a room or emit roomJoined.
    let famJoined = false;
    a.once("roomJoined", () => { famJoined = true; });
    a.emit("joinRoom", { code: "not a code!!", name: "X" });
    await delay(80);
    assert.equal(famJoined, false);
    assert.equal(rt.getRoomCount(), before, "no ghost rooms");

    const good = await emitAck(a, "createRoom", { playerName: "A" });
    assert.equal(good.success, true);
    assert.match(good.roomCode, /^[A-HJ-NP-Z2-9]{4}$/);
  });

  it("removes a GameWithFam room when its last player disconnects", async () => {
    const before = rt.getRoomCount();
    const a = await connect();
    const joined = new Promise((resolve) => a.once("roomJoined", resolve));
    a.emit("createRoom", { name: "Host", roomName: "Family Night", isPublic: true });
    const room = await joined;
    assert.equal(room.roomName, "Family Night");
    assert.equal(rt.getRoomCount(), before + 1);
    a.disconnect();
    await waitFor(() => rt.getRoomCount() === before, "fam room cleanup");
  });

  it("cleans up puck rooms and raid rooms on disconnect", async () => {
    const { a, b } = await joinPuckPair();
    const before = rt.getRoomCount();
    a.disconnect();
    b.disconnect();
    await waitFor(() => rt.getRoomCount() === before - 1, "puck room cleanup");

    const c = await connect();
    const d = await connect();
    c.emit("request_match", {});
    await delay(30);
    d.emit("request_match", {});
    await waitFor(() => c.matchFound.length === 1 && d.matchFound.length === 1, "raid match");
    const roomCount = rt.getRoomCount();
    c.disconnect();
    d.disconnect();
    await waitFor(() => rt.getRoomCount() === roomCount - 1, "raid room cleanup");
  });

  it("scopes raid relays to the sender's match room", async () => {
    const a = await connect();
    const b = await connect();
    const c = await connect();
    a.emit("request_match", {});
    await delay(30);
    b.emit("request_match", {});
    await waitFor(() => a.matchFound.length === 1 && b.matchFound.length === 1, "raid match");
    const roomId = a.matchFound[0].roomId;
    assert.equal(b.matchFound[0].roomId, roomId);

    a.emit("launch_ball", { roomId: "RB-XXXX", tick: 1 });
    await waitFor(() => b.balls.length === 1, "ball relay");
    assert.equal(b.balls[0].tick, 1);

    c.emit("launch_ball", { roomId, tick: 2 });
    await delay(120);
    assert.equal(b.balls.length, 1, "outsider cannot target a match room");
  });
});

describe("legacy LLM and economy guards", () => {
  it("throttles provider-backed events per socket", async () => {
    const a = await connect();
    for (let i = 0; i < 30; i++) a.emit("llm_test", { prompt: `ping ${i}` });
    await waitFor(() => a.llmResults.length > 0, "llm results");
    await delay(300);
    assert.ok(llm.calls > 0);
    assert.ok(llm.calls <= 6, `provider calls throttled (made ${llm.calls})`);
  });

  it("returns an error instead of crashing when the provider fails", async () => {
    const a = await connect();
    llm.fail = true;
    a.emit("llm_test", { prompt: "ping" });
    await waitFor(() => a.llmResults.length === 1, "failure result");
    assert.equal(a.llmResults[0].ok, false);
    assert.match(a.llmResults[0].error, /provider down/);
    const pong = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), 2000);
      a.emit("mp:ping", Date.now(), (ts) => { clearTimeout(timer); resolve(ts); });
    });
    assert.notEqual(pong, "timeout");
  });

  it("enforces the daily pro reward cooldown", async () => {
    const a = await connect();
    const email = `pro-${Math.random().toString(36).slice(2, 8)}@example.com`;
    a.emit("registerPresence", { email });
    await delay(30);
    const first = await emitAck(a, "claim_pro_reward");
    assert.equal(first.success, true);
    const second = await emitAck(a, "claim_pro_reward");
    assert.equal(second.success, false);
    assert.equal(second.error, "Already claimed");
  });

  it("caps and validates api-key bookkeeping", async () => {
    const a = await connect();
    const listed = new Promise((resolve) => a.once("api_keys_list", resolve));
    a.emit("save_api_key", { userId: "u:1", provider: "openai", apiKey: "k".repeat(5000) });
    a.emit("get_api_keys", { userId: "u:1" });
    const keys = await listed;
    assert.ok(Array.isArray(keys));
    assert.ok(keys.length >= 1);
  });

  it("does not let a hostile leaderboard category pollute prototypes", async () => {
    const a = await connect();
    const res = await emitAck(a, "getLeaderboard", { category: "__proto__" });
    assert.equal(res.success, true);
    assert.ok(Array.isArray(res.leaderboard));
    assert.equal({}.polluted, undefined);
  });
});

describe("legacy guard helpers", () => {
  it("clamps text, ids, numbers and JSON sizes", () => {
    assert.equal(safeText("  hi\u0000 there  ", 32), "hi there");
    assert.equal(safeText("x".repeat(100), 5), "xxxxx");
    assert.equal(safeId("abc_123:xy", 32), "abc_123:xy");
    assert.equal(safeId("has space", 32), "");
    assert.equal(clampNumber("nope", 0, 10, 3), 3);
    assert.equal(clampNumber(999, 0, 10, 0), 10);
    assert.equal(normalizeRoomCode("ab2c"), "AB2C");
    assert.equal(normalizeRoomCode("I0AB"), "");
    assert.equal(safeJson({ a: 1 }, 3), null);
    assert.deepEqual(safeJson({ a: 1 }, 100), { a: 1 });
    assert.ok(LEGACY_LIMITS.llm.refill < LEGACY_LIMITS.relay.refill);
  });
});

describe("puck server authority", () => {
  it("applies capped, rate-limited damage and scores the knockout", async () => {
    const { a, b } = await joinPuckPair();
    a.emit("playerDamage", { targetId: b.id, damage: 9999 });
    await waitFor(() => b.health.length >= 1, "authoritative health");
    assert.equal(b.health.at(-1).playerId, b.id);
    assert.equal(b.health.at(-1).hp, 75);
    assert.equal(b.damage.at(-1).damage, 25);

    // Same attacker inside the 250 ms cooldown: dropped, not relayed.
    const before = b.damage.length;
    a.emit("playerDamage", { targetId: b.id, damage: 25 });
    await delay(100);
    assert.equal(b.damage.length, before);

    for (let i = 0; i < 3; i++) {
      await delay(270);
      a.emit("playerDamage", { targetId: b.id, damage: 25 });
    }
    await waitFor(() => b.knockouts.length >= 1, "server knockout");
    assert.equal(b.knockouts.at(-1).knockedOutId, b.id);
    assert.equal(b.knockouts.at(-1).scores[a.id], 1);

    a.emit("reportGameEnd", { winnerId: b.id, scores: { [b.id]: 99 } });
    await waitFor(() => b.gameOver.length >= 1, "game over");
    const over = b.gameOver.at(-1);
    assert.equal(over.winnerId, a.id, "server score wins over the client claim");
    assert.equal(over.authoritative, true);
    assert.equal(over.scores[a.id], 1);
  });

  it("rejects teleporting positions and corrects the sender", async () => {
    const { a, b } = await joinPuckPair();
    a.emit("playerPosition", { position: [9999, 0, -9999] });
    await waitFor(() => a.corrections.length >= 1, "position correction");
    const corrected = a.corrections.at(-1).position;
    assert.ok(corrected.x >= -14 && corrected.x <= 14);
    assert.ok(corrected.z >= -12 && corrected.z <= 12);
    await delay(80);
    assert.equal(b.moved.length, 0);

    await delay(60);
    a.emit("playerPosition", { position: [corrected.x + 0.2, corrected.y, corrected.z] });
    await waitFor(() => b.moved.length >= 1, "accepted movement relay");
    assert.equal(b.moved.at(-1).playerId, a.id);
  });

  it("scores ring-outs on the server and ignores repeats", async () => {
    const { a, b } = await joinPuckPair();
    a.emit("playerKnockout", { knockedOutId: b.id });
    await waitFor(() => b.knockouts.length >= 1, "ring-out knockout");
    assert.equal(b.knockouts.at(-1).scores[a.id], 1);

    a.emit("playerKnockout", { knockedOutId: b.id });
    await delay(100);
    assert.equal(b.knockouts.length, 1);
  });
});
