import { mulberry } from "../math";
import type { MapBuilder } from "./builder";
import { counter, fridge, picture, plant } from "./furniture";
import { crate, shelf } from "./props";
import { cover, floor, railing, rungs } from "./shapes";

/*
 * Five places off the beaten track: a roadside diner, a glasshouse gone wild, a graveyard, a hedge maze and a
 * walk through the treetops. Like the landmarks, all positions are relative to the middle.
 */
const E = Math.PI / 2, W = -Math.PI / 2;
const CHROME = 0xb9c0c2, CHERRY = 0xa8322c, CREAM = 0xe9e0c8, MOSS = 0x7e8a72, STONE = 0xb9b5a6, PLANK = 0x8d7150, HEDGE = 0x6f8f4e;
/** How thick raised decks are. */
const DECK = 0.35;
const DECO = { move: false, shot: false } as const, FINE = { ...DECO, fine: true } as const;

/** Mel's: booths along the windows, a counter with stools, a kitchen behind it and a sign you can read from the road. 10 x 18 m, front to the west. */
export function diner(b: MapBuilder, x: number, z: number): void {
  const X0 = x - 5, X1 = x + 5, Z0 = z - 9, Z1 = z + 9, H = 3.3, T = 0.25, P = { tint: CREAM }, pane = (o: number) => ({ at: z + o, w: 2.6, y: 0.95, h: 1.4 });
  b.wallZ(Z0 + T, Z1 - T, X0 + T / 2, 0, H, T, "plaster", [pane(-6.4), pane(-3.2), { at: z, w: 1.8, h: 2.4 }, pane(3.2), pane(6.4)], P);
  b.wallZ(Z0 + T, Z1 - T, X1 - T / 2, 0, H, T, "plaster", [{ at: z - 5.4, w: 1.4, h: 2.3 }, { at: z + 2.5, w: 1.6, y: 1.2, h: 1 }], P);
  b.wallX(X0, X1, Z0 + T / 2, 0, H, T, "plaster", [{ at: x - 2.2, w: 2.2, y: 0.95, h: 1.4 }], P); b.wallX(X0, X1, Z1 - T / 2, 0, H, T, "plaster", [{ at: x - 1.6, w: 1.6, h: 2.4 }], P);
  // Chrome and cherry stripes right round, a flat roof you can fight from
  for (const [y, h, t] of [[0.62, 0.1, CHROME], [0.76, 0.1, CHERRY], [2.62, 0.1, CHROME], [2.78, 0.34, CHERRY]] as const) for (const s of [-1, 1]) { b.span(X0 - 0.03, X1 + 0.03, y, y + h, s < 0 ? Z0 - 0.03 : Z1, s < 0 ? Z0 : Z1 + 0.03, "metal", { ...DECO, tint: t, vis: y > 2 }); if (y > 2) b.span(s < 0 ? X0 - 0.03 : X1, s < 0 ? X0 : X1 + 0.03, y, y + h, Z0, Z1, "metal", { ...DECO, tint: t }); }
  floor(b, [X0 - 0.4, X1 + 0.4, Z0 - 0.4, Z1 + 0.4], H + 0.22, null, "concrete", 0x9a978c); for (const s of [-1, 1]) { b.wallX(X0 - 0.4, X1 + 0.4, z + s * 9.3, H + 0.22, 0.6, 0.2, "metal", [], { tint: CHROME }); b.wallZ(Z0 - 0.2, Z1 + 0.2, x + s * 5.3, H + 0.22, 0.6, 0.2, "metal", s > 0 ? [{ at: z - 7.6, w: 1.4, h: 0.6 }] : [], { tint: CHROME }); }
  rungs(b, X1 + 0.45, z - 7.6, 0, H + 0.22, 1, 0); b.box(x + 2.6, H + 0.22, z + 3, 1.6, 1, 1.6, "metal", { tint: 0x8c9296 }); b.item("launcher", x - 2, z + 5, H + 0.22); b.item("armor", x - 1.5, z - 5, H + 0.22);
  cover(b, [X0 + T, X1 - T, Z0 + T, Z1 - T], H - 0.016, null, "plaster", 0xf1eee6);
  // Checkerboard floor
  cover(b, [X0 + T, X1 - T, Z0 + T, Z1 - T], 0, null, "plaster", 0xe4ddcb); for (let i = 0; i < 6; i++) for (let j = 0; j < 17; j++) if ((i + j) % 2) b.box(X0 + 0.8 + i, 0.014, Z0 + 1 + j, 1, 0.004, 1, "plaster", { ...FINE, tint: 0x3a3d40 });
  // Booths: a red bench on either side of each table
  for (const o of [-7.2, -4.6, 3, 5.6]) {
    for (const s of [-1, 1]) { const e = z + o + s * 0.86; b.box(X0 + 1, 0, e, 1.45, 0.46, 0.5, "sandbag", { tint: CHERRY }); b.box(X0 + 1, 0.46, e + s * 0.2, 1.45, 0.62, 0.12, "sandbag", { tint: CHERRY }); }
    b.box(X0 + 0.95, 0.72, z + o, 1.3, 0.05, 0.75, "plaster", { tint: 0xf2eee2 }); b.box(X0 + 0.95, 0, z + o, 0.12, 0.72, 0.12, "metal", { tint: CHROME }); b.box(X0 + 0.5, 0.77, z + o, 0.1, 0.18, 0.1, "plaster", { ...FINE, tint: CHERRY }); b.box(X0 + 0.62, 0.77, z + o + 0.1, 0.07, 0.15, 0.07, "plaster", { ...FINE, tint: 0xd9b23c }); b.box(X0 + 1.2, 0.77, z + o - 0.12, 0.26, 0.02, 0.26, "plaster", { ...FINE, tint: 0xffffff });
  }
  // Counter, stools, and the wall of the kitchen behind
  b.span(x + 0.5, x + 1.1, 0, 1, z - 6, z + 5, "wood", { tint: CREAM }); b.span(x + 0.4, x + 1.2, 1, 1.06, z - 6.1, z + 5.1, "metal", { tint: CHROME }); b.span(x + 0.47, x + 0.5, 0.3, 0.6, z - 6, z + 5, "plaster", { ...FINE, tint: CHERRY });
  for (let i = 0; i < 8; i++) { const e = z - 5.2 + i * 1.35; b.cyl(x - 0.15, 0.35, e, 0.05, 0.7, "y", "metal", CHROME); b.cyl(x - 0.15, 0.74, e, 0.2, 0.09, "y", "sandbag", CHERRY); b.box(x - 0.15, 0, e, 0.3, 0.78, 0.3, "metal", { vis: false, shot: false }); }
  for (const [o, t] of [[-3, 0xb8c4c0], [1.4, CHERRY], [3.6, 0xb8c4c0]] as const) { b.box(x + 0.8, 1.06, z + o, 0.35, 0.32, 0.4, "metal", { ...DECO, tint: t }); b.box(x + 0.75, 1.06, z + o + 0.7, 0.24, 0.02, 0.24, "plaster", { ...FINE, tint: 0xffffff }); }
  b.wallZ(Z0 + T, Z1 - T, x + 2.5, 0, H, 0.14, "plaster", [{ at: z - 7.4, w: 1.3, h: 2.3 }, { at: z - 1, w: 3, y: 1.05, h: 0.9 }, { at: z + 7.2, w: 1.3, h: 2.3 }], { tint: 0xd5dcd4 });
  counter(b, X1 - T, z - 1.6, W, 4.8, 0, 2); fridge(b, X1 - T, z + 4.4, W); fridge(b, X1 - T, z + 5.2, W); shelf(b, x + 3.2, X1 - T - 0.1, Z1 - T - 0.6, Z1 - T - 0.1, 0, 2);
  // A jukebox, and pictures of better days
  b.box(x + 1.7, 0, Z1 - 0.6, 0.9, 1.3, 0.6, "wood", { tint: 0x7a4426 }); b.box(x + 1.7, 0.5, Z1 - 0.92, 0.7, 0.6, 0.04, "lamp", { ...DECO, tint: 0xffb45a }); picture(b, x + 2.43, z + 3.4, W, 0.9, 0, 1); picture(b, x + 2.43, z - 4.4, W, 0.9, 0, 3);
  for (const o of [-6, -2, 2, 6]) { b.lamp(x - 2.4, H, z + o, "z"); } b.lamp(x + 3.7, H, z - 4, "z"); b.lamp(x + 3.7, H, z + 3, "z");
  b.item("med", x - 1.4, z - 6.6); b.item("shotgun", x + 1.8, z - 0.4); b.item("revolver", x - 1.4, z + 2.4); b.item("med", x + 3.4, z + 1.2);
  // The sign: a mast by the road
  b.box(X0 - 2.2, 0, z - 6, 0.3, 7.4, 0.3, "metal", { tint: CHROME }); b.box(X0 - 2.2, 5, z - 6, 0.34, 1.9, 5, "metal", { tint: 0x2c3a40 }); for (const s of [-1, 1]) b.sign("diner", X0 - 2.2 + s * 0.18, 5.95, z - 6, 4.8, 1.7, s < 0 ? W : E);
  for (const o of [-3.4, 3.4]) plant(b, X0 - 0.5, z + o * 0.4, W);
}

