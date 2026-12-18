import test from "node:test";
import assert from "node:assert/strict";

import { createDoc, getPixel, setPixel } from "../src/doc.js";
import {
  base64UrlDecode, base64UrlEncode, decodeFrame, decodeShare,
  encodeFrame, encodeShare, exportJSON, importJSON,
  rleDecodeIndices, rleEncodeIndices,
} from "../src/codec.js";
import { compositeFrame, compositeSheet, sheetLayout } from "../src/sheet.js";
import { getPalette, paletteIds } from "../src/palettes.js";

function sampleDoc() {
  const doc = createDoc(16, 16, { fps: 12 });
  setPixel(doc.frames[0], 16, 16, 0, 0, "#ff004d");
  setPixel(doc.frames[0], 16, 16, 15, 15, "#00e436");
  setPixel(doc.frames[0], 16, 16, 8, 8, "#29adff");
  setPixel(doc.frames[0], 16, 16, 8, 9, "#29adff");
  const f2 = doc.frames[0].slice();
  f2.fill(0);
  doc.frames.push(f2);
  setPixel(doc.frames[1], 16, 16, 3, 3, "#ffa300");
  return doc;
}

test("base64url: round-trip incl. bytes that produce + and / in standard b64", () => {
  const bytes = Uint8Array.from([251, 255, 254, 0, 1, 127, 128, 64, 222, 173, 190, 239]);
  const enc = base64UrlEncode(bytes);
  assert.ok(!/[+/=]/.test(enc), `not url-safe: ${enc}`);
  assert.deepEqual([...base64UrlDecode(enc)], [...bytes]);
  assert.deepEqual([...base64UrlDecode(enc + "=")], [...bytes]); // padding tolerated
});

test("rle: runs split at 255 and decode validates length", () => {
  const indices = new Uint16Array(1024); // all zero (transparent)
  const encoded = rleEncodeIndices(indices);
  assert.equal(encoded.length % 3, 0);
  assert.deepEqual([...rleDecodeIndices(encoded, 1024)], [...indices]);
  // single pixels alternate
  const alt = Uint16Array.from([1, 2, 1, 2, 3]);
  assert.deepEqual([...rleDecodeIndices(rleEncodeIndices(alt), 5)], [1, 2, 1, 2, 3]);
  assert.throws(() => rleDecodeIndices(Uint8Array.from([1, 0]), 1), /corrupt/);
  assert.throws(() => rleDecodeIndices(encoded, 10), /expected/);
});

test("frame encode/decode round-trip preserves every pixel", () => {
  const doc = sampleDoc();
  const encoded = encodeFrame(doc.frames[0], 16, 16);
  assert.equal(encoded.palette[0], "#00000000");
  const back = decodeFrame(encoded, 16, 16);
  assert.deepEqual([...back], [...doc.frames[0]]);
});

test("JSON export/import round-trip preserves doc, fps and metadata", () => {
  const doc = sampleDoc();
  const json = exportJSON(doc);
  assert.equal(json.width, 16);
  assert.equal(json.height, 16);
  assert.equal(json.fps, 12);
  assert.ok(Array.isArray(json.palette) && json.palette.length >= 4);
  assert.equal(json.frames.length, 2);
  assert.ok(json.frames.every((s) => typeof s === "string" && s.length > 0));
  const back = importJSON(json);
  assert.equal(back.width, 16);
  assert.equal(back.fps, 12);
  assert.equal(back.frames.length, 2);
  assert.deepEqual([...back.frames[0]], [...doc.frames[0]]);
  assert.deepEqual([...back.frames[1]], [...doc.frames[1]]);
  // also accepts a JSON string
  const back2 = importJSON(JSON.stringify(json));
  assert.deepEqual([...back2.frames[0]], [...doc.frames[0]]);
});

test("JSON import rejects bad documents", () => {
  assert.throws(() => importJSON({ width: 7, height: 7, palette: ["#00000000"], frames: ["AA"] }), /size/);
  assert.throws(() => importJSON({ width: 8, height: 8, palette: [], frames: [] }), /palette/);
  assert.throws(() => importJSON({ width: 8, height: 8, palette: ["red"], frames: ["AA"] }), /palette/);
  assert.throws(() => importJSON("not json"), SyntaxError);
});

