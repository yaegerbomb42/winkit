// tests/roomgraph-new-categories.test.mjs — RoomGraph wiring for the Wave 1
// room categories + weight/minFloor gating + extraction nodes.
// RoomGraph's category roll used to cover only the original 8 categories;
// the 6 new categories (ambush, gauntlet, vault, vertical, low_grav, arena)
// and extraction never generated. The Worker 2 systems verification added
// the 4 legacy categories that never rolled either (weapon_lab,
// medical_station, secret_room, rescue_room). These tests pin the wired-in
// roll table, the weighted/minFloor-gated pick path (pickNodeTemplate), and
// seeded generation coverage of every template in the newly picked categories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ROOM_TEMPLATES,
  getEligibleTemplates,
  pickWeightedTemplate,
} from '../src/game/expedition/RoomTemplates.ts';
import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';
import { SeededRandom } from '../src/game/core/SeededRandom.ts';

const ALL = Object.values(ROOM_TEMPLATES);

// The 6 Wave 1 categories RoomGraph never picked + extraction, which had
// templates but no generated nodes. All 7 are now on the roll table.
const NEW_CATEGORIES = ['ambush', 'gauntlet', 'vault', 'vertical', 'low_grav', 'arena'];
// The 4 legacy categories that never rolled (weapon_lab, medical_station,
// secret_room, rescue_room) joined the table in the Worker 2 systems
// verification — every template-bearing category now rolls.
const LEGACY_ROLL_CATEGORIES = ['weapon_lab', 'medical_station', 'secret_room', 'rescue_room'];
const PICKED_CATEGORIES = [
  'combat', 'sniper_gauntlet', 'treasure_vault', 'survival_arena',
  'platform_challenge', 'explosive_challenge', 'elite', 'puzzle_room',
  ...NEW_CATEGORIES, ...LEGACY_ROLL_CATEGORIES, 'extraction',
];

test('rollCategory: boundaries map every roll in [0, 1) to exactly one category', () => {
  const cases = [
    [0, 'combat'], [0.089, 'combat'],
    [0.09, 'sniper_gauntlet'], [0.169, 'sniper_gauntlet'],
    [0.17, 'treasure_vault'], [0.249, 'treasure_vault'],
    [0.25, 'survival_arena'], [0.329, 'survival_arena'],
    [0.33, 'platform_challenge'], [0.389, 'platform_challenge'],
    [0.39, 'explosive_challenge'], [0.439, 'explosive_challenge'],
    [0.44, 'elite'], [0.499, 'elite'],
    [0.5, 'puzzle_room'], [0.559, 'puzzle_room'],
    [0.56, 'ambush'], [0.609, 'ambush'],
    [0.61, 'gauntlet'], [0.649, 'gauntlet'],
    [0.65, 'vault'], [0.689, 'vault'],
    [0.69, 'vertical'], [0.729, 'vertical'],
    [0.73, 'low_grav'], [0.759, 'low_grav'],
    [0.76, 'arena'], [0.789, 'arena'],
    [0.79, 'weapon_lab'], [0.829, 'weapon_lab'],
    [0.83, 'medical_station'], [0.869, 'medical_station'],
    [0.87, 'secret_room'], [0.909, 'secret_room'],
    [0.91, 'rescue_room'], [0.949, 'rescue_room'],
    [0.95, 'extraction'], [0.999, 'extraction'],
  ];
  for (const [roll, expected] of cases) {
    assert.equal(
      ExpeditionGenerator.rollCategory(roll), expected,
      `roll ${roll} should map to ${expected}`,
    );
  }
  // The table covers the whole [0, 1) range: a fine sweep never falls through.
  const seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(ExpeditionGenerator.rollCategory(i / 1000));
  assert.deepEqual([...seen].sort(), [...PICKED_CATEGORIES].sort());
});

test('pickNodeTemplate: returns a template of the rolled category when eligible', () => {
  for (const category of PICKED_CATEGORIES) {
    const rng = new SeededRandom(42);
    // Floor 4 admits every template in every picked category.
    const template = ExpeditionGenerator.pickNodeTemplate(category, 4, rng);
    assert.equal(template.category, category, `${category} pick at floor 4`);
    assert.ok((template.minFloor ?? 1) <= 4);
  }
});

