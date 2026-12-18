// realtime.mjs: pure helpers (getOrCreatePuckUser, ensureMyAIState) plus an
// in-process setupRealtime smoke (/ws hello/pong via the `ws` dependency,
// socket.io polling handshake, and a /mp create/ping round-trip ONLY when
// socket.io-client happens to be resolvable).
//
// The full /mp wire contract (admission limits, host migration, token
// rejoin, snapshot recovery, seat expiry) is covered by the dedicated
// suite in ../../../tests/mp/rooms.test.mjs, which installs its own
// socket.io-client. This file deliberately does not duplicate it: the
// yaeger-api package itself only depends on socket.io + ws, so a bare
// `socket.io-client` import is skipped (t.skip) when not resolvable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { getOrCreatePuckUser, ensureMyAIState, setupRealtime } from "../realtime.mjs";

// --- getOrCreatePuckUser -----------------------------------------------------

test("getOrCreatePuckUser creates a default user keyed by a fresh puck id", () => {
  const state = {};
  const user = getOrCreatePuckUser(state, { email: "  Foo@Example.COM " });
  assert.match(user.uid, /^puck_/);
  assert.equal(user.email, "foo@example.com");
  assert.equal(user.username, "foo"); // derived from the email local part
  assert.equal(user.zoins, 1500);
  assert.equal(user.free_packs, 3);
  assert.equal(user.icons[0].name, "Standard Striker");
  assert.equal(state.puckoffUsers[user.uid], user);
});

test("getOrCreatePuckUser finds the existing user by email (case-insensitive) or uid", () => {
  const state = {};
  const first = getOrCreatePuckUser(state, { email: "a@b.co", username: "ann" });
  const byEmail = getOrCreatePuckUser(state, { email: "A@B.CO", username: "someone-else" });
  assert.equal(byEmail, first);
  assert.equal(Object.keys(state.puckoffUsers).length, 1);

  const byUid = getOrCreatePuckUser(state, { uid: first.uid, email: "other@x.co" });
  assert.equal(byUid, first);
});

test("getOrCreatePuckUser honours explicit username and uid; synthesizes both when absent", () => {
  const state = {};
  const explicit = getOrCreatePuckUser(state, { uid: "puck-fixed", email: "e@x.co", username: "zed" });
  assert.equal(explicit.uid, "puck-fixed");
  assert.equal(state.puckoffUsers["puck-fixed"], explicit);
  assert.equal(explicit.username, "zed");

  const anon = getOrCreatePuckUser(state, {});
  assert.match(anon.username, /^Puck_/);
  assert.equal(anon.email, `${anon.uid}@yaeger.local`);
  assert.equal(anon.zoins, 1500);
});

// --- ensureMyAIState -----------------------------------------------------------

test("ensureMyAIState seeds the MyAI Now document once and is idempotent", () => {
  const state = {};
  const seeded = ensureMyAIState(state);
  assert.equal(state.myainow, seeded);
  assert.equal(seeded.model.name, "MyAI Now");
  assert.equal(seeded.model.generation, 1);
  assert.equal(seeded.messages[0].id, "msg-boot");
  assert.equal(seeded.loras.length, 1);
  assert.equal(seeded.knowledge.length, 1);

  seeded.model.generation = 9;
  const again = ensureMyAIState(state);
  assert.equal(again, seeded);
  assert.equal(again.model.generation, 9); // not reset
});

// --- setupRealtime in-process ------------------------------------------------

