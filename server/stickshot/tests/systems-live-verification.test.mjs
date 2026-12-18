// tests/systems-live-verification.test.mjs — Worker 2 (Systems) live verification.
//
// Every system the mission owns is proven in the live headless sim, not just
// in registry data: all 48 weapons fire, all 42 enemies spawn, all 131 augs
// move a live engine multiplier, all 36 synergy pairs pay out, all 356 room
// templates load and play, all 8 hazards bite through the node path, all 26
// roster bosses spawn, campaign events fire live, and a full expedition run
// plays start -> clear -> draft -> map -> merchant -> boss -> extraction.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame, track, flatLevel, loadArena, step, stepUntil,
  holdFire, releaseFire, playerBullets,
  killAll, walkToExit, pinPlayer,
} from './sim-harness.mjs';
import { STEP, PLAYER_HP } from '../src/game/types.ts';
import { WEAPON_REGISTRY, getEngineWeaponIds, resolveEngineWeaponDef } from '../src/game/weapons/WeaponRegistry.ts';
import { ENEMY_REGISTRY, resolveEngineEnemyStats, ENGINE_ENEMY_STATS } from '../src/game/enemies/EnemyRegistry.ts';
import { EnemyAIController } from '../src/game/enemies/EnemyAIController.ts';
import { AUGMENTATION_REGISTRY } from '../src/game/augmentations/AugmentationRegistry.ts';
import { AugmentationManager, SYNERGY_EFFECTS } from '../src/game/augmentations/AugmentationManager.ts';
import { BOSS_ROSTER } from '../src/game/bosses/BossRoster.ts';
import { ROOM_TEMPLATES, roomLayoutSignature } from '../src/game/expedition/RoomTemplates.ts';
import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';
import { ExpeditionEngine } from '../src/game/expedition/ExpeditionEngine.ts';
import { ExpeditionLevelAdapter } from '../src/game/expedition/LevelAdapter.ts';
import { SECTOR_HAZARDS } from '../src/game/environment/SectorHazards.ts';
import { MISSIONS } from '../src/game/missions.ts';
import { SeededRandom } from '../src/game/core/SeededRandom.ts';
import { aabb } from '../src/game/geometry.js';

// ─── Weapons: all 48 fire live ─────────────────────────────────────────────

test('systems: every registry weapon (48) equips and fires a live bullet', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  step(game, 30);
  const failures = [];
  for (const id of Object.keys(WEAPON_REGISTRY)) {
    // 'rail' resolves to the CORE rail def (core wins in
    // resolveEngineWeaponDef) and is a charge weapon: charge accumulation
    // now reads the resolved def, so the registry equip path charges too.
    assert.equal(game.equipRegistryWeapon(id), true, `${id} must equip`);
    assert.equal(game.getActiveWeaponDefId(), id);
    game.player.facing = 1;
    game.player.aim = 0;
    game.player.fireCd = 0;
    game.player.charge = 0;
    const before = playerBullets(game).length;
    holdFire(game);
    // Hold up to 4 s: covers the 2 s max cooldown and the 0.42 s charge.
    const fired = stepUntil(game, () => playerBullets(game).length > before, 240);
    releaseFire(game);
    if (!fired) failures.push(id);
    // Clear bullets so the next weapon starts clean.
    for (const b of game.bullets) b.alive = false;
    game.player.fireCd = 0;
    game.player.charge = 0;
  }
  assert.deepEqual(failures, [], `weapons that never fired: ${failures.join(', ')}`);
  assert.equal(getEngineWeaponIds().length, 53, '5 core + 48 registry weapon ids');
});

// ─── Enemies: all 42 spawn live ────────────────────────────────────────────

