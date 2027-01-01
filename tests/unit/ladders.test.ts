import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CANYON, MODE, THINGS, WorldPhysics, initPhysics, meridian } from "@winkit/shared";
import { at, run } from "./helpers";

const map = meridian(); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
const apart = (x: number) => x + Math.sign(x) * CANYON.half;
/** How many ladders each has, inside its plot: [name, x0, x1, z0, z1, ladders]. */
const PLACES = [["church", -130, -114, 3, 26, 3], ["school", -106, -80, -83, -55, 1], ["building site", 10, 31, -113, -71, 4], ["park", 1, 53, -146.6, -129.2, 2]] as const;

describe("the ways up in the new buildings", () => {
  for (const [name, x0, x1, z0, z1, n] of PLACES) it(`every ladder of the ${name} can be climbed from foot to top, and stepped off`, () => {
    const mine = map.ladders.filter((l) => l.x0 > apart(x0) && l.x1 < apart(x1) && l.z0 > z0 && l.z1 < z1); expect(mine).toHaveLength(n);
    for (const l of mine) {
      const yaw = Math.atan2(l.nx, l.nz), s = at((l.x0 + l.x1) / 2, (l.z0 + l.z1) / 2, l.y0 + 0.05); let climbed = false, up = false;
      for (let i = 0; i < 60 * 20 && !up; i++) { run(s, w, 1, { my: 1, yaw }); climbed ||= s.mode === MODE.climb; up = s.y > l.y1 - 0.35 && s.mode === MODE.walk && s.grounded === 1; }
      expect([climbed, up], `ladder at ${l.x0.toFixed(1)},${l.y0},${l.z0.toFixed(1)} ended at ${s.x.toFixed(1)},${s.y.toFixed(1)},${s.z.toFixed(1)}`).toEqual([true, true]);
    }
  });
  it("no movable thing stands inside a wall, and each has a floor under it", () => {
    for (const t of map.things) { const d = THINGS[t.kind]!, top = d.boxes[0]!.y + d.boxes[0]!.sy / 2, what = `${d.name} at ${t.x.toFixed(1)},${t.y},${t.z.toFixed(1)}`; expect(w.fits(t.x, t.y + 0.05, t.z, top, Math.min(0.2, d.boxes[0]!.sz / 2 - 0.02)), what).toBe(true); const gap = w.rayDistance(t.x, t.y + 0.1, t.z, 0, -1, 0, 1.2); expect(gap >= 0 && (gap < 0.14 || map.things.some((o) => o !== t && Math.hypot(o.x - t.x, o.z - t.z) < 0.6 && o.y < t.y)), what).toBe(true); }
  });
  it("the church roof can be walked from the belfry, whose window leads out onto the ridge", () => {
    const s = at(apart(-122), 4 + 2.3 + 1.4, 13.25); run(s, w, 150, { my: 1, yaw: Math.PI, buttons: BTN.jump }); expect(s.z).toBeGreaterThan(10); expect(s.y).toBeGreaterThan(11);
  });
});
