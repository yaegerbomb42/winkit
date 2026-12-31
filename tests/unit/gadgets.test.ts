import { beforeAll, describe, expect, it } from "vitest";
import { CAMERA, CAUSE, HEALTH, LETHAL, TICK_RATE, WEAPONS, WP, smokeAt, stuck, type CameraRow } from "@winkit/shared";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds, 60000);
/** `a` with a camera in the pocket, looking at the wall 2.5 m to the north. */
function thrower() { const g = duel(); g.m.gadgets.give(g.a, LETHAL.camera); g.place(g.a, -30, -30.5, 0); return g; }
const cams = (g: ReturnType<typeof duel>): CameraRow[] => g.m.gadgets.cams;

describe("the sticky camera", () => {
  it("flies, sticks to a wall and looks away from it", () => {
    const g = thrower(); g.m.gadgets.act(1, "throw"); expect(stuck(cams(g)[0]!)).toBe(false); g.ticks(60); const c = cams(g)[0]!;
    expect(stuck(c)).toBe(true); expect(c.nz).toBeCloseTo(1); expect(c.z).toBeCloseTo(-33 + CAMERA.out, 1); expect(g.a.lethal.left).toBe(1); expect(g.of("cam").length).toBeGreaterThanOrEqual(2);
  });
  it("needs a moment between two throws, and runs out", () => { const g = thrower(); for (let i = 0; i < 9; i++) g.m.gadgets.act(1, "throw"); expect(cams(g)).toHaveLength(1); for (let i = 0; i < 5; i++) { g.ticks(TICK_RATE); g.m.gadgets.act(1, "throw"); } expect(cams(g)).toHaveLength(2); });
  it.each([["nonsense"], [null], [7], ["__proto__"], ["constructor"]])("ignores %j", (act) => { const g = thrower(); expect(() => g.m.gadgets.act(1, act)).not.toThrow(); expect(cams(g)).toHaveLength(0); });
  it("can be looked through once it sticks, and left again", () => { const g = thrower(); g.m.gadgets.act(1, "throw"); g.m.gadgets.act(1, "look"); expect(g.a.watch).toBeNull(); g.ticks(60); g.m.gadgets.act(1, "look"); expect(g.a.watch?.id).toBe(cams(g)[0]!.id); g.m.gadgets.act(1, "leave"); expect(g.a.watch).toBeNull(); });
  it("cannot be looked through by anybody else", () => { const g = thrower(); g.m.gadgets.act(1, "throw"); g.ticks(60); g.m.gadgets.act(2, "look"); expect(g.b.watch).toBeNull(); });
  it("blows up whoever stands next to it, to the credit of its owner", () => {
    const g = thrower(); g.m.gadgets.act(1, "throw"); g.ticks(80); g.place(g.a, 10, 10); const c = cams(g)[0]!; g.place(g.b, c.x, c.z + 1); g.b.health = 30; g.ticks(1); g.m.gadgets.act(1, "blow"); g.ticks(2);
    expect(cams(g)).toHaveLength(0); expect(g.of("camGone")[0]).toMatchObject({ boom: true }); expect(g.of("kill")[0]).toMatchObject({ killer: 1, victim: 2, weapon: CAUSE.camera });
  });
  it("breaks when somebody shoots it", () => { const g = thrower(); g.m.gadgets.act(1, "throw"); g.ticks(60); const c = cams(g)[0]!; g.m.gadgets.shot(c.x, c.y, c.z + 5, 0, 0, -1, 5); expect(cams(g)).toHaveLength(0); expect(g.of("camGone")[0]).toMatchObject({ boom: false }); });
  it("goes dark when its owner dies", () => { const g = thrower(); g.m.gadgets.act(1, "throw"); g.ticks(60); g.m.gadgets.act(1, "look"); g.m.gadgets.forget(g.a); expect(cams(g)).toHaveLength(0); expect(g.a.watch).toBeNull(); });
});
describe("smoke", () => {
  const d = WEAPONS[WP.smoker]!.smoke!;
  it("comes out of the smoke machine", () => { const g = duel(WP.smoker); g.ticks(90, () => g.input(g.a, { buttons: 1, ...g.aim(g.a, g.b) })); expect(g.m.gadgets.smoke.length).toBeGreaterThan(0); });
  it("hides what is behind it until it has gone", () => { const g = duel(), see = () => g.m.gadgets.hides(-30, 1.5, -30, -10, 1.5, -30); expect(see()).toBe(false); g.m.gadgets.puff(-20, 0, -30, d); expect(see()).toBe(true); expect(g.m.gadgets.hides(-30, 1.5, 0, -10, 1.5, 0)).toBe(false); g.ticks(d.seconds * TICK_RATE + 2); expect(see()).toBe(false); });
  it("feeds a cloud that is there instead of piling up new ones", () => { const g = duel(); for (let i = 0; i < 9; i++) g.m.gadgets.puff(0, 0, i * 0.05, d); expect(g.m.gadgets.smoke).toHaveLength(1); for (let i = 0; i < 80; i++) g.m.gadgets.puff(i * 4, 0, 0, d); expect(g.m.gadgets.smoke.length).toBeLessThanOrEqual(28); });
  it("is thickest in the middle", () => { const row = { id: 1, x: 0, y: 0, z: 0, radius: 3, until: 9 }; expect(smokeAt([row], 0, 0, 0)).toBe(1); expect(smokeAt([row], 9, 0, 0)).toBe(0); expect(smokeAt([row], 2.5, 0, 0)).toBeLessThan(0.7); });
});
describe("poison", () => {
  const p = WEAPONS[WP.blowdart]!.poison!;
  it("goes on hurting for as long as it says, then stops", () => { const g = duel(WP.blowdart), was = g.b.health; g.m.gadgets.poison(g.a, g.b, WP.blowdart, 0); g.ticks(p.seconds * TICK_RATE + 90); expect(was - g.b.health).toBeCloseTo(p.perSecond * p.seconds, 0); });
  it("counts as a kill for whoever fired", () => { const g = duel(WP.blowdart); g.b.health = 5; g.m.gadgets.poison(g.a, g.b, WP.blowdart, 0); g.ticks(TICK_RATE + 2); expect(g.of("kill")[0]).toMatchObject({ killer: 1, victim: 2, weapon: WP.blowdart }); });
  it("is cured by a field kit", () => { const g = duel(WP.blowdart); g.m.gadgets.poison(g.a, g.b, WP.blowdart, 0); g.m.gadgets.cure(g.b); g.ticks(200); expect(g.b.health).toBe(HEALTH); });
});
describe("the new weapons in a duel", () => {
  it.each([["ninja stars", WP.stars], ["the blowgun", WP.blowdart]])("%s kill somebody a few metres off", (_, w) => { const g = duel(w); for (let i = 0; i < 1500 && !g.of("kill").length; i++) { g.b.sim.vx = 0; g.input(g.a, { buttons: i % 2, ...g.aim(g.a, g.b) }); g.m.tick(); } expect(g.of("kill")[0]).toMatchObject({ killer: 1, victim: 2, weapon: w }); });
});
