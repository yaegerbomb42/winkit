import { WEAPONS, type WeaponDef } from "./constants";
import type { FitSlot, Part } from "./loadout";

/*
 * What can be put on a gun. A part is a list of multipliers and nothing else: what the menu says about it is written
 * from the same list, so it cannot promise what the simulation does not do. Every part gives something up;
 * tests/unit/attachments.test.ts checks that.
 */

/** What a part multiplies. A few stand for several numbers of the gun at once. */
export type Trait = "aimTime" | "zoom" | "sway" | "recoil" | "crouchRecoil" | "spread" | "aimedSpread" | "moveSpread" | "reach" | "farDamage" | "damage" | "magazine" | "reload"
  | "interval" | "sprintOut" | "speed" | "sound" | "spin" | "range" | "flightSpeed" | "drop" | "cone" | "blastRadius" | "blastDamage";
export type Change = Readonly<Partial<Record<Trait, number>>>;
/** The shape it has on the gun, for whoever draws it. */
export type PartLook = "reflex" | "holo" | "scope2" | "scope4" | "irons" | "pins" | "ladder" | "lens"
  | "suppressor" | "brake" | "long" | "short" | "choke" | "heavy" | "coil"
  | "extended" | "quick" | "drum" | "tip" | "pouch"
  | "vertical" | "angled" | "laser" | "bipod" | "stock" | "wrap" | "weight" | "rod";
export interface FittedPart extends Part { look: PartLook; change: Change }

/** How each trait reads, and whether more of it is good for whoever holds the gun. */
export const TRAITS: Readonly<Record<Trait, { more: string; less: string; good: 1 | -1 }>> = {
  aimTime: { more: "slower to aim", less: "faster to aim", good: -1 }, zoom: { more: "less magnification", less: "more magnification", good: -1 },
  sway: { more: "more sway", less: "less sway", good: -1 }, recoil: { more: "more recoil", less: "less recoil", good: -1 }, crouchRecoil: { more: "more recoil crouched", less: "less recoil crouched", good: -1 },
  spread: { more: "wider hip fire", less: "tighter hip fire", good: -1 }, aimedSpread: { more: "looser aimed fire", less: "tighter aimed fire", good: -1 }, moveSpread: { more: "wilder on the move", less: "steadier on the move", good: -1 },
  reach: { more: "more full-damage range", less: "less full-damage range", good: 1 }, farDamage: { more: "more damage far away", less: "less damage far away", good: 1 }, damage: { more: "more damage", less: "less damage", good: 1 },
  magazine: { more: "more rounds", less: "fewer rounds", good: 1 }, reload: { more: "slower reload", less: "faster reload", good: -1 }, interval: { more: "slower between shots", less: "faster between shots", good: -1 },
  sprintOut: { more: "slower after a sprint", less: "faster after a sprint", good: -1 }, speed: { more: "faster on your feet", less: "slower on your feet", good: 1 }, sound: { more: "heard further away", less: "heard less far", good: -1 },
  spin: { more: "slower to spin up", less: "faster to spin up", good: -1 }, range: { more: "longer reach", less: "shorter reach", good: 1 }, flightSpeed: { more: "faster flight", less: "slower flight", good: 1 }, drop: { more: "more drop", less: "less drop", good: -1 },
  cone: { more: "wider pattern", less: "tighter pattern", good: -1 }, blastRadius: { more: "wider blast", less: "smaller blast", good: 1 }, blastDamage: { more: "harder blast", less: "weaker blast", good: 1 },
};
const percent = (k: number): string => `${Math.max(1, Math.round(Math.abs(k - 1) * 100))}%`;
/** What it gives, then what it costs, in that order. */
export function describePart(c: Change): string {
  const said = (Object.entries(c) as [Trait, number][]).map(([t, k]) => ({ good: (k > 1 ? 1 : -1) === TRAITS[t].good, text: `${percent(k)} ${k > 1 ? TRAITS[t].more : TRAITS[t].less}` }));
  const list = (good: boolean): string => said.filter((s) => s.good === good).map((s) => s.text).join(", "); const gives = list(true); return `${gives[0]?.toUpperCase() ?? ""}${gives.slice(1)}. Costs: ${list(false)}.`;
}
const part = (id: number, name: string, look: PartLook, change: Change): FittedPart => ({ id, name, look, change, summary: describePart(change) });

// ---- Parts that go on any ordinary gun. Within a slot an id means the same thing on all of them.

