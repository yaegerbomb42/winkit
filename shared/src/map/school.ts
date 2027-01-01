import { THING } from "../things";
import type { MapBuilder, Opening } from "./builder";
import { bookcase, counter, fridge, lockers, picture, plant, rug, sofa, workplace } from "./furniture";
import { cover, floor, hatch, hatchway, railing } from "./shapes";

const BRICK = 0xb5654f, PALE = 0xe8e0cc, GREEN = 0x2f5a48, OAK = 0xa9773f, W = -Math.PI / 2, E = Math.PI / 2, S = 0, N = Math.PI;
const HX = 12, HZ = 8, T = 0.3, IN = 0.18;
/** One storey, and the top of the roof. Walls between the corridor and the rooms stand this far from its middle; the gym begins at `GYM`. */
const F = 3.5, R = 7.2, HALL = 1.5, GYM = 4;
const NOT = { move: false, shot: false } as const, FINE = { ...NOT, fine: true } as const;

/** Winkit School: classrooms with desks that fly, a library with a way up behind the books, a gym two storeys high, and a yard. 24 x 16 m and the yard to the south. */
export function school(b: MapBuilder, x: number, z: number): void { shell(b, x, z); inside(b, x, z); hall(b, x, z); ground(b, x, z); upstairs(b, x, z); gym(b, x, z); roof(b, x, z); yard(b, x, z); }

function shell(b: MapBuilder, x: number, z: number): void {
  const o = { tint: BRICK }, win = (at: number, y = 0): Opening => ({ at, w: 1.8, y: y + 1, h: 1.5 }), both = (l: number[]): Opening[] => l.flatMap((k) => [win(x + k), win(x + k, F)]), high: Opening = { at: z, w: 4, y: 4.2, h: 1.8 };
  b.wallX(x - HX, x + HX, z - HZ + T / 2, 0, R, T, "brick", [...both([-10, -6.2, -2, 1]), { at: x + 8, w: 4, y: 4.6, h: 1.5 }], o);
  b.wallX(x - HX, x + HX, z + HZ - T / 2, 0, R, T, "brick", [...both([-10, -6.2]), { at: x - 1.4, w: 2.4, h: 2.7 }, win(x - 1.4, F), { at: x + 6.2, w: 1.6, h: 2.4 }, { at: x + 9.4, w: 3, y: 4.6, h: 1.5 }], o);
  b.wallZ(z - HZ + T, z + HZ - T, x - HX + T / 2, 0, R, T, "brick", [{ at: z, w: 1.5, h: 2.4 }, { at: z, w: 1.4, y: F + 0.95, h: 1.5 }], o); b.wallZ(z - HZ + T, z + HZ - T, x + HX - T / 2, 0, R, T, "brick", [high], o);
  for (const y of [F - 0.15, R - 0.2]) { for (const s of [-1, 1]) { b.box(x, y, z + s * (HZ + 0.05), 2 * HX + 0.2, 0.26, 0.1, "concrete", { ...NOT, tint: PALE }); b.box(x + s * (HX + 0.05), y, z, 0.1, 0.26, 2 * HZ, "concrete", { ...NOT, tint: PALE }); } }
  // The front: a porch on two posts, a clock, and the steps
  b.span(x - 3.4, x + 0.6, 2.95, 3.15, z + HZ, z + HZ + 1.8, "concrete", { tint: PALE }); for (const k of [-3.2, 0.4]) b.box(x + k, 0, z + HZ + 1.6, 0.22, 2.95, 0.22, "metal", { tint: GREEN }); b.sign("school", x - 1.4, 3.42, z + HZ + 1.6, 4, 0.55, S); b.box(x - 1.4, 3.15, z + HZ + 1.55, 4, 0.6, 0.06, "wood", { tint: GREEN });
  b.cyl(x - 1.4, 6.45, z + HZ + 0.06, 0.55, 0.12, "z", "plaster", 0xf4f0e4); b.box(x - 1.4, 6.43, z + HZ + 0.14, 0.05, 0.4, 0.02, "metal", { ...NOT, tint: 0x1d2124 }); b.box(x - 1.25, 6.42, z + HZ + 0.14, 0.3, 0.05, 0.02, "metal", { ...NOT, tint: 0x1d2124 }); b.lamp(x - 1.4, 2.95, z + HZ + 1);
}

