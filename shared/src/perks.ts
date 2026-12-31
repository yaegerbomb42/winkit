import type { WeaponDef } from "./constants";
import { PERK_SLOTS, unpackPerks, type Perks } from "./loadout";

/*
 * Perks: small advantages that come with a class, one from each of three groups. What each one does is a set of
 * factors, and the text people read is written from the same numbers, so it cannot promise anything else.
 * The first two groups act inside the simulation, which page and server run alike; the third is the server's.
 */

/** Factors of 1 change nothing. */
export interface Tuning {
  /** How long a tactical sprint lasts. */ tac: number; /** How fast one climbs. */ climb: number; /** How far a slide carries. */ slide: number;
  /** How much a hurt leg slows one down, and how fast it heals. */ limp: number; mend: number; /** Speed while crouched or aiming. */ creep: number;
  /** Time to reload, to aim, and to raise the gun after a sprint. */ reload: number; aim: number; raise: number;
  /** Spread from the hip, and how hard a gun kicks. */ hip: number; kick: number;
  /** How far one's steps are heard. */ steps: number; /** Damage from explosions and from fallout. */ blast: number; fallout: number;
  /** What med kits and plates give. */ supplies: number; /** Health for every elimination, in points: the only one that is not a factor. */ rally: number;
}
const PLAIN: Readonly<Tuning> = { tac: 1, climb: 1, slide: 1, limp: 1, mend: 1, creep: 1, reload: 1, aim: 1, raise: 1, hip: 1, kick: 1, steps: 1, blast: 1, fallout: 1, supplies: 1, rally: 0 };

/** `id` is 1 to 15, counts within its group, and never changes its meaning: classes are saved with it. */
export interface Perk { id: number; name: string; summary: string; effect: Partial<Readonly<Tuning>> }
export interface PerkGroup { name: string; perks: readonly Perk[] }
/** A change in percent, for the text. */
const pct = (factor: number): string => `${Math.round(Math.abs(factor - 1) * 100)}%`;
const perk = (id: number, name: string, effect: Partial<Tuning>, text: (e: Tuning) => string): Perk => ({ id, name, effect, summary: text({ ...PLAIN, ...effect }) });

export const PERK_GROUPS: readonly PerkGroup[] = [
  { name: "Body", perks: [
    perk(1, "Long Wind", { tac: 1.5 }, (e) => `Tactical sprint lasts ${pct(e.tac)} longer`),
    perk(2, "Mountaineer", { climb: 1.3 }, (e) => `Ledges and ladders ${pct(e.climb)} faster`),
    perk(3, "Slick Knees", { slide: 1.25 }, (e) => `Slides carry ${pct(e.slide)} longer`),
    perk(4, "Tough Legs", { limp: 0.5, mend: 2 }, (e) => `Leg wounds slow you ${pct(e.limp)} less and heal in half the time`),
    perk(5, "Stalker", { creep: 1.2 }, (e) => `Move ${pct(e.creep)} faster while crouched or aiming`),
  ] },
  { name: "Hands", perks: [
    perk(1, "Fast Hands", { reload: 0.85 }, (e) => `Reload in ${pct(e.reload)} less time`),
    perk(2, "Quick Aim", { aim: 0.85 }, (e) => `Aim down sights in ${pct(e.aim)} less time`),
    perk(3, "Ready Up", { raise: 0.65 }, (e) => `Fire ${pct(e.raise)} sooner after a sprint`),
    perk(4, "Hip Shooter", { hip: 0.8 }, (e) => `Shots from the hip spread ${pct(e.hip)} less`),
    perk(5, "Sure Grip", { kick: 0.88 }, (e) => `Guns kick ${pct(e.kick)} less`),
  ] },
  { name: "Field", perks: [
    perk(1, "Soft Soles", { steps: 0.6 }, (e) => `Others hear your steps from ${pct(e.steps)} less far away`),
    perk(2, "Blast Vest", { blast: 0.7 }, (e) => `Explosions do ${pct(e.blast)} less damage to you`),
    perk(3, "Field Medic", { supplies: 1.5 }, (e) => `Med kits and plates give you ${pct(e.supplies)} more`),
    perk(4, "Hazard Suit", { fallout: 0.65 }, (e) => `Fallout does ${pct(e.fallout)} less damage to you`),
    perk(5, "Second Wind", { rally: 15 }, (e) => `Every elimination gives you ${e.rally} health back`),
  ] },
];

/** The perk chosen from a group, or undefined for none. */
export const perkOf = (perks: Perks, group: number): Perk | undefined => PERK_GROUPS[group]?.perks.find((p) => p.id === perks[group]);
/** Only what there is; anything else a page sends is left out. */
export function cleanPerks(v: unknown): Perks {
  const a: readonly unknown[] = Array.isArray(v) ? v : [], [x, y, z] = Array.from({ length: PERK_SLOTS }, (_, g) => PERK_GROUPS[g]?.perks.find((p) => p.id === a[g])?.id ?? 0); return [x!, y!, z!];
}

const worked = new Map<number, Readonly<Tuning>>([[0, PLAIN]]);
/** What three perks, packed the way the simulation carries them, do together. Asked many times a tick, so it is worked out once. */
export function tuningOf(packed: number): Readonly<Tuning> {
  const known = worked.get(packed); if (known) return known;
  const perks = unpackPerks(packed), all: Tuning = Object.assign({}, PLAIN, ...PERK_GROUPS.map((_, g) => perkOf(perks, g)?.effect)) as Tuning; // No two groups touch the same number
  worked.set(packed, all); return all;
}

const guns = new WeakMap<WeaponDef, Map<number, WeaponDef>>();
/** A gun in the hands of somebody with these perks. */
export function perkGun(g: WeaponDef, packed: number): WeaponDef {
  if (!packed) return g;
  let own = guns.get(g); if (!own) guns.set(g, (own = new Map())); const known = own.get(packed); if (known) return known;
  const t = tuningOf(packed), made: WeaponDef = {
    ...g, reload: g.reload * t.reload, reloadEmpty: g.reloadEmpty * t.reload, adsTime: g.adsTime * t.aim, sprintOut: g.sprintOut * t.raise,
    hipSpreadFirst: g.hipSpreadFirst * t.hip, hipSpreadStep: g.hipSpreadStep * t.hip, hipSpreadMax: g.hipSpreadMax * t.hip, moveSpread: g.moveSpread * t.hip,
    recoil: t.kick === 1 ? g.recoil : g.recoil.map(([p, y]) => [p * t.kick, y * t.kick] as const),
  };
  own.set(packed, made); return made;
}
