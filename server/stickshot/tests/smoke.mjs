/**
 * Smoke test: boot the arena server on an ephemeral port, connect two
 * socket.io clients, join instantly, send inputs, verify snapshots
 * (with bots filling the world) and /healthz.
 * Run: npm run smoke   (from server/stickshot/server)
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
// socket.io-client is a devDependency of server/ (tests live one level up).
const { io } = createRequire(new URL('../server/package.json', import.meta.url))('socket.io-client');
import { startServer } from '../server/index.ts';
import { EV, PROTOCOL_VERSION } from '../shared/protocol.ts';

const srv = await startServer({ port: 0, host: '127.0.0.1', log: () => {} });
const url = `http://127.0.0.1:${srv.port}`;
console.log(`server on ${url}`);

const health = await (await fetch(`${url}/healthz`)).json();
console.log('healthz:', JSON.stringify(health));
assert.equal(health.ok, true);
assert.equal(health.protocol, PROTOCOL_VERSION);

function client(name) {
  return new Promise((resolve, reject) => {
    const socket = io(url, { transports: ['websocket'] });
    const snaps = [];
    socket.on('connect_error', reject);
    socket.on(EV.snap, (s) => snaps.push(s));
    socket.on('connect', () => {
      socket.emit(EV.join, { v: PROTOCOL_VERSION, name }, (res) => {
        if (!res?.ok) return reject(new Error(`join failed: ${JSON.stringify(res)}`));
        resolve({ socket, res, snaps });
      });
    });
  });
}

const a = await client('SmokeA');
const b = await client('SmokeB');
console.log(`joined: A=${a.res.playerId} arena=${a.res.arena} world=${a.res.world.width}x${a.res.world.height}`);
console.log(`joined: B=${b.res.playerId} arena=${b.res.arena}`);
assert.ok(a.res.world.platforms.length > 10);

// Wrong protocol version is rejected.
const bad = io(url, { transports: ['websocket'] });
await new Promise((resolve) => bad.on('connect', resolve));
const badRes = await new Promise((resolve) =>
  bad.emit(EV.join, { v: 1, name: 'Old' }, resolve));
assert.equal(badRes.ok, false);
assert.equal(badRes.error, 'version');
bad.close();
console.log('version gate: ok');

// Drive inputs at ~30 Hz for 3 seconds: A runs right + fires, B jumps around.
let seq = 0;
const drive = setInterval(() => {
  seq++;
  a.socket.emit(EV.input, {
    seq, left: false, right: true, jump: seq % 45 === 0, dodge: seq % 90 === 0,
    shield: false, attack: false, fire: true, bomb: seq === 60, aimAngle: -0.2,
  });
  b.socket.emit(EV.input, {
    seq, left: seq % 60 < 30, right: seq % 60 >= 30, jump: seq % 40 === 0,
    dodge: false, shield: seq % 80 < 20, attack: seq % 50 === 0,
    fire: seq % 3 === 0, bomb: false, aimAngle: Math.PI + 0.1,
  });
}, 33);

await new Promise((r) => setTimeout(r, 3000));
clearInterval(drive);

for (const [label, c] of [['A', a], ['B', b]]) {
  assert.ok(c.snaps.length >= 30, `${label} received ${c.snaps.length} snaps (want >=30 in 3s @20Hz)`);
  const last = c.snaps[c.snaps.length - 1];
  console.log(
    `${label}: ${c.snaps.length} snaps, last tick=${last.tick} humans=${last.humans} bots=${last.bots} ` +
    `players=${last.players.length} projectiles=${last.projectiles.length} items=${last.items.length}`,
  );
  assert.equal(last.humans, 2);
  assert.ok(last.bots >= 5, `bots fill the world (bots=${last.bots})`);
  assert.ok(last.players.some((p) => p.id === c.res.playerId), 'self in snapshot');
  assert.ok(last.players.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
}
const health2 = await (await fetch(`${url}/healthz`)).json();
console.log('healthz after join:', JSON.stringify(health2));
assert.equal(health2.players, 2);
assert.ok(health2.bots >= 5);

a.socket.close();
b.socket.close();
await srv.close();
console.log('SMOKE PASS');
process.exit(0);
