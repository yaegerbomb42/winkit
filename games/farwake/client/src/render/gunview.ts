import * as THREE from "three";
import type { Fit, Stats } from "../../../shared/src/gun.ts";
import { SLOTS } from "../../../shared/src/gun.ts";
import { leftHold } from "./people.ts";
import { HOLDS, type Rig } from "./rig.ts";
import { made } from "./models.ts";
import { dress } from "./shade.ts";

/** Where things are on a finished gun, in metres from the pistol grip. The barrel points along -z. */
export interface GunPoints { muzzle: THREE.Vector3; sight: THREE.Vector3; port: THREE.Vector3; mag: THREE.Object3D | null; bolt: THREE.Object3D | null; sockets: Record<string, THREE.Vector3> }
export interface Gun { group: THREE.Group; points: GunPoints; fit: Fit }
/** Builds guns out of the parts in one file. Without the file there is a plain block of the right size, so that the game never stops for a picture. */
export class Armoury {
  private parts = new Map<string, THREE.Object3D>(); ready = false;
  async load(): Promise<void> { try { for (const [k, v] of await made("models/gun.glb")) this.parts.set(k, v); this.ready = true; } catch (e) { console.warn("Farwake: no gun model", e); } }
  has(id: string): boolean { return this.parts.has(id); }
  build(fit: Fit): Gun {
    const group = new THREE.Group(), v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z), points: GunPoints = { muzzle: v(0, 0.05, -0.55), sight: v(0, 0.105, 0), port: v(0.02, 0.06, -0.06), mag: null, bolt: null, sockets: {} };
    if (!this.ready) { const m = dress(new THREE.MeshStandardMaterial({ color: 0x2b3032, roughness: 0.45, metalness: 0.8 }), { name: "plaingun" }); for (const [x, y, z, a, b, c] of [[0, 0.05, -0.1, 0.045, 0.07, 0.3], [0, 0.05, -0.4, 0.018, 0.018, 0.34], [0, -0.03, 0.02, 0.032, 0.1, 0.04], [0, -0.04, -0.1, 0.026, 0.13, 0.06], [0, 0.035, 0.18, 0.03, 0.09, 0.2], [0, 0.1, -0.03, 0.012, 0.03, 0.05]] as const) { const k = new THREE.Mesh(new THREE.BoxGeometry(a, b, c), m); k.position.set(x, y, z); k.castShadow = true; group.add(k); } for (const s of SLOTS) points.sockets[s] = v(0, 0.05, 0); return { group, points, fit }; }
    const node = (o: THREE.Object3D, n: string): THREE.Vector3 | null => { const e = o.getObjectByName(n) ?? o.children.find((c) => c.name.startsWith(n)); return e ? e.position.clone() : null; }, base = this.parts.get("receiver")!.clone(true); group.add(base); let end = node(base, "at_barrel") ?? v(0, 0.05, -0.2);
    for (const s of SLOTS) { const src = this.parts.get(fit[s]); const at = s === "muzzle" ? end : node(base, `at_${s}`) ?? v(0, 0, 0); points.sockets[s] = at.clone(); if (!src) continue; const o = src.clone(true); o.position.copy(at); o.name = s; group.add(o); if (s === "barrel") { const m = node(src, "muzzle"); if (m) end = at.clone().add(m); points.muzzle.copy(end); } if (s === "muzzle") { const m = node(src, "muzzle"); if (m) points.muzzle.copy(at).add(m); } if (s === "optic") { const m = node(src, "eye"); if (m) points.sight.copy(at).add(m); } if (s === "magazine") points.mag = o; if (s === "action") points.bolt = o; }
    const p = node(base, "port"); if (p) points.port.copy(p); return { group, points, fit };
  }
}

