import { beforeAll, describe, expect, it } from "vitest";
import { BTN, HEALTH, WEAPONS, WP, gunOf, packFit, readSnapshot, weaponDamage, REGION } from "@winkit/shared";
import { practice } from "../../server/src/game/practice";
import { Bot } from "../../server/src/game/bot";
import { Nav } from "../../server/src/game/nav";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds, 60000);
/** One pull of the trigger at the other, with whatever is on the gun. */
const shot = (weapon: number, fit = 0, ticks = 40) => { const g = duel(weapon); g.a.sim.fit = fit; g.a.sim.ads = 1; g.ticks(ticks, () => g.input(g.a, { buttons: BTN.ads | BTN.fire, ...g.aim(g.a, g.b) })); return g; };

describe("attachments on the server", () => {
  it("a silenced shot barely gives a place away", () => {
    const loud = shot(WP.rifle, 0, 1), quiet = shot(WP.rifle, packFit([0, 1, 0, 0]), 1), own = shot(WP.carbine, 0, 1);
    expect(loud.a.loudUntil - loud.m.tickNo).toBeGreaterThan(60); for (const g of [quiet, own]) expect(g.a.loudUntil - g.m.tickNo).toBeLessThan(25);
  });
  it("damage is that of the gun as it is put together", () => {
    const far = 70, fit = packFit([0, 3, 0, 0]); expect(weaponDamage(WP.rifle, REGION.chest, far, fit)).toBeGreaterThan(weaponDamage(WP.rifle, REGION.chest, far)); expect(weaponDamage(WP.bow, REGION.chest, 5, packFit([0, 0, 1, 0]))).toBeGreaterThan(weaponDamage(WP.bow, REGION.chest, 5));
  });
  it("what flies carries what was on the gun", () => { const g = duel(WP.crossbow), fit = packFit([0, 1, 0, 0]); g.a.sim.fit = fit; g.ticks(1, () => g.input(g.a, { buttons: BTN.fire, yaw: 0 })); const f = g.of("fly")[0]; expect(f).toMatchObject({ weapon: WP.crossbow, fit }); expect(Math.hypot(f.vx, f.vy, f.vz)).toBeCloseTo(gunOf(WP.crossbow, fit).flight!.speed, 0); });
  it("others see it, and a bare gun costs them nothing", () => {
    const g = duel(WP.rifle), bare = g.m.snapshot(g.b.id).length, fit = packFit([3, 1, 1, 1]); g.a.sim.fit = fit; g.ticks(1); const s = g.m.snapshot(g.b.id); expect(s.length).toBeLessThanOrEqual(bare + 4); expect(readSnapshot(s).entities.find((e) => e.id === g.a.id)).toMatchObject({ weapon: WP.rifle, fit });
  });
  it("they stay on a gun that is dropped, and whoever takes it gets them", () => {
    const g = duel(WP.rifle), fit = packFit([0, 0, 1, 1]); g.b.sim.fit = fit; g.b.sim.ammo = 40; g.m.harm(g.a, g.b, WP.pistol, 999); const d = g.m.drops[0]!; expect(d).toMatchObject({ weapon: WP.rifle, fit });
    g.arm(g.a, WP.pistol); g.place(g.a, d.x, d.z); g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim).toMatchObject({ weapon: WP.rifle, fit, ammo: 40 });
  });
  it("rounds for a gun one has fill it no further than it holds", () => {
    const g = duel(WP.rifle), quick = packFit([0, 0, 2, 0]), most = gunOf(WP.rifle, quick).magazine; g.a.sim.fit = quick; g.a.sim.ammo = 1; g.m.drops.push({ id: 70, weapon: WP.rifle, fit: 0, ammo: 30, x: g.a.sim.x, y: g.a.sim.y, z: g.a.sim.z, fallen: false });
    g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim).toMatchObject({ fit: quick, ammo: most });
  });
  it("a practice room gives a gun with parts, and never parts that do not go on it", () => {
    const g = setup(1), [p] = g.p, id = p!.id; g.ticks(2); p!.alive = true; expect(practice(g.m, id, { give: "weapon", i: WP.smg, fit: packFit([1, 1, 3, 1]) })).toBe(true); expect(p!.sim).toMatchObject({ weapon: WP.smg, fit: packFit([1, 1, 3, 1]), ammo: 64 });
    expect(practice(g.m, id, { give: "weapon", i: WP.knife, fit: 0xffff })).toBe(true); expect(p!.sim.fit).toBe(0); expect(practice(g.m, id, { give: "weapon", i: WP.knife, fit: 1.5 })).toBe(false); expect(practice(g.m, id, { give: "weapon", i: WP.knife, fit: "1" as never })).toBe(false);
  });
});
describe("the later weapons on the server", () => {
  it.each(["lmg", "burst", "double", "crossbow", "carbine", "lever", "machine", "rail", "skyglass", "sixfoot", "desert", "slug", "whisper", "saddle", "coil", "stitch", "quarrel", "needle", "rivet"] as const)("the %s hurts whoever it is pointed at", (id) => { const g = shot(WP[id]); expect(g.b.health).toBeLessThan(HEALTH); });
  it("a bolt to the head counts as one", () => { const g = duel(WP.crossbow); g.a.sim.ads = 1; g.ticks(20, () => g.input(g.a, { buttons: BTN.ads | BTN.fire, ...g.aim(g.a, g.b, 1.02) })); expect(g.of("kill")[0]).toMatchObject({ weapon: WP.crossbow, region: REGION.head }); });
  it("computer opponents know how to fire every weapon", () => {
    for (const w of WEAPONS) { if (w.id === "knife" || w.id === "tomahawk") continue;
      const g = duel(WP[w.id]), bot = new Bot(g.a.id, 1, 3, new Nav(g.m.phys)); let fired = 0, last = g.a.sim.shots; const drive = (n: number): void => g.ticks(n, () => { g.b.health = HEALTH; const c = bot.think(g.m); if (c) g.m.command(bot.id, c); if (g.a.sim.shots !== last) { fired++; last = g.a.sim.shots; } });
      drive(545); g.place(g.a, -30, -30.5, -Math.PI / 2); g.arm(g.a, WP[w.id]); fired = 0; drive(300); expect(fired, w.id).toBeGreaterThan(0); }
  });
});
