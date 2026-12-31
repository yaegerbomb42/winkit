import * as THREE from "three";
import { TICK_RATE, WP, clamp, lerp, type EntitySample, type KillClip } from "@winkit/shared";

/** The four acts of a replay, and the ways to film each. */
export type Open = "shoulder" | "eyes"; export type Ride = "orbit" | "pov"; export type Hit = "eyes" | "ride"; export type Fall = "orbit" | "low" | "above";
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
export const FALLS: readonly Fall[] = ["orbit", "low", "above"];
/** Seconds of the bullet, the hit and the fall in the film of your own death. */
const BULLET = 3.2, HIT = 1, FALL = 1.8;
/** Seconds at the end of the lead-up over which time slows to a stop. */
export const SLOW = 1.2;
/** Metres of the bullet's way in which it is still inside the gun: from the breech until the camera behind it is out as well. */
export const BREECH = 0.8, CLEAR = 0.45;
/** The part of the bullet's time that goes to the barrel. */
export const BORE = 0.3;
const UP = new THREE.Vector3(0, 1, 0);

/** The film of your own death: through the killer's eyes up to the shot, then with the bullet into you. Only the fall is seen from another side each time. */
export function cutFor(c: Pick<KillClip, "start" | "tick" | "killer" | "victim"> & { weapon: Pick<KillClip["weapon"], "id"> }): Cut {
  const lead = (c.tick - c.start) / TICK_RATE, n = c.tick + c.killer * 13 + c.victim * 7;
  return { open: "eyes", ride: "pov", hit: "ride", fall: FALLS[n % FALLS.length]!, acts: [lead < SLOW / 2 ? Math.sqrt(2 * SLOW * lead) : lead + SLOW / 2, c.weapon.id === WP.knife ? 0 : BULLET, HIT, FALL] };
}
/** Which recorded tick is shown `t` seconds into a lead-up of `long` seconds: full speed, then slower and slower until the shot. */
export function leadTick(c: Pick<KillClip, "start" | "tick">, long: number, t: number): number {
  const left = Math.max(0, long - t); return Math.max(c.start, c.tick - TICK_RATE * (left < SLOW ? (left * left) / (2 * SLOW) : left - SLOW / 2));
}

export const ease = (t: number): number => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };
const eyes = (e: EntitySample): THREE.Vector3 => new THREE.Vector3(e.x, e.y + e.eye * e.size, e.z);
/** A point so far ahead of, beside and above another. */
const near = (p: THREE.Vector3, ahead: THREE.Vector3, a: number, side: THREE.Vector3, s: number, up: number): THREE.Vector3 => p.clone().addScaledVector(ahead, a).addScaledVector(side, s).addScaledVector(UP, up);

/** The killer taking aim, over the shoulder. `k` runs from 0 to 1 through each act. */
export function openShot(e: EntitySample, k: number): Shot {
  const head = eyes(e), ahead = new THREE.Vector3(-Math.sin(e.yaw), 0, -Math.cos(e.yaw)), right = new THREE.Vector3(Math.cos(e.yaw), 0, -Math.sin(e.yaw)), q = ease(k), z = e.size;
  return { from: head, pos: near(head, ahead, -lerp(2.5, 1.15, q) * z, right, lerp(0.85, 0.5, k), lerp(0.42, 0.12, k)), look: near(head, ahead, 9, right, 0, Math.tan(e.pitch) * 9), fov: lerp(62, 46, q) };
}
/** Along with the bullet at `p`. However it begins, it ends behind the bullet with the victim ahead. In the barrel the camera stays low, or it would look through the steel. */
export function rideShot(kind: Ride, p: THREE.Vector3, l: Line, k: number, bore = false): Shot {
  const q = ease(k);
  if (kind === "pov") return { from: p, pos: near(p, l.dir, lerp(-0.36, -0.42, q), l.side, 0, bore ? 0.02 : 0.045), look: near(p, l.dir, 5, l.side, 0, 0), fov: bore ? 46 : lerp(60, 44, q) };
  return { from: p, pos: near(p, l.dir, lerp(-0.55, -1.15, k), l.side, lerp(0.75, -0.55, q) * 0.62, 0.12 + 0.1 * Math.sin(k * 3)), look: near(p, l.dir, 1.4, l.side, 0, 0), fov: lerp(42, 54, k) };
}
/** The last metres: still behind the bullet, or as the victim saw them. */
export function hitShot(kind: Hit, p: THREE.Vector3, e: EntitySample, l: Line, k: number): Shot {
  if (kind === "ride") return rideShot("pov", p, l, 1);
  const eye = eyes(e); return { from: eye, pos: near(eye, l.dir, 0.1, l.side, 0, 0), look: l.o.clone(), fov: lerp(50, 38, k) };
}
/** Down they go. */
export function fallShot(kind: Fall, e: EntitySample, l: Line, k: number): Shot {
  const slide = 0.6 * ease(k * 2), body = new THREE.Vector3(e.x + l.dir.x * slide, e.y + lerp(1.25, 0.35, ease(k * 2.4)), e.z + l.dir.z * slide), a = 0.9 + k * 0.45;
  if (kind === "above") return { from: body, pos: near(body, l.dir, -0.7, l.side, 0.5, lerp(3, 4.6, ease(k))), look: body, fov: 50 };
  if (kind === "low") return { from: body, pos: near(new THREE.Vector3(body.x, e.y, body.z), l.dir, lerp(1.4, 1.9, k), l.side, 1.9, 0.28), look: body, fov: 56 };
  return { from: body, pos: near(body, l.dir, -Math.cos(a) * 3.1, l.side, Math.sin(a) * 3.1, 1.05), look: body, fov: 52 };
}
