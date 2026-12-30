import { beforeAll, describe, expect, it } from "vitest";
import { BODY, WorldPhysics, mulberry, readCommand, readSnapshot, type MapBox } from "@winkit/shared";
import { Predictor } from "../../client/src/predict";
import { Match } from "../../server/src/game/match";
import { Sight } from "../../server/src/game/sight";
import { duel, loadWorlds } from "./harness";
import { at, flatWorld, run } from "./helpers";

let base: WorldPhysics;
beforeAll(async () => { await loadWorlds(); base = await flatWorld((b) => { b.span(-6, 6, 0, 3, -10.2, -10, "concrete"); for (const x of [-20, 20]) b.spawn(x, 20, 0, 0); }); });

const box = (o: Partial<MapBox> = {}): MapBox => ({ x: 0, y: 1.5, z: -5, sx: 3, sy: 3, sz: 0.2, yaw: 0, pitch: 0, mat: "wood", tint: 0xffffff, move: true, shot: true, vis: true, fine: false, ...o });
/** Straight ahead from the middle of the map, at chest height. */
const ahead = (w: WorldPhysics) => { const h = w.castShot(0, 1, 0, 0, 0, -1, 50); return h && { ...h }; };

describe("pieces standing in one match", () => {
  it("stop bullets, and say which piece was hit and from which side", () => {
    const w = base.fork(); expect(ahead(w)).toMatchObject({ piece: 0, distance: expect.closeTo(10, 4) });
    w.putPiece(7, [box()]);
    expect(ahead(w)).toMatchObject({ piece: 7, distance: expect.closeTo(4.9, 4), nx: expect.closeTo(0, 6), nz: expect.closeTo(1, 6), material: 4 });
    expect(w.clear(0, 1, 0, 0, 1, -8)).toBe(false); expect(w.rayDistance(0, 1, 0, 0, 0, -1, 50)).toBeCloseTo(4.9, 4);
  });
  it("leave the map in front of them the first thing hit", () => {
    const w = base.fork(); w.putPiece(1, [box({ z: -12 })]); expect(ahead(w)).toMatchObject({ piece: 0, distance: expect.closeTo(10, 4) });
  });
  it("stop people, and can be stood on", () => {
    const w = base.fork(), s = at(0, 0); w.putPiece(1, [box()]); run(s, w, 180, { my: 1 }); expect(s.z).toBeCloseTo(-4.9 + BODY.radius, 2);
    const top = base.fork(), t = at(0, 0, 3); top.putPiece(1, [box({ y: 1.9, z: 0, sy: 0.2, sz: 3 })]); run(t, top, 90, {}); expect(t.y).toBeCloseTo(2, 3); expect(t.grounded).toBe(1);
  });
  it("carry somebody up a tilted ramp", () => {
    const w = base.fork(), s = at(0, 0); w.putPiece(1, [box({ y: 1.4, z: -3, sy: 0.2, sz: Math.hypot(3, 3), pitch: Math.PI / 4 })]); let high = 0;
    run(s, w, 50, { my: 1 }, () => { high = Math.max(high, s.y); }); expect(high).toBeGreaterThan(2);
  });
  it("may stop only bullets or only people", () => {
    const w = base.fork(); w.putPiece(1, [box({ shot: false })]); expect(ahead(w)!.piece).toBe(0); expect(w.rayDistance(0, 1, 0, 0, 0, -1, 50, true)).toBeCloseTo(4.9, 4);
    w.putPiece(1, [box({ move: false })]); expect(ahead(w)!.piece).toBe(1); expect(w.fits(0, 0, -5, 1.8, 0.35)).toBe(true);
  });
  it("made of several boxes come and go as one, and put again they are replaced", () => {
    const w = base.fork(); w.putPiece(3, [box({ x: -1 }), box({ x: 1 })]); w.putPiece(3, [box({ z: -7 })]); expect(ahead(w)!.distance).toBeCloseTo(6.9, 4);
    expect(w.removePiece(3)).toBe(true); expect(w.removePiece(3)).toBe(false); expect(ahead(w)!.piece).toBe(0);
  });
  it("belong to that match alone: neither the map nor another match has them", () => {
    const a = base.fork(), b = base.fork(); a.putPiece(1, [box()]); expect(ahead(a)!.piece).toBe(1); expect(ahead(b)!.piece).toBe(0); expect(ahead(base)!.piece).toBe(0);
    expect(() => base.putPiece(1, [box()])).toThrow(/fork/);
  });
  it("never make one match walk through a wall that another just touched", () => {
    const a = base.fork(), b = base.fork(); for (let i = 0; i < 5; i++) { expect(a.fits(0, 0, -10.1, 1.8, 0.35)).toBe(false); expect(b.fits(0, 0, -10.1, 1.8, 0.35)).toBe(false); expect(base.fits(0, 0, -10.1, 1.8, 0.35)).toBe(false); }
  });
  it("answer like the engine does for the map: the same boxes, asked at random", async () => {
    const rnd = mulberry(5), r = (n: number) => (rnd() - 0.5) * n, boxes = Array.from({ length: 60 }, () => box({ x: r(50), y: 1 + rnd() * 5, z: r(50), sx: 0.3 + rnd() * 4, sy: 0.3 + rnd() * 4, sz: 0.2 + rnd() * 4, yaw: r(6), pitch: rnd() < 0.5 ? 0 : r(1.5) }));
    const fixed = await flatWorld((b) => { b.map.boxes.push(...boxes); }), placed = (await flatWorld()).fork(); boxes.forEach((b, i) => placed.putPiece(i + 1, [b])); let hits = 0;
    for (let i = 0; i < 4000; i++) {
      const o = [r(70), 0.2 + rnd() * 7, r(70)] as const, d = [r(2), rnd() < 0.2 ? 0 : r(1), rnd() < 0.1 ? 0 : r(2)] as const, l = Math.hypot(...d), ray = [...o, d[0] / l, d[1] / l, d[2] / l, 90] as const;
      const p = fixed.castShot(...ray), q = placed.castShot(...ray); expect(!!q, `ray ${i}`).toBe(!!p); if (!p || !q) continue;
      expect(q.distance).toBeCloseTo(p.distance, 3); if (p.distance > 1e-3) { hits++; expect(q.nx * p.nx + q.ny * p.ny + q.nz * p.nz).toBeGreaterThan(0.99); }
    }
    expect(hits).toBeGreaterThan(1500);
  });
  it("push the same way whatever order they were put in, so a late arrival predicts what the server does", () => {
    const parts = [box({ x: -0.6, z: -3, yaw: 0.5 }), box({ x: 0.7, z: -3.2, yaw: -0.6 }), box({ y: 0.1, z: -2, sy: 0.2, sz: 2 })], one = base.fork(), two = base.fork();
    parts.forEach((b, i) => one.putPiece(i + 1, [b])); [2, 0, 1].forEach((i) => two.putPiece(i + 1, [parts[i]!])); two.putPiece(1, [parts[0]!]);
    const s = at(0, 0), t = at(0, 0); run(s, one, 200, { my: 1, mx: 0.2 }); run(t, two, 200, { my: 1, mx: 0.2 }); expect(t).toEqual(s);
  });
});

