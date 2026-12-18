/**
 * Arena server robustness: connection caps (global + per-IP behind a
 * trusted proxy), ping rate limit, never-join deadline, stale input
 * rejection, and no stale event backlog for the first joiner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, clientIpKey } from '../server/index.ts';
import { Arena, mulberry32 } from '../server/sim.ts';
import { EV, NEUTRAL_INPUT, PROTOCOL_VERSION } from '../shared/protocol.ts';

const { io } = createRequire(new URL('../server/package.json', import.meta.url))('socket.io-client');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(port, opts = {}) {
  return io(`http://127.0.0.1:${port}`, {
    transports: ['polling'],
    reconnection: false,
    forceNew: true,
    ...opts,
  });
}

function join(socket, name = 'P') {
  return new Promise((resolve) => {
    // Generous backstop: the full suite runs many files on few CPUs.
    // Refused sockets resolve fast via disconnect.
    const timer = setTimeout(() => resolve(null), 4000);
    socket.once('disconnect', () => { clearTimeout(timer); resolve(null); });
    socket.emit(EV.join, { v: PROTOCOL_VERSION, name }, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function withServer(opts, fn) {
  const srv = await startServer({ port: 0, host: '127.0.0.1', log: () => {}, ...opts });
  try {
    await fn(srv);
  } finally {
    await srv.close();
  }
}

test('clientIpKey: proxy XFF last entry wins, private peers exempt', () => {
  // Client-supplied prefix is spoofable; the proxy-appended last entry counts.
  assert.equal(clientIpKey('172.17.0.1', '9.9.9.9, 203.0.113.7', true), '203.0.113.7');
  assert.equal(clientIpKey('172.17.0.1', '203.0.113.7', true), '203.0.113.7');
  // XFF ignored without trust; the private proxy address is exempt.
  assert.equal(clientIpKey('172.17.0.1', '203.0.113.7', false), null);
  assert.equal(clientIpKey('127.0.0.1', undefined, false), null);
  assert.equal(clientIpKey('192.168.1.5', undefined, false), null);
  assert.equal(clientIpKey('::1', undefined, false), null);
  assert.equal(clientIpKey('::ffff:203.0.113.7', undefined, false), '203.0.113.7');
  assert.equal(clientIpKey('203.0.113.7', undefined, false), '203.0.113.7');
  // Garbage XFF falls back to the socket address instead of a junk bucket.
  assert.equal(clientIpKey('203.0.113.7', 'not-an-ip!!', true), '203.0.113.7');
  assert.equal(clientIpKey(undefined, undefined, true), null);
});

test('per-IP cap: one host cannot fill every seat; other IPs unaffected', async () => {
  await withServer({ trustProxy: true, maxConnectionsPerIp: 2 }, async (srv) => {
    const as = (xff) => connect(srv.port, { extraHeaders: { 'x-forwarded-for': xff } });
    const a = as('203.0.113.7');
    const b = as('198.51.100.1, 203.0.113.7'); // spoofed prefix, same real IP
    assert.equal((await join(a, 'A'))?.ok, true);
    assert.equal((await join(b, 'B'))?.ok, true);

    const c = as('203.0.113.7');
    assert.equal(await join(c, 'C'), null, 'third socket from same IP refused');
    await sleep(150);
    assert.equal(c.connected, false);

    const d = as('203.0.113.8');
    assert.equal((await join(d, 'D'))?.ok, true, 'different IP still joins');

    // A freed slot can be reused.
    a.disconnect();
    await sleep(700);
    const e = as('203.0.113.7');
    assert.equal((await join(e, 'E'))?.ok, true, 'slot freed on disconnect');
    for (const s of [b, c, d, e]) s.disconnect();
  });
});

test('global cap bounds total sockets even from exempt loopback', async () => {
  await withServer({ maxConnections: 2 }, async (srv) => {
    const a = connect(srv.port);
    const b = connect(srv.port);
    assert.equal((await join(a, 'A'))?.ok, true);
    assert.equal((await join(b, 'B'))?.ok, true);
    const c = connect(srv.port);
    assert.equal(await join(c, 'C'), null, 'third socket over global cap refused');
    a.disconnect(); b.disconnect(); c.disconnect();
  });
});

test('ping flood is rate-limited, normal ping still answers', async () => {
  await withServer({}, async (srv) => {
    const s = connect(srv.port);
    await new Promise((r) => s.on('connect', r));
    let acks = 0;
    for (let i = 0; i < 40; i++) s.emit(EV.ping, 0, () => acks++);
    await sleep(500);
    assert.ok(acks >= 5, `some pings answered (${acks})`);
    assert.ok(acks < 40, `flood capped (${acks}/40 acked)`);
    s.disconnect();
  });
});

test('never-join sockets are disconnected; joined players are not', async () => {
  await withServer({ joinTimeoutMs: 300 }, async (srv) => {
    const idle = connect(srv.port);
    const player = connect(srv.port);
    assert.equal((await join(player, 'P'))?.ok, true);
    await sleep(900);
    assert.equal(idle.connected, false, 'idle socket dropped at deadline');
    assert.equal(player.connected, true, 'joined player survives deadline');
    // Leaving re-arms the deadline.
    player.emit(EV.leave);
    await sleep(900);
    assert.equal(player.connected, false, 'post-leave idle socket dropped');
    idle.disconnect(); player.disconnect();
  });
});

test('malformed join/input payloads do not crash or seat the socket', async () => {
  await withServer({}, async (srv) => {
    const s = connect(srv.port);
    await new Promise((r) => s.on('connect', r));
    // Valid-but-oversized first: the join bucket (burst 5) rate-limits later tries.
    for (const bad of [{ v: PROTOCOL_VERSION, name: 'x'.repeat(5000) }, null, 'x', [1, 2], 42]) {
      const res = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(null), 4000);
        s.emit(EV.join, bad, (r) => { clearTimeout(t); resolve(r); });
      });
      if (bad && typeof bad === 'object' && !Array.isArray(bad) && bad.v === PROTOCOL_VERSION) {
        assert.equal(res?.ok, true, 'oversized name is sanitised, join succeeds');
      } else {
        assert.equal(res?.ok, false, `rejected: ${JSON.stringify(bad)?.slice(0, 30)}`);
      }
    }
    for (const bad of [null, 'x', [1], { seq: 'a', aimAngle: Infinity }, { seq: -5 }]) {
      s.emit(EV.input, bad);
    }
    await sleep(200);
    assert.equal(s.connected, true, 'server and socket survive garbage input');
    const health = await fetch(`http://127.0.0.1:${srv.port}/healthz?probe=1`);
    assert.equal(health.status, 200, 'healthz tolerates a query string');
    s.disconnect();
  });
});

test('sim: stale input seq is dropped, newer and reset seqs apply', () => {
  const arena = new Arena({ botFill: false, rng: mulberry32(7) });
  const p = arena.addHuman('P');
  const inp = (seq, left) => ({ ...NEUTRAL_INPUT, seq, left });
  arena.setInput(p.id, inp(10, true));
  assert.equal(p.input.left, true);
  arena.setInput(p.id, inp(9, false)); // reordered old packet
  assert.equal(p.input.left, true, 'stale seq ignored');
  arena.setInput(p.id, inp(10, false)); // duplicate
  assert.equal(p.input.left, true, 'duplicate seq ignored');
  arena.setInput(p.id, inp(11, false));
  assert.equal(p.input.left, false, 'newer seq applies');
  arena.setInput(p.id, inp(0, true)); // unsequenced neutral-style input
  assert.equal(p.input.left, true, 'seq 0 always applies');
});

test('sim: drainEvents clears the bot-only backlog', () => {
  const arena = new Arena({ rng: mulberry32(3) }); // bots fill, no humans
  for (let i = 0; i < 30 * 20; i++) arena.step(1 / 30);
  arena.drainEvents();
  const snap = arena.snapshot(0, Date.now(), false);
  assert.equal(snap.events.length, 0, 'first joiner sees no stale events');
});
