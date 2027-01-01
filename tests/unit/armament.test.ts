import { describe, expect, it } from "vitest";
import { isWeaponItem } from "@winkit/shared";
import { dealt } from "../../shared/src/map/armament";
import type { ItemSpot } from "../../shared/src/map/builder";
import { meridian } from "../../shared/src/map/meridian";

const spot = (kind: ItemSpot["kind"], x: number, y = 0): ItemSpot => ({ kind, x, y, z: 0 });
const position = ({ x, y, z }: ItemSpot) => [x, y, z];

describe("Meridian weapon distribution", () => {
  it("separates repeats across floors without changing pickup indices, roles or stock", () => {
    const input = [spot("pistol", 0), spot("med", 1), spot("pistol", 120), spot("armor", 3),
      spot("pistol", 0, 4), spot("pistol", 125), spot("rifle", 2), spot("rifle", 122)];
    const original = structuredClone(input);
    const result = dealt(input);
    expect(input).toEqual(original);
    expect(dealt(original)).toEqual(result);
    expect(result.map(position)).toEqual(input.map(position));
    expect(result[1]).toEqual(input[1]);
    expect(result[3]).toEqual(input[3]);
    for (const [a, b] of [[0, 4], [2, 5]]) {
      expect([result[a]!.kind, result[b]!.kind].sort()).toEqual(["pistol", "smoker"]);
    }
    expect(result.slice(6).map(i => i.kind).sort()).toEqual(["burst", "rifle"]);
  });

  it("keeps unavoidable repeats when the alternative would change the weapon mix", () => {
    const result = dealt([0, 1, 2].map(x => spot("launcher", x)));
    expect(result.map(i => i.kind).sort()).toEqual(["launcher", "launcher", "stitch"]);
  });

  it("limits nearby identical guns on the actual map", () => {
    const guns = meridian().items.filter(i => isWeaponItem(i.kind));
    let pairs = 0;
    for (const [index, a] of guns.entries()) {
      for (const b of guns.slice(index + 1)) {
        if (a.kind !== b.kind) continue;
        const distance = Math.hypot(a.x - b.x, a.z - b.z);
        expect(distance, a.kind).toBeGreaterThanOrEqual(25);
        if (distance < 60) pairs++;
      }
    }
    // Original placement had 25 pairs. Allow headroom for new landmarks.
    expect(pairs).toBeLessThanOrEqual(8);
  });
});
