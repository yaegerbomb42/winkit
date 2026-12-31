import { beforeAll, describe, expect, it, vi } from "vitest";
import { BTN, CAUSE, DOG, DRONE, EMP, GUNSHIP, HEALTH, RIG, RIG_BODY, SENTRY, ST, STREAK, WP, flyDrone, type RigRow } from "@winkit/shared";
import { Bot } from "../../server/src/game/bot";
import { Nav } from "../../server/src/game/nav";
import type { Player } from "../../server/src/game/player";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
type Duel = ReturnType<typeof duel>;
const give = (g: Duel, p: Player, ...list: number[]) => { p.earned = list; return g.m.streaks.callIn(p.id); };
const idle = (g: Duel, ticks: number, each = () => {}) => g.ticks(ticks, () => { g.input(g.a, {}); g.input(g.b, {}); each(); });
/** Both in the open, 20 m apart and looking at each other; the third is far off and safe. */
const field = (weapon?: number) => { const g = duel(weapon); g.place(g.a, 0, 0); g.place(g.b, 0, -20, Math.PI); g.ticks(1); g.sent.length = 0; return g; };
const rig = (g: Duel, kind: number) => g.m.streaks.rigs.list.find((r) => r.kind === kind);
/** Points `p` at a machine and fires until it is gone, or for so many ticks. */
const shootAt = (g: Duel, p: Player, kind: number, ticks: number) => g.ticks(ticks, () => {
  const r = rig(g, kind); if (!r) return; const s = p.sim, x = r.x - s.x, y = r.y + RIG_BODY[kind]!.mid - s.y - s.eye, z = r.z - s.z; s.ammo = 30; s.recP = s.recY = 0; g.input(p, { buttons: BTN.fire, yaw: Math.atan2(-x, -z), pitch: Math.atan2(y, Math.hypot(x, z)) });
});
/** Puts up a wall of planks between the two, right in front of `b`. */
const wall = (g: Duel, x: number, z: number) => g.m.phys.putPiece(900, [{ x, y: 1.5, z, sx: 5, sy: 3, sz: 0.3, yaw: 0, pitch: 0, mat: "wood", tint: 0, move: true, shot: true, vis: true, fine: false }]);

