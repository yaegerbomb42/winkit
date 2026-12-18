// tests/rooms-wave1-validation.test.mjs — Wave 1 room template validator.
// Every Wave 1 template (id prefix `w1_`) must pass the full validator:
// in-bounds geometry, doors on an edge with no solid overlap and a platform
// under the sill, grounded spawns/chests/destructibles/hazard zones, allowed
// spawn kinds, sane weight/minFloor gating, and per-category content rules.
// Legacy templates (the original 106) are held to the basic in-bounds +
// spawn-kind checks only: several ship with no content at all
// (e.g. platform_challenge_1..6 have no spawns, chests or gates) and a
// stricter rule would fail on pre-existing data this wave does not own.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ROOM_TEMPLATES } from '../src/game/expedition/RoomTemplates.ts';

const ALL = Object.values(ROOM_TEMPLATES);
const WAVE1 = ALL.filter(t => t.id.startsWith('w1_'));
const LEGACY = ALL.filter(t => !t.id.startsWith('w1_'));

const ALLOWED_SPAWN_KINDS = new Set([
  'walker', 'shooter', 'jumper', 'brute', 'drone', 'turret',
  'sniper', 'shield', 'gunner', 'mech', 'gen', 'armored_commander',
]);

// Ground spawns stand on a platform; drones hover and are exempt.
const FLYERS = new Set(['drone']);

const COMBAT_CATEGORIES = new Set([
  'combat', 'sniper_gauntlet', 'survival_arena', 'elite', 'boss',
  'ambush', 'gauntlet', 'arena', 'vertical', 'low_grav',
]);

function assertRectInBounds(rect, t, label) {
  assert.ok(rect.x >= 0 && rect.y >= 0, `${t.id} ${label} has negative coords`);
  assert.ok(
    rect.x + rect.w <= t.width && rect.y + rect.h <= t.height,
    `${t.id} ${label} exceeds room bounds (${t.width}x${t.height})`,
  );
}

function platformTopUnder(t, x, feetY, tolerance = 8) {
  return t.platforms.some(
    p => Math.abs(p.y - feetY) <= tolerance && x >= p.x - 12 && x <= p.x + p.w + 12,
  );
}

function assertDoors(t) {
  assert.ok(t.doors.length > 0, `${t.id} needs at least one door`);
  for (const d of t.doors) {
    assertRectInBounds(d, t, 'door');
    const onEdge =
      (d.side === 'left' && d.x === 0) ||
      (d.side === 'right' && d.x + d.w === t.width) ||
      (d.side === 'top' && d.y === 0) ||
      (d.side === 'bottom' && d.y + d.h === t.height);
    assert.ok(onEdge, `${t.id} door on side ${d.side} is not on that edge`);
    // No solid platform may block the doorway.
    for (const p of t.platforms) {
      if (p.oneWay) continue;
      const overlap =
        d.x < p.x + p.w && d.x + d.w > p.x && d.y < p.y + p.h && d.y + d.h > p.y;
      assert.ok(!overlap, `${t.id} door is blocked by solid platform at ${p.x},${p.y}`);
    }
    // A platform top must sit within jump reach below the door sill so the
    // player can actually step through it.
    const sill = d.y + d.h;
    const supported = t.platforms.some(
      p => p.y >= sill - 220 && p.y <= sill + 10 &&
        d.x + d.w > p.x && d.x < p.x + p.w,
    );
    assert.ok(supported, `${t.id} door on ${d.side} has no platform under its sill`);
  }
}

function assertSpawns(t) {
  for (const s of t.spawns) {
    assert.ok(ALLOWED_SPAWN_KINDS.has(s.kind), `${t.id} disallowed spawn kind ${s.kind}`);
    assert.ok(s.x >= 0 && s.x <= t.width, `${t.id} spawn x out of bounds`);
    assert.ok(s.y >= 0 && s.y <= t.height, `${t.id} spawn y out of bounds`);
    if (!FLYERS.has(s.kind)) {
      assert.ok(
        platformTopUnder(t, s.x, s.y + 40),
        `${t.id} ${s.kind} spawn at ${s.x},${s.y} is not standing on a platform`,
      );
    }
    // A ground spawn must not start inside a chest or destructible.
    for (const c of t.chests ?? []) {
      assert.ok(
        !(s.x >= c.x && s.x <= c.x + c.w && s.y + 20 >= c.y && s.y + 20 <= c.y + c.h),
        `${t.id} ${s.kind} spawn overlaps a chest`,
      );
    }
    for (const d of t.destructibles ?? []) {
      assert.ok(
        !(s.x >= d.x && s.x <= d.x + d.w && s.y + 20 >= d.y && s.y + 20 <= d.y + d.h),
        `${t.id} ${s.kind} spawn overlaps a destructible`,
      );
    }
  }
}

function assertGroundedRects(t) {
  for (const c of t.chests ?? []) {
    assertRectInBounds(c, t, 'chest');
    assert.ok(
      platformTopUnder(t, c.x + c.w / 2, c.y + c.h),
      `${t.id} chest at ${c.x},${c.y} is not sitting on a platform`,
    );
  }
  for (const d of t.destructibles ?? []) {
    assertRectInBounds(d, t, 'destructible');
    assert.ok(
      platformTopUnder(t, d.x + d.w / 2, d.y + d.h),
      `${t.id} destructible at ${d.x},${d.y} is not sitting on a platform`,
    );
  }
  for (const h of t.hazardZones ?? []) {
    assertRectInBounds(h, t, 'hazardZone');
    assert.ok(
      platformTopUnder(t, h.x + h.w / 2, h.y + h.h),
      `${t.id} hazard zone at ${h.x},${h.y} is not sitting on a platform`,
    );
  }
}

