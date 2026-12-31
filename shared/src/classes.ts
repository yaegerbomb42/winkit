import { WEAPONS, WP } from "./constants";
import { CLASS_NAME_LENGTH, FIT_SLOTS, MAX_CLASSES, cleanFit, type ClassGun, type ClassSetup, type Fit } from "./loadout";
import { LETHAL, cleanLethal } from "./lethals";
import { isRude } from "./names";
import { cleanPerks } from "./perks";

/*
 * Classes: what a page may save and send, and when one can be called in during a match. Every class goes through
 * here, on the page when it is read from storage and on the server when it arrives, so neither trusts what it is given.
 */

/** A class can be called in once per match: after this many seconds, or sooner with this many eliminations. Until then everybody lives off the ground. */
export const CLASS_CALL = { after: 120, kills: 2 } as const;
/** How far along somebody is: the tick from which they can call (0: not now), whether it is on its way, and whether they have it. */
export interface KitState { ready: number; sent: boolean; worn: boolean }

/** What fits in a side pocket. Everything else is a primary. */
const SIDEARMS: ReadonlySet<number> = new Set([WP.pistol, WP.revolver, WP.tomahawk, WP.knife, WP.stars, WP.smoker]);
export type GunSlot = "primary" | "secondary";
export const gunsFor = (slot: GunSlot): number[] => WEAPONS.flatMap((_, i) => (SIDEARMS.has(i) === (slot === "secondary") ? [i] : []));

const NAMELESS = "Class", BARE: Fit = [0, 0, 0, 0];
type Bag = Readonly<Record<string, unknown>>;
const bag = (v: unknown): Bag | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null);

/** The rules of player names, with room for less. */
export function cleanClassName(v: unknown): string {
  const s = typeof v === "string" ? [...v.replace(/[^\p{L}\p{N} _.\-]/gu, "").trim()].slice(0, CLASS_NAME_LENGTH).join("").trim() : ""; return s && !isRude(s) ? s : NAMELESS;
}
function cleanGun(v: unknown, slot: GunSlot): ClassGun {
  const g = bag(v), guns = gunsFor(slot), weapon = guns.find((i) => i === g?.weapon); if (weapon === undefined) return { weapon: slot === "primary" ? WP.rifle : WP.pistol, fit: BARE };
  const sent: readonly unknown[] = Array.isArray(g?.fit) ? g.fit : [], [o, b, m, h] = FIT_SLOTS.map((_, i) => { const n = sent[i]; return typeof n === "number" && Number.isInteger(n) ? n : 0; });
  return { weapon, fit: cleanFit(weapon, [o!, b!, m!, h!]) };
}
/** A class that can be played, whatever came in. Null when it was not even an object. */
export function cleanClass(v: unknown): ClassSetup | null {
  const c = bag(v); return c && { name: cleanClassName(c.name), primary: cleanGun(c.primary, "primary"), secondary: cleanGun(c.secondary, "secondary"), lethal: cleanLethal(c.lethal), perks: cleanPerks(c.perks) };
}
export const cleanClasses = (v: unknown): ClassSetup[] => (Array.isArray(v) ? v.slice(0, MAX_CLASSES).flatMap((c) => cleanClass(c) ?? []) : []);

const starter = (name: string, primary: number, secondary: number, perks: ClassSetup["perks"]): ClassSetup => ({ name, primary: { weapon: primary, fit: BARE }, secondary: { weapon: secondary, fit: BARE }, lethal: LETHAL.camera, perks });
/** What everybody has before they change anything, and what bots choose from. */
export const STARTING_CLASSES: readonly ClassSetup[] = [
  starter("Assault", WP.rifle, WP.pistol, [1, 1, 5]), starter("Rusher", WP.smg, WP.knife, [3, 3, 1]), starter("Marksman", WP.marksman, WP.revolver, [5, 2, 3]),
  starter("Breacher", WP.shotgun, WP.pistol, [4, 4, 2]), starter("Overwatch", WP.sniper, WP.pistol, [2, 2, 4]), starter("Ninja", WP.blowdart, WP.stars, [5, 3, 1]), starter("Fog", WP.shotgun, WP.smoker, [4, 1, 2]),
];