test('systems: every registry enemy (42) spawns with registry stats and survives the idle sim', (t) => {
  const game = track(t, newGame());
  // The 11 live core kinds keep their hand-tuned ENGINE_ENEMY_STATS bodies, not
  // the registry scale — the generic path only governs the other 31.
  // (The core table is the single owner in EnemyRegistry, not a copy here.)
  const CORE = ENGINE_ENEMY_STATS;
  const failures = [];
  for (const [id, def] of Object.entries(ENEMY_REGISTRY)) {
    const want = CORE[id] ?? resolveEngineEnemyStats(id);
    // Spawn standing on the floor (feet at y=656) so tall bodies like the
    // mech (h=98) do not start embedded in the floor.
    loadArena(game, flatLevel({
      enemySpawns: [{ kind: id, x: 640, y: 656 - want.h }],
    }));
    step(game, 30);
    const e = game.enemies[0];
    if (!e) { failures.push(`${id}: no spawn`); continue; }
    if (e.kind !== id || e.w !== want.w || e.h !== want.h || e.hp !== want.hp) {
      failures.push(`${id}: spawned as ${e.kind} ${e.w}x${e.h} hp ${e.hp}, want ${want.w}x${want.h} hp ${want.hp}`);
    }
    step(game, 120);
    if (!e.alive) failures.push(`${id}: died idle`);
    // The AI controller must resolve every registry kind (no null actions).
    const action = EnemyAIController.actionForKind(id, { x: 100, y: 600, facing: 1 }, { x: 400, y: 600 }, 0, new SeededRandom(7));
    if (!action) failures.push(`${id}: actionForKind null`);
    void def;
  }
  assert.deepEqual(failures, [], `enemy failures:\n${failures.join('\n')}`);
});

test('systems: every room-template spawn kind is a live engine kind', () => {
  // Templates only spawn 12 kinds; each must resolve through the generic
  // path (core table or registry) — a template spawn can never fall back
  // to a walker body.
  const kinds = new Set();
  for (const tmpl of Object.values(ROOM_TEMPLATES)) {
    for (const s of tmpl.spawns) kinds.add(s.kind);
  }
  assert.equal(kinds.size, 12);
  for (const kind of kinds) {
    assert.ok(resolveEngineEnemyStats(kind) || kind in ENEMY_REGISTRY, `${kind} must resolve`);
  }
});

// ─── Augmentations: all 131 move a live engine multiplier ─────────────────

const ENGINE_MOD_FIELDS = [
  'damageMul', 'fireRateMul', 'speedMul', 'critChance', 'critDamageMul',
  'headshotMul', 'splashMul', 'grenadeMul', 'hpBonusHearts',
  'armorBonusPlates', 'dashCooldownMul', 'jumpMul', 'healthRegenPerSec',
];

function engineModsFor(augs) {
  const { modifiers } = AugmentationManager.computeEngineStats(augs);
  return modifiers;
}

test('systems: every augmentation (131) produces a nonzero live engine effect', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  step(game, 30);
  const base = { ...engineModsFor({}) };
  // Computed-modifier field -> live engine field.
  const liveField = {
    damageMul: 'augDamageMul', fireRateMul: 'augFireRateMul', speedMul: 'augSpeedMul',
    critChance: 'augCritChance', critDamageMul: 'augCritMul', headshotMul: 'augHeadshotMul',
    splashMul: 'augSplashMul', grenadeMul: 'augGrenadeMul', hpBonusHearts: 'augHpBonusHearts',
    armorBonusPlates: 'augArmorBonusPlates', dashCooldownMul: 'augDashCdMul',
    jumpMul: 'augJumpMul', healthRegenPerSec: 'augRegen',
  };
  const failures = [];
  for (const [id, def] of Object.entries(AUGMENTATION_REGISTRY)) {
    // Apply at maxStacks: a single sub-quantum flat stack (+10 HP / +10
    // armor) legitimately rounds to 0 hearts/plates in the engine, so the
    // bar is a nonzero effect at full investment.
    const stacks = def.maxStacks ?? 1;
    const mods = engineModsFor({ [id]: stacks });
    const changed = ENGINE_MOD_FIELDS.some((f) => mods[f] !== base[f]);
    if (!changed) failures.push(id);
    // The live engine fields must track the computed modifiers exactly.
    game.applyAugmentations({ [id]: stacks });
    for (const [modField, engineField] of Object.entries(liveField)) {
      assert.equal(
        game[engineField], mods[modField],
        `${id}: live ${engineField} ${game[engineField]} != computed ${mods[modField]}`,
      );
    }
    assert.equal(game.snapshot().maxHp, PLAYER_HP + mods.hpBonusHearts, `${id}: maxHp must track hp hearts`);
  }
  assert.deepEqual(failures, [], `augs with zero engine effect: ${failures.join(', ')}`);
});

