import type { SimState, WorldPhysics } from "@winkit/shared";
import type { Spot } from "./nav";

/* What a computer opponent makes of something people built that stands in its way. */

/** A piece in the way: where the line to the next corner meets it, and how far off that is. */
export interface Obstacle { x: number; y: number; z: number; far: number; /** A door that is shut. */ door: boolean; /** One can look over it, and climb it. */ low: boolean }
export type Answer = "walk" | "ask" | "knock" | "climb" | "shoot";

/** Metres ahead that matter, and the heights at which a body meets something. */
const AHEAD = 1.8, SHIN = 0.6, CHEST = 1.45, SIDE = 0.3;
/** What leans this much can be walked up. */
const SLOPE = 0.3;
/** Ticks after which a way is worth asking for anew, a door that does not open is shot, and climbing is given up. */
const WAY_GOOD = 480, KNOCK = 150, CLIMB = 100;
/** Something in the way for longer than this is not worth it: the bot goes somewhere else. */
const GIVE_UP = 900;
/** Out of the way for this many ticks, it counts as passed. */
const PASSED = 45;

/** The first piece on the way to `to`. `wide` also looks past the shoulders, for somebody who got caught on a corner. */
export function inTheWay(phys: WorldPhysics, s: SimState, to: Spot, wide: boolean): Obstacle | null {
  const dx = to.x - s.x, dz = to.z - s.z, d = Math.hypot(dx, dz); if (!phys.pieces || d < 0.05) return null; const ux = dx / d, uz = dz / d, max = Math.min(AHEAD, d);
  for (const o of wide ? [0, SIDE, -SIDE] : [0]) {
    const x = s.x - uz * o, z = s.z + ux * o, meet = (h: number): Obstacle | null => { const q = phys.pieceAhead(x, s.y + h, z, ux, 0, uz, max); return q && q.ny < SLOPE ? { x: x + ux * q.distance, y: s.y + h, z: z + uz * q.distance, far: q.distance, door: q.door, low: false } : null; };
    const chest = meet(CHEST); if (chest) return chest; const shin = meet(SHIN); if (shin) return { ...shin, low: true };
  }
  return null;
}

/** Remembers how long something has been in the way, and decides: another way, the handle, over it, or through it. */
export class Breach {
  private since = -1; private last = -1; private asked = -Infinity;
  /** A new body, somewhere else. */
  reset(): void { this.since = this.last = -1; this.asked = -Infinity; }
  /** Still worth the time, so standing before it is not the same as being lost. */
  busy(tick: number): boolean { return this.since >= 0 && tick - this.last < PASSED && tick - this.since < GIVE_UP; }
  /** `can`: a way can be asked for from here, and one is being worked out already. */
  decide(met: Obstacle | null, tick: number, can: { ask: boolean; waiting: boolean }): Answer {
    if (!met) { if (tick - this.last > PASSED) this.since = -1; return "walk"; }
    if (this.since < 0) this.since = tick; this.last = tick; const long = tick - this.since;
    if (met.door && long < KNOCK) return "knock"; if (can.waiting || long > GIVE_UP) return "walk";
    if (can.ask && tick - this.asked > WAY_GOOD) { this.asked = tick; return "ask"; }
    return met.low && long < CLIMB ? "climb" : "shoot";
  }
}
