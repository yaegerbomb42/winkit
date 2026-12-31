import { PART, SLOTS, STARTER_FIT, type Fit } from "./gun.ts";

export const GOODS = ["metal", "timber", "aggregate", "fittings", "rounds", "dressings"] as const;
export type Good = (typeof GOODS)[number];
/** Kilograms of one unit, and what somebody can carry. */
export const UNIT: Record<Good, number> = { metal: 0.25, timber: 0.22, aggregate: 0.28, fittings: 0.5, rounds: 0.012, dressings: 0.3 };
export const CARRY = 62, BOX_HOLDS = 180;
export type Goods = Record<Good, number>;
export const START_GOODS: Goods = { metal: 60, timber: 44, aggregate: 24, fittings: 0, rounds: 80, dressings: 2 };
export const NONE: Goods = { metal: 0, timber: 0, aggregate: 0, fittings: 0, rounds: 0, dressings: 0 };
/** A real, fitted or loose, gun part, with the hands it went through. */
export interface Piece { p: string; by: string; name: string }
export interface Pack { goods: Goods; pieces: Piece[]; patterns: string[] }
export const newPack = (g: Goods = NONE): Pack => ({ goods: { ...g }, pieces: [], patterns: [] });
export const weightOf = (p: Pack): number => GOODS.reduce((n, g) => n + p.goods[g] * UNIT[g], 0) + p.pieces.length * 0.6 + p.patterns.length * 0.4;
export const roomFor = (p: Pack, g: Good, holds = CARRY): number => Math.max(0, Math.floor((holds - weightOf(p)) / UNIT[g] + 1e-6));
export const emptyPack = (p: Pack): boolean => !p.pieces.length && !p.patterns.length && GOODS.every((g) => !p.goods[g]);
/** Moves as much as fits. What is left stays where it was, so nothing is made or lost. */
export function move(from: Pack, to: Pack, holds = CARRY, only?: Good, most = Infinity): boolean {
  let any = false;
  for (const g of only ? [only] : GOODS) { const n = Math.min(from.goods[g], roomFor(to, g, holds), most); if (n > 0) { from.goods[g] -= n; to.goods[g] += n; any = true; } }
  if (!only) { for (const k of ["patterns", "pieces"] as const) while (from[k].length && weightOf(to) + 0.6 <= holds + 1e-6) { (to[k] as unknown[]).push(from[k].shift()); any = true; } }
  return any;
}
export const CACHE_GOODS: Record<string, Partial<Goods>> = { metal: { metal: 46, rounds: 12 }, timber: { timber: 50 }, aggregate: { aggregate: 48 }, field: { rounds: 50, dressings: 2, metal: 10, timber: 10 }, parts: { fittings: 6, metal: 8 } };
export const CACHE_BACK = 11 * 60; // Seconds until somebody else finds something there again
/** What it costs to make a known part at a bench. Starter parts are free, so nobody is ever without a gun. */
export const makeCost = (id: string): Partial<Goods> => (STARTER_FIT[PART.get(id)!.slot] === id ? {} : { fittings: 3, metal: 10 });
export const RESEARCH = 9; // Fittings to work a part out without the deed that teaches it
export const looseParts = (f: Fit): string[] => SLOTS.map((s) => f[s]).filter((id, i) => id !== STARTER_FIT[SLOTS[i]!]);

/** Deeds and what they teach, in order. Each deed counts different things, so doing one of them over and over teaches nothing. */
export const DEEDS = {
  scout: { name: "Ground covered", unit: "new squares of the map", steps: [6, 14, 26, 44] },
  fight: { name: "Fights won", unit: "different opponents", steps: [1, 3, 6, 10, 15] },
  build: { name: "Work that stands", unit: "kinds of work and crossings used", steps: [3, 6, 10, 15] },
  survive: { name: "Time out there", unit: "minutes in one life, away from the start", steps: [8, 16, 28, 45] },
  squad: { name: "Hands lent", unit: "different people helped", steps: [1, 3] },
  event: { name: "The turbine", unit: "patterns recovered", steps: [1] },
} as const;
export type Deed = keyof typeof DEEDS;
