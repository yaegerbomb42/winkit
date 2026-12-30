import { beforeEach, describe, expect, it, vi } from "vitest";
import { COSMETICS, FREE, PLAIN, SEASONS, type Profile } from "@winkit/shared";
import { CRATER_TINTS, POSES, SKINS, TRAILS, crownSize, luminance } from "../../client/src/looks";
import { lookOf, myPass, trackRows } from "../../client/src/season";

const profile = (o: Partial<Profile> = {}): Profile => ({ season: 0, stars: 0, finished: 0, wins: 0, best: 0, owned: FREE, look: PLAIN, day: "2027-01-05", dares: [0, 0, 0], ...o });
beforeEach(() => { const kept = new Map<string, string>(); vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } }); });

describe("how things look", () => {
  it("has a look for every reward, in the same order", () => { expect(SKINS).toHaveLength(COSMETICS.skin.length); expect(CRATER_TINTS).toHaveLength(COSMETICS.crater.length); expect(TRAILS).toHaveLength(COSMETICS.trail.length); expect(POSES).toHaveLength(COSMETICS.pose.length); });
  it("makes nobody harder to see than the plain uniform", () => { const plain = luminance(0x706a55); for (const s of SKINS.slice(1)) { expect(luminance(s.a), s.name).toBeGreaterThan(plain); if (s.pattern) expect((luminance(s.a) + luminance(s.b)) / 2, s.name).toBeGreaterThan(plain); } });
  it("lets the crown grow with every win, up to a size that still fits through a door", () => { expect(crownSize(0)).toBe(1); expect(crownSize(3)).toBeGreaterThan(crownSize(2)); expect(crownSize(500)).toBe(crownSize(501)); expect(crownSize(500)).toBeLessThanOrEqual(3); });
  it("leaves nobody bent when a pose is over", () => { for (const p of POSES) { const at = p(0); expect(at.lift).toBeGreaterThanOrEqual(0); expect(Number.isFinite(at.turn + at.tip)).toBe(true); } });
});
describe("this browser's part of the season", () => {
  it("makes up one secret and keeps it", () => { const a = myPass(); expect(a).toMatch(/^[0-9a-f]{32}$/); expect(myPass()).toBe(a); });
  it("replaces a broken secret", () => { localStorage.setItem("winkit.pass", "oops"); expect(myPass()).toMatch(/^[0-9a-f]{32}$/); });
  it("still works where nothing can be stored", () => { vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } }); const a = myPass(); expect(a).toMatch(/^[0-9a-f]{32}$/); expect(myPass()).toBe(a); });
  it("shows the track with what is owned and how far the next one is", () => { const rows = trackRows(profile({ stars: 7, owned: [...FREE, "paint", "ketchup"] })); expect(rows).toHaveLength(SEASONS[0]!.track.length); expect(rows.slice(0, 3).map((r) => r.owned)).toEqual([true, true, false]); expect(rows[2]).toMatchObject({ id: "cone", missing: 5 }); expect(trackRows(profile({ season: -1 }))).toEqual([]); });
  it("reads what somebody wears from what the server sends", () => { expect(lookOf({ look: 3 })).toEqual({ ...PLAIN, skin: 3 }); expect(lookOf(undefined)).toEqual(PLAIN); });
});
