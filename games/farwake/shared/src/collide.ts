import type { Ground } from "./terrain.ts";

export const MAT = { rock: 0, dirt: 1, gravel: 2, concrete: 3, steel: 4, wood: 5, glass: 6, water: 7, flesh: 8, cloth: 9, asphalt: 10, foliage: 11 } as const;
export type Mat = (typeof MAT)[keyof typeof MAT];
export const MAT_NAMES = Object.keys(MAT) as (keyof typeof MAT)[];

/** A box that is solid. `m` holds its three axes one after another; null means it stands square to the world. */
export interface Solid { id: number; x: number; y: number; z: number; hx: number; hy: number; hz: number; m: Float64Array | null; mat: Mat; /** Number of the built part it belongs to, or 0. */ part: number; stamp: number }
export interface Hit { t: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; mat: Mat; solid: Solid | null }

const CELL = 4, key = (i: number, j: number): number => (i + 4194304) * 8388608 + (j + 4194304);
let nextId = 1;

export function axes(yaw: number, pitch = 0, roll = 0): Float64Array | null {
  if (!yaw && !pitch && !roll) return null;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  // Same order as three.js "YXZ": turn, then tilt, then lean.
  return new Float64Array([cy * cr + sy * sp * sr, cp * sr, -sy * cr + cy * sp * sr, -cy * sr + sy * sp * cr, cp * cr, sy * sr + cy * sp * cr, sy * cp, -sp, cy * cp]);
}
export function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, mat: Mat, yaw = 0, pitch = 0, roll = 0, part = 0): Solid {
  return { id: nextId++, x, y, z, hx: sx / 2, hy: sy / 2, hz: sz / 2, m: axes(yaw, pitch, roll), mat, part, stamp: 0 };
}

export class Space {
  private cells = new Map<number, Solid[]>(); private stamp = 1; readonly solids = new Map<number, Solid>();
  constructor(readonly ground: Ground) {}

  private span(s: Solid): [number, number, number, number] {
    let ex = s.hx, ez = s.hz; const m = s.m;
    if (m) { ex = Math.abs(m[0]!) * s.hx + Math.abs(m[3]!) * s.hy + Math.abs(m[6]!) * s.hz; ez = Math.abs(m[2]!) * s.hx + Math.abs(m[5]!) * s.hy + Math.abs(m[8]!) * s.hz; }
    return [Math.floor((s.x - ex) / CELL), Math.floor((s.x + ex) / CELL), Math.floor((s.z - ez) / CELL), Math.floor((s.z + ez) / CELL)];
  }
  add(s: Solid): Solid {
    const [a, b, c, d] = this.span(s); this.solids.set(s.id, s);
    for (let i = a; i <= b; i++) for (let j = c; j <= d; j++) { const k = key(i, j), l = this.cells.get(k); if (l) l.push(s); else this.cells.set(k, [s]); }
    return s;
  }
  remove(s: Solid): void {
    const [a, b, c, d] = this.span(s); if (!this.solids.delete(s.id)) return;
    for (let i = a; i <= b; i++) for (let j = c; j <= d; j++) { const k = key(i, j), l = this.cells.get(k); if (!l) continue; const n = l.indexOf(s); if (n >= 0) l.splice(n, 1); if (!l.length) this.cells.delete(k); }
  }
  /** Every solid whose cells touch this square, each once. */
  near(x: number, z: number, r: number, out: Solid[]): Solid[] {
    out.length = 0; const st = ++this.stamp, a = Math.floor((x - r) / CELL), b = Math.floor((x + r) / CELL), c = Math.floor((z - r) / CELL), d = Math.floor((z + r) / CELL);
    for (let i = a; i <= b; i++) for (let j = c; j <= d; j++) { const l = this.cells.get(key(i, j)); if (l) for (const s of l) if (s.stamp !== st) { s.stamp = st; out.push(s); } }
    return out;
  }

  /** The highest thing to stand on under a point, looking down from yTop to yLow. */
  support(x: number, z: number, yTop: number, yLow: number, out: Hit): boolean {
    let best = -Infinity; const l = this.cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (l) for (const s of l) {
      const t = rayBox(s, x, yTop, z, 0, -1, 0, yTop - yLow); if (t < 0) continue; const y = yTop - t;
      if (y > best) { best = y; out.nx = N.x; out.ny = N.y; out.nz = N.z; out.mat = s.mat; out.solid = s; }
    }
    const g = this.ground.at(x, z);
    if (g > best && g <= yTop && g >= yLow && !this.ground.terrain.carved(x, g, z)) { best = g; this.ground.normal(x, z, G); out.nx = G.x; out.ny = G.y; out.nz = G.z; out.solid = null; out.mat = 1; }
    if (best === -Infinity) return false; out.t = yTop - best; out.x = x; out.y = best; out.z = z; return true;
  }

