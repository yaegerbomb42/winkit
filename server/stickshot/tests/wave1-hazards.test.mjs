// tests/wave1-hazards.test.mjs — Wave 1 hazard batch (3 -> 8):
// low_grav_field, corrosive_rain, emp_deadzone, magma_floor, spore_cloud.
// Registry presence + pinned field values + mechanical distinctness from the
// original 3 + seeded RoomGraph assignment + LevelAdapter carry-through.
// Schema note: these hazards use ONLY the existing SectorHazard fields
// (damagePerTick / tickIntervalMs / slowFactor / appliesTo) so the generic,
// data-driven Wave 0.2 hazard sim can run them with no engine changes.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SECTOR_HAZARDS,
  SECTOR_HAZARD_IDS,
  getSectorHazard,
} from '../src/game/environment/SectorHazards.ts';
import { ExpeditionGenerator } from '../src/game/expedition/RoomGraph.ts';
import { ExpeditionLevelAdapter } from '../src/game/expedition/LevelAdapter.ts';
import { ROOM_TEMPLATES } from '../src/game/expedition/RoomTemplates.ts';

const NEW_HAZARD_IDS = [
  'low_grav_field',
  'corrosive_rain',
  'emp_deadzone',
  'magma_floor',
  'spore_cloud',
];

const ORIGINAL_HAZARD_IDS = ['toxic_sludge', 'cryo_mist', 'arc_surge'];

const VALID_SCOPES = new Set(['ground', 'air', 'all']);

/** Mechanical signature: scope + damage profile + slow. Two hazards with the
 *  same signature would play identically under the generic sim. */
function signature(hazard) {
  return [
    hazard.appliesTo,
    hazard.damagePerTick ?? '-',
    hazard.tickIntervalMs ?? '-',
    hazard.slowFactor ?? '-',
  ].join('|');
}

function sustainedDps(hazard) {
  if (hazard.damagePerTick === undefined || hazard.tickIntervalMs === undefined) return 0;
  return hazard.damagePerTick / (hazard.tickIntervalMs / 1000);
}

test('wave1 hazards: all 5 new hazards are registered (3 -> 8 total)', () => {
  assert.equal(Object.keys(SECTOR_HAZARDS).length, 8);
  assert.equal(SECTOR_HAZARD_IDS.length, 8);
  for (const id of NEW_HAZARD_IDS) {
    assert.ok(SECTOR_HAZARDS[id], `${id} missing from SECTOR_HAZARDS`);
    assert.ok(SECTOR_HAZARD_IDS.includes(id), `${id} missing from SECTOR_HAZARD_IDS`);
    assert.equal(getSectorHazard(id).id, id, `getSectorHazard(${id}) mismatch`);
  }
  for (const id of ORIGINAL_HAZARD_IDS) {
    assert.ok(SECTOR_HAZARDS[id], `original hazard ${id} lost in wave 1`);
  }
});

test('wave1 hazards: pinned field values for each new hazard', () => {
  // Pinned so a later edit that silently re-tunes a hazard fails loudly.
  assert.deepEqual(
    (({ damagePerTick, tickIntervalMs, slowFactor, appliesTo }) => ({
      damagePerTick,
      tickIntervalMs,
      slowFactor,
      appliesTo,
    }))(SECTOR_HAZARDS.low_grav_field),
    { damagePerTick: undefined, tickIntervalMs: undefined, slowFactor: 0.6, appliesTo: 'air' },
  );
  assert.deepEqual(
    (({ damagePerTick, tickIntervalMs, slowFactor, appliesTo }) => ({
      damagePerTick,
      tickIntervalMs,
      slowFactor,
      appliesTo,
    }))(SECTOR_HAZARDS.corrosive_rain),
    { damagePerTick: 3, tickIntervalMs: 750, slowFactor: undefined, appliesTo: 'air' },
  );
  assert.deepEqual(
    (({ damagePerTick, tickIntervalMs, slowFactor, appliesTo }) => ({
      damagePerTick,
      tickIntervalMs,
      slowFactor,
      appliesTo,
    }))(SECTOR_HAZARDS.emp_deadzone),
    { damagePerTick: 20, tickIntervalMs: 4000, slowFactor: undefined, appliesTo: 'all' },
  );
  assert.deepEqual(
    (({ damagePerTick, tickIntervalMs, slowFactor, appliesTo }) => ({
      damagePerTick,
      tickIntervalMs,
      slowFactor,
      appliesTo,
    }))(SECTOR_HAZARDS.magma_floor),
    { damagePerTick: 6, tickIntervalMs: 500, slowFactor: undefined, appliesTo: 'ground' },
  );
  assert.deepEqual(
    (({ damagePerTick, tickIntervalMs, slowFactor, appliesTo }) => ({
      damagePerTick,
      tickIntervalMs,
      slowFactor,
      appliesTo,
    }))(SECTOR_HAZARDS.spore_cloud),
    { damagePerTick: 2, tickIntervalMs: 1000, slowFactor: 0.6, appliesTo: 'all' },
  );
});

