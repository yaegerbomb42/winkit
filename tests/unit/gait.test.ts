import { describe, expect, it } from "vitest";
import { wrapAngle } from "@winkit/shared";
import { Gait, stride, weightShare, type Walk } from "../../client/src/render/gait";

const TICK = 1 / 60, still = (more: Partial<Walk> = {}): Walk => ({ x: 0, z: 0, yaw: 0, hips: 0, size: 1, vx: 0, vz: 0, carryX: 0, carryZ: 0, crouch: 0, limp: false, loose: false, ...more });
const run = (g: Gait, w: Walk, seconds: number, each: (w: Walk) => void = () => undefined): Walk => { let at = w; for (let t = 0; t < seconds; t += TICK) { at = { ...at, x: at.x + (at.vx + at.carryX) * TICK, z: at.z + (at.vz + at.carryZ) * TICK }; g.update(at, TICK); each(at); } return at; };
/** Furthest that a foot moved over the floor in one tick while it carried weight. */
function skating(w: Walk, seconds = 3): number {
  const g = new Gait(); let most = 0, begun = run(g, w, 1), last = g.feet.map((f) => ({ ...f }));
  run(g, begun, seconds, () => { g.feet.forEach((f, i) => { const was = last[i]!; if (f.step < 0 && was.step < 0) most = Math.max(most, Math.hypot(f.x - was.x - w.carryX * TICK, f.z - was.z - w.carryZ * TICK)); }); last = g.feet.map((f) => ({ ...f })); }); return most;
}

describe("feet", () => {
  for (let i = 0; i < 8; i++) for (const [name, speed, crouch] of [["walking", 5.4, 0], ["running", 7.8, 0], ["crouched", 2.9, 1]] as const) it(`stay where they are put, ${name} at ${i * 45} degrees`, () => {
    const a = (i * Math.PI) / 4; expect(skating(still({ vx: Math.sin(a) * speed, vz: -Math.cos(a) * speed, crouch }))).toBeLessThan(0.002);
  });
  it("go along with a floor that moves", () => { expect(skating(still({ vz: -4, carryX: 6 }))).toBeLessThan(0.002); });
  it("take turns, with one of them on the ground at a walk's pace", () => { const g = new Gait(); let both = 0, n = 0; run(g, still({ vz: -1 }), 4, () => { n++; if (g.feet.every((f) => f.step >= 0)) both++; }); expect(both / n).toBeLessThan(0.02); });
  it("come back under the body after a stop, one at a time", () => {
    const g = new Gait(), w = run(g, still({ vz: -5.4 }), 1.3); let both = 0; const landed = run(g, { ...w, vz: 0 }, 0.3), end = run(g, landed, 1.5, () => { if (g.feet.every((f) => f.step >= 0)) both++; });
    expect(both).toBe(0); for (const f of g.feet) { expect(Math.hypot(f.x - end.x, f.z - end.z)).toBeLessThan(0.3); expect(f.lift).toBe(0); }
  });
  it("step round when somebody turns on the spot, and not for a glance", () => {
    const g = new Gait(), w = run(g, still(), 0.5); run(g, { ...w, yaw: 0.15 }, 1); expect(g.feet[0].yaw).toBeCloseTo(0, 1); run(g, { ...w, yaw: 2 }, 1.5); for (const f of g.feet) expect(Math.abs(wrapAngle(f.yaw - 2))).toBeLessThan(0.3);
  });
  it("are under the body at once after a jump across the map", () => { const g = new Gait(); run(g, still(), 0.5); g.update(still({ x: 80, z: -40 }), TICK); for (const f of g.feet) expect(Math.hypot(f.x - 80, f.z + 40)).toBeLessThan(0.3); });
  it("take longer steps and carry weight for less of them the faster it goes", () => { expect(stride(7)).toBeGreaterThan(stride(3)); expect(weightShare(7, 0)).toBeLessThan(weightShare(3, 0)); });
});