const REFLEX = part(1, "Reflex Sight", "reflex", { aimTime: 0.9, sway: 1.18, reach: 0.96 }), HOLO = part(2, "Holographic Sight", "holo", { sway: 0.72, recoil: 0.96, aimTime: 1.07 });
const TWO = part(3, "2x Scope", "scope2", { zoom: 0.68, aimTime: 1.15, spread: 1.08 }), FOUR = part(4, "4x Scope", "scope4", { zoom: 0.44, sway: 0.92, aimTime: 1.32, sprintOut: 1.15 }), IRONS = part(5, "Iron Sights", "irons", { aimTime: 0.84, sprintOut: 0.92, zoom: 1.14 });
const SUPPRESSOR = part(1, "Suppressor", "suppressor", { sound: 0.3, reach: 0.84, aimTime: 1.05 }), BRAKE = part(2, "Muzzle Brake", "brake", { recoil: 0.82, sound: 1.2, spread: 1.12 });
const LONG = part(3, "Long Barrel", "long", { reach: 1.22, aimTime: 1.1, sprintOut: 1.12 }), SHORT = part(4, "Short Barrel", "short", { aimTime: 0.87, sprintOut: 0.8, reach: 0.78, recoil: 1.07 });
const EXTENDED = part(1, "Extended Magazine", "extended", { magazine: 1.35, reload: 1.18, aimTime: 1.05 }), QUICK = part(2, "Quick Magazine", "quick", { reload: 0.72, magazine: 0.8 });
const DRUM = part(3, "Drum Magazine", "drum", { magazine: 2, reload: 1.45, speed: 0.94, aimTime: 1.12 }), HOT = part(4, "Long-Range Rounds", "tip", { reach: 1.18, farDamage: 1.1, magazine: 0.84, recoil: 1.07 });
const VERTICAL = part(1, "Vertical Grip", "vertical", { recoil: 0.87, aimTime: 1.08 }), ANGLED = part(2, "Angled Grip", "angled", { aimTime: 0.89, recoil: 1.07 });
const LASER = part(3, "Laser", "laser", { spread: 0.68, moveSpread: 0.75, sway: 1.28 }), BIPOD = part(4, "Bipod", "bipod", { crouchRecoil: 0.55, sway: 0.7, speed: 0.95, sprintOut: 1.12 }), STOCK = part(5, "Skeleton Stock", "stock", { speed: 1.05, sprintOut: 0.85, recoil: 1.14, sway: 1.15 });

type Slots = Readonly<Record<FitSlot, readonly FittedPart[]>>;
/** The word for each place on this gun, where the usual one would make no sense. */
export type SlotNames = Readonly<Record<FitSlot, string>>;
interface Bench { parts: Slots; names?: SlotNames }
const ORDINARY: SlotNames = { optic: "Sight", barrel: "Barrel", magazine: "Magazine", grip: "Grip" };
const SIDEARM_GRIPS = [LASER, part(6, "Rubber Grip", "wrap", { recoil: 0.88, sprintOut: 1.2 }), part(7, "Cut-Down Grip", "stock", { sprintOut: 0.7, aimTime: 0.92, recoil: 1.12 })];

