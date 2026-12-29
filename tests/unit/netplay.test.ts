import { beforeAll, describe, expect, it } from "vitest";
import { BTN, NET, WEAPONS, WorldPhysics, initPhysics, meridian, mulberry, readCommand, readSnapshot, type EntitySample, type Snapshot } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { Predictor } from "../../client/src/predict";
import { RemoteWorld } from "../../client/src/remote";

/* The browser's real predictor against the real match, over an ordered link with delay and jitter. */
let world: WorldPhysics;
beforeAll(async () => { await initPhysics(); world = new WorldPhysics(meridian()); });

function play(seconds: number, delay: number, jitter: number, seed: number, stall = 0) {
  let gifts = 0; const rnd = mulberry(seed), m = new Match({ isPrivate: true, seed }, world, { send: (_, t, x) => { const e = x as { by?: number }; if ((t === "axe" || t === "item") && e.by === 1) gifts++; } }), p = new Predictor(world);
  const a = m.join(1, "A"); m.join(2, "B"); a.sim.weapon = a.weapon = seed % 5; a.sim.ammo = WEAPONS[seed % 5]!.magazine;
  const up: [number, Uint8Array][] = [], down: [number, Uint8Array][] = [], lane = { up: 0, down: 0 };
  const post = (q: [number, Uint8Array][], k: "up" | "down", now: number, b: Uint8Array) => { lane[k] = Math.max(lane[k], now + delay + rnd() * jitter); q.push([lane[k], b]); }; // TCP keeps order
  let yaw = 0, worst = 0, settled = 0, buttons = 0, my = 1, mx = 0, held = 0;
  for (let i = 0; i < seconds * 60; i++) {
    const now = (i * 1000) / 60;
    while (up[0] && up[0][0] <= now) m.command(1, readCommand(up.shift()![1])!);
    m.tick(); if (m.snapshotDue()) { post(down, "down", now, m.snapshot(1)); m.flushed(); }
    while (down[0] && down[0][0] <= now) p.reconcile(readSnapshot(down.shift()![1]), now);
    if (i === 60) settled = p.corrections;
    if (stall && i % 300 < stall) { held++; continue; } // The tab froze; it catches up on the next frame
    if (i % 25 === 0) { buttons = (rnd() < 0.5 ? BTN.sprint : 0) | (rnd() < 0.3 ? BTN.jump : 0) | (rnd() < 0.3 ? BTN.crouch : 0) | (rnd() < 0.3 ? BTN.fire : 0) | (rnd() < 0.3 ? BTN.ads : 0) | (rnd() < 0.1 ? BTN.reload : 0) | (rnd() < 0.1 ? [BTN.pounce, BTN.flash, BTN.mega, BTN.shield][Math.floor(rnd() * 4)]! : 0) | (rnd() < 0.2 ? BTN.leanL : 0); my = rnd() * 2 - 0.6; mx = rnd() * 2 - 1; }
    for (let n = Math.min(15, 1 + held); n > 0; n--) { yaw += (rnd() - 0.5) * 0.2; post(up, "up", now, p.step({ buttons, mx, my }, yaw, 0.1, m.tickNo - 8, now)); }
    held = 0; if (i > 60) worst = Math.max(worst, Math.hypot(p.error.x, p.error.y, p.error.z)); p.relax(1 / 60);
  }
  return { corrections: p.corrections - settled, worst, dropped: m.players.get(1)!.dropped, gifts };
}

describe("prediction over a real network", () => {
  it.each([[20, 5], [60, 15], [120, 30]])("%i ms each way with %i ms jitter: no corrections in 40 s of play", (d, j) => {
    for (const seed of [1, 2, 3]) { // The server alone decides who picks up what; nothing else may differ
      const r = play(40, d, j, seed); expect(r.corrections).toBeLessThanOrEqual(r.gifts); expect(r.worst).toBeLessThan(0.05); expect(r.dropped).toBe(0);
    }
  });
  it("heavy jitter causes few and small corrections", () => { const r = play(60, 80, 90, 5); expect(r.corrections).toBeLessThan(60); });
  it("a 100 ms freeze every five seconds is absorbed", () => { const r = play(60, 40, 10, 6, 6); expect(r.worst).toBeLessThan(0.6); });
});

