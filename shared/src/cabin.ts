import { BTN, DT } from "./constants";
import { approach, clamp } from "./math";
import type { SimState } from "./sim";

/*
 * Inside the plane, before the jump. People walk about in a cabin that moves: their place in it is kept in the six
 * numbers climbing uses on the ground (fx, fy, fz = right, up from the floor, forward; tx, ty, tz = the same as speeds),
 * so walking is as exact as on land and nothing new goes over the wire. `modeT` counts down to the edge of the map.
 */
export const CABIN = {
  /** How far to either side, and how far forward, somebody can stand. */ half: 1.12, front: 5.3,
  /** Where the ramp begins and where it ends, behind the middle of the cabin; and how steep it is. */ sill: -6.2, end: -9.3, slope: 0.4466,
  walk: 4.6, run: 6.8, grip: 40, /** Speed of a hop, and what pulls it down. */ hop: 3.4, pull: 11,
  /** Seconds before the edge at which the pilot has had enough and lifts the nose, how fast people then slide, and what their legs still do. */ tip: 3.2, slide: 9, tired: 0.35, /** How high the nose goes, in radians. */ nose: 0.3,
} as const;

/** Height of the floor: level, then down the ramp. */
export const cabinFloor = (fore: number): number => fore < CABIN.sill ? (fore - CABIN.sill) * CABIN.slope : 0;
/** How far a plane has its nose up, `left` seconds before the edge of the map. It levels out again beyond it. */
export function tipping(left: number): number { const k = left > 0 ? clamp((CABIN.tip - left) / 1.2, 0, 1) : clamp(1 + left / 3, 0, 1); return CABIN.nose * k * k * (3 - 2 * k); }
/** Planes fly at least 7 m above each other, so two people at nearly the same height are in the same one. Both must be in a plane. */
export const sameCabin = (a: Pick<SimState, "y">, b: Pick<SimState, "y">): boolean => Math.abs(a.y - b.y) < 3.5;

/** One tick aboard. `wx`, `wz` is where they push, over the ground. True once they are out. */
export function stepCabin(s: SimState, btn: number, pressed: number, wx: number, wz: number): boolean {
  const speed = Math.hypot(s.vx, s.vz), dx = s.vx / speed, dz = s.vz / speed, tipped = s.modeT < CABIN.tip, right = s.fx, up = s.fy + cabinFloor(s.fz), fore = s.fz;
  const most = (btn & BTN.sprint ? CABIN.run : CABIN.walk) * (tipped ? CABIN.tired : 1), grip = (s.grounded ? CABIN.grip : CABIN.grip * 0.25) * DT;
  s.sprint = btn & BTN.sprint && Math.hypot(wx, wz) > 0.5 ? 1 : 0;
  s.tx = approach(s.tx, (wz * dx - wx * dz) * most, grip); s.tz = approach(s.tz, (wx * dx + wz * dz) * most - (tipped ? CABIN.slide : 0), tipped ? grip * 0.4 : grip);
  if (s.grounded && pressed & BTN.jump) { s.ty = CABIN.hop; s.grounded = 0; }
  s.fx = clamp(right + s.tx * DT, -CABIN.half, CABIN.half); s.fz = Math.min(CABIN.front, fore + s.tz * DT); if (s.fx !== right + s.tx * DT) s.tx = 0; if (s.fz === CABIN.front) s.tz = Math.min(0, s.tz);
  if (!s.grounded) { s.ty -= CABIN.pull * DT; s.fy += s.ty * DT; if (s.fy <= 0) { s.fy = s.ty = 0; s.grounded = 1; } }
  const r = s.fx - right, f = s.fz - fore; s.x += s.vx * DT - dz * r + dx * f; s.z += s.vz * DT + dx * r + dz * f; s.y += s.fy + cabinFloor(s.fz) - up; s.modeT -= DT;
  if (s.modeT > 0 && s.fz > CABIN.end) return false;
  s.vx += -dz * s.tx + dx * s.tz; s.vz += dx * s.tx + dz * s.tz; if (s.fz > CABIN.end + 1) s.y -= 2; // Thrown out through the floor, for want of a better way
  s.vy = Math.min(1.5, s.ty); s.fx = s.fy = s.fz = s.tx = s.ty = s.tz = 0; s.grounded = 0; s.sprint = 0; return true;
}
