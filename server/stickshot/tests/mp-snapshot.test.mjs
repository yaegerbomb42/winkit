// tests/mp-snapshot.test.mjs — host snapshot encoding + guest interpolation.
import test from 'node:test';
import assert from 'node:assert/strict';

const { SnapshotEncoder, SnapshotBuffer, snapshotPlayers, PLATFORM_EVERY } = await import('../src/net/snapshot.ts');

function snap(x, extra = {}) {
  const pl = { x, y: 100.123, facing: 1, hp: 3, walk: 0.333, aim: 0.1234, alive: true };
  return {
    mode: 'playing', camX: x - 100, camY: 0, camW: 960, camH: 540,
    p1: pl, p2: null,
    players: [{ slot: 0, color: '#fff', ...pl }, { slot: 2, color: '#ffb347', ...pl, x: x + 50 }],
    enemies: [{ x: x + 300, y: 10, w: 20, h: 40, kind: 'grunt', hp: 2, maxHp: 2, facing: -1, alive: true }],
    bullets: [{ x: 1.26, y: 2.71, vx: 400.4, vy: -3.6, fromPlayer: true }],
    platforms: [{ x: 0, y: 600, w: 2000, h: 40, oneWay: false }],
    theme: 'lab', score: 10, missionName: 'M', missionNo: 1, levelW: 2000, levelH: 800,
    ...extra,
  };
}

test('snapshot: encoder rounds numbers and numbers frames', () => {
  const enc = new SnapshotEncoder();
  const a = enc.encode(snap(10.456));
  assert.equal(a.seq, 1);
  assert.equal(a.p1.x, 10.5);
  assert.equal(a.p1.y, 100.1);
  assert.equal(a.players[1].x, 60.5);
  assert.deepEqual(a.bullets[0], { x: 1.3, y: 2.7, vx: 400, vy: -4, fromPlayer: true });
  assert.equal(enc.encode(snap(1)).seq, 2);
});

test('snapshot: platforms ship on first frame, every Nth, and on level change', () => {
  const enc = new SnapshotEncoder();
  const frames = Array.from({ length: PLATFORM_EVERY + 1 }, () => enc.encode(snap(0)));
  assert.equal(frames[0].platforms.length, 1);
  assert.equal(frames[0].noPlat, undefined);
  assert.ok(frames.slice(1, PLATFORM_EVERY).every((f) => f.noPlat && f.platforms.length === 0));
  assert.equal(frames[PLATFORM_EVERY].platforms.length, 1);
  const changed = enc.encode(snap(0, { missionNo: 2 }));
  assert.equal(changed.platforms.length, 1, 'new level -> platforms resent');
  const json = JSON.stringify(frames[3]);
  assert.ok(json.length < 1500, `steady-state frame stays small (${json.length} bytes)`);
});

test('snapshot: buffer interpolates players, enemies and camera', () => {
  const enc = new SnapshotEncoder();
  const buf = new SnapshotBuffer(100);
  buf.push(enc.encode(snap(0)), 1000);
  buf.push(enc.encode(snap(100)), 1050);
  const mid = buf.sample(1125); // target 1025 = halfway
  assert.equal(mid.players[0].x, 50);
  assert.equal(mid.players[1].x, 100);
  assert.equal(mid.enemies[0].x, 350);
  assert.equal(mid.camX, -50);
  assert.equal(mid.platforms.length, 1, 'cached platforms are used when omitted');
  assert.equal(buf.sample(5000).players[0].x, 100, 'clamps to newest');
  assert.equal(buf.sample(0).players[0].x, 0, 'clamps to oldest');
});

test('snapshot: stale/reordered frames are dropped; buffer is bounded', () => {
  const enc = new SnapshotEncoder();
  const buf = new SnapshotBuffer(0);
  const f1 = enc.encode(snap(1));
  const f2 = enc.encode(snap(2));
  buf.push(f2, 10);
  buf.push(f1, 20);
  assert.equal(buf.size, 1);
  for (let i = 0; i < 20; i++) buf.push(enc.encode(snap(i)), 30 + i);
  assert.ok(buf.size <= 8);
  buf.clear();
  assert.equal(buf.sample(0), null);
});

test('snapshot: no interpolation across a level change', () => {
  const enc = new SnapshotEncoder();
  const buf = new SnapshotBuffer(100);
  buf.push(enc.encode(snap(0)), 1000);
  buf.push(enc.encode(snap(500, { missionNo: 3 })), 1050);
  assert.equal(buf.sample(1125).players[0].x, 500);
});

test('snapshot: legacy hosts without players[] still render p1/p2', () => {
  const s = snap(0, { players: undefined, p2: { x: 5, y: 6, facing: 1, hp: 3, walk: 0, aim: 0, alive: true } });
  const ps = snapshotPlayers(s);
  assert.deepEqual(ps.map((p) => p.slot), [0, 1]);
});
