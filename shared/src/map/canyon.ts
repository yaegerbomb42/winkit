import type { Vec3 } from "../math";
import { MapBuilder, type GameMap, type MapBox } from "./builder";

/*
 * The canyon: a gorge from the north edge of the map to the south, some 54 m wide and 26 m deep, that
 * leaves two halves. Its walls step down over three ledges to a river. One function gives the shape of a
 * wall; the boxes people walk on here, and the rock the client draws, both follow it. Every ledge wanders by
 * itself: it widens, pinches out, rises and falls, except where the bridge and the trails need it in its place.
 */

/** `half` is where the flat halves of the map end, on either side of x = 0; `rim` the usual distance of the edge itself. */
export const CANYON = { half: 30, rim: 27, floor: -26 } as const;
/** The deck lies at y = 0 along x, `half` metres either side of `z`. Each cable comes down to the street at `foot`. */
export const BRIDGE = { z: 0, half: 5.5, tower: 19.2, top: 25, cap: 1.6, sag: 15, cableZ: 6.5, foot: 48.6, footY: 0.35 } as const;

/** Faces of a wall as planned, top to bottom: from which height to which, and how far in from the rim the face stands at its top. Between two lies a ledge. */
export const FACES = [{ y0: 0, y1: -5.2, inset: 0 }, { y0: -5.2, y1: -11.6, inset: 4.2 }, { y0: -11.6, y1: -18.6, inset: 8.4 }, { y0: -18.6, y1: CANYON.floor, inset: 12.4 }] as const;
/** How much further in a face stands at its foot than at its top. */
export const LEAN = 0.6;

/** Height of the lowest ground of a map. Whoever is well below it has fallen out of the world. */
export const lowestGround = (map: GameMap): number => (map.canyon ? CANYON.floor : 0);

type Side = -1 | 1;
/** A way up out of the canyon, from the river to the rim. */
export interface Trail { side: Side; path: Vec3[] }
export interface Canyon { trails: Trail[] }

/** Along z: where each trail starts, and how long it is. */
const TRAIL = { length: 18.5, width: 2.3 } as const, TRAILS = [[-1, -47], [-1, 56], [1, -80], [1, 30]] as const satisfies readonly (readonly [Side, number])[];
/** Metres of straight rim either side of the bridge, and over how many the bends come back. */
const STRAIGHT = 13, EASE = 9, /** The same for rise and fall, slow enough to walk along. */ GENTLE = 20;

const smooth = (t: number): number => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
/** 0 where the rim has to be straight, for the bridge and the trails, and 1 well away from them. */
function wander(side: Side, z: number, ease: number = EASE): number {
  let k = smooth((Math.abs(z - BRIDGE.z) - STRAIGHT) / ease);
  for (const [s, z0] of TRAILS) if (s === side) k = Math.min(k, smooth(Math.max(z0 - 1.5 - z, z - z0 - TRAIL.length - 1) / ease));
  return k;
}
/** Uneven bends between -1 and 1 that do not repeat within the map. `seed` picks which, `pace` how tight they are. */
const bends = (z: number, seed: number, pace: number): number => { const t = z * pace; return 0.5 * Math.sin(t + seed) + 0.3 * Math.sin(t * 2.17 + seed * 2.3) + 0.2 * Math.sin(t * 4.31 + seed * 3.7); };
/** How far the rim and the faces below it wander, how far the ledges rise and fall, and the least a ledge keeps. */
const WILD = { rim: 5.4, inward: 1.9, most: CANYON.half - 0.6, face: 5.2, lift: 1.8, ledge: 0.35, foot: 11.6 } as const;
/** Distance from x = 0 to the edge on one side: bays, and spurs that reach out over the river. */
export function rimAt(side: Side, z: number): number { return Math.min(WILD.most, CANYON.rim + wander(side, z) * (WILD.rim * bends(z, side * 1.9 + 4, 0.062) - WILD.inward)); }

