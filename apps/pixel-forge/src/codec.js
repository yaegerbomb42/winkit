// Frame encoding, RLE, base64url, share-hash and JSON import/export. Pure.

import { clampFps, createDoc, createFrame, isValidSize } from "./doc.js";
import { rgbaToHex } from "./palettes.js";

const TRANSPARENT_HEX = "#00000000";

/* ------------------------------ base64url ------------------------------- */

export function base64UrlEncode(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  let b64;
  if (typeof Buffer !== "undefined") {
    b64 = Buffer.from(bytes).toString("base64");
  } else {
    b64 = btoa(bin);
  }
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(str) {
  if (typeof str !== "string") throw new TypeError("base64url input must be a string");
  let b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  let bin;
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* -------------------------------- palette ------------------------------- */

/**
 * Build an encoding palette for one or more frames.
 * Index 0 is always transparent ("#00000000"); opaque colors follow in
 * first-seen scan order. Returns { palette: string[], indexOf: Map }.
 */
export function buildPalette(frames) {
  const palette = [TRANSPARENT_HEX];
  const indexOf = new Map();
  indexOf.set(TRANSPARENT_HEX, 0);
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i += 4) {
      const a = frame[i + 3];
      let key;
      if (a === 0) continue; // transparent is index 0
      key = rgbaToHex([frame[i], frame[i + 1], frame[i + 2], 255]);
      if (!indexOf.has(key)) {
        indexOf.set(key, palette.length);
        palette.push(key);
      }
    }
  }
  return { palette, indexOf };
}

export function frameToIndices(frame, indexOf) {
  const count = frame.length / 4;
  const indices = new Uint16Array(count);
  for (let p = 0; p < count; p++) {
    const i = p * 4;
    if (frame[i + 3] === 0) { indices[p] = 0; continue; }
    const key = rgbaToHex([frame[i], frame[i + 1], frame[i + 2], 255]);
    const idx = indexOf.get(key);
    if (idx === undefined) throw new Error(`color ${key} not in palette`);
    indices[p] = idx;
  }
  return indices;
}

export function indicesToFrame(indices, palette, width, height) {
  const frame = createFrame(width, height);
  if (indices.length !== width * height) throw new Error("index count does not match dimensions");
  for (let p = 0; p < indices.length; p++) {
    const idx = indices[p];
    const hex = palette[idx];
    if (hex === undefined) throw new Error(`palette index ${idx} out of range`);
    if (idx === 0 || hex === TRANSPARENT_HEX) continue; // stays transparent
    const i = p * 4;
    frame[i] = parseInt(hex.slice(1, 3), 16);
    frame[i + 1] = parseInt(hex.slice(3, 5), 16);
    frame[i + 2] = parseInt(hex.slice(5, 7), 16);
    frame[i + 3] = 255;
  }
  return frame;
}

/* ---------------------------------- RLE --------------------------------- */
// Stream of [count:uint8 (1..255), index:uint16 LE] triples.

export function rleEncodeIndices(indices) {
  const bytes = [];
  let i = 0;
  while (i < indices.length) {
    const value = indices[i];
    let run = 1;
    while (i + run < indices.length && indices[i + run] === value && run < 255) run++;
    bytes.push(run, value & 0xff, (value >> 8) & 0xff);
    i += run;
  }
  return Uint8Array.from(bytes);
}

export function rleDecodeIndices(bytes, expectedLength) {
  if (bytes.length % 3 !== 0) throw new Error("corrupt RLE stream (length must be a multiple of 3)");
  const out = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const count = bytes[i];
    const value = bytes[i + 1] | (bytes[i + 2] << 8);
    if (count === 0) throw new Error("corrupt RLE stream (zero run)");
    for (let k = 0; k < count; k++) out.push(value);
  }
  if (expectedLength !== undefined && out.length !== expectedLength) {
    throw new Error(`RLE decoded ${out.length} pixels, expected ${expectedLength}`);
  }
  return Uint16Array.from(out);
}

/* --------------------------- frame / doc JSON --------------------------- */

export function encodeFrame(frame, width, height) {
  const { palette, indexOf } = buildPalette([frame]);
  const indices = frameToIndices(frame, indexOf);
  return { palette, data: base64UrlEncode(rleEncodeIndices(indices)) };
}

export function decodeFrame(encoded, width, height) {
  if (!encoded || !Array.isArray(encoded.palette) || typeof encoded.data !== "string") {
    throw new Error("invalid encoded frame");
  }
  const indices = rleDecodeIndices(base64UrlDecode(encoded.data), width * height);
  return indicesToFrame(indices, encoded.palette, width, height);
}

