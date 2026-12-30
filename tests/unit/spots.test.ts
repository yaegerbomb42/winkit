import { beforeAll, describe, expect, it } from "vitest";
import { BODY, WorldPhysics, initPhysics, meridian } from "@winkit/shared";
import { A, ASIDE, ASIDE_TOO, B, FAR, FIELD, HIDDEN, NORTH, SANDBAGS, START, WALL } from "../e2e/spots";
import { loadWorlds, setup } from "./harness";

let phys: WorldPhysics;
beforeAll(async () => { await initPhysics(); await loadWorlds(); phys = new WorldPhysics(meridian()); });
const CHEST = 1.2, FROM = 2.4;
/** Height of the first thing below head height; far below zero where there is nothing. */
const ground = (x: number, z: number): number => { const h = phys.castShot(x, FROM, z, 0, -1, 0, 5); return h ? FROM - h.distance : -Infinity; };
/** Metres of open space to the north. */
const north = (x: number, z: number, y = CHEST): number => { const d = phys.rayDistance(x, y, z, 0, 0, -1, 200); return d < 0 ? Infinity : d; };

describe("the places browser tests put people", () => {
  it.each(Object.entries({ A, B, FAR, START, FIELD, ASIDE, ASIDE_TOO, "WALL 1": WALL[0], "WALL 2": WALL[1], "HIDDEN 1": HIDDEN[0], "HIDDEN 2": HIDDEN[1] }))("%s is free, on level ground", (_, [x, z]) => {
    expect(phys.fits(x, 0.05, z, BODY.standHeight, BODY.radius)).toBe(true); expect(Math.abs(ground(x, z))).toBeLessThan(0.1);
  });
  it("the road is clear from the start to the far end, as wide as a car", () => { for (const side of [-1.5, 0, 1.5]) expect(north(START[0] + side, START[1])).toBeGreaterThan(START[1] - NORTH); });
  it("the field is open for 65 metres", () => { expect(north(...FIELD)).toBeGreaterThan(65); });
  it("the wall is flat, and within reach of a throw", () => {
    const [[x0, z], [x1]] = WALL, far = north(x0, z); expect(far).toBeLessThan(6); for (let x = x0; x <= x1; x++) for (const y of [0.3, CHEST, 1.7]) expect(north(x, z, y)).toBeCloseTo(far, 1);
  });
  it("the sandbags are waist-high, with room before and behind", () => {
    const [x, z] = SANDBAGS; expect(ground(x, z)).toBeGreaterThan(0.8); expect(ground(x, z)).toBeLessThan(1.3); for (const d of [-2.4, 1.5]) expect(phys.fits(x, 0.05, z + d, BODY.standHeight, BODY.radius)).toBe(true);
  });
  it("somebody hidden is not told to the other's browser", () => {
    const g = setup(3, "meridian"); g.live(); const [a, b, c] = g.p; g.place(c!, ...ASIDE); g.place(a!, ...HIDDEN[0]); g.place(b!, ...HIDDEN[1]); g.ticks(120);
    expect((a!.visible.get(b!.id)?.until ?? -1) < g.m.tickNo).toBe(true);
  });
});
