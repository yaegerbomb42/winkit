import * as THREE from "three";
import { mulberry, type Vec3 } from "@winkit/shared";

const MOST = 50, RINGS = [[0, 0.012, 0x1d1712], [0.42, 0.018, 0x2a2018], [0.78, 0.05, 0x4a3a29], [1.02, 0.2, 0x7a6248], [1.24, 0.13, 0x68523b], [1.7, 0.006, 0x54432f]] as const;

/** Churned-up earth: a dark hollow, a ragged rim, cracks running outward and clods thrown clear. */
function shape(): THREE.BufferGeometry {
  const R = mulberry(77), n = 22, pos: number[] = [], col: number[] = [], idx: number[] = [], c = new THREE.Color(), put = (x: number, y: number, z: number, hex: number, k: number): void => { pos.push(x, y, z); c.setHex(hex).multiplyScalar(k); col.push(c.r, c.g, c.b); };
  RINGS.forEach(([r, y, hex], k) => { for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2, w = k ? r * (0.86 + 0.28 * R()) : 0; put(Math.cos(a) * w, y * (k > 1 ? 0.5 + R() : 1), Math.sin(a) * w, hex, 0.8 + R() * 0.4); if (k) { const p = (k - 1) * n, j = (i + 1) % n; idx.push(p + i, p + j, k * n + i, p + j, k * n + j, k * n + i); } } });
  for (let i = 0; i < 9; i++) { const a = (i / 9) * 6.283 + R() * 0.4, l = 1.9 + R() * 1.1, b = pos.length / 3, dx = Math.cos(a), dz = Math.sin(a); put(dx * 1.1 - dz * 0.05, 0.012, dz * 1.1 + dx * 0.05, 0x15110d, 1); put(dx * 1.1 + dz * 0.05, 0.012, dz * 1.1 - dx * 0.05, 0x15110d, 1); put(Math.cos(a + 0.09) * l, 0.012, Math.sin(a + 0.09) * l, 0x2b231b, 1); idx.push(b, b + 2, b + 1); }
  for (let i = 0; i < 16; i++) { const a = R() * 6.283, d = 1.1 + R() * 1.3, s = 0.05 + R() * 0.11, b = pos.length / 3, x = Math.cos(a) * d, z = Math.sin(a) * d; for (const [u, v, w] of [[-1, 0, -0.8], [1, 0, -0.7], [0.1, 0, 1], [0.1, 1.3, 0]] as const) put(x + u * s, v * s, z + w * s, 0x6b553e, 0.75 + R() * 0.5); idx.push(b, b + 3, b + 1, b + 1, b + 3, b + 2, b + 2, b + 3, b); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); const flat = g.toNonIndexed(); flat.computeVertexNormals(); return flat;
}
/** Where people came down. One draw for all of them; the oldest makes way when there are too many. */
export class Craters {
  private mesh: THREE.InstancedMesh; private next = 0; private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private up = new THREE.Vector3(0, 1, 0);
  constructor(scene: THREE.Scene) { this.mesh = new THREE.InstancedMesh(shape(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), MOST); this.mesh.setColorAt(0, this.tint); this.mesh.receiveShadow = true; this.mesh.frustumCulled = false; this.clear(); scene.add(this.mesh); }
  private tint = new THREE.Color();
  add(p: Vec3, speed: number, tint: readonly [number, number, number] = [1, 1, 1]): void { const s = Math.min(1.35, 0.55 + speed / 60), i = this.next++ % MOST; this.mesh.setMatrixAt(i, this.m.compose(new THREE.Vector3(p.x, p.y, p.z), this.q.setFromAxisAngle(this.up, p.x * 7 + p.z), new THREE.Vector3(s, s, s))); this.mesh.setColorAt(i, this.tint.setRGB(...tint)); this.mesh.instanceColor!.needsUpdate = true; this.mesh.count = Math.min(MOST, this.next); this.mesh.visible = true; this.mesh.instanceMatrix.needsUpdate = true; }
  clear(): void { this.next = this.mesh.count = 0; this.mesh.visible = false; }
}
