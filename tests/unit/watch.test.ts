import { describe, expect, it } from "vitest";
import { RemoteWorld } from "../../client/src/remote";

/** People on screen, arriving in this order; those in `hidden` have no picture yet. */
const world = (ids: number[], hidden: number[] = []) => { const w = new RemoteWorld(); for (const id of ids) w.tracks.set(id, { ticks: [], samples: [], out: { id } as never, shown: !hidden.includes(id) }); return w; };
const walk = (w: RemoteWorld, from: number, dir: -1 | 1, steps: number) => Array.from({ length: steps }, () => (from = w.cycle(from, dir)));

describe("choosing whom to watch", () => {
  it("goes through ids in number order, both ways, and round again", () => {
    const w = world([10, 2, 33, 9]); expect(walk(w, 2, 1, 5)).toEqual([9, 10, 33, 2, 9]); expect(walk(w, 2, -1, 5)).toEqual([33, 10, 9, 2, 33]);
  });
  it("copes with nobody and with one person", () => { for (const dir of [1, -1] as const) { expect(world([]).cycle(5, dir)).toBe(0); expect(world([4]).cycle(4, dir)).toBe(4); expect(world([4]).cycle(0, dir)).toBe(4); } });
  it("moves on from someone who died or left", () => { const w = world([1, 2, 3]); w.forget(2); expect(w.cycle(2, 1)).toBe(3); expect(w.cycle(2, -1)).toBe(1); w.forget(3); expect(w.cycle(3, 1)).toBe(1); });
  it("skips people with no picture yet and anyone ruled out", () => { const w = world([1, 2, 3, 4], [2]); expect(w.cycle(1, 1)).toBe(3); expect(w.cycle(1, 1, (id) => id !== 3)).toBe(4); expect(w.cycle(1, 1, () => false)).toBe(0); });
});
