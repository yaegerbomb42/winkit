import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { statsOf } from "../../../shared/src/gun.ts";
import { hash2 } from "../../../shared/src/rng.ts";
import { POSE, type Pose, type Who } from "../../../shared/src/protocol.ts";
import { picture } from "./files.ts";
import type { Armoury, Gun } from "./gunview.ts";
import { gltf } from "./models.ts";
import { HOLDS, Rig, type Hold } from "./rig.ts";
import { dress } from "./shade.ts";

const V = (x = 0, y = 0, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z), e = (v: number, to: number, r: number, dt: number): number => v + (to - v) * (1 - Math.exp(-dt * r)), UP = V(0, 1, 0), RIGHT = V(1, 0, 0), qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
/** Cloth can be dyed, skin and leather keep their colour. */
const DYES: [number, number][] = [[0x4c5247, 0x2b2f2d], [0x5b5143, 0x2f2b26], [0x3f4a50, 0x25292c], [0x6a4a33, 0x2c2a28], [0x4a4f58, 0x33302b], [0x585c3e, 0x2a2c24]];
interface Skin { file: GLTF; map: THREE.Texture; dye: THREE.Texture; nr: THREE.Texture }
export function skinMaterial(s: Omit<Skin, "file">, dye: number, hands = false): THREE.MeshStandardMaterial {
  const [a, b] = DYES[dye % DYES.length]!, m = new THREE.MeshStandardMaterial({ map: s.map, normalMap: s.nr, roughness: 0.8 }); return dress(m, { name: `skin${hands ? 1 : 0}`, uniforms: { skDye: { value: s.dye }, skA: { value: new THREE.Color(a) }, skB: { value: new THREE.Color(b) } }, pars: `uniform sampler2D skDye; uniform vec3 skA, skB; float skCloth;`,
    color: /* glsl */ `{ vec2 u = vMapUv; skCloth = texture2D( skDye, u ).r; float l = diffuseColor.r; vec2 q = ${hands ? "u" : "u * 2."}; bool body = ${hands ? "true" : "u.x < .5 && u.y < .5"}; vec3 k = body && !( abs( q.x - .5 ) < .21 && q.y < .73 ) ? skA : skB; vec3 cl = mix( k, vec3( dot( k, vec3( .33 ) ) ), .15 ) * ( .5 + ( u.x < .5 && u.y > .5 ? 3. : 7.5 ) * l ); float w = ${hands ? "sin( u.x * 9000. ) * sin( u.y * 9000. ) * .12 + 1." : "1."}; diffuseColor.rgb = mix( diffuseColor.rgb, cl * w, skCloth ); }`,
    rough: `roughnessFactor = mix( texture2D( normalMap, vNormalMapUv ).b, .9, skCloth ); roughnessFactor = mix( roughnessFactor, roughnessFactor * .6, fwWet * .5 );`, normal: `{ vec3 q = vec3( texture2D( normalMap, vNormalMapUv ).xy * 2. - 1., 0. ); q.z = sqrt( max( .05, 1. - dot( q.xy, q.xy ) ) ); normal = normalize( tbn * q ); }` });
}
export class Wardrobe {
  skins: Skin[] = []; private armTex: Omit<Skin, "file"> | null = null;
  /** Two arms cut out of a body, with the sheet at its full size, for the person who is playing. */
  async arms(dye: number): Promise<Rig | null> {
    try { const s = this.skins[0]; if (!s) return null; const [map, dy, nr] = await Promise.all([picture("people/a_arms_color.webp", true, 8, false), picture("people/a_arms_dye.webp", false, 2, false), picture("people/a_arms_nr.webp", false, 8, false)]); this.armTex = { map, dye: dy, nr }; const root = clone(s.file.scene); let mesh!: THREE.SkinnedMesh; root.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh; });
      const g = mesh.geometry.clone(), ix = g.index!, si = g.attributes.skinIndex!, sw = g.attributes.skinWeight!, arm = mesh.skeleton.bones.map((b) => /_(UpperArm|Forearm|Hand|Finger)/.test(b.name)), on = (v: number): boolean => { let n = 0; for (let k = 0; k < 4; k++) if (arm[si.getComponent(v, k)]) n += sw.getComponent(v, k); return n > 0.55; }, keep: number[] = []; for (let i = 0; i < ix.count; i += 3) { const t = [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)]; if (t.every(on)) keep.push(...t); } g.setIndex(keep); const uv = g.attributes.uv!, n2 = new Float32Array(uv.count * 2); for (let i = 0; i < uv.count; i++) { n2[i * 2] = uv.getX(i) * 2; n2[i * 2 + 1] = uv.getY(i) * 2; } g.setAttribute("uv", new THREE.BufferAttribute(n2, 2)); mesh.geometry = g; mesh.material = skinMaterial(this.armTex, dye, true); mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true; return new Rig(root);
    } catch (x) { console.warn("Farwake: no arms", x); return null; }
  }
  async load(): Promise<void> { try { this.skins = await Promise.all(["a", "b"].map(async (k) => { const [file, map, dye, nr] = await Promise.all([gltf(`models/person_${k}.glb`), picture(`people/${k}_color.webp`, true, 8, false), picture(`people/${k}_dye.webp`, false, 2, false), picture(`people/${k}_nr.webp`, false, 4, false)]); for (const t of [map, dye, nr]) { t.flipY = false; t.needsUpdate = true; } return { file, map, dye, nr }; })); } catch (x) { console.warn("Farwake: no people", x); } }
}
const GAITS = [["walk", 1.1], ["run", 2.85], ["sprint", 5.9]] as const;
/** A body: recorded steps below, and above them a trunk, arms and head that follow what the person is doing. */
export class Figure {
  readonly rig: Rig; readonly inner: THREE.Object3D; private mixer: THREE.AnimationMixer; private act = new Map<string, THREE.AnimationAction>(); private phase = 0; private go = 0; private back = 1; private speed = 0; gun: Gun | null = null; private t = Math.random() * 9; private stance = 0; fall = 0; private fallSide = 1; private runUp = 0; private hurry = 0; private lift = 0; private reloadT = 0; private stitchT = 0; private climbT = 0; readonly mesh: THREE.SkinnedMesh; private flinch = 0;
  constructor(skin: Skin, dye: number) {
    this.inner = clone(skin.file.scene); let mesh!: THREE.SkinnedMesh; this.inner.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh; }); mesh.material = skinMaterial(skin, dye); mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; this.mesh = mesh; this.rig = new Rig(this.inner); this.mixer = new THREE.AnimationMixer(this.inner); for (const c of skin.file.animations) { const a = this.mixer.clipAction(c); a.play(); a.setEffectiveWeight(0); this.act.set(c.name, a); }
  }
  hit(): void { this.flinch = 1; }
  /** The body stands in `group`, which is at the feet and turned to where the person looks. */
  update(dt: number, p: Pose, gone = false): void {
    this.t += dt; const g = this.inner, down = !!(p.flags & POSE.down) || gone, c = Math.cos(p.yaw), s = Math.sin(p.yaw), f = -(p.vx * s + p.vz * c), r = p.vx * c - p.vz * s, v = down ? 0 : Math.hypot(f, r); this.speed = e(this.speed, v, 12, dt); const air = !(p.flags & POSE.ground) && !down, slide = !!(p.flags & POSE.slide);
    if (v > 0.35) { let a = Math.atan2(-r, f); const back = Math.abs(a) > 1.95 ? -1 : 1; if (back < 0) a -= Math.sign(a) * Math.PI; this.back = back; this.go = e(this.go, Math.max(-1.35, Math.min(1.35, a)), 9, dt); } else this.go = e(this.go, 0.32, 4, dt);
    // Steps: the two recordings nearest to the speed, kept in step with each other and with the ground
    const w: Record<string, number> = { idle: 0, walk: 0, run: 0, sprint: 0, crouch: 0 }, sp = this.speed; let still = Math.max(0, 1 - sp / 0.7); w.idle = still; still = 1 - still; const i = sp < GAITS[1][1] ? 0 : 1, lo = GAITS[i]!, hi = GAITS[i + 1]!, k = Math.max(0, Math.min(1, (sp - lo[1]) / (hi[1] - lo[1]))); w[lo[0]] = still * (1 - k); w[hi[0]] = still * k; const len = (n: string): number => this.act.get(n)!.getClip().duration, dur = len(lo[0]) * (1 - k) + len(hi[0]) * k, pace = Math.max(0.35, sp / (lo[1] * (1 - k) + hi[1] * k)); if (!air) this.phase = (this.phase + (dt / dur) * Math.min(1.6, pace) * this.back + 1) % 1;
    for (const [n, a] of this.act) { a.setEffectiveWeight(w[n] ?? 0); a.time = n === "idle" || n === "crouch" ? this.t % len(n) : this.phase * len(n); } this.mixer.update(0); g.updateMatrixWorld(true);
    const R = this.rig, hips = R.get("Pelvis"), aimQ = g.parent!.getWorldQuaternion(qb).clone(), right = RIGHT.clone().applyQuaternion(aimQ), feet = (["L", "R"] as const).map((q) => R.get(`${q}_Foot`).getWorldPosition(V())), O = g.parent!.getWorldPosition(V()), fq = (["L", "R"] as const).map((q) => R.get(`${q}_Foot`).getWorldQuaternion(new THREE.Quaternion()));
    this.fall = e(this.fall, down ? 1 : 0, down ? 5.5 : 3, dt); const low = p.crouch * (1 - this.fall); this.stance = e(this.stance, slide ? 1 : 0, 10, dt); this.climbT = e(this.climbT, p.flags & POSE.climb ? 1 : 0, 12, dt); this.lift = e(this.lift, air ? 1 : 0, 9, dt);
    // Legs go the way the body moves, whichever way it looks
    const legs = qa.setFromAxisAngle(UP, this.go).clone(), turnAbout = (x: THREE.Vector3): THREE.Vector3 => x.sub(O).applyQuaternion(legs).add(O); feet.forEach(turnAbout); fq.forEach((q) => q.premultiply(legs)); R.turn(hips, legs); if (still < 0.5) { feet[0]!.addScaledVector(right, -0.05).add(V(0, 0, -0.12 * (0.4 + low)).applyQuaternion(aimQ)); feet[1]!.addScaledVector(right, 0.05).add(V(0, 0, 0.12 * (0.4 + low)).applyQuaternion(aimQ)); }
    const drop = low * 0.42 + this.stance * 0.2; hips.position.y -= 0; const hw = hips.getWorldPosition(V()); hw.y -= drop; hw.add(V(0, 0, low * 0.1 + this.stance * 0.35).applyQuaternion(aimQ)); hips.position.copy(hips.parent!.worldToLocal(hw)); hips.updateWorldMatrix(false, true); if (this.lift > 0.02) { feet[0]!.y += 0.24 * this.lift; feet[1]!.y += 0.08 * this.lift; feet[0]!.add(V(0, 0, -0.18 * this.lift).applyQuaternion(aimQ)); } if (this.stance > 0.02) { feet[1]!.add(V(0.1, 0.05, -0.75 * this.stance).applyQuaternion(aimQ)); feet[0]!.add(V(0, 0, 0.2 * this.stance).applyQuaternion(aimQ)); }
    if (this.fall < 0.98) (["L", "R"] as const).forEach((q, n) => { const kneeOut = V(q === "L" ? -0.35 : 0.35, 0.15, -1).applyQuaternion(aimQ).applyQuaternion(qa.setFromAxisAngle(UP, this.go * 0.6)); R.reach(`${q}_Thigh`, `${q}_Calf`, `${q}_Foot`, feet[n]!, kneeOut); const F = R.get(`${q}_Foot`); F.quaternion.copy(F.parent!.getWorldQuaternion(qa).invert().multiply(fq[n]!)); F.updateWorldMatrix(false, true); });
    // The trunk comes back round to the aim, a little in each joint, and bends with it
    this.hurry = e(this.hurry, p.flags & POSE.sprint && !down ? 1 : 0, 8, dt); this.flinch = e(this.flinch, 0, 9, dt); const look = p.pitch * (1 - this.fall), lean = p.lean * 0.3; const turnBack = -this.go - 0.42 * (1 - this.hurry); for (const [n, a] of [["Spine", 0.34], ["Spine1", 0.33], ["Spine2", 0.33]] as const) { const o = R.get(n); R.turn(o, qa.setFromAxisAngle(UP, turnBack * a)); R.turn(o, qa.setFromAxisAngle(right, (look * 0.55 - low * 0.32 - this.hurry * 0.2 - 0.1 * Math.min(1, sp / 5) + this.stance * 0.3 + this.flinch * 0.16) * a)); R.turn(o, qa.setFromAxisAngle(V(0, 0, 1).applyQuaternion(aimQ), -lean * a)); }
    const H = R.get("Head"), N = R.get("Neck"); R.turn(N, qa.setFromAxisAngle(UP, 0.2 * (1 - this.hurry))); R.turn(H, qa.setFromAxisAngle(UP, 0.22 * (1 - this.hurry))); R.turn(H, qa.setFromAxisAngle(right, look * 0.4 + low * 0.25 - p.ads * 0.1)); R.turn(H, qa.setFromAxisAngle(V(0, 0, 1).applyQuaternion(aimQ), -p.ads * 0.16));
    if (this.fall < 0.6) this.arms(p, aimQ, dt); else if (this.gun) { const o = this.gun.group, k = 1 - Math.exp(-dt * 9); o.visible = !gone; o.position.lerp(DROPT, k); o.quaternion.slerp(DROPQ, k); } // It slips out of the hand and lies beside them
    // Going down: the knees give, then the whole body tips over and lies
    const q = this.fall, tip = Math.max(0, (q - 0.25) / 0.75); g.rotation.set(tip * tip * (3 - 2 * tip) * 1.5, tip * 0.5 * this.fallSide, tip * 0.12 * this.fallSide); g.position.y = Math.sin(Math.min(1, q) * Math.PI) * -0.1 + tip * 0.13; g.position.z = tip * 0.5;
  }
  private arms(p: Pose, aimQ: THREE.Quaternion, dt: number): void {
    const g = this.gun, R = this.rig; if (!g) return; g.group.visible = true; const f = p.flags; this.reloadT = f & POSE.reload ? this.reloadT + dt : 0; this.stitchT = e(this.stitchT, f & POSE.stitch ? 1 : 0, 12, dt); this.runUp = e(this.runUp, this.hurry > 0.4 || this.climbT > 0.3 ? 1 : 0, 9, dt); const ads = p.ads, run = this.runUp, breathe = Math.sin(this.t * 1.7) * 0.004, sway = Math.sin(this.phase * Math.PI * 4) * 0.012 * Math.min(1, this.speed / 4);
    const neck = R.get("Neck").getWorldPosition(V()), pitch = qa.setFromAxisAngle(RIGHT, p.pitch).clone(), hold = aimQ.clone().multiply(pitch), at = V(0.13 - ads * 0.045, -0.10 + ads * 0.095 + breathe + sway, -0.31 - ads * 0.02).applyQuaternion(hold).add(neck); at.add(V(-0.02, -0.12, 0.04).multiplyScalar(run).applyQuaternion(aimQ)); const q = hold.multiply(qa.setFromEuler(new THREE.Euler(-0.55 * run + (this.reloadT ? 0.22 : 0), 0.85 * run + 0.05 * (1 - ads), (this.reloadT ? -0.35 : 0) - 0.05 * (1 - ads))));
    const G = g.group, par = G.parent!; par.updateWorldMatrix(true, false); G.position.copy(par.worldToLocal(at.clone())); G.quaternion.copy(par.getWorldQuaternion(qa).invert().multiply(q)); G.updateWorldMatrix(false, true); const m = G.matrixWorld, elbowR = V(0.75, -1, 0.35).applyQuaternion(aimQ), elbowL = V(-0.55, -1, 0.1).applyQuaternion(aimQ); R.hand("R", HOLDS.grip, m, elbowR); R.hand("L", leftHold(g, this.reloadT, this.stitchT), m, elbowL);
  }
  wear(gun: Gun): void { this.gun = gun; gun.group.traverse((o) => { o.castShadow = true; }); }
}
const mix = (a: Hold, b: Hold, t: number): Hold => (t <= 0 ? a : t >= 1 ? b : { at: a.at.clone().lerp(b.at, t), fingers: a.fingers.clone().lerp(b.fingers, t).normalize(), palm: a.palm.clone().lerp(b.palm, t).normalize(), curl: a.curl.map((v, i) => v + (b.curl[i]! - v) * t) as Hold["curl"], spread: (a.spread ?? 0) * (1 - t) + (b.spread ?? 0) * t }), S = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** The left hand: on the guard, out to the stitch, or away to the magazine and the bolt. `load` runs from 0 to 1 over a reload, or is seconds since it began for somebody else. */
export function leftHold(g: Gun, load: number, stitch: number, part = false): Hold {
  const base = g.fit.handguard === "h_vert" ? HOLDS.vert : HOLDS.guard; if (stitch > 0.01) return mix(base, HOLDS.open, stitch); if (load <= 0) return base; const t = part ? load : Math.min(1, load / statsOf(g.fit).reload), off = S(0.2, 0.34, t) - S(0.46, 0.62, t), away: Hold = { ...HOLDS.mag, at: HOLDS.mag.at.clone().add(V(-0.05, -0.26, 0.06)) }; let h = mix(base, HOLDS.mag, S(0.02, 0.18, t)); h = mix(h, away, off); h = mix(h, HOLDS.bolt, S(0.68, 0.78, t)); return mix(h, base, S(0.9, 1, t));
}

