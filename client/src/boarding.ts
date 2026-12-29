import { PLANES, RULES, clamp } from "@winkit/shared";

/*
 * The seconds before a match on Winkit Island: everybody runs up a ramp, and five planes take off. Drawn only;
 * the server knows nothing of it. All of it follows from the countdown, so everybody sees the same.
 */
/** Where the island lies: far outside the map, so that neither is ever seen from the other. */
export const ISLAND = { x: 0, z: -2400 } as const;
/** Seconds: the first runner sets off, one after another, and the first plane rolls. The rest follow it. */
export const BOARDING = { first: 0.35, gap: 0.27, roll: 6.1, stagger: 0.2 } as const;
/** Metres between planes, how high their cabin floor is on the ground, foot and top of the ramp behind them. */
export const LANES = { apart: 31, floor: 1.5, foot: 9.3, top: 6.3 } as const;
/** Metres a second, and that squared. */
const RUN = 5.6, THRUST = 14, LIFT = { after: 2.1, rate: 3.6 } as const;
/** First in line, and how much further back each pair stands. */
const QUEUE = { from: 13.5, pair: 1.7, side: 0.62 } as const;

export interface PlaneOnIsland { x: number; y: number; z: number; pitch: number; /** Seconds since it began to roll; negative while it waits. */ rolling: number }
export interface Boarder { x: number; y: number; z: number; running: boolean; aboard: boolean }

/** Seconds since the countdown began, from the seconds left of it. */
export const sinceCountdown = (left: number): number => clamp(RULES.countdown - left, 0, RULES.countdown);

/** Where plane `i` is, `t` seconds in. The middle one goes first. */
export function planeOnIsland(i: number, t: number): PlaneOnIsland {
  const lane = i - (PLANES.count - 1) / 2, s = t - BOARDING.roll - Math.abs(lane) * BOARDING.stagger, u = Math.max(0, s), up = Math.max(0, u - LIFT.after);
  return { x: ISLAND.x + lane * LANES.apart, y: LANES.floor + LIFT.rate * up * up, z: ISLAND.z - (THRUST / 2) * u * u, pitch: 0.17 * Math.min(1, Math.max(0, u - LIFT.after + 0.4) / 0.9), rolling: s };
}
/** Where the person in seat `seat` of plane `i` is, `t` seconds in: in line, running, or up the ramp and gone. */
export function boarder(i: number, seat: number, t: number): Boarder {
  const row = Math.floor(seat / 2), side = seat % 2 ? QUEUE.side : -QUEUE.side, go = BOARDING.first + seat * BOARDING.gap, z = QUEUE.from + row * QUEUE.pair - RUN * Math.max(0, t - go);
  const climb = clamp((LANES.foot - z) / (LANES.foot - LANES.top), 0, 1); return { x: planeOnIsland(i, 0).x + side, y: LANES.floor * climb, z: ISLAND.z + z, running: t > go, aboard: z < LANES.top - 0.6 };
}

export interface Shot { from: readonly [number, number, number]; to: readonly [number, number, number]; fov: number }
const mix = (a: readonly [number, number, number], b: readonly [number, number, number], k: number): [number, number, number] => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
/** Three pictures: among the runners, over the whole line of planes, and beside the runway as they come past. Metres from the island's middle. */
const CUTS = [
  { until: 3.4, a: [5.4, 1.7, 23], b: [3.8, 2.1, 17.5], at: [0, 1.9, 4], to: [0, 2.3, 0], fov: 62 },
  { until: 6.4, a: [-74, 13, -40], b: [-52, 8, -46], at: [4, 2, 4], to: [10, 2, 0], fov: 56 },
  { until: Infinity, a: [-15.5, 2.2, -72], b: [-15.5, 2.6, -76], at: [0, 3, 0], to: [0, 3, 0], fov: 72 },
] as const;
/** The camera, `t` seconds in. In the last picture it turns after the middle plane. */
export function shotAt(t: number): Shot {
  const n = CUTS.findIndex((c) => t < c.until), c = CUTS[n]!, start = n ? CUTS[n - 1]!.until : 0, k = clamp((t - start) / (Math.min(c.until, RULES.countdown) - start), 0, 1), s = k * k * (3 - 2 * k), p = planeOnIsland(2, t);
  const aim = n === CUTS.length - 1 ? [p.x - ISLAND.x, p.y + 1.5, p.z - ISLAND.z] as const : mix(c.at, c.to, s); const at = (q: readonly [number, number, number]): [number, number, number] => [ISLAND.x + q[0], q[1], ISLAND.z + q[2]]; return { from: at(mix(c.a, c.b, s)), to: at(aim), fov: c.fov };
}
