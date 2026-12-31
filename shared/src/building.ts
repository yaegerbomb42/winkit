import { TICK_RATE } from "./constants";
import type { MapBox } from "./map/builder";

/** What can be built with charges. The order is part of the messages; those up to the window stand on an edge between two cells. */
export const KIND = { wall: 0, half: 1, doorway: 2, window: 3, floor: 4, ramp: 5, roof: 6 } as const;
export const KINDS = Object.keys(KIND).length;
/** One cell: metres along each side, centimetres from one level to the next. Whoever jumps off a floor and pulls themselves up reaches 3.33 m. */
export const CELL_SIDE = 3, LEVEL = 340;
/** The hole in a doorway, in metres. */
export const OPENING = 1.4, DOOR_TOP = 2.2;
const THICK = 0.2, SLAB = 0.15, HALF = 1.2, SILL = 1.1, WINDOW_TOP = 2;
/** Cells and centimetres beyond any map. */
const FAR_CELL = 1000, FAR_HEIGHT = 30_000;

/**
 * A piece and where it is. `i` and `j` count cells along X and Z, `h` is its foot in whole centimetres.
 * `turn` counts quarter turns from north (-Z) by way of west: the edge a wall stands on, or the way a ramp climbs.
 */
export interface Place { kind: number; i: number; j: number; turn: number; h: number }
/** Number, kind, i, j, turn, h, how broken it looks: 0 whole, 1 cracked, 2 nearly gone; and for a doorway how its door stands, see DOOR. */
export type PieceRow = [id: number, kind: number, i: number, j: number, turn: number, h: number, crack: number, door?: number];
/** Why something was not built. `now`: not alive, on foot and free to move. */
export type Refusal = "now" | "reach" | "map" | "taken" | "support" | "person" | "item" | "charges" | "full";

export interface BuildRules {
  /** The most anybody holds, and the seconds until one comes back. */ charges: number; recharge: number;
  /** What a piece can take. */ health: number;
  /** Pieces standing at once. */ perPlayer: number; perMatch: number;
  /** Metres from the eyes to the middle of a piece. */ reach: number;
}
export const defaultBuildRules = (): BuildRules => ({ charges: 12, recharge: 4, health: 150, perPlayer: 120, perMatch: 1500, reach: 7 });

export const onEdge = (kind: number): boolean => kind <= KIND.window;

/** Reads what somebody asks for, or null when it makes no sense. A piece that is the same in two ways always gets the same numbers. */
export function placeOf(ask: unknown): Place | null {
  if (!ask || typeof ask !== "object") return null;
  const { kind, i, j, turn, h } = ask as Record<string, unknown>, whole = (v: unknown, from: number, to: number): v is number => Number.isInteger(v) && (v as number) >= from && (v as number) <= to;
  if (!whole(kind, 0, KINDS - 1) || !whole(i, -FAR_CELL, FAR_CELL) || !whole(j, -FAR_CELL, FAR_CELL) || !whole(turn, 0, 3) || !whole(h, -FAR_HEIGHT, FAR_HEIGHT)) return null;
  if (onEdge(kind)) return { kind, i: turn === 3 ? i + 1 : i, j: turn === 2 ? j + 1 : j, turn: turn % 2, h };
  return { kind, i, j, turn: kind === KIND.floor ? 0 : kind === KIND.roof ? turn % 2 : turn, h };
}
/** The middle of a piece on the ground plan. */
export function middleOf(p: Place): { x: number; z: number } {
  const edge = onEdge(p.kind); return { x: (p.i + (edge && p.turn === 1 ? 0 : 0.5)) * CELL_SIDE, z: (p.j + (edge && p.turn === 0 ? 0 : 0.5)) * CELL_SIDE };
}

type Size = Pick<MapBox, "x" | "y" | "z" | "sx" | "sy" | "sz" | "yaw" | "pitch">;
const solid = (s: Size): MapBox => ({ ...s, mat: "wood", tint: 0xffffff, move: true, shot: true, vis: true, fine: false });

