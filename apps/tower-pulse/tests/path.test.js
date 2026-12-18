import { test } from "node:test";
import assert from "node:assert/strict";
import { createGrid, generateMap, handMap, HAND_MAPS, tileKey } from "../src/grid.js";
import { findPath, checkPlacement, pathLength } from "../src/path.js";

test("BFS finds the shortest route on an open grid", () => {
  const grid = createGrid({ cols: 5, rows: 3, entry: { x: 0, y: 1 }, exit: { x: 4, y: 1 } });
  const path = findPath(grid);
  assert.ok(path, "path exists");
  assert.equal(path.length, 5); // Manhattan distance 4 + endpoints
  assert.deepEqual(path[0], { x: 0, y: 1 });
  assert.deepEqual(path[path.length - 1], { x: 4, y: 1 });
});

test("placement that fully blocks the only corridor is rejected", () => {
  const grid = createGrid({ cols: 5, rows: 1, entry: { x: 0, y: 0 }, exit: { x: 4, y: 0 } });
  const chk = checkPlacement(grid, 2, 0, new Set());
  assert.equal(chk.ok, false);
  assert.equal(chk.reason, "would-block-path");
});

test("placement on portal / rock / occupied tiles is rejected", () => {
  const grid = createGrid({
    cols: 5, rows: 3, entry: { x: 0, y: 1 }, exit: { x: 4, y: 1 },
    blocked: [{ x: 2, y: 0 }],
  });
  assert.equal(checkPlacement(grid, 0, 1, new Set()).reason, "entry");
  assert.equal(checkPlacement(grid, 4, 1, new Set()).reason, "exit");
  assert.equal(checkPlacement(grid, 2, 0, new Set()).reason, "blocked");
  assert.equal(checkPlacement(grid, 2, 2, new Set([tileKey(2, 2)])).reason, "occupied");
});

test("path reroutes around a placed tower (longer, never through it)", () => {
  const grid = createGrid({ cols: 5, rows: 3, entry: { x: 0, y: 1 }, exit: { x: 4, y: 1 } });
  const before = findPath(grid);
  const chk = checkPlacement(grid, 2, 1, new Set());
  assert.equal(chk.ok, true);
  assert.ok(chk.path.length > before.length, "detour is longer");
  assert.ok(!chk.path.some((p) => p.x === 2 && p.y === 1), "route avoids the tower tile");
  // verify via findPath with the tower tile blocked directly too
  const rerouted = findPath(grid, new Set([tileKey(2, 1)]));
  assert.ok(rerouted && rerouted.length === chk.path.length);
  assert.ok(Math.abs(pathLength(rerouted) - (rerouted.length - 1)) < 1e-9);
});

test("all hand-authored maps have a valid entry->exit route", () => {
  HAND_MAPS.forEach((_, i) => {
    const { grid } = handMap(i);
    const path = findPath(grid);
    assert.ok(path && path.length >= grid.cols, `hand map ${i} routable`);
  });
});

test("procedural maps are seeded, routable, and deterministic", () => {
  const a = generateMap("unit-seed-42");
  const b = generateMap("unit-seed-42");
  assert.deepEqual([...a.grid.blocked].sort(), [...b.grid.blocked].sort());
  assert.deepEqual(a.grid.entry, b.grid.entry);
  assert.deepEqual(a.grid.exit, b.grid.exit);
  const path = findPath(a.grid);
  assert.ok(path && path.length >= a.grid.cols + 2);
  // a bunch of other seeds all produce routable maps
  for (const s of ["alpha", "beta", "gamma-7", "12345", "seed-x"]) {
    const { grid } = generateMap(s);
    assert.ok(findPath(grid), `seed ${s} routable`);
  }
});
