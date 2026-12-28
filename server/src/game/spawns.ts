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
    for (const o of others) {
      const d = Math.hypot(o.sim.x - s.x, o.sim.z - s.z);
      if (d < 1.2) v -= 200;
      v -= Math.max(0, SPREAD - d) * 1.6;
      if (d < SIGHT && phys.clear(o.sim.x, o.sim.y + 1.6, o.sim.z, s.x, s.y + 1.4, s.z)) v -= 30;
    }
    for (const d of recentDeaths) if (Math.hypot(d.x - s.x, d.z - s.z) < 10) v -= 6;
    if (v > score) { score = v; best = s; }
  }
  return best;
}
