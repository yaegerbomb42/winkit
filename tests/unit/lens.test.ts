import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { createZone, type Zone } from "@winkit/shared";
import { adapted, glare, INDOOR_GAIN } from "../../client/src/lens";
import { FALL, Warhead, fallPoint } from "../../client/src/render/warhead";
import { arena } from "./helpers";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));
const run = (from: number, indoors: boolean, seconds: number): number => { let g = from; for (let i = 0; i < seconds * 60; i++) g = adapted(g, indoors, 1 / 60); return g; };

describe("eyes getting used to the light", () => {
  it("brighten a room slowly, and settle", () => { expect(run(1, true, 0.1)).toBeLessThan(1.08); expect(run(1, true, 5)).toBeCloseTo(INDOOR_GAIN, 2); });
  it("squint on the way out, faster than they open up", () => { const into = run(1, true, 0.4) - 1, out = INDOOR_GAIN - run(INDOOR_GAIN, false, 0.4); expect(out).toBeGreaterThan(into); expect(run(INDOOR_GAIN, false, 4)).toBeCloseTo(1, 2); });
  it("never jump, however long a frame takes", () => { const g = adapted(1, true, 10); expect(g).toBeLessThanOrEqual(INDOOR_GAIN); expect(g).toBeGreaterThan(1); });
});
describe("glare", () => {
  it("is there only when looking near the sun with nothing in the way", () => { expect(glare(1, true, 4.3)).toBeGreaterThan(0.2); expect(glare(1, false, 4.3)).toBe(0); expect(glare(0.5, true, 4.3)).toBe(0); expect(glare(-1, true, 4.3)).toBe(0); });
  it("never hides an enemy, and an overcast sky has none", () => { expect(glare(1, true, 99)).toBeLessThanOrEqual(0.4); expect(glare(1, true, 1.5)).toBe(0); });
});
describe("a falling warhead", () => {
  const z: Zone = createZone(arena(), 5, 600, 0), b = z.blasts[0]!;
  it("lands exactly where and when the blast goes off", () => { const p = fallPoint(z, b, b.at)!; expect(p.x).toBeCloseTo(b.x); expect(p.z).toBeCloseTo(b.z); expect(p.y).toBeCloseTo(0); });
  it("comes down from high up, faster and faster, and is not there before the warning", () => {
    expect(fallPoint(z, b, b.at - FALL - 0.1)).toBeNull(); const y = [10, 6, 3, 1, 0].map((s) => fallPoint(z, b, b.at - s)!.y); expect(y[0]).toBeGreaterThan(300); for (let i = 1; i < y.length; i++) expect(y[i]).toBeLessThan(y[i - 1]!); expect((y[2]! - y[3]!) / 2).toBeGreaterThan((y[0]! - y[1]!) / 4);
  });
  it("draws nothing at all outside its few seconds", () => {
    const g = new THREE.Group(), w = new Warhead(g, z, b), shown = (): number => g.children.filter((c) => c.visible).length;
    w.update(b.at - FALL - 1); expect(shown()).toBe(0); w.update(b.at - 4); expect(shown()).toBe(3); w.update(b.at + 1); expect(shown()).toBe(2); w.update(b.at + 30); expect(shown()).toBe(0); w.dispose(); expect(g.children).toHaveLength(0);
  });
});
