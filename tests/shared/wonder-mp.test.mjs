// Tests for assets/wonder-mp.js — the shared WonderMP multiplayer client.
// Runs the real source in a node:vm context with a fake window/DOM/storage and
// a fake socket.io factory, so no browser or network is involved.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SOURCE = readFileSync(join(ROOT, "assets", "wonder-mp.js"), "utf8");
const VPS_ORIGIN = "https://147-224-158-118.sslip.io";

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    _map: map,
  };
}

function makeElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    style: {},
    children: [],
    parentNode: null,
    id: "",
    innerHTML: "",
    textContent: "",
    listeners: Object.create(null),
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      (el.listeners[type] ||= []).push(fn);
    },
    querySelector() {
      return null;
    },
  };
  return el;
}

function makeDocument(onAppend) {
  const head = makeElement("head");
  const body = makeElement("body");
  const elements = new Map();
  if (onAppend) {
    head.appendChild = (child) => {
      child.parentNode = head;
      head.children.push(child);
      onAppend(child);
      return child;
    };
  }
  return {
    head,
    body,
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => elements.get(id) || null,
    _elements: elements,
  };
}

function makeLocation(href) {
  const u = new URL(href);
  return { href, origin: u.origin, hostname: u.hostname, pathname: u.pathname, search: u.search };
}

// Minimal socket.io server-side stand-in: `io(url, opts)` returns a socket whose
// emit() acks synchronously through `respond(event, payload, socket)`.
function makeIo(respond = () => ({ ok: true })) {
  const created = [];
  function io(url, opts) {
    const handlers = Object.create(null);
    const socket = {
      url,
      opts,
      emitted: [],
      handlers,
      disconnected: false,
      on(event, fn) {
        (handlers[event] ||= []).push(fn);
        return socket;
      },
      emit(event, ...args) {
        socket.emitted.push({ event, args });
        const cb = typeof args.at(-1) === "function" ? args.at(-1) : null;
        if (cb) cb(respond(event, args[0], socket));
        return socket;
      },
      disconnect() {
        socket.disconnected = true;
      },
      fire(event, ...args) {
        for (const fn of handlers[event] || []) fn(...args);
      },
      io: {
        handlers: Object.create(null),
        on(event, fn) {
          (this.handlers[event] ||= []).push(fn);
        },
      },
    };
    created.push(socket);
    return socket;
  }
  io.created = created;
  return io;
}

function loadWonderMP({ io, href = "https://game.test/apps/drive/index.html", origin, onScriptAppend } = {}) {
  const localStorage = makeStorage();
  const sessionStorage = makeStorage();
  const location = makeLocation(href);
  const document = makeDocument(onScriptAppend);
  const history = {
    calls: [],
    replaceState(_state, _title, url) {
      history.calls.push(url);
      const u = new URL(url, location.href);
      location.href = u.href;
      location.origin = u.origin;
      location.hostname = u.hostname;
      location.pathname = u.pathname;
      location.search = u.search;
    },
  };
  // In a browser window IS the global object, so `window.WonderMP = ...` also
  // makes bare `WonderMP` resolve. Mirror that by using the sandbox as window.
  const window = {
    document,
    location,
    history,
    localStorage,
    sessionStorage,
    navigator: {},
    URL,
    URLSearchParams,
    Promise,
    console,
    setTimeout,
    clearTimeout,
  };
  window.window = window;
  if (io) window.io = io;
  if (origin !== undefined) window.WONDER_MP_ORIGIN = origin;
  const context = vm.createContext(window);
  vm.runInContext(SOURCE, context, { filename: "assets/wonder-mp.js" });
  return { window, document, location, history, localStorage, sessionStorage, context };
}

const defaultJoinResponse = () => ({
  ok: true,
  code: "AB12",
  playerId: "p1",
  token: "tok-1",
  room: {
    code: "AB12",
    hostId: "p1",
    status: "open",
    players: [{ id: "p1", slot: 0, name: "Player", host: true, ready: false, connected: true }],
  },
});

// Load, start join(), wait for the socket to exist, fire "connect", resolve join.
async function joinOnline({ opts = {}, href, respond = defaultJoinResponse } = {}) {
  const io = makeIo(respond);
  const env = loadWonderMP({ io, href });
  const promise = env.window.WonderMP.join(opts);
  await flush();
  const socket = io.created.at(-1);
  socket.fire("connect");
  const client = await promise;
  return { client, socket, env, io };
}

test("exports the WonderMP API on window", () => {
  const { window } = loadWonderMP({});
  assert.equal(window.WonderMP.VERSION, 1);
  assert.equal(window.WonderMP.ORIGIN, VPS_ORIGIN);
  assert.equal(typeof window.WonderMP.join, "function");
  assert.equal(typeof window.WonderMP.create, "function");
  assert.equal(typeof window.WonderMP.mountPill, "function");
  assert.equal(typeof window.WonderMP.client, "function");
});

