/*
 * One receiver, eight places to fit something. A part is plain data: what it is called, what it does to the numbers,
 * and what it cannot share a gun with. Its shape, material and sound are looked up by the same id elsewhere.
 */
export const SLOTS = ["barrel", "muzzle", "handguard", "optic", "magazine", "action", "stock", "stitch"] as const;
export type Slot = (typeof SLOTS)[number];
export const SLOT_NAMES: Record<Slot, string> = { barrel: "Barrel", muzzle: "Muzzle", handguard: "Foregrip", optic: "Sight", magazine: "Magazine", action: "Action", stock: "Stock", stitch: "Stitch head" };

export interface Stats {
  damage: number; /** m/s */ velocity: number; rpm: number; auto: boolean; /** Degrees a shot lifts the sight. */ kick: number; /** Degrees it wanders sideways. */ sway: number; /** How fast the sight comes back, per second. */ settle: number;
  /** Degrees off from the hip. */ hip: number; /** Seconds to bring the sight up. */ ads: number; zoom: number; /** kg */ weight: number; /** Metres a shot carries. */ loud: number;
  mag: number; /** Seconds. */ reload: number; /** Metres. */ reach: number; /** Times the listed materials. */ thrift: number; /** Times the listed strength. */ bond: number; /** Seconds for a piece to lock. */ lock: number;
}
export interface Part { id: string; slot: Slot; name: string; maker: string; line: string; fx: Partial<Record<keyof Stats, number>>; /** Set instead of multiplied. */ set?: Partial<Stats>; not?: string[]; /** How it is learned; starters are known from the first life. */ from: "starter" | "scout" | "fight" | "build" | "survive" | "squad" | "research" | "event" }

/** The receiver on its own. Parts multiply these. */
export const BASE: Stats = { damage: 34, velocity: 780, rpm: 600, auto: false, kick: 0.62, sway: 0.2, settle: 9, hip: 2.3, ads: 0.24, zoom: 1.25, weight: 2.1, loud: 420, mag: 20, reload: 2.3, reach: 11, thrift: 1, bond: 1, lock: 0.32 };

