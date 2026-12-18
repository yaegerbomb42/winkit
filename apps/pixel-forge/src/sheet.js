// Spritesheet layout + pixel compositing to RGBA buffers. Pure (no DOM/canvas).

import { createFrame } from "./doc.js";

/** Layout for a horizontal sheet of `frameCount` frames at integer `scale`. */
export function sheetLayout(width, height, frameCount, scale = 1) {
  if (!Number.isInteger(width) || width <= 0) throw new RangeError("width must be a positive integer");
  if (!Number.isInteger(height) || height <= 0) throw new RangeError("height must be a positive integer");
  if (!Number.isInteger(frameCount) || frameCount <= 0) throw new RangeError("frameCount must be a positive integer");
  if (!Number.isInteger(scale) || scale <= 0) throw new RangeError("scale must be a positive integer");
  return {
    width: width * frameCount * scale,
    height: height * scale,
    frameWidth: width * scale,
    frameHeight: height * scale,
    frameCount,
    scale,
  };
}

function checkScale(scale) {
  if (!Number.isInteger(scale) || scale <= 0) throw new RangeError("scale must be a positive integer");
}

/** Composite one frame scaled by nearest-neighbour into a fresh RGBA buffer. */
export function compositeFrame(frame, width, height, scale = 1) {
  checkScale(scale);
  const out = createFrame(width * scale, height * scale);
  for (let y = 0; y < height * scale; y++) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < width * scale; x++) {
      const sx = Math.floor(x / scale);
      const si = (sy * width + sx) * 4;
      const di = (y * width * scale + x) * 4;
      out[di] = frame[si]; out[di + 1] = frame[si + 1];
      out[di + 2] = frame[si + 2]; out[di + 3] = frame[si + 3];
    }
  }
  return { width: width * scale, height: height * scale, data: out };
}

/** Composite all frames side-by-side (horizontal sheet) at `scale`. */
export function compositeSheet(frames, width, height, scale = 1) {
  if (!Array.isArray(frames) || !frames.length) throw new RangeError("frames must be a non-empty array");
  const layout = sheetLayout(width, height, frames.length, scale);
  const out = createFrame(layout.width, layout.height);
  frames.forEach((frame, f) => {
    const single = compositeFrame(frame, width, height, scale);
    const ox = f * layout.frameWidth;
    for (let y = 0; y < layout.height; y++) {
      for (let x = 0; x < layout.frameWidth; x++) {
        const si = (y * layout.frameWidth + x) * 4;
        const di = (y * layout.width + ox + x) * 4;
        out[di] = single.data[si]; out[di + 1] = single.data[si + 1];
        out[di + 2] = single.data[si + 2]; out[di + 3] = single.data[si + 3];
      }
    }
  });
  return { ...layout, data: out };
}
