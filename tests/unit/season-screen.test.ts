import { describe, expect, it } from "vitest";
import { COSMETICS, FREE, PLAIN, daresOf, type Profile, type Progress } from "@winkit/shared";
import { cardHtml, daresHtml, lockerHtml, starsHtml, trackHtml } from "../../client/src/season-html";

const NOW = Date.UTC(2027, 0, 5, 12);
const profile = (o: Partial<Profile> = {}): Profile => ({ season: 0, stars: 0, finished: 0, wins: 0, best: 0, owned: FREE, look: PLAIN, day: "2027-01-05", dares: [0, 0, 0], ...o });
const progress = (o: Partial<Progress> = {}): Progress => ({ profile: profile({ stars: 5 }), from: 2, gained: [["Match finished", 1], ["Victory", 2]], unlocked: [], close: "", ...o });

describe("season card on the menu", () => {
  it("tells a newcomer how to get the founder skin", () => { expect(cardHtml(profile(), NOW)).toContain("Finish 3 matches"); });
  it("counts down what is left of it", () => { expect(cardHtml(profile({ finished: 2 }), NOW)).toContain("Finish 1 match "); });
  it("names the next reward once the founder skin is theirs", () => { const h = cardHtml(profile({ finished: 9, stars: 7, owned: [...FREE, "founder", "paint", "ketchup"] }), NOW); expect(h).toContain("Traffic cone"); expect(h).toContain("5 stars"); });
  it("says so when the track is done", () => { const all = Object.values(COSMETICS).flat().map((c) => c.id); expect(cardHtml(profile({ stars: 300, owned: all }), NOW)).toContain("everything"); });
  it("is honest between two seasons", () => { expect(cardHtml(profile({ season: -1 }), NOW)).toContain("between seasons"); });
});
describe("season screen", () => {
  it("shows every reward of the track, and which are theirs", () => { const h = trackHtml(profile({ stars: 7, owned: [...FREE, "paint", "ketchup"] })); expect(h.match(/<li/g)).toHaveLength(14); expect(h.match(/class="got"/g)).toHaveLength(2); });
  it("shows today's dares with how far each has come", () => { const d = daresOf("2027-01-05"), h = daresHtml(profile({ dares: [d[0]!.goal, 0, 0] })); expect(h.match(/<li/g)).toHaveLength(3); expect(h).toContain("Done"); expect(h).toContain(`0 of ${d[1]!.goal}`); });
  it("offers only what is owned, and says how to get the rest", () => { const h = lockerHtml("skin", profile({ owned: [...FREE, "founder"] })); expect(h.match(/disabled/g)).toHaveLength(COSMETICS.skin.length - 2); expect(h).toContain("10 wins"); expect(h).toContain("12 stars"); expect(lockerHtml("skin", profile())).toContain("Finish 3 matches"); });
  it("does not promise the founder skin once its season is over", () => { expect(lockerHtml("skin", profile({ season: -1 }))).toContain("Season 0 only"); });
  it("marks what is worn", () => { expect(lockerHtml("skin", profile()).match(/aria-pressed="true"/g)).toHaveLength(1); });
});
describe("stars on the end screen", () => {
  it("lists what brought them and what they opened", () => { const h = starsHtml(progress({ unlocked: ["paint"], close: "2nd place, your best yet" })); expect(h).toContain("+3"); expect(h).toContain("Victory"); expect(h).toContain("Pink splat"); expect(h).toContain("2nd place, your best yet"); });
  it("stays empty when the match brought nothing", () => { expect(starsHtml(progress({ from: 5, gained: [] }))).toBe(""); });
});
