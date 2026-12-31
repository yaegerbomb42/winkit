import { describe, expect, it } from "vitest";
import { FIT_SLOTS, HEALTH, TRAITS, WEAPONS, WP, benchParts, cleanFit, gunOf, packFit, partsFor, slotName, unpackFit, type Fit, type Trait, type WeaponDef } from "@winkit/shared";

const GUNS = WEAPONS.map((g, i) => [g.name, i] as const);
const only = (slot: number, id: number): Fit => [0, 1, 2, 3].map((i) => (i === slot ? id : 0)) as unknown as Fit;
/** Every way to put a gun together. */
const allFits = (w: number): number[] => FIT_SLOTS.reduce<number[][]>((sets, slot) => sets.flatMap((s) => [0, ...partsFor(w, slot).map((p) => p.id)].map((id) => [...s, id])), [[]]).map((f) => packFit(f as unknown as Fit));
/** The numbers a trait stands for, read off the finished gun. */
const READ: Record<Trait, (g: WeaponDef) => number> = {
  aimTime: (g) => g.adsTime, zoom: (g) => g.zoom, sway: (g) => g.sway, recoil: (g) => g.recoil[0]![0], crouchRecoil: (g) => g.recoilCrouch, spread: (g) => g.hipSpreadFirst, aimedSpread: (g) => g.adsSpread, moveSpread: (g) => g.moveSpread,
  reach: (g) => g.falloffStart, farDamage: (g) => g.falloffMin, damage: (g) => g.damage.chest, magazine: (g) => g.magazine, reload: (g) => g.reload, interval: (g) => g.interval, sprintOut: (g) => g.sprintOut, speed: (g) => g.speed, sound: (g) => g.sound,
  spin: (g) => g.spin, range: (g) => g.range, flightSpeed: (g) => g.flight?.speed ?? 0, drop: (g) => g.flight?.gravity ?? 0, cone: (g) => g.pellets?.cone ?? 0, blastRadius: (g) => g.blast?.radius ?? 0, blastDamage: (g) => g.blast?.damage ?? 0,
};

describe.each(GUNS)("attachments of the %s", (_, w) => {
  it("offers a choice in every slot, each with its own number and name", () => {
    for (const slot of FIT_SLOTS) { const all = partsFor(w, slot); expect(all.length, slot).toBeGreaterThanOrEqual(2); expect(new Set(all.map((p) => p.id)).size).toBe(all.length); expect(new Set(all.map((p) => p.name)).size).toBe(all.length); expect(slotName(w, slot)).not.toBe(""); for (const p of all) { expect(p.id).toBeGreaterThan(0); expect(p.id).toBeLessThan(16); } }
  });
  it("every part gives something and costs something, and really does both", () => {
    const bare = WEAPONS[w]!;
    FIT_SLOTS.forEach((slot, i) => { for (const p of benchParts(w, slot)) {
      const g = gunOf(w, packFit(only(i, p.id))), felt = (Object.entries(p.change) as [Trait, number][]).map(([t, k]) => {
        const was = READ[t](bare), now = READ[t](g); expect(Math.sign(now - was), `${p.name}: ${t} ${was} to ${now}`).toBe(Math.sign(k - 1)); return Math.sign(now - was) * TRAITS[t].good;
      });
      expect(felt, `${p.name} gives`).toContain(1); expect(felt, `${p.name} costs`).toContain(-1); expect(p.summary).toMatch(/^\d+% .+\. Costs: \d+% .+\.$/);
    } });
  });
  it("no mix of parts makes a gun nobody can answer", () => {
    for (const fit of allFits(w)) {
      const g = gunOf(w, fit), once = g.damage.chest + (g.blast?.damage ?? 0) >= HEALTH;
      if (w !== WP.launcher) expect(once, JSON.stringify(unpackFit(fit))).toBe(w === WP.sniper || w === WP.skyglass || w === WP.sixfoot); // A grenade that touches somebody has always ended it
      expect(Number.isInteger(g.magazine) && g.magazine >= 1).toBe(true); expect(g.falloffEnd).toBeGreaterThan(g.falloffStart); expect(g.falloffEnd).toBeLessThanOrEqual(g.range + 1e-9); expect(g.falloffMin).toBeLessThanOrEqual(1); expect(g.zoom).toBeLessThanOrEqual(1); expect(g.reloadEmpty).toBeGreaterThanOrEqual(g.reload);
    }
  });
});

describe("putting a gun together", () => {
  it("gives the same object for the same parts and leaves the bare gun as it was", () => {
    const before = JSON.stringify(WEAPONS), fit = packFit([2, 1, 1, 1]); expect(gunOf(WP.rifle, fit)).toBe(gunOf(WP.rifle, fit)); expect(gunOf(WP.rifle, 0)).toBe(WEAPONS[WP.rifle]); expect(JSON.stringify(WEAPONS)).toBe(before);
  });
  it("adds up parts from every slot", () => { const g = gunOf(WP.rifle, packFit([2, 0, 0, 1])); expect(g.adsTime).toBeCloseTo(WEAPONS[WP.rifle]!.adsTime * 1.07 * 1.08, 6); });
  it("takes off what does not fit and ignores nonsense", () => {
    expect(cleanFit(WP.knife, [1, 1, 15, 9])).toEqual([1, 1, 0, 0]); expect(cleanFit(99, [15, 15, 15, 15])).toEqual([0, 0, 0, 0]); expect(gunOf(WP.knife, packFit([15, 15, 15, 15]))).toBe(WEAPONS[WP.knife]); expect(gunOf(99, 3)).toBeTruthy();
  });
});
