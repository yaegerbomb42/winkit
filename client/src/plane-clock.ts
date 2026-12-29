import { PLANES, type Course } from "@winkit/shared";

/** How quickly my own plane falls back into step with the others once I am out of it. */
const SETTLE = 0.9;
/** I am simulated a little ahead of what I see of others, and so is the plane I sit in. This keeps the two apart. */
export class PlaneClock {
  private lead = 0;
  reset(): void { this.lead = 0; }
  /** I am in the plane on course `c`, whose cabin is at `at`, while others are shown as they were `t` seconds into the flight. */
  seated(c: Course, at: { x: number; z: number }, t: number): void { this.lead = ((at.x - c.x) * c.dx + (at.z - c.z) * c.dz) / PLANES.speed - t; }
  left(dt: number): void { this.lead *= Math.exp(-SETTLE * dt); }
  /** Seconds along its course at which to draw plane `i`. */
  time(i: number, mine: number, t: number): number { return i === mine ? t + this.lead : t; }
}
