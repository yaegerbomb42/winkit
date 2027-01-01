import { MapBuilder, type Material } from "../builder";
import type { ItemKind } from "../../constants";
import { railing, rungs } from "../shapes";

/*
 * What Farwake's places are built with. A place is written down around its own middle and may be turned by quarters;
 * the words (looks, walls with holes, slopes) are those of the survival game these places come from.
 */
export type Look = "concrete" | "wet" | "plaster" | "brick" | "steel" | "green" | "rust" | "corrugated" | "grating" | "wood" | "dark" | "asphalt" | "none";
const LOOKS: Readonly<Record<Look, readonly [Material, number]>> = {
  concrete: ["concrete", 0xb9b8ae], wet: ["concrete", 0x8d938f], plaster: ["plaster", 0xd6cfbd], brick: ["brick", 0xc9a594], steel: ["metal", 0x7d868a], green: ["metal", 0x5b7360], rust: ["metal", 0x8b5a44],
  corrugated: ["metal", 0x9aa1a0], grating: ["metal", 0x5b6163], wood: ["wood", 0x9b7950], dark: ["wood", 0x6a5038], asphalt: ["asphalt", 0xffffff], none: ["metal", 0xffffff],
};
/** From here to there along a wall, and from which height to which. */
export type Hole = readonly [u0: number, u1: number, y0: number, y1: number];
export interface Extra { yaw?: number; pitch?: number; /** Another colour than the look has. */ tint?: number; /** Only drawn: stops neither people nor bullets. */ air?: boolean }
export interface Frame { x: number; z: number; /** Quarter turns. */ turn?: 0 | 1 | 2 | 3; /** Height of the ground here. */ y?: number }

export class Kit {
  private readonly c: number; private readonly s: number;
  constructor(readonly b: MapBuilder, private readonly at: Frame) { const a = ((at.turn ?? 0) * Math.PI) / 2; this.c = Math.round(Math.cos(a)); this.s = Math.round(Math.sin(a)); }
  private px(x: number, z: number): number { return this.at.x + x * this.c + z * this.s; }
  private pz(x: number, z: number): number { return this.at.z - x * this.s + z * this.c; }
  private get base(): number { return this.at.y ?? 0; }

  /** A box around its middle. */
  box(look: Look, x: number, y: number, z: number, sx: number, sy: number, sz: number, { yaw = 0, pitch = 0, tint, air = false }: Extra = {}): void {
    const [mat, own] = LOOKS[look], across = this.s !== 0, plain = !yaw && !pitch, [w, d] = plain && across ? [sz, sx] : [sx, sz];
    this.b.box(this.px(x, z), this.base + y - sy / 2, this.pz(x, z), w, sy, d, mat, { yaw: plain ? 0 : yaw + ((this.at.turn ?? 0) * Math.PI) / 2, pitch, tint: tint ?? own, ...(air ? { move: false, shot: false } : {}), ...(look === "none" ? { vis: false } : {}) });
  }
  /** A box between two corners. */
  span(look: Look, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, o: Extra = {}): void { this.box(look, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, x1 - x0, y1 - y0, z1 - z0, o); }
  /** A wall along x or z at `w`, with holes in it. */
  wall(look: Look, along: "x" | "z", w: number, a: number, z: number, y0: number, y1: number, th: number, holes: readonly Hole[] = [], o: Extra = {}): void {
    const cuts = [...new Set([a, z, ...holes.flatMap((h) => [h[0], h[1]])])].filter((u) => u >= a && u <= z).sort((p, q) => p - q);
    for (let i = 1; i < cuts.length; i++) {
      const u0 = cuts[i - 1]!, u1 = cuts[i]!, mid = (u0 + u1) / 2; let y = y0;
      for (const h of [...holes.filter((q) => q[0] < mid && q[1] > mid).sort((p, q) => p[2] - q[2]), [0, 0, y1, y1] as const]) {
        if (h[2] - y > 0.02) { if (along === "x") this.span(look, u0, y, w - th / 2, u1, h[2], w + th / 2, o); else this.span(look, w - th / 2, y, u0, w + th / 2, h[2], u1, o); } y = Math.max(y, h[3]);
      }
    }
  }
  /** A plank or belt along z whose top runs from one height to another. */
  slope(look: Look, x: number, z0: number, y0: number, z1: number, y1: number, w: number, th: number, o: Extra = {}): void {
    const run = z1 - z0, p = -Math.atan2(y1 - y0, run); this.box(look, x, (y0 + y1) / 2 - th / 2 / Math.cos(p), (z0 + z1) / 2, w, th, Math.hypot(run, y1 - y0), { ...o, pitch: p });
  }
  /** Steps along z, from the ground at `low` up to `rise` at `high`. */
  stairs(look: Look, x: number, low: number, high: number, w: number, y: number, rise: number): void {
    const [mat, tint] = LOOKS[look], a = [this.px(x, low), this.pz(x, low)] as const, c = [this.px(x, high), this.pz(x, high)] as const;
    if (this.s) this.b.stairsX(a[0], c[0], a[1] - w / 2, a[1] + w / 2, this.base + y, rise, mat, tint); else this.b.stairsZ(a[1], c[1], a[0] - w / 2, a[0] + w / 2, this.base + y, rise, mat, tint);
  }
  rail(x0: number, z0: number, x1: number, z1: number, y: number): void { railing(this.b, this.px(x0, z0), this.pz(x0, z0), this.px(x1, z1), this.pz(x1, z1), this.base + y, 0x6c4a38); }
  /** A ladder against something solid, which lies on the side away from (nx, nz). */
  rungs(x: number, z: number, y0: number, y1: number, nx: number, nz: number): void { rungs(this.b, this.px(x, z), this.pz(x, z), this.base + y0, this.base + y1, nx * this.c + nz * this.s, nz * this.c - nx * this.s); }
  drum(x: number, y: number, z: number, r: number, h: number, look: Look, tint?: number): void { const [mat, own] = LOOKS[look]; this.b.drum(this.px(x, z), this.base + y, this.pz(x, z), r, h, mat, tint ?? own); }
  /** Something round that is only drawn. */
  pipe(x: number, y: number, z: number, r: number, h: number, axis: "x" | "y" | "z", look: Look, tint?: number): void { const [mat, own] = LOOKS[look], way = this.s && axis !== "y" ? (axis === "x" ? "z" : "x") : axis; this.b.cyl(this.px(x, z), this.base + y, this.pz(x, z), r, h, way, mat, tint ?? own); }
  item(kind: ItemKind, x: number, z: number, y = 0): void { this.b.item(kind, this.px(x, z), this.pz(x, z), this.base + y); }
  lamp(x: number, y: number, z: number): void { this.b.lamp(this.px(x, z), this.base + y, this.pz(x, z), this.s ? "z" : "x"); }
}
