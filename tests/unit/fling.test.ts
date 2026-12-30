import { beforeAll, expect, it } from "vitest";
import type { WorldPhysics } from "@winkit/shared";
import { flung, soar } from "../../client/src/render/fling";
import { flatWorld } from "./helpers";

let open: WorldPhysics, walled: WorldPhysics; beforeAll(async () => { open = await flatWorld(); walled = await flatWorld((b) => { b.box(0, 0, -10, 40, 9, 1, "concrete"); }); });
const fly = (w: WorldPhysics, dt = 1 / 60) => { const f = flung(0, -20), at = { x: 0, y: 0, z: 0 }; let t = 0, top = 0, far = 0; while (soar(f, at, dt, w) && t < 9) { t += dt; top = Math.max(top, at.y); far = Math.min(far, at.z); } return { at, t, top, far }; };
it("a body hit by a bumper flies high and far, bounces, and comes to rest on the ground", () => { const r = fly(open); expect(r.top).toBeGreaterThan(2); expect(r.at.z).toBeLessThan(-12); expect(r.at.y).toBeCloseTo(0, 1); expect(r.t).toBeLessThan(4); });
it("does not fly through walls", () => { const r = fly(walled); expect(r.far).toBeGreaterThan(-9.6); expect(r.at.y).toBeCloseTo(0, 1); });
it("ends in the same place at any frame rate, more or less", () => { expect(Math.abs(fly(open, 1 / 30).at.z - fly(open, 1 / 144).at.z)).toBeLessThan(1.5); });