function assertCategoryContent(t) {
  const kinds = t.spawns.map(s => s.kind);
  if (COMBAT_CATEGORIES.has(t.category)) {
    assert.ok(t.spawns.length >= 2, `${t.id} (${t.category}) needs >= 2 spawns`);
  }
  if (t.category === 'boss') {
    assert.ok(kinds.includes('mech'), `${t.id} boss room needs a mech spawn`);
    assert.ok(kinds.filter(k => k === 'gen').length >= 2, `${t.id} boss room needs >= 2 gen pylons`);
  }
  if (t.category === 'elite') {
    assert.ok(kinds.includes('armored_commander'), `${t.id} elite room needs an armored_commander`);
  }
  if (t.category === 'sniper_gauntlet') {
    assert.ok(kinds.includes('sniper'), `${t.id} sniper gauntlet needs a sniper`);
  }
  if (t.category === 'explosive_challenge') {
    assert.ok((t.destructibles ?? []).length >= 4, `${t.id} explosive room needs >= 4 destructibles`);
  }
  if (t.category === 'treasure_vault' || t.category === 'vault') {
    assert.ok((t.chests ?? []).length >= 2, `${t.id} vault needs >= 2 chests`);
  }
  if (t.category === 'puzzle_room') {
    const hasGate = t.platforms.some(p => p.gateGroup !== undefined);
    assert.ok(hasGate || (t.chests ?? []).length >= 1, `${t.id} puzzle room needs a gate or a chest`);
  }
  if (t.category === 'platform_challenge') {
    assert.ok((t.chests ?? []).length >= 1, `${t.id} platform room needs >= 1 chest`);
  }
  if (['merchant', 'medical_station', 'secret_room', 'weapon_lab', 'extraction', 'rescue_room'].includes(t.category)) {
    assert.ok(
      (t.chests ?? []).length >= 1 || t.spawns.length >= 1,
      `${t.id} (${t.category}) needs >= 1 chest or spawn`,
    );
  }
  // Every Wave 1 room must have something in it: a spawn, a chest, a
  // destructible, a hazard zone, or a puzzle gate.
  const hasContent =
    t.spawns.length > 0 || (t.chests ?? []).length > 0 ||
    (t.destructibles ?? []).length > 0 || (t.hazardZones ?? []).length > 0 ||
    t.platforms.some(p => p.gateGroup !== undefined);
  assert.ok(hasContent, `${t.id} has no content (no spawn, chest, destructible, hazard or gate)`);
}

function assertGating(t) {
  if (t.weight !== undefined) {
    assert.ok(Number.isInteger(t.weight) && t.weight >= 1 && t.weight <= 3,
      `${t.id} weight ${t.weight} must be an integer 1..3`);
  }
  if (t.minFloor !== undefined) {
    assert.ok(Number.isInteger(t.minFloor) && t.minFloor >= 1 && t.minFloor <= 4,
      `${t.id} minFloor ${t.minFloor} must be an integer 1..4`);
  }
}

test('wave 1 templates exist and are uniquely identified', () => {
  assert.ok(WAVE1.length > 0, 'no wave 1 templates found');
  const ids = WAVE1.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate wave 1 template ids');
  const names = WAVE1.map(t => t.name);
  assert.equal(new Set(names).size, names.length, 'duplicate wave 1 template names');
  for (const t of WAVE1) {
    assert.equal(t.id.startsWith('w1_'), true);
    assert.ok(t.name.length > 0, `${t.id} needs a name`);
    assert.ok(t.width >= 600 && t.width <= 2000, `${t.id} width ${t.width} out of range`);
    assert.ok(t.height >= 400 && t.height <= 1000, `${t.id} height ${t.height} out of range`);
    assert.ok(t.platforms.length > 0, `${t.id} needs at least one platform`);
    // A solid floor/ceiling pair anchors every room.
    assert.ok(t.platforms.some(p => !p.oneWay), `${t.id} needs at least one solid platform`);
  }
});

test('every wave 1 template passes the full validator', () => {
  for (const t of WAVE1) {
    assertDoors(t);
    for (const p of t.platforms) assertRectInBounds(p, t, 'platform');
    assertSpawns(t);
    assertGroundedRects(t);
    assertCategoryContent(t);
    assertGating(t);
  }
});

test('legacy templates pass basic in-bounds + spawn-kind checks', () => {
  for (const t of LEGACY) {
    assert.ok(t.doors.length > 0, `${t.id} needs at least one door`);
    for (const d of t.doors) assertRectInBounds(d, t, 'door');
    for (const p of t.platforms) assertRectInBounds(p, t, 'platform');
    for (const c of t.chests ?? []) assertRectInBounds(c, t, 'chest');
    for (const d of t.destructibles ?? []) assertRectInBounds(d, t, 'destructible');
    for (const h of t.hazardZones ?? []) assertRectInBounds(h, t, 'hazardZone');
    for (const s of t.spawns) {
      assert.ok(ALLOWED_SPAWN_KINDS.has(s.kind), `${t.id} disallowed spawn kind ${s.kind}`);
      assert.ok(s.x >= 0 && s.x <= t.width, `${t.id} spawn x out of bounds`);
      assert.ok(s.y >= 0 && s.y <= t.height, `${t.id} spawn y out of bounds`);
    }
  }
});
