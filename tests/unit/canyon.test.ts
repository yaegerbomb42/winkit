import { beforeAll, describe, expect, it } from "vitest";
import { BODY, BRIDGE, BTN, CANYON, MODE, WorldPhysics, initPhysics, lowestGround, meridian, overGap, rimAt } from "@winkit/shared";
import { at, run } from "./helpers";

const map = meridian(); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
const ground = (x: number, z: number, from = 4) => from - w.rayDistance(x, from, z, 0, -1, 0, 80, true);
/** Walks a body toward each point in turn; false as soon as it stops getting nearer. */
function follow(p: { x: number; y: number; z: number }, path: readonly { x: number; y: number; z: number }[]): boolean {
  for (const q of path) for (let i = 0; ; i++) {
    const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz); if (d < 0.3) break; if (i > 900) return false;
    w.move(p, (dx / d) * 0.09, 0, (dz / d) * 0.09, BODY.standHeight, BODY.radius, true); if (!w.grounded) w.move(p, 0, -0.2, 0, BODY.standHeight, BODY.radius, true);
  }
  return true;
}

describe("the canyon", () => {
  it("is the lowest anybody can stand, and a map without one ends at the street", () => {
    expect(lowestGround(map)).toBe(CANYON.floor); expect(lowestGround({ ...map, canyon: null })).toBe(0);
  });
  it("cuts the map from north to south, and only the bridge crosses at the top", () => {
    for (let z = -map.bounds.z + 3; z < map.bounds.z - 3; z += 1.5) {
      const deck = Math.abs(z - BRIDGE.z) < BRIDGE.half - 0.3, low = Math.min(...[-9, -4, 2, 8].map((x) => ground(x, z, 0.5)));
      if (deck) expect(low, `deck at ${z}`).toBeGreaterThan(-0.1); else if (Math.abs(z - BRIDGE.z) > BRIDGE.half + 3) expect(low, `gap at ${z}`).toBeLessThan(-20);
    }
  });
  it("has solid ground right up to the rim, and air just past it", () => {
    for (const s of [-1, 1] as const) for (let z = -140; z <= 140; z += 7) {
      if (Math.abs(z) < 9) continue; const x = rimAt(s, z); expect(ground(s * (x + 0.8), z, 0.5), `rim ${s} ${z}`).toBeGreaterThan(-0.1);
      expect(overGap(map, s * (x - 1), z)).toBe(true); expect(overGap(map, s * (x + 1), z)).toBe(false);
    }
  });
  it("nothing to pick up, start at or hide behind hangs in the air", () => {
    for (const p of [...map.spawns, ...map.items, ...map.fuel]) { const drop = p.y - ground(p.x, p.z, p.y + 0.4); expect(Math.abs(drop), `${p.x},${p.y},${p.z}`).toBeLessThan(0.5); }
    for (const p of map.spawns) expect(overGap(map, p.x, p.z)).toBe(false);
  });
  it("whoever falls in can walk out again by every trail", () => {
    const trails = map.canyon!.trails; expect(trails.map((t) => t.side).sort()).toEqual([-1, -1, 1, 1]);
    for (const t of trails) { const p = { ...t.path[0]! }; expect(p.y).toBeCloseTo(CANYON.floor, 1); expect(follow(p, t.path), `trail ${t.side} ${p.z}`).toBe(true); expect(p.y).toBeGreaterThan(-0.1); }
  });
  it("a body that jumps off the rim lands at the bottom, or on a ledge, and stays inside", () => {
    for (const z of [-120, -60, 20, 110]) { const s = at(-rimAt(-1, z) - 2, z); run(s, w, 420, { my: 1, yaw: -Math.PI / 2, buttons: BTN.sprint }); expect(s.y).toBeLessThan(-5); expect(s.y).toBeGreaterThan(CANYON.floor - 0.1); expect(s.grounded).toBe(1); }
  });
});

describe("the giant bridge", () => {
  it("can be walked from one half of the map to the other", () => {
    const p = { x: -34, y: 0.02, z: 4.5 }; expect(follow(p, [{ x: 34, y: 0, z: 4.5 }])).toBe(true); expect(p.y).toBeCloseTo(0, 1);
  });
  it("can be climbed along either main cable, over both towers", () => {
    for (const side of [-1, 1]) {
      const z = side * BRIDGE.cableZ, p = { x: -BRIDGE.foot - 1.2, y: 0.4, z }; let top = 0;
      for (let x = -BRIDGE.foot; x <= BRIDGE.foot; x += 2) { expect(follow(p, [{ x, y: 0, z }]), `cable ${side} at ${x}`).toBe(true); top = Math.max(top, p.y); if (Math.abs(x) < 6) expect(p.y).toBeGreaterThan(12); }
      expect(top).toBeGreaterThan(24.5);
    }
  });
  it("has ladders from the deck to the top of each tower, and from the ledge below up to the deck", () => {
    for (const side of [-1, 1]) {
      const mine = map.ladders.filter((l) => Math.sign(l.x0 + l.x1) === side && Math.abs(l.x0 + l.x1) / 2 < 24 && Math.abs(l.z0 + l.z1) / 2 < 8);
      expect(mine.length).toBe(2);
      for (const l of mine) {
        const yaw = Math.atan2(l.nx, l.nz), s = at((l.x0 + l.x1) / 2 + l.nx * 0.2, (l.z0 + l.z1) / 2 + l.nz * 0.2, l.y0 + 0.02); let climbed = false, up = false;
        for (let i = 0; i < 60 * 14 && !up; i++) { run(s, w, 1, { my: 1, yaw }); climbed ||= s.mode === MODE.climb; up = s.y > l.y1 - 0.3 && s.mode === MODE.walk && s.grounded === 1; }
        expect(climbed, `ladder ${side} ${l.y0}`).toBe(true); expect(up, `top of ladder ${side} ${l.y0}, at ${s.x},${s.y},${s.z}`).toBe(true);
      }
    }
  });
});
