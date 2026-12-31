import { beforeAll, expect, it } from "vitest";
import { BTN, DRONE, RIG, ST, createSim, type RigRow } from "@winkit/shared";
import { Pilot, batteryOf, bearing } from "../../client/src/pilot";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
const LAG = 6;
/** The server's rows reach the pilot some ticks late. */
const flight = (ticks: number) => {
  const g = duel(); g.place(g.a, 0, 0); g.place(g.b, 40, 40); g.a.earned = [ST.drone]; g.m.streaks.callIn(1); const p = new Pilot(() => g.m.phys), late: RigRow[][] = []; let worst = 0;
  for (let i = 0; i < ticks; i++) {
    const c = { buttons: i % 90 < 40 ? BTN.jump : 0, mx: Math.sin(i / 20), my: 1, yaw: i / 60, pitch: 0.1 }; if (p.id) p.step(c, g.a.sim); g.input(g.a, c); g.ticks(1); const rows = g.of("rigs").at(-1) as RigRow[] | undefined; if (rows) late.push(rows); g.sent.length = 0;
    if (late.length > LAG / 4) p.hear(late.shift()!, 1); const d = g.m.streaks.rigs.list[0]; if (p.id && d && i > 60) worst = Math.max(worst, Math.hypot(p.cur.x - d.x, p.cur.y - d.y, p.cur.z - d.z));
  }
  return { p, worst };
};
it("flies here as it does on the server, though word of it comes late", () => { const { p, worst } = flight(400); expect(p.id).toBeGreaterThan(0); expect(worst).toBeLessThan(2.5); });
it("knows when the drone is gone", () => { const { p } = flight(60); p.hear([], 1); expect(p.id).toBe(0); });
it("takes no notice of other people's drones", () => { const p = new Pilot(() => null as never); p.hear([[RIG.drone, 5, 9, 0, 0, 0, 0, 0, 100, 0]], 1); expect(p.id).toBe(0); });
it("tells which way a danger lies, how full the battery is and how weak the signal", () => {
  const o = { x: 0, y: 0, z: 0 }; expect(bearing(o, 0, { x: 0, z: -5 })).toBeCloseTo(0); expect(bearing(o, 0, { x: 5, z: 0 })).toBeCloseTo(Math.PI / 2); const s = createSim(); s.droneT = DRONE.life; expect(batteryOf(s)).toBeGreaterThan(0.99); s.droneT = 0; expect(batteryOf(s)).toBe(0);
  expect(Pilot.noise(o, { x: 10, y: 0, z: 0 })).toBe(0); expect(Pilot.noise(o, { x: DRONE.reach, y: 0, z: 0 })).toBeCloseTo(1);
});
