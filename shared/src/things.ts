import type { MapBox, Material } from "./map/builder";

/*
 * Furniture and clutter that can be shot, blown about and run into: what each kind is made of, and where one is.
 * They never stop anybody on foot, only shove aside, so that prediction never has to guess where one went.
 * Somebody can stand on top of one that is upright, and every one of them stops bullets.
 */

export const THING = { desk: 0, chair: 1, crate: 2, barrel: 3, cone: 4, ball: 5, bin: 6, pew: 7 } as const;
/** Where one stands when a match begins. `y` is the floor it stands on. */
export interface ThingSpot { kind: number; x: number; y: number; z: number; yaw: number }
/** One box of a thing, from the middle of its foot. */
export interface ThingBox { x: number; y: number; z: number; sx: number; sy: number; sz: number }
export interface ThingDef { name: string; /** Kilograms. */ mass: number; friction: number; bounce: number; mat: Material; /** What bullets meet and people stand on. */ boxes: readonly ThingBox[]; /** Rolls: a ball, or a drum on its side. */ round?: "ball" | "drum"; /** High enough to be jumped on rather than stepped over. */ stand: boolean; /** How far it reaches from its foot. */ reach: number }

/** A box by its corners. */
const part = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): ThingBox => ({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, sx: x1 - x0, sy: y1 - y0, sz: z1 - z0 });
const drum = (r: number, h: number): readonly ThingBox[] => [part(-r, r, 0, h, -r, r)];
const kind = (name: string, mass: number, friction: number, bounce: number, mat: Material, boxes: readonly ThingBox[], round?: ThingDef["round"]): ThingDef =>
  ({ name, mass, friction, bounce, mat, boxes, round, stand: round !== "ball" && boxes[0]!.y + boxes[0]!.sy / 2 > 0.4, reach: Math.max(...boxes.map((b) => Math.hypot(Math.abs(b.x) + b.sx / 2, Math.abs(b.y) + b.sy / 2, Math.abs(b.z) + b.sz / 2))) });

/** In the order of THING. Whoever sits at a desk looks along -Z, and so does whoever sits on a chair or a pew. */
export const THINGS: readonly ThingDef[] = [
  kind("Desk", 14, 0.45, 0.1, "wood", [part(-0.55, 0.55, 0.71, 0.76, -0.28, 0.28), part(-0.53, -0.47, 0, 0.71, -0.25, 0.25), part(0.47, 0.53, 0, 0.71, -0.25, 0.25), part(-0.47, 0.47, 0.34, 0.71, -0.25, -0.21)]),
  kind("Chair", 5, 0.45, 0.15, "wood", [part(-0.21, 0.21, 0.42, 0.47, -0.21, 0.21), part(-0.21, -0.16, 0, 0.42, -0.2, 0.2), part(0.16, 0.21, 0, 0.42, -0.2, 0.2), part(-0.21, 0.21, 0.47, 0.88, 0.17, 0.21)]),
  kind("Crate", 18, 0.5, 0.05, "wood", [part(-0.4, 0.4, 0, 0.8, -0.4, 0.4)]),
  kind("Barrel", 17, 0.45, 0.2, "metal", drum(0.29, 0.88), "drum"),
  kind("Cone", 2.2, 0.55, 0.3, "plaster", [part(-0.2, 0.2, 0, 0.05, -0.2, 0.2), part(-0.1, 0.1, 0.05, 0.56, -0.1, 0.1)]),
  kind("Ball", 0.9, 0.5, 0.72, "plaster", [part(-0.15, 0.15, 0, 0.3, -0.15, 0.15)], "ball"),
  kind("Bin", 7, 0.45, 0.2, "metal", drum(0.24, 0.72), "drum"),
  kind("Pew", 36, 0.5, 0.05, "wood", [part(-1.2, 1.2, 0.42, 0.48, -0.22, 0.22), part(-1.2, 1.2, 0.48, 0.98, 0.17, 0.22), part(-1.2, -1.14, 0, 0.9, -0.24, 0.24), part(1.14, 1.2, 0, 0.9, -0.24, 0.24)]),
];

/** Where a thing is, in whole centimetres, and how it is turned, in thousandths of a quaternion. Small enough to send by the dozen. */
export type ThingRow = [id: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number];
const TURN = 1000;
export interface Lie { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number }
export const rowOfThing = (id: number, p: Lie): ThingRow => [id, Math.round(p.x * 100), Math.round(p.y * 100), Math.round(p.z * 100), Math.round(p.qx * TURN), Math.round(p.qy * TURN), Math.round(p.qz * TURN), Math.round(p.qw * TURN)];
export function poseOfThing(r: ThingRow): Lie { const l = Math.hypot(r[4], r[5], r[6], r[7]) || 1; return { x: r[1] / 100, y: r[2] / 100, z: r[3] / 100, qx: r[4] / l, qy: r[5] / l, qz: r[6] / l, qw: l === 1 && !r[7] ? 1 : r[7] / l }; }
/** Everything as it stands when a match begins. Numbers start at 1. */
export const thingsAtHome = (spots: readonly ThingSpot[]): ThingRow[] => spots.map((s, i) => rowOfThing(i + 1, { x: s.x, y: s.y, z: s.z, qx: 0, qy: Math.sin(s.yaw / 2), qz: 0, qw: Math.cos(s.yaw / 2) }));

/** The axes of a turn, as the rows of a matrix. */
function axes({ qx: x, qy: y, qz: z, qw: w }: Lie): Float64Array {
  return Float64Array.of(1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y));
}
/** Leaning less than this, the cosine of two degrees, it counts as upright and can be stood on. */
const LEVEL = 0.9994;
/** The solids of a thing where it is now. Only the tops of an upright one hold anybody. */
export function thingBoxes(kindOf: number, p: Lie): MapBox[] {
  const d = THINGS[kindOf]; if (!d) return []; let m = axes(p); const up = m[4]! > LEVEL;
  if (up) { const l = Math.hypot(m[0]!, m[2]!) || 1, c = m[0]! / l, s = m[2]! / l; m = Float64Array.of(c, 0, s, 0, 1, 0, -s, 0, c); }
  return d.boxes.map((b) => ({
    x: p.x + m[0]! * b.x + m[3]! * b.y + m[6]! * b.z, y: p.y + m[1]! * b.x + m[4]! * b.y + m[7]! * b.z, z: p.z + m[2]! * b.x + m[5]! * b.y + m[8]! * b.z,
    sx: b.sx, sy: b.sy, sz: b.sz, yaw: 0, pitch: 0, mat: d.mat, tint: 0xffffff, move: false, shot: true, vis: false, fine: false, turn: m, top: up && d.stand,
  }));
}
