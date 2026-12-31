import * as THREE from "three";
import { RIG, lerpAngle, type RigRow, type Vec3 } from "@winkit/shared";
import { Kit, kitMaterial } from "./kit";

const H = Math.PI / 2;
/** Metres: the point shots leave from, above and ahead of the origin of a machine. */
const MUZZLE: Record<number, readonly [number, number]> = { [RIG.sentry]: [0.95, 0.75], [RIG.gunship]: [-1.5, 3.4] };
/** Seconds a wreck falls for at most, and how hard it is pulled down. */
const FALL = { time: 5, pull: 14, spin: 5 } as const;
/** How fast a drawn machine closes in on what the server says, and beyond which gap it jumps. */
const CHASE = 14, JUMP = 12;
const LAMP = { mine: 0x54e08a, other: 0xff4a2a, off: 0x20262a } as const;

// ---- Models. Metres, -Z is forward. A sentry stands on its origin, the others hang around it.

const made = (fn: (k: Kit) => void): THREE.BufferGeometry => { const k = new Kit(); fn(k); return k.build(); };
const sentryLegs = () => made((k) => {
  k.paint(0x2a2e30, 0.6, 0.5); for (let i = 0; i < 3; i++) { const a = i * 2.094 + Math.PI, x = Math.sin(a), z = Math.cos(a); k.rod([x * 0.07, 0.62, z * 0.07], [x * 0.4, 0.04, z * 0.4], 0.032, 0.022).rod([x * 0.03, 0.3, z * 0.03], [x * 0.25, 0.27, z * 0.25], 0.012, 0.012).round(0.13, 0.035, 0.13, 0.015, [x * 0.42, 0.02, z * 0.42], [0, a, 0]); }
  k.paint(0x5b6238, 0.5, 0.2).cyl(0.09, 0.11, 0.3, [0, 0.58, 0], undefined, 16).paint(0x8a8f92, 0.35, 0.85).cyl(0.125, 0.125, 0.05, [0, 0.74, 0], undefined, 20);
});
const sentryHead = () => made((k) => { // About the trunnion, 0.95 up
  k.paint(0x2a2e30, 0.6, 0.5); for (const s of [-1, 1]) k.round(0.035, 0.26, 0.14, 0.012, [s * 0.15, -0.1, 0.02]); k.box(0.32, 0.03, 0.14, [0, -0.215, 0.02]);
  k.paint(0x5b6238, 0.5, 0.2).round(0.24, 0.22, 0.52, 0.035, [0, 0.01, 0.04], undefined, 3).round(0.2, 0.03, 0.34, 0.01, [0, 0.13, 0.05]).paint(0x3b4026, 0.6, 0.2); for (let i = 0; i < 4; i++) k.box(0.245, 0.012, 0.02, [0, 0.04, 0.12 + i * 0.045]);
  k.paint(0x1c1e20, 0.45, 0.7); for (const s of [-1, 1]) { k.cyl(0.038, 0.038, 0.34, [s * 0.05, 0, -0.38], [H, 0, 0], 14).cyl(0.019, 0.019, 0.3, [s * 0.05, 0, -0.66], [H, 0, 0], 12).cyl(0.028, 0.028, 0.07, [s * 0.05, 0, -0.79], [H, 0, 0], 12); for (let i = 0; i < 5; i++) k.cyl(0.043, 0.043, 0.012, [s * 0.05, 0, -0.26 - i * 0.055], [H, 0, 0], 14); }
  k.paint(0x4b5233, 0.6, 0.2).round(0.17, 0.24, 0.26, 0.02, [0.24, -0.05, 0.06]).paint(0xb08a3c, 0.35, 0.8); for (let i = 0; i < 6; i++) k.cyl(0.009, 0.009, 0.07, [0.155, 0.075 - Math.abs(i - 2.5) * 0.006, -0.03 + i * 0.024], [0, 0, H], 8);
  k.paint(0x1c1e20, 0.5, 0.5).round(0.12, 0.1, 0.16, 0.02, [-0.05, 0.2, -0.06]).cyl(0.036, 0.04, 0.05, [-0.05, 0.2, -0.155], [H, 0, 0], 16).paint(0x35506a, 0.08, 0.3).cyl(0.029, 0.029, 0.01, [-0.05, 0.2, -0.182], [H, 0, 0], 16).paint(0x1c1e20, 0.5, 0.5).rod([0.08, 0.14, 0.2], [0.08, 0.5, 0.24], 0.006, 0.003, 6);
});
const droneFrame = () => made((k) => {
  k.paint(0x24282b, 0.5, 0.4).round(0.2, 0.09, 0.32, 0.035, [0, 0.12, 0], undefined, 3).paint(0xb5532a, 0.45, 0.1).round(0.14, 0.035, 0.22, 0.015, [0, 0.175, 0.01], undefined, 3);
  for (const x of [-1, 1]) for (const z of [-1, 1]) k.paint(0x24282b, 0.5, 0.4).rod([x * 0.08, 0.13, z * 0.11], [x * 0.27, 0.15, z * 0.25], 0.017, 0.013).cyl(0.03, 0.034, 0.06, [x * 0.27, 0.165, z * 0.25], undefined, 14).add(new THREE.TorusGeometry(0.155, 0.007, 6, 28), [x * 0.27, 0.19, z * 0.25], [H, 0, 0]).rod([x * 0.09, 0.09, z * 0.1], [x * 0.13, -0.02, z * 0.12], 0.007, 0.007, 6);
  k.paint(0x4b5233, 0.55, 0.3).capsule(0.045, 0.2, [0, 0.035, 0.0], [H, 0, 0], 14).paint(0xd9b13a, 0.5).cyl(0.0465, 0.0465, 0.025, [0, 0.035, -0.06], [H, 0, 0], 14); // The charge
  k.paint(0x111315, 0.3, 0.3).ball(0.045, [0, 0.11, -0.18]).paint(0x35506a, 0.06, 0.3).cyl(0.024, 0.024, 0.012, [0, 0.11, -0.224], [H, 0, 0], 16);
});
const planeBody = () => made((k) => {
  const skin = 0x8d9498; k.paint(skin, 0.5, 0.2).turned([[2.2, 0.05], [1.9, 0.3], [1.2, 0.36], [-1.4, 0.22], [-2.2, 0.1]], [0, 0, 0], 18, [1, 1, 1], [-H, 0, 0]); for (const s of [-1, 1]) k.round(4.4, 0.08, 0.62, 0.035, [s * 2.3, 0.12, 0.1], [0, -s * 0.05, s * 0.03]).round(0.3, 0.05, 0.4, 0.02, [s * 4.6, 0.24, 0.2], [0, 0, s * 1.0]).box(0.05, 1, 0.5, [s * 0.45, 0.4, 2], [0, 0, -s * 0.7]);
  k.paint(0x2c3134, 0.4, 0.4).ball(0.2, [0, -0.36, -1.35], [1, 0.9, 1]).paint(0x35506a, 0.06, 0.3).ball(0.1, [0, -0.4, -1.5]).paint(0x4b5054, 0.5, 0.4).cyl(0.13, 0.16, 0.4, [0, 0.02, 2.25], [H, 0, 0], 14); for (const s of [-1.6, 1.6]) k.capsule(0.09, 0.9, [s, -0.08, 0.05], [H, 0, 0], 10);
});
const shipBody = () => made((k) => {
  const paint = 0x434a38, dark = 0x202427, glass = 0x1d2c38;
  k.paint(paint, 0.55, 0.15).turned([[3.3, 0.18], [2.8, 0.6], [1.8, 0.9], [0.2, 1.0], [-1.2, 0.85], [-2.4, 0.4]], [0, -0.1, 0], 20, [0.85, 1, 1.15], [-H, 0, 0]).rod([0, 0.25, 1.9], [0, 0.55, 7.1], 0.42, 0.16, 14).round(0.14, 1.7, 0.8, 0.06, [0, 1.2, 7.2], [-0.45, 0, 0]).round(2.5, 0.08, 0.55, 0.03, [0, 0.55, 6.3]);
  k.round(1.1, 0.7, 2.6, 0.25, [0, 1.05, 0.3], undefined, 3).paint(dark, 0.5, 0.5).cyl(0.2, 0.28, 0.6, [0, 1.65, 0], undefined, 16); for (const s of [-1, 1]) k.cyl(0.24, 0.28, 1.0, [s * 0.62, 1.05, 0.7], [H, 0, 0], 14).cyl(0.2, 0.16, 0.12, [s * 0.62, 1.05, 1.25], [H, 0, 0], 14);
  k.paint(glass, 0.08, 0.4).ball(0.74, [0, 0.28, -2.25], [0.86, 0.72, 1.15], undefined, 20).paint(paint, 0.55, 0.15).box(0.05, 1.1, 0.06, [0, 0.35, -2.75], [0.9, 0, 0]);
  for (const s of [-1, 1]) { k.paint(paint, 0.55, 0.15).round(1.7, 0.1, 0.75, 0.04, [s * 1.5, 0.0, 0.2], [0, 0, -s * 0.08]).paint(dark, 0.6, 0.4).cyl(0.26, 0.26, 1.2, [s * 1.95, -0.32, 0.1], [H, 0, 0], 16).capsule(0.09, 1.1, [s * 1.35, -0.25, 0.1], [H, 0, 0], 10); for (let i = 0; i < 7; i++) { const a = i * 0.898; k.paint(0x0c0d0e, 0.9).cyl(0.055, 0.055, 0.02, [s * 1.95 + Math.cos(a) * 0.16, -0.32 + Math.sin(a) * 0.16, -0.51], [H, 0, 0], 10); } k.paint(dark, 0.6, 0.4).rod([s * 0.75, -0.7, -0.6], [s * 1.05, -1.45, -0.7], 0.05, 0.05).rod([s * 0.75, -0.7, 1.1], [s * 1.05, -1.45, 1.1], 0.05, 0.05).capsule(0.055, 3.4, [s * 1.05, -1.48, 0.1], [H, 0, 0], 8); }
  k.paint(dark, 0.5, 0.5).ball(0.34, [0, -1.0, -2.1]).cyl(0.06, 0.05, 1.3, [0, -1.12, -2.85], [H, 0, 0], 12).cyl(0.085, 0.085, 0.14, [0, -1.12, -3.45], [H, 0, 0], 12);
});
const blades = (n: number, length: number, width: number) => made((k) => { k.paint(0x15181a, 0.7).cyl(width * 0.7, width * 0.7, 0.12 * length ** 0.5, [0, 0, 0], undefined, 12); for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; k.box(length, 0.015 * length ** 0.5, width, [Math.cos(a) * length * 0.5, 0, -Math.sin(a) * length * 0.5], [0.08, a, 0]); } });