describe("pieces and what others know", () => {
  it("a wall that is gone hides nobody, though it was the last thing in the way", () => {
    const w = base.fork(); w.putPiece(1, [box()]); const wall = w.blocker(0, 1, 0, 0, 1, -8)!; expect(w.blocks(wall, 0, 1, 0, 0, 1, -8)).toBe(true);
    w.removePiece(1); expect(w.blocks(wall, 0, 1, 0, 0, 1, -8)).toBe(false);
  });
  it("a player behind a new wall is withheld, and told again once it falls", () => {
    const g = duel(), sight = new Sight(g.m.phys), look = (n: number) => { for (let i = 0; i < n; i++) sight.look(g.m.players.values(), ++t); }; let t = 1000;
    g.a.loudUntil = g.b.loudUntil = -1; g.a.visible.clear(); g.b.visible.clear();
    g.m.phys.putPiece(1, [box({ x: -27.4, y: 4, z: -30.5, sx: 0.2, sy: 8, sz: 14 })]); look(60); expect(sight.knows(g.a, g.b, t)).toBe(false);
    g.m.phys.removePiece(1); look(12); expect(sight.knows(g.a, g.b, t)).toBe(true);
  });
});

describe("pieces in a match", () => {
  it("shield whoever stands behind them, and are swept away before the next one", () => {
    const g = duel(), aim = g.aim(g.a, g.b), shoot = () => { g.ticks(30, () => g.input(g.a, { ...aim, buttons: 0 })); g.input(g.a, { ...aim, buttons: 1 }); g.ticks(1); };
    g.m.phys.putPiece(1, [box({ x: -27.4, z: -30.5, sx: 0.2, sz: 3 })]); shoot(); expect(g.b.health).toBe(100);
    g.m["beginCountdown"](); expect(g.m.phys.pieces).toBe(0);
  });
  it("two matches on one map share nothing", () => {
    const quiet = { send: () => {} }, a = new Match({ isPrivate: true }, base, quiet), b = new Match({ isPrivate: true }, base, quiet); a.phys.putPiece(1, [box()]); expect(b.phys.pieces).toBe(0);
  });
});

describe("predicting around pieces", () => {
  /** Walks at a wall that the server puts up at tick 60 and the browser hears of `late` ticks after. */
  function walk(late: number): { corrections: number; apart: number } {
    const m = new Match({ isPrivate: true, seed: 3 }, base, { send: () => {} }), mine = base.fork(), p = new Predictor(mine), a = m.join(1, "A"); m.join(2, "B"); const DELAY = 4;
    Object.assign(a.sim, at(0, 8)); const up: [number, Uint8Array][] = [], down: [number, Uint8Array][] = [], wall = box({ z: 0 });
    for (let i = 0; i < 300; i++) {
      if (i === 60) m.phys.putPiece(1, [wall]); if (i === 60 + late) mine.putPiece(1, [wall]);
      while (up[0] && up[0][0] <= i) m.command(1, readCommand(up.shift()![1])!);
      m.tick(); if (m.snapshotDue()) { down.push([i + DELAY, m.snapshot(1)]); m.flushed(); }
      while (down[0] && down[0][0] <= i) p.reconcile(readSnapshot(down.shift()![1]), i * 16.7);
      up.push([i + DELAY, p.step({ buttons: 0, mx: 0, my: 1 }, 0, 0, m.tickNo, i * 16.7)]);
    }
    return { corrections: p.corrections, apart: Math.hypot(p.cur.x - a.sim.x, p.cur.z - a.sim.z) };
  }
  it("costs no correction when the piece is known before anybody reaches it", () => { const r = walk(6); expect(r.corrections).toBe(0); expect(r.apart).toBeLessThan(0.01); });
  it("settles on what the server says when the news comes late", () => { const r = walk(70); expect(r.corrections).toBeGreaterThan(0); expect(r.apart).toBeLessThan(0.01); });
});