/** The gun in the hands of whoever is playing: sway, recoil, sprint, climb, reload, and staying out of walls. */
export class HandsView {
  readonly scene = new THREE.Group(); gun: Gun | null = null; private pos = new THREE.Vector3(0.12, -0.17, -0.34); private rot = new THREE.Euler(); private kickZ = 0; private kickP = 0; private kickR = 0; private lagX = 0; private lagY = 0; private bob = 0; private t = 0; private lower = 0; private stitchT = 0; private dip = 0; private arms: Rig | null = null; load = 0; hide = false; private boltT = 0;
  constructor(private armoury: Armoury) { this.scene.name = "hands"; }
  fit(f: Fit): void { if (this.gun) this.scene.remove(this.gun.group); this.gun = this.armoury.build(f); this.gun.group.traverse((o) => { o.frustumCulled = false; if ((o as THREE.Mesh).isMesh) { o.receiveShadow = true; o.castShadow = false; } }); this.scene.add(this.gun.group); }
  /** The two arms belong to a body that stands under the camera; only what holds the gun is ever seen. */
  wear(r: Rig | null): void { if (this.arms) this.scene.remove(this.arms.root); this.arms = r; if (r) { r.root.position.set(0.0, -1.7, -0.06); r.root.rotation.y = -0.55; this.scene.add(r.root); } }
  private grab(load: number, heal: number): void { const r = this.arms, g = this.gun; if (!r || !g) return; r.reset(); r.root.updateWorldMatrix(true, true); const m = g.group.matrixWorld, q = this.scene.quaternion, R = new THREE.Vector3(0.75, -1, 0.3).applyQuaternion(q), L = new THREE.Vector3(-0.7, -1, 0.15).applyQuaternion(q); r.hand("R", HOLDS.grip, m, R); r.hand("L", leftHold(g, load, Math.max(this.stitchT, heal), true), m, L); }
  shot(s: Stats): void { const k = Math.min(2.4, s.kick / 0.62); this.kickZ += 0.026 * k; this.kickP += 0.03 * k; this.kickR += (Math.random() - 0.5) * 0.045 * k; this.boltT = 1; }
  land(v: number): void { this.dip = Math.min(1, v * 0.09); }
  /** `cam` is where the eye is; everything hangs from it. */
  update(dt: number, cam: THREE.Camera, o: { ads: number; speed: number; ground: boolean; run: boolean; dyaw: number; dpitch: number; load: number; stitch: boolean; wall: number; climb: number; crouch: number; calm: boolean; heal: number }): void {
    const g = this.gun; if (!g) return; this.t += dt; const e = (v: number, to: number, r: number): number => v + (to - v) * (1 - Math.exp(-dt * r)); this.kickZ = e(this.kickZ, 0, 15); this.kickP = e(this.kickP, 0, 13); this.kickR = e(this.kickR, 0, 11); this.dip = e(this.dip, 0, 8); this.boltT = Math.max(0, this.boltT - dt * 16); const a = o.ads * o.ads * (3 - 2 * o.ads), free = 1 - a * 0.9, m = o.calm ? 0.35 : 1;
    this.lagX = e(this.lagX, Math.max(-0.05, Math.min(0.05, -o.dyaw * 0.9)), 14); this.lagY = e(this.lagY, Math.max(-0.05, Math.min(0.05, -o.dpitch * 0.9)), 14); this.bob += dt * (o.ground ? o.speed * 1.62 : 0); const amp = Math.min(1, o.speed / 5) * (o.ground ? 1 : 0.2) * free * m, bx = Math.sin(this.bob) * 0.011 * amp, by = -Math.abs(Math.cos(this.bob)) * 0.013 * amp + 0.006 * amp, breathe = Math.sin(this.t * 1.25) * 0.0016 * (1 - a * 0.75) * m;
    this.lower = e(this.lower, o.climb > 0 ? 1 : o.heal > 0 ? 0.85 : o.run && a < 0.1 ? 0.55 : Math.max(0, 1 - o.wall / 0.62) * 0.75, 11); this.stitchT = e(this.stitchT, o.stitch ? 1 : 0, 13); const l = this.lower * (1 - a), load = o.load > 0 ? Math.sin(Math.min(1, o.load) * Math.PI) : 0, lift = Math.max(0, Math.sin(Math.min(1, o.load * 1.3) * Math.PI));
    const hip = this.pos, s = g.points.sight, eyeGap = g.fit.optic === "o_scope" ? 0.075 : g.fit.optic === "o_prism" ? 0.095 : 0.205; const x = hip.x * (1 - a) + -s.x * a, y = hip.y * (1 - a) + -s.y * a, z = hip.z * (1 - a) + (-s.z - eyeGap) * a;
    g.group.position.set(x + bx + this.lagX * 0.5 * free - this.stitchT * 0.03 - l * 0.02, y + by + breathe + this.lagY * 0.5 * free - this.dip * 0.05 - l * 0.075 + load * 0.012 - this.stitchT * 0.015, z + this.kickZ * (1 - a * 0.45) + l * 0.07 + this.stitchT * 0.04); this.rot.set(this.kickP * (1 - a * 0.72) - l * 0.5 + load * 0.2 + this.lagY * 0.8 * free, this.lagX * 1.1 * free + l * 0.75 - load * 0.12 + this.stitchT * 0.1, this.kickR * (1 - a * 0.6) + (1 - a) * 0.02 - this.lagX * 1.3 * free - lift * 0.42 + this.stitchT * 0.24 - l * 0.1, "YXZ"); g.group.rotation.copy(this.rot);
    if (g.points.mag) { const p = g.points.sockets.magazine!, out = o.load > 0.2 && o.load < 0.7 ? Math.min(1, (o.load - 0.2) * 9) * Math.min(1, (0.7 - o.load) * 9) : 0; g.points.mag.position.set(p.x - out * 0.05, p.y - out * 0.2, p.z + out * 0.03); g.points.mag.rotation.x = out * 0.4; } if (g.points.bolt) g.points.bolt.position.z = g.points.sockets.action!.z + Math.max(this.boltT > 0 ? Math.sin(this.boltT * Math.PI) * 0.05 : 0, o.load > 0.78 && o.load < 0.95 ? Math.sin(((o.load - 0.78) / 0.17) * Math.PI) * 0.055 : 0);
    this.scene.position.copy(cam.position); this.scene.quaternion.copy(cam.quaternion); this.scene.visible = !this.hide; this.scene.updateMatrixWorld(true); if (this.scene.visible) this.grab(o.load, 0);
  }
  muzzle(out: THREE.Vector3, dir: THREE.Vector3): void { if (!this.gun) return; out.copy(this.gun.points.muzzle).applyMatrix4(this.gun.group.matrixWorld); dir.set(0, 0, -1).transformDirection(this.gun.group.matrixWorld); }
  port(out: THREE.Vector3, dir: THREE.Vector3): void { if (!this.gun) return; out.copy(this.gun.points.port).applyMatrix4(this.gun.group.matrixWorld); dir.set(1, 0.55, 0.2).normalize().transformDirection(this.gun.group.matrixWorld); }
}