/** One face of the wall at one place along the river: how far from x = 0 it stands at its top, and its top and foot. */
export interface Face { x: number; y0: number; y1: number }
/** The whole wall at one place, top to bottom. */
export function wallAt(side: Side, z: number): Face[] {
  const k = wander(side, z), rise = wander(side, z, GENTLE), lift = (i: number): number => (i === 0 || i === FACES.length ? 0 : rise * WILD.lift * bends(z, i * 2.6 + side * 3.1, 0.034)); let x = rimAt(side, z);
  return FACES.map((f, i) => {
    if (i) x = Math.max(WILD.foot + (FACES.length - 1 - i) * (LEAN + WILD.ledge), Math.min(x - LEAN - k * WILD.ledge, CANYON.rim - f.inset + k * WILD.face * bends(z, i * 5.3 + side * 1.7, 0.071)));
    return { x, y0: f.y0 + lift(i), y1: f.y1 + lift(i + 1) };
  });
}
/** Middle of the river. */
export const riverAt = (z: number): number => 4.2 * Math.sin(z * 0.045 + 0.6) + 1.3 * Math.sin(z * 0.13);
export const RIVER = { half: 3.4, y: CANYON.floor + 0.16 } as const;
/** Half the width of the river: pools and narrows. */
export const riverHalf = (z: number): number => RIVER.half + 1.15 * Math.sin(z * 0.083 + 1) + 0.45 * Math.sin(z * 0.19);

/** Whether there is nothing but air at street level here. */
export function overGap(map: GameMap, x: number, z: number): boolean {
  return !!map.canyon && Math.abs(z - BRIDGE.z) > BRIDGE.half && Math.abs(x) < rimAt(x < 0 ? -1 : 1, z);
}
/** Which half of the map this is on; 0 for a map in one piece. */
export const halfOf = (map: GameMap, x: number): -1 | 0 | 1 => !map.canyon ? 0 : x < 0 ? -1 : 1;

/** Whether the straight way from one place at street level to another leads over the edge. */
export function crossesGap(map: GameMap, a: { x: number; z: number }, b: { x: number; z: number }): boolean {
  if (!map.canyon || (Math.abs(a.x) > CANYON.half && Math.abs(b.x) > CANYON.half && a.x * b.x > 0)) return false;
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.7)); for (let i = 0; i <= n; i++) if (overGap(map, a.x + ((b.x - a.x) * i) / n, a.z + ((b.z - a.z) * i) / n)) return true;
  return false;
}
/** Where to turn first on the way to a place at street level: an end of the bridge when it is on the other side, otherwise the place itself. */
export function viaBridge<T extends { x: number; z: number }>(map: GameMap, from: { x: number; z: number }, to: T): T | { x: number; z: number } {
  if (!crossesGap(map, from, to)) return to; const onDeck = Math.abs(from.x) < CANYON.half && Math.abs(from.z - BRIDGE.z) <= BRIDGE.half, side = onDeck ? halfOf(map, to.x) : halfOf(map, from.x), end = { x: side * (CANYON.half + 4), z: BRIDGE.z };
  return !onDeck && Math.hypot(end.x - from.x, end.z - from.z) < 3 ? { x: -end.x, z: end.z } : end;
}

// ---- Pulling the two halves apart

