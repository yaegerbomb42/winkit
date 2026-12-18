// tests/feel-director.test.mjs — Game-feel director, damage numbers, trauma table.
// Headless: directors run on a fake clock, events are emitted on the real
// EventBus, and every assertion is about state (never about pixels/sound).
import '../tests/helpers/engine-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { EventBus } from '../src/game/core/EventBus.ts';
import { FeelDirector, STREAK_NAMES } from '../src/game/feel/FeelDirector.ts';
import { DamageNumberPool, damageNumberColor, damageNumberSize } from '../src/game/feel/DamageNumbers.ts';
import { FEEL_TRAUMA, traumaForKill, traumaForLanding } from '../src/game/feel/trauma.ts';

function killEvent(over = {}) {
  return { enemyKind: 'walker', isHeadshot: false, weaponId: 'rifle', x: 100, y: 200, ...over };
}

function makeDirector() {
  let t = 0;
  const d = new FeelDirector({ now: () => t });
  return { d, advance: (dt) => { t += dt; }, now: () => t };
}

test('first kill: no banner, streak 1, kill flash live', () => {
  const { d, advance } = makeDirector();
  EventBus.emit('player:kill', killEvent());
  assert.equal(d.getStreak(), 1);
  assert.equal(d.getCombo(), 1);
  assert.equal(d.getTotalKills(), 1);
  assert.equal(d.getBanner(), null);
  assert.ok(d.getKillFlashAlpha() > 0);
  advance(0.3);
  assert.equal(d.getKillFlashAlpha(), 0);
  d.destroy();
});

test('two fast kills: DOUBLE KILL banner tier 2, streak chip live', () => {
  const { d, advance } = makeDirector();
  EventBus.emit('player:kill', killEvent());
  advance(0.5);
  EventBus.emit('player:kill', killEvent());
  assert.equal(d.getStreak(), 2);
  const b = d.getBanner();
  assert.ok(b);
  assert.equal(b.text, 'DOUBLE KILL');
  assert.equal(b.tier, 2);
  const chip = d.getStreakChip();
  assert.ok(chip);
  assert.equal(chip.streak, 2);
  assert.ok(chip.frac > 0 && chip.frac <= 1);
  d.destroy();
});

test('streak escalates 3/4/5 with engine-identical names', () => {
  const { d, advance } = makeDirector();
  const names = [];
  for (let i = 0; i < 5; i++) {
    EventBus.emit('player:kill', killEvent());
    const b = d.getBanner();
    if (b) names.push(b.text);
    advance(0.5);
  }
  assert.deepEqual(names, ['DOUBLE KILL', 'TRIPLE KILL', 'RAMPAGE', 'UNSTOPPABLE']);
  assert.equal(STREAK_NAMES[2], 'DOUBLE KILL');
  assert.equal(STREAK_NAMES[5], 'UNSTOPPABLE');
  d.destroy();
});

test('streak resets after the window lapses; combo uses its own window', () => {
  const { d, advance } = makeDirector();
  EventBus.emit('player:kill', killEvent());
  advance(0.5);
  EventBus.emit('player:kill', killEvent());
  assert.equal(d.getStreak(), 2);
  assert.equal(d.getCombo(), 2);
  advance(1.5); // past 1.4s streak window, inside 2.2s combo window
  assert.equal(d.getStreak(), 0);
  assert.equal(d.getCombo(), 2);
  EventBus.emit('player:kill', killEvent());
  assert.equal(d.getStreak(), 1);
  assert.equal(d.getCombo(), 3);
  advance(2.5);
  assert.equal(d.getCombo(), 0);
  d.destroy();
});

test('headshot kill flashes gold (stronger than a plain kill)', () => {
  const a = makeDirector();
  EventBus.emit('player:kill', killEvent({ isHeadshot: false }));
  const plain = a.d.getKillFlashAlpha();
  a.d.destroy();
  const b = makeDirector();
  EventBus.emit('player:kill', killEvent({ isHeadshot: true }));
  const head = b.d.getKillFlashAlpha();
  assert.ok(head > plain);
  b.d.destroy();
});

test('boss kill: BOSS DOWN tier 6, counted once despite defeat+death', () => {
  const { d } = makeDirector();
  EventBus.emit('boss:defeat', { bossId: 'armored_mech' });
  EventBus.emit('boss:death', { bossId: 'armored_mech' });
  assert.equal(d.getBossKills(), 1);
  const b = d.getBanner();
  assert.ok(b);
  assert.equal(b.text, 'BOSS DOWN');
  assert.equal(b.tier, 6);
  assert.ok(d.getKillFlashAlpha() > 0.15);
  d.destroy();
});

test('quiet banner never clobbers a loud one; loud replaces quiet', () => {
  const { d } = makeDirector();
  EventBus.emit('endless:wave_start', { wave: 3, isBoss: false, enemyCount: 8 });
  assert.equal(d.getBanner().text, 'WAVE 3');
  EventBus.emit('player:kill', killEvent());
  EventBus.emit('player:kill', killEvent());
  assert.equal(d.getBanner().text, 'DOUBLE KILL');
  EventBus.emit('expedition:room_clear', { roomId: 'r1', roomType: 'arena' });
  assert.equal(d.getBanner().text, 'DOUBLE KILL');
  d.destroy();
});

