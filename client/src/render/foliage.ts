import * as THREE from "three";
import { mulberry, type GameMap, type Prop, type WorldPhysics } from "@winkit/shared";
import { loadTexture } from "./textures";

/* Trees, boulders and bushes of the big map, each kind drawn a chunk at a time, and grass that grows around wherever you are. */
type P = [number, number, number];
class Mesh {
  pos: number[] = []; col: number[] = []; nor: number[] = []; twig: number[] = [];
  tri(a: P, b: P, c: P, ca: P, cb: P, cc: P, up = 0, t: number[] = NONE) {
    const u = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = u.cross(new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])).normalize(); if (up) { if (n.y < 0) n.negate(); n.y += up; n.normalize(); }
    this.pos.push(...a, ...b, ...c); this.twig.push(...t); this.col.push(...ca, ...cb, ...cc); for (let i = 0; i < 3; i++) this.nor.push(n.x, n.y, n.z);
  }
  build() { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3)); g.setAttribute("twig", new THREE.Float32BufferAttribute(this.twig, 2)); return g; }
}
const NONE = [0, 0, 0, 0, 0, 0];
/** A spruce one metre tall: whorls of drooping boughs, dark inside and lighter at the tips. */
function spruce(seed: number) {
  const R = mulberry(seed), m = new Mesh(), bark: P = [0.075, 0.05, 0.034], N = 7;
  for (let i = 0; i < N; i++) { const a = (i / N) * 6.283, b = ((i + 1) / N) * 6.283, r = 0.021; const p = (q: number, y: number, k: number): P => [Math.cos(q) * r * k, y, Math.sin(q) * r * k]; m.tri(p(a, 0, 1), p(a, 0.9, 0.15), p(b, 0, 1), bark, bark, bark); m.tri(p(b, 0, 1), p(a, 0.9, 0.15), p(b, 0.9, 0.15), bark, bark, bark); }
  for (let w = 0; w < 15; w++) {
    const t = w / 14, y = 0.25 + t * 0.71, len = (0.2 * (1 - t) ** 0.8 + 0.018) * (0.85 + R() * 0.25), n = Math.round(9 - t * 4), off = R() * 6;
    for (let i = 0; i < n; i++) {
      const a = off + (i / n) * 6.283 + (R() - 0.5) * 0.4, l = len * (0.75 + R() * 0.45), drop = l * (0.32 + R() * 0.25), wd = l * 0.5, dx = Math.cos(a), dz = Math.sin(a), k = 0.7 + R() * 0.55;
      const dark: P = [0.012 * k, 0.026 * k, 0.012 * k], mid: P = [0.036 * k, 0.075 * k, 0.027 * k], tip: P = [0.085 * k, 0.135 * k, 0.045 * k];
      const root: P = [0, y + 0.012, 0], end: P = [dx * l, y - drop, dz * l], L: P = [dx * l * 0.55 - dz * wd, y - drop * 0.62, dz * l * 0.55 + dx * wd], Q: P = [dx * l * 0.55 + dz * wd, y - drop * 0.62, dz * l * 0.55 - dx * wd], C: P = [dx * l * 0.6, y - drop * 0.3, dz * l * 0.6];
      m.tri(root, C, L, dark, mid, mid, 0.5, [0, 0, 0, 0.6, -1, 0.55]); m.tri(root, Q, C, dark, mid, mid, 0.5, [0, 0, 1, 0.55, 0, 0.6]); m.tri(L, C, end, mid, mid, tip, 0.5, [-1, 0.55, 0, 0.6, 0, 1]); m.tri(C, Q, end, mid, mid, tip, 0.5, [0, 0.6, 1, 0.55, 0, 1]);
    }
  }
  return m.build();
}
/** Dense knee-to-chest scrub, one metre across. */
function scrub(seed: number) {
  const R = mulberry(seed), m = new Mesh();
  for (let i = 0; i < 90; i++) { const a = R() * 6.283, e = R() * 1.45, r = 0.32 + R() * 0.2, x = Math.cos(a) * Math.cos(e) * r, z = Math.sin(a) * Math.cos(e) * r, y = Math.sin(e) * r * 1.25 + 0.06, s = 0.08 + R() * 0.07, t = R() * 6.283, dx = Math.cos(t) * s, dz = Math.sin(t) * s, up = (R() - 0.3) * s, k = (0.55 + R() * 0.7) * (0.45 + y), c: P = [0.075 * k, 0.12 * k, 0.035 * k], d: P = [0.2 * k, 0.24 * k, 0.07 * k]; m.tri([x - dx, y - up, z - dz], [x + dx, y - up * 0.4, z + dz], [x + dz * 0.8, y + s * 1.2, z - dx * 0.8], c, c, d, 0.8); }
  return m.build();
}
function boulder(seed: number) {
  const R = mulberry(seed), g = new THREE.IcosahedronGeometry(0.5, 3), p = g.attributes.position!, cuts = Array.from({ length: 9 }, () => { const v = new THREE.Vector3(R() - 0.5, R() * 0.8 - 0.25, R() - 0.5).normalize(); return { v, d: 0.33 + R() * 0.13 }; }), v = new THREE.Vector3(), uv: number[] = [];
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); for (const c of cuts) { const o = v.dot(c.v) - c.d; if (o > 0) v.addScaledVector(c.v, -o * 0.92); } p.setXYZ(i, v.x, v.y, v.z); }
  g.computeVertexNormals(); const n = g.attributes.normal!; for (let i = 0; i < p.count; i++) { const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i)); uv.push(ay > ax && ay > az ? p.getX(i) : ax > az ? p.getZ(i) : p.getX(i), ay > ax && ay > az ? p.getZ(i) : p.getY(i)); }
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); return g;
}
export async function addFoliage(group: THREE.Group, map: GameMap, pbr: boolean, aniso: number): Promise<void> {
  if (!map.props.length) return;
  const rockMap = await loadTexture("rock_512", true, aniso), leaf = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), stone = pbr ? new THREE.MeshStandardMaterial({ map: rockMap, roughness: 0.95, envMapIntensity: 0.4 }) : new THREE.MeshLambertMaterial({ map: rockMap });
  const shapes: Record<Prop["kind"], [THREE.BufferGeometry[], THREE.Material]> = { tree: [[spruce(3), spruce(8), spruce(21)], leaf], bush: [[scrub(4), scrub(9)], leaf], rock: [[boulder(2), boulder(7), boulder(12)], stone] };
  // Boughs are cut into slanting twigs in the shader, which costs far less than modelling them
  leaf.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace("void main() {", "attribute vec2 twig; varying vec2 vTwig;\nvoid main() { vTwig = twig;"); s.fragmentShader = s.fragmentShader.replace("void main() {", "varying vec2 vTwig;\nvoid main() { float e = abs(vTwig.x), k = fract(vTwig.y * 17. - e * 5.), n = fract(vTwig.y * 47. + e * 31.); if (e > .05 && k > .74 - e * .3 + n * .16) discard;"); };
  leaf.customProgramCacheKey = () => "leaf";
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color(), R = mulberry(5), lots = new Map<string, Prop[]>();
  for (const [i, o] of map.props.entries()) { const key = `${o.kind}|${i % shapes[o.kind][0].length}|${Math.floor(o.x / 60)}|${Math.floor(o.z / 60)}`; let l = lots.get(key); if (!l) lots.set(key, (l = [])); l.push(o); }
  for (const [key, l] of [...lots, ...crags(map, shapes.rock[0].length)]) {
    const [kind, k] = key.split("|") as [Prop["kind"], string], [geo, mat] = shapes[kind], i = new THREE.InstancedMesh(geo[Number(k)]!, mat, l.length); i.castShadow = i.receiveShadow = true;
    l.forEach((o, n) => { q.setFromAxisAngle(up, o.yaw); let w = o.size; p.set(o.x, o.y, o.z); if (kind === "rock") { s.set(w * 2.1, w * (key.includes("|c") ? 2.4 : 1.7), w * 1.9); p.y += w * 0.42; } else if (kind === "tree") { w *= 9.6; s.set(w * 1.25, w, w * 1.25); } else s.setScalar(w * 1.5); i.setMatrixAt(n, m.compose(p, q, s)); const crag = key.includes("|c"), t = (0.8 + R() * 0.4) * (kind !== "rock" ? 1 : crag ? 0.42 : 0.7), warm = kind === "rock" ? 0.82 : 0.95; i.setColorAt(n, c.setRGB(t * (0.95 + R() * 0.15), t * (warm + 1) / 2, t * warm)); });
    i.computeBoundingSphere(); i.matrixAutoUpdate = false; group.add(i);
  }
}

