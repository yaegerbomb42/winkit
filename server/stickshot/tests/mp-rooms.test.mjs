// tests/mp-rooms.test.mjs — room/slot/reconnect rules of the relay server.
import test from 'node:test';
import assert from 'node:assert/strict';

const { RoomManager } = await import('../server/rooms.ts');

function mgr(extra = {}) {
  let t = 1_000;
  let n = 0;
  const m = new RoomManager({ now: () => t, secret: () => `secret${++n}xxxxxxxxxx`, graceMs: 5_000, ...extra });
  return { m, advance: (ms) => { t += ms; } };
}

test('rooms: create makes the caller host in slot 0', () => {
  const { m } = mgr();
  const r = m.create('Jimmy');
  assert.ok(r.ok);
  assert.equal(r.player.slot, 0);
  assert.equal(r.player.name, 'Jimmy');
  assert.ok(m.isHost(r.player.id));
  const st = m.state(r.room);
  assert.equal(st.code, r.room.code);
  assert.equal(st.max, 4);
  assert.deepEqual(st.players.map((p) => [p.slot, p.host, p.connected]), [[0, true, true]]);
  assert.equal(st.players[0].color, '#f3f0e8');
  assert.equal(st.players[0].id, r.player.id);
  assert.ok(!('token' in st.players[0]), 'state never leaks reconnect tokens');
});

test('rooms: up to 4 players, 5th is rejected as full', () => {
  const { m } = mgr();
  const host = m.create('H');
  const code = host.room.code.toLowerCase();
  const slots = [1, 2, 3].map((i) => m.join(code, `G${i}`));
  assert.deepEqual(slots.map((s) => s.ok && s.player.slot), [1, 2, 3]);
  const fifth = m.join(code, 'G4');
  assert.equal(fifth.ok, false);
  assert.equal(fifth.error, 'full');
  assert.equal(m.state(host.room).players.length, 4);
  assert.deepEqual(m.state(host.room).players.map((p) => p.color), ['#f3f0e8', '#80ceff', '#ffb347', '#b48cff']);
});

test('rooms: unknown or malformed codes', () => {
  const { m } = mgr();
  assert.equal(m.join('ZZZZ', 'x').error, 'not_found');
  assert.equal(m.join('!!', 'x').error, 'bad_request');
  assert.equal(m.join(undefined, 'x').error, 'bad_request');
});

test('rooms: a guest leaving frees the lowest slot for the next joiner', () => {
  const { m } = mgr();
  const h = m.create('H');
  const a = m.join(h.room.code, 'A');
  m.join(h.room.code, 'B');
  const res = m.leave(a.player.id);
  assert.equal(res.closed, false);
  assert.deepEqual(m.state(h.room).players.map((p) => p.slot), [0, 2]);
  const c = m.join(h.room.code, 'C');
  assert.equal(c.player.slot, 1);
  assert.equal(m.playerCount, 3);
});

test('rooms: host leaving closes the room for everyone', () => {
  const { m } = mgr();
  const h = m.create('H');
  const g = m.join(h.room.code, 'G');
  const res = m.leave(h.player.id);
  assert.equal(res.closed, true);
  assert.equal(m.get(h.room.code), undefined);
  assert.equal(m.roomOf(g.player.id), undefined);
  assert.equal(m.roomCount, 0);
  assert.equal(m.playerCount, 0);
});

test('rooms: reconnect token reclaims the same slot within grace', () => {
  const { m, advance } = mgr();
  const h = m.create('H');
  const g = m.join(h.room.code, 'G');
  m.disconnect(g.player.id);
  assert.equal(m.state(h.room).players[1].connected, false);
  advance(4_000);
  assert.equal(m.sweep().length, 0, 'still inside grace');
  const back = m.join(h.room.code, '', g.player.token);
  assert.ok(back.ok && back.rejoined);
  assert.equal(back.player.slot, 1);
  assert.equal(back.player.id, g.player.id);
  assert.equal(back.player.name, 'G', 'empty name keeps the old one');
  assert.equal(m.state(h.room).players[1].connected, true);
});

test('rooms: reconnect works even when the room is otherwise full', () => {
  const { m } = mgr();
  const h = m.create('H');
  const gs = [1, 2, 3].map((i) => m.join(h.room.code, `G${i}`));
  m.disconnect(gs[2].player.id);
  assert.equal(m.join(h.room.code, 'X').error, 'full', 'held slot is not given away');
  assert.ok(m.join(h.room.code, 'G3', gs[2].player.token).ok);
});

