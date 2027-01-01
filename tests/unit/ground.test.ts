import { beforeAll, describe, expect, it } from "vitest";
import { BODY, CANYON, WorldPhysics, createSim, createZone, initPhysics, meridian, nearItem, zoneMargin } from "@winkit/shared";
import { canopy, meadow } from "../../shared/src/map/ground";
import { Nav } from "../../server/src/game/nav";

const map = meridian();
let world: WorldPhysics;
beforeAll(async () => { await initPhysics(); world = new WorldPhysics(map); });

describe("Meridian ground", () => {
  it("gives all pickups a supported standing position within reach and in sight", () => {
    const s = createSim(0);
    function reachable(item: typeof map.items[number]) {
      for (let dx = -1.5; dx <= 1.5; dx += 0.5) for (let dz = -1.5; dz <= 1.5; dz += 0.5) {
        s.x = item.x + dx; s.z = item.z + dz;
        const d = world.groundBelow(s.x, item.y + 1.6, s.z, 2.8);
        if (d < 0) continue;
        s.y = item.y + 1.6 - d;
        if (nearItem(s, item) && world.fits(s.x, s.y + 0.01, s.z, BODY.standHeight, BODY.radius)
          && world.clear(s.x, s.y + 1.2, s.z, item.x, item.y + 0.25, item.z)) return true;
      }
      return false;
    }
    expect(map.items.filter(item => !reachable(item))).toEqual([]);
  });

  it("leaves room to move in final pockets on both banks", () => {
    const nav = new Nav(world), banks = new Set<number>();
    for (let seed = 1; seed <= 64; seed++) {
      const zone = createZone(map, seed, 300, 0);
      banks.add(Math.sign(zone.x));
      const clear = (x: number, z: number) => Math.abs(x) > CANYON.half + BODY.radius &&
        zoneMargin(zone, zone.pocketAt, x, z) > BODY.radius &&
        world.groundBelow(x, 0.1, z, 0.15) >= 0 && world.fits(x, 0.01, z, BODY.standHeight, BODY.radius);
      let found = false;
      for (let i = -8; i <= 8 && !found; i += 2) for (let j = -8; j <= 8 && !found; j += 2) {
        const x = zone.x + i, z = zone.z + j;
        found = clear(x, z) && clear(x + 3, z) && nav.walkable({ x, z }, { x: x + 3, z });
      }
      expect(found, 'seed ' + seed).toBe(true);
    }
    expect(banks.size).toBe(2);
  });

  it("shades beneath crowns across grid seams without darkening the canyon floor", () => {
    const oak = { x: -10, y: 0, z: 0, kind: "oak" as const, size: 1, yaw: 0 };
    const sky = canopy([oak]);
    expect(sky(-11, 0, 0)).toBeCloseTo(sky(-9, 0, 0));
    expect(sky(-10, 0, 0)).toBeLessThan(sky(-11, 0, 0));
    expect(sky(-10, -10, 0)).toBe(1);
    expect(sky(0, 0, 0)).toBe(1);
    expect(canopy([oak, oak, oak])(-10, 0, 0)).toBe(0.75);
    expect(meadow(-37.00001, 5)).toBeCloseTo(meadow(-36.99999, 5));
    expect(meadow(-37, 5)).not.toBe(meadow(0, 0));
  });
});