/** Inner walls of both storeys and the floor between them. */
function inside(b: MapBuilder, x: number, z: number): void {
  const o = { tint: PALE }, door = (at: number): Opening => ({ at, w: 1.3, h: 2.3 }), x0 = x - HX + T, g = x + GYM, n0 = z - HZ + T, s1 = z + HZ - T, h = F - 0.22, dado = { ...FINE, tint: GREEN };
  cover(b, [x0, g, n0, s1], 0, null, "tile", 0xcfc8b4); floor(b, [x0, g - IN / 2, n0, s1], F, [x + 1.6, x + 3.8, z + HALL, z + 6.7], "concrete", 0xb9b4a4); cover(b, [x0, g - IN / 2, n0, s1], F, [x + 1.6, x + 3.8, z + HALL, z + 6.7], "wood", 0xb58a58);
  for (const [y, t] of [[0, h], [F, R - 0.22 - F]] as const) {
    const north = y ? [door(x - 5), door(x - 1)] : [door(x - 5), door(x + 2.6)];
    b.wallX(x0, g, z - HALL - IN / 2, y, t, IN, "plaster", north, o); b.wallX(x0, x - 4, z + HALL + IN / 2, y, t, IN, "plaster", [door(x - 5.2)], o);
    b.wallZ(n0, z - HALL - IN, x - 4 - IN / 2, y, t, IN, "plaster", [], o); b.wallZ(z + HALL + IN, s1, x - 4 - IN / 2, y, t, IN, "plaster", [], o);
    b.wallX(x0, g, z - HALL + 0.01, y, 1.05, 0.02, "plaster", north.map((q) => ({ ...q, h: 1.05 })), dado);
    for (const k of [-9.5, -6, -2]) b.lamp(x + k, y + t, z); for (const k of [-10, -6]) for (const s of [-4.6, 4.6]) b.lamp(x + k, y + t, z + s);
  }
  b.wallZ(n0, s1, g, 0, R - 0.22, IN, "plaster", [{ at: z, w: 1.8, h: 2.4 }, { at: z, w: 1.5, y: F, h: 2.3 }], o);
}

function hall(b: MapBuilder, x: number, z: number): void {
  b.stairsZ(z + 6.7, z + HALL, x + 1.6, x + 3.8, 0, F, "concrete", 0xa9a596); railing(b, x + 1.55, z + HALL, x + 1.55, z + 6.75, F, GREEN); railing(b, x + 1.55, z + 6.75, x + 3.9, z + 6.75, F, GREEN);
  rug(b, x - 1.4, z + 6.2, 2.2, 1.8, 0, 4); plant(b, x - 3.6, z + 7.2, N); b.box(x - 3.75, 0, z + 3.9, 0.4, 2, 2.6, "wood", { tint: 0x6b4526 });
  for (let r = 0; r < 3; r++) for (let i = 0; i < 4; i++) { const k = z + 3 + i * 0.6, y = 0.5 + r * 0.55; b.box(x - 3.53, y - 0.03, k, 0.08, 0.03, 0.5, "metal", { ...FINE, tint: 0x8a6a3c }); b.cyl(x - 3.5, y + 0.06, k, 0.04, 0.12, "y", "metal", 0xc99a3a); b.cyl(x - 3.5, y + 0.2, k, 0.08, 0.16, "y", "metal", r ? 0xc99a3a : 0xc8ccce); }
  for (const [k, n] of [[-9.6, 7], [-1.3, 5]] as const) lockers(b, x + k, z - HALL, S, n, 0, k < -5 ? 0x3f6a8a : 0x8a4438); lockers(b, x - 8.9, z + HALL, N, 9, 0, 0x3f6a8a); b.thing(THING.bin, x + 0.9, z - 1.1); b.thing(THING.bin, x - 11.2, z + 1.1); b.thing(THING.ball, x - 7, z + 0.4);
  b.item("smg", x - 0.4, z + 4.4); b.item("med", x - 3, z);
}

