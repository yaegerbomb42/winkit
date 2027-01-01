import type { GameMap } from "./map/builder";
import { mulberry } from "./math";
import type { SimState } from "./sim";

/*
 * How a match opens: five planes cross the map on random courses, ten seats in each. Everybody walks about
 * inside and jumps off the ramp when they like, or is tipped out at the edge, falls freely, and comes down the rest of the way under a parachute that opens by itself. A course is a straight line known from the
 * start, so client and server work out where a plane is from the tick alone.
 */
export const PLANES = { count: 5, seats: 10, speed: 18, low: 168, step: 7, /** How far inside the map a course begins and ends. */ margin: 9, /** No course is shorter. */ least: 230 } as const;
/** Falling, in metres and seconds: flat on the air, and head first. */
export const DIVE = { pull: 15, flat: 25, head: 46, glide: 17, rush: 9, steer: 26, /** Where the eyes are right after the impact; they come up on their own. */ crouch: 0.45, /** Seconds before the hands are free again. */ dazed: 0.55, /** Slower than this it was a hop, not a landing. */ crash: 3 } as const;
/** Under the parachute, in metres and seconds: looking ahead one glides far, looking down one comes down sooner. */
export const CHUTE = { /** It opens by itself this high over whatever is below. */ open: 60, /** Seconds of falling before one can open it by hand. */ early: 0.7, fall: 5.5, sink: 13, glide: 15.5, rush: 10, steer: 17, /** How hard the canopy bites. */ brake: 46 } as const;

export interface Course { x: number; y: number; z: number; /** Unit vector along it. */ dx: number; dz: number; yaw: number; length: number }
/** The planes of one match: when they set off, their courses, and who stands where. */
export interface Flight { start: number; courses: Course[]; seats: number[][] }

/** The line through (x, z) along `a`, from one edge of the map to the other. */
function across(map: GameMap, x: number, z: number, a: number, y: number): Course {
  const dx = -Math.sin(a), dz = -Math.cos(a), bx = map.bounds.x - PLANES.margin, bz = map.bounds.z - PLANES.margin;
  const reach = (s: 1 | -1): number => Math.min(dx * s > 0 ? (bx - x) / (dx * s) : dx * s < 0 ? (-bx - x) / (dx * s) : Infinity, dz * s > 0 ? (bz - z) / (dz * s) : dz * s < 0 ? (-bz - z) / (dz * s) : Infinity);
  const back = reach(-1); return { x: x - dx * back, y, z: z - dz * back, dx, dz, yaw: a, length: back + reach(1) };
}
/** Five courses that have nothing to do with each other, each at its own height. */
export function createFlight(map: GameMap, seed: number, start: number, players: readonly number[], /** People who go together, as many groups as there are. Without them everybody sits anywhere. */ groups?: readonly (readonly number[])[]): Flight {
  const rnd = mulberry(seed), courses = Array.from({ length: PLANES.count }, (_, i) => {
    for (;;) { const c = across(map, (rnd() * 2 - 1) * map.bounds.x * 0.4, (rnd() * 2 - 1) * map.bounds.z * 0.4, rnd() * Math.PI * 2, PLANES.low + i * PLANES.step); if (c.length >= Math.min(PLANES.least, map.bounds.z * 1.5)) return c; }
  });
  if (groups) return { start, courses, seats: together(groups, rnd, courses.length) };
  const order = players.map((id) => ({ id, k: rnd() })).sort((a, b) => a.k - b.k), seats = courses.map((_, i) => order.filter((__, n) => n % PLANES.count === i).map((p) => p.id));
  return { start, courses, seats };
}
/** Whole groups, the largest first, each into the plane with the most room. */
function together(groups: readonly (readonly number[])[], rnd: () => number, planes: number): number[][] {
  const seats: number[][] = Array.from({ length: planes }, () => []);
  for (const { g } of groups.map((g) => ({ g, k: rnd() })).sort((a, b) => b.g.length - a.g.length || a.k - b.k)) seats.reduce((a, b) => (b.length < a.length ? b : a)).push(...g);
  return seats;
}
/** Seconds a plane needs for its course. */
export const flightTime = (c: Course): number => c.length / PLANES.speed;
/** Where a plane is, `t` seconds after it set off. */
export function planeAt(c: Course, t: number): { x: number; y: number; z: number } { const d = PLANES.speed * t; return { x: c.x + c.dx * d, y: c.y, z: c.z + c.dz * d }; }
/** Where a place is in its plane: metres to the right and forward. Two rows along the walls. */
export const seatAt = (seat: number): { right: number; fore: number } => ({ right: seat % 2 ? 1.05 : -1.05, fore: 2.6 - Math.floor(seat / 2) * 1.35 });

/** Still in the plane, falling from it, or under the parachute. */
export const MODE_SEAT = 4, MODE_DIVE = 5, MODE_CHUTE = 6;
export const aloft = (s: Pick<SimState, "mode">): boolean => s.mode >= MODE_SEAT;
/** Puts somebody in their place as the plane sets off. */
export function board(s: SimState, c: Course, seat: number): void {
  const { right, fore } = seatAt(seat), at = { x: c.x - c.dz * right + c.dx * fore, y: c.y, z: c.z + c.dx * right + c.dz * fore };
  Object.assign(s, at, { vx: c.dx * PLANES.speed, vy: 0, vz: c.dz * PLANES.speed, yaw: c.yaw, pitch: 0, grounded: 1, crouched: 0, mode: MODE_SEAT, modeT: flightTime(c), fx: right, fy: 0, fz: fore, tx: 0, ty: 0, tz: 0 });
}
