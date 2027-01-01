import { beforeAll, describe, expect, it } from "vitest";
import { BTN, EV, MODE, MOVE, type MapBuilder, type SimState, type WorldPhysics } from "@winkit/shared";
import { at, flatWorld, run, speed } from "./helpers";

const WALL = (b: MapBuilder) => b.span(-10, 10, 0, 9, -1, -0.7, "brick");
const ALLEY = (b: MapBuilder) => { b.span(-10, 10, 0, 12, -1, -0.7, "brick"); b.span(-10, 10, 0, 12, 1.3, 1.6, "brick"); };
/** Jumps, then presses jump again after `wait` ticks. Returns the events of that second press. */
function kick(s: SimState, w: WorldPhysics, wait = 18, c = { my: 0, mx: 0, yaw: 0 }): number { run(s, w, 1, { ...c, buttons: BTN.jump }); run(s, w, wait, c); return run(s, w, 1, { ...c, buttons: BTN.jump }); }

describe("jumping off a wall", () => {
  let wall: WorldPhysics, alley: WorldPhysics; beforeAll(async () => { wall = await flatWorld(WALL); alley = await flatWorld(ALLEY); });
  it("pushes up and away from it", () => {
    const s = at(0, -0.3), ev = kick(s, wall); expect(ev & EV.kick).toBeTruthy(); expect(s.vy).toBeGreaterThan(4); expect(s.vz).toBeGreaterThan(3);
  });
  it("needs a wall within reach, and a jump that is well under way", () => {
    expect(kick(at(0, 4), wall) & EV.kick).toBe(0); expect(kick(at(0, -0.3), wall, 2) & EV.kick).toBe(0);
  });
  it("is no way up a single wall", () => {
    const s = at(0, -0.3); let kicks = 0, top = 0; run(s, wall, 1, { my: 1, buttons: BTN.jump });
    for (let i = 0; i < 300; i++) { run(s, wall, 1, { my: 1, buttons: i % 2 ? BTN.jump : 0 }, (o) => { if (o.ev & EV.kick) kicks++; }); top = Math.max(top, s.y); }
    expect(kicks).toBeGreaterThan(0); expect(top).toBeLessThan(2);
  });
  it("goes from side to side between two walls, but not for ever", () => {
    const s = at(0, -0.3); let kicks = 0, top = 0; run(s, alley, 1, { buttons: BTN.jump });
    for (let i = 0; i < 110; i++) { run(s, alley, 1, { buttons: i % 2 ? BTN.jump : 0 }, (o) => { if (o.ev & EV.kick) kicks++; }); top = Math.max(top, s.y); if (s.grounded) break; }
    expect(kicks).toBe(3); expect(top).toBeGreaterThan(1.8); expect(top).toBeLessThan(4.5);
  });
  it("keeps the way along the wall and never makes anybody faster than a run", () => {
    const s = at(-6, -0.3), c = { my: 1, mx: 0, yaw: -Math.PI / 2 }; run(s, wall, 30, { ...c, buttons: BTN.sprint }); const was = speed(s);
    expect(kick(s, wall, 18, c) & EV.kick).toBeTruthy(); expect(s.vx).toBeGreaterThan(4); expect(speed(s)).toBeLessThanOrEqual(Math.max(was, MOVE.sprint) + 0.01);
  });
});

describe("stairs", () => {
  const stairs = (b: MapBuilder) => { b.stairsZ(0, -5, -1.5, 1.5, 0, 3.25, "wood"); b.span(-3, 3, 3.05, 3.25, -15, -5, "wood"); };
  it("are run up without a single thump of landing", async () => {
    const w = await flatWorld(stairs), s = at(0, 6); const ev = run(s, w, 110, { my: 1, buttons: BTN.sprint }); expect(s.y).toBeCloseTo(3.25, 1); expect(ev & EV.land).toBe(0);
  });
  it("slid down keep a slide going, and slid up end it sooner than the flat does", async () => {
    const w = await flatWorld((b) => { b.stairsZ(0, -12, -2, 2, 0, 6, "wood"); b.span(-3, 3, 5.8, 6, -30, -12, "wood"); }), flat = await flatWorld();
    const slide = (world: WorldPhysics, z: number, y: number, yaw: number) => { const s = at(0, z, y); run(s, world, 34, { my: 1, yaw, buttons: BTN.sprint }); run(s, world, 1, { yaw, buttons: BTN.crouch }); let n = 0, top = 0; while (s.mode === MODE.slide && n < 300) { run(s, world, 1, { yaw, buttons: BTN.crouch }); n++; top = Math.max(top, speed(s)); } return { n, top }; };
    const level = slide(flat, 20, 0, 0), down = slide(w, -16, 6, Math.PI), up = slide(w, 4.4, 0, 0);
    expect(down.n).toBeGreaterThan(level.n + 10); expect(up.n).toBeLessThan(level.n - 5); expect(down.top).toBeLessThanOrEqual(MOVE.slideMax + 0.1);
  });
});

describe("windows", () => {
  it("are gone through at a run with jump simply held down", async () => {
    for (const sill of [0.9, 1.1]) {
      const w = await flatWorld((b) => b.wallX(-4, 4, 0, 0, 3, 0.3, "brick", [{ at: 0, w: 1.6, y: sill, h: 1.2 }]));
      for (const from of [2, 3, 4, 5, 6, 7]) { const s = at(0.2, from); run(s, w, 110, { my: 1, buttons: BTN.sprint | BTN.jump }); expect(s.z, `sill ${sill} from ${from}`).toBeLessThan(-1); }
    }
  });
});