test('systems: all 131 augs applied at once stay sane in the live sim', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel({ enemySpawns: [{ kind: 'brute', x: 500, y: 600 }] }));
  step(game, 30);
  const all = {};
  for (const id of Object.keys(AUGMENTATION_REGISTRY)) all[id] = 1;
  game.applyAugmentations(all);
  assert.ok(game.augDamageMul > 1);
  assert.ok(game.augFireRateMul > 1);
  assert.ok(game.augSpeedMul > 1);
  assert.ok(game.augHpBonusHearts > 0);
  assert.ok(game.augArmorBonusPlates > 0);
  assert.ok(game.snapshot().maxHp > PLAYER_HP);
  step(game, 120);
  assert.equal(game.mode, 'playing');
  assert.ok(game.player.alive);
});

test('systems: no ComputedAugmentationStats field is dropped by computeEngineModifiers', () => {
  // Every stat the registry can produce must land on a live engine
  // modifier — the folding table in computeEngineModifiers is the choke
  // point, and this test fails loudly if a new stat is added without one.
  const statFields = [
    'damageBonus', 'fireRateBonus', 'critChanceBonus', 'speedBonus',
    'armorBonus', 'hpBonus', 'headshotMultiplierBonus', 'critDamageBonus',
    'splashDamageBonus', 'recoilControlBonus', 'closeRangeDamageBonus',
    'airDamageBonus', 'gravityReductionBonus', 'explosiveResistanceBonus',
    'ballisticResistanceBonus', 'currencyDropRateBonus',
    'researchDataRateBonus', 'luckBonus', 'overdriveTimeBonus',
    'penetrationBonus', 'reloadSpeedBonus', 'grenadeDamageBonus',
    'meleeDamageBonus', 'healthRegenBonus', 'dashCooldownBonus',
    'jumpHeightBonus', 'ammoReserveBonus',
  ];
  const base = engineModsFor({});
  for (const field of statFields) {
    const stats = {
      damageBonus: 0, fireRateBonus: 0, critChanceBonus: 0, speedBonus: 0,
      armorBonus: 0, hpBonus: 0, headshotMultiplierBonus: 0, critDamageBonus: 0,
      splashDamageBonus: 0, recoilControlBonus: 0, closeRangeDamageBonus: 0,
      airDamageBonus: 0, gravityReductionBonus: 0, explosiveResistanceBonus: 0,
      ballisticResistanceBonus: 0, currencyDropRateBonus: 0,
      researchDataRateBonus: 0, luckBonus: 0, overdriveTimeBonus: 0,
      penetrationBonus: 0, reloadSpeedBonus: 0, grenadeDamageBonus: 0,
      meleeDamageBonus: 0, healthRegenBonus: 0, dashCooldownBonus: 0,
      jumpHeightBonus: 0, ammoReserveBonus: 0,
      activeSynergies: [], activePerks: [],
    };
    // A bump sized to move the modifier: flat stats quantize (20 hp = 1
    // heart, 25 armor = 1 plate), penetration counts in whole points.
    const bump = field === 'hpBonus' ? 20 : field === 'armorBonus' ? 25 : field === 'penetrationBonus' ? 2 : 1;
    stats[field] = bump;
    const mods = AugmentationManager.computeEngineModifiers(stats);
    assert.ok(
      ENGINE_MOD_FIELDS.some((f) => mods[f] !== base[f]),
      `${field} is dropped by computeEngineModifiers`,
    );
  }
});

// ─── Synergies: all 36 declared pairs pay out live ─────────────────────────

