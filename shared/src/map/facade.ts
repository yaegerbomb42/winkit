import { hash01 } from "../math";
import type { MapBuilder, Material, Opening } from "./builder";
import type { Use } from "./rooms";

/*
 * What makes a box with holes read as a building: sills, surrounds, shutters, awnings, a cornice, pipes and skirting.
 * All of it is drawn only. Nothing here may stop a player or a bullet, or stand in a window or doorway.
 */

export interface WallOpenings { n: Opening[]; s: Opening[]; w: Opening[]; e: Opening[] }
export interface Shell {
  x0: number; x1: number; z0: number; z1: number; floors: number; storey: number; mat: Material; use: Use | "shop";
  /** Whether people can walk on top. Pitched roofs bring their own edge. */
  flatRoof: boolean;
  /** Varies colours and what is missing, always the same way for the same house. */
  seed: number;
  /** The openings of each storey, from the ground up. */
  ops: WallOpenings[];
}
type SideName = keyof WallOpenings;
interface Look { mat: Material; tint?: number; fine?: boolean }
/** Puts a piece on the outside of a wall: middle along it, bottom, length, height, and how far it stands out. */
type Put = (at: number, y: number, len: number, h: number, out: number, look: Look) => void;

const SIDES: readonly SideName[] = ["n", "s", "w", "e"];
const STONE: Look = { mat: "concrete", tint: 0xd8d2c4 }, PIPE: Look = { mat: "metal", tint: 0x5a5f5c };
const SHUTTERS = [0x86a892, 0x8fabc4, 0xb8705c, 0xb0a988], AWNINGS = [0x9c3b30, 0x2f5f55, 0x34507a, 0xa8752c], DOORS = [0xa8744f, 0x6f9484, 0x7c93b0, 0xb0604e], CURTAINS = [0xd9cfb8, 0x9fb0a8, 0xc48f76, 0x8f9cb5];
const SHUTTER_W = 0.5, SURROUND = 0.12, DOOR_LEAF = { w: 0.85, h: 2.25 }, SKIRTING = 0.12, CORNER = 0.3, PROUD = 0.04;
const pick = <T>(list: readonly T[], n: number): T => list[Math.floor(hash01(n) * list.length) % list.length]!;
const isWindow = (o: Opening): boolean => (o.y ?? 0) > 0;

function putOn(b: MapBuilder, s: Shell, side: SideName): Put {
  const alongX = side === "n" || side === "s", sign = side === "n" || side === "w" ? -1 : 1, face = { n: s.z0, s: s.z1, w: s.x0, e: s.x1 }[side];
  return (at, y, len, h, out, { mat, tint, fine }) => {
    const o = { move: false, shot: false, ...(tint === undefined ? {} : { tint }), ...(fine ? { fine } : {}) }, c = face + (sign * out) / 2;
    if (alongX) b.box(at, y, c, len, h, out, mat, o); else b.box(c, y, at, out, h, len, mat, o);
  };
}
/** Whether a piece of wall is free of openings on this storey. */
const free = (ops: readonly Opening[], a0: number, a1: number): boolean => ops.every((o) => o.at + o.w / 2 <= a0 + 0.02 || o.at - o.w / 2 >= a1 - 0.02);

