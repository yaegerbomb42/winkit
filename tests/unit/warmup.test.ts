import { beforeAll, describe, expect, it } from "vitest";
import { BODY, WP, WorldPhysics, farwake, initPhysics, meridian } from "@winkit/shared";
import { Crew } from "../../server/src/game/crew";
import { Match } from "../../server/src/game/match";
import { WARMUP, joinsIn, mayAsk, musterOf } from "../../server/src/game/warmup";

const far = (p: { sim: { x: number; z: number } }, c: { x: number; z: number }): number => Math.hypot(p.sim.x - c.x, p.sim.z - c.z);
const command = (seq: number, mx = 0) => ({ seq, buttons: 0, mx, my: 0, yaw: 0, pitch: 0, view: 0 });
let w: WorldPhysics;
beforeAll(async () => { await initPhysics(); w = new WorldPhysics(meridian()); });
const open = () => { const m = new Match({ isPrivate: false, seed: 4, drop: true, staff: () => {} }, w, { send: () => {} }); return { m, crew: new Crew(m, 9) }; };

describe("warm-up", () => {
  it("has room for everybody in one place, on every map", () => {
    for (const map of [meridian(), farwake()]) {
      const phys = new WorldPhysics(map), q = musterOf(map, phys); expect(q.spawns.length, map.id).toBeGreaterThan(40);
      for (const s of q.spawns) { expect(Math.hypot(s.x - q.x, s.z - q.z)).toBeLessThanOrEqual(WARMUP.radius); expect(phys.fits(s.x, s.y + 0.01, s.z, BODY.standHeight, BODY.radius)).toBe(true); }
    }
  });
  it("brings people and bots together, gun in hand", () => {
    const { m, crew } = open(), a = m.join(1, "Ada"), b = m.join(2, "Bea"); crew.warm(WARMUP.bots); expect(m.players.size).toBe(2 + WARMUP.bots);
    for (const p of m.players.values()) { expect(p.alive).toBe(true); expect(far(p, m.muster!)).toBeLessThanOrEqual(WARMUP.radius); expect([WP.pistol, WP.knife]).not.toContain(p.sim.weapon); }
    expect(a.sim.weapon).not.toBe(b.sim.weapon); crew.warm(0); expect(m.players.size).toBe(2);
  });
  it("leaves whoever is still in the lobby alone until they join in", () => {
    const { m } = open(), a = m.join(1, "Ada"), b = m.join(2, "Bea"); b.protectedUntil = 0; m.command(1, command(1)); m.tick(); expect(a.protectedUntil).toBe(Infinity);
    m.command(1, command(2, 1)); m.tick(); expect(a.protectedUntil).toBeLessThan(m.tickNo + 60 * 10); expect(joinsIn(command(1))).toBe(false);
  });
  it("bots fight each other there, come back, and nothing counts", () => {
    const { m, crew } = open(); m.join(1, "Ada"); crew.warm(WARMUP.bots); let fell = 0; const up = new Map<number, boolean>();
    for (let i = 0; i < 60 * 40; i++) { crew.drive(); m.tick(); for (const p of m.players.values()) { if (up.get(p.id) && !p.alive) fell++; up.set(p.id, p.alive); } }
    expect(m.phase).toBe("waiting"); expect(fell).toBeGreaterThan(3); for (const p of m.players.values()) { expect(p.kills).toBe(0); expect(far(p, m.muster!)).toBeLessThan(WARMUP.leash + 25); }
  });
  it("is over when the match begins", () => { const { m } = open(); m.join(1, "Ada"); while (m.phase === "waiting") m.tick(); expect(m.muster).toBeNull(); expect(m.players.get(1)!.sim.weapon).toBe(WP.pistol); });
  it("a private match starts on people alone, and its company goes", () => {
    let crew: Crew | null = null; const m = new Match({ isPrivate: true, seed: 4, drop: true, clear: () => crew?.warm(0) }, w, { send: () => {} }); crew = new Crew(m, 9);
    m.join(1, "Ada"); crew.warm(WARMUP.privateBots); expect(m.players.size).toBe(1 + WARMUP.privateBots); expect(m.requestStart(1)).toBe(false);
    m.join(2, "Bea"); expect(m.requestStart(1)).toBe(true); expect([...m.players.keys()]).toEqual([1, 2]);
  });
  it("hands out guns but no rewards", () => { expect(mayAsk("weapon")).toBe(true); expect(mayAsk("streak")).toBe(false); expect(mayAsk("target")).toBe(false); });
});