test("share hash round-trip: multi-frame, multi-color, 32x32", () => {
  const doc = createDoc(32, 32, { fps: 24 });
  setPixel(doc.frames[0], 32, 32, 0, 0, "#ff004d");
  setPixel(doc.frames[0], 32, 32, 31, 31, "#ffffff");
  setPixel(doc.frames[0], 32, 32, 16, 16, "#123456");
  const f2 = new Uint8ClampedArray(doc.frames[0]);
  doc.frames.push(f2);
  setPixel(doc.frames[1], 32, 32, 5, 5, "#a7f070");
  const share = encodeShare(doc);
  assert.ok(share.startsWith("pf1."));
  const back = decodeShare(share);
  assert.equal(back.width, 32);
  assert.equal(back.height, 32);
  assert.equal(back.fps, 24);
  assert.equal(back.frames.length, 2);
  assert.deepEqual([...back.frames[0]], [...doc.frames[0]]);
  assert.deepEqual([...back.frames[1]], [...doc.frames[1]]);
  // decode also accepts the bare base64url (no prefix)
  const bare = decodeShare(share.slice(4));
  assert.deepEqual([...bare.frames[0]], [...doc.frames[0]]);
  // re-encoding the decoded doc is stable
  assert.equal(encodeShare(back), share);
});

test("share hash rejects garbage", () => {
  assert.throws(() => decodeShare("pf1.!!!"), Error);
  assert.throws(() => decodeShare("pf1.AAAA"), Error);
  assert.throws(() => decodeShare(""), Error);
});

test("palettes: curated sets exist, are valid hex, right sizes", () => {
  assert.deepEqual(paletteIds().sort(), ["endesga32", "gameboy", "grayscale", "pico8", "sweetie16"]);
  assert.equal(getPalette("pico8").colors.length, 16);
  assert.equal(getPalette("gameboy").colors.length, 4);
  assert.equal(getPalette("endesga32").colors.length, 32);
  assert.equal(getPalette("grayscale").colors.length, 7);
  for (const id of paletteIds()) {
    for (const c of getPalette(id).colors) assert.match(c, /^#[0-9a-f]{6}$/);
    assert.equal(new Set(getPalette(id).colors).size, getPalette(id).colors.length, `${id} has dupes`);
  }
  assert.equal(getPalette("unknown").id, "pico8"); // safe fallback
});

test("sheet layout: horizontal dimensions at various scales", () => {
  assert.deepEqual(sheetLayout(16, 16, 3, 1), {
    width: 48, height: 16, frameWidth: 16, frameHeight: 16, frameCount: 3, scale: 1,
  });
  const l = sheetLayout(8, 8, 4, 16);
  assert.equal(l.width, 8 * 4 * 16);
  assert.equal(l.height, 8 * 16);
  assert.throws(() => sheetLayout(0, 8, 1), RangeError);
  assert.throws(() => sheetLayout(8, 8, 0), RangeError);
  assert.throws(() => sheetLayout(8, 8, 1, 0), RangeError);
});

test("sheet compositing: pixel placement across frames at 1x and scaled", () => {
  const doc = sampleDoc(); // 16x16, 2 frames, red at (0,0) f1; orange at (3,3) f2
  const sheet = compositeSheet(doc.frames, 16, 16, 1);
  assert.equal(sheet.width, 32);
  assert.equal(sheet.height, 16);
  assert.deepEqual(getPixel(sheet.data, sheet.width, sheet.height, 0, 0), [255, 0, 77, 255]);
  assert.deepEqual(getPixel(sheet.data, sheet.width, sheet.height, 15, 15), [0, 228, 54, 255]);
  assert.deepEqual(getPixel(sheet.data, sheet.width, sheet.height, 16 + 3, 3), [255, 163, 0, 255]);
  assert.deepEqual(getPixel(sheet.data, sheet.width, sheet.height, 8, 8), [41, 173, 255, 255]);
  assert.deepEqual(getPixel(sheet.data, sheet.width, sheet.height, 16 + 0, 0), [0, 0, 0, 0]);

  const scaled = compositeSheet(doc.frames, 16, 16, 4);
  assert.equal(scaled.width, 128);
  assert.equal(scaled.height, 64);
  // (0,0) source pixel becomes a 4x4 block
  assert.deepEqual(getPixel(scaled.data, scaled.width, scaled.height, 3, 3), [255, 0, 77, 255]);
  assert.deepEqual(getPixel(scaled.data, scaled.width, scaled.height, 4, 0), [0, 0, 0, 0]);
  // frame 2 starts at x = 16*4
  assert.deepEqual(getPixel(scaled.data, scaled.width, scaled.height, 64 + 12, 12), [255, 163, 0, 255]);
});

test("single-frame compositing scales with nearest neighbour", () => {
  const doc = sampleDoc();
  const one = compositeFrame(doc.frames[0], 16, 16, 8);
  assert.equal(one.width, 128);
  assert.equal(one.height, 128);
  assert.deepEqual(getPixel(one.data, 128, 128, 15 * 8, 15 * 8), [0, 228, 54, 255]);
  assert.deepEqual(getPixel(one.data, 128, 128, 15 * 8 + 7, 15 * 8 + 7), [0, 228, 54, 255]);
  assert.throws(() => compositeFrame(doc.frames[0], 16, 16, 0), RangeError);
  assert.throws(() => compositeSheet([], 16, 16, 1), RangeError);
});
