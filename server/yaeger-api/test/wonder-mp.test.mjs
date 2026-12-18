// WonderMP client regression suite: auto-rejoin after a transport blip,
// intentional-leave suppression, offline fallback, payload guards, pill dedupe.
//
// The browser is stubbed (no DOM, no network): assets/wonder-mp.js is evaluated
// against fake globals and a scripted socket, so these tests run in plain
// `node --test` with no headless browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fs.readFileSync(fileURLToPath(new URL("../../../assets/wonder-mp.js", import.meta.url)), "utf8");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => wait(0);

function makeFakeSocket() {
  const handlers = {};
  const mgrHandlers = {};
  const emitted = [];
  const sock = {
    connected: false,
    emit(ev, ...args) { emitted.push({ ev, args }); },
    on(ev, cb) { (handlers[ev] ||= []).push(cb); return sock; },
    disconnect() { sock.connected = false; fire("disconnect", "io client disconnect"); },
    io: { on(ev, cb) { (mgrHandlers[ev] ||= []).push(cb); } },
    _emitted: emitted,
    _fire: (ev, ...a) => fire(ev, ...a),
    _fireMgr: (ev, ...a) => { (mgrHandlers[ev] || []).slice().forEach((cb) => cb(...a)); },
    _count: (ev) => emitted.filter((m) => m.ev === ev).length,
    _last: (ev) => emitted.filter((m) => m.ev === ev).at(-1),
  };
  function fire(ev, ...a) { (handlers[ev] || []).slice().forEach((cb) => cb(...a)); }
  return sock;
}

/** Fresh browser-ish globals + a re-eval of the library. */
function loadWonderMP({ origin, scriptFails = false, socket = null } = {}) {
  const store = new Map();
  const session = new Map();
  const byId = {};
  const appended = [];

  globalThis.window = globalThis;
  globalThis.location = { hostname: "example.com", origin: "https://example.com", href: "https://example.com/", search: "" };
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  globalThis.sessionStorage = { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)) };
  globalThis.history = { replaceState() {} };
  globalThis.document = {
    createElement: () => ({ style: {}, addEventListener() {}, querySelector: () => ({ textContent: "", addEventListener() {} }) }),
    getElementById: (id) => byId[id] || null,
    head: {
      appendChild(s) {
        if (scriptFails) setTimeout(() => s.onerror && s.onerror(), 0);
        else setTimeout(() => s.onload && s.onload(), 0);
      },
    },
    body: { appendChild(n) { appended.push(n); if (n.id) byId[n.id] = n; } },
    addEventListener() {},
  };
  try {
    Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  } catch { /* already stubbed */ }

  delete globalThis.io;
  if (origin) globalThis.WONDER_MP_ORIGIN = origin;
  else delete globalThis.WONDER_MP_ORIGIN;
  if (socket) globalThis.io = () => socket;

  (0, eval)(SRC); // eslint-disable-line no-eval
  return { store, session, byId, appended };
}

const roomPub = (code, playerId) => ({
  code, game: "t", maxPlayers: 4, status: "open", hostId: playerId, meta: null, createdAt: 1,
  players: [{ id: playerId, slot: 0, name: "A", host: true, ready: false, connected: true }],
});
const joinAck = (code, playerId, token) => ({
  ok: true, code, game: "t", playerId, token, slot: 0, room: roomPub(code, playerId), state: null,
});

test("auto-rejoin reclaims the held slot after a transport blip", async () => {
  loadWonderMP();
  const sock = makeFakeSocket();
  globalThis.io = () => sock;

  const statuses = [];
  const p = globalThis.WonderMP.join({ game: "t", name: "A", onStatus: (s) => statuses.push(s) });
  await tick();
  sock._fire("connect");
  await tick(); // .then(socket) ran: the join emit is waiting for its ack
  const first = sock._last("mp:join");
  assert.ok(first, "initial join emitted");
  first.args[1](joinAck("ABCD", "p1", "tok1"));
  const client = await p;
  assert.equal(client.online, true);
  assert.equal(client.token, "tok1");

  // Blip: transport drops, socket.io will retry automatically.
  sock._fire("disconnect", "transport close");
  assert.equal(client.online, false, "marked offline during the blip");
  assert.equal(client._reconnecting, true);
  assert.equal(statuses.at(-1)?.reconnecting, true, "onStatus reports reconnecting");
  assert.equal(client.send("x", { a: 1 }), false, "no ghost emits while offline");
  assert.equal(sock._count("mp:msg"), 0);

  // Transport restored: the namespace membership is gone, so the client must
  // re-join with its token — this is the whole point of the reconnect hold.
  sock._fire("connect");
  await tick();
  const reclaim = sock._last("mp:join");
  assert.notEqual(reclaim, first, "a second mp:join went out");
  assert.equal(reclaim.args[0].token, "tok1", "reclaim carries the token");
  assert.equal(reclaim.args[0].playerId, "p1");
  assert.equal(reclaim.args[0].code, "ABCD");

  reclaim.args[1](joinAck("ABCD", "p1", "tok1"));
  await tick();
  assert.equal(client.online, true, "back online after reclaim");
  assert.equal(client._reconnecting, false);
  assert.equal(statuses.at(-1)?.rejoined, true, "onStatus reports rejoined");
  assert.equal(client.isHost, true, "host identity restored");
});

