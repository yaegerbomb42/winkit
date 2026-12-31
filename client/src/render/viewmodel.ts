import * as THREE from "three";
import { MODE, MOVE, WEAPONS, WP, clamp, gunOf, horizSpeed, lerp, spring, type SimState } from "@winkit/shared";
import { Kit, WEBBING, kitMaterial, setSkin } from "./kit";
import { OwnHolds } from "../own-holds";
import { Grasp } from "./grasp";
import { flashColor, flashSize, spitsFire } from "../gunfire";
import { DRUM, PUMP_TRAVEL } from "./arsenal";
import { LOOK_OVER, lookOver, newPose, ramp, reloading, takingUp, type Pose } from "./gestures";
import { NUT, SLACK } from "./oddities";
import { Sight } from "./reticle";
import { SLIDE_TRAVEL } from "./sidearms";
import { BOW, held, type Held, type Hold } from "./weapons";

const CLOTH = 0x706a55, SKIN_FINE = 2.4;

/** Tapered cylinder between two points. */
function limb(k: Kit, a: [number, number, number], b: [number, number, number], ra: number, rb: number) {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), l = d.length(), e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.divideScalar(l)));
  k.cyl(rb, ra, l, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], [e.x, e.y, e.z], 18);
}
const UP = new THREE.Vector3(0, 1, 0);