async function startRealtime(t) {
  const state = { puckoffUsers: {} };
  const server = createServer();
  const realtime = setupRealtime(server, {
    state,
    saveState: () => {},
    callLiteLLM: async () => { throw new Error("test stub: no upstream"); },
    ALLOWED_ORIGINS: new Set(["https://yaegerbomb42.github.io"]),
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) {
      try { client.disconnect?.(); } catch { /* ignore */ }
      try { client.close?.(); } catch { /* ignore */ }
    }
    try { realtime.wss.close(); } catch { /* ignore */ }
    try {
      await Promise.race([
        new Promise((resolve) => realtime.io.close(() => resolve())),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    } catch { /* ignore */ }
    if (server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { state, server, realtime, clients, port: server.address().port };
}

test("setupRealtime returns io/wss/getRoomCount and starts with zero legacy rooms", { timeout: 10000 }, async (t) => {
  const { realtime } = await startRealtime(t);
  assert.ok(realtime.io, "socket.io server created");
  assert.ok(realtime.wss, "ws server created");
  assert.equal(typeof realtime.getRoomCount, "function");
  assert.equal(realtime.getRoomCount(), 0);
});

test("socket.io polling handshake answers with a session id", { timeout: 10000 }, async (t) => {
  const { port } = await startRealtime(t);
  const res = await fetch(`http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  // Engine.IO handshake packet: 0{"sid":...,...}
  assert.ok(text.startsWith("0"), `unexpected handshake body: ${text.slice(0, 100)}`);
  assert.match(text, /"sid":"[^"]+"/);
});

test("/ws sends a hello frame and answers ping with pong", { timeout: 10000 }, async (t) => {
  let WebSocketClient;
  try {
    ({ WebSocket: WebSocketClient } = await import("ws"));
  } catch {
    t.skip("ws package not installed (run npm ci in server/yaeger-api)");
    return;
  }
  const { port, clients } = await startRealtime(t);
  const ws = new WebSocketClient(`ws://127.0.0.1:${port}/ws`);
  clients.push(ws);
  // Buffer messages from the moment the socket exists: the server sends its
  // hello frame immediately on connection, before an `await once(ws,'open')`
  // continuation would attach a one-shot message listener.
  const buffered = [];
  const waiters = [];
  ws.on("message", (data) => {
    const msg = JSON.parse(data.toString());
    if (waiters.length) waiters.shift()(msg);
    else buffered.push(msg);
  });
  const nextMessage = () => (buffered.length
    ? Promise.resolve(buffered.shift())
    : new Promise((resolve) => waiters.push(resolve)));
  await once(ws, "open");

  const hello = await nextMessage();
  assert.equal(hello.type, "hello");
  assert.equal(hello.service, "yaeger-api-ws");
  assert.equal(typeof hello.ts, "number");

  ws.send(JSON.stringify({ type: "ping" }));
  const pong = await nextMessage();
  assert.equal(pong.type, "pong");
  assert.equal(typeof pong.ts, "number");

  ws.close();
});

test("/mp create + ping round-trip when socket.io-client is resolvable (otherwise skipped)", { timeout: 10000 }, async (t) => {
  let io;
  try {
    ({ io } = await import("socket.io-client"));
  } catch {
    t.skip(
      "socket.io-client is not a dependency of yaeger-api, so it is not resolvable here; "
      + "the full /mp contract is covered by tests/mp/rooms.test.mjs",
    );
    return;
  }

  const { port, clients } = await startRealtime(t);
  const socket = io(`http://127.0.0.1:${port}/mp`, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
  });
  clients.push(socket);
  await once(socket, "connect");

  const created = await socket.timeout(3000).emitWithAck("mp:create", { game: "smoke", name: "Tester", maxPlayers: 4 });
  assert.equal(created.ok, true);
  assert.match(created.code, /^[A-Z2-9]{4}$/);
  assert.ok(created.playerId);
  assert.ok(created.token);
  assert.equal(created.room.game, "smoke");
  assert.equal(created.room.players.length, 1);
  assert.equal(created.room.players[0].name, "Tester");
  // Credentials must not leak into the public room broadcast shape.
  assert.ok(!JSON.stringify(created.room).includes(created.token));

  const pingTs = await socket.timeout(3000).emitWithAck("mp:ping", Date.now());
  assert.equal(typeof pingTs, "number");

  const left = await socket.timeout(3000).emitWithAck("mp:leave");
  assert.deepEqual(left, { ok: true });

  socket.disconnect();
});
