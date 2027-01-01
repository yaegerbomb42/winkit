import * as THREE from "three";
import { CRATER_TINTS } from "./looks";
import { CABIN, CHUTE, DIVE, EV, MODE, PLANES, TICK_RATE, aloft, clamp, flightTime, lerp, planeAt, tipping, type EntitySample, type Flight, type ServerMessages, type SimState, type Vec3 } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { sinceCountdown } from "./boarding";
import type { MatchState } from "./net";
import { PlaneClock } from "./plane-clock";
import { Island } from "./render/island";
import type { Pose } from "./render/planes";
import type { View } from "./render/view";

/** Seconds a plane goes on past the edge of the map before it is let go, and how far off the last engine is heard. */
const BEYOND = 14, HEARD = 260;
/** Metres from a crash within which it is drawn at all, drawn in full, and felt. */
const CRASH = { seen: 260, full: 70, felt: 42 } as const;
const UP = new THREE.Vector3(0, 1, 0);
/** Slower than this nobody is shaken: they came down under a parachute. */
const HARD = 18;
/** Metres around my own feet that stay clear of dust, or I would see nothing at all. */
const OWN = 2.2;
/** How far the camera stays behind a plane I watch, and behind somebody falling. */
export const CHASE = { plane: 27, dive: 5.6, chute: 9, /** Under a parachute the camera goes no further over their head than this, in radians, or there would be cloth in the way. */ over: 0.8 } as const;
/** Sitting in a plane, as far as anybody can tell from outside. */
export const seated = (e: Pick<EntitySample, "y" | "flags">, dive: number): boolean => e.y > PLANES.low - 3 && !(e.flags & dive);

/** The opening of a match as it is seen and heard: the island, the planes, the way down. */
export class DropShow {
  flight: Flight | null = null; private mine = -1; private clock = new PlaneClock(); private island: Island; private poses: Pose[] = []; private t = 0;
  /** How my plane leans about its middle, while I stand in it. */ private lean: { at: THREE.Vector3; q: THREE.Quaternion } | null = null;
  /** Whoever I saw aboard, and how much of my plane's head start they are still drawn with. */ private mates = new Map<number, number>();
  constructor(private view: View, private audio: AudioSystem) { this.island = new Island(view.scene, view.quality); }

  reset(): void { this.flight = null; this.mine = -1; this.clock.reset(); this.poses = []; this.lean = null; this.mates.clear(); this.island.close(); this.view.craters?.clear(); this.view.chutes?.clear(); this.view.planes?.show([], 0); this.quiet(); }
  private quiet(): void { this.audio.loop("drone", 0); this.audio.loop("rush", 0); }
  set(f: Flight | null, me: number): void { this.flight = f; this.mine = f ? f.seats.findIndex((l) => l.includes(me)) : -1; this.clock.reset(); }
  /** Planes for the little map. */
  get planes(): readonly Pose[] { return this.poses; }
  /** The course of the plane I am in. */
  get course() { return this.flight?.courses[this.mine] ?? null; }

  get onIsland(): boolean { return this.island.active; }

  // ---- Before: the island

  /** Draws the scene on the island. False when there is none, in practice. */
  boarding(s: MatchState | null, me: number, left: number, dt: number): boolean {
    if (!s || s.phase !== "countdown" || s.practice) return false;
    if (!this.island.active) { this.view.clearPeople(); this.island.open([...s.players.values()], me); }
    const t = sinceCountdown(left); this.view.planes.show(this.island.update(t, dt, this.view.effects), dt); this.view.setFov(this.island.fov(t)); this.island.camera(this.view.camera, t);
    this.audio.loop("drone", 0.1 + 0.34 * clamp((t - 4.8) / 2.5, 0, 1), 0.72 + 0.4 * clamp((t - 4.8) / 4, 0, 1)); this.audio.loop("rush", 0.16 * clamp((t - 7) / 2, 0, 1)); return true;
  }
  /** Back over the map. */
  leave(): void { if (this.island.active) { this.island.close(); this.view.effects.reset(); this.view.planes.show([], 0); } }

  // ---- The planes

