/**
 * Closing an empty overflow shard must not detach a match that is still running.
 * maxHumansPerArena=1 forces a new shard per player.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from '../server/index.ts';
import { EV, PROTOCOL_VERSION } from '../shared/protocol.ts';

const { io } = createRequire(new URL('../server/package.json', import.meta.url))('socket.io-client');

const srv = await startServer({
  port: 0,
  host: '127.0.0.1',
  maxHumansPerArena: 1,
  maxArenas: 4,
  log: () => {},
});
const url = `http://127.0.0.1:${srv.port}`;

function join(name) {
  return new Promise((resolve, reject) => {
    const socket = io(url, { transports: ['websocket'] });
    const snaps = [];
    socket.on('snap', (s) => snaps.push(s));
    socket.on('connect_error', reject);
    socket.emit(EV.join, { v: PROTOCOL_VERSION, name }, (res) => {
      if (!res?.ok) return reject(new Error(JSON.stringify(res)));
      resolve({ socket, snaps, res });
    });
  });
}

const a = await join('A');
const b = await join('B');
const c = await join('C');
assert.equal(a.res.arena, 0);
assert.notEqual(b.res.arena, a.res.arena);
assert.equal(srv.arenas.length, 3);

b.socket.disconnect();
await new Promise((r) => setTimeout(r, 400));

assert.equal(srv.arenas.length, 2, 'empty overflow shard is gone');
const before = c.snaps.length;
await new Promise((r) => setTimeout(r, 400));
assert.ok(c.snaps.length > before, 'player in a later shard still receives snaps after reap');
const last = c.snaps[c.snaps.length - 1];
assert.equal(last.humans, 1);
assert.ok(last.players.some((p) => p.id === c.res.playerId), 'snapshot still includes the live player');

c.socket.emit(EV.input, {
  seq: 1, left: true, right: false, jump: false, dodge: false,
  shield: false, attack: false, fire: false, bomb: false, aimAngle: 0,
});
await new Promise((r) => setTimeout(r, 200));
assert.equal(srv.arenas.length, 2);

a.socket.disconnect();
c.socket.disconnect();
await srv.close();
