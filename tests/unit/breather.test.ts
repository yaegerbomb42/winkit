import { expect, it } from "vitest";
import { Breather } from "../../client/src/breather";

it("a fast machine draws every frame", () => { const b = new Breather(); for (let i = 0; i < 60; i++) expect(b.next(16)).toBeCloseTo(0.016); });
it("a slow picture is followed by a rest as long, and no time is lost", () => {
  const b = new Breather(); expect(b.next(16)).not.toBeNull(); const after = [200, ...Array.from({ length: 13 }, () => 16)].map((ms) => b.next(ms));
  expect(after.slice(0, 13).every((s) => s === null)).toBe(true); expect(after[13]).toBe(0.25);
});
it("never rests for longer than a moment, however long the picture took", () => { const b = new Breather(); b.next(16); b.next(9000); expect(b.next(400)).not.toBeNull(); });
