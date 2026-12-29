import type { MapBuilder, Opening } from "./builder";
import { lantern, sweep } from "./exhibits";
import { bookcase, counter, plant, wardrobe } from "./furniture";
import { cover, floor, railing, type Rect } from "./shapes";

const W = -Math.PI / 2, E = Math.PI / 2, S = 0, F = 3.25, T = 0.24, BASE = 0.4;
const LACQUER = 0xa8362a, CEDAR = 0x6a4632, GOLD = 0xd8a840, ROOF = 0x55736e, SHOW = { move: false, shot: false } as const, FINE = { ...SHOW, fine: true } as const;
/** Half the width of each storey, and where its stairs come up. */
const HALF = [5.4, 4.5, 3.6] as const, UP: readonly (Rect | null)[] = [null, [-2.3, 2.3, -4.1, -2.7], [-2.3, 2.3, 1.9, 3.3]];

/** The pagoda: three storeys of paper screens under sweeping roofs, in a garden with a pond. 26 x 15 m, gate to the south. */
export function pagoda(b: MapBuilder, x: number, z: number): void { for (const k of [0, 1, 2]) storey(b, x, z, k); roofs(b, x, z); teaRoom(b, x, z); quarters(b, x, z); shrine(b, x, z); garden(b, x, z); }

function storey(b: MapBuilder, x: number, z: number, k: number): void {
  const h = HALF[k]!, y = BASE + k * F, H = F - 0.1, o = { tint: 0xffffff }, r = h - T / 2, red = { tint: LACQUER }, i = h - T, hole = UP[k] ? ([x + UP[k][0], x + UP[k][1], z + UP[k][2], z + UP[k][3]] as const) : null;
  const ops = (at: number, door: boolean): Opening[] => [door ? { at, w: 2, h: 2.45 } : { at, w: 1.5, y: 0.95, h: 1.3 }, ...(k < 2 ? [-1, 1].map((s) => ({ at: at + s * h * 0.6, w: 1.1, y: 0.95, h: 1.3 })) : [])];
  b.wallX(x - h, x + h, z + r, y, H, T, "shoji", ops(x, !k), o); b.wallX(x - h, x + h, z - r, y, H, T, "shoji", ops(x, false), o); b.wallZ(z - i, z + i, x - r, y, H, T, "shoji", ops(z, !k), o); b.wallZ(z - i, z + i, x + r, y, H, T, "shoji", ops(z, !k), o);
  for (const s of [-1, 1]) for (const e of [-1, 1]) b.box(x + s * r, y, z + e * r, 0.36, H, 0.36, "wood", red); for (const s of [-1, 1]) for (const e of [-0.32, 0.32]) { b.box(x + s * (h + 0.02), y, z + e * h, 0.16, H, 0.2, "wood", { ...red, move: false }); b.box(x + e * h, y, z + s * (h + 0.02), 0.2, H, 0.16, "wood", { ...red, move: false }); }
  for (const s of [-1, 1]) for (const e of [0.02, H - 0.5]) { if (!k && e < 1) continue; b.box(x, y + e, z + s * (h + 0.04), 2 * h + 0.2, 0.18, 0.12, "wood", { ...red, move: false }); b.box(x + s * (h + 0.04), y + e, z, 0.12, 0.18, 2 * h + 0.2, "wood", { ...red, move: false }); }
  if (k) floor(b, [x - HALF[k - 1]! + T, x + HALF[k - 1]! - T, z - HALF[k - 1]! + T, z + HALF[k - 1]! - T], y, hole, "wood", CEDAR); cover(b, [x - i, x + i, z - i, z + i], y, hole, "tatami", 0xffffff);
  if (k < 2) { const [a, c, e, f] = UP[k + 1]!; b.stairsX(x + (k ? c : a), x + (k ? a : c), z + e, z + f, y, F, "wood", CEDAR); }
}

function roofs(b: MapBuilder, x: number, z: number): void {
  b.span(x - 6.3, x + 6.3, 0, BASE, z - 6.3, z + 6.3, "marble", { tint: 0xa9a698 }); for (const [dx, dz] of [[0, 1], [1, 0], [-1, 0]] as const) b.box(x + dx * 6.6, 0, z + dz * 6.6, dx ? 0.6 : 2.6, 0.2, dz ? 0.6 : 2.6, "marble", { tint: 0xa9a698 });
  for (const k of [0, 1]) { const y = BASE + (k + 1) * F, a = HALF[k]!, c = HALF[k + 1]!; sweep(b, x, z, [[a + 1.5, y - 0.5], [a + 0.85, y - 0.38], [a + 0.2, y - 0.12], [a - 0.35, y + 0.24], [c - 0.05, y + 0.76]], ROOF); }
  const y = BASE + 3 * F, h = HALF[2]; sweep(b, x, z, [[h + 1.6, y - 0.5], [h + 0.8, y - 0.34], [h - 0.1, y + 0.05], [h - 1.2, y + 0.8], [h - 2.3, y + 1.9], [0.15, y + 3.5]], ROOF); floor(b, [x - h, x + h, z - h, z + h], y, null, "wood", CEDAR);
  b.cyl(x, y + 4.4, z, 0.07, 2, "y", "metal", GOLD); for (let i = 0; i < 5; i++) b.cyl(x, y + 3.75 + i * 0.3, z, 0.34 - i * 0.05, 0.08, "y", "metal", GOLD);
}

