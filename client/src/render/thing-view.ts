import * as THREE from "three";
import { THINGS, poseOfThing, type ThingRow, type ThingSpot, type Vec3 } from "@winkit/shared";
import { kitMaterial } from "./kit";
import { thingShape } from "./thing-shapes";

/** How fast what is drawn follows what the server says, and how a nudge by one's own legs comes and goes, per second. */
const FOLLOW = 20, NUDGE = 26, FORGET = 5;
/** One's own legs, as wide as a body; and how far up and down they reach. */
const LEGS = 0.36, TALL = 1.8;
/** Shadows are drawn anew this often, in seconds, while anything rolls about. */
const SHADOWS = 0.1, SHADOWS_CHEAP = 0.5;
/** Metres beyond which they are too small to be worth drawing, and how far the eye moves before that is looked at again. */
const RANGE = 60, STEP = 4;
interface Shown { kind: number; slot: number; at: THREE.Vector3; to: THREE.Vector3; turn: THREE.Quaternion; toTurn: THREE.Quaternion; off: THREE.Vector3; half: number; still: boolean; /** Daylight that reaches it. */ lit: number }

/** Furniture and clutter: one draw for each kind that is near. */
export class ThingView {
  private shown: Shown[] = []; private meshes = new Map<number, THREE.InstancedMesh>(); private material: THREE.Material; private m = new THREE.Matrix4(); private p = new THREE.Vector3(); private c = new THREE.Color(); private one = new THREE.Vector3(1, 1, 1); private q = new THREE.Vector3(); private seen = new THREE.Vector3(Infinity, 0, 0); private stale = true; private due = 0;
  constructor(private readonly scene: THREE.Scene, spots: readonly ThingSpot[], pbr: boolean, private readonly often: boolean, private readonly shadows: () => void) {
    this.material = kitMaterial(pbr); const slots = new Map<number, number>();
    this.shown = spots.map(({ kind }) => { const slot = slots.get(kind) ?? 0; slots.set(kind, slot + 1); return { kind, slot, at: new THREE.Vector3(), to: new THREE.Vector3(), turn: new THREE.Quaternion(), toTurn: new THREE.Quaternion(), off: new THREE.Vector3(), half: Math.min(...[THINGS[kind]!.boxes[0]!].map((b) => Math.min(b.sx, b.sz) / 2)), still: true, lit: 1 }; });
    for (const [kind, n] of slots) { const g = new THREE.InstancedMesh(thingShape(kind), this.material, n); g.castShadow = g.receiveShadow = true; g.frustumCulled = false; scene.add(g); this.meshes.set(kind, g); }
  }
  remove(): void { for (const g of this.meshes.values()) { this.scene.remove(g); g.geometry.dispose(); g.dispose(); } this.material.dispose(); }

  /** Where things are now. `light` is how much daylight reaches each; `jump` puts them there at once. */
  set(rows: readonly ThingRow[], light: (p: Vec3) => number, jump: boolean): void {
    for (const r of rows) {
      const o = this.shown[r[0] - 1]; if (!o) continue; const p = poseOfThing(r); o.to.set(p.x, p.y, p.z); o.toTurn.set(p.qx, p.qy, p.qz, p.qw); o.still = false;
      if (jump) { o.at.copy(o.to); o.turn.copy(o.toTurn); o.off.set(0, 0, 0); } o.lit = light(p) * (0.93 + ((r[0] * 7) % 5) * 0.035); this.stale = true;
    }
  }
  /** Deals the places in each draw to whatever is near the eye. The others have none, and cost nothing. */
  private deal(eye: THREE.Vector3): void {
    this.stale = false; this.seen.copy(eye); for (const g of this.meshes.values()) g.count = 0;
    for (const o of this.shown) {
      o.slot = -1; if (Math.hypot(o.to.x - eye.x, o.to.z - eye.z) > RANGE) continue; const g = this.meshes.get(o.kind)!; o.slot = g.count++; this.put(g, o); g.setColorAt(o.slot, this.c.setScalar(o.lit));
    }
    for (const g of this.meshes.values()) { g.visible = g.count > 0; if (g.instanceColor) g.instanceColor.needsUpdate = true; }
  }
  private put(g: THREE.InstancedMesh, o: Shown): void { g.setMatrixAt(o.slot, this.m.compose(this.q.copy(o.at).add(o.off), o.turn, this.one)); g.instanceMatrix.needsUpdate = true; }

  /** One frame, seen from `eye`. What one's own legs are in gives way at once, before the server has heard of it. */
  update(dt: number, me: Vec3 | null, eye: THREE.Vector3): void {
    let moving = false; if (this.stale || this.seen.distanceToSquared(eye) > STEP * STEP) this.deal(eye);
    for (const o of this.shown) {
      const near = me && Math.abs(o.to.x - me.x) < 1.6 && Math.abs(o.to.z - me.z) < 1.6 && o.to.y < me.y + TALL && o.to.y > me.y - 0.3; if (o.still && !near) continue;
      this.p.set(0, 0, 0); if (near) { const dx = o.to.x - me.x, dz = o.to.z - me.z, d = Math.hypot(dx, dz) || 1, gap = LEGS + o.half - d; if (gap > 0) this.p.set((dx / d) * gap, 0, (dz / d) * gap); }
      const pushed = this.p.lengthSq() > o.off.lengthSq(); o.off.lerp(this.p, 1 - Math.exp(-dt * (pushed ? NUDGE : FORGET))); const k = 1 - Math.exp(-dt * FOLLOW); o.at.lerp(o.to, k); o.turn.slerp(o.toTurn, k);
      o.still = o.off.lengthSq() < 1e-6 && o.at.distanceToSquared(o.to) < 1e-6 && o.turn.angleTo(o.toTurn) < 1e-3; if (o.still) { o.at.copy(o.to); o.turn.copy(o.toTurn); o.off.set(0, 0, 0); }
      if (o.slot >= 0) { this.put(this.meshes.get(o.kind)!, o); moving = true; }
    }
    this.due -= dt; if (moving && this.due <= 0) { this.due = this.often ? SHADOWS : SHADOWS_CHEAP; this.shadows(); }
  }
}
