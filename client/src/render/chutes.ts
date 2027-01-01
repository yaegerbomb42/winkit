import * as THREE from "three";
import { clamp, wrapAngle, type EntitySample } from "@winkit/shared";
import type { Quality } from "../settings";
import { Kit, WEBBING, kitMaterial, type V } from "./kit";

/** Everybody can hang under one at once, and one more may still be folding. */
const MOST = 64;
/** The canopy bends about the shoulders: how long its lines are, how far round it reaches to either side, and how deep and thick it is. */
const SHAPE = { lines: 5.2, arc: 0.64, deep: 2.5, thick: 0.34, cells: 9, riser: 1.5, apart: 0.2 } as const;
/** Seconds it takes to fill, and to sink down once the feet are on the ground. */
const FILL = 0.75, SINK = 1.3;
/** How far it leans into a turn, in radians for every radian a second. */
const BANK = 0.34;
/** Cloth colours, by the number of whoever hangs under it. */
const CLOTH = [0x8f9a70, 0xa8977a, 0x7d8a94, 0xb0683f, 0x6f7f5c, 0x9a8f86] as const;

interface Chute { x: number; y: number; z: number; yaw: number; was: number; bank: number; size: number; open: number; sunk: number; seen: boolean }

/** Parachutes of people: one draw for all of them. */
export class Chutes {
  private all = new Map<number, Chute>(); private mesh: THREE.InstancedMesh;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, "YXZ"); private p = new THREE.Vector3(); private s = new THREE.Vector3(); private c = new THREE.Color();
  constructor(scene: THREE.Scene, quality: Quality) {
    const cloth = kitMaterial(quality.pbr, 0.5); cloth.side = THREE.DoubleSide; this.mesh = new THREE.InstancedMesh(canopy(), cloth, MOST); this.mesh.count = 0; this.mesh.visible = false; this.mesh.frustumCulled = false; this.mesh.castShadow = quality.playerShadows; this.mesh.receiveShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.mesh.setColorAt(0, this.c.setHex(0xffffff)); scene.add(this.mesh);
  }
  clear(): void { this.all.clear(); this.mesh.count = 0; this.mesh.visible = false; }
  /** Somebody hangs under theirs in this frame. */
  carry(id: number, e: Pick<EntitySample, "x" | "y" | "z" | "yaw" | "size">): void {
    let c = this.all.get(id); if (!c || c.sunk > 0) this.all.set(id, (c = { x: e.x, y: e.y, z: e.z, yaw: e.yaw, was: e.yaw, bank: 0, size: e.size, open: 0, sunk: 0, seen: true })); Object.assign(c, { x: e.x, y: e.y, z: e.z, size: e.size, seen: true }); c.yaw += wrapAngle(e.yaw - c.yaw) * 0.12;
  }
  /** How far somebody's parachute has opened, 0 to 1. */
  opened(id: number): number { const c = this.all.get(id); return c && !c.sunk ? c.open : 0; }
  update(dt: number): void {
    let n = 0; const t = performance.now() / 1000;
    for (const [id, c] of this.all) {
      if (c.seen) c.open = Math.min(1, c.open + dt / FILL); else { c.sunk += dt / SINK; if (c.sunk >= 1) { this.all.delete(id); continue; } } c.seen = false; if (n >= MOST) continue;
      c.bank += (clamp(wrapAngle(c.yaw - c.was) / Math.max(dt, 1e-3) * BANK, -0.5, 0.5) - c.bank) * (1 - Math.exp(-5 * dt)); c.was = c.yaw;
      const k = c.open, fill = k * k * (3 - 2 * k) + Math.sin(k * Math.PI) * 0.16, fall = c.sunk * c.sunk, sway = Math.sin(t * 1.25 + id) * 0.035;
      this.q.setFromEuler(this.e.set(0.1 + sway * 0.6 + fall * 1.1, c.yaw, c.bank + sway));
      const wide = Math.max(0.06, fill) * (1 + fall * 0.15), high = (0.55 + 0.45 * Math.min(1, k * 1.8)) * (1 - 0.86 * fall);
      this.p.set(0, SHAPE.riser * (1 - fall), 0).multiplyScalar(c.size).add(this.s.set(c.x, c.y, c.z)); this.mesh.setMatrixAt(n, this.m.compose(this.p, this.q, this.s.set(wide, high, Math.max(0.1, fill)).multiplyScalar(c.size)));
      this.mesh.setColorAt(n++, this.c.setHex(CLOTH[id % CLOTH.length]!));
    }
    this.mesh.count = n; this.mesh.visible = n > 0; this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** A point of the canopy: `u` from one tip to the other, -1 to 1, `v` from the nose to the tail, 0 to 1. The origin is between the shoulders. */
function cloth(u: number, v: number, top: boolean): V {
  const a = u * SHAPE.arc, puff = top ? SHAPE.thick * Math.sin(Math.PI * Math.min(1, 0.16 + v * 0.84)) * (1 - 0.35 * u * u) : 0, r = SHAPE.lines + puff - v * 0.12, deep = SHAPE.deep * (1 - 0.16 * u * u);
  return [Math.sin(a) * r, Math.cos(a) * r, (v - 0.42) * deep];
}
/** A wing of cloth in nine cells, open at the nose, with its lines down to a riser over each shoulder. */
function canopy(): THREE.BufferGeometry {
  const k = new Kit(), { cells, apart } = SHAPE, ALONG = 5;
  for (let i = 0; i < cells; i++) {
    const a = (i / cells) * 2 - 1, b = ((i + 1) / cells) * 2 - 1, mid = (a + b) / 2, pos: number[] = [], quad = (p: V, q: V, r: V, s: V): void => { pos.push(...p, ...q, ...r, ...p, ...r, ...s); };
    for (const top of [true, false]) for (let j = 0; j < ALONG; j++) { // Each cell bulges between its seams
      const v0 = j / ALONG, v1 = (j + 1) / ALONG, lift = (p: V): V => (top ? [p[0] * 1.014, p[1] + 0.06, p[2]] : p), m0 = lift(cloth(mid, v0, top)), m1 = lift(cloth(mid, v1, top));
      quad(cloth(a, v0, top), m0, m1, cloth(a, v1, top)); quad(m0, cloth(b, v0, top), cloth(b, v1, top), m1);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); k.paint(i % 4 === 2 ? 0x5a5a5a : 0xffffff, 0.92, 0, WEBBING).add(g, [0, 0, 0]);
    for (const u of i ? [a] : [a, 1]) { const rib = new THREE.BufferGeometry(), at: number[] = []; for (let j = 0; j < ALONG; j++) { const p = cloth(u, j / ALONG, true), q = cloth(u, (j + 1) / ALONG, true), r = cloth(u, (j + 1) / ALONG, false), s = cloth(u, j / ALONG, false); at.push(...p, ...q, ...r, ...p, ...r, ...s); } rib.setAttribute("position", new THREE.Float32BufferAttribute(at, 3)); rib.computeVertexNormals(); k.paint(0xbdbdbd, 0.92, 0, WEBBING).add(rib, [0, 0, 0]); }
  }
  k.paint(0x3a3a36, 0.9);
  for (const s of [-1, 1]) { const hand: V = [s * apart, 0.34, 0]; k.rod([s * apart, -0.12, 0.02], hand, 0.018, 0.018, 4); for (const u of [0.12, 0.45, 0.78, 1]) for (const v of [0.08, 0.5, 0.9]) k.rod(hand, cloth(s * u, v, false), 0.007, 0.007, 3); }
  return k.build();
}
