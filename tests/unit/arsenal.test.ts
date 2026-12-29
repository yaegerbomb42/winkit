import { beforeAll, describe, expect, it } from "vitest";
import { BTN, HEALTH, WEAPONS, WP, pelletDirection } from "@winkit/shared";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
const LOAD = WEAPONS[WP.shotgun]!.pellets!;

describe("shotgun", () => {
  it("spreads its pellets the same way on every machine, inside the cone, never two shots alike", () => {
    const aim = { dx: 0.6, dy: 0, dz: -0.8 }, fly = (shot: number, i: number) => pelletDirection(aim, shot, i, LOAD, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < LOAD.count; i++) { const d = fly(3, i); expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 5); expect(Math.acos(Math.min(1, d.x * aim.dx + d.y * aim.dy + d.z * aim.dz))).toBeLessThanOrEqual(LOAD.cone * 1.05); expect(fly(3, i)).toEqual(d); }
    expect(fly(3, 4)).not.toEqual(fly(4, 4));
  });
  it("is felt as one hit, deadly at five metres", () => {
    const g = duel(WP.shotgun); g.a.sim.shots = 1; g.input(g.a, { buttons: BTN.fire | BTN.ads, ...g.aim(g.a, g.b, 0.72) }); g.ticks(1);
    expect(g.of("hit")).toHaveLength(1); expect(g.of("hit")[0].damage).toBeGreaterThan(60); expect(g.a.sim.ammo).toBe(WEAPONS[WP.shotgun]!.magazine - 1);
  });
  it("only stings from across the yard", () => {
    const g = duel(WP.shotgun); g.place(g.a, -44, 20, -Math.PI / 2); g.place(g.b, -14, 20); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b, 0.72) }); g.ticks(1); expect(g.b.health).toBeGreaterThan(HEALTH - 30);
  });
});

describe("grenade launcher", () => {
  const fire = (g: ReturnType<typeof duel>, pitch: number) => { g.input(g.a, { buttons: BTN.fire, yaw: -Math.PI / 2, pitch }); g.ticks(1); g.ticks(60, () => g.input(g.a, { yaw: -Math.PI / 2, pitch })); };
  it("hurts whoever stands near where it lands", () => {
    const g = duel(WP.launcher); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b, 0.02) }); g.ticks(60); expect(g.of("land")).toHaveLength(1); expect(g.b.health).toBeLessThan(HEALTH - 30);
  });
  it("throws and singes the one who fires at their own feet, but never kills them", () => {
    const g = duel(WP.launcher); g.place(g.b, 30, 30); g.a.health = 5; let top = 0; g.input(g.a, { buttons: BTN.fire, yaw: 0, pitch: -1.5 }); g.ticks(60, () => { top = Math.max(top, g.a.sim.y); });
    expect(g.a.alive).toBe(true); expect(g.a.health).toBeGreaterThanOrEqual(1); expect(g.a.health).toBeLessThan(5); expect(top).toBeGreaterThan(1);
  });
  it("walls give cover", () => {
    // The inner wall runs along x = -37.1 from z = -20 to z = -14.
    const g = duel(WP.launcher); g.place(g.a, -30, -17, Math.PI / 2); g.place(g.b, -38.4, -17); g.input(g.a, { buttons: BTN.fire, yaw: Math.PI / 2, pitch: 0 }); g.ticks(60); expect(g.of("land")).toHaveLength(1); expect(g.b.health).toBe(HEALTH);
  });
  it("kills in the name of whoever fired", () => { const g = duel(WP.launcher); g.b.health = 20; fire(g, -0.2); expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: g.a.id, victim: g.b.id, weapon: WP.launcher }); });
});
