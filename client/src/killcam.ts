import { driving } from "./render/vehicles";
import * as THREE from "three";
import { REGION_NAMES, WEAPONS, FL, WP, castOf, clamp, fatalShot, lerp, lerpAngle, rideOf, type EntitySample, type KillClip, type Prop, type WorldPhysics } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { flashColor, flashSize, spitsFire } from "./gunfire";
import { BorrowedEyes, STRIDE, boreMesh, type Hands } from "./eyes";
import { BORE, BREECH, CLASSIC, CLEAR, FALLS, ease, fallShot, hitShot, leadTick, openShot, rideShot, type Cut, type Line, type Shot } from "./film";
import { choose, inTheWay } from "./leaves";
import { scanMaterial, scans } from "./render/gun";
import { worldDart, worldStar } from "./render/trinkets";
import { kitMaterial } from "./render/kit";
import type { View } from "./render/view";
import { worldArrow } from "./render/weapons";

/** The barrel the camera flies through, in metres: wide, so that its walls stay out of the lens. The bullet fills it and is its own size again outside. */
const BORE_WIDE = 0.1, BORE_LONG = 1.6, FILLS = 5;
/** Ticks before the shot at which the film at the end of a match begins. */
const CLASSIC_LEAD = 90;
/** What flies out of a weapon that has no bullets. */
const THROWN: Readonly<Record<number, () => THREE.BufferGeometry>> = { [WP.stars]: worldStar, [WP.blowdart]: worldDart };

/** From the angles in `film.ts` to the horizontal ones of the settings. */
const WIDEN = 1.55;

