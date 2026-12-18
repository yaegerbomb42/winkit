// tests/hazard-sim.test.mjs — Wave 0.6 hazard coverage (Wave 0.2 sim).
//
// Pins the CURRENT in-tree hazard behavior (engine.ts, uncommitted Wave 0.2
// work at time of writing — see the report for the exact tree state):
//   * Level.hazard resolves through SECTOR_HAZARDS (or registerHazardDef
//     overrides) into tick damage, slow, scope and telegraph state.
//   * Damage is registry-scale hearts: damagePerTick * 1/20 per tick.
//   * The adapter's spikes mirror is SUPPRESSED inside the hazard zone —
//     the tick sim is the sole damage source there. Plain authored spikes
//     outside the zone still hurt.
//   * Hazard damage bypasses invulnerability and knockback, but armor
//     plates absorb one tick each. Leaving the zone re-arms the full tick
//     interval.
//
// The pre-0.2 behavior (every hazard = identical 1-dmg spike contact,
// cryo_mist slowing nothing, arc_surge with no telegraph) is GONE — tests
// that pinned it would fail against this tree, so none are kept here.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STEP,
  PLAYER_HP,
  newGame,
  track,
  flatLevel,
  loadArena,
  step,
  stepUntil,
  holdKeys,
  releaseKeys,
  pressJump,
  pinPlayer,
  getSectorHazard,
  SECTOR_HAZARDS,
  ExpeditionLevelAdapter,
  ExpeditionEngine,
} from './sim-harness.mjs';

/** Fresh game + flat arena loaded and playing. */
function arena(t, levelOverrides = {}, arenaOpts = {}) {
  const game = track(t, newGame());
  const loaded = loadArena(game, flatLevel(levelOverrides), arenaOpts);
  return { game, loaded };
}

/** Settle the player onto the floor. */
function settle(game, n = 5) {
  step(game, n);
  assert.equal(game.player.grounded, true, 'player should be grounded after settling');
}

/** Minimal room template for the adapter (no authored hazard zones). */
function baseTemplate(overrides = {}) {
  return {
    id: 'harness_room',
    name: 'Harness Room',
    category: 'combat',
    width: 1280,
    height: 720,
    doors: [
      { side: 'left', x: 0, y: 440, w: 40, h: 80 },
      { side: 'right', x: 1240, y: 440, w: 40, h: 80 },
    ],
    platforms: [{ x: 0, y: 656, w: 1280, h: 64, oneWay: false }],
    spawns: [],
    ...overrides,
  };
}

/** Level with a hazard via the adapter (default floor-band zone when the template has none). */
function hazardLevelViaAdapter(hazardId, templateOverrides = {}) {
  return ExpeditionLevelAdapter.templateToLevel(baseTemplate(templateOverrides), 'lab', hazardId);
}

/** The adapter's default floor band for a 1280x720 room (no authored zones). */
const DEFAULT_ZONE = { x: 384, y: 616, w: 512, h: 40 };

/** Load a hazard level and pin the player standing inside its zone. */
function arenaInHazard(t, hazardId, templateOverrides = {}) {
  const game = track(t, newGame());
  const level = hazardLevelViaAdapter(hazardId, templateOverrides);
  const loaded = loadArena(game, level);
  // Adapter spawn is at door height (mid-air), so wait for the landing
  // instead of the flat-arena 5-step settle.
  assert.ok(stepUntil(game, () => game.player.grounded, 60), 'player should land on the floor');
  const zone = game.level.hazard.zone;
  pinPlayer(game, zone.x + 20, 610);
  // hazardInside/hazardSlowed only refresh inside simHazard, so run one
  // step after the teleport before any test reads hazard state.
  step(game);
  return { game, loaded, level, zone };
}

/** Assert hp is within tolerance of an expected fractional-hearts value. */
function assertHpNear(actual, expected, tol = 0.15) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `expected hp ≈ ${expected} (±${tol}), got ${actual}`,
  );
}

// ─── Adapter: Level.hazard + spikes mirror ─────────────────────────────────

