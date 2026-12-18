// tests/op-defaults.test.mjs — Regression + winnability for the 14 expanded
// race/defend ops that shipped without their kind-required fields
// (2026-11-07 fix).
//
// Derivation rule (one rule per kind, every value traces to its op's own
// parTime; anchored in the shipped legacy ops that already carry these
// fields — see the comment block above op_26_metro in
// src/game/missions/ExpandedCampaign.ts):
//   race:   timeLimit   = parTime x 1.1            (legacy "cryo": 50 -> 55)
//   defend: surviveTime = round(parTime x 2/3)     (legacy "vault": 90 -> 60)
//
// Winnability probes: the headless sim plays op_26_metro (race) and
// op_27_pipes (defend) for real. Combat is abstracted with the suite's own
// killAll (perfect combat/defense, re-applied as foes spawn) so the probes
// isolate what the new fields control — clock, geometry, exit, win path.
// The race bot traverses levelPipes with real movement (hazard jumps,
// wall-jump out of pit corners, air dash) past both spike pits before the
// exit pin; the defend bot holds with the core intact until the timer opens
// the exit. The win itself (mode 'won') fires in the sim for both.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame, track, step, holdKeys, releaseKeys, releaseFire, killAll,
  walkToExit, pressDash,
} from './sim-harness.mjs';
import { MISSIONS, missionById } from '../src/game/missions.ts';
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

/** [op id, parTime, field, value] — value = rule(parTime), nothing invented. */
const EXPECTED = [
  ['op_26_metro', 110, 'timeLimit', 121],
  ['op_32_metro', 70, 'timeLimit', 77],
  ['op_38_metro', 110, 'timeLimit', 121],
  ['op_44_metro', 70, 'timeLimit', 77],
  ['op_50_metro', 110, 'timeLimit', 121],
  ['op_56_metro', 70, 'timeLimit', 77],
  ['op_62_metro', 110, 'timeLimit', 121],
  ['op_27_pipes', 130, 'surviveTime', 87],
  ['op_33_pipes', 90, 'surviveTime', 60],
  ['op_39_pipes', 130, 'surviveTime', 87],
  ['op_45_pipes', 90, 'surviveTime', 60],
  ['op_51_pipes', 130, 'surviveTime', 87],
  ['op_57_pipes', 90, 'surviveTime', 60],
  ['op_63_pipes', 130, 'surviveTime', 87],
];

// ─── Regression: fields present, rule-derived, missions load ─────────────

test('op-defaults: all 14 race/defend ops carry their rule-derived field and load', (t) => {
  for (const [id, par, field, value] of EXPECTED) {
    const m = missionById(id);
    assert.equal(m.parTime, par, `${id} parTime`);
    assert.equal(m[field], value, `${id} ${field} must be the rule value for par ${par}`);
    validateLevelForLoad(m.build(), m);
  }
  // Every shipped mission loads (no other op regressed).
  for (const m of MISSIONS) validateLevelForLoad(m.build(), m);
  assert.equal(MISSIONS.length, 64);
});

// ─── Traversal bot (shared by the race probe) ─────────────────────────────
// Runs right with real movement: jump at spike/gap edges, dash right while
// falling through a pit (the bounce-pad arc alone lands short of the far
// ground), wall-jump out when wedged in a pit corner. No teleports.
function hazardAhead(game) {
  const p = game.player;
  const footY = p.y + p.h;
  const probeX = p.x + p.w + 34;
  for (const s of game.level.spikes) {
    if (probeX + 16 > s.x && p.x < s.x + s.w && footY > s.y - 8 && footY - 60 < s.y + s.h) return 'spike';
  }
  for (const pl of game.level.platforms) {
    if (probeX >= pl.x - 4 && probeX <= pl.x + pl.w + 4 && pl.y >= footY - 14 && pl.y <= footY + 48) return null;
  }
  return 'gap';
}

function traverseRight(game) {
  const p = game.player;
  const jh = { v: 0 };
  let lastX = -1, stuck = 0, maxX = p.x;
  return {
    get maxX() { return maxX; },
    step() {
      releaseFire(game);
      const keys = ['KeyD'];
      if (jh.v > 0) keys.push('Space');
      holdKeys(game, keys);
      if (jh.v > 0) jh.v--;
      if (p.grounded && hazardAhead(game)) { game.input.jumpQueued = true; jh.v = 15; }
      if (!p.grounded && p.vy > 200 && p.y > 620 && p.dashCd <= 0) pressDash(game);
      if (p.x <= lastX + 0.5) stuck++; else stuck = 0;
      if (stuck > 15) { game.input.jumpQueued = true; jh.v = 15; stuck = 0; }
      lastX = p.x;
      maxX = Math.max(maxX, p.x);
    },
  };
}

function loadOp(t, id) {
  const game = track(t, newGame());
  game.save.unlocked = 63; // unlock the full campaign for the probe
  game.play(id);
  assert.equal(game.mode, 'playing', `${id} must enter playing mode`);
  return game;
}

// ─── Race probe: op_26_metro winnable within timeLimit 121 ────────────────

test('op-defaults: race op_26_metro is winnable within its 121s limit', (t) => {
  const game = loadOp(t, 'op_26_metro');
  const limit = game.mission.timeLimit;
  assert.equal(limit, 121);
  const bot = traverseRight(game);
  // Real traversal: past both spike pits (620-1080 and 1600-2180) before
  // the exit pin. Perfect combat (killAll) isolates clock + traversal.
  let won = false;
  const maxSteps = Math.ceil(limit * 60);
  for (let i = 0; i < maxSteps; i++) {
    killAll(game);
    bot.step();
    step(game, 1);
    if (game.mode === 'dead') break;
    if (bot.maxX > 2000) {
      walkToExit(game);
      step(game, 1);
      won = game.mode === 'won';
      break;
    }
  }
  assert.ok(bot.maxX > 2000, `bot must traverse past both pits, reached x=${Math.round(bot.maxX)}`);
  assert.ok(won, `race must be won, mode=${game.mode}`);
  assert.ok(game.missionTime < limit, `win at t=${game.missionTime.toFixed(2)} must beat limit ${limit}`);
});

// ─── Defend probe: op_27_pipes holdable for surviveTime 87 ───────────────

test('op-defaults: defend op_27_pipes holds 87s with the core intact, then wins', (t) => {
  const game = loadOp(t, 'op_27_pipes');
  const survive = game.mission.surviveTime;
  assert.equal(survive, 87);
  // Perfect defense (killAll) isolates the hold clock: the core must take
  // no damage while the timer runs the full surviveTime.
  let openedAt = null;
  const maxSteps = Math.ceil((survive + 5) * 60);
  for (let i = 0; i < maxSteps; i++) {
    killAll(game);
    releaseKeys(game);
    releaseFire(game);
    step(game, 1);
    if (game.exitOpen) { openedAt = game.missionTime; break; }
    if (game.mode !== 'playing') break;
  }
  assert.ok(openedAt !== null, 'exit must open once the hold timer dies');
  assert.ok(openedAt >= survive && openedAt < survive + 0.2,
    `exit must open at surviveTime ${survive}, opened at ${openedAt?.toFixed(2)}`);
  assert.equal(game.coreObj.hp, game.coreObj.maxHp, 'core must be intact after the hold');
  assert.equal(game.coreObj.hp, 18);
  walkToExit(game);
  step(game, 1);
  assert.equal(game.mode, 'won', `defend must be won after the hold, mode=${game.mode}`);
});
