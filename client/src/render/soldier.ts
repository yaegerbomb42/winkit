import * as THREE from "three";
import { FL, POWER_HEX, WP, WEAPONS, bodyJoints, clamp, lerp, wrapAngle, type EntitySample, type Joints } from "@winkit/shared";
import { Kit, kitMaterial } from "./kit";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { HOLDS, addWorldWeapon } from "./weapons";

const B = { hips: 0, chest: 1, head: 2, armUL: 3, armLL: 4, armUR: 5, armLR: 6, thighL: 7, shinL: 8, footL: 9, thighR: 10, shinR: 11, footR: 12, gun: 13 } as const;
const BONES = 14, THIGH = 0.45, SHIN = 0.44, UPPER = 0.29, FORE = 0.27, ANKLE = 0.09;

const KIT = { cloth: 0x74705d, vest: 0x4d4a3d, helmet: 0x5d5947, tape: 0xd9d4c6 };

/** Builds the body once; soldiers share it, joined with what they carry, so each is a single draw call. */
function buildBody(detail: boolean): THREE.BufferGeometry {
  const c = KIT, k = new Kit(), skin = 0x9c7458, glove = 0x2c2a26, strap = 0x2f2d27;
  const seg = detail ? 12 : 7;
  // Limb bones hang down their own -Y; the torso and head sit around their joint.
  k.bone = B.hips; k.paint(c.cloth, 0.92, 0, 1).round(0.31, 0.21, 0.21, 0.08, [0, 0.03, 0]);
  k.paint(strap, 0.8).round(0.318, 0.045, 0.236, 0.05, [0, 0.105, 0], undefined, 3);
  k.paint(c.cloth, 0.92, 0, 1).add(new THREE.CapsuleGeometry(0.115, 0.1, 3, seg + 2), [0, 0.2, 0], undefined, [1.36, 1.1, 1]); // Abdomen: fills the bend when leaning
  k.paint(c.vest, 0.88, 0, 1).round(0.1, 0.12, 0.06, 0.02, [-0.15, 0.03, 0.05]).round(0.06, 0.11, 0.1, 0.02, [0.18, 0.04, 0.02]);
  k.bone = B.chest; k.paint(c.cloth, 0.92, 0, 1).turned([[0.235, 0.05], [0.215, 0.1], [0.185, 0.165], [0.13, 0.188], [0.02, 0.182], [-0.1, 0.166], [-0.2, 0.158], [-0.26, 0.15]], [0, 0, 0], seg + 4, [1, 1, 0.72]);
  k.paint(c.vest, 0.88, 0, 1).round(0.375, 0.37, 0.29, 0.085, [0, -0.035, 0], undefined, 3).round(0.27, 0.36, 0.1, 0.04, [0, 0, 0.17]);
  for (const x of [-0.1, 0, 0.1]) k.paint(c.vest, 0.9, 0, 1).round(0.085, 0.13, 0.055, 0.014, [x, -0.09, -0.162]);
  k.paint(0x1f2021, 0.6).round(0.05, 0.12, 0.04, 0.01, [-0.13, 0.08, -0.152]).cyl(0.004, 0.004, 0.22, [-0.14, 0.24, -0.13], undefined, 5);
  for (const x of [-0.115, 0.115]) k.paint(c.vest, 0.88, 0, 1).round(0.065, 0.03, 0.26, 0.012, [x, 0.17, 0]).round(0.06, 0.03, 0.05, 0.012, [x, 0.155, -0.125], [0.6, 0, 0]);
  k.paint(c.cloth, 0.92).capsule(0.055, 0.06, [0, 0.24, 0], undefined, seg);
  // Head: balaclava, eyewear, high-cut helmet
  k.bone = B.head; k.paint(0x35332c, 0.95).ball(0.1, [0, 0, 0], [0.86, 1.12, 1], undefined, seg).round(0.09, 0.07, 0.08, 0.03, [0, -0.07, -0.05]);
  k.paint(skin, 0.7).round(0.13, 0.042, 0.03, 0.012, [0, 0.015, -0.083]);
  k.paint(0x101214, 0.12, 0.3).round(0.145, 0.044, 0.035, 0.016, [0, 0.017, -0.089]);
  k.paint(c.helmet, 0.85, 0, 1).add(new THREE.SphereGeometry(0.128, seg + 4, 8, 0, Math.PI * 2, 0, Math.PI * 0.56), [0, 0.038, 0.008], [-0.1, 0, 0], [0.92, 0.98, 1.08]);
  k.paint(0x222320, 0.7).round(0.045, 0.04, 0.02, 0.006, [0, 0.105, -0.122], [-0.35, 0, 0]);
  for (const s of [-1, 1]) k.round(0.02, 0.07, 0.06, 0.012, [s * 0.112, -0.005, 0.015]);
  k.paint(c.tape, 0.9).box(0.2, 0.014, 0.014, [0, 0.055, 0.128], [0.1, 0, 0]);
  // Arms: shoulder, biceps and forearm under a loose sleeve
  for (const [u, f] of [[B.armUL, B.armLL], [B.armUR, B.armLR]] as const) {
    k.bone = u; k.paint(c.cloth, 0.92, 0, 1).turned([[0.06, 0], [0.056, 0.032], [0.036, 0.058], [0, 0.071], [-0.06, 0.07], [-0.13, 0.066], [-0.2, 0.06], [-0.27, 0.053], [-0.32, 0.047], [-0.335, 0]], [0, 0, 0], seg, [0.95, 1, 1.06]);
    k.bone = f; k.paint(c.cloth, 0.92, 0, 1).turned([[0.05, 0], [0.04, 0.036], [0, 0.053], [-0.06, 0.0555], [-0.13, 0.048], [-0.2, 0.039], [-0.225, 0.041], [-0.24, 0.036], [-0.242, 0]], [0, 0, 0], seg, [1, 1, 1]);
    k.paint(c.vest, 0.8).round(0.085, 0.1, 0.05, 0.022, [0, 0.005, 0.034]);
    k.paint(glove, 0.85).turned([[-0.215, 0.034], [-0.25, 0.031]], [0, 0, 0], seg).round(0.046, 0.095, 0.082, 0.02, [0, -FORE - 0.012, 0]); for (let i = 0; i < 4; i++) k.capsule(0.0105, 0.03, [-0.012, -FORE - 0.058, -0.03 + i * 0.02], [0, 0, 0.5], 5);
    k.capsule(0.0115, 0.032, [0.012, -FORE - 0.018, -0.05], [0.6, 0, 0], 5);
  }
  // Legs: thigh, knee and calf, with the trouser gathered over the boot
  for (const [t, s, f] of [[B.thighL, B.shinL, B.footL], [B.thighR, B.shinR, B.footR]] as const) {
    k.bone = t; k.paint(c.cloth, 0.93, 0, 1).turned([[0.09, 0], [0.08, 0.055], [0.04, 0.093], [-0.04, 0.101], [-0.14, 0.095], [-0.26, 0.082], [-0.36, 0.071], [-0.44, 0.066], [-0.49, 0.05], [-0.5, 0]], [0, 0, 0], seg, [0.93, 1, 1.06]);
    k.paint(c.vest, 0.9, 0, 1).round(0.045, 0.15, 0.12, 0.018, [t === B.thighR ? 0.085 : -0.085, -0.21, 0.008]); // Cargo pocket
    if (t === B.thighR) k.paint(strap, 0.8).turned([[-0.105, 0.1], [-0.13, 0.098]], [0, 0, 0], seg, [0.96, 1, 1.09]);
    k.bone = s; k.paint(c.cloth, 0.93, 0, 1).turned([[0.055, 0], [0.045, 0.045], [0, 0.066], [-0.07, 0.07], [-0.14, 0.074], [-0.22, 0.068], [-0.29, 0.063], [-0.325, 0.07], [-0.35, 0.066], [-0.362, 0.04]], [0, 0, 0.01], seg, [0.95, 1, 1.04]);
    k.paint(c.vest, 0.75).round(0.1, 0.13, 0.045, 0.021, [0, -0.005, -0.056]).round(0.07, 0.07, 0.03, 0.014, [0, -0.005, -0.074]);
    k.bone = f; k.paint(0x3a3024, 0.85).turned([[0.13, 0.052], [0.06, 0.05], [0, 0.049], [-0.04, 0.047]], [0, 0, 0.012], seg, [0.92, 1, 1.12]).round(0.086, 0.07, 0.13, 0.03, [0, -0.045, 0.002]).round(0.09, 0.052, 0.15, 0.025, [0, -0.052, -0.095]); k.paint(0x17150f, 0.95).round(0.096, 0.024, 0.262, 0.011, [0, -0.08, -0.055]);
    k.paint(0x211c15, 0.9); for (let i = 0; i < 4; i++) k.box(0.05, 0.007, 0.007, [0, 0.055 - i * 0.026, -0.043 - i * 0.005]);
  }
  return k.build();
}

