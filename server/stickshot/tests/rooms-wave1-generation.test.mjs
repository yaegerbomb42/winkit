// tests/rooms-wave1-generation.test.mjs — Wave 1 coverage + gated weighted picks.
// Final counts (106 legacy + 250 wave 1 = 356), per-category tallies, and the
// weight/minFloor gating seam (getEligibleTemplates / pickWeightedTemplate)
// that RoomGraph will use for seeded selection. Generation coverage proves
// every Wave 1 template in the eight categories RoomGraph actually picks is
// reachable by seeded generation — the pool is not just data on disk.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ROOM_TEMPLATES,
  getEligibleTemplates,
  pickWeightedTemplate,
} from '../src/game/expedition/RoomTemplates.ts';
import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';
import { SeededRandom } from '../src/game/core/SeededRandom.ts';

const ALL = Object.values(ROOM_TEMPLATES);
const WAVE1 = ALL.filter(t => t.id.startsWith('w1_'));

const EXPECTED_WAVE1_BY_CATEGORY = {
  combat: 35, survival_arena: 20, sniper_gauntlet: 15, platform_challenge: 20,
  explosive_challenge: 15, treasure_vault: 12, elite: 15, puzzle_room: 12,
  boss: 8, merchant: 4, medical_station: 4, secret_room: 4, rescue_room: 4,
  weapon_lab: 4, extraction: 4,
  ambush: 14, gauntlet: 12, vault: 12, vertical: 12, low_grav: 8, arena: 16,
};

// RoomGraph's category roll picks 19 categories; this file's coverage test
// below checks the original 8 (the other 11 are covered by
// roomgraph-new-categories.test.mjs over the same 900-seed range).
const PICKED_CATEGORIES = [
  'combat', 'sniper_gauntlet', 'treasure_vault', 'survival_arena',
  'platform_challenge', 'explosive_challenge', 'elite', 'puzzle_room',
];

test('final counts: 356 templates, 250 wave 1, per-category tallies', () => {
  assert.equal(ALL.length, 356);
  assert.equal(WAVE1.length, 250);
  const byCategory = {};
  for (const t of WAVE1) byCategory[t.category] = (byCategory[t.category] ?? 0) + 1;
  assert.deepEqual(byCategory, EXPECTED_WAVE1_BY_CATEGORY);
  // Six brand-new categories arrived with Wave 1.
  for (const c of ['ambush', 'gauntlet', 'vault', 'vertical', 'low_grav', 'arena']) {
    assert.ok(byCategory[c] > 0, `new category ${c} has no templates`);
  }
});

test('minFloor gating keeps deep wave 1 rooms out of early floors', () => {
  // No wave 1 boss room may appear before floor 3; no wave 1 elite before 2.
  // minFloor staggers by design (base + 0/1 jitter): boss 6@3 + 2@4, elite 12@2 + 3@3.
  const bossF1 = getEligibleTemplates('boss', 1).filter(t => t.id.startsWith('w1_'));
  assert.equal(bossF1.length, 0, 'wave 1 boss templates leaked onto floor 1');
  const bossF2 = getEligibleTemplates('boss', 2).filter(t => t.id.startsWith('w1_'));
  assert.equal(bossF2.length, 0, 'wave 1 boss templates leaked onto floor 2');
  const bossF3 = getEligibleTemplates('boss', 3).filter(t => t.id.startsWith('w1_'));
  assert.equal(bossF3.length, 6, 'expected 6 wave 1 boss templates eligible on floor 3');
  const bossF4 = getEligibleTemplates('boss', 4).filter(t => t.id.startsWith('w1_'));
  assert.equal(bossF4.length, 8, 'all 8 wave 1 boss templates must be eligible on floor 4');
  const eliteF1 = getEligibleTemplates('elite', 1).filter(t => t.id.startsWith('w1_'));
  assert.equal(eliteF1.length, 0, 'wave 1 elite templates leaked onto floor 1');
  const eliteF2 = getEligibleTemplates('elite', 2).filter(t => t.id.startsWith('w1_'));
  assert.equal(eliteF2.length, 12, 'expected 12 wave 1 elite templates eligible on floor 2');
  const eliteF3 = getEligibleTemplates('elite', 3).filter(t => t.id.startsWith('w1_'));
  assert.equal(eliteF3.length, 15, 'all 15 wave 1 elite templates must be eligible on floor 3');
  // Floor 4 admits every wave 1 template in every category.
  for (const category of Object.keys(EXPECTED_WAVE1_BY_CATEGORY)) {
    const got = getEligibleTemplates(category, 4).filter(t => t.id.startsWith('w1_')).length;
    assert.equal(got, EXPECTED_WAVE1_BY_CATEGORY[category], `${category}: floor 4 must admit all wave 1 templates`);
  }
});

