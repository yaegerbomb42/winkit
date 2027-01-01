import { describe, expect, it } from "vitest";
import { CAUSE, WP } from "@winkit/shared";
import { Dares, DARE_XP } from "../../client/src/dares";
import { HEAT, Overdrive } from "../../client/src/overdrive";
import { named } from "../../client/src/nametag";

const kill = (o: Partial<Parameters<Dares["kill"]>[0]> = {}) => ({ killer: 1, victim: 2, region: 1, distance: 12, weapon: WP.pistol, left: 9, sides: 9, ...o });

describe("names over heads", () => {
  const other = { talking: false, watching: false };
  it("give nobody's place away in a match, a bot's no more than a person's", () => expect(named(other)).toBe(false));
  it("are there for teammates, for whoever talks, and for whoever only watches", () => { expect(named({ ...other, mate: true })).toBe(true); expect(named({ ...other, talking: true })).toBe(true); expect(named({ ...other, watching: true })).toBe(true); });
});

describe("overdrive", () => {
  it("climbs with hits and kills, and says so once per step", () => {
    const o = new Overdrive(); o.hit(40, 0); expect(o.level).toBe(0);
    const up = [0, 1, 2, 3, 4].map(() => o.kill(0, 0)); expect(o.level).toBe(3); expect(up.filter((n) => n > 0)).toEqual([1, 2, 3]);
  });
  it("cools down only after a pause, and is gone when you die", () => {
    const o = new Overdrive(); for (let i = 0; i < 4; i++) o.kill(1, 0); o.update(HEAT.hold * 1000 - 1, 0.1); expect(o.heat).toBe(1);
    o.update(HEAT.hold * 1000 + 1, 1); expect(o.heat).toBeLessThan(1); o.reset(); expect([o.heat, o.level]).toEqual([0, 0]);
  });
  it("beats faster the hotter it is, and not at all when cold", () => {
    const o = new Overdrive(); expect(o.beat(1000)).toBe(false); for (let i = 0; i < 4; i++) o.kill(1, 0);
    expect(o.beat(1000)).toBe(true); expect(o.beat(1010)).toBe(false); expect(o.beat(1000 + HEAT.beat[3])).toBe(true); expect(HEAT.beat[3]).toBeLessThan(HEAT.beat[2]);
  });
});

describe("dares", () => {
  it("always has one going, pays when it is met, and moves on to another", () => {
    const d = new Dares(() => 0); const first = d.now; expect(first.text).toBeTruthy();
    let paid = 0; for (let i = 0; i < 40 && !paid; i++) paid = d.kill(kill({ region: 0, distance: 60 }), i * 100) + d.hit(0) + d.crate();
    expect(paid).toBe(DARE_XP); expect(d.now.id).not.toBe(first.id); expect(d.done).toBe(1);
  });
  it("counts only what it asks for", () => {
    const d = new Dares(() => 0); d.set("head"); expect(d.kill(kill(), 0)).toBe(0); expect(d.kill(kill({ region: 0, weapon: CAUSE.dog }), 0)).toBe(0); expect(d.kill(kill({ region: 0 }), 0)).toBe(DARE_XP);
  });
  it("every dare can be met", () => {
    for (const id of Dares.ids) {
      const d = new Dares(() => 0.5); d.set(id); let paid = 0;
      for (let i = 0; i < 60 && !paid; i++) paid = Math.max(d.kill(kill({ region: 0, distance: i % 2 ? 50 : 3, weapon: i % 3 ? WP.pistol : WP.knife }), i * 100), paid || d.hit(0), paid || d.crate(), paid || d.pickup(), paid || d.survivedBlast());
      expect(paid, id).toBe(DARE_XP);
    }
  });
});
