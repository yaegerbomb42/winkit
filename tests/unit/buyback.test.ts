import { beforeAll, describe, expect, it } from "vitest";
import { BUYBACK, CAUSE, CRATE, EMPTY_PURSE, MODE, TEAM, WP, WorldPhysics, aloft, buyState, createZone, initPhysics, kitPrice, meridian, type Purse, type ServerMessages, type TeamJoin } from "@winkit/shared";
import { purseLine } from "../../client/src/team-look";
import { Crew } from "../../server/src/game/crew";
import { Match } from "../../server/src/game/match";
import { Nav } from "../../server/src/game/nav";
import type { Player } from "../../server/src/game/player";
import { ARENA, loadWorlds } from "./harness";

let yard: WorldPhysics, land: WorldPhysics;
beforeAll(async () => { await loadWorlds(); await initPhysics(); yard = new WorldPhysics(ARENA); land = new WorldPhysics(meridian()); });

type Sent = { to: number | null; type: keyof ServerMessages; msg: any };
/** Two teams of two on the ground: a and c against b and d. */
function game(mode: "teams" | "solo" = "teams", world = yard) {
  const sent: Sent[] = [], m = new Match({ isPrivate: true, seed: 5, mode }, world, { send: (to, type, msg) => { sent.push({ to, type, msg }); } });
  let id = 0; const come = (bot = false, how: TeamJoin = {}): Player => m.join(++id, `P${id}`, bot, how), [a, b, c, d] = [come(), come(), come(), come()] as [Player, Player, Player, Player];
  m.requestStart(1); for (let i = 0; i < 60 * 30 && m.phase !== "live"; i++) m.tick(); expect(m.phase).toBe("live"); m.zone = null;
  const place = (p: Player, x: number, z: number): void => { Object.assign(p.sim, { x, y: 0, z, vx: 0, vy: 0, vz: 0, mode: 0, grounded: 1 }); p.protectedUntil = 0; p.clearHistory(); p.record(m.tickNo); };
  place(a, -30, -30); place(c, -25, -30); place(b, 30, 30); place(d, 34, 30);
  const slay = (by: Player, who: Player): void => m.harm(by, who, CAUSE.dog, 1000), run = (secs: number): void => { for (let i = 0; i < secs * 60; i++) m.tick(); };
  const kit = () => m.crates.list.find((q) => q.team), down = (): void => { const q = kit()!; q.at = m.tickNo - (CRATE.height / CRATE.fall) * 60 - 1; }, open = (p: Player): boolean => { const q = kit(); if (q) place(p, q.x, q.z + 1); return m.crates.use(p, { id: p.id, team: p.team, health: p.body, sim: p.sim }); };
  return { m, sent, a, b, c, d, come, place, slay, run, kit, down, open, cash: (p: Player) => m.buyback.purse(p.team).cash, rich: (p: Player, n = 3000) => m.buyback.earn(p, n), said: () => sent.filter((s) => s.type === "notice").at(-1)?.msg.text ?? "", of: (t: keyof ServerMessages) => sent.filter((s) => s.type === t) };
}

describe("a team's money", () => {
  it("comes in with eliminations and power crates, and belongs to all of the team", () => {
    const g = game(); g.slay(g.a, g.b); expect(g.cash(g.a)).toBe(BUYBACK.kill); expect(g.cash(g.c)).toBe(BUYBACK.kill); expect(g.cash(g.d)).toBe(0);
    const at = g.m.crates.drop(0, { x: -25, y: 0, z: -30 }, 60); expect(g.m.crates.use(g.c, { id: g.c.id, team: g.c.team, health: 100, sim: g.c.sim })).toBe(true); expect(at.team).toBeUndefined(); expect(g.cash(g.a)).toBe(BUYBACK.kill + BUYBACK.crate);
    g.rich(g.a, 1e6); expect(g.cash(g.a)).toBe(BUYBACK.most);
  });
  it("is told to that team alone", () => {
    const g = game(); g.sent.length = 0; g.slay(g.a, g.b); expect(new Set(g.of("purse").map((s) => s.to))).toEqual(new Set([g.a.id, g.c.id]));
  });
  it("does not exist where everybody is on their own", () => {
    const g = game("solo"); g.slay(g.a, g.b); expect(g.of("purse")).toHaveLength(0); expect(g.m.buyback.callIn(g.a.id)).toBe(false); expect(g.kit()).toBeUndefined();
  });
  it("starts from nothing in every match", () => { const g = game(); g.rich(g.a); g.m.buyback.begin(); expect(g.m.buyback.purse(g.a.team)).toMatchObject({ cash: 0, price: BUYBACK.price, sent: false }); });
});

