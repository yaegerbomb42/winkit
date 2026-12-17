// tests/engine-registry-wiring.test.mjs — Wave 0.4: the live engine resolves
// weapons / enemies / augmentations through the registries, drives generic
// enemies with EnemyAIController (seeded), spawns roster bosses generically,
// and reports kills through GameEngineFacade. Includes the draw-layer
// hazard visuals + HUD banner.

import test from 'node:test';
import assert from 'node:assert/strict';

import './helpers/engine-harness.mjs';
import { newGame, makeLevel, makeCtx, loadRoom, stepN, stepUntil, walkRight } from './helpers/engine-harness.mjs';

const { StickshotGame } = await import('../src/game/engine.ts');
const { STEP, WEAPONS, PLAYER_HP } = await import('../src/game/types.ts');
const { WEAPON_REGISTRY, resolveEngineWeaponDef, getEngineWeaponIds } = await import('../src/game/weapons/WeaponRegistry.ts');
const { ENEMY_REGISTRY, resolveEngineEnemyStats, scaleRegistryEnemy } = await import('../src/game/enemies/EnemyRegistry.ts');
const { EnemyAIController } = await import('../src/game/enemies/EnemyAIController.ts');
const { AugmentationManager } = await import('../src/game/augmentations/AugmentationManager.ts');
const { GameEngineFacade } = await import('../src/game/GameEngineFacade.ts');
const { EventBus } = await import('../src/game/core/EventBus.ts');
const { SECTOR_HAZARDS } = await import('../src/game/environment/SectorHazards.ts');
const { drawHazard, drawHud } = await import('../src/game/draw.ts');
const { BOSS_ROSTER } = await import('../src/game/bosses/BossRoster.ts');
const { SeededRandom } = await import('../src/game/core/SeededRandom.ts');

// ─── Weapon resolution ─────────────────────────────────────────────────────

test('weapons: the 5 live core weapons resolve to the exact WEAPONS entries', () => {
  for (const id of ['rifle', 'shotgun', 'smg', 'rail', 'grenade']) {
    assert.strictEqual(resolveEngineWeaponDef(id), WEAPONS[id], `${id} must resolve verbatim`);
  }
});

test('weapons: registry weapons scale to engine units with distinct mechanics', () => {
  const burst = resolveEngineWeaponDef('burst_rifle');
  assert.ok(burst);
  assert.equal(burst.cooldown, 1 / 6.0);
  assert.equal(burst.dmg, Math.round(26 / 9));
  assert.equal(burst.speed, 1000);

  const mortar = resolveEngineWeaponDef('cluster_mortar');
  assert.ok(mortar);
  assert.ok(mortar.blast > 0, 'splash registry weapon must keep a blast');
  assert.ok(mortar.fuse > 0, 'blast weapon must keep a fuse');

  const disc = resolveEngineWeaponDef('ricochet_disc');
  assert.ok(disc);
  assert.ok(disc.bounces > 0, 'bounce registry weapon must keep ricochets');

  const scatter = resolveEngineWeaponDef('particle_scatter');
  assert.ok(scatter);
  assert.ok(scatter.pellets > 1, 'scatter weapon must keep pellets');

  assert.equal(resolveEngineWeaponDef('not_a_weapon'), undefined);
  assert.ok(getEngineWeaponIds().includes('black_hole_cannon'));
  assert.ok(getEngineWeaponIds().includes('rifle'));
});

test('weapons: a registry weapon can be equipped and fired by the engine', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel({
    enemySpawns: [{ kind: 'brute', x: 320, y: 600 }],
  }), { runSeed: 42 });
  stepN(game, STEP, 30);
  assert.equal(game.equipRegistryWeapon('not_a_weapon'), false);
  assert.equal(game.equipRegistryWeapon('particle_scatter'), true);
  assert.equal(game.getActiveWeaponDefId(), 'particle_scatter');
  const brute = game.enemies[0];
  const hpBefore = brute.hp;
  // Aim right at the brute and hold fire: scatter pellets must connect.
  game.player.facing = 1;
  game.input.touchFire = true;
  assert.ok(stepUntil(game, STEP, () => brute.hp < hpBefore || !brute.alive, 180), 'scatter fire should damage the brute');
  game.input.touchFire = false;
  game.destroy();
});

// ─── Enemy resolution ──────────────────────────────────────────────────────

