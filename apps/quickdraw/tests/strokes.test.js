import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PALETTE, createStroke, encodeStroke, decodeStroke, encodeBatch, decodeBatch,
  makePacket, applyPacket, mergeStrokes, removeStrokeById, undoLastStroke,
  StrokeBatcher, round3, clamp01,
} from "../src/strokes.js";

test("clamp01 and round3 keep coordinates in range", () => {
  assert.equal(clamp01(-1), 0);
  assert.equal(clamp01(2), 1);
  assert.equal(clamp01("x"), 0);
  assert.equal(round3(0.12345), 0.123);
});

test("encode/decode round-trips a stroke (palette color, size, points)", () => {
  const stroke = createStroke({
    id: "s1", color: PALETTE[2], size: 0.012,
    points: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.25 }, { x: 0.999, y: 1 }],
  });
  const decoded = decodeStroke(encodeStroke(stroke));
  assert.equal(decoded.id, "s1");
  assert.equal(decoded.color, PALETTE[2]);
  assert.equal(decoded.erase, false);
  assert.ok(Math.abs(decoded.size - 0.012) < 1e-9);
  assert.deepEqual(decoded.points, stroke.points);
});

test("encode/decode keeps custom colors and the eraser flag", () => {
  const stroke = createStroke({ id: "s2", color: "#123abc", size: 0.02, erase: true, points: [{ x: 0, y: 0 }] });
  const decoded = decodeStroke(encodeStroke(stroke));
  assert.equal(decoded.erase, true);
  assert.equal(decoded.color.toLowerCase(), "#fffdf6"); // eraser encodes as paper
  assert.ok(Math.abs(decoded.size - 0.02) < 1e-9);
});

test("batch encode/decode round-trips a list of strokes", () => {
  const strokes = [
    createStroke({ id: "a", color: PALETTE[0], size: 0.007, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }),
    createStroke({ id: "b", color: PALETTE[5], size: 0.0035, points: [] }),
    createStroke({ id: "c", erase: true, size: 0.02, points: [{ x: 0.9, y: 0.9 }] }),
  ];
  const decoded = decodeBatch(encodeBatch(strokes));
  assert.equal(decoded.length, 3);
  assert.deepEqual(decoded.map((s) => s.id), ["a", "b", "c"]);
  assert.equal(decoded[1].color, PALETTE[5]);
  assert.equal(decoded[2].erase, true);
});

test("applyPacket reassembles a live stroke and marks it done", () => {
  const strokes = [];
  const base = createStroke({ id: "live", color: PALETTE[3], size: 0.007 });
  applyPacket(strokes, makePacket(base, [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }], false));
  applyPacket(strokes, makePacket(base, [{ x: 0.3, y: 0.3 }], true));
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].points.length, 3);
  assert.equal(strokes[0].color, PALETTE[3]);
  assert.equal(strokes[0].done, true);
  assert.equal(applyPacket(strokes, null), null);
  assert.equal(applyPacket(strokes, {}), null);
});

test("mergeStrokes: snapshot drops finished strokes missing from it (undo/clear)", () => {
  const local = [
    createStroke({ id: "keep", points: [{ x: 0.1, y: 0.1 }], done: true }),
    createStroke({ id: "gone", points: [{ x: 0.2, y: 0.2 }], done: true }),
  ];
  const incoming = [createStroke({ id: "keep", points: [{ x: 0.1, y: 0.1 }], done: true })];
  const merged = mergeStrokes(local, incoming);
  assert.deepEqual(merged.map((s) => s.id), ["keep"]);
});

test("mergeStrokes preserves local in-progress strokes and longer point lists", () => {
  const local = [
    createStroke({ id: "live", points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }, { x: 0.3, y: 0.3 }], done: false }),
  ];
  const incoming = [
    createStroke({ id: "live", points: [{ x: 0.1, y: 0.1 }], done: true }),
    createStroke({ id: "old", points: [{ x: 0.9, y: 0.9 }], done: true }),
  ];
  const merged = mergeStrokes(local, incoming);
  const live = merged.find((s) => s.id === "live");
  assert.equal(live.points.length, 3);
  assert.ok(merged.some((s) => s.id === "old"));
});

test("removeStrokeById and undoLastStroke (with predicate)", () => {
  const strokes = [
    createStroke({ id: "mine-1", points: [] }),
    createStroke({ id: "theirs", points: [] }),
    createStroke({ id: "mine-2", points: [] }),
  ];
  const removed = undoLastStroke(strokes, (s) => s.id.startsWith("mine"));
  assert.equal(removed.id, "mine-2");
  assert.deepEqual(strokes.map((s) => s.id), ["mine-1", "theirs"]);
  assert.equal(removeStrokeById(strokes, "theirs"), true);
  assert.equal(removeStrokeById(strokes, "nope"), false);
  assert.equal(undoLastStroke([]), null);
});

test("StrokeBatcher flushes at most every interval and always on end", () => {
  let now = 1000;
  const sent = [];
  const batcher = new StrokeBatcher({ send: (pkts) => sent.push(...pkts), intervalMs: 50, now: () => now });
  batcher.begin({ id: "b1", color: PALETTE[1], size: 0.007 });
  batcher.addPoint(0.1, 0.1);
  assert.equal(batcher.tick(), false); // too soon
  assert.equal(sent.length, 0);
  now += 50;
  assert.equal(batcher.tick(), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].p.length, 1);
  assert.equal(sent[0].d, 0);
  batcher.addPoint(0.2, 0.2);
  batcher.addPoint(0.3, 0.3);
  assert.equal(batcher.end(), true);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].p.length, 2);
  assert.equal(sent[1].d, 1);
  assert.equal(batcher.active, false);
});

test("streamed packets rebuild the drawn stroke on the receiving side", () => {
  let now = 0;
  const received = [];
  const batcher = new StrokeBatcher({ send: (pkts) => received.push(...pkts), intervalMs: 50, now: () => now });
  batcher.begin({ id: "stream-1", color: PALETTE[8], size: 0.012 });
  for (const [x, y] of [[0.1, 0.2], [0.3, 0.4], [0.5, 0.6], [0.7, 0.8]]) {
    batcher.addPoint(x, y);
    now += 60;
    batcher.tick();
  }
  batcher.end();
  const remote = [];
  for (const pkt of received) applyPacket(remote, pkt);
  assert.equal(remote.length, 1);
  assert.deepEqual(remote[0].points, [
    { x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }, { x: 0.5, y: 0.6 }, { x: 0.7, y: 0.8 },
  ]);
  assert.equal(remote[0].done, true);
});
