import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import { setupRealtime } from '../../server/yaeger-api/realtime.mjs';

const game = 'contract';
const send = (socket, event, data = {}) => socket.timeout(3000).emitWithAck(`mp:${event}`, data);

for (const transport of ['websocket', 'polling']) {
  async function clients(t, count) {
    const server = createServer();
    const realtime = setupRealtime(server, { state: {}, ALLOWED_ORIGINS: new Set() });
    const sockets = [];
    t.after(async () => {
      sockets.forEach(s => s.disconnect());
      realtime.wss.close();
      await realtime.io.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/mp`;
    for (let i = 0; i < count; i++) {
      sockets.push(io(url, { transports: [transport], forceNew: true, reconnection: false }));
    }
    await Promise.all(sockets.map(s => once(s, 'connect')));
    return sockets;
  }

  test(`${transport}: concurrent admission, private credentials and game isolation`, { timeout: 10000 }, async t => {
    const [host, ...others] = await clients(t, 9);
    const { code, token } = await send(host, 'create', { game, maxPlayers: 4 });
    assert.ok(token);
    const results = await Promise.all(others.map(s => send(s, 'join', { game, code })));
    const admitted = results.filter(r => r.ok);
    assert.equal(admitted.length, 3);
    assert.equal(results.filter(r => r.error === 'full').length, 5);
    assert.deepEqual(admitted.map(r => r.slot).sort(), [1, 2, 3]);
    for (const r of admitted) {
      assert.ok(!JSON.stringify(r.room).includes(token));
      assert.ok(!JSON.stringify(r.room).includes(r.token));
    }
    const outsider = others[results.findIndex(r => !r.ok)];
    assert.equal((await send(outsider, 'join', { game: 'other', code })).error, 'not_found');
    assert.notEqual((await send(outsider, 'join', { game })).code, code);
  });

  test(`${transport}: snapshot recovery, host migration, token rejoin and cleanup`, { timeout: 10000 }, async t => {
    const [host, guest, returning] = await clients(t, 3);
    const { code, token, playerId, slot } = await send(host, 'create', { game });
    const peer = await send(guest, 'join', { game, code });
    host.emit('mp:state', { state: { turn: 7 } });
    // Snapshots are volatile. Fence the write before disconnect, then verify durable room state on rejoin.
    await send(host, "ping", Date.now());
    const migration = once(guest, 'mp:host-left');
    host.disconnect();
    // A transport drop promotes a live interim host immediately so the room
    // keeps an authority while the dropped host's slot is held for reconnect.
    assert.equal((await migration)[0].newHostId, peer.playerId);
    // Returning inside the reconnect grace window restores the crown to the
    // original host (held-host contract, server/yaeger-api/test/mp-server.test.mjs
    // "a host blip promotes an interim host; reclaim inside the hold restores the crown").
    const restored = once(guest, 'mp:host-left');
    const resumed = await send(returning, 'join', { game, code, token, playerId });
    assert.equal(resumed.playerId, playerId);
    assert.equal(resumed.slot, slot);
    assert.equal(resumed.room.hostId, playerId, 'returning host reclaims the crown inside the hold window');
    assert.deepEqual(resumed.state, { turn: 7 });
    assert.equal((await restored)[0].reason, 'host-returned');
    assert.equal((await restored)[0].newHostId, playerId);
    await send(returning, 'leave');
    await send(guest, 'leave');
    assert.equal((await send(guest, 'join', { game, code })).error, 'not_found');
  });

  test(`${transport}: explicit host departure transfers leadership`, { timeout: 10000 }, async t => {
    const [host, guest] = await clients(t, 2);
    const { code } = await send(host, 'create', { game });
    const peer = await send(guest, 'join', { game, code });
    const migration = once(guest, 'mp:host-left');
    await send(host, 'leave');
    assert.equal((await migration)[0].newHostId, peer.playerId);
  });

  test(`${transport}: replacement takes vacant slot without overbooking`, { timeout: 10000 }, async t => {
    const [host, guest, replacement, retry] = await clients(t, 4);
    const { code } = await send(host, 'create', { game, maxPlayers: 2 });
    const { token, playerId, slot } = await send(guest, 'join', { game, code });
    const vacant = new Promise(resolve => host.on('mp:room', room => {
      if (room.players.some(p => !p.connected)) resolve();
    }));
    guest.disconnect();
    await vacant;
    const next = await send(replacement, 'join', { game, code });
    assert.equal(next.slot, slot);
    assert.equal(next.room.players.length, 2);
    assert.equal((await send(retry, 'join', { game, code, token, playerId })).error, 'full');
  });

  test(`${transport}: refreshed host supersedes old connection`, { timeout: 10000 }, async t => {
    const [old, fresh, observer] = await clients(t, 3);
    const { code, token, playerId } = await send(old, 'create', { game });
    const resumed = await send(fresh, 'join', { game, code, token, playerId });
    assert.equal(resumed.playerId, playerId);
    old.emit('mp:status', { status: 'closed' });
    await send(old, 'ping', Date.now());
    const joined = await send(observer, 'join', { game, code });
    assert.equal(joined.room.status, 'open');
    assert.equal(joined.room.players.length, 2);
  });

  test(`${transport}: lobby changes do not replay snapshots`, { timeout: 10000 }, async t => {
    const [host, guest] = await clients(t, 2);
    const { code } = await send(host, 'create', { game });
    const echoes = [];
    host.on('mp:state', msg => echoes.push(msg));
    host.emit('mp:state', { state: { turn: 1 } });
    await send(host, 'ping', Date.now());
    const joined = await send(guest, 'join', { game, code });
    assert.deepEqual(joined.state, { turn: 1 });
    host.emit('mp:ready', { ready: true });
    await send(host, 'ping', Date.now());
    assert.deepEqual(echoes, []);
  });

  if (transport === 'websocket') test('disconnected seat expires after 30 seconds', { timeout: 40000 }, async t => {
    const [host, guest] = await clients(t, 2);
    const { code } = await send(host, 'create', { game });
    const { playerId } = await send(guest, 'join', { game, code });
    const start = performance.now();
    const expired = new Promise(resolve => host.on('mp:room', room => {
      if (!room.players.some(p => p.id === playerId)) resolve();
    }));
    guest.disconnect();
    await expired;
    assert.ok(performance.now() - start >= 29950);
  });

  test(`${transport}: rejected switches preserve the original host and roster`, { timeout: 10000 }, async t => {
    const [host, peer, other, last] = await clients(t, 4);
    const original = await send(host, 'create', { game });
    await send(peer, 'join', { game, code: original.code });
    const { code } = await send(other, 'create', { game, maxPlayers: 2 });
    await send(last, 'join', { game, code });
    assert.equal((await send(host, 'join', { game, code })).error, 'full');
    assert.equal((await send(host, 'join', { game, code: 'missing' })).error, 'not_found');
    host.emit('mp:ready', { ready: true });
    const retry = await send(host, 'join', { game, code: original.code });
    assert.equal(retry.room.hostId, original.playerId);
    assert.equal(retry.token, original.token);
    assert.equal(retry.room.players.length, 2);
    assert.equal(retry.room.players[0].ready, true);
    await send(last, 'leave');
    const migration = once(peer, 'mp:host-left');
    assert.equal((await send(host, 'join', { game, code })).code, code);
    assert.notEqual((await migration)[0].newHostId, original.playerId);
  });

  test(`${transport}: quick play skips active matches and retries reuse the seat`, { timeout: 10000 }, async t => {
    const [host, guest, next] = await clients(t, 3);
    const active = await send(host, 'create', { game });
    host.emit('mp:status', { status: 'playing' });
    await send(host, 'ping', Date.now());
    const lobby = await send(guest, 'join', { game });
    assert.notEqual(lobby.code, active.code);
    const retry = await send(guest, 'join', { game });
    assert.equal(retry.playerId, lobby.playerId);
    assert.equal((await send(next, 'join', { game })).code, lobby.code);
  });
}