describe("sentry gun", () => {
  it("stands ahead of its owner and is known to everybody, also to somebody who comes later", () => {
    const g = field(); g.place(g.b, 40, 40); expect(give(g, g.a, ST.sentry)).toBe(true); g.ticks(8);
    const row = (g.of("rigs").at(-1) as RigRow[])[0]!; expect(row.slice(0, 3)).toEqual([RIG.sentry, expect.any(Number), 1]); expect(row[5]).toBeCloseTo(-SENTRY.ahead, 1); expect(g.sent.find((s) => s.type === "rigs")!.to).toBeNull();
    g.sent.length = 0; g.ticks(8); expect(g.of("rigs").length).toBeGreaterThan(0);
  });
  it("needs room", () => { const g = field(); g.place(g.a, 0, -32.2); expect(give(g, g.a, ST.sentry)).toBe(false); expect(g.a.earned).toEqual([ST.sentry]); expect(g.of("notice")).toHaveLength(1); });
  it("warns whoever it looks at before it fires, and then hurts them", () => {
    const g = field(); give(g, g.a, ST.sentry); g.ticks(10); expect(g.sent.find((s) => s.type === "danger")).toMatchObject({ to: 2, msg: { streak: ST.sentry } }); expect(g.b.health).toBe(HEALTH);
    g.ticks(240); expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, victim: 2, weapon: CAUSE.sentry });
  });
  it("hurts less from afar", () => {
    const lost = (z: number) => { const g = field(); g.place(g.b, 0, z); give(g, g.a, ST.sentry); g.ticks(70); g.b.body = 100000; const was = g.b.health; g.ticks(120); return was - g.b.health; };
    expect(lost(-7)).toBeGreaterThan(lost(-30) * 1.3); expect(lost(-30)).toBeGreaterThan(0);
  });
  it("sees nothing through a wall, and spares its owner and the newly spawned", () => {
    const g = field(); wall(g, 0, -10); give(g, g.a, ST.sentry); g.ticks(200); expect(g.b.health).toBe(HEALTH); expect(g.a.health).toBe(HEALTH);
    const h = field(); h.b.protectedUntil = Infinity; give(h, h.a, ST.sentry); h.ticks(200); expect(h.b.health).toBe(HEALTH);
  });
  it("can be shot, tells the shooter, and leaves a wreck", () => {
    const g = field(); g.place(g.a, 30, 30); g.place(g.b, 30, 12, Math.PI); give(g, g.a, ST.sentry); g.b.protectedUntil = Infinity; g.ticks(2); shootAt(g, g.b, RIG.sentry, 1); expect(g.sent.find((s) => s.type === "hit")).toMatchObject({ to: 2, msg: { victim: 0 } });
    shootAt(g, g.b, RIG.sentry, 150); expect(rig(g, RIG.sentry)).toBeUndefined(); expect(g.of("wreck")[0]).toMatchObject({ kind: RIG.sentry, owner: 1, by: 2 });
  });
  it("its owner cannot hurt it, and it goes when they do", () => {
    const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.sentry); g.ticks(2); shootAt(g, g.a, RIG.sentry, 60); expect(rig(g, RIG.sentry)!.health).toBe(RIG_BODY[RIG.sentry].health);
    g.m.harm(g.c, g.a, CAUSE.bolt, 500); expect(rig(g, RIG.sentry)).toBeUndefined();
  });
  it("one each: a second takes the place of the first", () => { const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.sentry); g.place(g.a, 10, 0); give(g, g.a, ST.sentry); expect(g.m.streaks.rigs.list).toHaveLength(1); });
  it("holds its fire once a machine before it has ended the match", () => {
    const g = field(); give(g, g.a, ST.sentry); const r = rig(g, RIG.sentry)!, late = vi.fn(() => true); r.step = () => { g.m.phase = "ended"; return false; }; g.m.streaks.rigs.add({ ...r, step: late }); g.m.streaks.rigs.step(); expect(late).not.toHaveBeenCalled();
  });
  it("a car of somebody else flattens it", () => {
    const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.sentry); const r = rig(g, RIG.sentry)!; Object.assign(g.b.sim, { x: r.x + 1, y: 0, z: r.z, vx: -10, ride: 2 }); g.b.protectedUntil = Infinity; g.ticks(2); expect(rig(g, RIG.sentry)).toBeUndefined(); expect(g.of("wreck")[0]).toMatchObject({ by: 2 });
  });
  it("packs up after its time", () => { const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.sentry); rig(g, RIG.sentry)!.until = g.m.tickNo + 5; g.ticks(10); expect(rig(g, RIG.sentry)).toBeUndefined(); expect(g.of("rigs").at(-1)).toEqual([]); });
});

describe("explosions and machines", () => {
  it("a blast hurts dogs and sentries, but not through a wall", () => {
    const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.sentry, ST.dog); g.m.streaks.callIn(1); g.ticks(1); const s = rig(g, RIG.sentry)!, d = g.m.streaks.dogs[0]!;
    g.m.streaks.blast(3, s.x + 1, 0.5, s.z, 6, 60); expect(s.health).toBeLessThan(RIG_BODY[RIG.sentry].health); expect(d.health).toBeLessThan(DOG.health);
    const was = s.health; wall(g, 0, s.z - 1.2); g.m.streaks.blast(3, s.x, 0.5, s.z - 2.4, 6, 60); expect(s.health).toBe(was);
  });
});

