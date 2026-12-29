import { describe, expect, it } from "vitest";
import { PLANES, RULES, createFlight, meridian, planeAt } from "@winkit/shared";
import { BOARDING, ISLAND, LANES, boarder, planeOnIsland, shotAt, sinceCountdown } from "../../client/src/boarding";
import { PlaneClock } from "../../client/src/plane-clock";

const seats = Array.from({ length: PLANES.seats }, (_, k) => k), planes = Array.from({ length: PLANES.count }, (_, k) => k);

describe("the island before a match", () => {
  it("counts up from the start of the countdown and never past its end", () => {
    expect(sinceCountdown(RULES.countdown)).toBe(0); expect(sinceCountdown(0)).toBe(RULES.countdown); expect(sinceCountdown(-3)).toBe(RULES.countdown); expect(sinceCountdown(99)).toBe(0);
  });
  it("has everybody aboard before any plane moves", () => {
    for (const i of planes) for (const s of seats) expect(boarder(i, s, BOARDING.roll).aboard, `plane ${i}, seat ${s}`).toBe(true);
  });
  it("starts with everybody on the ground behind their own plane", () => {
    for (const i of planes) for (const s of seats) { const b = boarder(i, s, 0), p = planeOnIsland(i, 0); expect(b.aboard).toBe(false); expect(b.running).toBe(false); expect(b.y).toBe(0); expect(b.z).toBeGreaterThan(p.z + LANES.foot); expect(Math.abs(b.x - p.x)).toBeLessThan(1.2); }
  });
  it("lets nobody stand inside somebody else", () => {
    for (let t = 0; t < BOARDING.roll; t += 0.1) { const on = seats.map((s) => boarder(0, s, t)).filter((b) => !b.aboard); on.forEach((a, k) => on.slice(k + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(0.6))); }
  });
  it("has every plane in the air when the countdown ends, and none that touches another", () => {
    for (const i of planes) { const p = planeOnIsland(i, RULES.countdown); expect(p.y).toBeGreaterThan(LANES.floor + 2); expect(p.z).toBeLessThan(ISLAND.z - 50); if (i) expect(p.x - planeOnIsland(i - 1, RULES.countdown).x).toBeGreaterThan(27); }
  });
  it("keeps the camera above the ground and out of the planes", () => {
    for (let t = 0; t <= RULES.countdown; t += 0.05) { const c = shotAt(t); expect(c.from[1]).toBeGreaterThan(1.5); for (const i of planes) { const p = planeOnIsland(i, t); expect(Math.hypot(c.from[0] - p.x, c.from[1] - p.y - 1.1, c.from[2] - p.z), `t ${t}, plane ${i}`).toBeGreaterThan(5); } }
  });
});

describe("where a plane is drawn", () => {
  const f = createFlight(meridian(), 4, 600, seats), mine = f.courses.findIndex((_, i) => f.seats[i]!.includes(3)), c = f.courses[mine]!;
  it("keeps my own plane around me while I sit in it, ahead of everybody else's", () => {
    const k = new PlaneClock(), at = planeAt(c, 2.2); k.seated(c, at, 2); expect(planeAt(c, k.time(mine, mine, 2)).x).toBeCloseTo(at.x, 5); expect(k.time(mine === 0 ? 1 : 0, mine, 2)).toBe(2);
  });
  it("lets the plane fall back to everybody's time after the jump without a hop", () => {
    const k = new PlaneClock(); k.seated(c, planeAt(c, 2.2), 2); let was = k.time(mine, mine, 2); for (let i = 1; i < 300; i++) { k.left(1 / 60); const now = k.time(mine, mine, 2 + i / 60); expect(now - was).toBeGreaterThan(0); expect(now - was).toBeLessThan(1 / 30); was = now; } expect(was).toBeCloseTo(2 + 299 / 60, 2);
  });
});