/** Rebuilds a recorded kill in the live scene from its event data. */
export class KillCam {
  private t = 0; private clip: KillClip | null = null; private bullet: THREE.Object3D; private slug: THREE.Mesh; private arrow: THREE.Mesh | null = null; private axe: THREE.Mesh | null = null; private trail: THREE.Mesh; private fired = new Set<number>(); private struck = false; private done: () => void = () => {};
  /** Everybody in the clip, with the last frame they are in, and who of them has fallen. */ private cast = new Map<number, number>(); private fell = new Set<number>();
  private look = new THREE.Vector3(); private pos = new THREE.Vector3(); private line: Line = { o: new THREE.Vector3(), e: new THREE.Vector3(), dir: new THREE.Vector3(), side: new THREE.Vector3() }; private fov = 60; private cut: Cut = CLASSIC;
  private eyes = new BorrowedEyes(); private bore = boreMesh(BORE_WIDE, BORE_LONG); private small = new Map<number, THREE.Mesh>();
  /** The gun to draw in front of the camera while it looks through the killer's eyes. */
  hands: Hands | null = null;
  caption = "";
  constructor(private view: View, public phys: WorldPhysics, private audio: AudioSystem) {
    const profile = [[0, 0.5], [0.12, 0.42], [0.3, 0.2], [0.36, 0], [0.36, -0.5], [0, -0.5]].map(([x, y]) => new THREE.Vector2(x! * 0.02, y! * 0.05));
    this.bullet = new THREE.Group(); this.slug = new THREE.Mesh(new THREE.LatheGeometry(profile.map((p) => p).reverse(), 20).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xb8783f, metalness: 0.9, roughness: 0.28, side: THREE.DoubleSide })); this.bullet.add(this.slug);
    this.trail = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.002, 1, 10, 1, true).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false }));
    for (const m of [this.bullet, this.trail, this.bore]) { m.visible = false; view.scene.add(m); }
  }
  get playing() { return this.clip !== null; }
  /** Whether a clip holds what a film needs: the shot, and both of them there at the end. */
  static shows(c: KillClip): boolean { const last = c.frames.at(-1) ?? []; return fatalShot(c) !== null && [c.killer, c.victim].every((id) => last.some((e) => e.id === id)); }
  /** Seconds this film has run. */
  get seconds(): number { return this.t; }
  /** Plays a clip that `shows`. */
  play(clip: KillClip, done: () => void, cut: Cut = CLASSIC): void {
    this.view.clearPeople(); this.view.chutes.clear(); this.clip = clip; this.cast = castOf(clip); this.fell.clear(); this.t = 0; this.bullet.scale.setScalar(1); this.fired.clear(); this.struck = false; this.done = done; this.lastAct = -1; this.eyes.reset(); this.hands = null;
    const w = clip.weapon.id, q = this.view.quality.pbr; const shaft = w === WP.bow || w === WP.crossbow || w === WP.quarrel; if (shaft && !this.arrow) { this.arrow = new THREE.Mesh(worldArrow().rotateY(Math.PI).translate(0, 0, -0.6), kitMaterial(q)); this.bullet.add(this.arrow); } if (w === WP.tomahawk && !this.axe) { this.axe = new THREE.Mesh(scans.axe.geo.clone().translate(0, -0.12, 0).rotateY(Math.PI), scanMaterial(scans.axe.sheet, q, 1)); this.bullet.add(this.axe); }
    const make = THROWN[w]; if (make && !this.small.has(w)) { const m = new THREE.Mesh(make().rotateY(Math.PI), kitMaterial(q)); this.small.set(w, m); this.bullet.add(m); } for (const [id, m] of this.small) m.visible = id === w;
    this.slug.visible = !shaft && !make && w !== WP.tomahawk; this.slug.scale.setScalar(clip.weapon.mega ? 3.4 : w === WP.minigun ? 0.6 : w === WP.shotgun || w === WP.double ? 0.5 : w === WP.launcher ? 4 : 1); if (this.arrow) this.arrow.visible = shaft; if (this.axe) this.axe.visible = w === WP.tomahawk;
    const s = fatalShot(clip)!, o = new THREE.Vector3(...s.o), e = new THREE.Vector3(...s.e), dir = e.clone().sub(o).normalize();
    this.line = { o, e, dir, side: new THREE.Vector3(-dir.z, 0, dir.x).normalize() };
    this.cut = cut === CLASSIC ? cut : this.unblocked(clip, cut);
    this.caption = `${WEAPONS[w]?.name ?? ""} · ${clip.distance} m · ${REGION_NAMES[clip.region]}`;
    this.pos.copy(o); this.look.copy(e);
  }
  stop() { if (!this.clip) return; this.clip = null; this.hands = null; this.bullet.visible = this.trail.visible = this.bore.visible = false; this.view.clearPeople(); this.view.chutes.clear(); this.done(); }

  private frame(tick: number, id: number): EntitySample | null {
    const c = this.clip!, f = clamp((tick - c.start) / c.step, 0, c.frames.length - 1), i = Math.floor(f), k = f - i;
    const a = c.frames[i]!.find((e) => e.id === id), b = c.frames[Math.min(i + 1, c.frames.length - 1)]!.find((e) => e.id === id);
    if (!a || !b) return b ?? a ?? null;
    return { id, flags: a.flags, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), yaw: lerpAngle(a.yaw, b.yaw, k), pitch: lerp(a.pitch, b.pitch, k), eye: lerp(a.eye, b.eye, k), head: lerpAngle(a.head ?? 0, b.head ?? 0, k), size: lerp(a.size, b.size, k), weapon: a.weapon, fit: a.fit };
  }
  /** Keeps a camera position on this side of any wall between it and its subject. */
  private clearView(from: THREE.Vector3, to: THREE.Vector3) {
    const d = to.distanceTo(from); if (d < 0.01) return to;
    const v = to.clone().sub(from).divideScalar(d), h = this.phys.rayDistance(from.x, from.y, from.z, v.x, v.y, v.z, d + 0.2);
    return h >= 0 ? to.copy(from).addScaledVector(v, Math.max(0.05, h - 0.2)) : to;
  }

  /** The same film with another view of the fall where leaves would hide it. */
  private unblocked(c: KillClip, cut: Cut): Cut {
    const victim = this.frame(c.tick, c.victim)!, props = this.phys.map.props;
    return { ...cut, fall: choose(FALLS, cut.fall, (v) => [0.1, 0.35, 0.65, 0.95].reduce((n, k) => n + this.hidden(props, fallShot(v, victim, this.line, k)), 0)) };
  }
  /** Leaves over the first metres a camera looks through. */
  private hidden(props: readonly Prop[], shot: Shot): number {
    const pos = this.clearView(shot.from, shot.pos), ahead = shot.look.clone().sub(pos); return inTheWay(props, pos, pos.clone().add(ahead.clampLength(0, 4)));
  }

  /** `clock` is the time that really passed: on a slow machine bodies move by small steps, but the film lasts no longer. */
  update(dt: number, clock = dt): void {
    const c = this.clip; if (!c) return;
    this.t += clock;
    const { act, k } = this.moment(), own = this.cut.open === "eyes", back = own ? c.tick - c.start : Math.min(CLASSIC_LEAD, c.tick - c.start);
    // Clip time runs up to the shot, nearly stops for the bullet, then lets the body fall.
    const tick = act > 0 ? c.tick : own ? leadTick(c, this.cut.acts[0], this.t) : c.tick - back * (1 - Math.pow(k, 0.85));
    this.hands = null; this.pose(c, tick, act, act === 0 ? (own ? dt : dt * 0.6) : act === 3 ? dt * 0.75 : dt * 0.05);
    this.shoot(c, tick, act, back);
    this.film(this.shot(c, tick, act, k, dt), act, dt);
    if (this.t >= this.cut.acts.reduce((a, b) => a + b, 0)) this.stop();
  }
  /** Which act it is, and how far through it from 0 to 1. */
  private moment(): { act: number; k: number } {
    let t = this.t; const acts = this.cut.acts, last = acts.length - 1;
    for (let act = 0; act < last; act++) { if (t < acts[act]!) return { act, k: t / acts[act]! }; t -= acts[act]!; }
    return { act: last, k: Math.min(1, t / acts[last]!) };
  }
  /** Puts everybody where they were. Nobody blocks the camera that looks through their eyes. */
  private pose(c: KillClip, tick: number, act: number, dt: number): void {
    for (const [id, last] of this.cast) {
      if (this.fell.has(id) || (id === c.victim && this.struck)) continue;
      if (last < c.frames.length - 1 && tick >= c.start + last * c.step) { this.fell.add(id); const at = c.frames[last]!.find((q) => q.id === id)!; this.view.kill(id, at, Math.sin(at.yaw), Math.cos(at.yaw)); continue; } // Somebody else got them meanwhile
      const e = this.frame(tick, id); if (!e) continue;
      const s = this.view.actor(id, e.weapon).soldier, inside = act === 2 ? this.cut.hit === "eyes" && id === c.victim : id === c.killer && (act === 0 ? this.cut.open === "eyes" : act === 1 && this.cut.ride === "pov");
      const kind = rideOf(e.flags); s.root.visible = !inside; s.update(kind ? driving(e, kind, this.view.machines.headingOf(id) ?? e.head ?? e.yaw) : e, dt, null, this.phys); if (inside) continue;
      if (kind) { this.view.machines.ride(id, kind, e.x, e.y, e.z, e.yaw, dt, e.head ?? null, { turbo: (e.flags & FL.sprint) !== 0, grounded: (e.flags & FL.grounded) !== 0 }); this.view.machines.carry(id, s.root); }
      if (e.flags & FL.chute) this.view.chutes.carry(id, e);
    }
    this.view.chutes.update(dt);
  }
  /** Fires the killer's gun again. The pellets of one shell are one shot. */
  private shoot(c: KillClip, tick: number, act: number, back: number): void {
    const killer = this.view.actors.get(c.killer)?.soldier, own = act === 0 && this.cut.open === "eyes";
    for (const s of c.shots) {
      if (s.tick > tick + 0.01 || this.fired.has(s.tick) || (s.tick >= c.tick && act === 0)) continue;
      this.fired.add(s.tick); if (s.tick < c.tick - back || !killer) continue;
      const e = own ? this.frame(s.tick, c.killer) : null, w = e?.weapon ?? c.weapon.id, fit = e?.fit ?? c.weapon.fit;
      if (own) { this.view.vm.fire(); this.audio.ownShot(w, c.weapon.mega, fit); continue; }
      const m = killer.muzzle, d = new THREE.Vector3(...s.e).sub(m).normalize(); killer.fire();
      if (spitsFire(w) && !WEAPONS[w]?.flight) this.view.effects.muzzle(m, d.x, d.y, d.z, false, flashSize(w, fit), flashColor(w)); this.audio.ownShot(w, c.weapon.mega, fit);
    }
  }
  /** Moves the bullet and says where to film from. */
  private shot(c: KillClip, tick: number, act: number, k: number, dt: number): Shot {
    const l = this.line, victim = this.frame(c.tick, c.victim)!;
    this.bore.visible = false; if (act === 0) return this.lead(this.frame(tick, c.killer)!, this.frame(Math.max(c.start, tick - STRIDE), c.killer)!, k, dt);
    if (act === 1 && this.cut.ride === "pov") return this.fly(k);
    if (act === 1) return rideShot(this.cut.ride, this.place(0.86 * (0.5 * k + 0.5 * ease(k))), l, k); // Slow out of the barrel, quick through the middle, slow again near the target
    const HIT = 0.72; if ((act === 3 || k >= HIT) && !this.struck) this.strike(victim);
    if (act === 3) { this.bullet.visible = this.trail.visible = false; return fallShot(this.cut.fall, victim, l, k); }
    this.place(lerp(0.86, 1, Math.min(1, k / HIT))); if (this.struck) this.bullet.visible = this.trail.visible = false;
    const shot = hitShot(this.cut.hit, this.bullet.position, victim, l, k); if (!this.struck || this.cut.hit !== "eyes") return shot;
    const drop = 1 - Math.exp(-(k - HIT) * this.cut.acts[2] * 7); shot.pos.y -= drop * 0.25; shot.look.y += drop * 7; return shot;
  }
  /** The killer before the shot: through their eyes in the film of your own death, over their shoulder in the one for everybody. */
  private lead(e: EntitySample, before: EntitySample, k: number, dt: number): Shot {
    if (this.cut.open !== "eyes") return openShot(e, k);
    this.hands = this.eyes.hands(e, before, dt); this.view.vm.gait = this.eyes.gait; const shot = this.eyes.view(e); return { ...shot, fov: shot.fov / WIDEN };
  }
  /** With the bullet: down the barrel, out of the muzzle and most of the way to the victim. */
  private fly(k: number): Shot {
    const l = this.line, far = Math.max(0.1, l.o.distanceTo(l.e)), clear = Math.min(CLEAR, far * 0.5), w = this.clip!.weapon.id, barrel = spitsFire(w) || w === WP.blowdart, inside = barrel && k < BORE;
    const q = barrel ? (k - BORE) / (1 - BORE) : k, from = barrel ? clear / far : 0, p = this.place(inside ? lerp(-BREECH, clear, k / BORE) / far : lerp(from, 0.86, 0.5 * q + 0.5 * ease(q)));
    this.bore.visible = inside; this.bullet.scale.setScalar(inside && spitsFire(w) && w !== WP.launcher ? lerp(FILLS, 1, ease((k / BORE - 0.75) * 4)) : 1); if (inside) { this.trail.visible = false; this.bore.position.copy(l.o); this.bore.lookAt(l.o.clone().sub(l.dir)); }
    const shot = rideShot("pov", p, l, inside ? 0 : q, inside); return inside ? { ...shot, from: shot.pos } : shot;
  }
  private film(shot: Shot, act: number, dt: number): void {
    const cut = act !== this.lastAct, own = act === 0 && this.cut.open === "eyes", tight = own || act === 2 || (act === 1 && this.cut.ride !== "orbit"), s = cut || tight ? 1 : 1 - Math.exp(-14 * dt); this.lastAct = act;
    this.pos.lerp(this.clearView(shot.from, shot.pos), s); this.look.lerp(shot.look, s); this.fov = cut || own ? shot.fov : lerp(this.fov, shot.fov, 1 - Math.exp(-8 * dt));
    const cam = this.view.camera; cam.position.copy(this.pos); cam.up.set(0, 1, 0); cam.lookAt(this.look);
    this.view.setFov(this.fov * WIDEN); this.audio.listener(cam.position, cam.rotation.y, 0);
  }
  private lastAct = -1;
  /** Puts the bullet `f` of the way along its path. A blade in the hand has none. */
  private place(f: number): THREE.Vector3 {
    const { o, e, dir } = this.line, p = new THREE.Vector3().lerpVectors(o, e, f), ahead = e.clone().add(dir), l = clamp(o.distanceTo(p), 0.05, 2.6);
    this.bullet.visible = this.trail.visible = this.clip!.weapon.id !== WP.knife; this.bullet.position.copy(p); this.bullet.lookAt(ahead); if (this.axe?.visible) this.bullet.rotateX(this.t * 9); else if (!this.arrow?.visible) this.bullet.rotateZ(this.t * 22);
    this.trail.position.copy(p).addScaledVector(dir, -l / 2); this.trail.lookAt(ahead); this.trail.scale.set(1, 1, l); return p;
  }
  private strike(e: EntitySample) {
    const { dir, e: end } = this.line; this.struck = true; this.view.kill(this.clip!.victim, e, dir.x, dir.z);
    this.view.effects.impact(end, -dir.x, 0, -dir.z, 254, true); this.audio.play("flesh", 1, 0.7); this.audio.play("hurt", 0.7, 0.6);
  }
}
