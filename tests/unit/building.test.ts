import { beforeAll, describe, expect, it } from "vitest";
import { HEALTH, KIND, LEVEL, TICK_RATE, WP, WorldPhysics, boxesOf, chargesLeft, placeOf, type PieceRow } from "@winkit/shared";
import { buildRules } from "../../server/src/rules";
import { duel, loadWorlds, setup, ARENA } from "./harness";

beforeAll(loadWorlds);
type Game = ReturnType<typeof duel>;
/** Two people in the open on the grid, `a` looking north at `b` ten metres off. */
const field = (weapon: number = WP.rifle): Game => { const g = duel(weapon); g.place(g.a, 1.5, 4.5); g.place(g.b, 1.5, -5.5, Math.PI); g.a.sim.ads = 1; return g; };
const build = (g: Game, kind: number, i = 0, j = 0, turn = 0, h = 0, who = g.a) => g.m.building.ask(who.id, { kind, i, j, turn, h });
const wall = (g: Game) => { build(g, KIND.wall); return (g.of("piece").at(-1) as PieceRow)[0]; };
const shoot = (g: Game, n = 1, pitch = 0) => { for (let k = 0; k < n; k++) { Object.assign(g.a.sim, { ammo: 5, fireCd: 0, ads: 1, yaw: 0, pitch }); g.input(g.a, { yaw: 0, pitch, buttons: 0 }); g.ticks(1); g.input(g.a, { yaw: 0, pitch, buttons: 1 | 2 }); g.ticks(1); } };
const why = (g: Game) => g.of("refused").map((m) => m.why);

describe("building", () => {
  it("puts a piece up, tells everybody, and takes a charge from the builder", () => {
    const g = field(); build(g, KIND.wall);
    expect(g.sent).toContainEqual({ to: null, type: "piece", msg: [1, KIND.wall, 0, 0, 0, 0, 0] }); expect(g.m.phys.pieces).toBe(1);
    const c = g.sent.find((s) => s.type === "charges")!; expect(c.to).toBe(g.a.id); expect(chargesLeft(c.msg.full, g.m.tickNo, g.m.building.rules)).toBe(11);
  });
  it("stops at the last charge until one comes back", () => {
    const g = field(); for (let k = 0; k < 13; k++) build(g, KIND.wall, k % 3 - 1, Math.floor(k / 6), Math.floor(k / 3) % 2);
    expect(g.of("piece")).toHaveLength(12); expect(why(g)).toEqual(["charges"]); g.ticks(4 * TICK_RATE); build(g, KIND.wall, -1, 2, 0); expect(g.of("piece")).toHaveLength(13);
  });
  it("refuses what is out of reach, in somebody, over an item or taken, and charges nothing for it", () => {
    const g = field(); build(g, KIND.wall, 0, -6); g.place(g.b, 1.5, 0); build(g, KIND.wall); const med = ARENA.items[0]!; g.place(g.a, 1.5, 12); build(g, KIND.wall, Math.floor(med.x / 3), 3, 1);
    g.place(g.a, 1.5, 4.5); g.place(g.b, 1.5, -5.5); build(g, KIND.wall, 0, 1); build(g, KIND.half, 0, 1);
    expect(why(g)).toEqual(["reach", "person", "item", "taken"]); expect(g.of("charges")).toHaveLength(1);
  });
  it("may go under somebody's feet, and they stand on it", () => { const g = field(); build(g, KIND.floor, 0, 1); expect(why(g)).toEqual([]); g.ticks(5, () => g.input(g.a, {})); expect(g.a.sim.y).toBeCloseTo(0.15, 2); });
  it("is for the living, on foot, while people can move; nonsense gets no answer", () => {
    const g = field(); g.m.building.ask(g.a.id, { kind: 99 }); g.m.building.ask(77, { kind: 0, i: 0, j: 0, turn: 0, h: 0 }); expect(g.sent).toEqual([]);
    g.a.alive = false; build(g, KIND.wall); g.a.alive = true; g.a.sim.ride = 1; build(g, KIND.wall); g.a.sim.ride = 0; g.m.phase = "countdown"; build(g, KIND.wall); expect(why(g)).toEqual(["now", "now", "now"]); expect(g.of("piece")).toEqual([]);
  });
  it("takes away somebody's oldest piece when they have too many", () => {
    const g = field(); Object.assign(g.m.building, { rules: { ...g.m.building.rules, perPlayer: 2 } }); build(g, KIND.wall, 0, 0); build(g, KIND.wall, 0, 1); build(g, KIND.wall, 1, 1); expect(g.of("gone")).toEqual([[1]]); expect(g.m.phys.pieces).toBe(2);
  });
  it("a full match takes only from the one who builds", () => {
    const g = field(); Object.assign(g.m.building, { rules: { ...g.m.building.rules, perMatch: 1 } }); build(g, KIND.wall, 0, 0); g.place(g.b, 1.5, -2); build(g, KIND.wall, 0, -1, 0, 0, g.b); expect(why(g)).toEqual(["full"]); build(g, KIND.wall, 0, 1); expect(g.of("gone")).toEqual([[1]]);
  });
  it("what somebody built stays when they leave, and is not counted as the next person's", () => { const g = field(); wall(g); g.m.leave(g.a.id); expect(g.m.phys.pieces).toBe(1); expect(g.m.building.count(g.a.id)).toBe(0); });
  it("is gone when the next match starts, and everybody has all charges again", () => { const g = field(); wall(g); g.m["beginCountdown"](); expect(g.m.phys.pieces).toBe(0); expect(g.of("gone")).toEqual([[1]]); expect(g.a.builtFull).toBe(0); expect(g.m.building.rows()).toEqual([]); });
});

