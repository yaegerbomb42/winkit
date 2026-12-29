import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CRATE, HEALTH, POWER, POWERS, PW, TICK_RATE, canOpenCrate, crateHeight, crateLanded, createSim, grantPower, type Crate } from "@winkit/shared";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);
const crate = (p: Partial<Crate> = {}): Crate => ({ id: 1, power: PW.mega, x: 0, y: 0, z: 0, at: 0, ...p });
const FALL = Math.ceil(CRATE.height / CRATE.fall) * TICK_RATE;

describe("a crate on its way down", () => {
  it("sinks at one speed and then stays", () => {
    expect(crateHeight(crate(), 0)).toBe(CRATE.height); expect(crateHeight(crate(), TICK_RATE)).toBeCloseTo(CRATE.height - CRATE.fall, 5);
    expect(crateLanded(crate(), FALL - TICK_RATE)).toBe(false); expect(crateHeight(crate(), FALL * 3)).toBe(0);
  });
  it("opens only once it is down, within reach, for somebody on foot", () => {
    const who = (x: number, y = 0, ride = 0) => ({ id: 1, health: HEALTH, sim: { ...createSim(0), x, y, ride } });
    expect(canOpenCrate(who(1), crate(), FALL)).toBe(true); expect(canOpenCrate(who(1), crate(), 0)).toBe(false);
    expect(canOpenCrate(who(CRATE.reach + 0.1), crate(), FALL)).toBe(false); expect(canOpenCrate(who(1, 3), crate(), FALL)).toBe(false); expect(canOpenCrate(who(1, 0, 1), crate(), FALL)).toBe(false);
  });
  it("nobody can hoard one power without end", () => { const s = createSim(0); for (let i = 0; i < 9; i++) grantPower(s, PW.pounce); expect(s.hasPounce).toBe(POWER.maxUses); });
});

describe("crates in a match", () => {
  it("none before the match, then a few at a time, told to everybody, on open level ground", () => {
    const g = setup(2, "meridian"); g.ticks(TICK_RATE * 3); expect(g.of("crate")).toHaveLength(0); g.live();
    g.ticks(TICK_RATE * (CRATE.first - 1)); expect(g.of("crate")).toHaveLength(0);
    let most = 0; g.ticks(TICK_RATE * 200, () => { most = Math.max(most, g.m.crates.list.length); g.p.forEach((q) => { q.health = HEALTH; }); });
    const fallen = g.sent.filter((s) => s.type === "crate"); expect(fallen.length).toBeGreaterThanOrEqual(3); expect(fallen.length).toBeLessThan(9); expect(most).toBeLessThanOrEqual(CRATE.most);
    for (const s of fallen) { expect(s.to).toBeNull(); expect(POWERS[s.msg.power]).toBeDefined(); expect(g.m.crates.ground(s.msg.x, s.msg.z)?.y).toBeCloseTo(s.msg.y, 1); }
  });
  it("whoever presses E first has the power, once, and can then use it", () => {
    const g = duel(); g.m.crates.drop(PW.mega, { x: -30, y: 0, z: -29.5 }, 60); expect(g.a.sim.hasMega).toBe(0);
    g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim.hasMega).toBe(1); expect(g.of("crateOpen")).toEqual([{ id: expect.any(Number), by: g.a.id }]); expect(g.m.crates.list).toEqual([]);
    g.input(g.a, {}); g.ticks(1); g.input(g.a, { buttons: BTN.mega }); g.ticks(1); expect(g.a.sim.megaT).toBeGreaterThan(17); expect(g.a.sim.hasMega).toBe(0);
  });
  it("one still in the air stays shut", () => {
    const g = duel(); g.m.crates.drop(PW.flash, { x: -30, y: 0, z: -29.5 }); g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(g.a.sim.hasFlash).toBe(0); expect(g.m.crates.list).toHaveLength(1);
  });
  it("powers die with whoever carried them", () => {
    const g = duel(); grantPower(g.a.sim, PW.shield); g.m.harm(g.b, g.a, 0, 500); expect(g.a.alive).toBe(false); g.m["spawn"](g.a); expect(g.a.sim.hasShield).toBe(0);
  });
});
