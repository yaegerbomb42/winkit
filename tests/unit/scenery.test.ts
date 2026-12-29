import { beforeAll, describe, expect, it } from "vitest";
import { CAUSE, FUEL, HEALTH, SKIES, TICK_RATE, WP, drumAt, eyePosition, meridian } from "@winkit/shared";
import { AWARDS_SHOWN, awardsOf, emptyTally } from "../../server/src/game/awards";

import { ARENA, duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);
const DRUM = ARENA.fuel[0]!, PAIR = ARENA.fuel[1]!, BELL = ARENA.bell!;
type Duel = ReturnType<typeof duel>;
const at = (g: Duel, x: number, y: number, z: number) => { const e = eyePosition(g.a.sim); return { yaw: Math.atan2(-(x - e.x), -(z - e.z)), pitch: Math.atan2(y - e.y, Math.hypot(x - e.x, z - e.z)) }; };
const shoot = (g: Duel, t: { x: number; y: number; z: number }) => { const aim = at(g, t.x, t.y, t.z); Object.assign(g.a.sim, aim); g.a.sim.ads = 1; g.input(g.a, { ...aim, buttons: 1 }); g.ticks(1); };
/** Shooter ten metres south of the first drum, in the open. */
const range = (weapon: number = WP.marksman): Duel => { const g = duel(weapon); g.place(g.a, DRUM.x, DRUM.z + 10); g.place(g.b, 40, 0); return g; };

describe("fuel drums", () => {
  it("are found by the point a bullet struck", () => {
    expect(drumAt(ARENA, DRUM.x + FUEL.r, DRUM.y + 0.4, DRUM.z)).toBe(0); expect(drumAt(ARENA, DRUM.x + 1.2, DRUM.y + 0.4, DRUM.z)).toBe(-1); expect(drumAt(ARENA, DRUM.x, DRUM.y + 2, DRUM.z)).toBe(-1);
  });
  it("a shot sets one off, whoever stands by is hurt, and it is told to everybody once", () => {
    const g = range(); g.place(g.b, DRUM.x + 2, DRUM.z); shoot(g, { ...DRUM, y: DRUM.y + 0.5 });
    expect(g.of("fuel")).toContainEqual({ i: 0, on: false }); expect(g.b.health).toBeLessThan(HEALTH); expect(g.m.scenery.spent()).toContain(0);
    g.ticks(90, () => g.input(g.a, {})); const n = g.of("fuel").length; shoot(g, { ...DRUM, y: DRUM.y + 0.5 }); g.ticks(30); expect(g.of("fuel")).toHaveLength(n);
  });
  it("a kill with one counts for whoever shot it", () => {
    const g = range(); g.place(g.b, DRUM.x + 1.2, DRUM.z); g.b.health = 20; shoot(g, { ...DRUM, y: DRUM.y + 0.5 });
    expect(g.of("kill")).toEqual([expect.objectContaining({ killer: g.a.id, victim: g.b.id, weapon: CAUSE.fuel })]);
  });
  it("one takes the next with it a moment later", () => {
    const g = range(); expect(Math.hypot(PAIR.x - DRUM.x, PAIR.z - DRUM.z)).toBeLessThan(FUEL.chain); shoot(g, { ...DRUM, y: DRUM.y + 0.5 });
    expect(g.m.scenery.spent()).toEqual([0]); g.ticks(Math.ceil(FUEL.fuse * TICK_RATE) + 1); expect([...g.m.scenery.spent()].sort()).toEqual([0, 1]);
  });
  it("never finishes the one who shot it", () => { const g = range(); g.place(g.a, DRUM.x, DRUM.z + 1.6); g.a.health = 5; shoot(g, { ...DRUM, y: DRUM.y + 0.5 }); g.ticks(30); expect(g.a.alive).toBe(true); });
  it("are whole again when the next match starts", () => {
    const g = range(); shoot(g, { ...DRUM, y: DRUM.y + 0.5 }); g.sent.length = 0; g.m["beginCountdown"](); expect(g.m.scenery.spent()).toEqual([]); expect(g.of("fuel")).toContainEqual({ i: 0, on: true });
  });
  it("stand all over the real map, in the open, away from where people start", () => {
    const map = meridian(); expect(map.fuel.length).toBeGreaterThan(20);
    for (const f of map.fuel) for (const s of map.spawns) expect(Math.hypot(f.x - s.x, f.z - s.z)).toBeGreaterThan(FUEL.radius);
  });
});

describe("the church bell", () => {
  it("rings for everybody when hit, but not for every bullet of a burst", () => {
    const g = duel(WP.marksman); g.place(g.b, 40, 0); g.place(g.a, BELL.x, BELL.z + 12); shoot(g, BELL); expect(g.sent.filter((s) => s.type === "bell")).toEqual([{ to: null, type: "bell", msg: {} }]);
    g.m.scenery.struck(g.a, BELL.x, BELL.y, BELL.z); expect(g.of("bell")).toHaveLength(1); g.ticks(TICK_RATE * 2); g.m.scenery.struck(g.a, BELL.x, BELL.y, BELL.z); expect(g.of("bell")).toHaveLength(2);
  });
  it("hangs in the tower of the real map", () => { expect(meridian().bell).not.toBeNull(); });
});

describe("awards", () => {
  const who = (id: number, p: Partial<ReturnType<typeof emptyTally>> & { kills?: number; headshots?: number; place?: number } = {}) => ({ id, name: `P${id}`, bot: false, kills: p.kills ?? 0, headshots: p.headshots ?? 0, place: p.place ?? id + 9, tally: { ...emptyTally(), ...p } });
  it("go to whoever did most of something, one each, and never for nothing", () => {
    expect(awardsOf([who(1), who(2), who(3)])).toEqual([]);
    const got = awardsOf([who(1, { longest: 80, dealt: 900, ran: 900, kills: 3 }), who(2, { dealt: 500, ran: 700 }), who(3, { taken: 250, crates: 2 })]);
    expect(new Set(got.map((a) => a.id)).size).toBe(got.length); expect(got.find((a) => a.id === 1)).toBeDefined(); expect(got.length).toBeLessThanOrEqual(AWARDS_SHOWN);
  });
  it("come with the end of a match, counted from what really happened in it", () => {
    const g = duel(); g.m.harm(g.a, g.b, 0, 500); g.m.harm(g.a, g.c, 0, 500); g.ticks(1); const end = g.of("end")[0]; expect(end.awards.length).toBeGreaterThan(0); expect(end.awards[0]).toEqual({ id: expect.any(Number), title: expect.any(String), detail: expect.any(String) });
  });
});

describe("a new match", () => {
  it("has a sky of its own, and the last winner wears the crown", () => {
    const g = duel(); expect(g.m.champion).toBe(0); g.m.harm(g.a, g.b, 0, 500); g.m.harm(g.a, g.c, 0, 500); expect(g.m.champion).toBe(g.a.id);
    const was = g.m.sky; g.m["beginCountdown"](); expect(g.m.sky).not.toBe(was); expect(g.m.sky).toBeLessThan(SKIES); expect(g.m.champion).toBe(g.a.id); g.m.leave(g.a.id); expect(g.m.champion).toBe(0);
  });
  it("starts everybody's tally from nothing", () => { const g = setup(2); g.live(); g.p[0]!.tally.dealt = 50; g.m["beginCountdown"](); expect(g.p[0]!.tally).toEqual(emptyTally()); });
});
