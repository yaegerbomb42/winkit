// tests/procedural-hazards.test.mjs — Unit tests for the sector hazard registry
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SECTOR_HAZARDS,
  SECTOR_HAZARD_IDS,
  getSectorHazard,
} from '../src/game/environment/SectorHazards.ts';
import { BIOMES } from '../src/game/environment/Biomes.ts';

const VALID_SCOPES = new Set(['ground', 'air', 'all']);

test('hazards: exactly 8 sector hazards are registered', () => {
  assert.equal(Object.keys(SECTOR_HAZARDS).length, 8);
  assert.equal(SECTOR_HAZARD_IDS.length, 8);
});

test('hazards: every entry has a unique id matching its key, plus non-empty name and description', () => {
  const ids = new Set();
  for (const [key, hazard] of Object.entries(SECTOR_HAZARDS)) {
    assert.equal(hazard.id, key, `id must equal registry key for ${key}`);
    assert.ok(!ids.has(hazard.id), `duplicate id: ${hazard.id}`);
    ids.add(hazard.id);
    assert.equal(typeof hazard.name, 'string');
    assert.ok(hazard.name.trim().length > 0, `empty name for ${key}`);
    assert.equal(typeof hazard.description, 'string');
    assert.ok(hazard.description.trim().length > 0, `empty description for ${key}`);
  }
});

test('hazards: every entry has a valid appliesTo scope', () => {
  for (const [key, hazard] of Object.entries(SECTOR_HAZARDS)) {
    assert.ok(
      VALID_SCOPES.has(hazard.appliesTo),
      `invalid appliesTo '${hazard.appliesTo}' for ${key}`,
    );
  }
});

test('hazards: numeric fields are in sane ranges', () => {
  for (const [key, hazard] of Object.entries(SECTOR_HAZARDS)) {
    if (hazard.damagePerTick !== undefined) {
      assert.ok(
        hazard.damagePerTick > 0 && hazard.damagePerTick <= 25,
        `damagePerTick out of range for ${key}: ${hazard.damagePerTick}`,
      );
    }
    if (hazard.tickIntervalMs !== undefined) {
      assert.ok(
        hazard.tickIntervalMs >= 250,
        `tickIntervalMs too fast for ${key}: ${hazard.tickIntervalMs}`,
      );
    }
    if (hazard.slowFactor !== undefined) {
      assert.ok(
        hazard.slowFactor > 0 && hazard.slowFactor <= 1,
        `slowFactor out of range for ${key}: ${hazard.slowFactor}`,
      );
    }
  }
});

test('hazards: the three hazards are mechanically distinct', () => {
  const sludge = SECTOR_HAZARDS.toxic_sludge;
  const mist = SECTOR_HAZARDS.cryo_mist;
  const surge = SECTOR_HAZARDS.arc_surge;
  // DoT ground hazard: damage + fast tick, ground-only, no slow.
  assert.equal(sludge.appliesTo, 'ground');
  assert.ok(sludge.damagePerTick !== undefined && sludge.slowFactor === undefined);
  // Slowing field: slow only, no damage.
  assert.ok(mist.slowFactor !== undefined && mist.damagePerTick === undefined);
  // Periodic burst: heavier damage on a slower tick than the DoT hazard.
  assert.ok(surge.damagePerTick !== undefined && surge.tickIntervalMs !== undefined);
  assert.ok(surge.damagePerTick > sludge.damagePerTick);
  assert.ok(surge.tickIntervalMs > sludge.tickIntervalMs);
});

test('hazards: getSectorHazard returns the right record and undefined for unknown ids', () => {
  assert.equal(getSectorHazard('toxic_sludge'), SECTOR_HAZARDS.toxic_sludge);
  assert.equal(getSectorHazard('cryo_mist').name, 'Cryo Mist');
  assert.equal(getSectorHazard('arc_surge').damagePerTick, 12);
  assert.equal(getSectorHazard('not_a_hazard'), undefined);
  assert.equal(getSectorHazard(''), undefined);
});

test('hazards: SECTOR_HAZARD_IDS lists every registered id exactly once', () => {
  assert.deepEqual(
    [...SECTOR_HAZARD_IDS].sort(),
    Object.keys(SECTOR_HAZARDS).sort(),
  );
});

test('hazards: BIOMES still has exactly 12 keys (regression guard)', () => {
  assert.equal(Object.keys(BIOMES).length, 12);
});
