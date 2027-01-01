import { ARMOR_MAX, HEALTH, ITEM_REACH, WP, isWeaponItem, weaponOfItem, type ItemKind } from "./constants";
import { gunOf } from "./loadout";
import type { Resting } from "./projectile";
import type { Drop } from "./protocol";
import type { SimState } from "./sim";

/*
 * Who may pick up what. The server asks before it hands anything over; the client asks to decide whether
 * to offer it. Nothing here changes anything.
 */

/** Someone alive who might take something. `health` is that of the body itself: a Shield on top of it heals nothing. */
export interface Taker { id: number; /** Whose side they are on, in teams. */ team?: number; health: number; sim: SimState }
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
  return isWeaponItem(kind) && usefulGun(s, weaponOfItem(kind), Infinity);
}
/** A gun one already carries is only good for the rounds in it. */
function usefulGun(s: SimState, weapon: number, ammo: number): boolean {
  if (s.weapon === weapon) return Math.min(ammo, gunOf(weapon, s.fit).magazine) > s.ammo;
  return s.holster !== weapon || Math.min(ammo, gunOf(weapon, s.holsterFit).magazine) > s.holsterAmmo;
}
export const canTakeItem = (p: Taker, it: Place & { kind: ItemKind }) => nearItem(p.sim, it) && usefulItem(p, it.kind);
/** A gun someone left on the ground. */
export function canTakeDrop(p: Taker, d: Drop): boolean {
  const s = p.sim;
  return Math.hypot(d.x - s.x, d.z - s.z) <= ITEM_REACH * s.size && d.y >= s.y - 1.2 && d.y <= s.y + 1.8 && usefulGun(s, d.weapon, d.ammo);
}
/** A thrown tomahawk goes back only to its owner, tomahawk in hand. */
export function canTakeAxe(p: Taker, a: Resting): boolean {
  const s = p.sim;
  return a.owner === p.id && s.weapon === WP.tomahawk && Math.hypot(a.x - s.x, a.z - s.z) <= 1.5 * s.size && a.y >= s.y - 1 && a.y <= s.y + 2.7 * s.size;
}
