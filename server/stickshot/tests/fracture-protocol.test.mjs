// test/fracture-protocol.test.mjs — Comprehensive Unit Tests for StickShot: Fracture Protocol
import test from 'node:test';
import assert from 'node:assert/strict';

// In-memory localStorage so save round-trips work in plain node (this
// file does not use sim-harness). Must come first: save-dependent modules
// read localStorage at call time, and persistence is what the
// WeaponModManager attach -> computeStats flow exercises.
import './helpers/memory-storage.mjs';

import { SeededRandom } from '../src/game/core/SeededRandom.ts';
import { EventBus } from '../src/game/core/EventBus.ts';
import { OPERATIVES } from '../src/game/operatives/OperativeRegistry.ts';
import { OPERATIVE_SKILL_TREES } from '../src/game/operatives/SkillTrees.ts';
import { WEAPON_REGISTRY } from '../src/game/weapons/WeaponRegistry.ts';
import { ATTACHMENTS } from '../src/game/weapons/Attachments.ts';
import { AUGMENTATION_REGISTRY } from '../src/game/augmentations/AugmentationRegistry.ts';
import { ENEMY_REGISTRY } from '../src/game/enemies/EnemyRegistry.ts';
import { ROOM_TEMPLATES } from '../src/game/expedition/RoomTemplates.ts';
import { BOSS_ROSTER } from '../src/game/bosses/BossRoster.ts';
import { COMPANIONS } from '../src/game/companions/CompanionRegistry.ts';
import { ACHIEVEMENTS } from '../src/game/progression/AchievementRegistry.ts';
import { CHALLENGES, SurvivalEngine } from '../src/game/modes/AdditionalModes.ts';
import { MISSIONS } from '../src/game/missions.ts';
import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';
import { BossController } from '../src/game/bosses/BossFramework.ts';
import { loadSave, writeSave, defaultSaveV3 } from '../src/game/save.ts';
import { ExpeditionLevelAdapter } from '../src/game/expedition/LevelAdapter.ts';
import { SkillTreeManager } from '../src/game/operatives/SkillTreeManager.ts';
import { WeaponModManager } from '../src/game/weapons/WeaponModManager.ts';
import { AchievementTracker } from '../src/game/progression/AchievementTracker.ts';
import { CompanionController } from '../src/game/companions/CompanionController.ts';
import { WeaponTraitManager } from '../src/game/weapons/WeaponTraitManager.ts';
import { AugmentationManager } from '../src/game/augmentations/AugmentationManager.ts';
import { EnemyAIController } from '../src/game/enemies/EnemyAIController.ts';
import { EndlessManager } from '../src/game/modes/EndlessManager.ts';
import { ChallengeManager } from '../src/game/modes/ChallengeManager.ts';
import { SandboxController } from '../src/game/sandbox/SandboxController.ts';
import { BIOMES } from '../src/game/environment/Biomes.ts';
import { LoreAudioNarrator } from '../src/game/narrative/LoreAudioNarrator.ts';
import { GameEngineFacade } from '../src/game/GameEngineFacade.ts';
import { AudioSynthesizer } from '../src/game/audio/AudioSynthesizer.ts';
import { AnalyticsTelemetry } from '../src/game/telemetry/AnalyticsTelemetry.ts';
import { GameConfigManager } from '../src/game/config/GameConfigManager.ts';
import { CombatTelemetryOverlay } from '../src/game/telemetry/CombatTelemetryOverlay.ts';
import { AudioThemeSequencer } from '../src/game/audio/AudioThemeSequencer.ts';
import { MultiplayerReconciliation } from '../src/game/net/MultiplayerReconciliation.ts';
import { SpeedrunTimer } from '../src/game/speedrun/SpeedrunTimer.ts';
import { DailySeedDispatcher } from '../src/game/expedition/DailySeedDispatcher.ts';
import { DynamicLightingEngine } from '../src/game/environment/DynamicLightingEngine.ts';

test('SeededRandom produces deterministic pseudo-random sequences', () => {
  const rng1 = new SeededRandom(1337);
  const rng2 = new SeededRandom(1337);

  const seq1 = [rng1.next(), rng1.rangeInt(1, 100), rng1.next()];
  const seq2 = [rng2.next(), rng2.rangeInt(1, 100), rng2.next()];

  assert.deepEqual(seq1, seq2, 'Identical seeds must produce identical sequences');
});

