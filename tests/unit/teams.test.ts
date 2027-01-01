import { beforeAll, describe, expect, it } from "vitest";
import { CAUSE, RIG, ST, TEAM, WP, WorldPhysics, cleanWish, createFlight, initPhysics, mayOpen, meridian, placeAmongPeople, readSnapshot, sidesOf, type MatchFacts, type ServerMessages, type TeamJoin } from "@winkit/shared";
import { Crew } from "../../server/src/game/crew";
import { Match } from "../../server/src/game/match";
import { Nav } from "../../server/src/game/nav";
import type { Player } from "../../server/src/game/player";
import { ARENA, loadWorlds } from "./harness";
import { cmd } from "./helpers";

let yard: WorldPhysics, land: WorldPhysics;
beforeAll(async () => { await loadWorlds(); await initPhysics(); yard = new WorldPhysics(ARENA); land = new WorldPhysics(meridian()); });

type Sent = { to: number | null; type: keyof ServerMessages; msg: any };
function game({ isPrivate = false, world = yard, bots = false }: { isPrivate?: boolean; world?: WorldPhysics; bots?: boolean } = {}) {
  const sent: Sent[] = [], facts = new Map<number, MatchFacts>(); let crew: Crew | null = null;
  const m: Match = new Match({ isPrivate, seed: 5, mode: "teams", ...(isPrivate ? {} : { staff: () => { crew?.staff(TEAM.size); }, settled: (id: number, f: MatchFacts) => { facts.set(id, f); } }) }, world, { send: (to, type, msg) => { sent.push({ to, type, msg }); } });
  if (bots) crew = new Crew(m, 3, new Nav(world));
  let id = 0; const come = (how: TeamJoin = {}, bot = false): Player => m.join(++id, `P${id}`, bot, how);
  const teams = (): number[][] => { const all = new Map<number, number[]>(); for (const p of m.players.values()) all.set(p.team, [...(all.get(p.team) ?? []), p.id]); return [...all.values()]; };
  /** Straight into the fight, everybody on the ground and nothing falling from the sky. */
  const live = (): void => { if (isPrivate) m.requestStart(1); else { m.phaseEnd = m.tickNo + 1; m.tick(); } for (let i = 0; i < 60 * 30 && m.phase !== "live"; i++) m.tick(); expect(m.phase).toBe("live"); m.zone = null; for (const p of m.players.values()) p.protectedUntil = 0; };
  const place = (p: Player, x: number, z: number): void => { Object.assign(p.sim, { x, y: 0, z, vx: 0, vy: 0, vz: 0, mode: 0, grounded: 1 }); p.protectedUntil = 0; p.clearHistory(); p.record(m.tickNo); };
  const slay = (by: Player, who: Player): void => m.harm(by, who, CAUSE.dog, 1000);
  return { m, sent, facts, come, teams, live, place, slay, crew, of: (t: keyof ServerMessages) => sent.filter((s) => s.type === t) };
}
const friends = (n: number, party = "ABCDE", more: TeamJoin = {}): TeamJoin => ({ party, size: n, ...more });

