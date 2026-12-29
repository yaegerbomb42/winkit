import { describe, expect, it } from "vitest";
import { spring } from "@winkit/shared";

const settle = (dt: number, seconds: number): number[] => { let s = { at: 0, v: -0.9 }; const seen: number[] = []; for (let t = 0; t < seconds; t += dt) { s = spring(s.at, s.v, 220, 20, dt); seen.push(s.at); } return seen; };

describe("the spring under camera and gun", () => {
  it("comes to rest at any frame rate, also at four frames a second", () => { for (const dt of [1 / 240, 1 / 60, 1 / 20, 0.1, 0.25]) { const a = settle(dt, 4); expect(Math.max(...a.map(Math.abs)), `dt ${dt}`).toBeLessThan(0.1); expect(Math.abs(a.at(-1)!)).toBeLessThan(1e-4); } });
  it("dips about as deep at 30 as at 240 frames a second", () => { const deep = (dt: number): number => Math.min(...settle(dt, 1)); expect(deep(1 / 30)).toBeCloseTo(deep(1 / 240), 1); });
});
