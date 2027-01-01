import { MAT, type Solid, type Space } from "./collide.ts";
import type { Terrain } from "./terrain.ts";
import { Rng } from "./rng.ts";
import { kit } from "./kit.ts";

/*
 * Alder Reach: a small hydro station at the end of a glacial valley. Everything that is solid here is listed once,
 * and both the server and the picture are made from the list. x runs east, z runs south, y is height in metres.
 *
 *            reservoir 125.5
 *   ====== dam, crest 127 ====[hoist house]==       <- control A
 *   ledge 120 |  gorge   | yard 120, penstocks
 *   -- bridge |  broken  | bridge -- [ turbine hall, mezzanine with control room 124.5 ]  <- control B, workshop below
 *             |  water   | yard, substation           east: service tunnel under the hill
 *   cedar trail ---- ford ---- tailrace track
 */
export type Look = "concrete" | "concreteWet" | "plaster" | "brick" | "steel" | "steelGreen" | "rust" | "corrugated" | "grating" | "wood" | "glass" | "asphalt" | "none";
export interface Item { s: Solid; look: Look; /** Drawn as steps instead of a slope. */ steps?: number }
export interface Prop { model: string; x: number; y: number; z: number; yaw: number; s?: number; pitch?: number; roll?: number }
export interface Cache0 { id: number; x: number; y: number; z: number; yaw: number; kind: "metal" | "timber" | "aggregate" | "field" | "parts" }
/** A window pane that is gone: only pictures need it. */
export interface Gap { along: "x" | "z"; at: number; u: number; y: number; w: number; h: number; /** Which way the room is, and its floor. */ inward: 1 | -1; floor: number }
export interface Site { /** Panes that are gone. */ gaps?: Gap[]; items: Item[]; props: Prop[]; caches: Cache0[]; lights: { x: number; y: number; z: number; c: number; i: number; d: number; powered: boolean }[] }

export const SPAWN = { x: -45, z: 15.5, yaw: -1.21 };
export const STARTER = { x: -15.5, z: -5 };
export const BRIDGE = { z: -5, west: -5.2, east: 4.6, y: 120, w: 1.8 };
export const HOIST = { x: 11.6, y: 127, z: -46.9 }, BREAKER = { x: 25, y: 124.5, z: -15.1 }, WORKSHOP = { x: 26, y: 120, z: -12 }, GATE = { x: 23.3, y: 121.5, z: -9, w: 2.6, h: 3 };
export const BENCHES = [{ x: -97.6, y: 151, z: 31.2, yaw: 0 }, { x: 19.2, y: 120, z: -12.6, yaw: Math.PI / 2 }] as const;
export const HALL = { x0: 17, x1: 41, z0: -16, z1: 28, floor: 120, roof: 132 };