describe("strike drone", () => {
  it("flies on the pilot's commands while the body stays where it is", () => {
    const g = field(); g.place(g.b, 40, 40); expect(give(g, g.a, ST.drone)).toBe(true); const d = rig(g, RIG.drone)!, z = d.z;
    g.ticks(60, () => g.input(g.a, { my: 1, yaw: 0, pitch: 0.3 })); expect(d.z).toBeLessThan(z - 6); expect(d.y).toBeGreaterThan(3); expect(Math.hypot(g.a.sim.x, g.a.sim.z)).toBeLessThan(0.5); expect(g.a.sim.droneT).toBeCloseTo(DRONE.life - 1, 0);
  });
  it("fire sets it off: near ones are hurt, the pilot keeps the controls for a moment, and the gun stays silent", () => {
    const g = field(); give(g, g.a, ST.drone); const d = rig(g, RIG.drone)!; g.ticks(2, () => g.input(g.a, {})); Object.assign(d, { x: 0, y: 1, z: -19 }); const ammo = g.a.sim.ammo; g.input(g.a, { buttons: BTN.fire }); g.ticks(1);
    expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, weapon: CAUSE.drone }); expect(rig(g, RIG.drone)).toBeUndefined(); expect(g.a.sim.droneT).toBeGreaterThan(0); expect(g.a.sim.droneT).toBeLessThanOrEqual(DRONE.linger);
    g.ticks(10, () => g.input(g.a, { buttons: BTN.fire })); expect(g.a.sim.ammo).toBe(ammo); g.ticks(60, () => g.input(g.a, {})); g.input(g.a, { my: 1 }); g.ticks(1); expect(g.a.sim.vz).toBeLessThan(0);
  });
  it("a trigger already held when it starts does not set it off", () => { const g = field(); g.input(g.a, { buttons: BTN.fire, pitch: 1 }); g.ticks(1); give(g, g.a, ST.drone); g.ticks(10, () => g.input(g.a, { buttons: BTN.fire })); expect(rig(g, RIG.drone)).toBeDefined(); });
  it("the blast falls off, and a wall or a roof keeps it out", () => {
    const left = (z: number, planks: boolean) => { const g = field(); if (planks) wall(g, 0, -18.5); give(g, g.a, ST.drone); g.ticks(2, () => g.input(g.a, {})); Object.assign(rig(g, RIG.drone)!, { x: 0, y: 1, z }); g.input(g.a, { buttons: BTN.fire }); g.ticks(1); return g.b.health; };
    expect(left(-16.5, false)).toBeGreaterThan(0); expect(left(-16.5, false)).toBeLessThan(HEALTH); expect(left(-17.5, false)).toBeLessThan(left(-16.5, false)); expect(left(-17.5, true)).toBe(HEALTH);
  });
  it("E brings the pilot back without a blast", () => { const g = field(); give(g, g.a, ST.drone); g.ticks(2, () => g.input(g.a, {})); g.input(g.a, { buttons: BTN.use }); g.ticks(1); expect(rig(g, RIG.drone)).toBeUndefined(); expect(g.a.sim.droneT).toBeLessThanOrEqual(DRONE.linger); expect(g.b.health).toBe(HEALTH); });
  it("can be shot down, and dies with its pilot", () => {
    const g = field(); give(g, g.a, ST.drone); g.ticks(30, () => g.input(g.a, { buttons: BTN.jump })); shootAt(g, g.b, RIG.drone, 60); expect(rig(g, RIG.drone)).toBeUndefined(); expect(g.a.sim.droneT).toBeLessThanOrEqual(DRONE.linger);
    const h = field(); give(h, h.a, ST.drone); h.m.harm(h.c, h.a, CAUSE.bolt, 500); expect(rig(h, RIG.drone)).toBeUndefined();
  });
  it("shows the pilot who is in front of the drone, though the body could not see them", () => {
    const g = field(); wall(g, 0, -4); give(g, g.a, ST.drone); g.a.visible.clear(); Object.assign(rig(g, RIG.drone)!, { x: 0, y: 6, z: -12 }); g.ticks(12, () => g.input(g.a, {})); expect(g.a.visible.get(2)!.until).toBeGreaterThan(g.m.tickNo);
  });
  it("warns people it comes near", () => { const g = field(); give(g, g.a, ST.drone); Object.assign(rig(g, RIG.drone)!, { x: 0, y: 2, z: -12 }); g.ticks(12, () => g.input(g.a, {})); expect(g.sent.find((s) => s.type === "danger")).toMatchObject({ to: 2, msg: { streak: ST.drone } }); });
  it("cannot be started from a vehicle", () => { const g = field(); give(g, g.a, ST.atv); expect(give(g, g.a, ST.drone)).toBe(false); });
  it("stays within reach of its owner and under the ceiling", () => {
    const d = { x: DRONE.reach - 0.05, y: DRONE.ceiling, z: 0, vx: 0, vy: 0, vz: 0 }, air = { move: (p: { x: number; y: number; z: number }, x: number, y: number, z: number) => { p.x += x; p.y += y; p.z += z; } };
    for (let i = 0; i < 120; i++) flyDrone(d, { buttons: BTN.jump, mx: 1, my: 0, yaw: 0, pitch: 0 }, { x: 0, z: 0 }, air); expect(d.x).toBeLessThanOrEqual(DRONE.reach); expect(d.y).toBeLessThanOrEqual(DRONE.ceiling);
  });
});

