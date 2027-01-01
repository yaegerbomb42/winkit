import { TICK_RATE, zoneMargin, type SimState, type Vec3 } from "@winkit/shared";
import type { Match } from "./match";
import type { Nav, Spot } from "./nav";

/** A short sidestep behind solid cover, never a pathfinding request.
 * Nav.walkable probes at ground level, so leave rooftops and the canyon to normal movement. */
export function findCover(m: Match, nav: Nav, s: SimState, threat: Vec3, side: number): Spot | null {
  if (!s.grounded || Math.abs(s.y) > 0.25 || s.size !== 1) return null;
  const dx = s.x - threat.x, dz = s.z - threat.z, distance = Math.hypot(dx, dz);
  if (distance < 3) return null;
  const ux = dx / distance, uz = dz / distance;
  const bounds = m.phys.map.bounds;
  // Prefer the closest shelter. Bias slightly away from the shooter.
  for (const reach of [2.5, 5]) for (const sign of [side, -side]) {
    const x = s.x + reach * (ux * 0.35 - uz * sign);
    const z = s.z + reach * (uz * 0.35 + ux * sign);
    if (Math.abs(x) > bounds.x - 1 || Math.abs(z) > bounds.z - 1) continue;
    if (m.zone && zoneMargin(m.zone, (m.tickNo - m.zone.start) / TICK_RATE + 2, x, z) <= 1) continue;
    if (m.phys.clear(threat.x, threat.y, threat.z, x, s.y + 1.6, z)) continue;
    const at = { x, z };
    if (nav.walkable(s, at)) return at;
  }
  return null;
}
