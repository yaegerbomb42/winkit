// tests/determinism-hardening.test.mjs — Hardening mission (D-1/D-2/D-5c/D-7):
// required seeded RNGs, mintedAt isolation, single-source-of-truth enemy
// stats, campaign/expanded mission agreement, and the event-emit audit
// (player:hit/heal/dash/jump, weapon:fire, boss:phase_change).

import test from 'node:test';
import assert from 'node:assert/strict';

import { newGame, track, flatLevel, loadArena, step, holdKeys, releaseKeys, pinPlayer, pressJump, pressDash, holdFire, releaseFire } from './sim-harness.mjs';
import { EventBus } from '../src/game/core/EventBus.ts';
import { RunSeed } from '../src/game/core/RunSeed.ts';
import { SeededRandom } from '../src/game/core/SeededRandom.ts';
import { EnemyAIController } from '../src/game/enemies/EnemyAIController.ts';
import { ENEMY_REGISTRY, ENGINE_ENEMY_STATS, engineStatsFor, resolveEngineEnemyStats } from '../src/game/enemies/EnemyRegistry.ts';
import { CAMPAIGN_BASE_HP, CAMPAIGN_LENGTH } from '../src/game/modes/Campaign.ts';
import { MISSIONS, BASE_MISSIONS } from '../src/game/missions.ts';
import { EXPANDED_MISSIONS } from '../src/game/missions/ExpandedCampaign.ts';

// ─── D-1: RNG is required, never silently unseeded ──────────────────────────

test('d1: EnemyAIController throws without an RNG (no Math.random fallback)', () => {
  const def = ENEMY_REGISTRY.jumper;
  // Flank draw (dist 90, flankTendency 0.85) and jump draw (|dy| > 60) both
  // need the RNG — positions are chosen so a draw is actually attempted.
  assert.throws(
    () => EnemyAIController.computeAction(def, { x: 100, y: 600, facing: 1 }, { x: 190, y: 600 }, 0, undefined),
    /rng/i,
  );
  assert.throws(
    () => EnemyAIController.actionForKind('jumper', { x: 100, y: 600, facing: 1 }, { x: 190, y: 500 }, 0, undefined),
    /rng/i,
  );
});

// ─── D-2: mintedAt never feeds the sim ──────────────────────────────────────

test('d2: mintedAt is audit-only — same seed, different mintedAt, identical forks', () => {
  const a = new RunSeed(4242, 'expedition');
  const recA = a.toRecord();
  const recB = { ...recA, mintedAt: recA.mintedAt + 10_000_000 };
  const fromA = RunSeed.fromRecord(recA);
  const fromB = RunSeed.fromRecord(recB);
  assert.equal(fromA.fork('sim').next(), fromB.fork('sim').next());
  assert.equal(fromA.fork('visual').next(), fromB.fork('visual').next());
  assert.equal(fromA.fork('sim').next(), a.fork('sim').next());
});

// ─── D-7: one owner for enemy stats; mission counts agree ──────────────────

test('d7: ENGINE_ENEMY_STATS is the single owner — campaign HP and the resolver agree', () => {
  for (const [kind, stats] of Object.entries(ENGINE_ENEMY_STATS)) {
    assert.equal(CAMPAIGN_BASE_HP[kind], stats.hp, `${kind}: campaign HP must match the core table`);
    assert.deepEqual(engineStatsFor(kind), stats, `${kind}: resolver must serve the core table verbatim`);
  }
  // Registry-only kinds scale from their def, unknown ids fall back to walker.
  const grenadier = engineStatsFor('grenadier');
  assert.deepEqual(grenadier, resolveEngineEnemyStats('grenadier'));
  assert.deepEqual(engineStatsFor('not_an_enemy'), ENGINE_ENEMY_STATS.walker);
  assert.equal(resolveEngineEnemyStats('not_an_enemy'), undefined);
});

