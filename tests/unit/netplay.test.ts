import { beforeAll, describe, expect, it } from "vitest";
import { BTN, OUTPOST, WorldPhysics, initPhysics, mulberry, readCommand, readSnapshot } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { Predictor } from "../../client/src/predict";

/* The browser's real predictor against the real match, over an ordered link with delay and jitter. */
let world: WorldPhysics;
beforeAll(async () => { await initPhysics(); world = new WorldPhysics(OUTPOST); });

function play(seconds: number, delay: number, jitter: number, seed: number, stall = 0) {
  let gifts = 0; const rnd = mulberry(seed), m = new Match({ mode: "ffa", isPrivate: true, seed }, world, { send: (_, t, x) => { const e = x as { by?: number }; if ((t === "axe" || t === "item") && e.by === 1) gifts++; } }), p = new Predictor(world);
  m.join(1, "A", seed % 5); m.join(2, "B", 0);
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
    if (i % 25 === 0) { buttons = (rnd() < 0.5 ? BTN.sprint : 0) | (rnd() < 0.3 ? BTN.jump : 0) | (rnd() < 0.3 ? BTN.crouch : 0) | (rnd() < 0.3 ? BTN.fire : 0) | (rnd() < 0.3 ? BTN.ads : 0) | (rnd() < 0.1 ? BTN.reload : 0) | (rnd() < 0.1 ? [BTN.pounce, BTN.flash, BTN.mega, BTN.giant][Math.floor(rnd() * 4)]! : 0) | (rnd() < 0.2 ? BTN.leanL : 0); my = rnd() * 2 - 0.6; mx = rnd() * 2 - 1; }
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
  it("heavy jitter causes few and small corrections", () => { const r = play(60, 80, 90, 5); console.log("90 ms jitter:", r); expect(r.corrections).toBeLessThan(60); });
  it("a 100 ms freeze every five seconds is absorbed", () => { const r = play(60, 40, 10, 6, 6); console.log("100 ms freezes:", r); expect(r.worst).toBeLessThan(0.6); });
});
