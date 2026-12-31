import { beforeAll, describe, expect, it } from "vitest";
import { MODE, type SimState, type WorldPhysics } from "@winkit/shared";
import { OwnHolds } from "../../client/src/own-holds";
import { flatWorld } from "./helpers";

const DT = 1 / 60;
let w: WorldPhysics; beforeAll(async () => { w = await flatWorld((b) => { b.box(0, 0, -3, 4, 1, 1, "concrete"); }); });
const over = (vz: number): SimState => ({ mode: MODE.mantle, vx: 0, vy: 0, vz, fx: 0, fy: 0, fz: -1.7, modeT: 0.1, mdur: 0.4 }) as SimState;
const run = (h: OwnHolds, s: SimState, z: number, ticks = 60): void => { for (let i = 0; i < ticks; i++) h.update(s, { x: 0, y: 0, z }, w, DT); };

describe("my own hands", () => {
  it("both rest on the edge I climb over slowly", () => {
    const h = new OwnHolds(); run(h, over(-1), -1.7);
    expect(h.left.k).toBeGreaterThan(0.95); expect(h.right.k).toBeGreaterThan(0.95);
    expect(h.left.at.y).toBeCloseTo(1.03, 2); expect(h.left.at.x).toBeLessThan(h.right.at.x);
  });
  it("only the left is used for a low edge at a run, so the gun stays up", () => {
    const h = new OwnHolds(); run(h, over(-6), -1.7);
    expect(h.left.k).toBeGreaterThan(0.95); expect(h.right.k).toBeLessThan(0.01);
  });
  it("let go, and the view levels out, once I am on my feet", () => {
    const h = new OwnHolds(); run(h, over(-1), -1.7); expect(Math.abs(h.roll)).toBeGreaterThan(0.005);
    run(h, { ...over(-1), mode: 0 } as SimState, -3.5);
    expect(h.left.k).toBeLessThan(0.01); expect(h.right.k).toBeLessThan(0.01); expect(Math.abs(h.roll)).toBeLessThan(0.001);
  });
});
