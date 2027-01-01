import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CAUSE, CRASH, RIDE, VEHICLES, collide, hullOf, readEntity, readSnapshot, Reader, Writer, writeEntity, FL, type Hull, rideFlags, rideOf } from "@winkit/shared";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
const hull = (kind: number, o: Partial<Hull>): Hull => ({ ...hullOf(kind, { x: 0, z: 0, vx: 0, vz: 0, yaw: 0, spin: 0 }), ...o });
const after = (h: Hull, p: { dvx: number; dvz: number; dspin: number }) => ({ vx: h.vx + p.dvx, vz: h.vz + p.dvz, spin: h.spin + p.dspin });

describe("two vehicles meeting", () => {
  it("nothing happens apart, or while they part", () => {
    expect(collide(hull(RIDE.car, {}), hull(RIDE.car, { x: 9 }))).toBeNull(); expect(collide(hull(RIDE.car, { vx: -5 }), hull(RIDE.car, { x: 1.7, vx: 5 }))?.hit).toBe(0);
  });
  it("keeps the momentum, loses some of the energy, and leaves both going apart", () => {
    const a = hull(RIDE.car, { vz: -25 }), b = hull(RIDE.atv, { z: -2.5, vz: 6, yaw: 0.4 }), c = collide(a, b)!, p = after(a, c.a), q = after(b, c.b); expect(c.hit).toBeGreaterThan(25);
    expect(a.mass * p.vz + b.mass * q.vz).toBeCloseTo(a.mass * a.vz + b.mass * b.vz, 4); const energy = (h: Hull, v: { vx: number; vz: number }) => h.mass * (v.vx ** 2 + v.vz ** 2) / 2; expect(energy(a, p) + energy(b, q)).toBeLessThan(energy(a, a) + energy(b, b));
    expect((q.vx - p.vx) * c.nx + (q.vz - p.vz) * c.nz).toBeGreaterThan(0);
  });
  it("the light one flies and the heavy one hardly notices", () => { const a = hull(RIDE.car, { vz: -20 }), b = hull(RIDE.atv, { z: -2.4 }), c = collide(a, b)!; expect(Math.abs(c.b.dvz)).toBeGreaterThan(Math.abs(c.a.dvz) * 2.5); expect(Math.abs(c.b.dvz)).toBeGreaterThan(18); });
  it("a blow to the tail spins it, a blow to the middle does not", () => {
    const spin = (z: number) => { const a = hull(RIDE.car, { x: -2, z, vx: 18, yaw: -Math.PI / 2 }), b = hull(RIDE.car, {}); return collide(a, b)!.b.dspin; };
    expect(Math.abs(spin(0))).toBeLessThan(0.3); expect(Math.abs(spin(1.3))).toBeGreaterThan(1.5); expect(Math.sign(spin(1.3))).toBe(-Math.sign(spin(-1.3)));
  });
});

type Duel = ReturnType<typeof duel>;
/** Ada in a vehicle at (0, 10) heading north at a speed, and something parked in the way. */
const scene = (kind: number, speed: number, parked: readonly { kind: number; x: number; z: number; yaw?: number }[] = []): Duel => {
  const g = duel(); g.place(g.a, 0, 10); g.place(g.b, 30, 30); g.ticks(1); Object.assign(g.a.sim, { ride: kind, rideYaw: 0, vz: -speed, vx: 0 }); g.m.streaks.parked = parked.map((v, i) => ({ id: 900 + i, y: 0, yaw: 0, ...v })); return g;
};
const go = (g: Duel, n: number, each = () => {}) => g.ticks(n, () => { g.input(g.a, {}); g.input(g.b, {}); each(); });

