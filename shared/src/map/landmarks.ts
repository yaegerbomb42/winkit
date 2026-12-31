import type { MapBuilder } from "./builder";
import { barrels, bathroom, bed, bench, bookcase, bunk, counter, dining, dresser, fridge, gondola, lockers, lowTable, picture, plant, rug, sofa, television, till, wardrobe, workplace } from "./furniture";
import { ammoBoxes, crate, shelf } from "./props";
import { cover, floor, octCover, octFloor, octRoof, octWall, railing, rungs } from "./shapes";

/*
 * One of a kind: seven buildings seen nowhere else on the map, each with every room finished.
 * All positions are relative to the middle of the building.
 */
const F = 3.25, W = -Math.PI / 2, E = Math.PI / 2, S = 0, N = Math.PI;
const BONE = 0xe2dccd, RED = 0xa03a30, STEEL = 0x8c9296, DARK = 0x33383a, OAK = 0x9b7550, VELVET = 0x7a2a2c, DECO = { move: false, shot: false } as const, FINE = { ...DECO, fine: true } as const;

/** The Rialto: a cinema with a raked stalls, a balcony, a bar upstairs and a stage behind the screen. 30 x 18 m, front to the south. */
export function cinema(b: MapBuilder, x: number, z: number): void {
  const X0 = x - 15, X1 = x + 15, Z0 = z - 9, Z1 = z + 9, FZ = z + 3.6, H = 8.6, T = 0.3, B = { tint: 0xb98f78 }, P = { tint: 0xc98a72 };
  // Shell
  b.wallX(X0, X1, Z1 - T / 2, 0, H, T, "brick", [{ at: x, w: 5.6, h: 2.7 }, { at: x - 9, w: 2, y: 0.8, h: 1.7 }, { at: x + 9, w: 2, y: 0.8, h: 1.7 }], B); for (const s of [-1, 1]) for (let i = 0; i < 3; i++) b.box(x + s * (4.6 + i * 4), 0, Z1 + 0.12, 0.6, H + 0.8, 0.24, "concrete", { tint: BONE });
  b.wallX(X0, X1, Z0 + T / 2, 0, H, T, "brick", [{ at: x + 12, w: 1.6, h: 2.4 }], B); b.wallZ(Z0 + T, Z1 - T, X0 + T / 2, 0, H, T, "brick", [{ at: z + 6.2, w: 1.5, h: 2.4 }], B); b.wallZ(Z0 + T, Z1 - T, X1 - T / 2, 0, H, T, "brick", [{ at: z + 6.2, w: 1.5, y: F + 0.9, h: 1.4 }], B);
  b.span(X0 - 0.2, X1 + 0.2, H, H + 0.25, Z0 - 0.2, Z1 + 0.2, "concrete", { tint: 0x77756c }); b.wallX(X0, X1, Z1 - 0.1, H + 0.25, 0.8, 0.2, "brick", [], B);
  cover(b, [X0 + T, X1 - T, FZ + 0.12, Z1 - T], 0, null, "sandbag", 0x8c4a40); cover(b, [X0 + T, x - 8.4, Z0 + T, FZ - 0.12], 0, null, "concrete", 0xb8b2a4); cover(b, [x - 8.2, x + 7, Z0 + T, FZ - 0.12], 0, null, "sandbag", 0x6a3a38); cover(b, [X0 + T, X1 - T, FZ + 0.12, Z1 - T], F, [x + 8.2, x + 13, FZ + 0.12, FZ + 1.6], "wood", 0xb98a5a); cover(b, [X0 + T, x - 8.4, Z0 + T, FZ - 0.12], F, null, "sandbag", 0x8c4a40);
  // Marquee and the tall fin above it
  b.span(x - 5.4, x + 5.4, 3.1, 3.9, Z1, Z1 + 2.6, "metal", { tint: RED }); b.span(x - 5.1, x + 5.1, 3.24, 3.76, Z1 + 2.6, Z1 + 2.64, "lamp", DECO); for (const s of [-1, 1]) b.span(x + s * 5.42 - 0.02, x + s * 5.42 + 0.02, 3.24, 3.76, Z1 + 0.3, Z1 + 2.3, "lamp", DECO);
  for (let i = 0; i < 9; i++) b.box(x - 4.2 + i * 1.05, 3.32, Z1 + 2.66, 0.12 + (i % 3) * 0.16, 0.36, 0.02, "metal", { ...DECO, tint: DARK }); b.lamp(x - 2.4, 3.1, Z1 + 1.3); b.lamp(x + 2.4, 3.1, Z1 + 1.3); b.box(x, 3.9, Z1 + 0.7, 0.5, 7.4, 1.2, "metal", { tint: RED }); for (let i = 0; i < 6; i++) b.box(x, 4.7 + i * 1.05, Z1 + 0.7, 0.56, 0.62, 0.7, "lamp", DECO);
  // Foyer: ticket desk, sweets, benches, posters; the stairs go up at the east end
  b.wallX(X0 + T, X1 - T, FZ, 0, H, 0.24, "plaster", [{ at: x + 5.6, w: 1.8, h: 2.4 }, { at: x - 12, w: 1.5, h: 2.3 }, { at: x - 11.4, w: 1.8, y: F, h: 2.3 }], P);
  floor(b, [X0 + T, X1 - T, FZ + 0.12, Z1 - T], F, [x + 8.2, x + 13, FZ + 0.12, FZ + 1.6], "concrete", 0xbfb7a6); b.stairsX(x + 8.4, x + 13, FZ + 0.12, FZ + 1.6, 0, F, "concrete", 0xa89a86);
  till(b, x - 1.8, FZ + 0.4, S); till(b, x + 0.6, FZ + 0.4, S); gondola(b, x - 5.4, FZ + 0.9, S, 2.2, 0, 3); bench(b, x - 9, Z1 - T, N, 4, 0, VELVET); bench(b, x + 9, Z1 - T, N, 4, 0, VELVET); plant(b, X0 + 0.7, Z1 - 0.7, S); plant(b, X1 - 0.7, Z1 - 0.7, S); rug(b, x, z + 6.6, 5, 2.4, 0, 0);
  for (const [i, o] of [-8.6, -7.2, 3, 4].entries()) { picture(b, x + o, FZ + 0.12, S, 0.9, 0, i, 1.7); } for (const o of [-10, -3, 3, 10]) b.lamp(x + o, F - 0.22, z + 6.6); b.item("med", x + 3.4, z + 6.8); b.item("rifle", x - 11.6, z + 6.4);
  // Upstairs: the bar
  counter(b, x - 2, FZ + 0.12, S, 4.2, F, 1); fridge(b, x + 0.8, FZ + 0.12, S, F); for (let i = 0; i < 4; i++) { const lx = x - 3.6 + i * 1.05; b.cyl(lx, F + 0.36, FZ + 1.55, 0.04, 0.72, "y", "metal", STEEL); b.cyl(lx, F + 0.75, FZ + 1.55, 0.19, 0.08, "y", "sandbag", VELVET); }
  for (const o of [-6.4, 4.4]) dining(b, x + o, z + 7, S, F, 1); sofa(b, x + 9.6, Z1 - T, N, F, 5); lowTable(b, x + 9.6, z + 6.9, S, F); plant(b, X0 + 0.7, Z1 - 0.8, S, F); bookcase(b, x + 5.8, FZ + 0.12, S, 1.2, F, 3); railing(b, x + 8.2, FZ + 1.66, x + 13, FZ + 1.66, F); for (const o of [-11, -5.5, 0, 5.5, 11]) { b.box(x + o, 5.8, z + 6.4, 0.03, H - 5.8, 0.03, "metal", { ...DECO, tint: DARK }); b.lamp(x + o, 5.8, z + 6.4); } b.item("sniper", x + 1.4, z + 7.2, F);
  // Stalls: eight rows climbing away from the screen, with an aisle down each side
  for (let i = 0; i < 8; i++) { const h = (i + 1) * 0.25, a = x + 3.6 - i * 1.4; b.span(x - 8.2, a, i ? h - 0.25 : 0, h, Z0 + T, FZ - 0.12, "wood", { tint: 0x5a4336 }); for (const o of [-1.5, 1.5]) bench(b, a - 0.95 + 0.35, z - 2.7 + o * 1.45, E, 6, h, VELVET); }
  b.wallZ(Z0 + T, FZ - 0.12, x - 8.3, 0, F - 0.22, 0.2, "plaster", [], P); b.item("armor", x - 6.9, z - 2.7, 2);
  // Balcony over the store room, with the projector at the back
  floor(b, [X0 + T, x - 8.2, Z0 + T, FZ - 0.12], F, null, "concrete", 0x8a8276); b.span(x - 8.4, x - 8.2, F, F + 0.85, Z0 + T, FZ - 0.12, "wood", { tint: OAK }); for (const o of [-6.2, -2.7]) bench(b, x - 10.2, z + o, E, 5, F, VELVET);
  b.box(x - 12.9, F, z - 4.4, 0.7, 1.1, 0.7, "metal", { tint: DARK }); b.box(x - 12.8, F + 1.1, z - 4.4, 1.1, 0.5, 0.42, "metal", { tint: 0x596064 }); b.cyl(x - 12.1, F + 1.35, z - 4.4, 0.12, 0.4, "x", "metal", STEEL); for (const s of [-0.35, 0.35]) b.cyl(x - 12.9 + s, F + 1.85, z - 4.4, 0.3, 0.06, "z", "metal", STEEL); shelf(b, X0 + 0.4, X0 + 1, z - 1.6, z + 1, F, 2); b.item("revolver", x - 12.6, z - 6.6, F);
  shelf(b, X0 + 0.4, X0 + 1, z - 7, z - 3, 0, 2.2); crate(b, x - 9.6, z - 7.4, 1.2, 0.2); crate(b, x - 9.8, z - 5.8, 1, 0.5); lockers(b, x - 8.4, z - 1.6, W, 5); workplace(b, x - 12.2, Z0 + T, S, 0, 2); b.lamp(x - 11.4, F - 0.22, z - 3); b.item("armor", x - 11.6, z - 0.4);
  // Screen, curtains, and the stage behind them
  b.span(x + 7, X1 - T, 0, 1, Z0 + T, FZ - 0.12, "wood", { tint: 0x4f3a2e }); b.stairsX(x + 5.6, x + 7, z + 1.6, FZ - 0.12, 0, 1, "wood", 0x5a4336); b.stairsX(x + 5.6, x + 7, Z0 + T, Z0 + 2.2, 0, 1, "wood", 0x5a4336);
  b.box(x + 9.4, 2, z - 2.7, 0.1, 4.8, 8.4, "plaster", { tint: 0xf2f0ea, shot: false }); for (const s of [-1, 1]) for (let i = 0; i < 4; i++) b.box(x + 8.8 + (i % 2) * 0.14, 1, z - 2.7 + s * (3.9 + i * 0.42), 0.16, 6.2, 0.44, "sandbag", { fine: false, move: false, tint: VELVET, yaw: 0.001 }); b.span(x + 8.5, x + 9.2, 7, H - 0.02, Z0 + T, FZ - 0.12, "sandbag", { move: false, tint: VELVET, yaw: 0.001 });
  crate(b, x + 13.6, z - 4, 1.2, 0.1, 1); dresser(b, X1 - T, z - 0.6, W, 1); wardrobe(b, X1 - T, z + 1, W, 1); ammoBoxes(b, x + 11.4, z + 2.4, 1, 0.2); b.item("minigun", x + 11.6, z - 2.4, 1); for (const o of [-6, 0]) { b.lamp(x + 12, H - 0.1, z + o, "z"); } // House lights hang in two rows, low enough to light the seats
  for (const o of [-6.4, 1.4]) for (const i of [-11.4, -6, -1, 4]) { const y = i < -8 ? 6.2 : 5.2; b.box(x + i, y, z + o - 0.4, 0.03, H - y, 0.03, "metal", { ...DECO, tint: DARK }); b.lamp(x + i, y, z + o - 0.4, "z"); }
}

