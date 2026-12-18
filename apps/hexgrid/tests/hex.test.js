import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hexBoard, hexDistance, axialToPixel, pixelToAxial,
  neighborKeys, ring, keyOf, axialRound,
} from "../src/hex.js";

test("board radius 4 has 61 cells, radius 0 has 1, radius 1 has 7, radius 2 has 19", () => {
  assert.equal(hexBoard(0).length, 1);
  assert.equal(hexBoard(1).length, 7);
  assert.equal(hexBoard(2).length, 19);
  assert.equal(hexBoard(4).length, 61);
});

test("ring sizes are 6*radius", () => {
  for (const r of [1, 2, 3, 4]) assert.equal(ring({ q: 0, r: 0 }, r).length, 6 * r);
  assert.equal(ring({ q: 2, r: -1 }, 0).length, 1);
});

test("center cell has 6 neighbors, corners of radius-4 board have 3", () => {
  const board = hexBoard(4);
  const byKey = new Map(board.map((c) => [c.key, c]));
  assert.equal(byKey.get("0,0").capacity, 6);
  assert.equal(byKey.get("0,0").neighbors.length, 6);
  assert.equal(byKey.get("4,0").capacity, 3);
  assert.equal(byKey.get("-4,0").capacity, 3);
  assert.equal(byKey.get("0,4").capacity, 3);
  // Edge (non-corner) cells have 4 neighbors.
  assert.equal(byKey.get("4,-2").capacity, 4);
});

test("neighbors are at distance 1 and symmetric", () => {
  const board = hexBoard(4);
  const set = new Set(board.map((c) => c.key));
  for (const c of board) {
    for (const nk of neighborKeys(c.q, c.r, set)) {
      const [nq, nr] = nk.split(",").map(Number);
      assert.equal(hexDistance(c, { q: nq, r: nr }), 1);
      assert.ok(neighborKeys(nq, nr, set).includes(c.key));
    }
  }
});

test("distance basics", () => {
  assert.equal(hexDistance({ q: 0, r: 0 }, { q: 0, r: 0 }), 0);
  assert.equal(hexDistance({ q: 0, r: 0 }, { q: 3, r: 0 }), 3);
  assert.equal(hexDistance({ q: 0, r: 0 }, { q: 2, r: -1 }), 2);
  assert.equal(hexDistance({ q: -2, r: 1 }, { q: 1, r: -2 }), 3);
});

test("pixel round trip for all radius-4 cells", () => {
  const size = 30;
  for (const c of hexBoard(4)) {
    const p = axialToPixel(c.q, c.r, size);
    const back = pixelToAxial(p.x, p.y, size);
    assert.deepEqual(back, { q: c.q, r: c.r }, `round trip ${c.key}`);
  }
});

test("axialRound keeps cube constraint", () => {
  for (const [q, r] of [[0.4, 0.4], [1.6, -0.3], [-2.2, 3.7]]) {
    const out = axialRound(q, r);
    assert.equal(out.q + out.r + (-out.q - out.r), 0);
    assert.equal(typeof out.q, "number");
  }
  assert.equal(keyOf(2, -3), "2,-3");
});
