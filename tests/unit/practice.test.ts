import { beforeAll, describe, expect, it } from "vitest";
import { ARMOR_MAX, RIDE, ST, STREAKS, WEAPONS, WP, eyePosition } from "@winkit/shared";
import { MOST_TARGETS, practice } from "../../server/src/game/practice";
import { duel, loadWorlds, setup } from "./harness";

/* Practice: everything there is, at once, and nothing of it in a real match. */
beforeAll(loadWorlds, 60000);
const yard = () => { const g = setup(1), p = g.p[0]!; g.place(p, 0, 0); return { ...g, a: p, ask: (give: string, i = 0) => practice(g.m, 1, { give, i } as Parameters<typeof practice>[2]) }; };

describe("practice", () => {
  it("hands over every weapon, loaded", () => { const g = yard(); WEAPONS.forEach((w, i) => { expect(g.ask("weapon", i), w.name).toBe(true); expect(g.a.sim.weapon).toBe(i); expect(g.a.weapon).toBe(i); expect(g.a.sim.ammo).toBe(w.magazine); }); });
  it("leaves no pile of guns behind", () => { const g = yard(); for (let k = 0; k < 20; k++) g.ask("weapon", k % WEAPONS.length); expect(g.m.drops).toHaveLength(0); });
  it("sets off every reward at once", () => {
    for (let i = 0; i < STREAKS.length; i++) { if (i === ST.lightning) continue; const g = yard(); expect(g.ask("streak", i), STREAKS[i]!.name).toBe(true); expect(g.of("streak").at(-1)).toMatchObject({ by: 1, streak: i }); }
    const g = yard(); g.ask("streak", ST.car); expect(g.a.sim.ride).toBe(RIDE.car);
  });
  it("a reward that cannot work here is not left over", () => { const g = yard(); g.a.sim.pitch = 1.4; expect(g.ask("streak", ST.lightning)).toBe(false); expect(g.a.earned).toEqual([]); });
  it("heals, armours and makes powers ready", () => { const g = yard(); g.a.health = 5; Object.assign(g.a.sim, { cdPounce: 9, cdFlash: 9, cdMega: 9, cdShield: 9, leg: 2 }); expect(g.ask("supplies")).toBe(true); expect(g.a.health).toBe(ARMOR_MAX); expect(g.a.sim).toMatchObject({ cdPounce: 0, cdFlash: 0, cdMega: 0, cdShield: 0, leg: 0 }); });
  it("puts a target in front that stands still, can be shot, and never becomes a crowd", () => {
    const g = yard(); expect(g.ask("target")).toBe(true); const t = [...g.m.players.values()].find((p) => p.bot)!, e = eyePosition(g.a.sim);
    expect(t.alive).toBe(true); expect(Math.hypot(t.sim.x - e.x, t.sim.z - e.z)).toBeGreaterThan(3); const x = t.sim.x; g.ticks(120); expect(t.sim.x).toBeCloseTo(x, 1);
    g.m.harm(g.a, t, WP.rifle, 40); expect(t.health).toBeLessThan(100);
    for (let k = 0; k < MOST_TARGETS + 4; k++) g.ask("target"); expect([...g.m.players.values()].filter((p) => p.bot)).toHaveLength(MOST_TARGETS);
  });
  it("refuses nonsense, the dead, strangers, and real matches", () => {
    const g = yard(); for (const [w, i] of [["weapon", -1], ["weapon", 99], ["weapon", 1.5], ["streak", 99], ["nuke", 0]] as const) expect(g.ask(w, i)).toBe(false);
    expect(practice(g.m, 1, {})).toBe(false); expect(practice(g.m, 7, { give: "supplies" })).toBe(false); g.a.alive = false; expect(g.ask("supplies")).toBe(false);
    const d = duel(); expect(practice(d.m, 1, { give: "weapon", i: WP.sniper })).toBe(false);
  });
});