describe("finding a team", () => {
  it("keeps friends together, whoever comes in between", () => {
    const g = game(), a = g.come(friends(3)), x = g.come(), y = g.come(), b = g.come(friends(3)), c = g.come(friends(3));
    expect([b.team, c.team]).toEqual([a.team, a.team]); expect(x.team).toBe(a.team); expect(y.team).not.toBe(a.team); // One place was left over, and only one
  });
  it("takes a party of every size, and gives a fifth a team of their own", () => {
    for (const n of [1, 2, 3, 4]) { const g = game(), all = Array.from({ length: n }, () => g.come(friends(n))); expect(new Set(all.map((p) => p.team)).size).toBe(1); }
    const g = game(), four = Array.from({ length: 4 }, () => g.come(friends(4))), fifth = g.come(friends(4)); expect(new Set(four.map((p) => p.team)).size).toBe(1); expect(fifth.team).not.toBe(four[0]!.team);
  });
  it("puts people who came alone together, and leaves those alone who want to be", () => {
    const g = game(), four = [g.come(), g.come(), g.come(), g.come()], fifth = g.come(); expect(new Set(four.map((p) => p.team)).size).toBe(1); expect(fifth.team).not.toBe(four[0]!.team);
    const h = game(), duo = [h.come(friends(2, "ABCDE", { fill: false })), h.come(friends(2, "ABCDE", { fill: false }))], other = h.come(); expect(duo[0]!.team).toBe(duo[1]!.team); expect(other.team).not.toBe(duo[0]!.team);
  });
  it("frees the places of friends who never come", () => {
    const g = game(), a = g.come(friends(4)), b = g.come(); expect(b.team).not.toBe(a.team); for (let i = 0; i <= TEAM.hold * 60; i++) g.m.tick(); expect(g.come().team).toBe(a.team);
  });
  it("waits a moment for friends on the way, but not for ever", () => {
    const g = game(); g.come(); g.come(friends(1, "", { fill: false })); g.m.phaseEnd = g.m.tickNo + 1; g.m.tick(); g.m.tick(); expect(g.m.phase).toBe("countdown"); g.m.phaseEnd = g.m.tickNo + 2; g.come(friends(2, "FGHJK", { fill: false }));
    for (let i = 0; i < 60 * 3; i++) g.m.tick(); expect(g.m.phase).toBe("countdown"); for (let i = 0; i < 60 * TEAM.hold; i++) g.m.tick(); expect(g.m.phase).toBe("live");
  });
  it("takes nothing on trust from a page", () => {
    expect(cleanWish({ party: "abcde", size: 4 })).toEqual({ party: "", size: 1, fill: true }); expect(cleanWish({ party: "ABCDE", size: 99, fill: false })).toEqual({ party: "ABCDE", size: 4, fill: false });
    expect(cleanWish({ party: 7, size: "x", fill: 1 } as unknown as TeamJoin)).toEqual({ party: "", size: 1, fill: true }); expect(cleanWish(null)).toEqual({ party: "", size: 1, fill: true });
  });
  it("lets people in a private match choose their side", () => {
    const g = game({ isPrivate: true }), a = g.come(), b = g.come(), c = g.come(); expect([a.team, b.team, c.team]).toEqual([1, 2, 1]);
    expect(g.m.changeTeam(3, 2)).toBe(true); expect(c.team).toBe(2); expect(g.m.changeTeam(3, 9)).toBe(false); expect(g.m.changeTeam(3, "1")).toBe(false); expect(g.m.changeTeam(3, 3)).toBe(true);
    g.m.changeTeam(2, 1); g.m.changeTeam(3, 1); expect(g.m.requestStart(1)).toBe(false); g.m.changeTeam(2, 2); expect(g.m.requestStart(1)).toBe(true); expect(g.m.changeTeam(2, 1)).toBe(false);
    expect(game().m.changeTeam(1, 2)).toBe(false);
  });
});

describe("bots in teams", () => {
  it("fill every team to four and the match to its size, and make way for people", () => {
    const g = game({ bots: true }), a = g.come(), d = [g.come(friends(2, "ABCDE", { fill: false })), g.come(friends(2, "ABCDE", { fill: false }))]; g.m.phaseEnd = g.m.tickNo + 1; g.m.tick(); g.m.tick(); g.m.tick(); expect(g.m.phase).toBe("countdown");
    expect(g.m.players.size).toBe(TEAM.size); expect(g.m.squads!.members(a.team)).toHaveLength(4); expect(g.m.squads!.members(d[0]!.team).map((p) => p.id)).toEqual([2, 3]); for (const t of g.teams()) expect(t.length).toBeLessThanOrEqual(4);
    const e = g.m.join(90, "Eve", false, {}); expect(e.team).toBe(a.team); g.m.opts.staff!(); expect(g.m.players.size).toBe(TEAM.size); expect(g.m.squads!.members(a.team).filter((p) => p.bot)).toHaveLength(2); expect(g.m.squads!.members(a.team)).toHaveLength(4);
  });
  it("stay with the person they are with, and never fire at them", () => {
    const g = game({ bots: true, world: land }), a = g.come(); g.live(); const mates = g.m.squads!.members(a.team).filter((p) => p.bot); expect(mates).toHaveLength(3); for (const p of g.m.players.values()) if (p.team !== a.team) g.m.leave(p.id);
    const foe = g.m.join(99, "Foe", true, {}); foe.team = 50; foe.alive = true; g.place(foe, 100, 100); foe.protectedUntil = Infinity; const at = land.map.spawns[0]!; g.place(a, at.x, at.z); a.sim.y = at.y; const far = land.map.spawns.filter((s) => Math.hypot(s.x - at.x, s.z - at.z) > 35 && Math.hypot(s.x - at.x, s.z - at.z) < 60 && Math.sign(s.x) === Math.sign(at.x)).slice(0, 3);
    mates.forEach((q, i) => { g.place(q, far[i]!.x, far[i]!.z); q.sim.y = far[i]!.y; q.sim.weapon = q.weapon = WP.rifle; q.sim.ammo = 30; }); const crew = g.crew!;
    let near = 0; for (let i = 0; i < 60 * 30; i++) { crew.drive(); g.m.tick(); if (i % 60 === 0) near = Math.max(near, mates.filter((q) => Math.hypot(q.sim.x - a.sim.x, q.sim.z - a.sim.z) < 26).length); }
    expect(near).toBeGreaterThanOrEqual(2); expect(a.health).toBe(100);
  });
});

