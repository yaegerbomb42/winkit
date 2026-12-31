import * as THREE from "three";
import { POSE, type Pose, type Who } from "../../../shared/src/protocol.ts";
import type { Armoury, Gun } from "./gunview.ts";
import { dress } from "./shade.ts";

export interface Seen extends Pose { t: number }
/** Somebody else, a tenth of a second in the past so that they move smoothly. */
export class Remote {
  readonly group = new THREE.Group(); private past: Pose[] = []; private ticks: number[] = []; now: Pose | null = null; gun: Gun | null = null; stride = 0; private plain: THREE.Mesh | null = null; name = "";
  constructor(readonly id: number, public who: Who | null) { this.group.visible = false; }
  push(tick: number, p: Pose): void { if (tick <= (this.ticks.at(-1) ?? -1)) return; this.ticks.push(tick); this.past.push(p); if (this.past.length > 20) { this.past.shift(); this.ticks.shift(); } }
  /** The pose at a moment, between two that were sent, or carried on a little when nothing came. */
  sample(tick: number): Pose | null {
    const n = this.ticks.length; if (!n) return null; let i = n - 1; while (i > 0 && this.ticks[i]! > tick) i--; const a = this.past[i]!, b = this.past[i + 1]; if (!b) { const over = Math.min(6, Math.max(0, tick - this.ticks[i]!)) / 30; return (this.now = { ...a, x: a.x + a.vx * over, y: a.flags & POSE.ground ? a.y : a.y + a.vy * over, z: a.z + a.vz * over }); }
    const f = Math.max(0, Math.min(1, (tick - this.ticks[i]!) / (this.ticks[i + 1]! - this.ticks[i]!))), m = (x: number, y: number): number => x + (y - x) * f; let dy = b.yaw - a.yaw; if (dy > Math.PI) dy -= 2 * Math.PI; if (dy < -Math.PI) dy += 2 * Math.PI; return (this.now = { ...(f < 0.5 ? a : b), x: m(a.x, b.x), y: m(a.y, b.y), z: m(a.z, b.z), yaw: a.yaw + dy * f, pitch: m(a.pitch, b.pitch), vx: m(a.vx, b.vx), vy: m(a.vy, b.vy), vz: m(a.vz, b.vz), crouch: m(a.crouch, b.crouch), lean: m(a.lean, b.lean), ads: m(a.ads, b.ads) });
  }
  /** Used until the real body is there. */
  block(): void { if (this.plain) return; this.plain = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 1.2, 6, 14).translate(0, 0.9, 0), dress(new THREE.MeshStandardMaterial({ color: 0x565b4e, roughness: 0.9 }), { name: "plainbody" })); this.plain.castShadow = true; this.group.add(this.plain); }
}
export class People {
  readonly group = new THREE.Group(); readonly all = new Map<number, Remote>(); readonly down = new Set<number>();
  constructor(readonly armoury: Armoury) { this.group.name = "people"; this.group.userData.world = true; }
  who(add: Who[], gone: number[]): void { for (const w of add) { let r = this.all.get(w.id); if (!r) { r = this.make(w); this.all.set(w.id, r); this.group.add(r.group); } r.who = w; r.name = w.name; this.fit(r); } for (const id of gone) { const r = this.all.get(id); if (r) { this.group.remove(r.group); this.all.delete(id); this.down.delete(id); } } }
  protected make(w: Who): Remote { const r = new Remote(w.id, w); r.block(); return r; }
  protected fit(r: Remote): void { if (r.gun) r.group.remove(r.gun.group); if (r.who) { r.gun = this.armoury.build(r.who.fit); r.gun.group.position.set(0.18, 1.35, -0.32); r.group.add(r.gun.group); } }
  snap(tick: number, poses: Pose[]): void { for (const p of poses) this.all.get(p.id)?.push(tick, p); }
  update(_dt: number, tick: number, _eye: THREE.Vector3): void { for (const r of this.all.values()) { const p = r.sample(tick); if (!p) continue; r.group.visible = true; r.group.position.set(p.x, p.y, p.z); r.group.rotation.set(p.flags & POSE.down ? -1.4 : 0, p.yaw, 0, "YXZ"); r.group.scale.y = 1 - p.crouch * 0.34; } }
  clear(): void { this.who([], [...this.all.keys()]); }
}
