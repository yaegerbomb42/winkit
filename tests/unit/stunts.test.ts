import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CAUSE, CRASH, EV, FL, HEALTH, RIDE, STUNT, VEHICLES, WorldPhysics, initPhysics, meridian, rideFlags, inSeat, simDiffers, type SimState } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { at, flatWorld, run } from "./helpers";
import { duel, loadWorlds } from "./harness";

let w: WorldPhysics, walled: WorldPhysics;
beforeAll(async () => { await initPhysics(); await loadWorlds(); w = await flatWorld(); walled = await flatWorld((b) => { b.box(0, 0, -30, 80, 4, 1, "concrete"); }); });
const KINDS = [RIDE.atv, RIDE.car], drive = (kind: number, z = 38): SimState => { const s = at(0, z); s.ride = kind; return s; };
const fast = (s: SimState) => Math.hypot(s.vx, s.vz);
/** Keeps them on an endless road. */
const road = (s: SimState, ticks: number, c: Parameters<typeof run>[3]) => { let ev = 0; for (let i = 0; i < ticks; i++) { s.x = 0; s.z = 20; ev |= run(s, w, 1, c); } return ev; };

describe("turbo", () => {
  it.each(KINDS)("goes well past the normal top speed, until the tank is empty, and then comes back (%i)", (kind) => {
    const s = drive(kind), top = VEHICLES[kind]!.top; road(s, 240, { my: 1 }); expect(fast(s)).toBeGreaterThan(top * 0.95); expect(fast(s)).toBeLessThan(top * 1.02);
    road(s, 60, { my: 1, buttons: BTN.sprint }); expect(fast(s)).toBeGreaterThan(top * 1.25); expect(s.sprint).toBe(2); road(s, 400, { my: 1, buttons: BTN.sprint }); expect(s.tac).toBeLessThan(STUNT.spark); road(s, 200, { my: 1 }); expect(s.tac).toBeGreaterThan(1); expect(fast(s)).toBeLessThan(top * 1.02);
  });
  it("does nothing without throttle", () => { const s = drive(RIDE.car); road(s, 60, { buttons: BTN.sprint }); expect(fast(s)).toBe(0); expect(s.sprint).toBe(0); });
});

describe("air", () => {
  it.each([RIDE.atv, RIDE.bike])("Space hops with the light ones, and the vehicle comes down on its wheels (%i)", (kind) => { const s = drive(kind); road(s, 60, { my: 1 }); let top = 0; expect(road(s, 1, { my: 1, buttons: BTN.jump }) & EV.jump).toBeTruthy(); for (let i = 0; i < 90; i++) { road(s, 1, { my: 1 }); top = Math.max(top, s.y); } expect(top).toBeGreaterThan(0.15); expect(top).toBeLessThan(1); expect(s.grounded).toBe(1); });
  it.each([RIDE.car, RIDE.suv, RIDE.truck])("with a heavy one Space is only the handbrake (%i)", (kind) => { const s = drive(kind); road(s, 120, { my: 1 }); const v = fast(s); expect(road(s, 60, { buttons: BTN.jump }) & EV.jump).toBe(0); expect(s.grounded).toBe(1); expect(fast(s)).toBeLessThan(v - 3); });
  it("held, it hops once and then slides", () => { const s = drive(RIDE.bike); let hops = 0; road(s, 120, { my: 1 }); for (let i = 0; i < 120; i++) if (road(s, 1, { my: 1, buttons: BTN.jump }) & EV.jump) hops++; expect(hops).toBe(1); });
  it("spins in the air without changing where it flies", () => { const s = drive(RIDE.car, 30); s.vz = -15; s.y = 12; s.grounded = 0; run(s, w, 40, { mx: 1 }); expect(Math.abs(s.rideYaw)).toBeGreaterThan(0.8); expect(s.vx).toBeCloseTo(0, 3); expect(s.vz).toBeCloseTo(-15, 3); });
  it("bounces after a long drop, less each time, and stops", () => { const s = drive(RIDE.car); s.y = 9; s.grounded = 0; let landings = 0, high = 0; for (let i = 0; i < 400; i++) { const ev = run(s, w, 1, {}); if (ev & EV.land) landings++; else if (landings) high = Math.max(high, s.y); } expect(landings).toBeGreaterThanOrEqual(2); expect(high).toBeGreaterThan(0.1); expect(high).toBeLessThan(1.5); expect(s.grounded).toBe(1); expect(s.y).toBeLessThan(0.1); });
});

