import { BODY, DT, MOVE } from "./constants";
import type { WorldPhysics } from "./physics";
import type { SimState } from "./sim";

/* What legs do with walls and slopes. Part of the simulation, so page and server run the same. */

/**
 * Off a wall. `most` kicks before the ground is touched again, and never two in a row off walls that face the same way
 * (`same` is the cosine between them), so a single wall is no ladder. `wait` is how long into a jump it starts to count.
 */
const KICK = { up: 5.4, away: 5, most: 3, same: 0.7, wait: 0.2, reach: 0.24, /** Where on the body a wall is felt for: a crate at knee height is none. */ from: 0.6, height: 1 } as const;
const SIDES = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
const feel = { x: 0, y: 0, z: 0 };

/** Whether the wall on one side can be kicked off. `w.wallX` and `w.wallZ` then point away from it. */
function wallOn(s: SimState, w: WorldPhysics, dx: number, dz: number): boolean {
  feel.x = s.x; feel.y = s.y + KICK.from; feel.z = s.z;
  w.move(feel, dx * KICK.reach, 0, dz * KICK.reach, KICK.height, BODY.radius, false);
  return (w.wallX !== 0 || w.wallZ !== 0) && !(s.kicks > 0 && w.wallX * s.kickX + w.wallZ * s.kickZ > KICK.same);
}
/** A jump pressed in the air beside a wall. Turns what speed there was into the wall around; never adds to a run. */
export function kickOff(s: SimState, w: WorldPhysics): boolean {
  if (s.grounded || s.air < KICK.wait || s.kicks >= KICK.most) return false;
  const side = SIDES.find(([dx, dz]) => wallOn(s, w, dx, dz)); if (!side) return false;
  const nx = w.wallX, nz = w.wallZ, was = Math.hypot(s.vx, s.vz), into = s.vx * nx + s.vz * nz, push = Math.max(into, KICK.away) - into;
  const vx = s.vx + nx * push, vz = s.vz + nz * push, k = Math.min(1, Math.max(was, MOVE.sprint) / Math.hypot(vx, vz));
  s.vx = vx * k; s.vz = vz * k; s.vy = KICK.up * (1 - s.leg * 0.3);
  s.kicks++; s.kickX = nx; s.kickZ = nz; s.jumpBuf = 0; return true;
}

/** How much of the pull of the ground goes into a slide, and metres a tick downhill from which one does not tire. */
const PULL = 0.85, DOWNHILL = 0.03;
/** Downhill a slide gathers speed and lasts; uphill it dies. `rise` is how far this tick went up. */
export function slideSlope(s: SimState, rise: number): void {
  const v = Math.hypot(s.vx, s.vz); if (!v || !rise) return;
  const to = Math.min(Math.max(v, MOVE.slideMax), Math.sqrt(Math.max(0, v * v - 2 * MOVE.gravity * PULL * rise)));
  s.vx *= to / v; s.vz *= to / v; if (rise < -DOWNHILL) s.modeT = Math.max(0, s.modeT - DT);
}
