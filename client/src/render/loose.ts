import * as THREE from "three";
import { DT, WEAPONS, WP, flightAdvance, flightStep, isWeaponItem, type Drop, type Flyer, type GameMap, type Resting, type Vec3, type WorldPhysics } from "@winkit/shared";
import type { Quality } from "../settings";
import { scanMaterial, scans } from "./gun";
import { Kit, kitMaterial } from "./kit";
import { addGrenade } from "./arsenal";
import { PILLAR, pillarScale } from "./pillar";
import { worldDart, worldStar } from "./trinkets";
import { addWorldWeapon, worldArrow } from "./weapons";

/** Small things that fly and stay where they stuck. */
type Small = typeof WP.stars | typeof WP.blowdart;
const isSmall = (w: number): w is Small => w === WP.stars || w === WP.blowdart;
interface Stuck { x: number; y: number; z: number; q: THREE.Quaternion; s: number; weapon: number }
interface Air { f: Flyer; id: number; acc: number; turn: number; age: number; done: boolean; /** Where it appeared to leave from, blended away over the first metres. */ ox: number; oy: number; oz: number }
const ARROWS = 60, AXES = 60, SHELLS = 16, SMALL = 60, NEAR = 24, KINDS = ["med", "armor"] as const, FWD = new THREE.Vector3(0, 0, -1), UP = new THREE.Vector3(0, 1, 0);
/** Metres within which a gun on the ground is drawn. */
const GUN_RANGE = 75;
const GLOW: Record<string, number> = { med: 0x7fe0a0, armor: 0x7fb8ff };

