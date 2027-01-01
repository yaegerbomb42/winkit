import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ARMOR_MAX, HEALTH, PING, PingGate, readPing, type ServerMessages } from "@winkit/shared";
import { bearing, bearingTo, swing } from "../../client/src/compass";
import { keyed, plateFill } from "../../client/src/hud-parts";
import { Pings, pointedAt, type PingHost } from "../../client/src/pings";
import { Online, until } from "./online";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));
const O = { x: 0, y: 0, z: 0 }, AHEAD = { x: 0, y: 0, z: -1 };

describe("a spot somebody points at", () => {
  it.each([[null], [undefined], ["x"], [{}], [{ x: 1, y: 2, z: 3 }], [{ x: 1, y: 2, z: 3, kind: 99 }], [{ x: 1, y: 2, z: 3, kind: 0.5 }], [{ x: NaN, y: 2, z: 3, kind: 0 }], [{ x: "1", y: 2, z: 3, kind: 0 }], [{ x: 1e9, y: 0, z: 0, kind: 0 }]])("%j is refused", (m) => { expect(readPing(m, O)).toBeNull(); });
  it("passes on the place and the kind, and nothing else that was sent", () => { expect(readPing({ x: 1.234, y: 2, z: -3, kind: 1, text: "<b>" }, O)).toEqual({ x: 1.2, y: 2, z: -3, kind: 1 }); });
  it("lets a few through at once, then one at a time, for everybody on their own", () => {
    const g = new PingGate(); let n = 0; for (let i = 0; i < 20; i++) if (g.pass(1, 100)) n++; expect(n).toBe(PING.burst); expect(g.pass(2, 100)).toBe(true); expect(g.pass(1, 100 + PING.every + 0.01)).toBe(true); expect(g.pass(1, 100 + PING.every + 0.02)).toBe(false);
  });
});
describe("what a ping means", () => {
  const host = (o: Partial<PingHost> = {}): PingHost => ({ look: () => 50, eye: () => O, turned: () => ({ yaw: 0, pitch: 0 }), parked: () => [], loot: () => [], crates: () => [], foes: () => [], ...o });
  it("is the thing nearest to the line of sight, and never one behind a wall or behind one's back", () => {
    const a = { x: 0.6, y: 0, z: -20 }, b = { x: 0.2, y: 0, z: -30 }; expect(pointedAt(O, AHEAD, 50, [a, b])).toBe(b); expect(pointedAt(O, AHEAD, 22, [a, b])).toBe(a); expect(pointedAt(O, AHEAD, 50, [{ x: 0, y: 0, z: 9 }, { x: 9, y: 0, z: -9 }])).toBeNull();
  });
  it("is an enemy when one is there, or when pressed twice; else the ground, and nothing for the sky", () => {
    expect(new Pings(host({ foes: () => [{ x: 0, y: 0, z: -30 }] })).press(1, 0)?.kind).toBe(PING.enemy); const p = new Pings(host()); expect(p.press(1, 0)?.kind).toBe(PING.place); expect(p.press(1, 200)?.kind).toBe(PING.enemy); expect(p.press(1, 3000)?.kind).toBe(PING.place); expect(new Pings(host({ look: () => -1 })).press(1, 0)).toBeNull();
  });
  it("leaves one marker for each person, for a while", () => { const p = new Pings(host()); p.press(1, 0); p.press(1, 2000); expect([...p.marks(2500)]).toHaveLength(1); expect([...p.marks(2000 + PING.life * 1000 + 1)]).toHaveLength(0); });
});
describe("the compass and the plates", () => {
  it("counts clockwise from north", () => { expect(bearing(0)).toBeCloseTo(0); expect(bearing(-Math.PI / 2)).toBeCloseTo(90); expect(bearingTo(0, -5)).toBeCloseTo(0); expect(bearingTo(5, 0)).toBeCloseTo(90); expect(bearingTo(0, 5)).toBeCloseTo(180); expect(bearingTo(-5, 0)).toBeCloseTo(270); });
  it("turns the short way", () => { expect(swing(350, 10)).toBe(20); expect(swing(10, 350)).toBe(-20); expect(swing(90, 90)).toBe(0); });
  it("fills the plates one after the other with the health above the ordinary", () => { const fill = (h: number): number[] => [0, 1, 2].map((i) => plateFill(h, i)); expect(fill(HEALTH)).toEqual([0, 0, 0]); expect(fill(ARMOR_MAX)).toEqual([100, 100, 100]); const mid = fill((HEALTH + ARMOR_MAX) / 2); expect(mid[0]).toBe(100); expect(mid[2]).toBe(0); });
  it("draws keys, and shows markup as text", () => { expect(keyed("[E] <i>")).toMatch(/^<kbd>E<\/kbd> (?!<i>)/); });
});
describe("who sees a ping", () => {
  const net = new Online(2683); beforeAll(() => net.start(), 60_000); afterAll(() => net.stop());
  it("only those on the same side, and only while alive", async () => {
    const a = await net.quick({ name: "Ann", mode: "teams" }), b = await net.quick({ name: "Bo", mode: "teams" }), c = await net.quick({ name: "Cy", mode: "teams" }); await until(() => net.roomOf(a.room.roomId)); const { match } = net.roomOf(a.room.roomId)!, [pa, pb, pc] = [a, b, c].map((g) => match.players.get(g.id)!) as [never, never, never] as unknown as { team: number; sim: { x: number; y: number; z: number }; alive: boolean }[];
    expect(new Set([a, b, c].map((g) => g.room.roomId)).size).toBe(1); pb!.team = pa!.team; pc!.team = pa!.team + 1; const seen: ServerMessages["ping"][] = [], leak: unknown[] = []; b.room.onMessage("ping", (m: ServerMessages["ping"]) => seen.push(m)); c.room.onMessage("ping", (m) => leak.push(m)); a.room.onMessage("ping", (m) => leak.push(m));
    const { x, y, z } = pa!.sim; a.room.send("ping", { x: x + 5, y, z, kind: PING.enemy, from: 77 }); await until(() => seen.length); expect(seen[0]).toMatchObject({ kind: PING.enemy, from: a.id });
    a.room.send("ping", { x: x + 5000, y, z, kind: 0 }); a.room.send("ping", "x"); Object.defineProperty(pa!, "alive", { get: () => false, set: () => {} }); /* The warm-up brings people back at any moment */ a.room.send("ping", { x, y, z, kind: 0 }); await new Promise((r) => setTimeout(r, 300)); expect(seen).toHaveLength(1); expect(leak).toHaveLength(0);
  }, 30_000);
});