/** The box itself, or, when it lies flat across the middle, its two halves. */
function parted(b: MapBox, gap: number): MapBox[] {
  const lo = b.x - b.sx / 2, hi = b.x + b.sx / 2, move = (q: MapBox): MapBox => ({ ...q, x: q.x + (q.x < 0 ? -gap : gap) });
  if (b.pitch || b.yaw || lo > -0.05 || hi < 0.05) return [move(b)];
  return [move({ ...b, x: lo / 2, sx: -lo }), move({ ...b, x: hi / 2, sx: hi })];
}
/** The same map with everything west of x = 0 moved west and everything east of it moved east. */
export function rift(map: GameMap, gap: number): GameMap {
  const by = (x: number): number => (x < 0 ? -gap : gap), each = <T extends { x: number }>(l: readonly T[]): T[] => l.map((q) => ({ ...q, x: q.x + by(q.x) }));
  return {
    ...map, bounds: { x: map.bounds.x + gap, z: map.bounds.z }, boxes: map.boxes.flatMap((b) => parted(b, gap)), cylinders: each(map.cylinders), items: each(map.items), things: each(map.things), props: each(map.props), fuel: each(map.fuel),
    spawns: each(map.spawns), lamps: each(map.lamps), signs: each(map.signs), bell: map.bell && each([map.bell])[0]!, stage: each([map.stage])[0]!,
    ladders: map.ladders.map((l) => { const d = by(l.x0 + l.x1); return { ...l, x0: l.x0 + d, x1: l.x1 + d }; }),
  };
}
/** Two maps on the same ground, as one. The first gives the name and the bounds. */
export function joined(a: GameMap, b: GameMap): GameMap {
  return { ...a, canyon: b.canyon ?? a.canyon, boxes: [...a.boxes, ...b.boxes], cylinders: [...a.cylinders, ...b.cylinders], ladders: [...a.ladders, ...b.ladders], items: [...a.items, ...b.items], things: [...a.things, ...b.things], props: [...a.props, ...b.props], fuel: [...a.fuel, ...b.fuel], spawns: [...a.spawns, ...b.spawns], lamps: [...a.lamps, ...b.lamps], signs: [...a.signs, ...b.signs] };
}

// ---- Rock

const HIDDEN = { vis: false } as const, STEP = 2.5, SKIN = 1.7;
/** Walls and floor as people and bullets meet them. The client draws the rock itself. */
function rock(b: MapBuilder): void {
  const Z = b.map.bounds.z, out = CANYON.half + 1.5;
  for (const s of [-1, 1] as const) for (let z = -Z - 4; z < Z + 4; z += STEP) {
    const from = wallAt(s, z), to = wallAt(s, z + STEP), mid = wallAt(s, z + STEP / 2);
    mid.forEach(({ y0, y1 }, i) => { // A skin that follows the bends, and square blocks behind it, which leave no wedges between them
      const a = from[i]!.x, e = to[i]!.x, yaw = Math.atan2(s * (e - a), STEP), long = Math.hypot(e - a, STEP) + 0.3, front = (a + e) / 2 - LEAN / 2, back = Math.max(a, e) + 0.1;
      b.box(s * (front + (SKIN / 2) * Math.cos(yaw)), y1, z + STEP / 2 - s * (SKIN / 2) * Math.sin(yaw), SKIN, y0 - y1, long, "rock", { ...HIDDEN, yaw }); b.span(Math.min(s * back, s * out), Math.max(s * back, s * out), y1, y0, z, z + STEP, "rock", HIDDEN);
    });
  }
  b.span(-out, out, CANYON.floor - 2, CANYON.floor, -Z - 6, Z + 6, "rock", HIDDEN);
  b.span(-out - 2, out + 2, CANYON.floor, 0, -Z - 5, -Z, "rock", HIDDEN); // The headwall the river falls over
}

// ---- Trails

