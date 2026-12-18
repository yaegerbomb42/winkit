// Drawing tools: Bresenham lines, mirrored stamps, flood fill, eyedropper.
// Pure logic, no DOM.

import { getPixel, pixelsEqual, setPixel } from "./doc.js";
import { hexToRgba } from "./palettes.js";

export const SYMMETRIES = ["none", "h", "v", "both"];

/** All integer points on the line (x0,y0)->(x1,y1), inclusive, Bresenham. */
export function bresenham(x0, y0, x1, y1) {
  const pts = [];
  let x = Math.round(x0), y = Math.round(y0);
  const x1i = Math.round(x1), y1i = Math.round(y1);
  const dx = Math.abs(x1i - x), sx = x < x1i ? 1 : -1;
  const dy = -Math.abs(y1i - y), sy = y < y1i ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x, y]);
    if (x === x1i && y === y1i) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
    // safety: never loop past bounding box diagonal
    if (pts.length > Math.abs(x1i - x0) + Math.abs(y1i - y0) + 2) break;
  }
  return pts;
}

/** Mirror images of (x,y) under a symmetry mode. Deduplicated. */
export function mirrorPoints(x, y, width, height, symmetry = "none") {
  const pts = [[x, y]];
  const mx = width - 1 - x;
  const my = height - 1 - y;
  if (symmetry === "h" || symmetry === "both") pts.push([mx, y]);
  if (symmetry === "v" || symmetry === "both") pts.push([x, my]);
  if (symmetry === "both") pts.push([mx, my]);
  return pts.filter(([px, py], idx, arr) =>
    px >= 0 && py >= 0 && px < width && py < height &&
    arr.findIndex(([qx, qy]) => qx === px && qy === py) === idx);
}

/**
 * Stamp one pixel (plus mirror copies) onto a frame.
 * color: [r,g,b,a] | hex string | null (transparent/erase).
 * Returns the list of [x,y] positions actually written.
 */
export function stampPixel(frame, width, height, x, y, color, symmetry = "none") {
  const c = Array.isArray(color) ? color : hexToRgba(color);
  const written = [];
  for (const [px, py] of mirrorPoints(x, y, width, height, symmetry)) {
    if (setPixel(frame, width, height, px, py, c)) written.push([px, py]);
  }
  return written;
}

/** Draw a Bresenham line with mirror stamps. Returns written positions. */
export function drawLine(frame, width, height, x0, y0, x1, y1, color, symmetry = "none") {
  const written = [];
  for (const [x, y] of bresenham(x0, y0, x1, y1)) {
    for (const p of stampPixel(frame, width, height, x, y, color, symmetry)) written.push(p);
  }
  return written;
}

/**
 * 4-way flood fill at (startX,startY) with color. Iterative stack (no recursion).
 * No-op (returns 0) when the new color equals the target color or start is OOB.
 * Returns the number of pixels changed.
 */
export function floodFill(frame, width, height, startX, startY, color) {
  if (!Number.isInteger(startX) || !Number.isInteger(startY)) return 0;
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) return 0;
  const target = getPixel(frame, width, height, startX, startY);
  const replacement = Array.isArray(color) ? color : hexToRgba(color);
  if (pixelsEqual(target, replacement)) return 0;
  const seen = new Uint8Array(width * height);
  const stack = [[startX, startY]];
  seen[startY * width + startX] = 1;
  let changed = 0;
  while (stack.length) {
    const [x, y] = stack.pop();
    setPixel(frame, width, height, x, y, replacement);
    changed++;
    const neighbors = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const idx = ny * width + nx;
      if (seen[idx]) continue;
      const px = getPixel(frame, width, height, nx, ny);
      if (!pixelsEqual(px, target)) continue;
      seen[idx] = 1;
      stack.push([nx, ny]);
    }
  }
  return changed;
}

/** Pick the color at (x,y); returns [r,g,b,a] or null out of bounds. */
export function eyedropper(frame, width, height, x, y) {
  return getPixel(frame, width, height, x, y);
}
