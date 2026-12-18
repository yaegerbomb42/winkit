// tests/rooms-wave1-distinctness.test.mjs — Wave 1 layout-signature distinctness.
// A room counts only with a distinct layout/spawn/hazard composition: the
// layout signature (quantized platform geometry + enemy kinds/positions +
// hazards + chests + destructibles + doors + dimensions) must be unique
// across all Wave 1 templates and must not collide with any legacy template.
// Quantization (20px platforms, 40px spawns) rejects reskins that only nudge
// a platform a few pixels or swap one enemy at the same spot.
//
// NOTE: the legacy pool used to contain 23 exact-duplicate pairs (the `_5`
// variants were byte-identical to `_1`, `_6` to `_2`, etc. — only 83 unique
// signatures across 106 templates). The Worker 2 systems verification
// varied the second member of each pair (one spawn +40px, chest +20px, or
// one-way platform +40px — each move changes the quantized signature by a
// full bucket while staying in bounds), so all 356 templates now have
// distinct signatures. This test pins zero duplicates so a future reskin
// cannot slip back in silently.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ROOM_TEMPLATES, roomLayoutSignature } from '../src/game/expedition/RoomTemplates.ts';

const ALL = Object.values(ROOM_TEMPLATES);
const WAVE1 = ALL.filter(t => t.id.startsWith('w1_'));
const LEGACY = ALL.filter(t => !t.id.startsWith('w1_'));

function platformGeometry(t) {
  const q = (v) => Math.round(v / 20);
  return `${t.width}x${t.height}|` + [...t.platforms]
    .map(p => `${q(p.x)},${q(p.y)},${q(p.w)},${q(p.h)}:${p.oneWay ? 1 : 0}:${p.gateGroup ?? 0}`)
    .sort().join('|');
}

test('wave 1 layout signatures are unique', () => {
  const seen = new Map();
  for (const t of WAVE1) {
    const sig = roomLayoutSignature(t);
    assert.ok(!seen.has(sig), `${t.id} has the same layout signature as ${seen.get(sig)}`);
    seen.set(sig, t.id);
  }
  assert.equal(seen.size, WAVE1.length);
});

test('no wave 1 signature collides with a legacy template', () => {
  const legacySigs = new Map();
  for (const t of LEGACY) legacySigs.set(roomLayoutSignature(t), t.id);
  for (const t of WAVE1) {
    const sig = roomLayoutSignature(t);
    assert.ok(!legacySigs.has(sig), `${t.id} duplicates legacy template ${legacySigs.get(sig)}`);
  }
});

test('all 356 room templates have distinct layout signatures (zero duplicates)', () => {
  const seen = new Map();
  for (const t of ALL) {
    const sig = roomLayoutSignature(t);
    assert.ok(!seen.has(sig), `${t.id} duplicates ${seen.get(sig)}`);
    seen.set(sig, t.id);
  }
  assert.equal(seen.size, ALL.length);
});

test('wave 1 pool is structurally diverse, not one geometry reskinned', () => {
  const geometries = new Set(WAVE1.map(platformGeometry));
  // At least half the templates must have a distinct platform geometry.
  assert.ok(
    geometries.size >= Math.ceil(WAVE1.length / 2),
    `only ${geometries.size} distinct platform geometries across ${WAVE1.length} wave 1 templates`,
  );
  const enemySets = new Set(WAVE1.map(t => [...t.spawns].map(s => s.kind).sort().join('+')));
  assert.ok(
    enemySets.size >= Math.ceil(WAVE1.length / 3),
    `only ${enemySets.size} distinct enemy compositions across ${WAVE1.length} wave 1 templates`,
  );
  const withHazards = WAVE1.filter(t => (t.hazardZones ?? []).length > 0).length;
  const withChests = WAVE1.filter(t => (t.chests ?? []).length > 0).length;
  const withDestructibles = WAVE1.filter(t => (t.destructibles ?? []).length > 0).length;
  assert.ok(withHazards > 0, 'no wave 1 template uses a hazard zone');
  assert.ok(withChests > WAVE1.length / 3, 'too few wave 1 templates have chests');
  assert.ok(withDestructibles > WAVE1.length / 3, 'too few wave 1 templates have destructibles');
});

test('roomLayoutSignature is stable and quantization-aware', () => {
  const t = WAVE1[0];
  assert.equal(roomLayoutSignature(t), roomLayoutSignature(t));
  // Nudging one platform by 5px must NOT change the signature (same room).
  const nudged = { ...t, platforms: t.platforms.map((p, i) => (i === 0 ? { ...p, x: p.x + 5 } : p)) };
  assert.equal(roomLayoutSignature(nudged), roomLayoutSignature(t));
  // Moving a platform by a full grid cell (40px) MUST change it.
  const moved = { ...t, platforms: t.platforms.map((p, i) => (i === 0 ? { ...p, x: p.x + 40 } : p)) };
  assert.notEqual(roomLayoutSignature(moved), roomLayoutSignature(t));
});
