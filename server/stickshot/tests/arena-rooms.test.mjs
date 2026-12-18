/**
 * Private invite rooms (protocol v2 `join.room`): the same code puts friends
 * in the same arena, different codes are isolated, absent/invalid codes keep
 * the global open-arena behaviour, acks echo the canonical code, and rooms
 * respect caps + idle reaping. Named rooms live outside the arenas[] shard
 * index space, so global overflow/reap behaviour is covered by arena-reap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from '../server/index.ts';
import { EV, PROTOCOL_VERSION, sanitizeRoomCode } from '../shared/protocol.ts';

const { io } = createRequire(new URL('../server/package.json', import.meta.url))('socket.io-client');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = io(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function join(socket, payload = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('join ack timeout')), 4000);
    socket.emit(EV.join, { v: PROTOCOL_VERSION, ...payload }, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

/** Collect every snapshot the socket receives from now on. */
function snaps(socket) {
  const out = [];
  socket.on(EV.snap, (s) => out.push(s));
  return out;
}

async function waitForSnap(list, pred, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const hit = list.find(pred);
    if (hit) return hit;
    await sleep(25);
  }
  throw new Error('timeout waiting for matching snapshot');
}

const health = async (srv) => (await fetch(`http://127.0.0.1:${srv.port}/healthz`)).json();

async function withServer(opts, fn) {
  const srv = await startServer({ port: 0, host: '127.0.0.1', log: () => {}, ...opts });
  const clients = [];
  const open = async () => {
    const s = await connect(srv.port);
    clients.push(s);
    return s;
  };
  try {
    await fn({ srv, open });
  } finally {
    for (const c of clients) c.disconnect();
    await srv.close();
  }
}

test('sanitizeRoomCode canonicalises and validates', () => {
  assert.equal(sanitizeRoomCode('  duo-1 '), 'DUO-1');
  assert.equal(sanitizeRoomCode('abc'), 'ABC');
  assert.equal(sanitizeRoomCode('A1-'), 'A1-');
  assert.equal(sanitizeRoomCode('ABCDEFGHIJKL'), 'ABCDEFGHIJKL'); // 12 = max
  assert.equal(sanitizeRoomCode('ABCDEFGHIJKLM'), null); // 13 = too long
  assert.equal(sanitizeRoomCode('AB'), null); // 2 = too short
  assert.equal(sanitizeRoomCode('-ABC'), null); // must start alphanumeric
  assert.equal(sanitizeRoomCode('bad code'), null);
  assert.equal(sanitizeRoomCode(''), null);
  assert.equal(sanitizeRoomCode(42), null);
  assert.equal(sanitizeRoomCode(null), null);
  assert.equal(sanitizeRoomCode(undefined), null);
});

test('same room code => same arena, both see each other in snaps', async () => {
  await withServer({}, async ({ open }) => {
    const a = await open();
    const b = await open();
    const sa = snaps(a);
    const sb = snaps(b);
    const ra = await join(a, { name: 'A', room: 'DUO-1' });
    const rb = await join(b, { name: 'B', room: ' duo-1 ' }); // case/space-insensitive
    assert.equal(ra.ok, true);
    assert.equal(rb.ok, true);
    assert.equal(ra.room, 'DUO-1', 'ack echoes canonical code');
    assert.equal(rb.room, 'DUO-1');
    assert.equal(ra.arena, -1, 'private room is outside the shard index space');
    assert.equal(rb.arena, -1);

    const seenByA = await waitForSnap(sa, (s) => s.players.some((p) => p.id === rb.playerId));
    assert.ok(seenByA.players.some((p) => p.id === ra.playerId), 'A in its own snap');
    assert.equal(seenByA.humans, 2);
    const seenByB = await waitForSnap(sb, (s) => s.players.some((p) => p.id === ra.playerId));
    assert.ok(seenByB.players.some((p) => p.id === rb.playerId), 'B in its own snap');
  });
});

