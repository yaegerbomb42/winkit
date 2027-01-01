import { beforeAll, describe, expect, it } from "vitest";
import { BODY, BTN, CABIN, CANYON, CHUTE, DIVE, EV, FL, MODE, PLANES, RULES, WorldPhysics, aloft, board, createFlight, createSim, flightTime, initPhysics, meridian, planeAt, readEntity, Reader, Writer, viaBridge, writeEntity, type ServerMessages } from "@winkit/shared";
import { Crew } from "../../server/src/game/crew";
import { Match } from "../../server/src/game/match";
import { Nav } from "../../server/src/game/nav";
import { cmd, run } from "./helpers";

const map = meridian(), ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1); let w: WorldPhysics, bare: WorldPhysics;
beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); bare = new WorldPhysics({ ...map, items: [] }); });
const aboard = (seed = 3, seat = 0) => { const f = createFlight(map, seed, 0, ids(50)), s = createSim(); board(s, f.courses[0]!, seat); return { f, s, c: f.courses[0]! }; };
/** Walks to the back and off the ramp. */
const leave = (s: ReturnType<typeof createSim>, c: { yaw: number }) => { let ev = 0; for (let i = 0; i < 300 && s.mode === MODE.seat; i++) ev |= run(s, w, 1, { my: 1, yaw: c.yaw + Math.PI }); return ev; };

describe("the planes", () => {
  it("carry fifty people, ten in each", () => { for (let k = 0; k < 20; k++) { const f = createFlight(map, k, 0, ids(50)); expect(f.seats.map((l) => l.length)).toEqual([10, 10, 10, 10, 10]); expect(new Set(f.seats.flat()).size).toBe(50); } });
  it("fly from edge to edge on other courses every time, never at the same height", () => {
    const turns = new Set<number>();
    for (let k = 0; k < 40; k++) { const f = createFlight(map, k * 31, 0, []); expect(new Set(f.courses.map((c) => c.y)).size).toBe(PLANES.count);
      for (const c of f.courses) { turns.add(Math.round(c.yaw * 2)); expect(c.length).toBeGreaterThanOrEqual(PLANES.least); for (const t of [0, flightTime(c)]) { const p = planeAt(c, t); expect(Math.abs(p.x)).toBeLessThanOrEqual(map.bounds.x - PLANES.margin + 0.01); expect(Math.abs(p.z)).toBeLessThanOrEqual(map.bounds.z - PLANES.margin + 0.01); expect(Math.min(map.bounds.x - Math.abs(p.x), map.bounds.z - Math.abs(p.z))).toBeCloseTo(PLANES.margin, 1); } } }
    expect(turns.size).toBeGreaterThan(9);
  });
  it("throws out whoever is still aboard at the edge, inside the map", () => {
    const { s, c } = aboard(); let left = 0; run(s, w, Math.ceil(flightTime(c) * 60) + 5, {}, (o, i) => { if (o.ev & EV.bail) left = i; });
    expect(left / 60).toBeLessThanOrEqual(flightTime(c)); expect(left / 60).toBeGreaterThan(flightTime(c) - CABIN.tip); expect(s.mode).toBe(MODE.dive); expect(Math.abs(s.x)).toBeLessThan(map.bounds.x); expect(Math.abs(s.z)).toBeLessThan(map.bounds.z);
  });
});