describe("a piece under fire", () => {
  it("saves whoever is behind it for seven rifle rounds", () => {
    const g = field(); wall(g); shoot(g, 6); expect(g.m.phys.pieces).toBe(1); expect(g.b.health).toBe(HEALTH); shoot(g); expect(g.of("gone")).toEqual([[1]]); shoot(g, 1, -0.08); expect(g.b.health).toBeLessThan(HEALTH); // Aimed lower: the rifle has climbed
  });
  it("shows how bad it is, once for each state", () => { const g = field(); wall(g); shoot(g, 6); expect(g.of("crack")).toEqual([[1, 1], [1, 2]]); expect(g.m.building.rows()).toEqual([[1, KIND.wall, 0, 0, 0, 0, 2]]); });
  it("feels nothing when somebody in front of it is hit", () => { const g = field(); wall(g); g.place(g.b, 1.5, 1); shoot(g, 1); expect(g.b.health).toBeLessThan(HEALTH); shoot(g, 6, 0.4); expect(g.of("gone")).toEqual([]); });
  it("stops an arrow and is hurt by it", () => { const g = field(WP.bow); wall(g); shoot(g, 1); g.ticks(5); expect(g.b.health).toBe(HEALTH); expect(g.of("crack")).toEqual([[1, 1]]); });
  it("falls to the second grenade; the wall behind it is spared by the first", () => {
    const g = field(WP.launcher); wall(g); build(g, KIND.wall, 0, -1); shoot(g, 1); g.ticks(30); expect(g.of("gone")).toEqual([]); expect(g.of("crack").map((c) => c[0])).toEqual([1]); shoot(g, 1); g.ticks(30); expect(g.of("gone")).toEqual([[1]]);
  });
  it("comes down to two rivets, and stands up to two rounds from a rifle", () => { for (const [weapon, gone] of [[WP.rivet, 1], [WP.rifle, 0]] as const) { const g = field(weapon); wall(g); shoot(g, 2); expect(g.of("gone")).toHaveLength(gone); } });
  it("takes down what stood on it, in one message", () => { const g = field(); const id = wall(g); build(g, KIND.floor, 0, 0, 0, LEVEL); g.m.building.hurt([[id, 999]]); expect(g.of("gone")).toEqual([[1, 2]]); });
  it("drops the guns that lay on it and loses the tomahawks that stuck in it", () => {
    const g = field(); wall(g); build(g, KIND.floor, 0, 0, 0, LEVEL); g.m["leaveDrop"](WP.smg, 0, 9, 1.5, LEVEL / 100 + 0.15, 1.5); g.m.axes.push({ id: 5, owner: g.a.id, x: 1.5, y: 1, z: 0.1, nx: 0, ny: 0, nz: 1 }, { id: 6, owner: g.a.id, x: 9, y: 0, z: 0, nx: 0, ny: 1, nz: 0 });
    g.m.building.hurt([[1, 999]]); expect(g.m.drops).toHaveLength(1); expect(g.m.drops[0]).toMatchObject({ weapon: WP.smg, ammo: 9 }); expect(g.m.drops[0]!.y).toBeCloseTo(0, 3); expect(g.m.axes.map((a) => a.id)).toEqual([6]);
  });
  it("a vehicle on it comes down too", () => {
    const g = field(); wall(g); build(g, KIND.floor, 0, 0, 0, LEVEL); g.m.streaks.parked = [{ id: 900, kind: 1, x: 1.5, y: LEVEL / 100 + 0.15, z: 1.5, yaw: 0 }]; g.m.building.hurt([[1, 999]]); g.ticks(90); expect(g.m.streaks.parked[0]!.y).toBeCloseTo(0, 1);
  });
});

describe("server settings and late arrivals", () => {
  it("numbers come from the server's settings, and nonsense is ignored", () => {
    expect(buildRules({})).toEqual(expect.objectContaining({ charges: 12, recharge: 4, health: 150, perPlayer: 120, perMatch: 1500 }));
    expect(buildRules({ BUILD_CHARGES: "20", BUILD_RECHARGE: "2.5", BUILD_HEALTH: "-3", BUILD_PER_MATCH: "lots" })).toEqual(expect.objectContaining({ charges: 20, recharge: 2.5, health: 150, perMatch: 1500 }));
  });
  it("a page that hears of the pieces later has the same solids", () => {
    const g = field(); wall(g); build(g, KIND.ramp, 0, 1); const page = new WorldPhysics(ARENA).fork();
    for (const [id, kind, i, j, turn, h] of [...g.m.building.rows()].reverse()) page.putPiece(id, boxesOf(placeOf({ kind, i, j, turn, h })!));
    for (let k = 0; k < 200; k++) { const a = k * 0.03, d = [Math.sin(a), -0.1, Math.cos(a)] as const; expect(page.rayDistance(1.5, 1.2, 4.9, ...d, 30)).toBe(g.m.phys.rayDistance(1.5, 1.2, 4.9, ...d, 30)); }
  });
  it("nobody can be walled in at a start of the real map", () => {
    const g = setup(2, "meridian"), a = g.p[0]!, s = g.m.phys.map.spawns[0]!; Object.assign(a.sim, { x: s.x + 1.6, y: s.y, z: s.z });
    for (let k = 0; k < 8; k++) g.m.building.ask(a.id, { kind: KIND.wall, i: Math.floor(s.x / 3) + (k >> 2), j: Math.floor(s.z / 3) + ((k >> 1) & 1), turn: k & 1, h: Math.round(s.y * 100) });
    expect(g.m.phys.fits(s.x, s.y + 0.05, s.z, 1.7, 0.3)).toBe(true);
  });
});
