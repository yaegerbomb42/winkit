// tests/turret-core.test.mjs — Regression for the levelCore turret that
// spawned inside the core rect (2026-11-07 fix).
//
// The bug: levelCore placed its turret at (1180, 600) on the central dais.
// makeEnemy lifts spawns out of solid geometry, so in-game it sat at
// (1180, 570) — inside the core rect (1150-1200 x 560-656). simCore drains
// 1 hp per 0.55 s from anything overlapping the rect, so an idle player
// watched the core bleed 18 -> 9 in the first 5 s and lose outright at
// ~9.9 s, before the 60 s defend hold could ever complete. The fix moves
// the turret to (960, 626): standing on the open ground west of the
// reactor housing, 540-range cover over the whole west lane and the west
// plate, clear line of sight down the floor, 164 px clear of the core.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame, track, step, releaseKeys, releaseFire, killAll,
  walkToExit, enemyByKind, ENEMY_DIMS,
} from './sim-harness.mjs';
import { missionById } from '../src/game/missions.ts';
import { levelCore } from '../src/game/levels.ts';
import { validateLevelForLoad } from '../src/game/levelValidation.ts';

// ─── Minimal AudioContext (headless has none; browsers have a real one) ──
// play() calls audio.unlock(), which constructs one.
class FakeGain {
  constructor() {
    this.gain = { value: 0, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  }
  connect() {} disconnect() {}
}
class FakeAudioContext {
  constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; this.sampleRate = 44100; }
  createGain() { return new FakeGain(); }
  createDynamicsCompressor() { return { connect() {}, threshold: { value: 0 }, ratio: { value: 0 } }; }
  createBiquadFilter() { return { connect() {}, type: '', frequency: { value: 0, setValueAtTime() {} }, Q: { value: 0 } }; }
  createBuffer(_ch, len) { return { length: len, getChannelData: () => new Float32Array(len), copyToChannel() {} }; }
  createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {}, buffer: null, loop: false, playbackRate: { value: 1, setValueAtTime() {} } }; }
  createOscillator() { return { connect() {}, disconnect() {}, start() {}, stop() {}, type: '', frequency: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}
globalThis.window.AudioContext = FakeAudioContext;
globalThis.AudioContext = FakeAudioContext;

const overlap = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Every foe spawn levelCore can produce: initial roster, waves, events. */
function allSpawns(level) {
  const out = [];
  for (const f of level.enemySpawns) out.push(['initial', f]);
  for (const w of level.waves ?? []) for (const f of w.foes) out.push([`wave@${w.at}`, f]);
  for (const e of level.events ?? []) for (const f of e.spawn ?? []) out.push(['event', f]);
  return out;
}

function spawnBox(f) {
  const d = ENEMY_DIMS[f.kind];
  return { x: f.x, y: f.y, w: d.w, h: d.h };
}

// ─── Static: no spawn inside the core, no turret inside any objective ────

test('turret-core: no levelCore spawn overlaps the core rect; no turret overlaps any objective rect', () => {
  const level = levelCore();
  validateLevelForLoad(level, missionById('core'));
  const core = level.core;
  assert.deepEqual(
    { x: core.x, y: core.y, w: core.w, h: core.h, hp: core.hp },
    { x: 1150, y: 560, w: 50, h: 96, hp: 18 },
  );
  const objectives = [
    ['core', core],
    ['exit', level.exit],
    ...level.plates.map((p, i) => [`plate#${i}`, p]),
    ...level.gates.map((g, i) => [`gate#${i}`, g]),
  ];
  for (const [src, f] of allSpawns(level)) {
    const box = spawnBox(f);
    assert.ok(!overlap(box, core), `${src} ${f.kind} at (${f.x},${f.y}) must not spawn inside the core rect`);
    if (f.kind === 'turret') {
      for (const [name, rect] of objectives) {
        assert.ok(!overlap(box, rect), `turret at (${f.x},${f.y}) must not spawn inside ${name}`);
      }
    }
  }
});

// ─── Sim: idle player, core takes no damage in the first 5 s ──────────────
// Before the fix the turret bled the core 18 -> 9 over this window.

test('turret-core: idle player takes no core damage in the first 5s', (t) => {
  const game = track(t, newGame());
  game.save.unlocked = 63;
  game.play('core');
  assert.equal(game.mode, 'playing');
  const turret = enemyByKind(game, 'turret');
  assert.deepEqual([turret.x, turret.y], [960, 626], 'turret must sit on the open floor west of the housing');
  assert.ok(!overlap(turret, game.level.core), 'effective (post-lift) turret box must clear the core rect');
  for (let i = 0; i < 5 * 60; i++) {
    releaseKeys(game);
    releaseFire(game);
    step(game, 1);
  }
  assert.equal(game.mode, 'playing', 'idle player must still be alive at t=5s');
  assert.equal(game.coreObj.hp, 18, `core must be untouched at t=5s, hp=${game.coreObj.hp}`);
});

// ─── Sim: defend op "core" is winnable (60 s hold, core intact, exit) ─────
// Perfect defense (killAll) isolates the hold clock: before the fix the
// core died at ~9.9 s and the exit never opened.

test('turret-core: defend op "core" holds 60s with the core intact, then wins', (t) => {
  const game = track(t, newGame());
  game.save.unlocked = 63;
  game.play('core');
  assert.equal(game.mode, 'playing');
  assert.equal(game.mission.surviveTime, 60);
  let openedAt = null;
  const maxSteps = Math.ceil(65 * 60);
  for (let i = 0; i < maxSteps; i++) {
    killAll(game);
    releaseKeys(game);
    releaseFire(game);
    step(game, 1);
    if (game.exitOpen) { openedAt = game.missionTime; break; }
    if (game.mode !== 'playing') break;
  }
  assert.ok(openedAt !== null, 'exit must open once the hold timer dies');
  assert.ok(openedAt >= 60 && openedAt < 60.2,
    `exit must open at surviveTime 60, opened at ${openedAt?.toFixed(2)}`);
  assert.equal(game.coreObj.hp, 18, 'core must be intact after the hold');
  walkToExit(game);
  step(game, 1);
  assert.equal(game.mode, 'won', `defend must be won after the hold, mode=${game.mode}`);
});
