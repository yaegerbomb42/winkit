import { describe, expect, it } from "vitest";
import { BRIDGE } from "../shared/src/alder.ts";
import { newHit } from "../shared/src/collide.ts";
import { Build, plan, settle, type Anchor, type Part, type Plan, type Shape } from "../shared/src/stitch.ts";
import { makeWorld } from "../shared/src/world.ts";

const w = makeWorld(), up = (x: number, y: number, z: number): Anchor => ({ x, y, z, nx: 0, ny: 1, nz: 0, part: 0 }); let id = 1;
const put = (b: Build, p: Plan): Part[] => p.parts.map((q) => b.add({ ...q, id: id++, hp: 100, max: 100, owner: "a", name: "A", at: 0, group: 1, bond: 1 }));
const go = (b: Build, p: Anchor, q: Anchor, s: Shape = "auto", reach = 11): Plan => plan(w.space, p, q, s, 0, reach, 1, b);

describe("stitch", () => {
  it("turns a chip in the far ledge into a crossing with one gesture", () => {
    const b = new Build(w.space), h = newHit(); expect(w.space.ray(-9, 121.6, -5, 14.5, -1.75, 0.02, 3, h)).toBe(true); const far = settle(w.space, h); expect(far.x).toBeGreaterThan(BRIDGE.east - 0.4); expect(far.y).toBeCloseTo(120, 1);
    const p = go(b, far, up(-6.5, 120, -5)); expect(p.why).toBe(""); expect(p.shape).toBe("bridge"); expect(p.ok).toBe(true); expect(p.parts.length).toBe(5); expect(p.cost.metal).toBeLessThanOrEqual(40);
    const parts = put(b, p); expect(w.space.support(0, -5, 122, 118, h)).toBe(true);
    // Knock out the piece at one end: most of the crossing folds, the far side stays
    const end = parts.toSorted((m, n) => m.x - n.x)[0]!; const links = b.linksOf(end.id); b.remove(end.id); const fell = b.falling(links); expect(fell.length).toBeGreaterThanOrEqual(2); expect(fell.length).toBeLessThan(4);
    for (const f of fell) b.remove(f); expect(b.falling([...b.parts.keys()])).toEqual([]); for (const k of [...b.parts.keys()]) b.remove(k); expect(b.parts.size).toBe(0);
  });
  it("reads cover on level ground and a ramp up to a ledge", () => {
    const b = new Build(w.space); expect(go(b, up(20, 120.02, 33), up(24, 120.02, 33.5)).shape).toBe("cover"); const c = go(b, up(20, 120.02, 33), up(24, 120.02, 33.5)); expect(c.why).toBe(""); expect(c.ok).toBe(true);
    const r = go(b, up(20.39, 120.02, 30.6), up(21.1, 122.62, 35.03)); expect(r.shape).toBe("ramp"); expect(r.why).toBe("");
  });
  it("refuses with a reason and stands when a post is set", () => {
    const b = new Build(w.space); expect(go(b, up(-45, w.ground.at(-45, 16), 16), up(-42, w.ground.at(-42, 16), 16)).why).toBe("Kept clear for arrivals"); expect(go(b, up(-6, 120, -5), up(-6.2, 120, -5)).why).toBe("Drag to a second point");
    const f = go(b, up(20, 120.02, 30), up(29, 120.02, 30), "wall"); expect(f.ok).toBe(true); put(b, f); const roof = go(b, { ...up(24, 122.72, 30), part: 0 }, up(24, 122.72, 34), "roof"); expect(roof.why).toBe(""); for (const k of [...b.parts.keys()]) b.remove(k);
  });
  it("never leaves anything floating, whatever is taken away", () => {
    const b = new Build(w.space); for (let i = 0; i < 4; i++) { const p = go(b, up(20 + i * 2.4, 120.02, 30), up(20 + i * 2.4, 120.02, 34.8), "wall"); if (p.ok) put(b, p); const r = go(b, up(20 + i * 2.4, 122.73, 30), up(20 + i * 2.4, 122.73, 34.8), "floor"); if (r.ok) put(b, r); } expect(b.parts.size).toBeGreaterThan(8);
    while (b.parts.size) { const k = [...b.parts.keys()][b.parts.size >> 1]!, l = b.linksOf(k); b.remove(k); for (const f of b.falling(l)) b.remove(f); expect(b.falling([...b.parts.keys()])).toEqual([]); }
  });
});