/** The palm house: no glass left, and nobody to hold the plants back. A gangway runs over the middle. 24 x 11 m, doors at both ends and to the south. */
export function glasshouse(b: MapBuilder, x: number, z: number): void {
  const X0 = x - 12, X1 = x + 12, Z0 = z - 5.5, Z1 = z + 5.5, EAVES = 3.3, RIDGE = 6, FRAME = { ...DECO, tint: 0xd8dcd2 }, IRON = { tint: 0xd8dcd2 }, G = 2.8, R = mulberry(61);
  b.wallX(X0, X1, Z0 + 0.15, 0, 0.9, 0.3, "brick", [], { tint: 0xc08a72 }); b.wallX(X0, X1, Z1 - 0.15, 0, 0.9, 0.3, "brick", [{ at: x + 4, w: 1.8, h: 0.9 }], { tint: 0xc08a72 }); for (const e of [X0 + 0.15, X1 - 0.15]) b.wallZ(Z0 + 0.3, Z1 - 0.3, e, 0, 0.9, 0.3, "brick", [{ at: z, w: 2, h: 0.9 }], { tint: 0xc08a72 });
  for (let i = 0; i <= 8; i++) {
    const px = X0 + 0.1 + (i * 23.8) / 8, run = 5.4, rise = RIDGE - EAVES, a = Math.atan2(rise, run); for (const s of [-1, 1]) { b.box(px, 0.9, z + s * 5.35, 0.1, EAVES - 0.9, 0.1, "metal", IRON); b.box(px, (EAVES + RIDGE) / 2 - 0.04, z + s * run / 2, 0.08, 0.08, Math.hypot(run, rise), "metal", { ...FRAME, pitch: s * a }); }
  }
  for (const s of [-1, 1]) { b.span(X0, X1, EAVES, EAVES + 0.1, z + s * 5.35 - 0.05, z + s * 5.35 + 0.05, "metal", IRON); b.span(X0, X1, 2.1, 2.15, z + s * 5.35 - 0.03, z + s * 5.35 + 0.03, "metal", FRAME); const k = (EAVES + RIDGE) / 2; b.span(X0, X1, k, k + 0.06, z + s * 2.7 - 0.03, z + s * 2.7 + 0.03, "metal", FRAME); b.box(s < 0 ? X0 + 0.1 : X1 - 0.1, 2.5, z, 0.1, 0.1, 2.2, "metal", FRAME); for (const e of [-1.05, 1.05]) b.box(s < 0 ? X0 + 0.1 : X1 - 0.1, 0.9, z + e, 0.1, 4.4, 0.1, "metal", IRON); }
  b.span(X0, X1, RIDGE, RIDGE + 0.12, z - 0.06, z + 0.06, "metal", FRAME); b.span(X0 + 0.3, X1 - 0.3, 0, 0.012, Z0 + 0.3, Z1 - 0.3, "concrete", { ...DECO, tint: MOSS });
  // Raised beds, bursting
  for (const s of [-1, 1]) for (const [e, l] of [[-7, 7], [1, 6], [8.2, 5]] as const) {
    b.box(x + e, 0, z + s * 3.1, l, 0.55, 1.7, "wood", { tint: 0x7a5f42 }); b.box(x + e, 0.55, z + s * 3.1, l - 0.2, 0.03, 1.5, "dirt", { ...DECO, tint: 0x5a4a38 });
    for (let i = 0; i < l; i++) b.map.props.push({ kind: "bush", x: x + e - l / 2 + 0.6 + i * 0.98, y: 0.5, z: z + s * 3.1 + (R() - 0.5) * 0.6, size: 0.65 + R() * 0.7, yaw: R() * 6 });
  }
  // Gangway, its stairs, and a palm that went through the roof
  b.stairsX(x - 9.4, x - 5.4, z - 0.6, z + 0.6, 0, G, "metal", 0x62686a); b.span(x - 5.4, x + 9.5, G - DECK, G, z - 0.7, z + 0.7, "metal", { tint: 0x62686a }); for (const s of [-1, 1]) railing(b, x - 5.4, z + s * 0.7, x + 9.5, z + s * 0.7, G); railing(b, x + 9.5, z - 0.7, x + 9.5, z + 0.7, G); for (const e of [-3, 2.4, 9.3]) for (const s of [-0.6, 0.6]) b.box(x + e, 0, z + s, 0.08, G - 0.12, 0.08, "metal", IRON);
  b.map.props.push({ kind: "oak", x: x + 11, y: 0, z: z + 3.1, size: 0.9, yaw: 1 }); b.box(x + 11, 0, z + 3.1, 0.4, 5, 0.4, "wood", { vis: false }); crate(b, x + 11, z - 4.6, 0.8, 0.2); b.lamp(x - 2, G - DECK, z); b.lamp(x + 5, G - DECK, z);
  b.item("bow", x + 7.5, z, G); b.item("armor", x - 3, z, G); b.item("med", x - 3, z + 1.5); b.item("marksman", x + 6.4, z - 1.6);
}