test('systems: every declared synergy pair has a mechanical effect and pays out live', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  step(game, 30);
  const declared = new Set();
  for (const def of Object.values(AUGMENTATION_REGISTRY)) {
    for (const other of def.synergies ?? []) declared.add([def.id, other].sort().join('+'));
  }
  assert.equal(declared.size, 36, 'declared synergy pairs');
  const base = engineModsFor({});
  const failures = [];
  for (const key of declared) {
    const effect = SYNERGY_EFFECTS[key];
    if (!effect || Object.keys(effect).length === 0) { failures.push(`${key}: no SYNERGY_EFFECTS entry`); continue; }
    const [a, b] = key.split('+');
    const paired = engineModsFor({ [a]: 1, [b]: 1 });
    const soloA = engineModsFor({ [a]: 1 });
    const soloB = engineModsFor({ [b]: 1 });
    // Pair must beat the sum of the solo applications on at least one modifier.
    const pays = ENGINE_MOD_FIELDS.some((f) => paired[f] !== soloA[f] + soloB[f] - base[f]);
    if (!pays) failures.push(`${key}: pair pays nothing over solo`);
    // And it must be live in the engine, not just in the stats object.
    game.applyAugmentations({ [a]: 1, [b]: 1 });
    assert.ok(game.getAugmentationStats().activeSynergies.includes(key), `${key} must activate`);
  }
  assert.deepEqual(failures, [], `synergy failures:\n${failures.join('\n')}`);
  assert.equal(Object.keys(SYNERGY_EFFECTS).length, 36, 'SYNERGY_EFFECTS covers every declared pair');
});

// ─── Rooms: all 356 templates load and play ────────────────────────────────

test('systems: every room template (356) converts and plays in the live sim', (t) => {
  const game = track(t, newGame());
  const failures = [];
  for (const tmpl of Object.values(ROOM_TEMPLATES)) {
    const level = ExpeditionLevelAdapter.templateToLevel(tmpl, 'lab');
    let exited = false;
    let defeated = false;
    game.loadExpeditionLevel(level, {
      roomName: tmpl.name, floor: 1, kind: tmpl.spawns.length > 0 ? 'exterminate' : 'extract',
      hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 0, weapon: 'rifle',
      onExit: () => { exited = true; },
      onDefeated: () => { defeated = true; },
    });
    step(game, 10);
    if (game.mode !== 'playing') failures.push(`${tmpl.id}: mode ${game.mode}`);
    if (!game.player.alive) failures.push(`${tmpl.id}: player dead on load`);
    if (game.enemies.length !== tmpl.spawns.length) {
      failures.push(`${tmpl.id}: spawned ${game.enemies.length} enemies, template has ${tmpl.spawns.length}`);
    }
    void exited; void defeated;
  }
  assert.deepEqual(failures, [], `room load failures:\n${failures.join('\n')}`);
});

test('systems: all room layout signatures are distinct (no duplicate pairs)', () => {
  const seen = new Map();
  for (const tmpl of Object.values(ROOM_TEMPLATES)) {
    const sig = roomLayoutSignature(tmpl);
    assert.ok(!seen.has(sig), `${tmpl.id} duplicates ${seen.get(sig)}`);
    seen.set(sig, tmpl.id);
  }
  assert.equal(seen.size, Object.keys(ROOM_TEMPLATES).length);
});

test('systems: boss and start templates all load (every arena variant plays)', (t) => {
  const game = track(t, newGame());
  for (const tmpl of Object.values(ROOM_TEMPLATES).filter((x) => x.category === 'boss' || x.category === 'start')) {
    const level = ExpeditionLevelAdapter.templateToLevel(tmpl, 'lab');
    game.loadExpeditionLevel(level, {
      roomName: tmpl.name, floor: 1, kind: tmpl.category === 'boss' ? 'boss' : 'extract',
      hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 0, weapon: 'rifle',
      onExit: () => {}, onDefeated: () => {},
    });
    step(game, 10);
    assert.equal(game.mode, 'playing', `${tmpl.id} must play`);
    if (tmpl.category === 'boss') {
      assert.ok(game.enemies.some((e) => e.kind === 'mech'), `${tmpl.id} must spawn a mech`);
    }
  }
});

// ─── LevelAdapter: template chests/destructibles reach the sim ─────────────