/** Rows of desks that face a blackboard on the west wall, and the teacher's. */
function classroom(b: MapBuilder, x0: number, z: number, y: number, v: number): void {
  b.box(x0 + 0.05, y + 0.9, z, 0.06, 1.3, 3.6, "wood", { ...NOT, tint: 0x6b4526 }); b.box(x0 + 0.09, y + 0.97, z, 0.03, 1.16, 3.46, "plaster", { ...NOT, tint: v % 2 ? 0x1f2a2c : 0x274a3c });
  for (let i = 0; i < 5; i++) { b.box(x0 + 0.11, y + 1.85 - i * 0.16, z - 0.9 + (i % 2) * 0.14, 0.005, 0.03, 1.1 - i * 0.12, "plaster", { ...FINE, tint: 0xe8ece4 }); b.box(x0 + 0.11, y + 1.3 + ((i * 7) % 4) * 0.13, z + 0.5 + i * 0.2, 0.005, 0.12, 0.03, "plaster", { ...FINE, tint: 0xf0d878 }); } b.box(x0 + 0.14, y + 0.86, z, 0.12, 0.04, 3.4, "wood", { ...FINE, tint: 0x8a6235 });
  b.thing(THING.desk, x0 + 1.4, z, y, W); b.thing(THING.chair, x0 + 0.75, z, y, W);
  for (let c = 0; c < 3; c++) for (let r = -1; r <= 1; r++) { const dx = x0 + 3 + c * 1.55, dz = z + r * 1.65; b.thing(THING.desk, dx, dz, y, E); b.thing(THING.chair, dx + 0.6, dz, y, E); }
  b.thing(THING.bin, x0 + 0.5, z + 2.5, y);
}

function ground(b: MapBuilder, x: number, z: number): void {
  const x0 = x - HX + T; classroom(b, x0, z - 4.6, 0, 0); classroom(b, x - 4 + 0.02, z - 4.6, 0, 1); bookcase(b, x - 7.9, z - HZ + T, S, 1, 0, 2); b.item("armor", x - 4.8, z - 2.4); b.item("rifle", x + 3.2, z - 6.6);
  // Science, across the corridor: benches, glass and a skeleton
  counter(b, x - 8.4, z + HZ - T, N, 3.4, 0, 1); fridge(b, x - 11, z + HZ - T, N);
  for (const [i, k] of [3.2, 5.2].entries()) for (const e of [-9.6, -7]) { b.box(x + e, 0, z + k, 1.9, 0.86, 0.7, "wood", { tint: 0x5f6b70 }); b.box(x + e, 0.86, z + k, 2, 0.05, 0.8, "marble", { ...NOT, tint: 0x24282a }); for (let q = 0; q < 3; q++) b.cyl(x + e - 0.6 + q * 0.5, 1, z + k + 0.1, 0.06, 0.2, "y", "lamp", [0x5fd08a, 0x6fb0e8, 0xe87a6a][(q + i) % 3]!); b.thing(THING.chair, x + e, z + k + 0.75); }
  const sx = x - 11.2, sz = z + 2.2, bone = { ...FINE, tint: 0xf0ead8 }; b.box(sx, 0, sz, 0.05, 1.5, 0.05, "metal", { ...FINE, tint: 0x55595c }); b.box(sx, 1.58, sz, 0.17, 0.22, 0.2, "plaster", bone); for (let i = 0; i < 5; i++) b.box(sx, 1.05 + i * 0.09, sz, 0.18, 0.025, 0.34 - Math.abs(i - 2) * 0.03, "plaster", bone); b.box(sx, 0.9, sz, 0.14, 0.1, 0.28, "plaster", bone); for (const s of [-1, 1]) { b.box(sx, 0.1, sz + s * 0.1, 0.05, 0.8, 0.05, "plaster", bone); b.box(sx, 0.85, sz + s * 0.24, 0.045, 0.6, 0.045, "plaster", bone); }
  b.item("med", x - 4.8, z + 6.6);
}