const BENCHES: Readonly<Record<WeaponDef["id"], Bench>> = {
  rifle: { parts: { optic: [HOLO, TWO, FOUR, IRONS], barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [EXTENDED, QUICK, DRUM, HOT], grip: [VERTICAL, ANGLED, LASER, BIPOD] } },
  sniper: { parts: {
    optic: [part(6, "Low-Power Glass", "lens", { aimTime: 0.82, sprintOut: 0.85, zoom: 1.75 }), part(7, "Long-Range Glass", "scope4", { zoom: 0.62, sway: 0.85, aimTime: 1.2 })],
    barrel: [SUPPRESSOR, part(2, "Muzzle Brake", "brake", { recoil: 0.78, sound: 1.2, speed: 0.98 }), SHORT, part(5, "Fluted Barrel", "heavy", { speed: 1.04, sway: 1.25 })],
    magazine: [part(1, "Extended Magazine", "extended", { magazine: 1.6, reload: 1.25, aimTime: 1.05 }), part(2, "Quick Magazine", "quick", { reload: 0.72, magazine: 0.6 })], grip: [part(6, "Cheek Rest", "wrap", { sway: 0.6, sprintOut: 1.2 }), part(2, "Light Stock", "stock", { speed: 1.05, aimTime: 0.92, recoil: 1.2, sway: 1.2 }), BIPOD],
  } },
  bow: { names: { optic: "Sight", barrel: "Limbs", magazine: "Arrows", grip: "Riser" }, parts: {
    optic: [part(1, "Three-Pin Sight", "pins", { sway: 0.55, aimTime: 1.2 }), part(2, "Lens Sight", "lens", { zoom: 0.68, aimTime: 1.35, sprintOut: 1.2 })],
    barrel: [part(1, "Heavy Limbs", "long", { flightSpeed: 1.2, interval: 1.14 }), part(2, "Short Limbs", "short", { interval: 0.86, speed: 1.02, flightSpeed: 0.82 })],
    magazine: [part(1, "Broadheads", "tip", { damage: 1.12, drop: 1.35, flightSpeed: 0.93 }), part(2, "Full Quiver", "extended", { magazine: 1.5, reload: 1.3 }), part(3, "Hip Quiver", "quick", { reload: 0.6, interval: 0.95, magazine: 0.6 })],
    grip: [part(1, "Stabiliser", "rod", { moveSpread: 0.4, sway: 0.7, speed: 0.95 }), part(2, "Bare Riser", "wrap", { speed: 1.04, sprintOut: 0.6, sway: 1.5 })],
  } },
  tomahawk: { names: { optic: "Aiming Mark", barrel: "Head", magazine: "Belt", grip: "Handle" }, parts: {
    optic: [part(1, "Notched Beard", "pins", { zoom: 0.84, aimTime: 1.35 }), part(2, "Painted Edge", "lens", { aimTime: 0.7, sway: 1.5 })],
    barrel: [part(1, "Heavy Head", "heavy", { damage: 1.1, sway: 0.6, flightSpeed: 0.86, interval: 1.1 }), part(2, "Slim Head", "short", { flightSpeed: 1.22, damage: 0.88 })],
    magazine: [part(1, "Long Belt", "extended", { magazine: 1.4, reload: 1.25, speed: 0.97 }), part(2, "Two-Loop Belt", "quick", { reload: 0.5, magazine: 0.4 })],
    grip: [part(1, "Cord Wrap", "wrap", { interval: 0.87, drop: 1.25 }), part(2, "Weighted Pommel", "weight", { drop: 0.68, interval: 1.13 })],
  } },
  minigun: { names: { optic: "Sight", barrel: "Barrels", magazine: "Ammunition Drum", grip: "Handle" }, parts: {
    optic: [part(1, "Ring Sight", "reflex", { aimTime: 0.8, aimedSpread: 1.12 }), part(2, "Holographic Sight", "holo", { aimedSpread: 0.86, aimTime: 1.25 })],
    barrel: [part(1, "Heavy Barrels", "heavy", { reach: 1.3, aimedSpread: 0.9, spin: 1.5 }), part(2, "Stub Barrels", "short", { spin: 0.55, aimTime: 0.85, reach: 0.75 }), part(3, "Shroud", "suppressor", { sound: 0.45, recoil: 1.12, reach: 0.9 })],
    magazine: [part(1, "Double Drum", "drum", { magazine: 1.5, reload: 1.25, speed: 0.95 }), part(2, "Half Drum", "quick", { reload: 0.62, speed: 1.05, magazine: 0.6 })],
    grip: [part(1, "Second Handle", "vertical", { recoil: 0.72, aimedSpread: 0.9, sprintOut: 1.4 }), part(3, "Laser", "laser", { spread: 0.74, sway: 1.3 })],
  } },
  knife: { names: { optic: "Point", barrel: "Blade", magazine: "Sheath", grip: "Handle" }, parts: {
    optic: [part(1, "Spear Point", "long", { range: 1.08, damage: 0.93 }), part(2, "Hooked Point", "tip", { damage: 1.25, range: 0.92 })],
    barrel: [part(1, "Long Blade", "extended", { range: 1.1, interval: 1.14 }), part(2, "Short Blade", "short", { interval: 0.85, range: 0.92 }), part(3, "Blackened Blade", "heavy", { sound: 0.5, range: 0.96 })],
    magazine: [part(1, "Whetstone", "pouch", { magazine: 1.5, reload: 1.4 }), part(2, "Open Sheath", "quick", { reload: 0.6, magazine: 0.67 })],
    grip: [part(1, "Paracord Wrap", "wrap", { sprintOut: 0.4, speed: 1.02, interval: 1.07 }), part(2, "Weighted Handle", "weight", { damage: 1.25, interval: 1.12, speed: 0.96 })],
  } },
  pistol: { parts: { optic: [REFLEX, TWO], barrel: [SUPPRESSOR, BRAKE, LONG], magazine: [EXTENDED, QUICK, HOT], grip: SIDEARM_GRIPS } },
  shotgun: { names: { ...ORDINARY, magazine: "Tube" }, parts: {
    optic: [REFLEX, HOLO], barrel: [SUPPRESSOR, part(5, "Choke", "choke", { cone: 0.72, spread: 1.4, aimTime: 1.08 }), LONG, SHORT],
    magazine: [part(1, "Extended Tube", "extended", { magazine: 1.34, aimTime: 1.1, speed: 0.98 }), part(2, "Side Shells", "pouch", { reload: 0.76, sway: 1.3, aimTime: 1.04 })], grip: [VERTICAL, ANGLED, LASER, STOCK],
  } },
  smg: { parts: { optic: [REFLEX, HOLO, TWO], barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [EXTENDED, QUICK, DRUM, HOT], grip: [VERTICAL, ANGLED, LASER, STOCK] } },
  marksman: { parts: {
    optic: [part(2, "Holographic Sight", "holo", { aimTime: 0.84, sway: 0.85, zoom: 1.7 }), part(3, "2x Scope", "scope2", { aimTime: 0.92, sway: 0.92, zoom: 1.25 }), part(4, "4x Scope", "scope4", { zoom: 0.62, sway: 0.92, aimTime: 1.22, sprintOut: 1.15 }), part(5, "Iron Sights", "irons", { aimTime: 0.76, sprintOut: 0.9, zoom: 1.75 })],
    barrel: [SUPPRESSOR, BRAKE, part(3, "Long Barrel", "long", { reach: 1.22, sway: 0.8, aimTime: 1.1, sprintOut: 1.12 }), SHORT],
    magazine: [EXTENDED, QUICK, part(4, "Match Rounds", "tip", { recoil: 0.84, reach: 1.1, magazine: 0.84 })], grip: [VERTICAL, ANGLED, LASER, BIPOD],
  } },
  revolver: { names: { ...ORDINARY, magazine: "Cylinder" }, parts: {
    optic: [REFLEX, TWO], barrel: [SUPPRESSOR, BRAKE, LONG, SHORT],
    magazine: [part(1, "Speed Loader", "quick", { reload: 0.72, sprintOut: 1.25 }), part(4, "Long-Range Rounds", "tip", { reach: 1.25, farDamage: 1.12, recoil: 1.2 }), part(5, "Seven-Shot Cylinder", "extended", { magazine: 1.17, interval: 1.1, aimTime: 1.06 })], grip: SIDEARM_GRIPS,
  } },
  launcher: { names: { ...ORDINARY, barrel: "Tube", magazine: "Grenades" }, parts: {
    optic: [REFLEX, part(6, "Ladder Sight", "ladder", { zoom: 0.78, sway: 0.8, aimTime: 1.2 })], barrel: [part(3, "Long Tube", "long", { flightSpeed: 1.25, aimTime: 1.15, interval: 1.06 }), part(4, "Short Tube", "short", { interval: 0.88, aimTime: 0.88, flightSpeed: 0.84 })],
    magazine: [part(1, "Four-Shot Drum", "drum", { magazine: 1.34, speed: 0.95, interval: 1.08 }), part(4, "Wide-Burst Grenades", "extended", { blastRadius: 1.2, blastDamage: 0.84 }), part(5, "Impact Grenades", "tip", { blastDamage: 1.12, flightSpeed: 1.06, blastRadius: 0.72 })], grip: [VERTICAL, ANGLED, STOCK],
  } },
  lmg: { names: { ...ORDINARY, magazine: "Belt" }, parts: {
    optic: [REFLEX, HOLO, TWO, FOUR], barrel: [SUPPRESSOR, BRAKE, LONG, SHORT],
    magazine: [part(1, "Hundred-Round Box", "drum", { magazine: 1.34, reload: 1.2, speed: 0.95 }), part(2, "Half Belt", "quick", { reload: 0.64, speed: 1.03, magazine: 0.6 }), HOT], grip: [VERTICAL, ANGLED, LASER, BIPOD],
  } },
  burst: { parts: { optic: [REFLEX, HOLO, TWO, FOUR], barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [part(1, "Extended Magazine", "extended", { magazine: 1.34, reload: 1.18, aimTime: 1.05 }), part(2, "Quick Magazine", "quick", { reload: 0.72, magazine: 0.78 }), HOT], grip: [VERTICAL, ANGLED, LASER, BIPOD] } },
  double: { names: { ...ORDINARY, optic: "Rib", barrel: "Barrels", magazine: "Shells" }, parts: {
    optic: [part(6, "Fibre Bead", "pins", { aimTime: 0.82, sway: 1.35 }), REFLEX], barrel: [part(5, "Full Choke", "choke", { cone: 0.68, spread: 1.6, aimTime: 1.1 }), part(3, "Long Barrels", "long", { reach: 1.35, aimTime: 1.2, sprintOut: 1.3 }), part(4, "Sawn-Off", "short", { sprintOut: 0.4, speed: 1.04, cone: 1.35 })],
    magazine: [part(1, "Spring Ejectors", "quick", { reload: 0.74, recoil: 1.2 }), part(2, "Goose Load", "tip", { reach: 1.12, damage: 1.06, cone: 1.18, reload: 1.1 })], grip: [part(6, "Recoil Pad", "wrap", { recoil: 0.72, sprintOut: 1.4 }), part(7, "Pistol Grip", "stock", { speed: 1.04, sprintOut: 0.6, recoil: 1.25 })],
  } },
  crossbow: { names: { optic: "Sight", barrel: "Prod", magazine: "Bolts", grip: "Foregrip" }, parts: {
    optic: [REFLEX, TWO, FOUR], barrel: [part(1, "Steel Prod", "long", { flightSpeed: 1.22, reload: 1.15 }), part(2, "Short Prod", "short", { reload: 0.84, aimTime: 0.9, flightSpeed: 0.8 })],
    magazine: [part(1, "Broadhead Bolts", "tip", { damage: 1.4, flightSpeed: 1.15, drop: 0.8, blastDamage: 0.5, blastRadius: 0.7 }), part(2, "Demolition Bolts", "extended", { blastRadius: 1.35, damage: 0.7, drop: 1.3 })], grip: [part(6, "Foot Stirrup", "rod", { reload: 0.86, sprintOut: 1.3 }), VERTICAL, LASER],
  } },
  carbine: { names: { ...ORDINARY, barrel: "Suppressor" }, parts: {
    optic: [REFLEX, HOLO, TWO], barrel: [part(1, "Long Can", "long", { sound: 0.6, recoil: 0.94, aimTime: 1.16 }), part(2, "Vented Can", "brake", { reach: 1.22, recoil: 0.94, sound: 2.2 }), part(4, "Stub Can", "short", { aimTime: 0.86, sprintOut: 0.8, sound: 1.5 })], magazine: [EXTENDED, QUICK, HOT], grip: [VERTICAL, ANGLED, LASER, STOCK],
  } },
  lever: { names: { ...ORDINARY, magazine: "Tube", grip: "Lever" }, parts: {
    optic: [REFLEX, TWO, FOUR], barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [part(1, "Full-Length Tube", "extended", { magazine: 1.25, aimTime: 1.1 }), part(2, "Shell Sleeve", "pouch", { reload: 0.75, speed: 0.97 }), HOT],
    grip: [part(6, "Big Loop", "rod", { interval: 0.9, aimedSpread: 1.4, sway: 1.2 }), part(7, "Leather Wrap", "wrap", { recoil: 0.84, interval: 1.07 }), LASER],
  } },
  machine: { parts: { optic: [REFLEX, HOLO], barrel: [SUPPRESSOR, BRAKE, LONG], magazine: [EXTENDED, QUICK, DRUM], grip: [VERTICAL, LASER, part(5, "Wire Stock", "stock", { recoil: 0.84, sway: 0.8, sprintOut: 1.8, aimTime: 1.12 })] } },
  rail: { names: { optic: "Sight", barrel: "Coils", magazine: "Cells", grip: "Grip" }, parts: {
    optic: [part(2, "Holographic Sight", "holo", { aimTime: 0.82, sway: 0.85, zoom: 1.75 }), part(4, "4x Scope", "scope4", { zoom: 0.62, aimTime: 1.2, sprintOut: 1.15 })],
    barrel: [part(1, "Overwound Coils", "coil", { damage: 1.08, sway: 0.7, spin: 1.25 }), part(2, "Light Coils", "short", { spin: 0.72, damage: 0.88, sway: 1.25 }), part(3, "Dampers", "suppressor", { sound: 0.45, recoil: 1.15, aimTime: 1.06 })],
    magazine: [part(1, "Twin Cells", "extended", { magazine: 1.6, reload: 1.25, speed: 0.97 }), part(2, "Hot-Swap Cell", "quick", { reload: 0.62, magazine: 0.6 })], grip: [VERTICAL, ANGLED, BIPOD],
  } },
  stars: { names: { optic: "Aiming Mark", barrel: "Points", magazine: "Pouch", grip: "Edge" }, parts: {
    optic: [part(1, "Notched Point", "pins", { zoom: 0.84, aimTime: 1.35 }), part(2, "Painted Edge", "lens", { aimTime: 0.75, sway: 1.35 })], barrel: [part(1, "Heavy Steel", "heavy", { damage: 1.1, flightSpeed: 0.84, interval: 1.12 }), part(2, "Thin Steel", "short", { flightSpeed: 1.2, damage: 0.86 })],
    magazine: [part(1, "Deep Pouch", "extended", { magazine: 1.5, reload: 1.3, speed: 0.97 }), part(2, "Wrist Band", "quick", { reload: 0.55, magazine: 0.5 })], grip: [part(1, "Cord Wrap", "wrap", { spread: 0.7, interval: 1.1 }), part(2, "Finger Rings", "weight", { interval: 0.88, spread: 1.4 })],
  } },
  smoker: { names: { optic: "Sight", barrel: "Nozzle", magazine: "Tank", grip: "Handle" }, parts: {
    optic: [part(1, "Ring Sight", "reflex", { aimedSpread: 0.7, aimTime: 1.2 }), part(2, "Window Sight", "holo", { aimTime: 0.8, sway: 1.35 })], barrel: [part(1, "Long Nozzle", "long", { flightSpeed: 1.35, aimTime: 1.2 }), part(2, "Wide Nozzle", "short", { interval: 0.82, spread: 1.5 })],
    magazine: [part(1, "Big Tank", "extended", { magazine: 1.6, speed: 0.94 }), part(2, "Small Tank", "quick", { reload: 0.6, magazine: 0.7 })], grip: [part(1, "Rubber Grip", "wrap", { sprintOut: 0.6, sway: 1.4 }), part(2, "Steady Handle", "weight", { sway: 0.6, sprintOut: 1.3 })],
  } },
  blowdart: { names: { optic: "Sight", barrel: "Pipe", magazine: "Darts", grip: "Grip" }, parts: {
    optic: [part(1, "Bead", "pins", { aimTime: 0.8, sway: 1.35 }), part(2, "Lens Sight", "lens", { zoom: 0.7, aimTime: 1.3 })], barrel: [part(1, "Long Pipe", "long", { flightSpeed: 1.25, aimTime: 1.2 }), part(2, "Short Pipe", "short", { interval: 0.84, flightSpeed: 0.8 })],
    magazine: [part(1, "Dart Case", "extended", { magazine: 1.6, reload: 1.25 }), part(2, "Loose Darts", "quick", { reload: 0.6, magazine: 0.6 })], grip: [part(1, "Cord Wrap", "wrap", { sway: 0.6, sprintOut: 1.3 }), part(2, "Bare Bamboo", "weight", { sprintOut: 0.65, sway: 1.4 })],
  } },
  skyglass: { parts: {
    optic: [part(6, "Starlight Glass", "scope2", { zoom: 0.7, sway: 0.82, aimTime: 1.22 }), part(7, "Finderscope", "reflex", { aimTime: 0.8, sprintOut: 0.86, zoom: 1.8 })],
    barrel: [SUPPRESSOR, BRAKE, part(5, "Dew Shield", "heavy", { sway: 0.78, speed: 0.96 }), SHORT],
    magazine: [part(1, "Four-Round Box", "extended", { magazine: 1.5, reload: 1.22, aimTime: 1.06 }), QUICK], grip: [part(6, "Cheek Rest", "wrap", { sway: 0.58, sprintOut: 1.22 }), BIPOD, STOCK],
  } },
  sixfoot: { parts: {
    optic: [part(7, "Long-Range Glass", "scope2", { zoom: 0.62, sway: 0.85, aimTime: 1.2 }), part(6, "Low-Power Glass", "reflex", { aimTime: 0.82, sprintOut: 0.85, zoom: 1.7 })],
    barrel: [part(3, "Muzzle Crown", "long", { reach: 1.12, sway: 0.8, aimTime: 1.14, sprintOut: 1.18 }), BRAKE, part(5, "Fluted Jacket", "heavy", { speed: 1.05, sway: 1.22 }), SHORT],
    magazine: [part(1, "Five-Round Box", "extended", { magazine: 1.66, reload: 1.28, aimTime: 1.06 }), QUICK], grip: [BIPOD, part(6, "Bag Rider", "wrap", { sway: 0.55, sprintOut: 1.25 }), STOCK],
  } },
  desert: { names: { ...ORDINARY, magazine: "Magazine" }, parts: {
    optic: [part(4, "Pistol Scope", "scope2", { zoom: 0.7, aimTime: 1.18, sprintOut: 1.12 }), TWO, REFLEX],
    barrel: [part(3, "Hunting Barrel", "long", { reach: 1.24, aimTime: 1.12, sprintOut: 1.1 }), BRAKE, SUPPRESSOR],
    magazine: [EXTENDED, QUICK, HOT], grip: SIDEARM_GRIPS,
  } },
  slug: { names: { ...ORDINARY, magazine: "Tube" }, parts: {
    optic: [part(4, "Slug Glass", "scope2", { zoom: 0.64, sway: 0.9, aimTime: 1.2 }), TWO, REFLEX],
    barrel: [part(3, "Rifled Tube", "long", { reach: 1.22, aimTime: 1.12 }), BRAKE, SHORT],
    magazine: [part(1, "Extended Tube", "extended", { magazine: 1.5, aimTime: 1.1, speed: 0.98 }), part(2, "Side Saddle", "pouch", { reload: 0.76, sway: 1.28, aimTime: 1.04 })], grip: [VERTICAL, STOCK, BIPOD],
  } },
  whisper: { names: { ...ORDINARY, barrel: "Suppressor" }, parts: {
    optic: [part(4, "Night Glass", "scope2", { zoom: 0.66, aimTime: 1.18 }), TWO, HOLO],
    barrel: [part(1, "Long Can", "long", { sound: 0.62, recoil: 0.94, aimTime: 1.16 }), part(2, "Vented Can", "brake", { reach: 1.18, recoil: 0.94, sound: 2.1 }), part(4, "Stub Can", "short", { aimTime: 0.86, sprintOut: 0.82, sound: 1.45 })],
    magazine: [EXTENDED, QUICK, HOT], grip: [VERTICAL, ANGLED, BIPOD, STOCK],
  } },
  saddle: { names: { ...ORDINARY, magazine: "Tube", grip: "Lever" }, parts: {
    optic: [part(4, "Saddle Scope", "scope2", { zoom: 0.66, aimTime: 1.16 }), TWO, REFLEX],
    barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [part(1, "Full-Length Tube", "extended", { magazine: 1.28, aimTime: 1.1 }), part(2, "Shell Sleeve", "pouch", { reload: 0.75, speed: 0.97 }), HOT],
    grip: [part(6, "Big Loop", "rod", { interval: 0.9, aimedSpread: 1.4, sway: 1.2 }), part(7, "Leather Wrap", "wrap", { recoil: 0.84, interval: 1.07 }), LASER],
  } },
  coil: { names: { optic: "Sight", barrel: "Coils", magazine: "Cells", grip: "Grip" }, parts: {
    optic: [part(4, "Coil Glass", "scope2", { zoom: 0.62, aimTime: 1.2, sprintOut: 1.15 }), part(2, "Holographic Sight", "holo", { aimTime: 0.82, sway: 0.85, zoom: 1.7 })],
    barrel: [part(1, "Overwound Coils", "coil", { damage: 1.08, sway: 0.7, spin: 1.25 }), part(2, "Light Coils", "short", { spin: 0.72, damage: 0.88, sway: 1.25 }), part(3, "Dampers", "suppressor", { sound: 0.45, recoil: 1.15, aimTime: 1.06 })],
    magazine: [part(1, "Twin Cells", "extended", { magazine: 1.5, reload: 1.25, speed: 0.97 }), part(2, "Hot-Swap Cell", "quick", { reload: 0.62, magazine: 0.6 })], grip: [VERTICAL, ANGLED, BIPOD],
  } },
  stitch: { parts: {
    optic: [part(4, "Burst Glass", "scope2", { zoom: 0.64, aimTime: 1.18 }), TWO, HOLO, IRONS],
    barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [EXTENDED, QUICK, HOT], grip: [VERTICAL, ANGLED, LASER, BIPOD],
  } },
  quarrel: { names: { optic: "Sight", barrel: "Prod", magazine: "Bolts", grip: "Foregrip" }, parts: {
    optic: [part(4, "Stalking Glass", "scope2", { zoom: 0.66, aimTime: 1.22, sprintOut: 1.12 }), TWO, REFLEX],
    barrel: [part(1, "Steel Prod", "long", { flightSpeed: 1.22, reload: 1.15 }), part(2, "Short Prod", "short", { reload: 0.84, aimTime: 0.9, flightSpeed: 0.8 })],
    magazine: [part(1, "Broadhead Bolts", "tip", { damage: 1.28, flightSpeed: 1.15, drop: 0.8, blastDamage: 0.55, blastRadius: 0.72 }), part(2, "Demolition Bolts", "extended", { blastRadius: 1.3, damage: 0.72, drop: 1.28 })], grip: [part(6, "Foot Stirrup", "rod", { reload: 0.86, sprintOut: 1.3 }), VERTICAL, LASER],
  } },
  needle: { parts: {
    optic: [part(4, "Drum Glass", "scope2", { zoom: 0.68, aimTime: 1.16 }), TWO, HOLO],
    barrel: [SUPPRESSOR, BRAKE, LONG, SHORT], magazine: [EXTENDED, QUICK, DRUM], grip: [VERTICAL, ANGLED, LASER, STOCK],
  } },
  rivet: { names: { ...ORDINARY, barrel: "Nose", magazine: "Rivets" }, parts: {
    optic: [REFLEX, HOLO], barrel: [BRAKE, LONG, SHORT],
    magazine: [part(1, "Long Strip", "extended", { magazine: 1.5, reload: 1.2, aimTime: 1.06 }), part(2, "Spring Clip", "quick", { reload: 0.72, magazine: 0.75 }), part(4, "Hardened Rivets", "tip", { damage: 1.14, interval: 1.16, recoil: 1.2 })], grip: [VERTICAL, ANGLED, LASER],
  } },
};