/** Part of a wall: from `a` to `b` along its edge and `y0` to `y1` above its foot. */
function panel(p: Place, a: number, b: number, y0: number, y1: number): MapBox {
  const along = p.turn === 0, x = p.i * CELL_SIDE, z = p.j * CELL_SIDE, mid = (a + b) / 2;
  return solid({ x: along ? x + mid : x, y: p.h / 100 + (y0 + y1) / 2, z: along ? z : z + mid, sx: along ? b - a : THICK, sy: y1 - y0, sz: along ? THICK : b - a, yaw: 0, pitch: 0 });
}
/** A board that climbs `rise` metres over `run` towards `turn`. Its top starts at the foot of the piece, `back` metres behind the middle of the cell. */
function slope(p: Place, turn: number, run: number, rise: number, back: number): MapBox {
  const yaw = (turn * Math.PI) / 2, pitch = Math.atan2(rise, run), { x, z } = middleOf(p), off = back - run / 2 - (THICK / 2) * Math.sin(pitch);
  return solid({ x: x + Math.sin(yaw) * off, y: p.h / 100 + rise / 2 - (THICK / 2) * Math.cos(pitch), z: z + Math.cos(yaw) * off, sx: CELL_SIDE, sy: THICK, sz: Math.hypot(run, rise), yaw, pitch });
}
const HIGH = LEVEL / 100, GAP = (CELL_SIDE - OPENING) / 2;
const sides = (p: Place, y0: number, y1: number): MapBox[] => [panel(p, 0, GAP, y0, y1), panel(p, CELL_SIDE - GAP, CELL_SIDE, y0, y1)];

/** What a piece is made of, for walking, shooting and drawing alike. A doorway comes without its door, see `solidsOf`. */
export function boxesOf(p: Place): MapBox[] {
  const { x, z } = middleOf(p), half = CELL_SIDE / 2;
  switch (p.kind) {
    case KIND.wall: return [panel(p, 0, CELL_SIDE, 0, HIGH)];
    case KIND.half: return [panel(p, 0, CELL_SIDE, 0, HALF)];
    case KIND.doorway: return [...sides(p, 0, DOOR_TOP), panel(p, 0, CELL_SIDE, DOOR_TOP, HIGH)];
    case KIND.window: return [panel(p, 0, CELL_SIDE, 0, SILL), ...sides(p, SILL, WINDOW_TOP), panel(p, 0, CELL_SIDE, WINDOW_TOP, HIGH)];
    case KIND.ramp: return [slope(p, p.turn, CELL_SIDE, HIGH, half)];
    case KIND.roof: return [slope(p, p.turn, half, half, half), slope(p, p.turn + 2, half, half, half)];
    default: return [solid({ x, y: p.h / 100 + SLAB / 2, z, sx: CELL_SIDE, sy: SLAB, sz: CELL_SIDE, yaw: 0, pitch: 0 })];
  }
}
/** Metres from the eyes to the middle of a piece, which is what the reach is measured to. */
export function farFrom(eye: { x: number; y: number; z: number }, p: Place): number {
  const { x, z } = middleOf(p), boxes = boxesOf(p), y = boxes.reduce((sum, b) => sum + b.y, 0) / boxes.length; return Math.hypot(eye.x - x, eye.y - y, eye.z - z);
}

// ---- Charges. One number says it all: the tick at which somebody has all of them again

type Tank = Pick<BuildRules, "charges" | "recharge">;
const ticksFor = (r: Tank): number => Math.max(1, Math.round(r.recharge * TICK_RATE));
export const chargesLeft = (full: number, tick: number, r: Tank): number => Math.max(0, r.charges - Math.ceil(Math.max(0, full - tick) / ticksFor(r)));
/** The new number after spending `n`, or null when there are not enough. */
export const spendCharges = (full: number, tick: number, n: number, r: Tank): number | null => (chargesLeft(full, tick, r) < n ? null : Math.max(full, tick) + n * ticksFor(r));
