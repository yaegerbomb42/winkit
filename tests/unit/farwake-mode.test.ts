import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BODY, FARWAKE_MATCH, PUBLIC_SIZE, TEAM, WorldPhysics, cleanMapId, cleanMode, farwake, headcount, initPhysics, mapIdOf, mayOpen, meridian, type LobbyInfo, type ServerStatus } from "@winkit/shared";
import { describeLobby } from "../../client/src/lobbies";
import { Online, until, type Guest } from "./online";

/* Farwake as a kind of public match: a map of its own, and bots only until enough people are there. */
const { size, crowd } = FARWAKE_MATCH;
describe("the rules of the third kind", () => {
  it("knows its name and its map, and takes nonsense for the first kind", () => { expect(cleanMode("farwake")).toBe("farwake"); expect(cleanMode("dam")).toBe("solo"); expect(mapIdOf("farwake")).toBe("farwake"); expect([mapIdOf("solo"), mapIdOf("teams"), cleanMapId(undefined), cleanMapId("<b>")]).toEqual(Array(4).fill("meridian")); });
  it("fills up with bots below four people, and with none from four on", () => { expect(crowd).toBe(4); expect([1, 2, 3, 4, 5, 30].map((n) => headcount("farwake", n))).toEqual([size, size, size, 4, 5, 30]); expect([headcount("solo", 9), headcount("teams", 9)]).toEqual([PUBLIC_SIZE, TEAM.size]); });
  it("keeps a place for every kind that has none", () => {
    expect(mayOpen("solo", ["solo"], 4)).toBe(true); expect(mayOpen("solo", ["solo", "solo"], 4)).toBe(false); expect(mayOpen("farwake", ["solo", "solo"], 4)).toBe(true); expect(mayOpen("teams", ["solo", "solo", "farwake"], 4)).toBe(true); expect(mayOpen("farwake", ["solo", "teams", "farwake"], 4)).toBe(true); expect(mayOpen("farwake", ["solo", "solo", "teams", "farwake"], 4)).toBe(false);
  });
  it("is told apart in the list on the start menu", () => {
    const l: LobbyInfo = { mode: "farwake", phase: "waiting", people: 2, bots: 0, startsIn: 9 }; expect(describeLobby(l)).toEqual({ state: "Farwake, waiting", who: "2 people, bots join at the start" }); expect(describeLobby({ ...l, people: crowd }).who).toBe("4 people, no bots");
  });
});
describe("going from map to map", () => {
  it("changes what one fork stands on, and leaves the shared maps alone", async () => {
    await initPhysics(); const a = new WorldPhysics(meridian()), b = new WorldPhysics(farwake()), me = a.fork(), down = (w: WorldPhysics, x: number, z: number) => w.rayDistance(x, 30, z, 0, -1, 0, 60), at = [[20, 2], [-10, -100], [-104, 0], [112, -88]] as const;
    me.putPiece(1, [{ ...meridian().boxes[0]!, x: 0, y: 1, z: 0 }]); me.travel(b); expect(me.map).toBe(farwake()); expect(me.pieces).toBe(0); expect(me.shared).toBe(b); for (const [x, z] of at) expect(down(me, x, z)).toBeCloseTo(down(b, x, z), 5);
    const s = farwake().spawns[0]!; expect(me.fits(s.x, 0.05, s.z, BODY.standHeight, BODY.radius)).toBe(true); me.travel(a); for (const [x, z] of at) expect(down(me, x, z)).toBeCloseTo(down(a, x, z), 5); expect(() => a.travel(b)).toThrow();
  });
});
describe("public Farwake matches", () => {
  const net = new Online(2663), quick = (): Promise<Guest> => net.quick({ mode: "farwake" }), match = (g: Guest) => net.roomOf(g.room.roomId)!.match, bots = (g: Guest): number => [...match(g).players.values()].filter((p) => p.bot).length;
  const phase = async (g: Guest, to: string): Promise<void> => { const m = match(g); await until(() => m.phaseEnd); m.phaseEnd = m.tickNo + 2; await until(() => m.phase === to); };
  beforeAll(() => net.start()); afterAll(() => net.stop()); afterEach(async () => { await net.leaveAll(); await until(async () => ((await (await fetch(`${net.url}/status`)).json()) as ServerStatus).matches.length === 0); });
  it("are on their own map, apart from the others, and everybody is on their own", async () => {
    const a = await quick(), b = await net.quick({ mode: "solo" }); expect(b.room.roomId).not.toBe(a.room.roomId); expect((a.room.state as { map: string }).map).toBe("farwake"); expect((b.room.state as { map: string }).map).toBe("meridian"); expect(match(a).phys.map.id).toBe("farwake"); expect(match(a).players.get(a.id)!.team).toBe(0);
  });
  it("one person plays against bots", async () => { const a = await quick(); await phase(a, "countdown"); expect(match(a).players.size).toBe(size); await phase(a, "live"); expect(bots(a)).toBe(size - 1); });
  it("the fourth person sends the bots away before the fight, and they come back when somebody leaves", async () => {
    const a = await quick(); await quick(); await quick(); await phase(a, "countdown"); expect(bots(a)).toBe(size - 3); const d = await quick(); expect(d.room.roomId).toBe(a.room.roomId); expect([bots(a), match(a).players.size]).toEqual([0, 4]);
    await d.room.leave(); await until(() => match(a).players.size === size); expect(bots(a)).toBe(size - 3); await quick(); await phase(a, "live"); expect([bots(a), match(a).players.size]).toEqual([0, 4]);
  });
  it("private ones have the map, and bots only until they start", async () => { const a = await net.guest((c) => c.create("match", { private: true, mode: "farwake" })); expect(match(a).phys.map.id).toBe("farwake"); await until(() => bots(a) > 0);
    const b = await net.guest((c) => c.joinById(a.room.roomId, {})); a.room.send("start", {}); await phase(a, "countdown"); expect([bots(a), match(a).people.length]).toEqual([0, 2]); await b.room.leave(); });
});
