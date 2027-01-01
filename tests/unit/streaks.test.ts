import { beforeAll, describe, expect, it } from "vitest";
import { canBoard, BTN, CAUSE, DOG, FL, HEALTH, LADDER, MOVE, POWER, RIDE, ST, STREAK, STREAKS, VEHICLES, WEAPONS, WP, simDiffers, createSim, readSnapshot, streakAt } from "@winkit/shared";
import type { Player } from "../../server/src/game/player";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);
type Duel = ReturnType<typeof duel>;
const give = (g: Duel, p: Player, ...list: number[]) => { p.earned = list; return g.m.streaks.callIn(p.id); };
const idle = (g: Duel, ticks: number) => g.ticks(ticks, () => { g.input(g.a, {}); g.input(g.b, {}); });
/** Out in the middle, clear of the walls. */
const open = (g: Duel) => { g.place(g.a, 0, 0); g.place(g.b, 0, -20, Math.PI); g.ticks(1); };

describe("earning streaks", () => {
  it("each threshold is reached once, in rising order", () => {
    const at = LADDER.map((s) => s.kills); expect(at).toEqual(at.map((_, i) => i + 1)); expect(LADDER).toHaveLength(STREAKS.length); for (const s of STREAKS) expect(streakAt(s.kills)).toBe(ST[s.id]); expect(streakAt(at.length + 1)).toBe(-1);
  });
  it("a kill earns the reward, and dying loses what is left", () => {
    const g = duel(); g.b.health = 1; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.a.earned).toEqual([ST.uav]); expect(g.of("earned")).toEqual([{ list: [ST.uav], streak: 1 }]);
    g.m.harm(g.c, g.a, CAUSE.bolt, 500); expect(g.a.earned).toEqual([]); expect(g.a.streak).toBe(0);
  });
  it("rewards go off oldest first, and only for the living", () => {
    const g = duel(); expect(g.m.streaks.callIn(1)).toBe(false); expect(give(g, g.a, ST.uav, ST.double)).toBe(true);
    expect(g.a.sim.uavT).toBe(STREAK.uavTime); expect(g.a.earned).toEqual([ST.double]); expect(g.of("streak")).toEqual([{ by: 1, streak: ST.uav }]);
    g.a.alive = false; expect(g.m.streaks.callIn(1)).toBe(false);
  });
  it("nothing can be called in before the match starts moving", () => {
    const g = setup(2); g.m.requestStart(1); g.ticks(2); g.p[0]!.earned = [ST.uav]; expect(g.m.phase).toBe("countdown"); expect(g.m.streaks.callIn(1)).toBe(false);
  });
});

describe("Double Punch and Juggernaut", () => {
  it("doubles the rate of fire", () => {
    const shots = (on: boolean) => { const g = duel(); if (on) give(g, g.a, ST.double); g.ticks(60, () => g.input(g.a, { buttons: BTN.fire, yaw: 0, pitch: 0.5 })); return WEAPONS[WP.rifle]!.magazine - g.a.sim.ammo; };
    expect(shots(true) / shots(false)).toBeGreaterThan(1.85); expect(shots(true) / shots(false)).toBeLessThan(2.1);
  });
  it("gives 200% health for three minutes", () => {
    const g = duel(); give(g, g.a, ST.juggernaut); idle(g, 60); expect(g.a.health).toBe(HEALTH * 2); expect(g.a.flags(g.m.tickNo) & FL.juggernaut).toBeTruthy();
    expect(g.a.sim.juggT).toBeCloseTo(179, 0); g.a.sim.juggT = 0.02; idle(g, 5); expect(g.a.health).toBe(HEALTH);
  });
  it("works together with a Shield", () => {
    const g = duel(); open(g); give(g, g.a, ST.juggernaut); g.a.sim.hasShield = 1; g.input(g.a, { buttons: BTN.shield }); g.ticks(1); idle(g, 30); expect(g.a.health).toBe(HEALTH * 2 + POWER.shieldHealth);
    idle(g, 60 * 22); expect(g.a.sim.shieldT).toBe(0); expect(g.a.health).toBe(HEALTH * 2);
  });
});