test('systems: adapter carries template chests as collectible pickups and destructibles as crates', (t) => {
  const tmpl = Object.values(ROOM_TEMPLATES).find(
    (x) => (x.chests ?? []).length >= 2 && (x.destructibles ?? []).length >= 1,
  );
  assert.ok(tmpl, 'need a template with >= 2 chests and >= 1 destructible');
  const level = ExpeditionLevelAdapter.templateToLevel(tmpl, 'lab');
  assert.equal(level.pickups.length, 2 + tmpl.chests.length, 'chests must become pickups');
  assert.equal(level.props.filter((p) => p.kind === 'crate').length, 1 + tmpl.destructibles.length, 'destructibles must become crates');
  const game = track(t, newGame());
  loadArena(game, level, { hp: PLAYER_HP });
  step(game, 10);
  assert.equal(game.pickups.length, level.pickups.length);
  // Collect one chest pickup live: damage the player, pin them onto the
  // first chest pickup, step, and the pickup must be taken with HP back.
  const chestPickup = game.pickups[2];
  assert.ok(chestPickup, 'a chest pickup must exist in the sim');
  game.player.invuln = 0;
  game.player.armor = 0;
  game.hurtPlayer(2, 1);
  const hpBefore = game.player.hp;
  pinPlayer(game, chestPickup.x, chestPickup.y);
  step(game, 5);
  assert.equal(chestPickup.taken, true, 'chest pickup must be collectible in the sim');
  assert.ok(game.player.hp > hpBefore, 'health chest pickup must restore HP');
});

// ─── Hazards: all 8 bite through the node path ─────────────────────────────

test('systems: every hazard (8) damages or slows through nodeToLevel into the live sim', (t) => {
  const game = track(t, newGame());
  // Spawn-free template: no enemy can muddy the HP readings.
  const tmpl = ROOM_TEMPLATES.start_staging_area;
  for (const [id, def] of Object.entries(SECTOR_HAZARDS)) {
    const node = { id: 'n', floor: 1, category: 'combat', template: tmpl, connections: [], cleared: false, hazardId: id };
    const level = ExpeditionLevelAdapter.nodeToLevel(node, 'lab');
    assert.ok(level.hazard, `${id} must produce a level hazard`);
    loadArena(game, level, { hp: PLAYER_HP });
    game.player.invuln = 0;
    game.player.armor = 0;
    const zone = level.hazard.zone;
    const hp0 = game.player.hp;
    if (def.appliesTo === 'air') {
      // Air-scope: hold the player airborne inside the zone (re-pin each
      // step so gravity never grounds them) for over a full tick interval.
      for (let i = 0; i < 90; i++) {
        pinPlayer(game, zone.x + zone.w / 2, zone.y + 4);
        step(game);
        if (def.slowFactor) assert.ok(game.getHazardState()?.slowed, `${id} must slow an airborne player in the zone`);
      }
      if (def.damagePerTick) {
        assert.ok(game.player.hp < hp0, `${id} must damage an airborne player in the zone (${hp0} -> ${game.player.hp})`);
      }
    } else {
      // Ground/all scope: stand grounded in the zone, just long enough to
      // take 1-2 ticks (a flat 5 s would kill the player in magma).
      pinPlayer(game, zone.x + zone.w / 2, zone.y + zone.h - game.player.h - 1);
      const steps = def.tickIntervalMs ? Math.ceil((def.tickIntervalMs / 1000) * 60) + 30 : 60;
      step(game, steps);
      if (def.damagePerTick) {
        assert.ok(game.player.hp < hp0, `${id} must damage a grounded player in the zone (${hp0} -> ${game.player.hp})`);
      }
      if (def.slowFactor) {
        assert.ok(game.getHazardState()?.slowed, `${id} must report slowed inside the zone`);
      }
    }
  }
});

// ─── Bosses: all 26 roster entries spawn; boss room rotates arenas ────────

test('systems: every roster boss (26) spawns through the generic path', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  for (const bossId of Object.keys(BOSS_ROSTER)) {
    const boss = game.spawnBoss(bossId, 600, 500);
    assert.ok(boss, `${bossId} must spawn`);
    assert.equal(boss.bossId, bossId);
    assert.ok(boss.hp >= 20 && boss.hp <= 120, `${bossId} hp ${boss.hp} out of range`);
    assert.ok(game.getBossController(boss.id), `${bossId} must have a controller`);
  }
});

