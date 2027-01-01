import * as THREE from "three";
import { chassisOf } from "./vehicles";
import { FL, POWER_HEX, WP, WEAPONS, bodyJoints, clamp, lerp, rideOf, wrapAngle, type EntitySample, type Joints, type Ladder, type WorldPhysics } from "@winkit/shared";
import { ANKLE, B, BONES, FORE, HIP, REST, SHIN, SHOULDER, THIGH, UPPER, VARIANTS, WRIST, buildBody, buildPlates, variantOf } from "./body";
import { FALL_TIME, fallAt, fallen } from "./fall";
import { weld } from "./flesh";
import { Gait } from "./gait";
import { POSES, crownSize } from "../looks";
import { REACH_OFF, edgeAhead, grasp, groundUnder, handApart, ladderHere, ladderYaw, onRungs, oneHanded, rung, slidingDown, type Edge } from "../footholds";
import { Kit, kitMaterial, setSkin } from "./kit";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { HOLDS, addWorldWeapon } from "./weapons";

const HEAVY = 100, FAR = 1000, SORT = 10000, FITS = 100000, /** Joined bodies kept for guns with parts on. */ MOST_FITTED = 96; let plates: THREE.BufferGeometry | null = null;
const v = () => new THREE.Vector3();
const t1 = v(), t2 = v(), t3 = v(), qa = new THREE.Quaternion(), ma = new THREE.Matrix4();

let near: THREE.BufferGeometry[] = [], far: THREE.BufferGeometry[] = [], arms: THREE.BufferGeometry[] = []; const joined = new Map<number, THREE.BufferGeometry>();
/** Bodies are built once and shared; joined with what a soldier carries, each is a single draw call. */
export function warmSoldiers(pbr: boolean): void { if (near.length) return; const all = (detail: boolean): THREE.BufferGeometry[] => Array.from({ length: VARIANTS }, (_, i) => weld(buildBody(detail, i))); far = all(false); near = pbr ? all(true) : far; arms = WEAPONS.map((_, i) => arm(i, 0)); }
function arm(weapon: number, fit: number): THREE.BufferGeometry { const k = new Kit(); k.bone = B.gun; addWorldWeapon(k, weapon, fit); return weld(k.build()); }
/** Lets go of the oldest body with a fitted gun. Should somebody still wear it, three.js just uploads it again. */
function forget(): void { const old = [...joined.keys()].filter((k) => k >= FITS); if (old.length > MOST_FITTED) { joined.get(old[0]!)!.dispose(); joined.delete(old[0]!); } }
function outfit(weapon: number, heavy: boolean, plain: boolean, variant: number, fit: number): THREE.BufferGeometry { const key = weapon + (heavy ? HEAVY : 0) + (plain ? FAR : 0) + variant * SORT + fit * FITS; let g = joined.get(key); if (!g) { joined.set(key, (g = mergeGeometries([(plain ? far : near)[variant]!, fit ? arm(weapon, fit) : arms[weapon] ?? arms[0]!, ...(heavy ? [(plates ??= weld(buildPlates()))] : [])]))); if (fit) forget(); } return g; }
/** Every point is drawn where it is on a standing body, so each bone first takes its own joint to the middle. */
const FROM_REST = REST.map(([x, y, z]) => new THREE.Matrix4().makeTranslation(-x, -y, -z));
/** Weapons whose second hand holds something upright, or nothing. Every other one lies in it along the barrel. */
const THROWN: ReadonlySet<number> = new Set([WP.tomahawk, WP.stars]);
const UPRIGHT: ReadonlySet<number> = new Set([WP.bow, WP.pistol, WP.revolver, WP.knife, WP.tomahawk, WP.stars, WP.smoker]);
/** Metres at which the plain body takes over, and at which the detailed one comes back: apart, so that nobody flickers between them. */
const PLAIN_AT = 34, SHARP_AT = 28;
/** Middle and reach of a body, standing. Only for sorting; without it three.js walks through every point of the body on the very frame somebody appears. */
const MIDDLE = new THREE.Vector3(0, 0.95, 0), REACH = 1.2;

/** A remote player's body. All motion is procedural and derived from replicated state. */
export class Soldier {
  readonly root = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  readonly bones: THREE.Bone[] = [];
  readonly muzzle = v();
  private glow: THREE.Mesh; private heavy = false;
  private light: { value: number };
  private j: Joints = { hip: 0.95, hipZ: 0, chest: 1.2, neck: 1.5, head: 1.66, headZ: 0 };
  private gait = new Gait(); private t = 0; private look = NaN; private pushX = 0; private pushZ = 0; private wasX = 0; private wasZ = 0; private dip = 0; private dipV = 0; private falling = 0; private speed = 0; private dirX = 0; private dirZ = 0; private legYaw = 0; private reload = 0; private kick = 0; private flinch = 0; private air = 0; private run = 0; private aim = 0; private slide = 0; private dive = 0;
  private ly = NaN; private vy = 0;
  /** What they hold on to, how firmly, and how far the ground is from level under each foot and the hips. */
  private ladder: Ladder | null = null; private grip = 0; private rate = 0; private edge: Edge | null = null; private over = false; private hang = 0; private single = false; private under = [0, 0]; private sink = 0;
  private lx = NaN; private lz = 0;
  /** Seconds since death, or -1. */
  dead = -1; private fallX = 0; private fallZ = 1; private twist = 0;