/** Boulders sunk into the cliffs, so they read as rock faces and not as walls. They stick out only above head height. */
function crags(map: GameMap, kinds: number) {
  const R = mulberry(77), lots = new Map<string, Prop[]>();
  for (const b of map.boxes) { if (b.mat !== "rock" || b.sy < 7) continue; const wide = b.sx > b.sz, side = wide ? Math.sign(b.z) : Math.sign(b.x), top = b.y + b.sy / 2;
    for (let i = 0; i < 7; i++) { const y = i < 3 ? top - R() * 1.4 : 2.9 + R() * (top - 4), size = i < 3 ? 1.6 + R() * 1.7 : 1.3 + R() * 1.4, along = (R() - 0.5) * 9, inward = (i < 3 ? R() * 1.4 - 0.4 : 2.2 - 0.45 * size + R() * 0.3) * -side, x = b.x + (wide ? along : inward), z = b.z + (wide ? inward : along); const k = `rock|${Math.floor(R() * kinds)}|c${Math.floor(x / 80)}|${Math.floor(z / 80)}`; let l = lots.get(k); if (!l) lots.set(k, (l = [])); l.push({ kind: "rock", x, y: y - size * 0.42, z, size, yaw: R() * 6 }); } }
  return lots;
}

/** Grass within a stone's throw. Cells are planted as you come near and forgotten when you leave. */
const CELL = 4, REACH = 8;
export class Turf {
  private mesh: THREE.InstancedMesh; private cells = new Map<number, Float32Array>(); private cx = NaN; private cz = NaN; private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private p = new THREE.Vector3(); private s = new THREE.Vector3(); private per: number;
  constructor(group: THREE.Group, private map: GameMap, private phys: WorldPhysics, density: number, geo: THREE.BufferGeometry) {
    this.per = Math.round(26 * density); this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), Math.ceil(this.per * 3.3 * REACH * REACH)); this.mesh.frustumCulled = false; this.mesh.count = 0; this.mesh.receiveShadow = true; group.add(this.mesh);
  }
  private plant(i: number, j: number) {
    const R = mulberry((i * 73856093) ^ (j * 19349663)), out: number[] = [], lush = 0.35 + 0.65 * Math.abs(Math.sin(i * 0.41) * Math.cos(j * 0.37));
    for (let k = 0; k < this.per * lush; k++) { const x = (i + R()) * CELL, z = (j + R()) * CELL, y = 1.2; if (Math.abs(x) > this.map.bounds.x || Math.abs(z) > this.map.bounds.z || this.phys.rayDistance(x, y, z, 0, 1, 0, 9) >= 0) continue; const h = this.phys.castShot(x, y, z, 0, -1, 0, 1.4); if (!h || (h.material !== GRASS && (h.material !== DIRT || R() > 0.25))) continue; out.push(x, y - h.distance, z, (1.1 + R() * 1.3) * (0.6 + lush * 0.6), R() * 6.283); }
    return new Float32Array(out);
  }
  update(c: THREE.Vector3) {
    const i = Math.floor(c.x / CELL), j = Math.floor(c.z / CELL); if (i === this.cx && j === this.cz) return; this.cx = i; this.cz = j; let n = 0; const seen = new Set<number>(), max = this.mesh.instanceMatrix.count;
    for (let a = -REACH; a <= REACH; a++) for (let b = -REACH; b <= REACH; b++) { if (a * a + b * b > REACH * REACH) continue; const key = (i + a + 500) * 1000 + j + b + 500; seen.add(key); let l = this.cells.get(key); if (!l) this.cells.set(key, (l = this.plant(i + a, j + b)));
      const edge = Math.min(1, (REACH + 0.6 - Math.hypot(a, b)) / 3); for (let k = 0; k < l.length && n < max; k += 5) { this.q.setFromAxisAngle(UP, l[k + 4]!); const s = l[k + 3]! * edge; this.mesh.setMatrixAt(n++, this.m.compose(this.p.set(l[k]!, l[k + 1]!, l[k + 2]!), this.q, this.s.set(s * 1.3, s, s * 1.3))); } }
    for (const k of this.cells.keys()) if (!seen.has(k)) this.cells.delete(k); this.mesh.count = n; this.mesh.instanceMatrix.needsUpdate = true;
  }
}
const UP = new THREE.Vector3(0, 1, 0), DIRT = 3, GRASS = 9;