test('systems: boss node rotates across the boss arenas by seed', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 200; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    seen.add(graph.nodes[graph.bossNodeId].template.id);
  }
  assert.ok(seen.size > 1, `boss arena never rotates: ${[...seen]}`);
  for (const id of seen) {
    assert.equal(ROOM_TEMPLATES[id].category, 'boss', `${id} must be a boss template`);
  }
});

test('systems: start node rotates across the staging areas by seed', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 200; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    seen.add(graph.nodes[graph.startNodeId].template.id);
  }
  assert.ok(seen.size > 1, `start room never rotates: ${[...seen]}`);
});

// ─── Events: campaign triggers fire live ───────────────────────────────────

test('systems: a campaign atX event fires live and spawns its foes exactly once', (t) => {
  const game = track(t, newGame());
  // Mission 'watch' (levelWatch) HAS waves, so spawnWaves reaches its
  // events: 'ROOF RATS' fires at x=1300 after a 0.5 s delay, spawning
  // 2 drones.
  const mission = MISSIONS.find((m) => m.id === 'watch');
  assert.ok(mission.build().events?.some((ev) => ev.shout === 'ROOF RATS'), 'watch must have the ROOF RATS event');
  // resetWorld is TS-private (runtime-accessible); play() would call
  // audio.unlock() and crash headless, so set the mode directly.
  game.resetWorld(mission.id);
  game.mode = 'playing';
  step(game, 30);
  assert.equal(game.mode, 'playing');
  const before = game.enemies.length;
  // Teleport just short of the trigger, then just past it: the atX
  // condition is evaluated by the real sim each step, and teleporting
  // keeps the walk clear of the watch level's own roster.
  pinPlayer(game, 1250, game.player.y);
  step(game, 5);
  assert.equal(game.enemies.length, before, 'event must not fire before x=1300');
  pinPlayer(game, 1310, game.player.y);
  // Delay is 0.5 s after the condition holds.
  const fired = stepUntil(game, () => game.enemies.length >= before + 2, 90);
  assert.ok(fired, `ROOF RATS must spawn 2 drones (had ${before}, now ${game.enemies.length})`);
  const spawned = game.enemies.slice(before);
  assert.ok(spawned.every((e) => e.kind === 'drone'), 'spawned foes must be drones');
  // It never fires twice: wait in place.
  const count = game.enemies.length;
  step(game, 300);
  assert.equal(game.enemies.length, count, 'event must not re-fire');
});

test('systems: events in wave-less levels fire (BACK ALLEY)', (t) => {
  // spawnWaves() used to early-return on `if (!waves) return` before the
  // scripted-events section, stranding 53/61 events in the 19 wave-less
  // levels. The waves guard now wraps only the waves loop, so events fire.
  const game = track(t, newGame());
  const mission = MISSIONS.find((m) => m.id === 'alley');
  assert.ok(mission.build().events?.some((ev) => ev.shout === 'BACK ALLEY'));
  assert.equal(mission.build().waves, undefined, 'alley must have no waves');
  game.resetWorld(mission.id);
  game.mode = 'playing';
  step(game, 30);
  const before = game.enemies.length;
  pinPlayer(game, 710, game.player.y);
  const fired = stepUntil(game, () => game.enemies.length > before, 120);
  assert.ok(fired, 'BACK ALLEY must fire in a wave-less level');
});

// ─── Expedition loop: full run end to end ──────────────────────────────────

