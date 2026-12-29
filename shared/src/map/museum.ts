import type { MapBuilder, Opening } from "./builder";
import { armour, column, glazing, vitrine, whale } from "./exhibits";
import { bench, bookcase, counter, dining, fridge, gondola, lockers, mapTable, picture, plant, rug, sofa, till, workplace } from "./furniture";
import { cover, floor, railing } from "./shapes";

const W = -Math.PI / 2, E = Math.PI / 2, S = 0, N = Math.PI, STONE = 0xe6dfd0, HX = 12, HZ = 9, T = 0.35;
/** Height of the plinth, of each storey, and of the roof above the upper floor. */
const P = 0.6, F = 4, U = P + F, TOP = U + 3.8;

/** The Natural History Museum: a columned front to the north, a whale under a glass roof, four galleries. 24 x 18 m. */
export function museum(b: MapBuilder, x: number, z: number): void { shell(b, x, z); portico(b, x, z); atrium(b, x, z); galleries(b, x, z); upstairs(b, x, z); }

function shell(b: MapBuilder, x: number, z: number): void {
  const o = { tint: STONE }, x0 = x - HX, x1 = x + HX, z0 = z - HZ, z1 = z + HZ, tall = (at: number): Opening => ({ at, w: 1.4, y: 1, h: 2.2 });
  b.span(x0 - 0.3, x1 + 0.3, 0, P, z0 - 0.3, z1 + 0.3, "marble", { tint: 0xbdb7a8 }); b.stairsX(x1 + 1.7, x1 + 0.3, z + 4, z + 6.4, 0, P, "marble", 0xbdb7a8);
  const front = [-9.7, -6.9, 6.9, 9.7].map((k) => tall(x + k)), back = [-9.7, -6.9, 6.9, 9.7].map((k) => tall(x + k)), side = [-6, -2, 1.6].map((k) => tall(z + k));
  b.wallX(x0, x1, z0 + T / 2, P, F, T, "marble", [...front, { at: x, w: 3, h: 3.2 }], o); b.wallX(x0, x1, z1 - T / 2, P, F, T, "marble", [...back, { at: x + 3.4, w: 1.6, h: 2.5 }], o); b.stairsZ(z1 + 1.7, z1 + 0.3, x + 2.4, x + 4.4, 0, P, "marble", 0xbdb7a8);
  b.wallZ(z0 + T, z1 - T, x0 + T / 2, P, F, T, "marble", [...side, tall(z + 5.2)], o); b.wallZ(z0 + T, z1 - T, x1 - T / 2, P, F, T, "marble", [...side, { at: z + 5.2, w: 1.6, h: 2.5 }], o);
  const high = (at: number): Opening => ({ at, w: 1.4, y: 0.95, h: 1.7 });
  for (const [s, n] of [[z0 + T / 2, 1], [z1 - T / 2, 0]] as const) b.wallX(x0, x1, s, U, 3.8, T, "marble", [-9.7, -6.9, ...(n ? [] : [-2.6, 2.6]), 6.9, 9.7].map((k) => high(x + k)), o); for (const s of [x0 + T / 2, x1 - T / 2]) b.wallZ(z0 + T, z1 - T, s, U, 3.8, T, "marble", [-6, -2, 2, 6].map((k) => high(z + k)), o);
  // Roof with its glass over the atrium, cornice and parapet
  floor(b, [x0, x1, z0, z1], TOP + 0.22, [x - 4, x + 4, z - 7, z + 5], "concrete", 0xa9a698); glazing(b, x - 4, x + 4, z - 7, z + 5, TOP + 0.12, 2);
  for (const [y, k, h] of [[U - 0.18, 0.14, 0.3], [TOP - 0.05, 0.34, 0.34]] as const) { for (const s of [z0 - k / 2, z1 + k / 2]) b.box(x, y, s, 2 * HX + 2 * k, h, k, "marble", { ...o, move: false }); for (const s of [x0 - k / 2, x1 + k / 2]) b.box(s, y, z, k, h, 2 * HZ, "marble", { ...o, move: false }); }
  for (const s of [z0 + 0.12, z1 - 0.12]) b.wallX(x0, x1, s, TOP + 0.22, 0.8, 0.24, "marble", [], o); for (const s of [x0 + 0.12, x1 - 0.12]) b.wallZ(z0 + 0.24, z1 - 0.24, s, TOP + 0.22, 0.8, 0.24, "marble", [], o);
}

