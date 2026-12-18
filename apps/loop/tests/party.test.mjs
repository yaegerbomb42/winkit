/* Zero-dependency tests for the Loop watch-together transport (party.js).
 *
 * party.js is a plain browser IIFE, so each test loads it into a VM context
 * with a fake `window` and a fake `WonderMP` client. The fake client exposes
 * the surface party.js relies on (join/create, setState, send, online, isHost,
 * code, playerId, room, leave, _socket) so snapshots and reconnect wiring can
 * be driven deterministically.
 *
 * Run with: npm test   (from apps/loop)
 */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const partySrc = readFileSync(join(here, "..", "party.js"), "utf8");
const watchHtml = readFileSync(join(here, "..", "watch", "index.html"), "utf8");

/* ---------- fakes ---------- */

function makeSocket() {
  const listeners = new Map();
  return {
    emitted: [],
    disconnected: false,
    connected: true,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    off(event, fn) {
      const arr = listeners.get(event) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    listenerCount(event) {
      return (listeners.get(event) || []).length;
    },
    fire(event, arg) {
      if (event === "connect") this.connected = true;
      if (event === "disconnect") this.connected = false;
      (listeners.get(event) || []).slice().forEach((fn) => fn(arg));
    },
    emit(event, payload, ack) {
      this.emitted.push({ event, payload, ack });
    },
    disconnect() {
      this.disconnected = true;
      this.fire("disconnect", "io client disconnect");
    },
  };
}

/* Controllable setTimeout/clearTimeout so rejoin timeouts never wait. */
function makeTimers() {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeout(fn) {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    runAll() {
      for (const [id, fn] of [...pending.entries()]) {
        if (!pending.has(id)) continue;
        pending.delete(id);
        fn();
      }
    },
    pendingCount() {
      return pending.size;
    },
  };
}

function makeClient(opts, socket) {
  opts = opts || {};
  const client = {
    game: "loop",
    name: opts.name || "Guest",
    online: opts.online !== false,
    mode: opts.mode || "online",
    code: opts.code || "ROOM1",
    playerId: opts.playerId || "guest-1",
    isHost: Boolean(opts.isHost),
    room: { code: opts.code || "ROOM1", hostId: opts.hostId || "host-1", players: [] },
    _socket: socket || makeSocket(),
    states: [],
    sent: [],
    left: false,
    setState(state) {
      this.states.push(state);
      return true;
    },
    send(event, data) {
      this.sent.push({ event, data });
      return true;
    },
    setReady(ready) {
      this.ready = ready;
    },
    setStatus(status) {
      this.status = status;
    },
    inviteUrl() {
      return "https://example.test/apps/loop/?room=" + this.code;
    },
    leave() {
      this.left = true;
      this.online = false;
      if (this._socket) this._socket.disconnect();
    },
    _applyRoom(room) {
      this.room = room;
      this.code = room.code;
      this.isHost = room.hostId === this.playerId;
    },
  };
  return client;
}

/* Load party.js into a fresh VM context. `enqueue()` prepares the client that
 * the next join/create call resolves with. */
function loadParty(opts) {
  opts = opts || {};
  const windowObj = {};
  const queued = [];
  const joins = [];

  function settle(joinOpts, create) {
    const entry = queued.shift() || {};
    const socket = entry.socket || makeSocket();
    const client = makeClient(
      Object.assign({ name: joinOpts.name }, entry.clientOpts || {}),
      socket
    );
    client.create = create;
    joins.push({ opts: joinOpts, client, socket });
    return Promise.resolve(client);
  }

  windowObj.WonderMP = {
    join(joinOpts) { return settle(joinOpts, false); },
    create(joinOpts) { return settle(joinOpts, true); },
  };

  const timers = opts.timers || { setTimeout, clearTimeout };
  const sandbox = {
    console,
    window: windowObj,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  };
  if (opts.sessionStorage) sandbox.sessionStorage = opts.sessionStorage;
  vm.runInNewContext(partySrc, sandbox, { filename: "party.js" });

  return {
    LoopParty: windowObj.LoopParty,
    enqueue(clientOpts, socket) { queued.push({ clientOpts, socket }); },
    joins,
  };
}

function video(id, extra) {
  return Object.assign({
    id,
    sourceId: id.replace(/^yt_/, ""),
    title: "Title " + id,
    source: "YouTube",
    embed: "https://www.youtube.com/embed/" + id,
    thumb: "https://img.example/" + id + ".jpg",
    duration: "1:23",
    uploader: "Uploader",
    views: "10 views",
    quality: "HD",
    category: "Tech",
    contentType: "short",
  }, extra || {});
}

function snapshot(seq, extra) {
  return Object.assign({ t: "loop", seq, at: 1000, video: { id: "yt_a", title: "A" } }, extra || {});
}

/* ---------- host snapshots ---------- */

test("host push increments seq and sends the full snapshot", async () => {
  const h = loadParty();
  h.enqueue({ isHost: true, playerId: "host-1", hostId: "host-1", code: "ROOM1" });
  const client = await h.LoopParty.open({ create: true, name: "Host" });

  assert.equal(h.LoopParty.isHost(), true);

  assert.equal(h.LoopParty.hostVideo(video("yt_one", { secret: "not sent" }), { playing: false, pos: 0, goAt: 0 }), true);
  assert.equal(client.states.length, 1);
  let s = client.states[0];
  assert.equal(s.t, "loop");
  assert.equal(s.seq, 1);
  assert.equal(s.by, "Host");
  assert.equal(typeof s.at, "number");
  assert.equal(s.video.id, "yt_one");
  assert.equal(s.video.title, "Title yt_one");
  assert.equal(s.video.secret, undefined, "slimVideo only sends known fields");
  assert.equal(s.playing, false);
  assert.equal(s.pos, 0);

  assert.equal(h.LoopParty.hostPlayback({ playing: true, pos: 12 }), true);
  s = client.states[1];
  assert.equal(s.seq, 2);
  assert.equal(s.video.id, "yt_one", "playback snapshots keep the video");
  assert.equal(s.playing, true);
  assert.equal(s.pos, 12);

  assert.equal(h.LoopParty.hostVideo(video("yt_two")), true);
  s = client.states[2];
  assert.equal(s.seq, 3);
  assert.equal(s.video.id, "yt_two");
  assert.equal(s.playing, true, "full snapshot keeps the rest of the state");
  assert.equal(s.pos, 12);
  assert.equal(h.LoopParty.snapshot().seq, 3);

  assert.equal(h.LoopParty.hostVideo(null), false, "null video is rejected");
  assert.equal(h.LoopParty.hostVideo({}), false, "video without an id is rejected");
  assert.equal(client.states.length, 3);
});

/* ---------- guest snapshots ---------- */

test("guest applies only newer seq (stale and duplicate ignored)", async () => {
  const h = loadParty();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1", code: "ROOM1" });
  const client = await h.LoopParty.open({ code: "ROOM1", name: "Guest" });
  const syncs = [];
  h.LoopParty.configure({ onSync: (s) => syncs.push(s.seq) });

  const onState = h.joins[0].opts.onState;
  onState(snapshot(2), "host-1");
  onState(snapshot(2), "host-1"); // duplicate
  onState(snapshot(1), "host-1"); // stale
  assert.deepEqual(syncs, [2]);
  assert.equal(h.LoopParty.snapshot().seq, 2);

  onState(snapshot(3), "host-1");
  assert.deepEqual(syncs, [2, 3]);
  assert.equal(h.LoopParty.snapshot().seq, 3);

  // Our own snapshot echoed back by the room is not applied.
  onState(snapshot(4), client.playerId);
  assert.deepEqual(syncs, [2, 3]);
});

test("guest ignores malformed snapshots and state from other guests", async () => {
  const h = loadParty();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1", code: "ROOM1" });
  await h.LoopParty.open({ code: "ROOM1", name: "Guest" });
  const syncs = [];
  h.LoopParty.configure({ onSync: (s) => syncs.push(s.seq) });

  const onState = h.joins[0].opts.onState;
  const bad = [
    null,
    undefined,
    "nope",
    42,
    [],
    {},
    { t: "other", seq: 9, video: { id: "yt_x" } },
    { t: "loop", video: { id: "yt_x" } },                    // no seq
    { t: "loop", seq: "9", video: { id: "yt_x" } },          // seq not a number
    { t: "loop", seq: -1, video: { id: "yt_x" } },
    { t: "loop", seq: NaN, video: { id: "yt_x" } },
    { t: "loop", seq: Infinity, video: { id: "yt_x" } },     // would poison the guard
    { t: "loop", seq: 9, video: null },                       // null video
  ];
  bad.forEach((state) => onState(state, "host-1"));
  assert.deepEqual(syncs, [], "nothing malformed reaches onSync");

  // A guest cannot advance the guard with a huge seq.
  onState({ t: "loop", seq: 1e9, video: { id: "yt_fake" } }, "guest-2");
  assert.deepEqual(syncs, []);

  onState(snapshot(4), "host-1");
  assert.deepEqual(syncs, [4]);
  onState(snapshot(5), "host-1");
  assert.deepEqual(syncs, [4, 5]);
});

/* ---------- session lifecycle ---------- */

test("leave resets the session and the seq guard", async () => {
  const h = loadParty();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1", code: "ROOM1" });
  const client = await h.LoopParty.open({ code: "ROOM1", name: "Guest" });
  h.joins[0].opts.onState(snapshot(3), "host-1");
  assert.equal(h.LoopParty.snapshot().seq, 3);

  const sessions = [];
  h.LoopParty.configure({ onSession: (s) => sessions.push(s) });
  h.LoopParty.leave();

  assert.equal(client.left, true);
  assert.equal(h.LoopParty.online(), false);
  assert.equal(h.LoopParty.code(), null);
  assert.equal(h.LoopParty.snapshot(), null);
  assert.equal(sessions.at(-1).online, false);
  assert.equal(sessions.at(-1).isHost, false);

  // A new session starts from seq 1 again.
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1", code: "ROOM2" });
  await h.LoopParty.open({ code: "ROOM2", name: "Guest" });
  h.joins[1].opts.onState(snapshot(1), "host-1");
  assert.equal(h.LoopParty.snapshot().seq, 1);
});

test("reconnect listeners are wired once and removed on leave", async () => {
  const h = loadParty();
  const socket = makeSocket();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1" }, socket);
  await h.LoopParty.open({ code: "ROOM1", name: "Guest" });
  assert.equal(socket.listenerCount("connect"), 1);
  assert.equal(socket.listenerCount("disconnect"), 1);

  h.LoopParty.leave();
  assert.equal(socket.listenerCount("connect"), 0);
  assert.equal(socket.listenerCount("disconnect"), 0);

  // Reusing the same socket must not double-wire, and leaving must not look
  // like an unexpected disconnect.
  const statuses = [];
  h.LoopParty.configure({ onStatus: (s) => statuses.push(s.kind) });
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1" }, socket);
  await h.LoopParty.open({ code: "ROOM1", name: "Guest" });
  assert.equal(socket.listenerCount("connect"), 1);
  h.LoopParty.leave();
  assert.equal(statuses.includes("reconnecting"), false);
});

test("reconnect rejoins the room with the saved token", async () => {
  const timers = makeTimers();
  const h = loadParty({
    sessionStorage: { getItem: (k) => (k === "wondermp:loop:token" ? "tok" : null), setItem() {} },
    timers,
  });
  const socket = makeSocket();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1", code: "ROOM1" }, socket);
  await h.LoopParty.open({ code: "ROOM1", name: "Guest" });

  const statuses = [];
  h.LoopParty.configure({ onStatus: (s) => statuses.push(s.kind) });
  socket.fire("disconnect", "transport close");
  assert.deepEqual(statuses, ["reconnecting"]);

  socket.fire("connect");
  assert.deepEqual(statuses, ["reconnecting", "rejoining"]);
  assert.equal(timers.pendingCount(), 1, "rejoin is bounded by a timeout");
  const joinCall = socket.emitted.find((x) => x.event === "mp:join");
  assert.equal(joinCall.payload.token, "tok");
  assert.equal(joinCall.payload.code, "ROOM1");

  joinCall.ack({ ok: true, room: { code: "ROOM1", hostId: "host-1" }, state: snapshot(1) });
  assert.deepEqual(statuses, ["reconnecting", "rejoining", "reconnected"]);
  assert.equal(timers.pendingCount(), 0, "ack clears the timeout");
  assert.equal(h.LoopParty.snapshot().seq, 1);
});

test("reconnect join times out into local mode", async () => {
  const timers = makeTimers();
  const h = loadParty({
    sessionStorage: { getItem: (k) => (k === "wondermp:loop:token" ? "tok" : null), setItem() {} },
    timers,
  });
  const socket = makeSocket();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1", code: "ROOM1" }, socket);
  await h.LoopParty.open({ code: "ROOM1", name: "Guest" });

  const events = [];
  h.LoopParty.configure({ onStatus: (s) => events.push(s) });
  socket.fire("disconnect", "transport close");
  socket.fire("connect");
  assert.equal(timers.pendingCount(), 1);
  const joinCall = socket.emitted.find((x) => x.event === "mp:join");
  assert.ok(joinCall, "rejoin was attempted");

  timers.runAll();
  assert.equal(timers.pendingCount(), 0);
  const last = events.at(-1);
  assert.equal(last.online, false);
  assert.equal(last.kind, "rejoin-timeout");
  assert.match(last.reason, /didn't answer/);
  assert.equal(h.LoopParty.online(), false);
  assert.equal(h.joins[0].client.mode, "local", "fell back to local mode");

  // A late ack is ignored and no further rejoin is attempted.
  joinCall.ack({ ok: true, room: { code: "ROOM1", hostId: "host-1" }, state: snapshot(1) });
  assert.equal(events.some((s) => s.kind === "reconnected"), false);
  assert.equal(h.LoopParty.snapshot(), null);
  socket.fire("connect");
  assert.equal(socket.emitted.filter((x) => x.event === "mp:join").length, 1);
});

test("host actions are gated while the socket is disconnected", async () => {
  const h = loadParty();
  const socket = makeSocket();
  h.enqueue({ isHost: true, playerId: "host-1", hostId: "host-1" }, socket);
  const client = await h.LoopParty.open({ create: true, name: "Host" });
  assert.equal(h.LoopParty.hostVideo(video("yt_a")), true);
  assert.equal(client.states.length, 1);
  assert.equal(h.LoopParty.online(), true);
  assert.equal(h.LoopParty.isHost(), true);

  socket.fire("disconnect", "transport close");
  assert.equal(h.LoopParty.online(), false);
  assert.equal(h.LoopParty.isHost(), false);
  assert.equal(h.LoopParty.hostPlayback({ playing: true, pos: 5 }), false);
  assert.equal(h.LoopParty.hostStart(Date.now() + 1000), false);
  assert.equal(h.LoopParty.sendChat("hi"), false);
  h.LoopParty.setReady(true);
  assert.equal(client.ready, undefined, "ready is not sent on a dead socket");
  assert.equal(client.states.length, 1, "nothing was pushed while offline");

  socket.fire("connect");
  assert.equal(h.LoopParty.online(), true);
  assert.equal(h.LoopParty.isHost(), true);
  assert.equal(h.LoopParty.hostPlayback({ playing: true, pos: 5 }), true);
});

/* ---------- chat ---------- */

test("sendChat trims and rejects empty or oversized text", async () => {
  const h = loadParty();
  h.enqueue({ isHost: false, playerId: "guest-1", hostId: "host-1" });
  await h.LoopParty.open({ code: "ROOM1", name: "Guest" });
  const client = h.joins[0].client;

  assert.equal(h.LoopParty.sendChat("  hello  "), true);
  assert.equal(client.sent.at(-1).event, "chat");
  assert.equal(client.sent.at(-1).data.text, "hello");

  assert.equal(h.LoopParty.sendChat("   "), false);
  assert.equal(h.LoopParty.sendChat(""), false);
  assert.equal(h.LoopParty.sendChat(null), false);
  assert.equal(client.sent.length, 1);

  assert.equal(h.LoopParty.sendChat("x".repeat(450)), true);
  assert.equal(client.sent.at(-1).data.text.length, 300);

  h.LoopParty.leave();
  assert.equal(h.LoopParty.sendChat("still there?"), false, "offline chat is rejected");
});

/* ---------- legacy watch redirect ---------- */

function redirectTarget(search, hash) {
  // watch/index.html now also carries the canonical YAEGER_API_BRIDGE script;
  // pick the redirect script (the one using location.replace), not the first.
  const scripts = [...watchHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const script = scripts.find((s) => s.includes("location.replace"));
  assert.ok(script, "redirect script present in watch/index.html");
  let replaced = null;
  const sandbox = {
    URL,
    URLSearchParams,
    location: {
      search,
      hash,
      href: "https://example.test/apps/loop/watch/",
      replace(url) { replaced = url; },
    },
  };
  vm.runInNewContext(script, sandbox);
  return replaced;
}

test("watch/index.html redirects legacy links to the app", () => {
  assert.match(watchHtml, /location\.replace/);
  assert.match(watchHtml, /\["room", "q", "api"\]/);

  assert.equal(redirectTarget("?id=abc", ""), "https://example.test/apps/loop/?id=abc");
  assert.equal(redirectTarget("?v=xyz", ""), "https://example.test/apps/loop/?id=xyz");
  assert.equal(
    redirectTarget("?id=abc&room=R1&q=cats&api=https%3A%2F%2Fapi.example", "#t=10"),
    "https://example.test/apps/loop/?id=abc&room=R1&q=cats&api=https%3A%2F%2Fapi.example#t=10"
  );
  assert.equal(redirectTarget("?unrelated=1", ""), "https://example.test/apps/loop/");
});
