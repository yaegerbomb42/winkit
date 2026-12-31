/*
 * Measures one server process under simulated players. Nothing here is estimated.
 *   npm run build && npm run loadtest
 *   npm run loadtest -- --stages 20,50,100,200 --seconds 12
 *   npm run loadtest -- --url https://host     (a server you own, started with METRICS=1)
 *   npm run loadtest -- --stages 15 --alone --settle 42 --windows 5
 *     fifteen public matches of one simulated player each, the rest of the places taken by the server's own bots;
 *     a match starts 40 s after its first player, so `--settle` waits for the fight and `--windows` measures on through it
 *   npm run loadtest -- --build     everybody also builds, as fast as their charges allow
 * Bots run in their own processes, send 60 commands a second like a browser does, walk, sprint, jump,
 * turn towards visible people and shoot them, and time how long each command takes to come back acknowledged.
 */
import { fork, spawn } from "node:child_process";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@colyseus/sdk";
import { BTN, CELL_SIDE, KINDS, MSG, Writer, readSnapshot, writeCommand, type Snapshot } from "@winkit/shared";

const args = process.argv.slice(2), arg = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1] ?? d; };
/** Building: commands between two requests, and how many metres ahead the piece goes. */
const ASK_EVERY = 30, AHEAD = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (a: number[], p: number) => a.length ? a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]! : 0;

