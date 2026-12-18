// MP core regression suite: /mp room lifecycle, hardening guards, reconnect
// hold + expiry, and the public /api/mp/rooms listing.
//
// Runs against the real server.mjs + realtime.mjs on a private port, with the
// reconnect hold/sweep timings shortened via env (defaults are unchanged in
// production: hold 20s, sweep 10s).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const PORT = 18931;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HOLD_MS = 2500;   // MP_RECONNECT_HOLD_MS for this suite
const SWEEP_MS = 400;   // MP_SWEEP_MS for this suite

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => wait(0);

let server;

function connect() {
  return new Promise((resolve, reject) => {
    const s = io(ORIGIN + "/mp", { transports: ["websocket"], reconnection: false, timeout: 5000 });
    const to = setTimeout(() => reject(new Error("connect timeout")), 6000);
    s.on("connect", () => { clearTimeout(to); resolve(s); });
    s.on("connect_error", (e) => { clearTimeout(to); reject(e); });
  });
}

function emitAck(s, ev, payload) {
  return new Promise((resolve) => {
    s.emit(ev, payload, (res) => resolve(res));
    setTimeout(() => resolve({ timeout: true }), 5000);
  });
}

/** Wait for the first mp:room matching pred, or null on timeout. */
function waitRoom(s, pred = () => true, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const seen = [];
    const done = (v) => { s.off("mp:room", h); resolve(v); };
    const h = (room) => {
      seen.push(room);
      if (pred(room)) done(room);
    };
    s.on("mp:room", h);
    setTimeout(() => done(seen.at(-1) ?? null), timeoutMs);
  });
}

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: {
      ...process.env, PORT: String(PORT),
      MP_RECONNECT_HOLD_MS: String(HOLD_MS), MP_SWEEP_MS: String(SWEEP_MS),
      MP_MAX_CONNECTIONS_PER_IP: "500", // this suite opens many sockets
      LITELLM_URL: "http://127.0.0.1:1", // health probe must fail fast, not hang
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  server.stderr.on("data", (d) => process.stderr.write(`[srv] ${d}`));
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(`${ORIGIN}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > 20000) throw new Error("server never came up");
    await wait(150);
  }
}, 30000);

after(async () => {
  server?.kill("SIGKILL");
  await wait(200);
});

test("create/join/quick-join with sanitization and code validation", async () => {
  const a = await connect();
  const created = await emitAck(a, "mp:create", { game: "tcreate", name: "Alice<script>", maxPlayers: 4 });
  assert.equal(created.ok, true);
  assert.match(created.code, /^[A-Z0-9]{4}$/);
  assert.equal(created.room.players[0].name, "Alicescript", "HTML metachars stripped from names");

  const b = await connect();
  const joined = await emitAck(b, "mp:join", { game: "tcreate", name: "Bob", code: created.code });
  assert.equal(joined.ok, true);
  assert.equal(joined.code, created.code);

  const c = await connect();
  const quick = await emitAck(c, "mp:join", { game: "tcreate", name: "Carol" });
  assert.equal(quick.ok, true);
  assert.equal(quick.code, created.code, "quick-join lands in the open room");

  const d = await connect();
  const bad = await emitAck(d, "mp:join", { game: "tcreate", name: "Dave", code: "!!" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "bad_code", "malformed room code is rejected (main contract; unknown codes are not_found)");

  for (const s of [a, b, c, d]) s.disconnect();
});

test("msg/state relay, oversized payloads dropped, status allowlist", async () => {
  const a = await connect();
  const created = await emitAck(a, "mp:create", { game: "trelay", name: "Host" });
  const b = await connect();
  await emitAck(b, "mp:join", { game: "trelay", name: "Guest", code: created.code });

  const got = { msg: null, state: null };
  b.on("mp:msg", (m) => { got.msg = m; });
  b.on("mp:state", (m) => { got.state = m; });

  a.emit("mp:msg", { event: "move", data: { x: 1 } });
  // mp:state is a volatile latest-wins relay (both PR and main): a snapshot
  // may drop while a peer's transport is busy, and the host republishes on
  // its next tick. Mirror that instead of assuming one-shot delivery.
  for (let i = 0; i < 10 && !got.state; i++) {
    a.emit("mp:state", { state: { score: 42 } });
    await wait(100);
  }
  assert.equal(got.msg?.event, "move");
  assert.equal(got.state?.state.score, 42);

  got.state = null; got.msg = null;
  a.emit("mp:state", { state: { blob: "x".repeat(40000) } });
  a.emit("mp:msg", { event: "big", data: { blob: "x".repeat(20000) } });
  await wait(250);
  assert.equal(got.state, null, "oversized state never relayed");
  assert.equal(got.msg, null, "oversized msg never relayed");

  let room = created.room; // invalid status is ignored: no broadcast, no change
  a.on("mp:room", (r) => { room = r; });
  a.emit("mp:status", { status: "hacked!!!" });
  await wait(250);
  assert.equal(room?.status, "open", "invalid status ignored (allowlist), room stays open");
  a.emit("mp:status", { status: "playing" });
  await wait(250);
  assert.equal(room?.status, "playing");

  a.disconnect(); b.disconnect();
});

test("explicit host leave migrates the crown; token rejoin reclaims the slot", async () => {
  const a = await connect();
  const created = await emitAck(a, "mp:create", { game: "tleave", name: "Host" });
  const b = await connect();
  const joined = await emitAck(b, "mp:join", { game: "tleave", name: "Guest", code: created.code });

  let hostLeft = null;
  b.on("mp:host-left", (m) => { hostLeft = m; });
  await emitAck(a, "mp:leave", {});
  await wait(300);
  assert.equal(hostLeft?.newHostId, joined.playerId, "explicit leave migrates host");

  // Token rejoin: drop the guest, reclaim the same slot on a fresh socket.
  b.disconnect();
  await wait(150);
  const c = await connect();
  const back = await emitAck(c, "mp:join", {
    game: "tleave", name: "Guest", code: created.code,
    token: joined.token, playerId: joined.playerId,
  });
  assert.equal(back.ok, true, "token rejoin succeeds inside the hold window");
  assert.equal(back.playerId, joined.playerId, "same identity");
  assert.equal(back.slot, joined.slot, "same slot");
  a.disconnect(); c.disconnect();
});

test("a host blip promotes an interim host; reclaim inside the hold restores the crown", async () => {
  // Reconciles PR #14 (held-host crown) with main's host/seat lifecycle fix
  // (promote immediately so the room keeps a live authority, mp.test.mjs):
  // the guest is interim host during the drop, and the returning host
  // retakes the crown on token reclaim inside the grace window.
  const h = await connect();
  const created = await emitAck(h, "mp:create", { game: "tblip", name: "Host" });
  const hostId = created.playerId;
  const g = await connect();
  const guest = await emitAck(g, "mp:join", { game: "tblip", name: "Guest", code: created.code });

  let hostLeft = null;
  let lastRoom = null;
  g.on("mp:host-left", (m) => { hostLeft = m; });
  g.on("mp:room", (r) => { lastRoom = r; });

  h.disconnect(); // transport drop (not an explicit leave)
  await wait(400);
  assert.equal(hostLeft?.newHostId, guest.playerId, "interim host promoted immediately (main contract)");
  assert.equal(lastRoom?.hostId, guest.playerId, "room keeps a live authority during the hold");
  const hostRow = lastRoom?.players?.find((p) => p.id === hostId);
  assert.equal(hostRow?.connected, false, "dropped host slot is held, not gone");

  // Reclaim inside the hold: still the same player, still the host.
  const h2 = await connect();
  const back = await emitAck(h2, "mp:join", {
    game: "tblip", name: "Host", code: created.code,
    token: created.token, playerId: hostId,
  });
  assert.equal(back.ok, true);
  assert.equal(back.playerId, hostId);
  await wait(300);
  assert.equal(lastRoom?.hostId, hostId, "reclaimed host retakes the crown");
  const row = lastRoom?.players?.find((p) => p.host);
  assert.equal(row?.connected, true);
  h2.disconnect(); g.disconnect();
});

test("an abandoned hold expires: slot reclaimed never, room closes", async () => {
  const a = await connect();
  const created = await emitAck(a, "mp:create", { game: "texpire", name: "Solo" });
  a.disconnect();

  // Inside the hold: token reclaim still works.
  await wait(Math.floor(HOLD_MS / 3));
  const b = await connect();
  const early = await emitAck(b, "mp:join", {
    game: "texpire", name: "Solo", code: created.code,
    token: created.token, playerId: created.playerId,
  });
  assert.equal(early.ok, true, "reclaim works inside the hold");
  b.disconnect();

  // Past hold + sweep: the slot is gone and the empty room is closed.
  await wait(HOLD_MS + SWEEP_MS * 3 + 500);
  const c = await connect();
  const late = await emitAck(c, "mp:join", {
    game: "texpire", name: "Solo", code: created.code,
    token: created.token, playerId: created.playerId,
  });
  assert.equal(late.ok, false, "expired token cannot reclaim");
  const plain = await emitAck(c, "mp:join", { game: "texpire", name: "Solo", code: created.code });
  assert.equal(plain.error, "not_found", "closed room is gone for good");
  c.disconnect();
});

test("create bursts are rate-limited", async () => {
  const s = await connect();
  let limited = 0;
  for (let i = 0; i < 8; i++) {
    const r = await emitAck(s, "mp:create", { game: "trate", name: "Spam" });
    if (r?.error === "rate_limited") limited++; // main error code (mp.test.mjs)
  }
  assert.ok(limited > 0, `expected rate_limited within 8 creates, got ${limited}`);
  s.disconnect();
});

test("/api/mp/rooms lists only live rooms, newest first, no-store", async () => {
  const a = await connect();
  const created = await emitAck(a, "mp:create", { game: "tlist", name: "Host" });

  const live = await (await fetch(`${ORIGIN}/api/mp/rooms?game=tlist`)).json();
  assert.equal(live.count, 1, "live room is listed");
  assert.equal(live.rooms[0].code, created.code);
  assert.equal(live.rooms[0].players[0].host, true);

  const res = await fetch(`${ORIGIN}/api/mp/rooms?game=tlist`);
  assert.equal(res.headers.get("cache-control"), "no-store");

  // Drop the only player: the room is held server-side but must not be listed.
  a.disconnect();
  await wait(300);
  const ghost = await (await fetch(`${ORIGIN}/api/mp/rooms?game=tlist`)).json();
  assert.equal(ghost.count, 0, "hold-only (ghost) rooms are not listed");

  // Invalid game param must not crash or leak a filter bypass.
  const bad = await fetch(`${ORIGIN}/api/mp/rooms?game=%3Cscript%3E`);
  assert.equal(bad.status, 200);
  const badBody = await bad.json();
  assert.ok(Array.isArray(badBody.rooms));
});

test("stickshot legacy relay: sanitized names, host leave migrates (not closes)", async () => {
  // The legacy /stickshot-style relay lives on the default namespace and has
  // its own room bookkeeping — regression-guard the host migration fix.
  const connectDefault = () => new Promise((resolve, reject) => {
    const s = io(ORIGIN, { transports: ["websocket"], reconnection: false, timeout: 5000 });
    const to = setTimeout(() => reject(new Error("connect timeout")), 6000);
    s.on("connect", () => { clearTimeout(to); resolve(s); });
    s.on("connect_error", (e) => { clearTimeout(to); reject(e); });
  });

  const s1 = await connectDefault();
  const s2 = await connectDefault();
  const created = await emitAck(s1, "room:create", { name: "Host<script>" });
  assert.equal(created.ok, true);
  assert.equal(created.state.players[0].name, "Hostscript", "legacy names sanitized");

  const joined = await emitAck(s2, "room:join", { code: created.code, name: "Guest" });
  assert.equal(joined.ok, true);

  let hostLeft = null;
  let roomState = null;
  s2.on("room:host-left", (m) => { hostLeft = m; });
  s2.on("room:state", (m) => { roomState = m; });
  s1.emit("room:leave"); // explicit host leave
  await wait(400);
  assert.equal(hostLeft?.newHostId, joined.playerId, "host crown migrated, room not closed");
  assert.equal(roomState?.players?.length, 1, "guest still in the room after host leave");
  s1.disconnect(); s2.disconnect();
});
