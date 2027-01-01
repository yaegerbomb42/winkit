import { BODY, POWERS, POWER_USES, WEAPONS, WP, gunOf, isWeaponItem, type ClientMessages, type Command, type GameMap, type SpawnPoint, type WorldPhysics } from "@winkit/shared";
import type { Player } from "./player";

/* While a match gathers people, everybody is in one place with a gun in hand: people and a few bots, back on their feet in seconds. Nothing of it counts. */
export const WARMUP = {
  /** Bots that keep people company, and how far from the middle anybody starts, in metres. */
  bots: 11, radius: 32,
  /** Fewer in a private room, which may wait for its friends for long. */
  privateBots: 5,
  /** Bots farther out than this walk back. */
  leash: 40,
} as const;
/** Metres between two places to start, and around the middle within which guns count towards choosing it. */
const APART = 4, GUNS_WITHIN = 45, SKY = 60, GROUND = 0.6, /** Room left to the nearest wall. */ ELBOW = 0.1;
/** What may be asked for in any warm-up. Practice rooms hand out everything. */
const HANDED_OUT: ReadonlySet<unknown> = new Set<ClientMessages["practice"]["give"]>(["weapon", "lethal", "supplies"]);
/** Guns in the order lives go through them. What everybody always carries is left out. */
const RACK: readonly number[] = WEAPONS.map((_, i) => i).filter((i) => i !== WP.pistol && i !== WP.knife);
/** Steps through the rack so that two lives running feel nothing alike. */
const STRIDE = 7;

export interface Muster { x: number; z: number; spawns: readonly SpawnPoint[] }
const known = new WeakMap<GameMap, Muster>();

/** The same place for everybody on a map: where most guns lie about, with open ground to start on. */
export function musterOf(map: GameMap, phys: WorldPhysics): Muster {
  const was = known.get(map); if (was) return was;
  const guns = map.items.filter((i) => isWeaponItem(i.kind)), count = (at: { x: number; z: number }): number => guns.filter((g) => Math.hypot(g.x - at.x, g.z - at.z) < GUNS_WITHIN).length;
  const middle = map.spawns.reduce((a, b) => (count(b) > count(a) ? b : a)), { x, z } = middle, found = { x, z, spawns: openGround(phys, x, z) };
  const muster = found.spawns.length ? found : { ...found, spawns: [middle] }; known.set(map, muster); return muster;
}
/** Places under the open sky with room to stand, each facing the middle. */
function openGround(phys: WorldPhysics, x: number, z: number): SpawnPoint[] {
  const out: SpawnPoint[] = [], n = Math.floor(WARMUP.radius / APART);
  for (let i = -n; i <= n; i++) for (let k = -n; k <= n; k++) {
    const dx = i * APART, dz = k * APART; if (Math.hypot(dx, dz) > WARMUP.radius) continue;
    const down = phys.rayDistance(x + dx, SKY, z + dz, 0, -1, 0, SKY + 1), y = SKY - down; if (down < 0 || Math.abs(y) > GROUND || !phys.fits(x + dx, y + 0.01, z + dz, BODY.standHeight, BODY.radius + ELBOW)) continue;
    out.push({ x: x + dx, y, z: z + dz, yaw: Math.atan2(dx, dz), side: 0 });
  }
  return out;
}

/** Puts a gun and every power in somebody's hands; a different gun each life. Whoever brought a class keeps it. */
export function equip(p: Player): void {
  const s = p.sim; Object.assign(s, Object.fromEntries(POWERS.map((q, i) => [POWER_USES[i]!, q.uses]))); if (p.kit.worn) return;
  const weapon = RACK[(p.id * STRIDE + p.deaths * (STRIDE + 1)) % RACK.length]!;
  Object.assign(s, { weapon, fit: 0, ammo: gunOf(weapon, 0).magazine, holster: WP.pistol, holsterFit: 0, holsterAmmo: WEAPONS[WP.pistol]!.magazine }); p.weapon = weapon;
}
/** Whoever is still in the lobby cannot be hurt: their first step, turn to a fight or shot makes them fair game. */
export const joinsIn = (c: Command): boolean => c.mx !== 0 || c.my !== 0 || c.buttons !== 0;
export const mayAsk = (give: unknown): boolean => HANDED_OUT.has(give);