function cushions(b: MapBuilder, x: number, z: number, y: number, tint: number): void {
  b.box(x, y + 0.28, z, 1.5, 0.06, 0.9, "wood", { ...FINE, tint: 0x4a2f22 }); for (const s of [-0.66, 0.66]) for (const e of [-0.36, 0.36]) b.box(x + s, y, z + e, 0.07, 0.28, 0.07, "wood", { ...FINE, tint: 0x4a2f22 }); b.box(x, y, z, 1.5, 0.34, 0.9, "wood", { vis: false });
  for (const s of [-1, 1]) for (const e of [-0.38, 0.38]) { b.box(x + e, y, z + s * 0.85, 0.52, 0.09, 0.52, "sandbag", { ...FINE, tint, yaw: 0.02 }); b.box(x + e, y + 0.34, z + s * 0.24, 0.09, 0.08, 0.09, "marble", { ...FINE, tint: 0x5a7a70 }); } b.box(x, y + 0.34, z, 0.17, 0.15, 0.17, "marble", { ...FINE, tint: 0x3f5a54 });
}
function teaRoom(b: MapBuilder, x: number, z: number): void {
  const y = BASE; cushions(b, x - 2.6, z + 2.6, y, 0x9a3a34); cushions(b, x + 2.6, z + 2.6, y, 0x3f5a7a); counter(b, x + 5.1, z - 3.6, W, 2.4, y, 2); bookcase(b, x - 5.1, z - 2.6, E, 1.4, y, 1); plant(b, x - 4.7, z - 4.7, S, y); plant(b, x + 4.6, z + 4.6, S, y);
  for (const [k, e] of [[-3, 1.4], [3, 1.4], [0, -1.6]] as const) b.lamp(x + k, y + F - 0.22, z + e); b.item("med", x, z + 1.2, y); b.item("bow", x - 3.6, z - 1.6, y); b.item("smg", x + 3.4, z - 1.4, y);
}
function quarters(b: MapBuilder, x: number, z: number): void {
  const y = BASE + F; railing(b, x - 2.3, z - 2.64, x + 2.3, z - 2.64, y, LACQUER); railing(b, x - 2.36, z - 4.1, x - 2.36, z - 2.7, y, LACQUER);
  for (const [k, t] of [[-3.3, 0x7a8fa0], [-1.9, 0xb0705a]] as const) { b.box(x + k, y, z - 1.1, 1.1, 0.14, 2.1, "plaster", { tint: 0xe9e4d6, move: false }); b.box(x + k, y + 0.14, z - 0.7, 1.14, 0.1, 1.3, "sandbag", { ...FINE, tint: t }); b.box(x + k, y + 0.14, z - 1.9, 0.6, 0.1, 0.32, "plaster", { ...FINE, tint: 0xffffff }); }
  wardrobe(b, x + 4.2, z - 0.6, W, y, 0); for (let i = 0; i < 4; i++) b.box(x + 0.35 + (i % 2) * 0.12, y, z - 2 + i * 0.62, 0.05, 1.7, 0.64, "shoji", { yaw: (i % 2 ? 1 : -1) * 0.2, tint: 0xf4e2b8 }); // A folding screen
  for (const k of [-2.4, 2.4]) b.lamp(x + k, y + F - 0.22, z); b.item("rifle", x + 2.4, z + 0.4, y); b.item("armor", x - 3.2, z + 1.2, y);
}
function shrine(b: MapBuilder, x: number, z: number): void {
  const y = BASE + 2 * F; railing(b, x - 2.3, z + 1.84, x + 2.3, z + 1.84, y, LACQUER); railing(b, x + 2.36, z + 1.9, x + 2.36, z + 3.3, y, LACQUER);
  b.box(x, y, z - 2.9, 2.6, 0.7, 0.7, "wood", { tint: LACQUER }); b.box(x, y + 0.7, z - 3, 0.7, 0.2, 0.44, "wood", { tint: GOLD, move: false }); for (const [w, h, e] of [[0.6, 0.24, 0], [0.4, 0.4, 0.24], [0.22, 0.24, 0.64]] as const) b.cyl(x, y + 0.9 + e + h / 2, z - 3, w / 2, h, "y", "metal", GOLD); for (const s of [-0.95, 0.95]) b.box(x + s, y + 0.7, z - 2.9, 0.12, 0.26, 0.12, "lamp", SHOW);
  for (const s of [-0.75, 0.75]) b.box(x - 2.5, y, z - 0.4 + s, 0.12, 1.9, 0.12, "wood", { tint: LACQUER }); b.box(x - 2.5, y + 1.9, z - 0.4, 0.14, 0.14, 1.9, "wood", { tint: LACQUER, move: false }); b.cyl(x - 2.5, y + 1.15, z - 0.4, 0.52, 0.08, "x", "metal", GOLD); b.box(x - 2.5, y, z - 0.4, 0.2, 1.8, 1.4, "metal", { vis: false, shot: false }); // The gong
  b.lamp(x, y + F - 0.22, z); b.item("sniper", x + 1.6, z - 0.6, y); b.item("med", x - 0.4, z + 0.6, y);
}