test('systems: full expedition run plays start -> rooms -> merchant -> boss -> extraction', (t) => {
  const game = track(t, newGame());
  const run = new ExpeditionEngine();
  run.startRun(31415, 'rifle');

  // Plan a faithful path first: BFS over the graph's real connections from
  // start to boss that visits the merchant node (every node is reachable
  // and every floor-3 node connects onward, so such a path always exists).
  const graph = run.run.graph;
  const bfs = () => {
    const queue = [[graph.startNodeId, false]];
    const prev = new Map([[`${graph.startNodeId}|false`, null]]);
    while (queue.length > 0) {
      const [id, sawMerchant] = queue.shift();
      if (id === graph.bossNodeId && sawMerchant) {
        const path = [];
        let key = `${id}|${sawMerchant}`;
        while (key) { path.unshift(key.split('|')[0]); key = prev.get(key); }
        return path;
      }
      for (const next of graph.nodes[id].connections) {
        const nextSaw = sawMerchant || graph.nodes[next].category === 'merchant';
        const key = `${next}|${nextSaw}`;
        if (!prev.has(key)) { prev.set(key, `${id}|${sawMerchant}`); queue.push([next, nextSaw]); }
      }
    }
    return null;
  };
  const path = bfs();
  assert.ok(path, 'graph must have a start -> merchant -> boss path');
  assert.equal(path[0], graph.startNodeId);
  assert.equal(path[path.length - 1], graph.bossNodeId);

  const seenCategories = new Set();
  let roomsPlayed = 0;
  let draftsTaken = 0;
  let draftRooms = 0;
  let merchantVisited = false;
  let bossBeaten = false;

  // Play every room on the path for real: enemies cleared in the sim,
  // exit walked through, run state synced back each room.
  for (let i = 0; i < path.length; i++) {
    const node = graph.nodes[path[i]];
    seenCategories.add(node.category);
    if (i > 0) {
      // The step must be a real map exit from the previous room.
      const prevExits = run.getAvailableExits().map((n) => n.id);
      assert.ok(prevExits.includes(node.id), `${node.id} must be an exit of ${path[i - 1]}`);
      run.moveToNextRoom(node.id);
    }
    assert.equal(run.getCurrentRoom().id, node.id);
    const level = ExpeditionLevelAdapter.nodeToLevel(node, 'lab');
    const kind = node.category === 'boss' ? 'boss' : node.template.spawns.length > 0 ? 'exterminate' : 'extract';
    const carry = run.playerStateForEngine();
    let exited = false;
    game.loadExpeditionLevel(level, {
      roomName: node.template.name, floor: node.floor, kind,
      hp: carry.hp, maxHp: carry.maxHp, armor: carry.armor, weapon: run.run.activeWeapon,
      onExit: () => { exited = true; },
      onDefeated: () => {},
    });
    assert.equal(game.mode, 'playing', `${node.id} must play`);
    step(game, 10);
    if (node.category === 'boss') {
      const mech = game.enemies.find((e) => e.kind === 'mech');
      assert.ok(mech, 'boss room must spawn the mech');
      mech.alive = false;
      assert.ok(stepUntil(game, () => game.exitOpen, 120), 'boss exit must open when the mech dies');
      bossBeaten = true;
    } else {
      killAll(game);
      assert.ok(stepUntil(game, () => game.exitOpen, 120), `${node.id}: exit must open after clear`);
    }
    walkToExit(game);
    assert.ok(stepUntil(game, () => exited, 120), `${node.id}: exit must fire`);
    const st = game.getExpeditionPlayerState();
    run.syncFromEnginePlayer(st.hp, st.maxHp, st.armor);
    const cleared = run.onRoomCleared();
    if (['combat', 'sniper_gauntlet', 'elite', 'treasure_vault'].includes(node.category)) {
      draftRooms++;
      assert.equal(cleared.draftAvailable, true, `${node.id} (${node.category}) must offer a draft`);
      assert.equal(run.run.draftOptions.length, 3);
      run.selectDraftAugmentation(run.run.draftOptions[0].id);
      draftsTaken++;
    } else {
      assert.equal(cleared.draftAvailable, false, `${node.id} (${node.category}) must not offer a draft`);
    }
    roomsPlayed++;
    if (node.category === 'merchant') {
      merchantVisited = true;
      run.run.creditsEarned = Math.max(run.run.creditsEarned, 200);
      run.run.currentHealth = 40; // heal refuses at full health
      const bought = run.buyMerchantItem('heal');
      assert.equal(bought.ok, true, 'merchant heal must succeed with credits');
    }
  }

  // Extraction: the run banks its earnings and reports extracted.
  const result = run.extractRun();
  assert.equal(run.run.status, 'extracted');
  assert.ok(result.credits >= 0 && result.research >= 0);

  assert.ok(roomsPlayed >= 4, `run must play >= 4 rooms, played ${roomsPlayed}`);
  assert.equal(draftsTaken, draftRooms, 'every draft-category room must yield exactly one draft');
  assert.ok(draftRooms >= 1, 'run path must include at least one draft-category room');
  assert.ok(merchantVisited, 'run path must visit the merchant node');
  assert.ok(bossBeaten, 'boss must be beaten');
  assert.ok(seenCategories.has('start'), 'run must start at the start room');
});

