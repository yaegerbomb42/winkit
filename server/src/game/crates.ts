import { BUYBACK, CRATE, POWERS, TICK_RATE, canOpenCrate, grantPower, zoneMargin, type Crate, type GameMap, type Phase, type ServerMessages, type Taker, type WorldPhysics, type Zone } from "@winkit/shared";
import type { Player } from "./player";

/** What the crates need from the match they fall into. */
export interface CrateHost {
  readonly tickNo: number; readonly phase: Phase; readonly zone: Zone | null; readonly phys: WorldPhysics & { readonly map: GameMap };
  readonly classes: { open(p: Player): void }; readonly buyback: { open(p: Player, c: Crate): void; earn(p: Player, amount: number): void };
  readonly sink: { send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void };
}

const secs = (s: number): number => Math.round(s * TICK_RATE), r2 = (n: number): number => Math.round(n * 100) / 100;
/** Where the sky starts, how level the ground must be, and how many places to try before waiting for the next turn. */
const SKY = 120, LEVEL = 0.25, TRIES = 60;
/** A crate is only worth letting go where the fallout will not be for this many seconds, by at least this many metres. */
const SAFE_FOR = 45, SAFE_BY = 6;
/** Where to look for a place near somebody: how far from them, in how many directions, and how much higher or lower. */
const RINGS = [5, 9, 14, 20, 28], WAYS = 8, STEP = 1.5;

/** Powers that come down from the sky. During a match one is let go every so often; whoever gets there first has it. */
export class Crates {
  list: Crate[] = [];
  private next = 0; private id = 1;
  constructor(private readonly m: CrateHost, private readonly rnd: () => number) {}

  /** A match begins: nothing is on its way yet. */
  begin(): void { this.next = this.m.tickNo + secs(CRATE.first); }
  clear(): void { for (const c of this.list) this.m.sink.send(null, "crateOpen", { id: c.id, by: 0 }); this.list = []; this.next = 0; }

  step(): void {
    if (this.m.phase !== "live" || !this.next || this.m.tickNo < this.next) return;
    this.next = this.m.tickNo + secs(CRATE.every + (this.rnd() * 2 - 1) * CRATE.jitter);
    this.list = this.list.filter((c) => this.safe(c.x, c.z, 0) || this.lose(c));
    const at = this.list.filter((c) => !c.owner && !c.team).length < CRATE.most ? this.place() : null; if (at) this.drop(Math.floor(this.rnd() * POWERS.length), at);
  }
  /** Lets one go. `lead` is how many seconds of its fall are already behind it. */
  drop(power: number, at: { x: number; y: number; z: number }, lead = 0, owner = 0, team = 0): Crate {
    const c: Crate = { id: this.id++, power, x: r2(at.x), y: r2(at.y), z: r2(at.z), at: this.m.tickNo - secs(lead), ...(owner ? { owner } : {}), ...(team ? { team } : {}) };
    this.list = [...this.list, c]; this.m.sink.send(null, "crate", c); return c;
  }
  /** Somebody pressing E: opens the crate they stand at. */
  use(p: Player, who: Taker): boolean {
    const c = this.list.find((q) => canOpenCrate(who, q, this.m.tickNo)); if (!c) return false;
    this.list = this.list.filter((q) => q !== c); this.m.sink.send(null, "crateOpen", { id: c.id, by: p.id });
    if (c.owner) this.m.classes.open(p); else if (c.team) this.m.buyback.open(p, c); else { grantPower(p.sim, c.power); p.tally.crates++; this.m.buyback.earn(p, BUYBACK.crate); } return true;
  }
  /** Whether the fallout has reached one. */
  swallowed(c: Crate): boolean { return !this.safe(c.x, c.z, 0); }
  /** Takes one away unopened. */
  take(id: number): void { const c = this.list.find((q) => q.id === id); if (c) { this.list = this.list.filter((q) => q !== c); this.lose(c); } }
  /** Open ground close to somebody, ahead of them first, that the fallout leaves alone for a while. */
  near(s: { x: number; y: number; z: number; yaw: number }): { x: number; y: number; z: number } | null {
    for (const r of RINGS) for (let i = 0; i < WAYS; i++) {
      const a = s.yaw + ((i % 2 ? -1 : 1) * Math.ceil(i / 2) * 2 * Math.PI) / WAYS, at = this.ground(s.x - Math.sin(a) * r, s.z - Math.cos(a) * r);
      if (at && Math.abs(at.y - s.y) < STEP && this.safe(at.x, at.z, SAFE_FOR)) return at;
    }
    return null;
  }

  /** The first thing under the sky here, or null if it is a roof, a slope or a car: a crate must be reachable by all. */
  ground(x: number, z: number): { x: number; y: number; z: number } | null {
    const heights = [[0, 0], [1.1, 0], [-1.1, 0], [0, 1.1], [0, -1.1]].map(([dx, dz]) => this.m.phys.rayDistance(x + dx!, SKY, z + dz!, 0, -1, 0, SKY * 2));
    if (heights.some((h) => h < 0 || Math.abs(h - heights[0]!) > LEVEL)) return null;
    return { x, y: SKY - heights[0]!, z };
  }
  private place(): { x: number; y: number; z: number } | null {
    const spots = this.m.phys.map.spawns;
    for (let i = 0; i < TRIES; i++) {
      const s = spots[Math.floor(this.rnd() * spots.length)]!, x = s.x + (this.rnd() - 0.5) * 14, z = s.z + (this.rnd() - 0.5) * 14, at = this.ground(x, z);
      if (at && Math.abs(at.y - s.y) < 0.5 && this.safe(x, z, SAFE_FOR) && this.list.every((c) => Math.hypot(c.x - x, c.z - z) > 25)) return at;
    }
    return null;
  }
  private safe(x: number, z: number, ahead: number): boolean {
    const zone = this.m.zone; return !zone || zoneMargin(zone, (this.m.tickNo - zone.start) / TICK_RATE + ahead, x, z) > (ahead ? SAFE_BY : 0);
  }
  /** Swallowed by the fallout: off everybody's radar. Always false, for the filter above. */
  private lose(c: Crate): false { this.m.sink.send(null, "crateOpen", { id: c.id, by: 0 }); return false; }
}
