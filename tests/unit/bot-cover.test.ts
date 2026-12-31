import { beforeAll, describe, expect, it, vi } from "vitest";
import { BTN, TICK_RATE, eyePosition } from "@winkit/shared";
import { Bot } from "../../server/src/game/bot";
import { findCover } from "../../server/src/game/cover";
import { Nav } from "../../server/src/game/nav";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);

// Both players can see along the end of the yard's short wall. Moving south hides the bot.
function corner() {
  const g = duel(), nav = new Nav(g.m.phys);
  g.place(g.a, -34, -21, Math.PI / 2);
  g.place(g.b, -43, -21);
  const bot = new Bot(g.a.id, 1, 5, nav);
  const drive = (n: number) => g.ticks(n, () => g.m.command(g.a.id, bot.think(g.m)!));
  return { ...g, nav, bot, drive };
}

describe("combat cover", () => {
  it("chooses reachable shelter on either search order and never paths through a wall", () => {
    const { a, b, m, nav } = corner();
    const eye = eyePosition(b.sim);
    for (const side of [-1, 1]) {
      const at = findCover(m, nav, a.sim, eye, side)!;
      expect(nav.walkable(a.sim, at)).toBe(true);
      expect(m.phys.clear(eye.x, eye.y, eye.z, at.x, 1.6, at.z)).toBe(false);
    }
    const walk = vi.spyOn(nav, "walkable").mockReturnValue(false);
    expect(findCover(m, nav, a.sim, eye, 1)).toBeNull();
    expect(walk.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("rejects fallout, airborne starts and elevated floors", () => {
    const { a, b, m, nav } = corner();
    const seek = () => findCover(m, nav, a.sim, eyePosition(b.sim), 1);
    a.sim.grounded = 0;
    expect(seek()).toBeNull();
    a.sim.grounded = 1; a.sim.y = 4;
    expect(seek()).toBeNull();
    a.sim.y = 0;
    m.zone = { start: m.tickNo, x: 0, z: 0, pocketAt: 100, closeAt: 120,
      blasts: [{ x: -34, z: -18, at: 0, near: 20, full: 30 }] };
    expect(seek()).toBeNull();
  });

  it("moves behind the wall to reload under fire and holds there", () => {
    const { a, b, m, bot, drive } = corner();
    bot.think(m);
    a.health = 85; a.sim.ammo = 0;
    drive(48);
    expect(bot.targeting).toBe(b.id);
    expect(a.sim.reload).toBeGreaterThan(0);
    const hidden = () => !m.phys.clear(b.sim.x, 1.6, b.sim.z, a.sim.x, 1.6, a.sim.z);
    expect(hidden()).toBe(true);
    for (let t = 0; t < 3 * TICK_RATE && a.sim.reload > 0; t++) {
      drive(1);
      expect(hidden()).toBe(true);
    }
    expect(a.sim.ammo).toBeGreaterThan(0);
  });

  it("waits to react when smoke clears, then resumes fire", () => {
    const { a, bot, m, ticks } = corner();
    bot.think(m); a.health = 90;
    const fire = (n: number) => {
      let shots = 0;
      ticks(n, () => { if (bot.think(m)!.buttons & BTN.fire) shots++; });
      return shots;
    };
    expect(fire(70)).toBeGreaterThan(0);
    const smoke = vi.spyOn(m.gadgets, "hides").mockReturnValue(true);
    expect(fire(36)).toBe(0);
    smoke.mockRestore();
    expect(fire(8)).toBe(0);
    expect(fire(50)).toBeGreaterThan(0);
  });

  it("stops firing at the first missed sight check and ignores hidden movement", () => {
    function trace(z: number) {
      const g = corner(), { a, b, bot, m } = g;
      bot.think(m); a.health = 90;
      let fired = false;
      g.ticks(80, () => { if (bot.think(m)!.buttons & BTN.fire) fired = true; });
      expect(fired).toBe(true);
      g.place(b, -39, z);
      expect(m.phys.clear(a.sim.x, 1.6, a.sim.z, b.sim.x, 1.3, b.sim.z)).toBe(false);
      const aim: number[] = [];
      g.ticks(32, () => {
        const c = bot.think(m)!;
        expect(c.buttons & BTN.fire).toBe(0);
        aim.push(c.yaw);
      });
      expect(bot.targeting).toBe(b.id);
      g.ticks(70, () => bot.think(m));
      expect(bot.targeting).toBe(0);
      expect(bot.headedFor).toMatchObject({ x: -43, z: -21 });
      return aim;
    }
    expect(trace(-17)).toEqual(trace(-12));
  });
});