const STEPS = { tint: 0xc98a5e } as const, RISER = 0.4;
/** Rough steps along z from (zLow, y0) up to (zHigh, y1) against a wall, with a landing at the top, over a smooth slope. */
function flight(b: MapBuilder, x: number, zLow: number, zHigh: number, y0: number, y1: number): void {
  const w = TRAIL.width, rise = y1 - y0, run = Math.abs(zHigh - zLow), dir = Math.sign(zHigh - zLow), n = Math.round(rise / RISER), len = Math.hypot(run, rise), ang = Math.atan2(rise, run), th = 0.4;
  for (let i = 0; i < n; i++) { const a = zLow + (dir * run * i) / n, c = zLow + (dir * run * (i + 1)) / n, wear = 0.12 * Math.abs(Math.sin(i * 2.7 + zLow)); b.span(x - w / 2 + wear, x + w / 2 - wear, y0, y0 + (rise * (i + 0.6)) / n, Math.min(a, c), Math.max(a, c), "rock", { ...STEPS, move: false }); }
  b.box(x, y0 + rise / 2 - Math.cos(ang) * (th / 2) - th / 2, (zLow + zHigh) / 2 + dir * Math.sin(ang) * (th / 2), w, th, len, "rock", { yaw: dir > 0 ? Math.PI : 0, pitch: ang, vis: false, shot: false });
  // Solid underneath, a little below the slope, so that nobody walks in under it
  for (let i = 2; i < 6; i++) b.span(x - w / 2, x + w / 2, y0, y0 + (rise * i) / 6 - 0.45, Math.min(zLow + (dir * run * i) / 6, zLow + (dir * run * (i + 1)) / 6), Math.max(zLow + (dir * run * i) / 6, zLow + (dir * run * (i + 1)) / 6), "rock", { vis: false, shot: false });
  b.span(x - w / 2, x + w / 2, y0, y1, Math.min(zHigh, zHigh + dir * 1.6), Math.max(zHigh, zHigh + dir * 1.6), "rock", STEPS);
}
/** Four flights to and fro down the ledges, and the way back up as a line to walk along. */
function trail(b: MapBuilder, side: Side, z0: number): Trail {
  const x = FACES.map((f) => side * (CANYON.rim - f.inset - LEAN / 2 - TRAIL.width / 2)), path: Vec3[] = [], F = FACES;
  // Foot and head of each flight, from the rim down: they turn round at every ledge
  const at = [[11.4, 1.6], [4.8, 16.8], [15.2, 2], [2.6, 16.6]] as const;
  at.forEach(([foot, head], k) => flight(b, x[k]!, z0 + foot, z0 + head, F[k]!.y1, F[k]!.y0));
  for (let k = 3; k >= 0; k--) { const [foot, head] = at[k]!, dir = Math.sign(head - foot); path.push({ x: x[k]!, y: F[k]!.y1, z: z0 + foot - dir * 0.9 }, { x: x[k]!, y: F[k]!.y0, z: z0 + head + dir * 0.8 }); if (k) path.push({ x: x[k - 1]!, y: F[k]!.y0, z: z0 + head + dir * 0.8 }); }
  path.push({ x: side * (CANYON.rim + 2), y: 0, z: path.at(-1)!.z }); return { side, path };
}

// ---- What lies about at the bottom

