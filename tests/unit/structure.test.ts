import { beforeAll, describe, expect, it } from "vitest";
import { BODY, BTN, KIND, KINDS, LEVEL, Structure, WorldPhysics, boxesOf, chargesLeft, placeOf, siteOf, spendCharges, type Place, type SimState } from "@winkit/shared";
import { at, flatWorld, run } from "./helpers";

let base: WorldPhysics;
beforeAll(async () => { base = await flatWorld((b) => { b.span(15, 21, 0, 3, 16, 16.4, "concrete"); b.span(-21, -15, 0, 0.8, 15, 21, "concrete"); b.span(-30, -26, 0, 5, -30, -26, "concrete"); }); });

const ask = (kind: number, i = 0, j = 0, turn = 0, h = 0): Place => placeOf({ kind, i, j, turn, h })!;
/** Puts pieces up one after another, as a match does. */
const site = (...asked: Place[]) => {
  const w = base.fork(), s = new Structure(); let id = 0;
  const add = (p: Place): number => { const r = siteOf(w, s, p); if (typeof r === "string") throw new Error(r); s.put(++id, r.place, r.grounded); w.putPiece(id, boxesOf(r.place)); return id; };
  asked.forEach(add); return { w, s, add };
};
/** Walks north for a while from the middle of the cell south of the first one. */
const walk = (w: WorldPhysics, ticks = 90, buttons = 0, x = 1.5): SimState => { const s = at(x, 4.5); run(s, w, ticks, { my: 1, buttons }); return s; };

describe("what somebody asks to build", () => {
  it("is refused unless it is a piece at a place", () => {
    for (const bad of [null, 1, [], {}, { kind: 0 }, { kind: KINDS, i: 0, j: 0, turn: 0, h: 0 }, { kind: 0, i: 0.5, j: 0, turn: 0, h: 0 }, { kind: 0, i: 0, j: 0, turn: 4, h: 0 }, { kind: 0, i: 0, j: 0, turn: 0, h: NaN }, { kind: 0, i: 1e9, j: 0, turn: 0, h: 0 }, { kind: "0", i: 0, j: 0, turn: 0, h: 0 }]) expect(placeOf(bad)).toBeNull();
  });
  it("names the same wall from either side of it", () => {
    expect(ask(KIND.wall, 0, 0, 2)).toEqual(ask(KIND.wall, 0, 1, 0)); expect(ask(KIND.wall, 0, 0, 3)).toEqual(ask(KIND.wall, 1, 0, 1)); expect(ask(KIND.floor, 0, 0, 3)).toEqual(ask(KIND.floor));
  });
});

describe("pieces", () => {
  it("a wall stops people, who cannot climb it, and bullets", () => {
    const { w } = site(ask(KIND.wall, 0, 0, 2)); expect(walk(w, 150, BTN.jump).z).toBeGreaterThan(3); expect(w.clear(1.5, 1, 5, 1.5, 1, 1)).toBe(false);
  });
  it("nor from a floor in front of it", () => { const { w } = site(ask(KIND.wall, 0, 0, 2), ask(KIND.floor, 0, 1)); expect(walk(w, 150, BTN.jump).z).toBeGreaterThan(3); });
  it("a half wall covers somebody crouching and can be vaulted", () => {
    const { w } = site(ask(KIND.half, 0, 0, 2)); expect(w.clear(1.5, BODY.crouchEye, 5, 1.5, BODY.crouchEye, 1)).toBe(false); expect(w.clear(1.5, BODY.standEye, 5, 1.5, BODY.standEye, 1)).toBe(true);
    const s = at(1.5, 4.5); run(s, w, 25, { my: 1 }); run(s, w, 1, { my: 1, buttons: BTN.jump }); run(s, w, 90, { my: 1 }); expect(s.z).toBeLessThan(2.5);
  });
  it("a doorway lets people through in the middle and nowhere else", () => {
    const { w } = site(ask(KIND.doorway, 0, 0, 2)); expect(walk(w).z).toBeLessThan(1); expect(walk(w, 90, 0, 0.4).z).toBeGreaterThan(3);
  });
  it("a window lets bullets through and nobody else", () => {
    const { w } = site(ask(KIND.window, 0, 0, 2)); expect(w.clear(1.5, 1.6, 5, 1.5, 1.6, 1)).toBe(true); expect(w.clear(1.5, 0.6, 5, 1.5, 0.6, 1)).toBe(false); expect(walk(w).z).toBeGreaterThan(3);
  });
  it("a ramp carries people up to a floor on the next level, whichever way it is turned", () => {
    for (const turn of [0, 1, 2, 3]) {
      const dx = [0, -1, 0, 1][turn]!, dz = [-1, 0, 1, 0][turn]!, { w } = site(ask(KIND.ramp, 0, 0, turn), ask(KIND.floor, dx, dz, 0, LEVEL));
      const s = at(1.5 - dx * 3, 1.5 - dz * 3); run(s, w, 70, { my: 1, yaw: (turn * Math.PI) / 2 }); expect(s.y, `turn ${turn}`).toBeCloseTo(LEVEL / 100 + 0.15, 1);
    }
  });
  it("a roof can be walked over", () => { const { w } = site(ask(KIND.roof)); let top = 0; const s = at(1.5, 4.5); run(s, w, 60, { my: 1 }, () => { top = Math.max(top, s.y); }); expect(top).toBeGreaterThan(1.3); expect(s.z).toBeLessThan(0); });
});

