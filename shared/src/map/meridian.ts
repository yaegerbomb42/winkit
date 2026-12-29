import { mulberry } from "../math";
import { FUEL } from "../scenery";
import { branding } from "./brand";
import { bridge } from "./bridge";
import { MapBuilder, type GameMap, type Material, type Opening } from "./builder";
import { bookcase, picture } from "./furniture";
import { baths } from "./baths";
import { CANYON, canyon, joined, rift } from "./canyon";
import { cinema, fireStation, lighthouse, lodge, observatory, terminal, windmill } from "./landmarks";
import { museum } from "./museum";
import { pagoda } from "./pagoda";
import { diner, glasshouse, graveyard, maze, treewalk } from "./places";
import { cover, lining, railing, type Rect } from "./shapes";
import { PLANS, furnish, type Use } from "./rooms";
import { ammoBoxes, container, crate, hesco, jersey, rifles, sandbags, shelf, tank, truck, waterTower } from "./props";

/*
 * MERIDIAN: 470 x 296 m, the battle royale map. North is -Z.
 *
 *   Airfield        | Pinewood  |      |   hill   | Power station
 *   ----------------+--- road --|      |-- road --+----------------
 *   Village         | Downtown  ==bridge==  town  | Rail yard
 *   ----------------+--- road --|      |-- road --+----------------
 *   Farm            | Army camp |canyon|   camp   | Container port
 *
 * All of it is laid out here as one piece, 410 m wide. At the end the halves either side of x = 0 are pulled
 * apart and the canyon goes in between: add CANYON.half to these coordinates, away from the middle, to get the map's.
 */
const X = 205, Z = 148, F = 3.25;
const OLIVE = 0x6f7357, TAN = 0xb09a76, RUST = 0x8b5a44, BLUE = 0x4f6f86, GREY = 0x8c9296, RED = 0x96503c, SAND = 0xc9b48a, WOOD = 0x9b7950;
const CARGO = [OLIVE, TAN, RUST, BLUE, GREY, RED, 0x5b7f6b, SAND];

/** Wall colours indoors, by what the building is for. */
const PAINT = { home: [0xf0e6d0, 0xd5dfd8, 0xe9d3c0, 0xd9dde6], shop: [0xefe9da, 0xdfe6e0], office: [0xe6e8e6, 0xdfe0d4], army: [0xc9cdb8, 0xd3d0c0] } as const;

interface House { x: number; z: number; w: number; d: number; floors: number; mat: Material; tint: number; doors?: string; roof?: boolean; shop?: boolean; use?: Use }

/** Ground kept clear round the landmarks, for their doors, porches and overhangs: middle and half sizes. */
const LANDMARK_PLOTS = [[-22, -65, 15.5, 11.5], [-176, -66, 8, 10], [-130, -67, 20.5, 11.5], [-52, -99, 12, 8], [168, 133, 6, 6.5], [-89, 79, 7, 7.5], [83, 27, 9.5, 13.5], [83, -103, 8.5, 10], [-178, 61.5, 13, 6.5], [-97, 17, 11, 9], [-124, 138.6, 19, 7], [-42, -139, 34, 3], [-90, -32.2, 14.2, 12.6], [84, -25.3, 9, 16.6], [-88.4, 37, 12.2, 8.6]] as const;

/** What grows outside the pinewood. */
/** Around which places drums of fuel stand. */
const FUEL_STOPS = [[110, -12], [150, -25], [185, 5], [112, 104], [160, 92], [18, 104], [-26, 118], [-148, 0], [-118, 24], [-168, 96], [-80, 66], [98, 34], [66, -62], [-34, -62], [34, -112], [-92, -88], [-160, -100], [62, 62], [-42, 22], [165, -100]] as const;
const LEAFY = ["oak", "birch", "oak", "tree", "birch"] as const;

