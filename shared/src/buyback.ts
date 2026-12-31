import type { Zone } from "./zone";

/*
 * Buying a team back, in teams matches only. Eliminations and power crates put money into a purse the team shares.
 * Whoever still stands may spend it on a respawn kit. It comes down under a parachute that everybody sees, and once
 * somebody of the team opens it, all of the team who are out drop in from above it.
 */
export const BUYBACK = {
  /** What an elimination and an opened power crate bring in, and the most a purse holds. */ kill: 300, crate: 200, most: 3000,
  /** The first kit, and how much more each one after it costs. */ price: 600, dearer: 300,
  /** Metres above the kit they come back at, and how far apart. */ height: 78, apart: 2.4,
} as const;
/** What a team can do about it, told to that team alone. */
export interface Purse { cash: number; /** What the next kit costs. */ price: number; /** One is on its way or waiting to be opened. */ sent: boolean; /** The tick after which none can be called any more. */ until: number }
export const EMPTY_PURSE: Purse = { cash: 0, price: BUYBACK.price, sent: false, until: 0 };
/** What a team pays for a kit after so many. */
export const kitPrice = (bought: number): number => BUYBACK.price + BUYBACK.dearer * bought;
/** Seconds into a match when it stops: once the last pocket is all that is left, whoever is out stays out. */
export const kitsEnd = (z: Pick<Zone, "pocketAt">): number => z.pocketAt;
export type BuyState = "none" | "shut" | "sent" | "short" | "ready";
/** Where a team with `out` people down stands at this tick. */
export function buyState(p: Purse, out: number, tick: number): BuyState { return out < 1 ? "none" : p.sent ? "sent" : tick >= p.until ? "shut" : p.cash < p.price ? "short" : "ready"; }
