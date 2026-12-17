// tests/engine-coop4.test.mjs — 4-player online co-op in the host engine.
//
// The host simulates up to three remote partners (slots 1..3) from relayed
// input. These tests drive the real engine headlessly via sim-harness.

import test from 'node:test';
import assert from 'node:assert/strict';

import { newGame, track, flatLevel, loadArena, step, stepUntil } from './sim-harness.mjs';

const { MAX_PARTNERS, PLAYER_SLOT_COLORS } = await import('../src/game/engine.ts');

const idle = { left: false, right: false, jump: false, dash: false, fire: false, aimX: 0, aimY: 0 };

function arena4(t) {
  const game = track(t, newGame());
  loadArena(game, flatLevel());
  for (let s = 1; s <= 3; s++) game.addPartner(s, { name: `Bot${s}` });
  return game;
}

test('coop4: host supports exactly 3 partners (4 players)', (t) => {
  assert.equal(MAX_PARTNERS, 3);
  const game = arena4(t);
  assert.deepEqual(game.partnerSlots(), [1, 2, 3]);
  game.addPartner(4);
  game.addPartner(0);
  assert.deepEqual(game.partnerSlots(), [1, 2, 3], 'out-of-range slots are ignored');
  game.addPartner(2, { name: 'Renamed' });
  assert.equal(game.partnerPlayers().find((m) => m.slot === 2).name, 'Renamed', 'addPartner is idempotent');
  assert.equal(game.partnerPlayers().length, 3);
});

test('coop4: partners get distinct slot colours and spawn offsets', (t) => {
  const game = arena4(t);
  const ps = game.partnerPlayers();
  assert.deepEqual(ps.map((m) => m.color), PLAYER_SLOT_COLORS.slice(1, 4));
  const xs = new Set(ps.map((m) => m.player.x));
  assert.equal(xs.size, 3, 'each partner spawns at its own x');
});

test('coop4: each partner moves from its own relayed input', (t) => {
  const game = arena4(t);
  step(game, 30);
  const before = game.partnerPlayers().map((m) => m.player.x);
  game.setRemoteInput({ ...idle, right: true }, 1);
  game.setRemoteInput({ ...idle, left: true }, 3);
  step(game, 30);
  const after = game.partnerPlayers().map((m) => m.player.x);
  assert.ok(after[0] > before[0] + 10, 'slot 1 ran right');
  assert.ok(Math.abs(after[1] - before[1]) < 2, 'slot 2 stayed put');
  assert.ok(after[2] < before[2] - 10, 'slot 3 ran left');
});

test('coop4: snapshot lists all four sticks with colours', (t) => {
  const game = arena4(t);
  const snap = game.snapshotForKillcam();
  assert.equal(snap.players.length, 4);
  assert.deepEqual(snap.players.map((p) => p.slot), [0, 1, 2, 3]);
  assert.ok(snap.p2, 'legacy p2 field still mirrors the first partner');
  assert.equal(snap.players[1].x, snap.p2.x);
});

test('coop4: removing a partner frees the slot; clear returns to solo', (t) => {
  const game = arena4(t);
  game.removePartner(2);
  assert.deepEqual(game.partnerSlots(), [1, 3]);
  game.addPartner(2);
  assert.deepEqual(game.partnerSlots(), [1, 2, 3], 'slots stay ordered');
  game.clearPartners();
  assert.deepEqual(game.partnerSlots(), []);
  assert.equal(game.p2, null);
  assert.equal(game.snapshotForKillcam().players.length, 1);
});

test('coop4: a downed partner revives on its own timer', (t) => {
  const game = arena4(t);
  step(game, 10);
  const m = game.partnerPlayers().find((x) => x.slot === 3);
  m.player.invuln = 0;
  game.hurtActor(m.player, 99, 1, 'bullet');
  assert.equal(m.player.alive, false, 'slot 3 is down');
  assert.ok(game.partnerPlayers().filter((x) => x.slot !== 3).every((x) => x.player.alive), 'others unaffected');
  const revived = stepUntil(game, () => game.partnerPlayers().find((x) => x.slot === 3).player.alive, 60 * 8);
  assert.ok(revived, 'slot 3 got back up');
});

test('coop4: partners persist across a level reload', (t) => {
  const game = arena4(t);
  loadArena(game, flatLevel());
  assert.deepEqual(game.partnerSlots(), [1, 2, 3]);
  assert.ok(game.partnerPlayers().every((m) => m.player.alive));
});
