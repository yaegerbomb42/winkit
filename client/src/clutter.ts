import { THINGS, poseOfThing, solidOf, thingBoxes, thingsAtHome, type Solid, type ThingRow, type Vec3, type WorldPhysics } from "@winkit/shared";
import type { ThingView } from "./render/thing-view";

/** How much light is left where no sky is seen, how far up to look, and the ways to look. */
const INDOORS = 0.42, SKY = 40, WAYS = [[0, 1, 0], [0.6, 0.8, 0], [-0.6, 0.8, 0], [0, 0.8, 0.6], [0, 0.8, -0.6]] as const;
/** Something that lay still this long, in milliseconds, is heard when it is knocked. */
const QUIET = 350;
interface Around { view(): ThingView; knock(wood: boolean, at: Vec3, heavy: number): void; unmark(solids: readonly Solid[]): void }

/** Furniture and clutter as the server says it lies: for bullets and feet here, and for the picture. */
export class Clutter {
  private heard = new Map<number, number>();
  constructor(private readonly phys: WorldPhysics, private readonly around: Around) {}

  private light = (p: Vec3): number => { const open = WAYS.filter(([x, y, z]) => this.phys.rayDistance(p.x, p.y + 1, p.z, x, y, z, SKY) < 0).length; return INDOORS + (1 - INDOORS) * (open / WAYS.length); };
  private solids(r: ThingRow) { const spot = this.phys.map.things[r[0] - 1]; return spot ? thingBoxes(spot.kind, poseOfThing(r)) : []; }
  /** Everything where the map puts it, and then what has strayed. */
  lay(strays: readonly ThingRow[] = []): void {
    this.phys.clearThings(); this.heard.clear(); const gone = new Map(strays.map((r) => [r[0], r])), rows = thingsAtHome(this.phys.map.things).map((r) => gone.get(r[0]) ?? r);
    for (const r of rows) this.phys.putThing(r[0], this.solids(r)); this.around.view().set(rows, this.light, true); this.last = new Map(rows.map((r) => [r[0], r]));
  }
  private last = new Map<number, ThingRow>();
  moved(rows: readonly ThingRow[], now: number): void {
    for (const r of rows) {
      const spot = this.phys.map.things[r[0] - 1], was = this.last.get(r[0]); if (!spot) continue; const quiet = now - (this.heard.get(r[0]) ?? -Infinity) > QUIET; this.heard.set(r[0], now);
      if (quiet) { const d = THINGS[spot.kind]!; this.around.knock(d.mat === "wood", poseOfThing(r), Math.min(1, d.mass / 20)); if (was) this.around.unmark(this.solids(was).map(solidOf)); }
      this.last.set(r[0], r); this.phys.putThing(r[0], this.solids(r));
    }
    this.around.view().set(rows, this.light, false);
  }
}
