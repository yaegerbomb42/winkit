// tests/campaign-modes.test.mjs — Campaign progression + difficulty ramp.
//
// Covers: ramp numbers (op 1 baseline -> op 64), the Level transform
// (count / promotion / elites / waves, input untouched, deterministic),
// chapter partition over the 64 ops, and the ramp as the live sim sees it
// (headless engine: mission 64's level spawns strictly more, tougher
// enemies than mission 1's).

import test from 'node:test';
import assert from 'node:assert/strict';

import { newGame, track, loadArena } from './sim-harness.mjs';

const { MISSIONS } = await import('../src/game/missions.ts');
const {
  CAMPAIGN_LENGTH,
  CAMPAIGN_CHAPTERS,
  campaignRampFor,
  applyCampaignRamp,
  levelThreat,
  chapterForOp,
  rampSummary,
} = await import('../src/game/modes/Campaign.ts');

const flatSpawns = (kinds) => ({
  width: 1280,
  height: 720,
  theme: 'lab',
  platforms: [{ x: 0, y: 656, w: 1280, h: 64, oneWay: false }],
  spikes: [],
  props: [],
  enemySpawns: kinds.map((kind, i) => ({ kind, x: 100 + i * 100, y: 600 })),
  pickups: [],
  exit: { x: 1200, y: 600, w: 32, h: 64 },
  spawn: { x: 80, y: 600 },
});

// ─── Ramp numbers ──────────────────────────────────────────────────────────

test('ramp: op 1 is the baseline (all 1.00, no elites, no promotion)', () => {
  const r = campaignRampFor(0);
  assert.equal(r.hpMult, 1);
  assert.equal(r.damageMult, 1);
  assert.equal(r.countMult, 1);
  assert.equal(r.promotePct, 0);
  assert.equal(r.eliteChance, 0);
});

test('ramp: op 64 runs at HP x2.89, damage x2.26, count x1.75, elites 25%', () => {
  const r = campaignRampFor(63);
  assert.ok(Math.abs(r.hpMult - 2.89) < 1e-9);
  assert.ok(Math.abs(r.damageMult - 2.26) < 1e-9);
  assert.ok(Math.abs(r.countMult - 1.75) < 1e-9);
  assert.equal(r.promotePct, 0.6);
  assert.ok(Math.abs(r.eliteChance - 0.2448) < 0.001);
});

test('ramp: HP / damage / count multipliers rise monotonically over the 64 ops', () => {
  let prev = campaignRampFor(0);
  for (let i = 1; i < CAMPAIGN_LENGTH; i++) {
    const r = campaignRampFor(i);
    assert.ok(r.hpMult > prev.hpMult, `hpMult should rise at ${i}`);
    assert.ok(r.damageMult > prev.damageMult, `damageMult should rise at ${i}`);
    assert.ok(r.countMult >= prev.countMult, `countMult should not fall at ${i}`);
    prev = r;
  }
});

test('ramp: out-of-range indices clamp to the campaign bounds', () => {
  assert.equal(campaignRampFor(-5).levelIndex, 0);
  assert.equal(campaignRampFor(500).levelIndex, 63);
  assert.equal(campaignRampFor(63).hpMult, campaignRampFor(500).hpMult);
});

// ─── Level transform ───────────────────────────────────────────────────────

test('ramp transform: index 0 is the identity', () => {
  const level = flatSpawns(['walker', 'shooter', 'brute']);
  const out = applyCampaignRamp(level, 0);
  assert.deepEqual(out.enemySpawns, level.enemySpawns);
});

test('ramp transform: count grows, threat grows, input is untouched', () => {
  const level = flatSpawns(['walker', 'walker', 'walker', 'walker', 'shooter', 'shooter', 'jumper', 'drone']);
  const before = JSON.stringify(level);
  const mid = applyCampaignRamp(level, 31);
  const late = applyCampaignRamp(level, 63);
  assert.equal(JSON.stringify(level), before, 'input level must not be mutated');
  assert.ok(mid.enemySpawns.length > level.enemySpawns.length, 'mid-campaign adds foes');
  assert.ok(late.enemySpawns.length >= mid.enemySpawns.length, 'late campaign adds at least as many');
  assert.ok(levelThreat(mid) > levelThreat(level), 'mid-campaign threat rises');
  assert.ok(levelThreat(late) > levelThreat(mid), 'late-campaign threat rises further');
  // Duplicated spawns stay inside the level.
  for (const s of late.enemySpawns) assert.ok(s.x >= 24 && s.x <= 1280 - 60, 'spawn x in bounds');
});

