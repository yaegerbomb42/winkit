import { BELL, FUEL, TICK_RATE, drumAt } from "@winkit/shared";
import type { Match } from "./match";
import type { Player } from "./player";

const secs = (s: number): number => Math.round(s * TICK_RATE);

/** The parts of the map that answer when shot: drums of fuel and the church bell. */
export class Scenery {
  /** Drums that are gone, with the tick they went. */
  private burnt = new Map<number, number>();
  private lit: { i: number; by: number; at: number }[] = [];
  private rang = -Infinity;
  constructor(private m: Match) {}

  /** Drums missing right now, for somebody who just arrived. */
  spent(): number[] { return [...this.burnt.keys()]; }
  /** A bullet, arrow or grenade of `by` ended on something here. */
  struck(by: Player, x: number, y: number, z: number): void {
    const i = drumAt(this.m.phys.map, x, y, z); if (i >= 0) this.light(i, by.id, 0);
    const b = this.m.phys.map.bell; if (!b || Math.hypot(x - b.x, y - b.y, z - b.z) > BELL.r || this.m.tickNo - this.rang < secs(BELL.every)) return;
    this.rang = this.m.tickNo; this.m.sink.send(null, "bell", {});
  }
  /** Something went off here: drums close to it follow. */
  shaken(by: number, x: number, y: number, z: number, reach: number): void {
    this.m.phys.map.fuel.forEach((f, i) => { if (Math.hypot(f.x - x, f.y + FUEL.h / 2 - y, f.z - z) < reach) this.light(i, by, FUEL.fuse); });
  }
  private light(i: number, by: number, wait: number): void {
    if (this.burnt.has(i) || this.lit.some((q) => q.i === i)) return; this.lit = [...this.lit, { i, by, at: this.m.tickNo + secs(wait) }];
  }
  /** Every tick. Stops at once when a drum ends the match. */
  step(): void {
    if (this.lit.length) {
      const due = this.lit.filter((q) => q.at <= this.m.tickNo); this.lit = this.lit.filter((q) => q.at > this.m.tickNo);
      for (const q of due) { this.blow(q.i, q.by); if (this.m.phase === "ended") return; }
    }
    if (this.m.phase !== "live") for (const [i, at] of this.burnt) if (this.m.tickNo - at > secs(FUEL.back)) this.restore(i); // While warming up they come back
  }
  private blow(i: number, by: number): void {
    const f = this.m.phys.map.fuel[i]!, y = f.y + FUEL.h + 0.15; this.burnt.set(i, this.m.tickNo); this.m.sink.send(null, "fuel", { i, on: false });
    const p = this.m.players.get(by); if (p) p.tally.drums++;
    this.shaken(by, f.x, f.y + FUEL.h / 2, f.z, FUEL.chain); this.m.burst(by, f.x, y, f.z);
  }
  private restore(i: number): void { this.burnt.delete(i); this.m.sink.send(null, "fuel", { i, on: true }); }
  /** Everything whole again. */
  clear(): void { this.lit = []; for (const i of this.spent()) this.restore(i); }
}
