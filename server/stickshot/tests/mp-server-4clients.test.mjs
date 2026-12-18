// tests/mp-server-4clients.test.mjs — boots the real relay server on a
// random local port and drives 4 headless Socket.IO clients through a
// full session: create, 3 joins, a full 5th, input relay to the host,
// snapshot fan-out to guests, reconnect with token, leave, host close,
// and CORS origin checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const { startServer } = await import('../server/relay-v1.ts');
const { EV, PROTOCOL_VERSION } = await import('../shared/protocol-v1.ts');

const quiet = () => {};

function connect(url, extra = {}) {
  return new Promise((resolve, reject) => {
    const s = io(url, { transports: ['websocket'], reconnection: false, forceNew: true, ...extra });
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}

const call = (s, ev, payload) => new Promise((resolve) => s.emit(ev, payload, resolve));

function next(s, ev, pred = () => true, ms = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.off(ev, h); reject(new Error(`timeout waiting for ${ev}`)); }, ms);
    const h = (d) => { if (pred(d)) { clearTimeout(timer); s.off(ev, h); resolve(d); } };
    s.on(ev, h);
  });
}

async function withServer(t, opts = {}) {
  const srv = await startServer({ port: 0, host: '127.0.0.1', log: quiet, ...opts });
  const url = `http://127.0.0.1:${srv.port}`;
  const clients = [];
  t.after(async () => { for (const c of clients) c.close(); await srv.close(); });
  return { srv, url, open: async (o) => { const c = await connect(url, o); clients.push(c); return c; } };
}