  ray(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, out: Hit, skip?: (s: Solid) => boolean): boolean {
    let best = max, hit = false; const st = ++this.stamp;
    let i = Math.floor(ox / CELL), j = Math.floor(oz / CELL); const si = dx > 0 ? 1 : -1, sj = dz > 0 ? 1 : -1, ax = Math.abs(dx), az = Math.abs(dz);
    let tx = ax > 1e-9 ? ((dx > 0 ? (i + 1) * CELL - ox : ox - i * CELL) / ax) : Infinity, tz = az > 1e-9 ? ((dz > 0 ? (j + 1) * CELL - oz : oz - j * CELL) / az) : Infinity; const ux = ax > 1e-9 ? CELL / ax : Infinity, uz = az > 1e-9 ? CELL / az : Infinity;
    for (let t = 0; t <= best;) {
      const l = this.cells.get(key(i, j));
      if (l) for (const s of l) {
        if (s.stamp === st) continue; s.stamp = st; if (skip?.(s)) continue;
        const u = rayBox(s, ox, oy, oz, dx, dy, dz, best); if (u >= 0 && u < best) { best = u; hit = true; out.nx = N.x; out.ny = N.y; out.nz = N.z; out.mat = s.mat; out.solid = s; }
      }
      if (tx < tz) { t = tx; tx += ux; i += si; } else { t = tz; tz += uz; j += sj; }
    }
    const g = this.groundRay(ox, oy, oz, dx, dy, dz, best);
    if (g >= 0 && g < best) { best = g; hit = true; const x = ox + dx * g, z = oz + dz * g; this.ground.normal(x, z, G); out.nx = G.x; out.ny = G.y; out.nz = G.z; out.solid = null; out.mat = G.y < 0.72 ? 0 : 1; }
    if (hit) { out.t = best; out.x = ox + dx * best; out.y = oy + dy * best; out.z = oz + dz * best; }
    return hit;
  }
  private groundRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): number {
    const { ground } = this, c = ground.terrain.carves.length > 0; let last = 0, t = 0;
    // The first look must be from outside the ground, or in a tunnel under it.
    for (let n = 0; n < 1200; n++) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t, gap = y - ground.at(x, z);
      if (gap < 0 && !(c && ground.terrain.carved(x, y, z))) {
        let a = last, b = t; if (t === 0) return 0;
        for (let k = 0; k < 14; k++) { const m = (a + b) / 2, mx = ox + dx * m, my = oy + dy * m, mz = oz + dz * m; if (my < ground.at(mx, mz) && !(c && ground.terrain.carved(mx, my, mz))) b = m; else a = m; }
        return b;
      }
      if (t >= max) return -1; last = t; t = Math.min(max, t + Math.max(0.4, Math.min(12, Math.abs(gap) * 0.45)));
      if (dy >= 0 && oy + dy * t > 900) return -1;
    }
    return -1;
  }
  /** Pushes a ball out of every solid it is in. True when something was touched; the last touch is left in `out`. */
  push(p: { x: number; y: number; z: number }, r: number, list: Solid[], out: { nx: number; ny: number; nz: number }): boolean {
    let any = false;
    for (let n = 0; n < 3; n++) {
      let moved = false;
      for (const s of list) {
        const dx = p.x - s.x, dy = p.y - s.y, dz = p.z - s.z, m = s.m; let lx = dx, ly = dy, lz = dz;
        if (m) { lx = dx * m[0]! + dy * m[1]! + dz * m[2]!; ly = dx * m[3]! + dy * m[4]! + dz * m[5]!; lz = dx * m[6]! + dy * m[7]! + dz * m[8]!; }
        const cx = lx < -s.hx ? -s.hx : lx > s.hx ? s.hx : lx, cy = ly < -s.hy ? -s.hy : ly > s.hy ? s.hy : ly, cz = lz < -s.hz ? -s.hz : lz > s.hz ? s.hz : lz;
        let ex = lx - cx, ey = ly - cy, ez = lz - cz; const d2 = ex * ex + ey * ey + ez * ez; if (d2 >= r * r) continue;
        let depth: number;
        if (d2 > 1e-12) { const d = Math.sqrt(d2); depth = r - d; ex /= d; ey /= d; ez /= d; }
        else { // The middle of the ball is inside: leave by the nearest face
          const fx = s.hx - Math.abs(lx), fy = s.hy - Math.abs(ly), fz = s.hz - Math.abs(lz); ex = ey = ez = 0;
          if (fx <= fy && fx <= fz) { ex = lx < 0 ? -1 : 1; depth = fx + r; } else if (fz <= fy) { ez = lz < 0 ? -1 : 1; depth = fz + r; } else { ey = ly < 0 ? -1 : 1; depth = fy + r; }
        }
        let nx = ex, ny = ey, nz = ez; if (m) { nx = ex * m[0]! + ey * m[3]! + ez * m[6]!; ny = ex * m[1]! + ey * m[4]! + ez * m[7]!; nz = ex * m[2]! + ey * m[5]! + ez * m[8]!; }
        p.x += nx * depth; p.y += ny * depth; p.z += nz * depth; out.nx = nx; out.ny = ny; out.nz = nz; moved = any = true;
      }
      if (!moved) break;
    }
    return any;
  }
  /** Whether a box, turned like `s`, would share space with any solid. */
  overlaps(s: Solid, shrink = 0.04, skip?: (o: Solid) => boolean): Solid | null {
    const r = Math.sqrt(s.hx * s.hx + s.hz * s.hz + s.hy * s.hy); for (const o of this.near(s.x, s.z, r, scratch)) if (!skip?.(o) && boxesTouch(s, o, shrink)) return o; return null;
  }
  clear(x: number, y: number, z: number, r: number, h: number): boolean {
    const l = this.near(x, z, r, scratch), t = { nx: 0, ny: 0, nz: 0 };
    for (let cy = y + r + 0.05; ; cy = Math.min(cy + r * 1.4, y + h - r)) { P.x = x; P.y = cy; P.z = z; if (this.push(P, r - 0.02, l, t)) return false; if (this.ground.at(x, z) > cy && !this.ground.terrain.carved(x, cy, z)) return false; if (cy >= y + h - r) return true; }
  }
}
const scratch: Solid[] = [], P = { x: 0, y: 0, z: 0 }, N = { x: 0, y: 0, z: 0 }, G = { x: 0, y: 1, z: 0 };

