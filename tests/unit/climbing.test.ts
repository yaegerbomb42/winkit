import { beforeAll, describe, expect, it } from "vitest";
import { BTN, EV, MODE, MOVE, WorldPhysics, type MapBuilder, type SimState } from "@winkit/shared";
import { rungs } from "../../shared/src/map/shapes";
import { at, flatWorld, run, speed } from "./helpers";

const ROOF = 4, SILL = 0.95, OUT = Math.PI; // A roof north of z = 0 with a ladder up its south side; somebody on it looks south
let house: WorldPhysics, windowed: WorldPhysics, stairs: WorldPhysics;
beforeAll(async () => {
  house = await flatWorld((b: MapBuilder) => { b.span(-5, 5, 0, ROOF, -8, 0, "concrete"); rungs(b, 0, 0.05, 0, ROOF, 0, 1); });
  windowed = await flatWorld((b: MapBuilder) => b.wallX(-6, 6, 0, 0, 3.4, 0.28, "concrete", [{ at: 0, w: 1.5, y: SILL, h: 1.25 }]));
  stairs = await flatWorld((b: MapBuilder) => b.stairsZ(0, -5, -1, 1, 0, 3.4, "concrete"));
});
/** Every tick's place, so that jerks can be found. */
function track(s: SimState, w: WorldPhysics, ticks: number, c: Parameters<typeof run>[3]): SimState[] { const all: SimState[] = []; run(s, w, ticks, c, () => all.push({ ...s })); return all; }

describe("ladders", () => {
  it("are left at the top by climbing over the edge, without a hop above the roof", () => {
    const s = at(0, 0.6), way = track(s, house, 150, { my: 1 });
    expect(s.y).toBeCloseTo(ROOF, 1); expect(s.z).toBeLessThan(-0.35); expect(s.grounded).toBe(1);
    expect(Math.max(...way.map((p) => p.y))).toBeLessThan(ROOF + 0.05);
    for (let i = 1; i < way.length; i++) expect(Math.hypot(way[i]!.x - way[i - 1]!.x, way[i]!.y - way[i - 1]!.y, way[i]!.z - way[i - 1]!.z), `tick ${i}`).toBeLessThan(0.16);
  });
  it("can be walked onto from the roof, and are climbed down while the key stays down", () => {
    const s = at(0, -1.5, ROOF); let on = 0, fastest = 0; run(s, house, 150, { my: 1, yaw: OUT }, () => { if (s.mode === MODE.climb) { on++; fastest = Math.min(fastest, s.vy); } });
    expect(on).toBeGreaterThan(30); expect(s.y).toBeCloseTo(0, 1); expect(fastest).toBeGreaterThan(-MOVE.climb - 0.1);
  });
  it("do not catch somebody who sprints or jumps off the roof", () => {
    for (const buttons of [BTN.sprint, BTN.jump]) { const s = at(0, -2, ROOF); let on = 0; run(s, house, 90, { my: 1, yaw: OUT, buttons }, () => { on += Number(s.mode === MODE.climb); }); expect(on).toBe(0); expect(s.z).toBeGreaterThan(1.5); }
  });
  it("are slid down with crouch, faster than climbed", () => {
    const s = at(0, 0.6); run(s, house, 40, { my: 1 }); const from = s.y; run(s, house, 10, { buttons: BTN.crouch }); expect(from - s.y).toBeGreaterThan(MOVE.climb * 10 / 60 * 1.2); run(s, house, 60, { buttons: BTN.crouch }); expect(s.y).toBeCloseTo(0, 1);
  });
  it("take a moment to get going and to stop", () => { const s = at(0, 0.6); run(s, house, 2, { my: 1 }); expect(s.vy).toBeGreaterThan(0); expect(s.vy).toBeLessThan(MOVE.climb); });
});

describe("through a window", () => {
  /** Runs at the window from `from` metres, `off` its middle, at an angle; whether they came out on the other side. */
  function through(yaw: number, from: number, off: number, buttons: number): SimState {
    const s = at(off + Math.tan(yaw) * from, from); for (let i = 0; i < 100 && s.z > -0.8; i++) run(s, windowed, 1, { my: 1, yaw, buttons: buttons | (s.z < 1.5 ? BTN.jump : 0) }); return s;
  }
  it.each([0, 0.35, 0.7])("works at an angle of %d radians, from near and far", (yaw) => {
    for (const buttons of [0, BTN.sprint]) for (const from of [0.6, 1.2, 2, 4]) for (const off of [-0.25, 0, 0.25]) expect(through(yaw, from, off, buttons).z, `${from} m, ${off} off, ${buttons}`).toBeLessThan(-0.7);
  });
  it("keeps the speed somebody came with", () => {
    const s = at(0, 4), way: number[] = []; let last = s.z; run(s, windowed, 60, { my: 1, buttons: BTN.sprint | BTN.jump }, () => { if (s.mode === MODE.mantle) way.push((last - s.z) * 60); last = s.z; });
    expect(way.length).toBeGreaterThan(5); expect(Math.min(...way)).toBeGreaterThan(3); expect(speed(s)).toBeGreaterThan(5);
  });
  it("is no way through a wall beside it", () => { const s = at(2.5, 1); expect(run(s, windowed, 90, { my: 1, buttons: BTN.jump }) & EV.mantle).toBe(0); expect(s.z).toBeGreaterThan(0.4); });
});

describe("stairs", () => {
  it("are solid from the side", () => { const s = at(4, -4); run(s, stairs, 90, { my: 1, yaw: Math.PI / 2 }); expect(s.x).toBeGreaterThan(1.25); });
  it("carry somebody up and down at an even speed", () => {
    const s = at(0, 1); const up = track(s, stairs, 60, { my: 1, buttons: BTN.sprint }); expect(up.at(-1)!.y).toBeGreaterThan(3);
    for (let i = 20; i < 40; i++) expect(up[i]!.grounded, `tick ${i}`).toBe(1); expect(speed(up[30]!)).toBeCloseTo(MOVE.sprint, 0);
  });
});