/** The old graveyard: a low wall, leaning stones, two yews and a mausoleum nobody locked. 20 x 16 m, gates to the south and west. */
export function graveyard(b: MapBuilder, x: number, z: number): void {
  const R = mulberry(13), WALL = { tint: STONE };
  for (const s of [-1, 1]) { b.wallX(x - 10, x + 10, z + s * 8, 0, 1, 0.4, "rock", s > 0 ? [{ at: x - 2, w: 2.4, h: 1 }] : [], WALL); b.wallZ(z - 7.8, z + 7.8, x + s * 10, 0, 1, 0.4, "rock", s < 0 ? [{ at: z + 1, w: 2.4, h: 1 }] : [], WALL); }
  for (const [px, pz] of [[x - 3.4, z + 8], [x - 0.6, z + 8], [x - 10, z - 0.4], [x - 10, z + 2.4]] as const) { b.box(px, 0, pz, 0.5, 2, 0.5, "rock", WALL); b.box(px, 2, pz, 0.62, 0.14, 0.62, "concrete", WALL); }
  b.span(x - 2.9, x - 1.1, 0, 0.014, z - 3, z + 8, "dirt", { ...DECO, tint: 0xc9bda2 }); b.span(x - 10, x - 2.9, 0, 0.012, z + 0.3, z + 1.7, "dirt", { ...DECO, tint: 0xc9bda2 });
  const stone = (sx: number, sz: number, i: number): void => {
    const o = { tint: [STONE, 0xa7a698, 0xc6c1ae][i % 3]!, yaw: (R() - 0.5) * 0.3, pitch: (R() - 0.5) * 0.2 }, h = 0.8 + R() * 0.45;
    if (i % 4 === 1) { b.box(sx, 0, sz, 0.18, h + 0.5, 0.18, "concrete", o); b.box(sx, h, sz, 0.72, 0.17, 0.17, "concrete", o); } else { b.box(sx, -0.1, sz, 0.75, h, 0.17, "concrete", o); if (i % 4 === 2) b.box(sx, h - 0.1, sz, 0.5, 0.16, 0.17, "concrete", o); }
    b.box(sx, 0, sz + 1, 0.85, 0.09, 1.7, "dirt", { move: false, tint: 0x9a8a6c });
  };
  let i = 0; for (const sz of [-6.4, -2.9, 3.4]) for (const sx of [-8.4, -6.5, -4.6]) stone(x + sx, z + sz, i++); for (const sx of [1.2, 3.2, 5.2, 7.2]) stone(x + sx, z + 4.6, i++); for (const sx of [0.6, 2.6]) stone(x + sx, z - 6.4, i++);
  // Mausoleum: two tombs behind a doorway to the west, and a roof with a cross on it
  const mx = x + 6.4, mz = z - 1.6, M = { tint: 0xc9c5b6 }; b.wallX(mx - 3, mx + 3, mz - 2.6, 0, 3.2, 0.35, "concrete", [{ at: mx, w: 0.7, y: 1.7, h: 0.9 }], M); b.wallX(mx - 3, mx + 3, mz + 2.6, 0, 3.2, 0.35, "concrete", [{ at: mx, w: 0.7, y: 1.7, h: 0.9 }], M); b.wallZ(mz - 2.43, mz + 2.43, mx + 2.83, 0, 3.2, 0.35, "concrete", [], M); b.wallZ(mz - 2.43, mz + 2.43, mx - 2.83, 0, 3.2, 0.35, "concrete", [{ at: mz, w: 1.5, h: 2.4 }], M);
  for (const s of [-1, 1]) { b.box(mx - 3.3, 0, mz + s * 1.3, 0.4, 3.2, 0.4, "concrete", M); b.box(mx, 0, mz + s * 1.55, 2.2, 0.8, 0.95, "rock", { tint: 0xc6c1b2 }); b.box(mx, 0.8, mz + s * 1.55, 2.35, 0.14, 1.08, "concrete", { tint: 0xd5d0c0 }); }
  b.span(mx - 3.8, mx + 3.3, 3.2, 3.45, mz - 3, mz + 3, "concrete", M); b.span(mx - 3.3, mx + 2.8, 3.45, 3.75, mz - 2.3, mz + 2.3, "concrete", M); b.box(mx - 3, 3.75, mz, 0.16, 1.2, 0.16, "concrete", M); b.box(mx - 3, 4.4, mz, 0.16, 0.16, 0.75, "concrete", M); b.lamp(mx, 3.2, mz);
  cover(b, [mx - 2.6, mx + 2.6, mz - 2.4, mz + 2.4], 0, null, "concrete", 0x9b978a); b.item("minigun", mx + 1.8, mz); b.item("armor", mx - 1.4, mz);
  // An obelisk where the paths meet, and the yews
  b.box(x - 2, 0, z - 4, 1.5, 0.4, 1.5, "concrete", M); b.box(x - 2, 0.4, z - 4, 0.8, 3.2, 0.8, "concrete", M); b.box(x - 2, 3.6, z - 4, 0.5, 0.4, 0.5, "concrete", M);
  for (const [tx, tz, s] of [[x - 8.6, z + 6.4, 0.95], [x + 8.4, z + 6.6, 0.85]] as const) { b.map.props.push({ kind: "oak", x: tx, y: 0, z: tz, size: s, yaw: R() * 6 }); b.box(tx, 0, tz, 0.44, 5, 0.44, "wood", { vis: false }); }
  b.item("med", x - 6, z + 1); b.item("tomahawk", x + 3.2, z + 1.8);
}