describe("vehicles", () => {
  const ride = (kind: number) => { const g = duel(); open(g); g.place(g.b, 30, 30); g.place(g.a, 0, 38); give(g, g.a, kind); return g; };
  it("an ATV outruns anyone on foot, and a car outruns an ATV", () => {
    const top = (kind: number) => { const g = ride(kind); g.ticks(150, () => g.input(g.a, { my: 1 })); return Math.hypot(g.a.sim.vx, g.a.sim.vz); };
    expect(top(ST.atv)).toBeGreaterThan(MOVE.tacSprint * 1.4); expect(top(ST.car)).toBeGreaterThan(top(ST.atv) * 1.3);
  });
  it("steers with the sideways keys while the view stays free", () => {
    const g = ride(ST.atv); g.ticks(60, () => g.input(g.a, { my: 1, mx: 1, yaw: 2 })); expect(g.a.sim.rideYaw).toBeLessThan(-0.5); expect(g.a.sim.x).toBeGreaterThan(1); expect(g.a.sim.yaw).toBeCloseTo(2);
  });
  it("walls stop it, and it does not fit indoors", () => {
    const g = ride(ST.car); let far = 0; g.ticks(400, () => { far = Math.min(far, g.a.sim.z); g.input(g.a, { my: 1 }); }); expect(far).toBeGreaterThan(-33); expect(far).toBeLessThan(-31);
    const h = duel(); h.place(h.a, -36.6, -17); expect(give(h, h.a, ST.car)).toBe(false); expect(h.a.earned).toEqual([ST.car]); expect(h.of("notice")).toHaveLength(1);
  });
  it("runs people over", () => {
    const g = ride(ST.car); g.place(g.b, 0, 8); g.ticks(200, () => g.input(g.a, { my: 1 })); expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, weapon: CAUSE.roadkill });
  });
  it("getting out puts the driver beside the vehicle, within reach of it", () => {
    for (const kind of [ST.atv, ST.car]) {
      const g = ride(kind); g.input(g.a, { buttons: BTN.use }); g.ticks(1);
      const v = g.m.streaks.parked[0]!, d = Math.hypot(v.x - g.a.sim.x, v.z - g.a.sim.z); expect(d).toBeGreaterThan(1.4); expect(canBoard(g.a.sim, v)).toBe(true);
    }
  });
  it("E gets out and leaves it for anyone to take", () => {
    const g = ride(ST.atv); g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim.ride).toBe(RIDE.none); expect(g.m.streaks.parked).toHaveLength(1);
    g.place(g.a, 20, 20); g.place(g.b, 1.5, 38); g.input(g.b, { buttons: BTN.use }); g.ticks(1); expect(g.b.sim.ride).toBe(RIDE.atv); expect(g.b.flags(g.m.tickNo) & FL.atv).toBeTruthy(); expect(g.m.streaks.parked).toHaveLength(0);
    expect(g.of("board").at(-1)).toMatchObject({ by: 2 });
  });
  it("a car takes part of each bullet for its driver", () => {
    const g = duel(); g.b.sim.ride = RIDE.car; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.b.health).toBe(HEALTH - Math.round(WEAPONS[WP.rifle]!.damage.chest * (1 - VEHICLES[RIDE.car]!.armor)));
  });
  it("a rivet goes through the bodywork as if it were not there", () => {
    const g = duel(WP.rivet); g.b.sim.ride = RIDE.monster; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.b.health).toBe(HEALTH - WEAPONS[WP.rivet]!.damage.chest);
  });
  it("a dead driver leaves the vehicle behind", () => {
    const g = ride(ST.car); g.m.harm(g.c, g.a, CAUSE.bolt, 500); expect(g.m.streaks.parked).toHaveLength(1); expect(g.a.sim.ride).toBe(0);
  });
});

