import * as THREE from "three";
import type { V } from "./kit";

/* Smooth closed shapes for bodies: rings of points joined into a skin, so that nothing shows a seam and every normal is shared. */
type Ring = readonly (readonly [number, number, number])[];
/** Joins rings of equal length, the first to the last, and closes both ends. */
export function skin(rings: readonly Ring[]): THREE.BufferGeometry {
  const n = rings[0]!.length, at: number[] = [], index: number[] = [];
  for (const r of rings) for (const p of r) at.push(...p);
  for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j < n; j++) { const a = i * n + j, b = i * n + ((j + 1) % n); index.push(a, b, a + n, b, b + n, a + n); }
  for (const end of [0, rings.length - 1]) {
    const r = rings[end]!, c = at.length / 3; for (let k = 0; k < 3; k++) at.push(r.reduce((s, p) => s + p[k]!, 0) / n);
    for (let j = 0; j < n; j++) { const a = end * n + j, b = end * n + ((j + 1) % n); index.push(...(end ? [a, b, c] : [b, a, c])); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3)); g.setIndex(index); g.computeVertexNormals(); return g;
}

/** One level of a loft: height, half width, half depth, then the middle sideways and back, how square it is (2 is an ellipse), and how deep cloth folds there. */
export type Row = readonly [y: number, rx: number, rz: number, x?: number, z?: number, square?: number, fold?: number];
const full = (r: Row): number[] => [r[0], r[1], r[2], r[3] ?? 0, r[4] ?? 0, r[5] ?? 2, r[6] ?? 0];
/** More rows between those given, along a smooth curve through them. */
export function finer(rows: readonly Row[], n: number): Row[] {
  const all = rows.map(full), out: Row[] = [], at = (i: number): number[] => all[Math.max(0, Math.min(all.length - 1, i))]!;
  for (let i = 0; i + 1 < all.length; i++) for (let s = 0; s < n; s++) {
    const t = s / n, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
    out.push(b.map((q, k) => k === 0 ? q + (c[0]! - q) * t : q + 0.5 * t * (c[k]! - a[k]! + t * (2 * a[k]! - 5 * q + 4 * c[k]! - d[k]! + t * (3 * (q - c[k]!) + d[k]! - a[k]!)))) as unknown as Row);
  }
  out.push(all[all.length - 1]! as unknown as Row); return out;
}
/** Every other row, both ends kept: the same outline for fewer triangles. */
export const coarser = (rows: readonly Row[]): Row[] => rows.filter((_, i) => i % 2 === 0 || i === rows.length - 1);
/** Creases that wind round a sleeve, up to 1 either way. */
const crease = (a: number, y: number): number => Math.sin(a * 2 + y * 62) * 0.55 + Math.sin(a * 3 - y * 97 + 1.3) * 0.3 + Math.sin(a + y * 151) * 0.25;
export type Shape = (p: [number, number, number]) => [number, number, number];
/** A shape given by its outline at some heights. `mould` moves single points, for faces. */
export function loft(rows: readonly Row[], seg: number, mould: Shape = (p) => p): THREE.BufferGeometry {
  const up = [...rows].map(full).sort((a, b) => a[0]! - b[0]!), bend = (v: number, n: number): number => Math.sign(v) * Math.abs(v) ** (2 / n);
  return skin(up.map(([y, rx, rz, x, z, n, fold]) => Array.from({ length: seg }, (_, i) => {
    const a = (i / seg) * Math.PI * 2, f = fold ? fold * crease(a, y!) : 0; return mould([x! + bend(Math.sin(a), n!) * (rx! + f), y!, z! + bend(Math.cos(a), n!) * (rz! + f)]);
  })));
}
/** A bent rod, strap or finger through some points. `side` is the way its width lies and `flat` its thickness as a share of that. */
export function tube(points: readonly V[], radius: readonly number[], seg: number, side: V = [1, 0, 0], flat = 1): THREE.BufferGeometry {
  const at = points.map((p) => new THREE.Vector3(...p)), s = new THREE.Vector3(...side);
  return skin(at.map((p, i) => {
    const t = new THREE.Vector3().subVectors(at[Math.min(i + 1, at.length - 1)]!, at[Math.max(i - 1, 0)]!).normalize(), u = s.clone().addScaledVector(t, -s.dot(t)).normalize(), w = new THREE.Vector3().crossVectors(u, t), r = radius[Math.min(i, radius.length - 1)]!;
    return Array.from({ length: seg }, (_, j) => { const a = (j / seg) * Math.PI * 2; return p.clone().addScaledVector(u, Math.sin(a) * r).addScaledVector(w, Math.cos(a) * r * flat).toArray(); });
  }));
}
/** Part of a circle seen from above, in front of a face: `half` radians either way. */
export const arc = (y: number, rx: number, rz: number, half: number, n: number, z = 0, from = -half): V[] => Array.from({ length: n + 1 }, (_, i) => { const a = from + ((half - from) * i) / n; return [Math.sin(a) * rx, y, z - Math.cos(a) * rz] as const; });
/** A dome with a rim that may rise and fall: `rim` gives its height for an angle, 0 in front and pi behind. */
export function dome(rx: number, rz: number, top: number, z: number, rim: (a: number) => number, seg: number, rows: number, lip = 0.93): THREE.BufferGeometry {
  const rings = Array.from({ length: rows + 1 }, (_, i) => { const e = (Math.max(0, i - 1) / rows) * (Math.PI / 2), r = i === 0 ? lip : Math.max(0.04, Math.cos(e) ** 0.86); return Array.from({ length: seg }, (_, j) => { const a = (j / seg) * Math.PI * 2, y = rim(Math.abs(Math.PI - a)); return [Math.sin(a) * rx * r, y + (top - y) * Math.sin(e), z + Math.cos(a) * rz * r] as const; }); });
  return skin(rings);
}

const NEAR = 1e4;
/** Shares points that are alike in every way, which leaves a body about a third of them to move. */
export function weld(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.attributes.position!, names = Object.keys(g.attributes), seen = new Map<number, number[]>(), keep: number[] = [], index = new Uint32Array(pos.count);
  const q = (n: number): number => Math.round(n * NEAR) + 32768, alike = (a: number, b: number): boolean => names.every((k) => { const t = g.attributes[k]!; for (let c = 0; c < t.itemSize; c++) if (Math.abs(t.getComponent(a, c) - t.getComponent(b, c)) > 1e-3) return false; return true; });
  for (let i = 0; i < pos.count; i++) {
    const key = (q(pos.getX(i)) * 65536 + q(pos.getY(i))) * 65536 + q(pos.getZ(i)), near = seen.get(key); let j = near?.find((n) => alike(keep[n]!, i));
    if (j === undefined) { j = keep.length; keep.push(i); if (near) near.push(j); else seen.set(key, [j]); }
    index[i] = j;
  }
  const out = new THREE.BufferGeometry();
  for (const k of names) { const t = g.attributes[k]!, n = t.itemSize, from = t.array, to = new (from.constructor as Float32ArrayConstructor)(keep.length * n); keep.forEach((s, d) => { for (let c = 0; c < n; c++) to[d * n + c] = from[s * n + c]!; }); out.setAttribute(k, new THREE.BufferAttribute(to, n)); }
  return out.setIndex(new THREE.BufferAttribute(index, 1));
}
