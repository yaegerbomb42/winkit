import { clamp, lerp, type Ladder, type Vec3, type WorldPhysics } from "@winkit/shared";

/* Where hands and feet hold on: rungs, the edge being climbed over, and the steps underfoot. For looks only; nothing here moves anybody. */

/** Height of the first rung over the foot of a ladder and the distance between rungs, as `rungs` in the map builds them. */
const FIRST = 0.3, GAP = 0.4;
/** Every limb takes every other rung. */
const REACH = GAP * 2;
/** How high over the feet a limb takes hold. A hand and the foot of the other side move together. */
const HAND = 1.88, FOOT = 0.68;
/** The share of a reach during which a limb holds still. */
const HELD = 0.62;
const ease = (t: number): number => t * t * (3 - 2 * t);

export interface Hold { /** Height in the world. */ y: number; /** 0 while it holds, 1 halfway to the next rung. */ off: number }
/** The rung a hand or foot is on, for somebody whose feet are at `y`. Depends on nothing else, so it holds still while they do. */
export function rung(l: Ladder, y: number, foot: boolean, right: boolean): Hold {
  const base = l.y0 + FIRST + (foot === right ? 0 : GAP), at = (y + (foot ? FOOT : HAND) - base) / REACH, n = Math.floor(at), move = clamp((at - n - HELD) / (1 - HELD), 0, 1);
  return { y: base + (n + ease(move)) * REACH, off: Math.sin(move * Math.PI) };
}
/** The ladder somebody is on, if there is one here. */
export function ladderHere(ladders: readonly Ladder[], x: number, y: number, z: number, slack = 0.25): Ladder | null {
  for (const l of ladders) if (x > l.x0 - slack && x < l.x1 + slack && z > l.z0 - slack && z < l.z1 + slack && y > l.y0 - 0.6 && y < l.y1 + 0.6) return l;
  return null;
}
/** The way somebody on it faces, as a yaw. */
export const ladderYaw = (l: Ladder): number => Math.atan2(l.nx, l.nz);
/** Where the rungs are, `side` metres to the right of the middle as the climber sees it. */
export function onRungs(l: Ladder, side: number, y: number, out: Vec3): Vec3 {
  const x = (l.x0 + l.x1) / 2, z = (l.z0 + l.z1) / 2;
  out.x = l.nx ? (l.nx > 0 ? l.x0 : l.x1) : x; out.z = l.nz ? (l.nz > 0 ? l.z0 : l.z1) : z;
  out.x += l.nz * side; out.z -= l.nx * side; out.y = y; return out;
}

/** The edge somebody climbs over: a point on it, and the way across. */
export interface Edge extends Vec3 { ax: number; az: number; /** Metres over where the climb began. */ rise: number }
const LOW = 0.3, HIGH = 2.4, FAR = 1.3;
/** Feels out the edge ahead of somebody who has just begun to climb over it. */
export function edgeAhead(w: WorldPhysics, x: number, y: number, z: number, ax: number, az: number): Edge | null {
  let wall = -1;
  for (let h = LOW; h <= HIGH; h += 0.15) {
    const d = w.rayDistance(x, y + h, z, ax, 0, az, FAR, true);
    if (d >= 0 && (wall < 0 || d < wall + 0.3)) { wall = d; continue; }
    if (wall < 0) continue;
    const below = w.rayDistance(x + ax * (wall + 0.04), y + h, z + az * (wall + 0.04), 0, -1, 0, 0.3, true); if (below < 0) return null;
    return { x: x + ax * wall, y: y + h - below, z: z + az * wall, ax, az, rise: h - below };
  }
  return null;
}
/** How firmly the hands are on the edge: all the way up, and let go once the body is past it. */
export const grasp = (e: Edge, x: number, z: number): number => clamp(((e.x - x) * e.ax + (e.z - z) * e.az + 0.25) / 0.3, 0, 1);
/** Low edges taken at a run need one hand, the others both. */
export const oneHanded = (e: Edge, speed: number): boolean => e.rise < 1.3 && speed > 3;

/** Height of the ground under a foot over or under the body's, no further than a step. */
export function groundUnder(w: WorldPhysics, x: number, y: number, z: number): number {
  const d = w.rayDistance(x, y + STEP, z, 0, -1, 0, STEP * 2, true); return d <= 0 ? 0 : STEP - d;
}
const STEP = 0.45;

/** Sliding down: hands and feet on the rails. 0 to 1 from the speed upwards. */
export const slidingDown = (vy: number): number => clamp((-vy - 5) / 2, 0, 1);
/** How far a limb leans off the rungs while it reaches for the next. */
export const REACH_OFF = 0.1;
/** Half the way between the hands on a rung, and on the rails. */
export const handApart = (slide: number): number => lerp(0.17, 0.28, slide);
