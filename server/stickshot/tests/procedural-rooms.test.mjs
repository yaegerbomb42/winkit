// tests/procedural-rooms.test.mjs — Procedural room templates + seeded generation
import test from 'node:test';
import assert from 'node:assert/strict';

import { ROOM_TEMPLATES } from '../src/game/expedition/RoomTemplates.ts';
import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';

const NEW_TEMPLATES = {
  survival_arena_last_stand: 'survival_arena',
  platform_challenge_skybridge: 'platform_challenge',
  explosive_challenge_powder_keg: 'explosive_challenge',
  elite_brute_bastion: 'elite',
  puzzle_room_gate_sequence: 'puzzle_room',
};

const ALLOWED_SPAWN_KINDS = new Set([
  'walker',
  'shooter',
  'jumper',
  'brute',
  'drone',
  'turret-n/a',
  'sniper',
  'shield',
  'armored_commander',
  'mech',
]);

function assertRectInBounds(rect, template, label) {
  assert.ok(rect.x >= 0 && rect.y >= 0, `${template.id} ${label} has negative coords`);
  assert.ok(
    rect.x + rect.w <= template.width && rect.y + rect.h <= template.height,
    `${template.id} ${label} exceeds room bounds (${template.width}x${template.height})`,
  );
}

test('room template count is 356 (106 legacy + 250 wave 1)', () => {
  assert.equal(Object.keys(ROOM_TEMPLATES).length, 356);
});

for (const [id, category] of Object.entries(NEW_TEMPLATES)) {
  test(`new template ${id} is valid and in-bounds`, () => {
    const template = ROOM_TEMPLATES[id];
    assert.ok(template, `missing template ${id}`);
    assert.equal(template.id, id);
    assert.equal(template.category, category);
    assert.ok(template.width > 0 && template.height > 0, `${id} needs positive dimensions`);
    assert.ok(template.doors.length > 0, `${id} needs at least one door`);
    assert.ok(template.platforms.length > 0, `${id} needs at least one platform`);
    assert.ok(template.chests && template.chests.length > 0, `${id} needs at least one chest`);

    for (const door of template.doors) assertRectInBounds(door, template, 'door');
    for (const platform of template.platforms) assertRectInBounds(platform, template, 'platform');
    for (const chest of template.chests ?? []) assertRectInBounds(chest, template, 'chest');
    for (const rect of template.destructibles ?? []) assertRectInBounds(rect, template, 'destructible');
    for (const rect of template.hazardZones ?? []) assertRectInBounds(rect, template, 'hazardZone');

    for (const spawn of template.spawns) {
      assert.ok(
        ALLOWED_SPAWN_KINDS.has(spawn.kind),
        `${id} has disallowed spawn kind ${spawn.kind}`,
      );
      assert.ok(spawn.x >= 0 && spawn.x <= template.width, `${id} spawn x out of bounds`);
      assert.ok(spawn.y >= 0 && spawn.y <= template.height, `${id} spawn y out of bounds`);
    }
  });
}

test('new template ids are unique', () => {
  const ids = Object.values(ROOM_TEMPLATES).map(t => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('seeded generation is deterministic', () => {
  for (const seed of [1, 42, 100, 2026]) {
    const snapshot = graph =>
      JSON.stringify(
        Object.values(graph.nodes).map(n => ({
          id: n.id,
          category: n.category,
          template: n.template.id,
          connections: [...n.connections].sort(),
        })),
      );
    const a = ExpeditionGenerator.generate(seed, 5);
    const b = ExpeditionGenerator.generate(seed, 5);
    assert.equal(snapshot(a), snapshot(b), `seed ${seed} produced different graphs`);
  }
});

test('new categories actually appear across seeds 100-199', () => {
  const seenCategories = new Set();
  const seenTemplates = new Set();
  for (let seed = 100; seed < 200; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    for (const node of Object.values(graph.nodes)) {
      seenCategories.add(node.category);
      seenTemplates.add(node.template.id);
    }
  }
  for (const category of Object.values(NEW_TEMPLATES)) {
    assert.ok(seenCategories.has(category), `category ${category} never rolled in seeds 100-199`);
  }
  // The old generator could only ever pick 6 hardcoded templates; the
  // category-filtered pick must reach strictly more than that.
  assert.ok(seenTemplates.size > 6, `only ${seenTemplates.size} distinct templates seen`);
});

test('generated graphs stay connected from start to boss', () => {
  for (let seed = 100; seed < 110; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    assert.ok(ExpeditionGenerator.validateConnectivity(graph), `seed ${seed} graph is disconnected`);
  }
});