if (process.send) { // ---- Bot process
  const url = arg("url", ""), builds = args.includes("--build"), rtt: number[] = [], gaps: number[] = []; let snapshots = 0, drops = 0, built = 0, refused = 0;
  const add = async (n: number) => {
    const client = new Client(url), who = { name: `Load ${n}` }, room = await (args.includes("--alone") ? client.create("match", who) : client.joinOrCreate("match", who));
    let seq = 0, last: Snapshot | null = null, lastAt = 0, yaw = Math.random() * 6, turn = 0; const sent = new Map<number, number>(), w = new Writer();
    room.onMessage(MSG.snapshot, (b: Uint8Array) => {
      const now = performance.now(), s = readSnapshot(b); snapshots++; if (lastAt) gaps.push(now - lastAt); lastAt = now; last = s;
      const t = sent.get(s.ack); if (t !== undefined) { rtt.push(now - t); for (const k of sent.keys()) if (k <= s.ack) sent.delete(k); }
    });
    room.onMessage("charges", () => { built++; }); room.onMessage("refused", () => { refused++; });
    room.onMessage("*", () => {}); room.onLeave(() => { drops++; clearInterval(timer); }); room.send("hello", {});
    let due = performance.now(); const timer = setInterval(() => {
      for (const now = performance.now(); due <= now; due += 1000 / 60) {
        const me = last?.self; let buttons = Math.random() < 0.6 ? BTN.sprint : 0, pitch = 0; if (Math.random() < 0.01) buttons |= BTN.jump; if (Math.random() < 0.006) buttons |= [BTN.pounce, BTN.flash, BTN.mega, BTN.shield][Math.floor(Math.random() * 4)]!; if (me && me.ammo === 0) buttons |= BTN.reload;
        const foe = me && last!.entities.map((e) => ({ e, d: Math.hypot(e.x - me.x, e.z - me.z) })).sort((a, b) => a.d - b.d)[0];
        if (me && foe && foe.d < 25) { yaw = Math.atan2(-(foe.e.x - me.x), -(foe.e.z - me.z)) + (Math.random() - 0.5) * 0.06; pitch = Math.atan2(foe.e.y - me.y - 0.3, foe.d); if (seq % 40 < 12) buttons |= BTN.fire; }
        else { if (Math.random() < 0.02) turn = (Math.random() - 0.5) * 0.08; yaw += turn; }
        if (builds && me && seq % ASK_EVERY === 0) room.send("build", { kind: Math.floor(Math.random() * KINDS), i: Math.floor((me.x - Math.sin(yaw) * AHEAD) / CELL_SIDE), j: Math.floor((me.z - Math.cos(yaw) * AHEAD) / CELL_SIDE), turn: Math.floor(Math.random() * 4), h: Math.round(me.y * 100) });
        w.reset(); writeCommand(w, { seq: ++seq, buttons, mx: 0, my: 1, yaw, pitch, view: (last?.tick ?? 0) - 6 }); sent.set(seq, performance.now()); room.sendBytes(MSG.command, w.bytes());
      }
    }, 8);
  };
  process.on("message", async (m: { add?: number[]; read?: boolean }) => {
    if (m.add) { for (const n of m.add) { try { await add(n); } catch (e) { process.send!({ failed: String((e as Error)?.message ?? e) }); } } process.send!({ added: true }); }
    if (m.read) { process.send!({ stats: { p50: q(rtt, 0.5), p95: q(rtt, 0.95), p99: q(rtt, 0.99), gap99: q(gaps, 0.99), snapshots, drops, built, refused } }); rtt.length = gaps.length = 0; snapshots = built = refused = 0; }
  });
} else { // ---- Controller
  const stages = arg("stages", "20,50,100,200,300").split(",").map(Number), seconds = Number(arg("seconds", "12")), settle = Number(arg("settle", "5")), windows = Number(arg("windows", "1")), port = 2580, url = arg("url", `http://127.0.0.1:${port}`), root = fileURLToPath(new URL("..", import.meta.url));
  const srv = args.includes("--url") ? null : spawn("node", ["server/dist/index.js"], { cwd: root, env: { ...process.env, PORT: String(port), METRICS: "1" }, stdio: "inherit" });
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch { /* starting */ } if (i > 200) throw new Error("server did not start"); await sleep(200); }
  const metrics = async () => (await (await fetch(`${url}/metrics`)).json()) as any;
  await metrics(); console.log(`${cpus().length} x ${cpus()[0]?.model ?? "unknown CPU"}, Node ${process.version}, ${seconds} s per stage`);
  const PER = 50, kids: ReturnType<typeof fork>[] = [], failed: string[] = []; let n = 0; const rows: Record<string, unknown>[] = [];
  const ask = (k: (typeof kids)[number], m: object, key: string) => new Promise<any>((r) => { const h = (x: any) => { if (x[key]) { k.off("message", h); r(x[key]); } }; k.on("message", h); k.send(m); });
  for (const target of stages) {
    const jobs = new Map<number, number[]>(); for (; n < target; n++) { const k = Math.floor(n / PER); if (!jobs.has(k)) jobs.set(k, []); jobs.get(k)!.push(n); }
    for (const [k, ids] of jobs) { kids[k] ??= fork(fileURLToPath(import.meta.url), ["--url", url, ...["--alone", "--build"].filter((k) => args.includes(k))]).on("message", (m: any) => { if (m.failed) failed.push(m.failed); }); await ask(kids[k], { add: ids }, "added"); }
    await sleep(settle * 1000);
    for (let w = 0; w < windows; w++) {
      await metrics(); await Promise.all(kids.map((k) => ask(k, { read: true }, "stats"))); await sleep(seconds * 1000);
      const m = await metrics(), s = await Promise.all(kids.map((k) => ask(k, { read: true }, "stats"))), worst = (f: string) => +Math.max(...s.map((x) => x[f])).toFixed(1), mean = (f: string) => +(s.reduce((a, x) => a + x[f], 0) / s.length).toFixed(1);
      rows.push({ players: m.clients, rooms: m.rooms, "ticks/s": m.ticksPerSecond, "tick p50": m.tickMs.p50, "tick p99": m.tickMs.p99, "tick max": m.tickMs.max, "late ticks": m.lateTicks, skipped: m.skippedTicks, "cpu %": m.cpuPercent, "rss MB": m.rssMb, "out kB/s": m.out.kbPerSecond, "in kB/s": m.in.kbPerSecond, "msg out/s": m.out.messagesPerSecond, "msg in/s": m.in.messagesPerSecond, "ack p50 ms": mean("p50"), "ack p99 ms": worst("p99"), "snap gap p99": worst("gap99"), drops: s.reduce((a, x) => a + x.drops, 0), ...(args.includes("--build") ? { built: s.reduce((a, x) => a + x.built, 0), refused: s.reduce((a, x) => a + x.refused, 0) } : {}) });
      console.log(JSON.stringify(rows.at(-1)));
    }
  }
  const cols = Object.keys(rows[0]!); console.log(`\n| ${cols.join(" | ")} |\n|${cols.map(() => "---:").join("|")}|\n${rows.map((r) => `| ${cols.map((c) => r[c]).join(" | ")} |`).join("\n")}`);
  if (failed.length) console.log(`${failed.length} joins failed: ${failed[0]}`);
  for (const k of kids) k.kill(); srv?.kill(); process.exit(0);
}
