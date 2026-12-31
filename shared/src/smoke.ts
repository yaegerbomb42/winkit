import type { SmokeRow } from "./protocol";

/** How much of a cloud really hides, next to its radius. */
const THICK = 0.8;
/** Whether smoke hangs between two places. The server blinds bots with it, and the client takes names off people behind it. */
export function smokeBetween(clouds: readonly SmokeRow[], ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const dx = bx - ax, dy = by - ay, dz = bz - az, l2 = dx * dx + dy * dy + dz * dz || 1;
  return clouds.some((c) => { const k = Math.max(0, Math.min(1, ((c.x - ax) * dx + (c.y - ay) * dy + (c.z - az) * dz) / l2)); return Math.hypot(ax + dx * k - c.x, ay + dy * k - c.y, az + dz * k - c.z) < c.radius * THICK; });
}
/** How deep in smoke a place is, 0 to 1. */
export const smokeAt = (clouds: readonly SmokeRow[], x: number, y: number, z: number): number => clouds.reduce((most, c) => Math.max(most, Math.min(1, Math.max(0, (1 - Math.hypot(c.x - x, c.y - y, c.z - z) / c.radius) * 2.5))), 0);
