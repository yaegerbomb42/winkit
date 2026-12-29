import { describe, expect, it } from "vitest";
import { B, BONES, buildBody, buildPlates } from "../../client/src/render/body";
import { Kit } from "../../client/src/render/kit";
import { cut } from "../../client/src/render/sidearms";

const tris = (g: ReturnType<typeof buildBody>): number => g.attributes.position!.count / 3;
/** Third number of `surf`: cloth above a half, wood below nothing, and the wear of an edge between. */
const third = (g: ReturnType<typeof buildBody>): number[] => Array.from({ length: g.attributes.surf!.count }, (_, i) => g.attributes.surf!.getZ(i));

describe("Soldier's body", () => {
  const near = buildBody(true), far = buildBody(false);
  it("is far cheaper from a distance than up close", () => { expect(tris(near)).toBeLessThan(18000); expect(tris(far)).toBeLessThan(7000); expect(tris(near)).toBeGreaterThan(tris(far) * 2); });
  it("moves every part with a real bone, both near and far", () => {
    for (const g of [near, far]) { const used = new Set<number>(); for (let i = 0; i < g.attributes.skinIndex!.count; i++) used.add(g.attributes.skinIndex!.getX(i)); expect(Math.max(...used)).toBeLessThan(BONES); for (const b of [B.hips, B.chest, B.head, B.armUL, B.armLR, B.shinL, B.footR]) expect(used.has(b)).toBe(true); }
  });
  it("keeps the same outline at both distances, so that what you aim at is what is there", () => {
    near.computeBoundingBox(); far.computeBoundingBox(); const a = near.boundingBox!, b = far.boundingBox!;
    for (const k of ["x", "y", "z"] as const) { expect(Math.abs(a.min[k] - b.min[k])).toBeLessThan(0.03); expect(Math.abs(a.max[k] - b.max[k])).toBeLessThan(0.03); }
  });
  it("shares its attributes with the juggernaut's plates", () => { expect(Object.keys(buildPlates().attributes).sort()).toEqual(Object.keys(near.attributes).sort()); });
});
describe("Wear", () => {
  it("lies on the edges of hard parts and not on their faces", () => {
    const z = third(new Kit().paint(0x333333, 0.4, 0.8).round(0.1, 0.1, 0.1, 0.01, [0, 0, 0]).build()); expect(Math.max(...z)).toBeGreaterThan(0.3); expect(Math.min(...z)).toBeCloseTo(0, 5); expect(Math.max(...z)).toBeLessThan(0.5);
  });
  it("lies on the bevel of cut parts", () => { const k = new Kit().paint(0x333333, 0.4, 0.8); cut(k, [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]], 0.03, 0.005); const z = third(k.build()); expect(Math.max(...z)).toBeGreaterThan(0.3); expect(z.filter((q) => q < 0.01).length).toBeGreaterThan(6); });
  it("leaves cloth and wood alone", () => { for (const kind of [1, 0.75, -1]) expect(third(new Kit().paint(0x333333, 0.4, 0, kind).round(0.1, 0.1, 0.1, 0.01, [0, 0, 0]).build()).every((q) => Math.abs(q - kind) < 1e-6)).toBe(true); });
});
