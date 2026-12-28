import { afterAll, beforeAll, afterEach, describe, expect, it } from "vitest";
import { PUBLIC_SIZE } from "@winkit/shared";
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
    await until(() => m.phaseEnd); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 20); expect(count(r)).toEqual({ total: 1, bots: 0, people: 1 });
    await live(r); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 1, people: 1 }); expect(m.hostId).toBe(a.id);
    const bot = [...m.players.values()].find((p) => p.bot)!, from = { x: bot.sim.x, z: bot.sim.z };
    await until(() => Math.hypot(bot.sim.x - from.x, bot.sim.z - from.z) > 2); // They really play
    await until(() => (a.snaps.at(-1)?.entities.length ?? 0) > 20);
  });
  it("puts two people and bots in one match", async () => {
    const a = await net.quick({ name: "Ada" }), b = await net.quick({ name: "Bea" }), r = roomOf(a);
    expect(b.room.roomId).toBe(a.room.roomId); await live(r); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 });
  });
  it("marks every bot, and nobody else, in the player list", async () => {
    const a = await net.quick({ name: "Ada" }), r = roomOf(a); await live(r); await until(() => rows(a).length === PUBLIC_SIZE);
    expect(rows(a).filter((p) => !p.bot).map((p) => p.name)).toEqual(["Ada"]); expect(new Set(rows(a).map((p) => p.name)).size).toBe(PUBLIC_SIZE);
  });
  it("gives somebody joining a full match the place of a bot already out", async () => {
    const a = await net.quick({ name: "Ada" }), r = roomOf(a), m = r.match; await live(r);
    const out = [...m.players.values()].filter((p) => p.bot)[7]!; out.alive = false; const standing = m.left;
    const b = await net.quick({ name: "Bea" });
    expect(b.room.roomId).toBe(a.room.roomId); expect(b.id).toBe(out.id); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 });
    expect(m.players.get(b.id)!.name).toBe("Bea"); expect(m.left).toBeGreaterThanOrEqual(standing - 1); await until(() => rows(a).find((p) => p.id === b.id)?.bot === false);
  });
  it("still has room when no bot is out yet, during the countdown", async () => {
    const a = await net.quick({}), r = roomOf(a); await until(() => r.match.phaseEnd); hurry(r); await until(() => r.match.phase === "countdown");
    const b = await net.quick({}); expect(count(r)).toEqual({ total: PUBLIC_SIZE, bots: PUBLIC_SIZE - 2, people: 2 }); expect(r.match.players.get(b.id)!.alive).toBe(true);
  });
  it("never makes a bot host", async () => {
    const a = await net.quick({}), r = roomOf(a); await live(r); const b = await net.quick({}); expect(r.match.hostId).toBe(a.id);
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
    const a = await net.quick({}); expect(await lobbies()).toEqual([{ phase: "waiting", people: 1, bots: 0 }]);
    await live(roomOf(a)); expect(await lobbies()).toEqual([{ phase: "live", people: 1, bots: PUBLIC_SIZE - 1 }]);
  });
});