describe("how vehicles handle", () => {
  const KINDS = [ST.atv, ST.car], ride = (kind: number, x = 0, z = 38, yaw = 0) => { const g = duel(); open(g); g.place(g.b, 40, 40); g.place(g.a, x, z, yaw); give(g, g.a, kind); return g; };
  /** Speed along the nose and across it. */
  const split = (g: Duel) => { const s = g.a.sim, x = Math.sin(s.rideYaw), z = Math.cos(s.rideYaw); return { along: -s.vx * x - s.vz * z, across: s.vx * z - s.vz * x }; };
  /** On an endless road: where it is does not matter, only how it moves. */
  const drive = (g: Duel, ticks: number, input: { mx?: number; my?: number; buttons?: number }, each = () => {}) => g.ticks(ticks, () => { g.a.sim.x = 0; g.a.sim.z = 20; g.input(g.a, input); each(); });
  it.each(KINDS)("steering eases in instead of snapping (%i)", (kind) => {
    const g = ride(kind); drive(g, 60, { my: 1 }); const at = g.a.sim.rideYaw; drive(g, 3, { my: 1, mx: 1 }); const first = at - g.a.sim.rideYaw, mid = g.a.sim.rideYaw; drive(g, 20, { my: 1, mx: 1 }); const then = g.a.sim.rideYaw; drive(g, 3, { my: 1, mx: 1 });
    expect(first).toBeGreaterThan(0); expect(then).toBeLessThan(mid); expect(then - g.a.sim.rideYaw).toBeGreaterThan(first * 2);
  });
  it.each(KINDS)("turns tighter when slow than when fast, and not at all when standing (%i)", (kind) => {
    const g = ride(kind); drive(g, 30, { mx: 1 }); expect(g.a.sim.rideYaw).toBeCloseTo(0, 5);
    const radius = (speed: number) => { const h = ride(kind); drive(h, 40, { mx: 1 }); let turned = 0, before = 0; for (let i = 0; i < 30; i++) { h.a.sim.vx = -Math.sin(h.a.sim.rideYaw) * speed; h.a.sim.vz = -Math.cos(h.a.sim.rideYaw) * speed; before = h.a.sim.rideYaw; drive(h, 1, { mx: 1, my: 0.5 }); turned += Math.abs(Math.atan2(Math.sin(h.a.sim.rideYaw - before), Math.cos(h.a.sim.rideYaw - before))); } return speed * 0.5 / turned; };
    expect(radius(4)).toBeLessThan(5); expect(radius(14)).toBeGreaterThan(radius(4) * 1.7);
  });
  it.each(KINDS)("holds the road in a turn, and slides on the handbrake (%i)", (kind) => {
    const worst = (buttons: number) => { const g = ride(kind); drive(g, 120, { my: 1 }); let w = 0; drive(g, 40, { my: 1, mx: 1, buttons }, () => { w = Math.max(w, Math.abs(split(g).across)); }); return w; };
    expect(worst(0)).toBeLessThan(1.5); expect(worst(BTN.jump)).toBeGreaterThan(3);
  });
  it.each(KINDS)("comes out of a slide pointing where it goes (%i)", (kind) => {
    const g = ride(kind); drive(g, 120, { my: 1 }); drive(g, 30, { my: 1, mx: 1, buttons: BTN.jump }); drive(g, 60, { my: 1 }); expect(Math.abs(split(g).across)).toBeLessThan(0.3); expect(split(g).along).toBeGreaterThan(6);
  });
  it.each(KINDS)("backs up the way a car does: the wheel turns it the other way round (%i)", (kind) => {
    const g = ride(kind); drive(g, 60, { my: -1, mx: 1 }); expect(split(g).along).toBeLessThan(-2); expect(g.a.sim.rideYaw).toBeGreaterThan(0.3);
  });
  it.each(KINDS)("glances off a wall instead of stopping dead (%i)", (kind) => {
    const g = ride(kind, 0, -26, 1.2); g.ticks(150, () => g.input(g.a, { my: 1 })); const s = g.a.sim; expect(Math.hypot(s.vx, s.vz)).toBeGreaterThan(8);
  });
});