function portico(b: MapBuilder, x: number, z: number): void {
  const o = { tint: STONE }, f = z - HZ, c = f - 2.7, H = 6.6, half = 8; b.span(x - half, x + half, 0, P, f - 3.4, f - 0.3, "marble", { tint: 0xbdb7a8 }); b.stairsZ(f - 5, f - 3.4, x - half, x + half, 0, P, "marble", 0xbdb7a8);
  for (const k of [-7, -4.4, -1.9, 1.9, 4.4, 7]) column(b, x + k, c, P, H, 0.42, STONE);
  b.span(x - half, x + half, P + H, P + H + 0.9, c - 0.6, f, "marble", o); b.span(x - half - 0.2, x + half + 0.2, P + H + 0.9, P + H + 1.1, c - 0.8, f, "marble", { ...o, move: false }); b.sign("museum", x, P + H + 0.45, c - 0.62, 6.6, 0.8, N);
  const y = P + H + 1.1, rise = 2.1, n = 7, ang = Math.atan2(rise, half + 0.2); for (let i = 0; i < n; i++) { const w = half * (1 - (i + 0.5) / n); b.span(x - w, x + w, y + (rise * i) / n, y + (rise * (i + 1)) / n, c - 0.35, c - 0.05, "marble", o); }
  for (const s of [-1, 1]) b.box(x + s * (half + 0.2) / 2, y + rise / 2 - 0.02, (c + f) / 2 - 0.3, 3.8, 0.2, Math.hypot(rise, half + 0.2) + 0.1, "marble", { ...o, yaw: Math.PI / 2, pitch: -s * ang });
  b.cyl(x, y + 0.75, c - 0.38, 0.5, 0.1, "z", "metal", 0x8a6a3c); for (const k of [-3.2, 3.2]) b.lamp(x + k, P + H, c + 1.2);
  for (const s of [-1, 1]) { b.box(x + s * 9.2, 0, f - 2.4, 1.5, 1.3, 2.2, "marble", o); b.box(x + s * 9.2, 1.3, f - 2.2, 0.8, 0.7, 1.6, "marble", { tint: 0xb9b3a2 }); b.box(x + s * 9.2, 1.75, f - 3, 0.62, 0.72, 0.6, "marble", { tint: 0xb9b3a2, yaw: 0.05 }); b.box(x + s * 9.2, 1.3, f - 3.2, 0.66, 0.2, 0.7, "marble", { tint: 0xb9b3a2 }); } // Lions, worn by weather
}

function atrium(b: MapBuilder, x: number, z: number): void {
  const pale = 0xd8cbb8, door = (at: number): Opening => ({ at, w: 2, h: 2.8 });
  cover(b, [x - 5, x + 5, z - 8.65, z + 8.65], P, null, "marble", 0xf0ece2); for (const s of [-1, 1]) b.span(x + s * 4.2 - 0.18, x + s * 4.2 + 0.18, P + 0.014, P + 0.02, z - 8.2, z + 8.2, "marble", { move: false, shot: false, fine: true, tint: 0x4a4e52 });
  for (const s of [-1, 1]) b.wallZ(z - 8.65, z + 8.65, x + s * 5.12, P, F - 0.22, 0.24, "plaster", [door(z - 4.6), door(z + 2.6)], { tint: pale });
  b.stairsZ(z - 0.2, z + 5.6, x - 1.5, x + 1.5, P, F, "marble", 0xe8e2d4); for (const s of [-1, 1]) { b.box(x + s * 1.62, P, z - 0.3, 0.3, 1.2, 0.3, "marble", { tint: STONE }); b.cyl(x + s * 1.62, P + 1.36, z - 0.3, 0.16, 0.3, "y", "lamp", 0xffffff); }
  whale(b, x, z - 2.4, U + 1.5, TOP);
  till(b, x - 3.2, z - 7.6, E, P); bench(b, x + 4.9, z - 1, W, 3, P, 0x5a3a34); bench(b, x - 4.9, z - 1, E, 3, P, 0x5a3a34); plant(b, x + 4.4, z - 8, S, P); plant(b, x - 4.4, z + 8, S, P);
  // A globe two metres across, in the middle of the floor
  b.box(x, P, z - 3.6, 1.1, 0.4, 1.1, "wood", { tint: 0x4a3428 }); for (const [w, h, y] of [[0.7, 0.14, 0], [1.05, 0.18, 0.14], [1.25, 0.46, 0.32], [1.05, 0.18, 0.78], [0.7, 0.14, 0.96]] as const) b.cyl(x, P + 0.5 + y + h / 2, z - 3.6, w / 2, h, "y", "marble", 0x5f8a9c); b.box(x, P + 0.4, z - 3.6, 0.9, 1.2, 0.9, "metal", { vis: false });
  lockers(b, x - 1, z + 8.6, N, 4, P); for (const k of [-3.2, 3.2]) { b.lamp(x + k, U - 0.22, z + 7.2); b.lamp(x + k, U - 0.4, z - 7.6); } b.item("med", x + 2.8, z - 6.4, P); b.item("shotgun", x + 3.4, z + 6.6, P);
}

