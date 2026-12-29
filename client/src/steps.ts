import { DT, MODE, MOVE, spring, type SimState } from "@winkit/shared";

/** How far the view hangs below the body that climbs, at the last two ticks; how fast that grows; and the slope underfoot, in metres a tick. */
export interface Climb { readonly before: number; readonly now: number; readonly v: number; readonly slope: number; readonly last: number }
export const LEVEL: Climb = { before: 0, now: 0, v: 0, slope: 0, last: 0 };

/** Critically damped: the view catches up in about a quarter of a second and never swings past. */
const RATE = 18, STIFF = RATE * RATE, DAMP = 2 * RATE;
/** Seconds off the ground that still count as the same stairs. */
const HOP = 0.1;

/** What two ticks in a row have in common is a slope. The rest of a tick is a step. */
const shared = (a: number, b: number): number => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

/** One tick later. The view carries on along the last slope; whatever the body does otherwise goes into the spring. */
export function climb(c: Climb, a: SimState, b: SimState): Climb {
  const s = spring(c.now, c.v, STIFF, DAMP, DT), dy = b.y - a.y, still = { before: c.now, now: s.at, v: s.v };
  const walking = a.mode === MODE.walk && b.mode === MODE.walk && !a.ride && !b.ride;
  if (!walking || Math.abs(dy) > MOVE.stepHeight + 0.01) return { ...still, slope: 0, last: 0 };
  if (!a.grounded || !b.grounded) return b.air > HOP ? { ...still, slope: 0, last: 0 } : { ...still, slope: c.slope, last: c.last };
  const slope = shared(dy, c.last);
  return { before: c.now, now: s.at + dy - c.slope, v: s.v + (slope - c.slope) / DT, slope, last: dy };
}
/** How far below the eyes the view is, `t` of the way from one tick to the next. */
export const viewDrop = (c: Climb, t: number): number => c.before + (c.now - c.before) * t;