test('pickNodeTemplate: minFloor gating — gated-out categories fall back, never throw', () => {
  // ambush/gauntlet/vault/vertical have no floor-1-eligible templates;
  // low_grav has none before floor 3. The pick must fall back to combat
  // instead of throwing on an empty pool (rng.choice throws on empty).
  const rng = new SeededRandom(7);
  for (const category of ['ambush', 'gauntlet', 'vault', 'vertical']) {
    assert.equal(getEligibleTemplates(category, 1).length, 0, `${category} must have no floor-1 pool`);
    const t = ExpeditionGenerator.pickNodeTemplate(category, 1, rng);
    assert.equal(t.category, 'combat', `${category} on floor 1 must fall back to combat`);
  }
  assert.equal(getEligibleTemplates('low_grav', 1).length, 0);
  assert.equal(getEligibleTemplates('low_grav', 2).length, 0);
  const lowF1 = ExpeditionGenerator.pickNodeTemplate('low_grav', 1, rng);
  assert.equal(lowF1.category, 'combat', 'low_grav on floor 1 must fall back to combat');
  const lowF2 = ExpeditionGenerator.pickNodeTemplate('low_grav', 2, rng);
  assert.equal(lowF2.category, 'combat', 'low_grav on floor 2 must fall back to combat');
  // Once the floor admits the category, the pick stays in-category.
  for (const [category, floor] of [['ambush', 2], ['gauntlet', 2], ['vault', 2], ['vertical', 2], ['low_grav', 3]]) {
    const t = ExpeditionGenerator.pickNodeTemplate(category, floor, new SeededRandom(99));
    assert.equal(t.category, category, `${category} on floor ${floor} must stay in-category`);
  }
});

test('pickNodeTemplate: never returns a template gated above the floor', () => {
  for (let floor = 1; floor <= 4; floor++) {
    const rng = new SeededRandom(1000 + floor);
    for (const category of PICKED_CATEGORIES) {
      for (let i = 0; i < 50; i++) {
        const t = ExpeditionGenerator.pickNodeTemplate(category, floor, rng);
        assert.ok(
          (t.minFloor ?? 1) <= floor,
          `${category} floor ${floor} returned ${t.id} (minFloor ${t.minFloor})`,
        );
      }
    }
  }
});

test('pickNodeTemplate: deterministic for the same seed, weight-biased within a category', () => {
  for (const seed of [1, 42, 2026]) {
    const a = ExpeditionGenerator.pickNodeTemplate('arena', 2, new SeededRandom(seed));
    const b = ExpeditionGenerator.pickNodeTemplate('arena', 2, new SeededRandom(seed));
    assert.equal(a.id, b.id, `seed ${seed} arena pick must be deterministic`);
  }
  // Weight bias through the real pick path: treasure_vault has weight-2 and
  // weight-1 templates in the same floor-1 pool; the heavy one must win ~2:1.
  const pool = getEligibleTemplates('treasure_vault', 1);
  const heavy = pool.find(t => t.weight === 2);
  const light = pool.find(t => t.weight === 1);
  assert.ok(heavy && light, 'need one weight-2 and one weight-1 floor-1 treasure vault');
  const rng = new SeededRandom(7);
  let heavyPicks = 0, lightPicks = 0;
  for (let i = 0; i < 20000; i++) {
    const t = ExpeditionGenerator.pickNodeTemplate('treasure_vault', 1, rng);
    if (t.id === heavy.id) heavyPicks++;
    if (t.id === light.id) lightPicks++;
  }
  assert.ok(heavyPicks > lightPicks * 1.5,
    `weight-2 ${heavy.id} picked ${heavyPicks}x vs weight-1 ${light.id} ${lightPicks}x`);
});

test('pickNodeTemplate: agrees with pickWeightedTemplate on the direct path', () => {
  // When the category has an eligible pool, the pick is exactly the
  // weighted pick for the same roll — RoomGraph consumes the helper, it
  // does not reimplement it.
  for (const seed of [3, 17, 555]) {
    const rngA = new SeededRandom(seed);
    const rngB = new SeededRandom(seed);
    const roll = rngA.next();
    const viaGraph = ExpeditionGenerator.pickNodeTemplate('combat', 2, rngB);
    const viaHelper = pickWeightedTemplate('combat', 2, roll);
    assert.equal(viaGraph.id, viaHelper.id);
  }
});