interface Part { spin: THREE.Object3D; axis: "x" | "y" | "z"; rate: number }
interface Drawn { root: THREE.Group; head: THREE.Object3D | null; parts: Part[]; lamp: THREE.MeshBasicMaterial; kind: number; owner: number; to: THREE.Vector3; yaw: number; pitch: number; health: number; dead: boolean; kick: number; fall: { vy: number; t: number } | null }

/** The machines kill streaks call in: sentries, drones, gunships and UAVs, whole or falling out of the sky. */
export class RigModels {
  readonly all = new Map<number, Drawn>(); private falling: Drawn[] = []; private t = 0; private mat: THREE.Material; private ball = new THREE.SphereGeometry(1, 10, 8);
  private geo = { legs: sentryLegs(), head: sentryHead(), drone: droneFrame(), prop: blades(2, 0.145, 0.026), plane: planeBody(), pusher: blades(2, 0.75, 0.1), ship: shipBody(), rotor: blades(4, 6.2, 0.34), tail: blades(4, 1.05, 0.15) };
  /** Mine is not drawn while I look out of it. */ hidden = 0; /** It hit the ground or ran out of time. */ onCrash: (p: Vec3, kind: number) => void = () => {};
  constructor(private scene: THREE.Scene, pbr: boolean, private shadows: boolean) { this.mat = kitMaterial(pbr, 0); }

