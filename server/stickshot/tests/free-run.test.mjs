// tests/free-run.test.mjs — Free mode: infinite procedural world.
//
// Covers: the boss node extends the run instead of ending it (floors keep
// rising 5 -> 10 -> 15 ...), run state (HP / armor / augments / credits)
// survives the extension, the new sector is reachable, generation is
// deterministic per seed, and the player-facing copy never says
// "Expedition" (internal identifiers are untouched by design).

import test from 'node:test';
import assert from 'node:assert/strict';

import { ExpeditionEngine } from './sim-harness.mjs';

const { FreeRunManager, FREE_CYCLE_FLOORS, FREE_MODE_COPY } = await import(
  '../src/game/modes/FreeRun.ts'
);
const { CAMPAIGN_COPY } = await import('../src/game/modes/Campaign.ts');

/** Walk the run to its boss node via first exits (graph is connected). */
function walkToBoss(engine) {
  let guard = 0;
  while (engine.getCurrentRoom()?.category !== 'boss' && guard++ < 50) {
    const exits = engine.getAvailableExits();
    assert.ok(exits.length > 0, 'every room on the way to the boss must have an exit');
    engine.moveToNextRoom(exits[0].id);
  }
  assert.equal(engine.getCurrentRoom()?.category, 'boss', 'must reach a boss node');
  return engine.getCurrentRoom();
}

test('free: clearing the boss extends the run instead of ending it', () => {
  const engine = new ExpeditionEngine();
  engine.startRun(12345, 'rifle');
  const mgr = new FreeRunManager();
  engine.run.currentHealth = 42;
  engine.run.activeAugmentations = { test_aug: 2 };
  engine.run.creditsEarned = 500;

  walkToBoss(engine);
  const bossFloor = engine.run.floor;
  assert.equal(bossFloor, 5, 'first-cycle boss sits on floor 5');

  const next = mgr.onBossCleared(engine);
  assert.ok(next, 'extension returns the next sector start node');
  assert.equal(mgr.cycle, 1);
  assert.equal(mgr.bossCores, 1);
  assert.equal(engine.run.status, 'active', 'run stays active — no victory, no end');
  assert.equal(engine.run.floor, 5, 'new sector starts at floor 5');
  assert.equal(engine.run.currentHealth, 42, 'HP carries across the extension');
  assert.deepEqual(engine.run.activeAugmentations, { test_aug: 2 }, 'augments carry');
  assert.equal(engine.run.creditsEarned, 500, 'credits carry');
  assert.equal(next.category, 'start');
  assert.ok(engine.getAvailableExits().length > 0, 'new sector has exits');
});

test('free: the run is infinite — three boss cycles keep generating sectors', () => {
  const engine = new ExpeditionEngine();
  engine.startRun(999, 'rifle');
  const mgr = new FreeRunManager();
  const floors = [];
  for (let cycle = 1; cycle <= 3; cycle++) {
    walkToBoss(engine);
    floors.push(engine.run.floor);
    mgr.onBossCleared(engine);
    assert.equal(engine.run.status, 'active');
    assert.ok(Object.keys(engine.run.graph.nodes).length > 5, 'new graph has rooms');
  }
  assert.deepEqual(floors, [5, 10, 15], 'boss floors rise 5 per cycle, unbounded');
  assert.equal(mgr.cycle, 3);
  assert.equal(mgr.bossCores, 3);
  assert.equal(engine.run.floor, 15, 'floor keeps rising after the third extension');
  assert.equal(FREE_CYCLE_FLOORS, 5);
});

test('free: extension is deterministic per run seed', () => {
  const mk = () => {
    const engine = new ExpeditionEngine();
    engine.startRun(777, 'rifle');
    const mgr = new FreeRunManager();
    walkToBoss(engine);
    mgr.onBossCleared(engine);
    return Object.values(engine.run.graph.nodes).map((n) => `${n.id}:${n.floor}:${n.category}`).sort();
  };
  assert.deepEqual(mk(), mk(), 'same seed must generate the same next sector');
});

test('free: extendRun without a live run is a safe no-op', () => {
  const engine = new ExpeditionEngine();
  const mgr = new FreeRunManager();
  assert.equal(mgr.onBossCleared(engine), null);
  assert.equal(mgr.extendRun(engine), null);
  assert.equal(mgr.cycle, 0);
});

test('free: player-facing copy says Free, never Expedition', () => {
  assert.equal(FREE_MODE_COPY.name, 'Free');
  assert.match(FREE_MODE_COPY.tagline, /Infinite/);
  assert.ok(!FREE_MODE_COPY.detail.includes('Expedition'), 'Free copy must not say Expedition');
  assert.ok(!CAMPAIGN_COPY.detail.includes('Expedition'), 'Campaign copy must not say Expedition');
  assert.equal(CAMPAIGN_COPY.name, 'Campaign');
});