export function buildMeridian(): GameMap {
  const b = new MapBuilder("Meridian", "meridian", X, Z), R = mulberry(2027), pick = <T>(a: readonly T[]) => a[Math.floor(R() * a.length)]!;
  const M = { move: false }, N = { move: false, shot: false };

  // ---- Ground and the cliffs around it
  b.span(-X - 4, X + 4, -1, 0, -Z - 4, Z + 4, "grass");
  for (let i = 0; i < 2; i++) {
    const s = i ? 1 : -1;
    for (let x = -X; x < X; x += 9) { const h = 7 + R() * 6; b.box(x + 4.5, 0, s * (Z + 1.6 + R() * 0.8), 9.6, h, 4.4, "rock", { yaw: (R() - 0.5) * 0.12, tint: 0xd8cfc0 }); }
    for (let z = -Z; z < Z; z += 9) { const h = 7 + R() * 6; b.box(s * (X + 1.6 + R() * 0.8), 0, z + 4.5, 4.4, h, 9.6, "rock", { yaw: (R() - 0.5) * 0.12, tint: 0xd8cfc0 }); }
  }

  // ---- Roads: a ring road, two streets through it, markings
  const roadX = (x0: number, x1: number, z: number, w = 8) => { b.span(x0, x1, 0, 0.02, z - w / 2, z + w / 2, "asphalt", M); for (let x = x0 + 3; x < x1 - 3; x += 8) b.span(x, x + 3, 0.02, 0.026, z - 0.08, z + 0.08, "plaster", { ...N, tint: 0xd9d2bd }); };
  const roadZ = (z0: number, z1: number, x: number, w = 8) => { b.span(x - w / 2, x + w / 2, 0, 0.022, z0, z1, "asphalt", M); for (let z = z0 + 3; z < z1 - 3; z += 8) b.span(x - 0.08, x + 0.08, 0.022, 0.028, z, z + 3, "plaster", { ...N, tint: 0xd9d2bd }); };
  roadX(-190, 190, -50); roadX(-190, 190, 50); roadZ(-46, 46, -70); roadZ(-46, 46, 70); roadX(-66, 66, 0, 7); roadZ(-120, -54, 70, 7); roadZ(54, 130, 70, 7); roadZ(54, 125, -70, 7); roadZ(-104, -54, -70, 7);

  // ---- Buildings you can go into, floor by floor, up to the roof
  const slab = (x0: number, x1: number, z0: number, z1: number, y: number, hole: [number, number, number, number] | null) => {
    const o = { tint: 0xc4c2b8 }, put = (a: number, c: number, e: number, f: number) => { if (c - a > 0.02 && f - e > 0.02) b.span(a, c, y - 0.22, y, e, f, "concrete", o); };
    if (!hole) { put(x0, x1, z0, z1); return; }
    const [a, c, e, f] = hole; put(x0, x1, z0, e); put(x0, x1, f, z1); put(x0, a, e, f); put(c, x1, e, f);
  };
  const house = (h: House) => {
    const { x, z, w, d, floors, mat } = h, T = 0.28, x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, doors = h.doors ?? "NS", W = { tint: h.tint }, I = { tint: 0xd8d6cc };
    const a = x0 + 1.7, c = a + 4.7, lane = (k: number): [number, number] => k % 2 ? [z1 - T - 2.85, z1 - T - 1.45] : [z1 - T - 1.4, z1 - T];
    for (let k = 0; k < floors; k++) {
      const y = k * F, H = F - 0.22, win = (n0: number, n1: number, door: number | null, wide = 1.5): Opening[] => {
        const out: Opening[] = [], len = n1 - n0, n = Math.max(1, Math.floor(len / 3.6));
        for (let i = 0; i < n; i++) { const at = n0 + (len * (i + 0.5)) / n; if (door !== null && Math.abs(at - door) < 1.9) continue; out.push({ at, w: wide, y: 0.95, h: 1.25 }); }
        if (door !== null) out.push({ at: door, w: 1.7, h: 2.35 }); return out;
      };
      const g = k === 0, mx = x + (w > 9 ? 1.2 : 0), mz = z - 0.6, inside = [x0 + T, x1 - T, z0 + T, z1 - T] as const;
      const ops = {
        n: h.shop && g ? [{ at: x, w: 1.8, h: 2.35 }, { at: x - w * 0.3, w: w * 0.26, y: 0.6, h: 1.8 }, { at: x + w * 0.3, w: w * 0.26, y: 0.6, h: 1.8 }] : win(x0, x1, g && doors.includes("N") ? mx : null),
        s: win(x0, x1, g && doors.includes("S") ? x1 - 2 : null), w: win(z0 + T, z1 - T, g && doors.includes("W") ? mz : null), e: win(z0 + T, z1 - T, g && doors.includes("E") ? mz : null),
      };
      b.wallX(x0, x1, z0 + T / 2, y, H, T, mat, ops.n, W); b.wallX(x0, x1, z1 - T / 2, y, H, T, mat, ops.s, W); b.wallZ(z0 + T, z1 - T, x0 + T / 2, y, H, T, mat, ops.w, W); b.wallZ(z0 + T, z1 - T, x1 - T / 2, y, H, T, mat, ops.e, W);
      const use = h.shop ? "shop" : h.use ?? (mat === "concrete" ? "office" : "home"), hues = PAINT[use]; lining(b, inside, y, H, hues[Math.abs(Math.round(x + z + k)) % hues.length]!, ops);
      const last = k === floors - 1, up = !last || h.roof !== false, [e, f] = lane(k);
      slab(x0, x1, z0, z1, y + F, up ? [a - 0.1, c, e, f] : null);
      const [ea, fa] = lane(k + 1), under: Rect | null = g ? null : [a - 0.1, c, ea, fa]; cover(b, inside, y, under, use === "home" || (use === "shop" && !g) ? "wood" : "concrete", use === "home" ? [0xc79a68, 0xa9794c, 0xd0ab7c][Math.abs(Math.round(x)) % 3]! : 0xcfcabb);
      cover(b, inside, y + H - 0.016, up ? [a - 0.1, c, e, f] : null, "plaster", 0xf1eee6);
      if (up) { const dir = k % 2; b.stairsX(dir ? c : a, dir ? a : c, e, f, y, F, "concrete", 0xb9b6aa); }
      // A cross wall makes two rooms; furniture leaves the doorways clear
      if (w > 9 && d > 8) b.wallZ(z0 + T, z1 - T - 3.1, x - 0.6, y, H, 0.18, "plaster", [{ at: z0 + T + (d - 3.6) * 0.6, w: 1.5, h: 2.3 }], I);
      b.lamp(x + w * 0.22, y + H, z - d * 0.12); if (w > 9) b.lamp(x - w * 0.28, y + H, z - d * 0.12);
      // Furniture fills the north end of both rooms; everything south of it stays open to walk through
      const plan = PLANS[use], [west, east] = plan[Math.min(k, plan.length - 1)]!, v = Math.abs(Math.round(x * 3 + z * 7)) + k, za = z0 + T + 0.03, zb = z - 1.6, way = g && (h.shop || doors.includes("N"));
      furnish(b, west, { x0: x0 + T + 0.03, x1: x - 0.69, z0: za, z1: zb, y, outer: -1, inner: true }, v); furnish(b, east, { x0: way ? x + 2.3 : x - 0.51, x1: x1 - T - 0.03, z0: za, z1: zb, y, outer: 1, inner: !way }, v + 1);
      if (d > 11) bookcase(b, x1 - T - 0.03, z + 1.5, -Math.PI / 2, 1.1, y, v + 2); picture(b, x - 0.69, z1 - T - 3.6, -Math.PI / 2, 0.8, y, v);
      if (R() < 0.42) b.item(pick(["med", "med", "armor", "smg"] as const), x + w * 0.24, z - d * 0.05, y);
      b.item((["rifle", "shotgun", "sniper", "smg", "bow", "revolver", "tomahawk", "marksman", "minigun", "launcher", "pistol"] as const)[Math.abs(Math.round(x + z + k * 3)) % 11]!, x + 0.4, z + 0.4, y);
    }
    const top = floors * F, P = 0.75;
    b.wallX(x0, x1, z0 + 0.1, top, P, 0.2, mat, [], W); b.wallX(x0, x1, z1 - 0.1, top, P, 0.2, mat, [], W); b.wallZ(z0 + 0.2, z1 - 0.2, x0 + 0.1, top, P, 0.2, mat, [], W); b.wallZ(z0 + 0.2, z1 - 0.2, x1 - 0.1, top, P, 0.2, mat, [], W);
    if (w > 9) { b.box(x + w * 0.25, top, z - d * 0.2, 1.8, 1.1, 1.4, "metal", { tint: GREY }); b.cyl(x - w * 0.3, top + 1.6, z - d * 0.3, 0.04, 3.2, "y", "metal", 0x555555); }
    b.span(x0 - 0.1, x1 + 0.1, 0, 0.35, z0 - 0.1, z0, "concrete", N); b.span(x0 - 0.1, x1 + 0.1, 0, 0.35, z1, z1 + 0.1, "concrete", N);
    if (floors > 1) for (const s of [z0 - 0.06, z1 + 0.06]) b.span(x0 - 0.06, x1 + 0.06, F - 0.24, F - 0.02, s - 0.06, s + 0.06, "concrete", N);
  };
  /** A pitched roof over a single storey. */
  const cottage = (x: number, z: number, w: number, d: number, mat: Material, tint: number, roof: number) => {
    house({ x, z, w, d, floors: 1, mat, tint, roof: false, doors: R() < 0.5 ? "NS" : "NW" });
    const run = d / 2 + 0.5, rise = 1.9, ang = Math.atan2(rise, run), len = Math.hypot(run, rise);
    for (const s of [-1, 1]) b.box(x, F + 0.75 + rise / 2 - 0.4, z + s * run / 2, w + 0.8, 0.14, len, "wood", { tint: roof, yaw: 0, pitch: s * ang });
    for (const s of [-1, 1]) for (let i = 0; i < 6; i++) b.box(x + s * (w / 2 - 0.1), F + 0.6 + i * 0.28, z, 0.18, 0.29, d * (1 - (i + 0.6) / 6.6), mat, { tint });
    b.box(x + w * 0.3, F + 0.7, z + d * 0.2, 0.7, 2.4, 0.7, "brick", { tint: 0xc9a08c });
  };

  // ---- Downtown: four blocks around two crossing streets
  const B = [0xd8cbbb, 0xb9b3a6, 0xc7b79c, 0xa9aaa2, 0xd6c3b4, 0xc2bdb0];
  for (const [x, z, w, d, n, m, shop] of [
    [-20, -14, 16, 12, 3, "brick", 1], [-42, -13, 14, 11, 2, "plaster", 0], [-20, -34, 15, 12, 4, "plaster", 0], [-44, -34, 16, 13, 3, "brick", 0],
    [20, -14, 16, 12, 4, "concrete", 1], [43, -14, 15, 12, 2, "brick", 1], [21, -35, 16, 12, 2, "brick", 0], [45, -34, 14, 12, 3, "plaster", 0],
    [-20, 15, 16, 12, 2, "plaster", 0], [-43, 16, 16, 12, 4, "brick", 0], [-22, 35, 14, 12, 3, "concrete", 0], [-45, 36, 14, 11, 2, "brick", 0],
    [20, 35, 16, 12, 3, "brick", 0], [44, 34, 15, 12, 4, "plaster", 0], [45, 13, 14, 11, 3, "brick", 0],
  ] as const) house({ x, z, w, d, floors: n, mat: m, tint: pick(B), doors: z > 0 ? "NSE" : "NSW", shop: !!shop });
  // The square: a stopped clock tower, benches and burnt-out cars
  b.span(8, 34, 0, 0.03, 7, 23, "concrete", { ...M, tint: 0xbdb8aa }); b.box(20, 0, 15, 3.4, 13, 3.4, "brick", { tint: 0xcdb7a4 }); b.box(20, 13, 15, 4.2, 0.5, 4.2, "concrete"); b.box(20, 13.5, 15, 2.6, 2.4, 2.6, "metal", { tint: 0x4c5c58 }); b.span(18.2, 21.8, 0, 0.6, 13.2, 16.8, "concrete");
  for (const s of [0, Math.PI]) b.sign("cross", 20, 10.6, 15 + (s ? -1.72 : 1.72), 1.8, 1.8, s);
  b.item("shotgun", 23.4, 15); b.item("rifle", 18.2, 12.4); b.item("sniper", 22.6, 18.1);
  const car = (x: number, z: number, yaw: number, tint: number) => {
    const c = Math.cos(yaw), s = Math.sin(yaw), part = (lx: number, y: number, lz: number, sx: number, sy: number, sz: number, t = tint, solid = true) => b.box(x + lx * c + lz * s, y, z - lx * s + lz * c, sx, sy, sz, "metal", { yaw, tint: t, move: solid, shot: solid });
    part(0, 0.35, 0, 1.75, 0.55, 4.2); part(0, 0.9, 0.25, 1.55, 0.55, 2.2, 0x22282a); part(0, 1.43, 0.25, 1.5, 0.06, 1.9, tint, false);
    for (const e of [-0.82, 0.82]) for (const q of [-1.35, 1.35]) part(e, 0, q, 0.22, 0.62, 0.62, 0x191919, false);
  };
  for (const [x, z, r] of [[-6, -22, 0.1], [6, 28, -0.2], [-31, 2, 1.5], [33, -2.2, 1.7], [-72, -20, 0], [68.5, 21, 0.15], [-14, -48.6, 1.6], [52, 51.6, 1.45], [-118, 49, 1.7], [120, -51.5, 1.5], [12, 1.8, 1.9]] as const) car(x, z, r, pick([0x6b4a3c, 0x4d5a62, 0x7b7a6c, 0x5b3530, 0x3f4a42]));
  for (const [x, z, r] of [[-6, 11, 0], [6, -11, 0.2], [10, -3, 1.5], [-10, 3, 1.6], [-65, 3, 0.1], [66, -4, 0]] as const) jersey(b, x, z, r);
  tank(b, -8, 43, 0.7); truck(b, -58, -4.5, 1.6);

  // The edge of the canyon: a paved promenade, a rail, and barriers where the ring road used to go on
  for (const s of [-1, 1]) {
    for (const [z0, z1] of [[-46, -7.8], [7.8, 46]] as const) { b.span(Math.min(s * 0.4, s * 10.5), Math.max(s * 0.4, s * 10.5), 0, 0.025, z0, z1, "concrete", { ...M, tint: 0xb3ada0 }); railing(b, s * 0.6, z0, s * 0.6, z1, 0, 0x7d3a2a); }
    for (const z of [-50, 50]) for (const o of [-2.4, 0, 2.4]) jersey(b, s * 2.2, z + o, Math.PI / 2 + (o ? 0.12 : -0.08));
  }

  // ---- Airfield: runway, three hangars, a control tower, a cargo plane that never left
  b.span(-198, -84, 0, 0.02, -134, -118, "asphalt", M); for (let x = -194; x < -90; x += 12) b.span(x, x + 6, 0.02, 0.027, -126.3, -125.7, "plaster", { ...N, tint: 0xe6dfcb }); b.span(-196, -86, 0, 0.015, -118, -84, "concrete", { ...M, tint: 0xb3b0a4 });
  b.map.stage = { x: -150, z: -122, yaw: Math.PI };
  const hangar = (x: number, z: number, w = 20, d = 18, tint = 0x8d948f) => {
    const h = 7, S = { tint };
    b.wallX(x - w / 2, x + w / 2, z - d / 2, 0, h, 0.25, "metal", [{ at: x, w: w * 0.6, h: 5.2 }], S); b.wallX(x - w / 2, x + w / 2, z + d / 2, 0, h, 0.25, "metal", [{ at: x + w * 0.3, w: 1.8, h: 2.4 }, { at: x - w * 0.2, w: 4, y: 3.6, h: 1.4 }], S);
    for (const s of [-1, 1]) b.wallZ(z - d / 2, z + d / 2, x + s * w / 2, 0, h, 0.25, "metal", [{ at: z + d * 0.2, w: 1.7, h: 2.4 }], S);
    b.span(x - w / 2 - 0.4, x + w / 2 + 0.4, h, h + 0.25, z - d / 2 - 0.4, z + d / 2 + 0.4, "metal", { tint: 0x767c78 }); b.span(x - w / 2, x + w / 2, 0, 0.02, z - d / 2, z + d / 2, "concrete", { ...M, tint: 0xa9a69a });
    for (const o of [-0.25, 0.25]) { b.span(x - w / 2, x + w / 2, h - 0.35, h, z + d * o - 0.12, z + d * o + 0.12, "metal", { ...M, tint: 0x5f655f }); b.lamp(x - w * 0.22, h - 0.4, z + d * o); b.lamp(x + w * 0.22, h - 0.4, z + d * o); }
    b.span(x - w / 2 + 0.2, x - w / 2 + 3, 3.1, 3.22, z - d / 2 + 0.2, z + d / 2 - 6, "metal", { tint: 0x62686a }); b.stairsZ(z + d / 2 - 0.8, z + d / 2 - 6, x - w / 2 + 0.3, x - w / 2 + 1.7, 0, 3.22, "metal", 0x62686a); b.item("armor", x - w / 2 + 1.6, z - d / 4, 3.22);
  };
  hangar(-180, -90); hangar(-150, -90, 22, 18, 0x7f8a92); hangar(-118, -91, 20, 16, 0x94897a);
  truck(b, -151, -90, 0.4); crate(b, -183, -86, 1.4); crate(b, -181.4, -86.5, 1.2, 0.3); container(b, -114, -93, "z", BLUE); ammoBoxes(b, -124, -94, 0, 0.4);
  house({ x: -94, z: -96, w: 11, d: 11, floors: 4, mat: "concrete", tint: 0xc9c6ba, doors: "NSEW", use: "army" }); b.cyl(-97, 4 * F + 4, -98, 0.08, 8, "y", "metal", 0xa8483a);
  { // Cargo plane: the hold is open at the back and runs through to the cockpit
    const x = -132, z = -126, G = { tint: 0x8b918b }, L = 13;
    b.span(x - L, x + L, 1, 1.2, z - 1.8, z + 1.8, "metal", { tint: 0x6d726c }); for (const s of [-1, 1]) { b.wallX(x - L, x + L, z + s * 1.8, 1.2, 2.6, 0.16, "metal", [{ at: x - L + 3, w: 1.3, h: 2.1 }, ...[-6, -2, 2, 6, 10].map((o) => ({ at: x + o, w: 0.6, y: 1.2, h: 0.6 }))], G); b.box(x + L * 0.1, 3.75, z + s * 1.4, 2 * L * 0.98, 0.16, 1.1, "metal", { ...G, pitch: s * 0.6 }); }
    b.span(x - L, x + L, 4.05, 4.2, z - 1.15, z + 1.15, "metal", G); b.stairsX(x + L + 2.6, x + L, z - 1.7, z + 1.7, 0, 1.2, "metal", 0x6d726c);
    b.span(x - L - 1.6, x - L, 1, 3.6, z - 1.5, z + 1.5, "metal", G); b.span(x - L - 2.6, x - L - 1.6, 1.2, 2.9, z - 1.1, z + 1.1, "metal", G); b.span(x - L - 1.72, x - L - 1.55, 2.7, 3.4, z - 1.2, z + 1.2, "metal", { ...N, tint: 0x1c2326 });
    b.box(x - 1.5, 4.2, z, 4.6, 0.32, 34, "metal", G); for (const o of [-10, -5, 5, 10]) { b.cyl(x - 4.4, 3.9, z + o, 0.62, 3, "x", "metal", 0x71776f); b.box(x - 4.4, 3.4, z + o, 3, 1, 1, "metal", { vis: false }); b.box(x - 6, 3.9 - 1.4, z + o, 0.08, 2.8, 0.22, "metal", { ...N, tint: 0x222222 }); }
    b.box(x + L - 1.2, 4.2, z, 2.8, 4.6, 0.3, "metal", G); b.box(x + L - 1, 8.5, z, 2.4, 0.25, 11, "metal", G); for (const [o, e] of [[-9, 0], [4, 2.2], [4, -2.2]] as const) { b.cyl(x + o, 0.5, z + e, 0.5, 0.5, "z", "metal", 0x1c1c1c); b.box(x + o, 0.4, z + e, 0.2, 1, 0.2, "metal", { tint: 0x555555 }); }
    crate(b, x + 3, z - 0.9, 1.1, 0, 1.2); crate(b, x - 3, z + 0.9, 1, 0.2, 1.2); b.item("smg", x - 8, z, 1.2); b.lamp(x, 3.9, z); b.lamp(x - 7, 3.9, z);
  }
  for (const [x, z, a] of [[-108, -121, "x"], [-172, -112, "z"], [-100, -113, "z"]] as const) container(b, x, z, a, pick(CARGO)); sandbags(b, -160, -112, 4, 0.2); sandbags(b, -140, -106, 3.6, -0.3); hesco(b, -120, -110, 3, 1);

  // ---- Pinewood: a hill with a radio mast and a lodge under it
  /** `cut` leaves the east side as a sheer face. */
  const hill = (x: number, z: number, w: number, d: number, h: number, cut = false) => {
    const n = Math.ceil(h / 0.34), run = h * 2;
    for (let i = 1; i <= n; i++) { const o = run * (1 - i / n) - 0.12; b.span(x - w / 2 - o, x + w / 2 + (cut ? 0 : o), 0, (h * i) / n - (i === n ? 0 : 0.03), z - d / 2 - o, z + d / 2 + o, "grass", { tint: 0xf2eee0 }); }
    const len = Math.hypot(run, h), ang = Math.atan2(h, run), th = 0.5, off = run / 2 - Math.sin(ang) * th / 2, y = h / 2 - Math.cos(ang) * th / 2 - th / 2;
    for (const [dx, dz, yaw, wide] of [[0, 1, 0, w], [0, -1, Math.PI, w], [1, 0, Math.PI / 2, d], [-1, 0, -Math.PI / 2, d]] as const) if (!cut || dx < 1) b.box(x + dx * (w / 2 + off), y, z + dz * (d / 2 + off), wide, th, len, "grass", { yaw, pitch: ang });
  };
  hill(-13.5, -104, 23, 26, 7, true); hill(40, -84, 12, 10, 3.4); hill(-51, -76, 10, 12, 3);
  for (let i = 0; i < 9; i++) b.box(-1.9 + 0.35 * Math.sin(i * 2.3), 0, -120 + i * 4, 1.1, 5.6 + 1.3 * Math.abs(Math.sin(i * 1.7)) - (i % 8 ? 0 : 2.6), 4.4, "rock", { yaw: 0.12 * Math.sin(i * 1.9), tint: 0xc9a184 }); // Bare rock where the hill breaks off
  for (const [mx, mz] of [[-0.7, -0.4], [0.7, -0.4], [0, 0.8]] as const) b.box(-8 + mx, 7, -106 + mz, 0.12, 26, 0.12, "metal", { tint: 0xa8483a }); for (let y = 8; y < 33; y += 2) b.box(-8, y, -106.1, 1.5, 0.08, 1.2, "metal", { tint: y % 4 ? 0xd8d4c8 : 0xa8483a, ...N });
  b.cyl(-8, 30, -105.3, 0.9, 0.24, "z", "metal", 0xc9c8c0); sandbags(b, -14, -97, 4, 0); sandbags(b, -5, -112, 4, 1.2); b.box(-5, 7, -100, 2.6, 2.4, 2, "metal", { tint: 0x7d8468 }); b.item("marksman", -8, -102, 7);
  cottage(32, -122, 12, 10, "wood", 0xb08d62, 0x6d4f36); cottage(-50, -122, 11, 9, "wood", 0xa98a64, 0x5c4a38); cottage(50, -104, 10, 9, "wood", 0xb79a72, 0x6d4f36);

  // ---- Power station: two cooling towers, a turbine hall, tanks and a pipe bridge
  const round = (x: number, z: number, r: number, h: number, mat: Material, tint: number, y = 0) => { b.cyl(x, y + h / 2, z, r, h, "y", mat, tint); for (let i = 0; i < 4; i++) b.box(x, y, z, 2 * r, h, 2 * r * 0.4142, mat, { vis: false, yaw: i * Math.PI / 4 }); };
  for (const [x, z] of [[104, -122], [134, -122]] as const) { round(x, z, 11, 9, "concrete", 0xc9c5b8); round(x, z, 9.4, 12, "concrete", 0xc2beb1, 9); round(x, z, 8.6, 9, "concrete", 0xbbb7aa, 21); b.cyl(x, 30.1, z, 9, 0.5, "y", "concrete", 0xa8483a); }
  hangar(170, -122, 30, 22, 0x9a8f7d); for (const [x, z] of [[163, -122], [174, -120]] as const) { b.cyl(x, 1.7, z, 1.5, 7, "x", "metal", 0x4f6b58); b.box(x, 0.2, z, 7, 2.9, 2.2, "metal", { vis: false }); b.box(x, 0, z, 7.6, 0.4, 3.4, "concrete"); }
  for (const [x, z, r, h] of [[92, -88, 5, 7], [106, -88, 5, 7], [99, -74, 4.5, 6], [184, -84, 6, 8], [184, -66, 5, 7]] as const) { round(x, z, r, h, "metal", pick([0xc9c5b8, 0xb3a690, 0x9fa6a4])); b.cyl(x, h + 0.05, z, r + 0.12, 0.2, "y", "metal", 0x6b706a); }
  b.span(112, 176, 5, 5.15, -90, -88, "metal", { tint: 0x62686a }); for (const z of [-90, -88]) { b.span(112, 176, 5.15, 6.15, z - 0.03, z + 0.03, "metal", { vis: false, shot: false }); b.span(112, 176, 6.1, 6.16, z - 0.03, z + 0.03, "metal", { ...M, tint: 0x5b6163 }); }
  for (let x = 114; x < 177; x += 10) { for (const z of [-90, -88]) { b.box(x, 0, z, 0.25, 5, 0.25, "metal", { tint: 0x5b6163 }); b.box(x, 5.15, z, 0.05, 1, 0.05, "metal", { ...N, tint: 0x5b6163 }); } } for (const [y, r, c] of [[4.6, 0.2, RUST], [4.6, 0.14, GREY]] as const) b.cyl(144, y, r > 0.15 ? -89.4 : -88.7, r, 64, "x", "metal", c);
  b.stairsX(103.8, 112, -89.9, -88.1, 0, 5.15, "metal", 0x62686a); b.stairsX(184.2, 176, -89.9, -88.1, 0, 5.15, "metal", 0x62686a); b.item("armor", 144, -89, 5.15);
  house({ x: 130, z: -72, w: 16, d: 12, floors: 2, mat: "concrete", tint: 0xb9b8ae, doors: "NSEW" }); house({ x: 156, z: -70, w: 14, d: 11, floors: 1, mat: "brick", tint: 0xd2bfae, doors: "NS" });

  // ---- Village
  for (const [x, z, w, d, m, t] of [[-184, -30, 11, 9, "plaster", 0xd9cfb8], [-160, -32, 12, 10, "brick", 0xd8c2b0], [-136, -30, 10, 9, "plaster", 0xc9b896], [-112, -32, 12, 9, "brick", 0xc9b4a2], [-184, 28, 12, 10, "brick", 0xcdb8a8], [-158, 30, 10, 9, "plaster", 0xd6cdb4], [-134, 29, 12, 10, "plaster", 0xbfb59c], [-110, 31, 11, 9, "brick", 0xd8c2b0], [-90, -8, 10, 9, "plaster", 0xd9cfb8]] as const) cottage(x, z, w, d, m, t, pick([0x7a4434, 0x5f4a3a, 0x6d4f36]));
  roadX(-196, -74, 0, 6); house({ x: -148, z: 13, w: 14, d: 11, floors: 2, mat: "plaster", tint: 0xd2c8ae, doors: "NSE", shop: true });
  { // Church: nave and a bell tower with a ladder
    const x = -122, z = 4, S = { tint: 0xc9c1ae }; b.wallZ(z - 4, z + 14, x - 5, 0, 6.5, 0.4, "concrete", [2, 6, 10].map((o) => ({ at: z + o, w: 1.1, y: 1.6, h: 3 })), S); b.wallZ(z - 4, z + 14, x + 5, 0, 6.5, 0.4, "concrete", [2, 6, 10].map((o) => ({ at: z + o, w: 1.1, y: 1.6, h: 3 })), S); b.wallX(x - 5, x + 5, z + 14, 0, 6.5, 0.4, "concrete", [{ at: x + 3, w: 1.5, h: 2.4 }], S); b.wallX(x - 5, x + 5, z - 4, 0, 6.5, 0.4, "concrete", [{ at: x, w: 2, h: 3 }], S);
    for (const s of [-1, 1]) b.box(x + s * 2.75, 7.6, z + 5, 19, 0.2, 6.4, "wood", { tint: 0x5f4a3a, yaw: Math.PI / 2, pitch: -s * 0.48 }); for (let i = 0; i < 5; i++) for (const s of [-1, 1]) b.box(x + s * 2.4, 0, z + 1 + i * 2, 3, 0.85, 0.5, "wood", { tint: WOOD }); b.box(x, 0, z + 12, 2, 1, 0.8, "concrete"); b.item("revolver", x, z + 10.6); b.lamp(x, 6.2, z + 5); b.lamp(x, 6.2, z + 1);
    b.wallZ(z - 8, z - 4, x - 2, 0, 14, 0.3, "concrete", [{ at: z - 6, w: 1.4, y: 11, h: 2 }], S); b.wallZ(z - 8, z - 4, x + 2, 0, 14, 0.3, "concrete", [{ at: z - 6, w: 1.4, y: 11, h: 2 }], S); b.wallX(x - 2.15, x + 2.15, z - 8, 0, 14, 0.3, "concrete", [{ at: x, w: 1.6, h: 2.5 }, { at: x, w: 1.4, y: 11, h: 2 }], S);
    b.wallX(x - 2, x + 2, z - 3.95, 6.5, 7.5, 0.3, "concrete", [{ at: x, w: 1.4, y: 4.5, h: 2 }], S); slab(x - 1.85, x + 1.85, z - 7.85, z - 4.1, 10, [x + 0.7, x + 1.85, z - 6.6, z - 5.4]); b.span(x - 2.4, x + 2.4, 14, 14.2, z - 8.4, z - 3.6, "concrete"); b.box(x, 14.2, z - 6, 2.6, 2, 2.6, "metal", { tint: 0x4c5c58 }); b.cyl(x, 12.6, z - 6, 0.55, 0.9, "y", "metal", 0x9b7a3c); b.box(x, 12.15, z - 6, 0.86, 0.9, 0.86, "metal", { vis: false }); b.map.bell = { x, y: 12.6, z: z - 6 };
    b.ladder(x + 0.95, x + 1.85, z - 6.55, z - 5.45, 0, 10.1, -1, 0); for (const s of [-0.28, 0.28]) b.box(x + 1.8, 0, z - 6 + s, 0.06, 10.8, 0.06, "metal", { ...M, tint: GREY }); for (let y = 0.3; y < 10.6; y += 0.4) b.box(x + 1.8, y, z - 6, 0.05, 0.04, 0.56, "metal", { ...N, tint: GREY });
  }
  waterTower(b, -196, 6); for (const [x, z] of [[-172, -16], [-146, -14], [-170, 15]] as const) { b.wallX(x - 8, x + 8, z, 0, 1, 0.3, "rock", [{ at: x + 2, w: 2, h: 1 }], { tint: 0xc9c1ae }); }

  // ---- Rail yard: three tracks of wagons, a platform and a workshop
  b.span(96, 198, 0, 0.012, -36, 6, "dirt", M);
  for (const z of [-30, -19, -8]) { for (const s of [-0.72, 0.72]) b.span(94, 200, 0.1, 0.22, z + s - 0.04, z + s + 0.04, "metal", { ...N, tint: 0x7a6a5c }); for (let x = 95; x < 200; x += 1.6) b.box(x, 0, z, 0.26, 0.1, 2.3, "wood", { ...N, tint: 0x6d563a }); }
  const wagon = (x: number, z: number, kind: number, tint: number) => {
    b.box(x, 0.75, z, 12, 0.25, 2.8, "metal", { tint: 0x3d4042 }); for (const o of [-4.4, -3, 3, 4.4]) for (const s of [-0.75, 0.75]) b.cyl(x + o, 0.5, z + s, 0.44, 0.14, "z", "metal", 0x2a2a2a); b.box(x, 0.2, z, 8.8, 0.55, 1.5, "metal", { tint: 0x2f3133 });
    if (kind === 0) { for (const s of [-1, 1]) b.wallX(x - 6, x + 6, z + s * 1.35, 1, 2.6, 0.12, "wood", [{ at: x, w: 2.6, h: 2.2 }], { tint }); for (const s of [-1, 1]) b.wallZ(z - 1.3, z + 1.3, x + s * 5.94, 1, 2.6, 0.12, "wood", [], { tint }); b.span(x - 6.1, x + 6.1, 3.6, 3.75, z - 1.5, z + 1.5, "metal", { tint: 0x5b6163 }); }
    else if (kind === 1) { for (const s of [-1, 1]) { b.wallX(x - 6, x + 6, z + s * 1.35, 1, 1.3, 0.12, "metal", [], { tint }); b.wallZ(z - 1.3, z + 1.3, x + s * 5.94, 1, 1.3, 0.12, "metal", [], { tint }); } b.box(x, 1, z, 11, 0.8, 2.4, "dirt", { tint: 0x6a665e }); }
    else { b.cyl(x, 2.4, z, 1.35, 11, "x", "metal", tint); b.box(x, 1, z, 11, 2.5, 1.9, "metal", { vis: false }); b.cyl(x, 3.85, z, 0.4, 0.4, "y", "metal", 0x444444); }
  };
  for (const [x, z, k] of [[104, -30, 0], [118, -30, 2], [132, -30, 0], [160, -30, 1], [175, -30, 0], [110, -19, 1], [140, -19, 0], [154, -19, 2], [182, -19, 1], [102, -8, 0], [126, -8, 2], [150, -8, 0], [164, -8, 0]] as const) wagon(x, z, k, pick([0x8d5a44, 0x6b6f58, 0x5f7180, 0x7d6a50]));
  b.item("med", 104, -30, 1); b.item("armor", 140, -19, 1); b.item("med", 150, -8, 1);
  b.span(94, 172, 0, 1.05, 0, 6, "concrete", { tint: 0xbab6a8 }); for (let x = 98; x < 172; x += 9) b.box(x, 1.05, 3.4, 0.2, 3.4, 0.2, "metal", { tint: 0x4d5f58 }); b.span(94, 172, 4.45, 4.62, 0.4, 6.2, "metal", { tint: 0x6b706a }); b.stairsX(89.4, 94, 1, 5, 0, 1.05, "concrete"); b.stairsX(176.6, 172, 1, 5, 0, 1.05, "concrete"); for (let x = 106; x < 170; x += 16) { b.box(x, 1.05, 4.9, 2.4, 0.45, 0.6, "wood", { tint: WOOD }); b.lamp(x, 4.45, 3); }
  hangar(110, 28, 24, 18, 0x8a7f70); container(b, 107, 28, "x", RUST); hangar(150, 30, 22, 18, 0x7f8a86); truck(b, 150, 30, 1.2); house({ x: 184, z: 28, w: 14, d: 12, floors: 3, mat: "brick", tint: 0xd6c3b4, doors: "NSW" });

  // ---- Farm: barns, silos, hay and stone walls
  const barn = (x: number, z: number, tint: number) => { const w = 14, d = 20; for (const s of [-1, 1]) { b.wallX(x - w / 2, x + w / 2, z + s * d / 2, 0, 5, 0.2, "wood", [{ at: x, w: 4.4, h: 4 }], { tint }); b.wallZ(z - d / 2, z + d / 2, x + s * w / 2, 0, 5, 0.2, "wood", [{ at: z + s * 5, w: 1.6, h: 2.4 }, { at: z - s * 3, w: 1.6, y: 1.2, h: 1.2 }], { tint }); b.box(x + s * 3.7, 6.4, z, d + 1, 0.18, 8.4, "metal", { tint: 0x7d4a3a, yaw: Math.PI / 2, pitch: -s * 0.42 }); }
    b.span(x - 6.8, x + 6.8, 3.2, 3.35, z - 9.8, z - 3, "wood", { tint: WOOD }); b.stairsX(x - 1, x + 3.9, z - 3, z - 1.6, 0, 3.35, "wood", 0x8d7150); b.span(x + 3.9, x + 6.8, 3.2, 3.35, z - 3, z - 1.6, "wood", { tint: WOOD }); b.item("armor", x - 4, z - 7, 3.35); for (let i = 0; i < 5; i++) b.box(x - 5 + (i % 3) * 1.5, i > 2 ? 0.8 : 0, z + 6.5 + (i % 2) * 0.2, 1.4, 0.8, 0.9, "wood", { tint: 0xd8b45c }); b.lamp(x, 4.9, z + 4); b.lamp(x, 3.2, z - 6); };
  barn(-176, 92, 0xa8553f); barn(-136, 112, 0x9b7950); for (const [x, z] of [[-160, 84], [-154, 84], [-157, 78]] as const) { round(x, z, 2.4, 11, "metal", 0xc2c4bf); b.cyl(x, 11.4, z, 2.5, 0.8, "y", "metal", 0x8c9296); }
  cottage(-112, 80, 12, 10, "wood", 0xd8d2c0, 0x5f4a3a); house({ x: -94, z: 106, w: 13, d: 11, floors: 2, mat: "wood", tint: 0xc4b08c, doors: "NSE" }); b.span(-198, -148, 0, 0.012, 104, 140, "dirt", M);
  for (let i = 0; i < 16; i++) { const x = -196 + (i % 8) * 6.4 + R() * 2, z = 110 + Math.floor(i / 8) * 15 + R() * 6; b.box(x, 0, z, 2, 1.35, 1.3, "wood", { tint: 0xd1ab55, yaw: R() * 3 }); }
  for (const [x0, x1, z] of [[-200, -190, 72], [-184, -150, 70], [-140, -100, 68], [-128, -100, 130]] as const) b.wallX(x0, x1, z, 0, 1.05, 0.4, "rock", [{ at: (x0 + x1) / 2, w: 2.4, h: 1.05 }], { tint: 0xcfc6b2 }); truck(b, -120, 96, 2.2); waterTower(b, -88, 130);

  // ---- Army camp: walls of hesco, tents, a motor pool and a watch post
  b.span(-56, 56, 0, 0.012, 62, 138, "dirt", M);
  const tent = (x: number, z: number) => { for (const s of [-1, 1]) b.box(x + s * 1.7, 1.05, z, 9, 0.1, 4, "sandbag", { tint: OLIVE, yaw: Math.PI / 2, pitch: -s * 0.72 }); for (const s of [-1, 1]) for (const e of [-2.4, 0.6]) b.box(x + s * 1.9, 0, z + e, 0.9, 0.45, 2, "sandbag", { tint: 0x7a7a5a }); b.item("med", x, z); };
  for (const x of [-44, -32, -20]) for (const z of [82, 98]) tent(x, z);
  for (const [x, z, n, m] of [[-40, 66, 9, 1], [-14, 66, 6, 1], [30, 66, 14, 1], [-55, 84, 1, 12], [-55, 116, 1, 10], [55, 90, 1, 14], [55, 122, 1, 10]] as const) hesco(b, x, z, n, m);
  house({ x: 16, z: 90, w: 15, d: 12, floors: 2, mat: "concrete", tint: 0xa9a48f, doors: "NSEW", use: "army" }); hangar(34, 112, 22, 18, 0x6f7a62); truck(b, 30, 112, 0.2); truck(b, 38, 111, 3); tank(b, 14, 128, 1.2); tank(b, -22, 126, 0.3); rifles(b, 13, 9, 84.6); container(b, -40, 124, "x", OLIVE); container(b, -40, 128, "x", TAN); container(b, -30, 131, "z", OLIVE); ammoBoxes(b, 40, 84, 0, 0.4); ammoBoxes(b, -8, 112, 0, 1.4); sandbags(b, 8, 72, 5, 0); sandbags(b, 28, 80, 4, 1.2); sandbags(b, -10, 134, 5, 0.2);
  for (const [tx, tz] of [[-50, 70], [50, 134]] as const) { for (const sx of [-1.8, 1.8]) for (const sz of [-1.8, 1.8]) b.box(tx + sx, 0, tz + sz, 0.24, 8, 0.24, "wood", { tint: 0x7d6446 }); slab(tx - 2, tx + 2, tz - 2, tz + 2, 5.6, null); for (const s of [-1, 1]) { b.wallX(tx - 2, tx + 2, tz + s * 1.95, 5.6, 1, 0.1, "wood", [], { tint: 0x8d7150 }); b.wallZ(tz - 1.9, tz + 1.9, tx + s * 1.95, 5.6, 1, 0.1, "wood", s < 0 ? [{ at: tz, w: 1.3, h: 1 }] : [], { tint: 0x8d7150 }); } b.span(tx - 2.3, tx + 2.3, 8, 8.15, tz - 2.3, tz + 2.3, "metal", { tint: 0x6b706a });
    for (const s of [-0.28, 0.28]) b.box(tx - 2.06, 0, tz + s, 0.06, 6.6, 0.06, "metal", { ...M, tint: GREY }); for (let y = 0.3; y < 6.5; y += 0.36) b.box(tx - 2.06, y, tz, 0.05, 0.04, 0.56, "metal", { ...N, tint: GREY }); b.ladder(tx - 2.85, tx - 2, tz - 0.55, tz + 0.55, 0, 5.7, -1, 0); b.item("armor", tx + 1, tz + 1, 5.6); }

  // ---- Container port: stacked rows you can climb, two gantry cranes and a warehouse
  b.span(86, 202, 0, 0.018, 60, 142, "concrete", { ...M, tint: 0xa9a79c });
  for (let r = 0; r < 5; r++) for (let c = 0; c < 9; c++) {
    if (R() < 0.2 || (r === 2 && c === 4)) continue; const x = 100 + c * 7.6, z = 70 + r * 11, n = 1 + Math.floor(R() * 2.6);
    for (let k = 0; k < n; k++) container(b, x + (k ? (R() - 0.5) * 0.5 : 0), z + (r % 2 ? 0 : 1.6), "x", pick(CARGO), k * 2.56); if (n > 1 && R() < 0.6) crate(b, x + 2, z + (r % 2 ? 2 : 3.6), 1.25, R());
  }
  for (const x of [122, 156]) { for (const z of [64, 122]) for (const s of [-3, 3]) { b.box(x + s, 0, z, 0.7, 17, 0.7, "metal", { tint: 0xc08a2e }); b.box(x + s, 0, z, 1.4, 1, 1.4, "metal", { tint: 0x3d4042 }); } for (const s of [-3, 3]) b.span(x + s - 0.5, x + s + 0.5, 17, 18.4, 60, 126, "metal", { tint: 0xc08a2e }); for (const z of [64, 122]) b.span(x - 3, x + 3, 15.6, 16.6, z - 0.35, z + 0.35, "metal", { tint: 0xc08a2e }); b.box(x, 15.8, 92 + (x - 122) * 0.4, 5, 2.4, 3, "metal", { tint: 0xe0e0d8 }); b.box(x, 8, 92 + (x - 122) * 0.4, 0.08, 8, 0.08, "metal", { ...N, tint: 0x222222 }); container(b, x, 92 + (x - 122) * 0.4, "x", RED, 6.2); }
  hangar(186, 84, 22, 24, 0x6d7f8a); crate(b, 184, 86, 1.4, 0.3); crate(b, 186, 87, 1.2); shelf(b, 190, 194, 80, 81, 0, 3); house({ x: 184, z: 120, w: 15, d: 12, floors: 3, mat: "concrete", tint: 0xb3b8b6, doors: "NSW" }); jersey(b, 92, 66, 0.4); jersey(b, 92, 96, 1.5); jersey(b, 176, 100, 0.2); b.item("launcher", 130.4, 93.6); b.item("bow", 188, 90); b.item("tomahawk", 176, 86); truck(b, 92, 128, 2.7);

  // ---- One of a kind
  cinema(b, -22, -66); observatory(b, -176, -67); terminal(b, -130, -68); lodge(b, -53, -100); lighthouse(b, 168, 133); windmill(b, -89, 78); fireStation(b, 85, 27);
  diner(b, 84, -103); glasshouse(b, -178, 61.5); graveyard(b, -97, 17); maze(b, -124, 138.6); treewalk(b, -38, -139); museum(b, -90, -30); baths(b, 84, -26); pagoda(b, -92, 36.5);

  branding(b);

  // ---- Whatever is still open: trees, boulders, bushes, stray cover; then spawns and field kits
  const solid = b.map.boxes.filter((q) => q.move && q.y + q.sy / 2 > 0.25 && q.y - q.sy / 2 < 2.4 && Math.max(q.sx, q.sz) < 120).map((q) => ({ x: q.x, z: q.z, c: Math.cos(q.yaw), s: Math.sin(q.yaw), hx: q.sx / 2, hz: (q.sz / 2) * Math.cos(q.pitch) + Math.abs(q.sy * Math.sin(q.pitch)) }));
  const flat = b.map.boxes.filter((q) => q.mat === "asphalt" || (q.mat === "concrete" && q.sy < 0.05) || (q.mat === "dirt" && q.sy < 0.05) || (q.fine && q.y < 0.05 && q.sx > 3)); // Floors too: nothing grows indoors
  for (const [x, z, hx, hz] of LANDMARK_PLOTS) solid.push({ x, z, c: 1, s: 0, hx, hz });
  const open = (x: number, z: number, r: number) => Math.abs(x) > 1.6 + r && Math.abs(x) < X - r && Math.abs(z) < Z - r && !solid.some((q) => { const dx = x - q.x, dz = z - q.z; return Math.abs(dx * q.c - dz * q.s) < q.hx + r && Math.abs(dx * q.s + dz * q.c) < q.hz + r; });
  const paved = (x: number, z: number, r: number) => flat.some((q) => Math.abs(x - q.x) < q.sx / 2 + r && Math.abs(z - q.z) < q.sz / 2 + r);
  const block = (x: number, z: number, r: number) => solid.push({ x, z, c: 1, s: 0, hx: r, hz: r });
  const tree = (x: number, z: number, kind: "tree" | "oak" | "birch" = "tree") => { const size = 0.8 + R() * 0.6; b.map.props.push({ kind, x, y: 0, z, size, yaw: R() * 6.283 }); b.box(x, 0, z, 0.44, 7 * size, 0.44, "wood", { vis: false, yaw: R() }); block(x, z, 1); };
  for (let i = 0; i < 2100; i++) { const pine = i < 1000, x = pine ? -66 + R() * 132 : (R() * 2 - 1) * X, z = pine ? -Z + R() * 92 : (R() * 2 - 1) * Z; if (i > 1300 && Math.abs(x) < 72 && z > -46) continue; if (open(x, z, pine ? 2.1 : 3.6) && !paved(x, z, 1.2) && Math.hypot(x + 150, z + 122) > 26) tree(x, z, pine ? "tree" : LEAFY[i % LEAFY.length]!); }
  for (let i = 0; i < 260; i++) { const x = (R() * 2 - 1) * X, z = (R() * 2 - 1) * Z, size = 0.6 + R() * R() * 1.7; if (!open(x, z, size + 1.2) || paved(x, z, size)) continue; const yaw = R() * 3.14; b.map.props.push({ kind: "rock", x, y: 0, z, size, yaw }); b.box(x, -0.1, z, size * 1.75, size * 1.15, size * 1.45, "rock", { vis: false, yaw }); block(x, z, size); }
  for (let i = 0; i < 700; i++) { const x = (R() * 2 - 1) * X, z = (R() * 2 - 1) * Z; if (open(x, z, 0.7) && !paved(x, z, 0.5)) b.map.props.push({ kind: "bush", x, y: 0, z, size: 0.6 + R() * 0.7, yaw: R() * 6.283 }); }
  for (let i = 0; i < 90; i++) { const x = (R() * 2 - 1) * (X - 10), z = (R() * 2 - 1) * (Z - 10); if (!open(x, z, 3.4)) continue; const q = R(); if (q < 0.3) crate(b, x, z, 1.3, R()); else if (q < 0.55) jersey(b, x, z, R() * 3); else if (q < 0.8) sandbags(b, x, z, 3.4, R() * 3); else hesco(b, x, z, 2, 1); block(x, z, 2.2); }
  for (let gx = -7; gx <= 7; gx++) for (let gz = -5; gz <= 5; gz++) for (let t = 0; t < 14; t++) {
    const x = gx * 27 + (R() - 0.5) * 16, z = gz * 27 + (R() - 0.5) * 16; if (!open(x, z, 1.1)) continue;
    b.spawn(x, z, Math.atan2(x, z), 0); if ((gx + gz) % 3 === 0) { const ix = x + 3; if (open(ix, z, 0.8)) b.item(R() < 0.7 ? "med" : "armor", ix, z); } break;
  }
  // Drums of fuel, last of all: near where people fight, never where anybody starts
  const clear = (x: number, z: number) => open(x, z, 0.8) && b.map.spawns.every((s) => Math.hypot(s.x - x, s.z - z) > FUEL.radius + 1.5) && b.map.items.every((s) => Math.hypot(s.x - x, s.z - z) > 2);
  for (const [cx, cz] of FUEL_STOPS) search: for (let r = 0; r < 14; r += 1.5) for (let a = 0; a < 8; a++) {
    const x = cx + Math.sin(a * 0.785) * r, z = cz + Math.cos(a * 0.785) * r; if (!clear(x, z) || !clear(x + 0.7, z + 0.3)) continue;
    b.fuel(x, z); b.fuel(x + 0.7, z + 0.3); block(x + 0.35, z + 0.15, 1); break search;
  }
  return split(b.map);
}
/** Highest point of the sky anybody can be at, and the bottom of everything. */
const SKY = 230, DEEP = CANYON.floor - 14;
/** Pulls the halves apart, puts the canyon and its bridge between them, and closes the whole thing in. */
function split(whole: GameMap): GameMap {
  const map = rift(whole, CANYON.half), c = new MapBuilder(map.name, map.id, map.bounds.x, map.bounds.z);
  canyon(c, mulberry(911)); bridge(c); c.enclose(DEEP, SKY, DEEP); return joined(map, c.map);
}
let built: GameMap | null = null;
/** Built on first use: most pages and most matches never need it. */
export const meridian = (): GameMap => (built ??= buildMeridian());
