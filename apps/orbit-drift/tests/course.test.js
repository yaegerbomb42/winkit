import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateCourse, generateSurvival, dailyCourse, survivalBodyPosition,
  GATE_RADIUS, WORLD_WIDTH, WORLD_HEIGHT,
} from '../src/course.js';
import { dailySeed, dailyString, hashSeed, mulberry32, createRng } from '../src/rng.js';

test('mulberry32 is deterministic and stays in [0,1)', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const seqA = [a(), a(), a(), a(), a()];
  const seqB = [b(), b(), b(), b(), b()];
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA.every((v) => v >= 0 && v < 1));
  const c = mulberry32(43);
  assert.notEqual(c(), seqA[0]);
});

test('daily seed: same UTC date gives the same course, different dates differ', () => {
  const d1 = new Date('2026-12-16T10:00:00Z');
  const d2 = new Date('2026-12-16T23:59:59Z');
  const d3 = new Date('2026-12-17T00:00:00Z');
  assert.equal(dailyString(d1), '2026-12-16');
  assert.equal(dailySeed(d1), dailySeed(d2));
  assert.notEqual(dailySeed(d1), dailySeed(d3));
  const c1 = dailyCourse(d1);
  const c2 = dailyCourse(d2);
  const c3 = dailyCourse(d3);
  assert.deepEqual(c1, c2);
  assert.notDeepEqual(c1.planets, c3.planets);
  assert.equal(c1.seedLabel, 'daily:2026-12-16');
});

test('same seed reproduces the identical course; different seeds differ', () => {
  const a = generateCourse(12345, { label: 'x' });
  const b = generateCourse(12345, { label: 'x' });
  assert.deepEqual(a, b);
  const c = generateCourse(54321, { label: 'x' });
  assert.notDeepEqual(a.planets, c.planets);
  const s = generateCourse('nebula-42', { label: 'nebula-42' });
  const s2 = generateCourse('nebula-42', { label: 'nebula-42' });
  assert.deepEqual(s, s2);
  assert.equal(s.seed, hashSeed('nebula-42'));
});

test('courses are valid: gates and start clear every planet, gates ordered', () => {
  for (const seed of [1, 7, 42, 999, 20261216, 31337]) {
    const course = generateCourse(seed);
    assert.ok(course.planets.length >= 5, `seed ${seed}: planets`);
    assert.ok(course.gates.length >= 4 && course.gates.length <= 10, `seed ${seed}: gates`);
    course.gates.forEach((g, i) => {
      assert.equal(g.index, i);
      assert.ok(g.x > 0 && g.x < WORLD_WIDTH && g.y > 0 && g.y < WORLD_HEIGHT);
      for (const p of course.planets) {
        const d = Math.hypot(p.x - g.x, p.y - g.y);
        assert.ok(d > p.radius + GATE_RADIUS + 40, `seed ${seed} gate ${i} inside planet (d=${d})`);
      }
    });
    assert.equal(course.gates[course.gates.length - 1].isFinish, true);
    for (const p of course.planets) {
      const d = Math.hypot(p.x - course.start.x, p.y - course.start.y);
      assert.ok(d > p.radius + 120, `seed ${seed}: start too close to a planet`);
    }
    // Gates are reasonably spread out.
    for (let i = 0; i < course.gates.length; i++) {
      for (let j = i + 1; j < course.gates.length; j++) {
        const a = course.gates[i];
        const b = course.gates[j];
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 200, `seed ${seed}: gates ${i}/${j} overlap`);
      }
    }
    // Planets are separated and inside the world.
    for (const p of course.planets) {
      assert.ok(p.radius >= 30 && p.radius <= 70);
      assert.ok(p.mu > 0);
      assert.ok(p.x > p.radius && p.x < WORLD_WIDTH - p.radius);
      assert.ok(p.y > p.radius && p.y < WORLD_HEIGHT - p.radius);
    }
  }
});

test('survival course has a black hole, moving wells, debris and fuel cells', () => {
  const a = generateSurvival(777, { label: 's' });
  const b = generateSurvival(777, { label: 's' });
  assert.deepEqual(a, b);
  assert.ok(a.planets.some((p) => p.kind === 'blackhole'));
  assert.ok(a.planets.filter((p) => p.moving).length >= 2);
  assert.ok(a.debris.length >= 5);
  assert.ok(a.fuelCells.length >= 3);
  for (const cell of a.fuelCells) {
    for (const p of a.planets) {
      assert.ok(Math.hypot(p.x - cell.x, p.y - cell.y) > p.radius + 60);
    }
  }
  // Moving well positions are pure functions of time and stay near their anchor band.
  const moving = a.planets.find((p) => p.moving);
  const at0 = survivalBodyPosition(moving, 0);
  const at10 = survivalBodyPosition(moving, 10);
  assert.deepEqual(survivalBodyPosition(moving, 10), at10);
  assert.ok(Math.abs(at10.x - moving.baseX) <= moving.ampX + 1e-9);
  assert.ok(Math.abs(at10.y - moving.baseY) <= moving.ampY + 1e-9);
  assert.ok(Number.isFinite(at0.x) && Number.isFinite(at0.y));
});

test('createRng helpers are bounded', () => {
  const rng = createRng(99);
  for (let i = 0; i < 200; i++) {
    const v = rng.int(3, 7);
    assert.ok(v >= 3 && v <= 7 && Number.isInteger(v));
    const r = rng.range(-2, 5);
    assert.ok(r >= -2 && r < 5);
  }
});