test('pickWeightedTemplate is deterministic and respects floor gating', () => {
  for (let i = 0; i < 100; i++) {
    const roll = i / 100;
    const a = pickWeightedTemplate('combat', 1, roll);
    const b = pickWeightedTemplate('combat', 1, roll);
    assert.equal(a?.id, b?.id, `roll ${roll} picked different templates`);
  }
  // Boss at floor 1 can only be a legacy template (all wave 1 bosses gate at 3+).
  assert.ok(!pickWeightedTemplate('boss', 1, 0.5)?.id.startsWith('w1_'));
  assert.ok(!pickWeightedTemplate('boss', 2, 0.5)?.id.startsWith('w1_'));
});

test('higher weight is picked more often (same pool, seeded rolls)', () => {
  const pool = getEligibleTemplates('treasure_vault', 1).filter(t => t.id.startsWith('w1_'));
  const heavy = pool.find(t => t.weight === 2);
  const light = pool.find(t => t.weight === 1);
  assert.ok(heavy && light, 'need one weight-2 and one weight-1 wave 1 treasure vault');
  const rng = new SeededRandom(7);
  let heavyPicks = 0, lightPicks = 0;
  for (let i = 0; i < 20000; i++) {
    const t = pickWeightedTemplate('treasure_vault', 1, rng.next());
    if (t.id === heavy.id) heavyPicks++;
    if (t.id === light.id) lightPicks++;
  }
  // Weights 2 vs 1 in the same pool => ~2:1 expected; demand at least 1.5:1.
  assert.ok(heavyPicks > lightPicks * 1.5,
    `weight-2 ${heavy.id} picked ${heavyPicks}x vs weight-1 ${light.id} ${lightPicks}x`);
});

test('seeded generation reaches every wave 1 template in picked categories', () => {
  const seen = {};
  for (const c of PICKED_CATEGORIES) seen[c] = new Set();
  // 900 seeds (100–999), matching roomgraph-new-categories: the thinner
  // post-rebalance shares need the wider range for full-pool coverage.
  for (let seed = 100; seed < 1000; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    assert.ok(ExpeditionGenerator.validateConnectivity(graph), `seed ${seed} graph disconnected`);
    for (const node of Object.values(graph.nodes)) {
      if (node.template.id.startsWith('w1_')) seen[node.category]?.add(node.template.id);
    }
  }
  for (const c of PICKED_CATEGORIES) {
    assert.equal(
      seen[c].size, EXPECTED_WAVE1_BY_CATEGORY[c],
      `${c}: only ${seen[c].size}/${EXPECTED_WAVE1_BY_CATEGORY[c]} wave 1 templates ever generated`,
    );
  }
});

test('seeded generation stays deterministic with the full 356-template pool', () => {
  const snapshot = graph =>
    JSON.stringify(Object.values(graph.nodes).map(n => n.template.id).sort());
  for (const seed of [1, 42, 100, 2026, 7777]) {
    const a = ExpeditionGenerator.generate(seed, 5);
    const b = ExpeditionGenerator.generate(seed, 5);
    assert.equal(snapshot(a), snapshot(b), `seed ${seed} produced different graphs`);
  }
});