/** An observatory: a display hall below, the telescope under an open dome above. Eight-sided, 14 m across. */
export function observatory(b: MapBuilder, x: number, z: number): void {
  const R = 7, Y = 3.8, T = 0.35, win = { at: 0, w: 1.5, y: 1, h: 1.7 }, STONE = 0xd2cbb8, stair = [x + 3.3, x + 4.8, z - 2.9, z + 2.9] as const;
  octWall(b, x, z, R, 0, Y + 1.7, T, "concrete", STONE, { 0: { at: 0, w: 1.9, h: 2.6 }, 1: win, 3: win, 4: { at: 0, w: 1.6, h: 2.4 }, 5: win, 6: win, 7: win }); octWall(b, x, z, R + 0.18, Y - 0.25, 0.3, 0.3, "concrete", 0xb5ae9c);
  octFloor(b, x, z, R - 0.1, Y, stair, "concrete", 0xa9a698); b.stairsZ(stair[3], stair[2], stair[0], stair[1], 0, Y, "concrete", 0xb4ae9e); railing(b, x + 3.24, z - 1.8, x + 3.24, z + 2.9, Y); railing(b, x + 3.24, z + 2.96, x + 4.8, z + 2.96, Y);
  octCover(b, x, z, R - T, 0, "concrete", 0xd8d2c2); octCover(b, x, z, R - T, Y, "wood", 0xa9794c, stair);
  // Porch
  for (const s of [-1.6, 1.6]) b.cyl(x + s, 1.5, z + R + 1.5, 0.2, 3, "y", "concrete", BONE); for (const s of [-1.6, 1.6]) b.box(x + s, 0, z + R + 1.5, 0.34, 3, 0.34, "concrete", { vis: false }); b.span(x - 2.1, x + 2.1, 3, 3.3, z + R, z + R + 1.9, "concrete", { tint: BONE });
  // The dome: open on the south side, where the telescope looks out
  for (const [r0, y0, r1, y1, open] of [[7, 5.5, 6, 7.7, 1], [6, 7.7, 4.2, 9.4, 1], [4.2, 9.4, 1.9, 10.4, 0]] as const) octRoof(b, x, z, r0, y0, r1, y1, "metal", 0xc9d0d0, open ? 0 : -1); b.cyl(x, 10.42, z, 2, 0.16, "y", "metal", 0xaab2b2); b.box(x, 10.3, z, 3, 0.2, 3, "metal", { vis: false });
  // Telescope on its pier
  b.drum(x - 0.6, Y, z - 0.4, 0.75, 1.3, "concrete", 0x8f8d84); b.box(x - 0.6, Y + 1.3, z - 0.4, 1.5, 0.5, 0.7, "metal", { tint: DARK }); for (const s of [-0.75, 0.75]) b.box(x - 0.6 + s, Y + 1.5, z - 0.4, 0.16, 1.1, 0.5, "metal", { tint: DARK });
  for (const [w, h] of [[1.06, 0.62], [0.62, 1.06], [0.9, 0.9]] as const) b.box(x - 0.6, Y + 2.6 - h / 2, z + 0.6, w, h, 5.2, "metal", { tint: 0xe6e4dc, pitch: -0.62 }); b.box(x - 0.6, Y + 0.75, z - 2.05, 0.34, 0.34, 0.9, "metal", { tint: DARK, pitch: -0.62, move: false });
  workplace(b, x - 5, z - 2.6, E, Y, 1); workplace(b, x - 5, z - 0.6, E, Y, 2); lockers(b, x - 1, z - R + 0.4, S, 4, Y); bookcase(b, x + 1.4, z - R + 0.36, S, 1.2, Y, 2); sofa(b, x - 4.3, z + 2.6, E, Y, 1, 1.9); b.item("marksman", x + 1.8, z + 1.6, Y); b.item("sniper", x - 2.6, z - 3.4, Y); b.item("sniper", x + 0.4, z - 3.0, Y); for (const [o, e] of [[-3.6, -3.6], [3, -4.4], [-5, 2], [5.4, 0]] as const) b.lamp(x + o, Y + 2.7, z + e);
  // Display hall: a model of the planets, cases along the walls, a ticket desk and shop
  b.drum(x - 0.8, 0, z - 0.6, 1.5, 0.35, "concrete", 0x77766e); b.cyl(x - 0.8, 1.1, z - 0.6, 0.04, 1.6, "y", "metal", 0xb08a3e); b.drum(x - 0.8, 1.5, z - 0.6, 0.3, 0.5, "metal", 0xe0a83c);
  for (const [i, t] of [0x9a8f84, 0xc9a26a, 0x4f7fa8, 0xa8553f, 0xc7a883].entries()) { const a = i * 1.35, l = 0.65 + i * 0.2; b.box(x - 0.8 + Math.sin(a) * l / 2, 1.72, z - 0.6 + Math.cos(a) * l / 2, 0.025, 0.025, l, "metal", { ...FINE, yaw: a, tint: 0xb08a3e }); b.cyl(x - 0.8 + Math.sin(a) * l, 1.74, z - 0.6 + Math.cos(a) * l, 0.07 + (i % 3) * 0.03, 0.16, "y", "metal", t); }
  for (const s of [-1, 1]) { const a = s * 2.356, cx = x + Math.sin(a) * 5.7, cz = z + Math.cos(a) * 5.7; b.box(cx, 0, cz, 2, 0.8, 0.8, "wood", { yaw: a, tint: OAK }); b.box(cx, 0.8, cz, 1.9, 0.05, 0.7, "metal", { ...FINE, yaw: a, tint: DARK }); for (const o of [-0.6, 0, 0.6]) b.box(cx + Math.cos(a) * o, 0.85, cz - Math.sin(a) * o, 0.26, 0.2, 0.24, "rock", { ...FINE, yaw: a + o, tint: 0x8b8578 }); }
  till(b, x - 4.4, z + 3.2, 2.356); gondola(b, x - 5.4, z - 1.4, S, 2.2, 0, 1); bench(b, x + 1.6, z + 1.9, N, 3); for (const [i, o] of [-1.7, 1.8].entries()) picture(b, x + o, z - R + T, S, 1, 0, i, 1.9); rug(b, x, z + 5, 2.4, 2.4, 0, 4); b.lamp(x - 3, Y - 0.22, z + 2); b.lamp(x + 1, Y - 0.22, z - 3.6); b.lamp(x, Y - 0.22, z + 4.6); b.lamp(x - 4.4, Y - 0.22, z - 2); b.lamp(x - 1, Y - 0.22, z - 0.4); b.item("med", x + 1.2, z + 3.6); b.item("pistol", x + 1.9, z - 3.6);
}