export const benchParts = (weapon: number, slot: FitSlot): readonly FittedPart[] => BENCHES[WEAPONS[weapon]?.id ?? "rifle"].parts[slot];
export const benchNames = (weapon: number): SlotNames => BENCHES[WEAPONS[weapon]?.id ?? "rifle"].names ?? ORDINARY;

// ---- What the parts add up to

const whole = (n: number): number => Math.max(1, Math.round(n));
/** The gun with these parts on. A new one: the bare gun is never touched. */
export function fitted(g: WeaponDef, parts: readonly FittedPart[]): WeaponDef {
  const x = (t: Trait): number => parts.reduce((k, p) => k * (p.change[t] ?? 1), 1), d = x("damage"), aim = x("aimTime"), recoil = x("recoil"), hip = x("spread"), reach = x("reach"), reload = x("reload"), interval = x("interval"), hurt = (n: number): number => Math.round(n * d);
  return {
    ...g, adsTime: g.adsTime * aim, zoom: Math.min(1, g.zoom * x("zoom")), sway: g.sway * x("sway"),
    recoil: recoil === 1 ? g.recoil : g.recoil.map(([up, right]) => [up * recoil, right * recoil] as const), recoilCrouch: g.recoilCrouch * x("crouchRecoil"),
    hipSpreadFirst: g.hipSpreadFirst * hip, hipSpreadStep: g.hipSpreadStep * hip, hipSpreadMax: g.hipSpreadMax * hip, moveSpread: g.moveSpread * x("moveSpread"), adsSpread: g.adsSpread * x("aimedSpread"),
    // Nothing falls off past what it can hit, and it always falls off over some distance. A knife reaches less than those two metres
    range: g.range * x("range"), falloffStart: Math.min(g.falloffStart * reach, Math.max(g.falloffStart, g.range - 2)) * x("range"), falloffEnd: Math.min(g.falloffEnd * reach, g.range) * x("range"), falloffMin: Math.min(1, g.falloffMin * x("farDamage")),
    damage: { head: hurt(g.damage.head), chest: hurt(g.damage.chest), stomach: hurt(g.damage.stomach), arms: hurt(g.damage.arms), legs: hurt(g.damage.legs) },
    magazine: whole(g.magazine * x("magazine")), reload: g.reload * reload, reloadEmpty: g.reloadEmpty * reload, interval: g.interval * interval, sprintOut: g.sprintOut * x("sprintOut"), speed: g.speed * x("speed"), sound: g.sound * x("sound"), spin: g.spin * x("spin"),
    flight: g.flight && { ...g.flight, speed: g.flight.speed * x("flightSpeed"), gravity: g.flight.gravity * x("drop") },
    ...(g.pellets && { pellets: { ...g.pellets, cone: g.pellets.cone * x("cone") } }), ...(g.blast && { blast: { radius: g.blast.radius * x("blastRadius"), damage: Math.round(g.blast.damage * x("blastDamage")) } }),
    ...(g.oneByOne !== undefined && { oneByOne: g.oneByOne * reload }),
  };
}