describe("a respawn kit", () => {
  it("costs the team money, comes down near the buyer, and brings back whoever is out", () => {
    const g = game(); g.rich(g.a, 700); g.slay(g.b, g.c); expect(g.c.alive).toBe(false); expect(g.m.buyback.callIn(g.a.id)).toBe(true); expect(g.cash(g.a)).toBe(100);
    const q = g.kit()!; expect(q.team).toBe(g.a.team); expect(Math.hypot(q.x - g.a.sim.x, q.z - g.a.sim.z)).toBeLessThan(30); expect(g.open(g.a)).toBe(false); g.down(); expect(g.open(g.b)).toBe(false); expect(g.open(g.a)).toBe(true);
    const s = g.c.sim; expect(g.c.alive).toBe(true); expect(g.c.health).toBe(100); expect(s.mode).toBe(MODE.dive); expect(s.y).toBeGreaterThan(60); expect(s.weapon).toBe(WP.pistol); expect(g.of("back").at(-1)!.msg).toEqual({ team: g.a.team, by: g.a.id, ids: [g.c.id] });
    g.run(1); expect(g.c.protectedUntil).toBe(Infinity); // Nobody is shot out of the sky
    g.run(12); expect(aloft(s)).toBe(false); expect(Math.hypot(s.x - q.x, s.z - q.z)).toBeLessThan(40); g.run(4); g.slay(g.b, g.c); expect(g.c.alive).toBe(false);
  });
  it("is opened once, however many reach for it", () => {
    const g = game(); g.rich(g.a); g.slay(g.b, g.c); g.m.buyback.callIn(g.a.id); g.down(); expect(g.open(g.a)).toBe(true); expect(g.open(g.a)).toBe(false); expect(g.of("back")).toHaveLength(1);
  });
  it("is refused with a reason: nobody out, no money, one under way, called by somebody who is out", () => {
    const g = game(), call = (p: Player) => g.m.buyback.callIn(p.id); g.rich(g.a, 500); expect(call(g.a)).toBe(false); expect(g.said()).toMatch(/still in/); g.slay(g.b, g.c); expect(call(g.a)).toBe(false); expect(g.said()).toMatch(/costs \$600.*\$500/);
    g.rich(g.a); expect(call(g.c)).toBe(false); expect(g.said()).toMatch(/still stands/); expect(call(g.a)).toBe(true); const had = g.cash(g.a); expect(call(g.a)).toBe(false); expect(g.said()).toMatch(/on its way/); expect(g.cash(g.a)).toBe(had); expect(g.m.crates.list.filter((q) => q.team)).toHaveLength(1);
  });
  it("gets dearer every time", () => {
    const g = game(); g.rich(g.a); for (const n of [0, 1]) { g.slay(g.b, g.c); const had = g.cash(g.a); expect(g.m.buyback.callIn(g.a.id)).toBe(true); expect(had - g.cash(g.a)).toBe(kitPrice(n)); g.down(); g.open(g.a); g.run(16); } expect(kitPrice(1)).toBe(900);
  });
  it("cannot be called once only the last pocket is left", () => {
    const g = game(); g.rich(g.a); g.slay(g.b, g.c); const z = createZone(yard.map, 3, 480, 0); g.m.zone = z; g.m.tickNo = z.pocketAt * 60; expect(g.m.buyback.callIn(g.a.id)).toBe(false); expect(g.said()).toMatch(/Too late/);
  });
  it("gives the money back when the fallout takes it", () => {
    const g = game(); g.rich(g.a, 600); g.slay(g.b, g.c); g.m.buyback.callIn(g.a.id); expect(g.cash(g.a)).toBe(0); const q = g.kit()!; g.m.zone = { start: g.m.tickNo - 600, x: 0, z: 0, pocketAt: 1e4, closeAt: 2e4, blasts: [{ x: q.x, z: q.z, at: 0, near: 16, full: 16 }] };
    for (const p of [g.a, g.b, g.d]) { g.place(p, 34, 34); p.protectedUntil = Infinity; } g.run(1.1); expect(g.kit()).toBeUndefined(); expect(g.m.buyback.purse(g.a.team)).toMatchObject({ cash: 600, price: 600, sent: false });
  });
  it("is gone with the last of its team, and the match is over for them", () => {
    const g = game(); g.rich(g.a); g.slay(g.b, g.c); g.m.buyback.callIn(g.a.id); g.slay(g.b, g.a); expect(g.kit()).toBeUndefined(); expect(g.m.phase).toBe("ended"); expect([g.a.place, g.c.place]).toEqual([2, 2]);
  });
  it("leaves out whoever is not there any more", () => { const g = game(); g.rich(g.a); g.slay(g.b, g.c); g.m.setConnected(g.c.id, false); expect(g.m.buyback.callIn(g.a.id)).toBe(false); });
  it("takes bots to bring back a person whose whole team is bots", () => {
    let crew: Crew | null = null; const m: Match = new Match({ isPrivate: false, seed: 5, mode: "teams", staff: () => { crew?.staff(TEAM.size); } }, land, { send: () => {} }); crew = new Crew(m, 3, new Nav(land));
    const a = m.join(1, "Ana", false, {}); m.phaseEnd = m.tickNo + 1; for (let i = 0; i < 60 * 30 && m.phase !== "live"; i++) m.tick(); m.zone = null; const mates = m.squads!.members(a.team).filter((p) => p.bot); expect(mates).toHaveLength(3); for (const p of [...m.players.values()]) if (p.team !== a.team) m.leave(p.id);
    const put = (p: Player, s: { x: number; y: number; z: number }): void => { Object.assign(p.sim, { x: s.x, y: s.y, z: s.z, vx: 0, vy: 0, vz: 0, mode: 0, grounded: 1 }); p.protectedUntil = Infinity; p.clearHistory(); p.record(m.tickNo); };
    const spot = land.map.spawns.find((s) => m.crates.near({ ...s, yaw: 0 }))!, far = land.map.spawns.filter((s) => Math.hypot(s.x - spot.x, s.z - spot.z) > 110)[0]!, foe = m.join(99, "Foe", true, {}); foe.team = 50; foe.alive = true; foe.late = false; put(foe, far); mates.forEach((p) => put(p, spot)); put(a, spot);
    m.harm(foe, a, CAUSE.dog, 1000); expect([a.alive, m.phase]).toEqual([false, "live"]); expect(mates.every((p) => p.guide)).toBe(true); m.buyback.earn(mates[0]!, 600);
    for (let i = 0; i < 60 * 45 && !a.alive; i++) { crew.drive(); m.tick(); } expect(a.alive).toBe(true); expect(mates.some((p) => p.guide)).toBe(false);
  });
});

describe("what a page says about it", () => {
  const p: Purse = { ...EMPTY_PURSE, cash: 600, until: 1000 };
  it("names who comes back and what it costs, only when it can be done", () => {
    expect(purseLine(p, ["Ben"], false, 5)).toEqual({ text: "Bring Ben back, $600", ready: true }); expect(purseLine(p, ["Ben", "Cy"], false, 5).text).toBe("Bring 2 teammates back, $600"); expect(purseLine({ ...p, cash: 300 }, ["Ben"], false, 5)).toEqual({ text: "$300 of $600 for a respawn kit", ready: false });
    expect(purseLine(p, [], true, 5)).toEqual({ text: "Your team can bring you back", ready: false }); expect(purseLine({ ...p, sent: true }, ["Ben"], false, 5).text).toMatch(/green light/); expect(purseLine(p, ["Ben"], false, 1000).text).toMatch(/No more/); expect(purseLine(EMPTY_PURSE, [], false, 0).text).toBe("");
    expect(buyState(p, 0, 5)).toBe("none");
  });
});