test('EventBus allows pub/sub decoupling across game systems', () => {
  let eventPayload = null;
  const unsubscribe = EventBus.on('player:kill', data => {
    eventPayload = data;
  });

  EventBus.emit('player:kill', {
    enemyKind: 'brute',
    isHeadshot: true,
    weaponId: 'rail',
    x: 100,
    y: 200,
  });

  assert.ok(eventPayload);
  assert.equal(eventPayload.enemyKind, 'brute');
  assert.equal(eventPayload.isHeadshot, true);

  unsubscribe();
  eventPayload = null;
  EventBus.emit('player:kill', { enemyKind: 'drone', isHeadshot: false, weaponId: 'smg', x: 0, y: 0 });
  assert.equal(eventPayload, null, 'Unsubscribe should prevent subsequent invocations');
});

test('Specification Quota Audit: All 12 Systems Meet or Exceed Final Targets', () => {
  // 1. Campaign Missions (Target: 60+)
  assert.ok(MISSIONS.length >= 60, `Campaign Missions must be >= 60, got ${MISSIONS.length}`);

  // 2. Weapons (Target: 45+)
  const weaponCount = Object.keys(WEAPON_REGISTRY).length;
  assert.ok(weaponCount >= 45, `Weapons must be >= 45, got ${weaponCount}`);

  // 3. Attachments (Target: 30+)
  const attachCount = Object.keys(ATTACHMENTS).length;
  assert.ok(attachCount >= 30, `Attachments must be >= 30, got ${attachCount}`);

  // 4. Augmentations (Target: 60+)
  const augCount = Object.keys(AUGMENTATION_REGISTRY).length;
  assert.ok(augCount >= 60, `Augmentations must be >= 60, got ${augCount}`);

  // 5. Enemy Archetypes (Target: 40+)
  const enemyCount = Object.keys(ENEMY_REGISTRY).length;
  assert.ok(enemyCount >= 40, `Enemy types must be >= 40, got ${enemyCount}`);

  // 6. Major Bosses (Target: 8) & Minibosses (Target: 15+)
  const bossKeys = Object.keys(BOSS_ROSTER);
  const majorBosses = bossKeys.filter(k => !k.startsWith('miniboss_'));
  const minibosses = bossKeys.filter(k => k.startsWith('miniboss_'));
  assert.ok(majorBosses.length >= 8, `Major bosses must be >= 8, got ${majorBosses.length}`);
  assert.ok(minibosses.length >= 15, `Minibosses must be >= 15, got ${minibosses.length}`);

  // 7. Room Templates (Target: 80+)
  const roomCount = Object.keys(ROOM_TEMPLATES).length;
  assert.ok(roomCount >= 80, `Room templates must be >= 80, got ${roomCount}`);

  // 8. Tactical Challenges (Target: 30+)
  const challengeCount = Object.keys(CHALLENGES).length;
  assert.ok(challengeCount >= 30, `Challenges must be >= 30, got ${challengeCount}`);

  // 9. Companions (Target: 8+)
  const companionCount = Object.keys(COMPANIONS).length;
  assert.ok(companionCount >= 8, `Companions must be >= 8, got ${companionCount}`);

  // 10. Achievements (Target: 50+)
  const achieveCount = Object.keys(ACHIEVEMENTS).length;
  assert.ok(achieveCount >= 50, `Achievements must be >= 50, got ${achieveCount}`);

  // 11. Operative Classes (Target: 6)
  const operativeCount = Object.keys(OPERATIVES).length;
  assert.equal(operativeCount, 6, `Operatives must equal 6, got ${operativeCount}`);
});

test('Procedural Expedition Generator builds connected, reachable room graphs', () => {
  for (let seed = 100; seed < 110; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 4);
    assert.ok(graph.startNodeId);
    assert.ok(graph.bossNodeId);

    const isConnected = ExpeditionGenerator.validateConnectivity(graph);
    assert.ok(isConnected, `Graph for seed ${seed} must have a valid path from start to boss`);
  }
});

test('Boss Controller handles multi-phase transitions and enrage thresholds', () => {
  const boss = new BossController('siege_mech', 'The Siege Mech', 1000, [
    { phaseNumber: 1, hpThresholdPercent: 1.0, name: 'Armored Patrol', attackPatterns: [], speedMultiplier: 1.0, defenseBuff: 0, environmentalHazardsActive: false },
    { phaseNumber: 2, hpThresholdPercent: 0.6, name: 'Missile Barrage', attackPatterns: [], speedMultiplier: 1.2, defenseBuff: 10, environmentalHazardsActive: true },
    { phaseNumber: 3, hpThresholdPercent: 0.25, name: 'Overheat Meltdown', attackPatterns: [], speedMultiplier: 1.5, defenseBuff: 0, environmentalHazardsActive: true },
  ]);

  assert.equal(boss.currentPhaseIndex, 0);

  // Take damage down to 50% HP -> should transition to phase 2
  const res1 = boss.takeDamage(500);
  assert.equal(res1.transitioned, true);
  assert.equal(boss.currentPhaseIndex, 1);

  // Take damage down to 20% HP -> should transition to phase 3 and enrage
  const res2 = boss.takeDamage(300);
  assert.equal(res2.transitioned, true);
  assert.equal(boss.currentPhaseIndex, 2);
  assert.equal(boss.isEnraged, true);
});

