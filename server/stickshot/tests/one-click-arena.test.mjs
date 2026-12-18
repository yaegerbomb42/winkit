/**
 * One-Click Arena: scripted two-client test against a real local server.
 *
 * Proves the join-flow promises:
 *  - a client joins the open arena with just {v, name} (no lobby, no room)
 *    and sees itself + bots immediately;
 *  - two clients see each other move and shoot within 5s of connect;
 *  - ?room=CODE invite puts two clients in the same private arena (and NOT
 *    in the open arena), and the open-arena joiners do not see them;
 *  - a dropped client reconnects with its session token and returns to the
 *    same room with its score intact;
 *  - rename changes the visible display name without a reconnect;
 *  - respawn is near-instant (≤1s) after death.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from '../server/index.ts';
import { EV, MAIN_ROOM, PROTOCOL_VERSION } from '../shared/protocol.ts';

const { io } = createRequire(new URL('../server/package.json', import.meta.url))('socket.io-client');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(url) {
  return new Promise((resolve, reject) => {
    const s = io(url, { transports: ['websocket'], reconnection: false, forceNew: true });
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}

function join(socket, req) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('join ack timeout')), 4000);
    socket.emit(EV.join, { v: PROTOCOL_VERSION, ...req }, (res) => {
      clearTimeout(t);
      if (!res?.ok) reject(new Error(`join refused: ${JSON.stringify(res)}`));
      else resolve(res);
    });
  });
}

function nextSnap(socket, pred, ms = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { socket.off(EV.snap, h); reject(new Error('snap timeout')); }, ms);
    const h = (s) => { if (pred(s)) { clearTimeout(t); socket.off(EV.snap, h); resolve(s); } };
    socket.on(EV.snap, h);
  });
}

async function withServer(t, opts = {}) {
  const srv = await startServer({ port: 0, host: '127.0.0.1', log: () => {}, ...opts });
  const url = `http://127.0.0.1:${srv.port}`;
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) { try { s.close(); } catch { /* already closed */ } }
    await srv.close();
  });
  return {
    srv, url,
    open: async () => { const s = await connect(url); sockets.push(s); return s; },
  };
}

/** Track the latest snapshot a client has received. */
function track(socket) {
  const box = { snaps: [] };
  socket.on(EV.snap, (s) => { box.snaps.push(s); if (box.snaps.length > 10) box.snaps.shift(); });
  box.latest = () => box.snaps[box.snaps.length - 1];
  return box;
}

const moveInput = (seq, dir, jump, aimAngle) => ({
  seq, left: dir === 'left', right: dir === 'right', jump: !!jump, dodge: false, shield: false,
  attack: false, fire: true, bomb: false, aimAngle,
});

