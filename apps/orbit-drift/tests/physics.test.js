import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STEP, MAX_ACCEL, SOFTENING, createShip, gravityAt, stepShip,
  checkCollision, predictPath, orbitalSpeed, specificEnergy, speedOf,
} from '../src/physics.js';
import { muForRadius } from '../src/course.js';

const planet = (x = 500, y = 500, radius = 50) => ({
  x, y, radius, mu: muForRadius(radius), kind: 'planet', color: '#7dd3fc',
});

test('gravity is inverse-square: doubling distance quarters acceleration', () => {
  const p = planet();
  const near = gravityAt(p.x + 120, p.y, [p], { softening: 0, maxAccel: Infinity });
  const far = gravityAt(p.x + 240, p.y, [p], { softening: 0, maxAccel: Infinity });
  assert.ok(Math.abs(near.mag - p.mu / (120 * 120)) < 1e-6, `near ${near.mag} vs ${p.mu / 14400}`);
  assert.ok(Math.abs(far.mag - near.mag / 4) < 1e-9);
  assert.ok(near.ax < 0, 'gravity pulls toward the planet');
  assert.ok(Math.abs(near.ay) < 1e-9);
});

test('softening bounds acceleration very close to a body centre', () => {
  const p = planet();
  const g = gravityAt(p.x + 2, p.y + 1, [p]);
  assert.ok(Number.isFinite(g.mag));
  assert.ok(g.mag <= MAX_ACCEL, `mag ${g.mag} exceeds clamp`);
  assert.ok(SOFTENING > 0);
});

test('max accel clamp limits a huge mass', () => {
  const heavy = { x: 0, y: 0, radius: 40, mu: 1e12, kind: 'planet' };
  const g = gravityAt(60, 0, [heavy]);
  assert.ok(Math.abs(g.mag - MAX_ACCEL) < 1e-6, `clamped mag ${g.mag}`);
  assert.ok(g.ax < 0);
});

test('no bodies: ship coasts in a straight line at constant speed', () => {
  const ship = createShip(100, 100, 0);
  ship.vx = 120;
  ship.vy = -40;
  for (let i = 0; i < 60; i++) stepShip(ship, [], {}, STEP);
  assert.ok(Math.abs(speedOf(ship) - Math.hypot(120, 40)) < 1e-9);
  assert.ok(Math.abs(ship.x - (100 + 120)) < 1);
  assert.ok(Math.abs(ship.y - (100 - 40)) < 1);
});

test('thrust accelerates along facing and drains fuel; boost drains faster', () => {
  const a = createShip(0, 0, 0);
  const ev = stepShip(a, [], { thrust: true }, STEP);
  assert.equal(ev.thrusting, true);
  assert.ok(a.vx > 0 && Math.abs(a.vy) < 1e-9);
  assert.ok(a.fuel < 100);

  const b = createShip(0, 0, 0);
  stepShip(b, [], { thrust: true, boost: true }, STEP);
  assert.ok(b.vx > a.vx, 'boost is stronger than plain thrust');
  assert.ok(b.fuel < a.fuel, 'boost drains more fuel');

  const empty = createShip(0, 0, 0);
  empty.fuel = 0;
  const evEmpty = stepShip(empty, [], { thrust: true }, STEP);
  assert.equal(evEmpty.thrusting, false);
  assert.equal(empty.vx, 0);
});

test('rotation turns the ship and wraps the angle', () => {
  const s = createShip(0, 0, Math.PI - 0.01);
  stepShip(s, [], { right: true }, STEP);
  assert.ok(s.angle > -Math.PI && s.angle <= Math.PI);
  const t = createShip(0, 0, 0);
  stepShip(t, [], { left: true }, STEP);
  assert.ok(t.angle < 0);
});