const HEAVY = 100; let plates: THREE.BufferGeometry | null = null;
/** What a Juggernaut wears over everything else: a bomb suit's plates, a high collar and a slit visor. */
function buildPlates(): THREE.BufferGeometry {
  const k = new Kit(), plate = 0x4a4d45, edge = 0x2a2c2a, gold = 0xb98a3a, plated = (w: number, h: number, d: number, p: [number, number, number], r?: [number, number, number]) => k.paint(edge, 0.6, 0.4).round(w + 0.02, h + 0.02, d * 0.7, 0.03, p, r, 3).paint(plate, 0.48, 0.5).round(w, h, d, 0.028, p, r, 3);
  k.bone = B.chest; plated(0.43, 0.3, 0.09, [0, 0.03, -0.185], [0.08, 0, 0]); plated(0.36, 0.16, 0.08, [0, -0.19, -0.175], [-0.06, 0, 0]); plated(0.42, 0.42, 0.09, [0, -0.02, 0.19]); for (const x of [-0.225, 0.225]) plated(0.06, 0.3, 0.24, [x, -0.06, 0]);
  k.paint(plate, 0.48, 0.5).turned([[0.34, 0.165], [0.33, 0.185], [0.24, 0.2], [0.16, 0.19]], [0, 0, 0.01], 20, [1, 1, 0.95]).turned([[0.16, 0.16], [0.24, 0.17], [0.33, 0.158], [0.34, 0.165]].reverse() as [number, number][], [0, 0, 0.01], 20, [1, 1, 0.95]).paint(gold, 0.4, 0.8).box(0.3, 0.012, 0.012, [0, 0.12, -0.226]).box(0.012, 0.09, 0.012, [0, 0.07, -0.231]);
  k.bone = B.head; k.paint(plate, 0.45, 0.55).round(0.215, 0.12, 0.07, 0.03, [0, -0.065, -0.1], undefined, 3).round(0.225, 0.085, 0.07, 0.03, [0, 0.09, -0.1], [-0.2, 0, 0], 3).paint(0x0b0d0f, 0.1, 0.4).round(0.2, 0.05, 0.04, 0.015, [0, 0.016, -0.105]).paint(edge, 0.6, 0.4); for (const x of [-0.05, 0, 0.05]) k.cyl(0.011, 0.011, 0.012, [x, -0.075, -0.135], [Math.PI / 2, 0, 0], 10);
  for (const [b, s] of [[B.armUL, -1], [B.armUR, 1]] as const) { k.bone = b; k.paint(edge, 0.6, 0.4).ball(0.108, [s * 0.014, -0.015, 0], [1, 0.95, 1.1], undefined, 14); plated(0.05, 0.17, 0.15, [s * 0.075, -0.12, 0]); }
  for (const b of [B.armLL, B.armLR]) { k.bone = b; k.paint(plate, 0.48, 0.5).turned([[-0.05, 0.055], [-0.06, 0.066], [-0.2, 0.054], [-0.21, 0.046]], [0, 0, 0], 12); }
  for (const b of [B.thighL, B.thighR]) { k.bone = b; plated(0.15, 0.25, 0.05, [0, -0.17, -0.095]); }
  for (const b of [B.shinL, B.shinR]) { k.bone = b; plated(0.125, 0.25, 0.05, [0, -0.17, -0.075]); k.paint(plate, 0.48, 0.5).ball(0.075, [0, 0, -0.03], [1, 1, 0.9], undefined, 12); }
  return k.build();
}

