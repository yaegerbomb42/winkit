import { describe, expect, it } from "vitest";
import { FIT_SLOTS, HEALTH, TRAITS, WEAPONS, benchParts, gunOf, packFit, type Fit, type FittedPart, type Trait, type WeaponDef } from "@winkit/shared";

/*
 * Damage counts only when it changes how many hits somebody takes. A part whose whole gain is damage that never does
 * so is a trap, however good its text sounds.
 */
const REGIONS = ["head", "chest", "stomach", "arms", "legs"] as const, FAR = 200;
/** Less than two percent is nothing anybody feels. */
const FELT = 0.02;
const HURTS: ReadonlySet<Trait> = new Set(["damage", "reach", "farDamage", "blastDamage"]);
const fade = (g: WeaponDef, d: number): number => (d <= g.falloffStart ? 1 : d >= g.falloffEnd ? g.falloffMin : 1 - ((1 - g.falloffMin) * (d - g.falloffStart)) / (g.falloffEnd - g.falloffStart));
const hits = (g: WeaponDef, region: (typeof REGIONS)[number], d: number): number => Math.ceil(HEALTH / (Math.round(g.damage[region] * fade(g, d)) * (g.pellets?.count ?? 1) + (g.blast?.damage ?? 0)));
const fitOf = (slot: number, id: number): number => packFit(FIT_SLOTS.map((_, i) => (i === slot ? id : 0)) as unknown as Fit);
/** Whether somebody healthy falls to fewer hits anywhere, or to more. */
const fight = (bare: WeaponDef, g: WeaponDef): { fewer: boolean; more: boolean } => {
  let fewer = false, more = false;
  for (const r of REGIONS) for (let d = 1; d <= Math.min(bare.range, FAR); d++) { const was = hits(bare, r, d), now = hits(g, r, d); fewer ||= now < was; more ||= now > was; }
  return { fewer, more };
};
const good = (t: Trait, k: number): number => (k - 1) * TRAITS[t].good;
const changes = (p: FittedPart): [Trait, number][] => Object.entries(p.change) as [Trait, number][];

describe.each(WEAPONS.map((g, i) => [g.name, i] as const))("what the parts of the %s are worth", (_, w) => {
  it("each gives something that is felt in a fight, and costs something that is", () => {
    const bare = WEAPONS[w]!;
    FIT_SLOTS.forEach((slot, i) => { for (const p of benchParts(w, slot)) {
      const f = fight(bare, gunOf(w, fitOf(i, p.id))), other = changes(p).filter(([t]) => !HURTS.has(t));
      expect(f.fewer || other.some(([t, k]) => good(t, k) >= FELT), `${p.name} gives`).toBe(true);
      expect(f.more || other.some(([t, k]) => good(t, k) <= -FELT), `${p.name} costs`).toBe(true);
    } });
  });
  it("a part that says nothing about distance leaves the damage over distance alone", () => {
    const bare = WEAPONS[w]!;
    FIT_SLOTS.forEach((slot, i) => { for (const p of benchParts(w, slot)) if (!p.change.reach && !p.change.range) { const g = gunOf(w, fitOf(i, p.id)); expect([g.falloffStart, g.falloffEnd], p.name).toEqual([bare.falloffStart, bare.falloffEnd]); } });
  });
  it("no mix of parts is free", () => {
    const sets = FIT_SLOTS.reduce<FittedPart[][]>((all, slot) => all.flatMap((s) => [s, ...benchParts(w, slot).map((p) => [...s, p])]), [[]]).filter((s) => s.length);
    for (const set of sets) {
      const sum = new Map<Trait, number>(); for (const p of set) for (const [t, k] of changes(p)) sum.set(t, (sum.get(t) ?? 1) * k);
      expect([...sum].some(([t, k]) => good(t, k) <= -FELT), set.map((p) => p.name).join(" + ")).toBe(true);
    }
  });
});