test('ramp transform: promotion moves kinds up the ladder, elites get target', () => {
  const kinds = Array.from({ length: 20 }, () => 'walker');
  const late = applyCampaignRamp(flatSpawns(kinds), 63);
  const promoted = late.enemySpawns.filter((s) => s.kind !== 'walker');
  assert.ok(promoted.length > 0, 'some walkers promote at op 64');
  assert.ok(promoted.every((s) => ['jumper', 'shooter', 'gunner', 'brute'].includes(s.kind)));
  assert.ok(late.enemySpawns.some((s) => s.target === true), 'elites are flagged target (+4 HP in the sim)');
  const early = applyCampaignRamp(flatSpawns(kinds), 5);
  assert.ok(!early.enemySpawns.some((s) => s.target === true), 'no elites before op 17');
});

test('ramp transform: wave foes scale too, and the transform is deterministic', () => {
  const level = flatSpawns(['walker', 'walker']);
  level.waves = [{ at: 1, foes: [{ kind: 'walker', x: 500, y: 600 }, { kind: 'shooter', x: 600, y: 600 }] }];
  const a = applyCampaignRamp(level, 40);
  const b = applyCampaignRamp(level, 40);
  assert.deepEqual(a, b, 'same level + index must ramp identically');
  assert.ok(levelThreat(a) > levelThreat(level), 'wave threat rises with the ramp');
});

test('ramp: summary line carries the real numbers', () => {
  assert.match(rampSummary(campaignRampFor(0)), /HP x1\.00 · foes \+0%/);
  assert.match(rampSummary(campaignRampFor(63)), /HP x2\.89 · foes \+75% · elites 24%/);
});

// ─── Campaign structure ────────────────────────────────────────────────────

test('campaign: 64 ops in `no` order, chapters partition 1..64 contiguously', () => {
  assert.equal(MISSIONS.length, 64);
  assert.equal(CAMPAIGN_LENGTH, 64);
  MISSIONS.forEach((m, i) => assert.equal(m.no, i + 1, `mission ${i} should be op ${i + 1}`));
  let expect = 1;
  for (const ch of CAMPAIGN_CHAPTERS) {
    assert.equal(ch.first, expect, `chapter ${ch.name} should start at ${expect}`);
    assert.ok(ch.last >= ch.first);
    expect = ch.last + 1;
  }
  assert.equal(expect, 65, 'chapters must cover ops 1..64 with no gaps');
  assert.equal(chapterForOp(1).name, 'Street War');
  assert.equal(chapterForOp(23).name, 'Street War');
  assert.equal(chapterForOp(24).name, 'Blacksite');
  assert.equal(chapterForOp(64).name, 'Dimensional');
});

test('campaign: every mission build() returns a fresh, ramped level', () => {
  const m1 = MISSIONS[0];
  const a = m1.build();
  const b = m1.build();
  assert.notEqual(a, b, 'build() must return a fresh Level per call');
  assert.deepEqual(a.enemySpawns, b.enemySpawns);
  const last = MISSIONS[63];
  assert.ok(levelThreat(last.build()) > levelThreat(m1.build()), 'op 64 level is more threatening than op 1');
});

// ─── Ramp as the live sim sees it ─────────────────────────────────────────

test('sim: op 64 spawns strictly more, tougher live enemies than op 1', (t) => {
  const g1 = track(t, newGame());
  loadArena(g1, MISSIONS[0].build());
  const hp1 = g1.enemies.reduce((n, e) => n + e.hp, 0);
  const n1 = g1.enemies.length;

  const g64 = track(t, newGame());
  loadArena(g64, MISSIONS[63].build());
  const hp64 = g64.enemies.reduce((n, e) => n + e.hp, 0);
  const n64 = g64.enemies.length;

  assert.ok(n64 > n1, `op 64 should spawn more enemies (${n64} vs ${n1})`);
  assert.ok(hp64 > hp1, `op 64 live HP should exceed op 1 (${hp64} vs ${hp1})`);
  // Live HP matches the threat the ramp claims for the spawn set.
  const spawnedThreat = (level) =>
    level.enemySpawns.reduce(
      (n, s) => n + ({ walker: 2, jumper: 2, drone: 2, shooter: 3, sniper: 3, shield: 3, gunner: 4, turret: 4, gen: 9, brute: 10, mech: 64 }[s.kind] ?? 2) + (s.target ? 4 : 0),
      0,
    );
  assert.equal(hp1, spawnedThreat(MISSIONS[0].build()), 'op 1 live HP matches its level threat');
  assert.equal(hp64, spawnedThreat(MISSIONS[63].build()), 'op 64 live HP matches its ramped threat');
});
