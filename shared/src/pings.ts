import type { Vec3 } from "./math";

/* Pointing at things for one's team. The browser says where and what it looked like; the server only checks it and passes it on. */
/** What is there. The order goes over the wire: only ever add at the end. */
export const PING_KINDS = [{ id: "place", name: "Here" }, { id: "enemy", name: "Enemy" }, { id: "ride", name: "Vehicle" }, { id: "loot", name: "Loot" }, { id: "crate", name: "Crate" }] as const;
export const PING = { place: 0, enemy: 1, ride: 2, loot: 3, crate: 4, /** Seconds one stays, and how far away somebody can point. */ life: 14, range: 420, /** At once, and seconds until there is room for another. */ burst: 4, every: 0.8 } as const;
export interface PingSpot extends Vec3 { kind: number }
export interface Ping extends PingSpot { from: number }

const r1 = (n: number): number => Math.round(n * 10) / 10;
/** A spot as somebody's browser sent it, or null when it makes no sense or lies too far from them. */
export function readPing(m: unknown, from: Vec3): PingSpot | null {
  const { x, y, z, kind } = (m ?? {}) as Partial<Record<keyof PingSpot, unknown>>;
  if (![x, y, z].every((n) => typeof n === "number" && Number.isFinite(n)) || !Number.isInteger(kind) || !PING_KINDS[kind as number]) return null;
  const p = { x: x as number, y: y as number, z: z as number }; if (Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z) > PING.range * 1.1) return null;
  return { x: r1(p.x), y: r1(p.y), z: r1(p.z), kind: kind as number };
}
/** Lets a few through at once and then one at a time. Times are in seconds. */
export class PingGate {
  private readonly full = new Map<number, number>();
  pass(id: number, now: number): boolean { const at = Math.max(now, this.full.get(id) ?? 0) + PING.every; if (at > now + PING.every * PING.burst) return false; this.full.set(id, at); return true; }
  forget(id: number): void { this.full.delete(id); }
}
