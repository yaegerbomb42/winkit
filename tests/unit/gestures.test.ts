import { describe, expect, it } from "vitest";
import { WEAPONS, WP, createSim, gunOf, reloadTime, type SimState } from "@winkit/shared";
import { LOOK_OVER, lookOver, newPose, reloading, type Pose } from "../../client/src/render/gestures";
import { HOLDS } from "../../client/src/render/holds";

const STEPS = 200, guns = WEAPONS.map((g, i) => ({ id: g.id, i })).filter(({ i }) => i !== WP.knife);
/** The pose with this much of the reload done. */
const at = (weapon: number, done: number, ammo = 0): Pose => { const g = gunOf(weapon, 0), s: SimState = { ...createSim(weapon), ammo }; s.reloadDur = reloadTime(g, ammo); s.reload = s.reloadDur * (1 - done); return reloading(newPose(), s, HOLDS[weapon]!); };
const numbers = (p: Pose): number[] => [p.x, p.y, p.z, p.rx, p.ry, p.rz, p.hand.x, p.hand.y, p.hand.z, p.mag, p.rack, p.lid, p.breech, p.lever];
const most = (weapon: number, of: (p: Pose) => number, ammo = 0): number => Math.max(...Array.from({ length: STEPS }, (_, i) => of(at(weapon, i / STEPS, ammo))));

describe("loading by hand", () => {
  it.each(guns)("starts and ends the $id where it is held, without a jump", ({ i }) => {
    for (const ammo of [0, 1]) for (const done of [0, 0.9999]) for (const n of numbers(at(i, done, ammo))) expect(Math.abs(n)).toBeLessThan(0.03);
    for (let k = 1; k < STEPS; k++) { const a = at(i, (k - 1) / STEPS), b = at(i, k / STEPS); expect(a.hand.distanceTo(b.hand)).toBeLessThan(0.12); expect(Math.abs(a.rz - b.rz)).toBeLessThan(0.12); }
  });
  it("never does what the gun has not got", () => {
    expect(most(WP.lmg, (p) => p.lid)).toBeGreaterThan(0.9); expect(most(WP.double, (p) => p.breech)).toBeGreaterThan(0.9); expect(most(WP.lever, (p) => p.lever)).toBeGreaterThan(0.9); expect(most(WP.shotgun, (p) => p.rack)).toBeGreaterThan(0.9);
    expect(most(WP.rifle, (p) => p.lid + p.breech + p.lever)).toBe(0); expect(most(WP.sniper, (p) => p.rack)).toBe(0);
  });
  it("pulls the handle only on a gun that ran dry", () => { expect(most(WP.rifle, (p) => p.rack)).toBeGreaterThan(0.9); expect(most(WP.rifle, (p) => p.rack, 1)).toBe(0); });
  it("holds one round for each that goes in", () => {
    for (const w of [WP.shotgun, WP.lever, WP.launcher]) { let seen = 0, had = false; for (let k = 0; k < 2000; k++) { const r = at(w, k / 2000).round; if (r && !had) seen++; had = r; } expect(seen).toBeGreaterThanOrEqual(gunOf(w, 0).magazine - 1); expect(seen).toBeLessThanOrEqual(gunOf(w, 0).magazine); }
  });
  it("brings the string of the crossbow back before the bolt goes on", () => { expect(at(WP.crossbow, 0.1).string!).toBeLessThan(at(WP.crossbow, 0.5).string!); expect(at(WP.crossbow, 0.5).bolt).toBeNull(); expect(at(WP.crossbow, 0.9).bolt).toBeCloseTo(0); });
});
describe("looking a weapon over", () => {
  it.each(WEAPONS.map((g, i) => ({ id: g.id, i })))("shows both sides of the $id and comes back", ({ i }) => {
    const turn = (t: number): number => { const p = newPose(); lookOver(p, t, i); return p.ry; }; expect(turn(1)).toBeLessThan(-0.4); expect(turn(2.4)).toBeGreaterThan(0.4); for (const t of [0, LOOK_OVER]) { const p = newPose(); lookOver(p, t, i); for (const n of numbers(p)) expect(Math.abs(n)).toBeLessThan(1e-6); }
  });
});