test('hazard: adapter carries the hazard id and a default floor-band zone', () => {
  const level = hazardLevelViaAdapter('toxic_sludge');
  assert.deepEqual(level.hazard, { id: 'toxic_sludge', zone: DEFAULT_ZONE });
  assert.deepEqual(level.spikes, [DEFAULT_ZONE]);
});

test('hazard: adapter uses the template authored zone when one exists', () => {
  const authored = { x: 470, y: 480, w: 200, h: 40 };
  const level = hazardLevelViaAdapter('cryo_mist', { hazardZones: [authored] });
  assert.deepEqual(level.hazard, { id: 'cryo_mist', zone: authored });
  assert.deepEqual(level.spikes, [authored]);
});

test('hazard: unknown hazard id resolves to no hazard, authored zones stay spikes', () => {
  const authored = { x: 470, y: 480, w: 200, h: 40 };
  const level = hazardLevelViaAdapter('not_a_hazard', { hazardZones: [authored] });
  assert.equal(level.hazard, undefined);
  assert.deepEqual(level.spikes, [authored]);
});

test('hazard: no hazard id means no hazard entry', () => {
  const level = hazardLevelViaAdapter(undefined);
  assert.equal(level.hazard, undefined);
  assert.deepEqual(level.spikes, []);
});

test('hazard: nodeToLevel carries a seeded node hazardId into the level', () => {
  // Hazard assignment is deterministic per seed; scan for a hazard node.
  let found = null;
  for (let seed = 1; seed <= 40 && !found; seed++) {
    const run = new ExpeditionEngine();
    run.startRun(seed, 'rifle');
    const rooms = [run.getCurrentRoom(), ...run.getAvailableExits()];
    found = rooms.find((n) => n && n.hazardId) ?? null;
  }
  assert.ok(found, 'some seed in 1..40 should assign a hazard node');
  assert.ok(getSectorHazard(found.hazardId), `${found.hazardId} should be a registered hazard`);
  const level = ExpeditionLevelAdapter.nodeToLevel(found, 'lab');
  assert.equal(level.hazard.id, found.hazardId);
});

// ─── sim: toxic sludge (DoT, ground scope, 1 s tick) ───────────────────────

test('hazard: sludge ticks 0.2 hearts per second while grounded in the zone', (t) => {
  const { game } = arenaInHazard(t, 'toxic_sludge');
  step(game, 30);
  assert.equal(game.player.hp, PLAYER_HP, 'no tick should have fired in the first half-second');
  step(game, 170);
  // Ticks land ~1 s apart (init 1.0 s, then every 1.0 s): 3 ticks in 200
  // steps x 4 dmg x 1/20 hearts = 0.6 hearts lost.
  assertHpNear(game.player.hp, PLAYER_HP - 0.6);
});

test('hazard: sludge does not hurt an airborne player falling through the zone', (t) => {
  const { game } = arenaInHazard(t, 'toxic_sludge');
  // Drop from above the zone; the player lands inside it, grounded.
  pinPlayer(game, 500, 500);
  assert.ok(stepUntil(game, () => game.player.grounded, 60), 'player should land in the zone');
  step(game, 20);
  assert.equal(game.player.hp, PLAYER_HP, 'airborne passage should cost no health (ground scope)');
});

test('hazard: sludge ticks do not knock the player back or grant invulnerability', (t) => {
  const { game } = arenaInHazard(t, 'toxic_sludge');
  const x0 = game.player.x;
  step(game, 130);
  assertHpNear(game.player.hp, PLAYER_HP - 0.4, 0.15);
  assert.ok(Math.abs(game.player.x - x0) < 5, 'hazard ticks should not shove the player');
  assert.equal(game.player.invuln, 0, 'hazard ticks should not set the invulnerability window');
});

test('hazard: an armor plate absorbs one sludge tick', (t) => {
  const { game } = arenaInHazard(t, 'toxic_sludge');
  game.player.armor = 1;
  step(game, 130);
  // Tick 1 (~1 s) eats the plate; tick 2 (~2 s) lands for 0.2 hearts.
  assert.equal(game.player.armor, 0, 'the plate should be spent on the first tick');
  assertHpNear(game.player.hp, PLAYER_HP - 0.2);
});

