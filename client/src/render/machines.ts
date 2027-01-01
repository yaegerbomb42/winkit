import * as THREE from "three";
import { RIDE, VEHICLES, lerpAngle, type DogRow, type Parked, type RollRow, type Vec3 } from "@winkit/shared";
import { Kit, kitMaterial } from "./kit";
import { MODELS, chassisOf, tyre, type Model, type Tyre } from "./vehicles";

const H = Math.PI / 2;
/** A vehicle: wheels that turn and stay on the ground, and on springs above them the body with everything that is fixed to it. */
interface Rig { root: THREE.Group; body: THREE.Group; wheels: { spin: THREE.Object3D; steer: THREE.Object3D | null; radius: number }[]; bars: THREE.Object3D | null; brakes: THREE.Object3D }
interface Ridden { rig: Rig; kind: number; x: number; y: number; z: number; yaw: number; seen: boolean; /** Speed up and along, to tell a landing and a kick in the back. */ vy: number; v: number; /** How far the springs are pressed in, and how fast they move. */ squash: number; bounce: number }
/** Springs: how stiff they are, how fast they come to rest, how much of a landing they take and how far they give. How far the nose dips and lifts with the speed, on the wheels and in the air; and the change of speed that is braking. */
const BODY = { stiff: 190, damp: 15, hit: 0.11, most: 0.13, lift: 0.0042, tilt: 0.085, dip: 0.5, lean: 0.62, braking: -5 } as const;
/** How a bike leans on its stand. */
const STAND = 0.17;
const UP = new THREE.Vector3(0, 1, 0);
/** Parked further away than this they are not drawn. */
const PARKED_SEEN = 170;
interface DogView { root: THREE.Group; legs: THREE.Object3D[]; head: THREE.Object3D; tail: THREE.Object3D; to: THREE.Vector3; yaw: number; phase: number; owner: number }
/** A vehicle nobody drives: where it is said to be, and how far it has turned over in the air. */
interface Still { rig: Rig; at: THREE.Vector3; to: THREE.Vector3; yaw: number; air: boolean; tumble: number; /** Still on its way there. */ moving: boolean; /** How it leans when it stands. */ stand: number }
/** How fast one turns over for each m/s, how fast it comes back onto its wheels, and the height it turns about. */
const TUMBLE = { rate: 0.55, most: 9, settle: 7, mid: 0.65, jump: 9 } as const;
interface Flash { mesh: THREE.Mesh; t: number }

// ---- Models. Metres, -Z is forward, the origin is on the ground.