describe("fighting as a team", () => {
  const four = () => { const g = game({ isPrivate: true }), [a, b, c, d] = [g.come(), g.come(), g.come(), g.come()] as [Player, Player, Player, Player]; g.live(); g.place(a, -30, -30); g.place(c, -25, -30); g.place(b, 30, 30); g.place(d, 34, 30); return { ...g, a, b, c, d }; }; // a and c against b and d
  it("spares teammates from every kind of harm", () => {
    const { m, a, b, c } = four(); m.harm(a, c, CAUSE.dog, 500); expect(c.health).toBe(100); m.wave(a.id, c.sim.x, 1, c.sim.z, { radius: 6, damage: 200, cause: CAUSE.fuel }); expect(c.health).toBe(100); m.harm(a, b, CAUSE.dog, 20); expect(b.health).toBe(80);
  });
  it("lets shots pass through a teammate into the enemy behind", () => {
    const { m, a, b, c } = four(); a.sim.weapon = a.weapon = WP.rifle; a.sim.ammo = 30; const { place } = { place: (p: Player, x: number, z: number) => { Object.assign(p.sim, { x, y: 0, z, vx: 0, vz: 0 }); p.protectedUntil = 0; p.clearHistory(); p.record(m.tickNo); } };
    place(a, -30, -30.5); place(c, -27, -30.5); place(b, -24, -30.5); m.tick(); let seq = 1; const yaw = -Math.PI / 2; for (let i = 0; i < 40; i++) { m.command(a.id, cmd({ seq: seq++, yaw, pitch: -0.05, buttons: i % 8 < 4 ? 1 : 0, view: m.tickNo })); m.tick(); }
    expect(c.health).toBe(100); expect(b.health).toBeLessThan(100);
  });
  it("goes on while one of each side stands, and gives a team one place", () => {
    const { m, a, b, c, d, slay, of } = four(); slay(b, a); expect(m.phase).toBe("live"); expect(a.place).toBe(0); expect(of("kill").at(-1)!.msg).toMatchObject({ left: 3, sides: 2 });
    slay(c, b); expect(m.phase).toBe("live"); slay(c, d); expect(m.phase).toBe("ended"); expect([a, b, c, d].map((p) => p.place)).toEqual([1, 2, 1, 2]);
    expect(of("end").at(-1)!.msg).toMatchObject({ winner: c.id, team: c.team, reason: "last" });
  });
  it("on time, prefers the side with more people up, then the healthier one", () => {
    const { m, a, b, c, d, slay, of } = four(); slay(b, a); m.phaseEnd = m.tickNo; m.tick(); expect(of("end").at(-1)!.msg).toMatchObject({ team: b.team, reason: "time" }); expect([a.place, c.place, b.place, d.place]).toEqual([2, 2, 1, 1]);
    const h = four(); h.m.harm(h.a, h.b, CAUSE.dog, 30); h.m.phaseEnd = h.m.tickNo; h.m.tick(); expect(h.of("end").at(-1)!.msg.team).toBe(h.a.team);
  });
  it("counts the win for the fallen of the winning team, and a fair place for the rest", () => {
    const g = game(); const team = (code: string) => [g.come(friends(2, code, { fill: false })), g.come(friends(2, code, { fill: false }))] as const; const [a, b] = team("AAAAA"), [c, d] = team("BBBBB"), [e, f] = team("CCCCC"); g.live();
    g.slay(a, e); expect(g.facts.size).toBe(0); g.slay(a, f); expect(g.facts.get(e.id)).toMatchObject({ place: 9, won: false }); expect(g.facts.size).toBe(2); g.slay(c, a); g.slay(b, c); g.slay(b, d); expect(g.m.phase).toBe("ended");
    expect(g.facts.get(a.id)).toMatchObject({ place: 1, won: true, kills: 2 }); expect(g.facts.get(b.id)).toMatchObject({ won: true }); expect(g.facts.get(d.id)).toMatchObject({ place: 5, won: false }); expect(g.facts.size).toBe(6);
  });
  it("ends when the last of a side leaves", () => { const { m, b, d } = four(); m.leave(b.id); m.tick(); expect(m.phase).toBe("live"); m.leave(d.id); m.tick(); expect(m.phase).toBe("ended"); });
  it("shares a UAV, and spares teammates an EMP and a dog", () => {
    const { m, a, b, c } = four(); a.earned = [ST.uav, ST.emp, ST.dog]; m.streaks.callIn(a.id); expect(c.sim.uavT).toBeGreaterThan(0); expect(b.sim.uavT).toBe(0); m.streaks.callIn(a.id); expect(c.sim.jamT).toBe(0); expect(b.sim.jamT).toBeGreaterThan(0);
    m.streaks.callIn(a.id); for (let i = 0; i < 60 * 8; i++) m.tick(); expect(c.health).toBe(100); const uav = m.streaks.rigs.of(a.id, RIG.uav)!; m.streaks.rigs.wreck(uav, b.id); expect([a.sim.uavT, c.sim.uavT]).toEqual([0, 0]);
  });
  it("always tells where teammates are, and only a team how it is doing", () => {
    const { m, a, b, c, d, of } = four(); m.harm(b, c, CAUSE.dog, 40); for (let i = 0; i < 60; i++) m.tick(); const seen = (p: Player) => readSnapshot(m.snapshot(p.id)).entities.map((e) => e.id);
    expect(seen(a)).toContain(c.id); expect(of("squad").filter((s) => s.to === a.id).at(-1)!.msg).toEqual([{ id: a.id, health: 100, shield: 0 }, { id: c.id, health: 60, shield: 0 }]); expect(of("squad").every((s) => s.to !== null)).toBe(true); expect(of("squad").filter((s) => s.to === d.id).at(-1)!.msg.map((r: { id: number }) => r.id)).toEqual([b.id, d.id]);
  });
  it("shows the fallen only what their team can see, until the team is out", () => {
    const g = game({ isPrivate: true, world: land }), [a, b, c, d] = [g.come(), g.come(), g.come(), g.come()] as [Player, Player, Player, Player], e = g.come(); g.m.changeTeam(e.id, 3); g.live();
    const s = land.map.spawns, z = [...s].sort((p, q) => p.x + p.z - q.x - q.z); [a, c].forEach((p, i) => { g.place(p, z[0]!.x + i, z[0]!.z); p.sim.y = z[0]!.y; }); [b, d, e].forEach((p, i) => { g.place(p, z.at(-1)!.x + i, z.at(-1)!.z); p.sim.y = z.at(-1)!.y; });
    for (let i = 0; i < 30; i++) g.m.tick(); const seen = (p: Player) => readSnapshot(g.m.snapshot(p.id)).entities.map((q) => q.id); g.slay(b, a); for (let i = 0; i < 30; i++) g.m.tick(); expect(seen(a)).toEqual([c.id]); g.slay(b, c); expect(seen(a).sort()).toEqual([b.id, d.id, e.id].sort());
  });
});

