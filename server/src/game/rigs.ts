import { RIG, RIG_BODY, TICK_RATE, clamp, type Danger, type RigRow } from "@winkit/shared";
import type { Player } from "./player";
import type { StreakHost } from "./streaks";

/** A machine somebody called in. What it does each tick is its own business; being hit, ending and being told about is the same for all. */
export interface Rig {
  id: number; readonly kind: number; readonly owner: number; x: number; y: number; z: number; yaw: number; pitch: number;
  health: number; /** The tick it leaves by itself. */ until: number; /** How far its last shot went since the last word of it. */ shot: number; /** Where it was, for shots that were aimed a moment ago. */ trail: { x: number; y: number; z: number }[];
  /** Once a tick while its owner lives. False when it is done. */
  step(): boolean;
}
export type Plan = Omit<Rig, "id" | "health" | "shot" | "trail">;

const TRAIL = 16, SEND_EVERY = 4, GONE = 0.05;
/** Ticks before the same person is told of the same thing again. */
const REMIND = 12 * TICK_RATE;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Every machine in the match: who shot it, what is left of it, and what everybody is told about it. */
export class Rigs {
  list: Rig[] = [];
  private nextId = 1; private had = false; private told = new Map<string, number>();
  constructor(private readonly m: StreakHost, /** One was destroyed, by somebody or by a pulse. */ private readonly lost: (r: Rig) => void) {}

  add(plan: Plan): Rig {
    const r: Rig = { ...plan, id: this.nextId++, health: RIG_BODY[plan.kind]!.health, shot: 0, trail: [] };
    this.list = [...this.list, r]; return r;
  }
  of(owner: number, kind: number): Rig | undefined { return this.list.find((r) => r.owner === owner && r.kind === kind); }
  remove(r: Rig): void { this.list = this.list.filter((q) => q !== r); }
  forget(owner: number): void { this.list = this.list.filter((r) => r.owner !== owner); }
  clear(): void { this.list = []; this.told.clear(); }

  /** Tells somebody that a reward is after them, though not over and over. */
  warn(to: Player, danger: Danger): void {
    const key = `${to.id}:${danger.streak}`; if (to.bot || this.m.tickNo < (this.told.get(key) ?? 0)) return;
    this.told.set(key, this.m.tickNo + REMIND); this.m.sink.send(to.id, "danger", { streak: danger.streak, x: r2(danger.x), z: r2(danger.z) });
  }

  // ---- Being hit

  /** The first machine a shot meets that is not the shooter's own, and how far off. */
  first(by: number, lag: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, fat: number): { rig: Rig; distance: number } | null {
    let rig: Rig | null = null, distance = max;
    for (const r of this.list) {
      if (this.m.friendly(r.owner, by)) continue; const { mid, radius } = RIG_BODY[r.kind]!, R = radius + fat, at = r.trail[clamp(r.trail.length - 1 - Math.round(lag), 0, Math.max(0, r.trail.length - 1))] ?? r;
      const x = at.x - ox, y = at.y + mid - oy, z = at.z - oz, along = x * dx + y * dy + z * dz, off = x * x + y * y + z * z - along * along; if (along < 0 || off > R * R) continue;
      const l = Math.max(0, along - Math.sqrt(R * R - off)); if (l < distance) { distance = l; rig = r; }
    }
    return rig && { rig, distance };
  }
  hurt(r: Rig, by: Player, amount: number): void {
    const damage = Math.round(Math.min(r.health, amount)); r.health -= amount; this.m.sink.send(by.id, "hit", { region: 1, damage, kill: r.health <= 0, victim: 0 });
    if (r.health <= 0) this.wreck(r, by.id);
  }
  /** Everything of others in reach of an explosion that it can see, less the farther off. */
  blast(by: Player, x: number, y: number, z: number, radius: number, damage: number): void {
    for (const r of [...this.list]) {
      if (this.m.friendly(r.owner, by.id)) continue; const { mid, radius: R } = RIG_BODY[r.kind]!, d = Math.max(0, Math.hypot(r.x - x, r.y + mid - y, r.z - z) - R);
      if (d < radius && this.m.phys.clear(x, y, z, r.x, r.y + mid, r.z)) this.hurt(r, by, damage * (1 - d / radius));
    }
  }
  wreck(r: Rig, by: number): void {
    this.remove(r); this.lost(r); this.m.sink.send(null, "wreck", { kind: r.kind, id: r.id, owner: r.owner, by, x: r2(r.x), y: r2(r.y + RIG_BODY[r.kind]!.mid), z: r2(r.z) });
  }

  // ---- Clock

  step(): void {
    const t = this.m.tickNo;
    for (const r of [...this.list]) {
      if (this.m.phase === "ended") return;
      if (!this.list.includes(r)) continue; // Went down on account of one before it
      if (t >= r.until || !this.m.players.get(r.owner)?.alive || !r.step()) { this.remove(r); continue; }
      if (r.kind !== RIG.sentry) { r.trail.push({ x: r.x, y: r.y, z: r.z }); if (r.trail.length > TRAIL) r.trail.shift(); }
    }
    if (t % SEND_EVERY || (!this.list.length && !this.had)) return;
    this.had = this.list.length > 0; this.m.sink.send(null, "rigs", this.list.map((r) => this.row(r))); for (const r of this.list) if (r.shot > 0) r.shot = 0;
  }
  private row(r: Rig): RigRow {
    return [r.kind, r.id, r.owner, r2(r.x), r2(r.y), r2(r.z), r2(wrap(r.yaw)), r2(r.pitch), Math.ceil((100 * r.health) / RIG_BODY[r.kind]!.health), r.shot > 0 ? Math.max(GONE, r2(r.shot)) : r.shot];
  }
}