/** The passenger terminal: one long hall under a barrel roof. 40 x 18 m; the road is south, the apron north. */
export function terminal(b: MapBuilder, x: number, z: number): void {
  const X0 = x - 20, X1 = x + 20, Z0 = z - 9, Z1 = z + 9, H = 5.2, T = 0.3, CREAM = { tint: 0xdcd8cc }, bays = Array.from({ length: 9 }, (_, i) => x - 17.6 + i * 4.4);
  const glass = (door: (i: number) => boolean) => bays.map((at, i) => (door(i) ? { at, w: 2.6, h: 3 } : { at, w: 3.6, y: 0.7, h: 3.7 }));
  b.wallX(X0, X1, Z1 - T / 2, 0, H, T, "plaster", glass((i) => i === 2 || i === 6), CREAM); b.wallX(X0, X1, Z0 + T / 2, 0, H, T, "plaster", glass((i) => i === 1 || i === 5 || i === 7), CREAM);
  for (const s of [Z0 + 0.15, Z1 - 0.15]) for (const at of bays) for (const o of [-0.9, 0.9]) b.box(at + o, 3, s, 0.07, 1.45, 0.12, "metal", { ...DECO, tint: DARK });
  for (const s of [-1, 1]) { b.wallZ(Z0 + T, Z1 - T, x + s * (20 - T / 2), 0, H, T, "plaster", [{ at: z + 3, w: 1.6, h: 2.4 }, { at: z - 4, w: 3, y: 1, h: 2.4 }], CREAM); for (let i = 0; i < 6; i++) { const d = 9.2 * Math.sqrt(1 - Math.pow((i + 0.5) / 6, 2)); b.span(x + s * 19.85 - 0.15, x + s * 19.85 + 0.15, H + i * 0.5, H + (i + 1) * 0.5, z - d, z + d, "plaster", CREAM); } }
  { // Barrel roof with ribs
    const at = (a: number) => ({ z: -Math.cos(a) * 9.6, y: H + Math.sin(a) * 3.1 }), n = 8; for (let i = 0; i < n; i++) { const p = at((i / n) * Math.PI), q = at(((i + 1) / n) * Math.PI), len = Math.hypot(q.z - p.z, q.y - p.y); b.box(x, (p.y + q.y) / 2, z + (p.z + q.z) / 2, 41.4, 0.16, len + 0.1, "metal", { tint: 0x8fa0a6, pitch: -Math.atan2(q.y - p.y, q.z - p.z) }); for (const at2 of [-13.2, -4.4, 4.4, 13.2]) b.box(x + at2, (p.y + q.y) / 2 - 0.26, z + (p.z + q.z) / 2, 0.24, 0.24, len + 0.1, "metal", { ...DECO, tint: BONE, pitch: -Math.atan2(q.y - p.y, q.z - p.z) }); }
  }
  b.span(x - 14, x + 14, 3.5, 3.7, Z1, Z1 + 2.6, "metal", { tint: 0x6b777c }); for (const o of [-13, -4.4, 4.4, 13]) b.box(x + o, 0, Z1 + 2.3, 0.18, 3.5, 0.18, "metal", { tint: DARK });
  for (const [x0, x1, z0, z1] of [[X0 + T, X1 - T, Z0 + T, Z1 - T]] as const) b.span(x0, x1, 0, 0.016, z0, z1, "concrete", { move: false, tint: 0xd8d4c8 });
  // Check-in: five desks with scales, a belt behind them
  for (let i = 0; i < 5; i++) { const lx = x + 1.5 + i * 2.5; till(b, lx, z + 0.4, S); b.box(lx + 1.2, 0, z + 0.7, 0.6, 0.3, 0.8, "metal", { tint: STEEL }); b.box(lx, 2.6, z + 0.3, 1.9, 0.5, 0.08, "metal", { ...DECO, tint: 0x24507a }); b.box(lx, 2.74, z + 0.35, 1.1 + (i % 2) * 0.4, 0.2, 0.02, "lamp", DECO); }
  b.span(x + 0.4, x + 13.6, 0, 3.3, z - 0.3, z - 0.1, "plaster", { tint: 0x9fb0b4 }); b.span(x + 0.6, x + 13.4, 0, 0.45, z - 1.4, z - 0.5, "metal", { tint: 0x3b4042 }); for (const [o, t] of [[2, 0x7d4038], [4.4, 0x3f5f7c], [7.6, 0x55604a], [11, 0x4a4038]] as const) { b.box(x + o, 0.45, z - 0.95, 0.75, 0.5, 0.45, "sandbag", { ...FINE, tint: t }); b.box(x + o, 0.95, z - 0.95, 0.24, 0.05, 0.05, "metal", { ...FINE, tint: DARK }); }
  // Departures board
  b.box(x - 1.4, 2.9, z + 0.1, 3.4, 1.7, 0.16, "metal", { tint: 0x14181a }); for (let k = 0; k < 5; k++) for (const [o, w] of [[-1.2, 0.6], [-0.1, 1.1 - (k % 3) * 0.2], [1.15, 0.5]] as const) b.box(x - 1.4 + o, 3.08 + k * 0.29, z + 0.19, w, 0.1, 0.01, "lamp", DECO); for (const s of [-1.5, 1.5]) b.box(x - 1.4 + s, 0, z + 0.1, 0.12, 2.9, 0.12, "metal", { tint: DARK });
  // Security: two arches and a scanner, then the gate benches
  for (const o of [-6.4, -4.6]) { for (const s of [-0.5, 0.5]) b.box(x + o + s, 0, z - 1, 0.14, 2.2, 0.6, "metal", { tint: 0xc9ccca }); b.box(x + o, 2.2, z - 1, 1.14, 0.25, 0.6, "metal", { tint: 0xc9ccca }); b.box(x + o, 2.27, z - 0.69, 0.4, 0.1, 0.02, "lamp", DECO); }
  b.box(x - 3, 0.5, z - 1, 0.95, 0.95, 1.6, "metal", { tint: 0x6e8790 }); b.box(x - 3, 0, z - 1, 0.7, 0.5, 3.2, "metal", { tint: DARK });
  for (const o of [-12.4, -3.4, 2.6, 8.6, 14.4]) { bench(b, x + o, z - 4.6, N, 5); bench(b, x + o, z - 4.4, S, 5); } for (const o of [-16.2, 17.8]) plant(b, x + o, Z0 + 0.8, S);
  // Baggage reclaim at the east end, a cafe and shop at the west end under the lounge
  b.span(x + 14.6, x + 18.2, 0, 0.5, z + 3.4, z + 6.4, "metal", { tint: 0x474d50 }); b.span(x + 15.3, x + 17.5, 0.5, 1.1, z + 4.2, z + 5.6, "metal", { tint: STEEL }); for (const [o, e, t] of [[15.0, 4, 0x7d4038], [17.9, 5, 0x55604a], [16.2, 6.05, 0x3f5f7c]] as const) b.box(x + o, 0.5, z + e, 0.5, 0.36, 0.7, "sandbag", { ...FINE, tint: t });
  floor(b, [X0 + T, x - 9, z - 2.6, Z1 - T], F, [x - 15.4, x - 10.6, Z1 - T - 1.5, Z1 - T], "concrete", 0xb9b5a8); b.stairsX(x - 10.6, x - 15.2, Z1 - T - 1.5, Z1 - T, 0, F, "concrete", 0xaaa698); for (const e of [-2.4, 3]) b.box(x - 9.3, 0, z + e, 0.4, F - 0.22, 0.4, "concrete", { tint: BONE });
  counter(b, x - 16.4, z - 2.5, S, 4.2, 0, 3); fridge(b, x - 13.6, z - 2.5, S); b.wallX(X0 + T, x - 13, z - 2.6, 0, F - 0.22, 0.2, "plaster", [], { tint: 0x9fb0b4 }); dining(b, x - 16.6, z + 1.2, S, 0, 1); dining(b, x - 13, z + 1.6, S, 0, 1); gondola(b, x - 11.2, z - 0.4, S, 2.4, 0, 2);
  railing(b, x - 9, z - 2.6, x - 9, Z1 - T, F); railing(b, X0 + T, z - 2.6, x - 9, z - 2.6, F); railing(b, x - 15.4, Z1 - 1.86, x - 10.6, Z1 - 1.86, F); railing(b, x - 10.55, Z1 - 1.8, x - 10.55, Z1 - T, F);
  sofa(b, x - 17, z + 4.7, N, F, 1); lowTable(b, x - 17, z + 2.9, S, F); sofa(b, x - 17, z + 1, S, F, 1); television(b, X0 + T, z - 0.6, E, F); dining(b, x - 11.8, z + 1, S, F); bookcase(b, X0 + T, z + 6.4, E, 1.2, F, 4); plant(b, x - 9.6, z + 5.6, S, F); rug(b, x - 17, z + 2.9, 2.6, 3, F, 4);
  for (const o of [-6, 0, 6, 12, 17]) { for (const e of [-4.5, 4.5]) { b.box(x + o, 4.3, z + e, 0.03, 3, 0.03, "metal", { ...DECO, tint: DARK }); b.lamp(x + o, 4.3, z + e); } } b.lamp(x - 14.5, F - 0.22, z + 1); b.lamp(x - 11, F - 0.22, z + 5); b.lamp(x - 16, F + 2.6, z + 2.6); b.lamp(x - 11, F + 2.6, z + 0.5); b.lamp(x - 13, 3.6, z - 5.4); b.item("armor", x - 14, z + 3.6, F); b.item("rifle", x + 6, z + 3.4); b.item("med", x - 7.6, z + 4); b.item("bow", x + 5.6, z - 6.6); b.item("med", x - 9.4, z - 4.5);
}

