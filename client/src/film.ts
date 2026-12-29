import * as THREE from "three";
import { WP, clamp, lerp, type EntitySample, type KillClip } from "@winkit/shared";

/** The four acts of a replay, and the ways to film each. */
export type Open = "shoulder" | "hero" | "crane"; export type Ride = "orbit" | "pov" | "profile"; export type Hit = "eyes" | "behind"; export type Fall = "orbit" | "low" | "above";
export interface Cut {
  open: Open; ride: Ride; hit: Hit; fall: Fall;
  /** Seconds for the killer, the bullet, the hit and the fall. */
  acts: readonly [number, number, number, number];
}
/** Where the camera is and looks; nothing may stand between it and `from`. */
export interface Shot { from: THREE.Vector3; pos: THREE.Vector3; look: THREE.Vector3; fov: number }
/** The path of the bullet: from, to, which way, and what is beside it. */
export interface Line { o: THREE.Vector3; e: THREE.Vector3; dir: THREE.Vector3; side: THREE.Vector3 }

/** The film everybody sees at the end of a match. */
export const CLASSIC: Cut = { open: "shoulder", ride: "orbit", hit: "eyes", fall: "orbit", acts: [2.7, 2.3, 1.1, 2.3] };
export const OPENS: readonly Open[] = ["shoulder", "hero", "crane"], RIDES: readonly Ride[] = ["pov", "orbit", "profile"], HITS: readonly Hit[] = ["eyes", "behind"], FALLS: readonly Fall[] = ["orbit", "low", "above"];
const GUN_ACTS = [1.7, 1.9, 0.9, 1.9] as const, KNIFE_ACTS = [1.9, 0, 0.9, 1.9] as const;
const UP = new THREE.Vector3(0, 1, 0);

/** Another mix of views for every death, and the same one each time for the same death. */
export function cutFor(c: Pick<KillClip, "tick" | "killer" | "victim"> & { weapon: Pick<KillClip["weapon"], "id"> }): Cut {
  let n = c.tick + c.killer * 13 + c.victim * 7;
  const pick = <T>(of: readonly T[]): T => { const x = of[n % of.length]!; n = Math.floor(n / of.length); return x; };
  return { open: pick(OPENS), ride: pick(RIDES), hit: pick(HITS), fall: pick(FALLS), acts: c.weapon.id === WP.knife ? KNIFE_ACTS : GUN_ACTS };
}

export const ease = (t: number): number => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };
const eyes = (e: EntitySample): THREE.Vector3 => new THREE.Vector3(e.x, e.y + e.eye * e.size, e.z);
/** A point so far ahead of, beside and above another. */
const near = (p: THREE.Vector3, ahead: THREE.Vector3, a: number, side: THREE.Vector3, s: number, up: number): THREE.Vector3 => p.clone().addScaledVector(ahead, a).addScaledVector(side, s).addScaledVector(UP, up);

/** The killer taking aim. `k` runs from 0 to 1 through each act. */
export function openShot(kind: Open, e: EntitySample, k: number): Shot {
  const head = eyes(e), ahead = new THREE.Vector3(-Math.sin(e.yaw), 0, -Math.cos(e.yaw)), right = new THREE.Vector3(Math.cos(e.yaw), 0, -Math.sin(e.yaw)), q = ease(k), z = e.size;
  if (kind === "hero") return { from: head, pos: near(head, ahead, lerp(2.7, 1.9, q) * z, right, lerp(-1, -0.6, q) * z, lerp(-0.85, -0.45, q) * z), look: near(head, ahead, 0, right, 0, -0.12 * z), fov: lerp(52, 38, q) };
  const crane = kind === "crane", pos = crane ? near(head, ahead, lerp(-4.6, -1.5, q) * z, right, lerp(1.6, 0.55, q), lerp(3.4, 0.3, q)) : near(head, ahead, -lerp(2.5, 1.15, q) * z, right, lerp(0.85, 0.5, k), lerp(0.42, 0.12, k));
  return { from: head, pos, look: near(head, ahead, 9, right, 0, Math.tan(e.pitch) * 9), fov: crane ? lerp(60, 48, q) : lerp(62, 46, q) };
}
/** Along with the bullet at `p`. However it begins, it ends behind the bullet with the victim ahead. */
export function rideShot(kind: Ride, p: THREE.Vector3, l: Line, k: number): Shot {
  const q = ease(k);
  if (kind === "pov") return { from: p, pos: near(p, l.dir, lerp(-0.26, -0.42, q), l.side, 0, 0.075), look: near(p, l.dir, 5, l.side, 0, 0), fov: lerp(64, 44, q) };
  if (kind === "profile") return { from: p, pos: near(p, l.dir, lerp(0.15, -0.95, q), l.side, lerp(0.8, 0.2, q), 0.1), look: near(p, l.dir, 2 * q ** 3, l.side, 0, 0), fov: lerp(40, 50, k) };
  return { from: p, pos: near(p, l.dir, lerp(-0.55, -1.15, k), l.side, lerp(0.75, -0.55, q) * 0.62, 0.12 + 0.1 * Math.sin(k * 3)), look: near(p, l.dir, 1.4, l.side, 0, 0), fov: lerp(42, 54, k) };
}
/** The last metres, as the victim saw them or from behind their back. */
export function hitShot(kind: Hit, e: EntitySample, l: Line, k: number): Shot {
  const eye = eyes(e);
  if (kind === "eyes") return { from: eye, pos: near(eye, l.dir, 0.1, l.side, 0, 0), look: l.o.clone(), fov: lerp(50, 38, k) };
  return { from: eye, pos: near(eye, l.dir, lerp(2.3, 1.9, k), l.side, 0.75, 0.25), look: near(eye, l.dir, -2, l.side, 0, -0.2), fov: lerp(54, 46, k) };
}
/** Down they go. */
export function fallShot(kind: Fall, e: EntitySample, l: Line, k: number): Shot {
  const slide = 0.6 * ease(k * 2), body = new THREE.Vector3(e.x + l.dir.x * slide, e.y + lerp(1.25, 0.35, ease(k * 2.4)), e.z + l.dir.z * slide), a = 0.9 + k * 0.45;
  if (kind === "above") return { from: body, pos: near(body, l.dir, -0.7, l.side, 0.5, lerp(3, 4.6, ease(k))), look: body, fov: 50 };
  if (kind === "low") return { from: body, pos: near(new THREE.Vector3(body.x, e.y, body.z), l.dir, lerp(1.4, 1.9, k), l.side, 1.9, 0.28), look: body, fov: 56 };
  return { from: body, pos: near(body, l.dir, -Math.cos(a) * 3.1, l.side, Math.sin(a) * 3.1, 1.05), look: body, fov: 52 };
}
