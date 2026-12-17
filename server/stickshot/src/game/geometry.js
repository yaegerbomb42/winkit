// @ts-check
/**
 * StickShot geometry & collision primitives.
 *
 * Kept dependency-free (no DOM / canvas / engine state) so these exact
 * functions can be driven both by the engine's fixed-timestep sim and by
 * Node unit tests. The axis-separated sweeps are the single source of truth
 * for how moving bodies interact with level geometry — the engine delegates
 * to them, and the tests pin down their behavior.
 */

/**
 * @typedef {import('./types').Rect} Rect
 * @typedef {import('./types').Platform} Platform
 */

/**
 * Axis-aligned bounding-box overlap test (exclusive edges).
 * @param {Rect} a
 * @param {Rect} b
 * @returns {boolean}
 */
export function aabb(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Clamp a value into an inclusive range.
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * True when a point falls inside a SOLID (non-one-way) platform. One-way
 * slabs do not block probes, so they are skipped here.
 * @param {Platform[]} platforms
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
export function solidPointAt(platforms, x, y) {
  for (const p of platforms) {
    if (p.oneWay) continue;
    if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) return true;
  }
  return false;
}

/**
 * Push an AABB out of overlapping solid platforms along X and zero its
 * horizontal velocity. Floor-edge grazes (tiny vertical overlap) are ignored
 * so the body keeps stepping onto / off platform edges instead of snagging.
 * @param {Rect & { vx: number }} a
 * @param {Platform[]} platforms
 */
export function resolveX(a, platforms) {
  for (const p of platforms) {
    if (p.oneWay) continue;
    if (!aabb(a, p)) continue;
    // Barely overlapping vertically means we are standing on / stepping off a
    // platform, not hitting its side — skip so corner landings never snag.
    const vOverlap = Math.min(a.y + a.h, p.y + p.h) - Math.max(a.y, p.y);
    if (vOverlap < 3) continue;
    const overlapL = a.x + a.w - p.x;
    const overlapR = p.x + p.w - a.x;
    if (overlapL < overlapR) a.x = p.x - a.w;
    else a.x = p.x + p.w;
    a.vx = 0;
  }
}

/**
 * Push an AABB out of overlapping platforms along Y, distinguishing solid from
 * one-way floors and honoring drop-through and from-below rules.
 * @param {Rect & { vy: number; grounded: boolean }} a
 * @param {number} sy signed Y delta this step (negative = moving up)
 * @param {number} prevBottom bottom edge before this step's Y move
 * @param {boolean} drop drop-through requested (held down)
 * @param {Platform[]} platforms
 */
export function resolveY(a, sy, prevBottom, drop, platforms) {
  for (const p of platforms) {
    if (!aabb(a, p)) continue;
    if (p.oneWay) {
      if (drop || sy < 0 || prevBottom > p.y + 4) continue;
      a.y = p.y - a.h;
      a.vy = 0;
      a.grounded = true;
      continue;
    }
    const overlapT = a.y + a.h - p.y;
    const overlapB = p.y + p.h - a.y;
    if (overlapT < overlapB) {
      a.y = p.y - a.h;
      a.vy = 0;
      a.grounded = true;
    } else {
      a.y = p.y + p.h;
      a.vy = 0;
    }
  }
}