export function alderReach(terrain: Terrain): Site {
  const site: Site = { items: [], props: [], caches: [], lights: [] }, { caches, lights } = site, { b, c, prop, hull, wall, slope } = kit(site);

  // ---- Dam
  c("concreteWet", -27, 98, -48, 31, 125.2, -43.6); c("concrete", -27, 125.2, -48, -7, 127, -43.6); c("concrete", 7, 125.2, -48, 31, 127, -43.6);
  for (const x of [-7.4, -2.35, 2.35, 7.4]) c("concrete", x - 0.4, 125.2, -48.8, x + 0.4, 126.98, -44.2);
  slope("concreteWet", 0, -43.6, 125, -35.2, 108.4, 14, 2.6);
  for (const s of [-1, 1]) { c("concrete", s * 7.35 - 0.35, 104, -43.6, s * 7.35 + 0.35, 122.2, -35); c("concrete", s * 9.6 - 1.9, 104, -43.6, s * 9.6 + 1.9, 120, -37); }
  c("grating", -7, 127.0, -47.7, 7, 127.08, -46.2); // Walkway over the gates
  for (const z of [-47.7, -46.2]) { c("none", -7, 127.08, z - 0.03, 7, 128.1, z + 0.03); }
  for (const [x0, x1] of [[-27, -7.8], [7.8, 8.6], [13.2, 31]] as const) for (const z of [-47.85, -43.75]) c("concrete", x0, 127, z - 0.12, x1, 127.95, z + 0.12); // Parapets
  for (const x of [-4.7, 0, 4.7]) { c("steelGreen", x - 1.9, 124.2, -48.5, x + 1.9, 125.9 + (x === 0 ? 0.5 : 0), -48.3); prop("hoist", x, 127.08, -48.1); }
  // Hoist house on the crest, walked through from end to end
  wall("concrete", "z", 8.8, -48, -43.6, 127, 130.1, 0.3, [[-46.5, -45.2, 127, 129.2]]); wall("concrete", "z", 13.2, -48, -43.6, 127, 130.1, 0.3, [[-46.3, -45, 127, 129.2]]);
  wall("concrete", "x", -47.85, 8.95, 13.05, 127, 130.1, 0.3, [[10, 12, 128, 129.4]]); wall("concrete", "x", -43.75, 8.95, 13.05, 127, 130.1, 0.3, [[10, 12, 128, 129.4]]);
  c("concrete", 8.4, 130.1, -48.4, 13.6, 130.35, -43.2); prop("valve", HOIST.x, 127, HOIST.z, 0); hull(MAT.steel, HOIST.x, 127.5, HOIST.z, 0.7, 1, 0.6);
  lights.push({ x: 11, y: 129.7, z: -45.7, c: 0xffd9a8, i: 5, d: 9, powered: true });

  // ---- Broken crossing. The middle is gone; putting it back is the first thing anybody builds here.
  for (const [x0, x1] of [[-13.4, BRIDGE.west], [BRIDGE.east, 13.4]] as const) {
    c("grating", x0, 119.86, -5.9, x1, 120, -4.1); for (const z of [-5.98, -4.02]) c("none", x0, 120, z - 0.04, x1, 121.05, z + 0.04);
    prop(x0 < 0 ? "trussWest" : "trussEast", x0 < 0 ? x1 : x0, 120, -5);
  }
  c("concrete", -13.8, 116, -6.6, -10.9, 119.84, -3.4); c("concrete", 10.9, 116, -6.6, 13.8, 119.84, -3.4);
  for (const x of [-13.6, 13.6]) for (const z of [-6.35, -3.65]) c("concrete", x - 0.22, 119.6, z - 0.22, x + 0.22, 121.25, z + 0.22);

  // ---- West ledge: a gate house without a roof, and cover to fight from
  wall("brick", "x", -16, -25, -19, 119.6, 122.7, 0.3, [[-23.5, -22, 121, 122.2]]); wall("brick", "z", -25, -16, -11, 119.6, 122.3, 0.3); wall("brick", "z", -19, -16, -11, 119.6, 121.6, 0.3, [[-14.4, -13.1, 119.6, 122]]); wall("brick", "x", -11, -25, -22.4, 119.6, 121.1, 0.3);
  b("concrete", -16.4, 120.45, 0.2, 2.6, 0.95, 0.55, 0.35); b("concrete", -13.2, 120.45, 3.4, 2.6, 0.95, 0.55, 1.2); b("concrete", -19.3, 120.45, -8.4, 2.6, 0.95, 0.55, -0.4);
  prop("spool", -22.5, 120, -13.2, 0.4); hull(MAT.wood, -22.5, 120.6, -13.2, 1.1, 1.2, 1.2, 0.4);

  // ---- Turbine hall
  const { x0, x1, z0, z1, floor: F, roof: R } = HALL;
  c("concrete", x0, F - 1.2, z0, x1, F, z1);
  wall("plaster", "z", x0 + 0.25, z0, z1, F, R, 0.5, [[-5.9, -4.1, F, F + 2.5], [1, 5, 123, 129.6], [8, 12, 123, 129.6], [14.3, 17.3, F, F + 3.1], [20.5, 24.5, 123, 129.6], [-14.6, -9.6, 125.7, 128.4]]);
  wall("plaster", "z", x1 - 0.25, z0, z1, F, R, 0.5, [[3, 5.4, F, F + 2.7], [-6, -2, 127, 130], [1, 5, 127, 130], [8, 12, 127, 130], [15, 19, 127, 130], [21, 25, 127, 130]]);
  wall("plaster", "x", z1 - 0.25, x0 + 0.5, x1 - 0.5, F, R, 0.5, [[25, 32, F, F + 5], [19, 23, 126.8, 130], [26.5, 30.5, 126.8, 130], [34, 38, 126.8, 130]]);
  wall("plaster", "x", z0 + 0.25, x0 + 0.5, x1 - 0.5, F, R, 0.5, [[19, 24, 125.7, 128.4], [27, 32, 125.7, 128.4], [35, 38.5, 125.7, 128.4]]);
  // Steel windows in the tall openings: some panes hold, most are gone
  const pane = new Rng(77), glaze = (along: "x" | "z", at: number, u0: number, u1: number, y0: number, y1: number, inward: 1 | -1): void => {
    const n = Math.max(2, Math.round((u1 - u0) / 1.02)), m = Math.max(2, Math.round((y1 - y0) / 1.12)), w = (u1 - u0) / n, h = (y1 - y0) / m, put = (look: Look, a: number, b0: number, y: number, a1: number, b1: number, yy: number): void => { if (along === "x") c(look, a, y, at + b0, a1, yy, at + b1); else c(look, at + b0, y, a, at + b1, yy, a1); };
    put("concrete", u0 - 0.12, -0.36, y0 - 0.12, u1 + 0.12, 0.36, y0 + 0.02); for (let i = 0; i <= n; i++) put("rust", u0 + i * w - 0.03, -0.045, y0 + 0.02, u0 + i * w + 0.03, 0.045, y1); for (let j = 1; j <= m; j++) put("rust", u0, -0.04, y0 + j * h - 0.05, u1, 0.04, y0 + j * h);
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) if (pane.next() < 0.36) put("glass", u0 + i * w + 0.03, -0.006, y0 + j * h, u0 + (i + 1) * w - 0.03, 0.006, y0 + (j + 1) * h - 0.05); else (site.gaps ??= []).push({ along, at, u: u0 + i * w + 0.03, y: y0 + j * h + (j ? 0 : 0.02), w: w - 0.06, h: h - 0.05, inward, floor: F });
  };
  for (const [a, b] of [[1, 5], [8, 12], [20.5, 24.5]] as const) glaze("z", x0 + 0.25, a, b, 123, 129.6, 1); for (const [a, b] of [[-6, -2], [1, 5], [8, 12], [15, 19], [21, 25]] as const) glaze("z", x1 - 0.25, a, b, 127, 130, -1); for (const [a, b] of [[19, 23], [26.5, 30.5], [34, 38]] as const) glaze("x", z1 - 0.25, a, b, 126.8, 130, -1);
  // Piers, a plinth, a cornice and the pipes that take rain off the roof
  for (const z of [z0 + 0.4, -8, -1, 6.5, 13.2, 18.8, z1 - 0.4]) { if (z === 13.2) continue; c("concrete", x0 - 0.28, F - 0.6, z - 0.5, x0 + 0.02, R - 0.5, z + 0.5); } for (const [a, b] of [[z0, -5.9], [-4.1, 14.3], [17.3, z1]] as const) c("concrete", x0 - 0.14, F - 0.6, a, x0 + 0.02, F + 0.75, b); c("concrete", x0 - 0.4, R - 0.5, z0 - 0.4, x0 + 0.02, R - 0.08, z1 + 0.4); c("concrete", x0 - 0.4, R - 0.5, z1 - 0.02, x1 + 0.4, R - 0.08, z1 + 0.4);
  for (const x of [x0 + 0.5, 24, 33, x1 - 0.5]) c("concrete", x - 0.45, F - 0.6, z1 - 0.02, x + 0.45, R - 0.5, z1 + 0.26); for (const z of [-7.25, 7.2, 19.55]) { c("rust", x0 - 0.22, F + 0.3, z - 0.07, x0 - 0.08, R - 0.4, z + 0.07); for (const y of [122, 125, 128]) c("rust", x0 - 0.25, y, z - 0.1, x0, y + 0.06, z + 0.1); }
  c("steel", 24.4, F + 5.6, z1 - 0.02, 32.6, F + 5.72, z1 + 1.5); for (const x of [24.6, 28.5, 32.4]) c("steel", x - 0.05, F + 5.1, z1, x + 0.05, F + 5.6, z1 + 0.12); // A canopy over the shutter
  c("corrugated", 25, 122.5, 27.7, 32, 125, 27.76); // Shutter, stuck half way
  for (const z of [-15.2, -8, -1, 6.5, 13.2, 18.8, 26.4]) for (const x of [x0 + 0.85, x1 - 0.85]) { if (z === 13.2 && x < 20) continue; c("concrete", x - 0.35, F, z - 0.4, x + 0.35, 128, z + 0.4); }
  for (const x of [x0 + 0.95, x1 - 0.95]) c("steel", x - 0.2, 128, z0 + 0.6, x + 0.2, 128.55, z1 - 0.6); // Crane rails
  c("steelGreen", x0 + 0.8, 128.6, 19.2, x1 - 0.8, 129.5, 19.8); c("steelGreen", x0 + 0.8, 128.6, 21.2, x1 - 0.8, 129.5, 21.8); prop("crane", 31, 129.5, 20.5);
  // Roof bays. Two have fallen in.
  const fallen = new Set(["1,2", "2,5"]);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 7; j++) { if (fallen.has(`${i},${j}`)) continue; const u = x0 + i * 6, v = z0 + (j * 44) / 7, sky = (i === 1 || i === 2) && j % 2 === 0; if (sky) { c("corrugated", u, R, v, u + 6, R + 0.14, v + 1.7); c("corrugated", u, R, v + 4.6, u + 6, R + 0.14, v + 44 / 7); c("glass", u, R, v + 1.7, u + 6, R + 0.06, v + 4.6); } else c("corrugated", u, R, v, u + 6, R + 0.14, v + 44 / 7); }
  for (let j = 0; j <= 7; j++) prop("roofTruss", (x0 + x1) / 2, R, z0 + 0.3 + (j * 43.4) / 7);
  for (const [z, i] of [[2, 0], [16, 1]] as const) {
    prop("generator", 29, F, z, i * 0.6); for (const y of [0, Math.PI / 4]) hull(MAT.steel, 29, F + 1.35, z, 5.9, 2.7, 2.5, y).look = "none"; for (const y of [Math.PI / 2, -Math.PI / 4]) hull(MAT.steel, 29, F + 1.35, z, 5.9, 2.7, 2.5, y); hull(MAT.steel, 29, F + 3.2, z, 2.4, 1, 2.4);
    lights.push({ x: 29, y: 127.4, z, c: 0xffe2b8, i: 40, d: 24, powered: true });
  }
  prop("panelRow", 39.8, F, 13, -Math.PI / 2); hull(MAT.steel, 39.8, F + 1.05, 13, 0.9, 2.1, 6); prop("panelRow", 39.8, F, 22.4, -Math.PI / 2); hull(MAT.steel, 39.8, F + 1.05, 22.4, 0.9, 2.1, 6);
  for (const [x, z, y] of [[20.6, 8.5, 0.2], [21.4, 9.4, 1.1], [35.6, 25, 0.4], [19.4, 25.6, 2]] as const) { prop("barrel", x, F, z, y); hull(MAT.steel, x, F + 0.45, z, 0.52, 0.9, 0.52); }
  for (const [x, z, y] of [[22.6, 20.6, 0.3], [34.2, 9.2, -0.5], [35.3, 9.9, 0.1]] as const) { prop("crate", x, F, z, y); hull(MAT.wood, x, F + 0.5, z, 1.2, 1, 1, y); }
  prop("rubble", 20, F, 15.8, 0.3); hull(MAT.concrete, 19.6, F + 0.2, 15.2, 1.5, 0.4, 1.7, 0.5); hull(MAT.concrete, 21.4, F + 0.16, 17.2, 1.2, 0.32, 1, -0.3); prop("rubble", 25, F, -0.6 + 0.1, 1.9); b("concrete", 26, F + 0.35, 23.6, 3.4, 0.24, 2.4, 0.4, 0.17, 0.06);
  // Mezzanine, stair, control room, workshop under it
  c("concrete", x0 + 0.5, 124.2, z0 + 0.5, x1 - 0.5, 124.5, -8);
  for (const x of [22, 27.5, 33, 38.6]) c("concrete", x - 0.2, F, -8.6, x + 0.2, 124.2, -8.2);
  slope("grating", 37, -8, 124.5, -0.6, 120, 1.5, 0.12, 24); for (const x of [36.2, 37.8]) { const h = slope("none", x, -8, 125.5, -0.6, 121, 0.05, 1); h.look = "none"; } prop("stairRail", 37, 120, -0.6);
  c("none", x0 + 0.5, 124.5, -8.06, 36.2, 125.55, -8); c("none", 37.8, 124.5, -8.06, x1 - 0.5, 125.55, -8); prop("railRun", x0 + 0.5, 124.5, -8.03, 0, 18.7); prop("railRun", 37.8, 124.5, -8.03, 0, 2.7);
  wall("plaster", "x", -9.05, x0 + 0.5, 33, 124.5, 127.6, 0.14, [[19, 22, 125.5, 127], [22.4, 25.4, 125.5, 127], [25.8, 28.8, 125.5, 127], [29.2, 32.2, 125.5, 127]]); wall("plaster", "z", 33, z0 + 0.5, -9, 124.5, 127.6, 0.14, [[-12.6, -11.4, 124.5, 126.7]]);
  for (const x of [20.5, 23.9, 27.3]) c("glass", x - 1.5, 125.5, -9.07, x + 1.5, 127, -9.03); // One pane is out
  c("plaster", x0 + 0.5, 127.6, z0 + 0.5, 33.1, 127.72, -8.9);
  prop("console", 25.5, 124.5, -10.4, Math.PI); hull(MAT.steel, 25.5, 124.95, -10.4, 6, 0.9, 0.8); prop("breaker", BREAKER.x, BREAKER.y, BREAKER.z, 0); hull(MAT.steel, BREAKER.x, 125.5, -15.25, 2.4, 2, 0.4); prop("locker", 18.1, 124.5, -13.6, Math.PI / 2); hull(MAT.steel, 18.1, 125.45, -13.6, 0.55, 1.9, 1.8); prop("chair", 24, 124.5, -11.8, 0.7); prop("chair", 28.4, 124.5, -12.1, -2.3); prop("desk", 30.6, 124.5, -14.6, 0); hull(MAT.wood, 30.6, 124.88, -14.6, 1.8, 0.76, 0.8);
  lights.push({ x: 25, y: 127.3, z: -12.4, c: 0xdfeaf2, i: 9, d: 11, powered: true });
  wall("concrete", "x", GATE.z, x0 + 0.5, 33.15, F, 124.2, 0.3, [[GATE.x - GATE.w / 2, GATE.x + GATE.w / 2, F, F + GATE.h]]); wall("concrete", "z", 33, z0 + 0.5, -9.15, F, 124.2, 0.3);
  prop("workbench", BENCHES[1].x, BENCHES[1].y, BENCHES[1].z, BENCHES[1].yaw); hull(MAT.wood, BENCHES[1].x, F + 0.46, BENCHES[1].z, 0.8, 0.92, 2.2); prop("shelf", 30.6, F, -15, 0); hull(MAT.steel, 30.6, F + 1, -15, 3.6, 2, 0.6); prop("locker", 32.4, F, -11.6, -Math.PI / 2); hull(MAT.steel, 32.4, F + 0.95, -11.6, 0.55, 1.9, 1.8);
  lights.push({ x: 25, y: 123.8, z: -12.4, c: 0xffe0b0, i: 14, d: 13, powered: true });

  // ---- Penstocks from the dam into the hall, over saddles
  for (const x of [21, 27]) { prop("penstock", x, 121.5, -43.6); hull(MAT.steel, x, 121.5, -31, 1.9, 2.1, 25.2); for (const z of [-40, -32, -24]) c("concrete", x - 1.4, 119.8, z - 0.4, x + 1.4, 120.9, z + 0.4); c("concrete", x - 1.7, 119.6, -19.6, x + 1.7, 123.2, -16); }

  // ---- Service tunnel, from the shore down to the back of the hall
  const T = 52, zN = -51.5, zS = 2.4, yN = 127, yS = 120, seg = 9;
  for (let i = 0; i < seg; i++) {
    const a = lerpN(zN, zS, i / seg), d = lerpN(zN, zS, (i + 1) / seg), ya = lerpN(yN, yS, i / seg), yd = lerpN(yN, yS, (i + 1) / seg);
    slope("concreteWet", T, a, ya, d, yd, 3.4, 0.4); slope("concrete", T, a, ya + 3.5, d, yd + 3.5, 3.9, 0.4); for (const s of [-1, 1]) slope("concrete", T + s * 1.85, a, ya + 3.2, d, yd + 3.2, 0.3, 3.4);
    terrain.carves.push({ x0: T - 1.9, x1: T + 1.9, y0: yd - 0.6, y1: ya + 3.4, z0: a - (i ? 0 : 1.5), z1: d }); if (i % 2 === 0) { prop("cageLamp", T - 1.68, (ya + yd) / 2 + 2.5, (a + d) / 2, Math.PI / 2); lights.push({ x: T - 1.4, y: (ya + yd) / 2 + 2.4, z: (a + d) / 2, c: 0xffc98a, i: 3.5, d: 9, powered: true }); }
  }
  c("concrete", 40.9, F - 0.5, 2.4, 53.8, F, 6); c("concrete", 41, F + 3, 2.2, 54.1, F + 3.4, 6.3); c("concrete", 41, F, 5.7, 54, F + 3, 6); c("concrete", 41, F, 2.2, 50.3, F + 3, 2.5); c("concrete", 53.7, F, 2.2, 54, F + 3, 6);
  terrain.carves.push({ x0: 40.5, x1: 54, y0: F - 0.6, y1: F + 3.3, z0: 2.3, z1: 5.9 });
  for (const s of [-1, 1]) c("concrete", T + s * 2.5 - 0.7, 126.2, -53.4, T + s * 2.5 + 0.7, 130.9, -51.2); c("concrete", T - 3.2, 130.3, -53.4, T + 3.2, 131.4, -51.2); prop("ventPipe", T + 1.45, 129.6, -50, 0);
  prop("crate", 51.1, 120, 4.7, 0.2); hull(MAT.wood, 51.1, 120.5, 4.7, 1.2, 1, 1, 0.2);

  // ---- Yard and substation
  c("asphalt", 11.5, 119.4, -36, 44, 120.02, -16); c("asphalt", 11.5, 119.4, -16, 17, 120.02, 28); c("asphalt", 41, 119.4, -16, 44, 120.02, 28); c("asphalt", 11.5, 119.4, 28, 44, 120.02, 58);
  for (const [x, z, y] of [[21.5, 37.5, 0.16], [19.6, 46, -0.1]] as const) { prop("container", x, 120.02, z, y); for (const s of [-1, 1]) { const cs = Math.cos(y), sn = Math.sin(y); hull(MAT.steel, x + cs * s * 1.19, 121.3, z - sn * s * 1.19, 0.08, 2.56, 6.06, y); } hull(MAT.steel, x, 122.58, z, 2.44, 0.08, 6.06, y); hull(MAT.steel, x, 120.1, z, 2.44, 0.12, 6.06, y); const e = z === 46 ? 1 : -1; hull(MAT.steel, x + Math.sin(y) * 3 * e, 121.3, z + Math.cos(y) * 3 * e, 2.44, 2.56, 0.08, y); }
  for (const z of [36.5, 43]) { prop("transformer", 38, 120.02, z, 0); hull(MAT.steel, 38, 121.35, z, 2.6, 2.6, 3); } c("concrete", 35.8, 120, 34, 40.2, 120.14, 45.6);
  prop("pylon", 39, 120, 52); hull(MAT.steel, 39, 121.5, 52, 1, 3, 1); prop("pylon", -58, terrain.height(-58, -26), -26, 0.5);
  for (const [x, z, y] of [[14.6, 6, 0.1], [14.4, 13.5, -0.1], [33, 32.6, 1.5], [27, 50, 0.7], [16, -12, 1.4], [30, -26, 0.9]] as const) b("concrete", x, 120.46, z, 0.55, 0.92, 2.7, y);
  for (const [x, z, y] of [[13.3, 26.4, 0.4], [14.2, 27.5, 0], [31, 41.5, 0.9]] as const) { prop("spool", x, 120.02, z, y); hull(MAT.wood, x, 120.62, z, 1.1, 1.2, 1.2, y); }
  for (const [x, z] of [[16, 22], [15.3, 22.7], [35, 30], [28.5, -21], [13.6, -20]] as const) { prop("barrel", x, 120.02, z, x); hull(MAT.steel, x, 120.47, z, 0.52, 0.9, 0.52); }
  wall("brick", "x", 50, 12, 17, 120, 123, 0.3, [[13, 14.2, 120, 122.2]]); wall("brick", "x", 55, 12, 17, 120, 123, 0.3); wall("brick", "z", 12.15, 50.15, 54.85, 120, 123, 0.3); wall("brick", "z", 16.85, 50.15, 54.85, 120, 123, 0.3, [[51.5, 53.5, 121, 122.3]]); b("corrugated", 14.5, 123.2, 52.5, 5.6, 0.1, 5.8, 0, 0.06);
  // Draft tubes: where the water that drove the wheels came out
  for (const z of [2, 16]) { c("concrete", 8.4, 105.5, z - 3.4, 12.5, 112.4, z - 2.6); c("concrete", 8.4, 105.5, z + 2.6, 12.5, 112.4, z + 3.4); c("concrete", 8.4, 111.4, z - 2.6, 12.5, 112.4, z + 2.6); c("concreteWet", 11, 105.5, z - 2.6, 12, 111.4, z + 2.6); }

  // ---- Lookout above the road
  const ly = 151; c("wood", -100.6, ly - 0.6, 30, -95, ly + 0.02, 34.6); wall("wood", "x", 30.1, -100.6, -95, ly, ly + 2.6, 0.12, [[-99.6, -98.4, ly + 1, ly + 2]]); wall("wood", "z", -100.5, 30.1, 34.6, ly, ly + 2.6, 0.12); wall("wood", "z", -95.1, 30.1, 32.4, ly, ly + 2.6, 0.12); b("corrugated", -97.8, ly + 2.75, 32.4, 6.3, 0.08, 5.6, 0, 0.09); for (const x of [-100.4, -95.2]) c("wood", x - 0.07, ly, 34.4, x + 0.07, ly + 2.9, 34.54);
  prop("workbench", BENCHES[0].x, ly, BENCHES[0].z, 0); hull(MAT.wood, BENCHES[0].x, ly + 0.46, BENCHES[0].z, 2.2, 0.92, 0.8); prop("mast", -103, terrain.height(-103, 38), 38); hull(MAT.steel, -103, terrain.height(-103, 38) + 3, 38, 0.5, 6, 0.5); prop("barrel", -99.9, ly, 33.8, 1);

  const cache = (kind: Cache0["kind"], x: number, y: number, z: number, yaw = 0): void => { caches.push({ id: caches.length + 1, x, y, z, yaw, kind }); };
  cache("metal", -23.9, 120, -14.9, 0.3); cache("timber", -20.2, 120, 2.6, 1.1); cache("aggregate", -14.4, 120, -12.8, 0.2); cache("field", -99.4, ly, 31, 0);
  cache("metal", 19.3, F, 21.6, 0.2); cache("parts", 30.6, 124.5, -13.2, 0); cache("timber", 35.4, F, -13.4, 0.4); cache("aggregate", 15.4, 120, 33.4, 0.8); cache("field", 14.6, 120, 53.7, 0); cache("metal", 21.3, 120.16, 45.4, -0.1); cache("parts", 52.8, 123.6, -24, 0); cache("field", 12.1, 127, -44.4, 0); cache("timber", 36.6, 120, 50.8, 0.5); cache("parts", 24, F, -14.6, 0);
  return site;
}
const lerpN = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Loose stones and logs that belong to the place, from a seed. */
export function strewn(seed: number): { x: number; z: number; r: number; yaw: number; k: number }[] {
  const r = new Rng(seed ^ 0x51f3), out = []; for (let i = 0; i < 120; i++) out.push({ x: r.range(-60, 60), z: r.range(-40, 110), r: r.range(0.25, 1.5), yaw: r.range(0, 6.28), k: r.int(4) }); return out;
}
export function putSite(space: Space, site: Site): void { for (const i of site.items) space.add(i.s); }
