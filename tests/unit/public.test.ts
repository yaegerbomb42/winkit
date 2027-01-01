import { WARMUP } from "../../server/src/game/warmup";
import { afterAll, beforeAll, afterEach, describe, expect, it } from "vitest";
import { PUBLIC_SIZE, RULES } from "@winkit/shared";
import type { MatchRoom } from "../../server/src/room";
import { Online, until, type Guest } from "./online";

/* Public matches on a real server: computer opponents take the empty places, and people always come first. */
const net = new Online(2591);
beforeAll(() => net.start());
afterAll(() => net.stop());
afterEach(async () => { await net.leaveAll(); await until(async () => (await lobbies()).length === 0); });

interface Row { id: number; name: string; bot: boolean }
interface Lobby { phase: string; people: number; bots: number }
const lobbies = async (): Promise<Lobby[]> => ((await (await fetch(`${net.url}/status`)).json()) as { matches: Lobby[] }).matches;
const roomOf = (g: Guest): MatchRoom => net.roomOf(g.room.roomId)!;
const count = (r: MatchRoom) => { const all = [...r.match.players.values()], bots = all.filter((p) => p.bot).length; return { total: all.length, bots, people: all.length - bots }; };
const rows = (g: Guest): Row[] => [...(g.room.state as { players: Map<string, Row> }).players.values()];
/** Skips the rest of whatever wait is running. */
const hurry = (r: MatchRoom) => { r.match.phaseEnd = r.match.tickNo + 2; };
async function live(r: MatchRoom) {
  await until(() => r.match.phaseEnd); hurry(r); await until(() => r.match.phase === "countdown");
  hurry(r); await until(() => r.match.phase === "live");
}
async function end(r: MatchRoom) { hurry(r); await until(() => r.match.phase === "ended"); }

