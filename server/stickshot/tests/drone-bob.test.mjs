// tests/drone-bob.test.mjs — D-4: hover-bob bodies must never overlap solid geometry.
// Drones bob ±16 px and gen pylons ±3 px; both used to set e.y directly with no
// collision pass, so the bob sank into floors/ceilings and clipped thin platforms.
// clampBobY (engine.ts) now clamps the bob target against solid platforms.

import test from 'node:test';
import assert from 'node:assert/strict';

import { newGame, track, flatLevel, loadArena, step, wall } from './sim-harness.mjs';
import { aabb } from '../src/game/geometry.js';

function assertNoSolidOverlap(game, label) {
  for (const e of game.enemies) {
    if (!e.alive) continue;
    for (const p of game.level.platforms) {
      if (p.oneWay) continue;
      assert.ok(
        !aabb(e, p),
        `${label}: ${e.kind} #${e.id} overlaps a solid platform at (${e.x.toFixed(1)}, ${e.y.toFixed(1)}) ${e.w}x${e.h}`,
      );
    }
  }
}

test('drone: hover bob never overlaps the floor over a full bob cycle', (t) => {
  const game = track(t, newGame());
  // Drone feet exactly on the floor (floor top 656, drone h 20): the raw
  // ±16 px bob would sink up to 16 px into the floor every cycle.
  loadArena(game, flatLevel({
    enemySpawns: [{ kind: 'drone', x: 600, y: 636 }],
  }));
  step(game, 30); // settle
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < 600; i++) {
    step(game);
    const d = game.enemies.find((e) => e.kind === 'drone');
    assert.ok(d && d.alive, 'drone must stay alive');
    minY = Math.min(minY, d.y);
    maxY = Math.max(maxY, d.y);
    assertNoSolidOverlap(game, 'drone bob');
  }
  // The bob must still move (clamp, not freeze): it rises off the floor
  // on the up-swing even though the down-swing is clamped at the floor.
  assert.ok(maxY - minY > 4, `drone should still bob, y range ${minY.toFixed(1)}..${maxY.toFixed(1)}`);
  const d = game.enemies.find((e) => e.kind === 'drone');
  assert.ok(d.y + d.h <= 656 + 0.001, `drone bottom must stay at/above the floor, got ${d.y + d.h}`);
});

test('drone: patrolling over a raised block lifts clear instead of clipping it', (t) => {
  const game = track(t, newGame());
  // Raised block (top 600) sits inside the drone's ±90 px patrol around
  // homeX 600; the player is 500 px away (perception 420) so it patrols.
  loadArena(game, flatLevel({
    platforms: [
      { x: 0, y: 656, w: 1280, h: 64, oneWay: false },
      { x: -32, y: 0, w: 32, h: 720, oneWay: false },
      { x: 1280, y: 0, w: 32, h: 720, oneWay: false },
      { x: 0, y: -32, w: 1280, h: 32, oneWay: false },
      wall(500, 600, 200, 56),
    ],
    enemySpawns: [{ kind: 'drone', x: 600, y: 636 }],
  }));
  step(game, 30);
  let overBlock = false;
  for (let i = 0; i < 900; i++) {
    step(game);
    const d = game.enemies.find((e) => e.kind === 'drone');
    assert.ok(d && d.alive, 'drone must stay alive');
    if (d.x + d.w > 500 && d.x < 700) overBlock = true;
    assertNoSolidOverlap(game, 'drone over block');
  }
  assert.ok(overBlock, 'drone should have patrolled over the raised block during the run');
});

test('gen: pylon hover bob never sinks into its mount floor', (t) => {
  const game = track(t, newGame());
  // Gen feet exactly on the floor (h 36, y 620): the raw ±3 px bob would
  // sink 3 px into the floor every cycle.
  loadArena(game, flatLevel({
    enemySpawns: [{ kind: 'gen', x: 300, y: 620 }],
  }));
  step(game, 30);
  for (let i = 0; i < 600; i++) {
    step(game);
    const g = game.enemies.find((e) => e.kind === 'gen');
    assert.ok(g && g.alive, 'gen must stay alive');
    assert.ok(g.y + g.h <= 656 + 0.001, `gen bottom must stay at/above the floor, got ${g.y + g.h}`);
    assertNoSolidOverlap(game, 'gen bob');
  }
});
