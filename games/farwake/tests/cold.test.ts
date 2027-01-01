import { afterEach, expect, it } from "vitest";
import { AIR, chill, DAY_MIN, skyNow, stiff } from "../shared/src/climate.ts";
import { Build, plan, type Anchor } from "../shared/src/stitch.ts";
import { makeWorld } from "../shared/src/world.ts";
import { serve } from "../server/src/main.ts";
import { place, Puppet, sleep } from "./helpers.ts";

const open: Awaited<ReturnType<typeof serve>>[] = []; afterEach(async () => { for (const s of open.splice(0)) await s.stop(); });
const up = (x: number, y: number, z: number): Anchor => ({ x, y, z, nx: 0, ny: 1, nz: 0, part: 0 });
const at = (sky: string): number => { for (let m = 0; m < DAY_MIN; m += 0.25) { const s = skyNow(m * 60000); if (s.a === sky && s.t === 0) return m * 60000; } throw new Error(sky); };

it("a dry body lasts most of a night, a wet one a few minutes, and a fire puts it right", () => {
  const night = skyNow(at("night")), out = { y: 125, roof: false, swim: false, speed: 0, fire: 0 }, last = (wet: number, o = out): number => { const c = { warm: 100, wet }; let t = 0; while (c.warm > 0 && t < 3600) { if (wet) c.wet = wet; chill(c, night, o, 1); t++; } return t; };
  expect(last(0)).toBeGreaterThan(240); expect(last(1)).toBeLessThan(150); expect(last(1)).toBeGreaterThan(60); const c = { warm: 5, wet: 1 }; for (let i = 0; i < 90; i++) chill(c, night, { ...out, fire: 1 }, 1); expect(c.warm).toBeGreaterThan(95); expect(c.wet).toBeLessThan(0.7);
  const day = { warm: 100, wet: 0 }; for (let i = 0; i < 1200; i++) chill(day, skyNow(at("overcast")), out, 1); expect(day.warm).toBe(100); expect(stiff(100)).toBe(0); expect(stiff(0)).toBe(1); expect(AIR.noon).toBeGreaterThan(AIR.night);
});

it("a fire is stitched, warms, burns down, and is lit again with wood", async () => {
  let shift = at("night") - Date.now(); const s = await serve({ port: 0, host: "127.0.0.1", data: null, now: () => Date.now() + shift }); open.push(s); const a = await new Puppet(undefined, "Ada").join(s.port); await a.enter(); const p = s.region.people.get(a.id)!; const y = s.region.world.ground.at(-60, 30); place(p.body, -60, y, 30); await sleep(150);
  p.warm = 20; await a.wait("warm", (m) => m.warm <= 20 && !m.fire); a.tell({ t: "stitch", n: 1, a: up(-60, s.region.world.ground.at(-60, 32), 32), b: up(-60, s.region.world.ground.at(-60, 32), 32), shape: "fire", yaw: 0 }); const f = await a.wait("part", (m) => m.p.kind === "fire"); expect(f.p.open).toBe(true); await a.wait("warm", (m) => m.fire); await a.wait("warm", (m) => m.warm > 22, 6000);
  shift += 7 * 60_000; await a.wait("door", (m) => m.id === f.p.id && !m.open, 6000); const wood = p.pack.goods.timber; a.tell({ t: "use", kind: "feed", id: f.p.id }); await a.wait("door", (m) => m.id === f.p.id && m.open); expect(p.pack.goods.timber).toBe(wood - 5);
}, 20000);

it("a sealed crate is called near somebody, takes a while to open, and pays once", async () => {
  const s = await serve({ port: 0, host: "127.0.0.1", data: null, calls: 1 }); open.push(s); const a = await new Puppet(undefined, "Ada").join(s.port); await a.enter(); const g = (await a.wait("signal", (m) => !!m.s, 6000)).s!, p = s.region.people.get(a.id)!; expect(Math.hypot(g.x - p.body.x, g.z - p.body.z)).toBeLessThan(1700);
  place(p.body, g.x + 1.2, g.y + 0.05, g.z); await sleep(1300); place(p.body, g.x + 1.2, g.y + 0.05, g.z); a.tell({ t: "use", kind: "cache", id: g.id }); await a.wait("signal", (m) => m.s?.phase === "working"); expect(s.region.drops.size).toBe(0); s.region.signal!.held = s.region.signal!.need - 1; await a.wait("drop", () => true, 6000); expect(s.region.drops.size).toBe(1); const d = [...s.region.drops.values()][0]!; expect(d.pack.pieces.length).toBe(1); expect(d.pack.goods.fittings).toBe(8); expect(s.region.spent.has(g.id)).toBe(true);
}, 20000);

it("nobody lights a fire in the river", () => {
  const w = makeWorld(), b = new Build(w.space), ask = (x: number, z: number) => plan(w.space, up(x, w.ground.at(x, z), z), up(x, w.ground.at(x, z), z), "fire", 0, 8, 1, b); let x = 0, z = 0;
  const depth = (x: number, z: number): number => w.terrain.water(x, z) - w.ground.at(x, z); find: for (x = -300; x < 300; x += 4) for (z = -300; z < 300; z += 4) { const d = depth(x, z); if (d > 0.3 && d < 1.1 && Math.abs(w.ground.at(x + 1, z) - w.ground.at(x - 1, z)) < 0.3 && Math.abs(w.ground.at(x, z + 1) - w.ground.at(x, z - 1)) < 0.3) break find; }
  expect(depth(x, z)).toBeGreaterThan(0.3); expect(ask(x, z).why).toBe("Too wet for a fire"); expect(ask(-60, 32).ok).toBe(true);
});