  constructor(pbr: boolean, private weapon = 0) {
    warmSoldiers(pbr);
    const mat = kitMaterial(pbr); this.light = mat.userData.light as { value: number };
    this.mesh = new THREE.SkinnedMesh(outfit(weapon, false, false, 0, 0), mat);
    for (let i = 0; i < BONES; i++) { const b = new THREE.Bone(); this.bones.push(b); this.root.add(b); }
    this.root.add(this.mesh);
    this.mesh.bind(new THREE.Skeleton(this.bones, FROM_REST.map((m) => m.clone())), new THREE.Matrix4());
    this.mesh.castShadow = this.mesh.receiveShadow = true; this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.boundingSphere = new THREE.Sphere(MIDDLE.clone(), REACH);
    this.glow = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 1.9, 16, 1, true), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    this.glow.position.y = 0.95; this.root.add(this.glow);
  }
  /** Outfit and crown geometry are shared. The glow and skeleton belong to one actor. */
  dispose(): void {
    this.root.removeFromParent();
    this.mesh.skeleton.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.glow.geometry.dispose();
    (this.glow.material as THREE.Material).dispose();
  }
  private fit = 0;
  setWeapon(weapon: number, heavy = false, fit = 0): void { if (weapon === this.weapon && heavy === this.heavy && fit === this.fit) return; this.weapon = weapon; this.fit = fit; this.heavy = heavy; this.dress(); }
  private plain = false;
  private dress(): void { this.mesh.geometry = outfit(this.weapon, this.heavy, this.plain, this.variant, this.fit); }
  /** Which of the bodies they have; follows from who they are. */
  private variant = 0;
  /** `metres` as they look through the scope: somebody zoomed in on is near. */
  setDistance(metres: number): void { const plain = metres > (this.plain ? SHARP_AT : PLAIN_AT); if (plain !== this.plain) { this.plain = plain; this.dress(); } }
  /** Gold on the head of whoever won the last match. */
  private crown: THREE.Mesh | null = null;
  private skin = 0;
  setSkin(i: number): void { if (i === this.skin) return; this.skin = i; setSkin(this.mesh.material as THREE.Material, i); }
  /** After `update`: a victory pose, `t` seconds in. */
  strike(pose: number, t: number): void { const p = (POSES[pose] ?? POSES[0]!)(t), r = this.root; r.position.y += p.lift; r.rotation.set(p.tip, r.rotation.y + p.turn, 0, "YXZ"); }
  /** Grows with every win. */
  setCrown(on: boolean, wins = 0): void { this.crown?.scale.setScalar(crownSize(wins)); if (on === !!this.crown) return; if (!on) { this.crown!.removeFromParent(); this.crown = null; return; } this.crown = new THREE.Mesh((crownShape ??= buildCrown()), CROWN_GOLD); this.crown.scale.setScalar(crownSize(wins)); this.crown.position.set(0, 0.135, 0.005); this.bones[B.head]!.add(this.crown); }
  setAmbient(a: number) { this.light.value = a; }
  fire() { this.kick = 1; }
  hit() { this.flinch = 1; }
  die(dx: number, dz: number) { if (this.dead < 0) { this.dead = 0; const l = Math.hypot(dx, dz) || 1; this.fallX = dx / l; this.fallZ = dz / l; this.twist = Math.sin(dx * 31 + dz * 17); } }
  revive() { this.dead = -1; this.lx = this.ly = this.look = NaN; this.vy = 0; this.dip = this.dipV = 0; this.root.rotation.set(0, 0, 0); }

  private limb(upper: number, lower: number, a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3): THREE.Vector3 {
    // Two-bone IK: place the joint between `a` and `target`, bent toward `pole`.
    const d = t1.subVectors(target, a); let len = d.length() || 1e-3; const max = l1 + l2 - 0.002;
    if (len > max) { target.copy(a).addScaledVector(d, max / len); len = max; }
    d.subVectors(target, a).normalize();
    const x = clamp((l1 * l1 - l2 * l2 + len * len) / (2 * len), -l1, l1), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const p = t2.copy(pole).addScaledVector(d, -pole.dot(d)).normalize(), mid = t3.copy(a).addScaledVector(d, x).addScaledVector(p, h);
    this.segment(upper, a, mid, p); this.segment(lower, mid, target, p); // The way it bends is the front of both, whichever way `pole` leans
    return target;
  }
  /** An arm whose hand closes round `axis` at `grip`, thumb towards its end; the wrist follows from where the arm comes from. Moves `grip` if it is out of reach. */
  private reach(side: number, from: THREE.Vector3, grip: THREE.Vector3, axis: THREE.Vector3, pole: THREE.Vector3): void {
    const y = hy.copy(axis).normalize(), z = hz.copy(from).addScaledVector(pole, 0.22).sub(grip); z.addScaledVector(y, -z.dot(y)).normalize(); const x = hx.crossVectors(y, z), hand = this.bones[side < 0 ? B.handL : B.handR]!;
    hand.quaternion.setFromRotationMatrix(ma.makeBasis(x, y, z)); const wrist = hw.copy(grip).addScaledVector(x, WRIST[0] * side).addScaledVector(y, WRIST[1]).addScaledVector(z, WRIST[2]);
    this.limb(side < 0 ? B.armUL : B.armUR, side < 0 ? B.armLL : B.armLR, from, wrist, UPPER, FORE, pole); hand.position.copy(wrist);
  }
  private segment(bone: number, a: THREE.Vector3, b: THREE.Vector3, front: THREE.Vector3) {
    const y = ax.subVectors(a, b).normalize(), z = az.copy(front).negate().addScaledVector(y, front.dot(y)).normalize(), x = ay.crossVectors(y, z);
    this.bones[bone]!.position.copy(a); this.bones[bone]!.quaternion.setFromRotationMatrix(ma.makeBasis(x, y, z));
  }

  /** Free fall: flat on the air with everything spread, or head first with the arms back. `k` blends it in. */
  private soar(e: EntitySample, J: Joints, k: number): void {
    const t = performance.now() / 1000 + e.id, head = clamp(-e.pitch / 1.2, 0, 1), shake = Math.sin(t * 23) * 0.02 + Math.sin(t * 37) * 0.012, cb = this.bones[B.chest]!, hb = this.bones[B.hips]!, gb = this.bones[B.gun]!, tilt = -(Math.PI / 2 - 0.12 + head * PLUNGE) * k;
    this.root.rotation.set(tilt, e.yaw, Math.sin(t * 1.3) * 0.1 * (1 - head), "YXZ"); this.root.position.add(h1.set(0, -J.hip * e.size, 0).applyEuler(this.root.rotation)); this.root.position.y += J.hip * e.size;
    this.bones[B.head]!.rotation.set(0.85 * (1 - head * 0.5), 0, 0); cb.rotation.set(0.16, 0, 0); hb.rotation.set(-0.1, 0, 0); gb.position.set(0.02, J.chest + 0.02, 0.24); gb.rotation.set(1.25, Math.PI / 2, 0); // Slung across the back
    for (const s of [-1, 1]) {
      const sh = sv.set(s * SHOULDER[0], SHOULDER[1], 0).applyQuaternion(cb.quaternion).add(cb.position), hand = h1.set(s * lerp(0.62, 0.34, head), J.neck + lerp(0.2, -0.52, head) + shake * s, lerp(0.16, 0.26, head) + shake); this.reach(s, sh, hand, ha.set(-s * 0.35, 1, 0.1), pv.set(s * 0.7, -0.5, 0.5).normalize());
      const hip = sv.set(s * HIP[0], HIP[1], 0).applyQuaternion(hb.quaternion).add(hb.position), foot = h1.set(s * lerp(0.4, 0.13, head) + shake, lerp(0.28, 0.1, head), lerp(0.34, 0.08, head) - shake * s), F = this.limb(s < 0 ? B.thighL : B.thighR, s < 0 ? B.shinL : B.shinR, hip, foot, THIGH, SHIN, pv.set(s * 0.3, 0, -1).normalize());
      const fb = this.bones[s < 0 ? B.footL : B.footR]!; fb.position.copy(F); fb.rotation.set(-0.9, 0, 0);
    }
  }
  /** Hanging under a parachute: hands on the risers, legs loose and trailing a little. `k` is how far they have come upright out of the fall. */ private hung = 0;
  private dangle(e: EntitySample, J: Joints, k: number): void {
    const t = performance.now() / 1000 + e.id, swing = Math.sin(t * 1.25) * 0.05, cb = this.bones[B.chest]!, hb = this.bones[B.hips]!, gb = this.bones[B.gun]!;
    this.root.rotation.x = lerp(this.root.rotation.x, 0.1 + swing, k); cb.rotation.set(0.06, 0, 0); hb.rotation.set(0.1, 0, 0); gb.position.set(0.02, J.chest + 0.02, 0.24); gb.rotation.set(1.25, Math.PI / 2, 0);
    for (const s of [-1, 1]) {
      const sh = sv.set(s * SHOULDER[0], SHOULDER[1], 0).applyQuaternion(cb.quaternion).add(cb.position), hand = h1.set(s * 0.24, J.neck + lerp(0.1, 0.36, k), -0.1); this.reach(s, sh, hand, ha.set(-s * 0.2, 0.2, -1), pv.set(s, -0.3, 0.2).normalize());
      const hip = sv.set(s * HIP[0], HIP[1], 0).applyQuaternion(hb.quaternion).add(hb.position), foot = h1.set(s * 0.13, 0.14 + (s > 0 ? 0.07 : 0), 0.1 + swing * s + (s > 0 ? 0.1 : 0)), F = this.limb(s < 0 ? B.thighL : B.thighR, s < 0 ? B.shinL : B.shinR, hip, foot, THIGH, SHIN, pv.set(s * 0.15, 0, -1).normalize());
      const fb = this.bones[s < 0 ? B.footL : B.footR]!; fb.position.copy(F); fb.rotation.set(-0.5, 0, 0);
    }
  }

  /** A point of the world in body space. */
  private local(p: THREE.Vector3, e: EntitySample): THREE.Vector3 { const s = Math.sin(e.yaw), c = Math.cos(e.yaw), x = p.x - e.x, z = p.z - e.z; return p.set(x * c - z * s, p.y - e.y, x * s + z * c).divideScalar(e.size); }
  /** Finds the ladder they are on and the edge they climb over. */
  private holds(e: EntitySample, w: WorldPhysics | null, dt: number, vx: number, vz: number): void {
    const on = (e.flags & FL.climb) !== 0, over = (e.flags & FL.mantle) !== 0, k = 1 - Math.exp(-14 * dt);
    if (on && w) this.ladder = ladderHere(w.ladders, e.x, e.y, e.z) ?? this.ladder;
    this.grip += (Number(on && !!this.ladder) - this.grip) * k; if (this.grip < 0.01 && !on) this.ladder = null;
    if (over && !this.over && w) { const v = Math.hypot(vx, vz), run = v > 1, ax = run ? vx / v : -Math.sin(e.yaw), az = run ? vz / v : -Math.cos(e.yaw); this.edge = edgeAhead(w, e.x, e.y, e.z, ax, az); this.single = !!this.edge && oneHanded(this.edge, v); }
    this.over = over; this.hang += ((over && this.edge ? grasp(this.edge, e.x, e.z) : 0) - this.hang) * (1 - Math.exp(-22 * dt)); if (!over && this.hang < 0.01) this.edge = null;
  }
  /** Where a hand is on the edge they climb over, in body space. */
  private onEdge(e: EntitySample, g: Edge, side: number, out: THREE.Vector3): THREE.Vector3 { return this.local(out.set(g.x + g.ax * 0.05 - g.az * side * 0.22, g.y + 0.035, g.z + g.az * 0.05 + g.ax * side * 0.22), e); }
  /** Where a hand or foot is on the ladder, in body space. */
  private onLadder(e: EntitySample, l: Ladder, foot: boolean, side: number, out: THREE.Vector3): THREE.Vector3 {
    const h = rung(l, e.y, foot, side > 0), slide = slidingDown(this.rate), y = lerp(h.y, e.y + (foot ? 0.3 : 1.45 + side * 0.08) * e.size, slide), n = (foot ? 0.04 : 0) + h.off * REACH_OFF * (1 - slide);
    onRungs(l, side * (foot ? lerp(0.13, 0.26, slide) : handApart(slide)), y + (foot ? ANKLE * 0.7 : 0), out); out.x += l.nx * n; out.z += l.nz * n;
    if (foot) { out.x += l.nx * 0.05; out.z += l.nz * 0.05; } return this.local(out, e);
  }

  /** Death: from the pose they were shot in to the ground along the shot. No input can bring it back. */
  private collapse(dt: number, hip: number, cosY: number, sinY: number): void {
    this.dead = Math.min(this.dead + dt, FALL_TIME * 3); const F = fallAt(this.dead, this.fallX * cosY - this.fallZ * sinY, this.fallX * sinY + this.fallZ * cosY, hip, this.twist, this.fallen);
    const [hb, cb, nb, gb] = [this.bones[B.hips]!, this.bones[B.chest]!, this.bones[B.head]!, this.bones[B.gun]!];
    for (const [b, at, turn] of [[hb, F.hips, F.turn], [cb, F.chest, F.turn], [nb, F.head, F.neck]] as const) { b.position.lerp(at, F.k); b.quaternion.slerp(turn, F.k); }
    for (const i of [0, 1] as const) {
      const s = i ? 1 : -1, arm = sv.set(s * SHOULDER[0], SHOULDER[1], 0).applyQuaternion(cb.quaternion).add(cb.position), hand = this.bones[i ? B.handR : B.handL]!, held = h1.copy(hand.position).lerp(F.hands[i], F.arms);
      this.reach(s, arm, held, ha.set(0, 1, 0).applyQuaternion(hand.quaternion).lerp(h2.set(-s, 0.3, -0.5).applyQuaternion(F.turn), F.arms), pv.set(s * 0.7, -0.35, 0.4).applyQuaternion(F.turn).setY(0.15).normalize());
      const fb = this.bones[i ? B.footR : B.footL]!, joint = sv.set(s * HIP[0], HIP[1], 0).applyQuaternion(hb.quaternion).add(hb.position), knee = pv.set(s * lerp(0.15, 0.8, F.legs), 0, -1).applyQuaternion(F.turn); knee.y = Math.max(knee.y, 0.1 * F.legs);
      fb.position.copy(this.limb(i ? B.thighR : B.thighL, i ? B.shinR : B.shinL, joint, h1.copy(fb.position).lerp(F.feet[i], F.legs), THIGH, SHIN, knee.normalize())); fb.quaternion.slerp(F.toes[i], F.legs);
    }
    // The weapon falls out of their hands
    const t = this.dead, drop = Math.min(1, t / 0.45); gb.position.x += 0.3 * drop * Math.sign(this.twist || 1); gb.position.z -= 0.12 * drop; gb.position.y = Math.max(0.035, gb.position.y - 0.5 * t - 4.9 * t * t); gb.quaternion.slerp(qb.setFromEuler(ge.set(0, 0.8 + this.twist, Math.PI / 2, "YXZ")), drop * drop);
  }
  private fallen = fallen(); private back = false;

  /** `carried` is the speed of the floor they stand on, which their legs have no part in. `ground` is what they can hold on to and step on. */
  update(e: EntitySample, dt: number, carried: { x: number; z: number } | null = null, ground: WorldPhysics | null = null) {
    if (this.variant !== variantOf(e.id)) { this.variant = variantOf(e.id); this.dress(); } this.setWeapon(e.weapon, (e.flags & FL.juggernaut) !== 0, e.fit ?? 0); const H = HOLDS[e.weapon] ?? HOLDS[0]!, big = e.size, f = e.flags, sinY = Math.sin(e.yaw), cosY = Math.cos(e.yaw);
    const seat = rideOf(f), glow = f & FL.shield ? POWER_HEX[3]! : f & FL.mega ? POWER_HEX[2]! : f & FL.flash ? POWER_HEX[1]! : 0;
    const gm = this.glow.material as THREE.MeshBasicMaterial; gm.color.setHex(glow || 0xffffff); gm.opacity = glow ? 0.28 : 0; this.glow.scale.setScalar(e.size); this.glow.position.y = 0.95 * e.size;
    if (Number.isNaN(this.lx)) { this.lx = e.x; this.lz = e.z; this.speed = 0; }
    const inv = 1 / (Math.max(dt, 1e-3) * big);
    let vx = (e.x - this.lx) * inv - (carried?.x ?? 0), vz = (e.z - this.lz) * inv - (carried?.z ?? 0); this.lx = e.x; this.lz = e.z;
    if (Number.isNaN(this.ly)) this.ly = e.y; this.rate += ((e.y - this.ly) / Math.max(dt, 1e-3) - this.rate) * (1 - Math.exp(-14 * dt)); this.vy += (clamp((e.y - this.ly) * inv / 5, -1, 1) - this.vy) * (1 - Math.exp(-12 * dt)); this.ly = e.y;
    const sp = Math.hypot(vx, vz); const diving = (f & FL.dive) !== 0; if (sp > 34 || seat || diving) { vx = vz = 0; }
    const ease = (r: number) => 1 - Math.exp(-r * dt); this.holds(e, ground, dt, vx, vz);
    const ladder = this.dead < 0 ? this.ladder : null, grip = ladder ? this.grip : 0, edge = this.dead < 0 ? this.edge : null, hang = edge ? this.hang : 0;
    /** How far the body turns from where they look, towards what they hold on to. */
    const facing = ladder ? wrapAngle(ladderYaw(ladder) - e.yaw) : edge ? wrapAngle(Math.atan2(-edge.ax, -edge.az) - e.yaw) : 0;
    // Velocity in body space, smoothed
    this.dirX += (vx * cosY - vz * sinY - this.dirX) * ease(14); this.dirZ += (vx * sinY + vz * cosY - this.dirZ) * ease(14);
    this.speed = Math.hypot(this.dirX, this.dirZ);
    this.kick *= Math.exp(-18 * dt); this.flinch *= Math.exp(-9 * dt);
    const toward = (n: number, on: boolean | number, r: number) => n + (Number(on) - n) * ease(r);
    this.reload = toward(this.reload, f & FL.reload ? 1 : 0, 9); this.air = toward(this.air, !(f & (FL.grounded | FL.climb | FL.mantle)), 12);
    this.run = toward(this.run, f & FL.sprint ? 1 : 0, 10); this.aim = toward(this.aim, f & FL.ads ? 1 : 0, 14); this.slide = toward(this.slide, f & FL.slide ? 1 : 0, 14); this.dive = diving ? toward(this.dive, 1, 4) : 0; this.hung = f & FL.chute ? toward(this.hung, 1, 6) : 0;

    const J = bodyJoints(e, this.j), m = Math.min(1, this.speed / 1.2), limp = f & FL.limp ? 1 : 0;
    const turned = Number.isNaN(this.look) ? 0 : wrapAngle(e.yaw - this.look); this.look = e.yaw; this.t += dt; const now = this.t + e.id * 2.4, seen = this.dead < 0;
    // Pushing off and stopping: the body leans into it
    this.pushX = toward(this.pushX, clamp((this.dirX - this.wasX) / Math.max(dt, 1e-3) / 45, -1, 1), 9); this.pushZ = toward(this.pushZ, clamp((this.dirZ - this.wasZ) / Math.max(dt, 1e-3) / 45, -1, 1), 9); this.wasX = this.dirX; this.wasZ = this.dirZ;
    // Hips turn part-way toward travel so strafing does not look like skating.
    this.back = this.dirZ > this.speed * (this.back ? 0.08 : 0.3) && this.speed > 0.4; const back = this.back ? -1 : 1;
    const travel = this.speed > 0.4 ? wrapAngle(Math.atan2(-this.dirX * back, -this.dirZ * back)) : 0;
    this.legYaw += wrapAngle((ladder && f & FL.climb ? facing : edge && this.over ? clamp(facing, -1.4, 1.4) : clamp(travel, -1.3, 1.3) * 0.72) - this.legYaw) * ease(ladder || edge ? 16 : 9); if (!ladder && !edge && seen) this.legYaw = clamp(this.legYaw - turned * 0.75, -1.2, 1.2); // The feet follow a turn, they do not lead it
    const crouch = clamp((0.95 - J.hip) / 0.43, 0, 1), low = clamp((0.5 - J.hip) / 0.22, 0, 1);
    const loose = !(f & FL.grounded) || seat > 0 || diving || !!ladder || !!edge || (f & (FL.slide | FL.mantle)) !== 0, gait = this.gait;
    if (seen) gait.update({ x: e.x, z: e.z, yaw: e.yaw, hips: e.yaw + this.legYaw, size: big, vx: this.dirX * cosY + this.dirZ * sinY, vz: this.dirZ * cosY - this.dirX * sinY, carryX: carried?.x ?? 0, carryZ: carried?.z ?? 0, crouch, limp: limp > 0, loose }, dt);
    const w = gait.phase * Math.PI * 2, lead = gait.lead(), weight = gait.weight(this.speed), bob = gait.bounce(this.speed) * (0.024 + this.run * 0.012) * (1 - crouch * 0.6) - 0.022 * m - limp * Math.max(0, -weight) * 0.07;
    // Landing: the knees give and push back up
    if (this.air > 0.3 && !loose && this.falling < -2) this.dipV = Math.max(-1.7, this.falling * 0.2); this.falling = loose ? Math.min(0, this.rate) : 0;
    this.dipV += (-this.dip * 190 - this.dipV * 21) * Math.min(dt, 0.03); this.dip = clamp(this.dip + this.dipV * Math.min(dt, 0.03), -0.14, 0.02);
    // Standing still: weight moves from one leg to the other and the chest breathes
    const calm = (1 - m) * (1 - crouch * 0.7) * (loose ? 0 : 1), shift = Math.sin(now * 0.55 + Math.sin(now * 0.23) * 1.4) * calm, breath = Math.sin(now * (1.7 + this.run)) * (seen ? 1 : 0);

    this.root.position.set(e.x, e.y, e.z); this.root.scale.setScalar(big); this.root.rotation.set(0, e.yaw, 0);
    const hy = J.hip + bob + this.sink + this.dip - Math.abs(shift) * 0.008, hip = hv.set(shift * -0.028 - weight * 0.018 * m, hy, J.hipZ + this.run * 0.02);
    const lean = -this.run * 0.24 - m * 0.05 - (this.dirZ < 0 ? Math.min(0.09, this.speed * 0.017) : 0) + this.pushZ * 0.09 + this.dip * 0.9 + this.slide * 0.3, pitch = clamp(e.pitch, -1.2, 1.2);

    const hb = this.bones[B.hips]!; hb.position.copy(hip); hb.rotation.set(lean * 0.4, this.legYaw - lead * (0.1 + this.run * 0.1), shift * 0.05 - weight * 0.045 - this.pushX * 0.04);
    // Chest sits between hip and neck; the head and chest match the hitbox joints.
    const cb = this.bones[B.chest]!; cb.position.set(hip.x * 0.3, J.neck - RISE + low * 0.045 + bob * 0.6 + this.sink * 0.15 + this.dip * 0.45 + breath * 0.0025, J.hipZ * 0.35 + lean * 0.12 - this.run * 0.05 - low * 0.02);
    cb.rotation.set(lean + pitch * 0.32 + this.flinch * 0.16 - Math.atan2(J.hipZ, 0.6) * 0.8 + breath * 0.011, this.legYaw * 0.25 - 0.12 + lead * (0.06 + 0.13 * this.run), shift * -0.035 + weight * 0.02 - this.pushX * 0.07); // Bent at the waist, spine still attached
    if (grip > 0) { // Turned to the ladder and leaning in, the hips swaying over the foot that holds
      const sway = Math.sin((e.y / 0.8) * Math.PI * 2) * 0.035 * grip, s = Math.sin(this.legYaw), c = Math.cos(this.legYaw); cb.rotation.set(lerp(cb.rotation.x, -0.14, grip), lerp(cb.rotation.y, this.legYaw, grip), lerp(cb.rotation.z, sway * 2, grip), "YXZ");
      cb.position.x += (-s * 0.1 + c * sway * 0.4) * grip; cb.position.z += (-c * 0.1 - s * sway * 0.4) * grip; hip.x += (-s * 0.03 + c * sway) * grip; hip.z += (-c * 0.03 - s * sway) * grip; hb.position.copy(hip); hb.rotation.set(-0.05, this.legYaw, -sway * 1.6, "YXZ");
    } else { cb.rotation.order = hb.rotation.order = "XYZ"; }
    const nb = this.bones[B.head]!; nb.position.set(-this.pushX * 0.01, J.head + bob * 0.6 + this.dip * 0.35 + breath * 0.0015, J.headZ - this.run * 0.09 - lean * 0.1);
    nb.rotation.set(pitch * 0.85 + this.flinch * 0.2, wrapAngle(this.legYaw - clamp(this.legYaw, -NECK, NECK)) * grip, -this.aim * 0.1, "YXZ"); nb.position.x += cb.position.x * lerp(0.5, 1, grip); nb.position.z += (cb.position.z - J.headZ) * 0.6 * grip;

    // ---- Rifle, in body space
    const gb = this.bones[B.gun]!, sh = J.neck - 0.1 + bob * 0.6 + this.dip * 0.45 + breath * 0.003, k = this.kick * 0.035;
    const aimed = 1 - this.run * (1 - this.aim);
    const gx = lerp(0.02, 0.085, 1 - this.aim * 0.55) + H.shift[0], gy = H.shift[1] + sh + lerp(-0.13, -0.005, this.aim) - (1 - aimed) * 0.14 - this.reload * 0.05, gz = H.shift[2] - 0.25 + k + (1 - aimed) * 0.04;
    ge.set(pitch * aimed + (1 - aimed) * -0.35 + this.reload * 0.28 + this.kick * (THROWN.has(e.weapon) ? -1.7 : 0.03), (1 - aimed) * (0.95 + Math.sin(w) * 0.16) + this.reload * 0.2, this.reload * -0.35 + (1 - aimed) * Math.sin(w) * 0.1, "YXZ");
    // Swing the weapon about the shoulder as the view pitches.
    gb.position.set(gx, gy + Math.sin(pitch) * 0.26 * aimed, gz * lerp(1, Math.cos(pitch), aimed)); gb.quaternion.setFromEuler(ge);
    if (grip > 0.02) { gb.position.lerp(h2.set(0.05, sh - 0.12, 0.24).applyAxisAngle(Y, this.legYaw), grip); gb.quaternion.slerp(qb.setFromEuler(ge.set(0.4, 0.3, 1.2, "XYZ")).premultiply(qa.setFromAxisAngle(Y, this.legYaw)), grip); } // Slung across the back

    // ---- Arms reach for the weapon (or the rungs)
    const sR = sv.set(SHOULDER[0], SHOULDER[1], -0.018 * aimed).applyQuaternion(cb.quaternion).add(cb.position), handR = h1.copy(H.grip).applyQuaternion(gb.quaternion).add(gb.position);
    const elbowR = pv.set(0.5, -1, 0.3).normalize(), axisR = ha.set(0, 0.95, -0.3).applyQuaternion(gb.quaternion);
    if (ladder) handR.lerp(this.onLadder(e, ladder, false, 1, h2), grip); if (edge && !this.single) handR.lerp(this.onEdge(e, edge, 1, h2), hang); if (ladder || edge) { elbowR.applyAxisAngle(Y, this.legYaw); axisR.lerp(h2.set(-1, 0, 0).applyAxisAngle(Y, this.legYaw), this.single ? grip : Math.max(grip, hang)); }
    const wheel = seat > 0 && this.dead < 0 && !(f & FL.ads) ? chassisOf(seat).seat.hand : null; gb.scale.setScalar(wheel ? 0.001 : 1); // Both hands are on the wheel, and the gun is put away, unless they aim
    if (wheel) { handR.set(wheel[0], wheel[1], wheel[2]); axisR.set(0.2, 1, 0.2).normalize(); }
    this.reach(1, sR, handR, axisR, elbowR);
    const sL = sv.set(-SHOULDER[0], SHOULDER[1], -0.03 * aimed).applyQuaternion(cb.quaternion).add(cb.position), handL = h1.copy(H.guard).applyQuaternion(gb.quaternion).add(gb.position), axisL = (UPRIGHT.has(e.weapon) ? ha.set(0, 0.95, -0.3) : ha.set(0, 0.12, -1)).applyQuaternion(gb.quaternion);
    if (this.reload > 0.02) { // Hand travels magazine well <-> pouch
      const c = Math.sin(this.t * 3.85) * 0.5 + 0.5; h2.copy(H.mag).applyQuaternion(gb.quaternion).add(gb.position).lerp(h3.set(-0.1, J.chest - 0.1, -0.2), c); handL.lerp(h2, this.reload); axisL.lerp(h2.set(0, 0.95, -0.3).applyQuaternion(gb.quaternion), this.reload);
    }
    if (THROWN.has(e.weapon)) { handL.set(-0.25, J.hip + 0.1 + bob + Math.abs(lead) * 0.05 * m, -0.24 + lead * (0.16 + this.run * 0.12)); axisL.set(0.25, 0.45, -1); } // The free arm swings against the leg
    if (ladder) handL.lerp(this.onLadder(e, ladder, false, -1, h2), grip); if (edge) handL.lerp(this.onEdge(e, edge, -1, h2), hang);
    const elbowL = (THROWN.has(e.weapon) ? pv.set(-0.2, -0.5, 1) : pv.set(-0.5, -1, 0.15)).normalize(); if (ladder || edge) { elbowL.applyAxisAngle(Y, this.legYaw); axisL.lerp(h2.set(1, 0, 0).applyAxisAngle(Y, this.legYaw), Math.max(grip, hang)); }
    if (wheel) { handL.set(-wheel[0], wheel[1], wheel[2]); axisL.set(-0.2, 1, 0.2).normalize(); }
    this.reach(-1, sL, handL, axisL, elbowL);

    // ---- Legs
    const steps = ground && f & FL.grounded && !seat && !this.plain && this.dead < 0 && !(f & FL.slide) ? ground : null; let lowest = 0;
    for (const side of [-1, 1]) {
      const L = side < 0, kneel = L ? 0 : crouch * (1 - low) * (1 - m), step = gait.feet[L ? 0 : 1], tx = (step.x - e.x) / big, tz = (step.z - e.z) / big, toes = wrapAngle(step.yaw - e.yaw) - side * 0.12;
      // Rolls over the ball of the foot; low down the heel stays up and the back knee comes near the ground
      const roll = step.pitch - (kneel * 1.05), ys = Math.sin(roll), yc = Math.cos(roll), rise = 0.09 * yc - BALL * ys - 0.09, along = 0.09 * ys + BALL * yc - BALL;
      const foot = h1.set(tx * cosY - tz * sinY + Math.sin(toes) * along, ANKLE + step.lift + rise, tx * sinY + tz * cosY + Math.cos(toes) * along);
      const n = L ? 0 : 1, wx = foot.x * cosY + foot.z * sinY, wz = -foot.x * sinY + foot.z * cosY; // Each foot on its own step
      this.under[n] = toward(this.under[n]!, steps ? groundUnder(steps, e.x + wx * big, e.y, e.z + wz * big) / big : 0, 26); foot.y += this.under[n]!; lowest = Math.min(lowest, this.under[n]!);
      if (this.air > 0.02) foot.lerp(h2.set(side * 0.13, 0.2 + Math.max(0, this.vy) * 0.1 + (L ? 0.16 : 0) * (0.5 + this.vy * 0.5), lerp(L ? -0.12 : 0.02, L ? -0.24 : 0.34, this.vy * 0.5 + 0.5)), this.air);
      if (this.slide > 0.02) foot.lerp(h2.set(side * 0.12, L ? 0.1 : 0.12, L ? -0.95 : -0.35), this.slide);
      if (ladder) foot.lerp(this.onLadder(e, ladder, true, side, h2), grip);
      if (f & FL.mantle) foot.copy(h2.set(side * (this.single ? 0.2 : 0.14), 0.35 + (L ? 0.2 : 0), this.single ? (L ? -0.34 : 0.1) : L ? -0.2 : 0.08).applyAxisAngle(Y, this.legYaw)); // One knee over first
      if (seat && seen) { const at = chassisOf(seat).seat.foot; foot.set(side * at[0], at[1], at[2]); }
      const yaw = this.legYaw, h = sv.set(side * HIP[0], HIP[1], 0).applyQuaternion(hb.quaternion).add(hip), aimAt = lerp(yaw, loose ? yaw : yaw + clamp(wrapAngle(toes - yaw), -0.8, 0.8), 0.5);
      const knee = pv.set(side * (0.16 + crouch * 0.12) - Math.sin(aimAt), 0.15 - kneel * 1.1, -Math.cos(aimAt) * (1 - kneel * 0.35));
      const F = this.limb(L ? B.thighL : B.thighR, L ? B.shinL : B.shinR, h, foot, THIGH, SHIN, knee.normalize());
      const fb = this.bones[L ? B.footL : B.footR]!; fb.position.copy(F);
      fb.rotation.set(loose ? -this.air * 0.45 + this.slide * (L ? 0.75 : 0.2) : roll, loose ? yaw - side * 0.12 : toes, 0, "YXZ");
    }
    this.sink = toward(this.sink, Math.max(-0.12, lowest * 0.75), 16);

    if (this.dive > 0.01) this.soar(e, J, this.dive * (1 - this.hung)); if (this.hung > 0.01) this.dangle(e, J, this.hung);
    if (this.dead >= 0) this.collapse(dt, J.hip, cosY, sinY);
    this.muzzle.copy(H.muzzle).applyQuaternion(gb.quaternion).add(gb.position).multiplyScalar(big).applyAxisAngle(Y, e.yaw).add(this.root.position);
  }
}
/** How far head first somebody falls when they look straight down, on top of lying flat. */
const PLUNGE = 1.15;
/** How far a head turns on its shoulders. */
const NECK = 1.35;
/** From the bottom of the neck down to the chest bone. */
const RISE = 0.18;
/** From the ankle forward to the ball of the foot. */
const BALL = 0.12;
const ax = v(), ay = v(), az = v(), hv = v(), sv = v(), pv = v(), h1 = v(), h2 = v(), h3 = v(), ha = v(), hx = v(), hy = v(), hz = v(), hw = v(), Y = new THREE.Vector3(0, 1, 0), ge = new THREE.Euler(), qb = new THREE.Quaternion();
let crownShape: THREE.BufferGeometry | null = null;
const CROWN_GOLD = new THREE.MeshStandardMaterial({ color: 0xf2b632, metalness: 0.85, roughness: 0.28, emissive: 0x6b4204, side: THREE.DoubleSide });
/** A band with eight points, sitting on the helmet. */
function buildCrown(): THREE.BufferGeometry {
  const N = 16, R = 0.128, at: number[] = [], index: number[] = [];
  for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2, x = Math.sin(a), z = Math.cos(a), top = i % 2 ? 0.115 : 0.045, r = R + (i % 2 ? 0.018 : 0.004); at.push(x * R, 0, z * R, x * r, top, z * r); if (i < N) { const k = i * 2; index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); } }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3)); g.setIndex(index); g.computeVertexNormals(); return g;
}