test("an intentional leave never auto-rejoins", async () => {
  loadWonderMP();
  const sock = makeFakeSocket();
  globalThis.io = () => sock;

  const p = globalThis.WonderMP.join({ game: "t", name: "A" });
  await tick();
  sock._fire("connect");
  await tick();
  sock._last("mp:join").args[1](joinAck("ABCD", "p1", "tok1"));
  const client = await p;

  client.leave();
  assert.equal(sock._count("mp:leave"), 1, "explicit mp:leave sent");
  // Stray events after the leave: nothing may resurrect the session.
  sock._fire("connect");
  await tick();
  assert.equal(sock._count("mp:join"), 1, "no rejoin after leave");
  assert.equal(client.online, false);
});

test("a server-initiated disconnect is reported as final, not retried", async () => {
  loadWonderMP();
  const sock = makeFakeSocket();
  globalThis.io = () => sock;

  const statuses = [];
  const p = globalThis.WonderMP.join({ game: "t", name: "A", onStatus: (s) => statuses.push(s) });
  await tick();
  sock._fire("connect");
  await tick();
  sock._last("mp:join").args[1](joinAck("ABCD", "p1", "tok1"));
  const client = await p;

  sock._fire("disconnect", "io server disconnect");
  assert.equal(client.online, false);
  assert.equal(client._reconnecting, false, "not stuck in reconnecting state");
  assert.equal(statuses.at(-1)?.reason, "server_disconnect");
});

test("unreachable server falls back to local mode (offline never blocks)", async () => {
  loadWonderMP({ origin: "http://127.0.0.1:1", scriptFails: true });
  const client = await globalThis.WonderMP.join({ game: "t", name: "Solo" });
  assert.equal(client.mode, "local");
  assert.equal(client.online, false);
  assert.equal(client.players.length, 1, "solo room so the game can still run");
  assert.equal(client.players[0].host, true);
});

test("payload guards: send/setState size caps + setState 10Hz coalescing", async () => {
  loadWonderMP();
  const sock = makeFakeSocket();
  const client = new globalThis.WonderMP.client({ game: "t", name: "A" });
  client._socket = sock;
  client.online = true;
  client.isHost = true; // main contract: setState is host-authoritative

  assert.equal(client.send("move", { x: 1 }), true);
  assert.equal(sock._count("mp:msg"), 1);
  assert.equal(client.send("big", { blob: "x".repeat(20000) }), false, "oversized send dropped");
  assert.equal(sock._count("mp:msg"), 1, "nothing emitted for the oversized send");

  assert.equal(client.setState({ n: 1 }), true);
  assert.equal(sock._count("mp:state"), 1, "first setState goes out immediately");
  assert.equal(client.setState({ n: 2 }), true);
  assert.equal(sock._count("mp:state"), 1, "second setState coalesced");
  await wait(150);
  assert.equal(sock._count("mp:state"), 2, "coalesced flush happened");
  assert.equal(sock._last("mp:state").args[0].state.n, 2, "flush carries the newest snapshot");
  assert.equal(client.setState({ blob: "x".repeat(40000) }), false, "oversized setState dropped");

  client.leave();
  assert.equal(sock._count("mp:leave"), 1);
});

test("client-side sanitization: name, game key, maxPlayers clamp", () => {
  loadWonderMP();
  const c = new globalThis.WonderMP.client({ game: "My Game!", name: "Alice<script>", maxPlayers: 99 });
  assert.equal(c.game, "mygame", "game key reduced to safe chars");
  assert.equal(c.name, "Alicescript", "name sanitized");
  assert.equal(c.maxPlayers, 8, "maxPlayers clamped to the server cap");
});

test("mountPill mounts exactly one pill per page", () => {
  const { appended } = loadWonderMP();
  const client = new globalThis.WonderMP.client({ game: "t", name: "A" });
  const first = globalThis.WonderMP.mountPill(client, { label: "Test" });
  const second = globalThis.WonderMP.mountPill(client, { label: "Test" });
  assert.equal(first, second, "second mount returns the existing pill");
  assert.equal(appended.length, 1, "no duplicate pill in the DOM");
});
