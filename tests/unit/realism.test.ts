import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { SKIES } from "@winkit/shared";
import { soundDelay } from "../../client/src/audio";
import { Birds } from "../../client/src/render/birds";
import { SKY_LOOKS, SKY_UNIFORMS, SUN, shareSky, skyLook } from "../../client/src/render/skies";
import { arena } from "./helpers";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));

describe("the weather", () => {
  it("has a look for every sky the server can choose, and a clear one for anything else", () => { expect(SKY_LOOKS).toHaveLength(SKIES); expect(skyLook(99)).toBe(SKY_LOOKS[0]); });
  it("keeps the sun high enough for its shadows, and nobody blind in the fog", () => {
    for (const s of SKY_LOOKS) { const [x, y, z] = s.sun; expect(y / Math.hypot(x, y, z)).toBeGreaterThan(0.38); expect(Math.exp(-((s.fog * 100) ** 2))).toBeGreaterThan(0.5); }
  });
  it("changes what everything shares, in place", () => { const u = SKY_UNIFORMS.sun.value; shareSky(skyLook(1)); expect(u).toBe(SUN); expect(SUN.length()).toBeCloseTo(1); expect(SKY_UNIFORMS.haze.value.getHex()).toBe(SKY_LOOKS[1]!.haze); shareSky(skyLook(0)); });
});
describe("sound", () => {
  it("takes its time over a distance, and none at all close by", () => { expect(soundDelay(5)).toBe(0); expect(soundDelay(343)).toBeCloseTo(1); });
});
describe("birds", () => {
  it("get up at a bang nearby, once, and come back later", () => {
    const b = new Birds(new THREE.Scene(), arena()), s = arena().spawns[0]!; let now = 1e5;
    const up = [b.scare(s.x, s.z, now, 200), b.scare(s.x, s.z, now + 1000, 200)]; expect(up[0]!.length).toBeGreaterThan(0); expect(up[1]).toHaveLength(0);
    now += 60_000; expect(b.scare(s.x, s.z, now, 200).length).toBe(up[0]!.length); expect(b.scare(1e4, 1e4, now + 60_000)).toHaveLength(0);
  });
});