/** A concrete and timber lodge: the upper floor hangs out over the lower on both sides, with a terrace on the roof. */
export function lodge(b: MapBuilder, x: number, z: number): void {
  const CON = { tint: 0xc4c1b6 }, TIM = { tint: 0xa87f55 }, IN = { tint: 0xe0dacc }, H = F - 0.22, top = 2 * F, ux0 = x - 9, ux1 = x + 9, uz0 = z - 5, uz1 = z + 5, T = 0.28;
  cover(b, [x - 5.22, x + 5.22, z - 3.72, z + 3.72], 0, null, "concrete", 0xb8b3a6);
  // Lower floor, 11 x 8: workshop, wine store, entrance
  b.wallX(x - 5.5, x + 5.5, z + 3.86, 0, H, T, "concrete", [{ at: x + 1.6, w: 1.6, h: 2.4 }, { at: x - 3, w: 3, h: 2.5 }], CON); b.wallX(x - 5.5, x + 5.5, z - 3.86, 0, H, T, "concrete", [{ at: x - 2.6, w: 2.6, y: 1.4, h: 0.8 }], CON); for (const s of [-1, 1]) b.wallZ(z - 3.72, z + 3.72, x + s * 5.36, 0, H, T, "concrete", s > 0 ? [{ at: z - 2.4, w: 1.4, h: 2.3 }] : [], CON);
  b.wallZ(z - 3.72, z + 3.72, x - 0.4, 0, H, 0.18, "plaster", [{ at: z + 1.4, w: 1.4, h: 2.3 }], IN); b.stairsX(x + 0.2, x + 4.6, z - 1.2, z + 0.2, 0, F, "wood", 0x8d6a45);
  workplace(b, x - 5.2, z - 0.4, E, 0, 1); shelf(b, x - 5.1, x - 1.8, z - 3.66, z - 3.1, 0, 2.1); crate(b, x - 1.3, z - 3, 1, 0.2); barrels(b, x - 4.9, z + 2.6, 2, 0x5b6a50); bookcase(b, x + 1.2, z - 3.72, S, 1.6, 0, 1); wardrobe(b, x + 2.8, z - 3.72, S, 0, 1); bench(b, x + 3.9, z + 3.7, N, 3, 0, 0x6c4a34); rug(b, x + 1.7, z + 2.3, 2, 1.6, 0, 5); b.lamp(x + 2.4, H, z + 2); b.lamp(x - 2.8, H, z); b.item("tomahawk", x - 2.8, z + 0.6); b.item("med", x + 3.6, z + 1.8);
  for (const s of [-1, 1]) for (const e of [-1, 1]) b.box(x + s * 8, 0, z + e * 3.6, 0.3, F - 0.3, 0.3, "concrete", CON);
  // Upper floor, 18 x 10: one long room round the fire, a bedroom and a bathroom
  floor(b, [ux0, ux1, uz0, uz1], F, [x + 0.1, x + 4.7, z - 1.25, z + 0.25], "wood", 0xa98660);
  const pane = (o: number, w = 3.4) => ({ at: x + o, w, y: 0.35, h: 2.2 });
  b.wallX(ux0, ux1, uz1 - T / 2, F, H, T, "wood", [pane(-6.6), pane(-2.4), pane(2, 3), { at: x + 6.4, w: 1.5, h: 2.4 }], TIM); b.wallX(ux0, ux1, uz0 + T / 2, F, H, T, "wood", [pane(-6.8, 2.2), pane(-2, 1.4), pane(6.6, 2.4)], TIM); b.wallZ(uz0 + T, uz1 - T, ux0 + T / 2, F, H, T, "wood", [{ at: z + 1.9, w: 4, y: 0.35, h: 2.2 }], TIM); b.wallZ(uz0 + T, uz1 - T, ux1 - T / 2, F, H, T, "wood", [{ at: z - 1.6, w: 3.4, y: 0.35, h: 2.2 }], TIM);
  floor(b, [ux0 - 0.7, ux1 + 0.7, uz0 - 0.7, uz1 + 0.7], top, null, "concrete", 0xcbc7ba); b.span(ux0 - 0.7, ux1 + 0.7, top, top + 0.35, uz0 - 0.7, uz0 - 0.5, "concrete", CON); b.span(ux0 - 0.7, ux1 + 0.7, top, top + 0.35, uz1 + 0.5, uz1 + 0.7, "concrete", CON);
  // Balcony and the outside stairs from it to the roof
  floor(b, [x + 1, ux1 + 2.2, uz1, uz1 + 2.2], F, null, "wood", 0x8d6a45); railing(b, x + 1, uz1 + 2.15, ux1 + 2.2, uz1 + 2.15, F); railing(b, x + 1.05, uz1, x + 1.05, uz1 + 2.2, F); b.box(ux1 + 1.9, 0, uz1 + 1.9, 0.25, F - 0.22, 0.25, "concrete", CON); b.box(x + 1.3, 0, uz1 + 1.9, 0.25, F - 0.22, 0.25, "concrete", CON);
  floor(b, [ux1 + 0.7, ux1 + 2.2, uz0 + 3.6, uz1], F, null, "wood", 0x8d6a45); b.stairsZ(z + 3.6, z - 1, ux1 + 0.72, ux1 + 2.2, F, F, "wood", 0x8d6a45); floor(b, [ux1 + 0.7, ux1 + 2.2, z - 3, z - 1], top, null, "wood", 0x8d6a45); railing(b, ux1 + 2.2, z - 3, ux1 + 2.2, z - 1, top); railing(b, ux1 + 0.7, z - 3, ux1 + 2.2, z - 3, top);
  // Bedroom and bath in the east third
  b.wallZ(uz0 + T, uz1 - T, x + 4.9, F, H, 0.16, "plaster", [{ at: z + 2.4, w: 1.4, h: 2.3 }], IN); b.wallX(x + 4.98, ux1 - T, z - 2.2, F, H, 0.16, "plaster", [{ at: x + 5.8, w: 1.2, h: 2.2 }], IN); bathroom(b, x + 7.1, uz0 + T, S, F); bed(b, ux1 - T, z - 0.4, W, F, 3); wardrobe(b, x + 7.6, z - 2.12, S, F, 1); dresser(b, ux1 - T, z + 3.4, W, F, 1); picture(b, x + 4.98, z + 0.2, E, 0.9, F, 1);
  // Fireplace in the middle, kitchen to the north, sofas to the west
  b.span(x - 3.4, x - 2, F, top - 0.22, z - 0.5, z + 0.7, "brick", { tint: 0x9a8578 }); b.box(x - 3.42, F + 0.35, z + 0.1, 0.06, 0.6, 0.8, "metal", { ...FINE, tint: 0x14110f }); for (const [o, t] of [[-0.12, 0xff9a3c], [0.14, 0xffc060]] as const) b.box(x - 3.46, F + 0.38, z + 0.1 + o, 0.03, 0.22, 0.12, "lamp", { ...DECO, tint: t }); b.span(x - 2.9, x - 2.5, top, top + 1.4, z - 0.1, z + 0.3, "brick", { tint: 0x9a8578 });
  sofa(b, x - 6.8, z + 0.1, E, F, 3, 2.4); lowTable(b, x - 5.1, z + 0.1, E, F, 2); rug(b, x - 5.2, z + 0.1, 3, 3.2, F, 3); sofa(b, x - 5.4, z + 3, N, F, 3, 1); television(b, x - 3.4, z - 2.2, W, F); bookcase(b, ux0 + T, z - 2.4, E, 1.6, F, 5); plant(b, ux0 + 0.7, uz1 - 0.8, S, F);
  counter(b, x + 0.9, uz0 + T, S, 4.2, F, 2); fridge(b, x + 3.6, uz0 + T, S, F); dining(b, x - 0.2, z + 3.2, S, F); railing(b, x + 0.1, z - 1.3, x + 4.7, z - 1.3, F); railing(b, x + 0.1, z + 0.3, x + 3.4, z + 0.3, F); railing(b, x + 0.05, z - 1.3, x + 0.05, z + 0.3, F);
  b.lamp(x - 6, top - 0.22, z + 1); b.lamp(x - 6, top - 0.22, z - 3); b.lamp(x + 1, top - 0.22, z - 3); b.lamp(x + 1, top - 0.22, z + 2.8); b.lamp(x + 3.6, F - 0.22, z - 2.6); b.lamp(x + 7, top - 0.22, z + 1); b.lamp(x + 7, top - 0.22, z - 3.6); b.item("sniper", x - 4.4, z - 3.4, F); b.item("armor", x + 6.2, z + 1.6, F);
  // Terrace
  for (const o of [-6, -3]) { b.box(x + o, top, z + 2, 0.75, 0.35, 1.9, "wood", { tint: OAK }); b.box(x + o, top + 0.35, z + 2.1, 0.68, 0.1, 1.7, "sandbag", { ...FINE, tint: 0xd9d2bd }); } dining(b, x + 3, z + 1, S, top); for (const o of [-8, 8]) plant(b, x + o, uz0 + 0.4, S, top); b.item("shotgun", x - 1, z - 2, top);
}