/** A shepherd in a working harness. Trunk, head, tail and four legs, apart so they can move. */
function dogParts() {
  const tan = 0x8a6238, dark = 0x2a221c, vest = 0x3f4333, make = (fn: (k: Kit) => void) => { const k = new Kit(); fn(k); return k.build(); };
  return {
    trunk: make((k) => {
      k.paint(tan, 0.95).turned([[0.36, 0.03], [0.3, 0.105], [0.16, 0.145], [0, 0.135], [-0.18, 0.112], [-0.3, 0.11], [-0.38, 0.05]], [0, 0.56, 0], 16, [0.86, 1, 1.08], [-H, 0, 0]).paint(dark, 0.95).round(0.15, 0.1, 0.62, 0.05, [0, 0.655, 0.03], undefined, 3).paint(tan, 0.95).turned([[0.2, 0.06], [0.1, 0.085], [-0.02, 0.115], [-0.08, 0.06]], [0, 0.68, -0.36], 14, [0.9, 1, 1.05], [-0.75, 0, 0]);
      k.paint(vest, 0.9, 0, 1).round(0.28, 0.24, 0.34, 0.08, [0, 0.595, -0.1], undefined, 3).paint(0x1d1f1c, 0.8).round(0.29, 0.262, 0.035, 0.02, [0, 0.59, -0.22]).round(0.29, 0.255, 0.035, 0.02, [0, 0.59, 0.03]).add(new THREE.TorusGeometry(0.05, 0.011, 6, 14, Math.PI), [0, 0.715, -0.09], [0, H, 0]);
    }),
    head: make((k) => {
      k.paint(tan, 0.95).ball(0.095, [0, 0.02, 0], [0.92, 0.9, 1.1], undefined, 16).turned([[0.11, 0.028], [0.09, 0.043], [0, 0.055], [-0.07, 0.078]], [0, -0.004, -0.13], 14, [0.92, 1, 0.95], [-H - 0.08, 0, 0]).paint(dark, 0.9).round(0.05, 0.022, 0.15, 0.01, [0, 0.04, -0.15], [0.16, 0, 0], 3).ball(0.021, [0, 0.016, -0.243], [1.05, 0.85, 0.8]).round(0.062, 0.007, 0.1, 0.003, [0, -0.028, -0.18], [0.06, 0, 0]);
      for (const s of [-1, 1]) k.paint(dark, 0.95).add(new THREE.ConeGeometry(0.045, 0.125, 10), [s * 0.052, 0.128, 0.03], [0.12, 0, -s * 0.16], [1, 1, 0.45]).paint(0x9c7450, 0.95).add(new THREE.ConeGeometry(0.028, 0.09, 8), [s * 0.052, 0.118, 0.014], [0.12, 0, -s * 0.16], [1, 1, 0.4]).paint(0x0c0a08, 0.08).ball(0.0125, [s * 0.047, 0.05, -0.079]);
    }),
    tail: make((k) => { k.paint(dark, 0.95).turned([[0, 0.028], [-0.12, 0.042], [-0.28, 0.034], [-0.38, 0.004]], [0, 0, 0], 10); }),
    leg: (front: boolean) => make((k) => {
      if (front) k.paint(tan, 0.95).turned([[0.06, 0.03], [0, 0.06], [-0.14, 0.045], [-0.24, 0.031], [-0.42, 0.025]], [0, 0, 0], 10);
      else k.paint(tan, 0.95).turned([[0.07, 0.04], [0, 0.082], [-0.14, 0.055], [-0.22, 0.034]], [0, 0, 0.0], 10, [0.75, 1, 1.15], [-0.25, 0, 0]).rod([0, -0.2, 0.05], [0, -0.28, 0.115], 0.034, 0.026).rod([0, -0.27, 0.11], [0, -0.45, 0.05], 0.026, 0.022);
      k.paint(dark, 0.95).round(0.062, 0.045, 0.1, 0.02, [0, -0.45, front ? -0.02 : 0.03]);
    }),
  };
}

// ---- Lightning

const BOLT_TOP = 95, BOLT_LIFE = 0.55;
/** A jagged channel from the cloud to the ground, forking on the way. Different every time. */
function boltShape(): THREE.BufferGeometry {
  const k = new Kit(), kink = (n: number) => (Math.random() - 0.5) * n, step = 2.4;
  /** From one point toward another: a slow drift with sharp kinks on top, closing in on the target at the end. */
  const run = (from: [number, number, number], to: [number, number, number], width: number, forks: number) => {
    const n = Math.max(3, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / step)); let a = from, sx = 0, sz = 0;
    for (let i = 1; i <= n; i++) {
      const f = i / n, hold = Math.min(1, (1 - f) * 5); sx = sx * 0.8 + kink(2.6); sz = sz * 0.8 + kink(2.6);
      const b: [number, number, number] = [from[0] + (to[0] - from[0]) * f + sx * hold, from[1] + (to[1] - from[1]) * f + (i < n ? kink(1.4) : 0), from[2] + (to[2] - from[2]) * f + sz * hold], w = width * (1 - f * 0.45);
      k.rod(a, b, w, w * 0.8, 5); if (forks && i > 3 && i < n - 2 && Math.random() < 0.2) run(b, [b[0] + kink(26), b[1] - 6 - Math.random() * 16, b[2] + kink(26)], w * 0.45, forks - 1); a = b;
    }
  };
  run([kink(24), BOLT_TOP, kink(24)], [0, 0, 0], 0.13, 2); return k.build();
}

