import * as THREE from "three";
import { REGION_NAMES, WEAPONS, WP, clamp, lerp, lerpAngle, type EntitySample, type KillClip, type WorldPhysics } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { scanMaterial, scans } from "./render/gun";
import { kitMaterial } from "./render/kit";
import type { View } from "./render/view";
import { worldArrow } from "./render/weapons";

const ease = (t: number) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
/** Length of each act in seconds: over the killer's shoulder, riding the bullet, the victim's eyes, the fall. */
const ACT = [2.7, 2.3, 1.1, 2.3] as const;
export const KILLCAM_LENGTH = ACT.reduce((a, b) => a + b, 0);

/** Rebuilds a recorded kill in the live scene from its event data. */
export class KillCam {
  private t = 0; private clip: KillClip | null = null; private bullet: THREE.Object3D; private slug: THREE.Mesh; private arrow: THREE.Mesh | null = null; private axe: THREE.Mesh | null = null; private trail: THREE.Mesh; private fired = new Set<number>(); private struck = false; private done: () => void = () => {};
  private look = new THREE.Vector3(); private pos = new THREE.Vector3(); private o = new THREE.Vector3(); private e = new THREE.Vector3(); private dir = new THREE.Vector3(); private side = new THREE.Vector3(); private fov = 60;
  caption = "";
  constructor(private view: View, public phys: WorldPhysics, private audio: AudioSystem) {
    const profile = [[0, 0.5], [0.12, 0.42], [0.3, 0.2], [0.36, 0], [0.36, -0.5], [0, -0.5]].map(([x, y]) => new THREE.Vector2(x! * 0.02, y! * 0.05));
    this.bullet = new THREE.Group(); this.slug = new THREE.Mesh(new THREE.LatheGeometry(profile.map((p) => p).reverse(), 20).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xb8783f, metalness: 0.9, roughness: 0.28, side: THREE.DoubleSide })); this.bullet.add(this.slug);
    this.trail = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.002, 1, 10, 1, true).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false }));
    for (const m of [this.bullet, this.trail]) { m.visible = false; view.scene.add(m); }
  }
  get playing() { return this.clip !== null; }
  play(clip: KillClip, done: () => void) {
    this.view.clearPeople(); this.clip = clip; this.t = 0; this.fired.clear(); this.struck = false; this.done = done;
    const w = clip.weapon.id, q = this.view.quality.pbr; if (w === WP.bow && !this.arrow) { this.arrow = new THREE.Mesh(worldArrow().rotateY(Math.PI).translate(0, 0, -0.6), kitMaterial(q)); this.bullet.add(this.arrow); } if (w === WP.tomahawk && !this.axe) { this.axe = new THREE.Mesh(scans.axe.geo.clone().translate(0, -0.12, 0).rotateY(Math.PI), scanMaterial(scans.axe.sheet, q, 1)); this.bullet.add(this.axe); }
    this.slug.visible = w !== WP.bow && w !== WP.tomahawk; this.slug.scale.setScalar(clip.weapon.mega ? 3.4 : w === WP.minigun ? 0.6 : 1); if (this.arrow) this.arrow.visible = w === WP.bow; if (this.axe) this.axe.visible = w === WP.tomahawk;
    const s = clip.shots.findLast((q) => q.tick === clip.tick) ?? clip.shots.at(-1)!;
    this.o.set(...s.o); this.e.set(...s.e); this.dir.subVectors(this.e, this.o).normalize(); this.side.set(-this.dir.z, 0, this.dir.x).normalize();
    this.caption = `${WEAPONS[w]?.name ?? ""} · ${clip.distance} m · ${REGION_NAMES[clip.region]}`;
    this.pos.copy(this.o); this.look.copy(this.e);
  }
  stop() { if (!this.clip) return; this.clip = null; this.bullet.visible = this.trail.visible = false; this.view.clearPeople(); this.done(); }

  private frame(tick: number, id: number): EntitySample | null {
    const c = this.clip!, f = clamp((tick - c.start) / c.step, 0, c.frames.length - 1), i = Math.floor(f), k = f - i;
    const a = c.frames[i]!.find((e) => e.id === id), b = c.frames[Math.min(i + 1, c.frames.length - 1)]!.find((e) => e.id === id);
    if (!a || !b) return b ?? a ?? null;
    return { id, flags: a.flags, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), yaw: lerpAngle(a.yaw, b.yaw, k), pitch: lerp(a.pitch, b.pitch, k), eye: lerp(a.eye, b.eye, k), lean: lerp(a.lean, b.lean, k), size: lerp(a.size, b.size, k), weapon: a.weapon };
  }
  /** Keeps a camera position on this side of any wall between it and its subject. */
  private clearView(from: THREE.Vector3, to: THREE.Vector3) {
    const d = to.distanceTo(from); if (d < 0.01) return to;
    const v = to.clone().sub(from).divideScalar(d), h = this.phys.rayDistance(from.x, from.y, from.z, v.x, v.y, v.z, d + 0.2);
    return h >= 0 ? to.copy(from).addScaledVector(v, Math.max(0.05, h - 0.2)) : to;
  }

  update(dt: number) {
    const c = this.clip; if (!c) return;
    this.t += dt;
    const t = this.t, [A, B, C] = ACT, back = Math.min(90, c.tick - c.start), len = this.o.distanceTo(this.e);
    // Clip time runs at 60% up to the shot, nearly stops for the bullet, then lets the body fall.
    let tick = c.tick, act = 0, k = 0;
    if (t < A) { k = t / A; tick = c.tick - back * (1 - Math.pow(k, 0.85)); }
    else if (t < A + B) { act = 1; k = (t - A) / B; } else if (t < A + B + C) { act = 2; k = (t - A - B) / C; } else { act = 3; k = (t - A - B - C) / ACT[3]; }
    const hitTime = A + B + C * 0.72, anim = act === 0 ? dt * 0.6 : act === 3 ? dt * 0.75 : dt * 0.05;

    for (const id of new Set(c.frames.at(-1)!.map((e) => e.id))) {
      const e = this.frame(tick, id); if (!e) continue;
      if (id === c.victim && this.struck) continue;
      const a = this.view.actor(id, id === c.killer ? c.killerTeam : id === c.victim ? c.victimTeam : 0, e.weapon);
      a.soldier.root.visible = !(act === 2 && id === c.victim); a.soldier.update(e, anim);
    }
    const killer = this.view.actors.get(c.killer)?.soldier;
    for (const [i, s] of c.shots.entries()) if (s.tick <= tick + 0.01 && !this.fired.has(i) && (s.tick < c.tick || act > 0)) {
      this.fired.add(i);
      if (s.tick < c.tick - back || !killer) continue;
      const m = killer.muzzle, d = new THREE.Vector3(s.e[0] - m.x, s.e[1] - m.y, s.e[2] - m.z).normalize(); killer.fire(); if (c.weapon.id !== WP.bow && c.weapon.id !== WP.tomahawk) this.view.effects.muzzle(m, d.x, d.y, d.z, false); this.audio.ownShot(c.weapon.id, c.weapon.mega);
    }

    const pos = new THREE.Vector3(), look = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0); let fov = 58;
    const bulletAt = (f: number) => new THREE.Vector3().lerpVectors(this.o, this.e, f);
    if (act === 0) {
      const e = this.frame(tick, c.killer)!, head = new THREE.Vector3(e.x, e.y + e.eye * e.size, e.z), f = new THREE.Vector3(-Math.sin(e.yaw), 0, -Math.cos(e.yaw)), r = new THREE.Vector3(Math.cos(e.yaw), 0, -Math.sin(e.yaw));
      const pull = lerp(2.5, 1.15, ease(k)) * e.size; pos.copy(this.clearView(head, head.clone().addScaledVector(f, -pull).addScaledVector(r, lerp(0.85, 0.5, k)).addScaledVector(up, lerp(0.42, 0.12, k))));
      look.copy(head).addScaledVector(f, 9).addScaledVector(up, Math.tan(e.pitch) * 9); fov = lerp(62, 46, ease(k));
    } else if (act === 1) {
      // Bullet: slow out of the barrel, quick through the middle, slow again near the target
      const f = 0.86 * (0.5 * k + 0.5 * ease(k)), p = bulletAt(f); this.place(p, len * f);
      const swing = lerp(0.75, -0.55, ease(k)); pos.copy(this.clearView(p, p.clone().addScaledVector(this.dir, lerp(-0.55, -1.15, k)).addScaledVector(this.side, swing * 0.62).addScaledVector(up, 0.12 + 0.1 * Math.sin(k * 3)))); look.copy(p).addScaledVector(this.dir, 1.4); fov = lerp(42, 54, k);
    } else if (act === 2) {
      // Through the victim's eyes: the last metres coming in
      const e = this.frame(c.tick, c.victim)!, eye = new THREE.Vector3(e.x, e.y + e.eye * e.size, e.z), f = lerp(0.86, 1, Math.min(1, k / 0.72)); pos.copy(eye).addScaledVector(this.dir, 0.1); look.copy(this.o);
      this.place(bulletAt(f), len * f); fov = lerp(50, 38, k); this.bullet.visible = this.trail.visible = t < hitTime;
      if (t >= hitTime && !this.struck) this.strike(e);
      if (this.struck) { const s = Math.exp(-(t - hitTime) * 7); pos.y -= (1 - s) * 0.25; look.y += (1 - s) * 7; }
    } else {
      if (!this.struck) this.strike(this.frame(c.tick, c.victim)!);
      this.bullet.visible = this.trail.visible = false;
      const e = this.frame(c.tick, c.victim)!, body = new THREE.Vector3(e.x + this.dir.x * 0.6 * ease(k * 2), e.y + lerp(1.25, 0.35, ease(k * 2.4)), e.z + this.dir.z * 0.6 * ease(k * 2)), a = 0.9 + k * 0.45;
      const off = this.dir.clone().multiplyScalar(-Math.cos(a) * 3.1).addScaledVector(this.side, Math.sin(a) * 3.1); off.y = 1.05; pos.copy(this.clearView(body, body.clone().add(off))); look.copy(body); fov = 52;
    }
    const cut = act !== this.lastAct; this.lastAct = act;
    const s = cut || act === 2 ? 1 : 1 - Math.exp(-14 * dt); this.pos.lerp(pos, s); this.look.lerp(look, s); this.fov = cut ? fov : lerp(this.fov, fov, 1 - Math.exp(-8 * dt));
    const cam = this.view.camera; cam.position.copy(this.pos); cam.up.set(0, 1, 0); cam.lookAt(this.look);
    this.view.setFov(this.fov * 1.55); this.audio.listener(cam.position, cam.rotation.y, 0);
    if (t >= KILLCAM_LENGTH) this.stop();
  }
  private lastAct = -1;
  private place(p: THREE.Vector3, travelled: number) {
    this.bullet.visible = this.trail.visible = true; this.bullet.position.copy(p); this.bullet.lookAt(this.e.x + this.dir.x, this.e.y + this.dir.y, this.e.z + this.dir.z); if (this.axe?.visible) this.bullet.rotateX(this.t * 9); else if (!this.arrow?.visible) this.bullet.rotateZ(this.t * 22);
    const l = Math.min(2.6, Math.max(0.05, travelled)); this.trail.position.copy(p).addScaledVector(this.dir, -l / 2); this.trail.lookAt(this.e.x + this.dir.x, this.e.y + this.dir.y, this.e.z + this.dir.z); this.trail.scale.set(1, 1, l);
  }
  private strike(e: EntitySample) {
    this.struck = true; this.view.kill(this.clip!.victim, e, this.dir.x, this.dir.z);
    this.view.effects.impact(this.e, -this.dir.x, 0, -this.dir.z, 254, true); this.audio.play("flesh", 1, 0.7); this.audio.play("hurt", 0.7, 0.6);
  }
}
