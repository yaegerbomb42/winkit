import * as THREE from "three";
import type { Item, Look } from "../../../shared/src/alder.ts";
import type { Solid } from "../../../shared/src/collide.ts";
import { hash2 } from "../../../shared/src/rng.ts";
import { builtMaterial, glassMaterial, LOOKS, type Surfaces } from "./surface.ts";

/** Collects boxes with worn, slightly rounded edges into one shape. */
export class Boxes {
  pos: number[] = []; nor: number[] = []; look: number[] = []; along: number[] = []; idx: number[] = [];
  constructor(private ox = 0, private oy = 0, private oz = 0) {}
  get count(): number { return this.pos.length / 3; }
  add(s: Solid, look: Look, seed = 0, bevel = 0.018): void {
    const l = LOOKS.indexOf(look), b = Math.min(bevel, s.hx * 0.45, s.hy * 0.45, s.hz * 0.45), m = s.m, h = [s.hx, s.hy, s.hz], n0 = this.count, long = s.hx >= s.hy && s.hx >= s.hz ? 0 : s.hy >= s.hz ? 1 : 2;
    const ax = (i: number): [number, number, number] => (m ? [m[i * 3]!, m[i * 3 + 1]!, m[i * 3 + 2]!] : [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]), X = ax(0), Y = ax(1), Z = ax(2), A = ax(long);
    const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, e: number): number => {
      const k = this.count, q = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= q; ny *= q; nz *= q;
      this.pos.push(s.x + X[0] * x + Y[0] * y + Z[0] * z - this.ox, s.y + X[1] * x + Y[1] * y + Z[1] * z - this.oy, s.z + X[2] * x + Y[2] * y + Z[2] * z - this.oz); this.nor.push(X[0] * nx + Y[0] * ny + Z[0] * nz, X[1] * nx + Y[1] * ny + Z[1] * nz, X[2] * nx + Y[2] * ny + Z[2] * nz); this.look.push(l, e, seed, 0); this.along.push(...A); return k;
    };
    // Six faces drawn in by the bevel, and the bevels as strips between them. Corners share their points
    const face: number[][][] = []; void n0;
    for (let a = 0; a < 3; a++) for (const d of [-1, 1]) { const u = (a + 1) % 3, v = (a + 2) % 3, q: number[][] = []; for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { const p = [0, 0, 0], n = [0, 0, 0]; p[a] = d * h[a]!; p[u] = i * (h[u]! - b); p[v] = j * (h[v]! - b); n[a] = d; q.push([put(p[0]!, p[1]!, p[2]!, n[0]!, n[1]!, n[2]!, 0), i, j]); } face.push(q); const [p0, p1, p2, p3] = q.map((r) => r[0]!) as [number, number, number, number]; if (d > 0) this.idx.push(p0, p1, p2, p0, p2, p3); else this.idx.push(p0, p2, p1, p0, p3, p2); }
    if (b < 0.004) return;
    for (let a = 0; a < 3; a++) { const u = (a + 1) % 3, v = (a + 2) % 3; for (const du of [-1, 1]) for (const dv of [-1, 1]) { const at = (t: number, onU: boolean): number => { const p = [0, 0, 0], n = [0, 0, 0]; p[a] = t * (h[a]! - b); p[u] = du * (h[u]! - (onU ? 0 : b)); p[v] = dv * (h[v]! - (onU ? b : 0)); n[u] = du * (onU ? 1 : 0.55); n[v] = dv * (onU ? 0.55 : 1); return put(p[0]!, p[1]!, p[2]!, n[0]!, n[1]!, n[2]!, 1); }, i0 = at(-1, true), i1 = at(1, true), j0 = at(-1, false), j1 = at(1, false); if (du * dv > 0) this.idx.push(i0, j1, i1, i0, j0, j1); else this.idx.push(i0, i1, j1, i0, j1, j0); } }
  }
  geometry(): THREE.BufferGeometry { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3)); g.setAttribute("look", new THREE.Float32BufferAttribute(this.look, 4)); g.setAttribute("along", new THREE.Float32BufferAttribute(this.along, 3)); g.setIndex(this.idx); g.computeBoundingSphere(); g.computeBoundingBox(); return g; }
}
const axesOf = (s: Solid): [number[], number[], number[]] => (s.m ? [[...s.m.slice(0, 3)], [...s.m.slice(3, 6)], [...s.m.slice(6, 9)]] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
/** Everything solid at a place, drawn. In squares of 24 m, so what is behind you costs nothing. */
export function drawItems(items: readonly Item[], surfaces: Surfaces): THREE.Group {
  const g = new THREE.Group(); g.name = "built"; const built = builtMaterial(surfaces), glass = glassMaterial(), cells = new Map<string, Boxes>(), panes = new Boxes();
  items.forEach((it, n) => {
    if (it.look === "none") return; const s = it.s, seed = (hash2(n, 3, 9) % 1000) / 1000; if (it.look === "glass") { panes.add(s, "glass", seed, 0); return; }
    const k = `${Math.floor(s.x / 24)},${Math.floor(s.z / 24)}`; let b = cells.get(k); if (!b) cells.set(k, (b = new Boxes()));
    if (it.steps) { const [X, Y, Z] = axesOf(s), run = s.hz * 2, tread = run / it.steps; for (let i = 0; i < it.steps; i++) { const t = -s.hz + (i + 0.5) * tread; b.add({ ...s, m: null, x: s.x + Z[0]! * t + Y[0]! * s.hy, y: s.y + Z[1]! * t + Y[1]! * s.hy - 0.02, z: s.z + Z[2]! * t + Y[2]! * s.hy, hx: s.hx, hy: 0.02, hz: tread * Math.hypot(Z[0]!, Z[2]!) * 0.56 }, "grating", seed, 0.004); } for (const e of [-1, 1]) b.add({ ...s, x: s.x + X[0]! * e * s.hx, y: s.y + X[1]! * e * s.hx - 0.05, z: s.z + X[2]! * e * s.hx, hx: 0.03, hy: 0.13 }, "steelGreen", seed, 0.006); return; }
    b.add(s, it.look, seed, it.look === "corrugated" || it.look === "grating" ? 0 : it.look === "wood" ? 0.006 : it.look === "concrete" || it.look === "concreteWet" ? 0.028 : 0.012);
  });
  for (const b of cells.values()) { const m = new THREE.Mesh(b.geometry(), built); m.castShadow = m.receiveShadow = true; g.add(m); }
  if (panes.count) { const m = new THREE.Mesh(panes.geometry(), glass); m.renderOrder = 5; g.add(m); } return g;
}