it("due south is one direction, whichever sign it is written with", () => {
  const s = drive(RIDE.car), o = { ...s, rideYaw: -Math.PI + 1e-4 }; s.rideYaw = Math.PI; expect(simDiffers(s, o)).toBe(false); expect(simDiffers(s, { ...o, rideYaw: -Math.PI + 0.1 })).toBe(true);
});

it("bounces back off a wall hit head-on at speed, and just stops against it when slow", () => {
  const s = drive(RIDE.car, 10); let back = 0; run(s, walled, 200, { my: 1 }, () => { back = Math.max(back, s.vz); }); expect(back).toBeGreaterThan(6);
  const slow = drive(RIDE.car, -27); let off = 0; run(slow, walled, 60, { my: 0.15 }, () => { off = Math.max(off, slow.vz); }); expect(off).toBeLessThan(0.5);
});

it("sends whoever survives the bumper flying, and lets the driver honk", () => {
  const g = duel(); g.place(g.a, 0, 10); g.place(g.b, 0, 6); g.ticks(1); g.a.sim.ride = RIDE.atv; g.a.sim.rideYaw = 0; g.a.sim.vz = -9; g.a.sim.vx = 0; g.b.health = HEALTH; let up = 0;
  g.ticks(40, () => { g.input(g.a, { buttons: BTN.crouch }); g.input(g.b, {}); up = Math.max(up, g.b.sim.vy); }); expect(g.b.alive).toBe(true); expect(g.b.health).toBeLessThan(HEALTH); expect(up).toBeGreaterThan(4); expect(g.b.sim.z).toBeLessThan(5); expect(g.a.flags(g.m.tickNo) & FL.horn).toBeTruthy(); expect(g.b.flags(g.m.tickNo) & FL.horn).toBe(0); expect(CAUSE.roadkill).toBeDefined();
});

it("a big match opens with vehicles standing in the open, well apart, for anybody", () => {
  const map = meridian(), world = new WorldPhysics(map), sent: string[] = [], m = new Match({ isPrivate: true, seed: 7, drop: true }, world, { send: (_t, type) => { sent.push(type); } }); m.join(1, "Ada"); m.join(2, "Bo"); m.requestStart(1); while (m.phase !== "live") m.tick();
  const list = m.streaks.parked; expect(list.length).toBeGreaterThanOrEqual(10); expect(new Set(list.map((v) => v.kind)).size).toBe(5); expect(sent.filter((t) => t === "park")).toHaveLength(list.length);
  for (const v of list) { const d = VEHICLES[v.kind]!; expect(world.fits(v.x, v.y + 0.05, v.z, d.height, d.radius)).toBe(true); for (const o of list) if (o !== v) expect(Math.hypot(o.x - v.x, o.z - v.z)).toBeGreaterThan(20); }
});

const LONG = [RIDE.car, RIDE.suv, RIDE.truck, RIDE.bike];
it.each(LONG)("a long vehicle stops with its nose at the wall and not in it, and turns on the spot without its ends going through (%i)", (kind) => {
  const { half, radius } = CRASH.hull[kind]!, s = drive(kind, -12); run(s, walled, 300, { my: 0.3 }); run(s, walled, 30, {}); expect(s.z + 29.5).toBeGreaterThan(half + radius - 0.12);
  const t = drive(kind, -29.5 + radius + 0.4); t.rideYaw = Math.PI / 2; for (let i = 0; i <= 30; i++) { t.rideYaw = Math.PI / 2 - (i / 30) * (Math.PI / 2); run(t, walled, 2, {}); } run(t, walled, 30, {}); expect(t.z + 29.5).toBeGreaterThan(half + radius - 0.12);
});
it("drives past a wall at a shallow angle without getting stuck on it", () => { const s = drive(RIDE.suv, -24); s.x = -30; s.rideYaw = -Math.PI / 2 + 0.25; run(s, walled, 150, { my: 1 }); expect(s.x).toBeGreaterThan(-5); });
it("who drives the truck is hit in the cabin and not in the middle of the bed", () => { const e = inSeat({ id: 1, flags: rideFlags(RIDE.truck), x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 2.1, weapon: 0, size: 1, head: 0 }); expect(e.z).toBeCloseTo(-VEHICLES[RIDE.truck]!.sit!, 5); expect(inSeat({ ...e, z: 0, flags: 0 }).z).toBe(0); });