/** Everything that lies about or flies: arrows, tomahawks, and things to pick up. Each kind is one instanced draw. */
export class Loose {
  private air: Air[] = []; private stuck: Stuck[] = []; private rest = new Map<number, Resting>();
  private arrows: THREE.InstancedMesh; private axes: THREE.InstancedMesh; private shells: THREE.InstancedMesh; private small: Record<Small, THREE.InstancedMesh>; private streaks: THREE.InstancedMesh; private things: Record<(typeof KINDS)[number], THREE.InstancedMesh>; private guns: THREE.InstancedMesh[]; private halos: THREE.InstancedMesh;
  private map: GameMap | null = null; private gone = new Set<number>(); private near: number[] = []; private nextNear = 0; private dropped = new Map<number, Drop>();
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private p = new THREE.Vector3(); private s = new THREE.Vector3(); private d = new THREE.Vector3(); private c = new THREE.Color();
  /** Mine, so they can be shown on the map. */ me = 0;
  constructor(scene: THREE.Scene, private quality: Quality) {
    const inst = (g: THREE.BufferGeometry, m: THREE.Material, n: number, shadow = false) => { const i = new THREE.InstancedMesh(g, m, n); i.count = 0; i.frustumCulled = false; i.castShadow = shadow && quality.playerShadows; i.receiveShadow = shadow; i.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(i); return i; }, pbr = quality.pbr;
    this.arrows = inst(worldArrow(), kitMaterial(pbr), ARROWS + 20); this.axes = inst(scans.axe.geo, scanMaterial(scans.axe.sheet, pbr, 1), AXES, true); const shell = new Kit(); addGrenade(shell, false); this.shells = inst(shell.build(), kitMaterial(pbr), SHELLS);
    this.small = { [WP.stars]: inst(worldStar(), kitMaterial(pbr), SMALL), [WP.blowdart]: inst(worldDart(), kitMaterial(pbr), SMALL) };
    this.streaks = inst(new THREE.CylinderGeometry(0.012, 0.002, 1, 5, 1, true).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false }), 40);
    this.things = { med: inst(scans.med.geo, scanMaterial(scans.med.sheet, pbr, 1, 0.8), NEAR, true), armor: inst(scans.armor.geo, scanMaterial(scans.armor.sheet, pbr, 1, 0.8), NEAR, true) };
    const steel = kitMaterial(pbr, 0.8); this.guns = WEAPONS.map((_, i) => inst(lying(i), steel, NEAR * 2, true));
    this.halos = inst(new THREE.CylinderGeometry(0.34, 0.42, 1.5, 20, 1, true).translate(0, 0.75, 0), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { t: { value: 0 } },
      vertexShader: "varying vec2 u; varying vec3 c; void main(){ u = uv; c = instanceColor; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.); }",
      fragmentShader: "varying vec2 u; varying vec3 c; uniform float t; void main(){ float a = pow(1. - u.y, 2.2) * (.75 + .25 * sin(u.y * 26. - t * 5.)); gl_FragColor = vec4(c * a * .55, 1.); }" }), NEAR * 4); this.halos.setColorAt(0, this.c.setHex(0xffffff));
  }
  setMap(m: GameMap, gone: number[]) { this.map = m; this.gone = new Set(gone); this.clear(); this.nextNear = 0; }
  setGone(g: number[]) { this.gone = new Set(g); this.nextNear = 0; }
  clear() { this.air = []; this.stuck = []; this.rest.clear(); this.dropped.clear(); }
  setItem(i: number, on: boolean) { if (on) this.gone.delete(i); else this.gone.add(i); this.nextNear = 0; const it = this.map?.items[i]; return it ?? null; }
  setDrops(list: Drop[]) { this.dropped = new Map(list.map((d) => [d.id, d])); }
  addDrop(d: Drop) { this.dropped.set(d.id, d); }
  takeDrop(id: number) { const d = this.dropped.get(id) ?? null; this.dropped.delete(id); return d; }
  /** Smoke still on its way out of the machine, for whoever draws it. */
  *puffs(): Generator<Flyer> { for (const a of this.air) if (a.f.weapon === WP.smoker && !a.done) yield a.f; }
  drops() { return this.dropped.values(); }

  // ---- In the air

  /** `from` is the hand or string it is seen to leave. Local throws come in with id 0 and learn their real id later. */
  fly(f: Flyer, from: Vec3 | null) { this.air.push({ f: { ...f }, id: f.id, acc: 0, turn: 0, age: 0, done: false, ox: from ? from.x - f.x : 0, oy: from ? from.y - f.y : 0, oz: from ? from.z - f.z : 0 }); if (this.air.length > 40) this.air.shift(); }
  /** What was on the weapon that sent this one; 0 if it was never seen. */
  fitOf(id: number): number { return this.air.find((a) => a.id === id)?.f.fit ?? 0; }
  /** The server confirmed one of our own throws. */
  name(id: number, weapon: number) { const a = this.air.find((q) => q.id === 0 && q.f.weapon === weapon); if (a) a.id = id; return !!a; }
  land(id: number, at: Vec3, _n: Vec3, body: boolean, rest: Resting | null) {
    const i = this.air.findIndex((q) => q.id === id), a = i >= 0 ? this.air[i]! : null; if (a) this.air.splice(i, 1);
    if (rest) this.rest.set(rest.id, rest); else if (!body && a && (isShaft(a.f.weapon) || isSmall(a.f.weapon)) && at.y > -20) this.plant(a.f.weapon, at, this.d.set(a.f.vx, a.f.vy, a.f.vz).normalize(), a.f.mega);
  }
  private plant(weapon: number, at: Vec3, d: THREE.Vector3, mega: boolean) { const q = new THREE.Quaternion().setFromUnitVectors(FWD, d), k = (weapon === WP.stars ? 0.07 : weapon === WP.blowdart ? 0.13 : 0.62) * (mega ? 2.6 : 1); this.stuck.push({ x: at.x - d.x * k, y: at.y - d.y * k, z: at.z - d.z * k, q, s: mega ? 2.6 : 1, weapon }); if (this.stuck.length > ARROWS) this.stuck.shift(); }
  adopt(list: Resting[]) { for (const r of list) this.rest.set(r.id, r); }
  collect(id: number) { const r = this.rest.get(id) ?? null; this.rest.delete(id); return r; }
  /** The light over things to pick up; off while the winner walks, as it would stand between them and the camera. */
  glow(on: boolean): void { this.halos.visible = on; }
  taken(i: number) { return this.gone.has(i); }
  *mine() { for (const r of this.rest.values()) if (r.owner === this.me) yield r; }

  update(dt: number, now: number, cam: THREE.Vector3, phys: WorldPhysics, touch: (a: Flyer, len: number, dx: number, dy: number, dz: number) => boolean) {
    let na = 0, nx = 0, ns = 0, ng = 0; const n: Record<Small, number> = { [WP.stars]: 0, [WP.blowdart]: 0 }, put = (w: Small) => { if (n[w] < SMALL) this.small[w].setMatrixAt(n[w]++, this.m.compose(this.p, this.q, this.s)); };
    for (let i = this.air.length - 1; i >= 0; i--) {
      const a = this.air[i]!, f = a.f; a.age += dt; a.acc += dt; if (a.age > 7 || (a.done && a.age > 1.2 && a.id === 0)) { this.air.splice(i, 1); continue; }
      while (a.acc >= DT && !a.done) { a.acc -= DT; const s = flightStep(f, phys); if (touch(f, s.length, s.dx, s.dy, s.dz)) { a.done = true; break; } if (flightAdvance(f, s)) a.done = true; }
      if (a.done && f.weapon !== WP.tomahawk) continue; // Waiting for the server to say where it ended
      const v = Math.hypot(f.vx, f.vy, f.vz), k = Math.exp(-a.age * 16), t = a.done ? 0 : a.acc, s = f.mega ? 2.6 : 1; this.d.set(f.vx / v, f.vy / v, f.vz / v); this.p.set(f.x + f.vx * t + a.ox * k, f.y + f.vy * t + a.oy * k, f.z + f.vz * t + a.oz * k); this.q.setFromUnitVectors(FWD, this.d);
      if (ns < 40 && !a.done) { const l = Math.min(isShaft(f.weapon) || f.weapon === WP.blowdart ? 5 : 1.6, v * a.age), c = this.p.clone().addScaledVector(this.d, -l / 2); this.streaks.setMatrixAt(ns++, this.m.compose(c, this.q, this.s.set(s * 1.6, s * 1.6, l))); }
      if (isShaft(f.weapon)) { this.p.addScaledVector(this.d, 0.6); this.arrows.setMatrixAt(na++, this.m.compose(this.p, this.q, this.s.setScalar(s))); }
      else if (f.weapon === WP.smoker) continue; // Smoke, drawn by whoever draws smoke
      else if (isSmall(f.weapon)) { if (f.weapon === WP.stars) { a.turn -= dt * 34; this.q.multiply(new THREE.Quaternion().setFromAxisAngle(RIGHT, a.turn)); } this.s.setScalar(s); put(f.weapon); }
      else if (f.weapon === WP.launcher) { if (ng < SHELLS) { a.turn += dt * 9; this.q.multiply(new THREE.Quaternion().setFromAxisAngle(FWD, a.turn)); this.shells.setMatrixAt(ng++, this.m.compose(this.p, this.q, this.s.setScalar(s * 1.5))); } }
      else if (nx < AXES) { a.turn -= a.done ? 0 : dt * 25; this.q.setFromAxisAngle(UP, Math.atan2(-this.d.x, -this.d.z)).multiply(new THREE.Quaternion().setFromAxisAngle(RIGHT, a.turn)); this.p.addScaledVector(this.d.set(0, -0.12, 0).applyQuaternion(this.q), s); this.axes.setMatrixAt(nx++, this.m.compose(this.p, this.q, this.s.setScalar(s))); }
    }
    for (const r of this.stuck) if (isSmall(r.weapon)) { this.p.set(r.x, r.y, r.z); this.q.copy(r.q); this.s.setScalar(r.s); put(r.weapon); } else this.arrows.setMatrixAt(na++, this.m.compose(this.p.set(r.x, r.y, r.z), r.q, this.s.setScalar(r.s)));
    for (const r of this.rest.values()) { // Blade in the wall or the ground, handle sticking out
      if (nx >= AXES) break; this.d.set(r.nx, r.ny, r.nz); const yaw = Math.abs(r.ny) > 0.7 ? r.id * 1.7 : Math.atan2(r.nx, r.nz), tilt = Math.abs(r.ny) > 0.7 ? -1.0 : 0.15; this.q.setFromAxisAngle(UP, yaw).multiply(new THREE.Quaternion().setFromAxisAngle(RIGHT, Math.abs(r.ny) > 0.7 ? tilt : -tilt));
      const edge = new THREE.Vector3(0, 0.25, -0.09).applyQuaternion(this.q); this.axes.setMatrixAt(nx++, this.m.compose(this.p.set(r.x, r.y, r.z).sub(edge), this.q, this.s.setScalar(1)));
    }
    this.arrows.count = na; this.axes.count = nx; this.streaks.count = ns; this.shells.count = ng; const small = this.small; small[WP.stars].count = n[WP.stars]; small[WP.blowdart].count = n[WP.blowdart]; for (const i of [this.arrows, this.axes, this.streaks, this.shells, small[WP.stars], small[WP.blowdart]]) i.instanceMatrix.needsUpdate = true;
    this.items(now, cam);
  }
  private items(now: number, cam: THREE.Vector3) {
    const m = this.map; if (!m) return; const t = now / 1000;
    if (now > this.nextNear) { this.nextNear = now + 300; const list: [number, number][] = []; m.items.forEach((it, i) => { if (this.gone.has(i)) return; const d = Math.hypot(it.x - cam.x, it.z - cam.z, it.y - cam.y); if (d < GUN_RANGE) list.push([d, i]); }); this.near = list.sort((a, b) => a[0] - b[0]).slice(0, this.quality.preset === "low" ? 8 : NEAR).map(([, i]) => i); }
    const n = { med: 0, armor: 0 }; let h = 0; const lie = (w: number) => { const g = this.guns[w]; if (g && g.count < NEAR * 2) g.setMatrixAt(g.count++, this.m); }; for (const g of this.guns) g.count = 0;
    for (const i of this.near) { if (this.gone.has(i)) continue;
      const it = m.items[i]!, k = it.kind, spin = t * 1.1 + i * 1.9, y = it.y + (isWeaponItem(k) ? 0.28 : 0.42) + Math.sin(t * 2 + i) * 0.06; this.q.setFromAxisAngle(UP, spin);
      if (isWeaponItem(k)) { this.m.compose(this.p.set(it.x, y + 0.12, it.z), this.q, this.s.setScalar(1)); lie(WP[k]); }
      else this.things[k].setMatrixAt(n[k]++, this.m.compose(this.p.set(it.x, y, it.z), this.q, this.s.setScalar(1)));
      this.halos.setMatrixAt(h, this.m.compose(this.p.set(it.x, it.y + 0.02, it.z), this.q, this.s.setScalar(1))); this.halos.setColorAt(h++, this.c.setHex(GLOW[k] ?? 0xffd08a));
    }
    for (const d of this.dropped.values()) {
      const far = Math.hypot(d.x - cam.x, d.y - cam.y, d.z - cam.z); if (h >= NEAR * 4 || far > (d.fallen ? PILLAR.range : GUN_RANGE)) continue;
      this.q.setFromAxisAngle(UP, t + d.id); if (far < GUN_RANGE) { this.m.compose(this.p.set(d.x, d.y + 0.35, d.z), this.q, this.s.setScalar(1)); lie(d.weapon); }
      if (d.fallen) { const { width, height } = pillarScale(far); this.s.set(width, height, width); } else this.s.setScalar(1);
      this.halos.setMatrixAt(h, this.m.compose(this.p.set(d.x, d.y + 0.02, d.z), this.q, this.s)); this.halos.setColorAt(h++, this.c.setHex(d.fallen ? PILLAR.color : 0xffd08a));
    }
    for (const k of KINDS) { this.things[k].count = n[k]; this.things[k].instanceMatrix.needsUpdate = true; }
    for (const g of this.guns) { g.visible = g.count > 0; g.instanceMatrix.needsUpdate = true; }
    this.halos.count = h; this.halos.instanceMatrix.needsUpdate = true; if (this.halos.instanceColor) this.halos.instanceColor.needsUpdate = true; (this.halos.material as THREE.ShaderMaterial).uniforms.t!.value = t;
  }
  static speed(w: number) { return WEAPONS[w]?.flight?.speed ?? 0; }
}
/** What another player would carry, centred so it turns on the spot, and small things a little larger so they can be found. */
function lying(i: number): THREE.BufferGeometry { const k = new Kit(); addWorldWeapon(k, i); const g = k.build(), s = i === WP.pistol || i === WP.knife || i === WP.stars ? 1.5 : 1; g.center(); return g.rotateX(i === WP.bow || i === WP.tomahawk ? 0 : 0.12).scale(s, s, s); }
/** Flies like an arrow and is drawn as one. */
const isShaft = (weapon: number): boolean => weapon === WP.bow || weapon === WP.crossbow || weapon === WP.quarrel;
const RIGHT = new THREE.Vector3(1, 0, 0);
