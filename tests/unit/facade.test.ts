import { describe, expect, it } from "vitest";
import { MapBuilder, buildMapMeshes, type MapBox } from "@winkit/shared";
import { dressHouse, trimRooms, type Shell } from "../../shared/src/map/facade";

const F = 3.25, WINDOW = { w: 1.5, y: 0.95, h: 1.25 }, DOOR = { w: 1.7, h: 2.35 };
const shell = (o: Partial<Shell> = {}): Shell => ({
  x0: 10, x1: 26, z0: -20, z1: -8, floors: 2, storey: F, mat: "brick", use: "home", flatRoof: true, seed: 5,
  ops: [0, 1].map((k) => ({ n: [{ at: 13, ...WINDOW }, k ? { at: 19, ...WINDOW } : { at: 19, ...DOOR }, { at: 23.4, ...WINDOW }], s: [{ at: 14, ...WINDOW }], w: [{ at: -14, ...WINDOW }], e: [{ at: -11, ...WINDOW }] })), ...o,
});
const dressed = (s: Shell): MapBox[] => { const b = new MapBuilder("Test", "test", 60, 60); dressHouse(b, s); trimRooms(b, s, 0); return b.map.boxes; };
const VARIANTS = [shell(), shell({ mat: "plaster", seed: 8 }), shell({ mat: "concrete", use: "office", seed: 2 }), shell({ use: "shop", seed: 11 }), shell({ flatRoof: false, floors: 1 })];

describe("what buildings are dressed with", () => {
  it("is only ever drawn: cover, bullets and movement stay as they were", () => { for (const s of VARIANTS) for (const b of dressed(s)) expect(b.move || b.shot).toBe(false); });
  it("leaves every window and door open to see and shoot through", () => {
    for (const s of VARIANTS) for (const b of dressed(s)) s.ops.forEach((ops, k) => {
      for (const [side, list] of Object.entries(ops)) for (const o of list) {
        const alongX = side === "n" || side === "s", wall = { n: s.z0, s: s.z1, w: s.x0, e: s.x1 }[side as "n"], [c, half] = alongX ? [b.x, b.sx / 2] : [b.z, b.sz / 2], [off, deep] = alongX ? [b.z, b.sz / 2] : [b.x, b.sx / 2], y = k * F + (o.y ?? 0);
        const across = Math.abs(c - o.at) < half + o.w / 2 - 0.01, level = b.y + b.sy / 2 > y + 0.01 && b.y - b.sy / 2 < y + o.h - 0.01, at = Math.abs(off - wall) < deep + 0.6;
        expect(across && level && at, `${side}${k} ${JSON.stringify(b)}`).toBe(false);
      }
    });
  });
  it("differs from house to house but never from one build to the next", () => {
    const plaster = (seed: number): string => JSON.stringify(dressed(shell({ mat: "plaster", seed }))); expect(plaster(3)).toBe(plaster(3)); expect(new Set([1, 2, 3, 4].map(plaster)).size).toBeGreaterThan(1);
  });
  it("costs no more than a few hundred triangles a storey", () => {
    for (const s of VARIANTS) { const b = new MapBuilder("Test", "test", 60, 60); dressHouse(b, s); expect(buildMapMeshes(b.map).reduce((n, m) => n + m.index.length / 3, 0) / s.floors).toBeLessThan(600); }
  });
});
