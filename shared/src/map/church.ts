import { THING } from "../things";
import type { MapBuilder, Opening } from "./builder";
import { bookcase, dining, picture, rug, wardrobe } from "./furniture";
import { cover, floor, gable, hatch, hatchway, railing } from "./shapes";

const STONE = 0xc9c1ae, DARK = 0x9b9382, OAK = 0x6b4526, SLATE = 0x4d5560, GOLD = 0xc99a3a, T = 0.35, E = Math.PI / 2, W = -Math.PI / 2, N = Math.PI;
/** Half the width of the nave and of the tower; where the nave begins and ends, measured from the front. */
const HX = 6.5, TX = 2.3, Z0 = 4.6, Z1 = 18;
/** Tops of the walls, the choir loft, the walk among the rafters and the belfry floor; and how steep the roof is. */
const H = 7, LOFT = 3.6, WALK = 8.4, BELL = 13.2, TOP = 17, EAVE = HX + 0.4, PITCH = 0.68;
const GLASS = [0xb8433a, 0x3f6fb0, 0xd9a63a, 0x4d8f5f, 0x7a4f9a] as const;
const NOT = { move: false, shot: false } as const;

/** The village church, its front at `z`: choir loft, vestry, a walk through the rafters and a belfry one can reach two ways. 14 x 22 m. */
export function church(b: MapBuilder, x: number, z: number): void { tower(b, x, z); nave(b, x, z); loft(b, x, z); sanctuary(b, x, z); vestry(b, x, z); rafters(b, x, z); }

/** Coloured glass in leads. People and bullets pass, as through every window here. */
function stained(b: MapBuilder, x: number, z: number, y: number, h: number, w: number, alongZ: boolean, v: number): void {
  const rows = Math.round(h / 0.7), cell = w / 2;
  for (let r = 0; r < rows; r++) for (let c = 0; c < 2; c++) { const o = (c - 0.5) * cell; b.box(x + (alongZ ? 0 : o), y + (r * h) / rows, z + (alongZ ? o : 0), alongZ ? 0.03 : cell - 0.04, h / rows - 0.04, alongZ ? cell - 0.04 : 0.03, "lamp", { ...NOT, tint: GLASS[(r * 2 + c * 3 + v) % GLASS.length]! }); }
}

function tower(b: MapBuilder, x: number, z: number): void {
  const S = { tint: STONE }, door: Opening = { at: x, w: 1.7, h: 2.7 }, arch = (at: number): Opening => ({ at, w: 1.5, y: BELL + 0.9, h: 2.1 }), slit = (at: number): Opening => ({ at, w: 0.7, y: 5, h: 1.6 });
  b.wallX(x - TX, x + TX, z + T / 2, 0, TOP, T, "concrete", [door, { at: x, w: 1.4, y: 5, h: 1.8 }, { at: x, w: 1.4, y: 9.4, h: 1.4 }, arch(x)], S); stained(b, x, z + 0.1, 9.45, 1.3, 1.3, false, 1);
  for (const s of [-1, 1]) b.wallZ(z + T, z + Z0, x + s * (TX - T / 2), 0, TOP, T, "concrete", [slit(z + 2.4), arch(z + 2.4)], S);
  b.wallX(x - TX, x + TX, z + Z0 + T / 2, H, TOP - H, T, "concrete", [{ at: x, w: 1.2, y: WALK - H, h: 2.2 }, { at: x, w: 1.5, y: BELL + 0.9 - H, h: 2.1 }], S);
  for (const s of [-1, 1]) for (const k of [0.3, Z0 - 0.3]) { b.box(x + s * (TX + 0.2), 0, z + k, 0.5, 9, 0.7, "concrete", { tint: DARK }); b.box(x + s * (TX + 0.1), 9, z + k, 0.3, 3, 0.5, "concrete", { tint: DARK }); }
  for (const [y, open] of [[LOFT, false], [WALK, false], [BELL, true]] as const) for (const k of [-0.06, Z0 + 0.06]) if (open || k < 0) b.box(x, y - 0.25, z + k, 2 * TX + 0.24, 0.22, 0.14, "concrete", { ...NOT, tint: DARK });
  // Steps, double doors standing open, a lantern
  b.box(x, 0, z - 0.5, 3.6, 0.12, 1, "concrete", { tint: DARK }); for (const s of [-1, 1]) { b.box(x + s * 0.95, 0.12, z - 0.42, 0.08, 2.5, 0.84, "wood", { tint: OAK }); for (const y of [0.6, 1.9]) b.box(x + s * 0.9, y, z - 0.42, 0.03, 0.08, 0.7, "metal", { ...NOT, tint: 0x2b2d2e }); } b.lamp(x, 3.3, z + 2.3);
  const r = [x - TX + T, x + TX - T, z + T, z + Z0 + T] as const; cover(b, [r[0], r[1], z, z + Z0 + T], 0, null, "marble", 0xb5ab98);
  // Ladders on either side by turns, so that one never climbs past the next hole
  const L = x - 0.95, R = x + 0.95, m = z + 2.3; floor(b, r, LOFT, null, "wood", OAK); floor(b, r, WALK, hatch(L, m, -1, 0), "wood", OAK); hatchway(b, L, m, LOFT, WALK, -1, 0); floor(b, r, BELL, hatch(R, m, 1, 0), "wood", OAK); hatchway(b, R, m, WALK, BELL, 1, 0);
  for (const k of [-0.35, 0.35]) b.cyl(x + 0.3 + k, LOFT + 2.6, z + 3.9, 0.025, 4.3, "y", "sandbag", 0xb59a68); b.lamp(x, WALK - 0.3, z + 3.2); b.lamp(x, BELL - 0.3, z + 1.2);
  b.cyl(x, BELL + 2.45, z + 2.3, 0.55, 0.9, "y", "metal", 0x9b7a3c); b.box(x, BELL + 2, z + 2.3, 0.86, 0.9, 0.86, "metal", { vis: false }); b.box(x, BELL + 3.1, z + 2.3, 0.2, 0.22, 4, "wood", { tint: OAK }); b.map.bell = { x, y: BELL + 2.45, z: z + 2.3 };
  // Spire
  b.span(x - TX - 0.25, x + TX + 0.25, TOP, TOP + 0.25, z - 0.25, z + Z0 + 0.5, "concrete", { tint: DARK }); const n = 9; for (let i = 0; i < n; i++) { const w = (2 * TX) * (1 - i / n); b.box(x, TOP + 0.25 + i * 0.75, z + 2.4, w, 0.75, w, "shingle", { tint: SLATE }); }
  b.box(x, TOP + 7, z + 2.4, 0.12, 1.9, 0.12, "metal", { tint: GOLD }); b.box(x, TOP + 8.2, z + 2.4, 0.9, 0.12, 0.12, "metal", { tint: GOLD }); b.item("sniper", x - 1.4, z + 3.9, BELL);
}

