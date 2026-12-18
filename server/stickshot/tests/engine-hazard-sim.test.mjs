// tests/engine-hazard-sim.test.mjs — Wave 0.2: hazard simulation.
// The engine reads Level.hazard generically over the SectorHazard schema:
// tick damage, slow factor, scope, and the arc-surge telegraph. A hazard
// registered after the fact (registerHazardDef) must work with no engine
// change, and the spikes mirror must not double-dip inside the zone.

import test from 'node:test';
import assert from 'node:assert/strict';

import './helpers/engine-harness.mjs';
import { newGame, makeLevel, loadRoom, stepN, stepUntil, walkRight } from './helpers/engine-harness.mjs';

const { StickshotGame } = await import('../src/game/engine.ts');
const { STEP } = await import('../src/game/types.ts');
const { SECTOR_HAZARDS } = await import('../src/game/environment/SectorHazards.ts');

// The spawn platform is y 660..720; the hazard band covers the floor the
// player stands on so the player is inside it from the first step.
const ZONE = { x: 0, y: 600, w: 1280, h: 120 };

function hazardLevel(hazardId, extra = {}) {
  return makeLevel({
    hazard: { id: hazardId, zone: { ...ZONE } },
    // The adapter mirrors the zone into spikes; the engine must suppress
    // that mirror inside the zone so the tick sim owns the damage.
    spikes: [{ ...ZONE }],
    ...extra,
  });
}

function loadHazard(game, hazardId, extra = {}) {
  loadRoom(game, hazardLevel(hazardId, extra), { runSeed: 99, armor: 0 });
  // Let the player land on the floor so 'ground' scope applies.
  stepN(game, STEP, 30);
  assert.ok(game.player.grounded, 'player should be grounded on the floor');
  return game;
}

test('hazard: toxic_sludge ticks 4 damage per second while standing in it', () => {
  const game = newGame(StickshotGame, 99);
  loadHazard(game, 'toxic_sludge');
  assert.equal(game.player.hp, 5);
  // 4 registry damage = 0.2 hearts per 1 s tick.
  stepN(game, STEP, 70);
  assert.ok(Math.abs(game.player.hp - 4.8) < 0.001, `hp after one tick: ${game.player.hp}`);
  stepN(game, STEP, 60);
  assert.ok(Math.abs(game.player.hp - 4.6) < 0.001, `hp after two ticks: ${game.player.hp}`);
  game.destroy();
});

test('hazard: no damage while outside the zone', () => {
  const game = newGame(StickshotGame, 99);
  loadHazard(game, 'toxic_sludge');
  // Teleport the player onto a dry ledge above the zone (feet above the
  // ledge top so the landing actually catches).
  game.player.x = 600;
  game.player.y = 380;
  game.player.vx = 0;
  game.player.vy = 0;
  // Hold the player in the air: platform under them would drop them back;
  // instead move them far right, out of the zone's x-range is impossible
  // (zone spans the room), so stand on a ledge platform instead.
  game.level.platforms.push({ x: 500, y: 440, w: 200, h: 20, oneWay: false });
  stepN(game, STEP, 150);
  assert.ok(game.player.hp > 4.9, `hp should stay full outside the zone: ${game.player.hp}`);
  game.destroy();
});

test('hazard: cryo_mist halves movement speed while inside', () => {
  const plain = newGame(StickshotGame, 99);
  loadRoom(plain, makeLevel(), { runSeed: 99 });
  stepN(plain, STEP, 30);
  const dry = walkRight(plain, STEP, 60);
  plain.destroy();

  const cold = newGame(StickshotGame, 99);
  loadHazard(cold, 'cryo_mist');
  const mist = walkRight(cold, STEP, 60);
  cold.destroy();

  assert.ok(dry > 200, `dry walk should cover ground: ${dry}`);
  assert.ok(mist < dry * 0.65, `mist walk ${mist} should be ~half of dry ${dry}`);
  assert.ok(mist > dry * 0.35, `mist walk ${mist} should not be ~zero`);
});

test('hazard: arc_surge telegraphs 0.5 s before the burst, then hits hard', () => {
  const game = newGame(StickshotGame, 99);
  loadHazard(game, 'arc_surge');
  assert.equal(game.isHazardTelegraphing(), false);
  // 2 s tick: the warning window opens in the last 0.5 s.
  assert.ok(
    stepUntil(game, STEP, () => game.isHazardTelegraphing(), 150),
    'telegraph should appear before the first burst',
  );
  const hpBefore = game.player.hp;
  assert.ok(
    stepUntil(game, STEP, () => game.player.hp < hpBefore, 60),
    'the burst should land after the telegraph',
  );
  // 12 registry damage = 0.6 hearts.
  assert.ok(Math.abs(game.player.hp - (hpBefore - 0.6)) < 0.001, `hp after surge: ${game.player.hp}`);
  game.destroy();
});

test('hazard: spikes mirror inside the zone is suppressed (no double damage)', () => {
  const game = newGame(StickshotGame, 99);
  loadRoom(game, hazardLevel('toxic_sludge'), { runSeed: 99, armor: 0 });
  // The mirrored spike box must be gone; only the tick sim damages.
  assert.equal(game.spikeBoxes.length, 0, 'zone-mirrored spikes must be suppressed');
  stepN(game, STEP, 30);
  assert.equal(game.player.hp, 5, 'standing in the zone must not spike-hit before the first tick');
  game.destroy();
});

