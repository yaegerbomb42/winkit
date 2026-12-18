// tests/algorithms-broadphase.test.mjs — Hardening mission (A-1..A-10) regressions.
//
// The broadphase grids, the per-tick count memo, the weapon-def memo and
// the render gradient caches must be behavior-identical to the brute-force
// scans they replace. These tests pin the equivalence directly instead of
// relying on the playthrough suite to notice a drift.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, track, step, stepUntil, loadArena, flatLevel, holdFire, aimAt,
  injectEnemy, killAll, aliveEnemies, STEP,
} from './sim-harness.mjs';

const { SpatialGrid, sortUnique } = await import('../src/game/core/SpatialGrid.ts');
const { resolveEngineWeaponDef } = await import('../src/game/weapons/WeaponRegistry.ts');

// ─── Seeded RNG for the randomized scenes (deterministic per run) ──────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// ─── A-1: broadphase query == brute force on randomized scenes ─────────────

test('algorithms: SpatialGrid query matches brute force on randomized scenes', () => {
  const rng = mulberry32(0x9e3779b9);
  for (let scene = 0; scene < 200; scene++) {
    const cellSize = [32, 64, 128][scene % 3];
    const grid = new SpatialGrid(cellSize);
    const n = 5 + Math.floor(rng() * 95);
    const items = [];
    for (let i = 0; i < n; i++) {
      // Mix small bodies, wide platforms and tall columns; some straddle
      // cell borders, some sit at negative coords (level walls do).
      const w = [8, 18, 40, 180, 1280][Math.floor(rng() * 5)];
      const h = [8, 20, 44, 98, 720][Math.floor(rng() * 5)];
      const r = {
        x: Math.floor(rng() * 2400) - 200,
        y: Math.floor(rng() * 1400) - 200,
        w,
        h,
      };
      items.push(r);
      grid.insert(i, r.x, r.y, r.w, r.h);
    }
    for (let q = 0; q < 20; q++) {
      const query = {
        x: Math.floor(rng() * 2400) - 200,
        y: Math.floor(rng() * 1400) - 200,
        w: [6, 12, 60, 300][Math.floor(rng() * 4)],
        h: [6, 12, 60, 300][Math.floor(rng() * 4)],
      };
      const brute = [];
      for (let i = 0; i < items.length; i++) if (overlaps(items[i], query)) brute.push(i);
      const got = [];
      grid.query(query.x, query.y, query.w, query.h, got);
      sortUnique(got);
      // The grid is a superset filter (cell granularity); after the
      // engine's exact overlap re-check the sets must be identical.
      const filtered = got.filter((i) => overlaps(items[i], query));
      assert.deepEqual(filtered, brute, `scene ${scene} query ${q} (cell ${cellSize})`);
    }
  }
});

test('algorithms: sortUnique sorts ascending and drops duplicates in place', () => {
  const a = [5, 2, 5, 1, 2, 9, 1];
  assert.equal(sortUnique(a), a);
  assert.deepEqual(a, [1, 2, 5, 9]);
  assert.deepEqual(sortUnique([]), []);
  assert.deepEqual(sortUnique([3, 3, 3]), [3]);
  // Large lists (>32) take the native-sort branch.
  const big = Array.from({ length: 100 }, (_, i) => (i * 37) % 100);
  assert.deepEqual(sortUnique(big), Array.from({ length: 100 }, (_, i) => i));
});

test('algorithms: grid pair collection matches brute force at large E', () => {
  // The bullet broadphase (and any future grid consumer) must visit
  // exactly the overlapping (i, j) pairs, i < j, that the nested loop
  // visits. (separateEnemies itself stays nested — measured faster when
  // enemies cluster; see engine.ts.)
  const rng = mulberry32(1234);
  const grid = new SpatialGrid(64);
  const items = [];
  for (let i = 0; i < 160; i++) {
    const r = { x: Math.floor(rng() * 600), y: Math.floor(rng() * 400), w: 18, h: 42 };
    items.push(r);
    grid.insert(i, r.x, r.y, r.w, r.h);
  }
  const brutePairs = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (overlaps(items[i], items[j])) brutePairs.push(`${i},${j}`);
    }
  }
  const gridPairs = [];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    out.length = 0;
    grid.query(items[i].x, items[i].y, items[i].w, items[i].h, out);
    sortUnique(out);
    for (const j of out) {
      if (j <= i) continue;
      if (overlaps(items[i], items[j])) gridPairs.push(`${i},${j}`);
    }
  }
  assert.deepEqual(gridPairs, brutePairs);
});

// ─── A-6: weapon-def memoization ───────────────────────────────────────────

