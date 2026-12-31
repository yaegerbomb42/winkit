// Many players at once, made of nothing but sockets: npm run load -- 32 40 [delay ms] [jitter ms] [loss %]
// They walk, shoot, build and die around the station, while the server says how long its steps take.
import { spawn } from "node:child_process";
import { BTN } from "../shared/src/sim.ts";
import { Puppet, sleep } from "../tests/helpers.ts";
const [N = 16, secs = 30, delay = 0, jitter = 0, loss = 0] = process.argv.slice(2).map(Number), there = process.env.AT ? Number(process.env.AT) : 0, port = there || 2570 + Math.floor(Math.random() * 300), s = there ? null : spawn(process.execPath, ["dist/server.mjs"], { env: { ...process.env, PORT: String(port), METRICS: "1", FARWAKE_DATA: "memory", MOST: String(Math.max(32, N)) }, stdio: ["ignore", "ignore", "inherit"] });
const get = async (): Promise<Record<string, number>> => there ? {} : (await (await fetch(`http://127.0.0.1:${port}/farwake/metrics`)).json()) as Record<string, number>;
try {
  for (let i = 0; i < 60; i++) { try { await get(); break; } catch { await sleep(150); } }
  const all = await Promise.all(Array.from({ length: N }, async (_, i) => { const p = new Puppet(undefined, `Load ${i}`); await p.join(port); await p.enter(); return { p, turn: Math.random() * 6, n: 0, stitch: 0, built: 0, dead: 0, gap: 0, last: 0, gaps: [] as number[] }; })); for (const q of all) { q.p.bytes = 0; q.p.ws.on("message", (_d, bin) => { if (!bin) return; const t = performance.now(); if (q.last) q.gaps.push(t - q.last); q.last = t; }); }
  const t0 = performance.now(), seen: Record<string, number>[] = []; let next = t0; while (performance.now() - t0 < secs * 1000) {
    for (const q of all) { q.n++; if (Math.random() * 100 < loss) { q.p.seq += 2; continue; } // TCP would deliver it late; a lost frame of input is the harsher case
      if (q.n % 45 === 0) q.turn += (Math.random() - 0.5) * 2.4; const b = q.p.body, fire = q.n % 60 < 14, m = q.p.find("dead"); if (m && !q.dead) { q.dead = q.n; } if (q.dead && q.n > q.dead + 60) { q.dead = 0; q.p.said = q.p.said.filter((x) => x.t !== "dead"); q.p.tell({ t: "enter", where: "frontier" }); }
      const go = (): void => { if (q.p.ws.readyState !== 1) return; q.p.act((q.n % 200 < 90 ? BTN.sprint : 0) | (fire ? BTN.fire : 0) | (q.n % 170 === 0 ? BTN.jump : 0) | (q.n % 260 < 4 ? BTN.reload : 0), { mz: 127, yaw: q.turn, pitch: -0.12 }); if (q.n % 80 === 20) { const x = b.x - Math.sin(q.turn) * 2, z = b.z - Math.cos(q.turn) * 2, at = (dx: number, dz: number) => ({ x: x + dx, y: b.y, z: z + dz, nx: 0, ny: 1, nz: 0, part: 0 }); q.p.tell({ t: "stitch", n: ++q.stitch, a: at(0, 0), b: at(Math.cos(q.turn) * 2.4, -Math.sin(q.turn) * 2.4), shape: "auto", yaw: q.turn }); } }; const wait = delay + Math.random() * jitter; if (wait) setTimeout(go, wait); else go(); }
    if (seen.length < (performance.now() - t0) / 1000) seen.push(await get()); next += 1000 / 30; await sleep(Math.max(0, next - performance.now()));
  }
  const took = (performance.now() - t0) / 1000, m = await get(), gaps = all.flatMap((q) => q.gaps).sort((a, b) => a - b); console.log(JSON.stringify({ players: N, seconds: Math.round(took), delay, jitter, loss, server: m, worstP95: Math.max(...seen.map((x) => x.p95 ?? 0)), kilobytesEachPerSecond: +(all.reduce((n, q) => n + q.p.bytes, 0) / N / took / 1000).toFixed(1), betweenPicturesMs: { median: +gaps[gaps.length >> 1]!.toFixed(1), p99: +gaps[Math.floor(gaps.length * 0.99)]!.toFixed(1) }, dropped: all.filter((q) => q.p.closed).length }, null, 1)); for (const q of all) q.p.ws.close();
} finally { s?.kill("SIGTERM"); await sleep(300); } process.exit();