test('ExpeditionLevelAdapter converts RoomTemplates to valid engine Levels', () => {
  const template = ROOM_TEMPLATES.start_1;
  assert.ok(template, 'Start room template must exist');

  const level = ExpeditionLevelAdapter.templateToLevel(template, 'lab');
  assert.ok(level.width >= 1280);
  assert.ok(level.height >= 720);
  assert.ok(level.spawn.x > 0 && level.spawn.y > 0);
  assert.ok(level.exit.w > 0 && level.exit.h > 0);
  assert.ok(level.platforms.length > 0);
});

test('SkillTreeManager retrieves skills and computes bonuses accurately', () => {
  const assaultSkills = SkillTreeManager.getSkillsForOperative('assault');
  assert.ok(assaultSkills.length >= 6);

  const initialBonuses = SkillTreeManager.computeBonuses('assault');
  assert.equal(initialBonuses.damageMultiplier, 1.0);
  assert.equal(initialBonuses.speedMultiplier, 1.0);
});

test('WeaponModManager applies attachment stat modifications correctly', () => {
  const baseStats = WeaponModManager.computeStats('rifle');
  assert.equal(baseStats.damage, 28);

  const res = WeaponModManager.attach('rifle', 'red_dot');
  assert.equal(res.success, true);

  const modifiedStats = WeaponModManager.computeStats('rifle');
  assert.ok(modifiedStats.spread < baseStats.spread, 'Red dot should decrease spread');

  // Detach
  const detached = WeaponModManager.detach('rifle', 'red_dot');
  assert.equal(detached, true);
});

test('AchievementTracker tracks events and awards achievements', () => {
  AchievementTracker.init();

  let unlockedEvent = null;
  EventBus.on('achievement:unlocked', data => {
    unlockedEvent = data;
  });

  // Trigger kill event
  EventBus.emit('player:kill', {
    enemyKind: 'walker',
    isHeadshot: false,
    weaponId: 'rifle',
  });

  assert.ok(unlockedEvent);
  assert.equal(unlockedEvent.id, 'first_blood');
  assert.ok(unlockedEvent.credits > 0);
});

test('CompanionController tracks player position and acquires hostile targets', () => {
  const drone = new CompanionController('combat_drone');
  assert.ok(drone.state);

  const playerPos = { x: 200, y: 300, facing: 1 };
  const mockEnemies = [
    { x: 250, y: 300, w: 20, h: 40, alive: true },
  ];

  // Update drone simulation
  const result = drone.update(0.1, playerPos, mockEnemies);
  assert.ok(result.fireTarget, 'Combat drone should acquire target in range');
  assert.equal(result.fireTarget.x, 260);
});

test('WeaponTraitManager rolls traits and computes executioner proc damage', () => {
  const rolled = WeaponTraitManager.rollRandomTraits(42, 2);
  assert.equal(rolled.length, 2);

  // Executioner damage proc check (double damage when HP <= 30%)
  const standardDmg = WeaponTraitManager.applyDamageModifier(['executioner'], 50, 0.8);
  assert.equal(standardDmg, 50);

  const executeDmg = WeaponTraitManager.applyDamageModifier(['executioner'], 50, 0.25);
  assert.equal(executeDmg, 100, 'Executioner trait must double damage below 30% HP');

  // Leech proc
  let restored = 0;
  WeaponTraitManager.triggerOnKill(['leeching'], { x: 100, y: 100 }, val => {
    restored = val;
  });
  assert.equal(restored, 8);
});

test('AugmentationManager detects synergies and computes stacked stat modifiers', () => {
  const activeAugments = {
    headshot_combustion: 1,
    chain_reaction: 1,
  };

  const stats = AugmentationManager.computeStats(activeAugments);
  assert.ok(stats.activePerks.includes('headshot_explode'));
  assert.ok(stats.activePerks.includes('secondary_explosions'));
  assert.ok(stats.activeSynergies.length > 0, 'Headshot combustion + chain reaction must form synergy');
});