function upstairs(b: MapBuilder, x: number, z: number): void {
  const x0 = x - HX + T, n0 = z - HZ + T; classroom(b, x0, z - 4.6, F, 1); b.item("revolver", x - 4.8, z - 6.8, F);
  // Library. Between the last two bookcases one can slip through to the store room, where the ladder to the roof is
  cover(b, [x - 3.9, x + 1.8, n0, z - HALL - IN], F + 0.014, null, "sandbag", 0x5a3a34); for (const k of [-2.9, -0.2]) bookcase(b, x + k, n0, S, 1.5, F, k > -1 ? 1 : 2); for (const [i, k] of [-5.6, -4].entries()) { bookcase(b, x - 2.3, z + k, S, 2, F, i); bookcase(b, x - 2.3, z + k - 0.02, N, 2, F, i + 2); }
  b.wallZ(n0, z - HALL - IN, x + 1.9, F, R - 0.22 - F, IN, "plaster", [{ at: z - 6.9, w: 1, h: 2.1 }], { tint: PALE }); for (const k of [-5.6, -3.7]) bookcase(b, x + 1.8, z + k, W, 1.5, F, 3); b.thing(THING.desk, x + 0.4, z - 3.1, F); b.thing(THING.chair, x + 0.4, z - 2.5, F); b.lamp(x - 1, R - 0.22, z - 4.8);
  hatchway(b, x + 2.95, z - 3.2, F, R, 0, -1); b.thing(THING.crate, x + 3.4, z - 2.4, F); b.thing(THING.crate, x + 2.5, z - 2.3, F); b.thing(THING.ball, x + 3.5, z - 7, F); b.item("armor", x + 3.3, z - 5.4, F); b.lamp(x + 2.9, R - 0.22, z - 6.4); b.item("marksman", x - 0.9, z - 5.2, F);
  // Staff room
  sofa(b, x - 11.6, z + 4.4, E, F, 1, 2); workplace(b, x - 6, z + HZ - T, N, F, 1); workplace(b, x - 8.2, z + HZ - T, N, F, 0); rug(b, x - 9.4, z + 4.4, 2.2, 2.6, F, 2); counter(b, x - 9.6, z + HALL + IN, S, 2, F, 0); picture(b, x - 4.2, z + 5, W, 1, F, 1); b.item("bow", x - 7.6, z + 4, F); sofa(b, x - 3.9, z + 4.6, E, F, 3, 2); plant(b, x - 3.5, z + 7.2, N, F); b.item("med", x - 1, z + 3.4, F);
}