function nave(b: MapBuilder, x: number, z: number): void {
  const S = { tint: STONE }, a = z + Z0, c = z + Z1, panes = [2.2, 5.4, 8.6, 11.6];
  b.wallX(x - HX, x + HX, a + T / 2, 0, H, T, "concrete", [{ at: x, w: 2, h: 2.8 }, { at: x, w: 1.3, y: LOFT, h: 2.3 }, { at: x - 4.3, w: 1, y: 1.3, h: 1.8 }, { at: x + 4.3, w: 1, y: 1.3, h: 1.8 }], S);
  b.wallX(x - HX, x + HX, c - T / 2, 0, H, T, "concrete", [{ at: x + 4.4, w: 1.3, h: 2.3 }, { at: x - 4.4, w: 1.2, y: 1.6, h: 3.4 }], S); stained(b, x - 4.4, c - T / 2, 3, 2, 1.1, false, 2);
  for (const s of [-1, 1]) {
    const wx = x + s * (HX - T / 2); b.wallZ(a + T, c - T, wx, 0, H, T, "concrete", panes.map((k) => ({ at: a + k, w: 1.2, y: 1.2, h: 4.4 })), S);
    for (const [i, k] of panes.entries()) { stained(b, wx, a + k, 2.7, 2.85, 1.1, true, i + (s > 0 ? 2 : 0)); b.box(x + s * (HX + 0.06), 1.05, a + k, 0.3, 0.15, 1.5, "concrete", { ...NOT, tint: DARK }); }
    for (const k of [0.4, 3.8, 7, 10.1, 13]) { b.box(x + s * (HX + 0.3), 0, a + k, 0.6, 4.2, 0.6, "concrete", { tint: DARK }); b.box(x + s * (HX + 0.15), 4.2, a + k, 0.3, 1.8, 0.5, "concrete", { tint: DARK }); }
    b.box(x + s * (EAVE / 2), H + (EAVE / 2) * Math.tan(PITCH) - 0.1, (a + c) / 2, c - a + 0.7, 0.2, EAVE / Math.cos(PITCH) + 0.14, "shingle", { tint: SLATE, yaw: Math.PI / 2, pitch: s * PITCH });
  }
  const rise = EAVE * Math.tan(PITCH) - 0.2; gable(b, x, a + T / 2, EAVE, H, rise, T, "concrete", STONE, TX); gable(b, x, c - T / 2, EAVE, H, rise, T, "concrete", STONE);
  b.box(x, H + rise + 0.18, (a + c) / 2 + 0.2, 0.5, 0.14, c - a - 0.1, "metal", { tint: 0x5b6163 }); // A ridge wide enough to walk, from the belfry to the far end
  b.box(x, H + rise + 0.3, c - 0.2, 0.14, 1.3, 0.14, "concrete", { tint: DARK }); b.box(x, H + rise + 1.1, c - 0.2, 0.8, 0.14, 0.14, "concrete", { tint: DARK });
  cover(b, [x - HX + T, x + HX - T, a + T, c - T], 0, null, "tile", 0xa89a86); b.box(x, 0.014, a + 5, 1.6, 0.01, 9, "sandbag", { ...NOT, fine: true, tint: 0x7a2a2c });
  for (let i = 0; i < 6; i++) for (const s of [-1, 1]) b.thing(THING.pew, x + s * 2.5, a + 1.7 + i * 1.4, 0, N);
  for (const k of [2, 6.6]) b.lamp(x, k < 3 ? LOFT - 0.24 : 6.4, a + k); for (const s of [-1, 1]) b.cyl(x + s * 1.7, 0.5, a + 0.9, 0.26, 1, "y", "marble", 0xd8d2c4); b.item("med", x + 5.4, a + 3, 0); b.item("shotgun", x + 5.3, a + 8.4, 0);
}