describe("bots in public matches", () => {
  it("gives one person alone a full match", async () => {
    const a = await net.quick({ name: "Ada" }), r = roomOf(a), m = r.match;
    await until(() => m.phaseEnd); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 20); await until(() => count(r).total > 1); expect(count(r)).toEqual({ total: 1 + WARMUP.bots, bots: WARMUP.bots, people: 1 }); // Company for the warm-up
    await live(r); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 1, people: 1 }); expect(m.hostId).toBe(a.id);
    const bot = [...m.players.values()].find((p) => p.bot)!, from = { x: bot.sim.x, z: bot.sim.z };
    await until(() => Math.hypot(bot.sim.x - from.x, bot.sim.z - from.z) > 2); // They really play
    for (const p of m.players.values()) p.sim.mode = 0; m.players.get(a.id)!.sim.uavT = 5; // Out of the planes await until(() => (a.snaps.at(-1)?.entities.length ?? 0) > 20);
  });
  it("puts two people and bots in one match", async () => {
    const a = await net.quick({ name: "Ada" }), b = await net.quick({ name: "Bea" }), r = roomOf(a);
    expect(b.room.roomId).toBe(a.room.roomId); await live(r); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 });
  });
  it("marks every bot, and nobody else, in the player list", async () => {
    const a = await net.quick({ name: "Ada" }), r = roomOf(a); await live(r); await until(() => rows(a).length === PUBLIC_SIZE);
    expect(rows(a).filter((p) => !p.bot).map((p) => p.name)).toEqual(["Ada"]); expect(new Set(rows(a).map((p) => p.name)).size).toBe(PUBLIC_SIZE);
  });
  it("sends somebody who comes while a match is running to a new one, and that one to the next", async () => {
    const a = await net.quick({ name: "Ada" }), r = roomOf(a); await live(r);
    const b = await net.quick({ name: "Bea" }), c = await net.quick({ name: "Cy" });
    expect(b.room.roomId).not.toBe(a.room.roomId); expect(c.room.roomId).toBe(b.room.roomId); expect(roomOf(b).match.phase).toBe("waiting"); expect(count(r).people).toBe(1);
  });
  it("stays closed when somebody leaves a running match", async () => {
    const a = await net.quick({}), b = await net.quick({}), r = roomOf(a); await live(r); await b.room.leave(); await until(() => count(r).people === 1);
    expect((await net.quick({})).room.roomId).not.toBe(a.room.roomId);
  });
  it("takes people in again when the rematch counts down, not on the results", async () => {
    const a = await net.quick({}), r = roomOf(a), m = r.match; await live(r); await end(r);
    const b = await net.quick({}); expect(b.room.roomId).not.toBe(a.room.roomId); await b.room.leave(); await until(() => !net.roomOf(b.room.roomId));
    a.room.send("rematch", { yes: true }); await until(() => m.phase === "countdown" && !r.locked);
    expect((await net.quick({})).room.roomId).toBe(a.room.roomId); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 });
  });
  /** More people than used to be needed to send every bot away. */
  const SEVERAL = 5;
  const many = async (n: number): Promise<Guest[]> => { const all: Guest[] = []; for (let i = 0; i < n; i++) all.push(await net.quick({})); return all; };
  it("fills the empty places with bots however many people play", async () => {
    const r = roomOf((await many(SEVERAL))[0]!); await live(r); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - SEVERAL, people: SEVERAL });
  });
  it("gives one bot's place to whoever comes during the countdown, and fills it again when they leave", async () => {
    const all = await many(SEVERAL), r = roomOf(all[0]!), m = r.match; await until(() => m.phaseEnd); hurry(r); await until(() => m.phase === "countdown"); expect(count(r).bots).toBe(PUBLIC_SIZE - SEVERAL);
    const d = await net.quick({}); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - SEVERAL - 1, people: SEVERAL + 1 });
    await d.room.leave(); await until(() => count(r).people === SEVERAL); expect(count(r).total).toBe(PUBLIC_SIZE); expect([...m.players.values()].every((p) => p.alive)).toBe(true);
  });
  it("with both lobbies running, lets the next person watch one and play its next match", async () => {
    const a = await net.quick({}), r = roomOf(a); await live(r); const b = await net.quick({}), s = roomOf(b); expect(s).not.toBe(r); await live(s);
    await until(() => !r.locked && !s.locked); const c = await net.quick({}), host = roomOf(c); expect([r, s]).toContain(host); expect(host.match.players.get(c.id)).toMatchObject({ alive: false, late: true });
    expect(await lobbies()).toHaveLength(2); await end(host); host.match.phaseEnd = host.match.tickNo + 2; await until(() => host.match.phase === "countdown"); expect(host.match.players.get(c.id)).toMatchObject({ alive: true, late: false });
  });
  it("keeps private matches out of the way of public ones", async () => {
    const mine = () => net.guest((c) => c.create("match", { private: true })); await mine(); await mine(); await expect(mine()).rejects.toThrow(/busy/i); expect((await net.quick({})).id).toBe(1);
  });
  it("still has room when no bot is out yet, during the countdown", async () => {
    const a = await net.quick({}), r = roomOf(a); await until(() => r.match.phaseEnd); hurry(r); await until(() => r.match.phase === "countdown");
    const b = await net.quick({}); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 }); expect(r.match.players.get(b.id)!.alive).toBe(true);
  });
  it("never makes a bot host", async () => {
    const a = await net.quick({}), b = await net.quick({}), r = roomOf(a); await live(r); expect(r.match.hostId).toBe(a.id);
    await a.room.leave(); await until(() => r.match.hostId !== a.id); expect(r.match.hostId).toBe(b.id);
  });
  it("closes the match once everyone has left, however many bots remain", async () => {
    const a = await net.quick({}), b = await net.quick({}), r = roomOf(a), id = a.room.roomId; await live(r);
    await a.room.leave(); await b.room.leave(); await until(() => !net.roomOf(id)); expect(await lobbies()).toEqual([]);
  });
  it("starts a rematch on people's votes alone, and fills up again", async () => {
    const a = await net.quick({}), b = await net.quick({}), r = roomOf(a), m = r.match; await live(r); await end(r);
    for (const p of m.players.values()) if (p.bot) m.vote(p.id, true);
    await new Promise((q) => setTimeout(q, 100)); expect(m.phase).toBe("ended");
    a.room.send("rematch", { yes: true }); await until(() => m.players.get(a.id)!.vote); expect(m.phase).toBe("ended");
    b.room.send("rematch", { yes: true }); await until(() => m.phase === "countdown"); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 });
  });
  it("lets one person alone have a rematch, and refills only between matches", async () => {
    const a = await net.quick({}), b = await net.quick({}), r = roomOf(a), m = r.match; await live(r);
    await b.room.leave(); await until(() => count(r).people === 1); await new Promise((q) => setTimeout(q, 100)); expect(count(r).total).toBe(PUBLIC_SIZE - 1);
    await end(r); a.room.send("rematch", { yes: true }); await until(() => m.phase === "countdown"); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 1, people: 1 });
  });
  it("leaves private matches without bots", async () => {
    const a = await net.guest((c) => c.create("match", { private: true })), b = await net.guest((c) => c.joinById(a.room.roomId, {})), r = roomOf(a);
    a.room.send("start", {}); await until(() => r.match.phase === "countdown"); hurry(r); await until(() => r.match.phase === "live");
    expect(count(r)).toEqual({ total: 2, bots: 0, people: 2 }); expect(b.room.roomId).toBe(a.room.roomId);
  });
});

describe("the count on the start menu", () => {
  it("lists people and bots for each public match, and never a private one", async () => {
    await net.guest((c) => c.create("match", { private: true })); expect(await lobbies()).toEqual([]);
    const a = await net.quick({}); expect(await lobbies()).toEqual([{ mode: "solo", phase: "waiting", people: 1, bots: 0, startsIn: RULES.wait + RULES.countdown }]);
    await live(roomOf(a)); expect(await lobbies()).toEqual([{ mode: "solo", phase: "live", people: 1, bots: PUBLIC_SIZE - 1, startsIn: 0 }]);
  });
});
