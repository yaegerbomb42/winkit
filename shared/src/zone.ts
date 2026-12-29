import type { GameMap } from "./map/builder";
import { CANYON } from "./map/canyon";
import { clamp, lerp, mulberry } from "./math";

/*
 * Battle royale: instead of a shrinking ring, several warheads go off around the map, each at its own
 * time, and their fallout spreads. What is left untouched between them closes on one spot, different every
 * match. Client and server compute the fronts from the same few numbers, so nothing is streamed.
 */
export interface Blast { x: number; z: number; /** Seconds into the match. */ at: number; /** Radius when only the last pocket is left, and when that is gone too. */ near: number; full: number }
export interface Zone { /** Tick the match went live. */ start: number; x: number; z: number; pocketAt: number; closeAt: number; blasts: Blast[] }
/** Size of the last pocket in metres, the first jump of a front, and how long that jump takes. */
export const ZONE = { pocket: 14, burst: 16, burstTime: 1.6, warning: 10, damageStart: 5, damageEnd: 18 } as const;

export function blastRadius(z: Zone, b: Blast, t: number): number {
  if (t <= b.at) return 0;
  const k = t - b.at;
  if (k < ZONE.burstTime) return ZONE.burst * Math.sqrt(k / ZONE.burstTime);
  if (t < z.pocketAt) return lerp(ZONE.burst, b.near, clamp((k - ZONE.burstTime) / (z.pocketAt - b.at - ZONE.burstTime), 0, 1));
  return lerp(b.near, b.full, clamp((t - z.pocketAt) / (z.closeAt - z.pocketAt), 0, 1));
}
/** Distance to the nearest front: negative inside the fallout. */
export function zoneMargin(z: Zone, t: number, x: number, y: number): number {
  let m = Infinity; for (const b of z.blasts) if (t > b.at) m = Math.min(m, Math.hypot(x - b.x, y - b.z) - blastRadius(z, b, t));
  return m;
}
export const zoneDamage = (z: Zone, t: number) => lerp(ZONE.damageStart, ZONE.damageEnd, clamp(t / z.closeAt, 0, 1));

export function createZone(map: GameMap, seed: number, limit: number, start: number): Zone {
  const { x: bx, z: bz } = map.bounds;
  /** The last pocket is never cut in two by the canyon. */
  const dry = (x: number): number => (map.canyon ? Math.sign(x || 1) * Math.max(Math.abs(x), CANYON.half + ZONE.pocket) : x);
  for (let round = 0; ; round++) {
    const rnd = mulberry(seed + round * 7919), ex = dry((rnd() * 2 - 1) * bx * 0.55), ez = (rnd() * 2 - 1) * bz * 0.55, n = 5 + Math.floor(rnd() * 3) + Math.floor(round / 6), turn = rnd() * 6.283, blasts: Blast[] = [];
    for (let i = 0; i < n; i++) {
      // Out along a spoke from the end area to somewhere near the edge of the map
      const a = turn + (i + (rnd() - 0.5) * 0.5) / n * 6.283, dx = Math.cos(a), dz = Math.sin(a);
      const edge = Math.min(((dx > 0 ? bx : -bx) - ex) / (dx || 1e-6), ((dz > 0 ? bz : -bz) - ez) / (dz || 1e-6)), d = Math.max(45, edge * (0.68 + rnd() * 0.3));
      blasts.push({ x: ex + dx * d, z: ez + dz * d, at: 0, near: d - ZONE.pocket * (0.8 + rnd() * 0.4), full: d + 2 });
    }
    const order = blasts.map((b) => ({ b, k: rnd() })).sort((p, q) => p.k - q.k); order.forEach(({ b }, i) => { b.at = Math.round(limit * (0.06 + 0.16 * (i / Math.max(1, n - 1)))); });
    const z: Zone = { start, x: ex, z: ez, pocketAt: Math.round(limit * 0.8), closeAt: Math.round(limit * 0.95), blasts };
    if (round > 60 || closes(map, z)) return z;
  }
}
/** Once the pocket is reached, is everywhere else really under fallout? */
export function closes(map: GameMap, z: Zone): boolean {
  for (let x = -map.bounds.x; x <= map.bounds.x; x += 6) for (let y = -map.bounds.z; y <= map.bounds.z; y += 6)
    if (Math.hypot(x - z.x, y - z.z) > ZONE.pocket * 2.6 && zoneMargin(z, z.pocketAt, x, y) > 0) return false;
  return true;
}
