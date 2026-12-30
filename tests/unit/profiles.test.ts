import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { BTN, WP, type MatchFacts, type ServerMessages } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { profiles } from "../../server/src/season/routes";
import { keyOf, openStore, type Store } from "../../server/src/season/store";
import { loadWorlds, setup } from "./harness";
import { Online, until, type Guest } from "./online";

const ADA = "a".repeat(32), BEA = "b".repeat(32);
const facts = (o: Partial<MatchFacts> = {}): MatchFacts => ({ place: 30, won: false, kills: 0, headshots: 0, dealt: 10, taken: 0, longest: 0, ran: 200, crates: 0, drums: 0, blade: 0, road: 0, ...o });

describe("the web address of saved progress", () => {
  let web: Server, url = "", store: Store;
  beforeAll(async () => { store = openStore(null); const app = express(); app.use(profiles(store)); web = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); }); url = `http://127.0.0.1:${(web.address() as AddressInfo).port}`; });
  afterAll(() => { web.close(); store.close(); }); afterEach(() => { vi.restoreAllMocks(); });
  const post = (path: string, body: unknown, ip = "203.0.113.5"): Promise<Response> => fetch(url + path, { method: "POST", headers: { "Content-Type": "text/plain", "X-Forwarded-For": ip }, body: typeof body === "string" ? body : JSON.stringify(body) });
  it("shows a profile, changes what is worn and deletes everything", async () => {
    for (let i = 0; i < 3; i++) store.settle(keyOf(ADA), facts());
    const r = await post("/profile", { pass: ADA, site: "winkit" }); expect(r.headers.get("access-control-allow-origin")).toBe("*"); expect(await r.json()).toMatchObject({ success: true, error: null, data: { finished: 3 } });
    expect(await (await post("/profile/wear", { pass: ADA, look: { skin: 1 } })).json()).toMatchObject({ data: { look: { skin: 1 } } });
    expect(await (await post("/profile/forget", { pass: ADA })).json()).toEqual({ success: true, data: null, error: null }); expect(store.read(keyOf(ADA)).finished).toBe(0);
  });
  it("refuses what is no pass, and what is far too long", async () => { for (const bad of ["{", "null", "[]", { pass: "x" }, {}]) expect((await post("/profile", bad)).status).toBe(400); expect((await post("/profile", "x".repeat(5000))).status).toBe(413); });
  it("says nothing about what went wrong inside", async () => { const said = vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(store, "read").mockImplementation(() => { throw new Error("SQLITE secret path"); }); const r = await post("/profile", { pass: ADA }, "203.0.113.7"); expect(r.status).toBe(503); expect(await r.text()).not.toContain("SQLITE"); expect(said).toHaveBeenCalled(); });
  it("stops somebody who asks without end", async () => { let last = 200; for (let i = 0; i < 125; i++) last = (await post("/profile", { pass: BEA }, "203.0.113.8")).status; expect(last).toBe(429); expect((await post("/profile", { pass: BEA }, "203.0.113.9")).status).toBe(200); });
});

describe("a match reports what everybody did", () => {
  beforeAll(loadWorlds);
  const game = () => { const g = setup(3), told: { id: number; f: MatchFacts }[] = []; (g.m as Match).opts.settled = (id, f) => { told.push({ id, f }); }; g.live(); const [a, b, c] = g.p; g.arm(a!, WP.knife); return { ...g, a: a!, b: b!, c: c!, told }; };
  const stab = (g: ReturnType<typeof game>, p: typeof g.a, q: typeof g.a): void => { q.health = 1; g.place(p, 0, 0); g.place(q, 0, -1); g.ticks(1); g.input(p, { buttons: BTN.fire, ...g.aim(p, q) }); g.ticks(20); };
  it("once each: the fallen when they fall, the winner at the end", () => {
    const g = game(); g.place(g.c, 42, 42); stab(g, g.a, g.b); expect(g.told).toEqual([{ id: g.b.id, f: expect.objectContaining({ place: 3, won: false }) }]);
    g.input(g.a, {}); g.ticks(60); stab(g, g.a, g.c); expect(g.m.phase).toBe("ended"); expect(g.told.map((t) => t.id).sort()).toEqual([1, 2, 3]); expect(g.told.find((t) => t.id === g.a.id)!.f).toMatchObject({ place: 1, won: true, kills: 2, blade: 2 });
  });
  it("but not bots, and not somebody who left", () => { const g = game(); (g.c as { bot: boolean }).bot = true; g.m.leave(g.b.id); stab(g, g.a, g.c); expect(g.told.map((t) => t.id)).toEqual([g.a.id]); });
});

describe("progress in an online match", () => {
  const net = new Online(2597); beforeAll(() => net.start()); afterAll(() => net.stop()); afterEach(() => net.leaveAll());
  const live = async (g: Guest) => { const r = net.roomOf(g.room.roomId)!, m = r.match; await until(() => m.phaseEnd); m.phaseEnd = m.tickNo + 2; await until(() => m.phase === "countdown"); m.phaseEnd = m.tickNo + 2; await until(() => m.phase === "live"); return m; };
  it("reaches the player it belongs to, and their look reaches everybody", async () => {
    const a = await net.quick({ name: "Ada", pass: ADA }), b = await net.quick({ name: "Bea", pass: BEA }); let got: ServerMessages["progress"] | null = null, other = false; a.room.onMessage("progress", (p) => { got = p; }); b.room.onMessage("progress", () => { other = true; });
    const m = await live(a), p = m.players.get(a.id)!; p.tally.ran = 500; p.protectedUntil = 0; p.sim.mode = 0; p.sim.y = -40; p.sim.grounded = 0; await until(() => got); expect(got!).toMatchObject({ from: 0, profile: { finished: 1 }, gained: [["Match finished", 1]] }); expect(other).toBe(false);
  });
  it("counts one browser once in a match, and plays on without a pass", async () => {
    const a = await net.quick({ pass: ADA }), b = await net.quick({ pass: ADA }), c = await net.quick({ pass: "nonsense" } as never); const told = [0, 0, 0]; [a, b, c].forEach((g, i) => g.room.onMessage("progress", () => { told[i]!++; }));
    const m = await live(a); for (const g of [a, b, c]) { const p = m.players.get(g.id)!; p.tally.ran = 500; p.protectedUntil = 0; p.sim.mode = 0; p.sim.y = -40; p.sim.grounded = 0; } await until(() => told[0]); await new Promise((r) => setTimeout(r, 150)); expect(told).toEqual([1, 0, 0]);
  });
});
