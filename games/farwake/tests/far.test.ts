import { expect, it } from "vitest";
import { makeTile } from "../client/src/render/ground.ts";
import { plantsIn } from "../shared/src/flora.ts";
import { BTN, newBody, newOut, step } from "../shared/src/sim.ts";
import { STARTER_FIT, statsOf } from "../shared/src/gun.ts";
import { makeWorld } from "../shared/src/world.ts";

const PLACES: [number, number][] = [[-3, -7], [0, 0], [1900, -2600], [-5200, 4100], [26000, 31000]]; // In squares of 32 m, the last about 1300 km out
it("the same ground and the same trees, in whatever order anybody arrives", () => {
  const a = makeWorld(), b = makeWorld(), look = (w: typeof a, [i, j]: [number, number]): unknown => [Array.from({ length: 40 }, (_, k) => w.ground.at(i * 32 + k * 0.8, j * 32 - k * 0.8)), w.terrain.water(i * 32, j * 32), plantsIn(w.terrain, i, j)];
  const one = PLACES.map((p) => look(a, p)), two = [...PLACES].reverse().map((p) => look(b, p)).reverse(); expect(two).toEqual(one); for (const [h] of one as [number[]][]) for (const y of h) expect(Number.isFinite(y)).toBe(true);
});
it("neighbouring squares of ground meet without a crack, near and far", () => {
  const w = makeWorld(); for (const [i, j] of PLACES) { const size = 32, l = makeTile(w, i, j, size), r = makeTile(w, i + 1, j, size), edge = (t: typeof l, x: number): Map<number, number> => { const m = new Map<number, number>(); for (let k = 0; k < t.pos.length; k += 3) if (Math.abs(t.pos[k]! - x) < 1e-3) { const z = Math.round(t.pos[k + 2]! * 1000), y = t.pos[k + 1]!; m.set(z, Math.max(m.get(z) ?? -Infinity, y)); } return m; }, A = edge(l, size), B = edge(r, 0); expect(A.size).toBeGreaterThan(20); for (const [z, y] of A) expect(Math.abs(B.get(z)! - y)).toBeLessThan(1e-3); }
});
it("a person walks as well a thousand kilometres out as at home, and nothing piles up behind", () => {
  const w = makeWorld(), g = statsOf(STARTER_FIT), out = newOut(); for (const x0 of [-9000, 1_000_000]) { const b = newBody(x0, w.ground.at(x0, x0) + 0.1, x0); for (let n = 0; n < 1200; n++) { out.shots.length = 0; step(b, { seq: n, btn: BTN.sprint | (n % 90 < 4 ? BTN.jump : 0), mx: 0, mz: 127, yaw: 0.7, pitch: 0, seen: 0 }, g, w.space, out); expect(b.y).toBeGreaterThan(w.ground.at(b.x, b.z) - 0.6); } expect(Math.hypot(b.x - x0, b.z - x0)).toBeGreaterThan(15); }
  const p = process.memoryUsage().heapUsed; for (let k = 0; k < 1500; k++) w.ground.at(k * 29, -k * 31); expect(process.memoryUsage().heapUsed - p).toBeLessThan(60e6);
});
