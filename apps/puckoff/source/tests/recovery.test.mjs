// Logic tests for the recovered puckoff source (pure modules only).
// Run: npm test   (node --test tests/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVEL_CAP, RANK_TIERS, getXpForLevel, getLevelFromXp, getLevelProgress,
  getRankFromRP, getRankProgress, getRankName,
} from '../src/utils/leveling.js';
import { ROCKET_PHYSICS, predictBallTrajectory, checkGoal } from '../src/utils/rocketPhysics.js';
import {
  mergeProfile, applyInventoryUpdates, increment, arrayUnion, arrayRemove,
} from '../src/utils/profile.js';
import { audio } from '../src/utils/audio.js';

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

// ---------------------------------------------------------------------------
// Regression tests added with the 2026-12 hardening pass
// ---------------------------------------------------------------------------

test('leveling: non-finite xp/rp never leaks NaN', () => {
  assert.equal(getLevelProgress(NaN), 0);
  assert.equal(getLevelProgress(undefined), 0);
  assert.equal(getLevelProgress('not-a-number'), 0);
  assert.equal(getRankProgress(NaN), 0);
  assert.equal(getRankProgress(undefined), 0);
  assert.equal(getRankProgress('not-a-number'), 0);
  // positive infinity still reads as "maxed out"
  assert.equal(getLevelProgress(Infinity), 1);
  assert.equal(getRankProgress(Infinity), 1);
  // negative xp/rp is clamped to the start of the bar
  assert.equal(getLevelProgress(-500), 0);
  assert.equal(getRankProgress(-500), 0);
});

test('leveling: exact thresholds level up, one xp short does not', () => {
  for (const lv of [2, 10, LEVEL_CAP]) {
    assert.equal(getLevelFromXp(getXpForLevel(lv)), lv, `at level ${lv} threshold`);
    assert.equal(getLevelFromXp(getXpForLevel(lv) - 1), lv - 1, `one xp below level ${lv}`);
  }
  for (const lv of [1, 2, 10, LEVEL_CAP - 1]) {
    assert.equal(getLevelProgress(getXpForLevel(lv)), 0, `start of level ${lv}`);
    assert.ok(getLevelProgress(getXpForLevel(lv + 1) - 1) > 0.99, `end of level ${lv}`);
  }
});

test('leveling: rank progress is continuous across tier boundaries', () => {
  // Every tier except the last starts its bar at 0; the tier below a
  // boundary finishes at ~1.
  for (let i = 0; i < RANK_TIERS.length - 2; i++) {
    const boundary = RANK_TIERS[i + 1].minRP;
    assert.ok(getRankProgress(boundary - 1) > 0.99, `just below ${RANK_TIERS[i + 1].id}`);
    assert.equal(getRankProgress(boundary), 0, `start of ${RANK_TIERS[i + 1].id}`);
  }
  const divineRP = RANK_TIERS[RANK_TIERS.length - 1].minRP;
  assert.ok(getRankProgress(divineRP - 1) > 0.99, 'just below divine');
  assert.equal(getRankProgress(divineRP), 1, 'divine is max');
});

test('rocketPhysics: goal detection rejects NaN and below-floor balls', () => {
  const L = ROCKET_PHYSICS.field.length;
  const H = ROCKET_PHYSICS.field.goalHeight;
  assert.equal(checkGoal([0, NaN, L / 2 + 1], L), null, 'NaN y is not a goal');
  assert.equal(checkGoal([NaN, 1, L / 2 + 1], L), null, 'NaN x is not a goal');
  assert.equal(checkGoal([0, 1, NaN], L), null, 'NaN z is not a goal');
  assert.equal(checkGoal([0, 1, L / 2 + 1], NaN), null, 'NaN field length');
  assert.equal(checkGoal([0, -1, L / 2 + 1], L), null, 'below the floor');
  assert.equal(checkGoal([0, H, L / 2 + 1], L), 'blue', 'on the crossbar line');
  assert.equal(checkGoal([0, H + 0.01, L / 2 + 1], L), null, 'above the crossbar');
  const margin = ROCKET_PHYSICS.goal.detectionMargin;
  assert.equal(checkGoal([0, 1, L / 2 + margin - 0.01], L), null, 'inside the margin');
  assert.equal(checkGoal([0, 1, L / 2 + margin + 0.01], L), 'blue', 'past the margin');
});

test('rocketPhysics: trajectory does not alias caller arrays and rejects NaN', () => {
  const pos = [0, 5, 0];
  const vel = [3, 8, 12];
  const pts = predictBallTrajectory(pos, vel);
  pts[0][0] = 999;
  pts[1][1] = 999;
  assert.deepEqual(pos, [0, 5, 0], 'ballPos untouched');
  assert.deepEqual(vel, [3, 8, 12], 'ballVel untouched');
  assert.deepEqual(predictBallTrajectory([NaN, 0, 0], [0, 0, 0]), []);
  assert.deepEqual(predictBallTrajectory([0, 0, 0], [Infinity, 0, 0]), []);
  assert.deepEqual(predictBallTrajectory(null, [0, 0, 0]), []);
});