test('hazard: leaving the zone re-arms the full tick interval', (t) => {
  const { game } = arenaInHazard(t, 'toxic_sludge');
  step(game, 50);
  assert.equal(game.player.hp, PLAYER_HP, 'no tick yet after 50 steps in the zone');
  pinPlayer(game, 100, 610);
  step(game, 5);
  assert.equal(game.player.hp, PLAYER_HP, 'no tick outside the zone');
  pinPlayer(game, 500, 610);
  step(game, 50);
  assert.equal(game.player.hp, PLAYER_HP, 're-entering should restart the full 1 s interval, not resume it');
});

// ─── sim: cryo mist (slow, no damage) ──────────────────────────────────────

test('hazard: cryo mist halves run speed inside the zone and releases outside it', (t) => {
  // Exit moved into the air so the run-right player can never reach it.
  const { game } = arena(t, {
    exit: { x: 1180, y: 200, w: 48, h: 64 },
    hazard: { id: 'cryo_mist', zone: DEFAULT_ZONE },
  });
  settle(game);
  holdKeys(game, ['KeyD']);
  assert.ok(
    stepUntil(game, () => {
      const s = game.getHazardState();
      return s && s.slowed;
    }, 120),
    'player should become slowed inside the mist',
  );
  assert.ok(game.player.vx <= 180, `mist should cap run speed near 175, vx=${game.player.vx}`);
  assert.equal(game.snapshot().hazard.id, 'cryo_mist', 'HUD snapshot should name the hazard');
  assert.ok(
    stepUntil(game, () => {
      const s = game.getHazardState();
      return s && !s.inside;
    }, 300),
    'player should leave the mist zone',
  );
  step(game, 30);
  releaseKeys(game);
  assert.ok(game.player.vx > 300, `speed should recover past the mist, vx=${game.player.vx}`);
  assert.equal(game.getHazardState().slowed, false, 'slowed flag should clear outside the zone');
});

test('hazard: cryo mist deals no damage (its zone is not a spike anymore)', (t) => {
  const { game } = arenaInHazard(t, 'cryo_mist');
  step(game, 120);
  assert.equal(game.player.hp, PLAYER_HP, 'mist has no damagePerTick and its mirror is suppressed');
});

// ─── sim: arc surge (burst, 2 s tick, telegraph) ───────────────────────────

test('hazard: arc surge telegraphs in the last 0.5 s, then bursts for 0.6 hearts', (t) => {
  const { game } = arenaInHazard(t, 'arc_surge');
  assert.equal(game.isHazardTelegraphing(), false, 'no telegraph right after entering (2.0 s to the burst)');
  step(game, 100);
  assert.equal(game.isHazardTelegraphing(), true, 'telegraph should show inside the 0.5 s warning window');
  assert.equal(game.player.hp, PLAYER_HP, 'no damage yet before the burst lands');
  step(game, 50);
  assertHpNear(game.player.hp, PLAYER_HP - 0.6);
  assert.equal(game.mode, 'playing', 'one surge should not kill a full-health player');
});

// ─── sim: hazard state surface ─────────────────────────────────────────────

test('hazard: getHazardState reports id, name, countdown, slowed and inside', (t) => {
  const { game } = arenaInHazard(t, 'toxic_sludge');
  const state = game.getHazardState();
  assert.equal(state.id, 'toxic_sludge');
  assert.equal(state.name, SECTOR_HAZARDS.toxic_sludge.name);
  assert.equal(state.inside, true);
  assert.equal(state.slowed, false, 'sludge has no slowFactor');
  assert.ok(state.nextTickIn > 0 && state.nextTickIn <= 1, `countdown should be within the 1 s interval, got ${state.nextTickIn}`);
  assert.equal(game.snapshot().hazard.id, 'toxic_sludge');
});

test('hazard: no hazard means no hazard state and no HUD hazard entry', (t) => {
  const { game } = arena(t);
  settle(game);
  assert.equal(game.getHazardState(), undefined);
  assert.equal(game.snapshot().hazard, undefined);
  assert.equal(game.isHazardTelegraphing(), false);
});

