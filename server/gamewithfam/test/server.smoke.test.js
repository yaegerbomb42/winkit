// Integration smoke test: boots the compiled server on an ephemeral port and
// exercises the real socket surface the Pages client uses — party rooms
// (createRoom/joinRoom on the default namespace), the /bro-vs-bro namespace,
// and stickshot matchmaking. Run with `npm test` (builds first).
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { io } = require('socket.io-client');

const PORT = 3100 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

function waitFor(url, timeoutMs = 30000) {
  const t0 = Date.now();
  return (async () => {
    for (;;) {
      try {
        const r = await fetch(url);
        if (r.ok) return r;
      } catch { /* not up yet */ }
      if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${url}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
}

function connect(ns = '') {
  return new Promise((resolve, reject) => {
    const s = io(BASE + ns, { transports: ['polling'], timeout: 8000, reconnection: false });
    const timer = setTimeout(() => reject(new Error('connect timeout ' + ns)), 10000);
    s.on('connect', () => { clearTimeout(timer); resolve(s); });
    s.on('connect_error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function once(socket, event, ms = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    socket.once(event, (data) => { clearTimeout(timer); resolve(data); });
  });
}

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'dist', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await waitFor(`${BASE}/healthz`);
});

after(() => { if (proc) proc.kill('SIGKILL'); });

test('GET / and /healthz', async () => {
  const root = await fetch(`${BASE}/`);
  assert.equal(root.status, 200);
  assert.match(await root.text(), /FamGame Server/);
  const health = await (await fetch(`${BASE}/healthz`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'gamewithfam-server');
});

test('party room: createRoom then joinRoom sees both players', async () => {
  const host = await connect();
  const guest = await connect();
  try {
    const created = once(host, 'gameState');
    host.emit('createRoom', { name: 'Host', isPublic: true });
    const state = await created;
    assert.match(state.roomCode, /^[A-Z0-9]{4}$/);
    assert.equal(Object.keys(state.players).length, 1);

    const joined = once(guest, 'gameState');
    guest.emit('joinRoom', { name: 'Guest', code: state.roomCode });
    const guestState = await joined;
    assert.equal(guestState.roomCode, state.roomCode);
    assert.equal(Object.keys(guestState.players).length, 2);
  } finally {
    host.disconnect(); guest.disconnect();
  }
});

test('joinRoom with unknown code emits error, does not crash', async () => {
  const s = await connect();
  try {
    const err = once(s, 'error');
    s.emit('joinRoom', { name: 'Ghost', code: 'ZZZZ' });
    const data = await err;
    assert.match(String(data.message || data), /not found/i);
  } finally { s.disconnect(); }
});

test('/bro-vs-bro namespace accepts connections', async () => {
  const s = await connect('/bro-vs-bro');
  assert.ok(s.id);
  s.disconnect();
});

test('stickshot matchmaking pairs two clients', async () => {
  const p1 = await connect();
  const p2 = await connect();
  try {
    const matchedBefore = once(p1, 'stickshot:match_found', 3000).catch(() => null);
    p1.emit('stickshot:find_match');
    await new Promise((r) => setTimeout(r, 300));
    const p2Matched = once(p2, 'stickshot:match_found');
    const p1Matched = once(p1, 'stickshot:match_found');
    p2.emit('stickshot:find_match');
    const [m1, m2] = await Promise.all([p1Matched, p2Matched]);
    assert.ok(m1.sessionId && m1.sessionId === m2.sessionId);
    assert.equal(m1.role, 'P1');
    assert.equal(m2.role, 'P2');
    await matchedBefore; // drain (first listener may have consumed it)
  } finally {
    p1.disconnect(); p2.disconnect();
  }
});

test('host disconnect closes room: guest gets roomClosed', async () => {
  const host = await connect();
  const guest = await connect();
  try {
    const created = once(host, 'gameState');
    host.emit('createRoom', { name: 'Host' });
    const state = await created;
    const joined = once(guest, 'gameState');
    guest.emit('joinRoom', { name: 'Guest', code: state.roomCode });
    await joined;
    const closed = once(guest, 'roomClosed', 5000);
    host.disconnect();
    await closed;
    // Room is gone: rejoining the same code errors.
    const err = once(guest, 'error');
    guest.emit('joinRoom', { name: 'Guest', code: state.roomCode });
    assert.match(String((await err).message || ''), /not found/i);
  } finally {
    host.disconnect(); guest.disconnect();
  }
});

test('stickshot double find_match does not pair a socket with itself', async () => {
  const p1 = await connect();
  const p2 = await connect();
  try {
    let selfMatched = false;
    p1.on('stickshot:match_found', () => { selfMatched = true; });
    p1.emit('stickshot:find_match');
    p1.emit('stickshot:find_match');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(selfMatched, false, 'no self-pair from double find_match');
    const m1 = once(p1, 'stickshot:match_found');
    const m2 = once(p2, 'stickshot:match_found');
    p2.emit('stickshot:find_match');
    const [a, b] = await Promise.all([m1, m2]);
    assert.equal(a.sessionId, b.sessionId);
    assert.notEqual(a.role, b.role);
  } finally {
    p1.disconnect(); p2.disconnect();
  }
});

test('null payloads do not crash the server', async () => {
  const s = await connect();
  try {
    s.emit('createRoom', null);
    s.emit('joinRoom', null);
    s.emit('stickshot:input', null);
    s.emit('stickshot:snapshot', null);
    s.emit('host_login', null);
    await new Promise((r) => setTimeout(r, 300));
    const health = await (await fetch(`${BASE}/healthz`)).json();
    assert.equal(health.ok, true);
  } finally { s.disconnect(); }
});