describe("EMP", () => {
  it("knocks out other people's machines and keeps their rewards on the ground, not one's own", () => {
    const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.uav); give(g, g.a, ST.sentry); give(g, g.b, ST.uav); expect(give(g, g.b, ST.emp)).toBe(true); g.ticks(1);
    expect(g.a.sim.uavT).toBe(0); expect(g.b.sim.uavT).toBeGreaterThan(0); expect(g.a.sim.jamT).toBeCloseTo(EMP.time, 0); expect(g.b.sim.jamT).toBe(0);
    expect(give(g, g.a, ST.double)).toBe(false); expect(g.a.earned).toEqual([ST.double]); expect(g.of("notice").at(-1).text).toMatch(/EMP/); expect(give(g, g.b, ST.double)).toBe(true);
    idle(g, EMP.time * 60 + 5); expect(g.m.streaks.callIn(1)).toBe(true);
  });
  it("a sentry holds its fire until it is over", () => {
    const g = field(); g.place(g.c, 20, 0); g.b.body = 1e5; give(g, g.a, ST.sentry); give(g, g.c, ST.emp); const was = g.b.health; g.ticks(EMP.time * 60 - 30); expect(g.b.health).toBe(was); expect((g.of("rigs").at(-1) as RigRow[])[0]![9]).toBe(-1); g.ticks(300); expect(g.b.health).toBeLessThan(was);
  });
  it("a storm stops, and a drone falls out of the air", () => {
    const g = field(); give(g, g.a, ST.storm); give(g, g.a, ST.drone); give(g, g.b, ST.emp); g.ticks(1); expect(rig(g, RIG.drone)).toBeUndefined(); g.sent.length = 0; g.ticks(240); expect(g.of("bolt")).toHaveLength(0);
  });
});

describe("gunship", () => {
  /** Called in by `a` onto the spot where `b` stands. */
  const pass = () => { const g = field(); g.place(g.a, 0, 25); Object.assign(g.a.sim, g.aim(g.a, g.b, 0)); return g; };
  it("comes in, fires at whoever stands in the open, and leaves", () => {
    const g = pass(); expect(give(g, g.a, ST.gunship)).toBe(true); expect(g.sent.find((s) => s.type === "danger")).toMatchObject({ to: 2, msg: { streak: ST.gunship } }); g.ticks(120); expect(g.b.health).toBe(HEALTH); g.ticks(300); expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, weapon: CAUSE.gunship });
    g.ticks(400); expect(rig(g, RIG.gunship)).toBeUndefined(); expect(g.a.health).toBe(HEALTH);
  });
  it("shells are announced, and whoever keeps running gets out from under them", () => {
    const g = pass(); give(g, g.a, ST.gunship); let x = -18; g.ticks(700, () => { x += 7.5 / 60; if (x > 18) x = -18; g.b.sim.x = x; }); expect(g.of("shell")[0].wait).toBe(GUNSHIP.fall); expect(g.b.health).toBeGreaterThan(HEALTH * 0.5);
  });
  it("a roof of one's own stops the shells", () => {
    const g = pass(); g.m.phys.putPiece(901, [{ x: 0, y: 3, z: -20, sx: 24, sy: 0.2, sz: 24, yaw: 0, pitch: 0, mat: "wood", tint: 0, move: true, shot: true, vis: true, fine: false }]); give(g, g.a, ST.gunship); g.ticks(700); expect(g.b.health).toBe(HEALTH);
  });
  it("needs a spot to look at", () => { const g = field(); g.a.sim.pitch = 1.4; expect(give(g, g.a, ST.gunship)).toBe(false); });
  it("can be shot down", () => { const g = pass(); give(g, g.a, ST.gunship); g.b.protectedUntil = Infinity; const r = rig(g, RIG.gunship)!; g.ticks(150); r.health = 20; g.arm(g.b, WP.marksman); shootAt(g, g.b, RIG.gunship, 80); expect(rig(g, RIG.gunship)).toBeUndefined(); expect(g.of("wreck")[0]).toMatchObject({ kind: RIG.gunship, by: 2 }); });
});