test('rocketPhysics: 30s of random ball steps stays finite and in bounds', () => {
  // Deterministic LCG so a failure is reproducible.
  let seed = 123456789;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const f = ROCKET_PHYSICS.field;
  const dt = 1 / 60;
  let checked = 0;

  for (let run = 0; run < 20; run++) {
    let p = [
      (rand() - 0.5) * f.width,
      rand() * f.wallHeight,
      (rand() - 0.5) * f.length,
    ];
    let v = [(rand() - 0.5) * 160, (rand() - 0.5) * 160, (rand() - 0.5) * 160];

    for (let step = 0; step < 30 * 60; step++) {
      const pts = predictBallTrajectory(p, v, 2);
      assert.ok(pts.length > 0, 'finite input yields a trajectory');
      for (const [x, y, z] of pts) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), 'finite point');
        assert.ok(Math.abs(x) <= f.width / 2 + 1e-6, `x in bounds: ${x}`);
        assert.ok(y >= 0 && y <= f.wallHeight + 1e-6, `y in bounds: ${y}`);
        assert.ok(Math.abs(z) <= f.length / 2 + 1e-6, `z in bounds: ${z}`);
        checked++;
      }
      // Advance one real step (simple gravity + damping) to seed the next prediction.
      v = [v[0] * 0.999, v[1] - 40 * dt, v[2] * 0.999];
      p = [
        Math.max(-f.width / 2, Math.min(f.width / 2, p[0] + v[0] * dt)),
        Math.min(f.wallHeight, Math.max(0.1, p[1] + v[1] * dt)),
        Math.max(-f.length / 2, Math.min(f.length / 2, p[2] + v[2] * dt)),
      ];
    }
  }
  assert.ok(checked > 10000, `checked ${checked} predicted points`);
});

test('profile: merge keeps defaults for partial/legacy payloads', () => {
  const defaults = {
    icons: [1, 2],
    stats: { gamesPlayed: 0, wins: 0, highestCombo: 0 },
    zoins: 0,
    banUntil: null,
    equippedSkin: null,
  };
  const merged = mergeProfile(defaults, { stats: { wins: 3 }, zoins: 50 });
  assert.equal(merged.stats.wins, 3, 'incoming stat applied');
  assert.equal(merged.stats.gamesPlayed, 0, 'partial stats do not wipe defaults');
  assert.equal(merged.stats.highestCombo, 0);
  assert.equal(merged.zoins, 50);
  assert.deepEqual(merged.icons, [1, 2], 'absent array keeps default');

  assert.deepEqual(mergeProfile(defaults, { icons: 'corrupt' }).icons, [1, 2], 'scalar cannot replace array');
  assert.deepEqual(mergeProfile(defaults, { stats: null }).stats, defaults.stats, 'null stats keeps defaults');
  assert.equal(mergeProfile(defaults, { banUntil: 'tomorrow' }).banUntil, 'tomorrow', 'null default accepts value');

  const copy = mergeProfile(defaults, null);
  assert.deepEqual(copy, defaults);
  assert.notEqual(copy, defaults, 'returns a fresh object');
  assert.deepEqual(defaults.stats, { gamesPlayed: 0, wins: 0, highestCombo: 0 }, 'base untouched');
});

test('profile: command updates resolve locally without mutating state', () => {
  const prev = {
    zoins: 10,
    xp: 5,
    icons: [1],
    stats: { wins: 1, gamesPlayed: 2 },
    claimedSeasonRewards: [],
  };
  const next = applyInventoryUpdates(prev, {
    zoins: increment(5),
    xp: increment(-2),
    icons: arrayUnion(2),
    claimedSeasonRewards: arrayUnion(3),
    'stats.wins': increment(1),
  });
  assert.equal(next.zoins, 15);
  assert.equal(next.xp, 3);
  assert.deepEqual(next.icons, [1, 2]);
  assert.deepEqual(next.claimedSeasonRewards, [3]);
  assert.equal(next.stats.wins, 2, 'dotted path updates nested field');
  assert.equal(next.stats.gamesPlayed, 2, 'sibling field untouched');
  assert.equal(next['stats.wins'], undefined, 'no literal dotted key');

  assert.equal(prev.stats.wins, 1, 'prev not mutated');
  assert.deepEqual(prev.icons, [1]);

  assert.deepEqual(applyInventoryUpdates(next, { icons: arrayUnion(2) }).icons, [1, 2], 'union is idempotent');
  assert.deepEqual(applyInventoryUpdates(next, { icons: arrayRemove(1) }).icons, [2]);

  assert.equal(applyInventoryUpdates(prev, { credits: increment(3) }).credits, 3, 'missing field starts at 0');
  assert.equal(applyInventoryUpdates({ zoins: 'x' }, { zoins: increment(2) }).zoins, 2, 'non-numeric field starts at 0');
});

test('audio: manager methods are safe before init (no window)', () => {
  assert.equal(audio.initialized, false);
  assert.equal(audio.enabled, false);
  // Must be no-ops rather than throws in a non-browser context.
  audio.playClick();
  audio.playImpact(1, 0, 0);
  audio.startAmbient();
  audio.stopAmbient();
  audio.setMasterVolume(0.5);
  assert.equal(audio.ambientOscs.length, 0);
});

test('config: storage keys and regions are well formed', async () => {
  const { CONFIG, REGIONS } = await import('../src/utils/config.js');
  const ids = REGIONS.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'region ids are unique');
  for (const r of REGIONS) {
    assert.ok(r.name && r.url, `region ${r.id} has name+url`);
  }
  assert.deepEqual(
    Object.keys(CONFIG.STORAGE_KEYS).sort(),
    ['PLAYER_COLOR', 'PLAYER_ID', 'PLAYER_NAME', 'ROOM_CODE'],
  );
  assert.ok(CONFIG.CLIENT.MAX_NAME_LENGTH > 0);
  assert.equal(CONFIG.CONNECTION.RECONNECTION_ATTEMPTS, 5);
});
