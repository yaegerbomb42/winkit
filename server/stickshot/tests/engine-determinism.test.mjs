// tests/engine-determinism.test.mjs — Wave 0.5: seeded sim streams, seed
// records, and the visual/sim RNG separation. Two games with the same seed
// must replay identically; a different seed must diverge; particle/shake
// draws must never consume the sim stream.

import test from 'node:test';
import assert from 'node:assert/strict';

import './helpers/engine-harness.mjs';
import { newGame, makeLevel, loadRoom, stepN } from './helpers/engine-harness.mjs';

const { StickshotGame } = await import('../src/game/engine.ts');
const { STEP } = await import('../src/game/types.ts');
const { RunSeed, deriveSeed, hashSeedString } = await import('../src/game/core/RunSeed.ts');
const { SeededRandom } = await import('../src/game/core/SeededRandom.ts');

// ─── RunSeed ───────────────────────────────────────────────────────────────

test('runseed: hashSeedString is stable and deriveSeed is deterministic', () => {
  assert.equal(hashSeedString('expedition'), hashSeedString('expedition'));
  assert.notEqual(hashSeedString('expedition'), hashSeedString('campaign'));
  assert.equal(deriveSeed(42, 'sim'), deriveSeed(42, 'sim'));
  assert.notEqual(deriveSeed(42, 'sim'), deriveSeed(42, 'visual'));
  assert.notEqual(deriveSeed(42, 'sim'), deriveSeed(43, 'sim'));
});

test('runseed: fork is deterministic and independent of the parent stream', () => {
  const a = new RunSeed(99);
  const b = new RunSeed(99);
  const fa = a.fork('sim');
  const fb = b.fork('sim');
  assert.equal(fa.next(), fb.next());
  assert.equal(fa.next(), fb.next());
  // Forking must not advance the parent's own stream.
  const p1 = new RunSeed(99);
  const p2 = new RunSeed(99);
  p1.fork('sim');
  assert.equal(p1.rng().next(), p2.rng().next());
});

test('runseed: record round-trips through fromRecord', () => {
  const rs = new RunSeed(4242, 'expedition');
  rs.nextAttempt();
  const rec = rs.toRecord();
  assert.equal(rec.seed, 4242);
  assert.equal(rec.context, 'expedition');
  assert.equal(rec.attempt, 1);
  const back = RunSeed.fromRecord(rec);
  assert.equal(back.seed, 4242);
  assert.equal(back.context, 'expedition');
  assert.equal(back.attempt, 1);
  assert.equal(back.fork('sim').next(), rs.fork('sim').next());
});

test('seededrandom: fork children are deterministic and do not perturb the parent', () => {
  const rng = new SeededRandom(7);
  const c1 = rng.fork('a');
  const c2 = new SeededRandom(7).fork('a');
  assert.equal(c1.next(), c2.next());
  const before = rng.getState();
  rng.fork('b');
  assert.equal(rng.getState(), before, 'forking must not advance the parent');
  const clone = rng.clone();
  assert.equal(clone.next(), rng.next());
});

// ─── Engine determinism ────────────────────────────────────────────────────

function combatLevel() {
  // Enemies patrol a high platform, out of the player's reach: their
  // movement is pure patrol + seeded init, so two seeds must diverge and
  // one seed must replay — with no combat convergence erasing the diff.
  return makeLevel({
    platforms: [
      { x: 0, y: 660, w: 1280, h: 60, oneWay: false },
      { x: 300, y: 300, w: 700, h: 20, oneWay: false },
    ],
    enemySpawns: [
      { kind: 'walker', x: 400, y: 250 },
      { kind: 'walker', x: 700, y: 250 },
      { kind: 'shooter', x: 900, y: 250 },
    ],
  });
}

function runTrace(seed, steps = 180) {
  const game = newGame(StickshotGame, seed);
  loadRoom(game, combatLevel(), { runSeed: seed });
  stepN(game, STEP, steps);
  const trace = {
    player: { x: game.player.x, y: game.player.y, hp: game.player.hp },
    enemies: game.enemies.map((e) => ({
      kind: e.kind, x: e.x, y: e.y, vx: e.vx, hp: e.hp, alive: e.alive,
      fireCd: e.fireCd, patrolDir: e.patrolDir,
    })),
    bullets: game.bullets.filter((b) => b.alive).map((b) => ({ x: b.x, y: b.y })),
    score: game.score,
    kills: game.kills,
  };
  game.destroy();
  return trace;
}

