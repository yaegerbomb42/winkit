import { beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_SIZE } from "@winkit/shared";
import { Crew } from "../../server/src/game/crew";
import { loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);

/** Counts sight checks while `run` runs. */
function rays(g: ReturnType<typeof setup>, run: () => void): number {
  const phys = g.m.phys, clear = phys.clear; let n = 0;
  phys.clear = (...a) => { n++; return clear.apply(phys, a); };
  try { run(); } finally { phys.clear = clear; }
  return n;
}

describe("who has a clear line to whom", () => {
  it("notices within a tenth of a second that somebody far off comes into view or goes out of it", () => {
    const g = setup(2); g.live(); const [a, b] = g.p as [any, any]; a.protectedUntil = b.protectedUntil = Infinity;
    g.place(a, 70, -90); g.place(b, 70, -140); g.ticks(6); expect(a.visible.has(b.id)).toBe(true); expect(b.visible.has(a.id)).toBe(true);
    g.place(b, -160, 78); g.ticks(6); expect(a.visible.has(b.id)).toBe(false); expect(b.visible.has(a.id)).toBe(false);
  });
  it("spreads its work: a full match never checks everybody in one tick", () => {
    const g = setup(20, "meridian"), crew = new Crew(g.m, 3); crew.staff(PUBLIC_SIZE); g.live(); g.ticks(12);
    const each = Array.from({ length: 24 }, () => rays(g, () => g.ticks(1)));
    expect(each.reduce((n, x) => n + x, 0)).toBeGreaterThan(0); expect(Math.max(...each)).toBeLessThan(400);
  });
});