test('rooms: grace expiry frees guest slots and closes host rooms', () => {
  const { m, advance } = mgr();
  const h = m.create('H');
  const g = m.join(h.room.code, 'G');
  m.disconnect(g.player.id);
  advance(5_001);
  const out = m.sweep();
  assert.equal(out.length, 1);
  assert.equal(out[0].closed, false);
  assert.equal(m.state(h.room).players.length, 1);
  m.disconnect(h.player.id);
  advance(5_001);
  const out2 = m.sweep();
  assert.equal(out2.length, 1);
  assert.equal(out2[0].closed, true);
  assert.equal(m.roomCount, 0);
});

test('rooms: host can reconnect with its token and stays host', () => {
  const { m } = mgr();
  const h = m.create('H');
  m.disconnect(h.player.id);
  const back = m.join(h.room.code, 'H', h.player.token);
  assert.ok(back.ok && back.rejoined);
  assert.equal(back.player.slot, 0);
  assert.ok(m.isHost(back.player.id));
});

test('rooms: wrong token is treated as a fresh join', () => {
  const { m } = mgr();
  const h = m.create('H');
  const r = m.join(h.room.code, 'G', 'not-a-token');
  assert.ok(r.ok && !r.rejoined);
  assert.equal(r.player.slot, 1);
});

test('rooms: server room cap and code collisions', () => {
  const { m } = mgr({ maxRooms: 2, rng: () => 0 });
  assert.ok(m.create('a').ok);
  const second = m.create('b');
  assert.equal(second.ok, false, 'rng always yields the same code -> cannot allocate');
  assert.equal(second.error, 'server_full');
  const { m: m2 } = mgr({ maxRooms: 1 });
  assert.ok(m2.create('a').ok);
  assert.equal(m2.create('b').error, 'server_full');
});

test('rooms: names are sanitised with slot fallbacks', () => {
  const { m } = mgr();
  const h = m.create('   ');
  assert.equal(h.player.name, 'P1');
  const g = m.join(h.room.code, '<b>bob</b>');
  assert.equal(g.player.name, 'bbob/b');
  const g2 = m.join(h.room.code, null);
  assert.equal(g2.player.name, 'P3');
});

test('rooms: autoJoin fills one room to four, then opens a new one', () => {
  const { m } = mgr();
  const first = m.autoJoin('Host');
  assert.ok(first.ok);
  assert.equal(first.player.slot, 0);
  assert.equal(first.room.code, m.state(first.room).code);
  assert.equal(m.state(first.room).players.length, 1, 'one player starts right away');
  const rest = [1, 2, 3].map((i) => m.autoJoin(`G${i}`));
  assert.deepEqual(rest.map((r) => r.ok && [r.room.code, r.player.slot]), [
    [first.room.code, 1], [first.room.code, 2], [first.room.code, 3],
  ]);
  const fifth = m.autoJoin('Fifth');
  assert.ok(fifth.ok);
  assert.notEqual(fifth.room.code, first.room.code, 'fifth player gets a new room');
  assert.equal(fifth.player.slot, 0);
  assert.equal(m.roomCount, 2);
});

test('rooms: autoJoin honours a share-link code and reuses a freed slot', () => {
  const { m } = mgr();
  const a = m.autoJoin('A');
  const g1 = m.autoJoin('G1');
  m.autoJoin('G2');
  m.autoJoin('G3'); // room A is now full
  const b = m.autoJoin('B'); // so this opens room B
  assert.notEqual(b.room.code, a.room.code);
  const friend = m.autoJoin('Friend', b.room.code.toLowerCase());
  assert.ok(friend.ok);
  assert.equal(friend.room.code, b.room.code, 'share link targets that room');
  assert.equal(friend.player.slot, 1);

  m.leave(g1.player.id); // frees slot 1 in room A
  const next = m.autoJoin('Next');
  assert.equal(next.room.code, a.room.code, 'oldest open room gets the next player');
  assert.equal(next.player.slot, 1, 'left slot opens back up');
});

test('rooms: autoJoin skips rooms whose host has dropped', () => {
  const { m } = mgr();
  const dead = m.create('Gone');
  m.disconnect(dead.player.id);
  const fresh = m.autoJoin('Fresh');
  assert.ok(fresh.ok);
  assert.notEqual(fresh.room.code, dead.room.code);
  assert.equal(fresh.player.slot, 0);
});

test('rooms: share link to a full or missing room falls back to an open one', () => {
  const { m } = mgr();
  const full = m.create('Full');
  [1, 2, 3].forEach((i) => m.join(full.room.code, `G${i}`));
  const open = m.autoJoin('Opener');
  const res = m.autoJoin('Late', full.room.code);
  assert.ok(res.ok);
  assert.equal(res.room.code, open.room.code);
  assert.equal(m.get('ZZZZ'), undefined);
  const res2 = m.autoJoin('Late2', 'ZZZZ');
  assert.ok(res2.ok);
  assert.equal(res2.room.code, open.room.code);
});
