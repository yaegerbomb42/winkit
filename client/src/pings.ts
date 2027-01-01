import { PING, PING_KINDS, PingGate, VEHICLES, viewDir, type Parked, type Ping, type PingSpot, type Vec3 } from "@winkit/shared";

/** What the pings need to see of the game. */
export interface PingHost {
  /** The first thing a look from here meets, in metres; below 0 nothing. */ look(from: Vec3, way: Vec3, max: number): number;
  eye(): Vec3; turned(): { yaw: number; pitch: number };
  parked(): Iterable<Parked>; loot(): Iterable<Vec3>; crates(): Iterable<Vec3>; /** Where enemies one can see stand. */ foes(): Iterable<Vec3>;
}
export interface PingMark extends Ping { /** What it says. */ text: string; /** 1 when new, 0 when it is about to go. */ fade: number }
/** A second press this soon after the first says: enemy. */
const TWICE = 320, /** How near the look has to pass to something for the ping to mean it, and what is added for each metre of distance. */ NEAR = 1.2, WIDE = 0.02;

/** Nearest to the line of sight among these, no further away than `max`. */
export function pointedAt(from: Vec3, way: Vec3, max: number, all: Iterable<Vec3>): Vec3 | null {
  let best: Vec3 | null = null, least = Infinity;
  for (const p of all) { const x = p.x - from.x, y = p.y - from.y, z = p.z - from.z, t = x * way.x + y * way.y + z * way.z; if (t < 0.5 || t > max + 2.5) continue; const off = Math.hypot(x - way.x * t, y - way.y * t, z - way.z * t) / (NEAR + t * WIDE); if (off < 1 && off < least) { least = off; best = p; } }
  return best;
}

/** Markers that a team puts on the world for each other: one at a time for each person, gone after a while. */
export class Pings {
  private readonly all = new Map<number, { p: Ping; at: number; text: string }>(); private readonly gate = new PingGate(); private last = -Infinity;
  constructor(private readonly h: PingHost) {}
  clear(): void { this.all.clear(); this.last = -Infinity; }
  forget(id: number): void { this.all.delete(id); }
  add(p: Ping, now: number): void { this.all.set(p.from, { p, at: now, text: p.kind === PING.ride ? this.rideAt(p) : PING_KINDS[p.kind]?.name ?? "" }); }
  private rideAt(p: Vec3): string { for (const v of this.h.parked()) if (Math.hypot(v.x - p.x, v.z - p.z) < 3) return VEHICLES[v.kind]?.name ?? "Vehicle"; return "Vehicle"; }
  /** What somebody means by pointing where they look, or null for the sky. */
  aim(urgent: boolean): PingSpot | null {
    const from = this.h.eye(), { yaw, pitch } = this.h.turned(), way = viewDir(yaw, pitch), d = this.h.look(from, way, PING.range), max = d < 0 ? PING.range : d, at = (kind: number, q: Vec3, up = 0): PingSpot => ({ x: q.x, y: q.y + up, z: q.z, kind });
    const foe = pointedAt(from, way, max, this.h.foes()); if (foe) return at(PING.enemy, foe); const hit: Vec3 | null = d < 0 ? null : { x: from.x + way.x * d, y: from.y + way.y * d, z: from.z + way.z * d }; if (urgent) return hit && at(PING.enemy, hit);
    const crate = pointedAt(from, way, max, this.h.crates()); if (crate) return at(PING.crate, crate, 0.8); const ride = pointedAt(from, way, max, this.h.parked()); if (ride) return at(PING.ride, ride, 1.4); const loot = max < 60 ? pointedAt(from, way, max, this.h.loot()) : null; if (loot) return at(PING.loot, loot, 0.5);
    return hit && at(PING.place, hit);
  }
  /** The button went down: what to tell the others, or null when there is nothing to tell. */
  press(me: number, now: number): PingSpot | null {
    const twice = now - this.last < TWICE; this.last = twice ? -Infinity : now; const p = this.aim(twice); if (!p || !this.gate.pass(me, now / 1000)) return null; this.add({ ...p, from: me }, now); return p;
  }
  *marks(now: number): Generator<PingMark> { for (const [id, { p, at, text }] of this.all) { const left = PING.life - (now - at) / 1000; if (left <= 0) this.all.delete(id); else yield { ...p, text, fade: Math.min(1, left) }; } }
}
