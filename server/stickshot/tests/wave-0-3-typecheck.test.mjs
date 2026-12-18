// tests/wave-0-3-typecheck.test.mjs — Wave 0.3: tsc error fixes + EventBus map + CI typecheck
// Covers the 8 new GameEventMap keys (emit/receive round-trips, incl. end-to-end
// through the real emitters where they are Node-safe), the SurvivalEngine spawn
// table fix in AdditionalModes.ts, and the DynamicLightingEngine Cam import fix.
import test from 'node:test';
import assert from 'node:assert/strict';

import { EventBus } from '../src/game/core/EventBus.ts';
import { DynamicLightingEngine } from '../src/game/environment/DynamicLightingEngine.ts';
import { SurvivalEngine } from '../src/game/modes/AdditionalModes.ts';
import { EndlessManager } from '../src/game/modes/EndlessManager.ts';
import { LoreAudioNarrator } from '../src/game/narrative/LoreAudioNarrator.ts';
import { WeaponTraitManager } from '../src/game/weapons/WeaponTraitManager.ts';

// Mirrors the EnemyKind union in src/game/types.ts (type-only, not importable at runtime).
const VALID_ENEMY_KINDS = new Set([
  'walker', 'shooter', 'jumper', 'brute', 'drone',
  'turret', 'sniper', 'shield', 'gunner', 'mech', 'gen',
]);

// The 8 events added to GameEventMap in Wave 0.3, with representative payloads
// matching the emit sites (ChallengeManager.ts:52,
// EndlessManager.ts:43,63, LoreAudioNarrator.ts:47, AchievementTracker.ts:27,52,
// WeaponTraitManager.ts:35). ('scenery:destroyed' below round-trips the
// declared event only — its producer, the DestructibleManager, was removed
// in hardening; the event stays as the killcam explosion-chain contract.)
const NEW_EVENTS = [
  ['scenery:destroyed', { type: 'canister', x: 10, y: 20, detonated: true }],
  ['challenge:completed', { challengeId: 'flawless', score: 1200, medal: 'silver', newRecord: true }],
  ['endless:wave_start', { wave: 5, isBoss: true, enemyCount: 15 }],
  ['endless:score_update', { score: 2500, totalKills: 17 }],
  ['lore:unlocked', { id: 'blackout_order', title: 'Directive 404: Total Blackout', speaker: 'HELIX Central Command' }],
  ['boss:defeat', { bossId: 'siege_mech' }],
  ['achievement:unlocked', { id: 'first_blood', title: 'First Fracture', credits: 50 }],
  ['player:leech', { amount: 8, x: 30, y: 40 }],
];

for (const [event, payload] of NEW_EVENTS) {
  test(`eventbus: '${event}' round-trips its payload to listeners`, () => {
    const received = [];
    const off = EventBus.on(event, (data) => received.push(data));
    try {
      EventBus.emit(event, payload);
      assert.equal(received.length, 1, `no listener fired for ${event}`);
      assert.deepEqual(received[0], payload);
    } finally {
      off();
    }
  });
}

test('eventbus: unsubscribing stops delivery for a new event key', () => {
  let calls = 0;
  const off = EventBus.on('player:leech', () => { calls += 1; });
  EventBus.emit('player:leech', { amount: 8, x: 0, y: 0 });
  off();
  EventBus.emit('player:leech', { amount: 8, x: 0, y: 0 });
  assert.equal(calls, 1);
});

test('endless: startNextWave emits endless:wave_start with the wave composition', () => {
  const mgr = new EndlessManager();
  const received = [];
  const off = EventBus.on('endless:wave_start', (data) => received.push(data));
  try {
    const wave = mgr.startNextWave();
    assert.equal(wave.wave, 1);
    assert.equal(wave.enemyCount, 7); // 5 + 1 * 2
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], { wave: 1, isBoss: false, enemyCount: 7 });
  } finally {
    off();
  }
});

test('endless: onEnemyKilled emits endless:score_update with cumulative score', () => {
  const mgr = new EndlessManager();
  const received = [];
  const off = EventBus.on('endless:score_update', (data) => received.push(data));
  try {
    mgr.onEnemyKilled(false);
    mgr.onEnemyKilled(true);
    assert.equal(received.length, 2);
    assert.equal(received[0].score, 100);
    assert.equal(received[0].totalKills, 1);
    assert.equal(received[1].score, 2600); // 100 + 2500 boss kill
    assert.equal(received[1].totalKills, 2);
  } finally {
    off();
  }
});

test('lore: unlockTransmission emits lore:unlocked once, not on repeat unlock', () => {
  const received = [];
  const off = EventBus.on('lore:unlocked', (data) => received.push(data));
  try {
    // glacier_breach is unused by other tests in this file, so its first unlock lands here.
    const first = LoreAudioNarrator.unlockTransmission('glacier_breach');
    assert.ok(first);
    assert.equal(received.length, 1);
    assert.equal(received[0].id, 'glacier_breach');
    assert.equal(received[0].speaker, 'Overseer Vane');
    LoreAudioNarrator.unlockTransmission('glacier_breach');
    assert.equal(received.length, 1, 'repeat unlock must not re-emit');
    assert.equal(LoreAudioNarrator.unlockTransmission('no_such_transmission'), null);
  } finally {
    off();
  }
});