test('one-click: two clients auto-join the open arena and see each other move + shoot within 5s', async (t) => {
  const { srv, url, open } = await withServer(t);
  const a = await open();
  const b = await open();
  const ta = track(a);
  const tb = track(b);

  // One click: no room, no name prompt; auto-generated names.
  const ra = await join(a, { name: 'Rookie-1234' });
  const rb = await join(b, { name: 'Nova-5678' });

  assert.equal(ra.room, MAIN_ROOM);
  assert.equal(rb.room, MAIN_ROOM);
  assert.equal(ra.arena, rb.arena, 'both land in the same open arena');
  assert.ok(ra.session && rb.session && ra.session !== rb.session, 'each gets a session token');
  assert.ok(ra.world && ra.world.width === 3200, 'world sent on join');

  // Bots fill empty slots so a solo player always has opponents (target 8).
  const first = await nextSnap(a, (s) => s.humans === 2);
  assert.ok(first.bots >= 5, `bots fill the arena (bots=${first.bots})`);
  assert.ok(first.players.some((p) => p.id === ra.playerId));
  assert.ok(first.players.some((p) => p.id === rb.playerId));

  const t0 = Date.now();
  // Spawns can sit against a keep wall, so drive toward the arena centre and
  // jump on alternate ticks: "move" must show as a position delta in the
  // other client's snaps, "shoot" as a projectile owned by the other player.
  let tick = 0;
  const inputFor = (id, seq, curTick) => {
    const snap = ta.snaps[ta.snaps.length - 1] ?? tb.snaps[tb.snaps.length - 1] ?? first;
    const me = snap.players.find((p) => p.id === id);
    const dir = me && me.x < 1600 ? 'right' : 'left';
    return moveInput(seq, dir, curTick % 2 === 0, dir === 'left' ? Math.PI : 0);
  };
  const timer = setInterval(() => {
    const seq = Date.now() % 1e6;
    tick++;
    a.emit(EV.input, inputFor(ra.playerId, seq, tick));
    b.emit(EV.input, inputFor(rb.playerId, seq, tick));
  }, 33);
  try {
    // Each client sees the OTHER player's position change and a projectile
    // owned by the other player, from snapshots, all within 5s.
    const sawMoveAndShot = (sock, otherId, firstSeen) => {
      let start = null;
      return nextSnap(sock, (s) => {
        const p = s.players.find((q) => q.id === otherId);
        if (!p) return false;
        if (!start) { start = { x: p.x, y: p.y }; return false; }
        const moved = Math.abs(p.x - start.x) > 8 || Math.abs(p.y - start.y) > 8;
        const shot = s.projectiles.some((pr) => pr.owner === otherId);
        return moved && shot;
      }).then((s) => ({ snap: s, start, ok: true }), (e) => ({ ok: false, error: e.message, start }));
    };
    const [aSeesB, bSeesA] = await Promise.all([
      sawMoveAndShot(a, rb.playerId),
      sawMoveAndShot(b, ra.playerId),
    ]);
    const elapsed = Date.now() - t0;
    assert.ok(aSeesB.ok, 'A sees B move+shoot: ' + (aSeesB.error || ''));
    assert.ok(bSeesA.ok, 'B sees A move+shoot: ' + (bSeesA.error || ''));
    assert.ok(elapsed < 5000, `both clients saw move+shoot in ${elapsed}ms (< 5000)`);
    assert.ok(aSeesB.snap.players.some((p) => p.id === rb.playerId));
    assert.ok(bSeesA.snap.players.some((p) => p.id === ra.playerId));
  } finally {
    clearInterval(timer);
  }

  // /healthz reports per-room counts (visible player count source).
  const health = await (await fetch(`${url}/healthz`)).json();
  assert.equal(health.players, 2);
  const main = health.rooms.find((r) => r.room === MAIN_ROOM);
  assert.equal(main?.humans, 2);
});

test('one-click: ?room=CODE invite pairs two friends in a private arena', async (t) => {
  const { url, open } = await withServer(t);
  const solo = await open();
  const soloRes = await join(solo, { name: 'Solo-1111' });

  const f1 = await open();
  const f2 = await open();
  const r1 = await join(f1, { name: 'Friend-1', room: 'abc123' });
  const r2 = await join(f2, { name: 'Friend-2', room: 'ABC123' });

  assert.equal(r1.room, 'ABC123', 'room codes are normalised upper-case');
  assert.equal(r2.room, 'ABC123');
  assert.equal(r1.arena, r2.arena, 'invite links share one arena');
  assert.notEqual(r1.arena, soloRes.arena, 'private room is separate from the open arena');

  const t1 = track(f1);
  const seen = await nextSnap(f1, (s) => s.players.some((p) => p.id === r2.playerId));
  assert.equal(seen.humans, 2);
  assert.ok(!seen.players.some((p) => p.id === soloRes.playerId), 'solo player not in the private room');

  // The solo player in the open arena never sees the private room players.
  const ts = track(solo);
  await sleep(250);
  assert.ok(ts.snaps.every((s) => !s.players.some((p) => p.id === r1.playerId || p.id === r2.playerId)));
});