describe("crashes in a match", () => {
  it("a parked vehicle is shoved away, comes to rest, and everybody is told", () => {
    const g = scene(RIDE.car, 24, [{ kind: RIDE.atv, x: 0.3, z: 4 }]); let high = 0; go(g, 40, () => { high = Math.max(high, g.m.streaks.parked[0]!.y); }); const v = () => g.m.streaks.parked[0]!; expect(v().z).toBeLessThan(-3); expect(high).toBeGreaterThan(0.4); expect(g.of("crash").length).toBeGreaterThan(0); expect(g.of("roll").length).toBeGreaterThan(3);
    go(g, 700); const { x, z } = v(), sent = g.of("roll").length; go(g, 60); expect(v()).toMatchObject({ x, z }); expect(g.of("roll").length).toBe(sent);
    const last = (g.of("roll").at(-1) as number[][]).find((r) => r[0] === 900)!; expect(last[1]).toBeCloseTo(x, 1); expect(last[3]).toBeCloseTo(z, 1);
  });
  it("one shoves the next", () => { const g = scene(RIDE.car, 28, [{ kind: RIDE.atv, x: 0, z: 5 }, { kind: RIDE.atv, x: 0, z: 0 }]); go(g, 80); expect(g.m.streaks.parked[1]!.z).toBeLessThan(-1); });
  it("two drivers head-on are both hurt and thrown out, and the vehicles roll on without them", () => {
    const g = scene(RIDE.atv, 18); g.place(g.b, 0.2, 2); Object.assign(g.b.sim, { ride: RIDE.atv, rideYaw: Math.PI, vz: 18 }); let up = 0; go(g, 30, () => { up = Math.max(up, g.a.sim.vy); }); expect(g.a.health).toBeLessThan(100); expect(g.b.health).toBeLessThan(100); expect(g.a.sim.ride).toBe(0); expect(g.b.sim.ride).toBe(0); expect(up).toBeGreaterThan(5); expect(g.m.streaks.parked).toHaveLength(2);
  });
  it("a driver hit from the side is in a crash, not run over like somebody on foot", () => {
    const g = scene(RIDE.atv, 14); g.place(g.b, 1, 6); Object.assign(g.a.sim, { rideYaw: -Math.PI / 2, x: -3, z: 6, vx: 19, vz: 0 }); Object.assign(g.b.sim, { ride: RIDE.atv, rideYaw: 0 }); g.a.sim.rideYaw = 0; go(g, 60); expect(g.b.alive).toBe(true); expect(g.b.health).toBeLessThan(100); expect(g.b.health).toBeGreaterThan(75);
  });
  it("a tap throws nobody out and hurts nobody", () => { const g = scene(RIDE.car, 4, [{ kind: RIDE.car, x: 0, z: 5 }]); go(g, 60); expect(g.a.sim.ride).toBe(RIDE.car); expect(g.a.health).toBe(100); });
  it("jumping out at speed leaves it rolling, and it runs people over on your account", () => {
    const g = scene(RIDE.car, 26); g.place(g.b, 0, -6); g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim.ride).toBe(0); expect(Math.hypot(g.a.sim.vx, g.a.sim.vz)).toBeGreaterThan(5); go(g, 60); expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, victim: 2, weapon: CAUSE.roadkill });
  });
  it("nobody can get into one that is still flying past", () => { const g = scene(RIDE.car, 26); g.input(g.a, { buttons: BTN.use }); g.ticks(1); const v = g.m.streaks.parked[0]!; g.place(g.b, v.x + 1, v.z - 0.4); g.input(g.b, { buttons: BTN.use }); g.ticks(1); expect(g.b.sim.ride).toBe(0); });
  it("an explosion throws vehicles about", () => { const g = scene(RIDE.none, 0, [{ kind: RIDE.car, x: 0, z: 4 }]); g.m.burst(1, 1.5, 0.8, 5); let high = 0; go(g, 40, () => { high = Math.max(high, g.m.streaks.parked[0]!.y); }); expect(high).toBeGreaterThan(0.5); expect(Math.hypot(g.m.streaks.parked[0]!.x, g.m.streaks.parked[0]!.z - 4)).toBeGreaterThan(1); });
  it("one that runs into a drum of fuel sets it off, on the driver's account", () => {
    const g = scene(RIDE.car, 20), was = g.m.phys.map.fuel; g.m.phys.map.fuel = [{ x: 0, y: 0, z: 3 }]; go(g, 60); g.m.phys.map.fuel = was; expect(g.of("fuel")[0]).toMatchObject({ i: 0, on: false }); expect(g.a.tally.drums).toBe(1);
  });
  it("whoever jumps out is not run over by their own vehicle", () => { const g = scene(RIDE.car, 20); g.input(g.a, { buttons: BTN.use }); g.ticks(1); go(g, 60); expect(g.a.health).toBe(100); });
  it("getting in stops whatever it was still doing", () => { const g = scene(RIDE.none, 0, [{ kind: RIDE.car, x: 1, z: 10 }]); g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim).toMatchObject({ ride: RIDE.car, skid: 0 }); expect(g.m.streaks.parked).toHaveLength(0); });
  it("other people are told where the vehicle points, not where its driver looks", () => {
    const g = scene(RIDE.car, 0); g.place(g.b, 4, 10); go(g, 3); g.a.sim.rideYaw = 1.2; g.a.sim.yaw = -2; expect(readSnapshot(g.m.snapshot(g.b.id)).entities.find((e) => e.id === g.a.id)!.head).toBeCloseTo(1.2, 2);
  });
  it("they never leave the map, whatever hits them", () => {
    const g = scene(RIDE.car, 40, [{ kind: RIDE.atv, x: 0, z: 6 }, { kind: RIDE.atv, x: 0.5, z: 3 }, { kind: RIDE.car, x: -0.5, z: 0 }]); go(g, 500, () => { g.a.sim.vz = Math.min(g.a.sim.vz, g.a.sim.ride ? -30 : 0); }); const { x, z } = g.m.phys.map.bounds; for (const v of g.m.streaks.parked) { expect(Math.abs(v.x)).toBeLessThan(x); expect(Math.abs(v.z)).toBeLessThan(z); expect(v.y).toBeGreaterThan(-1); }
  });
});

it("others see which way a vehicle points, also while it spins", () => {
  const w = new Writer(), e = { id: 3, flags: FL.car, x: 1, y: 2, z: 3, yaw: 1, pitch: 0.2, eye: 1.3, weapon: 1, size: 1, head: -2.4 }; w.reset(); writeEntity(w, e); writeEntity(w, { ...e, id: 4, flags: 0 }); const r = new Reader(w.bytes()), a = readEntity(r), b = readEntity(r); expect(a.head).toBeCloseTo(-2.4, 2); expect(b.id).toBe(4); expect(b.head).toBeUndefined(); expect(CRASH.hull[RIDE.car]!.mass).toBeGreaterThan(CRASH.hull[RIDE.atv]!.mass); expect(VEHICLES).toHaveLength(6);
});

it("tells every kind of vehicle apart by its flags", () => { for (const kind of [RIDE.atv, RIDE.car, RIDE.suv, RIDE.truck, RIDE.bike]) expect(rideOf(rideFlags(kind))).toBe(kind); expect(rideOf(0)).toBe(0); });
