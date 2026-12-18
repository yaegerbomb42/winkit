// net-reconnect.test.js — the real NetClientApp (the class the Pages pod loads) against a
// real server: a dropped socket reconnects with backoff, keeps its room code and its slot,
// and a server restart (a deploy) is survived without a page reload.
import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { NetClientApp, RECONNECT_DELAYS_MS } from '../src/net/NetClientApp.js';
import { isRoomCode } from '../src/net/protocol.js';

const PORT = 18863;
const URL_ = `ws://localhost:${PORT}`;
const wait = ms => new Promise(r => setTimeout(r, ms));
let server = null;
const apps = [];

async function startServer() {
  server = spawn(process.execPath, ['server/index.js', '--port', String(PORT), '--codec', 'bin', '--sim', 'real'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t0 = Date.now();
  for (;;) {
    try { if ((await fetch(`http://localhost:${PORT}/status`)).ok) return; } catch { /* not up yet */ }
    if (Date.now() - t0 > 20000) throw new Error('server never came up');
    await wait(100);
  }
}
async function stopServer() {
  if (!server) return;
  const s = server; server = null;
  if (s.exitCode !== null || s.signalCode !== null) return;   // already gone
  await new Promise(r => { s.once('exit', r); s.kill('SIGKILL'); setTimeout(r, 3000); });
}
function until(fn, ms = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      let v; try { v = fn(); } catch { v = null; }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error('timed out'));
      setTimeout(tick, 50);
    };
    tick();
  });
}
function makeApp(name) {
  const app = new NetClientApp({ serverUrl: URL_, playerName: name });
  const log = [];
  for (const t of ['connected', 'disconnected', 'reconnecting', 'error', 'room', 'left']) app.on(t, d => log.push([t, d]));
  apps.push(app);
  return { app, log };
}

afterEach(async () => {
  while (apps.length) apps.pop().destroy();
  await stopServer();
});

describe('NetClientApp reconnect (real server)', () => {
  it('backoff is bounded and outlasts a short blip', () => {
    expect(RECONNECT_DELAYS_MS.length).toBeGreaterThanOrEqual(5);
    expect(RECONNECT_DELAYS_MS.every((d, i) => i === 0 || d >= RECONNECT_DELAYS_MS[i - 1])).toBe(true);
  });

  it('a dropped socket reconnects into the same room code and slot', async () => {
    await startServer();
    const { app, log } = makeApp('Dropper');
    const room = await app.createRoom({ name: 'Dropper' });
    expect(room.code).toMatch(/^[A-Z0-9]{4}$/);
    const slot = app._wire.slot;
    app._wire.sock.close();                                // the network blips
    await until(() => log.find(([t, d]) => t === 'connected' && d?.reconnected));
    await until(() => app.room && app._wire?.slot >= 0);
    expect(app.room.code).toBe(room.code);
    expect(app._wire.slot).toBe(slot);
    expect(log.filter(([t]) => t === 'disconnected').length).toBe(1);
    expect(log.some(([t]) => t === 'reconnecting')).toBe(true);
  }, 30000);

  it('survives a server restart: retries, then re-opens the same invite code', async () => {
    await startServer();
    const { app, log } = makeApp('Host');
    const room = await app.createRoom({ name: 'Host' });
    await stopServer();
    await until(() => log.filter(([t]) => t === 'reconnecting').length >= 2, 10000);
    expect(app.connected).toBe(false);
    await startServer();
    await until(() => log.find(([t, d]) => t === 'connected' && d?.reconnected), 20000);
    await until(() => app.room?.code === room.code && app._wire?.slot >= 0, 10000);
    // Only one "Disconnected" toast for the whole outage, however many retries it took.
    expect(log.filter(([t]) => t === 'disconnected').length).toBe(1);
  }, 45000);

  it('disconnect() stops the loop: no retries after the player leaves', async () => {
    await startServer();
    const { app, log } = makeApp('Quitter');
    await app.connect();
    app.disconnect();
    await stopServer();
    await wait(1500);
    expect(log.some(([t]) => t === 'reconnecting')).toBe(false);
  }, 20000);

  it('Create Room codes always use the server alphabet (regression: digits → "bad code")', () => {
    const app = new NetClientApp({ serverUrl: URL_ });
    apps.push(app);
    for (let i = 0; i < 2000; i++) expect(isRoomCode(app._newCode())).toBe(true);
  });

  it('every Create Room succeeds and a wrong code fails fast with ROOM_NOT_FOUND', async () => {
    await startServer();
    for (let i = 0; i < 6; i++) {
      const { app } = makeApp('Maker' + i);
      const r = await app.createRoom({ name: 'Maker' + i });
      expect(isRoomCode(r.code)).toBe(true);
    }
    const { app, log } = makeApp('Lost');
    await app.connect();
    expect(log.some(([t]) => t === 'error')).toBe(false);   // no bogus "Connection error" on open
    const t0 = Date.now();
    let code = '';
    let probe = 'ZZZZ';
    try { await app.joinRoom(probe, { name: 'Lost' }); } catch (e) { code = e.code; }
    expect(code).toBe('ROOM_NOT_FOUND');
    expect(Date.now() - t0).toBeLessThan(3000);
  }, 30000);
});
