// tests/procedural-integration.test.mjs — Hazard wiring end to end:
// RoomGraph assignment -> LevelAdapter mapping -> ExpeditionEngine seam
import test from 'node:test';
import assert from 'node:assert/strict';

import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';
import { ExpeditionLevelAdapter } from '../src/game/expedition/LevelAdapter.ts';
import { ExpeditionEngine } from '../src/game/expedition/ExpeditionEngine.ts';
import { ROOM_TEMPLATES } from '../src/game/expedition/RoomTemplates.ts';
import { SECTOR_HAZARD_IDS, getSectorHazard } from '../src/game/environment/SectorHazards.ts';

const VALID_HAZARD_IDS = new Set(SECTOR_HAZARD_IDS);

function hazardSnapshot(graph) {
  return JSON.stringify(
    Object.values(graph.nodes)
      .map(n => ({ id: n.id, hazardId: n.hazardId ?? null }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
}

function nonStartNonBoss(nodes) {
  return Object.values(nodes).filter(
    n => n.category !== 'start' && n.category !== 'boss',
  );
}

test('integration: hazard assignment is deterministic per seed', () => {
  for (const seed of [1, 42, 100, 2026]) {
    const a = ExpeditionGenerator.generate(seed, 5);
    const b = ExpeditionGenerator.generate(seed, 5);
    assert.equal(hazardSnapshot(a), hazardSnapshot(b), `seed ${seed} assigned different hazards`);
  }
});

test('integration: hazards land on a minority of nodes, never start/boss, always registered ids', () => {
  let hazardous = 0;
  let total = 0;
  for (let seed = 100; seed < 200; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    for (const node of Object.values(graph.nodes)) {
      if (node.category === 'start' || node.category === 'boss') {
        assert.equal(node.hazardId, undefined, `seed ${seed} ${node.id} (${node.category}) must never carry a hazard`);
        continue;
      }
      total++;
      if (node.hazardId !== undefined) {
        hazardous++;
        assert.ok(
          VALID_HAZARD_IDS.has(node.hazardId),
          `seed ${seed} ${node.id} has unregistered hazardId ${node.hazardId}`,
        );
        assert.ok(getSectorHazard(node.hazardId), `getSectorHazard must resolve ${node.hazardId}`);
      }
    }
  }
  const share = hazardous / total;
  assert.ok(total > 0, 'no non-start/non-boss nodes generated');
  assert.ok(share > 0.05, `hazards too rare across seeds 100-199: ${(share * 100).toFixed(1)}% of ${total} nodes`);
  assert.ok(share < 0.5, `hazards too common across seeds 100-199: ${(share * 100).toFixed(1)}% of ${total} nodes`);
});

test('integration: nodeToLevel maps a hazard-bearing node to a live hazard + spikes', () => {
  let checked = 0;
  for (let seed = 100; seed < 120; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    for (const node of nonStartNonBoss(graph.nodes)) {
      const level = ExpeditionLevelAdapter.nodeToLevel(node, 'lab');
      if (node.hazardId === undefined) {
        assert.equal(level.hazard, undefined, `seed ${seed} ${node.id} has no hazardId but level got one`);
        continue;
      }
      checked++;
      assert.ok(level.hazard, `seed ${seed} ${node.id} lost its hazard in the adapter`);
      assert.equal(level.hazard.id, node.hazardId);
      assert.ok(level.spikes.length > 0, `seed ${seed} ${node.id} hazard produced no spikes`);
      const z = level.hazard.zone;
      assert.ok(z.x >= 0 && z.y >= 0, `hazard zone has negative coords for ${node.id}`);
      assert.ok(
        z.x + z.w <= level.width && z.y + z.h <= level.height,
        `hazard zone exceeds level bounds for ${node.id}`,
      );
      // The hazard zone itself is one of the live spike rects.
      assert.ok(
        level.spikes.some(s => s.x === z.x && s.y === z.y && s.w === z.w && s.h === z.h),
        `hazard zone is not mirrored into spikes for ${node.id}`,
      );
    }
  }
  assert.ok(checked > 0, 'no hazard-bearing nodes found in seeds 100-119 to check');
});

test('integration: templateToLevel maps authored hazardZones and explicit hazard ids', () => {
  // Template with authored hazardZones but no hazard id: zones become spikes.
  const survival = ROOM_TEMPLATES.survival_arena_last_stand;
  assert.ok(survival.hazardZones && survival.hazardZones.length > 0);
  const survivalLevel = ExpeditionLevelAdapter.templateToLevel(survival, 'lab');
  assert.equal(survivalLevel.hazard, undefined, 'no hazard id means no Level.hazard');
  assert.deepEqual(survivalLevel.spikes, survival.hazardZones);

  // Same template with an explicit hazard id: hazard entry uses the authored zone.
  const hazardLevel = ExpeditionLevelAdapter.templateToLevel(survival, 'lab', 'toxic_sludge');
  assert.equal(hazardLevel.hazard.id, 'toxic_sludge');
  assert.deepEqual(hazardLevel.hazard.zone, survival.hazardZones[0]);
  assert.deepEqual(hazardLevel.spikes, survival.hazardZones);

  // Plain template, no hazard: empty spikes, no hazard entry (adapter contract unchanged).
  const plain = ExpeditionLevelAdapter.templateToLevel(ROOM_TEMPLATES.start_1, 'lab');
  assert.deepEqual(plain.spikes, []);
  assert.equal(plain.hazard, undefined);
  assert.ok(plain.width >= 1280 && plain.height >= 720, 'start_1 level still meets the size floor');

  // Template with no authored zones + hazard id: default floor band, in bounds.
  const banded = ExpeditionLevelAdapter.templateToLevel(ROOM_TEMPLATES.combat_split_balcony, 'lab', 'arc_surge');
  assert.equal(banded.hazard.id, 'arc_surge');
  assert.equal(banded.spikes.length, 1);
  assert.deepEqual(banded.spikes[0], banded.hazard.zone);
  const z = banded.hazard.zone;
  assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= banded.width && z.y + z.h <= banded.height);

  // Unknown hazard id is ignored instead of crashing the adapter.
  const unknown = ExpeditionLevelAdapter.templateToLevel(ROOM_TEMPLATES.combat_split_balcony, 'lab', 'not_a_hazard');
  assert.equal(unknown.hazard, undefined);
  assert.deepEqual(unknown.spikes, []);
});

test('integration: ExpeditionEngine exposes the current room hazard (and none at start)', () => {
  const engine = new ExpeditionEngine();
  assert.equal(engine.getCurrentHazard(), undefined, 'no run yet must yield no hazard');

  const run = engine.startRun(42, 'rifle');
  assert.ok(run);
  // Start node is always hazard-free.
  assert.equal(engine.getCurrentRoom().hazardId, undefined);
  assert.equal(engine.getCurrentHazard(), undefined);

  // Find a hazardous node in this run's graph and walk to it.
  const hazardousNode = Object.values(run.graph.nodes).find(n => n.hazardId !== undefined);
  assert.ok(hazardousNode, 'seed 42 produced no hazardous node to walk to');
  const target = engine.moveToNextRoom(hazardousNode.id);
  assert.equal(target.id, hazardousNode.id);
  const hazard = engine.getCurrentHazard();
  assert.ok(hazard, 'current room hazard must resolve after moving to a hazardous node');
  assert.equal(hazard.id, hazardousNode.hazardId);
  assert.equal(hazard, getSectorHazard(hazardousNode.hazardId));

  // Same seed, same walk: same hazard (run state is seeded, not random).
  const engine2 = new ExpeditionEngine();
  engine2.startRun(42, 'rifle');
  engine2.moveToNextRoom(hazardousNode.id);
  assert.equal(engine2.getCurrentHazard().id, hazardousNode.hazardId);
});