test('hazard: loading a clean level clears the previous level hazard state', (t) => {
  const game = track(t, newGame());
  loadArena(game, hazardLevelViaAdapter('toxic_sludge'));
  assert.equal(game.getHazardState().id, 'toxic_sludge');
  loadArena(game, flatLevel());
  assert.equal(game.getHazardState(), undefined, 'hazard state should reset on room load');
});

test('hazard: spikes outside the hazard zone still hurt (suppression is zone-scoped)', (t) => {
  const { game } = arena(t, {
    spikes: [{ x: 1000, y: 616, w: 120, h: 40 }],
    hazard: { id: 'toxic_sludge', zone: DEFAULT_ZONE },
  });
  settle(game);
  pinPlayer(game, 1050, 610);
  step(game);
  assert.equal(game.player.hp, PLAYER_HP - 1, 'spike outside the zone should still deal 1 damage');
});

// ─── sim: generic hazards (Wave 1 entries ride the same sim) ───────────────

test('hazard: magma floor ticks fast and hot (6 dmg / 0.5 s)', (t) => {
  const { game } = arenaInHazard(t, 'magma_floor');
  step(game, 70);
  // Ticks at ~0.5 s and ~1.0 s: 2 x 6 x 1/20 = 0.6 hearts.
  assertHpNear(game.player.hp, PLAYER_HP - 0.6);
});

test('hazard: spore cloud wounds and slows at the same time', (t) => {
  const { game } = arenaInHazard(t, 'spore_cloud');
  step(game, 130);
  // Ticks at ~1 s and ~2 s: 2 x 2 x 1/20 = 0.2 hearts; slow 0.6 while inside.
  assertHpNear(game.player.hp, PLAYER_HP - 0.2);
  assert.equal(game.getHazardState().slowed, true, 'spore cloud should slow the player');
});

test('hazard: low-grav field only applies while airborne (air scope)', (t) => {
  const zone = { x: 300, y: 400, w: 400, h: 256 };
  const { game } = arena(t, { hazard: { id: 'low_grav_field', zone } });
  settle(game);
  pinPlayer(game, 500, 610);
  step(game, 2);
  const grounded = game.getHazardState();
  assert.equal(grounded.inside, false, 'grounded player should be out of scope for an air hazard');
  assert.equal(grounded.slowed, false);
  pressJump(game);
  step(game, 5);
  assert.equal(game.player.grounded, false, 'player should be airborne mid-jump');
  const airborne = game.getHazardState();
  assert.equal(airborne.inside, true, 'airborne player inside the zone should be in scope');
  assert.equal(airborne.slowed, true, 'airborne player should be slowed by the field');
});

// ─── sim: registerHazardDef overrides ──────────────────────────────────────

test('hazard: registerHazardDef lets a not-yet-registered hazard drive the sim', (t) => {
  const game = track(t, newGame());
  const def = {
    id: 'test_acid',
    name: 'Test Acid',
    description: 'Harness-only hazard def.',
    damagePerTick: 10,
    tickIntervalMs: 500,
    appliesTo: 'all',
  };
  game.registerHazardDef(def);
  assert.equal(game.hazardDefFor('test_acid'), def, 'override should resolve before the registry');
  assert.equal(game.hazardDefFor('toxic_sludge'), SECTOR_HAZARDS.toxic_sludge, 'registry ids should still resolve');
  loadArena(game, flatLevel({ hazard: { id: 'test_acid', zone: DEFAULT_ZONE } }));
  settle(game);
  pinPlayer(game, 500, 610);
  step(game); // refresh hazardInside after the teleport (see arenaInHazard)
  assert.equal(game.getHazardState().id, 'test_acid');
  assert.equal(game.isHazardTelegraphing(), true, '10-dmg ticks are burst-grade, so the telegraph shows');
  step(game, 70);
  // Ticks at ~0.5 s and ~1.0 s: 2 x 10 x 1/20 = 1.0 hearts.
  assertHpNear(game.player.hp, PLAYER_HP - 1.0);
});