describe("the fall", () => {
  it("starts at the end of the ramp, whenever one likes", () => { const { s, c } = aboard(); run(s, w, 120, {}); expect(s.mode).toBe(MODE.seat); expect(leave(s, c) & EV.bail).toBeTruthy(); expect(s.mode).toBe(MODE.dive); });
  it("ends on the ground, on one's feet and unhurt, however and wherever one falls", () => {
    for (let k = 0; k < 60; k++) {
      const { s, c } = aboard(k, k % 10); run(s, w, 30 + ((k * 37) % 400), {}); leave(s, c); let crash = 0, time = 0;
      run(s, w, 60 * 30, { my: k % 3 ? 1 : 0, yaw: k, pitch: -((k % 4) * 0.4) }, (o, i) => { if (o.ev & EV.crash && !crash) { crash = o.landSpeed; time = i; } }); run(s, w, 60, {});
      expect(crash, `jump ${k}`).toBeGreaterThan(DIVE.crash); expect(time / 60).toBeGreaterThan(2.5); expect(aloft(s)).toBe(false); expect(s.grounded, `jump ${k} at ${s.x},${s.y},${s.z}`).toBe(1); expect(s.y).toBeGreaterThan(CANYON.floor - 0.2); expect(w.fits(s.x, s.y + 0.02, s.z, BODY.standHeight, BODY.radius - 0.02)).toBe(true);
    }
  });
  it("never ends on top of the cliffs around the map", () => {
    for (let k = 0; k < 12; k++) {
      const { s, c } = aboard(k); let at = { x: Infinity, z: Infinity }; run(s, w, Math.ceil(flightTime(c) * 60) + 60 * 30, { my: 1, yaw: c.yaw, pitch: -(k % 3) * 0.5 }, (o) => { if (o.ev & EV.crash) at = { x: s.x, z: s.z }; });
      expect(Math.abs(at.x), `course ${k}`).toBeLessThan(map.bounds.x - 4); expect(Math.abs(at.z), `course ${k}`).toBeLessThan(map.bounds.z - 4);
    }
  });
  it("is faster head first, and carries further flat", () => {
    const fall = (pitch: number) => { const { s, c } = aboard(5); run(s, w, 200, {}); leave(s, c); s.vx = s.vz = 0; const { x, z } = s; let t = 0; while (aloft(s) && t < 2000) { run(s, w, 1, { my: 1, yaw: c.yaw, pitch }); t++; } return { t, d: Math.hypot(s.x - x, s.z - z) }; };
    const flat = fall(0), head = fall(-1.4); expect(head.t).toBeLessThan(flat.t * 0.75); expect(flat.d).toBeGreaterThan(head.d * 1.5); expect(flat.d).toBeGreaterThan(190);
  });
  it("is still a fall for whoever hops off the ramp, however often they press Jump", () => {
    for (let k = 0; k < 40; k++) {
      const { s, c } = aboard(k, k % 10); for (let i = 0; i < 400 && s.mode === MODE.seat; i++) run(s, w, 1, { my: 1, yaw: c.yaw + Math.PI, buttons: Math.floor(i / (3 + (k % 7))) % 2 ? BTN.jump : 0 });
      run(s, w, 30, {}); expect(s.mode, `hop ${k}`).toBe(MODE.dive); expect(s.vy).toBeLessThan(-5);
    }
  });
  it("opens the parachute by itself in good time, and sooner for whoever presses Jump", () => {
    const fall = (buttons: number) => { const { s, c } = aboard(5); run(s, w, 200, {}); leave(s, c); const { x, z } = s; let t = 0, high = 0, speed = 99; while (aloft(s) && t < 4000) { run(s, w, 1, { my: 1, yaw: c.yaw, buttons: t === 50 ? buttons : 0 }, (o) => { if (o.ev & EV.chute) high = s.y; if (o.ev & EV.crash) speed = o.landSpeed; }); t++; } return { high, speed, d: Math.hypot(s.x - x, s.z - z) }; };
    const late = fall(0), soon = fall(BTN.jump); expect(late.high).toBeGreaterThan(CHUTE.open - 2); expect(late.high).toBeLessThan(CHUTE.open + 25); expect(soon.high).toBeGreaterThan(late.high + 60);
    for (const r of [late, soon]) expect(r.speed).toBeLessThan(CHUTE.fall + 0.5); expect(soon.d).toBeGreaterThan(late.d);
  });
  it("shows on the wire", () => { const e = { id: 9, flags: FL.dive | FL.ads, x: 234, y: 190, z: -140, yaw: 1, pitch: 0, eye: 1.6, weapon: 0, size: 1 }, b = new Writer(); writeEntity(b, e); const r = readEntity(new Reader(b.bytes())); expect(r.flags).toBe(e.flags); expect(r.x).toBeCloseTo(234, 1); expect(r.y).toBeCloseTo(190, 1); });
});

