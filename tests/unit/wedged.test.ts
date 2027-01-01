import { beforeAll, describe, expect, it } from "vitest";
import { BTN } from "@winkit/shared";
import { loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);

/** On the rim of a low TV stand, with house walls in the corner behind: too far out to land, no room to slide off. */
const RIM = { x: 57.37, y: 0.55, z: 29.98 };
const TICKS = 240;
const YAWS = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i * Math.PI) / 4);
/** Solid walls stand a body's radius away to the north and to the east, so these lead nowhere. */
const INTO_CORNER = [YAWS[0]!, YAWS[6]!, YAWS[7]!];
/** Over the stand and away. */
const OUT = Math.PI;

function onTheRim(yaw: number) {
  const g = setup(3, "meridian"); g.live(); g.m.zone = null;
  const q = g.p[0]!; g.place(q, RIM.x, RIM.z, yaw); q.sim.y = RIM.y; q.sim.grounded = 0;
  return { ...g, q };
}

describe("between a low box and a wall", () => {
  it.each(YAWS)("lets a falling player land and leave, heading %f", (yaw) => {
    const { q, input, ticks } = onTheRim(yaw);
    let airborne = 0, longest = 0, far = 0;
    const walk = (way: number) => ticks(TICKS, () => {
      input(q, { my: 1, yaw: way });
      airborne = q.sim.grounded ? 0 : airborne + 1; longest = Math.max(longest, airborne);
      far = Math.max(far, Math.hypot(q.sim.x - RIM.x, q.sim.z - RIM.z));
    });
    walk(yaw);
    if (INTO_CORNER.includes(yaw)) { expect(q.sim.grounded).toBe(1); expect(far).toBeLessThan(0.1); walk(OUT); }
    expect(longest).toBeLessThan(60); expect(far).toBeGreaterThan(1);
  });

  it("lets a player jump from there", () => {
    const { q, input, ticks } = onTheRim(0);
    ticks(30, () => input(q, {}));
    expect(q.sim.grounded).toBe(1);
    const from = q.sim.y; let top = from;
    ticks(30, () => { input(q, { buttons: BTN.jump }); top = Math.max(top, q.sim.y); });
    expect(top - from).toBeGreaterThan(0.5);
  });
});
