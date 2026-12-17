// tests/killcam.test.mjs — Killcam vault: triggers, recording, persistence,
// replay determinism.
//
// Pure-logic tests (no DOM, no engine): the recorder is fed synthetic
// frames/kills and the vault a stub storage. The replay module is checked
// for exact determinism: same clip + same time = same frame.

import test from 'node:test';
import assert from 'node:assert/strict';

const {
  KillcamRecorder,
  KillcamVault,
  KILLCAM_VAULT_KEY,
  KILLCAM_VAULT_MAX,
  KILL_TRIGGER_RULES,
} = await import('../src/game/killcam/KillcamRecorder.ts');
const { clipDuration, clipStart, frameAtTime } = await import('../src/game/killcam/KillcamReplay.ts');

function snap(t, px = 100, hp = 5) {
  return {
    t,
    player: { x: px, y: 600, hp, weapon: 'rifle' },
    enemies: [{ kind: 'walker', x: px + 200, y: 600, hp: 2 }],
    bullets: [],
    bounds: { w: 1280, h: 720 },
  };
}

function feedFrames(rec, fromT, toT, step = 0.1) {
  for (let t = fromT; t <= toT + 1e-9; t += step) rec.recordFrame(Number(t.toFixed(2)), snap(t));
}

function kill(t, over = {}) {
  return {
    t,
    enemyKind: 'walker',
    isHeadshot: false,
    weaponId: 'rifle',
    x: 300,
    y: 600,
    distance: 100,
    boss: false,
    playerHp: 5,
    ...over,
  };
}

/** Recorder with a clip listener that collects emitted clips. */
function recorderWithSink() {
  const rec = new KillcamRecorder();
  const clips = [];
  rec.onClip((c) => clips.push(c));
  return { rec, clips };
}

// ─── Triggers ──────────────────────────────────────────────────────────────

test('killcam: a lone close-range kill is not cool — no clip', () => {
  const { rec, clips } = recorderWithSink();
  feedFrames(rec, 0, 3);
  assert.equal(rec.recordKill(kill(3), 'campaign', 'Op 01'), null);
  rec.tick(5);
  assert.equal(clips.length, 0);
});

test('killcam: 3 kills inside 2 s is a multi-kill', () => {
  const { rec, clips } = recorderWithSink();
  feedFrames(rec, 0, 5);
  assert.equal(rec.recordKill(kill(3.0), 'campaign', 'Op 01'), null);
  assert.equal(rec.recordKill(kill(3.8), 'campaign', 'Op 01'), null);
  assert.equal(rec.recordKill(kill(4.5), 'campaign', 'Op 01'), 'multi-kill');
  assert.ok(rec.pendingClip(), 'clip waits for its 1 s post-kill tail');
  rec.tick(5.6); // kill at 4.5 + 1 s tail
  assert.equal(rec.pendingClip(), false);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].trigger, 'multi-kill');
  assert.equal(clips[0].kills.length, 3);
});

test('killcam: kills spread past the 2 s window do not multi-kill', () => {
  const { rec } = recorderWithSink();
  feedFrames(rec, 0, 8);
  rec.recordKill(kill(3.0), 'campaign', 'Op 01');
  rec.recordKill(kill(4.5), 'campaign', 'Op 01');
  assert.equal(rec.recordKill(kill(6.0), 'campaign', 'Op 01'), null);
});

test('killcam: long-range kill at 600+ px triggers', () => {
  const { rec } = recorderWithSink();
  feedFrames(rec, 0, 3);
  assert.equal(rec.recordKill(kill(3, { distance: 599 }), 'free', 'Sector'), null);
  assert.equal(rec.recordKill(kill(3, { distance: 600 }), 'free', 'Sector'), 'long-range');
});

test('killcam: boss kill triggers, and beats long-range on priority', () => {
  const { rec, clips } = recorderWithSink();
  feedFrames(rec, 0, 3);
  assert.equal(rec.recordKill(kill(3, { boss: true, distance: 900 }), 'free', 'Boss Arena'), 'boss-kill');
  rec.tick(5);
  assert.equal(clips[0].triggerLabel, 'Boss kill');
  assert.equal(clips[0].mode, 'free');
});

test('killcam: kill within 1.5 s of a detonation is an explosion chain', () => {
  const { rec } = recorderWithSink();
  feedFrames(rec, 0, 5);
  rec.recordExplosion(3.0);
  assert.equal(rec.recordKill(kill(4.4), 'campaign', 'Op 01'), 'explosion-chain');
  assert.equal(rec.recordKill(kill(4.6), 'campaign', 'Op 01'), null, '4.6 s is 1.6 s after the blast — past the chain window');
});

test('killcam: kill at 1 HP is a clutch kill', () => {
  const { rec } = recorderWithSink();
  feedFrames(rec, 0, 3);
  assert.equal(rec.recordKill(kill(3, { playerHp: 1 }), 'campaign', 'Op 01'), 'clutch');
  assert.equal(rec.recordKill(kill(3, { playerHp: 2 }), 'campaign', 'Op 01'), null);
});