test('circular orbit stays bounded and finite for 12 simulated seconds', () => {
  const p = planet(0, 0, 50);
  const dist = 160;
  const ship = createShip(dist, 0, 0);
  ship.vy = orbitalSpeed(p.mu, dist);
  ship.vx = 0;
  const e0 = specificEnergy(ship, p);
  let minD = Infinity;
  let maxD = 0;
  let crashed = null;
  for (let i = 0; i < 60 * 12; i++) {
    const ev = stepShip(ship, [p], {}, STEP);
    if (ev.crashed) { crashed = ev.crashed; break; }
    const d = Math.hypot(ship.x - p.x, ship.y - p.y);
    minD = Math.min(minD, d);
    maxD = Math.max(maxD, d);
    assert.ok(Number.isFinite(ship.x) && Number.isFinite(ship.y));
    assert.ok(Number.isFinite(ship.vx) && Number.isFinite(ship.vy));
  }
  assert.equal(crashed, null, 'a clean circular orbit must not crash');
  assert.ok(minD > p.radius + 20, `min distance ${minD} too close`);
  assert.ok(maxD < dist * 2.2, `max distance ${maxD} drifted too far`);
  const e1 = specificEnergy(ship, p);
  // Symplectic integration: energy should not blow up by an order of magnitude.
  assert.ok(Math.abs(e1) < Math.abs(e0) * 3 + 1, `energy ${e0} -> ${e1}`);
});

test('head-on approach crashes on the planet surface', () => {
  const p = planet(500, 500, 50);
  const ship = createShip(500, 380, Math.PI / 2);
  ship.vy = 200;
  let hit = false;
  for (let i = 0; i < 60 * 3 && !hit; i++) {
    const ev = stepShip(ship, [p], {}, STEP);
    if (ev.crashed) hit = true;
  }
  assert.ok(hit);
  assert.ok(checkCollision(p.x + p.radius, p.y, [p]));
  assert.equal(checkCollision(p.x + p.radius + 80, p.y, [p]), null);
});

test('black hole captures the ship inside its horizon disc', () => {
  const bh = { x: 0, y: 0, radius: 27, mu: muForRadius(60), kind: 'blackhole' };
  assert.ok(checkCollision(15, 0, [bh]));
  assert.equal(checkCollision(90, 0, [bh]), null);
});

test('soft world bounds bounce the ship back inside', () => {
  const world = { width: 400, height: 300 };
  const ship = createShip(8, 150, Math.PI);
  ship.vx = -200;
  const ev = stepShip(ship, [], { thrust: true }, STEP, { world });
  assert.ok(ship.x >= 11);
  assert.ok(ship.vx > 0, 'velocity reflected by the bound');
  assert.equal(ev.hitBounds, true);
});

test('predictPath coasts, stays finite, and stops at a planet', () => {
  const p = planet(500, 450, 50);
  const ship = createShip(500, 300, Math.PI / 2);
  ship.vy = 180;
  const pts = predictPath(ship, [p], { steps: 90, world: { width: 1000, height: 900 } });
  assert.ok(pts.length > 5);
  assert.ok(pts.every((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y)));
  const last = pts[pts.length - 1];
  assert.ok(Math.hypot(last.x - p.x, last.y - p.y) >= p.radius - 30,
    'path stops before plunging into the planet core');
  // Original ship is untouched by prediction.
  assert.equal(ship.x, 500);
  assert.equal(ship.vy, 180);
});

test('slingshot: a close pass gains speed from gravity alone', () => {
  const p = planet(0, 0, 50);
  // Start up-left moving rightwards, dive past the planet's top edge.
  const ship = createShip(-260, -95, 0);
  ship.vx = 150;
  ship.vy = 30;
  const v0 = speedOf(ship);
  let vmax = v0;
  for (let i = 0; i < 60 * 4; i++) {
    const ev = stepShip(ship, [p], {}, STEP);
    if (ev.crashed) break;
    vmax = Math.max(vmax, speedOf(ship));
  }
  assert.ok(vmax > v0 * 1.12, `speed ${v0} -> peak ${vmax} should gain from the assist`);
});
