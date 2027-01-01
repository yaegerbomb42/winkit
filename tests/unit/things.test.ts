import { beforeAll, describe, expect, it } from "vitest";
import { MapBuilder, THING, THINGS, WP, WorldPhysics, initPhysics, poseOfThing, thingBoxes, thingsAtHome, type ThingRow } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import type { Player } from "../../server/src/game/player";
import { at, cmd, run } from "./helpers";

const YARD = (() => {
  const b = new MapBuilder("Yard", "yard", 48, 48); b.box(0, -1, 0, 100, 1, 100, "dirt"); b.span(-10, 10, 0, 4, -10.3, -10, "concrete");
  b.thing(THING.desk, 0, 0); b.thing(THING.ball, 10, 0); b.thing(THING.crate, 0, -8.5); b.thing(THING.pew, 20, 0); b.thing(THING.barrel, -20, 0); for (let i = 0; i < 8; i++) b.spawn(-30 + i * 8, 30, 0, 0); return b.map;
})();
const DESK = 1, BALL = 2, CRATE = 3, PEW = 4, BARREL = 5;
let world: WorldPhysics; beforeAll(async () => { await initPhysics(); world = new WorldPhysics(YARD); });

function game() {
  const sent: { type: string; msg: any }[] = [], m = new Match({ isPrivate: true, seed: 3 }, world, { send: (_, type, msg) => { sent.push({ type, msg }); } }), p = m.join(1, "Ada"); let seq = 0;
  const put = (q: Player, x: number, z: number, yaw = 0) => { Object.assign(q.sim, { x, y: 0, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: 1 }); };
  const ticks = (n: number, c: object = {}) => { for (let i = 0; i < n; i++) { m.command(1, cmd({ yaw: p.sim.yaw, pitch: p.sim.pitch, view: m.tickNo, ...c, seq: ++seq })); m.tick(); } };
  const row = (id: number): ThingRow => sent.filter((s) => s.type === "things").flatMap((s) => s.msg as ThingRow[]).filter((r) => r[0] === id).at(-1) ?? thingsAtHome(YARD.things)[id - 1]!;
  const where = (id: number) => poseOfThing(row(id)); return { m, p, sent, put, ticks, where };
}
const arm = (p: Player, w: number) => { p.sim.weapon = p.weapon = w; p.sim.ammo = 30; };

describe("things that give way", () => {
  it("lie still, and cost no messages, until something touches them", () => { const g = game(); g.put(g.p, 30, 30); g.ticks(120); expect(g.sent.some((s) => s.type === "things")).toBe(false); expect(g.m.things.strays()).toEqual([]); });
  it("a shot desk slides away from the shooter and comes to rest on the floor", () => {
    const g = game(); g.put(g.p, 0, 5); arm(g.p, WP.rifle); const aim = { yaw: 0, pitch: -0.24 }; for (let i = 0; i < 40; i++) g.ticks(1, { ...aim, buttons: 1 }); g.ticks(300);
    const p = g.where(DESK); expect(p.z).toBeLessThan(-0.4); expect(p.y).toBeGreaterThan(-0.05); expect(p.y).toBeLessThan(1); const n = g.sent.length; g.ticks(60); expect(g.sent.slice(n).some((s) => s.type === "things")).toBe(false);
  });
  it("walking into a desk pushes it along, and nobody is ever stopped by one", () => {
    const g = game(); g.put(g.p, 0, 3); g.ticks(90, { my: 1 }); expect(g.where(DESK).z).toBeLessThan(-1); expect(g.p.sim.z).toBeLessThan(-4.5);
  });
  it("a light ball flies where a heavy pew hardly moves", () => {
    const g = game(); g.put(g.p, 10, 3); g.ticks(60, { my: 1, buttons: 0 }); const ball = Math.hypot(g.where(BALL).x - 10, g.where(BALL).z); g.put(g.p, 20, 3); g.ticks(60, { my: 1 }); expect(ball).toBeGreaterThan(1.5); expect(Math.abs(g.where(PEW).z)).toBeLessThan(ball);
  });
  it("does not go through a wall however long it is shot", () => {
    const g = game(); g.put(g.p, 0, -3); arm(g.p, WP.rifle); for (let i = 0; i < 200; i++) { g.p.sim.ammo = 30; g.ticks(1, { yaw: 0, pitch: -0.2, buttons: 1 }); } g.ticks(120); expect(g.where(CRATE).z).toBeGreaterThan(-10.05);
  });
  it("a blast throws what is near and leaves what is far", () => {
    const g = game(); g.m.things.blast(-20, 0.2, 1, 5); g.ticks(90); const p = g.where(BARREL); expect(Math.hypot(p.x + 20, p.z)).toBeGreaterThan(1); expect(g.where(DESK)).toEqual(poseOfThing(thingsAtHome(YARD.things)[0]!));
  });
  it("all go home for the next match, and late comers hear of every one that has not", () => {
    const g = game(); g.m.things.blast(-20, 0.2, 1, 5); g.ticks(30); expect(g.m.things.strays().map((r) => r[0])).toEqual([BARREL]); g.m.things.clear(); expect(g.m.things.strays()).toEqual([]); g.ticks(30); expect(g.where(BARREL)).toEqual(poseOfThing(thingsAtHome(YARD.things)[4]!));
  });
});
describe("things and the people among them", () => {
  const fork = () => { const w = world.fork(); for (const r of thingsAtHome(YARD.things)) w.putThing(r[0], thingBoxes(YARD.things[r[0] - 1]!.kind, poseOfThing(r))); return w; };
  it("an upright desk can be stood on but not one on its side", () => {
    const w = fork(), s = at(0, 0, 1.5); s.grounded = 0; run(s, w, 60, {}); expect(s.y).toBeCloseTo(0.76, 2);
    w.putThing(DESK, thingBoxes(THING.desk, { x: 0, y: 0.5, z: 0, qx: 0, qy: 0, qz: Math.SQRT1_2, qw: Math.SQRT1_2 })); run(s, w, 60, {}); expect(s.y).toBeLessThan(0.1);
  });
  it("stop bullets and say which one it was; the shared map knows of none", () => {
    expect(fork().castShot(0, 0.6, 5, 0, 0, -1, 20)?.thing).toBe(DESK); expect(world.castShot(0, 0.6, 5, 0, 0, -1, 20)?.thing).toBe(0);
  });
  it("every kind stands on the floor and has weight", () => { for (const d of THINGS) { expect(d.mass).toBeGreaterThan(0); expect(Math.min(...d.boxes.map((b) => b.y - b.sy / 2))).toBeCloseTo(0, 5); } });
});
