import { beforeAll, describe, expect, it } from "vitest";
import { BTN, KIND, LEVEL, MODE, TICK_RATE, readCommand, readSnapshot } from "@winkit/shared";
import { Predictor } from "../../client/src/predict";
import { pickSpawn } from "../../server/src/game/spawns";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);

describe("server gameplay regressions", () => {
  it("does not send a player back into a recent exposed death site on a lucky roll", () => {
    const { a, b, m, place } = duel();
    place(b, -34, -17);
    const exposed = { ...m.phys.map.spawns[0]!, x: -29, y: 0, z: -17, yaw: 0 }, safe = { ...exposed, x: -39 };
    const map = { ...m.phys.map, spawns: [exposed, safe] };
    const choose = (deaths: typeof exposed[]) => {
      let n = 0;
      return pickSpawn(map, m.phys, a, [a, b], deaths, () => n++ ? 0 : 0.999);
    };
    expect(choose([])).toBe(exposed);
    expect(choose([exposed])).toBe(safe);
  });

  it("reconciles a slide after losing the crouch command and several snapshots", () => {
    const { m, a, place } = duel();
    place(a, -10, 30);
    const p = new Predictor(m.phys);
    const sync = (now: number) => { p.reconcile(readSnapshot(m.snapshot(a.id)), now); m.flushed(); };
    sync(0);
    const loss = 36;
    for (let t = 0; t < 140; t++) {
      const buttons = t === loss ? BTN.crouch : t < loss ? BTN.sprint : 0;
      const now = (t + 1) * 1000 / TICK_RATE;
      const cmd = readCommand(p.step({ buttons, mx: 0, my: t < 75 ? 1 : 0 }, 0, 0, m.tickNo, now))!;
      if (t === loss) expect(p.cur.mode).toBe(MODE.slide);
      else m.command(a.id, cmd);
      m.tick();
      if (t < loss || t > loss + 8) sync(now);
    }
    expect(p.corrections).toBeGreaterThan(0);
    expect(p.cur.mode).toBe(MODE.walk);
    expect(p.cur.z).toBeCloseTo(a.sim.z, 2);
    expect(p.cur.vz).toBeCloseTo(a.sim.vz, 2);
  });

  it.each([0, 3, 6, 12])("uses the current door solid for shots viewing %i ticks ago", delay => {
    for (const open of [true, false]) {
      const g = duel();
      g.place(g.a, 1.5, 4.5);
      g.m.building.ask(g.a.id, { kind: KIND.doorway, i: 0, j: 0, h: 0, turn: 0 });
      g.place(g.a, 1.5, 1.4);
      g.place(g.b, 1.5, -5.5);
      const press = () => { g.input(g.a, { buttons: BTN.use }); g.ticks(1); g.input(g.a, {}); g.ticks(1); };
      if (!open) press();
      g.ticks(24, () => g.input(g.a, {}));
      press();
      expect(g.m.phys.clear(1.5, 1, 1.4, 1.5, 1, -2)).toBe(open);
      g.a.sim.ads = 1;
      g.input(g.a, { ...g.aim(g.a, g.b), buttons: BTN.ads | BTN.fire, view: g.m.tickNo - delay });
      g.ticks(1);
      expect(g.b.health < 100).toBe(open);
    }
  });

  it("lands on walkable ground and can move after a supporting wall collapses", () => {
    const g = duel();
    g.place(g.a, 1.5, 4.5);
    for (const [kind, h] of [[KIND.wall, 0], [KIND.floor, LEVEL]] as const) {
      g.m.building.ask(g.a.id, { kind, i: 0, j: 0, h, turn: 0 });
    }
    expect(g.m.phys.pieces).toBe(2);
    g.place(g.b, 1.5, 1.5);
    g.b.sim.y = LEVEL / 100 + 0.15;
    g.ticks(12);
    expect(g.b.sim.y).toBeGreaterThan(2);
    g.m.building.hurt([[1, 999]]);
    g.ticks(75);
    expect(g.b.sim.grounded).toBeTruthy();
    expect(g.b.sim.y).toBeCloseTo(0, 2);
    g.ticks(45, () => g.input(g.b, { my: 1 }));
    expect(g.b.sim.z).toBeLessThan(-0.5);
  });
});
