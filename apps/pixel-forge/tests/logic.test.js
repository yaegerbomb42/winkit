import test from "node:test";
import assert from "node:assert/strict";

import {
  addFrame, cloneDoc, createDoc, createFrame, deleteFrame, duplicateFrame,
  getPixel, moveFrame, resizeDoc, setPixel,
} from "../src/doc.js";
import { bresenham, drawLine, eyedropper, floodFill, mirrorPoints, stampPixel } from "../src/tools.js";
import { History } from "../src/history.js";
import { hexToRgba, normalizeHex } from "../src/palettes.js";

const RED = "#ff0000";

test("colors: hex <-> rgba and normalization", () => {
  assert.deepEqual(hexToRgba("#ff8000"), [255, 128, 0, 255]);
  assert.deepEqual(hexToRgba(null), [0, 0, 0, 0]);
  assert.equal(normalizeHex("#F00"), "#ff0000");
  assert.equal(normalizeHex("#FF8000"), "#ff8000");
  assert.equal(normalizeHex("nope"), null);
  assert.equal(normalizeHex(42), null);
});

test("doc: set/get pixel bounds", () => {
  const f = createFrame(8, 8);
  assert.equal(setPixel(f, 8, 8, 3, 2, RED), true);
  assert.deepEqual(getPixel(f, 8, 8, 3, 2), [255, 0, 0, 255]);
  assert.equal(setPixel(f, 8, 8, 8, 0, RED), false);
  assert.equal(setPixel(f, 8, 8, -1, 0, RED), false);
  assert.equal(getPixel(f, 8, 8, 99, 0), null);
  setPixel(f, 8, 8, 3, 2, null);
  assert.deepEqual(getPixel(f, 8, 8, 3, 2), [0, 0, 0, 0]);
});