const CELL = 2.4, TALL = 2.3;
/** A hedge maze of 15 x 5 cells with a clearing in the middle worth finding. Too tall to look over; every part can be reached. 36 x 12 m. */
export function maze(b: MapBuilder, x: number, z: number): void {
  const NX = 15, NZ = 5, R = mulberry(404), x0 = x - (NX * CELL) / 2, z0 = z - (NZ * CELL) / 2;
  // Walls between cells: v[i][j] stands west of cell (i, j), h[i][j] north of it
  const v = Array.from({ length: NX + 1 }, () => Array<boolean>(NZ).fill(true)), h = Array.from({ length: NX }, () => Array<boolean>(NZ + 1).fill(true)), seen = new Set<number>(), way: [number, number][] = [[0, 0]]; seen.add(0);
  const open = (i: number, j: number, di: number, dj: number): void => { if (di) v[di > 0 ? i + 1 : i]![j] = false; else h[i]![dj > 0 ? j + 1 : j] = false; };
  while (way.length) {
    const [i, j] = way[way.length - 1]!, next = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).filter(([a, c]) => i + a >= 0 && i + a < NX && j + c >= 0 && j + c < NZ && !seen.has((i + a) * NZ + j + c));
    if (!next.length) { way.pop(); continue; } const [a, c] = next[Math.floor(R() * next.length)]!; open(i, j, a, c); seen.add((i + a) * NZ + j + c); way.push([i + a, j + c]);
  }
  for (let k = 0; k < 16; k++) { const i = 1 + Math.floor(R() * (NX - 2)), j = 1 + Math.floor(R() * (NZ - 2)); if (R() < 0.5) open(i, j, 1, 0); else open(i, j, 0, 1); } // Loops, so nobody is ever cornered for good
  for (let i = 6; i <= 8; i++) for (let j = 1; j <= 3; j++) { if (i < 8) open(i, j, 1, 0); if (j < 3) open(i, j, 0, 1); }
  v[0]![2] = v[NX]![2] = false; for (const i of [3, 11]) h[i]![0] = false; h[7]![NZ] = false; // Five ways in
  const T = 0.7, hedge = (a: number, c: number, e: number, f: number): void => { b.span(a, c, 0, TALL, e, f, "grass", { tint: HEDGE }); const long = c - a > f - e, l = Math.max(c - a, f - e); for (let o = 0.9; o < l; o += 2.4) b.map.props.push({ kind: "bush", x: long ? a + o : (a + c) / 2, y: TALL - 0.35, z: long ? (e + f) / 2 : e + o, size: 0.62 + R() * 0.25, yaw: R() * 6 }); };
  for (let j = 0; j <= NZ; j++) for (let i = 0; i < NX; i++) { if (!h[i]![j]) continue; let e = i; while (e + 1 < NX && h[e + 1]![j]) e++; hedge(x0 + i * CELL - T / 2, x0 + (e + 1) * CELL + T / 2, z0 + j * CELL - T / 2, z0 + j * CELL + T / 2); i = e; }
  for (let i = 0; i <= NX; i++) for (let j = 0; j < NZ; j++) { if (!v[i]![j]) continue; let e = j; while (e + 1 < NZ && v[i]![e + 1]) e++; hedge(x0 + i * CELL - T / 2, x0 + i * CELL + T / 2, z0 + j * CELL + T / 2, z0 + (e + 1) * CELL - T / 2); j = e; }
  // The clearing: a dry fountain, two benches and what people come for
  b.span(x - 3.2, x + 3.2, 0, 0.014, z - 3.2, z + 3.2, "concrete", { ...DECO, tint: 0xc9c1ab }); b.drum(x, 0, z, 1.05, 0.5, "concrete", 0xc6bfae); b.cyl(x, 0.52, z, 0.86, 0.04, "y", "grass", 0x5f7350); b.drum(x, 0.5, z, 0.22, 1.1, "concrete", 0xc6bfae); b.cyl(x, 1.65, z, 0.55, 0.14, "y", "concrete", 0xc6bfae);
  for (const s of [-1, 1]) b.box(x, 0, z + s * 2.75, 1.7, 0.45, 0.42, "rock", { tint: STONE }); b.item("minigun", x - 2, z); b.item("armor", x + 2, z); b.item("sniper", x + 2, z - 2); b.item("med", x0 + CELL * 1.5, z0 + CELL * 0.5); b.item("smg", x0 + CELL * 12.5, z0 + CELL * 3.5);
}