function gym(b: MapBuilder, x: number, z: number): void {
  const g = x + GYM + IN / 2, e = x + HX - T, n0 = z - HZ + T, s1 = z + HZ - T, mid = x + 8.6, line = { ...FINE, tint: 0xf2eee0 }; cover(b, [g, e, n0, s1], 0, null, "wood", 0xd09a58);
  for (const k of [-7, 0, 7]) b.box(mid, 0.014, z + k, 5.4, 0.008, 0.06, "plaster", line); for (const s of [-1, 1]) { b.box(mid + s * 2.7, 0.014, z, 0.06, 0.008, 14, "plaster", line); b.box(mid, 0.014, z + s * 4.2, 2.4, 0.008, 0.06, "plaster", line); for (const q of [-1.2, 1.2]) b.box(mid + q, 0.014, z + s * 5.6, 0.06, 0.008, 2.8, "plaster", line); }
  for (const s of [-1, 1]) hoop(b, mid, z + s * (HZ - T - 0.5), s);
  // A gallery along the corridor side, to shoot from and to jump off
  floor(b, [g, g + 1.5, n0, s1], F, null, "wood", 0x8a6235); railing(b, g + 1.47, n0, g + 1.47, s1, F, GREEN); for (const k of [-5, 0, 5]) b.box(g + 1.4, 0, z + k, 0.16, F - 0.22, 0.16, "metal", { tint: GREEN });
  for (let i = 0; i < 4; i++) { const w = 0.55; b.span(e - (4 - i) * w, e - (3 - i) * w, 0, 0.36 * (i + 1), z - 3.6, z + 3.6, "wood", { tint: i % 2 ? 0x9b6b3a : OAK }); }
  for (let i = 0; i < 5; i++) b.thing(THING.ball, mid - 2.4 + i * 0.7, z + 1.5 - (i % 3) * 1.3); for (const [dx, dz] of [[-3.6, -6.9], [-3.6, -6], [-2.7, -6.9]] as const) b.thing(THING.crate, mid + dx, z + dz); b.thing(THING.crate, mid - 3.6, z - 6.9, 0.8);
  b.box(e - 0.6, 0, z + 5.4, 1, 0.3, 2, "sandbag", { tint: 0x3f6fb0 }); for (const k of [-4.5, 0, 4.5]) b.lamp(mid, R - 0.22, z + k, "z"); b.item("med", mid + 2, z - 5.4); b.item("minigun", mid - 2.8, z + 6.4); b.item("pistol", g + 0.7, z - 5.6, F);
}
function hoop(b: MapBuilder, x: number, z: number, s: number): void {
  b.box(x, 2.9, z, 1.7, 1.1, 0.06, "plaster", { tint: 0xf4f2ea }); b.box(x, 3.05, z - s * 0.04, 0.6, 0.45, 0.02, "metal", { ...NOT, tint: 0xd05a2a }); b.box(x, 3.2, z + s * 0.25, 0.1, 0.1, 0.5, "metal", { ...NOT, tint: 0x4a5052 });
  for (const k of [-0.25, 0.25]) { b.box(x + k, 3.05, z - s * 0.33, 0.03, 0.03, 0.5, "metal", { ...NOT, tint: 0xd05a2a }); b.box(x, 3.05, z - s * 0.33 + k, 0.5, 0.03, 0.03, "metal", { ...NOT, tint: 0xd05a2a }); } for (const k of [-0.2, 0, 0.2]) b.box(x + k, 2.7, z - s * 0.33, 0.015, 0.35, 0.4, "plaster", { ...FINE, tint: 0xf4f2ea });
}

function roof(b: MapBuilder, x: number, z: number): void {
  const hole = hatch(x + 2.95, z - 3.2, 0, -1); floor(b, [x - HX + T, x + HX - T, z - HZ + T, z + HZ - T], R, hole, "concrete", 0x9a978a);
  for (const s of [-1, 1]) { b.wallX(x - HX, x + HX, z + s * (HZ - 0.12), R, 0.85, 0.24, "brick", [], { tint: BRICK }); b.wallZ(z - HZ + 0.24, z + HZ - 0.24, x + s * (HX - 0.12), R, 0.85, 0.24, "brick", [], { tint: BRICK }); }
  // Somebody has made themselves at home up here
  for (const [dx, dz] of [[-7, -3], [-3.4, 5], [7, 3]] as const) { b.box(x + dx, R, z + dz, 2.2, 1.15, 1.5, "metal", { tint: 0x9aa3a6 }); b.cyl(x + dx, R + 1.2, z + dz, 0.5, 0.12, "y", "metal", 0x3a4043); }
  for (const k of [-10.6, -8.8]) { b.box(x + k, R, z + 5.6, 1.2, 0.45, 2.6, "wood", { tint: 0x8a6235 }); b.box(x + k, R + 0.45, z + 5.6, 1, 0.3, 2.4, "grass", { ...NOT, tint: 0x6f9a4c }); }
  rug(b, x + 1.6, z + 3.6, 2.6, 2, R, 1); sofa(b, x + 1.6, z + 5, N, R, 4, 2); b.thing(THING.crate, x + 1.6, z + 3, R); b.thing(THING.chair, x + 0.2, z + 3, R, W); b.item("launcher", x + 9.8, z - 5.8, R); b.item("armor", x - 10, z - 6, R);
  b.box(x + 10.4, R, z + 6.2, 0.1, 6, 0.1, "metal", { tint: 0xc8ccce }); b.box(x + 11.1, R + 4.9, z + 6.2, 1.4, 0.9, 0.03, "plaster", { ...NOT, tint: 0x2f6aa8 });
}