describe("UAV and the older rewards", () => {
  it("the UAV can be shot out of the sky, and then the map goes dark", () => {
    const g = field(); g.place(g.b, 40, 40); give(g, g.a, ST.uav); g.ticks(1); expect(rig(g, RIG.uav)).toBeDefined(); expect(g.a.sim.uavT).toBeGreaterThan(STREAK.uavTime - 1); rig(g, RIG.uav)!.health = 20; g.arm(g.b, WP.marksman); shootAt(g, g.b, RIG.uav, 120); expect(rig(g, RIG.uav)).toBeUndefined(); expect(g.a.sim.uavT).toBe(0);
  });
  it("it leaves when its time is up", () => { const g = field(); give(g, g.a, ST.uav); g.a.sim.uavT = 0.05; idle(g, 20); expect(rig(g, RIG.uav)).toBeUndefined(); expect(g.of("wreck")).toHaveLength(0); });
  it("a dog's prey is told, and so is whoever lightning is about to strike", () => {
    const g = field(); give(g, g.a, ST.dog); g.ticks(12); expect(g.sent.filter((s) => s.type === "danger")).toMatchObject([{ to: 2, msg: { streak: ST.dog } }]);
    const h = field(); Object.assign(h.a.sim, h.aim(h.a, h.b, 0)); give(h, h.a, ST.lightning); expect(h.sent.find((s) => s.type === "danger")).toMatchObject({ to: 2, msg: { streak: ST.lightning } });
  });
  it("nothing is left after the match is put back", () => { const g = field(); give(g, g.a, ST.sentry); give(g, g.a, ST.uav); g.m.streaks.clear(); expect(g.m.streaks.rigs.list).toHaveLength(0); });
});

describe("bots", () => {
  const recruit = (g: Duel, skill = 0.7) => new Bot(2, skill, 5, new Nav(g.m.phys));
  it("shoot at a sentry that stands in plain view", () => {
    const g = field(WP.pistol); g.place(g.a, 20, -14); g.place(g.b, 20, 4, 0); give(g, g.a, ST.sentry); const r = rig(g, RIG.sentry)!; g.place(g.a, -30, 30); g.a.protectedUntil = g.b.protectedUntil = Infinity; r.until = Infinity; const bot = recruit(g);
    g.ticks(600, () => { g.b.sim.ammo = 30; g.b.protectedUntil = Infinity; const c = bot.think(g.m); if (c) g.m.command(2, c); }); expect(r.health).toBeLessThan(RIG_BODY[RIG.sentry].health);
  });
  it("fly a drone at the nearest enemy and set it off", () => {
    const g = field(); Object.assign(g.b, { bot: true }); g.place(g.b, 0, 25); g.place(g.a, 0, -10); expect(give(g, g.b, ST.drone)).toBe(true); g.ticks(500, () => g.input(g.a, {})); expect(g.a.health).toBeLessThan(HEALTH); expect(rig(g, RIG.drone)).toBeUndefined();
  });
});