test('room clear / wave / achievement banners fire with the right text', () => {
  const { d, advance } = makeDirector();
  EventBus.emit('expedition:room_clear', { roomId: 'r1', roomType: 'arena' });
  assert.equal(d.getBanner().text, 'SECTOR CLEAR');
  advance(2);
  EventBus.emit('endless:wave_start', { wave: 5, isBoss: true, enemyCount: 1 });
  assert.equal(d.getBanner().text, 'BOSS WAVE');
  advance(2);
  EventBus.emit('achievement:unlocked', { id: 'a1', title: 'First Blood', credits: 50 });
  assert.equal(d.getBanner().text, 'FIRST BLOOD');
  assert.match(d.getBanner().sub, /50/);
  d.destroy();
});

test('hurt vignette fires on notePlayerHurt, softened by reduced motion', () => {
  const { d, advance } = makeDirector();
  assert.equal(d.getHurtAlpha(), 0);
  d.notePlayerHurt();
  const full = d.getHurtAlpha();
  assert.ok(full > 0.4);
  d.setReducedMotion(true);
  d.notePlayerHurt();
  const reduced = d.getHurtAlpha();
  assert.ok(reduced > 0 && reduced < full);
  advance(1);
  assert.equal(d.getHurtAlpha(), 0);
  d.destroy();
});

test('reduced motion kills the fullscreen flash but keeps banners', () => {
  const { d } = makeDirector();
  d.setReducedMotion(true);
  EventBus.emit('player:kill', killEvent());
  EventBus.emit('player:kill', killEvent());
  assert.equal(d.getKillFlashAlpha(), 0);
  assert.ok(d.getBanner());
  d.destroy();
});

test('damage numbers: colors/sizes by amount, crit, heal', () => {
  assert.equal(damageNumberColor(10, false, false), '#ecece8');
  assert.equal(damageNumberColor(60, false, false), '#f0a05a');
  assert.equal(damageNumberColor(10, true, false), '#f3c760');
  assert.equal(damageNumberColor(10, false, true), '#7fd8a0');
  assert.ok(damageNumberSize(60, false) > damageNumberSize(10, false));
  assert.ok(damageNumberSize(10, true) > damageNumberSize(10, false));
  const pool = new DamageNumberPool();
  const n = pool.spawn(50, 60, 25, { crit: true });
  assert.equal(n.color, '#f3c760');
  assert.equal(n.amount, 25);
  assert.equal(pool.count, 1);
  pool.update(0.5);
  assert.equal(pool.count, 1);
  pool.update(0.5);
  assert.equal(pool.count, 0);
});

test('damage pool recycles oldest past the cap, never grows unbounded', () => {
  const pool = new DamageNumberPool();
  for (let i = 0; i < 40; i++) {
    pool.spawn(i, i, 5);
    pool.update(0.01);
  }
  assert.equal(pool.count, 24);
  assert.equal(pool.list().length, 24);
});

test('trauma table: ordered by moment size, kills escalate, landing scales', () => {
  assert.ok(FEEL_TRAUMA.hit < FEEL_TRAUMA.kill);
  assert.ok(FEEL_TRAUMA.kill < FEEL_TRAUMA.multikill);
  assert.ok(FEEL_TRAUMA.multikill < FEEL_TRAUMA.bossKill);
  assert.ok(FEEL_TRAUMA.bossKill <= 1);
  assert.equal(traumaForKill({ boss: true }), FEEL_TRAUMA.bossKill);
  assert.ok(traumaForKill({ streak: 3 }) >= FEEL_TRAUMA.multikill);
  assert.ok(traumaForKill({ streak: 1 }) < traumaForKill({ streak: 5 }));
  assert.equal(traumaForLanding(100), 0);
  assert.ok(traumaForLanding(300) > 0 && traumaForLanding(300) < traumaForLanding(900));
});

test('enemy:damage feeds the director pool and expires after TTL', () => {
  const { d, advance } = makeDirector();
  EventBus.emit('enemy:damage', { x: 100, y: 200, damage: 12, head: false, weaponId: 'rifle' });
  const nums = d.getDamageNumbers();
  assert.equal(nums.length, 1);
  assert.equal(nums[0].amount, 12);
  assert.equal(nums[0].crit, false);
  assert.equal(nums[0].x, 100);
  EventBus.emit('enemy:damage', { x: 120, y: 190, damage: 30, head: true, weaponId: 'rail' });
  assert.equal(d.getDamageNumbers().length, 2);
  assert.equal(d.getDamageNumbers()[1].crit, true);
  advance(0.9);
  assert.equal(d.getDamageNumbers().length, 0, 'numbers must expire after TTL');
});
