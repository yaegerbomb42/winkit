import type { GameMap } from "./map/builder";

/** Red drums. A shot sets one off; `chain` is how near another has to stand to follow, `fuse` how long it takes to. */
export const FUEL = { r: 0.29, h: 0.88, radius: 5, damage: 95, chain: 3.4, fuse: 0.16, back: 40, slack: 0.12 } as const;
/** The church bell: how near its middle a hit counts, how far it carries in metres and how often it can ring. */
export const BELL = { r: 0.8, heard: 460, every: 0.7 } as const;
/** Kinds of weather a match can have. The page knows what each looks like; 0 is a clear afternoon. */
export const SKIES = 6;

/** The drum this point is on, or -1. */
export function drumAt(map: GameMap, x: number, y: number, z: number): number {
  return map.fuel.findIndex((f) => y > f.y - FUEL.slack && y < f.y + FUEL.h + FUEL.slack && Math.hypot(x - f.x, z - f.z) < FUEL.r + FUEL.slack);
}
