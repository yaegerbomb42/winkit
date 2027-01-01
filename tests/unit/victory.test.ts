import { beforeAll, describe, expect, it } from "vitest";
import { WP, type Vec3 } from "@winkit/shared";
import { MARCH, lensAt, marchAt, openGround, planMarch } from "../../client/src/march";
import { KILL_XP, Rewards, VICTORY_XP } from "../../client/src/rewards";
import { payout, victoryHtml } from "../../client/src/victory";
import { duel, loadWorlds, setup } from "./harness";
beforeAll(loadWorlds);

describe("the winner's walk", () => {
  it("tells everybody where the winner stands, on the ground", () => {
    const g = duel(); g.place(g.a, -20, -30.5); g.a.sim.y = 3; g.c.protectedUntil = 0; g.m.harm(g.b, g.c, WP.rifle, 500); g.m.harm(g.a, g.b, WP.rifle, 500);
    const end = g.of("end")[0]; expect(end.winner).toBe(g.a.id); expect(end.stage).toHaveLength(1); expect(end.stage[0].id).toBe(g.a.id); expect(Math.abs(end.stage[0].y)).toBeLessThan(0.3);
  });
  it("finds room to walk and a clear view of the face from anywhere on the map", () => {
    const g = setup(1, "meridian"), { phys } = g.m;
    for (const s of phys.map.spawns) {
      const at: Vec3 = s, m = planMarch(phys, at, s.yaw); expect(m.length).toBeLessThanOrEqual(MARCH.far);
      for (const t of [0, 1, 3, 5, 8]) {
        const p = marchAt(phys, at, m, t), { pos, look } = lensAt(phys, p, m.yaw, t), d = Math.hypot(pos.x - look.x, pos.y - look.y, pos.z - look.z); expect(Math.abs(p.y - s.y)).toBeLessThan(MARCH.far);
        expect(phys.rayDistance(look.x, look.y, look.z, (pos.x - look.x) / d, (pos.y - look.y) / d, (pos.z - look.z) / d, d), `${s.x.toFixed()},${s.z.toFixed()} at ${t}`).toBe(-1);
      }
    }
  });
  it("is filmed from behind first, then from the front", () => {
    const g = setup(1, "meridian"), { phys } = g.m, at = { x: 0, y: 60, z: 0 }, ahead = (t: number): number => lensAt(phys, at, 0, t).pos.z; expect(ahead(0)).toBeGreaterThan(2); expect(ahead(MARCH.swing)).toBeLessThan(-2);
  });
  it("does not walk off an edge", () => { const g = setup(1, "meridian"); expect(openGround(g.m.phys, { x: 0, y: 200, z: 0 }, 0, 9)).toBe(0); });
});
describe("what a win pays", () => {
  const bank = (won: boolean, how: object): Rewards => { const r = new Rewards(); r.reset(); r.bank(won, how); return r; };
  it("pays most for the win and the final kill, less for getting close", () => {
    expect(bank(true, { place: 1, final: true }).xp - bank(true, { place: 1 }).xp).toBe(2 * KILL_XP); expect(bank(true, {}).xp - bank(false, {}).xp).toBe(VICTORY_XP);
    expect(bank(false, { place: 2 }).xp).toBeGreaterThan(bank(false, { place: 9 }).xp); expect(bank(false, { place: 9 }).xp).toBeGreaterThan(bank(false, { place: 30 }).xp);
  });
  it("lands the biggest last, and shows names as text", () => {
    expect(payout([["a", 500], ["b", 0], ["c", 150]])).toEqual([["c", 150], ["a", 500]]);
    const h = victoryHtml({ title: "Victory", name: "<b>x</b>", facts: [], mine: true, lines: [["Victory", 500]], medals: [], skip: "" }); expect(h).not.toContain("<b>x</b>"); expect(h).toContain("+500");
  });
});
