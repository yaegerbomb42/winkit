import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BREAKER, HOIST } from "../shared/src/alder.ts";
import { BTN } from "../shared/src/sim.ts";
import type { Anchor } from "../shared/src/stitch.ts";
import { serve } from "../server/src/main.ts";
import { place, Puppet, sleep } from "./helpers.ts";

type Server = Awaited<ReturnType<typeof serve>>; const open: Server[] = [], dirs: string[] = [];
const start = async (o: Partial<Parameters<typeof serve>[0]> = {}): Promise<Server> => { const s = await serve({ port: 0, host: "127.0.0.1", data: null, ...o }); open.push(s); return s; };
const stop = async (s: Server): Promise<void> => { open.splice(open.indexOf(s), 1); await s.stop(); };
afterEach(async () => { for (const s of [...open]) await stop(s); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const body = (s: Server, p: Puppet) => s.region.people.get(p.id)!, up = (x: number, y: number, z: number): Anchor => ({ x, y, z, nx: 0, ny: 1, nz: 0, part: 0 });
const goto = (s: Server, p: Puppet, x: number, y: number, z: number, yaw = 0): void => place(body(s, p).body, x, y, z, yaw);
const settle = () => sleep(420);

describe("two people at Alder Reach", () => {
  it("see each other move, build, break and mend the same bridge, and find it again after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-")); dirs.push(dir); let s = await start({ data: join(dir, "a.sqlite") }); const a = await new Puppet(undefined, "Ada").join(s.port), b = await new Puppet(undefined, "Bo").join(s.port); await a.enter(); await b.enter();
    goto(s, a, -6.6, 120, -5, -Math.PI / 2); goto(s, b, 14, 120.02, -5, Math.PI / 2); await settle(); await b.wait("who", (m) => m.add.some((w) => w.name === "Ada")); expect(b.poses.get(a.id)!.x).toBeCloseTo(-6.6, 1);
    a.tell({ t: "stitch", n: 1, a: up(5, 120, -5), b: up(-6.2, 120, -5), shape: "auto", yaw: 0 }); await b.wait("part"); await sleep(60); const parts = b.said.filter((m) => m.t === "part"); expect(parts.length).toBe(5); expect(a.said.find((m) => m.t === "no")).toBeUndefined();
    const me = a.find("me", (m) => !!m.me.pack)!; expect(me.me.pack!.goods.metal).toBeLessThan(60);
    // Bo shoots the piece at the west end until it goes, from the far side
    const west = [...s.region.build.parts.values()].toSorted((m, n) => m.x - n.x)[0]!, id = west.id; west.hp = 20; goto(s, a, -20, 120, -9); goto(s, b, -8.6, 120, -5, -Math.PI / 2); await settle(); const pitch = -Math.atan2(1.66, west.x + 8.6); for (let i = 0; i < 4; i++) { b.act(BTN.fire, { yaw: -Math.PI / 2, pitch }); await sleep(60); b.act(0, { yaw: -Math.PI / 2, pitch }, 8); await sleep(140); }
    const gone = await a.wait("gone", (m) => m.ids.includes(id)); expect(gone.why).toBe("shot"); await a.wait("gone", (m) => m.why === "fell"); const left = s.region.build.parts.size; expect(left).toBeGreaterThan(0); expect(left).toBeLessThan(4);
    // Mending what is left, then a restart
    const part = [...s.region.build.parts.values()][0]!; part.hp = part.max * 0.5; goto(s, a, part.x + 1, 120.2, -5); await settle(); a.tell({ t: "use", kind: "mend", id: part.id }); await a.wait("crack", (m) => m.id === part.id && m.hp > part.max * 0.6); const keep = [...s.region.build.parts.values()].map((p) => [p.id, Math.round(p.hp)]);
    await stop(s); await a.wait("bye"); s = await start({ data: join(dir, "a.sqlite") }); expect([...s.region.build.parts.values()].map((p) => [p.id, Math.round(p.hp)])).toEqual(keep); const c = await new Puppet(a.token, "Ada").join(s.port); const w = c.find("welcome")!; expect(w.alive).toBe(true); expect(w.me.gun.serial).toBe(a.find("welcome")!.me.gun.serial); const cell = await c.wait("cell", (m) => m.parts.length > 0); expect(cell.parts.length).toBe(left); expect(w.me.gun.built).toBe(5);
  });
  it("shoot, fall, drop a pack once, and keep the receiver", async () => {
    const s = await start(), a = await new Puppet(undefined, "Ada").join(s.port), b = await new Puppet(undefined, "Bo").join(s.port), c = await new Puppet(undefined, "Cy").join(s.port); for (const p of [a, b, c]) await p.enter(); const serial = b.find("welcome")!.me.gun.serial;
    goto(s, a, 25, 120.02, 33, Math.PI); goto(s, b, 25, 120.02, 44); goto(s, c, 28, 120.02, 44); await settle();
    for (let i = 0; i < 9 && !b.find("dead"); i++) { a.act(BTN.ads, { yaw: Math.PI, pitch: -0.05 }, 12); await sleep(230); a.act(BTN.fire | BTN.ads, { yaw: Math.PI, pitch: -0.05 }); await sleep(60); }
    const dead = await b.wait("dead"); expect(dead.by).toBe("Ada"); expect(dead.kept.join()).toContain(serial); expect(dead.lost.join()).toContain("metal"); const pack = await a.wait("drop"), d = pack.d;
    goto(s, a, d.x + 0.5, d.y, d.z); goto(s, c, d.x - 0.5, d.y, d.z); const total = (): number => [a, c].reduce((n, p) => n + body(s, p).pack.goods.fittings, 0); s.region.drops.get(d.id)!.pack.goods = { metal: 0, timber: 0, aggregate: 0, fittings: 7, rounds: 0, dressings: 0 }; for (let i = 0; i < 5; i++) { a.tell({ t: "use", kind: "drop", id: d.id }); c.tell({ t: "use", kind: "drop", id: d.id }); } await sleep(200); expect(total()).toBe(7); expect(s.region.drops.size).toBe(0);
    b.said = []; await b.enter(); const w = await b.wait("me", (m) => !!m.me.gun); expect(w.me.gun!.serial).toBe(serial); expect(w.me.gun!.lives).toBe(2); expect(a.find("hit", (m) => m.down)).toBeTruthy();
  });
  it("run the turbine: two controls, hold, open workshop, one pattern, learned at a bench", async () => {
    const s = await start({ quiet: 0 }), a = await new Puppet(undefined, "Ada").join(s.port); await a.enter(); await a.wait("event", (m) => m.e.phase === "called");
    goto(s, a, HOIST.x - 1, 127, HOIST.z); await settle(); a.tell({ t: "use", kind: "hoist", id: 0 }); await a.wait("event", (m) => m.e.hoist > 0); goto(s, a, BREAKER.x, 124.5, BREAKER.z + 1.2); await settle(); a.tell({ t: "use", kind: "breaker", id: 0 }); await a.wait("event", (m) => m.e.phase === "power"); s.region.event.held = s.region.event.need - 0.2; await a.wait("event", (m) => m.e.phase === "open");
    goto(s, a, 23, 120, -11); await settle(); a.tell({ t: "use", kind: "pattern", id: 0 }); await a.wait("me", (m) => !!m.me.pack?.patterns.length); a.tell({ t: "learn" }); await a.wait("say", (m) => m.kind === "warn"); goto(s, a, -97.6, 151.05, 32.4); await settle(); a.tell({ t: "learn" }); expect((await a.wait("say", (m) => m.kind === "learn")).text).toBe("Twin sear"); expect(body(s, a).doc.known).toContain("a_burst");
  });
  it("turn away a page of another version, a bad pass, and noise", async () => { const s = await start(), a = await new Puppet().join(s.port); await a.enter(); a.ws.send("{"); a.ws.send(JSON.stringify({ t: "stitch", a: null })); a.ws.send(JSON.stringify({ t: "fit", fit: { barrel: "x" } })); a.ws.send(new Uint8Array([1, 9, 9])); await sleep(100); expect(a.closed).toBe(0); expect(s.region.people.size).toBe(1); const p = new Puppet("short"); await expect(p.join(s.port)).rejects.toThrow(); expect(p.find("refused")!.code).toBe("bad"); });
});