test('enemies: registry entries scale to engine units', () => {
  // grenadier: hp 60, armor 20, silhouette 18x36.
  const g = resolveEngineEnemyStats('grenadier');
  assert.deepEqual(g, { w: 18, h: 36, hp: 3, score: 130, mass: 1 });
  assert.equal(resolveEngineEnemyStats('not_an_enemy'), undefined);
  const elite = scaleRegistryEnemy(ENEMY_REGISTRY.armored_commander);
  assert.ok(elite.mass >= 3, 'elite category must be heavy');
  assert.ok(elite.hp >= 1);
});

test('enemies: a registry kind spawns with registry stats and AI steering', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel({
    enemySpawns: [{ kind: 'grenadier', x: 500, y: 600 }],
  }), { runSeed: 42 });
  const e = game.enemies[0];
  assert.equal(e.kind, 'grenadier');
  assert.equal(e.w, 18);
  assert.equal(e.h, 36);
  assert.equal(e.hp, 3);
  const x0 = e.x;
  stepN(game, STEP, 120);
  assert.ok(e.alive, 'grenadier should survive idle sim');
  assert.notEqual(e.x, x0, 'AI steering should move the grenadier');
  game.destroy();
});

test('enemies: the 11 live kinds keep their hand-tuned core stats', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel({
    enemySpawns: [
      { kind: 'walker', x: 300, y: 600 },
      { kind: 'brute', x: 500, y: 600 },
      { kind: 'mech', x: 800, y: 560 },
    ],
  }), { runSeed: 42 });
  const byKind = Object.fromEntries(game.enemies.map((e) => [e.kind, e]));
  assert.equal(byKind.walker.hp, 2);
  assert.equal(byKind.walker.w, 18);
  assert.equal(byKind.brute.hp, 10);
  assert.equal(byKind.mech.hp, 64);
  game.destroy();
});

// ─── EnemyAIController (seeded) ────────────────────────────────────────────

test('ai: computeAction is deterministic with an injected seeded RNG', () => {
  const def = ENEMY_REGISTRY.jumper;
  const enemyPos = { x: 100, y: 600, facing: 1 };
  const playerPos = { x: 190, y: 600 };
  // Two fresh RNGs with the same seed must agree on every draw.
  function run() {
    const rng = new SeededRandom(1234);
    return [
      EnemyAIController.computeAction(def, enemyPos, playerPos, 0, rng),
      EnemyAIController.computeAction(def, enemyPos, playerPos, 0, rng),
    ];
  }
  assert.deepEqual(run(), run());
  // And a different seed can diverge on the flank draw.
  const other = new SeededRandom(987);
  const a = EnemyAIController.computeAction(def, enemyPos, playerPos, 0, new SeededRandom(1234));
  const b = EnemyAIController.computeAction(def, enemyPos, playerPos, 0, other);
  assert.ok(a && b, 'both seeds must produce an action');
});

test('ai: actionForKind resolves a registry kind, null for unknown kinds', () => {
  const action = EnemyAIController.actionForKind(
    'grenadier',
    { x: 100, y: 600, facing: 1 },
    { x: 400, y: 600 },
    0,
    new SeededRandom(7),
  );
  assert.ok(action);
  assert.equal(action.state, 'alert');
  assert.equal(action.moveDir, 1);
  assert.equal(EnemyAIController.actionForKind('not_an_enemy', { x: 0, y: 0, facing: 1 }, { x: 0, y: 0 }, 0, new SeededRandom(7)), null);
});

// ─── Augmentations ─────────────────────────────────────────────────────────

test('augs: engine modifiers map computed stats to sim multipliers', () => {
  const stats = AugmentationManager.computeStats({ hollow_point_drill: 2, vitality_infusion: 1 });
  const mods = AugmentationManager.computeEngineModifiers(stats);
  assert.ok(Math.abs(mods.damageMul - 1.3) < 1e-9, `damageMul ${mods.damageMul}`);
  assert.equal(mods.hpBonusHearts, 2, '50 hp bonus = 2 hearts');
  const plain = AugmentationManager.computeEngineModifiers(
    AugmentationManager.computeStats({}),
  );
  assert.equal(plain.damageMul, 1);
  assert.equal(plain.speedMul, 1);
  assert.equal(plain.hpBonusHearts, 0);
});