describe("a match that opens with the jump", () => {
  const start = (n: number, seed = 5) => {
    const sent: { type: keyof ServerMessages; msg: any }[] = [], m = new Match({ isPrivate: true, seed, drop: true }, w, { send: (_t, type, msg) => { sent.push({ type, msg }); } }), crew = new Crew(m, seed, new Nav(w));
    m.join(1, "Ada"); crew.fill(ids(n).slice(1)); m.applySettings(1, { timeLimit: 300 }); m.requestStart(1); while (m.phase !== "live") { crew.drive(); m.tick(); } return { m, crew, sent };
  };
  it("puts all of them aboard, and they cannot be hurt before they land", () => {
    const { m, sent } = start(50); expect(sent.filter((s) => s.type === "flight").length).toBe(1); expect([...m.players.values()].every((p) => p.sim.mode === MODE.seat && p.protectedUntil === Infinity)).toBe(true); expect(m.flight!.seats.every((l) => l.length === 10)).toBe(true);
    let seq = 1; const me = m.players.get(1)!, yaw = me.sim.yaw + Math.PI; for (let i = 0; i < 300 && me.sim.mode === MODE.seat; i++) { m.command(1, cmd({ seq: seq++, my: 1, yaw })); m.tick(); } for (let i = 0; i < 60 * 30; i++) { m.command(1, cmd({ seq: seq++ })); m.tick(); }
    expect(aloft(me.sim)).toBe(false); expect(me.protectedUntil).toBeLessThan(Infinity); expect(sent.some((s) => s.type === "crater" && s.msg.id === 1)).toBe(true);
  });
  it("brings a silent player down too, and clears the planes away", () => { const { m } = start(4); for (let i = 0; i < 60 * 45; i++) m.tick(); expect(m.flight).toBeNull(); expect([...m.players.values()].some((p) => aloft(p.sim))).toBe(false); expect([...m.players.values()].every((p) => p.protectedUntil < Infinity)).toBe(true); });
  it("bots jump at different moments, land spread out, and get out of the canyon again", () => {
    const { m, crew, sent } = start(50); const at: number[] = []; let deep = 0; const down = new Map<number, number>();
    for (let i = 0; i < 60 * 70 && m.phase === "live"; i++) { crew.drive(); m.tick(); for (const p of m.players.values()) { if (p.alive && p.bot && !aloft(p.sim) && p.sim.y < -3) down.set(p.id, (down.get(p.id) ?? 0) + 1); } deep = Math.max(deep, ...down.values()); }
    for (const s of sent) if (s.type === "crater") at.push(s.msg.x); expect(at.length).toBeGreaterThanOrEqual(45); expect(new Set(at.map((x) => Math.round(x / 20))).size).toBeGreaterThan(8); expect(deep, "ticks somebody spent down there").toBeLessThan(60 * 50);
  });
});

describe("bots and the canyon", () => {
  it("go round by the bridge", () => {
    expect(viaBridge(map, { x: -80, z: 60 }, { x: 90, z: 60 })).toEqual({ x: -CANYON.half - 4, z: 0 }); expect(viaBridge(map, { x: -34, z: 0 }, { x: 90, z: 60 })).toEqual({ x: CANYON.half + 4, z: 0 }); expect(viaBridge(map, { x: 0, z: 1 }, { x: 90, z: 60 })).toEqual({ x: CANYON.half + 4, z: 0 }); const near = { x: -90, z: 20 }; expect(viaBridge(map, { x: -80, z: 60 }, near)).toBe(near);
  });
  /** One bot, put somewhere, with the fallout driving it east and nothing lying about to pick up on the way. Gives the seconds until `done`. */
  const until = (x: number, y: number, z: number, done: (s: { x: number; y: number }) => boolean): number => {
    const m = new Match({ isPrivate: true, seed: 3 }, bare, { send: () => {} }), crew = new Crew(m, 3, new Nav(bare)); m.join(1, "Ada"); crew.fill([2]); m.requestStart(1); for (let i = 0; i < 60 * RULES.countdown + 3; i++) m.tick();
    m.zone = { start: m.tickNo, x: 90, z: 30, pocketAt: 900, closeAt: 999, blasts: [{ x: -150, z: 0, at: 0, near: 230, full: 240 }] }; Object.assign(m.players.get(1)!.sim, { x: 225, y: 0, z: 140 });
    const p = m.players.get(2)!; Object.assign(p.sim, { x, y: y + 0.05, z, vx: 0, vy: 0, vz: 0 });
    for (let i = 0; i < 60 * 120; i++) { for (const q of m.players.values()) q.health = 100; if (done(p.sim)) return i / 60; crew.drive(); m.tick(); } return Infinity;
  };
  it("walk over to the other half when they have to", () => { const west = map.spawns.filter((p) => p.x < -30 && p.x > -110 && p.y < 0.1); expect(west.length).toBeGreaterThan(16); for (const { x, z } of west) { let fell = false; expect(until(x, 0, z, (s) => { fell ||= s.y < -3; return s.x > 31; }), `from ${x},${z}`).toBeLessThan(120); expect(fell).toBe(false); } });
  it("climb out when they fall in", () => { for (const [x, z] of [[0, 60], [-5, -70], [8, 120], [-6, -5], [3, -130]] as const) expect(until(x, CANYON.floor, z, (s) => s.y > -0.4), `from ${x},${z}`).toBeLessThan(80); });
});
