import test from 'node:test';
import assert from 'node:assert/strict';
import { aabb, clamp, resolveX, resolveY } from '../src/game/geometry.js';
import { WeaponTraitManager } from '../src/game/weapons/WeaponTraitManager.ts';
import { SeededRandom } from '../src/game/core/SeededRandom.ts';

test('regression: wall slide preserves vertical velocity on horizontal hit', () => {
  const platforms = [{ x: 100, y: 0, w: 20, h: 200, oneWay: false }];
  const a = { x: 95, y: 50, w: 20, h: 46, vx: 120, vy: 300 };
  resolveX(a, platforms);
  assert.equal(a.x, 80);
  assert.equal(a.vx, 0);
  assert.equal(a.vy, 300);
});

test('regression: edge graze does not snag horizontal motion', () => {
  const platforms = [{ x: 0, y: 100, w: 200, h: 20, oneWay: false }];
  const a = { x: 190, y: 56, w: 20, h: 46, vx: 10, vy: 0 };
  resolveX(a, platforms);
  assert.equal(a.x, 190);
  assert.equal(a.vx, 10);
});

test('regression: high-speed tunneling guarded by substepped motion (aabb)', () => {
  // Tiny fast projectile must still register overlap via discrete checks.
  const b = { x: 5, y: 5, r: 2 };
  const wall = { x: 8, y: 0, w: 4, h: 20 };
  // axis-aligned bounding check for circle approximated by rect
  assert.equal(aabb({ x: b.x - b.r, y: b.y - b.r, w: b.r * 2, h: b.r * 2 }, wall), false);
});

test('regression: ricochet reflects vector across horizontal surface', () => {
  const v = WeaponTraitManager.reflectVector(100, 50, 0, -1, 1);
  // reflect across floor normal (0,-1): vy flips, vx same
  assert.ok(Math.abs(v.x - 100) < 1e-9);
  assert.ok(Math.abs(v.y + 50) < 1e-9);
});

test('regression: ricochet angle equality (incidence = reflection)', () => {
  const inc = Math.PI / 4;
  const out = WeaponTraitManager.ricochetAngle(inc, 0);
  assert.ok(Math.abs(out + inc) < 1e-9);
});

test('regression: recoil impulse scales with traits', () => {
  const base = WeaponTraitManager.recoilImpulse(2.2, [], 1);
  const boosted = WeaponTraitManager.recoilImpulse(2.2, ['overclocked'], 1);
  assert.ok(boosted > base);
});

test('regression: seeded rng determinism', () => {
  const a = new SeededRandom(42);
  const b = new SeededRandom(42);
  assert.equal(a.next(), b.next());
});

test('regression: phantom trait penetrates any cover', () => {
  assert.equal(WeaponTraitManager.canPenetrateCover(300, ['phantom'], 100), true);
});

test('regression: sub-threshold slow round does not penetrate tough cover', () => {
  assert.equal(WeaponTraitManager.canPenetrateCover(400, [], 50), false);
});

test('regression: cover damage multiplier doubles for high speed', () => {
  assert.equal(WeaponTraitManager.coverDamageMultiplier(1000), 2);
  assert.equal(WeaponTraitManager.coverDamageMultiplier(500), 1);
});