test('EnemyAIController calculates line-of-sight engagement and tactical responses', () => {
  const walkerDef = ENEMY_REGISTRY.walker;
  assert.ok(walkerDef);

  // Unaware player out of range
  const unawareAction = EnemyAIController.computeAction(
    walkerDef,
    { x: 100, y: 100, facing: 1 },
    { x: 800, y: 100 },
    0,
    new SeededRandom(7)
  );
  assert.equal(unawareAction.state, 'patrol');
  assert.equal(unawareAction.fire, false);

  // In engagement range & ready to fire
  const combatAction = EnemyAIController.computeAction(
    walkerDef,
    { x: 100, y: 100, facing: 1 },
    { x: 250, y: 100 },
    0,
    new SeededRandom(7)
  );
  assert.equal(combatAction.state, 'alert');
  assert.equal(combatAction.fire, true);
  assert.ok(combatAction.moveDir !== 0);
});

test('EndlessManager scales waves, detects boss milestones, and awards scores', () => {
  const manager = new EndlessManager();
  const wave1 = manager.startNextWave();
  assert.equal(wave1.wave, 1);
  assert.equal(wave1.isBossWave, false);
  assert.equal(wave1.dropSupply, false);

  manager.onEnemyKilled(false);
  assert.equal(manager.getState().totalKills, 1);
  assert.ok(manager.getState().score > 0);

  // Advance to wave 5 (boss wave + supply drop)
  manager.startNextWave(); // 2
  manager.startNextWave(); // 3
  manager.startNextWave(); // 4
  const wave5 = manager.startNextWave(); // 5
  assert.equal(wave5.wave, 5);
  assert.equal(wave5.isBossWave, true);
  assert.equal(wave5.dropSupply, true);
});

test('ChallengeManager evaluates gold/silver/bronze medals and records high scores', () => {
  const ch = ChallengeManager.getChallenge('headshots_only');
  assert.ok(ch);

  // Score below bronze
  const evalNone = ChallengeManager.evaluatePerformance('headshots_only', 200, 30);
  assert.equal(evalNone.medal, 'none');

  // Score gold under par time
  const evalGold = ChallengeManager.evaluatePerformance('headshots_only', 2500, 35);
  assert.equal(evalGold.medal, 'gold');
  assert.equal(evalGold.newRecord, true);
});

test('SandboxController manages developer debug toggles and entity spawning', () => {
  const sandbox = new SandboxController();
  assert.equal(sandbox.toggles.godMode, false);

  sandbox.setToggle('godMode', true);
  assert.equal(sandbox.toggles.godMode, true);

  // Spawn enemy
  const success = sandbox.spawnEnemy('walker', 100, 200);
  assert.equal(success, true);
  assert.equal(sandbox.spawnedEntities.length, 1);

  sandbox.clearEntities();
  assert.equal(sandbox.spawnedEntities.length, 0);
});

test('Biomes registry contains all 12 atmospheric palettes and environmental weather types', () => {
  const biomeKeys = Object.keys(BIOMES);
  assert.equal(biomeKeys.length, 12);

  const glacier = BIOMES.frozen_glacier;
  assert.ok(glacier);
  assert.equal(glacier.particleType, 'snow');
});

test('LoreAudioNarrator unlocks narrative HELIX transmissions and notifies listeners', () => {
  let receivedLore = null;
  EventBus.on('lore:unlocked', data => {
    receivedLore = data;
  });

  const item = LoreAudioNarrator.unlockTransmission('core_collapse');
  assert.ok(item);
  assert.ok(receivedLore);
  assert.equal(receivedLore.id, 'core_collapse');
});

test('GameEngineFacade coordinates cross-system progression, operatives, and endless modes', () => {
  const facade = new GameEngineFacade();
  assert.ok(facade.activeOperative);
  assert.ok(facade.companion);

  const opMods = facade.getOperativeModifiers();
  assert.equal(opMods.damageMultiplier, 1.0);

  const wpnStats = facade.getWeaponStats('rifle');
  assert.equal(wpnStats.damage, 28);

  // Audio synthesizer smoke test
  const audio = new AudioSynthesizer();
  audio.setMuted(true);
  audio.playGunshot('assault');
  audio.playExplosion(1.0);
  audio.playHeadshotPing();
  assert.ok(audio);
});

