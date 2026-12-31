import { LEG } from "./constants";
import { REGION, REGION_NAMES } from "./hitboxes";
import { gunOf } from "./loadout";
import { clamp, lerp } from "./math";

export function weaponDamage(weapon: number, region: number, distance: number, fit = 0): number {
  const g = gunOf(weapon, fit), t = clamp((distance - g.falloffStart) / (g.falloffEnd - g.falloffStart), 0, 1);
  return Math.round(g.damage[REGION_NAMES[region]!] * lerp(1, g.falloffMin, t));
}
/** Applies one leg hit. Enough hits in one life leave a wound that only a field kit or a respawn clears. */
export function woundLeg(s: { leg: number; legFloor: number }, hitsThisLife: number) {
  s.leg = Math.min(1, s.leg + LEG.perHit);
  if (hitsThisLife >= LEG.seriousHits) s.legFloor = LEG.seriousFloor;
}
export const isLeg = (region: number) => region === REGION.legs;
