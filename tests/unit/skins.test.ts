import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { COSMETICS, CRATE_SKINS, CRATE_SKIN_COUNT, FINISHES, FIRST_CRATE_SKIN, MOST_OF_A_SLOT, ODDS_TOTAL, PALETTES, PATTERNS, PLAIN, RARITIES, SKIN_CRATE, crateSkin, packLook, unpackLook, wear, type Look } from "@winkit/shared";
import { SKINS, dyeOf, luminance } from "../../client/src/looks";

const all = CRATE_SKINS.flat(), rgb = (n: number): number[] => [n >> 16, (n >> 8) & 255, n & 255];
const apart = (a: number, b: number): number => { const [x, y] = [rgb(a), rgb(b)]; return Math.hypot(...x.map((v, i) => v - y[i]!)); };

describe("skins from crates", () => {
  it("are thousands, none twice", () => {
    expect(CRATE_SKIN_COUNT).toBeGreaterThanOrEqual(4608); expect(new Set(all).size).toBe(all.length);
    const skins = all.map((n) => crateSkin(n)!); expect(new Set(skins.map((s) => s.id)).size).toBe(all.length); expect(new Set(skins.map((s) => s.name)).size).toBe(all.length);
  });
  it("never change what a number means", () => { // A failure here means that skins people paid for have turned into others. New entries at the end of a list do not trip it
    const first = (n: number): boolean => { const k = n - FIRST_CRATE_SKIN; return k % 256 < 64 && Math.floor(k / 256) % 64 < 18 && k < 4 * 64 * 256; }, meaning = all.filter(first).sort((a, b) => a - b).map((n) => { const s = crateSkin(n)!; return [n, s.id, s.rarity, s.palette.a, s.palette.b, s.palette.c].join(); });
    expect(meaning[0]).toBe("256,ember-team-cotton,0,16734751,16765503,3807762"); expect(createHash("sha256").update(meaning.join("\n")).digest("hex")).toBe("79dbd5c2ca2a4135a082ec00b03aba2a378784a8a21e4ad7947cc6cbe5c0810e");
  });
  it("keep every rarity filled, and its place in the list right", () => { CRATE_SKINS.forEach((l, r) => { expect(l.length).toBeGreaterThan(300); expect(l.every((n) => crateSkin(n)!.rarity === r)).toBe(true); }); });
  it("are none for any other number", () => { for (const n of [0, 7, 255, -1, 1.5, NaN, Infinity, 256 + 64, 256 + 256 * 18, 256 + 256 * 64 * 4, 2 ** 31]) expect(crateSkin(n)).toBeNull(); });
  it("have colours that can be told apart", () => {
    for (const p of PALETTES) { expect(apart(p.a, p.b), p.key).toBeGreaterThan(70); expect(apart(p.a, p.c), p.key).toBeGreaterThan(35); expect(apart(p.b, p.c), p.key).toBeGreaterThan(70); }
    PALETTES.forEach((p, i) => PALETTES.slice(i + 1).forEach((q) => expect(apart(p.a, q.a) + apart(p.b, q.b) + apart(p.c, q.c), `${p.key} and ${q.key}`).toBeGreaterThan(90)));
  });
  it("make nobody harder to see than the plain uniform", () => { const plain = luminance(0x706a55); for (const p of PALETTES) { expect(luminance(p.a), p.key).toBeGreaterThan(plain); expect((luminance(p.a) + luminance(p.b) + luminance(p.c)) / 3, p.key).toBeGreaterThan(plain); } });
  it("tell the shader everything about them, and leave the season's own as they were", () => {
    const s = crateSkin(FIRST_CRATE_SKIN + 3 + 256 * (12 + 64 * 3))!; expect(s.name).toBe("Neon Limeade Tiger"); expect(dyeOf(s.n)).toEqual({ a: 0xb6f22c, b: 0x1f7a3d, c: 0xfdfff0, pattern: 16, metal: 0, pearl: 0, glow: 1 });
    expect(dyeOf(5)).toMatchObject({ a: SKINS[5]!.a, b: SKINS[5]!.b, pattern: 1, pearl: 0, glow: 0 }); expect(dyeOf(200)).toEqual(dyeOf(0));
  });
});
describe("odds", () => {
  it("add up to one and get smaller", () => { expect(SKIN_CRATE.odds).toHaveLength(RARITIES.length); expect(SKIN_CRATE.odds.reduce((n, o) => n + o, 0)).toBe(ODDS_TOTAL); expect([...SKIN_CRATE.odds].sort((a, b) => b - a)).toEqual([...SKIN_CRATE.odds]); });
});
describe("a look with a skin from a crate", () => {
  it("travels as one number of 32 bits and back", () => {
    for (const skin of [...all.filter((_, i) => i % 7 === 0), Math.max(...all), 0, 7]) for (const rest of [PLAIN, { crater: 3, trail: 2, pose: 1 }, { crater: 3, trail: 3, pose: 3 }]) { const l: Look = { ...PLAIN, ...rest, skin }, n = packLook(l); expect(Number.isInteger(n) && n >= 0 && n < 2 ** 32).toBe(true); expect(unpackLook(n)).toEqual(l); }
  });
  it("reads every look saved when each slot was one byte", () => { for (let skin = 0; skin < 8; skin++) for (let crater = 0; crater < 4; crater++) for (let trail = 0; trail < 4; trail++) for (let pose = 0; pose < 4; pose++) expect(unpackLook(skin + 256 * crater + 65536 * trail + 16777216 * pose)).toEqual({ skin, crater, trail, pose }); });
  it("has room for what is in the lists", () => { for (const s of ["crater", "trail", "pose"] as const) expect(COSMETICS[s].length).toBeLessThanOrEqual(MOST_OF_A_SLOT); expect(COSMETICS.skin.length).toBeLessThanOrEqual(FIRST_CRATE_SKIN); expect(PALETTES.length).toBeLessThanOrEqual(256); expect(PATTERNS.length).toBeLessThanOrEqual(64); expect(FINISHES.length).toBeLessThanOrEqual(16); });
  it("can be worn only by who owns it", () => { const s = crateSkin(all[900]!)!; expect(wear(PLAIN, { skin: s.n }, [])).toEqual(PLAIN); expect(wear(PLAIN, { skin: s.n }, [s.id])).toEqual({ ...PLAIN, skin: s.n }); });
});