test('algorithms: resolveEngineWeaponDef returns the same object per id', () => {
  const a = resolveEngineWeaponDef('cluster_mortar');
  const b = resolveEngineWeaponDef('cluster_mortar');
  assert.ok(a, 'registry weapon should resolve');
  assert.equal(a, b, 'second resolve must return the cached def, not a rebuild');
  const coreA = resolveEngineWeaponDef('rifle');
  const coreB = resolveEngineWeaponDef('rifle');
  assert.equal(coreA, coreB);
  assert.equal(resolveEngineWeaponDef('not_a_weapon'), undefined);
  assert.equal(resolveEngineWeaponDef('not_a_weapon'), undefined);
});

// ─── A-1/A-2: piercing bullet hits each enemy once, separation still runs ──

test('algorithms: piercing bullet hits each enemy once across substeps', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel(), { kind: 'exterminate' });
  step(game, 5);
  const e1 = injectEnemy(game, 'walker', 400, 614);
  const e2 = injectEnemy(game, 'walker', 500, 614);
  const hp1 = e1.hp;
  const hp2 = e2.hp;
  // Fast piercing round straight through both bodies (substeps > 1).
  game.spawnBullet(300, 630, 1400, 0, true, 3);
  const b = game.bullets.find((k) => k.alive);
  b.pierce = true;
  step(game, 10);
  assert.equal(e1.hp, hp1 - 1, 'first enemy takes exactly one hit');
  assert.equal(e2.hp, hp2 - 1, 'second enemy takes exactly one hit');
  assert.equal(b.alive, true, 'piercing round survives both hits');
  assert.equal(b.hitIds.size, 2, 'hit set records both ids');
});

test('algorithms: overlapping enemies still separate apart', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel(), { kind: 'exterminate' });
  step(game, 5);
  const a = injectEnemy(game, 'walker', 400, 614);
  const b = injectEnemy(game, 'walker', 408, 614);
  step(game, 1);
  // Both walkers patrol left toward the player at 110; separation pushes
  // the left body further left and the right body back right of patrol.
  assert.ok(a.vx < -110, `left body pushed past patrol speed (vx=${a.vx})`);
  assert.ok(b.vx > -110, `right body pushed back toward patrol speed (vx=${b.vx})`);
});

// ─── A-5/A-8: per-tick counts stay exact across kills and pickups ──────────

test('algorithms: snapshot counts stay exact after kills and intel pickup', (t) => {
  const game = track(t, newGame());
  const level = flatLevel({
    enemySpawns: [
      { kind: 'walker', x: 500, y: 614 },
      { kind: 'walker', x: 600, y: 614 },
    ],
    pickups: [{ kind: 'intel', x: 200, y: 600 }],
  });
  const loaded = loadArena(game, level, { kind: 'collect', collectNeed: 1 });
  step(game, 5);
  assert.equal(game.snapshot().enemiesLeft, 2);
  assert.match(game.snapshot().objective, /Recover the caches/);
  assert.equal(game.snapshot().detail, '0 / 1');
  killAll(game);
  step(game, 5);
  assert.equal(game.snapshot().enemiesLeft, 0, 'cached count must see the kills');
  assert.equal(game.exitOpen, false, 'collect door stays shut until the intel is taken');
  // Teleport the intel onto the player; the cached count must see it too.
  const intel = game.pickups.find((k) => k.kind === 'intel');
  intel.x = game.player.x;
  intel.y = game.player.y;
  step(game, 2);
  assert.equal(game.snapshot().detail, '1 / 1', 'cached intel count must see the pickup');
  assert.equal(game.exitOpen, true, 'collect door opens once the intel count lands');
  assert.equal(loaded.exited, false, 'collect door still needs the exit walk');
});

// ─── A-7: render gradient caches — warmup render, then zero new gradients ─

function countingCtx() {
  let linear = 0;
  let radial = 0;
  const gradient = { addColorStop() {} };
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'createLinearGradient') return () => { linear++; return gradient; };
        if (prop === 'createRadialGradient') return () => { radial++; return gradient; };
        if (prop === 'measureText') return () => ({ width: 0 });
        if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        // Control methods live on the get trap: the set trap below drops
        // assignments, so they must be readable, not assigned.
        if (prop === '__reset') return () => { linear = 0; radial = 0; };
        if (prop === '__counts') return () => ({ linear, radial });
        return () => {};
      },
      set() { return true; },
    },
  );
  return ctx;
}

test('algorithms: steady-state render creates no new gradients', (t) => {
  const game = track(t, newGame());
  loadArena(game, flatLevel({ theme: 'foundry' }), { kind: 'extract' });
  step(game, 30);
  // A few live bullets, so the lighting pass has per-bullet lights.
  game.spawnBullet(300, 600, 400, 0, true, 3);
  game.spawnBullet(500, 600, -400, 0, false, 3);
  step(game, 2);
  const ctx = countingCtx();
  game.ctx = ctx;
  game.render(); // warmup: fills sky/foundry/lighting caches
  ctx.__reset();
  game.render();
  const c = ctx.__counts();
  assert.equal(c.linear, 0, 'sky + foundry gradients must be cached across frames');
  assert.equal(c.radial, 0, 'lighting gradients must be cached across frames');
  game.destroy();
});
