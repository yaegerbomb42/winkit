import { DT, POWERS } from "./constants";
import type { Taker } from "./pickups";

/*
 * Power crates: now and then one comes down under a parachute somewhere on the map, and everybody's radar
 * shows it. Where it hangs follows from the tick it was let go, so nobody has to be told as it falls.
 */

export const CRATE = {
  /** Metres it starts above where it lands, and how fast it sinks. */
  height: 90, fall: 9,
  /** How close you must stand to open one. */
  reach: 2.4,
  /** Seconds into a match before the first, between one and the next, and how much that varies either way. */
  first: 35, every: 42, jitter: 14,
  /** Unopened crates at any time. */
  most: 4,
} as const;

/** A crate on its way down or waiting: which power is inside, where it lands, and the tick it was let go. */
export interface Crate { id: number; power: number; x: number; y: number; z: number; at: number; /** Somebody's class, which only they can open. `power` is NO_POWER then. */ owner?: number; /** A respawn kit, for this team alone. The same goes for `power`. */ team?: number }
export const NO_POWER = 255;
/** The colour of a respawn kit's beam. */
export const KIT_HEX = 0x3ed598;

/** Metres it still hangs above the ground; 0 once it is down. */
export const crateHeight = (c: Crate, tick: number): number => Math.max(0, CRATE.height - Math.max(0, tick - c.at) * DT * CRATE.fall);
export const crateLanded = (c: Crate, tick: number): boolean => crateHeight(c, tick) <= 0;
export function canOpenCrate(p: Taker, c: Crate, tick: number): boolean {
  const s = p.sim;
  return (!c.owner || c.owner === p.id) && (!c.team || c.team === p.team) && !s.ride && crateLanded(c, tick) && Math.hypot(c.x - s.x, c.z - s.z) <= CRATE.reach * Math.max(1, s.size * 0.6) && Math.abs(c.y - s.y) < 2;
}
/** What the prompt and the feed call it. */
export const crateName = (c: Crate): string => (c.owner ? "your class" : c.team ? "respawn kit" : POWERS[c.power]?.name ?? "Power");
