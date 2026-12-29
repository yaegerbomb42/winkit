import { beforeAll, describe, expect, it } from "vitest";
import { BTN, DT, TICK_RATE, WorldPhysics, copySim, createSim, createStepOut, initPhysics, meridian, stepPlayer, type SimState } from "@winkit/shared";
import { LEVEL, climb, viewDrop, type Climb } from "../../client/src/steps";
import { cmd } from "./helpers";

/** `SMOOTH`: change of vertical speed that still feels like one glide. Starting up a steep flight at full sprint takes 4; a camera without the spring, 25 to 57. */
const FRAMES = 3, SMOOTH = 5;
let phys: WorldPhysics;
beforeAll(async () => { await initPhysics(); phys = new WorldPhysics(meridian()); });

const at = (y: number, over: Partial<SimState> = {}): SimState => Object.assign(createSim(), { y, grounded: 1 }, over);
/** Heights of the view, some frames to a tick, for a body that is at these heights from tick to tick. */
function watch(heights: readonly number[], over: Partial<SimState> = {}): number[] {
  let c: Climb = LEVEL; const seen: number[] = [];
  for (let i = 1; i < heights.length; i++) { const a = at(heights[i - 1]!, over), b = at(heights[i]!, over); c = climb(c, a, b); for (let f = 1; f <= FRAMES; f++) seen.push(a.y + ((b.y - a.y) * f) / FRAMES - viewDrop(c, f / FRAMES)); }
  return seen;
}
const moves = (seen: readonly number[]): number[] => seen.slice(1).map((y, i) => y - seen[i]!);
/** Largest change of vertical speed from one frame to the next, in metres a second. */
const jolt = (seen: readonly number[]): number => { const v = moves(seen).map((d) => d * TICK_RATE * FRAMES); return Math.max(...v.slice(1).map((x, i) => Math.abs(x - v[i]!))); };
const hold = (y: number, n: number): number[] => Array.from({ length: n }, () => y);

describe("the view on stairs", () => {
  it("rises over a kerb without ever dipping first, and ends up level", () => {
    const seen = watch([...hold(0, 5), ...hold(0.3, 60)]);
    expect(Math.min(...moves(seen))).toBeGreaterThan(-0.002); expect(seen.at(-1)).toBeCloseTo(0.3, 2); expect(jolt(seen)).toBeLessThan(1.5);
  });
  it("comes down a kerb the same way", () => { const seen = watch([...hold(0.3, 5), ...hold(0, 60)]); expect(Math.max(...moves(seen))).toBeLessThan(0.002); expect(seen.at(-1)).toBeCloseTo(0, 2); });
  it("keeps up with a steady climb, however fast", () => {
    const rise = 0.112, heights = Array.from({ length: 60 }, (_, i) => i * rise), seen = watch(heights); expect(heights.at(-1)! - seen.at(-1)!).toBeLessThan(0.01);
  });
  it("leaves jumps, falls and teleports alone", () => {
    expect(watch([0, 0.1, 0.19, 0.27], { grounded: 0, air: 1 }).at(-1)).toBeCloseTo(0.27); expect(watch([0, 5, 5, 5]).at(-1)).toBeCloseTo(5);
  });
  it.each([["walking", 0], ["sprinting", BTN.sprint], ["tactical sprint", BTN.sprint | BTN.tac]] as const)("glides up and down every staircase of the map, %s", (_, buttons) => {
    const ramps = phys.map.boxes.filter((b) => b.pitch && !b.vis && b.sz * Math.sin(Math.abs(b.pitch)) > 1.5); expect(ramps.length).toBeGreaterThan(40); const rough: string[] = [];
    for (const [i, r] of ramps.entries()) for (const way of [1, -1]) {
      const fx = -Math.sin(r.yaw) * way, fz = -Math.cos(r.yaw) * way, half = (r.sz / 2) * Math.cos(r.pitch), out = createStepOut(), p = createSim();
      const s = at(r.y - ((r.sz / 2 - 0.6) * Math.sin(r.pitch)) * way + 0.2, { x: r.x - fx * (half - 0.6), z: r.z - fz * (half - 0.6) }); let c: Climb = LEVEL; const seen: number[] = [], yaw = way > 0 ? r.yaw : r.yaw + Math.PI;
      for (let t = 0; t < 90; t++) {
        copySim(s, p); stepPlayer(s, cmd({ seq: t, buttons, my: 1, yaw }), phys, { frozen: false }, out); c = climb(c, p, s);
        if (!s.grounded && t > 12) break; // Ran off the end
        if (t > 12) for (let f = 1; f <= FRAMES; f++) seen.push(p.y + ((s.y - p.y) * f) / FRAMES - viewDrop(c, f / FRAMES));
        if ((s.x - r.x) * fx + (s.z - r.z) * fz > half + 0.6) break;
      }
      if (seen.length > 9 && jolt(seen) > SMOOTH) rough.push(`${i} ${way > 0 ? "up" : "down"}: ${jolt(seen).toFixed(1)} m/s`);
    }
    expect(rough).toEqual([]);
  });
  it("settles within a third of a second", () => { const seen = watch([...hold(0, 3), ...hold(0.38, Math.round(0.35 / DT))]); expect(0.38 - seen.at(-1)!).toBeLessThan(0.03); });
});