/** Vehicles, dogs and lightning. What stands or flies by itself is in rigs.ts. */
export class Machines {
  private mat: THREE.Material; private models = new Map<number, Model>(); private tyres = new Map<Tyre, THREE.BufferGeometry>(); private dog = dogParts(); private legs = [this.dog.leg(true), this.dog.leg(false)];
  private parked = new Map<number, Still>(); private ridden = new Map<number, Ridden>(); private dogs = new Map<number, DogView>(); private flashes: Flash[] = [];
  private t = 0; private glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 6, 9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  private glass: THREE.Material; private red = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 0.16, 0.08) });
  constructor(private scene: THREE.Scene, pbr: boolean, private shadows: boolean) {
    this.mat = kitMaterial(pbr, 0.6); const clear = { color: 0x1c262b, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }; this.glass = pbr ? new THREE.MeshStandardMaterial({ ...clear, roughness: 0.06, metalness: 0, envMapIntensity: 1.4 }) : new THREE.MeshLambertMaterial(clear);
  }
  /** Built when the first of its kind is needed. */
  private model(kind: number): Model { const old = this.models.get(kind); if (old) return old;
    const made = (MODELS[kind] ?? MODELS[RIDE.car]!)(); this.models.set(kind, made); return made; }
  private tread(shape: Tyre): THREE.BufferGeometry { const old = this.tyres.get(shape); if (old) return old;
    const made = tyre(shape); this.tyres.set(shape, made); return made; }
  private mesh(g: THREE.BufferGeometry): THREE.Mesh { const m = new THREE.Mesh(g, this.mat); m.castShadow = this.shadows; m.receiveShadow = true; return m; }
  private build(kind: number): Rig {
    const root = new THREE.Group(), body = new THREE.Group(), c = chassisOf(kind), m = this.model(kind), wheels: Rig["wheels"] = []; root.rotation.order = body.rotation.order = "YXZ"; body.add(this.mesh(m.body)); root.add(body);
    for (const w of c.wheels) { const steer = new THREE.Group(), spin = this.mesh(this.tread(w.shape)); steer.position.set(w.x, w.radius, w.z); steer.add(spin); root.add(steer); wheels.push({ spin, steer: w.steers ? steer : null, radius: w.radius }); }
    if (m.glass) { const g = new THREE.Mesh(m.glass, this.glass); g.renderOrder = 2; body.add(g); } let bars: THREE.Object3D | null = null; if (m.bars) { bars = this.mesh(m.bars.g); bars.position.set(...m.bars.at); body.add(bars); }
    const brakes = new THREE.Group(); for (const at of c.brakes.at) { const b = new THREE.Mesh(this.plate, this.red); b.position.set(...at); b.scale.set(c.brakes.w, c.brakes.h, 0.012); brakes.add(b); } brakes.visible = false; body.add(brakes);
    this.scene.add(root); return { root, body, wheels, bars, brakes };
  }
  private plate = new THREE.BoxGeometry(1, 1, 1);

  // ---- What the server says

  setParked(list: Parked[]): void { this.clear(); for (const v of list) this.park(v); }
  park(v: Parked): void { this.board(v.id); const rig = this.build(v.kind); rig.root.position.set(v.x, v.y, v.z); rig.root.rotation.set(0, v.yaw, this.stands(v.kind), "YXZ"); this.parked.set(v.id, { rig, at: rig.root.position.clone(), to: rig.root.position.clone(), yaw: v.yaw, air: false, tumble: 0, moving: false, stand: this.stands(v.kind) }); }
  private stands(kind: number): number { return kind === RIDE.bike ? STAND : 0; }
  /** Knocked about: it goes there over the next frames. */
  roll([id, x, y, z, yaw, air]: RollRow): void { const p = this.parked.get(id); if (p) { p.to.set(x, y, z); p.yaw = yaw; p.air = air > 0; p.moving = true; } }
  board(id: number): void { const r = this.parked.get(id); if (r) { this.scene.remove(r.rig.root); this.parked.delete(id); } }
  setDogs(rows: DogRow[]): void {
    const now = new Set(rows.map((r) => r[0])); for (const [id, d] of this.dogs) if (!now.has(id)) { this.scene.remove(d.root); this.dogs.delete(id); }
    for (const [id, owner, x, y, z, yaw] of rows) { let d = this.dogs.get(id); if (!d) { d = this.newDog(owner); d.root.position.set(x, y, z); d.root.rotation.y = yaw; this.dogs.set(id, d); } d.to.set(x, y, z); d.yaw = yaw; }
  }
  private newDog(owner: number): DogView {
    const root = new THREE.Group(), head = this.mesh(this.dog.head), tail = this.mesh(this.dog.tail); root.add(this.mesh(this.dog.trunk), head, tail); head.position.set(0, 0.86, -0.47); tail.position.set(0, 0.62, 0.36);
    const legs = [[-0.085, -0.24, 0], [0.085, -0.24, 0], [-0.085, 0.26, 1], [0.085, 0.26, 1]].map(([x, z, g]) => { const m = this.mesh(this.legs[g!]!); m.position.set(x!, 0.47, z!); root.add(m); return m; });
    this.scene.add(root); return { root, legs, head, tail, to: new THREE.Vector3(), yaw: 0, phase: 0, owner };
  }
  /** Where the dogs are, for sound and the map. */
  *pack(): Generator<{ owner: number; pos: THREE.Vector3 }> { for (const d of this.dogs.values()) yield { owner: d.owner, pos: d.root.position }; }
  strike(p: Vec3): void { const mesh = new THREE.Mesh(boltShape(), this.glow); mesh.position.set(p.x, p.y, p.z); mesh.frustumCulled = false; this.scene.add(mesh); this.flashes.push({ mesh, t: BOLT_LIFE }); }

  // ---- Each frame

  /** Under somebody. Without a heading of their own, other people's vehicles point the way they travel. */
  ride(id: number, kind: number, x: number, y: number, z: number, look: number, dt: number, heading: number | null, how: { turbo: boolean; grounded: boolean } = { turbo: false, grounded: true }): number {
    let r = this.ridden.get(id); if (r && r.kind !== kind) { this.scene.remove(r.rig.root); r = undefined; }
    if (!r) { r = { rig: this.build(kind), kind, x, z, y, yaw: heading ?? look, seen: true, vy: 0, v: 0, squash: 0, bounce: 0 }; this.ridden.set(id, r); }
    const dx = x - r.x, dz = z - r.z, climb = y - r.y, moved = Math.hypot(dx, dz), before = r.yaw; r.x = x; r.y = y; r.z = z; r.seen = true;
    if (heading !== null) r.yaw = heading; else if (moved > 0.01 * Math.max(1, dt * 60)) { const way = Math.atan2(-dx, -dz), back = Math.cos(way - r.yaw) < 0; r.yaw = lerpAngle(r.yaw, back ? way + Math.PI : way, 1 - Math.exp(-12 * dt)); }
    const root = r.rig.root, along = -(dx * Math.sin(r.yaw) + dz * Math.cos(r.yaw)), turn = Math.atan2(Math.sin(r.yaw - before), Math.cos(r.yaw - before)) / Math.max(dt, 1e-3), steer = Math.max(-0.5, Math.min(0.5, turn * 0.22)) * (along < 0 ? -1 : 1), speed = moved / Math.max(dt, 1e-3);
    const soft = 1 - Math.exp(-8 * dt), step = Math.max(dt, 1e-3), vy = climb / step, v = along / step, c = chassisOf(kind), { body } = r.rig;
    if (vy - r.vy > 3) r.bounce += (vy - r.vy) * BODY.hit;
    const jerk = Math.max(-30, Math.min(30, (v - r.v) / step)), slowing = (Math.abs(v) - Math.abs(r.v)) * 8; r.vy = vy; r.v += (v - r.v) * soft;
    for (let left = Math.min(dt, 0.1); left > 0; left -= 1 / 120) { const h = Math.min(left, 1 / 120); r.bounce += (-BODY.stiff * r.squash - BODY.damp * r.bounce) * h; r.squash = Math.max(-BODY.most, Math.min(BODY.most, r.squash + r.bounce * h)); }
    root.position.set(x, y, z); const rough = Math.min(1, speed / 25) * (how.grounded ? 0.007 : 0); body.position.y = -r.squash + Math.sin(this.t * 31 + id) * 0.0025 + Math.sin(this.t * 23 + id) * rough; r.rig.brakes.visible = slowing < BODY.braking && speed > 1;
    // The wheels follow the road, whose slope only shows while it moves; the body above them dips, lifts and leans on its springs
    const pace = Math.min(1, speed / 3) * Number(moved < 4), slope = pace > 0.1 ? Math.max(-0.45, Math.min(0.45, Math.atan2(climb, along))) : 0, g = -turn * Math.min(speed, 26), lean = Math.max(-BODY.lean, Math.min(BODY.lean, g * c.roll)), bike = c.roll < 0;
    root.rotation.set(root.rotation.x + (how.grounded ? (slope - root.rotation.x) * soft * pace : (Math.max(-BODY.dip, Math.min(BODY.dip, vy * 0.045)) - root.rotation.x) * soft), r.yaw, root.rotation.z + ((bike ? lean : 0) - root.rotation.z) * soft, "YXZ");
    body.rotation.set(body.rotation.x + (Math.max(-BODY.tilt, Math.min(BODY.tilt, jerk * BODY.lift * (bike ? 1.8 : 1))) - body.rotation.x) * soft, 0, body.rotation.z + ((bike ? 0 : Math.max(-BODY.tilt, Math.min(BODY.tilt, lean))) - body.rotation.z) * soft, "YXZ");
    for (const w of r.rig.wheels) { w.spin.rotation.x -= along / w.radius; if (w.steer) w.steer.rotation.y += (steer - w.steer.rotation.y) * (1 - Math.exp(-14 * dt)); } if (r.rig.bars) r.rig.bars.rotation.y = r.rig.wheels[0]!.steer!.rotation.y;
    return speed;
  }
  private lean = new THREE.Quaternion(); private level = new THREE.Quaternion();
  /** Tilts whoever drives along with the vehicle. Call it once both are placed. */
  carry(id: number, driver: THREE.Object3D): void {
    const r = this.ridden.get(id); if (!r) return;
    const { root, body } = r.rig; this.level.setFromAxisAngle(UP, r.yaw).invert(); this.lean.copy(root.quaternion).multiply(body.quaternion).multiply(this.level);
    driver.quaternion.premultiply(this.lean); driver.position.set(0, chassisOf(r.kind).seat.lift + body.position.y, -(VEHICLES[r.kind]?.sit ?? 0)).applyQuaternion(root.quaternion).add(root.position);
  }
  /** Which way the vehicle under somebody points. */
  headingOf(id: number): number | null { return this.ridden.get(id)?.yaw ?? null; }
  update(dt: number, eye: Vec3): void {
    for (const p of this.parked.values()) if (p.moving) this.glide(p, dt);
    for (const { rig: { root } } of this.parked.values()) root.visible = Math.hypot(root.position.x - eye.x, root.position.z - eye.z) < PARKED_SEEN;
    this.t += dt; for (const [id, r] of this.ridden) { if (!r.seen) { this.scene.remove(r.rig.root); this.ridden.delete(id); } r.seen = false; }
    for (const d of this.dogs.values()) this.animate(d, dt);
    for (const f of this.flashes) { f.t -= dt; f.mesh.visible = f.t > 0 && (f.t > BOLT_LIFE * 0.7 || Math.sin(f.t * 90) > 0); if (f.t <= 0) { this.scene.remove(f.mesh); f.mesh.geometry.dispose(); } }
    this.flashes = this.flashes.filter((f) => f.t > 0);
  }
  /** Smoothly after what the server says, over and over in the air, and back on its wheels in the end. */
  private glide(p: Still, dt: number): void {
    const { root, wheels } = p.rig, at = p.at, k = 1 - Math.exp(-16 * dt), bx = p.at.x, bz = p.at.z;
    if (at.distanceTo(p.to) > TUMBLE.jump) at.copy(p.to); else at.lerp(p.to, k);
    const dx = at.x - bx, dz = at.z - bz, yaw = lerpAngle(root.rotation.y, p.yaw, k), along = -(dx * Math.sin(yaw) + dz * Math.cos(yaw)), speed = Math.hypot(dx, dz) / Math.max(dt, 1e-3);
    const flat = Math.round(p.tumble / (Math.PI * 2)) * Math.PI * 2; p.tumble = p.air ? p.tumble - Math.sign(along || 1) * Math.min(TUMBLE.most, speed * TUMBLE.rate) * dt : flat + (p.tumble - flat) * Math.exp(-TUMBLE.settle * dt);
    for (const w of wheels) w.spin.rotation.x -= along / w.radius; if (!p.air && at.distanceTo(p.to) < 0.01 && Math.abs(p.tumble - flat) < 0.01 && Math.abs(yaw - p.yaw) < 0.01) { p.tumble = 0; p.moving = false; }
    root.rotation.set(p.tumble, yaw, p.stand, "YXZ"); root.position.copy(at).add(this.pivot(p.tumble, yaw));
  }
  private off = new THREE.Vector3();
  /** Turning about the middle and not about the ground moves the foot of a vehicle this far. */
  private pivot(tumble: number, yaw: number): THREE.Vector3 { const back = -Math.sin(tumble) * TUMBLE.mid; return this.off.set(Math.sin(yaw) * back, (1 - Math.cos(tumble)) * TUMBLE.mid, Math.cos(yaw) * back); }
  private animate(d: DogView, dt: number): void {
    const p = d.root.position, k = 1 - Math.exp(-13 * dt), bx = p.x, bz = p.z; if (p.distanceTo(d.to) > 6) p.copy(d.to); else p.lerp(d.to, k); d.root.rotation.y = lerpAngle(d.root.rotation.y, d.yaw, 1 - Math.exp(-9 * dt));
    const speed = Math.hypot(p.x - bx, p.z - bz) / Math.max(dt, 1e-3), run = Math.min(1, speed / 6); d.phase += dt * (3 + speed * 1.55); const w = d.phase * 2;
    // A gallop: the front pair and the back pair swing together, a little apart, and the back flexes between them
    d.legs.forEach((l, i) => { const back = i > 1; l.rotation.x = Math.sin(w + (back ? Math.PI * 0.85 : 0) + (i % 2) * 0.45) * 0.85 * run; }); d.root.rotation.x = Math.sin(w + 0.6) * 0.07 * run; p.y += Math.max(0, Math.sin(w)) * 0.05 * run;
    d.head.rotation.x = -0.1 + Math.sin(w + 1) * 0.1 * run; d.tail.rotation.x = 0.65 + run * 0.65; d.tail.rotation.z = Math.sin(this.t * 9) * 0.3 * (1 - run * 0.7);
  }
  clear(): void {
    for (const r of [...this.parked.values(), ...this.ridden.values()].map((q) => q.rig)) this.scene.remove(r.root); for (const d of this.dogs.values()) this.scene.remove(d.root); for (const f of this.flashes) { this.scene.remove(f.mesh); f.mesh.geometry.dispose(); }
    this.parked.clear(); this.ridden.clear(); this.dogs.clear(); this.flashes = [];
  }
}