/** The choir loft over the door, with an organ that fills its back wall. */
function loft(b: MapBuilder, x: number, z: number): void {
  const a = z + Z0, edge = a + 4.4, r = [x - HX + T, x + HX - T, a + T, edge] as const; floor(b, r, LOFT, null, "wood", OAK); b.stairsZ(edge + 5.2, edge, x - HX + T, x - HX + T + 1.3, 0, LOFT, "wood", 0x7d5a3a);
  railing(b, x - HX + T + 1.35, edge - 0.05, x + HX - T, edge - 0.05, LOFT, OAK); railing(b, x - HX + T + 1.36, edge, x - HX + T + 1.36, edge + 2.2, LOFT - 1.5, OAK); for (const s of [-1, 1]) b.box(x + s * 2, 0, edge - 0.3, 0.3, LOFT - 0.22, 0.3, "wood", { tint: OAK });
  for (const s of [-1, 1]) {
    b.box(x + s * 2.9, LOFT, a + 0.85, 3.6, 1.1, 0.9, "wood", { tint: 0x5a3a20 }); b.box(x + s * 2.9, LOFT + 1.1, a + 0.8, 3.6, 2.2, 0.5, "metal", { vis: false });
    for (let i = 0; i < 9; i++) { const tall = 2.1 - Math.abs(i - 4) * 0.28; b.cyl(x + s * (1.4 + i * 0.37), LOFT + 1.1 + tall / 2, a + 0.85, 0.15, tall, "y", "metal", i % 2 ? 0xd8d4c4 : GOLD); }
  }
  b.box(x + 3, LOFT, a + 1.55, 1.5, 0.95, 0.5, "wood", { tint: OAK }); b.box(x + 3, LOFT + 0.95, a + 1.65, 1.2, 0.04, 0.22, "plaster", { ...NOT, fine: true, tint: 0xf2eee0 }); b.thing(THING.chair, x + 3, a + 2.3, LOFT); for (let i = 0; i < 4; i++) b.thing(THING.chair, x - 3.6 + i * 0.9, a + 3, LOFT, N);
  b.item("marksman", x + 5.2, a + 3.4, LOFT); b.item("armor", x - 2, a + 2, LOFT); b.lamp(x + 2, H - 0.1, a + 2.4); b.lamp(x - 2, H - 0.1, a + 2.4);
}