/** The harbour light: three rooms, a gallery and the lamp. Eight-sided, striped, 17 m tall. */
export function lighthouse(b: MapBuilder, x: number, z: number): void {
  const R = 4.6, T = 0.4, hole = (k: number) => (k % 2 ? [x - 2.5, x - 1.1, z - 2.4, z + 2.4] as const : [x + 1.1, x + 2.5, z - 2.4, z + 2.4] as const), G = 3 * F;
  for (let k = 0; k < 3; k++) {
    const y = k * F, slot = { at: 0, w: 0.9, y: 1.1, h: 1.2 }; octWall(b, x, z, R, y, F, T, "concrete", k % 2 ? RED : BONE, k ? { 0: slot, 2: slot, 4: slot, 6: slot } : { 0: { at: 0, w: 1.6, h: 2.4 }, 3: slot, 5: slot });
    octFloor(b, x, z, k === 2 ? R + 1.1 : R - 0.1, y + F, hole(k), "concrete", 0xb0aca0); const [x0, x1, z0, z1] = hole(k); b.stairsZ(k % 2 ? z0 : z1, k % 2 ? z1 : z0, x0, x1, y, F, "metal", 0x5b6163); b.lamp(x, y + F - 0.22, z - 1.4); if (k === 2) continue;
    const side = k % 2 ? 1 : -1; railing(b, side < 0 ? x0 - 0.05 : x1 + 0.05, z0 + (k % 2 ? 0 : 1.1), side < 0 ? x0 - 0.05 : x1 + 0.05, z1 - (k % 2 ? 1.1 : 0), y + F);
  }
  octCover(b, x, z, R - T, 0, "concrete", 0xc2bcae); for (const [k, m, t] of [[1, "wood", 0xb98a5a], [2, "wood", 0xa9794c]] as const) octCover(b, x, z, R - T, k * F, m, t, hole(k - 1)); for (let k = 0; k < 3; k++) b.lamp(x - 0.4, (k + 1) * F - 0.22, z + 2.7);
  // Ground: the workshop and oil store. First: kitchen and table. Second: the keeper's bed and log
  shelf(b, x - 0.9, x + 0.9, z - R + T + 0.05, z - R + T + 0.55, 0, 2); b.fuel(x - 3.2, z - 0.6); b.fuel(x - 2.56, z - 0.6); b.fuel(x - 3.2, z + 0.04); workplace(b, x - 3.95, z + 1.3, E, 0, 1); lockers(b, x + 3.95, z, W, 3, 0, 0x54707c); b.item("med", x - 0.4, z + 1.2);
  counter(b, x - 0.2, z - R + T, S, 2.4, F, 3); fridge(b, x + 3.75, z - 0.4, W, F); dining(b, x + 0.3, z + 3.1, S, F, 1); bookcase(b, x + 3.9, z + 0.8, W, 0.9, F, 2); b.item("bow", x + 0.4, z - 1.6, F);
  bed(b, x - 0.2, z - R + T, S, 2 * F, 1); workplace(b, x - 3.95, z, E, 2 * F, 0); bookcase(b, x - 0.9, z + R - T, N, 1, 2 * F, 3); dresser(b, x + 0.6, z + R - T, N, 2 * F); rug(b, x - 0.6, z + 1.4, 1.8, 1.8, 2 * F, 1); b.item("armor", x - 0.4, z + 1.4, 2 * F);
  // Gallery and lantern
  for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4, r = R + 1, w = 2 * r * Math.tan(Math.PI / 8); b.box(x + Math.sin(a) * r, G, z + Math.cos(a) * r, w, 1, 0.06, "metal", { yaw: a, vis: false, shot: false }); for (const h of [0.5, 0.96]) b.box(x + Math.sin(a) * r, G + h, z + Math.cos(a) * r, w, 0.05, 0.05, "metal", { ...DECO, yaw: a, tint: DARK }); b.box(x + Math.sin(a + Math.PI / 8) * r * 1.082, G, z + Math.cos(a + Math.PI / 8) * r * 1.082, 0.06, 1, 0.06, "metal", { ...DECO, tint: DARK }); }
  const L = 3.5; octWall(b, x, z, L, G, 0.9, 0.25, "metal", 0xd8d6ce, { 0: { at: 0, w: 1.3, h: 0.9 } }); for (let i = 0; i < 8; i++) { const a = ((i + 0.5) * Math.PI) / 4, r = L * 1.06; b.box(x + Math.sin(a) * r, G + 0.9, z + Math.cos(a) * r, 0.16, 2, 0.16, "metal", { yaw: a, tint: DARK }); }
  octRoof(b, x, z, L + 0.7, G + 2.9, 0.5, G + 4.7, "metal", RED); b.cyl(x, G + 5.1, z, 0.35, 0.9, "y", "metal", DARK); b.cyl(x, G + 6, z, 0.04, 1.4, "y", "metal", DARK);
  b.drum(x - 0.4, G, z, 0.6, 0.8, "metal", DARK); b.cyl(x - 0.4, G + 1.5, z, 0.5, 1.3, "y", "lamp"); for (const h of [0.85, 1.15, 1.5, 1.85, 2.12]) b.cyl(x - 0.4, G + h, z, 0.56, 0.05, "y", "metal", 0xb08a3e); b.box(x - 0.4, G + 0.8, z, 0.9, 1.4, 0.9, "metal", { vis: false }); b.map.lamps.push({ x: x - 0.4, y: G + 2.6, z }); b.item("marksman", x - 0.2, z + 2.2, G);
}

