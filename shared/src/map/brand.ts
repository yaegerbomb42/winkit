import type { MapBuilder } from "./builder";

/* The name of the game on its map: over hangar doors, on roofs and ground, on banners, containers and billboards. */
const N = Math.PI, S = 0, E = Math.PI / 2, W = -Math.PI / 2;
/** A picture's height for its width, so that no letter is stretched. */
const TALL = { ground: 190 / 720, billboard: 340 / 720, banner: 530 / 190, neon: 170 / 600 } as const;
const name = (b: MapBuilder, x: number, y: number, z: number, w: number, yaw: number, flat = false): void => b.sign("ground", x, y, z, w, w * TALL.ground, yaw, flat);

/** x, z, which way the front looks. Both sides are printed. */
export const BILLBOARDS = [[-74, -57, N], [80, 57, S], [-76, 58, S], [79, -57, N], [-198, -56, E], [198, 52, W], [0.1 - 62, 132, S], [60, -132, N]] as const;
const BOARD = { w: 8, y: 3.2, deep: 0.16 } as const;
/** Two posts, a panel and lamps over it. */
function billboard(b: MapBuilder, x: number, z: number, yaw: number): void {
  const h = BOARD.w * TALL.billboard, along = Math.abs(Math.sin(yaw)) > 0.5, at = (o: number, y: number, sx: number, sy: number, sz: number, tint: number): void => { b.box(x + (along ? 0 : o), y, z + (along ? o : 0), sx, sy, sz, "metal", { yaw: along ? Math.PI / 2 : 0, tint }); };
  for (const o of [-2.8, 2.8]) at(o, 0, 0.26, BOARD.y, 0.26, 0x4a4f50); at(0, BOARD.y, BOARD.w + 0.24, h + 0.24, BOARD.deep, 0x3a3f41); at(0, BOARD.y - 0.14, BOARD.w + 0.3, 0.12, 0.9, 0x5b6163);
  const out = BOARD.deep / 2 + 0.012; for (const s of [0, Math.PI]) b.sign("billboard", x + Math.sin(yaw + s) * out, BOARD.y + 0.12 + h / 2, z + Math.cos(yaw + s) * out, BOARD.w, h, yaw + s);
}
export function branding(b: MapBuilder): void {
  for (const [x, z, yaw] of BILLBOARDS) billboard(b, x, z, yaw);
  // Hangars: over the door, and across the roof for whoever comes from above
  for (const [x, z, w, d] of [[-150, -90, 22, 18], [170, -122, 30, 22], [34, 112, 22, 18], [110, 28, 24, 18], [186, 84, 22, 24]] as const) { name(b, x, 6.12, z - d / 2 - 0.14, 6, N); name(b, x, 7.27, z, w * 0.8, N, true); }
  // Runway apron, the square downtown, the way onto the bridge and the promenades along the canyon
  name(b, -164, 0.034, -106, 15, S, true); name(b, 13.4, 0.045, 18.5, 9, S, true); for (const s of [-1, 1]) { name(b, s * 24, 0.045, 0, 6, s * E, true); for (const z of [-27, 27]) name(b, s * 5.6, 0.04, z, 14, s * E, true); }
  for (const [x, z] of [[-20, -14], [20, 35], [-22, 35]] as const) name(b, x, 3.25 * 3 + 0.03, z + 3.2, 7, S, true);
  // The tail of the cargo plane
  for (const s of [-1, 1]) name(b, -120.2, 7.3, -126 + s * 0.165, 2.6, s > 0 ? S : N);
  // Banners between the windows of the tall houses, and tubes over the shops
  for (const [x, z, half] of [[20, -14, 6], [-43, 16, 6], [44, 34, 6], [-44, -34, 6.5]] as const) for (const s of [-1, 1]) b.sign("banner", x, 7.1, z + s * (half + 0.02), 1.12, 1.12 * TALL.banner, s > 0 ? S : N);
  for (const [x, z] of [[-20, -20], [20, -20], [43, -20], [-148, 7.5]] as const) b.sign("neon", x, 2.69, z - 0.02, 1.9, 1.9 * TALL.neon, N);
}