test('different room codes => isolated arenas', async () => {
  await withServer({}, async ({ open }) => {
    const a = await open();
    const b = await open();
    const sa = snaps(a);
    const sb = snaps(b);
    // Player ids restart per Arena, so compare unique display names here.
    const ra = await join(a, { name: 'Alpha-A', room: 'ALPHA-1' });
    const rb = await join(b, { name: 'Bravo-B', room: 'BRAVO-2' });
    assert.equal(ra.room, 'ALPHA-1');
    assert.equal(rb.room, 'BRAVO-2');
    await waitForSnap(sa, (s) => s.humans === 1);
    await waitForSnap(sb, (s) => s.humans === 1);
    await sleep(200); // several broadcast ticks
    assert.ok(!sa.some((s) => s.players.some((p) => p.name === 'Bravo-B')), 'A never sees B');
    assert.ok(!sb.some((s) => s.players.some((p) => p.name === 'Alpha-A')), 'B never sees A');
  });
});

test('no room code => global open arena (ack.room null)', async () => {
  await withServer({}, async ({ open }) => {
    const a = await open();
    const b = await open();
    const sa = snaps(a);
    const ra = await join(a, { name: 'A' });
    const rb = await join(b, { name: 'B' });
    assert.equal(ra.ok, true);
    assert.equal(ra.room, null);
    assert.equal(rb.room, null);
    assert.equal(ra.arena, rb.arena, 'both in the same global shard');
    const seen = await waitForSnap(sa, (s) => s.players.some((p) => p.id === rb.playerId));
    assert.ok(seen.players.some((p) => p.id === ra.playerId));
  });
});

test('invalid room codes fall back to the global arena', async () => {
  await withServer({}, async ({ open }) => {
    for (const bad of ['no!', 'x', 'AB', 'A'.repeat(13), ' space code ', 42, null, {}]) {
      const s = await open();
      const r = await join(s, { name: 'Fallback', room: bad });
      assert.equal(r.ok, true, `join succeeds for ${JSON.stringify(bad)}`);
      assert.equal(r.room, null, `falls back for ${JSON.stringify(bad)}`);
      assert.equal(r.arena, 0);
      s.emit(EV.leave);
      s.disconnect();
    }
  });
});

test('named room cap and per-room human cap reply server_full', async () => {
  await withServer({ maxNamedRooms: 1, maxHumansPerArena: 1 }, async ({ open }) => {
    const a = await open();
    const b = await open();
    const c = await open();
    assert.equal((await join(a, { room: 'ONE' })).ok, true);
    const roomCap = await join(b, { room: 'TWO' });
    assert.equal(roomCap.ok, false);
    assert.equal(roomCap.error, 'server_full');
    const fullRoom = await join(c, { room: 'ONE' });
    assert.equal(fullRoom.ok, false);
    assert.equal(fullRoom.error, 'server_full');
  });
});

test('healthz reports named rooms without losing existing fields', async () => {
  await withServer({}, async ({ srv, open }) => {
    const h0 = await health(srv);
    assert.equal(h0.rooms, 0);
    const s = await open();
    await join(s, { name: 'A', room: 'HEALTH-1' });
    const h1 = await health(srv);
    assert.equal(h1.rooms, 1);
    assert.equal(h1.players, 1);
    for (const k of ['ok', 'service', 'protocol', 'arenas', 'bots']) assert.ok(k in h1, `health keeps ${k}`);
  });
});

test('idle room is reaped after the grace window; occupied room is not', async () => {
  await withServer({ roomIdleMs: 120 }, async ({ srv, open }) => {
    const s = await open();
    assert.equal((await join(s, { name: 'A', room: 'REAP-1' })).ok, true);
    await sleep(350); // > roomIdleMs while a human is inside
    assert.equal((await health(srv)).rooms, 1, 'occupied room survives');
    s.disconnect();
    await sleep(500);
    assert.equal((await health(srv)).rooms, 0, 'empty room reaped after grace');
  });
});
