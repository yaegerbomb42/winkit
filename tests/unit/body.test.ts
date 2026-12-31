import { describe, expect, it } from "vitest";
import { B, BONES, VARIANTS, buildBody, buildPlates, variantOf } from "../../client/src/render/body";
import { weld } from "../../client/src/render/flesh";
import { Kit } from "../../client/src/render/kit";
import { cut } from "../../client/src/render/sidearms";

const tris = (g: ReturnType<typeof buildBody>): number => g.attributes.position!.count / 3;
/** Third number of `surf`: cloth above a half, wood below nothing, and the wear of an edge between. */
const third = (g: ReturnType<typeof buildBody>): number[] => Array.from({ length: g.attributes.surf!.count }, (_, i) => g.attributes.surf!.getZ(i));

describe.each(Array.from({ length: VARIANTS }, (_, i) => i))("Soldier's body %i", (variant) => {
  const near = buildBody(true, variant), far = buildBody(false, variant);
  it("is far cheaper from a distance than up close", () => { expect(tris(near)).toBeLessThan(18000); expect(tris(far)).toBeLessThan(7000); expect(tris(near)).toBeGreaterThan(tris(far) * 2); });
  it("moves every part with a real bone, both near and far", () => {
    for (const g of [near, far]) { const used = new Set<number>(); for (let i = 0; i < g.attributes.skinIndex!.count; i++) { used.add(g.attributes.skinIndex!.getX(i)); if (g.attributes.skinWeight!.getY(i) > 0) used.add(g.attributes.skinIndex!.getY(i)); } expect(Math.max(...used)).toBeLessThan(BONES); for (const b of [B.hips, B.chest, B.head, B.armUL, B.armLR, B.shinL, B.footR]) expect(used.has(b)).toBe(true); }
  });
  it("keeps the same outline at both distances, so that what you aim at is what is there", () => {
    near.computeBoundingBox(); far.computeBoundingBox(); const a = near.boundingBox!, b = far.boundingBox!;
    for (const k of ["x", "y", "z"] as const) { expect(Math.abs(a.min[k] - b.min[k])).toBeLessThan(0.03); expect(Math.abs(a.max[k] - b.max[k])).toBeLessThan(0.03); }
  });
  it("shares its attributes with the juggernaut's plates", () => { expect(Object.keys(buildPlates().attributes).sort()).toEqual(Object.keys(near.attributes).sort()); });
});
describe("Bodies", () => {
  it("are given out by who somebody is, all of them in turn", () => { const ids = Array.from({ length: 200 }, (_, i) => i); expect(new Set(ids.map(variantOf)).size).toBe(VARIANTS); for (const id of ids) { expect(variantOf(id)).toBe(variantOf(id)); expect(variantOf(id)).toBeLessThan(VARIANTS); } });
  it("are as big as one another, so that nobody is easier to hit", () => { const size = (i: number): number => { const g = buildBody(true, i); g.computeBoundingBox(); return g.boundingBox!.max.y; }; for (let i = 1; i < VARIANTS; i++) expect(Math.abs(size(i) - size(0))).toBeLessThan(0.03); });
  it("share every point between bones that add up to one, and lose none when joined up", () => {
    const loose = buildBody(true), g = weld(loose), w = g.attributes.skinWeight!; for (let i = 0; i < w.count; i++) expect(w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i)).toBeCloseTo(1, 5);
    expect(g.index!.count).toBe(loose.attributes.position!.count); expect(w.count).toBeLessThan(12000);
  });
});
describe("Wear", () => {
  it("lies on the edges of hard parts and not on their faces", () => {
    const z = third(new Kit().paint(0x333333, 0.4, 0.8).round(0.1, 0.1, 0.1, 0.01, [0, 0, 0]).build()); expect(Math.max(...z)).toBeGreaterThan(0.3); expect(Math.min(...z)).toBeCloseTo(0, 5); expect(Math.max(...z)).toBeLessThan(0.5);
  });
  it("lies on the bevel of cut parts", () => { const k = new Kit().paint(0x333333, 0.4, 0.8); cut(k, [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]], 0.03, 0.005); const z = third(k.build()); expect(Math.max(...z)).toBeGreaterThan(0.3); expect(z.filter((q) => q < 0.01).length).toBeGreaterThan(6); });
  it("leaves cloth and wood alone", () => { for (const kind of [1, 0.75, -1]) expect(third(new Kit().paint(0x333333, 0.4, 0, kind).round(0.1, 0.1, 0.1, 0.01, [0, 0, 0]).build()).every((q) => Math.abs(q - kind) < 1e-6)).toBe(true); });
});