/** A smock mill: millstones, sacks, a loft under the cap, and four sails to the south. */
export function windmill(b: MapBuilder, x: number, z: number): void {
  const R = 4.4, T = 0.3, w = { at: 0, w: 1, y: 1.1, h: 1.1 }, WOOD = 0xb9a27e, up = [x + 1.3, x + 2.7, z - 2.3, z + 2.3] as const, up2 = [x - 2.7, x - 1.3, z - 2.3, z + 2.3] as const, top = 2 * F, hub = top + 1.5;
  octWall(b, x, z, R, 0, F, T, "brick", 0xc9a792, { 2: w, 4: { at: 0, w: 1.6, h: 2.4 }, 0: { at: 0, w: 1.6, h: 2.4 }, 6: w }); octWall(b, x, z, R - 0.25, F, F, T, "wood", WOOD, { 1: w, 3: w, 5: w, 7: w }); octFloor(b, x, z, R - 0.1, F, up, "wood", 0x9b7950); octFloor(b, x, z, R - 0.3, top, up2, "wood", 0x9b7950); octWall(b, x, z, R - 0.5, top, 1.4, T, "wood", WOOD, { 4: { at: 0, w: 1.4, y: 0.5, h: 0.9 } });
  octCover(b, x, z, R - T, 0, "concrete", 0xb4a68e); for (const y of [F, top]) b.lamp(x + (y > F ? 0.6 : -0.4), y - 0.22, z - 2);
  octRoof(b, x, z, R, top + 1.35, 2.2, top + 3.3, "wood", 0x6d4f36); octRoof(b, x, z, 2.3, top + 3.25, 0.1, top + 4.1, "wood", 0x6d4f36);
  b.stairsZ(up[3], up[2], up[0], up[1], 0, F, "wood", 0x8d7150); b.stairsZ(up2[2], up2[3], up2[0], up2[1], F, F, "wood", 0x8d7150); railing(b, up[0] - 0.05, z - 1.2, up[0] - 0.05, z + 2.3, F); railing(b, up2[1] + 0.05, z - 2.3, up2[1] + 0.05, z + 1.2, top);
  // Sails: two long stocks crossed in front of the cap, with lattice and cloth on each arm
  const zs = z + R + 1.1; b.cyl(x, hub, z + 2, 0.24, 6.4, "z", "wood", 0x5a4030); b.cyl(x, hub, zs, 0.42, 0.5, "z", "metal", DARK);
  for (const p of [-1, 1]) b.box(x, hub - 0.12, zs + 0.1 + p * 0.08, 0.16, 0.24, 13.4, "wood", { yaw: E, pitch: p * 0.6, tint: 0x5a4030, move: false });
  for (const p of [-0.6, 0.6]) for (const s of [-1, 1]) { const dx = Math.cos(p) * s, dy = -Math.sin(p) * s; const at = (l: number, o: number) => ({ x: x + dx * l - dy * o * s, y: hub + dy * l + dx * o * s }); const m = at(4.1, 0.75); b.box(m.x, m.y - 0.02, zs + 0.2, 1.3, 0.04, 4.6, "sandbag", { yaw: E, pitch: p, tint: 0xe2d8bf, move: false, shot: true, vis: false }); for (let i = 0; i < 9; i++) { const q = at(1.9 + i * 0.55, 0.75), a = Math.atan2(dx * s, -dy * s); b.box(q.x, q.y - 0.03, zs + 0.2, 0.05, 0.06, 1.5, "wood", { ...DECO, yaw: E, pitch: a - Math.PI, tint: 0x7d6446 }); } for (const o of [0.35, 0.75, 1.15, 1.48]) { const q = at(4.1, o); b.box(q.x, q.y - 0.025, zs + 0.2, 0.05, 0.05, 4.5, "wood", { move: false, shot: false, yaw: E, pitch: p, tint: 0x7d6446 }); } }
  // Ground: flour store and scales. First: the stones, a hopper and the great wheel above them. Loft: the brake wheel
  const sack = (sx: number, sz: number, y: number, a = 0) => { b.box(sx, y, sz, 0.7, 0.34, 0.45, "sandbag", { yaw: a, tint: 0xd9ccaa }); }; for (const [o, e, k] of [[-3, -0.9, 0], [-3, -0.4, 0], [-3, 0.1, 0], [-3, -0.65, 1], [-3, -0.15, 1], [-2.9, -0.4, 2]] as const) sack(x + o, z + e, k * 0.34, 0.1 * k); shelf(b, x - 1.9, x - 1.1, z + 2.6, z + 3.1, 0, 1.8); till(b, x - 1.9, z - 2.9, 0.785); b.item("med", x - 0.4, z + 0.6); b.lamp(x - 1, F - 0.22, z);
  b.drum(x - 0.6, F, z - 0.4, 0.95, 0.5, "rock", 0xb5ada0); b.cyl(x - 0.6, F + 0.64, z - 0.4, 0.9, 0.26, "y", "rock", 0xd0c8ba); b.box(x - 0.6, F + 0.8, z - 0.4, 0.7, 0.5, 0.7, "wood", { tint: OAK }); b.box(x - 0.6, F + 1.3, z - 0.4, 1, 0.12, 1, "wood", { ...FINE, tint: OAK }); b.cyl(x - 0.6, F + 2.1, z - 0.4, 0.09, 1.9, "y", "wood", 0x5a4030); b.cyl(x - 0.6, F + 2.6, z - 0.4, 0.85, 0.14, "y", "wood", OAK);
  sack(x + 0.6, z - 3.2, F); sack(x - 0.2, z - 3.2, F, 0.1); sack(x + 0.2, z - 3.2, F + 0.34); workplace(b, x + 0.2, z + 3.7, N, F, 1); b.item("tomahawk", x + 0.5, z + 1.7, F); b.lamp(x + 0.4, top - 0.22, z + 1.6);
  b.cyl(x, hub, z - 0.6, 1.25, 0.22, "z", "wood", OAK); b.box(x, top, z - 0.6, 1.8, 2.6, 0.24, "wood", { vis: false }); crate(b, x + 2.4, z + 1.2, 0.9, 0.3, top); b.item("sniper", x + 1.6, z - 2, top); b.item("armor", x + 1, z + 1.8, top); b.lamp(x + 0.8, top + 3, z + 1);
}

