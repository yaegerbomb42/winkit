import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CABIN, EV, MODE, PLANES, WorldPhysics, aloft, board, cabinFloor, createFlight, createSim, flightTime, initPhysics, meridian, planeAt, sameCabin, tipping, type Command, type SimState } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { readSnapshot } from "@winkit/shared";
import { cmd, run } from "./helpers";

const map = meridian(), ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1); let w: WorldPhysics;
beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
const aboard = (seat = 0) => { const f = createFlight(map, 3, 0, ids(50)), c = f.courses[0]!, s = createSim(); board(s, c, seat); return { s, c }; };
/** Where somebody stands, measured from the middle of the cabin floor `t` seconds into the flight. */
const inside = (s: SimState, c: ReturnType<typeof aboard>["c"]) => { const p = planeAt(c, flightTime(c) - s.modeT), x = s.x - p.x, z = s.z - p.z; return { right: -x * c.dz + z * c.dx, fore: x * c.dx + z * c.dz, up: s.y - p.y }; };
const go = (s: SimState, ticks: number, c: Partial<Command>) => run(s, w, ticks, c);

describe("walking about in the plane", () => {
  it("stands still in the cabin while the plane flies", () => { const { s, c } = aboard(3), was = inside(s, c); go(s, 120, {}); const now = inside(s, c); expect(now.right).toBeCloseTo(was.right, 2); expect(now.fore).toBeCloseTo(was.fore, 2); expect(now.up).toBeCloseTo(0, 3); expect(s.grounded).toBe(1); });
  it("walks forward to the cockpit and no further, whichever way the plane flies", () => { const { s, c } = aboard(4); go(s, 240, { my: 1, yaw: c.yaw }); expect(inside(s, c).fore).toBeCloseTo(CABIN.front, 1); expect(s.mode).toBe(MODE.seat); });
  it("is stopped by the walls", () => { const { s, c } = aboard(4); go(s, 120, { mx: 1, yaw: c.yaw }); expect(inside(s, c).right).toBeCloseTo(CABIN.half, 2); go(s, 160, { mx: -1, yaw: c.yaw }); expect(inside(s, c).right).toBeCloseTo(-CABIN.half, 2); });
  it("runs faster than it walks", () => { const far = (buttons: number) => { const { s, c } = aboard(8), was = inside(s, c).fore; go(s, 50, { my: 1, yaw: c.yaw, buttons }); return inside(s, c).fore - was; }; expect(far(BTN.sprint)).toBeGreaterThan(far(0) * 1.25); });
  it("Jump is a hop that comes down on the same floor", () => { const { s, c } = aboard(4); let top = 0; run(s, w, 1, { buttons: BTN.jump }); for (let i = 0; i < 60; i++) { run(s, w, 1, {}); top = Math.max(top, inside(s, c).up); } expect(top).toBeGreaterThan(0.3); expect(top).toBeLessThan(0.65); expect(s.mode).toBe(MODE.seat); expect(inside(s, c).up).toBeCloseTo(0, 3); });
});

describe("leaving the plane", () => {
  const back = (s: SimState, c: ReturnType<typeof aboard>["c"], ticks: number, buttons = 0) => go(s, ticks, { my: 1, yaw: c.yaw + Math.PI, buttons });
  it("goes down the ramp and off its end", () => { const { s, c } = aboard(8); let low = 0, ev = 0; for (let i = 0; i < 400 && !(ev & EV.bail); i++) { ev |= back(s, c, 1); if (s.mode === MODE.seat) low = Math.min(low, inside(s, c).up); } expect(ev & EV.bail).toBeTruthy(); expect(low).toBeLessThan(-0.9); expect(s.mode).toBe(MODE.dive); expect(inside({ ...s, modeT: s.modeT } as SimState, c)).toBeDefined(); });
  it("keeps the speed of the plane and of the run", () => { const { s, c } = aboard(8); while (s.mode === MODE.seat) back(s, c, 1, BTN.sprint); const along = s.vx * c.dx + s.vz * c.dz; expect(along).toBeLessThan(PLANES.speed - 3); expect(along).toBeGreaterThan(PLANES.speed - 9); });
  it("leaves nothing of the cabin behind in the state", () => { const { s, c } = aboard(8); while (s.mode === MODE.seat) back(s, c, 1); for (const k of ["fx", "fy", "fz", "tx", "ty", "tz"] as const) expect(s[k], k).toBe(0); });
  it("takes a few seconds from the front seat at most", () => { const { s, c } = aboard(0); let n = 0; while (s.mode === MODE.seat && n < 999) { back(s, c, 1); n++; } expect(n / 60).toBeLessThan(3.6); });
  it("tips whoever stays out of the back at the edge, even if they run uphill", () => {
    for (const buttons of [0, BTN.sprint]) { const { s, c } = aboard(0); let fore = 0; for (let i = 0; i < flightTime(c) * 60 + 5 && s.mode === MODE.seat; i++) { fore = inside(s, c).fore; run(s, w, 1, { my: buttons ? 1 : 0, yaw: c.yaw, buttons }); } expect(s.mode).toBe(MODE.dive); expect(fore).toBeLessThan(CABIN.sill); }
  });
});

describe("the shape of the cabin", () => {
  it("has a level floor and a ramp that falls away", () => { expect(cabinFloor(3)).toBe(0); expect(cabinFloor(CABIN.sill)).toBeCloseTo(0, 5); expect(cabinFloor(CABIN.end)).toBeLessThan(-1.2); });
  it("tips up smoothly before the edge and levels out after it", () => { expect(tipping(20)).toBe(0); expect(tipping(0)).toBeGreaterThan(0.2); expect(tipping(-9)).toBeCloseTo(0, 2); let was = tipping(6); for (let t = 6; t > -9; t -= 1 / 60) { const now = tipping(t); expect(Math.abs(now - was)).toBeLessThan(0.02); was = now; } });
});

it("people in one plane see each other, and nobody else in the planes", () => {
  const m = new Match({ isPrivate: true, seed: 5, drop: true }, w, { send: () => {} }); for (const id of ids(20)) m.join(id, `P${id}`); m.applySettings(1, { timeLimit: 300 }); m.requestStart(1); while (m.phase !== "live") m.tick();
  const mine = m.flight!.seats.find((l) => l.includes(1))!, me = m.players.get(1)!, seen = () => readSnapshot(m.snapshot(1)).entities.map((e) => e.id).sort((a, b) => a - b);
  expect(seen()).toEqual(mine.filter((i) => i !== 1).sort((a, b) => a - b)); for (const [id, p] of m.players) expect(sameCabin(me.sim, p.sim), `${id}`).toBe(mine.includes(id));
  let seq = 1; while (me.sim.mode === MODE.seat) { m.command(1, cmd({ seq: seq++, my: 1, yaw: m.flight!.courses[m.flight!.seats.indexOf(mine)]!.yaw + Math.PI })); m.tick(); } expect(aloft(me.sim)).toBe(true); expect(seen()).toEqual([]);
});
