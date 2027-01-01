import type { MapBox } from "./map/builder";

/** One box that stops people or bullets. */
export interface Solid {
  x: number; y: number; z: number; hx: number; hy: number; hz: number; m: Float64Array; upright: boolean; yMin: number; yMax: number; stamp: number;
  /** It stood in one match only and has been taken away. Whoever still remembers it must not believe in it. */
  gone: boolean;
  /** Only its top meets people. */
  top: boolean;
}
/** How far a solid reaches from its middle along X and Z. */
export interface Reach { ex: number; ez: number }

/** Turning about Y by `yaw`, then about the box's own X by `pitch`. Rows are its axes in the world. */
export function solidOf(b: MapBox): Solid & Reach {
  const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw), cp = Math.cos(b.pitch), sp = Math.sin(b.pitch);
  const m = b.turn ?? Float64Array.of(cy, 0, -sy, sy * sp, cp, cy * sp, sy * cp, -sp, cy * cp), hx = b.sx / 2, hy = b.sy / 2, hz = b.sz / 2;
  const reach = (i: number): number => Math.abs(m[i]!) * hx + Math.abs(m[3 + i]!) * hy + Math.abs(m[6 + i]!) * hz, ey = reach(1);
  return { x: b.x, y: b.y, z: b.z, hx, hy, hz, m, upright: b.turn ? b.top === true : b.pitch === 0, yMin: b.y - ey, yMax: b.y + ey, stamp: 0, gone: false, top: b.top === true, ex: reach(0), ez: reach(2) };
}

/** Where a line enters a solid. `axis` is the side it comes in by, or -1 when it starts inside. */
export interface Entry { t: number; axis: number; sign: number }
/** Below this a line runs along a side rather than towards it. */
const PARALLEL = 1e-9;

/** Whether the line from (x, y, z) along (dx, dy, dz) meets the solid within `max` lengths of it; `out` says where. `edge` is taken off every side. */
export function enters(s: Solid, x: number, y: number, z: number, dx: number, dy: number, dz: number, max: number, edge: number, out: Entry): boolean {
  const m = s.m, px = x - s.x, py = y - s.y, pz = z - s.z; let from = 0, to = max, axis = -1, sign = 0;
  for (let i = 0; i < 3; i++) {
    const r = i * 3, o = m[r]! * px + m[r + 1]! * py + m[r + 2]! * pz, v = m[r]! * dx + m[r + 1]! * dy + m[r + 2]! * dz, h = (i === 0 ? s.hx : i === 1 ? s.hy : s.hz) - edge;
    if (Math.abs(v) < PARALLEL) { if (Math.abs(o) > h) return false; continue; }
    const p = (-h - o) / v, q = (h - o) / v, near = Math.min(p, q); if (near > from) { from = near; axis = i; sign = v > 0 ? -1 : 1; }
    to = Math.min(to, Math.max(p, q)); if (from > to) return false;
  }
  out.t = from; out.axis = axis; out.sign = sign; return true;
}

/** The point of a solid nearest to a place. */
export function nearestOn(s: Solid, x: number, y: number, z: number): { x: number; y: number; z: number } {
  const m = s.m, px = x - s.x, py = y - s.y, pz = z - s.z, out = { x: s.x, y: s.y, z: s.z };
  for (let i = 0; i < 3; i++) {
    const r = i * 3, h = i === 0 ? s.hx : i === 1 ? s.hy : s.hz, d = Math.min(Math.max(m[r]! * px + m[r + 1]! * py + m[r + 2]! * pz, -h), h);
    out.x += m[r]! * d; out.y += m[r + 1]! * d; out.z += m[r + 2]! * d;
  }
  return out;
}
