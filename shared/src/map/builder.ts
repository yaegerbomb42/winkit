import type { Vec3 } from "../math";
import type { ItemKind } from "../constants";
import { FUEL } from "../scenery";
import type { Canyon } from "./canyon";
import type { ThingSpot } from "../things";

/** Surface materials. The order is part of the wire format (impact events). */
export const MATERIALS = ["concrete", "plaster", "asphalt", "dirt", "wood", "metal", "sandbag", "lamp", "brick", "grass", "rock", "marble", "tile", "shingle", "tatami", "shoji"] as const;
export type Material = (typeof MATERIALS)[number];
export const materialIndex = (m: Material) => MATERIALS.indexOf(m);

export interface MapBox {
  /** Centre and full size in metres. Yaw turns about Y, then pitch about local X (ramps). */
  x: number; y: number; z: number; sx: number; sy: number; sz: number;
  yaw: number; pitch: number;
  mat: Material; tint: number;
  /** Blocks players / blocks bullets / is drawn. */
  move: boolean; shot: boolean; vis: boolean;
  /** Part of the furniture: only drawn close by, and never seen from below. */
  fine: boolean;
  /** A door that is shut: it stops everything, but whoever wants through can open it. */
  shut?: boolean;
  /** Its axes in the world, for what has tumbled any way round; `yaw` and `pitch` count for nothing then. */
  turn?: Float64Array;
  /** Stops nobody from the side, but holds whoever comes down on top. */
  top?: boolean;
}
export interface MapCylinder {
  x: number; y: number; z: number; r: number; h: number; axis: "x" | "y" | "z"; mat: Material; tint: number;
}
export interface Ladder { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number; nx: number; nz: number }
export interface SpawnPoint { x: number; y: number; z: number; yaw: number; side: 0 | 1 | 2 }
/** A painted sign, poster or screen lying on a surface. `art` names a picture the client draws. Faces +Z at yaw 0, or up when flat. */
export interface Sign { art: string; x: number; y: number; z: number; w: number; h: number; yaw: number; flat: boolean }
export interface ItemSpot { kind: ItemKind; x: number; y: number; z: number }
/** Trees, boulders and bushes: collision comes from plain boxes, the client draws one shape many times. */
export interface Prop { kind: "tree" | "oak" | "birch" | "rock" | "bush"; x: number; y: number; z: number; size: number; yaw: number }
export interface GameMap {
  name: string; id: string;
  /** Covers about 400 x 300 m: coarser surfaces, more chunks, and small details that vanish with distance. */
  items: ItemSpot[]; props: Prop[];
  /** Where drums that go off when shot stand, and the church bell, if there is one. */
  fuel: Vec3[]; bell: Vec3 | null;
  /** Furniture and clutter that gives way when it is shot or run into. */
  things: ThingSpot[];
  /** Where the squad stands while a lobby waits, and which way it faces. */
  stage: { x: number; z: number; yaw: number };
  bounds: { x: number; z: number };
  /** Set when a gorge splits the map in two: see `canyon.ts`. */
  canyon: Canyon | null;
  boxes: MapBox[]; cylinders: MapCylinder[]; ladders: Ladder[]; spawns: SpawnPoint[]; lamps: Vec3[]; signs: Sign[];
}
export interface Opening { at: number; w: number; y?: number; h: number }
type Opts = Partial<Pick<MapBox, "yaw" | "pitch" | "tint" | "move" | "shot" | "vis" | "fine">>;

/** Builds a map with 180 degree rotational symmetry: anything inside `both` is placed for each side. */
/** Stops people only: neither seen nor shot. */
const HIDDEN = { vis: false, shot: false } as const;
export class MapBuilder {
  readonly map: GameMap;
  private flip = false;
  constructor(name: string, id: string, bx: number, bz: number) {
    this.map = { name, id, items: [], things: [], props: [], fuel: [], bell: null, stage: { x: 0, z: 0, yaw: 0 }, bounds: { x: bx, z: bz }, canyon: null, boxes: [], cylinders: [], ladders: [], spawns: [], lamps: [], signs: [] };
  }
  both(fn: () => void) { fn(); this.flip = true; fn(); this.flip = false; }

