import { describe, expect, it } from "vitest";
import { HEALTH, REGION, WEAPONS, WP, weaponDamage, type WeaponId } from "@winkit/shared";

/** Seconds from the first shot, spin-up included, until a healthy person falls to hits on the chest. */
const toKill = (id: WeaponId, distance: number, region: number = REGION.chest) => {
  const g = WEAPONS[WP[id]]!, shots = Math.ceil(HEALTH / weaponDamage(WP[id], region, distance));
  return distance > g.range ? Infinity : g.spin + (shots - 1) * g.interval + (g.flight ? distance / g.flight.speed : 0);
};
const FOUND: WeaponId[] = ["rifle", "sniper", "bow", "tomahawk", "minigun"];

describe("no weapon is best everywhere", () => {
  it("nothing that fires fast kills quicker than people can answer", () => {
    for (const id of ["rifle", "minigun", "pistol"] as const) for (const d of [3, 20, 60]) { expect(toKill(id, d), `${id} at ${d} m`).toBeGreaterThan(0.33); expect(toKill(id, d, REGION.head), `${id} to the head at ${d} m`).toBeGreaterThan(0.12); }
  });
  it("only a sniper kills with one hit to the body, and pays with the slowest second shot", () => {
    for (const g of WEAPONS) { const once = weaponDamage(WP[g.id], REGION.chest, 1) >= HEALTH; expect(once, g.id).toBe(g.id === "sniper"); if (!once) expect(g.interval).toBeLessThan(WEAPONS[WP.sniper]!.interval / 2); }
  });
  it("the pistol is worse than the rifle, but not hopeless up close", () => {
    for (const d of [5, 30, 60]) expect(toKill("pistol", d)).toBeGreaterThan(toKill("rifle", d)); expect(toKill("pistol", 10)).toBeLessThan(toKill("rifle", 10) * 1.7);
  });
  it("the minigun rules up close and fades, the rifle takes over further out", () => {
    const run = (d: number) => toKill("minigun", d) - WEAPONS[WP.minigun]!.spin; expect(run(8)).toBeLessThan(toKill("rifle", 8)); expect(toKill("minigun", 45)).toBeGreaterThan(toKill("rifle", 45) * 1.3);
  });
  it("everything found on the ground is within reach of the others at its own distance", () => {
    const home: Record<string, number> = { rifle: 30, sniper: 90, bow: 30, tomahawk: 10, minigun: 8 };
    for (const id of FOUND) expect(toKill(id, home[id]!), id).toBeLessThan(0.9);
  });
});
