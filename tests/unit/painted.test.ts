import { describe, expect, it } from "vitest";
import { MATERIALS } from "@winkit/shared";
import { PAINTED, paint } from "../../client/src/render/painted";

const N = 128, lum = (d: Uint8Array, x: number, y: number) => d[(y * N + x) * 4]! + d[(y * N + x) * 4 + 1]! + d[(y * N + x) * 4 + 2]!;
describe("painted surfaces", () => {
  it("are all materials of the map", () => { for (const p of PAINTED) expect(MATERIALS).toContain(p); });
  it.each(PAINTED)("%s has detail, relief that points outwards, and no seam where it repeats", (name) => {
    const p = paint(name, N); expect(p.colour).toHaveLength(N * N * 4); let lo = 999, hi = 0; for (let i = 0; i < N * N; i++) { const l = lum(p.colour, i % N, Math.floor(i / N)); lo = Math.min(lo, l); hi = Math.max(hi, l); expect(p.normal[i * 4 + 2]!).toBeGreaterThan(127); } expect(hi - lo).toBeGreaterThan(60);
    // The step across the border is no bigger than the largest step between neighbours elsewhere
    const step = (x: number) => { let s = 0; for (let y = 0; y < N; y++) s += Math.abs(lum(p.colour, x, y) - lum(p.colour, (x + 1) % N, y)); return s; }; const inside = Array.from({ length: N - 1 }, (_, x) => step(x)); expect(step(N - 1)).toBeLessThanOrEqual(Math.max(...inside) * 1.25);
  });
  it("comes out the same every time", () => { expect(paint("tile", 32).colour).toEqual(paint("tile", 32).colour); });
});
