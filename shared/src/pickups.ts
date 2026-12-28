import { ARMOR_MAX, HEALTH, ITEM_REACH, WP, isWeaponItem, type ItemKind } from "./constants";
import type { Resting } from "./projectile";
import type { Drop } from "./protocol";
import type { SimState } from "./sim";

/*
 * Who may pick up what. The server asks before it hands anything over; the client asks to decide whether
 * to offer it, and so whether E picks up or leans. Nothing here changes anything.
 */

/** Someone alive who might take something. `collects` is whether the mode has weapons lying about to collect. */
export interface Taker { id: number; health: number; collects: boolean; sim: SimState }
type Place = { x: number; y: number; z: number };

export function nearItem(s: SimState, it: Place): boolean {
  const reach = ITEM_REACH * Math.max(1, s.size * 0.45);
  return Math.abs(s.x - it.x) <= reach && Math.abs(s.z - it.z) <= reach && s.y <= it.y + 1.6 && s.y >= it.y - 1.2;
}
/** Would it do any good? */
export function usefulItem(p: Taker, kind: ItemKind): boolean {
  const s = p.sim;
  if (kind === "med") return p.health < HEALTH || s.leg > 0;
  if (kind === "armor") return p.health < ARMOR_MAX;
  if (kind === "core") return s.cdPounce > 0 || s.cdFlash > 0 || s.cdMega > 0 || s.cdGiant > 0;
  return p.collects && isWeaponItem(kind);
}
export const canTakeItem = (p: Taker, it: Place & { kind: ItemKind }) => nearItem(p.sim, it) && usefulItem(p, it.kind);
/** A gun someone left on the ground. */
export function canTakeDrop(p: Taker, d: Drop): boolean {
  const s = p.sim;
  return p.collects && Math.hypot(d.x - s.x, d.z - s.z) <= ITEM_REACH * s.size && d.y >= s.y - 1.2 && d.y <= s.y + 1.8;
}
/** A thrown tomahawk goes back only to its owner, tomahawk in hand. */
export function canTakeAxe(p: Taker, a: Resting): boolean {
  const s = p.sim;
  return a.owner === p.id && s.weapon === WP.tomahawk && Math.hypot(a.x - s.x, a.z - s.z) <= 1.5 * s.size && a.y >= s.y - 1 && a.y <= s.y + 2.7 * s.size;
}