  /** `at` is where I am drawn, `cabin` where in the plane that is, and `tick` the moment others are shown at. */
  update(dt: number, tick: number, sim: SimState | null, at: Vec3 | null, cabin: { right: number; fore: number } | null): void {
    const f = this.flight, up = sim && aloft(sim) ? sim : null; this.leave(); if (!f) { this.poses = []; this.view.planes.show([], dt); if (this.t) this.quiet(); this.t = 0; this.lean = null; return; }
    this.t = (tick - f.start) / TICK_RATE; const c = this.course;
    const inside = up?.mode === MODE.seat && !!c && !!at && !!cabin; if (inside) this.clock.seated(c, { x: at.x + c.dz * cabin.right - c.dx * cabin.fore, z: at.z - c.dx * cabin.right - c.dz * cabin.fore }, this.t); else this.clock.left(dt);
    this.poses = f.courses.flatMap((q, i) => { const t = this.clock.time(i, this.mine, this.t); if (t < -1 || t > flightTime(q) + BEYOND) return []; const p = planeAt(q, t), left = flightTime(q) - t, here = inside && i === this.mine; return [{ ...p, y: p.y + (here ? 0 : Math.sin(t * 0.8 + i * 2) * 0.25), yaw: q.yaw, pitch: Math.sin(t * 0.5 + i) * 0.012 + tipping(left), roll: Math.sin(t * 0.43 + i * 1.7) * 0.045, high: true, inside: here, tipped: left < CABIN.tip }]; });
    const my = this.poses.find((p) => p.inside); this.lean = my ? { at: new THREE.Vector3(my.x, my.y, my.z), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(my.pitch, my.yaw, my.roll, "YXZ")).multiply(new THREE.Quaternion().setFromAxisAngle(UP, -my.yaw)) } : null;
    this.view.planes.show(this.poses, dt); this.sounds(up); if (this.t > 0 && !this.poses.length && !up) this.set(null, 0);
  }
  me = 0;
  /** I stand in a plane. */
  get inside(): boolean { return !!this.lean; }
  /** Moves a point in my upright cabin to where the leaning one is drawn. */
  private settle(p: THREE.Vector3): THREE.Vector3 { const l = this.lean; return l ? p.sub(l.at).applyQuaternion(l.q).add(l.at) : p; }
  /** The view leans with the plane around it. */
  tilt(cam: THREE.Camera): void { if (this.lean) { this.settle(cam.position); cam.quaternion.premultiply(this.lean.q); } }
  private spot = new THREE.Vector3();
  /** Others are shown a moment ago, and my plane is ahead of that: those aboard stand where they stand in it, and those who just left fall back in step. Gives null for whoever is not seen at all. */
  mate(e: EntitySample, dive: number, dt: number): EntitySample | null {
    const aboard = seated(e, dive), c = this.course; if (aboard && !this.inside) return null; if (aboard) this.mates.set(e.id, 1);
    const k = this.mates.get(e.id); if (!k || !c) return e; if (!aboard) { if (k < 0.01) { this.mates.delete(e.id); return e; } this.mates.set(e.id, k * Math.exp(-2.5 * dt)); }
    const d = this.clock.time(this.mine, this.mine, 0) * PLANES.speed * k, p = this.spot.set(e.x + c.dx * d, e.y, e.z + c.dz * d); if (aboard) this.settle(p); return { ...e, x: p.x, y: p.y, z: p.z };
  }
  /** The speed of the floor somebody aboard stands on. */
  carried(e: EntitySample, dive: number): { x: number; z: number } | null { const c = this.course; return c && this.inside && seated(e, dive) ? { x: c.dx * PLANES.speed, z: c.dz * PLANES.speed } : null; }
  private sounds(up: SimState | null): void {
    const c = this.view.camera.position, near = this.poses.reduce((d, p) => Math.min(d, Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z)), HEARD), fall = up && up.mode !== MODE.seat ? Math.hypot(up.vx, up.vy, up.vz) / DIVE.head : 0;
    this.audio.loop("drone", 0.42 * (1 - near / HEARD) ** 1.6, up?.mode === MODE.seat ? 1 : 0.9); this.audio.loop("rush", up ? (up.mode === MODE.seat ? 0.12 : 0.14 + 0.66 * fall * fall) : 0, 0.8 + fall * 0.6);
  }

  // ---- The way down

  /** What my own body did this tick. Gives back how hard to shake the view, 0 for not at all. */
  events(ev: number, s: SimState, speed: number): number {
    if (ev & EV.bail) { this.audio.play("hatch", 0.8); this.audio.play("jump", 0.7, 0.7); return 0.35; }
    if (ev & EV.chute) { this.audio.play("jump", 1, 0.45); this.audio.play("hatch", 0.3, 1.5); return 0.55; }
    if (!(ev & EV.crash)) return 0; this.view.effects.crash(s, speed, 1, OWN); this.audio.play("land", 0.9, 0.7); if (speed < HARD) return 0.3; this.audio.play("crash", 0.95, 1.02 - speed / 260); this.audio.deafen(clamp(speed / 60, 0.3, 0.75)); return clamp(speed / 28, 0.7, 1.7);
  }
  /** Somebody hit the ground. Gives back how much of it is felt here. */
  /** `style` is the crater somebody chose, by its number. */
  crater(m: ServerMessages["crater"], me: number, style = 0): number {
    this.view.craters.add(m, m.speed, CRATER_TINTS[style]); if (m.id === me) return 0; const c = this.view.camera.position, d = Math.hypot(m.x - c.x, m.y - c.y, m.z - c.z);
    if (d < CRASH.seen) this.view.effects.crash(m, m.speed, d < CRASH.full ? 1 : 0.4); if (m.speed < HARD) { this.audio.at("land", m, 1, 60, 0.7); return 0; } this.audio.at("crash", m, 0.85, 170, 0.94 + Math.random() * 0.12); return d < CRASH.felt ? 0.6 * (1 - d / CRASH.felt) : 0;
  }
  /** What to press, and how much sky is left. */
  hint(s: SimState, ground: number, jump: string): string {
    if (s.mode === MODE.seat) return s.modeT < CABIN.tip ? "The pilot has had enough of you" : `Walk off the ramp to jump. Everybody out in ${Math.ceil(s.modeT - CABIN.tip + 1)} s`;
    if (!aloft(s)) return ""; const up = `${Math.max(0, Math.round(ground))} m. `; return up + (s.mode === MODE.chute ? "Look ahead to glide far, down to land sooner" : `Your parachute opens at ${CHUTE.open} m, or now with ${jump}`);
  }
}
/** Degrees added to the view on the way down: the faster, the wider. */
export const rushFov = (s: SimState): number => aloft(s) && s.mode !== MODE.seat ? lerp(2, 20, clamp(-s.vy / DIVE.head, 0, 1)) : 0;
