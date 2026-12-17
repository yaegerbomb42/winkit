// tests/helpers/engine-harness.mjs — Compatibility shim over the canonical
// harness (tests/sim-harness.mjs, Wave 0.6).
//
// The Wave 0.2/0.4/0.5 tests (engine-determinism, engine-hazard-sim,
// engine-registry-wiring) were written against this module's API. The
// browser stubs, canvas, TS hook registration and engine loading now live
// in exactly one place — sim-harness.mjs — and this file only adapts the
// old call signatures onto it, so the two harnesses can never drift apart
// again. Do not add new helpers here: new tests import sim-harness.mjs.
//
// Signature notes (behavior preserved exactly, so the old suites keep
// passing unchanged):
//   * newGame(StickshotGame, seed) — the old harness passed the seed to
//     the constructor; sim-harness's newGame() does not take one.
//   * makeLevel — the old flat level (floor y=660, spawn (80,600), exit
//     (1200,600)); sim-harness's flatLevel() has different defaults.
//   * loadRoom — old defaults (5 hearts, runSeed 1234).
//   * stepN / stepUntil — step the fixed sim directly WITHOUT advancing
//     game.time (the determinism suite depends on that); sim-harness's
//     step() advances game.time to mimic the frame clock, so it is NOT
//     used here.
//   * walkRight — ArrowRight, as before.

export { makeCtx, makeCanvas, FakeElement } from '../sim-harness.mjs';
import { makeCanvas } from '../sim-harness.mjs';

export function newGame(StickshotGame, seed) {
  const game = new StickshotGame(makeCanvas(), () => {}, seed);
  return game;
}

/**
 * Minimal flat level: one floor platform, spawn on the left, exit right.
 * Hazard / spikes / enemySpawns are layered on via `overrides`.
 */
export function makeLevel(overrides = {}) {
  return {
    width: 1280,
    height: 720,
    theme: 'lab',
    platforms: [{ x: 0, y: 660, w: 1280, h: 60, oneWay: false }],
    spikes: [],
    props: [],
    enemySpawns: [],
    pickups: [],
    exit: { x: 1200, y: 600, w: 32, h: 64 },
    spawn: { x: 80, y: 600 },
    ...overrides,
  };
}

/** Load a level as an expedition room (mode 'playing'), carrying run state. */
export function loadRoom(game, level, opts = {}) {
  game.loadExpeditionLevel(level, {
    roomName: opts.roomName ?? 'test room',
    floor: opts.floor ?? 1,
    kind: opts.kind ?? 'extract',
    hp: opts.hp ?? 5,
    maxHp: opts.maxHp ?? 5,
    armor: opts.armor ?? 0,
    weapon: opts.weapon ?? 'rifle',
    runSeed: opts.runSeed ?? 1234,
    augmentations: opts.augmentations,
    onExit: () => {},
    onDefeated: () => {},
  });
  return game;
}

/** Step the fixed-step sim `n` times. */
export function stepN(game, STEP, n) {
  for (let i = 0; i < n; i++) game.sim(STEP);
}

/** Step until cond() is true or `steps` run out; returns cond(). */
export function stepUntil(game, STEP, cond, steps = 300) {
  for (let i = 0; i < steps; i++) {
    game.sim(STEP);
    if (cond()) return true;
  }
  return cond();
}

/** Hold ArrowRight for `n` steps, then release. Returns player x travel. */
export function walkRight(game, STEP, n) {
  const x0 = game.player.x;
  game.input.setKeys(['ArrowRight']);
  stepN(game, STEP, n);
  game.input.clearForced();
  return game.player.x - x0;
}
