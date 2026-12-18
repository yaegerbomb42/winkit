// Document model for Pixel Forge. Pure logic, no DOM.
// A frame is a Uint8ClampedArray of RGBA bytes (length w*h*4), row-major.
// A doc is { width, height, fps, paletteId, palette, frames, currentFrame }.

import { hexToRgba, normalizeHex } from "./palettes.js";

export const SIZES = [8, 16, 32];
export const TRANSPARENT = [0, 0, 0, 0];

export function isValidSize(n) {
  return SIZES.includes(n);
}

export function createFrame(width, height) {
  return new Uint8ClampedArray(width * height * 4); // all transparent
}

export function cloneFrame(frame) {
  return new Uint8ClampedArray(frame);
}

export function createDoc(width = 16, height = 16, opts = {}) {
  const w = isValidSize(width) ? width : 16;
  const h = isValidSize(height) ? height : w;
  return {
    width: w,
    height: h,
    fps: clampFps(opts.fps ?? 8),
    paletteId: opts.paletteId || "pico8",
    frames: [createFrame(w, h)],
    currentFrame: 0,
  };
}

export function cloneDoc(doc) {
  return {
    width: doc.width,
    height: doc.height,
    fps: doc.fps,
    paletteId: doc.paletteId,
    frames: doc.frames.map(cloneFrame),
    currentFrame: doc.currentFrame,
  };
}

export function clampFps(fps) {
  const n = Math.round(Number(fps));
  if (!Number.isFinite(n)) return 8;
  return Math.max(1, Math.min(24, n));
}

export function inBounds(doc, x, y) {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < doc.width && y < doc.height;
}

/** rgba: [r,g,b,a] array or hex string or null (transparent). Returns true if set. */
export function setPixel(frame, width, height, x, y, rgba) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  const c = typeof rgba === "string" || rgba == null ? hexToRgba(rgba) : rgba;
  const i = (y * width + x) * 4;
  frame[i] = c[0]; frame[i + 1] = c[1]; frame[i + 2] = c[2]; frame[i + 3] = c[3];
  return true;
}

export function getPixel(frame, width, height, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const i = (y * width + x) * 4;
  return [frame[i], frame[i + 1], frame[i + 2], frame[i + 3]];
}

export function pixelsEqual(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

/** Resize every frame by crop/pad (keeps overlapping region). Mutates doc. */
export function resizeDoc(doc, newWidth, newHeight) {
  if (!isValidSize(newWidth) || !isValidSize(newHeight)) {
    throw new RangeError(`size must be one of ${SIZES.join(", ")}`);
  }
  if (newWidth === doc.width && newHeight === doc.height) return doc;
  doc.frames = doc.frames.map((frame) => {
    const next = createFrame(newWidth, newHeight);
    const copyW = Math.min(doc.width, newWidth);
    const copyH = Math.min(doc.height, newHeight);
    for (let y = 0; y < copyH; y++) {
      for (let x = 0; x < copyW; x++) {
        const si = (y * doc.width + x) * 4;
        const di = (y * newWidth + x) * 4;
        next[di] = frame[si]; next[di + 1] = frame[si + 1];
        next[di + 2] = frame[si + 2]; next[di + 3] = frame[si + 3];
      }
    }
    return next;
  });
  doc.width = newWidth;
  doc.height = newHeight;
  doc.currentFrame = Math.min(doc.currentFrame, doc.frames.length - 1);
  return doc;
}

export function addFrame(doc, index = doc.frames.length) {
  const at = Math.max(0, Math.min(doc.frames.length, index));
  doc.frames.splice(at, 0, createFrame(doc.width, doc.height));
  doc.currentFrame = at;
  return at;
}

export function duplicateFrame(doc, index = doc.currentFrame) {
  if (index < 0 || index >= doc.frames.length) return -1;
  const at = index + 1;
  doc.frames.splice(at, 0, cloneFrame(doc.frames[index]));
  doc.currentFrame = at;
  return at;
}

/** Delete a frame; always keeps at least one frame. Returns true if removed. */
export function deleteFrame(doc, index = doc.currentFrame) {
  if (doc.frames.length <= 1) return false;
  if (index < 0 || index >= doc.frames.length) return false;
  doc.frames.splice(index, 1);
  doc.currentFrame = Math.min(doc.currentFrame, doc.frames.length - 1);
  if (index < doc.currentFrame) doc.currentFrame -= 1;
  doc.currentFrame = Math.max(0, Math.min(doc.currentFrame, doc.frames.length - 1));
  return true;
}

/** Move frame from `from` to `to` (reorder). Returns true if moved. */
export function moveFrame(doc, from, to) {
  const n = doc.frames.length;
  if (from < 0 || to < 0 || from >= n || to >= n || from === to) return false;
  const [frame] = doc.frames.splice(from, 1);
  doc.frames.splice(to, 0, frame);
  if (doc.currentFrame === from) doc.currentFrame = to;
  else if (from < doc.currentFrame && doc.currentFrame <= to) doc.currentFrame -= 1;
  else if (to <= doc.currentFrame && doc.currentFrame < from) doc.currentFrame += 1;
  return true;
}

export function clearFrame(doc, index = doc.currentFrame) {
  if (index < 0 || index >= doc.frames.length) return false;
  doc.frames[index].fill(0);
  return true;
}

/** Diff two same-size frames: list of {x,y,i(index),hex|null} for changed pixels. */
export function diffFrames(before, after, width, height) {
  const out = [];
  const count = width * height;
  for (let p = 0; p < count; p++) {
    const i = p * 4;
    if (before[i] !== after[i] || before[i + 1] !== after[i + 1] ||
        before[i + 2] !== after[i + 2] || before[i + 3] !== after[i + 3]) {
      const a = after[i + 3];
      const hex = a === 0 ? null : "#" +
        [after[i], after[i + 1], after[i + 2]].map((n) => n.toString(16).padStart(2, "0")).join("");
      out.push({ x: p % width, y: Math.floor(p / width), i: p, c: hex });
    }
  }
  return out;
}

export { normalizeHex };
