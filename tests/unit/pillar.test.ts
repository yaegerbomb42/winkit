import { describe, expect, it } from "vitest";
import { PILLAR, pillarScale } from "../../client/src/render/pillar";

describe("the light over a dead player's weapon", () => {
  it("is no bigger than any loot's glow for somebody standing at it", () => { for (const d of [0, 1, PILLAR.near]) expect(pillarScale(d)).toEqual({ width: 1, height: 1 }); });
  it("is a tall pillar from afar", () => { expect(pillarScale(PILLAR.far)).toEqual({ width: PILLAR.width, height: PILLAR.height }); expect(pillarScale(PILLAR.range)).toEqual(pillarScale(PILLAR.far)); });
  it("grows without a jump in between", () => { let last = 1; for (let d = 0; d <= PILLAR.far; d += 0.5) { const { height } = pillarScale(d); expect(height).toBeGreaterThanOrEqual(last); expect(height - last).toBeLessThan(PILLAR.height / 6); last = height; } });
});
