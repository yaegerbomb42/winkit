import { CELL_SIDE, DOOR_TOP, KIND, OPENING, boxesOf, middleOf, type Place } from "./building";
import { clamp } from "./math";
import type { MapBox } from "./map/builder";
import type { WorldPhysics } from "./physics";
import { eyePosition, type SimState } from "./sim";

/** How the door of a doorway stands: shut, or swung to the side where X or Z grows, or to the other. */
export const DOOR = { shut: 0, front: 1, back: 2 } as const;
/** Seconds a door takes to swing, and to fly open. Until then nobody can move it again. What it stops changes at once. */
export const SWING = 0.28, FLING = 0.12;
export const LEAF = 0.08;
/** Metres on the ground plan from which a door can be reached, and how much higher or lower it may be. */
const REACH = 2.4, STOREY = 1.2;
/** Nearer than this one is in the doorway and need not look at it; else the door has to be this far towards the middle of the view, as a cosine. */
const WITHIN = 0.8, FACING = 0.5, HANDLE = 1.05;
const JAMB = (CELL_SIDE - OPENING) / 2;

export interface DoorAt { id: number; place: Place; door: number }
export const hasDoor = (kind: number): boolean => kind === KIND.doorway;

/** The middle of a door `swing` of the way open, 0 to 1, and how it is turned about Y. It hangs on the edge of its opening, so all of that is free when it is open. */
export function leafPose(p: Place, door: number, swing: number): { x: number; z: number; yaw: number } {
  const side = door === DOOR.back ? -1 : 1, k = clamp(swing, 0, 1), c = k === 1 ? 0 : Math.cos((k * Math.PI) / 2), s = k === 1 ? 1 : Math.sin((k * Math.PI) / 2), far = OPENING / 2, thin = LEAF / 2;
  const along = JAMB + far * c - thin * s, off = side * (far * s + thin * c - thin), x = p.i * CELL_SIDE, z = p.j * CELL_SIDE;
  return p.turn === 0 ? { x: x + along, z: z + off, yaw: Math.atan2(-side * s, c) } : { x: x + off, z: z + along, yaw: Math.atan2(-c, side * s) };
}
/** The door itself as it stands. */
export function leafOf(p: Place, door: number): MapBox {
  const shut = door === DOOR.shut, { x, z } = leafPose(p, door, shut ? 0 : 1), wide = shut === (p.turn === 0);
  return { x, y: p.h / 100 + DOOR_TOP / 2, z, sx: wide ? OPENING : LEAF, sy: DOOR_TOP, sz: wide ? LEAF : OPENING, yaw: 0, pitch: 0, mat: "wood", tint: 0xffffff, move: true, shot: true, vis: true, fine: false, shut };
}
/** All that stops people and bullets: the piece, and its door if it has one. */
export const solidsOf = (p: Place, door = 0): MapBox[] => (hasDoor(p.kind) ? [...boxesOf(p), leafOf(p, door)] : boxesOf(p));
/** The way a door swings from somebody: away from them. */
export function awayFrom(p: Place, at: { x: number; z: number }): number {
  const m = middleOf(p); return (p.turn === 0 ? at.z - m.z : at.x - m.x) > 0 ? DOOR.back : DOOR.front;
}
/** The door that somebody means who presses the button here: the nearest they look at with nothing in between. */
export function doorFor(w: WorldPhysics, s: SimState, doors: Iterable<DoorAt>): DoorAt | null {
  const eye = eyePosition(s); let best: DoorAt | null = null, near = REACH;
  for (const q of doors) {
    const m = middleOf(q.place), foot = q.place.h / 100, dx = m.x - s.x, dz = m.z - s.z, d = Math.hypot(dx, dz);
    if (d > near || Math.abs(foot - s.y) > STOREY || (d > WITHIN && (-Math.sin(s.yaw) * dx - Math.cos(s.yaw) * dz) / d < FACING)) continue;
    const dy = foot + HANDLE - eye.y, l = Math.hypot(dx, dy, dz), hit = w.castShot(eye.x, eye.y, eye.z, dx / l, dy / l, dz / l, l);
    if (!hit || hit.piece === q.id) { best = q; near = d; }
  }
  return best;
}