const P = (slot: Slot, id: string, name: string, maker: string, from: Part["from"], line: string, fx: Part["fx"], set?: Partial<Stats>, not?: string[]): Part => ({ id, slot, name, maker, from, line, fx, ...(set ? { set } : {}), ...(not ? { not } : {}) });
export const PARTS: readonly Part[] = [
  P("barrel", "b_std", "Service 370", "Alder Works", "starter", "Even at every distance.", { weight: 1.25 }),
  P("barrel", "b_short", "Stub 260", "Alder Works", "fight", "Quick through a door, weak past the river.", { weight: 1.12, ads: 0.82, velocity: 0.78, damage: 0.92, kick: 1.16, loud: 1.15, hip: 0.86 }, undefined, ["h_bipod"]),
  P("barrel", "b_long", "Ridge 510", "Holm & Tarn", "scout", "Flat and hard at 300 m. Slow to bring round.", { weight: 1.48, ads: 1.24, velocity: 1.22, damage: 1.12, kick: 0.94, hip: 1.25 }, undefined, ["s_skel"]),
  P("barrel", "b_heavy", "Bull 420", "Quarry Tool Co.", "survive", "Heavy steel that hardly moves, however long you hold it.", { weight: 1.72, ads: 1.3, kick: 0.72, sway: 0.7, settle: 1.15, rpm: 0.9 }),
  P("muzzle", "m_cap", "Thread cap", "Alder Works", "starter", "Nothing to catch, nothing to hide.", { ads: 0.97 }),
  P("muzzle", "m_brake", "Side brake", "Quarry Tool Co.", "fight", "Tames the climb and tells the whole valley.", { kick: 0.72, loud: 1.45, weight: 1.03, hip: 1.05 }),
  P("muzzle", "m_can", "Moss can", "Holm & Tarn", "scout", "Heard at a third of the distance. Long, and the shot is slower.", { loud: 0.34, velocity: 0.9, weight: 1.1, ads: 1.12, damage: 0.97 }, undefined, ["b_long"]),
  P("muzzle", "m_hider", "Four-prong hider", "Alder Works", "survive", "Keeps the sight clear between shots.", { settle: 1.28, sway: 0.88, loud: 1.06, kick: 1.04 }),
  P("handguard", "h_bare", "Slotted guard", "Alder Works", "starter", "Light in the hand.", { weight: 1.02 }),
  P("handguard", "h_vert", "Upright grip", "Quarry Tool Co.", "fight", "Holds the climb straight.", { kick: 0.84, weight: 1.05, ads: 1.05 }),
  P("handguard", "h_angle", "Canted grip", "Holm & Tarn", "build", "Up faster, steadier on the move.", { ads: 0.86, hip: 0.84, weight: 1.04, kick: 1.05 }),
  P("handguard", "h_bipod", "Folding legs", "Quarry Tool Co.", "survive", "Slow on the feet, still when crouched.", { sway: 0.62, kick: 0.88, weight: 1.16, ads: 1.16, hip: 1.12 }, undefined, ["a_burst"]),
  P("optic", "o_iron", "Post and ring", "Alder Works", "starter", "Never fogs, never breaks.", { ads: 0.9 }, { zoom: 1.25 }),
  P("optic", "o_reflex", "Field reflex", "Tarn Optics", "fight", "One bright point and an open view.", { weight: 1.04 }, { zoom: 1.35 }),
  P("optic", "o_prism", "3x prism", "Tarn Optics", "scout", "Reads a face across the gorge.", { weight: 1.1, ads: 1.18, hip: 1.06 }, { zoom: 3 }),
  P("optic", "o_scope", "6x survey scope", "Tarn Optics", "research", "Made for measuring mountains.", { weight: 1.19, ads: 1.45, hip: 1.2 }, { zoom: 6 }, ["a_burst"]),
  P("magazine", "g_20", "Steel 20", "Alder Works", "starter", "Sits flush and never sticks.", {}, { mag: 20 }),
  P("magazine", "g_30", "Curved 30", "Alder Works", "fight", "Ten more, a little slower to seat.", { reload: 1.14, weight: 1.07 }, { mag: 30 }),
  P("magazine", "g_10", "Short 10", "Holm & Tarn", "build", "Changed before they look up.", { reload: 0.66, weight: 0.94, ads: 0.94 }, { mag: 10 }),
  P("magazine", "g_drum", "Ration tin 50", "Quarry Tool Co.", "squad", "Heavy, awkward, and it does not stop.", { reload: 1.75, weight: 1.3, ads: 1.2, hip: 1.1 }, { mag: 50 }, ["h_vert", "a_bolt"]),
  P("action", "a_semi", "Single action", "Alder Works", "starter", "One pull, one shot, the most from each.", { damage: 1.08, rpm: 0.75 }, { auto: false }),
  P("action", "a_auto", "Full action", "Quarry Tool Co.", "fight", "Hold it down and hold on.", { damage: 0.8, rpm: 1.12, kick: 1.05, sway: 1.35 }, { auto: true }),
  P("action", "a_burst", "Twin sear", "Holm & Tarn", "event", "Very fast while the finger lasts.", { damage: 0.74, rpm: 1.5, kick: 1.12, sway: 1.7, reload: 1.05 }, { auto: true }),
  P("action", "a_bolt", "Straight pull", "Holm & Tarn", "research", "Worked by hand. Seldom needs a third.", { damage: 2.05, rpm: 0.1, kick: 3.1, velocity: 1.08, settle: 0.8, reload: 1.1 }, { auto: false }),
  P("stock", "s_fixed", "Resin stock", "Alder Works", "starter", "Solid against the shoulder.", { weight: 1.08 }),
  P("stock", "s_skel", "Folding wire", "Quarry Tool Co.", "survive", "Out of the way on a climb.", { weight: 1.0, ads: 0.86, kick: 1.22, sway: 1.15 }),
  P("stock", "s_chassis", "Survey chassis", "Holm & Tarn", "research", "Set to your cheek, to the millimetre.", { weight: 1.24, sway: 0.62, kick: 0.86, ads: 1.16, hip: 1.1 }),
  P("stock", "s_wood", "Carved ash", "Made by hand", "build", "Cut from a beam of the old station.", { weight: 1.12, kick: 0.94, hip: 0.86, settle: 1.1, ads: 1.04 }),
  P("stitch", "t_std", "Survey head", "Alder Works", "starter", "Eleven metres, honest joints.", {}),
  P("stitch", "t_long", "Long line", "Tarn Optics", "scout", "Reaches the far bank. Joints are thinner.", { reach: 1.36, bond: 0.8, thrift: 1.08, weight: 1.05 }),
  P("stitch", "t_thrift", "Close press", "Quarry Tool Co.", "build", "Wastes nothing. Stay near your work.", { thrift: 0.68, reach: 0.82, lock: 1.4 }),
  P("stitch", "t_rivet", "Twin rivet", "Quarry Tool Co.", "squad", "Sets thick and sets fast, and eats steel.", { bond: 1.55, lock: 0.6, thrift: 1.35, weight: 1.08 }),
];
export const PART = new Map(PARTS.map((p) => [p.id, p]));
export const bySlot = (s: Slot): Part[] => PARTS.filter((p) => p.slot === s);
export type Fit = Record<Slot, string>;
export const STARTER_FIT: Fit = { barrel: "b_std", muzzle: "m_cap", handguard: "h_bare", optic: "o_iron", magazine: "g_20", action: "a_semi", stock: "s_fixed", stitch: "t_std" };