function dressWindow(put: Put, s: Shell, o: Opening, y: number, id: number, list: readonly Opening[]): void {
  const low = y + (o.y ?? 0), top = low + o.h;
  put(o.at, low - 0.08, o.w + 0.28, 0.08, 0.13, STONE); put(o.at, top, o.w + 0.28, s.mat === "brick" ? 0.22 : SURROUND, 0.05, STONE);
  if (s.mat !== "plaster" || s.use === "army" || o.w > 2) return;
  const tint = pick(SHUTTERS, s.seed);
  for (const e of [-1, 1]) {
    const at = o.at + e * (o.w / 2 + SHUTTER_W / 2 + 0.02), lost = hash01(id * 7 + e) < 0.14;
    if (!lost && free(list, at - SHUTTER_W / 2, at + SHUTTER_W / 2)) put(at, low, SHUTTER_W, o.h, 0.045, { mat: "wood", tint });
  }
}
function dressDoor(put: Put, s: Shell, o: Opening, y: number, id: number, list: readonly Opening[]): void {
  for (const e of [-1, 1]) put(o.at + e * (o.w / 2 + SURROUND / 2), y, SURROUND, o.h, 0.06, STONE);
  put(o.at, y + o.h, o.w + SURROUND * 2, 0.16, 0.09, STONE);
  const side = [1, -1].find((e) => { const at = o.at + e * (o.w / 2 + SURROUND + DOOR_LEAF.w / 2); return free(list, at - DOOR_LEAF.w / 2, at + DOOR_LEAF.w / 2); });
  if (side && s.use !== "shop") put(o.at + side * (o.w / 2 + SURROUND + DOOR_LEAF.w / 2), y + 0.03, DOOR_LEAF.w, DOOR_LEAF.h, 0.06, { mat: "wood", tint: pick(DOORS, id) });
}
/** Striped, faded, and over the shop windows only. */
function awnings(b: MapBuilder, s: Shell): void {
  const colour = pick(AWNINGS, s.seed), y = 2.62, reach = 1.05, STRIPE = 0.6;
  for (const o of s.ops[0]!.n.filter(isWindow)) {
    const n = Math.round((o.w + 0.3) / STRIPE), w = (o.w + 0.3) / n;
    for (let i = 0; i < n; i++) b.box(o.at + (i - (n - 1) / 2) * w, y, s.z0 - reach / 2 + 0.03, w, 0.03, reach, "wood", { tint: i % 2 ? 0xd9d2c0 : colour, pitch: -0.35, move: false, shot: false });
  }
}
function edges(b: MapBuilder, s: Shell): void {
  const N = { move: false, shot: false, tint: STONE.tint! }, top = s.floors * s.storey, { x0, x1, z0, z1 } = s, ring = (y: number, h: number, out: number, deep: number): void => {
    b.span(x0 - out, x1 + out, y, y + h, z0 - out, z0 + deep, "concrete", N); b.span(x0 - out, x1 + out, y, y + h, z1 - deep, z1 + out, "concrete", N);
    b.span(x0 - out, x0 + deep, y, y + h, z0 + deep, z1 - deep, "concrete", N); b.span(x1 - deep, x1 + out, y, y + h, z0 + deep, z1 - deep, "concrete", N);
  };
  if (s.floors > 1) ring(s.storey - 0.24, 0.22, 0.12, 0);
  if (s.flatRoof) { ring(top - 0.12, 0.2, 0.17, 0); ring(top + 0.75, 0.04, 0.07, 0.26); }
  if (s.mat !== "concrete") for (const x of [x0 - PROUD, x1 + PROUD - CORNER]) for (const z of [z0 - PROUD, z1 + PROUD - CORNER]) b.span(x, x + CORNER, 0.35, top - 0.12, z, z + CORNER, "concrete", N);
}
function services(b: MapBuilder, s: Shell): void {
  const top = s.floors * s.storey, west = putOn(b, s, "w"), east = putOn(b, s, "e"), at = s.z1 - 0.55;
  if (s.ops.every((o) => free(o.w, at - 0.1, at + 0.1))) west(at, 0.1, 0.1, top - 0.25, 0.11, PIPE);
  s.ops.forEach((o, k) => { if (k === 0) return; o.e.forEach((q, i) => { if (hash01(s.seed * 31 + k * 5 + i) < 0.4) { east(q.at, k * s.storey + 0.12, 0.85, 0.6, 0.36, { mat: "metal", tint: 0xb9bab2 }); east(q.at, k * s.storey + 0.17, 0.5, 0.5, 0.38, { mat: "metal", tint: 0x3a3f40 }); } }); });
  if (!s.flatRoof) return;
  const N = { move: false, shot: false }; for (let i = 0; i < 3; i++) { const x = s.x0 + 1 + hash01(s.seed + i * 3) * (s.x1 - s.x0 - 2); b.box(x, top, s.z0 + 0.6, 0.3, 0.55, 0.3, "metal", { ...N, tint: 0x7d8280 }); b.box(x, top + 0.55, s.z0 + 0.6, 0.42, 0.06, 0.42, "metal", { ...N, tint: 0x5f6463 }); }
}
/** Everything on the outside of a house. */
export function dressHouse(b: MapBuilder, s: Shell): void {
  for (const side of SIDES) {
    const put = putOn(b, s, side);
    s.ops.forEach((ops, k) => ops[side].forEach((o, i) => (isWindow(o) ? dressWindow : dressDoor)(put, s, o, k * s.storey, s.seed * 13 + k * 17 + i * 3 + SIDES.indexOf(side), ops[side])));
  }
  if (s.use === "shop") awnings(b, s);
  edges(b, s); services(b, s);
}
/** Skirting along the walls of one storey, and curtains drawn back from the windows of a home. */
export function trimRooms(b: MapBuilder, s: Shell, k: number): void {
  const IN = 0.31, t = 0.025, y = k * s.storey + 0.014, ops = s.ops[k]!, doors = (list: Opening[]): Opening[] => list.filter((o) => !isWindow(o)), skirt = { move: false, shot: false, fine: true, tint: s.use === "home" ? 0xe6dfcf : 0x6a6458 };
  const [x0, x1, z0, z1] = [s.x0 + IN, s.x1 - IN, s.z0 + IN, s.z1 - IN];
  b.wallX(x0, x1, z0 + t / 2, y, SKIRTING, t, "wood", doors(ops.n), skirt); b.wallX(x0, x1, z1 - t / 2, y, SKIRTING, t, "wood", doors(ops.s), skirt); b.wallZ(z0, z1, x0 + t / 2, y, SKIRTING, t, "wood", doors(ops.w), skirt); b.wallZ(z0, z1, x1 - t / 2, y, SKIRTING, t, "wood", doors(ops.e), skirt);
  if (s.use !== "home") return;
  const cloth = { ...skirt, tint: pick(CURTAINS, s.seed + k) }, W = 0.34, D = 0.07;
  for (const [list, z] of [[ops.n, z0 + D / 2], [ops.s, z1 - D / 2]] as const) for (const o of list) if (isWindow(o)) for (const e of [-1, 1]) {
    const at = o.at + e * (o.w / 2 + W / 2 + 0.01); if (free(list, at - W / 2, at + W / 2)) b.box(at, y + 0.55, z, W, 1.95, D, "sandbag", cloth);
  }
}
