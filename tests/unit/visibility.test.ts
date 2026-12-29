import { beforeAll, describe, expect, it } from "vitest";
import { BTN, NOISE, NOISE_CELL, PUBLIC_SIZE, RIDE, WP, readSnapshot, type EntitySample, type Snapshot, WorldPhysics, initPhysics, meridian, mulberry } from "@winkit/shared";
import type { Player } from "../../server/src/game/player";
import { Crew } from "../../server/src/game/crew";
import { RemoteWorld } from "../../client/src/remote";
import { loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);

/** Counts sight checks while `run` runs. */
function rays(g: ReturnType<typeof setup>, run: () => void): number {
  const phys = g.m.phys, { clear, blocker } = phys; let n = 0;
  phys.clear = (...a) => { n++; return clear.apply(phys, a); }; phys.blocker = (...a) => { n++; return blocker.apply(phys, a); };
  try { run(); } finally { phys.clear = clear; phys.blocker = blocker; }
  return n;
}
/** Long enough for somebody seen a moment ago to be forgotten. */
const FORGOTTEN = 60;
/** The yard has a wall 4 m high at z = -33. Ada is north of it and Bo south; Cy keeps the match going. */
function wall() {
  const g = setup(3); g.live(); const [a, b, c] = g.p as [Player, Player, Player];
  g.place(c, 42, 42); g.place(a, 0, -25); g.place(b, 0, -40); g.ticks(FORGOTTEN); g.sent.length = 0;
  /** What Ada's browser is told over `ticks`, one snapshot after another. */
  const watch = (ticks: number, each?: () => void): Snapshot[] => {
    const all: Snapshot[] = [];
    g.ticks(ticks, () => { if (g.m.snapshotDue()) { all.push(readSnapshot(g.m.snapshot(a.id))); g.m.flushed(); } each?.(); });
    return all;
  };
  const told = (s: Snapshot[], id: number) => s.some((q) => q.entities.some((e) => e.id === id));
  return { ...g, a, b, c, watch, told };
}

describe("what a player's browser is told about the others", () => {
  it("says nothing about somebody behind a wall, however near", () => {
    const g = wall(); g.place(g.a, 0, -31); g.place(g.b, 0, -36); g.ticks(FORGOTTEN); expect(g.told(g.watch(60), g.b.id)).toBe(false);
  });
  it("tells within a tenth of a second when somebody comes into view", () => {
    const g = wall(); g.place(g.b, 6, -25); expect(g.told(g.watch(8), g.b.id)).toBe(true);
  });
  it("tells before somebody running reaches the corner, so nobody pops up", () => {
    const g = setup(3); g.live(); const [a, b, c] = g.p as [Player, Player, Player]; g.place(c, 42, 42); // A short wall: x -37, z -20 to -14
    g.place(a, -32, -17); g.place(b, -42, -17.5); g.ticks(FORGOTTEN); const phys = g.m.phys; let told = -1, seen = -1;
    for (let t = 0; t < 120 && seen < 0; t++) {
      g.input(b, { my: 1, buttons: BTN.sprint, yaw: 0 }); g.ticks(1); // Towards -z, past the end of the wall
      if (told < 0 && readSnapshot(g.m.snapshot(a.id)).entities.some((e) => e.id === b.id)) told = t;
      if (phys.clear(a.sim.x, 1.6, a.sim.z, b.sim.x, 1.6, b.sim.z)) seen = t;
    }
    expect(told).toBeGreaterThan(-1); expect(seen - told).toBeGreaterThanOrEqual(6);
  });
  it("keeps telling for a moment after somebody is gone from view, then stops", () => {
    const g = wall(); g.place(g.b, 6, -25); g.watch(12); g.place(g.b, 0, -40); expect(g.told(g.watch(4), g.b.id)).toBe(true); g.watch(FORGOTTEN); expect(g.told(g.watch(30), g.b.id)).toBe(false);
  });
  it("shows a hidden shooter for as long as the map marks the shot", () => {
    const g = wall(); g.arm(g.b, WP.rifle); g.input(g.b, { buttons: BTN.fire, yaw: 0 }); const s = g.watch(8); expect(g.told(s, g.b.id)).toBe(true); expect(s.some((q) => q.shots.length)).toBe(true);
    for (const q of s) if (q.shots.length) expect(q.entities.some((e) => e.id === g.b.id)).toBe(true); // The flash needs somebody to come from
    g.watch(180); expect(g.told(g.watch(30), g.b.id)).toBe(false);
  });
  it("shows everybody to a UAV, a giant to everybody, and a vehicle to whoever hears it", () => {
    const uav = wall(); uav.a.sim.uavT = 5; expect(uav.told(uav.watch(8), uav.b.id)).toBe(true);
    const giant = wall(); giant.b.sim.giantT = 5; expect(giant.told(giant.watch(8), giant.b.id)).toBe(true);
    const car = wall(); car.b.sim.ride = RIDE.car; expect(car.told(car.watch(8), car.b.id)).toBe(true);
  });
  it("shows everything to somebody who is out", () => { const g = wall(); g.a.alive = false; expect(g.told(g.watch(8), g.b.id)).toBe(true); });
});