/** The first two parts of a fit that cannot share a gun, or null. */
export function clash(f: Fit): [Part, Part] | null {
  for (const s of SLOTS) { const p = PART.get(f[s]); if (p?.not) for (const o of SLOTS) if (p.not.includes(f[o])) return [p, PART.get(f[o])!]; }
  return null;
}
export function validFit(f: unknown): f is Fit { if (typeof f !== "object" || !f) return false; for (const s of SLOTS) if (PART.get((f as Fit)[s])?.slot !== s) return false; return !clash(f as Fit); }
export function statsOf(f: Fit): Stats {
  const r = { ...BASE } as unknown as Record<string, number | boolean>;
  for (const s of SLOTS) { const p = PART.get(f[s])!; for (const k in p.fx) r[k] = (r[k] as number) * p.fx[k as keyof Stats]!; }
  for (const s of SLOTS) { const p = PART.get(f[s])!; if (p.set) Object.assign(r, p.set); }
  return r as unknown as Stats;
}
/** How fast somebody moves with this much gun. */
export const paceOf = (s: Stats): number => Math.min(1.04, Math.max(0.82, 1.1 - s.weight * 0.026));
/** What is left of the damage after so many metres, from the speed of the shot. */
export const falloff = (s: Stats, d: number): number => { const far = 90 * (s.velocity / 780) ** 2; return d < far ? 1 : Math.max(0.42, 1 - (d - far) / 520); };

/** Every combination, and how many can really be built. Counted, not estimated. */
export function countBuilds(): { raw: number; legal: number; parts: number } {
  const lists = SLOTS.map(bySlot); let legal = 0; const raw = lists.reduce((n, l) => n * l.length, 1);
  const pick = (i: number, chosen: Part[]): void => {
    if (i === lists.length) { legal++; return; }
    for (const p of lists[i]!) if (!chosen.some((q) => q.not?.includes(p.id) || p.not?.includes(q.id))) { chosen.push(p); pick(i + 1, chosen); chosen.pop(); }
  };
  pick(0, []); return { raw, legal, parts: PARTS.length };
}