describe("where a piece goes", () => {
  it("the first takes its height from the ground, the next from what it touches", () => {
    const { s, w } = site(ask(KIND.wall, 0, 0, 0, 80)); expect(s.at(1)!.h).toBe(0);
    expect(siteOf(w, s, ask(KIND.floor, 0, 0, 0, 260))).toMatchObject({ place: { h: LEVEL }, grounded: false });
  });
  it("takes the height of a step it stands on", () => { const { s } = site(ask(KIND.floor, -6, 5, 0, 50)); expect(s.at(1)!.h).toBe(80); });
  it("not in the air, not twice in one place, not through a wall of the map, not off the map", () => {
    const { s, w } = site(ask(KIND.wall)), no = (p: Place) => siteOf(w, s, p);
    expect(no(ask(KIND.floor, 0, 0, 0, 900))).toBe("support"); expect(no(ask(KIND.window))).toBe("taken"); expect(no(ask(KIND.wall, 5, 5, 1))).toBe("map"); expect(no(ask(KIND.wall, 6, 5, 1))).toBe("map"); expect(no(ask(KIND.floor, 40, 0))).toBe("map");
    expect(no(ask(KIND.floor, -10, -10))).not.toMatchObject({ place: { h: 0 } });
  });
  it("only where pieces share an edge: a ramp's side holds nothing up", () => {
    const { s, w } = site(ask(KIND.ramp)); expect(siteOf(w, s, ask(KIND.floor, 0, -1, 0, LEVEL))).toMatchObject({ grounded: false }); expect(siteOf(w, s, ask(KIND.floor, 1, 0, 0, LEVEL))).toBe("support");
  });
});

describe("holding up", () => {
  const tower = () => site(ask(KIND.wall), ask(KIND.floor, 0, 0, 0, LEVEL), ask(KIND.wall, 0, 0, 0, LEVEL), ask(KIND.floor, 0, 0, 0, 2 * LEVEL));
  it("takes everything along that has lost the ground", () => { const { s } = tower(); expect(s.remove([1]).sort()).toEqual([1, 2, 3, 4]); expect(s.size).toBe(0); });
  it("spares what still stands on something else", () => {
    const { s, add } = tower(), other = add(ask(KIND.wall, 0, 0, 2)); expect(s.remove([1])).toEqual([1]); expect(s.remove([other]).sort()).toEqual([2, 3, 4, other]);
  });
  it("a ring in the air does not hold itself up", () => {
    const { s } = site(ask(KIND.wall), ask(KIND.floor, 0, 0, 0, LEVEL), ask(KIND.floor, 1, 0, 0, LEVEL), ask(KIND.floor, 1, 1, 0, LEVEL), ask(KIND.floor, 0, 1, 0, LEVEL)); expect(s.remove([1])).toHaveLength(5);
  });
  it("forgets what is gone", () => { const { s } = tower(); expect(s.remove([9])).toEqual([]); s.clear(); expect(s.size).toBe(0); expect(s.touching(ask(KIND.floor, 0, 0, 0, LEVEL))).toBeNull(); });
});

describe("charges", () => {
  const r = { charges: 12, recharge: 4 };
  it("run out, and come back one at a time", () => {
    let full = 0; for (let i = 0; i < 12; i++) full = spendCharges(full, 1000, 1, r)!; expect(chargesLeft(full, 1000, r)).toBe(0); expect(spendCharges(full, 1000, 1, r)).toBeNull();
    expect(chargesLeft(full, 1239, r)).toBe(0); expect(chargesLeft(full, 1240, r)).toBe(1); expect(chargesLeft(full, 1000 + 12 * 240, r)).toBe(12); expect(chargesLeft(full, 99999, r)).toBe(12);
  });
  it("are spent together or not at all", () => { const full = spendCharges(0, 1000, 10, r)!; expect(spendCharges(full, 1000, 3, r)).toBeNull(); expect(chargesLeft(spendCharges(full, 1000, 2, r)!, 1000, r)).toBe(0); });
});