test('augs: damage augments raise bullet damage in the live sim', () => {
  const mkGame = (augs) => {
    const game = newGame(StickshotGame, 42);
    loadRoom(game, makeLevel({
      enemySpawns: [{ kind: 'brute', x: 500, y: 600 }],
    }), { runSeed: 42, augmentations: augs });
    stepN(game, STEP, 30);
    return game;
  };
  const shootOnce = (game) => {
    const brute = game.enemies[0];
    game.player.facing = 1;
    game.player.aim = 0;
    game.input.touchFire = true;
    stepUntil(game, STEP, () => brute.hp < 10 || !brute.alive, 90);
    game.input.touchFire = false;
    return brute.hp;
  };
  const base = mkGame(undefined);
  const baseHp = shootOnce(base);
  base.destroy();
  // hollow_point_drill x2 = +30% damage: rifle 3 -> 3.9 per hit.
  const buffed = mkGame({ hollow_point_drill: 2 });
  const buffedHp = shootOnce(buffed);
  buffed.destroy();
  assert.ok(baseHp < 10 && buffedHp < 10, 'both runs must land a hit');
  assert.ok(buffedHp < baseHp, `buffed brute hp ${buffedHp} should be lower than base ${baseHp}`);
});

test('augs: speed augments raise run speed, HP augments raise max hearts', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel(), { runSeed: 42 });
  stepN(game, STEP, 30);
  const dry = walkRight(game, STEP, 60);
  game.applyAugmentations({ kinetic_momentum: 2 });
  assert.equal(game.getAugmentIds().length, 1);
  const fast = walkRight(game, STEP, 60);
  assert.ok(fast > dry * 1.15, `speed-aug walk ${fast} should beat dry ${dry}`);
  game.applyAugmentations({ vitality_infusion: 1 });
  assert.equal(game.snapshot().maxHp, PLAYER_HP + 2);
  assert.equal(game.getExpeditionPlayerState().maxHp, PLAYER_HP + 2);
  game.destroy();
});

// ─── Boss spawning ─────────────────────────────────────────────────────────

test('boss: spawnBoss resolves any roster entry generically', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel(), { runSeed: 42 });
  const boss = game.spawnBoss('reactor_guardian', 600, 500);
  assert.ok(boss);
  assert.equal(boss.kind, 'mech');
  assert.equal(boss.bossId, 'reactor_guardian');
  assert.equal(boss.bossName, 'REACTOR CORE GUARDIAN');
  // Roster maxHp 1500 -> 75 hearts.
  assert.equal(boss.hp, 75);
  assert.ok(game.getBossController(boss.id));
  assert.equal(game.getBossController(boss.id).name, 'Reactor Core Guardian');
  assert.equal(game.spawnBoss('not_a_boss'), null);
  game.destroy();
});

test('boss: spawnBoss is idempotent and siege_mech keeps live balance', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel({
    enemySpawns: [{ kind: 'mech', x: 800, y: 560 }],
  }), { runSeed: 42 });
  const first = game.spawnBoss('siege_mech');
  assert.ok(first);
  assert.equal(first.hp, 64, 'siege_mech keeps its hand-tuned 64 hp');
  assert.equal(game.enemies.filter((e) => e.kind === 'mech').length, 1, 'must not double-spawn the mech');
  const again = game.spawnBoss('siege_mech');
  assert.strictEqual(again, first);
  assert.equal(first.bossId, 'siege_mech');
  game.destroy();
});

test('boss: every roster entry is spawnable (future entries included)', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel(), { runSeed: 42 });
  for (const bossId of Object.keys(BOSS_ROSTER)) {
    const boss = game.spawnBoss(bossId, 600, 500);
    assert.ok(boss, `${bossId} should spawn`);
    assert.equal(boss.bossId, bossId);
    assert.ok(boss.hp >= 20 && boss.hp <= 120, `${bossId} hp ${boss.hp} out of range`);
  }
  game.destroy();
});

test('boss: killing a roster boss reports through the facade sink', () => {
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel(), { runSeed: 42 });
  const seen = [];
  game.attachFacade({
    handlePlayerKill: (d) => seen.push(['kill', d.enemyKind]),
    handleBossDefeat: (id) => seen.push(['boss', id]),
    handleRoomClear: () => {},
  });
  const boss = game.spawnBoss('warden', 600, 500);
  game.killEnemy(boss, true);
  assert.ok(seen.some(([t, id]) => t === 'boss' && id === 'warden'), `boss defeat not reported: ${JSON.stringify(seen)}`);
  assert.ok(seen.some(([t, k]) => t === 'kill' && k === 'mech'), 'kill should also be reported');
  game.destroy();
});

// ─── Facade ────────────────────────────────────────────────────────────────