describe("copies of the world", () => {
  it("keeps one from before a new format and one a day, seven at most, and starts from any of them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fw-")); dirs.push(dir); const file = join(dir, "a.sqlite"); let s = await start({ data: file }); const a = await new Puppet(undefined, "Ada").join(s.port); await a.enter(); const y = s.region.world.ground.at(-60, 32); goto(s, a, -60, s.region.world.ground.at(-60, 30), 30); await settle(); a.tell({ t: "stitch", n: 1, a: up(-60, y, 32), b: up(-60, y, 32), shape: "fire", yaw: 0 }); await a.wait("part"); s.store.setMeta("format", "1"); await stop(s);
    s = await start({ data: file }); const list = (): string[] => readdirSync(join(dir, "copies")).sort(); expect(list()).toEqual(["before-format-2.sqlite"]); for (let d = 0; d < 9; d++) s.store.copies(file, Date.UTC(2027, 0, 1 + d)); expect(list().filter((f) => f.startsWith("day-"))).toHaveLength(7); expect(list()[1]).toBe("day-2027-01-03.sqlite"); const n = s.region.build.parts.size; await stop(s);
    const back = await start({ data: join(dir, "copies", "before-format-2.sqlite") }); expect(back.region.build.parts.size).toBe(n); const w = await new Puppet(a.token, "Ada").join(back.port); expect(w.find("welcome")!.me.gun.serial).toBe(a.find("welcome")!.me.gun.serial);
  }, 20000);
});
