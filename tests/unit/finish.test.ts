import { describe, expect, it } from "vitest";
import { CAUSE, WEAPONS, WP } from "@winkit/shared";
import { familyOf, finishOf } from "../../client/src/finish";

const kill = (weapon: number, region = 1, distance = 10) => ({ weapon, region, distance });
describe("how a kill looks", () => {
  it("knows every weapon and every cause", () => {
    for (let i = 0; i < WEAPONS.length; i++) expect(finishOf(kill(i), 1, 0).sparks).toBeGreaterThan(0); for (const c of Object.values(CAUSE)) expect(finishOf(kill(c), 1, 0).sparks).toBeGreaterThan(0);
    expect([WP.rifle, WP.sniper, WP.shotgun, WP.knife, WP.launcher, WP.rail, CAUSE.roadkill, CAUSE.bolt, CAUSE.sentry, CAUSE.fuel].map((w) => familyOf(w, 10))).toEqual(["bullet", "long", "scatter", "blade", "blast", "shock", "ram", "shock", "bullet", "blast"]); expect(familyOf(WP.rifle, 60)).toBe("long");
  });
  it("gives a headshot its crown, and a chain of kills more each time, up to a limit", () => {
    expect(finishOf(kill(WP.rifle), 1, 0).crown).toBe(0); expect(finishOf(kill(WP.rifle, 0), 1, 0).crown).toBeGreaterThan(0); const n = [1, 2, 3, 5, 9].map((c) => finishOf(kill(WP.rifle), c, 0).sparks); expect(n[1]!).toBeGreaterThan(n[0]!); expect(n[3]!).toBeGreaterThan(n[2]!); expect(n[4]).toBe(n[3]);
    expect(finishOf(kill(CAUSE.fuel), 9, 3).rings).toBe(3); expect(finishOf(kill(WP.rifle), 1, 3).column).toBe(12);
  });
  it("stays small enough for the weakest setting, and smaller still where less motion is asked for", () => {
    const all = [...WEAPONS.keys(), ...Object.values(CAUSE)].map((w) => finishOf(kill(w, 0), 9, 3)); for (const f of all) expect(f.sparks + f.crown + f.column * 1.6).toBeLessThan(110);
    for (const w of [WP.rifle, WP.shotgun, CAUSE.bolt]) { const f = finishOf(kill(w, 0), 3, 3), c = finishOf(kill(w, 0), 3, 3, true); expect(c.sparks).toBeLessThan(f.sparks / 2); expect(c.column).toBe(0); expect(c.crown).toBeLessThan(f.crown); }
  });
});