/** Distance from x = 0 to the foot of the lowest face. */
const footAt = (side: Side, z: number): number => wallAt(side, z).at(-1)!.x - LEAN;
/** What has taken root, or come to rest, on the wider ledges. */
function ledges(b: MapBuilder, rnd: () => number): void {
  for (const s of [-1, 1] as const) for (let z = -b.map.bounds.z + 5; z < b.map.bounds.z - 5; z += 2.5 + rnd() * 3.5) {
    if (wander(s, z) < 0.6) continue; const w = wallAt(s, z), k = 1 + Math.floor(rnd() * 3), out = w[k - 1]!.x - LEAN, wide = out - w[k]!.x; if (wide < 2) continue;
    const y = w[k]!.y0 - 0.12, x = s * (out - 0.5 - rnd() * (wide - 1.6)), yaw = rnd() * 6, what = rnd();
    if (what < 0.3) { const size = 0.35 + rnd() * 0.6; b.map.props.push({ kind: "rock", x, y, z, size, yaw }); b.box(x, y, z, size * 1.75, size * 1.15, size * 1.45, "rock", { ...HIDDEN, yaw }); }
    else if (what < 0.38 && wide > 4) { b.map.props.push({ kind: "birch", x, y, z, size: 0.5 + rnd() * 0.3, yaw }); b.box(x, y, z, 0.35, 5, 0.35, "wood", HIDDEN); }
    else b.map.props.push({ kind: "bush", x, y, z, size: 0.45 + rnd() * 0.6, yaw });
  }
}
/** Seeds, items and boulders along the river, clear of the trails and the towers. */
function floorOf(b: MapBuilder, rnd: () => number): void {
  const Z = b.map.bounds.z, y = CANYON.floor;
  const clear = (x: number, z: number, r: number): boolean => LOOT.every(([, lx, lz]) => Math.hypot(lx - x, lz - z) > r + 1.8) && Math.abs(x) + r * 0.3 < footAt(x < 0 ? -1 : 1, z) && Math.abs(z - BRIDGE.z) > 9 && !TRAILS.some(([s, z0]) => x * s > 8.5 - r && z > z0 - 3 - r && z < z0 + TRAIL.length + 3 + r);
  const boulder = (x: number, z: number, size: number): void => { const yaw = rnd() * 3.14; b.map.props.push({ kind: "rock", x, y, z, size, yaw }); b.box(x, y - 0.1, z, size * 1.75, size * 1.15, size * 1.45, "rock", { ...HIDDEN, yaw }); };
  // Most of what comes down stays at the foot of the wall, in heaps: large blocks with small ones round them
  for (let i = 0; i < 26; i++) {
    const s = rnd() < 0.5 ? -1 : 1, z0 = (rnd() * 2 - 1) * (Z - 12); for (let j = 0, n = 2 + Math.floor(rnd() * 4); j < n; j++) { const z = z0 + (rnd() - 0.5) * 7, size = j ? 0.4 + rnd() * 0.7 : 1.2 + rnd() * 1.3, x = s * (footAt(s, z) - size * 0.35 - (j ? rnd() * 3 : 0)); if (clear(x, z, size) && Math.abs(x - riverAt(z)) > riverHalf(z)) boulder(x, z, size); }
  }
  for (let i = 0; i < 45; i++) { const x = (rnd() * 2 - 1) * 13, z = (rnd() * 2 - 1) * (Z - 8), size = 0.4 + rnd() * rnd() * 1.6; if (clear(x, z, size) && (size > 1 || Math.abs(x - riverAt(z)) > 2)) boulder(x, z, size); }
  for (let i = 0; i < 9; i++) boulder(-13.5 + i * 3.4, Z - 2.2 - (i % 2), 2.1 + rnd() * 0.8); // A rockfall closes the south end
  for (let i = 0; i < 130; i++) { const x = (rnd() * 2 - 1) * 13.4, z = (rnd() * 2 - 1) * (Z - 8), off = Math.abs(x - riverAt(z)); if (!clear(x, z, 0.8) || off < riverHalf(z) + 0.8) continue; if (i % 9 === 0 && off > riverHalf(z) + 2.5) { b.map.props.push({ kind: "birch", x, y, z, size: 0.7 + rnd() * 0.4, yaw: rnd() * 6 }); b.box(x, y, z, 0.4, 6, 0.4, "wood", HIDDEN); } else b.map.props.push({ kind: "bush", x, y, z, size: 0.5 + rnd() * 0.6, yaw: rnd() * 6 }); }
}
const LOOT = [["sniper", -9.5, -118], ["med", 9.5, -100], ["armor", -10, -16], ["launcher", 10, 14], ["med", -9.5, 34], ["minigun", 9.5, 92], ["armor", -9, 120], ["rifle", 8.5, -30]] as const;

/** Everything of the canyon except the bridge, for a map whose halves already lie `CANYON.half` from the middle. */
export function canyon(b: MapBuilder, rnd: () => number): void {
  rock(b); b.map.canyon = { trails: TRAILS.map(([s, z0]) => trail(b, s, z0)) };
  for (const [kind, x, z] of LOOT) { b.map.props = b.map.props.filter((p) => Math.hypot(p.x - x, p.z - z) > 3); b.item(kind, x, z, CANYON.floor); }
  floorOf(b, rnd); ledges(b, rnd);
}