const v = () => new THREE.Vector3();
const t1 = v(), t2 = v(), t3 = v(), qa = new THREE.Quaternion(), ma = new THREE.Matrix4();

let body: THREE.BufferGeometry | null = null, arms: THREE.BufferGeometry[] = []; const joined = new Map<number, THREE.BufferGeometry>();
export function warmSoldiers(pbr: boolean) { if (body) return; body = buildBody(pbr); arms = WEAPONS.map((_, i) => { const k = new Kit(); k.bone = B.gun; addWorldWeapon(k, i); return k.build(); }); }
function outfit(weapon: number, heavy = false) { const key = weapon + (heavy ? HEAVY : 0); let g = joined.get(key); if (!g) joined.set(key, (g = mergeGeometries([body!, arms[weapon] ?? arms[0]!, ...(heavy ? [(plates ??= buildPlates())] : [])]))); return g; }

/** A remote player's body. All motion is procedural and derived from replicated state. */
export class Soldier {
  readonly root = new THREE.Group();
  readonly mesh: THREE.SkinnedMesh;
  readonly bones: THREE.Bone[] = [];
  readonly muzzle = v();
  private glow: THREE.Mesh; private heavy = false;
  private light: { value: number };
  private j: Joints = { hip: 0.95, hipZ: 0, chest: 1.2, neck: 1.5, head: 1.66, headZ: 0 };
  private phase = 0; private speed = 0; private dirX = 0; private dirZ = 0; private legYaw = 0; private reload = 0; private kick = 0; private flinch = 0; private air = 0; private run = 0; private aim = 0; private slide = 0;
  private ly = NaN; private vy = 0;
  private lx = NaN; private lz = 0;
  /** Seconds since death, or -1. */
  dead = -1; private fallX = 0; private fallZ = 1; private twist = 0;