test('weapons: leeching trait emits player:leech and restores 8 HP', () => {
  let restored = 0;
  const received = [];
  const off = EventBus.on('player:leech', (data) => received.push(data));
  try {
    WeaponTraitManager.triggerOnKill(['leeching'], { x: 50, y: 60 }, (amount) => { restored += amount; });
    assert.equal(restored, 8);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], { amount: 8, x: 50, y: 60 });
    // A non-leeching trait triggers neither the callback nor the event.
    WeaponTraitManager.triggerOnKill(['overclocked'], { x: 0, y: 0 }, () => { restored += 100; });
    assert.equal(restored, 8);
    assert.equal(received.length, 1);
  } finally {
    off();
  }
});

test('survival: getWaveEnemies is a real wave-scaled spawn table of string kinds', () => {
  const engine = new SurvivalEngine();
  engine.start();
  assert.equal(engine.currentWave, 1);

  const wave1 = engine.getWaveEnemies();
  assert.equal(wave1.length, 8, 'one entry per spawnable kind');
  for (const entry of wave1) {
    assert.equal(typeof entry.kind, 'string', `kind must be a string, got ${typeof entry.kind}`);
    assert.ok(VALID_ENEMY_KINDS.has(entry.kind), `unknown enemy kind '${entry.kind}'`);
    assert.ok(Number.isInteger(entry.count) && entry.count >= 0, `bad count for ${entry.kind}`);
  }
  const byKind = Object.fromEntries(wave1.map((e) => [e.kind, e.count]));
  assert.equal(byKind.walker, 4); // 3 + floor(1 * 1.5)
  assert.equal(byKind.shooter, 1); // 1 + floor(1 * 0.8)
  assert.equal(byKind.jumper, 0);
  assert.equal(byKind.brute, 0, 'brutes gated to wave >= 3');
  assert.equal(byKind.drone, 0, 'drones gated to wave >= 4');
  assert.equal(byKind.sniper, 0, 'snipers gated to wave >= 5');
  assert.equal(byKind.shield, 0, 'shields gated to wave >= 6');
  assert.equal(byKind.gunner, 0, 'gunners gated to wave >= 8');
});

test('survival: wave gating unlocks heavier kinds and scales counts with the wave', () => {
  const engine = new SurvivalEngine();
  engine.start();

  engine.currentWave = 3;
  const w3 = Object.fromEntries(engine.getWaveEnemies().map((e) => [e.kind, e.count]));
  assert.equal(w3.brute, 0); // floor(3 * 0.3) = 0
  assert.equal(w3.walker, 7); // 3 + floor(3 * 1.5)

  engine.currentWave = 4;
  const w4 = Object.fromEntries(engine.getWaveEnemies().map((e) => [e.kind, e.count]));
  assert.equal(w4.brute, 1); // floor(4 * 0.3)
  assert.equal(w4.drone, 1); // floor(4 * 0.4)

  engine.currentWave = 8;
  const w8 = Object.fromEntries(engine.getWaveEnemies().map((e) => [e.kind, e.count]));
  assert.equal(w8.sniper, 1);
  assert.equal(w8.shield, 2); // floor(8 * 0.25)
  assert.equal(w8.gunner, 1);
  assert.equal(w8.walker, 15); // 3 + floor(8 * 1.5)
});

function makeStubCtx() {
  let fillRectCalls = 0;
  return {
    calls: () => fillRectCalls,
    save() {},
    restore() {},
    translate() {},
    fillRect() { fillRectCalls += 1; },
    createRadialGradient() { return { addColorStop() {} }; },
    beginPath() {},
    arc() {},
    fill() {},
  };
}

test('lighting: renderLightingMask runs with a Cam and carves light circles', () => {
  const engine = new DynamicLightingEngine();
  engine.addLight({ x: 100, y: 100, radius: 80, color: '#fff', intensity: 0.9 });
  engine.addLight({ x: 500, y: 500, radius: 60, color: '#fff', intensity: 0.5, flicker: 1 });
  assert.equal(engine.getActiveLightCount(), 2);

  const ctx = makeStubCtx();
  engine.renderLightingMask(ctx, { x: 0, y: 0, w: 800, h: 600 }, 0.75, 1.5);
  assert.equal(ctx.calls(), 1, 'shadow mask fillRect should run once at ambient 0.75');
});

test('lighting: bright ambient light skips the shadow mask entirely', () => {
  const engine = new DynamicLightingEngine();
  engine.addLight({ x: 100, y: 100, radius: 80, color: '#fff', intensity: 0.9 });
  const ctx = makeStubCtx();
  engine.renderLightingMask(ctx, { x: 0, y: 0, w: 800, h: 600 }, 0.95, 0);
  assert.equal(ctx.calls(), 0);
});

test('lighting: clearLights empties the light list', () => {
  const engine = new DynamicLightingEngine();
  engine.addLight({ x: 0, y: 0, radius: 10, color: '#fff', intensity: 1 });
  engine.clearLights();
  assert.equal(engine.getActiveLightCount(), 0);
});