test('seeded generation reaches every template in the new categories + extraction', () => {
  const seen = {};
  for (const c of PICKED_CATEGORIES) seen[c] = new Set();
  let extractionGraphs = 0;
  for (let seed = 100; seed < 1000; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    assert.ok(ExpeditionGenerator.validateConnectivity(graph), `seed ${seed} graph disconnected`);
    let hasExtraction = false;
    for (const node of Object.values(graph.nodes)) {
      // Fallback picks correct the node category to the template's own.
      assert.equal(node.category, node.template.category,
        `seed ${seed} ${node.id}: category ${node.category} != template ${node.template.category}`);
      // minFloor gating governs the pick path only: start/boss nodes are
      // hand-placed (start sits on floor 0, below the default minFloor 1).
      if (node.category !== 'start' && node.category !== 'boss') {
        assert.ok((node.template.minFloor ?? 1) <= node.floor,
          `seed ${seed} ${node.id}: ${node.template.id} (minFloor ${node.template.minFloor}) on floor ${node.floor}`);
      }
      if (node.category === 'extraction') hasExtraction = true;
      seen[node.category]?.add(node.template.id);
    }
    if (hasExtraction) extractionGraphs++;
  }
  // Every template in each newly picked category is reachable by seeded
  // generation — the categories are not just on the roll table, their whole
  // pools (including the 4 wave-1 extraction templates and the 4 legacy
  // categories' w1_ templates) actually generate.
  for (const c of [...NEW_CATEGORIES, ...LEGACY_ROLL_CATEGORIES, 'extraction']) {
    const total = ALL.filter(t => t.category === c).length;
    assert.equal(seen[c].size, total,
      `${c}: only ${seen[c].size}/${total} templates ever generated`);
  }
  assert.ok(extractionGraphs >= 100,
    `extraction nodes appeared in only ${extractionGraphs}/900 graphs`);
});

test('seeded generation: new categories appear across many seeds, not one lucky graph', () => {
  const graphsWith = {};
  for (const c of [...NEW_CATEGORIES, 'extraction']) graphsWith[c] = 0;
  for (let seed = 100; seed < 1000; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    const present = new Set(Object.values(graph.nodes).map(n => n.category));
    for (const c of Object.keys(graphsWith)) if (present.has(c)) graphsWith[c]++;
  }
  for (const [c, count] of Object.entries(graphsWith)) {
    assert.ok(count >= 50, `${c} appeared in only ${count}/900 graphs`);
  }
});

test('seeded generation stays deterministic and connected with the new pick path', () => {
  const snapshot = graph =>
    JSON.stringify(Object.values(graph.nodes).map(n => `${n.id}:${n.template.id}`).sort());
  for (const seed of [1, 42, 100, 2026, 7777]) {
    const a = ExpeditionGenerator.generate(seed, 5);
    const b = ExpeditionGenerator.generate(seed, 5);
    assert.equal(snapshot(a), snapshot(b), `seed ${seed} produced different graphs`);
    assert.ok(ExpeditionGenerator.validateConnectivity(a), `seed ${seed} graph disconnected`);
  }
  // Non-default depths still generate, connect, and respect minFloor gating.
  for (const depth of [3, 8]) {
    for (let seed = 1; seed <= 20; seed++) {
      const graph = ExpeditionGenerator.generate(seed, depth);
      assert.ok(ExpeditionGenerator.validateConnectivity(graph), `depth ${depth} seed ${seed} disconnected`);
      for (const node of Object.values(graph.nodes)) {
        if (node.category !== 'start' && node.category !== 'boss') {
          assert.ok((node.template.minFloor ?? 1) <= node.floor,
            `depth ${depth} seed ${seed}: ${node.template.id} on floor ${node.floor}`);
        }
      }
    }
  }
});

test('merchant slot and boss node are unchanged by the rewiring', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const graph = ExpeditionGenerator.generate(seed, 5);
    const merchant = Object.values(graph.nodes).find(n => n.category === 'merchant');
    assert.ok(merchant, `seed ${seed} has no merchant node`);
    assert.equal(merchant.floor, 3, `seed ${seed} merchant must sit on floor totalDepth-2`);
    assert.equal(graph.nodes[graph.bossNodeId].category, 'boss');
    // The boss arena rotates by seed across all 18 boss templates now;
    // whatever it is, it must be a boss template with a mech spawn.
    assert.equal(graph.nodes[graph.bossNodeId].template.category, 'boss');
    assert.ok(graph.nodes[graph.bossNodeId].template.spawns.some((s) => s.kind === 'mech'));
    assert.equal(graph.nodes[graph.startNodeId].category, 'start');
    assert.equal(graph.nodes[graph.startNodeId].template.category, 'start');
  }
});

test('RoomGraph generation uses seeded RNG only (no Math.random)', () => {
  const src = readFileSync(new URL('../src/game/expedition/RoomGraph.ts', import.meta.url), 'utf8');
  assert.ok(!src.includes('Math.random'), 'RoomGraph.ts must not call Math.random()');
  assert.ok(src.includes('SeededRandom'), 'RoomGraph.ts must generate from SeededRandom');
});