test('mp server: health endpoint', async (t) => {
  const { url } = await withServer(t);
  const res = await fetch(`${url}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.protocol, PROTOCOL_VERSION);
});

test('mp server: 4 clients play a full session', async (t) => {
  const { srv, url, open } = await withServer(t);
  const host = await open();
  const created = await call(host, EV.create, { v: PROTOCOL_VERSION, name: 'Host' });
  assert.equal(created.ok, true);
  assert.equal(created.slot, 0);
  const code = created.code;

  const guests = [];
  for (let i = 1; i <= 3; i++) {
    const g = await open();
    const hostSees = next(host, EV.state, (st) => st.players.length === i + 1);
    const res = await call(g, EV.join, { v: PROTOCOL_VERSION, code: code.toLowerCase(), name: `G${i}` });
    assert.equal(res.ok, true, `guest ${i} joined`);
    assert.equal(res.slot, i);
    const st = await hostSees;
    assert.deepEqual(st.players.map((p) => p.name), ['Host', ...[1, 2, 3].slice(0, i).map((n) => `G${n}`)]);
    guests.push({ s: g, res });
  }
  assert.equal(srv.rooms.get(code).players.length, 4);

  // 5th player is turned away.
  const fifth = await open();
  const full = await call(fifth, EV.join, { v: PROTOCOL_VERSION, code, name: 'late' });
  assert.deepEqual([full.ok, full.error], [false, 'full']);

  // Guest input reaches the host tagged with the guest's slot (sanitised).
  const got = new Map();
  const allInputs = new Promise((resolve) => {
    host.on(EV.input, (m) => { got.set(m.slot, m.inp); if (got.size === 3) resolve(); });
  });
  guests.forEach(({ s }, i) => s.emit(EV.input, { left: i === 0, right: i === 1, jump: i === 2, fire: true, aimX: 5, aimY: 0.25, evil: 'x' }));
  await allInputs;
  assert.deepEqual(got.get(1), { left: true, right: false, jump: false, dash: false, fire: true, aimX: 1, aimY: 0.25 });
  assert.equal(got.get(2).right, true);
  assert.equal(got.get(3).jump, true);

  // Guests cannot send snapshots; host snapshots fan out to all guests.
  let hostEcho = false;
  host.on(EV.snap, () => { hostEcho = true; });
  const bogus = new Promise((resolve) => { const h = () => resolve('leak'); guests[1].s.once(EV.snap, h); setTimeout(() => { guests[1].s.off(EV.snap, h); resolve('ok'); }, 200); });
  guests[0].s.emit(EV.snap, { fake: true });
  assert.equal(await bogus, 'ok', 'guest snapshot was not relayed');
  const snaps = guests.map(({ s }) => next(s, EV.snap, (d) => d.tick === 7));
  host.emit(EV.snap, { tick: 7, players: [] });
  const recv = await Promise.all(snaps);
  assert.ok(recv.every((d) => d.tick === 7));
  assert.equal(hostEcho, false, 'host does not receive its own snapshot');

  // Hosts do not get their own input relayed; ping works.
  const pong = await call(host, EV.ping, 0);
  assert.equal(typeof pong, 'number');

  // Guest 2 drops and reconnects with its token: same slot.
  const g2 = guests[1];
  const dropSeen = next(host, EV.state, (st) => st.players.find((p) => p.slot === 2)?.connected === false);
  g2.s.disconnect();
  await dropSeen;
  const g2b = await open();
  const backSeen = next(host, EV.state, (st) => st.players.find((p) => p.slot === 2)?.connected === true);
  const back = await call(g2b, EV.join, { v: PROTOCOL_VERSION, code, token: g2.res.token });
  assert.equal(back.ok, true);
  assert.equal(back.rejoined, true);
  assert.equal(back.slot, 2);
  await backSeen;
  const relayed = next(host, EV.input, (m) => m.slot === 2 && m.inp.dash);
  g2b.emit(EV.input, { dash: true });
  await relayed;

  // Guest 3 leaves explicitly; host sees 3 players.
  const leaveSeen = next(host, EV.state, (st) => st.players.length === 3);
  guests[2].s.emit(EV.leave);
  const afterLeave = await leaveSeen;
  assert.deepEqual(afterLeave.players.map((p) => p.slot), [0, 1, 2]);

  // Host leaves: every remaining guest is told the room closed.
  const closes = [guests[0].s, g2b].map((s) => next(s, EV.closed));
  host.emit(EV.leave);
  const reasons = await Promise.all(closes);
  assert.ok(reasons.every((r) => r.reason === 'host_left'));
  assert.equal(srv.rooms.roomCount, 0);
});

test('mp server: disconnected guest is dropped after the grace window', async (t) => {
  const { url, open } = await withServer(t, { graceMs: 150, sweepMs: 50 });
  const host = await open();
  const { code } = await call(host, EV.create, { v: PROTOCOL_VERSION, name: 'H' });
  const g = await open();
  await call(g, EV.join, { v: PROTOCOL_VERSION, code, name: 'G' });
  const gone = next(host, EV.state, (st) => st.players.length === 1, 3000);
  g.disconnect();
  await gone;
});

test('mp server: protocol version and bad codes are rejected', async (t) => {
  const { open } = await withServer(t);
  const c = await open();
  const v = await call(c, EV.create, { v: 999 });
  assert.equal(v.error, 'version');
  const nf = await call(c, EV.join, { v: PROTOCOL_VERSION, code: 'ZZZZ' });
  assert.equal(nf.error, 'not_found');
  const bad = await call(c, EV.join, { v: PROTOCOL_VERSION, code: 'nope!' });
  assert.equal(bad.error, 'bad_request');
});

test('mp server: CORS allows github.io + localhost, rejects other origins', async (t) => {
  const { url } = await withServer(t);
  const ok1 = await connect(url, { extraHeaders: { origin: 'https://yaegerbomb42.github.io' } });
  const ok2 = await connect(url, { extraHeaders: { origin: 'http://localhost:5173' } });
  ok1.close(); ok2.close();
  await assert.rejects(connect(url, { extraHeaders: { origin: 'https://evil.example' } }));
  const pre = await fetch(`${url}/socket.io/?EIO=4&transport=polling`, { headers: { origin: 'https://yaegerbomb42.github.io' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://yaegerbomb42.github.io');
});
