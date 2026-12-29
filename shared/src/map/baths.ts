import type { MapBuilder, Opening } from "./builder";
import { lunette, vault } from "./exhibits";
import { barrels, bench, counter, dining, fridge, lockers, picture, plant, sofa, till, workplace } from "./furniture";
import { cover, floor, railing, rungs, type Rect } from "./shapes";

const W = -Math.PI / 2, E = Math.PI / 2, S = 0, N = Math.PI, F = 3.25, T = 0.3;
const BRICK = 0xd9b08c, CREAM = 0xf0ead8, TEAL = 0x5fb0ae, NAVY = 0x2f5470;
/** Height of the pool deck, where the vault springs, and how far the pool reaches. */
const D = 1.2, SPRING = 5.4, POOL: Rect = [-3.2, 3.2, -1.5, 12];

/** The Meridian Baths: a drained pool under a glazed vault, with reception, changing rooms and a cafe that looks down on it. 14 x 30 m, front to the west. */
export function baths(b: MapBuilder, x: number, z: number): void { front(b, x, z); reception(b, x, z); hall(b, x, z); pool(b, x, z); deckside(b, x, z); }

function front(b: MapBuilder, x: number, z: number): void {
  const o = { tint: BRICK }, x0 = x - 7, x1 = x + 7, z0 = z - 15, zm = z - 7, top = 2 * F, win = (at: number, y = 0.95): Opening => ({ at, w: 1.6, y, h: 1.4 });
  for (const k of [0, 1]) {
    const y = k * F, g = !k; b.wallX(x0, x1, z0 + T / 2, y, F, T, "brick", [win(x - 5), win(x - 1.4), g ? { at: x + 3.4, w: 1.7, h: 2.4 } : win(x + 3)], o);
    b.wallZ(z0 + T, zm + T / 2, x0 + T / 2, y, F, T, "brick", g ? [{ at: z - 10.6, w: 2.6, h: 2.6 }] : [win(z - 13.2), win(z - 10.6), win(z - 8.4)], o); b.wallZ(z0 + T, zm + T / 2, x1 - T / 2, y, F, T, "brick", [win(z - 12.6), win(z - 9.4)], o);
  }
  b.wallX(x0 + T, x1 - T, zm, 0, F, T, "brick", [{ at: x - 3, w: 1.8, h: 2.7 }, { at: x + 4, w: 1.8, h: 2.7 }], o); b.wallX(x0 + T, x1 - T, zm, F, F, T, "brick", [-4.4, 0, 4.4].map((k) => ({ at: x + k, w: 3.4, y: 1, h: 1.7 })), o);
  floor(b, [x0, x1, z0, zm + 0.15], top + 0.22, null, "concrete", 0xa9a698); for (const s of [z0 + 0.12, zm]) b.wallX(x0, x1, s, top + 0.22, 0.7, 0.24, "brick", [], o); for (const s of [x0 + 0.12, x1 - 0.12]) b.wallZ(z0 + 0.24, zm - 0.12, s, top + 0.22, 0.7, 0.24, "brick", [], o);
  // The way in: a tiled frame, a canopy, and three fins that rise past the roof
  for (const s of [-1.6, 1.6]) b.box(x0 - 0.1, 0, z - 10.6 + s, 0.22, 3, 0.5, "tile", { tint: TEAL }); b.span(x0 - 1.7, x0, 2.8, 3.02, z - 12.8, z - 8.4, "concrete", { tint: CREAM }); b.span(x0 - 1.72, x0 - 1.68, 2.84, 2.98, z - 12.7, z - 8.5, "lamp", { move: false, shot: false }); b.lamp(x0 - 0.9, 2.8, z - 10.6, "z");
  for (const [i, k] of [-0.7, 0, 0.7].entries()) b.box(x0 - 0.16, 3.02, z - 10.6 + k, 0.34, 5 + (i === 1 ? 1.2 : 0), 0.24, "tile", { tint: CREAM }); b.span(x0 - 1.7, x0 - 1.62, 3.02, 3.6, z - 12.8, z - 8.4, "concrete", { tint: CREAM }); b.sign("baths", x0 - 1.71, 3.3, z - 10.6, 4.3, 0.5, W);
}