/** Distance to the box along the ray, or -1. Leaves the face it met in N. A ray that starts inside meets nothing. */
export function rayBox(s: Solid, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): number {
  let px = ox - s.x, py = oy - s.y, pz = oz - s.z, vx = dx, vy = dy, vz = dz; const m = s.m;
  if (m) {
    const ax = px, ay = py, az = pz; px = ax * m[0]! + ay * m[1]! + az * m[2]!; py = ax * m[3]! + ay * m[4]! + az * m[5]!; pz = ax * m[6]! + ay * m[7]! + az * m[8]!;
    vx = dx * m[0]! + dy * m[1]! + dz * m[2]!; vy = dx * m[3]! + dy * m[4]! + dz * m[5]!; vz = dx * m[6]! + dy * m[7]! + dz * m[8]!;
  }
  let lo = -Infinity, hi = max, axis = 0, sign = 0;
  for (let i = 0; i < 3; i++) {
    const p = i === 0 ? px : i === 1 ? py : pz, v = i === 0 ? vx : i === 1 ? vy : vz, h = i === 0 ? s.hx : i === 1 ? s.hy : s.hz;
    if (v > -1e-12 && v < 1e-12) { if (p < -h || p > h) return -1; continue; }
    let a = (-h - p) / v, b = (h - p) / v, g = -1; if (a > b) { const t = a; a = b; b = t; g = 1; }
    if (a > lo) { lo = a; axis = i; sign = g; } if (b < hi) hi = b; if (lo > hi) return -1;
  }
  if (lo < 0) return -1;
  if (m) { N.x = m[axis * 3]! * sign; N.y = m[axis * 3 + 1]! * sign; N.z = m[axis * 3 + 2]! * sign; } else { N.x = axis === 0 ? sign : 0; N.y = axis === 1 ? sign : 0; N.z = axis === 2 ? sign : 0; }
  return lo;
}
const ID = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
export function boxesTouch(a: Solid, b: Solid, shrink = 0): boolean {
  const A = a.m ?? ID, B = b.m ?? ID, ha = [Math.max(0.005, a.hx - shrink), Math.max(0.005, a.hy - shrink), Math.max(0.005, a.hz - shrink)], hb = [b.hx, b.hy, b.hz], d = [b.x - a.x, b.y - a.y, b.z - a.z];
  const apart = (x: number, y: number, z: number): boolean => {
    if (x * x + y * y + z * z < 1e-9) return false; let r = 0;
    for (let i = 0; i < 3; i++) r += ha[i]! * Math.abs(A[i * 3]! * x + A[i * 3 + 1]! * y + A[i * 3 + 2]! * z) + hb[i]! * Math.abs(B[i * 3]! * x + B[i * 3 + 1]! * y + B[i * 3 + 2]! * z);
    return Math.abs(d[0]! * x + d[1]! * y + d[2]! * z) > r;
  };
  for (let i = 0; i < 3; i++) { if (apart(A[i * 3]!, A[i * 3 + 1]!, A[i * 3 + 2]!) || apart(B[i * 3]!, B[i * 3 + 1]!, B[i * 3 + 2]!)) return false; }
  if (a.m || b.m) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const p = i * 3, q = j * 3; if (apart(A[p + 1]! * B[q + 2]! - A[p + 2]! * B[q + 1]!, A[p + 2]! * B[q]! - A[p]! * B[q + 2]!, A[p]! * B[q + 1]! - A[p + 1]! * B[q]!)) return false; }
  return true;
}
export const newHit = (): Hit => ({ t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, mat: 0, solid: null });