test("doc: resize crops and pads, keeping the overlap", () => {
  const doc = createDoc(16, 16);
  setPixel(doc.frames[0], 16, 16, 0, 0, RED);
  setPixel(doc.frames[0], 16, 16, 15, 15, "#00ff00");
  setPixel(doc.frames[0], 16, 16, 7, 7, "#0000ff");
  resizeDoc(doc, 8, 8);
  assert.equal(doc.width, 8);
  assert.deepEqual(getPixel(doc.frames[0], 8, 8, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(getPixel(doc.frames[0], 8, 8, 7, 7), [0, 0, 255, 255]);
  resizeDoc(doc, 32, 32);
  assert.equal(doc.width, 32);
  assert.deepEqual(getPixel(doc.frames[0], 32, 32, 7, 7), [0, 0, 255, 255]);
  assert.deepEqual(getPixel(doc.frames[0], 32, 32, 31, 31), [0, 0, 0, 0]); // padded transparent
  assert.throws(() => resizeDoc(doc, 7, 7), RangeError);
});

test("doc: frame add / duplicate / delete / reorder, always >= 1 frame", () => {
  const doc = createDoc(8, 8);
  setPixel(doc.frames[0], 8, 8, 1, 1, RED);
  const i1 = addFrame(doc);
  assert.equal(doc.frames.length, 2);
  assert.equal(doc.currentFrame, i1);
  const i2 = duplicateFrame(doc, 0);
  assert.equal(doc.frames.length, 3);
  assert.deepEqual(getPixel(doc.frames[i2], 8, 8, 1, 1), [255, 0, 0, 255]); // copy of frame 0
  assert.equal(moveFrame(doc, 2, 0), true); // blank frame moves to front
  assert.deepEqual(getPixel(doc.frames[0], 8, 8, 1, 1), [0, 0, 0, 0]);
  assert.deepEqual(getPixel(doc.frames[1], 8, 8, 1, 1), [255, 0, 0, 255]); // red copy now second
  assert.equal(deleteFrame(doc, 0), true);
  assert.equal(deleteFrame(doc, 0), true);
  assert.equal(doc.frames.length, 1);
  assert.equal(deleteFrame(doc, 0), false); // last frame is protected
  assert.equal(doc.frames.length, 1);
});

test("bresenham: endpoints, count, monotonicity in all directions", () => {
  assert.deepEqual(bresenham(0, 0, 0, 0), [[0, 0]]);
  assert.deepEqual(bresenham(0, 0, 3, 0), [[0, 0], [1, 0], [2, 0], [3, 0]]);
  assert.deepEqual(bresenham(2, 0, 2, 3), [[2, 0], [2, 1], [2, 2], [2, 3]]);
  const diag = bresenham(0, 0, 5, 5);
  assert.equal(diag.length, 6);
  assert.deepEqual(diag[5], [5, 5]);
  const rev = bresenham(5, 5, 0, 0);
  assert.deepEqual(rev[0], [5, 5]);
  assert.deepEqual(rev[rev.length - 1], [0, 0]);
  const shallow = bresenham(0, 0, 7, 2);
  assert.equal(shallow.length, 8);
  for (let i = 1; i < shallow.length; i++) {
    assert.equal(shallow[i][0], shallow[i - 1][0] + 1);
    assert.ok(Math.abs(shallow[i][1] - shallow[i - 1][1]) <= 1);
  }
});

test("mirror: points for h / v / both, deduplicated on the axis", () => {
  assert.deepEqual(mirrorPoints(2, 3, 16, 16, "none"), [[2, 3]]);
  assert.deepEqual(mirrorPoints(2, 3, 16, 16, "h"), [[2, 3], [13, 3]]);
  assert.deepEqual(mirrorPoints(2, 3, 16, 16, "v"), [[2, 3], [2, 12]]);
  assert.equal(mirrorPoints(2, 3, 16, 16, "both").length, 4);
  // even width 8: center pair collapses onto itself for x=... no axis pixel, but odd check:
  assert.deepEqual(mirrorPoints(0, 0, 1, 1, "both"), [[0, 0]]);
});

test("mirror draw: stamp and line paint all symmetric copies", () => {
  const f = createFrame(16, 16);
  const written = stampPixel(f, 16, 16, 2, 3, RED, "both");
  assert.equal(written.length, 4);
  for (const [x, y] of [[2, 3], [13, 3], [2, 12], [13, 12]]) {
    assert.deepEqual(getPixel(f, 16, 16, x, y), [255, 0, 0, 255]);
  }
  const f2 = createFrame(16, 16);
  drawLine(f2, 16, 16, 1, 1, 3, 1, RED, "h");
  assert.deepEqual(getPixel(f2, 16, 16, 1, 1), [255, 0, 0, 255]);
  assert.deepEqual(getPixel(f2, 16, 16, 14, 1), [255, 0, 0, 255]); // mirrored end
  assert.deepEqual(getPixel(f2, 16, 16, 12, 1), [255, 0, 0, 255]); // mirrored start
});

test("flood fill: bounded region stops at a border", () => {
  const f = createFrame(8, 8);
  // box border x/y in [2..5]
  for (let i = 2; i <= 5; i++) {
    setPixel(f, 8, 8, i, 2, RED); setPixel(f, 8, 8, i, 5, RED);
    setPixel(f, 8, 8, 2, i, RED); setPixel(f, 8, 8, 5, i, RED);
  }
  const changed = floodFill(f, 8, 8, 3, 3, "#00ff00");
  assert.equal(changed, 4); // interior 3..4 x 3..4
  assert.deepEqual(getPixel(f, 8, 8, 3, 3), [0, 255, 0, 255]);
  assert.deepEqual(getPixel(f, 8, 8, 0, 0), [0, 0, 0, 0]); // outside untouched
  assert.deepEqual(getPixel(f, 8, 8, 2, 2), [255, 0, 0, 255]); // border untouched
  // filling outside must not leak in
  const outside = floodFill(f, 8, 8, 0, 0, "#0000ff");
  assert.equal(outside, 64 - 12 - 4);
  assert.deepEqual(getPixel(f, 8, 8, 3, 3), [0, 255, 0, 255]);
});

test("flood fill: same-color is a no-op; out-of-bounds is a no-op", () => {
  const f = createFrame(8, 8);
  setPixel(f, 8, 8, 4, 4, RED);
  assert.equal(floodFill(f, 8, 8, 4, 4, RED), 0);
  assert.equal(floodFill(f, 8, 8, -1, 0, "#00ff00"), 0);
  assert.equal(floodFill(f, 8, 8, 99, 99, "#00ff00"), 0);
  // erase fill back to transparent
  assert.equal(floodFill(f, 8, 8, 4, 4, null), 1);
  assert.deepEqual(getPixel(f, 8, 8, 4, 4), [0, 0, 0, 0]);
});

test("flood fill: whole 32x32 frame quickly (iterative, no recursion blowup)", () => {
  const f = createFrame(32, 32);
  const t0 = Date.now();
  const changed = floodFill(f, 32, 32, 16, 16, "#123456");
  const ms = Date.now() - t0;
  assert.equal(changed, 1024);
  assert.ok(ms < 2000, `32x32 fill took ${ms}ms`);
  assert.deepEqual(getPixel(f, 32, 32, 0, 0), [0x12, 0x34, 0x56, 255]);
  assert.deepEqual(getPixel(f, 32, 32, 31, 31), [0x12, 0x34, 0x56, 255]);
});

test("eyedropper returns the pixel color", () => {
  const f = createFrame(8, 8);
  setPixel(f, 8, 8, 1, 2, "#29adff");
  assert.deepEqual(eyedropper(f, 8, 8, 1, 2), [0x29, 0xad, 0xff, 255]);
  assert.equal(eyedropper(f, 8, 8, 9, 9), null);
});

test("history: undo/redo round-trip", () => {
  const h = new History(100);
  assert.equal(h.canUndo(), false);
  assert.equal(h.undo("b"), null);
  h.push("a");
  assert.equal(h.canUndo(), true);
  assert.equal(h.undo("b"), "a");
  assert.equal(h.canRedo(), true);
  assert.equal(h.redo("a"), "b");
  assert.equal(h.canUndo(), true); // "a" pushed back by redo path? redo pushes current ("a")
  assert.equal(h.undo("b"), "a");
});

test("history: a new edit clears the redo stack", () => {
  const h = new History(100);
  h.push("s1");
  h.push("s2");
  assert.equal(h.undo("s3"), "s2");
  assert.equal(h.canRedo(), true);
  h.push("s2-edited");
  assert.equal(h.canRedo(), false);
  assert.equal(h.redo("x"), null);
});

test("history: bounded stack drops the oldest entries", () => {
  const h = new History(3);
  for (const s of ["a", "b", "c", "d", "e"]) h.push(s);
  assert.equal(h.size, 3);
  assert.equal(h.undo("z"), "e");
  assert.equal(h.undo("y"), "d");
  assert.equal(h.undo("x"), "c");
  assert.equal(h.canUndo(), false); // "a"/"b" were dropped
  assert.equal(h.undo("w"), null);
  h.clear();
  assert.equal(h.size, 0);
  assert.equal(h.redoSize, 0);
});

test("history: stores deep document snapshots independently", () => {
  const doc = createDoc(8, 8);
  const h = new History(10);
  // simulate main.js usage: caller clones before mutating
  const snap = () => cloneDoc(doc);
  h.push(snap());
  setPixel(doc.frames[0], 8, 8, 0, 0, RED);
  const back = h.undo(snap());
  assert.deepEqual(getPixel(back.frames[0], 8, 8, 0, 0), [0, 0, 0, 0]);
});