function reception(b: MapBuilder, x: number, z: number): void {
  const x0 = x - 6.7, x1 = x + 6.7, z0 = z - 14.7, z1 = z - 7.15, hole: Rect = [x - 5.7, x - 1, z0, z0 + 1.4];
  cover(b, [x0, x + 1, z0, z1], 0, null, "tile", CREAM); cover(b, [x + 1.2, x1, z0, z1], 0, null, "tile", TEAL); b.wallZ(z0, z1, x + 1.1, 0, F - 0.22, 0.2, "tile", [{ at: z - 9, w: 1.6, h: 2.3 }], { tint: CREAM });
  floor(b, [x0, x1, z0, z1], F, hole, "concrete", 0xc4c0b2); cover(b, [x0, x1, z0, z1], F, hole, "tile", 0xe9e2cc); b.stairsX(x - 5.7, x - 1, z0, z0 + 1.4, 0, F, "concrete", 0xcfcabb); railing(b, x - 5.7, z0 + 1.46, x - 1, z0 + 1.46, F); railing(b, x - 5.76, z0, x - 5.76, z0 + 1.4, F);
  till(b, x + 0.9, z - 11.6, W); plant(b, x0 + 0.4, z - 8, S); bench(b, x - 5, z1 - 0.02, N, 3, 0, NAVY); picture(b, x + 1, z - 13.4, W, 1, 0, 0); b.item("med", x - 1.4, z - 10.4);
  lockers(b, x1, z - 11, W, 7, 0, 0x4f8a8c); lockers(b, x + 1.22, z - 12, E, 6, 0, 0x4f8a8c); b.box(x + 4, 0, z - 10.4, 0.5, 0.45, 3, "wood", { tint: 0xb98a5a }); b.item("shotgun", x + 5.2, z - 8.2); for (const k of [-3.4, 4]) for (const e of [-12.4, -9]) b.lamp(x + k, F - 0.22, z + e);
  // The cafe upstairs: its windows open on the pool
  counter(b, x + 5.2, z0 + 0.02, S, 2.8, F, 1); fridge(b, x + 3.2, z0 + 0.02, S, F); for (const [k, e] of [[-4.6, -9.2], [-0.4, -9.4], [3.6, -9.4]] as const) dining(b, x + k, z + e, S, F, 1); sofa(b, x1, z - 11.6, W, F, 1); workplace(b, x + 0.6, z0 + 0.02, S, F, 1); plant(b, x0 + 0.4, z - 7.6, S, F);
  for (const k of [-4, 0, 4]) b.lamp(x + k, 2 * F, z - 10.6); b.item("marksman", x + 1.6, z - 11.6, F); b.item("armor", x - 3, z - 11.8, F);
}

function hall(b: MapBuilder, x: number, z: number): void {
  const o = { tint: BRICK }, x0 = x - 7, x1 = x + 7, z0 = z - 6.85, z1 = z + 15, bays = [0, 1, 2, 3, 4, 5].map((i): Opening => ({ at: z - 4.6 + i * 3.4, w: 1.7, y: 2.2, h: 2.5 }));
  for (const s of [x0 + T / 2, x1 - T / 2]) { b.wallZ(z0, z1, s, 0, SPRING, T, "brick", bays, o); const out = Math.sign(s - x); for (let i = 0; i < 7; i++) b.box(s + out * 0.24, 0, z - 6.3 + i * 3.4, 0.24, SPRING - 0.2, 0.5, "brick", { tint: 0xc79a78 }); for (const q of bays) b.box(s + out * 0.19, 2, q.at, 0.1, 0.18, 2, "concrete", { tint: CREAM, move: false }); }
  b.wallX(x0 + T, x1 - T, z1 - T / 2, 0, SPRING, T, "brick", [{ at: x + 4.6, w: 1.6, y: D, h: 2.5 }, { at: x - 3.4, w: 2.2, y: 2.4, h: 2 }, { at: x, w: 2.2, y: 2.4, h: 2 }], o); lunette(b, x, 7, z1 - T / 2, SPRING, 3.4, BRICK); lunette(b, x, 7, z0 - 0.15, SPRING, 3.4, BRICK);
  vault(b, x, 7, z0, z1 + 0.3, SPRING, 3.4, 8, [3, 4]); b.span(x + 3.7, x + 5.5, 0, D, z1, z1 + 1.5, "concrete", { tint: 0xbab6a8 }); b.stairsX(x + 1.6, x + 3.7, z1, z1 + 1.5, 0, D, "concrete", 0xbab6a8);
  // Tiled to shoulder height inside, with a band of blue
  for (const s of [-1, 1]) { b.span(x + s * 6.68 - 0.02, x + s * 6.68 + 0.02, D, D + 0.9, z0, z1 - T, "tile", { move: false, shot: false, fine: true, tint: CREAM }); b.span(x + s * 6.66 - 0.02, x + s * 6.66 + 0.02, D + 0.76, D + 0.9, z0, z1 - T, "tile", { move: false, shot: false, fine: true, tint: NAVY }); }
  for (const k of [-3, 2.6, 8.2]) for (const s of [-1, 1]) { b.box(x + s * 2.2, 6, z + k, 0.03, 1.9, 0.03, "metal", { move: false, shot: false, tint: 0x33383a }); b.lamp(x + s * 2.2, 6, z + k, "z"); }
}