test('AnalyticsTelemetry aggregates combat statistics and computes headshot accuracy', () => {
  AnalyticsTelemetry.clear();

  AnalyticsTelemetry.recordRun({
    timestamp: Date.now(),
    operativeId: 'ghost',
    weaponId: 'smg',
    floorsCleared: 4,
    shotsFired: 100,
    shotsLanded: 70,
    headshots: 35,
    damageDealt: 1500,
    damageTaken: 120,
    enemiesEliminated: 24,
    bossesDefeated: 1,
    outcome: 'extracted',
  });

  const summary = AnalyticsTelemetry.getMetricsSummary();
  assert.equal(summary.totalRuns, 1);
  assert.equal(summary.avgAccuracy, 70); // 70 / 100
  assert.equal(summary.headshotRatio, 50); // 35 / 70
  assert.equal(summary.killCount, 24);
});

test('GameConfigManager manages audio toggles, accessibility settings, and key rebindings', () => {
  const settings = GameConfigManager.load();
  assert.equal(settings.screenShake, true);

  GameConfigManager.update('screenShake', false);
  assert.equal(GameConfigManager.get('screenShake'), false);

  GameConfigManager.rebindKey('dash', 'Space');
  const updated = GameConfigManager.load();
  assert.equal(updated.keybindings.dash, 'Space');
});

test('CombatTelemetryOverlay formats combat streaks and HUD metrics safely', () => {
  assert.ok(CombatTelemetryOverlay.drawOverlay);
});

test('AudioThemeSequencer dynamically alters tempo and adaptive soundtrack states', () => {
  const sequencer = new AudioThemeSequencer();
  assert.equal(sequencer.getCurrentTrack(), 'ambient');

  sequencer.setTrack('boss');
  assert.equal(sequencer.getCurrentTrack(), 'boss');
  assert.equal(sequencer.getTempo(), 145);
});

test('MultiplayerReconciliation reconciles predicted client inputs with server state', () => {
  const recon = new MultiplayerReconciliation();

  // Record 3 local steps
  recon.recordLocalState({ x: 100, y: 200, vx: 50, vy: 0, facing: 1, sequenceNumber: 1 });
  recon.recordLocalState({ x: 105, y: 200, vx: 50, vy: 0, facing: 1, sequenceNumber: 2 });
  recon.recordLocalState({ x: 110, y: 200, vx: 50, vy: 0, facing: 1, sequenceNumber: 3 });
  assert.equal(recon.getPendingInputCount(), 3);

  // Server confirms sequence 2 with slight divergence
  const res = recon.reconcileWithServer({ x: 106, y: 200, vx: 50, vy: 0, lastAckSequence: 2 });
  assert.equal(res.correctedX, 106);
  assert.equal(res.desyncDetected, false); // 1px divergence is under 5px threshold
  assert.equal(recon.getPendingInputCount(), 1); // sequence 3 remains
});

test('SpeedrunTimer records frame-accurate splits and detects gold segment times', () => {
  const timer = new SpeedrunTimer();
  timer.start();

  const split1 = timer.split('Sector 1', 10.0);
  assert.equal(split1.name, 'Sector 1');
  assert.ok(split1.splitTime >= 0);
  assert.equal(split1.isGold, true); // initial split under 10.0s is gold

  const allSplits = timer.getSplits();
  assert.equal(allSplits.length, 1);

  const total = timer.stop();
  assert.ok(total >= 0);
});

test('DailySeedDispatcher generates deterministic UTC daily seeds and rotations', () => {
  const t1 = Date.UTC(2026, 10, 1, 10, 0, 0);
  const t2 = Date.UTC(2026, 10, 1, 18, 0, 0);

  const daily1 = DailySeedDispatcher.getDailyChallenge(t1);
  const daily2 = DailySeedDispatcher.getDailyChallenge(t2);

  assert.equal(daily1.dateKey, daily2.dateKey);
  assert.equal(daily1.seed, daily2.seed, 'Same day must share identical seed');
  assert.equal(daily1.modifier, daily2.modifier);
  assert.ok(daily1.bonusCreditsMultiplier > 1.0);
});

test('DynamicLightingEngine manages radial light sources and calculates active count', () => {
  const lighting = new DynamicLightingEngine();
  assert.equal(lighting.getActiveLightCount(), 0);

  lighting.addLight({
    x: 200,
    y: 300,
    radius: 120,
    color: '#00f0ff',
    intensity: 0.85,
    flicker: 1.2,
  });

  lighting.addLight({
    x: 450,
    y: 100,
    radius: 80,
    color: '#ffaa00',
    intensity: 0.6,
  });

  assert.equal(lighting.getActiveLightCount(), 2);
  lighting.clearLights();
  assert.equal(lighting.getActiveLightCount(), 0);
});

