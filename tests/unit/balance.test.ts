import { describe, expect, it } from "vitest";
import { HEALTH, REGION, WEAPONS, WP, weaponDamage, type WeaponId } from "@winkit/shared";

/** Seconds from the first shot, spin-up included, until a healthy person falls to hits on the chest. */
const toKill = (id: WeaponId, distance: number, region: number = REGION.chest) => {
  const g = WEAPONS[WP[id]]!, hit = weaponDamage(WP[id], region, distance) * (g.pellets?.count ?? 1) + (g.blast?.damage ?? 0), shots = Math.ceil(HEALTH / hit);
  return distance > g.range ? Infinity : g.spin + (shots - 1) * g.interval + (g.flight ? distance / g.flight.speed : 0);
};
const FOUND: WeaponId[] = ["rifle", "sniper", "bow", "tomahawk", "minigun", "shotgun", "smg", "marksman", "revolver", "launcher"];

describe("no weapon is best everywhere", () => {
  it("nothing that fires fast kills quicker than people can answer", () => {
    for (const id of ["rifle", "minigun", "pistol", "smg", "marksman", "revolver"] as const) for (const d of [3, 20, 60]) { expect(toKill(id, d), `${id} at ${d} m`).toBeGreaterThan(0.33); expect(toKill(id, d, REGION.head), `${id} to the head at ${d} m`).toBeGreaterThan(0.12); }
  });
  it("one bullet to the body kills from a sniper only, which pays with the slowest second shot", () => {
    for (const g of WEAPONS) { const once = weaponDamage(WP[g.id], REGION.chest, 1) >= HEALTH; expect(once, g.id).toBe(g.id === "sniper"); if (!once && !g.pellets && !g.blast) expect(g.interval, g.id).toBeLessThan(WEAPONS[WP.sniper]!.interval / 2); if (!once) expect(g.interval, g.id).toBeLessThan(WEAPONS[WP.sniper]!.interval); }
  });
  it("a shotgun ends it with one good hit across a room, and not across a street", () => { expect(toKill("shotgun", 5)).toBe(0); expect(toKill("shotgun", 14)).toBeGreaterThan(0.8); expect(toKill("shotgun", 24)).toBeGreaterThan(2); });
  it("a grenade has to touch somebody to kill, and flies slowly enough to dodge", () => { const g = WEAPONS[WP.launcher]!; expect(g.blast!.damage).toBeLessThan(HEALTH); expect(toKill("launcher", 30)).toBeGreaterThan(0.7); });
  it("the submachine gun beats the rifle in a room and loses to it across a field", () => { expect(toKill("smg", 8)).toBeLessThan(toKill("rifle", 8) * 1.1); expect(toKill("smg", 50)).toBeGreaterThan(toKill("rifle", 50) * 1.3); });
  it("the pistol is worse than the rifle, but not hopeless up close", () => {
    for (const d of [5, 30, 60]) expect(toKill("pistol", d)).toBeGreaterThan(toKill("rifle", d)); expect(toKill("pistol", 10)).toBeLessThan(toKill("rifle", 10) * 1.7);
  });
  it("the minigun rules up close and fades, the rifle takes over further out", () => {
    const run = (d: number) => toKill("minigun", d) - WEAPONS[WP.minigun]!.spin; expect(run(8)).toBeLessThan(toKill("rifle", 8)); expect(toKill("minigun", 45)).toBeGreaterThan(toKill("rifle", 45) * 1.3);
  });
  it("everything found on the ground is within reach of the others at its own distance", () => {
    const home: Record<string, number> = { rifle: 30, sniper: 90, bow: 30, tomahawk: 10, minigun: 8, shotgun: 5, smg: 10, marksman: 70, revolver: 20, launcher: 15 };
    for (const id of FOUND) expect(toKill(id, home[id]!), id).toBeLessThan(0.9);
  });
});
