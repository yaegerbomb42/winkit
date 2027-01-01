import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import { PARTY_ROOM, PUBLIC_SIZE, TEAM, isPartyCode, type LobbyInfo, type PartyServerMessages, type ServerStatus } from "@winkit/shared";
import { Online, until } from "./online";

/* Friends who gather before a match, and the two kinds of public match side by side, on a real server. */
const net = new Online(2597);
beforeAll(() => net.start());
afterAll(() => net.stop());
const status = async (): Promise<ServerStatus> => (await (await fetch(`${net.url}/status`)).json()) as ServerStatus;
afterEach(async () => { await net.leaveAll(); await until(async () => (await status()).matches.length === 0); });

interface State { code: string; leader: number; fill: boolean; members: Map<string, { id: number; name: string; ready: boolean; connected: boolean }> }
interface Friend { room: Room<unknown, State>; go: PartyServerMessages["go"][] }
const friend = async (how: (c: Client) => Promise<Room>): Promise<Friend> => {
  const room = net.track(await how(new Client(net.url))) as unknown as Room<unknown, State>, f: Friend = { room, go: [] }; room.onMessage("go", (m: PartyServerMessages["go"]) => { f.go.push(m); }); room.onMessage("*", () => {}); await until(() => room.state?.members?.size); return f;
};
const found = (name: string) => friend((c) => c.create(PARTY_ROOM, { name })), follow = (code: string, name: string) => friend((c) => c.joinById(code, { name }));
const members = (f: Friend) => [...f.room.state.members.values()];

describe("a party", () => {
  it("has a code of its own kind, four places and a leader", async () => {
    const a = await found("Ada"), code = a.room.state.code; expect(isPartyCode(code)).toBe(true); const b = await follow(code, "Bea"), c = await follow(code, "Cy"); await follow(code, "Di"); await until(() => members(a).length === 4);
    expect(members(a).map((p) => p.name)).toEqual(["Ada", "Bea", "Cy", "Di"]); expect(a.room.state.leader).toBe(1); await expect(follow(code, "Eve")).rejects.toThrow(/locked|full/i);
    await a.room.leave(); await until(() => members(b).length === 3); expect(b.room.state.leader).toBe(2); expect(members(c)).toHaveLength(3);
  });
  it("sends everybody who is ready after the leader, and nobody else", async () => {
    const a = await found("Ada"), code = a.room.state.code, b = await follow(code, "Bea"), c = await follow(code, "Cy"); b.room.send("ready", { on: true }); await until(() => members(a).some((p) => p.ready));
    b.room.send("go", { match: "ABCDEF" }); b.room.send("fill", { on: false }); a.room.send("go", { match: "<b>" }); a.room.send("go", { match: "ABCDEF" }); await until(() => b.go.length); expect(b.go).toEqual([{ match: "ABCDEF", size: 2, fill: true }]); await until(() => !members(a).some((p) => p.ready)); expect([a.go, c.go]).toEqual([[], []]);
  });
  it("is neither a match nor anybody playing", async () => { const a = await found("Ada"); await follow(a.room.state.code, "Bea"); expect(await status()).toEqual({ players: 0, matches: [] }); });
  it("comes into one match as one team", async () => {
    const party = (await found("Ada")).room.state.code, how = { mode: "teams" as const, party, size: 3 }, a = await net.quick(how), x = await net.quick({ mode: "teams", fill: false }), b = await net.guest((c) => c.joinById(a.room.roomId, how)), c = await net.guest((q) => q.joinById(a.room.roomId, how));
    expect(x.room.roomId).toBe(a.room.roomId); const m = net.roomOf(a.room.roomId)!.match, team = (id: number) => m.players.get(id)!.team; expect([team(b.id), team(c.id)]).toEqual([team(a.id), team(a.id)]); expect(team(x.id)).not.toBe(team(a.id));
    m.phaseEnd = m.tickNo + 2; await until(() => m.phase === "countdown"); expect(m.players.size).toBe(TEAM.size); expect(m.squads!.members(team(a.id))).toHaveLength(4); expect(m.squads!.members(team(x.id))).toHaveLength(1);
    const d = await net.quick({ mode: "teams" }); await until(() => m.players.size === TEAM.size); expect(team(d.id)).toBe(team(a.id)); expect(m.squads!.members(team(a.id)).filter((p) => p.bot)).toHaveLength(0);
  });
});

describe("the two kinds of public match", () => {
  const kinds = async (): Promise<LobbyInfo["mode"][]> => (await status()).matches.map((m) => m.mode).sort();
  it("never mixes them, and keeps a place for each", async () => {
    const a = await net.quick({ mode: "solo" }), b = await net.quick({ mode: "teams" }), c = await net.quick({ mode: "solo" }), d = await net.quick({}); expect(b.room.roomId).not.toBe(a.room.roomId); expect(c.room.roomId).toBe(a.room.roomId); expect(net.roomOf(d.room.roomId)).toBeTruthy(); expect(await kinds()).toEqual(["solo", "teams"]);
    expect((a.room.state as { teams: boolean }).teams).toBe(false); expect((b.room.state as { teams: boolean }).teams).toBe(true); expect(net.roomOf(a.room.roomId)!.match.players.get(a.id)!.team).toBe(0);
  });
  it("lets people into a solo match that a page without teams opened", async () => { const a = await net.quick({}), b = await net.quick({ mode: "solo" }); expect(b.room.roomId).toBe(a.room.roomId); });
  it("opens teams while two solo matches run", async () => {
    const run = async () => { const g = await net.quick({ mode: "solo" }), m = net.roomOf(g.room.roomId)!.match; await until(() => m.phaseEnd); m.phaseEnd = m.tickNo + 2; await until(() => m.phase === "countdown"); m.phaseEnd = m.tickNo + 2; await until(() => m.phase === "live"); return g; };
    const a = await run(), b = await run(); expect(b.room.roomId).not.toBe(a.room.roomId); await until(() => !net.roomOf(a.room.roomId)!.locked); const c = await net.quick({ mode: "solo" }); expect([a.room.roomId, b.room.roomId]).toContain(c.room.roomId); // The third place is not for them
    await net.quick({ mode: "teams" }); expect(await kinds()).toEqual(["solo", "solo", "teams"]); expect(net.roomOf(a.room.roomId)!.match.players.size).toBeGreaterThanOrEqual(PUBLIC_SIZE);
  });
  it("opens a private teams match with sides to choose", async () => {
    const a = await net.guest((c) => c.create("match", { private: true, mode: "teams" })), b = await net.guest((c) => c.joinById(a.room.roomId, {})), m = net.roomOf(a.room.roomId)!.match; expect([m.players.get(a.id)!.team, m.players.get(b.id)!.team]).toEqual([1, 2]); b.room.send("team", { team: 1 }); await until(() => m.players.get(b.id)!.team === 1);
  });
});
