import { BODY, THINGS, Tumble, VEHICLES, aloft, nearestOn, poseOfThing, rowOfThing, solidOf, thingBoxes, thingsAtHome, type MapBox, type ThingRow } from "@winkit/shared";
import type { Match } from "./match";
import type { Player } from "./player";

/** Ticks between two messages about things on the move. */
const TELL = 3;
/** Knock per point of damage, and the most one bullet gives, in kilograms times metres a second. */
const BULLET = 1.7, MOST = 130;
/** Metres a second that something light gets beside a blast, and how much of the push goes up. */
const BLAST = { speed: 9, up: 0.55, heavy: 16 } as const;
/** A body shoves things out of its way a little faster than it walks. `gap` is how close it gets. */
const SHOVE = { faster: 1.15, gap: 0.05, out: 1.5, arms: 9, bumper: 900 } as const;
const clampTo = (v: number, most: number): number => Math.min(Math.max(v, 0), most);

interface Touch { deep: number; x: number; y: number; z: number; nx: number; nz: number }
/** Where an upright body meets a box, and which way the box gives. */
function meets(b: MapBox, x: number, y: number, z: number, r: number, h: number): Touch | null {
  const s = solidOf(b); if (s.yMax <= y || s.yMin >= y + h) return null;
  const q = nearestOn(s, x, Math.min(Math.max(s.y, y), y + h), z), ax = q.x - x, az = q.z - z, d = Math.hypot(ax, az); if (d >= r || q.y < y || q.y > y + h) return null;
  const ox = d > 1e-3 ? ax : s.x - x, oz = d > 1e-3 ? az : s.z - z, l = Math.hypot(ox, oz) || 1; return { deep: r - d, x: q.x, y: q.y, z: q.z, nx: ox / l, nz: oz / l };
}

/** Desks, chairs, crates and balls: what bullets, blasts, bodies and bumpers do to them. */
export class Things {
  private sim: Tumble | null = null; private rows: ThingRow[] = []; private moved = new Set<number>(); private away = new Set<number>();
  constructor(private readonly m: Match) { this.home(); }

  private get spots() { return this.m.phys.map.things; }
  private place(row: ThingRow): void { this.rows[row[0] - 1] = row; this.m.phys.putThing(row[0], thingBoxes(this.spots[row[0] - 1]!.kind, poseOfThing(row))); }
  private home(): void { for (const row of thingsAtHome(this.spots)) this.place(row); }
  /** Made when something is first touched: many a match never needs it. */
  private get world(): Tumble { return (this.sim ??= new Tumble(this.m.phys.map, this.spots)); }

  /** What no longer stands where the map puts it, for whoever comes in late. */
  strays(): ThingRow[] { return [...this.away].map((id) => this.rows[id - 1]!); }
  /** Everything back in its place. */
  clear(): void {
    if (!this.away.size) return; this.sim?.reset(); const back = thingsAtHome(this.spots).filter((r) => this.away.has(r[0]));
    for (const row of back) this.place(row); this.away.clear(); this.moved.clear(); this.m.sink.send(null, "things", back);
  }
  /** A bullet, a blade or an arrow. */
  struck(id: number, x: number, y: number, z: number, d: { dx: number; dy: number; dz: number }, damage: number): void {
    const k = clampTo(damage * BULLET, MOST); this.world.strike(id, x, y, z, d.dx * k, d.dy * k + k * 0.12, d.dz * k);
  }
  blast(x: number, y: number, z: number, radius: number): void {
    this.rows.forEach(([id, cx, cy, cz], i) => {
      const def = THINGS[this.spots[i]!.kind]!, ax = cx / 100 - x, ay = cy / 100 + 0.35 - y, az = cz / 100 - z, d = Math.hypot(ax, ay, az) || 1; if (d > radius || !this.m.phys.clear(x, y, z, x + ax, y + ay, z + az)) return;
      const k = BLAST.speed * (1 - d / radius) * def.mass * Math.min(1, BLAST.heavy / def.mass); this.world.strike(id, x + ax, y + ay - 0.15, z + az, (ax / d) * k, (ay / d) * k * 0.4 + k * BLAST.up, (az / d) * k);
    });
  }
  /** Somebody walks, slides or drives into whatever stands near. */
  touch(p: Player): void {
    const s = p.sim; if (aloft(s)) return; const ride = VEHICLES[s.ride], r = (ride?.radius ?? BODY.radius * s.size) + SHOVE.gap, h = (ride?.height ?? (s.crouched ? BODY.crouchHeight : BODY.standHeight)) * (ride ? 1 : s.size);
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i]!, ax = row[1] / 100 - s.x, az = row[3] / 100 - s.z, far = THINGS[this.spots[i]!.kind]!.reach + r; if (ax * ax + az * az > far * far) continue;
      this.shove(row, p, r, h, ride ? SHOVE.bumper : SHOVE.arms);
    }
  }
  private shove(row: ThingRow, p: Player, r: number, h: number, strength: number): void {
    const s = p.sim, kind = this.spots[row[0] - 1]!.kind, def = THINGS[kind]!, pose = poseOfThing(row); let deep = 0, at: Touch | null = null;
    for (const b of thingBoxes(kind, pose)) {
      const hit = meets(b, s.x, s.y + 0.06, s.z, r, h - 0.06); if (hit && hit.deep > deep) { deep = hit.deep; at = hit; }
    }
    if (!at) return; const v = this.world.speed(row[0]), now = v.x * at.nx + v.z * at.nz, want = Math.max(0, s.vx * at.nx + s.vz * at.nz) * SHOVE.faster + Math.min(deep * 8, SHOVE.out);
    if (want <= now) return; const k = Math.min((want - now) * def.mass, strength); this.world.strike(row[0], at.x, at.y, at.z, at.nx * k, k * 0.08, at.nz * k);
  }
  step(): void {
    for (const p of this.m.players.values()) if (p.alive) this.touch(p);
    this.sim?.step((id) => { this.moved.add(id); this.away.add(id); });
    if (this.m.tickNo % TELL || !this.moved.size) return; const rows = [...this.moved].map((id) => rowOfThing(id, this.world.pose(id))).filter((r) => r.some((v, i) => v !== this.rows[r[0] - 1]![i]));
    this.moved.clear(); if (!rows.length) return; for (const row of rows) this.place(row); this.m.sink.send(null, "things", rows);
  }
  free(): void { this.sim?.free(); this.sim = null; }
}