test('hazard: plain authored spikes outside a hazard zone still hurt', () => {
  const game = newGame(StickshotGame, 99);
  // Hazard zone covers only the right half; the live spike sits on the
  // left, where the player spawns — outside the zone, so it must stay live.
  const zone = { x: 400, y: 600, w: 880, h: 120 };
  const spike = { x: 70, y: 640, w: 40, h: 20 };
  loadRoom(
    game,
    makeLevel({ hazard: { id: 'toxic_sludge', zone }, spikes: [{ ...zone }, spike] }),
    { runSeed: 99, armor: 0 },
  );
  assert.equal(game.spikeBoxes.length, 1, 'the spike outside the zone must stay live');
  stepN(game, STEP, 30);
  // Player spawns at x 80, inside the live spike's x-range.
  assert.ok(game.player.hp < 5, `live spike should have hit: hp ${game.player.hp}`);
  game.destroy();
});

test('hazard: hazard state is exposed for the HUD', () => {
  const game = newGame(StickshotGame, 99);
  loadHazard(game, 'cryo_mist');
  const st = game.getHazardState();
  assert.ok(st);
  assert.equal(st.id, 'cryo_mist');
  assert.equal(st.name, 'Cryo Mist');
  assert.equal(st.inside, true);
  assert.equal(st.slowed, true);
  assert.equal(game.snapshot().hazard?.id, 'cryo_mist');
  game.destroy();
});

test('hazard: a hazard registered later works with no engine change', () => {
  const game = newGame(StickshotGame, 99);
  game.registerHazardDef({
    id: 'vitreous_storm',
    name: 'Vitreous Storm',
    description: 'Future hazard: heavy burn, fast tick.',
    damagePerTick: 10,
    tickIntervalMs: 1000,
    appliesTo: 'ground',
  });
  loadHazard(game, 'vitreous_storm');
  stepN(game, STEP, 70);
  // 10 registry damage = 0.5 hearts per tick.
  assert.ok(Math.abs(game.player.hp - 4.5) < 0.001, `hp after storm tick: ${game.player.hp}`);
  game.destroy();
});

test('hazard: the 5 Wave-1 hazards work through the same generic sim', () => {
  // No overrides, no per-hazard engine code: every entry in the registry
  // resolves through hazardDefFor() and its own schema fields.
  const game = newGame(StickshotGame, 99);
  loadHazard(game, 'magma_floor');
  stepN(game, STEP, 100);
  // Real def: 6 dmg / 500 ms = 0.3 hearts per tick, ~3 ticks in 1.6 s.
  assert.ok(game.player.hp < 4.5 && game.player.hp > 3.5, `magma hp: ${game.player.hp}`);
  game.destroy();

  const spore = newGame(StickshotGame, 99);
  loadHazard(spore, 'spore_cloud');
  const st = spore.getHazardState();
  assert.equal(st?.id, 'spore_cloud');
  assert.equal(st?.slowed, true, 'spore_cloud carries a slowFactor');
  const dist = walkRight(spore, STEP, 60);
  assert.ok(dist < 260, `spore slow should cut the walk: ${dist}`);
  spore.destroy();

  const emp = newGame(StickshotGame, 99);
  loadHazard(emp, 'emp_deadzone');
  // 20 dmg / 4000 ms is a burst hazard: telegraph appears before the tick.
  assert.ok(
    stepUntil(emp, STEP, () => emp.isHazardTelegraphing(), 300),
    'emp burst should telegraph',
  );
  const hpBefore = emp.player.hp;
  assert.ok(stepUntil(emp, STEP, () => emp.player.hp < hpBefore, 60), 'emp burst should land');
  assert.ok(Math.abs(emp.player.hp - (hpBefore - 1.0)) < 0.001, `emp hp: ${emp.player.hp}`);
  emp.destroy();
});

test('hazard: a registered slow-only hazard slows generically', () => {
  const game = newGame(StickshotGame, 99);
  game.registerHazardDef({
    id: 'test_spore_cloud',
    name: 'Test Spore Cloud',
    description: 'Future hazard: thick spores, quarter speed.',
    slowFactor: 0.25,
    appliesTo: 'all',
  });
  loadHazard(game, 'test_spore_cloud');
  const dist = walkRight(game, STEP, 60);
  assert.ok(dist < 120, `quarter-speed walk should be short: ${dist}`);
  assert.ok(dist > 20, `player should still move: ${dist}`);
  game.destroy();
});

test('hazard: unknown hazard id is inert (no crash, no damage)', () => {
  const game = newGame(StickshotGame, 99);
  loadRoom(game, hazardLevel('not_a_hazard'), { runSeed: 99 });
  assert.equal(game.getHazardState(), undefined);
  stepN(game, STEP, 120);
  assert.equal(game.player.hp, 5);
  game.destroy();
});

test('hazard: armor plates absorb one tick each', () => {
  const game = newGame(StickshotGame, 99);
  loadRoom(game, hazardLevel('toxic_sludge'), { runSeed: 99, armor: 1 });
  stepN(game, STEP, 30);
  stepN(game, STEP, 70);
  assert.equal(game.player.armor, 0, 'one plate should be eaten by the first tick');
  assert.equal(game.player.hp, 5, 'hp should be untouched while a plate absorbs');
  game.destroy();
});

test('hazard: registry entries are mechanically distinct', () => {
  const sludge = SECTOR_HAZARDS.toxic_sludge;
  const mist = SECTOR_HAZARDS.cryo_mist;
  const surge = SECTOR_HAZARDS.arc_surge;
  assert.ok(sludge.damagePerTick === 4 && sludge.tickIntervalMs === 1000);
  assert.ok(mist.slowFactor === 0.5 && mist.damagePerTick === undefined);
  assert.ok(surge.damagePerTick === 12 && surge.tickIntervalMs === 2000);
});