test("ORIGIN prefers WONDER_MP_ORIGIN, then a localhost page origin, then the VPS", () => {
  assert.equal(loadWonderMP({}).window.WonderMP.ORIGIN, VPS_ORIGIN);
  assert.equal(
    loadWonderMP({ href: "http://localhost:5173/apps/drive/index.html" }).window.WonderMP.ORIGIN,
    "http://localhost:5173",
  );
  assert.equal(loadWonderMP({ origin: "https://vps.test" }).window.WonderMP.ORIGIN, "https://vps.test");
});

test("constructor cleans the player name and clamps maxPlayers to 2..8", () => {
  const { window } = loadWonderMP({});
  const Client = window.WonderMP.client;
  assert.equal(new Client({ name: "" }).name, "Player");
  assert.equal(new Client({ name: "  Alice   Smith  " }).name, "Alice Smith");
  // The last used name is persisted, so an empty name reuses it (real behaviour).
  assert.equal(new Client({ name: "" }).name, "Alice Smith");
  assert.equal(new Client({ name: "A<b>\u0000C" }).name, "AbC");
  assert.equal(new Client({ name: "x".repeat(30) }).name, "x".repeat(20));
  assert.equal(new Client({ maxPlayers: 1 }).maxPlayers, 2);
  assert.equal(new Client({ maxPlayers: 99 }).maxPlayers, 8);
  assert.equal(new Client({ maxPlayers: "abc" }).maxPlayers, 4);
  assert.equal(new Client({ maxPlayers: 4 }).maxPlayers, 4);
});

test("falls back to local mode when socket.io cannot load", async () => {
  let script = null;
  const rooms = [];
  const statuses = [];
  const env = loadWonderMP({
    onScriptAppend: (el) => {
      script = el;
      el.onerror();
    },
  });
  const client = await env.window.WonderMP.join({ game: "drive", name: "Zed", onRoom: (r) => rooms.push(r), onStatus: (s) => statuses.push(s) });

  assert.equal(script.src, VPS_ORIGIN + "/socket.io/socket.io.js");
  assert.equal(client.mode, "local");
  assert.equal(client.online, false);
  assert.equal(client.code, null);
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].status, "local");
  assert.equal(rooms[0].players.length, 1);
  assert.equal(rooms[0].players[0].id, "local");
  assert.equal(rooms[0].players[0].name, "Zed");
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].online, false);
  assert.match(statuses[0].reason, /unreachable/);
  assert.equal(client.inviteUrl(), env.location.href.split("?")[0]);
});

test("falls back to local mode when the socket fails to connect", async () => {
  const io = makeIo();
  const statuses = [];
  const env = loadWonderMP({ io });
  const promise = env.window.WonderMP.join({ game: "drive", onStatus: (s) => statuses.push(s) });
  await flush();
  io.created[0].fire("connect_error", new Error("refused"));
  const client = await promise;
  assert.equal(client.mode, "local");
  assert.equal(client.online, false);
  assert.match(statuses.at(-1).reason, /refused/);
});

test("joins ?room= from the URL, uppercased, on <origin>/mp", async () => {
  const io = makeIo(defaultJoinResponse);
  const env = loadWonderMP({ io, href: "https://game.test/apps/drive/index.html?room=ab12" });
  const promise = env.window.WonderMP.join({ game: "drive" });
  await flush();
  const socket = io.created[0];
  assert.equal(socket.url, VPS_ORIGIN + "/mp");
  assert.equal(socket.opts.transports[0], "websocket");
  assert.equal(socket.opts.transports[1], "polling");
  socket.fire("connect");
  const client = await promise;
  assert.equal(client.online, true);
  assert.equal(client.mode, "online");
  assert.equal(client.code, "AB12");
  assert.equal(client.playerId, "p1");
  assert.equal(client.isHost, true);
  const join = socket.emitted.find((e) => e.event === "mp:join");
  assert.equal(join.args[0].code, "AB12");
  assert.equal(join.args[0].game, "drive");
});

test("an explicit opts.code wins over the URL room code", async () => {
  const io = makeIo(defaultJoinResponse);
  const env = loadWonderMP({ io, href: "https://game.test/apps/drive/index.html?room=ab12" });
  const promise = env.window.WonderMP.join({ game: "drive", code: "zz99" });
  await flush();
  io.created[0].fire("connect");
  await promise;
  const join = io.created[0].emitted.find((e) => e.event === "mp:join");
  assert.equal(join.args[0].code, "ZZ99");
});

