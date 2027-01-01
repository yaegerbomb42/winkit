import { QUIET, SCOPED, WP, gunOf, type SimState } from "@winkit/shared";

/* What a shot and a reload look and sound like, by weapon. Nothing here changes what they do. */

/** Weapons that spit no fire: blades, strings and arms. */
const COLD: ReadonlySet<number> = new Set([WP.knife, WP.bow, WP.tomahawk, WP.crossbow, WP.stars, WP.smoker, WP.blowdart, WP.quarrel]);
export const spitsFire = (weapon: number): boolean => !COLD.has(weapon);
/** Size of the flash at the muzzle, next to the rifle's. */
const FLASH: Readonly<Record<number, number>> = {
  [WP.sniper]: 1.7, [WP.minigun]: 0.6, [WP.shotgun]: 1.6, [WP.smg]: 0.78, [WP.marksman]: 1.2, [WP.revolver]: 1.32, [WP.launcher]: 0.65,
  [WP.lmg]: 1.15, [WP.burst]: 0.85, [WP.double]: 1.9, [WP.carbine]: 0.25, [WP.lever]: 1.4, [WP.machine]: 0.7, [WP.rail]: 1.5,
  [WP.skyglass]: 1.75, [WP.sixfoot]: 2.1, [WP.desert]: 1.35, [WP.slug]: 1.55, [WP.whisper]: 0.28, [WP.saddle]: 1.4, [WP.coil]: 1.55, [WP.stitch]: 1.05, [WP.needle]: 0.85, [WP.rivet]: 0.4,
};
/** A suppressor swallows most of it. */
const SWALLOWED = 0.25;
export const isMuffled = (weapon: number, fit: number): boolean => spitsFire(weapon) && gunOf(weapon, fit).sound < QUIET;
export const scoped = (weapon: number): boolean => SCOPED.has(weapon);
export const flashSize = (weapon: number, fit: number): number => Math.min(FLASH[weapon] ?? 1, isMuffled(weapon, fit) ? SWALLOWED : Infinity);
/** The charge rifle burns blue. */
export const FLASH_HEAT = 0xffb45e, FLASH_ARC = 0x6fc4ff;
export const flashColor = (weapon: number): number => (weapon === WP.rail || weapon === WP.coil ? FLASH_ARC : FLASH_HEAT);

/** Guns that keep their cases until they are opened, or have none. */
const TIDY: ReadonlySet<number> = new Set([WP.sniper, WP.revolver, WP.launcher, WP.double, WP.lever, WP.rail, WP.skyglass, WP.sixfoot, WP.slug, WP.saddle, WP.coil, WP.quarrel, WP.rivet]);
export const throwsBrass = (weapon: number): boolean => spitsFire(weapon) && !TIDY.has(weapon);
/** How hard the view shakes with a shot of one's own. */
const SHAKE: Readonly<Record<number, number>> = { [WP.sniper]: 0.35, [WP.shotgun]: 0.3, [WP.double]: 0.42, [WP.lever]: 0.18, [WP.rail]: 0.36, [WP.skyglass]: 0.38, [WP.sixfoot]: 0.46, [WP.desert]: 0.28, [WP.slug]: 0.32, [WP.saddle]: 0.2, [WP.coil]: 0.34 };
export const shakeOf = (weapon: number): number => SHAKE[weapon] ?? 0;

export interface Cue { /** Seconds after the shot, or since the reload began. */ at: number; sound: string; gain: number; rate: number }
const cue = (at: number, sound: string, gain = 0.8, rate = 1): Cue => ({ at, sound, gain, rate });
const WORKED: Readonly<Record<number, Cue>> = { [WP.sniper]: cue(0.36, "bolt", 0.7, 0.8), [WP.shotgun]: cue(0.22, "pump", 0.6), [WP.lever]: cue(0.14, "pump", 0.55, 1.25), [WP.skyglass]: cue(0.4, "bolt", 0.7, 0.75), [WP.sixfoot]: cue(0.44, "bolt", 0.75, 0.7), [WP.slug]: cue(0.22, "pump", 0.6), [WP.saddle]: cue(0.14, "pump", 0.55, 1.2) };
/** What the hands do right after a shot, if it can be heard. */
export const afterShot = (weapon: number): Cue | null => WORKED[weapon] ?? null;

/** The sounds of a reload that has just begun. */
export function reloadCues(s: Pick<SimState, "weapon" | "fit" | "ammo" | "reloadDur">): Cue[] {
  const g = gunOf(s.weapon, s.fit), d = s.reloadDur;
  if (g.oneByOne !== undefined) { // One click for every round, on the tick it counts
    const each = (g.reloadEmpty - g.oneByOne) / g.magazine, rounds = Math.max(1, Math.round((d - g.oneByOne) / each)), loads = Array.from({ length: rounds }, (_, i) => cue(d - g.oneByOne! / 2 - (rounds - 1 - i) * each - 0.055, "magIn", 0.7, 1.15 + (i % 2) * 0.05));
    return s.weapon === WP.launcher ? loads : [...loads, cue(d - g.oneByOne * 0.3, "pump", 0.6, s.weapon === WP.lever || s.weapon === WP.saddle ? 1.25 : 1)];
  }
  if (s.weapon === WP.bow || s.weapon === WP.tomahawk || s.weapon === WP.stars || s.weapon === WP.blowdart) return [cue(d * 0.3, "pickup"), cue(d * 0.8, "pickup")];
  if (s.weapon === WP.crossbow || s.weapon === WP.quarrel) return [cue(d * 0.12, "bolt", 0.7, 0.7), cue(d * 0.3, "pump", 0.4, 0.8), cue(d * 0.48, "bolt", 0.8, 0.9), cue(d * 0.74, "arrowHit", 0.35, 1.3)];
  if (s.weapon === WP.double) return [cue(d * 0.1, "bolt", 0.8, 0.75), cue(d * 0.24, "casing", 0.3, 0.7), cue(d * 0.5, "magIn", 0.7, 1.2), cue(d * 0.62, "magIn", 0.7, 1.25), cue(d * 0.86, "bolt", 0.9, 0.7)];
  const empty = d > g.reload + 0.01;
  return [cue(d * 0.2, "magOut"), cue(d * 0.58, "magIn"), ...(empty ? [cue(d * 0.72, "bolt")] : [])];
}