describe("remote interpolation across sessions", () => {
  const FRAME = 1000 / 60, SPEED = 0.1;
  const entity = (id: number, x: number): EntitySample => ({ id, x, y: 0, z: 0, yaw: 0, pitch: 0, eye: 1.6, lean: 0, size: 1, flags: 0, weapon: 0 });
  const snapshot = (tick: number, id: number): Snapshot => ({ tick, ack: 0, health: 100, alive: true, protectedT: 0, self: null, entities: [entity(id, tick * SPEED)], shots: [], noises: [] });
  /** One snapshot every other tick, one frame per tick. `lag(tick)` delays the clock the snapshot is stamped with. Returns the time of the last frame. */
  function run(r: RemoteWorld, id: number, from: number, to: number, start: number, lag: (tick: number) => number = () => 0, onFrame: (tick: number) => void = () => {}) {
    for (let tick = from; tick <= to; tick++) {
      const now = start + (tick - from) * FRAME;
      if ((tick - from) % 2 === 0) r.push(snapshot(tick, id), now + lag(tick) * FRAME);
      r.update(now, FRAME / 1000); onFrame(tick);
    }
    return start + (to - from) * FRAME;
  }

  it("a new room at tick 20 keeps its players after a room at tick 36000", () => {
    const r = new RemoteWorld(), end = run(r, 1, 35900, 36000, 1000);
    expect(r.viewTick).toBeCloseTo(36000 - NET.interpTicks, 3);

    r.reset();
    expect(r.viewTick).toBe(0); expect(r.tracks.size).toBe(0); expect(r.serverTick(end)).toBe(0);

    const now = end + 500; r.push(snapshot(20, 2), now); r.update(now, FRAME / 1000);
    expect([...r.tracks.keys()]).toEqual([2]);
    expect(r.viewTick).toBeCloseTo(20 - NET.interpTicks, 3);

    run(r, 2, 21, 60, now + FRAME);
    expect(r.tracks.get(2)!.shown).toBe(true);
    expect(r.tracks.get(2)!.out.x).toBeCloseTo((60 - NET.interpTicks) * SPEED, 3);
  });

  it("jitter and delay built up on a bad link do not follow the player into the next session", () => {
    const r = new RemoteWorld(), end = run(r, 1, 1000, 1300, 1000, (tick) => (tick % 20 === 0 ? 8 : 0));
    expect(r.serverTick(end) - r.viewTick).toBeGreaterThan(NET.interpTicks + 1);

    r.reset(); run(r, 2, 20, 21, end + 500);
    expect(r.viewTick).toBeCloseTo(21 - NET.interpTicks, 3);
  });

  it("a reconnect to the same room resumes on that room's timeline", () => {
    const r = new RemoteWorld(), end = run(r, 1, 35900, 36000, 1000);
    r.reset(); r.update(end + 1000, FRAME / 1000);
    expect(r.viewTick).toBe(0); // Nothing to show until the first snapshot arrives

    const now = end + 5000; r.push(snapshot(36300, 1), now); r.update(now, FRAME / 1000);
    expect(r.tracks.has(1)).toBe(true);
    expect(r.viewTick).toBeCloseTo(36300 - NET.interpTicks, 3);
  });

  it("ordinary snapshots interpolate smoothly without a reset", () => {
    const r = new RemoteWorld(); let last = NaN;
    run(r, 1, 500, 800, 1000, undefined, (tick) => {
      expect(r.viewTick).toBeCloseTo(tick - NET.interpTicks, 3);
      if (tick < 510) return;
      const x = r.tracks.get(1)!.out.x; expect(x).toBeCloseTo(r.viewTick * SPEED, 3);
      if (!Number.isNaN(last)) expect(x - last).toBeCloseTo(SPEED, 3);
      last = x;
    });
  });
});