test("create() emits mp:create when there is no room code", async () => {
  const io = makeIo(defaultJoinResponse);
  const env = loadWonderMP({ io, href: "https://game.test/" });
  const promise = env.window.WonderMP.create({ game: "dweebs", name: "Host", maxPlayers: 3, meta: { v: 2 } });
  await flush();
  const socket = io.created[0];
  socket.fire("connect");
  await promise;
  const create = socket.emitted.find((e) => e.event === "mp:create");
  assert.ok(create, "mp:create emitted");
  assert.equal(create.args[0].game, "dweebs");
  assert.equal(create.args[0].name, "Host");
  assert.equal(create.args[0].maxPlayers, 3);
  assert.equal(create.args[0].meta.v, 2);
  assert.equal(create.args[0].code, undefined);
  assert.equal(socket.emitted.some((e) => e.event === "mp:join"), false);
});

test("remembers join credentials and normalizes the room code in the URL", async () => {
  const { client, env } = await joinOnline({ opts: { game: "drive" }, href: "https://game.test/apps/drive/index.html?room=ab12" });
  assert.equal(env.sessionStorage.getItem("wondermp:drive:token"), "tok-1");
  assert.equal(env.sessionStorage.getItem("wondermp:drive:playerId"), "p1");
  assert.equal(env.localStorage.getItem("wondermp_name"), "Player");
  assert.equal(env.history.calls.length, 1);
  assert.match(env.history.calls[0], /room=AB12/);
  assert.match(env.location.href, /room=AB12/);
  assert.match(client.inviteUrl(), /room=AB12/);
});

test("dispatches mp:msg, mp:state, mp:room and mp:closed to callbacks", async () => {
  const messages = [];
  const states = [];
  const rooms = [];
  const statuses = [];
  const { client, socket } = await joinOnline({
    opts: {
      game: "drive",
      onMsg: (m) => messages.push(m),
      onState: (s, from) => states.push([s, from]),
      onRoom: (r) => rooms.push(r),
      onStatus: (s) => statuses.push(s),
    },
  });
  assert.equal(rooms.length, 1, "initial room callback from join");

  const msg = { event: "move", data: { x: 1 }, from: "p2", fromName: "Bob" };
  socket.fire("mp:msg", msg);
  assert.deepEqual(messages, [msg]);

  socket.fire("mp:state", { state: { turn: 2 }, from: "p1" });
  assert.deepEqual(states, [[{ turn: 2 }, "p1"]]);

  socket.fire("mp:room", { code: "AB12", hostId: "p2", players: [{ id: "p2", connected: true }] });
  assert.equal(rooms.length, 2);
  assert.equal(client.isHost, false, "host changed to p2");
  assert.deepEqual(client.players, [{ id: "p2", connected: true }]);

  socket.fire("disconnect", "transport close");
  assert.equal(client.online, false);
  assert.equal(client.reconnecting, true);
  assert.equal(statuses.at(-1).reconnecting, true);
  assert.equal(statuses.at(-1).reason, "transport close");

  socket.fire("mp:closed", { code: "AB12" });
  assert.equal(client.online, false);
  assert.equal(client.reconnecting, false);
  assert.equal(client.room, null);
  assert.equal(statuses.at(-1).closed, true);
});

test("send/setState/setReady only act when online (setState host-only)", async () => {
  const { client, socket } = await joinOnline({});
  assert.equal(client.isHost, true);

  assert.equal(client.send("move", { x: 1 }), true);
  let last = socket.emitted.at(-1);
  assert.equal(last.event, "mp:msg");
  assert.equal(last.args[0].event, "move");
  assert.equal(last.args[0].data.x, 1);

  assert.equal(client.setState({ turn: 1 }), true);
  last = socket.emitted.at(-1);
  assert.equal(last.event, "mp:state");
  assert.equal(last.args[0].state.turn, 1);

  client.setReady(true);
  last = socket.emitted.at(-1);
  assert.equal(last.event, "mp:ready");
  assert.equal(last.args[0].ready, true);

  const guest = await joinOnline({ respond: () => ({ ...defaultJoinResponse(), playerId: "p2" }) });
  assert.equal(guest.client.isHost, false);
  assert.equal(guest.client.setState({ turn: 2 }), false, "non-host cannot set state");
  assert.equal(guest.socket.emitted.some((e) => e.event === "mp:state"), false);
  assert.equal(guest.client.send("chat", "hi"), true, "non-host can still send messages");
});

test("leave() emits mp:leave, disconnects and clears room state", async () => {
  const { client, socket } = await joinOnline({});
  client.leave();

  assert.ok(socket.emitted.some((e) => e.event === "mp:leave"));
  assert.equal(socket.disconnected, true);
  assert.equal(client.online, false);
  assert.equal(client._socket, null);
  assert.equal(client.room, null);
  assert.equal(client.code, null);
  assert.equal(client.playerId, null);
  assert.equal(client.isHost, false);
  assert.equal(client.players.length, 0);
  assert.equal(client.send("x"), false);
  assert.equal(client.setState({ a: 1 }), false);
  await assert.rejects(client.ping(), /offline/);
});