test('wave1 hazards: every new entry has valid fields (schema-exact, no new fields)', () => {
  const allowedKeys = new Set([
    'id',
    'name',
    'description',
    'damagePerTick',
    'tickIntervalMs',
    'slowFactor',
    'appliesTo',
  ]);
  for (const id of NEW_HAZARD_IDS) {
    const hazard = SECTOR_HAZARDS[id];
    assert.equal(hazard.id, id, `id must equal registry key for ${id}`);
    assert.equal(typeof hazard.name, 'string');
    assert.ok(hazard.name.trim().length > 0, `empty name for ${id}`);
    assert.equal(typeof hazard.description, 'string');
    assert.ok(hazard.description.trim().length > 0, `empty description for ${id}`);
    for (const key of Object.keys(hazard)) {
      assert.ok(allowedKeys.has(key), `${id} uses non-schema field '${key}'`);
    }
    assert.ok(VALID_SCOPES.has(hazard.appliesTo), `invalid appliesTo for ${id}`);
    if (hazard.damagePerTick !== undefined) {
      assert.ok(
        hazard.damagePerTick > 0 && hazard.damagePerTick <= 25,
        `damagePerTick out of range for ${id}: ${hazard.damagePerTick}`,
      );
      assert.ok(
        hazard.tickIntervalMs !== undefined && hazard.tickIntervalMs >= 250,
        `${id} has damage but no/invalid tickIntervalMs`,
      );
    }
    if (hazard.slowFactor !== undefined) {
      assert.ok(
        hazard.slowFactor > 0 && hazard.slowFactor <= 1,
        `slowFactor out of range for ${id}: ${hazard.slowFactor}`,
      );
    }
    // A hazard must do something: damage, slow, or both.
    assert.ok(
      hazard.damagePerTick !== undefined || hazard.slowFactor !== undefined,
      `${id} has neither damage nor slow`,
    );
  }
});

test('wave1 hazards: no damaging hazard kills a full-health (100 hp) player in under 8s', () => {
  // Sustained DPS ceiling: 100 hp / 8 s = 12.5 dps. Magma floor is the
  // hottest at 12 dps (6 dmg / 0.5 s) and still clears the bar.
  for (const [id, hazard] of Object.entries(SECTOR_HAZARDS)) {
    assert.ok(
      sustainedDps(hazard) <= 12.5,
      `${id} sustains ${sustainedDps(hazard)} dps, over the 12.5 dps ceiling`,
    );
  }
});

test('wave1 hazards: all 8 hazards are mechanically distinct', () => {
  const seen = new Map();
  for (const [id, hazard] of Object.entries(SECTOR_HAZARDS)) {
    const sig = signature(hazard);
    assert.ok(!seen.has(sig), `${id} shares signature '${sig}' with ${seen.get(sig)}`);
    seen.set(sig, id);
  }
  // Each new hazard differs from every original hazard in at least one field.
  for (const newId of NEW_HAZARD_IDS) {
    for (const oldId of ORIGINAL_HAZARD_IDS) {
      assert.notEqual(
        signature(SECTOR_HAZARDS[newId]),
        signature(SECTOR_HAZARDS[oldId]),
        `${newId} is indistinguishable from ${oldId}`,
      );
    }
  }
});

test('wave1 hazards: each new hazard owns a distinct mechanical niche', () => {
  const { low_grav_field: lowGrav, corrosive_rain: rain, emp_deadzone: emp,
    magma_floor: magma, spore_cloud: spore } = SECTOR_HAZARDS;
  const { toxic_sludge: sludge, cryo_mist: mist, arc_surge: surge } = SECTOR_HAZARDS;

  // Magma floor: fastest tick and highest sustained DPS of the pool.
  const allTicks = Object.values(SECTOR_HAZARDS)
    .map(h => h.tickIntervalMs)
    .filter(v => v !== undefined);
  assert.equal(magma.tickIntervalMs, Math.min(...allTicks));
  const allDps = Object.values(SECTOR_HAZARDS).map(sustainedDps);
  assert.equal(sustainedDps(magma), Math.max(...allDps));
  assert.ok(sustainedDps(magma) > sustainedDps(surge), 'magma must out-DPS arc surge');
  assert.ok(sustainedDps(magma) > sustainedDps(sludge), 'magma must out-DPS toxic sludge');

  // EMP dead-zone: slowest tick and heaviest single hit of the pool.
  assert.equal(emp.tickIntervalMs, Math.max(...allTicks));
  const allHits = Object.values(SECTOR_HAZARDS)
    .map(h => h.damagePerTick)
    .filter(v => v !== undefined);
  assert.equal(emp.damagePerTick, Math.max(...allHits));
  assert.ok(emp.damagePerTick > surge.damagePerTick, 'EMP hit must exceed arc surge hit');

  // Spore cloud: the only hazard combining damage AND slow.
  const damageAndSlow = Object.entries(SECTOR_HAZARDS)
    .filter(([, h]) => h.damagePerTick !== undefined && h.slowFactor !== undefined)
    .map(([id]) => id);
  assert.deepEqual(damageAndSlow, ['spore_cloud']);

  // Corrosive rain: the only air-scope damage hazard (grounded players safe).
  const airDamage = Object.entries(SECTOR_HAZARDS)
    .filter(([, h]) => h.appliesTo === 'air' && h.damagePerTick !== undefined)
    .map(([id]) => id);
  assert.deepEqual(airDamage, ['corrosive_rain']);

  // Low-grav field: the only air-scope slow hazard (grounded players unaffected).
  const airSlow = Object.entries(SECTOR_HAZARDS)
    .filter(([, h]) => h.appliesTo === 'air' && h.slowFactor !== undefined)
    .map(([id]) => id);
  assert.deepEqual(airSlow, ['low_grav_field']);

  // Cryo mist is still the only all-scope slow-only hazard; the new slows
  // are scoped (air) or combined with damage, so no stat-clone of the mist.
  const allSlowOnly = Object.entries(SECTOR_HAZARDS)
    .filter(([, h]) => h.appliesTo === 'all' && h.slowFactor !== undefined && h.damagePerTick === undefined)
    .map(([id]) => id);
  assert.deepEqual(allSlowOnly, ['cryo_mist']);
  assert.ok(lowGrav.slowFactor !== mist.slowFactor || lowGrav.appliesTo !== mist.appliesTo);
});