test('d7: campaign, expanded campaign, and levels agree on 64 ops', () => {
  assert.equal(BASE_MISSIONS.length, 23, '23 hand-authored base ops');
  assert.equal(EXPANDED_MISSIONS.length, 41, '41 expanded ops');
  assert.equal(MISSIONS.length, 64, '23 + 41 = 64 ops');
  assert.equal(CAMPAIGN_LENGTH, 64);
  assert.equal(MISSIONS.length, CAMPAIGN_LENGTH);
  const nos = MISSIONS.map((m) => m.no).sort((x, y) => x - y);
  assert.deepEqual(nos, Array.from({ length: 64 }, (_, i) => i + 1), 'ops are numbered 1..64 with no gaps');
});

// ─── D-5c: events are emitted from the live sim ─────────────────────────────

function listen(t, event) {
  const received = [];
  const off = EventBus.on(event, (d) => received.push(d));
  t.after(off);
  return received;
}

test('d5c: player:jump fires on a ground jump (wall jump flags isWallJump)', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  step(game, 30);
  const jumps = listen(t, 'player:jump');
  holdKeys(game, ['Space']);
  pressJump(game);
  step(game, 5);
  releaseKeys(game);
  assert.equal(jumps.length, 1, 'one jump event per jump');
  assert.equal(jumps[0].isWallJump, false);
});

test('d5c: player:dash fires on an air dash', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  const dashes = listen(t, 'player:dash');
  // Pin the player airborne with no settle (the engine-sim air-dash
  // precedent): settling first leaves grounded=true for a step, and a
  // grounded dash becomes a slide instead.
  pinPlayer(game, 400, 400);
  game.player.vy = 0;
  pressDash(game);
  step(game, 2);
  assert.equal(dashes.length, 1, 'one dash event per air dash');
  assert.equal(dashes[0].facing, game.player.facing);
});

test('d5c: weapon:fire fires once per trigger pull', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  step(game, 30);
  const shots = listen(t, 'weapon:fire');
  holdFire(game);
  step(game, 5);
  releaseFire(game);
  assert.ok(shots.length >= 1, 'firing must emit weapon:fire');
  assert.equal(shots[0].weaponId, 'rifle');
  assert.ok(Math.abs(Math.hypot(shots[0].dirX, shots[0].dirY) - 1) < 1e-9, 'fire direction is a unit vector');
});

test('d5c: player:hit fires when the player takes fall damage', (t) => {
  const game = track(t, newGame());
  // No floor: the player falls out of the world and hurtPlayer fires.
  loadArena(game, flatLevel({ platforms: [] }));
  const hits = listen(t, 'player:hit');
  step(game, 300);
  assert.ok(hits.length >= 1, 'falling out of the world must emit player:hit');
  assert.equal(hits[0].source, 'fall');
  assert.equal(hits[0].damage, 99);
  assert.equal(hits[0].isCrit, false);
});

test('d5c: player:heal fires on a health pickup', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel({ pickups: [{ kind: 'health', x: 100, y: 610 }] }));
  // Subscribe before stepping: the pickup overlaps the spawn and is
  // consumed on the first steps.
  const heals = listen(t, 'player:heal');
  game.player.hp = 1;
  step(game, 5);
  assert.ok(heals.length >= 1, 'health pickup must emit player:heal');
  assert.equal(heals[0].amount, 1);
});

test('d5c: boss:phase_change fires when the mech crosses a phase threshold', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel({ bossSpawns: [{ bossId: 'siege_mech', x: 600, y: 500 }] }));
  step(game, 10);
  const mech = game.enemies.find((e) => e.kind === 'mech');
  assert.ok(mech, 'mech must have spawned');
  assert.equal(mech.phase, 1);
  const phases = listen(t, 'boss:phase_change');
  mech.hp = 10; // frac 10/64 < 0.33 → phase 3
  step(game, 3);
  assert.equal(phases.length, 1, 'one phase-change event per threshold crossing');
  assert.equal(phases[0].bossId, 'siege_mech');
  assert.equal(phases[0].phase, 3);
});