/** Somebody else, a tenth of a second in the past so that they move smoothly. */
export class Remote {
  readonly group = new THREE.Group(); private past: Pose[] = []; private ticks: number[] = []; now: Pose | null = null; figure: Figure | null = null; gun: Gun | null = null; stride = 0; name = "";
  constructor(readonly id: number, public who: Who | null) { this.group.visible = false; }
  push(tick: number, p: Pose): void { if (tick <= (this.ticks.at(-1) ?? -1)) return; this.ticks.push(tick); this.past.push(p); if (this.past.length > 20) { this.past.shift(); this.ticks.shift(); } }
  /** The pose at a moment, between two that were sent, or carried on a little when nothing came. */
  sample(tick: number): Pose | null {
    const n = this.ticks.length; if (!n) return null; let i = n - 1; while (i > 0 && this.ticks[i]! > tick) i--; const a = this.past[i]!, b = this.past[i + 1]; if (!b) { const over = Math.min(6, Math.max(0, tick - this.ticks[i]!)) / 30; return (this.now = { ...a, x: a.x + a.vx * over, y: a.flags & POSE.ground ? a.y : a.y + a.vy * over, z: a.z + a.vz * over }); }
    const f = Math.max(0, Math.min(1, (tick - this.ticks[i]!) / (this.ticks[i + 1]! - this.ticks[i]!))), m = (x: number, y: number): number => x + (y - x) * f; let dy = b.yaw - a.yaw; if (dy > Math.PI) dy -= 2 * Math.PI; if (dy < -Math.PI) dy += 2 * Math.PI; return (this.now = { ...(f < 0.5 ? a : b), x: m(a.x, b.x), y: m(a.y, b.y), z: m(a.z, b.z), yaw: a.yaw + dy * f, pitch: m(a.pitch, b.pitch), vx: m(a.vx, b.vx), vy: m(a.vy, b.vy), vz: m(a.vz, b.vz), crouch: m(a.crouch, b.crouch), lean: m(a.lean, b.lean), ads: m(a.ads, b.ads) });
  }
}
const DROPT = new THREE.Vector3(0.62, 0.05, 0.25), DROPQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.7, Math.PI / 2, "YXZ"));
export class People {
  readonly group = new THREE.Group(); readonly all = new Map<number, Remote>(); readonly down = new Set<number>(); readonly clothes = new Wardrobe(); private fallen: { r: Remote; p: Pose; t: number }[] = []; private n = 0;
  constructor(readonly armoury: Armoury) { this.group.name = "people"; this.group.userData.world = true; }
  async load(): Promise<void> { await this.clothes.load(); for (const r of this.all.values()) this.fit(r); }
  who(add: Who[], gone: number[]): void { for (const w of add) { let r = this.all.get(w.id); if (!r) { r = new Remote(w.id, w); this.all.set(w.id, r); this.group.add(r.group); } r.who = w; r.name = w.name; this.fit(r); } for (const id of gone) { const r = this.all.get(id); if (!r) continue; this.all.delete(id); this.down.delete(id); if (r.now && r.figure && this.fell.delete(id)) this.fallen.push({ r, p: { ...r.now, vx: 0, vz: 0 }, t: 0 }); else this.group.remove(r.group); } }
  /** Known to be dead: when they leave the world their body stays a while. */
  readonly fell = new Set<number>();
  hit(id: number, down: boolean): void { this.all.get(id)?.figure?.hit(); if (down) this.fell.add(id); }
  private fit(r: Remote): void {
    const w = r.who, l = this.clothes.skins; if (!w || !l.length) return; if (!r.figure) { let h = 7; for (const c of w.serial) h = hash2(h, c.charCodeAt(0), 3); r.figure = new Figure(l[h % l.length]!, h >>> 8); r.group.add(r.figure.inner); } if (r.gun) r.group.remove(r.gun.group); r.gun = this.armoury.build(w.fit); r.group.add(r.gun.group); r.figure.wear(r.gun);
  }
  snap(tick: number, poses: Pose[]): void { for (const p of poses) this.all.get(p.id)?.push(tick, p); }
  update(dt: number, tick: number, eye: THREE.Vector3): void {
    this.n++; for (const r of this.all.values()) { const p = r.sample(tick); if (!p) continue; r.group.visible = true; r.group.position.set(p.x, p.y, p.z); r.group.rotation.y = p.yaw; r.group.updateWorldMatrix(true, false); const far = Math.hypot(p.x - eye.x, p.z - eye.z); if (r.figure && (far < 60 || (this.n + r.id) % 3 === 0)) r.figure.update(far < 60 ? dt : dt * 3, p); }
    this.fallen = this.fallen.filter((f) => { f.t += dt; f.r.figure!.update(dt, f.p, true); if (f.t > 26) f.r.group.position.y -= dt * 0.12; if (f.t < 34) return true; this.group.remove(f.r.group); return false; });
  }
  clear(): void { this.who([], [...this.all.keys()]); }
}
