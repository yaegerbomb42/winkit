import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/* Sheet metal: the curved shapes that bodies of vehicles are made of. Metres, -Z is forward, and the right half is given; the left is its mirror image. */
export type P2 = readonly [number, number];
/** A cut across the body at one place along it: from the sill, up the side and in to the middle of the top, as x and y. */
export interface Cut { z: number; ring: readonly P2[] }
/** A wheel in the body side: where its axle is and how large the opening is. */
export interface Arch { z: number; y: number; r: number }

const H = Math.PI / 2;
/** How sharp an edge has to be to look like one, in radians. */
const EDGE = 0.6;
const finish = (g: THREE.BufferGeometry, edge = EDGE): THREE.BufferGeometry => { g.deleteAttribute("uv"); g.deleteAttribute("normal"); return toCreasedNormals(g, edge); };

/** Skin drawn over cuts, front to back, closed at both ends. */
export function shell(cuts: readonly Cut[], edge?: number): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [], m = cuts[0]!.ring.length, n = m * 2 - 1;
  for (const { z, ring } of cuts) { for (let i = 0; i < m; i++) pos.push(ring[i]![0], ring[i]![1], z);
    for (let i = m - 2; i >= 0; i--) pos.push(-ring[i]![0], ring[i]![1], z); }
  for (let c = 0; c + 1 < cuts.length; c++) for (let i = 0; i + 1 < n; i++) { const a = c * n + i, b = a + n; idx.push(a, a + 1, b, a + 1, b + 1, b); }
  for (const c of [0, cuts.length - 1]) { // The ends, as strips from side to side
    for (let i = 0; i + 1 < m; i++) { const a = c * n + i, b = c * n + n - 1 - i; if (c) idx.push(a, a + 1, b, a + 1, b - 1, b); else idx.push(a, b, a + 1, a + 1, b, b - 1); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); return finish(g, edge);
}
/** The places along a body where it has to be cut so that the wheel openings come out round, and how low the side reaches at each. */
export function sill(from: number, to: number, low: (z: number) => number, arches: readonly Arch[], more: readonly number[] = [], step = 0.25): { z: number; y: number }[] {
  const zs = new Set<number>(more); for (let z = from; z < to; z += step) zs.add(z);
  zs.add(to);
  for (const a of arches) for (let i = 0; i <= 12; i++) zs.add(a.z - Math.cos((i / 12) * Math.PI) * a.r);
  for (const a of arches) { zs.add(a.z - a.r - 0.002); zs.add(a.z + a.r + 0.002); }
  return [...zs].filter((z) => z >= from - 1e-6 && z <= to + 1e-6).sort((a, b) => a - b).map((z) => { const a = arches.find((q) => Math.abs(q.z - z) <= q.r + 1e-6); return { z, y: a ? Math.max(low(z), a.y + Math.sqrt(Math.max(0, a.r ** 2 - (z - a.z) ** 2))) : low(z) }; });
}
/** How far out a side is at a height. */
export function outAt(ring: readonly P2[], y: number): number { for (let i = 0; i + 1 < ring.length; i++) { const [x0, y0] = ring[i]!, [x1, y1] = ring[i + 1]!; if (y >= y0 && y <= y1) return y1 - y0 < 1e-6 ? x0 : x0 + ((x1 - x0) * (y - y0)) / (y1 - y0); } return ring[0]![0]; }

/** A flat piece with openings, seen from the side as (z, y), and bent outwards: `out` says how far from the middle it is at a height. One for each side. */
export function flank(outline: readonly P2[], holes: readonly (readonly P2[])[], thick: number, out: (y: number, z: number) => number, edge?: number): THREE.BufferGeometry[] {
  const at = (l: readonly P2[]): THREE.Vector2[] => l.map(([z, y]) => new THREE.Vector2(z, y)), s = new THREE.Shape(at(outline)); for (const h of holes) s.holes.push(new THREE.Path(at(h)));
  return [1, -1].map((side) => {
    const g = thick ? new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false }) : new THREE.ShapeGeometry(s), p = g.attributes.position!;
    for (let i = 0; i < p.count; i++) { const z = p.getX(i), y = p.getY(i), d = p.getZ(i); p.setXYZ(i, side * (out(y, z) - d), y, z); }
    const flat = g.index ? g.toNonIndexed() : g; if (side > 0) turn(flat);
    return finish(flat, edge);
  });
}
/** Swaps two corners of every triangle, so that it faces the other way. */
function turn(g: THREE.BufferGeometry): void { const p = g.attributes.position!; for (let i = 0; i < p.count; i += 3) { const x = p.getX(i + 1), y = p.getY(i + 1), z = p.getZ(i + 1); p.setXYZ(i + 1, p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)); p.setXYZ(i + 2, x, y, z); } }
/** A bent sheet: along a line seen from the side as (z, y), from one side to the other, higher in the middle by `bow`. Mudguards, seats, fairings. */
export function sheet(line: readonly P2[], x0: number, x1: number, thick: number, bow = 0, edge?: number): THREE.BufferGeometry {
  const across = bow ? 6 : 1, pos: number[] = [], idx: number[] = [], n = line.length, row = across + 1;
  const normal = (i: number): P2 => { const [az, ay] = line[Math.max(0, i - 1)]!, [bz, by] = line[Math.min(n - 1, i + 1)]!, l = Math.hypot(bz - az, by - ay) || 1; return [-(by - ay) / l, (bz - az) / l]; };
  for (const down of [0, 1]) for (let i = 0; i < n; i++) { const [nz, ny] = normal(i); for (let k = 0; k <= across; k++) { const u = k / across, lift = bow * (1 - (2 * u - 1) ** 2) - down * thick; pos.push(x0 + (x1 - x0) * u, line[i]![1] + ny * lift, line[i]![0] + nz * lift); } }
  const under = n * row, quad = (a: number, b: number, c: number, d: number): void => { idx.push(a, b, c, b, d, c); };
  for (let i = 0; i + 1 < n; i++) for (let k = 0; k < across; k++) { const a = i * row + k; quad(a, a + row, a + 1, a + row + 1); quad(under + a, under + a + 1, under + a + row, under + a + row + 1); }
  for (let i = 0; i + 1 < n; i++) { const l = i * row, r = l + across; quad(l, under + l, l + row, under + l + row); quad(r, r + row, under + r, under + r + row); }
  for (let k = 0; k < across; k++) { const e = (n - 1) * row + k; quad(k, k + 1, under + k, under + k + 1); quad(e, under + e, e + 1, under + e + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); return finish(g, edge);
}
/** The lip around a wheel opening, for the right side; `turn` it for the left with a negative x. */
export const lip = (r: number, thick: number): THREE.BufferGeometry => new THREE.TorusGeometry(r, thick, 6, 20, Math.PI).rotateY(H);
/** A flat bar between two places, `wide` along z at the first and last, standing on its edge. */
export function slab(a: readonly [number, number, number], b: readonly [number, number, number], wide: number, thick: number): { g: THREE.BufferGeometry; p: [number, number, number]; r: [number, number, number] } {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), l = d.length(), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.divideScalar(l)), e = new THREE.Euler().setFromQuaternion(q);
  return { g: new THREE.BoxGeometry(thick, l, wide), p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], r: [e.x, e.y, e.z] };
}
