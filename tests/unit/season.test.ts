import { describe, expect, it } from "vitest";
import { COSMETICS, DARES_A_DAY, FOUNDER, GOLD, PLAIN, SEASONS, SLOTS, STARS, cosmetic, dayOf, daresOf, isPass, nextReward, packLook, seasonAt, starsFor, unpackLook, wear, type MatchFacts, type Profile } from "@winkit/shared";
import { fresh, settle } from "../../server/src/season/progress";

const DAY = Date.UTC(2027, 0, 5, 12), NEXT = DAY + 86400000, AFTER = SEASONS[0]!.to + 1;
const facts = (o: Partial<MatchFacts> = {}): MatchFacts => ({ place: 30, won: false, kills: 0, headshots: 0, dealt: 0, taken: 0, longest: 0, ran: 200, crates: 0, drums: 0, blade: 0, road: 0, ...o });
const stars = (f: MatchFacts): number => starsFor(f).reduce((n, [, s]) => n + s, 0);
const play = (p: Profile, n: number, f = facts(), now = DAY): Profile => Array.from({ length: n }).reduce<Profile>((q) => settle(q, f, now).profile, p);

describe("the list of things to wear", () => {
  it("has no id twice and rewards only things that exist", () => {
    const ids = SLOTS.flatMap((s) => COSMETICS[s].map((x) => x.id)); expect(new Set(ids).size).toBe(ids.length);
    for (const s of SEASONS) { expect(s.track.every((t) => cosmetic(t.id))).toBe(true); expect(s.track.map((t) => t.stars)).toEqual([...s.track.map((t) => t.stars)].sort((a, b) => a - b)); }
    expect(SEASONS[0]!.track.some((t) => t.id === FOUNDER.id || t.id === GOLD.id)).toBe(false);
  });
  it("travels as one number and back", () => {
    const l = { skin: 7, crater: 3, trail: 2, pose: 1 }; expect(unpackLook(packLook(l))).toEqual(l); expect(unpackLook(packLook(PLAIN))).toEqual(PLAIN); expect(unpackLook(0xffffffff)).toEqual(PLAIN);
  });
  it("lets nobody wear what they do not own", () => {
    expect(wear(PLAIN, { skin: 1, trail: 1 }, ["ketchup"])).toEqual({ ...PLAIN, trail: 1 }); expect(wear({ ...PLAIN, skin: 3 }, { skin: 0 }, ["cone"])).toEqual(PLAIN);
    for (const bad of [null, "x", { skin: "1" }, { skin: 99 }, { skin: -1 }, { skin: 0.5 }]) expect(wear({ ...PLAIN, skin: 3 }, bad, ["cone"])).toEqual({ ...PLAIN, skin: 3 });
  });
});

describe("stars", () => {
  it("come for finishing, placing, winning and kills, never for standing around", () => {
    expect(stars(facts())).toBe(STARS.finish); expect(stars(facts({ place: 9 }))).toBe(2); expect(stars(facts({ place: 2, kills: 5 }))).toBe(4); expect(stars(facts({ place: 1, won: true }))).toBe(6);
    expect(stars(facts({ kills: 40 }))).toBe(STARS.finish + STARS.killsMost); expect(stars(facts({ ran: 3, place: 2 }))).toBe(0);
  });
});