// ─── Recording window ──────────────────────────────────────────────────────

test('killcam: clip keeps 3 s before the kill and 1 s after', () => {
  const { rec, clips } = recorderWithSink();
  feedFrames(rec, 0, 6);
  rec.recordKill(kill(5.0, { boss: true }), 'campaign', 'Op 01');
  rec.tick(6.1);
  assert.equal(clips.length, 1);
  const clip = clips[0];
  assert.ok(clip.frames.length > 0);
  assert.ok(clip.frames[0].t >= 2.0 - 1e-9, 'clip starts at kill - 3 s');
  assert.ok(clip.frames[clip.frames.length - 1].t <= 6.0 + 1e-9, 'clip ends at kill + 1 s');
  assert.ok(clipDuration(clip) > 3.5 && clipDuration(clip) <= 4.05, 'clip is ~4 s long');
  assert.equal(clipStart(clip), clip.frames[0].t);
});

test('killcam: ring buffer holds only the last 6 s of frames', () => {
  const rec = new KillcamRecorder();
  feedFrames(rec, 0, 12);
  assert.ok(rec.bufferedFrames() <= Math.ceil(KILL_TRIGGER_RULES.bufferS * KILL_TRIGGER_RULES.sampleHz) + 1);
  assert.ok(rec.bufferedFrames() > 50, 'buffer still holds seconds of state');
});

// ─── Vault persistence ─────────────────────────────────────────────────────

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function fakeClip(id, trigger = 'boss-kill') {
  return {
    id,
    trigger,
    triggerLabel: 'Boss kill',
    mode: 'free',
    location: 'Boss Arena',
    createdAt: 1000,
    frames: [snap(0), snap(0.1)],
    kills: [kill(0, { boss: true })],
  };
}

test('killcam vault: add / list round-trips through storage', () => {
  const store = memStorage();
  const vault = new KillcamVault(store);
  assert.equal(vault.count(), 0);
  vault.add(fakeClip('a'));
  vault.add(fakeClip('b', 'multi-kill'));
  assert.equal(vault.count(), 2);
  // A second vault over the same storage sees the same clips (persistence).
  const vault2 = new KillcamVault(store);
  assert.deepEqual(vault2.list().map((c) => c.id), ['a', 'b']);
  assert.ok(store._map.get(KILLCAM_VAULT_KEY).includes('"boss-kill"'), 'stored under the vault key');
});

test('killcam vault: ring eviction drops the oldest clip past 20', () => {
  const vault = new KillcamVault(memStorage());
  for (let i = 0; i < KILLCAM_VAULT_MAX + 1; i++) vault.add(fakeClip(`c${i}`));
  assert.equal(vault.count(), KILLCAM_VAULT_MAX);
  const ids = vault.list().map((c) => c.id);
  assert.ok(!ids.includes('c0'), 'oldest clip evicted');
  assert.ok(ids.includes(`c${KILLCAM_VAULT_MAX}`), 'newest clip kept');
});

test('killcam vault: remove deletes one entry, clear empties the vault', () => {
  const vault = new KillcamVault(memStorage());
  vault.add(fakeClip('a'));
  vault.add(fakeClip('b'));
  vault.remove('a');
  assert.deepEqual(vault.list().map((c) => c.id), ['b']);
  vault.clear();
  assert.equal(vault.count(), 0);
});

test('killcam vault: corrupt stored JSON loads as an empty vault', () => {
  const store = memStorage();
  store.setItem(KILLCAM_VAULT_KEY, '{not json');
  assert.deepEqual(new KillcamVault(store).list(), []);
});

// ─── Replay determinism ────────────────────────────────────────────────────

test('killcam replay: same clip + same time = same frame, every time', () => {
  const clip = fakeClip('x');
  clip.frames = [snap(0, 100), snap(0.1, 110), snap(0.2, 120)];
  const a = frameAtTime(clip, 0.15);
  const b = frameAtTime(clip, 0.15);
  assert.deepEqual(a, b, 'replay must be deterministic');
  assert.equal(a.player.x, 115, 'positions interpolate linearly between recorded frames');
  assert.equal(frameAtTime(clip, -5).t, 0, 'before the clip clamps to the first frame');
  assert.equal(frameAtTime(clip, 99).t, 0.2, 'after the clip clamps to the last frame');
  assert.equal(frameAtTime({ ...clip, frames: [] }, 0), null, 'empty clip has no frame');
});

test('killcam replay: a changed enemy roster replays the nearer frame verbatim', () => {
  const clip = fakeClip('y');
  const f0 = snap(0, 100);
  const f1 = snap(0.1, 110);
  f1.enemies = [
    { kind: 'walker', x: 310, y: 600, hp: 2 },
    { kind: 'shooter', x: 500, y: 600, hp: 3 },
  ];
  clip.frames = [f0, f1];
  const mid = frameAtTime(clip, 0.06);
  // k=0.6 -> nearer frame is f1; roster changed so no interpolation is invented.
  assert.equal(mid.enemies.length, 2);
  assert.equal(mid.enemies[1].kind, 'shooter');
});
