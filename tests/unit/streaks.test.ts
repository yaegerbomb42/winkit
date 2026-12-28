import { beforeAll, describe, expect, it } from "vitest";
import { canBoard, BTN, CAUSE, DOG, FL, HEALTH, MOVE, POWER, RIDE, ST, STREAK, STREAKS, VEHICLES, WEAPONS, WP, simDiffers, createSim, readSnapshot, streakAt } from "@winkit/shared";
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
    const at = STREAKS.map((s) => s.kills); expect([...at].sort((a, b) => a - b)).toEqual(at); expect(new Set(at).size).toBe(at.length); expect(streakAt(9)).toBe(-1);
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
  it("survives becoming a giant and shrinking again", () => {
    const g = duel(); open(g); give(g, g.a, ST.juggernaut); g.input(g.a, { buttons: BTN.giant }); g.ticks(1); idle(g, 30); expect(g.a.health).toBe(HEALTH * 2 + POWER.giantHealth);
    idle(g, 60 * 7); expect(g.a.sim.giantT).toBe(0); expect(g.a.health).toBe(HEALTH * 2);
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
    const g = ride(ST.car); g.ticks(400, () => g.input(g.a, { my: 1 })); expect(g.a.sim.z).toBeGreaterThan(-33); expect(g.a.sim.z).toBeLessThan(-31);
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
  it("a dead driver leaves the vehicle behind", () => {
    const g = ride(ST.car); g.m.harm(g.c, g.a, CAUSE.bolt, 500); expect(g.m.streaks.parked).toHaveLength(1); expect(g.a.sim.ride).toBe(0);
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