/** First-person weapon and arms. Drawn in its own pass so it never clips into walls. */
export class ViewModel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(52, 1, 0.01, 6);
  private rig = new THREE.Group(); private gun = new THREE.Group(); private left = new THREE.Group(); private right = new THREE.Group(); private item!: Held; private hold!: Hold; private weapon = -1; private fit = 0; private flash: THREE.Mesh; private sight = new Sight(); private spare: THREE.Mesh; private bolt = 0;
  private sun = new THREE.DirectionalLight(0xffe2b8, 3); private hemi = new THREE.HemisphereLight(0xc4d6ea, 0x8d7c62, 1.7); private flashLight = new THREE.PointLight(0xffb45e, 0, 2.5);
  /** Walking phase, half a turn per footfall, shared with the camera and the footstep sounds. */
  gait = 0; private fallLag = 0;
  private t = 0; private swayX = 0; private swayY = 0; private kick = 0; private kickR = 0; private kickV = 0; private flashT = 0; private dip = 0; private dipV = 0; private raise = 1; private sprint = 0; private slide = 0; private mantle = 0; private away = 0; private lit = 1; private amb = 1; private speed = 0; private rand = 0; private punch = 0; private punchV = 0; private viewing = -1;

  /** What my hands hold on to instead of the gun. */
  readonly holds = new OwnHolds(); private grasp: Grasp;
  private sleeves: THREE.Material; private skin = 0;
  /** Your own arms wear what you wear. */
  setSkin(i: number): void { if (i !== this.skin) { this.skin = i; setSkin(this.sleeves, i); } }
  constructor(private pbr: boolean, atlas: THREE.Texture) {
    const mat = kitMaterial(pbr, 0.8, SKIN_FINE); this.sleeves = mat; this.grasp = new Grasp(mat); this.scene.add(this.grasp.root);
    const r = new THREE.Mesh(this.buildArm(CLOTH, true), mat), l = new THREE.Mesh(this.buildArm(CLOTH, false), mat);
    this.right.add(r); this.left.add(l); this.gun.add(this.right, this.left);

    const fg = new THREE.PlaneGeometry(0.2, 0.2), uv = fg.attributes.uv!;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5 + uv.getX(i) * 0.25, 0.5 + uv.getY(i) * 0.5);
    this.flash = new THREE.Mesh(fg, new THREE.MeshBasicMaterial({ map: atlas, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, color: new THREE.Color(2.2, 1.8, 1.3) }));
    this.flash.visible = false; this.gun.add(this.flash);
    const k = new Kit(); k.paint(0x962b20, 0.55).cyl(0.0088, 0.0088, 0.05, [0, 0, 0], [Math.PI / 2, 0, 0], 16).paint(0xc79a44, 0.3, 0.85).cyl(0.0095, 0.0095, 0.012, [0, 0, 0.028], [Math.PI / 2, 0, 0], 16);
    this.spare = new THREE.Mesh(k.build(), kitMaterial(pbr, 0.8)); this.spare.visible = false; this.gun.add(this.spare); this.scene.add(this.sight.root);
    this.rig.add(this.gun); this.scene.add(this.rig, this.sun, this.hemi, this.flashLight, this.sun.target);
    this.flashLight.position.set(0.05, -0.05, -0.8); for (let i = WEAPONS.length - 1; i >= 0; i--) this.equip(i, 0);
  }
  /** Puts a weapon in the hands, with everything on it. */
  private equip(i: number, fit: number) {
    if (i === this.weapon && fit === this.fit) return; if (this.item) this.gun.remove(this.item.root); this.weapon = i; this.fit = fit; this.item = held(i, this.pbr, fit); this.hold = this.item.hold; this.gun.add(this.item.root); this.raise = 0; this.sinceFire = 9; this.viewing = -1;
    this.flash.position.copy(this.item.muzzle).z -= 0.03; const c = new THREE.Color(flashColor(i)); (this.flash.material as THREE.MeshBasicMaterial).color.set(c).multiplyScalar(2.2); this.flashLight.color.set(c);
  }
  /** What is in the hands. */
  get model(): Held { return this.item; }
  /** Looks the weapon over, for as long as nothing else is to be done. */
  inspect(): void { if (this.raise >= 1 && this.viewing < 0) this.viewing = 0; }
  private sinceFire = 9; private turn = 0;
  private buildArm(cloth: number, right: boolean) {
    const k = new Kit(), glove = 0x4b4639, pad = 0x2b2923, H = Math.PI / 2;
    if (right) {
      // Hand wrapped round the grip, trigger finger along the receiver
      k.paint(glove, 0.86, 0, WEBBING).round(0.062, 0.088, 0.066, 0.024, [0.006, -0.052, 0.034], [-0.3, 0, 0], 3);
      for (let i = 0; i < 3; i++) k.capsule(0.0098, 0.03, [-0.001, -0.036 - i * 0.021, -0.008 + i * 0.006], [0.1, 0, H], 8).capsule(0.0092, 0.018, [-0.021, -0.036 - i * 0.021, 0.006 + i * 0.006], [H, 0, 0.1], 8);
      k.capsule(0.0088, 0.045, [0.0225, -0.008, -0.02], [H - 0.12, 0, 0], 8).capsule(0.0105, 0.036, [-0.021, -0.012, 0.03], [H - 0.4, 0, 0], 8);
      k.paint(pad, 0.7).round(0.03, 0.03, 0.04, 0.008, [0.034, -0.04, 0.03], [-0.3, 0, 0]); for (let i = 0; i < 3; i++) k.round(0.009, 0.014, 0.012, 0.004, [0.0385, -0.026 - i * 0.016, 0.004 + i * 0.005], [-0.3, 0, 0]);
      k.paint(glove, 0.86, 0, WEBBING); limb(k, [0.012, -0.066, 0.05], [0.045, -0.125, 0.115], 0.03, 0.033);
      k.paint(cloth, 0.93, 0, 1); limb(k, [0.04, -0.115, 0.105], [0.17, -0.33, 0.33], 0.037, 0.055); k.paint(pad, 0.9); limb(k, [0.039, -0.113, 0.103], [0.048, -0.128, 0.119], 0.0395, 0.0395);
    } else {
      // Hand cupping the handguard from below and left; local origin is the grip point
      k.paint(glove, 0.86, 0, WEBBING).round(0.06, 0.036, 0.09, 0.016, [-0.006, -0.032, 0.012], [0, 0, 0.22], 3).round(0.03, 0.052, 0.085, 0.013, [-0.034, -0.008, 0.012], [0, 0, 0.12], 3);
      for (let i = 0; i < 4; i++) k.capsule(0.0098, 0.028, [0.026, -0.014 - (i % 2) * 0.001, -0.021 + i * 0.021], [0, 0, 0.2], 8).capsule(0.0095, 0.02, [0.012, -0.034, -0.021 + i * 0.021], [0, 0, H - 0.3], 8);
      k.capsule(0.0112, 0.05, [-0.026, 0.024, -0.018], [H, 0, -0.2], 8);
      k.paint(pad, 0.7).round(0.011, 0.03, 0.05, 0.005, [-0.05, -0.008, 0.012], [0, 0, 0.12]);
      k.paint(glove, 0.86, 0, WEBBING); limb(k, [-0.024, -0.03, 0.035], [-0.068, -0.078, 0.12], 0.029, 0.031);
      k.paint(cloth, 0.93, 0, 1); limb(k, [-0.062, -0.071, 0.108], [-0.225, -0.25, 0.42], 0.035, 0.054); k.paint(pad, 0.9); limb(k, [-0.0605, -0.069, 0.105], [-0.07, -0.08, 0.124], 0.0375, 0.0375);
      for (let i = 0; i < 4; i++) k.round(0.012, 0.012, 0.015, 0.004, [-0.052, -0.004, -0.02 + i * 0.021], [0, 0, 0.12]); // Knuckles, and a watch over the cuff
      k.paint(0x17191a, 0.45, 0.5); limb(k, [-0.0836, -0.0486, 0.1492], [-0.0862, -0.0379, 0.154], 0.0165, 0.0155); k.paint(0x6fb8a8, 0.12); limb(k, [-0.0862, -0.0379, 0.154], [-0.0864, -0.037, 0.1544], 0.0125, 0.0125); k.paint(pad, 0.8, 0, WEBBING); limb(k, [-0.072, -0.0825, 0.13], [-0.0795, -0.0905, 0.144], 0.0392, 0.0398);
    }
    return k.build();
  }
  resize(aspect: number) { this.camera.aspect = aspect; this.camera.updateProjectionMatrix(); }
  look(dx: number, dy: number) { this.swayX = clamp(this.swayX + dx * 0.9, -0.05, 0.05); this.swayY = clamp(this.swayY + dy * 0.9, -0.04, 0.04); }
  fire() { this.sinceFire = 0; this.kickV += this.hold.kick; this.kickR = Math.random() - 0.5; this.punchV += this.hold.kick * 5.2; this.viewing = -1; this.flashT = spitsFire(this.weapon) ? 0.045 : 0; this.rand = Math.random() * 6; this.bolt = 1; }
  land(v: number) { this.dipV -= clamp(v * 0.05, 0.05, 0.5); }
  spawned() { this.raise = 0; this.viewing = -1; }
  /** Muzzle and ejection port in view space, for tracers and brass. */
  point(which: "muzzle" | "eject", out: THREE.Vector3, cam: THREE.PerspectiveCamera) {
    this.rig.updateMatrixWorld(true);
    out.copy(which === "muzzle" ? this.item.muzzle : this.hold.eject).applyMatrix4(this.gun.matrixWorld);
    const k = Math.tan((cam.fov * Math.PI) / 360) / Math.tan((this.camera.fov * Math.PI) / 360); // Match where it appears on screen
    out.x *= k; out.y *= k;
    return out.applyQuaternion(cam.quaternion).add(cam.position);
  }

  /** `sunlit` 0..1 and `ambient` 0..1 describe the light where the player stands; `sunDir` is in view space. */
  update(s: SimState, ads: number, dt: number, sunlit: number, ambient: number, sunDir: THREE.Vector3, blind: number) {
    const ease = (r: number) => 1 - Math.exp(-r * dt), to = (v: number, g: number, r: number) => v + (g - v) * ease(r);
    this.equip(s.weapon, s.fit); const w0 = gunOf(s.weapon, s.fit), H = this.hold, A = this.item.aim; this.t += dt; this.sinceFire += dt;
    const sp = s.grounded ? horizSpeed(s) : 0;
    this.speed = to(this.speed, sp, 10); this.fallLag = to(this.fallLag, s.grounded ? 0 : clamp(s.vy / 9, -1, 1), 9);
    this.sprint = to(this.sprint, s.sprint ? (s.sprint === 2 ? 1.25 : 1) : 0, 13); this.slide = to(this.slide, s.mode === MODE.slide ? 1 : 0, 11);
    this.mantle = to(this.mantle, s.mode === MODE.mantle ? 1 : 0, 16);
    this.away = to(this.away, Math.max(s.mode === MODE.climb ? 1 : 0, this.holds.right.k), 12);
    this.raise = Math.min(1, this.raise + dt / 0.35);
    this.swayX *= Math.exp(-11 * dt); this.swayY *= Math.exp(-11 * dt);
    this.kickV *= Math.exp(-24 * dt); this.kick = to(this.kick, this.kickV, 40); this.bolt *= Math.exp(-26 * dt);
    const punch = spring(this.punch, this.punchV, 330, 21, dt); this.punch = punch.at; this.punchV = punch.v; const dip = spring(this.dip, this.dipV, 170, 17, dt); this.dip = dip.at; this.dipV = dip.v;

    const hip = 1 - ads, w = this.gait, amt = Math.min(1, this.speed / MOVE.walk) * (hip * 0.9 + 0.05), limp = s.leg * 0.6;
    const bobX = Math.sin(w) * 0.0105 * amt, bobY = -Math.abs(Math.cos(w)) * 0.0115 * amt * (1 + limp * Math.max(0, Math.sin(w)));
    const breathe = Math.sin(this.t * 1.6) * 0.0016 * hip, sprint = this.sprint * hip, rel = this.gesture(s, dt, ads), c = this.cycle(s, w0.interval, ads), low = 1 - this.raise + this.away * 1.1;
    const g = this.gun;
    g.position.set(
      lerp(H.hip[0], -A.sightX, ads) + c.x + bobX * (1 + sprint * 2.2) - this.swayX * (0.35 * hip + 0.03) - sprint * 0.035 + rel.x + this.mantle * 0.03,
      lerp(H.hip[1], -A.sight, ads) + c.y + bobY * (1 + sprint * 1.6) + breathe + this.swayY * (0.3 * hip + 0.02) - sprint * 0.03 - low * 0.26 + this.dip * 0.09 * (hip * 0.8 + 0.2) - this.mantle * 0.13 - this.slide * 0.02 * hip - this.fallLag * 0.026 * (hip * 0.85 + 0.15) + rel.y,
      lerp(H.hip[2], A.adsZ, ads) + c.z + this.kick * lerp(0.03, 0.02, ads) + sprint * 0.05 + rel.z,
    );
    g.rotation.set(
      c.rx + (this.kick * 0.012 * H.climb + this.punch * 0.05 * H.climb) * (hip * 0.8 + 0.2) + this.swayY * 0.7 * hip - sprint * 0.3 - low * 0.9 - this.mantle * 0.5 + rel.rx + this.dip * 0.1 * hip - this.fallLag * 0.07 * hip + Math.cos(w * 2) * 0.006 * amt,
      c.ry - this.swayX * 0.9 * hip + sprint * 0.62 + rel.ry + this.kick * this.kickR * 0.02 * hip + 0.025 * hip + this.mantle * 0.3,
      c.rz + this.swayX * 0.9 * hip + sprint * 0.2 + this.slide * 0.34 * hip + Math.sin(w) * (0.012 + sprint * 0.05) * amt + rel.rz - (this.kick * 0.04 + this.punch * 0.12) * this.kickR * hip,
      "YXZ",
    );
    const it = this.item; if (it.mag) { it.mag.position.set(0, rel.mag, rel.mag * -0.25); it.mag.rotation.x = rel.mag * -1.4; it.mag.visible = rel.mag > -0.42; if (s.weapon === WP.lmg && this.sinceFire < 0.1) it.mag.position.y += Math.sin(this.sinceFire * 70) * 0.0022; }
    if (it.barrels) { this.turn += dt * s.spin * 46; it.barrels.rotation.z = this.turn; if (s.spin > 0.05) { g.position.x += (Math.random() - 0.5) * 0.0016 * s.spin; g.position.y += (Math.random() - 0.5) * 0.0016 * s.spin; } }
    this.left.position.copy(H.guard).add(rel.hand); this.left.rotation.set(H.left[0] + rel.hx, H.left[1], H.left[2] + rel.hz); this.left.visible = s.weapon !== WP.knife && ((s.weapon !== WP.tomahawk && s.weapon !== WP.stars) || s.reload > 0);
    this.action(s, rel, c);
    this.right.position.copy(c.right); this.right.rotation.set(0, 0, 0); this.right.rotation.z = c.wrist;

    this.sight.update(A.reticle, blind < 0.9 && s.reload <= 0 ? clamp((ads - 0.55) * 3, 0, 1) : 0, this.camera.fov);
    this.flashT -= dt; const on = this.flashT > 0;
    this.flash.visible = on; if (on) { this.flash.rotation.z = this.rand; this.flash.scale.setScalar(flashSize(s.weapon, s.fit) * (s.megaT > 0 ? 1.9 : 1) * lerp(0.75, 1.15, this.kickR + 0.5) * lerp(1, 0.6, ads)); }
    this.flashLight.intensity = on ? 1.6 * Math.min(1, flashSize(s.weapon, s.fit)) : 0;
    this.lit = to(this.lit, sunlit, 9); this.amb = to(this.amb, ambient, 5);
    this.sun.position.copy(sunDir); this.sun.intensity = 3.2 * this.lit; this.hemi.intensity = 0.6 + 1.3 * this.amb;
  }
  /** After `update`: puts the hands where they hold on. */
  reach(cam: THREE.PerspectiveCamera): void { this.grasp.update(this.holds, cam, this.camera); if (this.holds.left.k > 0.25) this.left.visible = false; }
  /** Everything on the gun that moves: worked back and home after a shot, turned to the next round, opened to load. */
  private action(s: SimState, rel: Pose, c: { right: THREE.Vector3; rz: number }): void {
    const it = this.item, f = this.sinceFire, u = (a: number, b: number) => ramp(f, a, b), w = gunOf(s.weapon, s.fit); this.spare.visible = rel.round; if (rel.round) this.spare.position.copy(this.left.position).add(SPARE_AT); this.spare.scale.setScalar(s.weapon === WP.launcher ? 1.9 : s.weapon === WP.lever ? 0.62 : 1);
    if (it.slide) { const open = s.ammo === 0 && s.reload <= 0 || (s.reload > 0 && s.ammo === 0 && rel.rack === 0 && s.reload / s.reloadDur > 0.28) ? 1 : 0; it.slide.position.z = SLIDE_TRAVEL * Math.max(open, rel.rack, clamp(1.4 - Math.abs(f - 0.028) * 50, 0, 1)); }
    if (it.pump) { const back = Math.max(u(0.2, 0.36) - u(0.42, 0.6), rel.rack) * PUMP_TRAVEL; it.pump.position.z = back; if (s.reload <= 0 || rel.rack > 0) this.left.position.z += back; }
    if (it.lid) it.lid.rotation.x = rel.lid * 1.25;
    if (it.breech) it.breech.rotation.x = -rel.breech * 0.62;
    if (it.shells) { it.shells.rotation.x = -rel.breech * 0.62; it.shells.visible = rel.shells !== null; const z = rel.shells ?? 0; it.shells.position.set(0, 0.008 + z * 0.55, -0.13 + z); }
    if (it.lever) { const down = Math.max(u(0.1, 0.24) - u(0.28, 0.44), rel.lever); it.lever.rotation.x = down * 0.95; c.right.y -= down * 0.045; c.right.z -= down * 0.05; }
    if (it.glow) { it.glow(Math.max(s.spin, 1 - f * 3)); if (s.spin > 0.05) { const shake = 0.0011 * s.spin; this.gun.position.x += (Math.random() - 0.5) * shake; this.gun.position.y += (Math.random() - 0.5) * shake; } }
    if (s.weapon === WP.crossbow || s.weapon === WP.quarrel) { const at = rel.string ?? (s.ammo > 0 ? NUT : SLACK + Math.sin(f * 170) * 0.014 * Math.exp(-f * 26)); it.string!(at); it.arrow!.visible = s.reload > 0 ? rel.bolt !== null : s.ammo > 0; it.arrow!.position.z = NUT + (rel.bolt ?? 0) - 0.004; }
    if (!it.drum) return;
    const step = s.weapon === WP.launcher ? (Math.PI * 2) / 6 : Math.PI / 3, goal = (w.magazine - s.ammo) * step; this.drum += (goal - this.drum) * Math.min(1, s.reload > 0 ? 0.2 : u(0.05, 0.16)); it.drum.rotation.z = this.drum;
    if (s.weapon === WP.revolver) { const t = s.reload > 0 ? 1 - s.reload / s.reloadDur : 0, out = ramp(t, 0.12, 0.2) - ramp(t, 0.78, 0.86); it.drum.position.set(DRUM[0] - out * 0.036, DRUM[1] - out * 0.016, DRUM[2]); }
  }
  private drum = 0;
  private act = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, wrist: 0, right: new THREE.Vector3() };
  /** What the hands do between shots: work the bolt, draw the next arrow, throw and reach for another tomahawk. All of it is timed by the simulation. */
  private cycle(s: SimState, interval: number, ads: number) {
    const c = this.act, it = this.item, f = this.sinceFire, u = (a: number, b: number) => { const k = clamp((f - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); }, hip = 1 - ads; c.x = c.y = c.z = c.rx = c.ry = c.rz = c.wrist = 0; c.right.set(0, 0, 0);
    if (it.bolt) { // Up, back, forward, down
      const up = u(0.2, 0.3) - u(0.78, 0.88), back = u(0.32, 0.46) - u(0.58, 0.74), on = u(0.12, 0.22) - u(0.86, 1); it.bolt.position.set(-0.052 * Math.sin(up * 1.1) * 0, 0, back * 0.082); it.bolt.rotation.z = 0; it.bolt.position.y = 0;
      c.right.set(0.026 * on, 0.066 * on, (-0.035 + back * 0.082) * on); c.rz = (-0.16 * on - 0.05 * back) * (hip * 0.8 + 0.2); c.rx = 0.05 * on * hip; c.y = -0.012 * on;
    } else if (s.weapon === WP.bow && it.string) { // String home, a new arrow from the quiver, back to the cheek
      const wait = s.reload > 0 ? 0 : clamp(1 - s.fireCd / interval, 0, 1), e = (a: number, b: number) => { const k = clamp((wait - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); }, full = lerp(BOW.nock - 0.09, BOW.nock, ads), pull = s.reload > 0 ? 0 : e(0.5, 1), z = lerp(BOW.rest, full, pull) + (f < 0.12 ? Math.sin(f * 190) * 0.012 * Math.exp(-f * 32) : 0);
      it.string(z); it.arrow!.visible = s.ammo > 0 && s.reload <= 0 && wait > 0.3; it.arrow!.position.z = z + (1 - e(0.3, 0.52)) * 0.16; it.arrow!.position.y = -(1 - e(0.3, 0.52)) * 0.05;
      c.right.set(0.004, 0.012 - (1 - e(0.16, 0.45)) * 0.12, z + 0.02 + (1 - e(0.16, 0.45)) * 0.34); c.wrist = 0.5; c.rz = -0.42 * hip - 0.08; c.x = 0.02 * hip; c.rx = -0.02 * (1 - pull);
    } else if (it.axe) {
      const has = s.ammo > 0 && s.reload <= 0, out = u(0, 0.07), back = u(0.13, interval), swing = out * (1 - back); it.axe.visible = has ? f > 0.13 : false; if (f < 0.045 && s.reload <= 0) it.axe.visible = true;
      const low = has ? 0 : 1; c.rx = 0.2 - swing * 1.75; c.z = -0.16 * swing; c.y = 0.07 * swing - (f < interval ? Math.sin(clamp((f - 0.1) / (interval - 0.1), 0, 1) * Math.PI) * 0.17 : 0) - low * 0.1; c.x = -0.07 * swing; c.rz = 0.16 * hip - swing * 0.35; c.ry = 0.25 * hip; c.wrist = 0.12;
    } else if (it.knife) { // A slash from the shoulder, right to left and back
      const cut = u(0, 0.075) - u(0.13, interval), arc = Math.sin(clamp(f / 0.2, 0, 1) * Math.PI); c.rx = -0.62 - cut * 0.75; c.rz = 0.42 * hip + cut * 1.0; c.ry = 0.3 - cut * 0.35; c.x = -0.2 * cut; c.y = 0.03 * arc - 0.02 * cut; c.z = -0.13 * arc;
    }
    return c;
  }
  private pose = newPose();
  /** Loading, taking up and looking over, one on top of the other. */
  private gesture(s: SimState, dt: number, ads: number): Pose {
    const p = reloading(this.pose, s, this.hold); takingUp(p, this.raise, s.weapon); if (this.viewing < 0) return p;
    this.viewing += dt; if (this.viewing > LOOK_OVER || ads > 0.05 || s.reload > 0 || s.sprint || s.spin > 0 || s.mode === MODE.climb || s.mode === MODE.mantle) { this.viewing = -1; return p; } lookOver(p, this.viewing, s.weapon); return p;
  }
}
/** From the left hand to what it holds between its fingers. */
const SPARE_AT = new THREE.Vector3(0.012, 0.03, -0.045);
