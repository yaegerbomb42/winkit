import type { Game } from "./game.ts";
import { plan, type Part } from "../../shared/src/stitch.ts";
import { statsOf, STARTER_FIT } from "../../shared/src/gun.ts";
import { Build } from "../../shared/src/stitch.ts";
import { el, esc } from "./ui/dom.ts";

/** One flight, the same every time: from the ridge, through the hall, over the gorge while it is built and shot away, and down the valley into a village. */
type Stop = [x: number, y: number, z: number, yaw: number, pitch: number];
interface Leg { name: string; secs: number; from: Stop; to: Stop; sky: string; /** Build and lose this many crossings on the way. */ works?: number }
const LEGS: Leg[] = [
  { name: "Ridge road, forest", secs: 9, from: [-92, 148.4, 58, -58, -8], to: [-46, 126.6, 17, -66, -6], sky: "noon" },
  { name: "Turbine hall, rain", secs: 9, from: [35, 121.7, 27, 20, 2], to: [24, 121.7, -6, 40, 3], sky: "rain" },
  { name: "Gorge, 40 crossings built and lost", secs: 12, from: [-9, 122.2, 6, -40, -8], to: [-9, 121.8, -9, -120, -6], sky: "noon", works: 40 },
  { name: "Down the valley at 40 m/s", secs: 16, from: [6, 128, 70, 175, -8], to: [-40, 124, 640, 165, -6], sky: "evening" },
  { name: "Village", secs: 8, from: [-60, 0, 690, 30, -3], to: [-76, 0, 648, 100, -3], sky: "overcast" },
];
export interface Result { when: string; machine: Record<string, string | number>; load: Record<string, number>; legs: { name: string; fps: number; mean: number; p95: number; p99: number; worst: number; slow: number; calls: number; triangles: number }[] }

export async function benchmark(g: Game, ui: HTMLElement, W = 1920, H = 1080, share = 1): Promise<Result> {
  const v = g.view, r = v.renderer, gl = r.getContext(), x = gl.getExtension("WEBGL_debug_renderer_info"), note = el(`<p class="num" role="status" style="position:absolute;left:24px;bottom:24px;margin:0;font-size:14px;text-shadow:0 1px 6px #000"></p>`); ui.replaceChildren(note); const ground = (q: Stop): Stop => (q[1] ? q : [q[0], v.world.ground.at(q[0], q[2]) + 1.7, q[2], q[3], q[4]]);
  const got = performance.getEntriesByType("resource") as PerformanceResourceTiming[], out: Result = { when: new Date().toISOString(), machine: { card: x ? String(gl.getParameter(x.UNMASKED_RENDERER_WEBGL)) : "hidden", browser: navigator.userAgent, threads: navigator.hardwareConcurrency, drawn: `${W}x${H}`, pixelRatio: devicePixelRatio, samples: v.quality.samples, shadows: v.quality.shadow }, load: { readyMs: Math.round(performance.now()), files: got.length, megabytes: +(got.reduce((n, e) => n + (e.encodedBodySize || 0), 0) / 1e6).toFixed(1) }, legs: [] };
  const D = Math.PI / 180, mix = (a: number, b: number, t: number): number => a + (b - a) * t; let pose: Stop = LEGS[0]!.from, times: number[] | null = null, calls = 0, tris = 0, last = 0; g.tour = () => v.look(pose[0], pose[1], pose[2], pose[3] * D, pose[4] * D);
  const frame = (): Promise<number> => new Promise((f) => requestAnimationFrame(f)); v.size(W, H, 1);
  for (const l of LEGS) {
    const a = ground(l.from), b = ground(l.to); pose = a; g.weatherLock = l.sky; note.textContent = `${l.name}: getting ready`; v.follow(a[0], a[2]); await Promise.race([Promise.all([v.ground.fill(a[0], a[2]), v.plants.fill(a[0], a[2])]), new Promise((f) => setTimeout(f, 20000 * share))]); for (let i = 0; i < 45 * share; i++) await frame(); note.textContent = l.name;
    times = []; calls = tris = 0; last = 0; const t0 = performance.now(), parts: { p: Part[]; id: number }[] = []; let made = 0;
    for (;;) {
      const now = await frame(), t = (performance.now() - t0) / 1000 / (l.secs * share); if (last) times.push(now - last); last = now; calls = Math.max(calls, r.info.render.calls); tris = Math.max(tris, r.info.render.triangles); if (t >= 1) break; const e = t * t * (3 - 2 * t); pose = [mix(a[0], b[0], e), mix(a[1], b[1], e), mix(a[2], b[2], e), mix(a[3], b[3], e), mix(a[4], b[4], e)];
      if (l.works && made < Math.floor(t * l.works * 1.15) && made < l.works) { const z = -3 + (made % 8) * 2.2, pl = plan(v.world.space, { x: -10.4, y: 120, z, nx: 0, ny: 1, nz: 0, part: 0 }, { x: 10, y: 120, z, nx: 0, ny: 1, nz: 0, part: 0 }, "auto", 0, 60, statsOf(STARTER_FIT).thrift, new Build(v.world.space)); const id = 900000 + made * 50, list = pl.parts.map((p, i) => ({ ...p, id: id + i }) as Part); for (const p of list) g.partsView.set(p, 0.34); parts.push({ p: list, id }); made++; if (parts.length > 6) for (const p of parts.shift()!.p) g.partsView.drop(p.id, "fell", p); }
    }
    for (const q of parts) for (const p of q.p) g.partsView.drop(p.id, "salvage", p); const s = [...times].sort((p, q) => p - q), at = (q: number): number => +(s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0).toFixed(2), mean = s.reduce((n, q) => n + q, 0) / Math.max(1, s.length);
    out.legs.push({ name: l.name, fps: +(1000 / mean).toFixed(1), mean: +mean.toFixed(2), p95: at(0.95), p99: at(0.99), worst: at(1), slow: s.filter((q) => q > 33.4).length, calls, triangles: tris });
  }
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory; if (m) out.machine.heapMB = Math.round(m.usedJSHeapSize / 1e6); out.machine.textures = r.info.memory.textures; out.machine.geometries = r.info.memory.geometries;
  g.tour = null; g.weatherLock = null; g.resize(); console.log(JSON.stringify(out)); const row = (q: Result["legs"][number]): string => `<tr><td>${esc(q.name)}</td>${[q.fps, q.p95, q.p99, q.worst, q.slow, q.calls, (q.triangles / 1e6).toFixed(2)].map((n) => `<td class="num" style="text-align:right;padding-left:22px">${n}</td>`).join("")}</tr>`;
  const e = el(`<section class="screen panel solid" aria-label="Benchmark"><h2>Benchmark</h2><p class="dim">${esc(String(out.machine.card))}, ${W} by ${H}</p><table style="border-spacing:0 8px"><thead><tr class="dim small"><th style="text-align:left">Leg</th>${["frames a second", "p95 ms", "p99 ms", "worst ms", "over 33 ms", "draws", "million triangles"].map((n) => `<th style="text-align:right;padding-left:22px;font-weight:400">${n}</th>`).join("")}</tr></thead><tbody>${out.legs.map(row).join("")}</tbody></table><div class="row"><button class="btn go">Copy the results</button><button class="btn" id="again">Play</button></div></section>`);
  e.querySelector(".go")!.addEventListener("click", (c) => { void navigator.clipboard.writeText(JSON.stringify(out, null, 1)); (c.currentTarget as HTMLElement).textContent = "Copied"; }); e.querySelector("#again")!.addEventListener("click", () => { location.href = location.pathname; }); ui.replaceChildren(e); return out;
}