function garden(b: MapBuilder, x: number, z: number): void {
  const g = { ...SHOW }, gx = x + 11; b.span(x - 7.4, x + 15, 0, 0.014, z - 7.3, z + 7.3, "concrete", { move: false, tint: 0xd8d2c0 }); for (let i = 0; i < 9; i++) b.span(x + 7.6, x + 14.6, 0.014, 0.02, z - 6.8 + i * 0.32, z - 6.7 + i * 0.32, "concrete", { ...g, tint: 0xb0aa98 }); // Raked gravel
  // Gate
  for (const s of [-1.7, 1.7]) { b.cyl(x + s, 1.9, z + 8.2, 0.19, 3.8, "y", "wood", LACQUER); b.box(x + s, 0, z + 8.2, 0.3, 3.8, 0.3, "wood", { vis: false }); b.cyl(x + s, 0.16, z + 8.2, 0.27, 0.32, "y", "concrete", 0x3a3a38); } b.box(x, 3.1, z + 8.2, 3.9, 0.22, 0.2, "wood", { tint: LACQUER }); b.box(x, 3.8, z + 8.2, 4.9, 0.26, 0.34, "wood", { tint: LACQUER }); b.box(x, 4.06, z + 8.2, 5.3, 0.12, 0.5, "shingle", { tint: 0x3a4442 });
  b.box(x, 3.34, z + 8.2, 2.9, 0.44, 0.1, "wood", { tint: 0x2a2320 }); b.sign("pagoda", x, 3.56, z + 8.26, 2.8, 0.34);
  // Pond with stones round it and a bridge over it
  b.span(gx - 3, gx + 3, 0.014, 0.05, z + 0.2, z + 5, "metal", { ...g, tint: 0x2f5f5c }); for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2, r = 0.42 + (i % 3) * 0.12; if (Math.abs(Math.cos(a)) < 0.25) continue; b.box(gx + Math.cos(a) * 3.2, 0, z + 2.6 + Math.sin(a) * 2.6, r * 1.5, r * 0.8, r * 1.2, "rock", { yaw: i * 1.3, tint: 0xb9b5a8 }); }
  for (const [e, h] of [[-2.5, 0.14], [-1.7, 0.34], [-0.85, 0.48], [0, 0.54], [0.85, 0.48], [1.7, 0.34], [2.5, 0.14]] as const) { b.box(gx, h - 0.12, z + 2.6 + e, 1.5, 0.12, 0.9, "wood", { tint: LACQUER }); for (const s of [-0.7, 0.7]) b.box(gx + s, h, z + 2.6 + e, 0.08, 0.7, 0.08, "wood", { ...g, tint: LACQUER }); }
  for (const s of [-1, 1]) for (const [k, e] of [[-1.9, 1.5], [1.7, 3.4]] as const) b.box(gx + k + s * 0.3, 0.05, z + e, 0.12, 0.02, 0.34, "plaster", { ...FINE, tint: s < 0 ? 0xe8743a : 0xf0e8dc, yaw: s }); // Koi
  for (let i = 0; i < 26; i++) { const k = i * 2.399, r = Math.sqrt(i) * 0.24; b.box(x + 13.6 + Math.cos(k) * r, 0, z - 2.2 + Math.sin(k) * r * 1.4, 0.07, 3.4 + (i % 4) * 0.5, 0.07, "wood", { ...g, tint: i % 3 ? 0x7f9a4c : 0x9aa860, pitch: Math.sin(i) * 0.05 }); }
  for (const [k, e] of [[-2.8, 7.4], [2.8, 7.4], [7.6, 5.8], [14.2, 5.8]] as const) lantern(b, x + k, z + e); b.box(x + 9, 0, z - 5.6, 1.5, 1, 1.1, "rock", { yaw: 0.5, tint: 0xa8a498 }); b.box(x + 11.6, 0, z - 5, 0.9, 0.6, 0.8, "rock", { yaw: 1.4, tint: 0xa8a498 }); b.item("tomahawk", x + 9.4, z - 3); b.item("med", x + 14.2, z - 5.8);
}
