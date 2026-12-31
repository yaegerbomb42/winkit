import { describe, expect, it } from "vitest";
import { BRIDGE, SPAWN } from "../shared/src/alder.ts";
import { newHit } from "../shared/src/collide.ts";
import { STARTER_FIT, statsOf } from "../shared/src/gun.ts";
import { BTN, newBody, newOut, step, type Body } from "../shared/src/sim.ts";
import { makeWorld } from "../shared/src/world.ts";

const w = makeWorld(), g = statsOf(STARTER_FIT);
/** Walks through points; true when each is reached. */
function walk(s: Body, pts: [number, number][], btn: number = BTN.sprint, jumps = false): string {
  let seq = 0; const o = newOut();
  for (const [x, z] of pts) {
    let ok = false, best = Infinity, stuck = 0;
    for (let i = 0; i < 1500; i++) {
      const d = Math.hypot(x - s.x, z - s.z); if (d < 0.7) { ok = true; break; } if (d < best - 0.02) { best = d; stuck = 0; } else stuck++;
      const hop = jumps && stuck > 20 && stuck % 30 === 0 ? BTN.jump : 0; if (stuck > 260) break;
      step(s, { seq: seq++, btn: btn | hop, mx: 0, mz: 127, yaw: Math.atan2(-(x - s.x), -(z - s.z)), pitch: 0, seen: 0 }, g, w.space, o);
    }
    if (!ok) return `stuck at ${s.x.toFixed(1)}, ${s.y.toFixed(1)}, ${s.z.toFixed(1)} on the way to ${x}, ${z}`;
  }
  return "";
}
const at = (x: number, z: number, y = w.ground.at(x, z)): Body => newBody(x, y, z);

describe("getting about Alder Reach", () => {
  it("leads from the first spawn to the broken bridge", () => { const s = at(SPAWN.x, SPAWN.z); expect(walk(s, [[-30, 2], [-14, -5], [-6, -5]])).toBe(""); expect(s.y).toBeCloseTo(BRIDGE.y, 1); });
  it("does not let anybody run over the gap", () => { const s = at(-13, -5, 120); walk(s, [[8, -5]], BTN.sprint, true); expect(s.y).toBeLessThan(115); });
  it("goes round by the dam", () => { const s = at(-20, -4); expect(walk(s, [[-27, -18], [-31, -30], [-30, -40], [-26, -46], [-8, -46.9], [8, -46], [15, -45.6], [30, -46], [38, -50], [48, -56], [52, -56]])).toBe(""); });
  it("goes down the tunnel into the hall", () => { const s = at(52, -56); expect(walk(s, [[52, -40], [52, -10], [52, 3.6], [44, 4.2], [38, 4.2]])).toBe(""); expect(s.y).toBeCloseTo(120, 1); });
  it("goes down the cedar trail and over the ford", () => { const s = at(-20, -4); expect(walk(s, [[-30, 3], [-33, 22], [-36, 42], [-31, 60], [-26, 76], [-18, 90], [-10, 97], [11, 97], [19, 92], [27, 80], [31, 68], [30, 44], [28.5, 30], [28.5, 24]])).toBe(""); });
  it("climbs to the control room", () => { const s = at(37, 3, 120); expect(walk(s, [[37, -9], [35, -12], [31, -12], [25, -13.8]], 0)).toBe(""); expect(s.y).toBeCloseTo(124.5, 1); });
  it("reaches the lookout", () => { const s = at(SPAWN.x, SPAWN.z); expect(walk(s, [[-58, 27], [-74, 40], [-92, 57], [-97, 46], [-97.5, 36], [-97.5, 33]])).toBe(""); });
  it("vaults a barrier", () => { const s = at(-16.4, 3); const o = newOut(); let up = 0; for (let i = 0; i < 90; i++) { step(s, { seq: i, btn: i > 40 ? BTN.jump : 0, mx: 0, mz: 127, yaw: 0, pitch: 0, seen: 0 }, g, w.space, o); up = Math.max(up, o.climbed); } expect(up).toBeGreaterThan(0.5); expect(s.z).toBeLessThan(-0.5); });
});
describe("rays", () => {
  it("meet ground, walls and nothing", () => {
    const h = newHit(); expect(w.space.ray(-30, 121.6, -5, 1, 0, 0, 200, h)).toBe(true); expect(h.x).toBeGreaterThan(-26); expect(h.x).toBeLessThan(45);
    expect(w.space.ray(0, 160, 0, 0, 1, 0, 200, h)).toBe(false); expect(w.space.ray(0, 160, -5, 0, -1, 0, 200, h)).toBe(true); expect(h.y).toBeLessThan(108);
  });
});
describe("the gun", () => {
  it("counts every round through a broken off reload", () => {
    const s = at(-20, -4), o = newOut(), run = (btn: number, n: number) => { for (let i = 0; i < n; i++) step(s, { seq: i, btn, mx: 0, mz: 0, yaw: 0, pitch: 0, seen: 0 }, g, w.space, o); };
    const all = () => s.ammo + s.reserve + o.shots.length, start = all();
    for (let i = 0; i < 6; i++) { run(BTN.fire, 1); run(0, 12); } expect(s.ammo).toBe(14); run(BTN.reload, 1); run(0, 60); run(BTN.stitch, 2); expect(s.magOut).toBe(1); expect(s.ammo).toBe(1); expect(all()).toBe(start);
    run(BTN.reload, 1); run(0, 160); expect(s.ammo).toBe(20); expect(all()).toBe(start);
  });
});
