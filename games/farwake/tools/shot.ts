// npx tsx tools/shot.ts <name> [spot,spot] [weather] [width]    draws places of the game to output/<name>-<spot>.jpg
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as THREE from "three";
import { makeWorld } from "../shared/src/world.ts";
import { renderer, save } from "./headless/gl.ts";
import { PRESETS, View } from "../client/src/render/view.ts";
import { WEATHERS } from "../client/src/render/sky.ts";
const [name = "a", which = "arrive", weather = "overcast", width = "960"] = process.argv.slice(2);
/** x, height above ground or absolute when over 60, z, yaw and pitch in degrees */
const SPOTS: Record<string, [number, number, number, number, number]> = { home: [-24.5, 124.1, 24, -49.3, 1.7], homeb: [-14, 123, 40, -42, 2], homec: [-34, 128, 38, -52, -2], homed: [2, 122.4, 46, -18, 3],
  arrive: [-45, 1.66, 15.5, -69, -6], ledge: [-8, 121.66, -5, -92, -3], road: [-88, 1.7, 55, -58, -8], rainy: [41, 0, -14, 70, -8], hall: [35, 121.7, 26, 24, 2], hall2: [19.5, 125.8, -8.6, 205, -10], dam: [-3, 128.8, -46.5, 172, -14], tunnel: [52, 122.6, -10, 0, 2], ford: [-14, 1.7, 95, -20, 6], yard: [36, 121.7, 50, 28, 2], outlook: [-98, 152.7, 35.5, -62, -14], control: [29.5, 126.15, -12.6, 118, -8], valley: [-30, 200, 160, -10, -14], gorge: [2, 110.2, 34, 4, 9], wild: [40, 1.7, 1200, 20, 2], alpine: [620, 1.7, 300, 60, -8], near: [-24.5, 124.1, 24, -30, 3], quarry: [2600, 1.7, 2600, 40, 0],
};
const out = new URL("../output/", import.meta.url); mkdirSync(out, { recursive: true }); const W = Number(width), H = Math.round((W * 9) / 16), t0 = performance.now(), r = renderer(W, H), world = makeWorld(), q = { ...PRESETS.high, samples: Number(process.env.MSAA ?? 0), far: Number(process.env.FAR ?? 3600) }, v = new View(r, world, q);
await v.load(); v.size(W, H, 1); v.setWeather(WEATHERS[weather]!);
const cache = new URL("../output/alder.sky", import.meta.url), pub = new URL("../client/public/alder.sky", import.meta.url); if (process.env.BAKE || !existsSync(cache)) { v.grid.begin(2); while (v.grid.work(20000)); writeFileSync(cache, v.grid.data); writeFileSync(pub, v.grid.data); console.log("sky grid", Math.round(performance.now() - t0)); } else v.grid.load(new Uint8Array(readFileSync(cache)));
const to = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false }); const hook = process.env.HOOK ? ((await import(new URL(process.env.HOOK, `file://${process.cwd()}/`).href)) as { default: (v: View, w: typeof world) => Promise<void> }).default : null; if (hook) await hook(v, world);
for (const s of which.split(",")) { const w0 = s.split(":"), near = w0[1] ? world.terrain.find(Number(w0[1]), Number(w0[2])) : null, ang = Number(w0[3] ?? 0.6), out0 = Number(w0[4] ?? 34), p = near ? [near.x + Math.sin(ang) * out0, 1.8, near.z + Math.cos(ang) * out0, (ang * 180) / Math.PI, Number(w0[5] ?? -2)] as const : SPOTS[s]; if (near) console.log(near.kind, near.name); if (!p) { console.log("no such place", s); continue; } const [x, y, z, a, b] = p; v.follow(x, z); await v.ground.fill(x, z); await v.plants.fill(x, z); while (v.water.update(x, z, 900, 9)); v.places.update(0, x, z, true); v.look(x, y > 60 ? y : world.ground.at(x, z) + y, z, (a * Math.PI) / 180, (b * Math.PI) / 180); const t = performance.now(); v.render(0, to); save(r, to, new URL(`${name}-${s.replaceAll(":", "_")}.jpg`, out).pathname); console.log(s, `${Math.round(performance.now() - t)} ms, ${r.info.render.calls} calls, ${(r.info.render.triangles / 1000).toFixed(0)}k triangles`); }
process.exit();
