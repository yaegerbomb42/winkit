import { expect, it } from "vitest";
import { BODY, WorldPhysics, initPhysics, meridian } from "@winkit/shared";

/* On a slope of the canyon, close under a floor somebody built: a fall that also goes sideways has nowhere to go. */
it("nobody hangs for good between a slope and a floor built over it", async () => {
  await initPhysics(); const w = new WorldPhysics(meridian()).fork(), at = { x: -13.234, y: -20.4, z: 69.15054 };
  w.putPiece(1, [{ ...meridian().boxes[0]!, x: -13.5, y: at.y + BODY.standHeight + 0.06, z: 70.5, sx: 3, sy: 0.12, sz: 3, yaw: 0, pitch: 0 }]);
  const p = { ...at }; w.move(p, 0, -0.6, 0.02, BODY.standHeight, BODY.radius, false); expect(w.grounded).toBe(true); expect(Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z)).toBeLessThan(0.1);
  for (let i = 0; i < 40; i++) w.move(p, 0.05, -0.05, 0, BODY.standHeight, BODY.radius, true); expect(p.x - at.x).toBeGreaterThan(1);
});
