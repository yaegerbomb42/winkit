// Logic tests for the recovered puckoff source (pure modules only).
// Run: npm test   (node --test tests/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVEL_CAP, getXpForLevel, getLevelFromXp, getLevelProgress,
  getRankFromRP, getRankProgress, getRankName,
} from '../src/utils/leveling.js';
import { ROCKET_PHYSICS, predictBallTrajectory, checkGoal } from '../src/utils/rocketPhysics.js';

test('leveling: level 1 needs 0 xp and progress is clamped', () => {
  assert.equal(getXpForLevel(1), 0);
  assert.equal(getLevelFromXp(0), 1);
  assert.equal(getLevelProgress(0), 0);
  assert.ok(getLevelProgress(getXpForLevel(2) - 1) < 1);
});

test('leveling: xp curve is monotonic and caps at LEVEL_CAP', () => {
  for (let lv = 2; lv <= LEVEL_CAP; lv++) {
    assert.ok(getXpForLevel(lv) > getXpForLevel(lv - 1), `level ${lv}`);
    assert.equal(getLevelFromXp(getXpForLevel(lv)), lv);
  }
  assert.equal(getLevelFromXp(Number.MAX_SAFE_INTEGER), LEVEL_CAP);
  assert.equal(getLevelProgress(Number.MAX_SAFE_INTEGER), 1);
});

test('leveling: ranks and RP tiers pick the highest met threshold', () => {
  assert.equal(getRankName(1), 'Private');
  assert.equal(getRankName(55), 'Commander');
  assert.equal(getRankName(999), 'Commander');
  assert.equal(getRankFromRP(-5).id, 'bronze');
  assert.equal(getRankFromRP(25000).id, 'divine');
  assert.equal(getRankProgress(25000), 1);
  assert.ok(getRankProgress(1500) > 0 && getRankProgress(1500) < 1);
});

test('rocketPhysics: constants are sane', () => {
  const f = ROCKET_PHYSICS.field;
  assert.ok(f.width > 0 && f.length > f.width && f.goalWidth < f.width);
  assert.ok(ROCKET_PHYSICS.ball.gravity[1] < 0, 'gravity pulls down');
});

test('rocketPhysics: trajectory stays finite and inside the arena', () => {
  const pts = predictBallTrajectory([0, 5, 0], [3, 8, 12]);
  assert.ok(pts.length > 10);
  for (const [x, y, z] of pts) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
    assert.ok(Math.abs(x) <= ROCKET_PHYSICS.field.width / 2 + 1e-6);
    assert.ok(y >= 0 && y <= ROCKET_PHYSICS.field.wallHeight + 1e-6);
  }
});

test('config: dev fallback server + regions shape (no env leakage)', async () => {
  const { CONFIG, REGIONS } = await import('../src/utils/config.js');
  // Under plain node import.meta.env is undefined: must not throw, and the
  // non-production fallback is the local dev server.
  assert.equal(CONFIG.SERVER_URL, 'http://localhost:3002');
  assert.equal(REGIONS[0].url, CONFIG.SERVER_URL);
  assert.ok(REGIONS.some((r) => r.id === 'eu-west'));
  assert.equal(CONFIG.CLIENT.VERSION, '0.9.0');
});

test('rocketPhysics: goal detection honours plane, width and height', () => {
  const L = ROCKET_PHYSICS.field.length;
  assert.equal(checkGoal([0, 1, L / 2 + 1], L), 'blue');
  assert.equal(checkGoal([0, 1, -L / 2 - 1], L), 'orange');
  assert.equal(checkGoal([0, 1, 0], L), null);
  assert.equal(checkGoal([999, 1, L / 2 + 1], L), null, 'wide of the goal');
  assert.equal(checkGoal([0, 999, L / 2 + 1], L), null, 'over the bar');
  assert.equal(checkGoal(null, L), null);
});