/** A fire station: an engine bay to the west, living quarters behind it on two floors, and a drill tower. 14 x 26 m, doors to the west. */
export function fireStation(b: MapBuilder, x: number, z: number): void {
  const X0 = x - 7, X1 = x + 7, Z0 = z - 13, Z1 = z + 13, QZ = z + 4, H = 2 * F, T = 0.3, B = { tint: 0xb8695a }, IN = { tint: 0xd8d4c6 };
  b.wallZ(Z0 + T, Z1 - T, X0 + T / 2, 0, H, T, "brick", [{ at: z - 8.4, w: 4.8, h: 4.2 }, { at: z - 1.6, w: 4.8, h: 4.2 }, { at: z + 6, w: 1.5, h: 2.4 }, { at: z + 9.8, w: 2.2, y: 1, h: 1.3 }], B); b.wallZ(Z0 + T, Z1 - T, X1 - T / 2, 0, H, T, "brick", [{ at: z - 6, w: 1.6, h: 2.4 }, { at: z + 1.4, w: 2.4, y: 3.4, h: 1.2 }, { at: z + 10, w: 1.8, y: F + 0.95, h: 1.3 }], B);
  b.wallX(X0, X1, Z0 + T / 2, 0, H, T, "brick", [{ at: x - 3, w: 2.4, y: 3, h: 1.4 }, { at: x + 1, w: 2.4, y: 3, h: 1.4 }], B); b.wallX(X0, X1, Z1 - T / 2, 0, H, T, "brick", [{ at: x - 3.6, w: 2, y: F + 0.95, h: 1.3 }, { at: x + 0.4, w: 2, y: F + 0.95, h: 1.3 }], B);
  floor(b, [X0, X1, Z0, Z1], H + 0.22, null, "concrete", 0x9a978c); for (const s of [X0 + 0.1, X1 - 0.1]) b.wallZ(Z0, Z1, s, H + 0.22, 0.7, 0.2, "brick", [], B); for (const s of [Z0 + 0.1, Z1 - 0.1]) b.wallX(X0, X1, s, H + 0.22, 0.7, 0.2, "brick", [], B); for (const o of [-8.4, -1.6]) { b.span(X0 - 0.12, X0, 4.2, 4.6, z + o - 2.6, z + o + 2.6, "concrete", { tint: BONE }); b.span(X0 + 0.32, X0 + 0.6, 4.2, 4.9, z + o - 2.4, z + o + 2.4, "metal", { tint: RED }); }
  b.span(X0 - 4, X0, 0, 0.016, z - 11, z + 1, "concrete", { move: false, tint: 0xa9a69a });
  cover(b, [X0 + T, X1 - T, Z0 + T, QZ - 0.12], 0, null, "concrete", 0xb9b6ab); cover(b, [X0 + T, X1 - T, QZ + 0.12, Z1 - T], 0, null, "concrete", 0xd8cfba); cover(b, [X0 + T, X1 - T, QZ + 0.12, Z1 - T], F, [x - 1.2, x + 3.4, Z1 - T - 1.5, Z1 - T], "wood", 0xb98a5a);
  // Engine, coats, hoses
  fireEngine(b, x - 0.6, z - 8.4); b.span(X0 + 1, X1 - 1, 0, 0.012, z - 5.05, z - 4.95, "plaster", { ...DECO, tint: 0xe0b83c }); lockers(b, x + 1.4, QZ - 0.12, N, 8, 0, RED); for (let i = 0; i < 6; i++) { b.box(x - 4.6 + i * 0.5, 1, QZ - 0.3, 0.36, 0.8, 0.2, "sandbag", { ...FINE, tint: 0xb59a4a }); b.box(x - 4.6 + i * 0.5, 1.3, QZ - 0.41, 0.36, 0.07, 0.02, "plaster", { ...FINE, tint: 0xe8e6da }); b.cyl(x - 4.6 + i * 0.5, 1.98, QZ - 0.3, 0.14, 0.16, "y", "metal", RED); }
  for (let i = 0; i < 4; i++) for (const h of [0.5, 1.3]) b.cyl(X1 - 0.5, h, z - 2.8 + i * 0.75, 0.3, 0.22, "x", "sandbag", i % 2 ? 0xd9ccaa : 0xb59a4a); b.span(X1 - 0.66, X1 - T, 0, 1.8, z - 3.2, z - 0.2, "wood", { vis: false }); workplace(b, x + 5, Z0 + T, S, 0, 1); shelf(b, x + 1.4, x + 3.6, Z0 + T + 0.05, Z0 + T + 0.6, 0, 2); b.box(x - 1.6, 0, z - 1.6, 1.9, 0.9, 0.9, "metal", { tint: RED }); b.box(x - 1.6, 0.9, z - 1.6, 1.6, 0.12, 0.7, "metal", { ...FINE, tint: STEEL });
  for (const o of [-9.5, -5, -0.5]) { for (const e of [-2.6, 2.8]) { b.box(x + e, 4.7, z + o, 0.03, H - 4.7, 0.03, "metal", { ...DECO, tint: DARK }); b.lamp(x + e, 4.7, z + o); } } b.item("armor", x + 3.4, z - 3.4); b.item("rifle", x + 2.6, z + 1.2);
  // Quarters: kitchen and watch room below, beds and washroom above, with a pole back down
  b.wallX(X0 + T, X1 - T, QZ, 0, H, 0.24, "plaster", [{ at: x + 5.2, w: 1.5, h: 2.4 }, { at: x - 5.8, w: 1.3, h: 2.3 }, { at: x + 3, w: 1.6, y: F, h: 2.3 }], IN); floor(b, [X0 + T, X1 - T, QZ + 0.12, Z1 - T], F, [x - 1.2, x + 3.4, Z1 - T - 1.5, Z1 - T], "concrete", 0xb9b5a8); b.stairsX(x - 1.2, x + 3.4, Z1 - T - 1.5, Z1 - T, 0, F, "concrete", 0xaaa698);
  counter(b, x - 2, QZ + 0.12, S, 4.2, 0, 1); fridge(b, x + 0.6, QZ + 0.12, S); dining(b, x - 3.4, z + 7.4, S); dining(b, x - 1.9, z + 7.4, S); television(b, X1 - T, z + 7.6, W); sofa(b, x + 3.2, z + 7.6, E, 0, 0, 2.2); workplace(b, X0 + 1.2, Z1 - T, N, 0, 3); bookcase(b, x - 3.2, Z1 - T, N, 1.4, 0, 3); b.lamp(x - 3, F - 0.22, z + 6.6); b.lamp(x + 3, F - 0.22, z + 6.6); b.lamp(x - 4, F - 0.22, z + 11); b.lamp(x + 4.4, F - 0.22, z + 10.6); b.lamp(x - 4.6, H - 0.1, z + 10.8); b.item("med", x + 0.6, z + 7.6);
  for (let i = 0; i < 3; i++) bunk(b, X0 + 0.85 + i * 1.5, QZ + 0.14, S, F, i); b.wallX(X0 + T, x - 2.3, z + 8.6, F, F - 0.1, 0.16, "plaster", [{ at: x - 3.2, w: 1.2, h: 2.2 }], IN); bathroom(b, x - 5.1, Z1 - T, N, F); b.wallZ(z + 8.68, Z1 - T, x - 2.22, F, F - 0.1, 0.16, "plaster", [], IN); lockers(b, X1 - T, z + 6.4, W, 6, F, RED); lockers(b, x + 5.6, Z1 - T, N, 3, F, RED); lowTable(b, x + 0.9, z + 8, S, F); rug(b, x + 0.9, z + 8, 2.4, 2.2, F, 5); sofa(b, x + 0.1, QZ + 0.14, S, F, 5, 1); railing(b, x - 1.2, Z1 - T - 1.56, x + 2.3, Z1 - T - 1.56, F); b.lamp(x - 3, H - 0.1, z + 6.6); b.lamp(x + 3, H - 0.1, z + 8); b.item("minigun", x + 3.2, z + 7, F);
  floor(b, [x + 1.6, X1 - T, QZ - 3, QZ - 0.12], F, [x + 4.2, x + 5.4, QZ - 2.2, QZ - 1], "metal", 0x767c78); railing(b, x + 1.6, QZ - 3, X1 - T, QZ - 3, F); railing(b, x + 1.6, QZ - 3, x + 1.6, QZ - 0.12, F); b.cyl(x + 4.8, H / 2, QZ - 1.6, 0.05, H, "y", "metal", 0xc9a24a);
  // Drill tower on the roof line, climbed from the roof; a ladder on the east wall reaches the roof
  rungs(b, X1 + 0.05, z - 10, 0, H + 0.92, 1, 0); const tx = x + 4.4, tz = z + 10.4, ty = H + 0.22; b.wallX(tx - 2, tx + 2, tz - 1.9, ty, 5.6, 0.2, "brick", [{ at: tx, w: 1.4, h: 2.3 }, { at: tx, w: 1.8, y: 4, h: 1.2 }], B); b.wallX(tx - 2, tx + 2, tz + 1.9, ty, 5.6, 0.2, "brick", [{ at: tx, w: 1.8, y: 4, h: 1.2 }], B); for (const s of [-1, 1]) b.wallZ(tz - 1.8, tz + 1.8, tx + s * 1.9, ty, 5.6, 0.2, "brick", [{ at: tz, w: 1.8, y: 4, h: 1.2 }], B);
  floor(b, [tx - 1.8, tx + 1.8, tz - 1.8, tz + 1.8], ty + 3, [tx + 0.8, tx + 1.8, tz - 0.6, tz + 0.6], "wood", 0x9b7950); rungs(b, tx + 1.74, tz, ty, ty + 3, -1, 0); floor(b, [tx - 2.4, tx + 2.4, tz - 2.4, tz + 2.4], ty + 5.82, null, "metal", RED); b.cyl(tx - 1, ty + 4.9, tz, 0.3, 0.5, "y", "metal", 0xb08a3e); b.item("smg", tx - 0.8, tz - 0.8, ty + 3); b.item("med", x - 3, z - 4, ty);
}
function fireEngine(b: MapBuilder, x: number, z: number): void {
  const P = { tint: RED }, Q = { tint: STEEL }, G = { ...DECO, tint: 0x1c2326 };
  b.box(x, 0.5, z, 7.6, 0.35, 2.2, "metal", { tint: DARK }); b.box(x - 2.8, 0.85, z, 2, 1.75, 2.3, "metal", P); b.box(x + 1.1, 0.85, z, 5.4, 1.5, 2.3, "metal", P); b.box(x + 1.1, 2.35, z, 5.2, 0.1, 2.1, "metal", Q);
  b.box(x - 3.82, 1.65, z, 0.04, 0.8, 2, "metal", G); for (const s of [-1, 1]) { b.box(x - 2.9, 1.65, z + s * 1.16, 1.2, 0.75, 0.03, "metal", G); b.box(x - 0.2, 1.2, z + s * 1.17, 7.2, 0.14, 0.02, "plaster", { ...DECO, tint: 0xe8e6da }); for (let i = 0; i < 3; i++) b.box(x - 0.6 + i * 1.6, 1.42, z + s * 1.17, 1.4, 0.8, 0.03, "metal", { ...DECO, tint: 0xb9bec0 }); for (const o of [-2.7, 1.9]) b.cyl(x + o, 0.5, z + s * 0.98, 0.5, 0.34, "z", "metal", 0x1b1b1b); for (const o of [-2.7, 1.9]) b.cyl(x + o, 0.5, z + s * 1.15, 0.24, 0.04, "z", "metal", STEEL); b.box(x - 3.84, 0.95, z + s * 0.8, 0.05, 0.2, 0.3, "lamp", DECO); b.box(x - 2.6, 2.6, z + s * 0.6, 0.3, 0.2, 0.5, "metal", { ...DECO, tint: 0x3f6fd0 }); }
  for (const s of [-0.35, 0.35]) b.box(x + 0.6, 2.62, z + s, 6.4, 0.12, 0.08, "metal", { ...DECO, tint: 0xc9cdcb }); for (let i = 0; i < 14; i++) b.box(x - 2.3 + i * 0.45, 2.65, z, 0.05, 0.05, 0.7, "metal", { ...DECO, tint: 0xc9cdcb }); b.box(x + 0.6, 2.45, z, 6.2, 0.3, 0.9, "metal", { vis: false });
}
