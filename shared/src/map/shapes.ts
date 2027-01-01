import type { MapBuilder, Material, Opening } from "./builder";

/* Building blocks for the landmarks: floors with stairwells, eight-sided walls and roofs, ladders and railings. */

export type Rect = readonly [x0: number, x1: number, z0: number, z1: number];
const TAN = Math.tan(Math.PI / 8), SLAB = 0.22;

/** A rectangle with another cut out of it. */
export function without([x0, x1, z0, z1]: Rect, hole: Rect | null): Rect[] {
  if (!hole) return [[x0, x1, z0, z1]];
  const a = Math.max(x0, hole[0]), c = Math.min(x1, hole[1]), e = Math.max(z0, hole[2]), f = Math.min(z1, hole[3]); if (a >= c || e >= f) return [[x0, x1, z0, z1]];
  return ([[x0, x1, z0, e], [x0, x1, f, z1], [x0, a, e, f], [c, x1, e, f]] as const).filter((q) => q[1] - q[0] > 0.02 && q[3] - q[2] > 0.02);
}
/** A floor whose top is at `y`, open where the stairs come up. */
export function floor(b: MapBuilder, r: Rect, y: number, hole: Rect | null, mat: Material, tint: number): void { for (const [x0, x1, z0, z1] of without(r, hole)) b.span(x0, x1, y - SLAB, y, z0, z1, mat, { tint }); }
/** Boards, tiles or carpet laid over a floor or the bare ground. */
export function cover(b: MapBuilder, r: Rect, y: number, hole: Rect | null, mat: Material, tint: number): void { for (const [x0, x1, z0, z1] of without(r, hole)) b.span(x0, x1, y, y + 0.014, z0, z1, mat, { tint, move: false, shot: false, fine: true }); }
/** Paint and plaster on the inside of four walls, with the same openings as the walls themselves. */
export function lining(b: MapBuilder, [x0, x1, z0, z1]: Rect, y: number, h: number, tint: number, ops: { n: Opening[]; s: Opening[]; w: Opening[]; e: Opening[] }): void {
  const o = { tint, move: false, shot: false, fine: true }, t = 0.03; b.wallX(x0, x1, z0 + t / 2, y, h, t, "plaster", ops.n, o); b.wallX(x0, x1, z1 - t / 2, y, h, t, "plaster", ops.s, o); b.wallZ(z0, z1, x0 + t / 2, y, h, t, "plaster", ops.w, o); b.wallZ(z0, z1, x1 - t / 2, y, h, t, "plaster", ops.e, o);
}
/** The rectangles that make up an eight-sided room; `R` is the distance from the middle to a flat side. */
function octRects(x: number, z: number, R: number): Rect[] {
  const k = R * TAN, n = Math.ceil((R - k) / 0.4), w = (R - k) / n, out: Rect[] = [[x - k, x + k, z - R, z + R]];
  for (const s of [-1, 1]) for (let i = 0; i < n; i++) { const a = k + i * w, d = R - (i + 0.5) * w; out.push([Math.min(x + s * a, x + s * (a + w)), Math.max(x + s * a, x + s * (a + w)), z - d, z + d]); }
  return out;
}
export function octFloor(b: MapBuilder, x: number, z: number, R: number, y: number, hole: Rect | null, mat: Material, tint: number): void { for (const r of octRects(x, z, R)) floor(b, r, y, hole, mat, tint); }
export function octCover(b: MapBuilder, x: number, z: number, R: number, y: number, mat: Material, tint: number, hole: Rect | null = null): void { for (const r of octRects(x, z, R)) cover(b, r, y, hole, mat, tint); }
/** Eight walls. Side 0 looks along +Z, 2 along +X, 4 along -Z and 6 along -X; `ops` holds the openings of each, measured from its middle. */
export function octWall(b: MapBuilder, x: number, z: number, R: number, y: number, h: number, t: number, mat: Material, tint: number, ops: Partial<Record<number, Opening>> = {}): void {
  const w = 2 * R * TAN, r = R - t / 2;
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4, s = Math.sin(a), c = Math.cos(a), o = ops[i], put = (l0: number, l1: number, y0: number, y1: number) => { if (l1 - l0 > 0.01 && y1 - y0 > 0.01) b.box(x + s * r + c * (l0 + l1) / 2, y0, z + c * r - s * (l0 + l1) / 2, l1 - l0, y1 - y0, t, mat, { yaw: a, tint }); };
    if (!o) { put(-w / 2, w / 2, y, y + h); continue; }
    const l = o.at - o.w / 2, e = o.at + o.w / 2, y0 = y + (o.y ?? 0); put(-w / 2, l, y, y + h); put(e, w / 2, y, y + h); put(l, e, y, y0); put(l, e, y0 + o.h, y + h);
  }
}
/** A ring of eight sloping panels from radius `r0` at `y0` up to `r1` at `y1`; `skip` leaves one side open. */
export function octRoof(b: MapBuilder, x: number, z: number, r0: number, y0: number, r1: number, y1: number, mat: Material, tint: number, skip = -1): void {
  const run = r0 - r1, rise = y1 - y0, r = (r0 + r1) / 2; for (let i = 0; i < 8; i++) { if (i === skip) continue; const a = (i * Math.PI) / 4; b.box(x + Math.sin(a) * r, (y0 + y1) / 2 - 0.07, z + Math.cos(a) * r, 2 * r0 * TAN, 0.14, Math.hypot(run, rise) + 0.06, mat, { yaw: a, pitch: Math.atan2(rise, run), tint }); }
}
/** Rungs and rails against something solid; the climber faces along (-nx, -nz). */
export function rungs(b: MapBuilder, x: number, z: number, y0: number, y1: number, nx: number, nz: number): void {
  const D = { move: false, shot: false, tint: 0x8c9296 }, px = Math.abs(nz), pz = Math.abs(nx);
  for (const s of [-0.28, 0.28]) b.box(x + px * s, y0, z + pz * s, 0.06, y1 - y0 + 0.8, 0.06, "metal", { move: false, tint: 0x8c9296 }); for (let y = y0 + 0.3; y < y1 + 0.6; y += 0.4) b.box(x, y, z, px ? 0.56 : 0.05, 0.04, pz ? 0.56 : 0.05, "metal", D);
  b.ladder(x + (nx ? Math.min(0, nx * 0.85) : -0.5), x + (nx ? Math.max(0, nx * 0.85) : 0.5), z + (nz ? Math.min(0, nz * 0.85) : -0.5), z + (nz ? Math.max(0, nz * 0.85) : 0.5), y0, y1 + 0.1, nx, nz);
}
/** Rungs up through a hole in a floor, with a board behind them: whoever climbs steps straight off onto the floor at `y1`. The hole is `hatch`. */
export function hatchway(b: MapBuilder, x: number, z: number, y0: number, y1: number, nx: number, nz: number): void {
  rungs(b, x, z, y0, y1, nx, nz); b.box(x - nx * 0.07, y0, z - nz * 0.07, nx ? 0.05 : 0.7, y1 - y0 - SLAB - 0.02, nz ? 0.05 : 0.7, "wood", { tint: 0x6d563a });
}
export const hatch = (x: number, z: number, nx: number, nz: number): Rect => [nx ? Math.min(x, x + nx) : x - 0.55, nx ? Math.max(x, x + nx) : x + 0.55, nz ? Math.min(z, z + nz) : z - 0.55, nz ? Math.max(z, z + nz) : z + 0.55];
/** The pointed end of a wall under a pitched roof, in courses; `gap` leaves the middle open that far to each side. */
export function gable(b: MapBuilder, x: number, z: number, half: number, y: number, rise: number, t: number, mat: Material, tint: number, gap = 0): void {
  const n = Math.ceil(rise / 0.4); for (let i = 0; i < n; i++) { const w = half * (1 - (i + 0.5) / n), y0 = y + (rise * i) / n, y1 = y + (rise * (i + 1)) / n; if (!gap) b.span(x - w, x + w, y0, y1, z - t / 2, z + t / 2, mat, { tint }); else if (w > gap) for (const s of [-1, 1]) b.span(Math.min(x + s * gap, x + s * w), Math.max(x + s * gap, x + s * w), y0, y1, z - t / 2, z + t / 2, mat, { tint }); }
}
/** A waist-high rail from one point to another along X or Z. Bullets pass. */
export function railing(b: MapBuilder, x0: number, z0: number, x1: number, z1: number, y: number, tint = 0x4a5052): void {
  const lx = Math.abs(x1 - x0), lz = Math.abs(z1 - z0), l = Math.max(lx, lz), n = Math.max(1, Math.round(l / 1.6)), D = { move: false, shot: false, tint }, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
  b.box(mx, y, mz, Math.max(lx, 0.06), 1, Math.max(lz, 0.06), "metal", { vis: false, shot: false }); for (const h of [0.5, 0.97]) b.box(mx, y + h, mz, Math.max(lx, 0.05), 0.05, Math.max(lz, 0.05), "metal", D);
  for (let i = 0; i <= n; i++) b.box(x0 + ((x1 - x0) * i) / n, y, z0 + ((z1 - z0) * i) / n, 0.05, 1, 0.05, "metal", D);
}