function pool(b: MapBuilder, x: number, z: number): void {
  const [a, c, e, f] = POOL, o = { tint: CREAM }, z0 = -6.85, zs = -4.6, up = [[-4, -2], [3, 5]] as const, deck: Rect[] = [[-6.7, 6.7, zs, e], [-6.7, 6.7, f, 14.7], [-6.7, a, e, f], [c, 6.7, e, f], [-6.7, up[0][0], z0, zs], [up[0][1], up[1][0], z0, zs], [up[1][1], 6.7, z0, zs]];
  for (const [p, q, r, t] of deck) b.span(x + p, x + q, 0, D, z + r, z + t, "tile", o); for (const [p, q] of up) b.stairsZ(z + z0, z + zs, x + p, x + q, 0, D, "tile", CREAM);
  b.span(x + a, x + c, 0, 0.03, z + e, z + f, "tile", { tint: TEAL, move: false }); for (const k of [-1.6, 0, 1.6]) b.span(x + k - 0.1, x + k + 0.1, 0.03, 0.036, z + e + 0.8, z + f - 0.8, "tile", { tint: NAVY, move: false, shot: false });
  for (const [p, q, r, t] of [[a - 0.35, a, e, f], [c, c + 0.35, e, f], [a - 0.35, c + 0.35, e - 0.35, e], [a - 0.35, c + 0.35, f, f + 0.35]] as const) b.span(x + p, x + q, D, D + 0.02, z + r, z + t, "tile", { tint: NAVY, move: false, shot: false });
  b.stairsZ(z + e + 2.1, z + e, x + a, x + a + 1.7, 0, D, "tile", TEAL); b.stairsZ(z + f - 2.1, z + f, x + c - 1.7, x + c, 0, D, "tile", TEAL); b.span(x + a + 0.4, x + 1.2, 0.03, 0.05, z + 5.4, z + 9, "metal", { tint: 0x2c5a66, move: false, shot: false }); // What water is left
  b.item("minigun", x + 0.6, z + 4.4); b.item("med", x - 1.8, z + 8.4); b.box(x + 1.7, 0, z + 2.4, 1.1, 0.9, 1.1, "wood", { tint: 0x9b7550, yaw: 0.4 }); b.box(x - 1.4, 0, z + 5.6, 2.2, 0.9, 0.5, "plaster", { tint: 0xd8d2c0, yaw: 0.3 }); barrels(b, x + 1.6, z + 7, 3, 0x3f6f8a);
  // Diving tower at the deep end
  const y = D + 2.6; b.span(x - 0.8, x + 0.8, y - 0.14, y, z + 10.6, z + 14.2, "concrete", o); for (const s of [-0.65, 0.65]) b.box(x + s, D, z + 13.2, 0.16, 2.5, 0.16, "metal", { tint: TEAL }); railing(b, x - 0.78, z + 12.2, x - 0.78, z + 14.2, y, TEAL); railing(b, x + 0.78, z + 12.2, x + 0.78, z + 14.2, y, TEAL); rungs(b, x, z + 14.25, D, y, 0, 1);
}

function deckside(b: MapBuilder, x: number, z: number): void {
  // Cubicles with half doors along the east side, seats and towels along the west
  const n = 7, w = 1.5, z0 = z + 0.4; for (let i = 0; i <= n; i++) b.span(x + 5.3, x + 6.66, D, D + 2.1, z0 + i * w - 0.03, z0 + i * w + 0.03, "wood", { tint: CREAM }); for (let i = 0; i < n; i++) { if (i % 3 !== 1) b.span(x + 5.3, x + 5.35, D + 0.3, D + 1.8, z0 + i * w + 0.08, z0 + (i + 1) * w - 0.08, "wood", { tint: i % 2 ? TEAL : 0xd98a5a }); b.span(x + 6.2, x + 6.66, D + 0.42, D + 0.48, z0 + i * w + 0.03, z0 + (i + 1) * w - 0.03, "wood", { tint: 0xb98a5a, move: false }); }
  for (const k of [1, 5, 9]) bench(b, x - 6.66, z + k, E, 3, D, NAVY); for (const k of [3, 7]) plant(b, x - 6.2, z + k, S, D); for (const [k, t] of [[-3.5, 0xc0453a], [12.8, 0xe0a040]] as const) { b.cyl(x - 6.6, D + 1.5, z + k, 0.36, 0.1, "x", "sandbag", t); b.cyl(x - 6.58, D + 1.5, z + k, 0.2, 0.1, "x", "plaster", CREAM); }
  b.box(x - 4.6, D, z - 3.2, 0.7, 2, 0.7, "wood", { tint: CREAM }); b.box(x - 4.6, D + 2, z - 3.2, 0.9, 0.08, 0.9, "wood", { tint: 0xc0453a }); sofa(b, x, z - 6.8, S, D, 1); b.item("armor", x + 0.6, z - 3, D); b.item("rifle", x - 4.6, z + 4, D); b.item("sniper", x + 4.4, z + 13.4, D); b.item("bow", x - 4.8, z + 13.2, D);
}