  private mesh(g: THREE.BufferGeometry): THREE.Mesh { const m = new THREE.Mesh(g, this.mat); m.castShadow = this.shadows; m.receiveShadow = true; return m; }
  private build(kind: number, owner: number, mine: boolean): Drawn {
    const root = new THREE.Group(), parts: Part[] = [], lamp = new THREE.MeshBasicMaterial({ color: mine ? LAMP.mine : LAMP.other }), light = new THREE.Mesh(this.ball, lamp); let head: THREE.Object3D | null = null; root.rotation.order = "YXZ";
    const turn = (g: THREE.BufferGeometry, x: number, y: number, z: number, axis: Part["axis"], rate: number, tilt = 0) => { const m = this.mesh(g), hub = new THREE.Group(); hub.position.set(x, y, z); hub.rotation.set(axis === "z" ? H : 0, 0, tilt); hub.add(m); root.add(hub); parts.push({ spin: m, axis: "y", rate }); };
    if (kind === RIG.sentry) { head = new THREE.Group(); head.position.y = MUZZLE[RIG.sentry]![0]; head.rotation.order = "YXZ"; light.scale.setScalar(0.022); light.position.set(0.07, 0.17, -0.1); head.add(this.mesh(this.geo.head), light); root.add(this.mesh(this.geo.legs), head); }
    else if (kind === RIG.drone) { root.add(this.mesh(this.geo.drone)); for (const x of [-1, 1]) for (const z of [-1, 1]) turn(this.geo.prop, x * 0.27, 0.205, z * 0.25, "y", 55 * x * z); light.scale.setScalar(0.02); light.position.set(0, 0.17, 0.165); root.add(light); }
    else if (kind === RIG.uav) { root.add(this.mesh(this.geo.plane)); turn(this.geo.pusher, 0, 0.02, 2.5, "z", 40); light.scale.setScalar(0.12); light.position.set(0, -0.62, 0.2); root.add(light); }
    else { root.add(this.mesh(this.geo.ship)); turn(this.geo.rotor, 0, 2.0, 0, "y", 26); turn(this.geo.tail, 0.22, 1.7, 7.35, "x", 38, H); light.scale.setScalar(0.12); light.position.set(0, -0.55, 4.2); root.add(light); }
    this.scene.add(root); return { root, head, parts, lamp, kind, owner, to: new THREE.Vector3(), yaw: 0, pitch: 0, health: 100, dead: false, kick: 0, fall: null };
  }
  /** What the server says there is. Whatever is missing has gone. */
  set(rows: RigRow[], me: number): void {
    const now = new Set(rows.map((r) => r[1])); for (const [id, d] of this.all) if (!now.has(id)) { this.scrap(d); this.all.delete(id); }
    for (const [kind, id, owner, x, y, z, yaw, pitch, health, shot] of rows) {
      let d = this.all.get(id); if (!d) { d = this.build(kind, owner, owner === me); d.root.position.set(x, y, z); d.root.rotation.y = yaw; this.all.set(id, d); }
      d.to.set(x, y, z); d.yaw = yaw; d.pitch = pitch; d.health = health; d.dead = shot < 0; d.lamp.color.setHex(d.dead ? LAMP.off : owner === me ? LAMP.mine : LAMP.other);
    }
  }
  /** One was destroyed. What flies comes down burning; a sentry is simply gone, and the caller makes the bang. */
  wreck(id: number): void { const d = this.all.get(id); if (!d) return; this.all.delete(id); if (d.kind === RIG.sentry || d.kind === RIG.drone) { this.scrap(d); return; } this.falling.push({ ...d, fall: { vy: 0, t: 0 } }); }
  private scrap(d: Drawn): void { this.scene.remove(d.root); d.lamp.dispose(); }
  /** Where its barrel ends and which way it points; it kicks as it fires. */
  fire(id: number): { from: THREE.Vector3; dir: THREE.Vector3 } | null {
    const d = this.all.get(id), at = d && MUZZLE[d.kind]; if (!d || !at) return null; d.kick = 1; const dir = new THREE.Vector3(0, 0, -1).applyEuler(d.head ? new THREE.Euler(d.head.rotation.x, d.root.rotation.y + d.head.rotation.y, 0, "YXZ") : d.root.rotation);
    return { from: d.root.position.clone().add(new THREE.Vector3(0, at[0], 0)).addScaledVector(dir, at[1]), dir };
  }
  update(dt: number, floor: (p: Vec3) => number, smoke: (p: Vec3) => void): void {
    this.t += dt; const k = 1 - Math.exp(-CHASE * dt); for (const [id, d] of this.all) this.move(id, d, dt, k);
    for (const d of this.falling) this.drop(d, dt, floor, smoke); this.falling = this.falling.filter((d) => d.fall);
  }
  private move(id: number, d: Drawn, dt: number, k: number): void {
    const p = d.root.position, bx = p.x, bz = p.z, yaw = d.root.rotation.y; if (p.distanceTo(d.to) > JUMP) p.copy(d.to); else p.lerp(d.to, k); d.root.visible = id !== this.hidden; d.kick *= Math.exp(-18 * dt);
    for (const q of d.parts) q.spin.rotation[q.axis] += q.rate * dt;
    if (d.head) { d.head.rotation.y = lerpAngle(d.head.rotation.y, d.yaw, k); d.head.rotation.x += (d.pitch - d.head.rotation.x) * k; d.root.rotation.y = 0; d.head.position.z = d.kick * 0.03; return; }
    d.root.rotation.y = lerpAngle(yaw, d.yaw, k); const step = Math.max(dt, 1e-3), vx = (p.x - bx) / step, vz = (p.z - bz) / step, sin = Math.sin(d.yaw), cos = Math.cos(d.yaw), ahead = -(vx * sin + vz * cos), side = vx * cos - vz * sin, lean = d.kind === RIG.drone ? 0.028 : d.kind === RIG.gunship ? 0.006 : 0;
    const bank = d.kind === RIG.uav ? 0.25 : -side * lean; d.root.rotation.x += (-ahead * lean - d.root.rotation.x) * k * 0.5; d.root.rotation.z += (Math.max(-0.5, Math.min(0.5, bank)) - d.root.rotation.z) * k * 0.5; if (d.kind === RIG.drone) p.y += Math.sin(this.t * 7 + id) * 0.0015;
  }
  private drop(d: Drawn, dt: number, floor: (p: Vec3) => number, smoke: (p: Vec3) => void): void {
    const f = d.fall!, p = d.root.position; f.t += dt; f.vy -= FALL.pull * dt; const down = floor(p); p.y += f.vy * dt; p.x -= Math.sin(d.yaw) * 9 * dt; p.z -= Math.cos(d.yaw) * 9 * dt; d.root.rotation.y += FALL.spin * Math.min(1, f.t) * dt; d.root.rotation.z += 0.7 * dt; for (const q of d.parts) q.spin.rotation[q.axis] += q.rate * 0.4 * dt;
    if (Math.random() < dt * 30) smoke(p); if (f.t < FALL.time && (down < 0 || down > -f.vy * dt + 0.5)) return; this.onCrash({ x: p.x, y: p.y, z: p.z }, d.kind); this.scrap(d); d.fall = null;
  }
  clear(): void { for (const d of [...this.all.values(), ...this.falling]) this.scrap(d); this.all.clear(); this.falling = []; this.hidden = 0; }
}
