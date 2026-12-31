import { WEAPONS, type WeaponDef } from "./constants";

/*
 * What somebody brings along: guns with attachments, three perks, and up to ten of these classes.
 * Attachments and perks travel as one whole number each (`fit`, `perks` in the simulation), so page and server work out the same gun.
 */

/** Four places on a gun. Each holds nothing (0) or one of up to 15 parts; which parts fit is up to the gun. */
export const FIT_SLOTS = ["optic", "barrel", "magazine", "grip"] as const;
export type FitSlot = (typeof FIT_SLOTS)[number];
export type Fit = readonly [optic: number, barrel: number, magazine: number, grip: number];
/** Three perks, one from each of three groups. 0 is none. */
export const PERK_SLOTS = 3;
export type Perks = readonly [number, number, number];
export const MAX_CLASSES = 10;
export const CLASS_NAME_LENGTH = 16;

const BITS = 4, MOST = (1 << BITS) - 1;
const pack = (parts: readonly number[]): number => parts.reduce((n, p, i) => n | ((p & MOST) << (i * BITS)), 0);
const at = (n: number, i: number): number => (n >> (i * BITS)) & MOST;
export const packFit = (f: Fit): number => pack(f);
export const unpackFit = (n: number): Fit => [at(n, 0), at(n, 1), at(n, 2), at(n, 3)];
export const packPerks = (p: Perks): number => pack(p);
export const unpackPerks = (n: number): Perks => [at(n, 0), at(n, 1), at(n, 2)];

export interface ClassGun { weapon: number; fit: Fit }
export interface ClassSetup { name: string; primary: ClassGun; secondary: ClassGun; perks: Perks }

/** The numbers of a gun with its attachments on. Everything that asks what a gun in somebody's hands does goes through here. */
export function gunOf(weapon: number, _fit: number): WeaponDef { return WEAPONS[weapon] ?? WEAPONS[0]!; }

/** One thing that can go on a gun. `id` is 1 to 15, counts within its slot, and never changes its meaning. */
export interface Part { id: number; name: string; summary: string }
/** What fits on a gun in one place, the bare gun aside. */
export function partsFor(_weapon: number, _slot: FitSlot): readonly Part[] { return []; }
/** Only what this gun can carry: anything else a page sends is taken off. */
export function cleanFit(weapon: number, fit: Fit): Fit {
  const [o, b, m, g] = FIT_SLOTS.map((slot, i) => (partsFor(weapon, slot).some((p) => p.id === fit[i]) ? fit[i]! : 0)) as [number, number, number, number]; return [o, b, m, g];
}
