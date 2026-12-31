import * as THREE from "three";
import { REGION_NAMES, WEAPONS, WP, clamp, fatalShot, lerp, lerpAngle, type EntitySample, type KillClip, type Prop, type WorldPhysics } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { flashColor, flashSize, spitsFire } from "./gunfire";
import { CLASSIC, FALLS, HITS, OPENS, RIDES, ease, fallShot, hitShot, openShot, rideShot, type Cut, type Line, type Ride, type Shot } from "./film";
import { choose, inTheWay } from "./leaves";
import { scanMaterial, scans } from "./render/gun";
import { kitMaterial } from "./render/kit";
import type { View } from "./render/view";
import { worldArrow } from "./render/weapons";

/** Metres of leaves over the four samples of a bullet's flight that make it not worth watching, and the seconds it then gets. */
const THICKET = 5, RUSH = 0.6;

/** Rebuilds a recorded kill in the live scene from its event data. */
export class KillCam {
  private t = 0; private clip: KillClip | null = null; private bullet: THREE.Object3D; private slug: THREE.Mesh; private arrow: THREE.Mesh | null = null; private axe: THREE.Mesh | null = null; private trail: THREE.Mesh; private fired = new Set<number>(); private struck = false; private done: () => void = () => {};
  private look = new THREE.Vector3(); private pos = new THREE.Vector3(); private line: Line = { o: new THREE.Vector3(), e: new THREE.Vector3(), dir: new THREE.Vector3(), side: new THREE.Vector3() }; private fov = 60; private cut: Cut = CLASSIC;
  caption = "";
  constructor(private view: View, public phys: WorldPhysics, private audio: AudioSystem) {
    const profile = [[0, 0.5], [0.12, 0.42], [0.3, 0.2], [0.36, 0], [0.36, -0.5], [0, -0.5]].map(([x, y]) => new THREE.Vector2(x! * 0.02, y! * 0.05));
    this.bullet = new THREE.Group(); this.slug = new THREE.Mesh(new THREE.LatheGeometry(profile.map((p) => p).reverse(), 20).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xb8783f, metalness: 0.9, roughness: 0.28, side: THREE.DoubleSide })); this.bullet.add(this.slug);
    this.trail = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.002, 1, 10, 1, true).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false }));
    for (const m of [this.bullet, this.trail]) { m.visible = false; view.scene.add(m); }
  }
  get playing() { return this.clip !== null; }
  /** Whether a clip holds what a film needs: the shot, and both of them there at the end. */
  static shows(c: KillClip): boolean { const last = c.frames.at(-1) ?? []; return fatalShot(c) !== null && [c.killer, c.victim].every((id) => last.some((e) => e.id === id)); }
  /** Seconds this film has run. */
  get seconds(): number { return this.t; }
  /** Plays a clip that `shows`. */
  play(clip: KillClip, done: () => void, cut: Cut = CLASSIC): void {
    this.view.clearPeople(); this.clip = clip; this.t = 0; this.fired.clear(); this.struck = false; this.done = done; this.lastAct = -1;
    const w = clip.weapon.id, q = this.view.quality.pbr; const shaft = w === WP.bow || w === WP.crossbow || w === WP.quarrel; if (shaft && !this.arrow) { this.arrow = new THREE.Mesh(worldArrow().rotateY(Math.PI).translate(0, 0, -0.6), kitMaterial(q)); this.bullet.add(this.arrow); } if (w === WP.tomahawk && !this.axe) { this.axe = new THREE.Mesh(scans.axe.geo.clone().translate(0, -0.12, 0).rotateY(Math.PI), scanMaterial(scans.axe.sheet, q, 1)); this.bullet.add(this.axe); }
    this.slug.visible = !shaft && w !== WP.tomahawk; this.slug.scale.setScalar(clip.weapon.mega ? 3.4 : w === WP.minigun ? 0.6 : w === WP.shotgun || w === WP.double ? 0.5 : w === WP.launcher ? 4 : 1); if (this.arrow) this.arrow.visible = shaft; if (this.axe) this.axe.visible = w === WP.tomahawk;
    const s = fatalShot(clip)!, o = new THREE.Vector3(...s.o), e = new THREE.Vector3(...s.e), dir = e.clone().sub(o).normalize();
    this.line = { o, e, dir, side: new THREE.Vector3(-dir.z, 0, dir.x).normalize() };
    this.cut = cut === CLASSIC ? cut : this.unblocked(clip, cut);
    this.caption = `${WEAPONS[w]?.name ?? ""} · ${clip.distance} m · ${REGION_NAMES[clip.region]}`;
    this.pos.copy(o); this.look.copy(e);
  }
  stop() { if (!this.clip) return; this.clip = null; this.bullet.visible = this.trail.visible = false; this.view.clearPeople(); this.done(); }

  private frame(tick: number, id: number): EntitySample | null {
    const c = this.clip!, f = clamp((tick - c.start) / c.step, 0, c.frames.length - 1), i = Math.floor(f), k = f - i;
    const a = c.frames[i]!.find((e) => e.id === id), b = c.frames[Math.min(i + 1, c.frames.length - 1)]!.find((e) => e.id === id);
    if (!a || !b) return b ?? a ?? null;
    return { id, flags: a.flags, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), yaw: lerpAngle(a.yaw, b.yaw, k), pitch: lerp(a.pitch, b.pitch, k), eye: lerp(a.eye, b.eye, k), size: lerp(a.size, b.size, k), weapon: a.weapon, fit: a.fit };
  }
  /** Keeps a camera position on this side of any wall between it and its subject. */
  private clearView(from: THREE.Vector3, to: THREE.Vector3) {
    const d = to.distanceTo(from); if (d < 0.01) return to;
    const v = to.clone().sub(from).divideScalar(d), h = this.phys.rayDistance(from.x, from.y, from.z, v.x, v.y, v.z, d + 0.2);
    return h >= 0 ? to.copy(from).addScaledVector(v, Math.max(0.05, h - 0.2)) : to;
  }

  /** The same film with other views where leaves would hide it. */
  private unblocked(c: KillClip, cut: Cut): Cut {
    const l = this.line, killer = this.frame(c.tick, c.killer)!, victim = this.frame(c.tick, c.victim)!, props = this.phys.map.props, sum = (at: (k: number) => Shot): number => [0.1, 0.35, 0.65, 0.95].reduce((n, k) => n + this.hidden(props, at(k)), 0);
    const along = (v: Ride): number => sum((k) => rideShot(v, new THREE.Vector3().lerpVectors(l.o, l.e, 0.86 * k), l, k)), ride = choose(RIDES, cut.ride, along), [a, b, d, e] = cut.acts;
    return {
      open: choose(OPENS, cut.open, (v) => sum((k) => openShot(v, killer, k))), ride, hit: choose(HITS, cut.hit, (v) => sum((k) => hitShot(v, victim, l, k))), fall: choose(FALLS, cut.fall, (v) => sum((k) => fallShot(v, victim, l, k))),
      acts: [a, along(ride) > THICKET ? Math.min(b, RUSH) : b, d, e],
    };
  }
  /** Leaves over the first metres a camera looks through. */
  private hidden(props: readonly Prop[], shot: Shot): number {
    const pos = this.clearView(shot.from, shot.pos), ahead = shot.look.clone().sub(pos); return inTheWay(props, pos, pos.clone().add(ahead.clampLength(0, 4)));
  }

  update(dt: number): void {
    const c = this.clip; if (!c) return;
    this.t += dt;
    const { act, k } = this.moment(), back = Math.min(90, c.tick - c.start);
    // Clip time runs slowed up to the shot, nearly stops for the bullet, then lets the body fall.
    const tick = act === 0 ? c.tick - back * (1 - Math.pow(k, 0.85)) : c.tick;
    this.pose(c, tick, act, act === 0 ? dt * 0.6 : act === 3 ? dt * 0.75 : dt * 0.05);
    this.shoot(c, tick, act, back);
    this.film(this.shot(c, tick, act, k), act, dt);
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
    for (const { id } of c.frames.at(-1)!) {
      const e = this.frame(tick, id); if (!e || (id === c.victim && this.struck)) continue;
      const s = this.view.actor(id, e.weapon).soldier, inside = act === 2 ? this.cut.hit === "eyes" && id === c.victim : act === 1 && this.cut.ride === "pov" && id === c.killer;
      s.root.visible = !inside; s.update(e, dt, null, this.phys);
    }
  }
  /** Fires the killer's gun again. The pellets of one shell are one shot. */
  private shoot(c: KillClip, tick: number, act: number, back: number): void {
    const killer = this.view.actors.get(c.killer)?.soldier, w = c.weapon.id;
    for (const s of c.shots) {
      if (s.tick > tick + 0.01 || this.fired.has(s.tick) || (s.tick >= c.tick && act === 0)) continue;
      this.fired.add(s.tick); if (s.tick < c.tick - back || !killer) continue;
      const m = killer.muzzle, d = new THREE.Vector3(...s.e).sub(m).normalize(); killer.fire();
      if (spitsFire(w) && !WEAPONS[w]?.flight) this.view.effects.muzzle(m, d.x, d.y, d.z, false, flashSize(w, c.weapon.fit), flashColor(w)); this.audio.ownShot(w, c.weapon.mega, c.weapon.fit);
    }
  }
  /** Moves the bullet and says where to film from. */
  private shot(c: KillClip, tick: number, act: number, k: number): Shot {
    const l = this.line, victim = this.frame(c.tick, c.victim)!;
    if (act === 0) return openShot(this.cut.open, this.frame(tick, c.killer)!, k);
    if (act === 1) return rideShot(this.cut.ride, this.place(0.86 * (0.5 * k + 0.5 * ease(k))), l, k); // Slow out of the barrel, quick through the middle, slow again near the target
    const HIT = 0.72; if ((act === 3 || k >= HIT) && !this.struck) this.strike(victim);
    if (act === 3) { this.bullet.visible = this.trail.visible = false; return fallShot(this.cut.fall, victim, l, k); }
    this.place(lerp(0.86, 1, Math.min(1, k / HIT))); if (this.struck) this.bullet.visible = this.trail.visible = false;
    const shot = hitShot(this.cut.hit, victim, l, k); if (!this.struck || this.cut.hit !== "eyes") return shot;
    const drop = 1 - Math.exp(-(k - HIT) * this.cut.acts[2] * 7); shot.pos.y -= drop * 0.25; shot.look.y += drop * 7; return shot;
  }
  private film(shot: Shot, act: number, dt: number): void {
    const cut = act !== this.lastAct, tight = act === 2 || (act === 1 && this.cut.ride !== "orbit"), s = cut || tight ? 1 : 1 - Math.exp(-14 * dt); this.lastAct = act;
    this.pos.lerp(this.clearView(shot.from, shot.pos), s); this.look.lerp(shot.look, s); this.fov = cut ? shot.fov : lerp(this.fov, shot.fov, 1 - Math.exp(-8 * dt));
    const cam = this.view.camera; cam.position.copy(this.pos); cam.up.set(0, 1, 0); cam.lookAt(this.look);
    this.view.setFov(this.fov * 1.55); this.audio.listener(cam.position, cam.rotation.y, 0);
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