describe("what a player hears of somebody hidden", () => {
  const run = (g: ReturnType<typeof wall>, buttons: number) => g.watch(120, () => g.input(g.b, { my: 1, buttons, yaw: Math.PI / 2 })).flatMap((s) => s.noises);
  it("hears footsteps, only roughly placed and without a name", () => {
    const g = wall(); g.place(g.b, 10, -40); const all = run(g, BTN.sprint); expect(all.length).toBeGreaterThan(2);
    for (const n of all) { expect(n.id).toBe(0); expect(n.kind).toBe(NOISE.sprint); expect(Math.abs(n.x % NOISE_CELL)).toBe(0); expect(Math.abs(n.z % NOISE_CELL)).toBe(0); expect(Math.abs(n.z - g.b.sim.z)).toBeLessThanOrEqual(NOISE_CELL); }
  });
  it("hears no steps from out of earshot, nor somebody standing still", () => {
    const still = wall(); expect(run(still, 0).length).toBeGreaterThan(0); still.watch(30); expect(still.watch(60).flatMap((s) => s.noises)).toHaveLength(0);
    const far = wall(); far.place(far.a, 0, 20); far.ticks(FORGOTTEN); expect(run(far, BTN.sprint)).toHaveLength(0);
  });
  it("does not hear twice somebody who is in view", () => { const g = wall(); g.place(g.b, 8, -25); g.watch(12); expect(run(g, BTN.sprint)).toHaveLength(0); });
  it("places a voice nearby only between two who both use voice chat", () => {
    const g = wall(); g.b.voice = true; expect(g.watch(30).flatMap((s) => s.noises)).toHaveLength(0);
    g.a.voice = true; const v = g.watch(30).flatMap((s) => s.noises); expect(v.length).toBeGreaterThan(0); expect(v.every((n) => n.kind === NOISE.voice && n.id === g.b.id)).toBe(true);
  });
});

describe("somebody coming back into view", () => {
  it("appears where they are, without sliding there from where they were last seen", () => {
    const r = new RemoteWorld(), e = (x: number): EntitySample => ({ id: 2, flags: 0, x, y: 0, z: 0, yaw: 0, pitch: 0, eye: 1.6, lean: 0, weapon: 0, size: 1 });
    const push = (tick: number, entities: EntitySample[]) => r.push({ tick, ack: 0, health: 100, alive: true, protectedT: 0, self: null, entities, shots: [], noises: [] }, tick * (1000 / 60));
    const seen: number[] = [];
    for (let t = 0; t < 80; t += 2) { push(t, t <= 20 ? [e(0)] : t >= 50 ? [e(8)] : []); r.update(t * (1000 / 60), 1 / 30); const q = r.tracks.get(2); if (q?.shown) seen.push(q.out.x); }
    expect(seen).toContain(0); expect(seen).toContain(8); expect(seen.filter((x) => x !== 0 && x !== 8)).toHaveLength(0);
  });
});

describe("what looking costs", () => {
  it("spreads its work: a full match never checks everybody in one tick", () => {
    const g = setup(20, "meridian"), crew = new Crew(g.m, 3); crew.staff(PUBLIC_SIZE); g.live(); g.ticks(12);
    const each = Array.from({ length: 24 }, () => rays(g, () => g.ticks(1)));
    expect(each.reduce((n, x) => n + x, 0)).toBeGreaterThan(0); expect(Math.max(...each)).toBeLessThan(700);
  });
});

describe("remembering the wall in between", () => {
  it("never calls a line blocked that is clear, and spares most of the full checks", async () => {
    await initPhysics(); const phys = new WorldPhysics(meridian()), rnd = mulberry(7), at = (n: number) => (rnd() * 2 - 1) * n; let spared = 0, blocked = 0;
    for (let i = 0; i < 4000; i++) {
      const a = [at(90), 0.3 + rnd() * 6, at(60)] as const, b = [at(90), 0.3 + rnd() * 6, at(60)] as const, wall = phys.blocker(...a, ...b);
      expect(wall === null).toBe(phys.clear(...a, ...b)); if (!wall) continue;
      for (let k = 0; k < 6; k++) { // Both take a small step
        const c = [a[0] + at(0.5), a[1] + at(0.2), a[2] + at(0.5)] as const, d = [b[0] + at(0.5), b[1] + at(0.2), b[2] + at(0.5)] as const;
        if (phys.clear(...c, ...d)) expect(phys.blocks(wall, ...c, ...d)).toBe(false); else { blocked++; if (phys.blocks(wall, ...c, ...d)) spared++; }
      }
    }
    expect(spared / blocked).toBeGreaterThan(0.7);
  });
});
