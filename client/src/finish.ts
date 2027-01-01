import { CAUSE, SCOPED, WEAPONS, WP } from "@winkit/shared";

/** What a kill was made with, as far as it looks different. */
export type Family = "bullet" | "long" | "scatter" | "blade" | "blast" | "shock" | "ram";
/** How my own kill is shown where it happened, on top of the burst every kill has. Nothing of it stands in front of the crosshair for more than a moment. */
export interface Finish {
  family: Family;
  /** Sparks, and how closely they follow the shot: 0 flies all round, 1 straight on. */ sparks: number; along: number; speed: number;
  /** Their colour, brighter than 1 where it should glow. */ hue: readonly [number, number, number];
  /** Metres a column of light rises over the spot, and a crown of gold thrown up from the head. */ column: number; crown: number;
  /** Rings that race outward, the last one widest. */ rings: number;
}
const BLADES: ReadonlySet<number> = new Set([WP.knife, WP.tomahawk, WP.stars, WP.bow, WP.crossbow, WP.quarrel, WP.blowdart, WP.needle]);
/** From here on a kill counts as a long shot, as the medal does. */
const FAR = 35;

export function familyOf(weapon: number, distance: number): Family {
  if (weapon === CAUSE.bolt) return "shock"; if (weapon === CAUSE.roadkill || weapon === CAUSE.dog) return "ram"; if (weapon === CAUSE.sentry) return "bullet"; if (weapon >= CAUSE.blast || weapon === WP.launcher) return "blast";
  if (weapon === WP.rail || weapon === WP.coil) return "shock"; if (BLADES.has(weapon)) return "blade"; if (WEAPONS[weapon]?.pellets) return "scatter"; return SCOPED.has(weapon) || distance >= FAR ? "long" : "bullet";
}
const LOOKS: Record<Family, Omit<Finish, "family" | "crown">> = {
  bullet: { sparks: 10, along: 0.45, speed: 7, hue: [3.6, 2, 0.6], column: 0, rings: 0 },
  long: { sparks: 16, along: 0.92, speed: 15, hue: [3.4, 3, 2.2], column: 7, rings: 1 },
  scatter: { sparks: 30, along: 0.72, speed: 11, hue: [4, 1.6, 0.4], column: 0, rings: 1 },
  blade: { sparks: 14, along: 0.1, speed: 6, hue: [2.6, 3.2, 3.8], column: 0, rings: 0 },
  blast: { sparks: 26, along: 0, speed: 10, hue: [4.4, 1.7, 0.4], column: 0, rings: 2 },
  shock: { sparks: 24, along: 0, speed: 8, hue: [1.2, 2.8, 5], column: 9, rings: 2 },
  ram: { sparks: 12, along: 0.85, speed: 9, hue: [2.2, 1.9, 1.5], column: 0, rings: 1 },
};
/** `chain` is how many fell in quick succession, `tier` how big a moment it was. With less motion asked for, only the rings and a third of the sparks stay. */
export function finishOf(k: { weapon: number; distance: number; region: number }, chain: number, tier: number, calm = false): Finish {
  const family = familyOf(k.weapon, k.distance), look = LOOKS[family], more = 1 + 0.25 * Math.min(4, Math.max(0, chain - 1)), head = k.region === 0;
  return { ...look, family, sparks: Math.round(look.sparks * more * (calm ? 1 / 3 : 1)), column: calm ? 0 : Math.max(look.column, tier >= 3 ? 12 : 0), crown: head ? (calm ? 5 : 16) : 0, rings: Math.min(3, look.rings + (chain >= 3 ? 1 : 0)) };
}
