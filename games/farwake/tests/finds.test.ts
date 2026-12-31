import { expect, test } from "vitest";
import { Finds } from "../shared/src/finds.ts";
import { FIND } from "../shared/src/terrain.ts";
import { makeWorld } from "../shared/src/world.ts";

test("places away from the station are the same on every machine, on level dry ground, and can be entered", () => {
  const a = makeWorld(), b = makeWorld(), kinds = new Set<string>(); let n = 0;
  for (let j = -9; j <= 9; j++) for (let i = -9; i <= 9; i++) {
    const f = a.terrain.find(i, j); expect(b.terrain.find(i, j)).toEqual(f); if (!f) continue; n++; kinds.add(f.kind);
    expect(Math.floor((f.x - f.r - 24) / FIND)).toBe(i); expect(Math.floor((f.z + f.r + 24) / FIND)).toBe(j); expect(Math.hypot(f.x, f.z)).toBeGreaterThan(400);
    for (let k = 0; k < 6; k++) { const x = f.x + Math.cos(k) * f.r * 0.9, z = f.z + Math.sin(k) * f.r * 0.9; expect(Math.abs(a.terrain.height(x, z) - f.y)).toBeLessThan(0.05); expect(a.terrain.water(x, z)).toBeLessThan(f.y); }
    const s = Finds.build(f), t = Finds.build(f); expect(s.items.map((q) => [q.s.x, q.s.y, q.s.z, q.look])).toEqual(t.items.map((q) => [q.s.x, q.s.y, q.s.z, q.look])); expect(s.caches.length).toBeGreaterThan(1); expect(s.caches.length).toBeLessThanOrEqual(8);
    a.finds.raise(i, j); for (const c of s.caches) { expect(a.finds.cache(c.id)).toMatchObject({ x: c.x, kind: c.kind }); let open = 0; for (let k = 0; k < 8; k++) { const x = c.x + Math.cos(k * 0.785) * 1.3, z = c.z + Math.sin(k * 0.785) * 1.3; if (!a.space.ray(x, c.y + 0.9, z, c.x - x, 0, c.z - z, 1.2, { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, mat: 0, solid: null } as never)) open++; } expect(open, `${f.kind} ${f.name}`).toBeGreaterThan(1); }
  }
  expect(n).toBeGreaterThan(20); expect(kinds.size).toBeGreaterThan(4); a.finds.sweep(); expect(a.finds.live.size).toBe(0);
});
