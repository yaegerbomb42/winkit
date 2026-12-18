import { test } from "node:test";
import assert from "node:assert/strict";
import { createGrid, generateMap, tileKey } from "../src/grid.js";
import { checkPlacement, findPath } from "../src/path.js";
import {
  createGame, placeTower, startNextWave, step, FIXED_DT,
} from "../src/sim.js";

function spotsNearPath(state, count) {
  const used = new Set();
  const spots = [];
  outer: for (const p of state.path) {
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, 1]]) {
      const x = p.x + dx, y = p.y + dy;
      const k = tileKey(x, y);
      if (used.has(k)) continue;
      if (!checkPlacement(state.grid, x, y, used).ok) continue;
      used.add(k);
      spots.push({ x, y });
      if (spots.length >= count) break outer;
    }
  }
  return spots;
}

function runWave1(seed) {
  const { grid } = generateMap(seed);
  const state = createGame({ grid, seed, autoStart: false });
  const spots = spotsNearPath(state, 3);
  assert.equal(spots.length, 3, "found 3 build spots");
  for (const s of spots) {
    const r = placeTower(state, "pulse", s.x, s.y);
    assert.ok(r.ok, `placed pulse at ${s.x},${s.y}: ${r.reason || ""}`);
  }
  const started = startNextWave(state);
  assert.ok(started.ok);
  // Step until wave 1 resolves (cleared or game over), max 180 sim-seconds.
  let steps = 0;
  while (state.wavesCleared < 1 && !state.gameOver && steps < 180 * 60) {
    step(state, FIXED_DT);
    steps += 1;
  }
  return {
    gold: state.eco.gold, lives: state.eco.lives, score: state.eco.score,
    kills: state.eco.kills, leaks: state.eco.leaks,
    wavesCleared: state.wavesCleared, gameOver: state.gameOver,
    seconds: +(steps * FIXED_DT).toFixed(2),
  };
}

test("full-sim: wave 1 resolves with towers dealing kills", () => {
  const summary = runWave1("sim-run-seed");
  assert.ok(summary.kills > 0, `expected kills, got ${JSON.stringify(summary)}`);
  assert.ok(summary.wavesCleared === 1 || summary.gameOver, "wave resolved");
  assert.ok(summary.seconds < 180);
});

test("full-sim: identical seed + actions produce identical outcomes", () => {
  const a = runWave1("sim-run-seed");
  const b = runWave1("sim-run-seed");
  assert.deepEqual(a, b);
});

test("sim rejects a tower that would fully block the route", () => {
  const grid = createGrid({ cols: 5, rows: 1, entry: { x: 0, y: 0 }, exit: { x: 4, y: 0 } });
  const state = createGame({ grid, seed: "corridor", autoStart: false });
  const before = findPath(grid, new Set());
  const r = placeTower(state, "pulse", 2, 0);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "would-block-path");
  assert.equal(state.towers.length, 0);
  assert.equal(state.eco.gold, 240, "no charge for a rejected placement");
  assert.deepEqual(state.path, before);
});

test("sim: enemies follow a rerouted path around new towers", () => {
  const { grid } = generateMap("reroute-seed");
  const state = createGame({ grid, seed: "reroute-seed", autoStart: false });
  const spots = spotsNearPath(state, 1);
  const midPathTile = state.path[Math.floor(state.path.length / 2)];
  // Build on a route tile itself if legal (reroute), else adjacent.
  const onPath = checkPlacement(state.grid, midPathTile.x, midPathTile.y, new Set());
  let placedOnPath = false;
  if (onPath.ok) {
    const r = placeTower(state, "pulse", midPathTile.x, midPathTile.y);
    placedOnPath = r.ok;
  }
  if (!placedOnPath) {
    const r = placeTower(state, "pulse", spots[0].x, spots[0].y);
    assert.ok(r.ok);
  }
  // Route still exists and never crosses a tower tile.
  const towerTiles = new Set(state.towers.map((t) => tileKey(t.x, t.y)));
  assert.ok(state.path.length > 0);
  assert.ok(!state.path.some((p) => towerTiles.has(tileKey(p.x, p.y))));
  // Enemies still travel to the exit under the new route.
  assert.ok(startNextWave(state).ok);
  let guard = 0;
  while (!state.gameOver && state.wavesCleared < 1 && guard++ < 60 * 120) {
    step(state, FIXED_DT);
    for (const e of state.enemies) {
      assert.ok(!towerTiles.has(tileKey(Math.round(e.x), Math.round(e.y))) ||
        Math.hypot(e.x - Math.round(e.x), e.y - Math.round(e.y)) > 0.4,
        "enemy centre never sits on a tower tile");
    }
  }
  assert.ok(state.wavesCleared === 1 || state.gameOver);
});

test("sim: frost tower slows enemies (integration)", () => {
  const { grid } = generateMap("frost-sim-seed");
  const state = createGame({ grid, seed: "frost-sim-seed", autoStart: false });
  const spots = spotsNearPath(state, 1);
  assert.ok(placeTower(state, "frost", spots[0].x, spots[0].y).ok);
  assert.ok(startNextWave(state).ok);
  let sawSlow = false;
  let guard = 0;
  while (guard++ < 60 * 30 && !sawSlow) {
    step(state, FIXED_DT);
    if (state.enemies.some((e) => state.time < e.slowExpiresAt)) sawSlow = true;
  }
  assert.ok(sawSlow, "at least one enemy was slowed by the frost tower");
});
