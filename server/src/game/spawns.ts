import type { GameMap, SpawnPoint, WorldPhysics } from "@winkit/shared";
import type { Player } from "./player";

/**
 * Picks the safest spawn: far from enemies, out of their sight, near team-mates. Teams start on
 * their own side, but a camped side loses its appeal as soon as enemies get close to it.
 */
export function pickSpawn(map: GameMap, phys: WorldPhysics, self: Player, players: Iterable<Player>, recentDeaths: { x: number; z: number }[], opening: boolean, rnd: () => number): SpawnPoint {
  const far = map.large ? 110 : 34; // Spread people over a big map
  let best = map.spawns[0]!, score = -Infinity;
  const others = [...players].filter((p) => p !== self && p.alive);
  for (const s of map.spawns) {
    if (opening && self.team && s.side !== self.team) continue;
    let v = rnd() * (map.large ? 60 : 6);
    if (self.team) v += s.side === self.team ? 16 : s.side === 0 ? 2 : -14;
    for (const o of others) {
      const d = Math.hypot(o.sim.x - s.x, o.sim.z - s.z);
      if (d < 1.2) v -= 200;
      if (self.team && o.team === self.team) { if (d < 14) v += 2; continue; }
      v -= Math.max(0, far - d) * 1.6;
      if (d < 70 && phys.clear(o.sim.x, o.sim.y + 1.6, o.sim.z, s.x, s.y + 1.4, s.z)) v -= 30;
    }
    for (const d of recentDeaths) if (Math.hypot(d.x - s.x, d.z - s.z) < 10) v -= 6;
    if (v > score) { score = v; best = s; }
  }
  return best;
}