describe("lightning", () => {
  it("strikes where the player looks, after a warning", () => {
    const g = duel(); open(g); Object.assign(g.a.sim, g.aim(g.a, g.b, 0)); expect(give(g, g.a, ST.lightning)).toBe(true);
    expect(g.of("bolt")).toHaveLength(1); g.ticks(40); expect(g.b.alive).toBe(true); g.ticks(20); expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, weapon: CAUSE.bolt });
  });
  it("can be outrun", () => {
    const g = duel(); open(g); Object.assign(g.a.sim, g.aim(g.a, g.b, 0)); give(g, g.a, ST.lightning); g.ticks(30); g.place(g.b, 12, -20); g.ticks(40); expect(g.b.health).toBe(HEALTH);
  });
  it("is kept when aimed at the sky", () => {
    const g = duel(); open(g); g.a.sim.pitch = 1.2; expect(give(g, g.a, ST.lightning)).toBe(false); expect(g.a.earned).toEqual([ST.lightning]);
  });
  it("a thunderstorm aims at people in the open, never at its owner", () => {
    const g = duel(); open(g); give(g, g.a, ST.storm); g.ticks(60 * 9); expect(g.of("bolt")).toHaveLength(STREAK.stormBolts); expect(g.a.health).toBe(HEALTH); expect(g.b.alive).toBe(false);
  });
});

describe("attack dogs", () => {
  it("a pack spreads out rather than standing in one spot", () => {
    const g = duel(); open(g); g.place(g.b, 0, 60); give(g, g.a, ST.pack); idle(g, 240);
    const dogs = g.m.streaks.dogs.filter((d) => d.owner === g.a.id); expect(dogs).toHaveLength(DOG.pack);
    for (const a of dogs) for (const b of dogs) if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(0.6);
  });
  it("runs down the nearest enemy and bites until they fall", () => {
    const g = duel(); open(g); give(g, g.a, ST.dog); expect(g.m.streaks.dogs).toHaveLength(1); idle(g, 60 * 6);
    expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, weapon: CAUSE.dog }); expect(g.of("dogs").length).toBeGreaterThan(20);
  });
  it("finds its way round a wall", () => {
    const g = duel(); g.place(g.a, -41.5, -17); g.place(g.b, -33, -17); g.ticks(1); give(g, g.a, ST.dog); idle(g, 60 * 8); expect(g.b.health).toBeLessThan(HEALTH);
  });
  it("can be shot, and leaves with its owner", () => {
    const g = duel(); open(g); give(g, g.b, ST.dog); const d = g.m.streaks.dogs[0]!; Object.assign(d, { x: 0, y: 0, z: -6, thinkAt: 1e9, until: 1e9, yaw: 0 }); d.trail = [];
    g.input(g.a, { buttons: BTN.fire, yaw: 0, pitch: Math.atan2(0.45 - 1.64, 6) }); g.m.tick(); expect(g.of("hit")).toHaveLength(1); expect(d.health).toBeLessThan(DOG.health);
    g.m.harm(g.a, g.b, CAUSE.bolt, 500); expect(g.m.streaks.dogs).toHaveLength(0);
  });
});

it("streak state reaches its owner in the snapshot and counts as a misprediction when missed", () => {
  const g = duel(); give(g, g.a, ST.double); g.ticks(2); const s = readSnapshot(g.m.snapshot(1)).self!; expect(s.doubleT).toBeGreaterThan(20);
  const a = createSim(), b = createSim(); b.ride = RIDE.atv; expect(simDiffers(a, b)).toBe(true);
});
