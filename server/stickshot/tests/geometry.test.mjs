import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aabb,
  clamp,
  solidPointAt,
  resolveX,
  resolveY,
} from '../src/game/geometry.js';

test('aabb: separated or edge-sharing boxes do not collide', () => {
  const box = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(aabb(box, { x: 11, y: 0, w: 10, h: 10 }), false);
  assert.equal(aabb(box, { x: 10, y: 0, w: 10, h: 10 }), false); // shared edge
  assert.equal(aabb(box, { x: 0, y: 10, w: 10, h: 10 }), false); // shared top edge
});

test('aabb: overlapping or contained boxes collide', () => {
  const box = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(aabb(box, { x: 9, y: 0, w: 10, h: 10 }), true);
  assert.equal(aabb(box, { x: 5, y: 5, w: 4, h: 4 }), true); // containment
});

test('clamp: bounds a value', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
});

test('solidPointAt: only solid (non-one-way) platforms block', () => {
  const platforms = [
    { x: 0, y: 100, w: 100, h: 20, oneWay: false },
    { x: 200, y: 100, w: 100, h: 16, oneWay: true },
  ];
  assert.equal(solidPointAt(platforms, 50, 110), true);
  assert.equal(solidPointAt(platforms, 250, 108), false); // inside one-way: skipped
  assert.equal(solidPointAt(platforms, 50, 150), false); // empty space
});

test('resolveX: pushes a body out of a wall to the left and zeroes vx', () => {
  const platforms = [{ x: 100, y: 0, w: 20, h: 200, oneWay: false }];
  const a = { x: 95, y: 50, w: 20, h: 46, vx: 0 };
  resolveX(a, platforms);
  assert.equal(a.x, 80); // platform.x - a.w
  assert.equal(a.vx, 0);
});

test('resolveX: pushes a body out of a wall to the right', () => {
  const platforms = [{ x: 100, y: 0, w: 20, h: 200, oneWay: false }];
  const a = { x: 105, y: 50, w: 20, h: 46, vx: 0 };
  resolveX(a, platforms);
  assert.equal(a.x, 120); // platform.x + platform.w
  assert.equal(a.vx, 0);
});

test('resolveX: ignores a floor-edge graze (vertical overlap < 3)', () => {
  const platforms = [{ x: 0, y: 100, w: 200, h: 20, oneWay: false }];
  // Box sits just above the platform and dips only 2px into its top: that is
  // a step-on, not a wall hit, so it must not be shoved sideways.
  const a = { x: 190, y: 56, w: 20, h: 46, vx: 10 };
  resolveX(a, platforms);
  assert.equal(a.x, 190); // untouched: we are standing on / stepping off
  assert.equal(a.vx, 10);
});

test('resolveY: lands a falling body on top of a solid platform', () => {
  const platforms = [{ x: 0, y: 100, w: 100, h: 20, oneWay: false }];
  const a = { x: 50, y: 58, w: 20, h: 46, vy: 500, grounded: false };
  resolveY(a, 8, 96, false, platforms);
  assert.equal(a.y, 54); // platform.y - a.h
  assert.equal(a.vy, 0);
  assert.equal(a.grounded, true);
});

test('resolveY: parks a body under the underside of a solid platform', () => {
  const platforms = [{ x: 0, y: 100, w: 100, h: 20, oneWay: false }];
  const a = { x: 50, y: 108, w: 20, h: 46, vy: -500, grounded: false };
  resolveY(a, -8, 154, false, platforms);
  assert.equal(a.y, 120); // platform.y + platform.h
  assert.equal(a.vy, 0);
  assert.equal(a.grounded, false);
});

test('resolveY: a one-way slab lands a body falling from above', () => {
  const platforms = [{ x: 0, y: 100, w: 100, h: 16, oneWay: true }];
  const a = { x: 50, y: 58, w: 20, h: 46, vy: 400, grounded: false };
  resolveY(a, 8, 96, false, platforms);
  assert.equal(a.y, 54);
  assert.equal(a.grounded, true);
});

test('resolveY: a one-way slab does not catch a body rising from below', () => {
  const platforms = [{ x: 0, y: 100, w: 100, h: 16, oneWay: true }];
  const a = { x: 50, y: 118, w: 20, h: 46, vy: -400, grounded: false };
  resolveY(a, -4, 168, false, platforms);
  assert.equal(a.y, 118); // passes through untouched
  assert.equal(a.grounded, false);
});

test('resolveY: drop-through passes a one-way slab', () => {
  const platforms = [{ x: 0, y: 100, w: 100, h: 16, oneWay: true }];
  const a = { x: 50, y: 58, w: 20, h: 46, vy: 300, grounded: false };
  resolveY(a, 8, 96, true, platforms);
  assert.equal(a.y, 58); // unchanged: dropped through
  assert.equal(a.grounded, false);
});

test('resolveY: a one-way slab is skipped when the body was already below its top', () => {
  const platforms = [{ x: 0, y: 100, w: 100, h: 16, oneWay: true }];
  const a = { x: 50, y: 40, w: 20, h: 46, vy: 300, grounded: false };
  resolveY(a, 8, 110, false, platforms); // prevBottom below slab top
  assert.equal(a.y, 40); // still passes through
  assert.equal(a.grounded, false);
});