test('determinism: same seed replays identically over 180 sim steps', () => {
  const a = runTrace(777);
  const b = runTrace(777);
  assert.deepEqual(b, a, 'identical seeds must produce identical sim traces');
});

test('determinism: a different seed diverges', () => {
  // Opening state is seeded (fireCd / hopCd / patrolDir differ), and
  // jumpers — whose hops are phased by the seeded hopCd — stay diverged
  // over time instead of converging like patrollers do.
  const open = (seed) => {
    const game = newGame(StickshotGame, seed);
    loadRoom(game, combatLevel(), { runSeed: seed });
    const st = game.enemies.map((e) => ({ kind: e.kind, fireCd: e.fireCd, hopCd: e.hopCd }));
    game.destroy();
    return st;
  };
  assert.notDeepEqual(open(778), open(777), 'opening enemy state must differ by seed');

  const hopTrace = (seed) => {
    const game = newGame(StickshotGame, seed);
    loadRoom(game, makeLevel({
      platforms: [
        { x: 0, y: 660, w: 1280, h: 60, oneWay: false },
        { x: 300, y: 300, w: 700, h: 20, oneWay: false },
      ],
      enemySpawns: [
        { kind: 'jumper', x: 400, y: 250 },
        { kind: 'jumper', x: 700, y: 250 },
      ],
    }), { runSeed: seed });
    stepN(game, STEP, 120);
    const t = game.enemies.map((e) => ({ x: e.x, y: e.y, vx: e.vx }));
    game.destroy();
    return t;
  };
  assert.notDeepEqual(hopTrace(778), hopTrace(777), 'jumper traces must diverge by seed');
});

test('determinism: seed record is exposed on the game and the HUD snapshot', () => {
  const game = newGame(StickshotGame, 31337);
  loadRoom(game, makeLevel(), { runSeed: 31337 });
  assert.equal(game.getRunSeed(), 31337);
  const rec = game.getSeedRecord();
  assert.equal(rec.seed, 31337);
  assert.equal(rec.context, 'expedition');
  assert.equal(game.snapshot().runSeed, 31337);
  game.destroy();
});

test('determinism: setRunSeed re-roots both streams', () => {
  const game = newGame(StickshotGame, 1);
  game.setRunSeed(555, 'campaign');
  assert.equal(game.getRunSeed(), 555);
  assert.equal(game.getSimRng().next(), new RunSeed(555).fork('sim').next());
  assert.equal(game.getVisualRng().next(), new RunSeed(555).fork('visual').next());
  game.destroy();
});

test('determinism: visual draws never consume the sim stream', () => {
  const game = newGame(StickshotGame, 2024);
  loadRoom(game, makeLevel(), { runSeed: 2024 });
  const simBefore = game.getSimRng().getState();
  const visBefore = game.getVisualRng().getState();
  // Particle burst + shell ejection are visual-only.
  game.burst(200, 200, 12, '#ffffff', 160, 'spark');
  game.ejectShell(game.player, 0);
  assert.equal(game.getSimRng().getState(), simBefore, 'sim stream must be untouched by particles');
  assert.notEqual(game.getVisualRng().getState(), visBefore, 'visual stream must advance');
  game.destroy();
});

test('determinism: engine no longer uses Math.random in sim paths', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/game/engine.ts', import.meta.url), 'utf8');
  const hits = src.split('\n').filter((l) => l.includes('Math.random'));
  assert.deepEqual(hits, [], `engine.ts still calls Math.random: ${hits.join(' | ')}`);
});

test('determinism: retrying a mission replays the same enemy behaviour', () => {
  // Same seed + same mission id: makeEnemy draws come from the same fork,
  // so the opening enemy state is identical across attempts.
  const level = combatLevel();
  const g1 = newGame(StickshotGame, 606);
  loadRoom(g1, level, { runSeed: 606 });
  const first = g1.enemies.map((e) => ({ kind: e.kind, fireCd: e.fireCd, patrolDir: e.patrolDir }));
  g1.destroy();
  const g2 = newGame(StickshotGame, 606);
  loadRoom(g2, level, { runSeed: 606 });
  const second = g2.enemies.map((e) => ({ kind: e.kind, fireCd: e.fireCd, patrolDir: e.patrolDir }));
  g2.destroy();
  assert.deepEqual(second, first);
});
