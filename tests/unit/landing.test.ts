import { beforeAll, expect, it } from "vitest";
import { MODE, WorldPhysics, aloft, board, createFlight, createSim, initPhysics, landingSpot, meridian } from "@winkit/shared";
import { run } from "./helpers";

const map = meridian(); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });

it("tells where a fall ends, from high up, if the player keeps doing what they do", () => {
  let far = 0, n = 0;
  for (let k = 0; k < 40; k++) {
    const f = createFlight(map, k, 0, [1]), c = f.courses[f.seats.findIndex((l) => l.length)]!, s = createSim(); board(s, c, 0); for (let i = 0; i < 300 && s.mode === MODE.seat; i++) run(s, w, 1, { my: 1, yaw: c.yaw + Math.PI });
    const go = { my: k % 3 ? 1 : 0, yaw: k, pitch: -(k % 4) * 0.35 }; run(s, w, 60, go); const at = landingSpot(s, -Math.sin(go.yaw) * go.my, -Math.cos(go.yaw) * go.my, w)!; expect(at).not.toBeNull();
    for (let i = 0; i < 2400 && aloft(s); i++) run(s, w, 1, go); n++; if (Math.hypot(s.x - at.x, s.z - at.z) > 3) far++;
  }
  expect(far / n).toBeLessThan(0.16); // Now and then a roof or a cliff face is in the way
});
it("does not touch the player, and has nothing to say on the ground", () => { const s = createSim(), was = { ...s }; expect(landingSpot(s, 1, 0, w)).toBeNull(); expect(s).toEqual(was); });