test('facade: kill events emit on the bus and feed progression', () => {
  const facade = new GameEngineFacade();
  const kills = [];
  const off = EventBus.on('player:kill', (d) => kills.push(d));
  facade.handlePlayerKill({ enemyKind: 'walker', isHeadshot: true, weaponId: 'rifle', x: 10, y: 20 });
  assert.equal(kills.length, 1);
  assert.equal(kills[0].enemyKind, 'walker');
  assert.equal(kills[0].isHeadshot, true);
  const summary = facade.getProgressionSummary();
  assert.ok(summary.kills >= 1);
  assert.ok(summary.headshots >= 1);
  off();
  const bossEvents = [];
  const off2 = EventBus.on('boss:defeat', (d) => bossEvents.push(d));
  facade.handleBossDefeat('cryo_titan');
  assert.equal(bossEvents.length, 1);
  assert.equal(bossEvents[0].bossId, 'cryo_titan');
  off2();
});

test('facade: applyRunAugmentations drives the engine', () => {
  const facade = new GameEngineFacade();
  const game = newGame(StickshotGame, 42);
  loadRoom(game, makeLevel(), { runSeed: 42 });
  facade.applyRunAugmentations(game, { vitality_infusion: 1 });
  assert.equal(game.snapshot().maxHp, PLAYER_HP + 2);
  game.destroy();
});

// ─── Draw: hazard visuals + HUD banner ─────────────────────────────────────

function recordingCtx() {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop() {} });
        }
        if (prop === '__calls') return calls;
        return (...args) => { calls.push([prop, ...args]); };
      },
      set() { return true; },
    },
  );
  return { ctx, calls };
}

test('draw: drawHazard renders every registered hazard kind and the surge telegraph', () => {
  const cam = { x: 0, y: 0, w: 1280, h: 720 };
  const zone = { x: 100, y: 600, w: 400, h: 60 };
  // Every hazard in the registry — including the 5 Wave-1 additions —
  // must render through the generic draw path with no per-id draw code.
  for (const [id, def] of Object.entries(SECTOR_HAZARDS)) {
    const { ctx, calls } = recordingCtx();
    drawHazard(ctx, cam, def, zone, 1.5, false);
    assert.ok(calls.length > 0, `${id} should draw something`);
  }
  const { ctx, calls } = recordingCtx();
  drawHazard(ctx, cam, SECTOR_HAZARDS.arc_surge, zone, 1.5, true);
  const texts = calls.filter(([m]) => m === 'fillText').map(([, ...a]) => String(a[0]));
  assert.ok(texts.some((s) => s.includes('SURGE INCOMING')), `telegraph text missing: ${texts}`);
});

test('draw: drawHazard has a generic fallback for future hazards', () => {
  const cam = { x: 0, y: 0, w: 1280, h: 720 };
  const { ctx, calls } = recordingCtx();
  drawHazard(ctx, cam, {
    id: 'magma_floor', name: 'Magma Floor', description: '',
    damagePerTick: 6, tickIntervalMs: 1000, appliesTo: 'ground',
  }, { x: 100, y: 600, w: 400, h: 60 }, 1.5, false);
  assert.ok(calls.length > 0, 'unknown hazards must still render a zone');
});

test('draw: drawHud shows the hazard banner', () => {
  const { ctx, calls } = recordingCtx();
  drawHud(ctx, 1280, 720, {
    weapon: 'rifle', charge: 0, chargeNeed: false, flash: 0, dashReady: true,
    hasBoss: false, bossName: '', bossHp: 0, bossMax: 1, bossPhase: 0, bossShield: false,
    hasCore: false, coreHp: 0, coreMax: 1, slowmo: 0, coop: false,
    hazardName: 'Toxic Sludge', hazardTelegraph: false, hazardSlowed: false,
  });
  const texts = calls.filter(([m]) => m === 'fillText').map(([, ...a]) => String(a[0]));
  assert.ok(texts.some((s) => s.toUpperCase().includes('TOXIC SLUDGE')), `banner missing: ${texts}`);
  const { ctx: ctx2, calls: calls2 } = recordingCtx();
  drawHud(ctx2, 1280, 720, {
    weapon: 'rifle', charge: 0, chargeNeed: false, flash: 0, dashReady: true,
    hasBoss: false, bossName: '', bossHp: 0, bossMax: 1, bossPhase: 0, bossShield: false,
    hasCore: false, coreHp: 0, coreMax: 1, slowmo: 0, coop: false,
    hazardName: 'Arc Surge', hazardTelegraph: true, hazardSlowed: false,
  });
  const texts2 = calls2.filter(([m]) => m === 'fillText').map(([, ...a]) => String(a[0]));
  assert.ok(texts2.some((s) => s.includes('SURGE INCOMING')), `telegraph banner missing: ${texts2}`);
});