  constructor(pbr: boolean, private weapon = 0) {
    warmSoldiers(pbr);
    const mat = kitMaterial(pbr); this.light = mat.userData.light as { value: number };
    this.mesh = new THREE.SkinnedMesh(outfit(weapon), mat);
    for (let i = 0; i < BONES; i++) { const b = new THREE.Bone(); this.bones.push(b); this.root.add(b); }
    this.root.add(this.mesh);
    this.mesh.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
    this.mesh.castShadow = this.mesh.receiveShadow = true; this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false;
    this.glow = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 1.9, 16, 1, true), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    this.glow.position.y = 0.95; this.root.add(this.glow);
  }
  setWeapon(weapon: number, heavy = false): void { if (weapon === this.weapon && heavy === this.heavy) return; this.weapon = weapon; this.heavy = heavy; this.mesh.geometry = outfit(weapon, heavy); }
  /** Gold on the head of whoever won the last match. */
  private crown: THREE.Mesh | null = null;
  setCrown(on: boolean): void { if (on === !!this.crown) return; if (!on) { this.crown!.removeFromParent(); this.crown = null; return; } this.crown = new THREE.Mesh((crownShape ??= buildCrown()), CROWN_GOLD); this.crown.position.set(0, 0.135, 0.005); this.bones[B.head]!.add(this.crown); }
  setAmbient(a: number) { this.light.value = a; }
  fire() { this.kick = 1; }
  hit() { this.flinch = 1; }
  die(dx: number, dz: number) { if (this.dead < 0) { this.dead = 0; const l = Math.hypot(dx, dz) || 1; this.fallX = dx / l; this.fallZ = dz / l; this.twist = Math.sin(dx * 31 + dz * 17); } }
  revive() { this.dead = -1; this.lx = this.ly = NaN; this.vy = 0; this.root.rotation.set(0, 0, 0); }

  private limb(upper: number, lower: number, a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3): THREE.Vector3 {
    // Two-bone IK: place the joint between `a` and `target`, bent toward `pole`.
    const d = t1.subVectors(target, a); let len = d.length() || 1e-3; const max = l1 + l2 - 0.002;
    if (len > max) { target.copy(a).addScaledVector(d, max / len); len = max; }
    d.subVectors(target, a).normalize();
    const x = clamp((l1 * l1 - l2 * l2 + len * len) / (2 * len), -l1, l1), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const p = t2.copy(pole).addScaledVector(d, -pole.dot(d)).normalize(), mid = t3.copy(a).addScaledVector(d, x).addScaledVector(p, h);
    this.segment(upper, a, mid, pole); this.segment(lower, mid, target, pole);
    return target;
  }
  private segment(bone: number, a: THREE.Vector3, b: THREE.Vector3, front: THREE.Vector3) {
    const y = ax.subVectors(a, b).normalize(), z = az.copy(front).negate().addScaledVector(y, front.dot(y)).normalize(), x = ay.crossVectors(y, z);
    this.bones[bone]!.position.copy(a); this.bones[bone]!.quaternion.setFromRotationMatrix(ma.makeBasis(x, y, z));
  }

  update(e: EntitySample, dt: number) {
    this.setWeapon(e.weapon, (e.flags & FL.juggernaut) !== 0); const H = HOLDS[e.weapon] ?? HOLDS[0]!, big = e.size, f = e.flags, sinY = Math.sin(e.yaw), cosY = Math.cos(e.yaw);
    const seat = f & FL.car ? 2 : f & FL.atv ? 1 : 0, glow = f & FL.shield ? POWER_HEX[3]! : f & FL.mega ? POWER_HEX[2]! : f & FL.flash ? POWER_HEX[1]! : 0;
    const gm = this.glow.material as THREE.MeshBasicMaterial; gm.color.setHex(glow || 0xffffff); gm.opacity = glow ? 0.28 : 0; this.glow.scale.setScalar(e.size); this.glow.position.y = 0.95 * e.size;
    if (Number.isNaN(this.lx)) { this.lx = e.x; this.lz = e.z; this.speed = 0; }
    const inv = 1 / (Math.max(dt, 1e-3) * big);
    let vx = (e.x - this.lx) * inv, vz = (e.z - this.lz) * inv; this.lx = e.x; this.lz = e.z;
    if (Number.isNaN(this.ly)) this.ly = e.y; this.vy += (clamp((e.y - this.ly) * inv / 5, -1, 1) - this.vy) * (1 - Math.exp(-12 * dt)); this.ly = e.y;
    const sp = Math.hypot(vx, vz); if (sp > 34 || seat) { vx = vz = 0; }
    const ease = (r: number) => 1 - Math.exp(-r * dt);
    // Velocity in body space, smoothed
    this.dirX += (vx * cosY - vz * sinY - this.dirX) * ease(14); this.dirZ += (vx * sinY + vz * cosY - this.dirZ) * ease(14);
    this.speed = Math.hypot(this.dirX, this.dirZ);
    this.kick *= Math.exp(-18 * dt); this.flinch *= Math.exp(-9 * dt);
    const toward = (n: number, on: boolean | number, r: number) => n + (Number(on) - n) * ease(r);
    this.reload = toward(this.reload, f & FL.reload ? 1 : 0, 9); this.air = toward(this.air, !(f & (FL.grounded | FL.climb | FL.mantle)), 12);
    this.run = toward(this.run, f & FL.sprint ? 1 : 0, 10); this.aim = toward(this.aim, f & FL.ads ? 1 : 0, 14); this.slide = toward(this.slide, f & FL.slide ? 1 : 0, 14);

    const J = bodyJoints(e, this.j), m = Math.min(1, this.speed / 1.2), limp = f & FL.limp ? 1 : 0;
    const stride = clamp(0.32 + this.speed * 0.16, 0.3, this.speed > 12 ? 1.9 : 1.28) * m, cadence = this.speed > 0.15 ? this.speed / (stride * 2 + 0.2 + this.run * 0.45) : 0;
    this.phase = (this.phase + dt * cadence) % 1;
    const w = this.phase * Math.PI * 2, bob = Math.abs(Math.sin(w)) * 0.035 * m - 0.018 * m - limp * m * Math.max(0, Math.sin(w)) * 0.075;
    // Hips turn part-way toward travel so strafing does not look like skating.
    const back = this.dirZ > 0.4 ? -1 : 1;
    const travel = this.speed > 0.4 ? wrapAngle(Math.atan2(-this.dirX * back, -this.dirZ * back)) : 0;
    this.legYaw += (clamp(travel, -0.9, 0.9) * 0.75 - this.legYaw) * ease(9);
    const down01 = this.dead >= 0 ? fall(this.dead) : 0;

    this.root.position.set(e.x, e.y, e.z); this.root.scale.setScalar(big); this.root.rotation.set(0, e.yaw, 0);
    const hy = J.hip + bob - down01 * (J.hip - 0.14), hip = hv.set(0, hy, J.hipZ + this.run * 0.02);
    const lean = -this.run * 0.24 - m * 0.05 - (this.dirZ < 0 ? 0.03 : 0) + this.slide * 0.42, pitch = clamp(e.pitch, -1.2, 1.2);

    const hb = this.bones[B.hips]!; hb.position.copy(hip); hb.rotation.set(lean * 0.4, this.legYaw, Math.sin(w) * 0.03 * m);
    // Chest sits between hip and neck; the head and chest match the hitbox joints.
    const cb = this.bones[B.chest]!; cb.position.set(0, lerp(J.neck - 0.2, hy + 0.36, down01) + bob * 0.6, J.hipZ * 0.35 + lean * 0.12 - this.run * 0.05);
    cb.rotation.set(lean + pitch * 0.32 + this.flinch * 0.16 - Math.atan2(J.hipZ, 0.6) * 0.8, this.legYaw * 0.25 - 0.12 + Math.sin(w) * (0.05 * m + 0.13 * this.run), -Math.atan2(cb.position.x - hip.x, 0.34)); // Bent at the waist, spine still attached
    const nb = this.bones[B.head]!; nb.position.set(0, lerp(J.head, hy + 0.66, down01) + bob * 0.6, J.headZ - this.run * 0.09 - lean * 0.1);
    nb.rotation.set(pitch * 0.85 + this.flinch * 0.2, 0, -this.aim * 0.1);

    // ---- Rifle, in body space
    const gb = this.bones[B.gun]!, sh = J.neck - 0.1 + bob * 0.6, k = this.kick * 0.035;
    const aimed = 1 - this.run * (1 - this.aim);
    const gx = lerp(0.02, 0.085, 1 - this.aim * 0.55) + H.shift[0], gy = H.shift[1] + sh + lerp(-0.13, -0.005, this.aim) - (1 - aimed) * 0.14 - this.reload * 0.05, gz = H.shift[2] - 0.25 + k + (1 - aimed) * 0.04;
    ge.set(pitch * aimed + (1 - aimed) * -0.35 + this.reload * 0.28 + this.kick * (e.weapon === WP.tomahawk ? -1.7 : 0.03), (1 - aimed) * (0.95 + Math.sin(w) * 0.16) + this.reload * 0.2, this.reload * -0.35 + (1 - aimed) * Math.sin(w) * 0.1, "YXZ");
    // Swing the weapon about the shoulder as the view pitches.
    gb.position.set(gx, gy + Math.sin(pitch) * 0.26 * aimed, gz * lerp(1, Math.cos(pitch), aimed)); gb.quaternion.setFromEuler(ge);
    if (f & FL.climb) { gb.position.set(0.05, sh - 0.12, 0.24); gb.rotation.set(0.4, 0.3, 1.2); }

    // ---- Arms reach for the weapon (or the rungs)
    const sR = sv.set(0.2, 0.16, 0).applyQuaternion(cb.quaternion).add(cb.position), handR = h1.copy(H.grip).applyQuaternion(gb.quaternion).add(gb.position);
    const elbowR = pv.set(0.75, -0.8, 0.35).normalize();
    if (f & FL.climb) handR.set(0.2, J.neck + 0.2 + Math.sin(e.y * 4.5) * 0.22, -0.4);
    this.limb(B.armUR, B.armLR, sR, handR, UPPER, FORE, elbowR);
    const sL = sv.set(-0.2, 0.16, 0).applyQuaternion(cb.quaternion).add(cb.position), handL = h1.copy(H.guard).applyQuaternion(gb.quaternion).add(gb.position);
    if (this.reload > 0.02) { // Hand travels magazine well <-> pouch
      const c = Math.sin(performance.now() / 260) * 0.5 + 0.5; h2.copy(H.mag).applyQuaternion(gb.quaternion).add(gb.position).lerp(h3.set(-0.1, J.chest - 0.12, -0.18), c); handL.lerp(h2, this.reload);
    }
    if (f & FL.climb) handL.set(-0.2, J.neck + 0.2 - Math.sin(e.y * 4.5) * 0.22, -0.4);
    if (e.weapon === WP.tomahawk && !(f & FL.climb)) handL.set(-0.3 + Math.sin(w) * 0.02, J.hip + 0.12 + bob, -0.16 - Math.sin(w) * 0.24 * m); // Free arm swings
    this.limb(B.armUL, B.armLL, sL, handL, UPPER, FORE, pv.set(-0.6, -0.85, 0.2).normalize());

    // ---- Legs
    const dx = this.speed > 0.05 ? this.dirX / this.speed : 0, dz = this.speed > 0.05 ? this.dirZ / this.speed : 0, crouch = clamp((0.95 - J.hip) / 0.43, 0, 1);
    for (const side of [-1, 1]) {
      const L = side < 0, a = w + (L ? 0 : Math.PI), bad = limp && !L ? 0.55 : 1;
      let sw = Math.sin(a) * stride * 0.5 * bad, lift = Math.max(0, Math.cos(a)) * (0.07 + this.speed * 0.024 + this.run * 0.13) * m * bad;
      const foot = h1.set(side * lerp(0.115, 0.15, crouch) + dx * sw, ANKLE + lift, (side < 0 ? -0.07 : 0.09) * (1 - m) + dz * sw + 0.02);
      if (crouch > 0.02) foot.z += (L ? -0.2 : 0.2) * crouch * (1 - m * 0.7);
      if (this.air > 0.02) foot.lerp(h2.set(side * 0.13, 0.2 + Math.max(0, this.vy) * 0.1 + (L ? 0.16 : 0) * (0.5 + this.vy * 0.5), lerp(L ? -0.12 : 0.02, L ? -0.24 : 0.34, this.vy * 0.5 + 0.5)), this.air);
      if (this.slide > 0.02) foot.lerp(h2.set(side * 0.12, L ? 0.1 : 0.12, L ? -0.95 : -0.35), this.slide);
      if (f & FL.climb) foot.set(side * 0.13, 0.25 + side * Math.sin(e.y * 4.5) * 0.2, -0.3);
      if (f & FL.mantle) foot.set(side * 0.14, 0.35 + (L ? 0.2 : 0), -0.12);
      if (seat && down01 === 0) foot.set(side * (seat === 1 ? 0.36 : 0.16), seat === 1 ? 0.42 : 0.66, seat === 1 ? -0.02 : -0.5);
      if (down01 > 0) foot.lerp(h2.set(side * 0.2, 0.09, side * 0.2 - 0.62), down01);
      const yaw = this.legYaw, h = sv.set(side * 0.1, -0.02, 0).applyQuaternion(hb.quaternion).add(hip);
      const knee = pv.set(side * 0.18 - Math.sin(yaw) * 0.8, 0.15, -Math.cos(yaw));
      const F = this.limb(L ? B.thighL : B.thighR, L ? B.shinL : B.shinR, h, foot, THIGH, SHIN, knee.normalize());
      const fb = this.bones[L ? B.footL : B.footR]!; fb.position.copy(F);
      fb.rotation.set(-Math.max(0, -Math.sin(a)) * 0.7 * m * (1 - this.slide) - this.air * 0.5 + this.slide * 0.9 + (L ? 0 : -crouch * 0.6), yaw - side * 0.12, 0);
    }

    // ---- Death: topple along the shot, no input can bring it back
    if (this.dead >= 0) {
      this.dead += dt;
      const g = down01, fx = this.fallX * cosY - this.fallZ * sinY, fz = this.fallX * sinY + this.fallZ * cosY;
      ad.set(fz, 0, -fx).normalize(); qa.setFromAxisAngle(ad, g * 1.42);
      for (const b of this.bones) { b.position.y -= 0.12; b.position.applyQuaternion(qa); b.position.y += 0.12 + g * 0.04; b.quaternion.premultiply(qa); }
      // Limbs go loose and the rifle drops
      for (const i of [B.armLL, B.armLR, B.armUL, B.armUR]) this.bones[i]!.position.y = Math.max(0.07, this.bones[i]!.position.y);
      for (const b of this.bones) if (b.position.y < 0.07) b.position.y = lerp(b.position.y, 0.07, g);
      gb.position.lerp(h2.set(0.5 + this.twist * 0.1, 0.05, -0.35), g); gb.quaternion.slerp(qb.setFromEuler(ge.set(0, 0.8 + this.twist, Math.PI / 2)), g);
    }
    this.muzzle.copy(H.muzzle).applyQuaternion(gb.quaternion).add(gb.position).multiplyScalar(big).applyAxisAngle(Y, e.yaw).add(this.root.position);
  }
}
const fall = (t: number) => { const k = clamp(t / 0.62, 0, 1); return k * k * (3 - 2 * k); };
const ax = v(), ay = v(), az = v(), hv = v(), sv = v(), pv = v(), h1 = v(), h2 = v(), h3 = v(), ad = v(), Y = new THREE.Vector3(0, 1, 0), ge = new THREE.Euler(), qb = new THREE.Quaternion();
let crownShape: THREE.BufferGeometry | null = null;
const CROWN_GOLD = new THREE.MeshStandardMaterial({ color: 0xf2b632, metalness: 0.85, roughness: 0.28, emissive: 0x6b4204, side: THREE.DoubleSide });
/** A band with eight points, sitting on the helmet. */
function buildCrown(): THREE.BufferGeometry {
  const N = 16, R = 0.128, at: number[] = [], index: number[] = [];
  for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2, x = Math.sin(a), z = Math.cos(a), top = i % 2 ? 0.115 : 0.045, r = R + (i % 2 ? 0.018 : 0.004); at.push(x * R, 0, z * R, x * r, top, z * r); if (i < N) { const k = i * 2; index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); } }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3)); g.setIndex(index); g.computeVertexNormals(); return g;
}