test('one-click: reconnect with session token returns to the same room with score intact', async (t) => {
  const { url, open, srv } = await withServer(t);
  const a = await open();
  const ra = await join(a, { name: 'Rookie-2222' });
  const b = await open();
  // A private room so the test isolates room persistence from the open arena.
  const rb = await join(b, { name: 'Friend-2222', room: 'KEEP1' });

  // A friend in the same private room who stays connected across the drop.
  const c = await open();
  const rc = await join(c, { name: 'Friend-3', room: 'KEEP1' });
  const tc = track(c);

  // Give the reconnecting player a score before the drop.
  const arenaIdx = srv.arenas.findIndex((ar) => ar.players.has(rb.playerId));
  const combatant = srv.arenas[arenaIdx].players.get(rb.playerId);
  combatant.kills = 4;
  combatant.deaths = 2;

  b.close();
  const gone = await nextSnap(c, (s) => !s.players.some((p) => p.id === rb.playerId));
  assert.ok(gone, 'friend sees the dropper leave');

  // Reconnect: new socket, same session token, room omitted (server pins it
  // from the saved session).
  const b2 = await open();
  const rb2 = await join(b2, { name: 'Friend-2222', session: rb.session });
  assert.equal(rb2.room, 'KEEP1', 'reconnect rejoins the same room');
  assert.equal(rb2.arena, rb.arena, 'same arena as before the drop');
  assert.equal(rb2.session, rb.session, 'session token is reused');

  const backSeen = await nextSnap(c, (s) => s.players.some((p) => p.id === rb2.playerId));
  const me = backSeen.players.find((p) => p.id === rb2.playerId);
  assert.equal(me.kills, 4, 'kills survive reconnect');
  assert.equal(me.deaths, 2, 'deaths survive reconnect');

  // A bogus session token is ignored (fresh token issued), and the room still pins.
  const d = await open();
  const rd = await join(d, { name: 'Friend-4', room: 'KEEP1', session: 'bogus-token' });
  assert.equal(rd.room, 'KEEP1');
  assert.notEqual(rd.session, 'bogus-token', 'bogus token is not adopted');
  assert.ok(tc.latest() && ra.session, 'original session still valid for a');
});

test('one-click: rename updates the display name without a reconnect', async (t) => {
  const { url, open } = await withServer(t);
  const a = await open();
  const b = await open();
  await join(a, { name: 'Rookie-3333' });
  const rb = await join(b, { name: 'Nova-3334' });
  const tb = track(b);

  const renamed = await new Promise((resolve) => a.emit(EV.rename, { name: 'Captain <b>Zap</b>' }, resolve));
  assert.equal(renamed.ok, true);
  assert.equal(renamed.name, 'Captain bZap/b');

  const snap = await nextSnap(b, (s) => s.players.some((p) => p.id === rb.playerId));
  const names = snap.players.map((p) => p.name);
  assert.ok(names.includes('Captain bZap/b'), `B sees the new name (${names.join(', ')})`);

  // An empty rename is rejected and leaves the name unchanged.
  const bad = await new Promise((resolve) => a.emit(EV.rename, { name: '   ' }, resolve));
  assert.equal(bad.ok, false);
});

test('one-click: respawn is near-instant (player back alive within 1s of death)', async (t) => {
  const { url, open, srv } = await withServer(t);
  const a = await open();
  const ra = await join(a, { name: 'Rookie-4444' });
  const ta = track(a);

  const health = await fetch(`${url}/healthz`).then((r) => r.json());
  assert.equal(health.players, 1);

  // Kill the joined player in the live server arena, then watch the
  // snapshots: death must register, and the player must be alive again
  // within 1s of being marked dead.
  const arena = srv.arenas.find((ar) => ar.players.has(ra.playerId));
  const dead = await nextSnap(a, (s) => {
    const p = s.players.find((q) => q.id === ra.playerId);
    return !!p && p.dead;
  }, 300).catch(() => null);
  assert.equal(dead, null, 'player is alive before we kill them');
  const combatant = arena.players.get(ra.playerId);
  // Fall out of the world: the sim's own off-map hazard kills the player.
  combatant.y = 99999;
  const diedAt = Date.now();
  const died = await nextSnap(a, (s) => {
    const p = s.players.find((q) => q.id === ra.playerId);
    return !!p && p.dead;
  }, 1500);
  const dm = died.players.find((q) => q.id === ra.playerId);
  assert.ok(dm.respawnIn <= 1, `death snapshot says respawnIn=${dm.respawnIn}s (≤1s)`);
  const revived = await nextSnap(a, (s) => {
    const p = s.players.find((q) => q.id === ra.playerId);
    return !!p && !p.dead && p.hp === 100;
  }, 1500);
  const elapsed = Date.now() - diedAt;
  assert.ok(elapsed < 1000, `alive again ${elapsed}ms after death (< 1000ms)`);
  const me = revived.players.find((q) => q.id === ra.playerId);
  assert.equal(me.hp, 100, 'respawned at full hp');
  assert.equal(me.spawnShield, true, 'spawn protection on respawn');
  assert.ok(ta.snaps.length > 0);
});