test('wave1 hazards: seeded assignment is deterministic and reaches every new hazard', () => {
  const counts = Object.fromEntries(NEW_HAZARD_IDS.map(id => [id, 0]));
  let hazardous = 0;
  let total = 0;
  for (let seed = 100; seed < 300; seed++) {
    const a = ExpeditionGenerator.generate(seed, 5);
    const b = ExpeditionGenerator.generate(seed, 5);
    const snap = g => JSON.stringify(
      Object.values(g.nodes)
        .map(n => ({ id: n.id, hazardId: n.hazardId ?? null }))
        .sort((x, y) => x.id.localeCompare(y.id)),
    );
    assert.equal(snap(a), snap(b), `seed ${seed} assigned different hazards across runs`);
    for (const node of Object.values(a.nodes)) {
      if (node.category === 'start' || node.category === 'boss') {
        assert.ok(
          node.hazardId === undefined || !NEW_HAZARD_IDS.includes(node.hazardId),
          `seed ${seed} ${node.id} (${node.category}) must never carry a new hazard`,
        );
        continue;
      }
      total++;
      if (node.hazardId !== undefined) {
        hazardous++;
        assert.ok(
          getSectorHazard(node.hazardId),
          `seed ${seed} ${node.id} has unregistered hazardId ${node.hazardId}`,
        );
        if (node.hazardId in counts) counts[node.hazardId]++;
      }
    }
  }
  // Every new hazard actually gets assigned across 200 seeded runs
  // (~25% of ~9 eligible nodes per graph over 8 ids => ~55 each expected).
  for (const id of NEW_HAZARD_IDS) {
    assert.ok(
      counts[id] >= 15,
      `${id} assigned only ${counts[id]} times across seeds 100-299 (expected ~55)`,
    );
  }
  const share = hazardous / total;
  assert.ok(share > 0.05 && share < 0.5, `hazard share out of band: ${(share * 100).toFixed(1)}%`);
});

test('wave1 hazards: LevelAdapter carries each new hazard into a live level', () => {
  for (const hazardId of NEW_HAZARD_IDS) {
    const node = {
      id: `node_1_0_${hazardId}`,
      floor: 1,
      category: 'combat',
      template: ROOM_TEMPLATES.start_staging_area,
      connections: [],
      cleared: false,
      hazardId,
    };
    const level = ExpeditionLevelAdapter.nodeToLevel(node, 'lab');
    assert.ok(level.hazard, `${hazardId} produced no level.hazard`);
    assert.equal(level.hazard.id, hazardId);
    assert.ok(level.spikes.length > 0, `${hazardId} produced no spikes`);
    const z = level.hazard.zone;
    assert.ok(z.x >= 0 && z.y >= 0, `${hazardId} zone has negative coords`);
    assert.ok(
      z.x + z.w <= level.width && z.y + z.h <= level.height,
      `${hazardId} zone exceeds level bounds`,
    );
    assert.ok(
      level.spikes.some(s => s.x === z.x && s.y === z.y && s.w === z.w && s.h === z.h),
      `${hazardId} zone is not mirrored into spikes`,
    );
  }
});

test('wave1 hazards: getSectorHazard still returns undefined for unknown ids', () => {
  assert.equal(getSectorHazard('low_grav'), undefined);
  assert.equal(getSectorHazard('magma'), undefined);
  assert.equal(getSectorHazard('EMP'), undefined);
});
