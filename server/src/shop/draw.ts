import { randomInt } from "node:crypto";
import { CRATE_SKINS, ODDS_TOTAL, SKIN_CRATE } from "@winkit/shared";

/** A whole number from 0 up to, not including, `below`. */
export type Dice = (below: number) => number;
/** Which rarity comes up, with the chances everybody is told. */
export function rarityOf(roll: number): number { let sum = 0; return SKIN_CRATE.odds.findIndex((o) => (sum += o) > roll); }
/**
 * What is in one crate: a rarity for each skin by the published chances, then any skin of that rarity with the same chance.
 * Never one that is owned already. Whoever has all of a rarity gets the next higher one, or a lower one when there is none.
 */
export function draw(owned: ReadonlySet<number>, dice: Dice = randomInt): number[] {
  const out: number[] = [], left = (r: number): number[] => (CRATE_SKINS[r] ?? []).filter((n) => !owned.has(n) && !out.includes(n));
  for (let i = 0; i < SKIN_CRATE.skins; i++) {
    const wanted = rarityOf(dice(ODDS_TOTAL)), order = [...CRATE_SKINS.keys()].sort((a, b) => Number(a < wanted) - Number(b < wanted) || Math.abs(a - wanted) - Math.abs(b - wanted));
    const pool = order.map(left).find((l) => l.length); if (!pool) throw new Error("There is no skin left to draw"); out.push(pool[dice(pool.length)]!);
  }
  return out;
}
