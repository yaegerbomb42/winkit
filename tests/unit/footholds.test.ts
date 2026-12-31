import { beforeAll, describe, expect, it } from "vitest";
import { type Ladder, type WorldPhysics } from "@winkit/shared";
import { edgeAhead, grasp, groundUnder, ladderHere, onRungs, rung, slidingDown } from "../../client/src/footholds";
import { flatWorld } from "./helpers";

const L: Ladder = { x0: -0.5, x1: 0.5, z0: 0, z1: 0.85, y0: 0, y1: 4.1, nx: 0, nz: 1 };
const onRung = (y: number) => Math.abs(((y - 0.3) / 0.4) - Math.round((y - 0.3) / 0.4)) < 1e-6;
let w: WorldPhysics; beforeAll(async () => { w = await flatWorld((b) => { b.box(0, 0, -3, 4, 1, 1, "concrete"); b.wallX(-6, 6, 8, 0, 3.4, 0.28, "concrete", [{ at: 0, w: 1.5, y: 0.95, h: 1.25 }]); }); });

describe("on a ladder", () => {
  it("a limb that holds is exactly on a rung, and stays there while the body rises", () => {
    for (const foot of [false, true]) for (const right of [false, true]) {
      let held = 0, last = NaN; for (let y = 0; y < 3; y += 0.02) { const h = rung(L, y, foot, right); if (h.off < 1e-9) { expect(onRung(h.y)).toBe(true); held++; } if (!Number.isNaN(last)) { expect(h.y).toBeGreaterThanOrEqual(last - 1e-9); expect(h.y - last).toBeLessThan(0.12); } last = h.y; }
      expect(held).toBeGreaterThan(80);
    }
  });
  it("two limbs of a kind never let go together", () => { for (let y = 0; y < 3; y += 0.01) for (const foot of [false, true]) expect(Math.min(rung(L, y, foot, false).off, rung(L, y, foot, true).off)).toBeLessThan(1e-9); });
  it("stays within reach of arms and legs", () => { for (let y = 0; y < 3; y += 0.01) for (const r of [false, true]) { const h = rung(L, y, false, r).y - y, f = rung(L, y, true, r).y - y; expect(h).toBeGreaterThan(1.2); expect(h).toBeLessThan(1.95); expect(f).toBeGreaterThan(0.05); expect(f).toBeLessThan(0.75); } });
  it("finds the ladder and the side of it with the rungs", () => { expect(ladderHere([L], 0, 1, 0.42)).toBe(L); expect(ladderHere([L], 3, 1, 0.42)).toBeNull(); const p = onRungs(L, 0.2, 1, { x: 0, y: 0, z: 0 }); expect(p).toEqual({ x: 0.2, y: 1, z: 0 }); });
  it("tells sliding from climbing down", () => { expect(slidingDown(-4.2)).toBe(0); expect(slidingDown(-8)).toBe(1); });
});
describe("over an edge", () => {
  it("finds the top of a block and the sill of a window", () => {
    const a = edgeAhead(w, 0, 0, -1.7, 0, -1)!; expect(a.y).toBeCloseTo(1, 2); expect(a.z).toBeCloseTo(-2.5, 2);
    const b = edgeAhead(w, 0, 0, 7, 0, 1)!; expect(b.y).toBeCloseTo(0.95, 2); expect(b.z).toBeCloseTo(7.86, 2);
  });
  it("finds none in front of a wall or in the open", () => { expect(edgeAhead(w, 4, 0, 7, 0, 1)).toBeNull(); expect(edgeAhead(w, 0, 0, 2, 0, 1)).toBeNull(); });
  it("holds on until the body has passed", () => { const e = edgeAhead(w, 0, 0, -1.7, 0, -1)!; expect(grasp(e, 0, -1.7)).toBe(1); expect(grasp(e, 0, -3)).toBe(0); });
});
it("feels out steps under a foot", () => { expect(groundUnder(w, 0, 0.8, -3)).toBeCloseTo(0.2, 2); expect(groundUnder(w, 3, 0, 3)).toBeCloseTo(0, 2); expect(groundUnder(w, 3, 5, 3)).toBe(0); });
