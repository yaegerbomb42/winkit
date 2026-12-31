import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CANYON, WEAPONS, WP, type Drop } from "@winkit/shared";
import { Bot } from "../../server/src/game/bot";
import { Nav } from "../../server/src/game/nav";
import type { Player } from "../../server/src/game/player";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);
type Game = ReturnType<typeof duel>;
const kill = (g: Pick<Game, "m">, by: Player, who: Player): void => g.m.harm(by, who, 100, 1e4);

describe("what the dead leave behind", () => {
  it("their gun, with the rounds left in it, where they died", () => {
    const g = duel(); g.arm(g.b, WP.sniper); g.b.sim.ammo = 3; const { x, z } = g.b.sim; kill(g, g.a, g.b);
    expect(g.m.drops).toHaveLength(1); expect(g.m.drops[0]).toMatchObject({ weapon: WP.sniper, ammo: 3, x, z, fallen: true }); expect(g.m.drops[0]!.y).toBeCloseTo(0, 1); expect(g.of("drop")).toEqual(g.m.drops);
  });
  it("also the gun at their side while they held a knife", () => {
    const g = duel(); Object.assign(g.b.sim, { weapon: WP.knife, ammo: 12, holster: WP.launcher, holsterAmmo: 2 }); kill(g, g.a, g.b);
    expect(g.m.drops).toEqual([expect.objectContaining({ weapon: WP.launcher, ammo: 2, fallen: true })]);
  });
  it("no pistol or knife: everybody has those", () => {
    const g = duel(); Object.assign(g.b.sim, { weapon: WP.pistol, holster: WP.knife }); kill(g, g.a, g.b); expect(g.m.drops).toEqual([]);
  });
  it("on the ground, also when they were in the air or down in the canyon", () => {
    const g = duel(); g.arm(g.b, WP.rifle); g.b.sim.y = 9; kill(g, g.a, g.b); expect(g.m.drops[0]!.y).toBeCloseTo(0, 1);
    const big = setup(3, "meridian"); big.live(); const [a, b] = big.p as [Player, Player]; big.arm(b, WP.rifle); Object.assign(b.sim, { x: 0, y: -15, z: 60 }); kill(big, a, b);
    expect(big.m.drops[0]!.y).toBeGreaterThan(CANYON.floor - 1); expect(big.m.drops[0]!.y).toBeLessThan(-15);
  });
  it("also when the fallout took them", () => {
    const g = setup(3, "meridian"); g.live(); const b = g.p[1]!; g.arm(b, WP.smg); g.m.zone!.start = -1e6; b.health = 0.1; g.ticks(12); expect(b.alive).toBe(false); expect(g.m.drops.some((d) => d.weapon === WP.smg)).toBe(true);
  });
  it("nothing before the match has begun", () => {
    const g = setup(2); const [a, b] = g.p as [Player, Player]; g.arm(b, WP.rifle); kill(g, a, b); expect(b.alive).toBe(false); expect(g.m.drops).toEqual([]);
  });
  it("the winner of a fight can pick it up", () => {
    const g = duel(WP.pistol); g.arm(g.b, WP.sniper); kill(g, g.a, g.b); const d = g.m.drops[0]!; g.place(g.a, d.x, d.z); g.input(g.a, { buttons: BTN.use }); g.ticks(1);
    expect(g.a.sim).toMatchObject({ weapon: WP.sniper, ammo: WEAPONS[WP.sniper]!.magazine }); expect(g.m.drops).toEqual([expect.objectContaining({ weapon: WP.pistol, fallen: false })]);
  });
});

describe("computer opponents and what the dead leave", () => {
  /** One bot with a pistol in the open, and a gun on the ground some way off. */
  const scene = (drop: Partial<Drop>, holding: number = WP.pistol) => {
    const g = duel(holding); g.a.sim.holster = WP.knife; g.place(g.b, 42, -42); g.b.protectedUntil = Infinity; g.m.phys.map.items.forEach((_, i) => { (g.m as unknown as { taken: number[] }).taken[i] = 1e9; });
    g.m.drops.push({ id: 900, weapon: WP.rifle, fit: 0, ammo: 30, x: g.a.sim.x + 7, y: 0, z: g.a.sim.z, fallen: true, ...drop }); const bot = new Bot(g.a.id, 1, 3, new Nav(g.m.phys));
    const run = (n: number): void => g.ticks(n, () => { const c = bot.think(g.m); if (c) g.m.command(bot.id, c); }); return { ...g, bot, run };
  };
  it("run for a better gun and keep it", () => { const g = scene({}); g.run(420); expect(g.a.sim.weapon).toBe(WP.rifle); expect(g.m.drops.map((d) => d.weapon)).toEqual([WP.pistol]); });
  it("leave a worse one", () => { const g = scene({ weapon: WP.tomahawk, ammo: 5 }, WP.rifle); g.run(420); expect(g.a.sim.weapon).toBe(WP.rifle); expect(g.m.drops.map((d) => d.id)).toEqual([900]); });
  it("leave one that lies in the fallout", () => {
    const heads = (radius: number): boolean => {
      const g = scene({ x: 10 }), at = g.m.drops[0]!; g.m.zone = { start: g.m.tickNo, x: g.a.sim.x, z: g.a.sim.z, pocketAt: 1e6, closeAt: 2e6, blasts: [{ x: at.x + 50, z: at.z, at: -1e3, near: radius, full: radius }] };
      g.m.zone.pocketAt = -500; g.m.zone.closeAt = 1e6; g.run(16); return g.bot.headedFor?.x === at.x;
    };
    expect(heads(1)).toBe(true); expect(heads(52)).toBe(false);
  });
});