function yard(b: MapBuilder, x: number, z: number): void {
  const a = z + HZ, c = z + 18.6, line = { ...FINE, tint: 0xf2eee0 }; b.span(x - 12, x + 12, 0, 0.018, a, c, "asphalt", { move: false, tint: 0xb9b4a8 });
  for (const [x0, x1] of [[-12, -2.8], [0, 12]] as const) { railing(b, x + x0, c, x + x1, c, 0, GREEN); } for (const k of [-2.8, 0]) b.box(x + k, 0, c, 0.4, 1.6, 0.4, "brick", { tint: BRICK }); for (const s of [-1, 1]) railing(b, x + s * 12, a + 0.1, x + s * 12, c, 0, GREEN);
  // Half a court, hopscotch, and a row of bicycles nobody came back for
  b.box(x + 7, 0, a + 0.9, 0.16, 3.4, 0.16, "metal", { tint: 0x4a5052 }); hoop(b, x + 7, a + 1.1, -1); b.box(x + 7, 0.018, a + 5.6, 6, 0.006, 0.06, "plaster", line); for (const s of [-1, 1]) { b.box(x + 7 + s * 3, 0.018, a + 3.2, 0.06, 0.006, 4.8, "plaster", line); b.box(x + 7 + s * 1.2, 0.018, a + 2.6, 0.06, 0.006, 3.4, "plaster", line); } b.box(x + 7, 0.018, a + 4.3, 2.4, 0.006, 0.06, "plaster", line);
  for (let i = 0; i < 7; i++) for (const k of i % 3 === 2 ? [-0.3, 0.3] : [0]) b.box(x - 6 + k, 0.018, a + 2.4 + i * 0.62, 0.55, 0.006, 0.55, "plaster", { ...FINE, tint: [0xe8b84a, 0x6fb0d8, 0xd87a6a][i % 3]! });
  for (let i = 0; i < 4; i++) { const k = z + HZ + 3 + i * 0.9; for (const e of [0, 1.05]) b.cyl(x - 11.2 + e, 0.34, k, 0.33, 0.05, "z", "metal", 0x24282a); b.box(x - 10.7, 0.5, k, 0.9, 0.06, 0.05, "metal", { ...FINE, tint: [0xb8433a, 0x3f6fb0, 0x4d8f5f, 0xd9a63a][i]! }); b.box(x - 10.95, 0.55, k, 0.05, 0.35, 0.05, "metal", { ...FINE, tint: 0x4a5052 }); b.box(x - 10.95, 0.9, k, 0.24, 0.06, 0.12, "sandbag", { ...FINE, tint: 0x24282a }); }
  for (const [dx, dz] of [[3, 7], [5, 8.6], [9.6, 7.4]] as const) b.thing(THING.cone, x + dx, a + dz); for (const [dx, dz] of [[6.4, 4], [8, 6.6], [-4, 8]] as const) b.thing(THING.ball, x + dx, a + dz); b.thing(THING.bin, x + 1.4, a + 1); b.thing(THING.desk, x + 2.6, a + 4, 0, 0.5); b.thing(THING.chair, x + 2.9, a + 4.9, 0, 0.3);
}