function galleries(b: MapBuilder, x: number, z: number): void {
  const sand = 0xd8c08e; for (const s of [-1, 1]) for (const k of [-6, -1, 4]) b.lamp(x + s * 8.4, U - 0.22, z + k);
  // West: the Nile. Two sarcophagi, an obelisk, painted walls
  cover(b, [x - 11.65, x - 5.24, z - 8.65, z + 8.65], P, null, "marble", sand); for (const k of [-6, -1]) { b.box(x - 8.6, P, z + k, 1.1, 0.5, 2.5, "marble", { tint: 0xb59a68 }); b.box(x - 8.6, P + 0.5, z + k, 0.8, 0.4, 2.1, "wood", { tint: 0xd0a040 }); b.box(x - 8.6, P + 0.9, z + k - 0.7, 0.46, 0.14, 0.5, "wood", { tint: 0xe8c878, move: false }); for (let i = 0; i < 4; i++) b.box(x - 8.6, P + 0.9, z + k - 0.2 + i * 0.3, 0.66, 0.03, 0.1, "wood", { tint: 0x2f5f8a, move: false, shot: false, fine: true }); }
  b.box(x - 10.6, P, z + 7.4, 0.8, 0.3, 0.8, "marble", { tint: 0x9a8a68 }); for (let i = 0; i < 4; i++) b.box(x - 10.6, P + 0.3 + i * 0.7, z + 7.4, 0.56 - i * 0.07, 0.7, 0.56 - i * 0.07, "marble", { tint: 0xc4a874 });
  vitrine(b, x - 6.2, z - 7.6, P, 3); vitrine(b, x - 6.2, z - 0.8, P, 1); vitrine(b, x - 8.6, z + 5.4, P, 2); for (const k of [-4, 0]) picture(b, x - 11.62, z + k, E, 0.9, P, k + 5, 1.8); b.item("rifle", x - 8, z + 2.4, P); b.item("armor", x - 10.6, z - 3.4, P);
  // East: stones, then a shop and a tea room by the side door
  cover(b, [x + 5.24, x + 11.65, z - 8.65, z + 8.65], P, null, "wood", 0xb98a5a); for (const [i, k] of [[0, -7.4], [2, -5.2], [0, -3]] as const) vitrine(b, x + 9.2, z + k, P, i); vitrine(b, x + 6.2, z - 7.6, P, 0); gondola(b, x + 9.4, z - 1, S, 2, P, 4);
  counter(b, x + 7.2, z + 8.6, N, 3, P, 1); fridge(b, x + 9.2, z + 8.6, N, P); dining(b, x + 7.4, z + 5.6, S, P, 1); till(b, x + 5.3, z - 1, E, P); b.item("smg", x + 7.6, z + 1.4, P); b.item("med", x + 10.4, z + 3.4, P);
}

function upstairs(b: MapBuilder, x: number, z: number): void {
  for (const s of [-1, 1]) {
    const lo = Math.min(s * 5, s * 11.65), hi = Math.max(s * 5, s * 11.65); floor(b, [x + lo, x + hi, z - 8.65, z + 8.65], U, null, "concrete", 0xc4c0b2); cover(b, [x + lo, x + hi, z - 8.65, z + 8.65], U, null, "wood", s < 0 ? 0xa9794c : 0x8a5f40);
    railing(b, x + s * 5.1, z - 8.65, x + s * 5.1, z + 5.6, U, 0x8a6a3c); railing(b, x + s * 5, z + 5.55, x + s * 1.5, z + 5.55, U, 0x8a6a3c); for (const k of [-7, -2.4, 2.2]) column(b, x + s * 5.4, z + k, U, 3.8, 0.2, STONE);
    for (const k of [-6, 0, 6]) b.lamp(x + s * 8.6, TOP, z + k, "z");
  }
  floor(b, [x - 5, x + 5, z + 5.6, z + 8.65], U, null, "concrete", 0xc4c0b2); cover(b, [x - 5, x + 5, z + 5.6, z + 8.65], U, null, "marble", 0xf0ece2);
  // Paintings to the west, with a wall down the middle to hang more on
  b.wallZ(z - 5.6, z + 2.6, x - 8.4, U, 2.9, 0.24, "plaster", [], { tint: 0x7a3a34 }); for (const [i, k] of [-4.6, -2.6, -0.6, 1.4].entries()) { picture(b, x - 8.28, z + k, E, 1.4, U, i, 1.6); picture(b, x - 8.52, z + k, W, 1.2, U, i + 1, 1.6); } bench(b, x - 6.6, z - 7.9, S, 3, U, 0x7a2a2c); rug(b, x - 8, z + 6, 3.4, 2.6, U, 0); sofa(b, x - 9.4, z + 8.6, N, U, 0); b.item("sniper", x - 6.6, z + 0.6, U); b.item("armor", x - 10.2, z - 7.4, U);
  // Knights and the curator's study to the east
  for (const k of [-7.6, -5.2, -2.8]) armour(b, x + 11, z + k, W, U); vitrine(b, x + 7.8, z - 6.6, U, 3); vitrine(b, x + 7.8, z - 3.6, U, 1); mapTable(b, x + 8.6, z + 0.6, S, U); workplace(b, x + 8.2, z + 8.6, N, U, 1); bookcase(b, x + 11.6, z + 4, W, 1.4, U, 2); bookcase(b, x + 11.6, z + 7.8, W, 1.2, U, 3); b.item("revolver", x + 6.4, z + 4, U); b.item("med", x + 9.6, z - 1.8, U); b.item("marksman", x, z + 7.4, U);
}