/** JSON export object: {app,version,width,height,fps,palette,frames[]} */
export function exportJSON(doc) {
  const { palette, indexOf } = buildPalette(doc.frames);
  const frames = doc.frames.map((frame) =>
    base64UrlEncode(rleEncodeIndices(frameToIndices(frame, indexOf))));
  return {
    app: "pixel-forge",
    version: 1,
    width: doc.width,
    height: doc.height,
    fps: doc.fps,
    palette,
    frames,
  };
}

export function importJSON(obj) {
  let data = obj;
  if (typeof obj === "string") data = JSON.parse(obj);
  if (!data || typeof data !== "object") throw new Error("invalid Pixel Forge JSON");
  const { width, height } = data;
  if (!isValidSize(width) || !isValidSize(height)) throw new Error("unsupported canvas size");
  if (!Array.isArray(data.palette) || !data.palette.length) throw new Error("missing palette");
  if (!Array.isArray(data.frames) || !data.frames.length) throw new Error("missing frames");
  // Normalize palette entries (#rrggbb or the transparent sentinel).
  const palette = data.palette.map((c) => {
    if (c === TRANSPARENT_HEX || c === "transparent") return TRANSPARENT_HEX;
    if (typeof c !== "string" || !/^#[0-9a-fA-F]{6}$/.test(c)) throw new Error(`invalid palette color: ${c}`);
    return c.toLowerCase();
  });
  const doc = createDoc(width, height, { fps: clampFps(data.fps ?? 8), paletteId: data.paletteId });
  doc.frames = data.frames.map((encoded) => {
    if (typeof encoded !== "string") throw new Error("frame must be an encoded string");
    const indices = rleDecodeIndices(base64UrlDecode(encoded), width * height);
    return indicesToFrame(indices, palette, width, height);
  });
  doc.currentFrame = 0;
  return doc;
}

/* ------------------------------ share hash ------------------------------ */
// Binary layout, then base64url:
//   [0]=width [1]=height [2]=fps [3]=paletteCount-1 (<=255)
//   palette: paletteCount * 4 bytes RGBA (index 0 = 00 00 00 00)
//   [next]=frameCount-1
//   per frame: byteLength uint16 LE, then RLE bytes
// Encoded with a "pf1." prefix in the URL hash (e.g. #pf1.XXXX).

export const SHARE_PREFIX = "pf1.";

export function encodeShare(doc) {
  const { palette, indexOf } = buildPalette(doc.frames);
  if (palette.length > 256) throw new Error("too many colors to share (max 256)");
  if (doc.frames.length > 256) throw new Error("too many frames to share (max 256)");
  const out = [doc.width, doc.height, doc.fps, palette.length - 1];
  for (const hex of palette) {
    if (hex === TRANSPARENT_HEX) out.push(0, 0, 0, 0);
    else out.push(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255);
  }
  out.push(doc.frames.length - 1);
  for (const frame of doc.frames) {
    const rle = rleEncodeIndices(frameToIndices(frame, indexOf));
    out.push(rle.length & 0xff, (rle.length >> 8) & 0xff);
    for (const b of rle) out.push(b);
  }
  return SHARE_PREFIX + base64UrlEncode(Uint8Array.from(out));
}

export function decodeShare(str) {
  if (typeof str !== "string") throw new TypeError("share must be a string");
  const raw = str.startsWith(SHARE_PREFIX) ? str.slice(SHARE_PREFIX.length) : str;
  const bytes = base64UrlDecode(raw);
  if (bytes.length < 5) throw new Error("share data too short");
  const width = bytes[0], height = bytes[1], fps = bytes[2];
  if (!isValidSize(width) || !isValidSize(height)) throw new Error("unsupported canvas size in share");
  const paletteCount = bytes[3] + 1;
  let pos = 4;
  if (bytes.length < pos + paletteCount * 4 + 1) throw new Error("share data truncated (palette)");
  const palette = [];
  for (let i = 0; i < paletteCount; i++) {
    const r = bytes[pos], g = bytes[pos + 1], b = bytes[pos + 2], a = bytes[pos + 3];
    pos += 4;
    palette.push(a === 0 ? TRANSPARENT_HEX :
      "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join(""));
  }
  const frameCount = bytes[pos] + 1; pos++;
  const doc = createDoc(width, height, { fps: clampFps(fps) });
  const frames = [];
  for (let f = 0; f < frameCount; f++) {
    if (pos + 2 > bytes.length) throw new Error("share data truncated (frame header)");
    const len = bytes[pos] | (bytes[pos + 1] << 8); pos += 2;
    if (pos + len > bytes.length) throw new Error("share data truncated (frame body)");
    const indices = rleDecodeIndices(bytes.subarray(pos, pos + len), width * height);
    pos += len;
    frames.push(indicesToFrame(indices, palette, width, height));
  }
  doc.frames = frames;
  doc.currentFrame = 0;
  return doc;
}