/** Altar, pulpit and a carved screen, which hides the way up into the rafters. */
function sanctuary(b: MapBuilder, x: number, z: number): void {
  const c = z + Z1, s0 = c - 3.6, Y = 0.3, screen = c - 1.55; b.span(x - HX + T, x + HX - T, 0, Y, s0, c - T, "marble", { tint: 0xd8cfbd });
  b.box(x, Y, s0 + 1, 2.2, 0.95, 0.8, "marble", { tint: 0xe8e0d0 }); b.box(x, Y + 0.95, s0 + 1, 2.4, 0.03, 0.9, "plaster", { ...NOT, tint: 0xf4f0e6 }); for (const s of [-0.9, 0.9]) { b.cyl(x + s, Y + 1.2, s0 + 1, 0.05, 0.45, "y", "metal", GOLD); b.cyl(x + s, Y + 1.48, s0 + 1, 0.035, 0.12, "y", "lamp", 0xffe2a0); }
  b.box(x, Y, screen, 4.8, 5, 0.14, "wood", { tint: 0x5a3a20 }); b.box(x, Y + 5, screen, 2.8, WALK - Y - 5.2, 0.14, "wood", { tint: 0x5a3a20 });
  for (let i = -2; i <= 2; i++) { const t = i ? GLASS[i + 2]! : GOLD; b.box(x + i * 0.9, Y + 1.2, screen - 0.09, 0.62, 3 - Math.abs(i) * 0.3, 0.05, "plaster", { ...NOT, tint: t }); b.box(x + i * 0.9 + 0.38, Y, screen - 0.1, 0.07, 4.8, 0.07, "wood", { ...NOT, tint: GOLD }); } b.box(x, Y + 3.2, screen - 0.16, 0.12, 1.5, 0.06, "metal", { ...NOT, tint: GOLD }); b.box(x, Y + 4.1, screen - 0.16, 0.8, 0.12, 0.06, "metal", { ...NOT, tint: GOLD });
  hatchway(b, x, screen + 0.16, Y, WALK, 0, 1);
  b.box(x + 3.7, Y, s0 + 0.7, 1.2, 0.9, 1.2, "wood", { tint: OAK }); b.box(x + 3.7, Y + 0.9, s0 + 0.15, 1.2, 0.8, 0.1, "wood", { tint: OAK }); b.item("revolver", x - 3, s0 + 1.8, Y); b.item("armor", x + 1.7, c - 0.9, Y); b.lamp(x, 6.4, s0 + 0.8);
  for (const k of [-5.4, 5.6]) { b.box(x + k, Y, s0 + 0.5, 0.5, 0.8, 0.5, "metal", { tint: 0x3a3d3f }); for (let i = 0; i < 4; i++) b.cyl(x + k - 0.15 + (i % 2) * 0.3, Y + 0.87, s0 + 0.35 + Math.floor(i / 2) * 0.3, 0.03, 0.14, "y", "lamp", 0xffd890); }
}

function vestry(b: MapBuilder, x: number, z: number): void {
  const c = z + Z1, x0 = x + 1.2, x1 = x + HX, z1 = c + 3.4, S = { tint: STONE }; b.wallX(x0, x1, z1 - T / 2, 0, 3, T, "concrete", [{ at: x + 2.4, w: 1, y: 1.1, h: 1.1 }], S); b.wallZ(c, z1 - T, x0 + T / 2, 0, 3, T, "concrete", [{ at: c + 1.5, w: 1.2, h: 2.2 }], S); b.wallZ(c, z1 - T, x1 - T / 2, 0, 3, T, "concrete", [{ at: c + 1.5, w: 1, y: 1.1, h: 1.1 }], S);
  b.box((x0 + x1) / 2, 3.25, c + 1.75, x1 - x0 + 0.4, 0.16, 3.9, "shingle", { tint: SLATE, pitch: 0.14 }); cover(b, [x0 + T, x1 - T, c, z1 - T], 0, null, "wood", 0x8a6a45);
  wardrobe(b, x1 - T, c + 2.4, W, 0, 2); bookcase(b, x + 5.4, z1 - T, N, 1, 0, 1); dining(b, x + 3.8, c + 2.1, E, 0, 1); rug(b, x + 3.6, c + 1, 1.6, 1.2, 0, 3); picture(b, x0 + T, c + 2.7, E, 0.6, 0, 2); b.item("med", x + 4.8, c + 1, 0); b.lamp(x + 3.8, 2.9, c + 1.6);
}

/** A walk from behind the altar to the tower, above everybody's heads. */
function rafters(b: MapBuilder, x: number, z: number): void {
  const a = z + Z0 + T, end = z + Z1 - 1.4; b.span(x - 0.7, x + 0.7, WALK - 0.16, WALK, a, end, "wood", { tint: 0x7d5a3a });
  for (const k of [3, 6, 9]) { b.box(x, WALK - 0.45, a + k, 2 * (EAVE - 1.3), 0.28, 0.26, "wood", { tint: OAK }); b.box(x, WALK, a + k, 0.16, 0.06, 0.26, "wood", { ...NOT, tint: OAK }); for (const s of [-1, 1]) b.box(x + s * 1.9, WALK - 0.2, a + k, 0.2, 2.6, 0.2, "wood", { tint: OAK }); }
  b.item("bow", x, a + 7.4, WALK);
}