describe("a match, settled", () => {
  it("adds up and leaves the old profile alone", () => {
    const p = fresh(DAY), r = settle(p, facts({ place: 8 }), DAY); expect(p.stars).toBe(0); expect(r.from).toBe(0); expect(r.profile).toMatchObject({ finished: 1, wins: 0, best: 8 }); expect(r.profile.stars).toBeGreaterThanOrEqual(2); expect(r.unlocked).toContain("paint");
  });
  it("gives the founder skin after three matches of the first season, and never later", () => {
    expect(play(fresh(DAY), 2).owned).not.toContain("founder"); expect(play(fresh(DAY), 3).owned).toContain("founder"); expect(play(fresh(AFTER), 9, facts(), AFTER).owned).not.toContain("founder");
  });
  it("gives the gold skin for the tenth win", () => {
    const won = facts({ place: 1, won: true }), nine = play(fresh(DAY), 9, won); expect(nine.owned).not.toContain("golden"); const r = settle(nine, won, DAY); expect(r.unlocked).toContain("golden"); expect(settle(r.profile, won, DAY).unlocked).not.toContain("golden");
  });
  it("counts nothing for somebody who did not take part", () => { const p = fresh(DAY), r = settle(p, facts({ ran: 0 }), DAY); expect(r.profile).toEqual(p); expect(r.gained).toEqual([]); });
  it("keeps what is owned when the season ends, and starts the next count at nothing", () => {
    const p = play(fresh(DAY), 5), r = settle(p, facts({ place: 1, won: true }), AFTER); expect(r.profile.owned).toEqual(expect.arrayContaining([...p.owned])); expect(r.profile).toMatchObject({ season: -1, stars: 0, wins: 1 }); expect(r.gained).toEqual([]);
  });
  it("unlocks everything it passes at once", () => { const p = { ...fresh(DAY), stars: 1 }, r = settle({ ...p, stars: 11 }, facts({ place: 1, won: true }), DAY); expect(r.unlocked).toEqual(expect.arrayContaining(["paint", "ketchup", "cone"])); });
});

describe("the dares of the day", () => {
  it("are three different ones, the same for everybody, and others on other days", () => {
    const a = daresOf("2027-01-05"); expect(a).toHaveLength(DARES_A_DAY); expect(new Set(a.map((d) => d.id)).size).toBe(DARES_A_DAY); expect(daresOf("2027-01-05")).toEqual(a);
    expect(new Set(Array.from({ length: 30 }, (_, i) => daresOf(dayOf(DAY + i * 86400000)).map((d) => d.id).join())).size).toBeGreaterThan(20);
  });
  it("pay once, and start again the next day without any penalty", () => {
    const all = facts({ place: 4, kills: 6, headshots: 3, dealt: 900, taken: 500, longest: 50, ran: 2000, crates: 2, drums: 2, blade: 1 }), dares = daresOf(dayOf(DAY));
    const first = settle(fresh(DAY), all, DAY), met = dares.filter((d) => d.adds(all) >= d.goal), paid = first.gained.filter(([t]) => t.startsWith("Dare")); expect(paid).toHaveLength(met.length); expect(met.length).toBeGreaterThan(0);
    const again = settle(first.profile, all, DAY).gained.filter(([t]) => t.startsWith("Dare")); for (const d of met) expect(again.some(([t]) => t.includes(d.text))).toBe(false);
    const next = settle(first.profile, facts({ ran: 40 }), NEXT); expect(next.profile.day).toBe(dayOf(NEXT)); expect(next.profile.stars).toBeGreaterThan(first.profile.stars);
  });
});

describe("the line about what was close", () => {
  const quiet = (o: Partial<Profile> = {}): Profile => ({ ...fresh(DAY), finished: 9, best: 5, owned: [...fresh(DAY).owned, "founder"], stars: 100, dares: [0, 0, 0], ...o });
  it("tells the truth about a second place", () => { expect(settle(quiet(), facts({ place: 2 }), DAY).close).toMatch(/2nd place, your best yet/); expect(settle(quiet({ best: 1 }), facts({ place: 2 }), DAY).close).toMatch(/^2nd place\b(?!.*best)/); });
  it("counts down to the founder skin and the next reward", () => {
    expect(settle({ ...fresh(DAY), finished: 1, best: 3 }, facts(), DAY).close).toMatch(/1 more match.*Founder/); expect(settle(quiet({ stars: 113, owned: [...quiet().owned, "paint", "ketchup", "cone", "hop", "lemon", "flamingo", "mint", "bee"] }), facts({ ran: 31 }), DAY).close).toMatch(/1 star from Rotisserie/);
  });
});

describe("passes and seasons", () => {
  it("knows a pass when it sees one", () => { expect(isPass("0123456789abcdef0123456789abcdef")).toBe(true); for (const bad of ["", "x", 5, null, "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef0123456789abcdef0"]) expect(isPass(bad)).toBe(false); });
  it("ends when it says", () => { expect(seasonAt(DAY)).toBe(0); expect(seasonAt(AFTER)).toBe(-1); expect(nextReward({ ...fresh(DAY), stars: 9999 })).toBeNull(); expect(nextReward(fresh(AFTER))).toBeNull(); });
});
