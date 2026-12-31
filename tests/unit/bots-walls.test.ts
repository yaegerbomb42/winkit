import { beforeAll, describe, expect, it } from "vitest";
import { DOOR, KIND, PUBLIC_SIZE, WP, WorldPhysics, initPhysics, meridian, placeOf, solidsOf } from "@winkit/shared";
import { Bot } from "../../server/src/game/bot";
import { Breach, type Obstacle } from "../../server/src/game/breach";
import { Crew } from "../../server/src/game/crew";
import { Match } from "../../server/src/game/match";
import { Nav, type Spot } from "../../server/src/game/nav";
import { ARENA, duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
type Game = ReturnType<typeof duel>;
const at = (kind: number, i: number, j: number, turn = 0) => placeOf({ kind, i, j, turn, h: 0 })!;
const fork = (): WorldPhysics => new WorldPhysics(ARENA).fork();
const crosses = (way: readonly Spot[], from: Spot, z: number): number => { let a = from; for (const b of way) { if ((a.z - z) * (b.z - z) <= 0 && a.z !== b.z) return a.x + ((b.x - a.x) * (z - a.z)) / (b.z - a.z); a = b; } return NaN; };
const FROM = { x: 1.5, z: 5 }, TO = { x: 1.5, z: -5 };

describe("ways past what people built", () => {
  it("lead around a wall that appears after the place was first looked at, and straight again when it is gone", () => {
    const w = fork(), nav = new Nav(w); expect(nav.path(FROM, TO)).toEqual([TO]); w.putPiece(1, solidsOf(at(KIND.wall, 0, 0))); const way = nav.path(FROM, TO); expect(way.length).toBeGreaterThan(1);
    const x = crosses(way, FROM, 0); expect(x < -0.3 || x > 3.3).toBe(true); w.removePiece(1); expect(nav.path(FROM, TO)).toEqual([TO]);
  });
  it("are each match's own, while what is known of the map is shared", () => {
    const world = new WorldPhysics(ARENA), all = new Nav(world), a = world.fork(), b = world.fork(), one = all.forMatch(a), two = all.forMatch(b); a.putPiece(1, solidsOf(at(KIND.wall, 0, 0))); one.path(FROM, TO); expect(two.path(FROM, TO)).toEqual([TO]); expect(all.path(FROM, TO)).toEqual([TO]);
    let rays = 0; const ray = world.rayDistance.bind(world); world.rayDistance = (...q) => { rays++; return ray(...q); }; b.putPiece(1, solidsOf(at(KIND.wall, 0, 0))); two.path(FROM, TO); const first = rays; rays = 0; all.forMatch(b).path(FROM, TO); expect(rays).toBe(first); // Only straight lines are left to feel out
  });
  it("go through a shut door rather than a long way round, and through a wall when there is nothing else near", () => {
    const w = fork(); for (let i = -9; i <= 9; i++) w.putPiece(i + 10, solidsOf(at(i === 1 ? KIND.doorway : KIND.wall, i, 0))); const nav = new Nav(w); const door = crosses(nav.path(FROM, TO), FROM, 0); expect(door).toBeGreaterThan(3.8); expect(door).toBeLessThan(5.2);
    w.putPiece(11, solidsOf(at(KIND.wall, 1, 0))); const way = nav.path(FROM, TO); expect(way.at(-1)).toEqual(TO); expect(Math.abs(crosses(way, FROM, 0) - 1.5)).toBeLessThan(4);
  });
  it("find a way from right beside a wall", () => { const w = fork(); w.putPiece(1, solidsOf(at(KIND.wall, 0, 0))); for (const z of [0.46, 0.6, 0.8, -0.46, -0.7]) { const from = { x: 1.5, z }, to = { x: 1.5, z: -Math.sign(z) * 5 }, x = crosses(new Nav(w).path(from, to), from, 0); expect(x < 0.1 || x > 2.9, `${z}: ${x}`).toBe(true); } });
});

describe("what to do about something in the way", () => {
  const wall: Obstacle = { x: 0, y: 1, z: 0, far: 1, door: false, low: false }, can = { ask: true, waiting: false };
  it("asks for another way first, then shoots; knocks at doors; climbs what is low; and gives up in the end", () => {
    const b = new Breach(); expect(b.decide(null, 0, can)).toBe("walk"); expect(b.decide(wall, 10, can)).toBe("ask"); expect(b.decide(wall, 18, { ...can, waiting: true })).toBe("walk"); expect(b.decide(wall, 26, can)).toBe("shoot"); expect(b.busy(30)).toBe(true);
    expect(b.decide({ ...wall, low: true }, 34, can)).toBe("climb"); expect(b.decide({ ...wall, door: true }, 42, can)).toBe("knock"); expect(b.decide({ ...wall, door: true }, 300, can)).toBe("shoot"); expect(b.decide(wall, 2000, can)).toBe("walk"); expect(b.busy(2000)).toBe(false);
  });
  it("starts afresh with a new body", () => { const b = new Breach(); b.decide(wall, 1, can); b.reset(); expect(b.busy(2)).toBe(false); expect(b.decide(wall, 3, can)).toBe("ask"); });
});

describe("bots among walls", () => {
  /** A bot on its way north from z = 4.5 to z = -12; everybody else is far off and there is nothing to pick up. */
  function trek(build: (g: Game) => void, seed = 3, weapon: number = WP.rifle, start = { x: 1.5, z: 4.5 }): { g: Game; ticks: number } {
    const g = duel(weapon); g.place(g.b, 42, 40); g.b.protectedUntil = Infinity; build(g); g.place(g.a, start.x, start.z); const nav = new Nav(g.m.phys), bot = new Bot(g.a.id, 0.6, seed, nav); g.a.sim.holster = WP.knife;
    ARENA.items.forEach((_, i) => bot["given"].add(i)); let n = 0; g.ticks(1, () => bot.think(g.m)); ARENA.items.forEach((_, i) => bot["given"].add(i)); bot["goTo"](g.m, 1.5, -12);
    while (n < 1500 && g.a.sim.z > -4) { n++; if (!bot.headedFor || Math.abs(bot.headedFor.z + 12) > 0.1) bot["goTo"](g.m, 1.5, -12); nav.work(150); const c = bot.think(g.m); if (c) g.m.command(bot.id, c); g.ticks(1); }
    return { g, ticks: n };
  }
  const put = (g: Game, kind: number, i: number, j: number, turn = 0): void => { g.place(g.c, i * 3 + 1.5, j * 3 + 4); g.c.builtFull = 0; g.m.building.ask(g.c.id, { kind, i, j, turn, h: 0 }); g.place(g.c, 42, 42); };
  it("goes around a single wall without a shot", () => { for (const seed of [1, 2, 3]) { const { g, ticks } = trek((q) => put(q, KIND.wall, 0, 0), seed); expect(ticks).toBeLessThan(500); expect(g.of("gone")).toEqual([]); } });
  it("opens the door in a long row of walls", () => {
    for (const seed of [1, 2, 3]) { const { g, ticks } = trek((q) => { for (let i = -5; i <= 5; i++) put(q, i === 0 ? KIND.doorway : KIND.wall, i, 0); expect(q.of("piece")).toHaveLength(11); }, seed); expect(ticks).toBeLessThan(600); expect(g.of("door").some((d) => d.door !== DOOR.shut)).toBe(true); expect(g.of("gone")).toEqual([]); }
  });
  it.each([WP.rifle, WP.pistol, WP.knife, WP.shotgun, WP.launcher])("gets out of a box it was walled into, with weapon %i", (weapon) => {
    const { g, ticks } = trek((q) => { put(q, KIND.wall, 0, 1); put(q, KIND.wall, 0, 2); put(q, KIND.wall, 0, 1, 1); put(q, KIND.wall, 1, 1, 1); expect(q.of("piece")).toHaveLength(4); }, 3, weapon); expect(ticks).toBeLessThan(1200); expect(g.of("gone").length).toBeGreaterThan(0); expect(g.a.alive).toBe(true);
  });
  it("a full match with a thousand pieces going up and down costs little, and nobody stands before a wall for long", async () => {
    await initPhysics(); const world = new WorldPhysics(meridian()), ways = new Nav(world); ways.survey(); let moved = 0;
    const m = new Match({ isPrivate: true, seed: 5 }, world, { send: (_, t) => { if (t === "door") moved++; } }), crew = new Crew(m, 5, ways.forMatch(m.phys)); m.join(1, "Ada"); crew.fill(Array.from({ length: PUBLIC_SIZE - 1 }, (_, i) => i + 2)); m.requestStart(1);
    let cost = 0, n = 0, worst = 0, longest = 0; const still = new Map<number, { x: number; z: number; since: number }>();
    while (m.tickNo < 60 * 100 && m.phase !== "ended") {
      if (m.phase === "live" && m.tickNo % 3 === 0) { const all = [...m.players.values()].filter((p) => p.alive), p = all[Math.floor(m.tickNo / 3) % all.length]!; p.builtFull = 0; const s = p.sim; m.building.ask(p.id, { kind: [KIND.wall, KIND.doorway, KIND.half][m.tickNo % 7 % 3]!, i: Math.floor((s.x - Math.sin(s.yaw) * 4) / 3), j: Math.floor((s.z - Math.cos(s.yaw) * 4) / 3), turn: m.tickNo % 2, h: Math.round(s.y * 100) }); }
      const t = performance.now(); crew.drive(); m.tick(); const d = performance.now() - t; if (m.phase !== "live") continue; cost += d; n++; worst = Math.max(worst, d); const me = m.players.get(1)!; me.health = 100;
      for (const p of m.players.values()) { if (p.id === 1 || !p.alive) continue; const q = still.get(p.id); if (!q || Math.hypot(p.sim.x - q.x, p.sim.z - q.z) > 1.5) still.set(p.id, { x: p.sim.x, z: p.sim.z, since: m.tickNo }); else longest = Math.max(longest, m.tickNo - q.since); }
    }
    console.info(JSON.stringify({ pieces: m.phys.pieces, doors: moved, avgMs: +(cost / n).toFixed(3), worstMs: +worst.toFixed(1), longestStill: longest / 60 })); expect(m.phys.pieces).toBeGreaterThan(300); expect(moved).toBeGreaterThan(0); expect(cost / n).toBeLessThan(6); expect(longest).toBeLessThan(60 * 25);
  }, 120000);
});
