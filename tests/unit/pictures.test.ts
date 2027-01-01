import { describe, expect, it } from "vitest";
import { LADDER, STREAKS } from "@winkit/shared";
import { GUIDE } from "../../client/src/menu-html";
import { streakArt, tierColor } from "../../client/src/streak-art";

describe("pictures of the kill streaks", () => {
  it("gives every streak a picture of its own, and dearer ones another colour", () => { const arts = STREAKS.map((s) => streakArt(s.id)); expect(new Set(arts).size).toBe(STREAKS.length); expect(new Set([1, 6, 13].map(tierColor)).size).toBe(3); for (const a of arts) expect(a).toMatch(/^<svg.*(path|circle).*<\/svg>$/s); });
  it("draws nothing that is not a number", () => { for (const s of STREAKS) expect(streakArt(s.id)).not.toMatch(/NaN|undefined/); });
  it("shows all of them in the guide, in few words", () => { for (const s of LADDER) { expect(GUIDE).toContain(s.name); expect(s.summary.split(" ").length).toBeLessThanOrEqual(9); } });
});