describe("the numbers behind teams", () => {
  it("seats every team in one plane", () => {
    const groups = Array.from({ length: 12 }, (_, t) => [0, 1, 2, 3].map((i) => t * 4 + i + 1)), f = createFlight(meridian(), 9, 0, groups.flat(), groups); expect(f.seats.flat().sort((a, b) => a - b)).toEqual(groups.flat()); expect(Math.max(...f.seats.map((l) => l.length))).toBeLessThanOrEqual(12);
    for (const g of groups) expect(f.seats.filter((l) => g.some((id) => l.includes(id)))).toHaveLength(1);
  });
  it("keeps the last place for the kind of match that has none", () => {
    expect(mayOpen("solo", [], 3)).toBe(true); expect(mayOpen("solo", ["solo"], 3)).toBe(true); expect(mayOpen("solo", ["solo", "solo"], 3)).toBe(false); expect(mayOpen("teams", ["solo", "solo"], 3)).toBe(true); expect(mayOpen("teams", ["solo", "solo", "teams"], 3)).toBe(false); expect(mayOpen("solo", [], 1)).toBe(true); expect(mayOpen("teams", ["solo"], 1)).toBe(false);
  });
  it("counts sides and places", () => { expect(sidesOf([{ id: 1, team: 1 }, { id: 2, team: 1 }, { id: 3, team: 0 }, { id: 4, team: 0 }])).toBe(3); expect([0, 1, 2, 3].map(placeAmongPeople)).toEqual([0, 1, 5, 9]); });
});
