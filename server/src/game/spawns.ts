import type { GameMap, SpawnPoint, WorldPhysics } from "@winkit/shared";
import type { Player } from "./player";

/** Everyone nearer than this counts against a spawn, in metres: it spreads people over the map. */
const SPREAD = 110;
const SIGHT = 70;

/** Picks the safest spawn: far from everyone, out of their sight, and away from recent deaths. */
export function pickSpawn(map: GameMap, phys: WorldPhysics, self: Player, players: Iterable<Player>, recentDeaths: readonly { x: number; z: number }[], rnd: () => number): SpawnPoint {
  let best = map.spawns[0]!, score = -Infinity;
  const others = [...players].filter((p) => p !== self && p.alive);
  for (const s of map.spawns) {
    let v = rnd() * 60;
    let recent = false;
    for (const d of recentDeaths) if (Math.hypot(d.x - s.x, d.z - s.z) < 10) { recent = true; v -= 6; }
    const near = others.filter((o) => {
      const d = Math.hypot(o.sim.x - s.x, o.sim.z - s.z); v -= (d < 1.2 ? 200 : 0) + Math.max(0, SPREAD - d) * 1.6;
      return d < SIGHT;
    });
    for (const o of near) {
      if (v <= score) break; // Only ever goes down, and looking is what costs
      if (phys.clear(o.sim.x, o.sim.y + 1.6, o.sim.z, s.x, s.y + 1.4, s.z)) {
        // One exposed death site must outweigh even the luckiest roll against
        // an equally distant sheltered spawn. Keep covered sites in contention.
        v -= recent ? 65 : 30;
      }
    }
    if (v > score) { score = v; best = s; }
  }
  return best;
}