/** Four lookouts in the pines with plank bridges between them, 4.6 m up. Stairs at the west end, a ladder at the east. */
export function treewalk(b: MapBuilder, x: number, z: number): void {
  const Y = 4.6, HALF = 2, AT = [-27, -9, 9, 27] as const, B = { tint: PLANK };
  AT.forEach((o, i) => {
    const px = x + o; b.cyl(px, 6.5, z, 0.42, 13, "y", "wood", 0x6a4a34); b.box(px, 0, z, 0.72, 13, 0.72, "wood", { vis: false }); b.map.props.push({ kind: "oak", x: px, y: 3.6, z, size: 1.35, yaw: i * 1.7 });
    b.span(px - HALF, px + HALF, Y - DECK, Y, z - HALF, z + HALF, "wood", B); for (const s of [-1, 1]) { b.box(px, Y - DECK - 0.28, z + s * 1.2, 2 * HALF, 0.28, 0.2, "wood", { tint: 0x6d563a }); for (const e of [-1, 1]) b.box(px + e * 1.8, 0, z + s * 1.8, 0.18, Y - 0.14, 0.18, "wood", { tint: 0x6d563a }); railing(b, px - HALF, z + s * HALF, px + HALF, z + s * HALF, Y, 0x7a5f42); }
    // A roof on every other one
    if (i % 2) { for (const s of [-1, 1]) for (const e of [-1, 1]) b.box(px + e * 1.85, Y, z + s * 1.85, 0.12, 2.4, 0.12, "wood", { tint: 0x6d563a }); for (const s of [-1, 1]) b.box(px, Y + 2.7, z + s * 1.15, 4.6, 0.1, 2.5, "wood", { tint: 0x5f4a3a, pitch: s * 0.3 }); b.lamp(px + 1, Y + 2.4, z); }
    // Railings at the ends, open where a bridge, the stairs or the ladder arrives
    for (const s of [-1, 1]) for (const e of [-1, 1]) railing(b, px + s * HALF, z + e * HALF, px + s * HALF, z + e * 0.65, Y, 0x7a5f42);
    if (i === AT.length - 1) return; const from = px + HALF, to = x + AT[i + 1]! - HALF;
    b.span(from, to, Y - 0.1, Y, z - 0.6, z + 0.6, "wood", { vis: false }); for (let p = from + 0.18; p < to; p += 0.42) b.box(p, Y - 0.08 - 0.02 * Math.abs(Math.sin(p * 3)), z, 0.34, 0.06, 1.2, "wood", { ...DECO, tint: Math.round(p * 7) % 3 ? PLANK : 0x7a6044 }); for (const s of [-1, 1]) { b.box((from + to) / 2, Y - 0.16, z + s * 0.5, to - from, 0.1, 0.08, "wood", { ...DECO, tint: 0x5a4030 }); railing(b, from, z + s * 0.65, to, z + s * 0.65, Y, 0x5a4a34); }
  });
  b.stairsX(x + AT[0] - HALF - 6.6, x + AT[0] - HALF, z - 0.6, z + 0.6, 0, Y, "wood", PLANK); rungs(b, x + AT[3] + HALF + 0.05, z, 0, Y, 1, 0);
  b.item("med", x + AT[0], z + 1.4, Y); b.item("sniper", x + AT[1] + 1.2, z + 1.2, Y); b.item("bow", x + AT[2], z - 1.4, Y); b.item("armor", x + AT[3], z + 1.4, Y);
}