  /** x, z are centres; y is the bottom of the box. */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, mat: Material, o: Opts = {}) {
    const f = this.flip ? -1 : 1;
    this.map.boxes.push({
      x: x * f, y: y + sy / 2, z: z * f, sx, sy, sz,
      yaw: (o.yaw ?? 0) + (this.flip ? Math.PI : 0), pitch: o.pitch ?? 0,
      mat, tint: o.tint ?? 0xffffff, move: o.move ?? true, shot: o.shot ?? true, vis: o.vis ?? true, fine: o.fine ?? false,
    });
  }
  /** Box given by its min/max corners. */
  span(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, mat: Material, o: Opts = {}) {
    this.box((x0 + x1) / 2, y0, (z0 + z1) / 2, x1 - x0, y1 - y0, z1 - z0, mat, o);
  }
  cyl(x: number, y: number, z: number, r: number, h: number, axis: "x" | "y" | "z", mat: Material, tint = 0xffffff) {
    const f = this.flip ? -1 : 1;
    this.map.cylinders.push({ x: x * f, y, z: z * f, r, h, axis, mat, tint });
  }
  /** A drum that goes off when shot. */
  fuel(x: number, z: number, y = 0): void { const f = this.flip ? -1 : 1; this.drum(x, y, z, FUEL.r, FUEL.h, "metal", 0xc8281c); this.map.fuel.push({ x: x * f, y, z: z * f }); }
  /** Upright drum: drawn as a cylinder, collides as two crossed boxes. */
  drum(x: number, y: number, z: number, r: number, h: number, mat: Material, tint = 0xffffff) {
    this.cyl(x, y + h / 2, z, r, h, "y", mat, tint);
    const s = r * 1.62;
    this.box(x, y, z, s, h, s, mat, { vis: false });
    this.box(x, y, z, s, h, s, mat, { vis: false, yaw: Math.PI / 4 });
  }
  private wall(a0: number, a1: number, y: number, h: number, ops: Opening[], put: (a0: number, a1: number, y0: number, y1: number) => void) {
    // Cut into columns at every edge, so openings may sit above one another
    const cuts = [...new Set([a0, a1, ...ops.flatMap((o) => [o.at - o.w / 2, o.at + o.w / 2])])].filter((q) => q >= a0 && q <= a1).sort((p, q) => p - q);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const l = cuts[i]!, r = cuts[i + 1]!, mid = (l + r) / 2; if (r - l < 1e-6) continue; let from = y;
      for (const o of ops.filter((q) => Math.abs(q.at - mid) < q.w / 2).sort((p, q) => (p.y ?? 0) - (q.y ?? 0))) { const b = y + (o.y ?? 0); if (b > from + 1e-6) put(l, r, from, b); from = Math.max(from, b + o.h); }
      if (from < y + h - 1e-6) put(l, r, from, y + h);
    }
  }
  /** Wall running along X at a given z. */
  wallX(x0: number, x1: number, z: number, y: number, h: number, t: number, mat: Material, ops: Opening[] = [], o: Opts = {}) {
    this.wall(x0, x1, y, h, ops, (a, b, c, d) => this.span(a, b, c, d, z - t / 2, z + t / 2, mat, o));
  }
  /** Wall running along Z at a given x. */
  wallZ(z0: number, z1: number, x: number, y: number, h: number, t: number, mat: Material, ops: Opening[] = [], o: Opts = {}) {
    this.wall(z0, z1, y, h, ops, (a, b, c, d) => this.span(x - t / 2, x + t / 2, c, d, a, b, mat, o));
  }
  /** What fills the space below a ramp, so that nobody walks into the steps from the side. Stays below the ramp, which alone is walked on. */
  private underStairs(rise: number, fill: (from: number, to: number, height: number) => void): void {
    const n = Math.max(1, Math.round(rise / 0.7)); for (let i = 1; i < n; i++) fill(i / n, (i + 1) / n, (rise * i) / n - 0.25);
  }
  /** Stairs along X from (xLow, y) up to (xHigh, y + rise): stepped visuals over a smooth collision ramp. */
  stairsX(xLow: number, xHigh: number, z0: number, z1: number, y: number, rise: number, mat: Material, tint = 0xffffff) {
    const run = Math.abs(xHigh - xLow), dir = Math.sign(xHigh - xLow), n = Math.round(rise / 0.2);
    for (let i = 0; i < n; i++) {
      const a = xLow + (dir * run * i) / n, b = xLow + (dir * run * (i + 1)) / n;
      this.span(Math.min(a, b), Math.max(a, b), y, y + (rise * (i + 1)) / n, z0, z1, mat, { move: false, tint });
    }
    this.underStairs(rise, (a, b, h) => this.span(Math.min(xLow + dir * run * a, xLow + dir * run * b), Math.max(xLow + dir * run * a, xLow + dir * run * b), y, y + h, z0, z1, mat, HIDDEN));
    // The ramp's top surface runs from the first riser to the landing edge.
    const len = Math.hypot(run, rise), ang = Math.atan2(rise, run), th = 0.2;
    const cx = (xLow + xHigh) / 2 + dir * Math.sin(ang) * (th / 2), cy = y + rise / 2 - Math.cos(ang) * (th / 2);
    // Local -Z faces uphill after the yaw, so a positive pitch about X raises that end.
    this.box(cx, cy - th / 2, (z0 + z1) / 2, z1 - z0, th, len, mat, { yaw: dir > 0 ? -Math.PI / 2 : Math.PI / 2, pitch: ang, vis: false, shot: false });
  }
  /** The same along Z, from (zLow, y) up to (zHigh, y + rise). */
  stairsZ(zLow: number, zHigh: number, x0: number, x1: number, y: number, rise: number, mat: Material, tint = 0xffffff) {
    const run = Math.abs(zHigh - zLow), dir = Math.sign(zHigh - zLow), n = Math.round(rise / 0.2);
    for (let i = 0; i < n; i++) {
      const a = zLow + (dir * run * i) / n, b = zLow + (dir * run * (i + 1)) / n;
      this.span(x0, x1, y, y + (rise * (i + 1)) / n, Math.min(a, b), Math.max(a, b), mat, { move: false, tint });
    }
    this.underStairs(rise, (a, b, h) => this.span(x0, x1, y, y + h, Math.min(zLow + dir * run * a, zLow + dir * run * b), Math.max(zLow + dir * run * a, zLow + dir * run * b), mat, HIDDEN));
    const len = Math.hypot(run, rise), ang = Math.atan2(rise, run), th = 0.2;
    const cz = (zLow + zHigh) / 2 + dir * Math.sin(ang) * (th / 2), cy = y + rise / 2 - Math.cos(ang) * (th / 2);
    this.box((x0 + x1) / 2, cy - th / 2, cz, x1 - x0, th, len, mat, { yaw: dir > 0 ? Math.PI : 0, pitch: ang, vis: false, shot: false });
  }
  /** x, y, z is the centre of the picture. */
  sign(art: string, x: number, y: number, z: number, w: number, h: number, yaw = 0, flat = false) {
    const f = this.flip ? -1 : 1;
    this.map.signs.push({ art, x: x * f, y, z: z * f, w, h, yaw: yaw + (this.flip ? Math.PI : 0), flat });
  }
  ladder(x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, nx: number, nz: number) {
    const f = this.flip ? -1 : 1;
    this.map.ladders.push({
      x0: Math.min(x0 * f, x1 * f), x1: Math.max(x0 * f, x1 * f),
      z0: Math.min(z0 * f, z1 * f), z1: Math.max(z0 * f, z1 * f), y0, y1, nx: nx * f, nz: nz * f,
    });
  }
  lamp(x: number, y: number, z: number, long: "x" | "z" = "x") {
    const f = this.flip ? -1 : 1;
    this.box(x, y - 0.06, z, long === "x" ? 1.2 : 0.16, 0.06, long === "x" ? 0.16 : 1.2, "lamp", { move: false, shot: false });
    this.map.lamps.push({ x: x * f, y: y - 0.12, z: z * f });
  }
  /** Something that can be knocked about, standing on `y`. Sitters look along -Z at yaw 0. */
  thing(kind: number, x: number, z: number, y = 0, yaw = 0) { const f = this.flip; this.map.things.push({ kind, x: f ? -x : x, y, z: f ? -z : z, yaw: f ? yaw + Math.PI : yaw }); }
  item(kind: ItemKind, x: number, z: number, y = 0) { const f = this.flip ? -1 : 1; this.map.items.push({ kind, x: x * f, y, z: z * f }); }
  /** Walls from the ground up and a lid: whatever a player can do, they stay inside. Bullets pass. */
  enclose(ground: number, top: number, floor = -14) {
    const { x, z } = this.map.bounds, o = { vis: false, shot: false };
    for (const s of [-1, 1]) { this.span(-x - 2, x + 2, ground, top, s < 0 ? -z - 2 : z, s < 0 ? -z : z + 2, "concrete", o); this.span(s < 0 ? -x - 2 : x, s < 0 ? -x : x + 2, ground, top, -z - 2, z + 2, "concrete", o); }
    this.span(-x - 2, x + 2, top, top + 2, -z - 2, z + 2, "concrete", o);
    this.span(-x - 2, x + 2, floor, floor + 2, -z - 2, z + 2, "concrete", { vis: false }); // And a floor far below everything
  }
  spawn(x: number, z: number, yaw: number, side: 0 | 1 | 2, y = 0) {
    const f = this.flip;
    this.map.spawns.push({ x: f ? -x : x, y, z: f ? -z : z, yaw: f ? yaw + Math.PI : yaw, side: side === 0 ? 0 : f ? (side === 1 ? 2 : 1) : side });
  }
}