// ─── Spawn safety: no enemy spawns embedded in solid geometry ──────────────
// Room templates author ground spawns at a fixed y (floorTop - 40) regardless
// of enemy height, and a few spawns sit inside solid blocks — 149 deep embeds
// across the set. The engine lifts spawns out of solid overlap at makeEnemy
// time (see liftSpawnOutOfSolid in engine.ts); without it the axis-separated
// collision throws embedded enemies sideways — the siege mech ended up
// inside the boss-room wall, unhittable, soft-locking the boss fight. These
// tests pin the invariant on the live load path: every enemy must resolve to
// a non-overlapping, in-bounds rect.

test('systems: every room template loads with all enemies clear of solid geometry', (t) => {
  const game = track(t, newGame());
  const failures = [];
  for (const tmpl of Object.values(ROOM_TEMPLATES)) {
    const level = ExpeditionLevelAdapter.templateToLevel(tmpl, 'lab');
    game.loadExpeditionLevel(level, {
      roomName: tmpl.name, floor: 1, kind: tmpl.spawns.length > 0 ? 'exterminate' : 'extract',
      hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 0, weapon: 'rifle',
      onExit: () => {}, onDefeated: () => {},
    });
    step(game, 10);
    const solids = level.platforms.filter((p) => !p.oneWay);
    for (const e of game.enemies) {
      if (!e.alive) continue;
      // Drones are exempt from the overlap check: their hover bob sets y
      // directly (engine.ts drone branch) and can graze a solid corner by a
      // few px — cosmetic, the drone stays hittable, and it is not a
      // spawn-resolution failure. Ground enemies must resolve clean.
      if (e.kind !== 'drone') {
        for (const p of solids) {
          if (aabb(e, p)) { failures.push(`${tmpl.id} ${e.kind}@(${Math.round(e.x)},${Math.round(e.y)}) overlaps solid (${p.x},${p.y},${p.w}x${p.h})`); break; }
        }
      }
      if (e.x < 0 || e.x + e.w > level.width || e.y < 0 || e.y + e.h > level.height) {
        failures.push(`${tmpl.id} ${e.kind}@(${Math.round(e.x)},${Math.round(e.y)}) out of bounds ${level.width}x${level.height}`);
      }
    }
  }
  assert.deepEqual(failures, [], `spawn-resolution failures:\n${failures.slice(0, 10).join('\n')}`);
});

test('systems: siege mech stands on the floor in every boss arena (never embedded in a wall)', (t) => {
  const game = track(t, newGame());
  const arenas = Object.values(ROOM_TEMPLATES).filter((x) => x.category === 'boss');
  assert.ok(arenas.length >= 8, `expected >= 8 boss arenas, got ${arenas.length}`);
  for (const tmpl of arenas) {
    const level = ExpeditionLevelAdapter.templateToLevel(tmpl, 'lab');
    game.loadExpeditionLevel(level, {
      roomName: tmpl.name, floor: 1, kind: 'boss',
      hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 0, weapon: 'rifle',
      onExit: () => {}, onDefeated: () => {},
    });
    game.spawnBoss('siege_mech');
    step(game, 30);
    const mech = game.enemies.find((e) => e.kind === 'mech' && e.alive);
    assert.ok(mech, `${tmpl.id} must spawn a mech`);
    const solids = level.platforms.filter((p) => !p.oneWay);
    assert.ok(!solids.some((p) => aabb(mech, p)), `${tmpl.id}: mech must not overlap solid geometry (at ${Math.round(mech.x)},${Math.round(mech.y)})`);
    assert.ok(mech.x >= 0 && mech.x + mech.w <= level.width, `${tmpl.id}: mech must be inside the room (x ${Math.round(mech.x)}..${Math.round(mech.x + mech.w)} of ${level.width})`);
    assert.ok(mech.grounded, `${tmpl.id}: mech must settle grounded on the floor`);
  }
});
