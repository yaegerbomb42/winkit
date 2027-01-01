import { mulberry } from "../../math";
import { barrel, bench, block, crate, generator, locker, panels, rubble, shelf, shelter, spool, transformer, pylon } from "./gear";
import type { Hole, Kit } from "./kit";

/*
 * Alder Reach, the hydro station Farwake begins at: a dam with a walk along its crest, a turbine hall with a control
 * room on a gallery, and the yard with its transformers. x runs east, z south; the yard lies at 0.
 */
export const DAM = { z0: -48, z1: -43.6, top: 7, ice: 5.5, half: 62 } as const;
export const HALL = { x0: 17, x1: 41, z0: -16, z1: 28, roof: 12 } as const;

function dam(k: Kit): void {
  const { z0, z1, top, ice, half } = DAM, mid = 7;
  k.span("wet", -half, -1, z0, half, ice - 0.3, z1); for (const s of [-1, 1]) k.span("concrete", s < 0 ? -half : mid, ice - 0.3, z0, s < 0 ? -mid : half, top, z1); // Lower in the middle, where the gates are
  for (const x of [-7.4, -2.35, 2.35, 7.4]) k.span("concrete", x - 0.4, ice - 0.3, z0 - 0.8, x + 0.4, top - 0.02, z1 - 0.6);
  for (const x of [-4.7, 0, 4.7]) { k.span("green", x - 1.9, ice - 1, z0 - 0.5, x + 1.9, ice + 0.6, z0 - 0.3); k.span("steel", x - 0.5, top + 0.08, z0 - 0.2, x + 0.5, top + 0.7, z0 + 0.2); }
  k.span("grating", -7, top - 0.02, -47.7, 7, top + 0.08, -46.2); k.rail(-7, -46.24, 7, -46.24, top + 0.08);
  k.slope("wet", 0, z1, ice - 0.4, -35.2, -0.2, 14, 1.2); for (const s of [-1, 1]) { k.box("concrete", s * 7.35, 1.5, -39.4, 0.7, 3.4, 8.6); for (const x of [14, 26, 38, 50]) k.box("concrete", s * x, 2.9, z1 + 0.5, 1.2, 5.8, 1); } // Spillway and buttresses
  for (const [a, c] of [[-half, -7.8], [7.8, 8.6], [13.2, half]] as const) { k.span("concrete", a, top, z0 - 0.02, c, top + 0.95, z0 + 0.24); const gate = a === -half ? [-51.6, -48.4] : a === 13.2 ? [48.4, 51.6] : null; for (const [p, q] of gate ? [[a, gate[0]!], [gate[1]!, c]] as const : [[a, c]] as const) k.span("concrete", p, top, z1 - 0.24, q, top + 0.95, z1 + 0.02); }
  for (const s of [-1, 1]) { k.stairs("concrete", s * 50, z1 + 12, z1, 3, 0, top); for (const e of [-1.6, 1.6]) k.slope("concrete", s * 50 + e, z1, top + 0.9, z1 + 12, 0.9, 0.2, 1.1); k.stairs("concrete", s * 30, z0 - 2.6, z0 - 0.02, 2, ice, top - ice + 0.95); } // Up from the yard, and over onto the ice
  // The hoist house on the crest, walked through from end to end
  k.wall("brick", "z", 8.8, z0, z1, top, top + 3.1, 0.3, [[-46.6, -45.1, top, top + 2.3]]); k.wall("brick", "z", 13.2, z0, z1, top, top + 3.1, 0.3, [[-46.6, -45.1, top, top + 2.3]]); for (const z of [z0 + 0.15, z1 - 0.15]) k.wall("brick", "x", z, 8.95, 13.05, top, top + 3.1, 0.3, [[10, 12, top + 1, top + 2.4]]);
  k.span("concrete", 8.4, top + 3.1, z0 - 0.4, 13.6, top + 3.35, z1 + 0.4); k.lamp(11, top + 3, -45.7); k.item("sniper", 12.2, -44.5, top); k.item("med", -40, -45.8, top); k.item("bow", 44, -45.8, top);
}

/** The steel windows of the hall: bars everywhere, all the glass gone. */
function bars(k: Kit, along: "x" | "z", at: number, u0: number, u1: number, y0: number, y1: number): void {
  const n = Math.max(2, Math.round((u1 - u0) / 1.02)), m = Math.max(2, Math.round((y1 - y0) / 1.12)), put = (a: number, y: number, w: number, h: number): void => { if (along === "x") k.box("rust", a, y, at, w, h, 0.08, { air: true }); else k.box("rust", at, y, a, 0.08, h, w, { air: true }); };
  for (let i = 0; i <= n; i++) put(u0 + ((u1 - u0) * i) / n, (y0 + y1) / 2, 0.06, y1 - y0); for (let j = 1; j < m; j++) put((u0 + u1) / 2, y0 + ((y1 - y0) * j) / m, u1 - u0, 0.05);
}

function hall(k: Kit): void {
  const { x0, x1, z0, z1, roof: R } = HALL, up = 4.5, west: Hole[] = [[1, 5, 3, 9.6], [8, 12, 3, 9.6], [20.5, 24.5, 3, 9.6]], east: Hole[] = [[-6, -2, 7, 10], [1, 5, 7, 10], [8, 12, 7, 10], [15, 19, 7, 10], [21, 25, 7, 10]], south: Hole[] = [[19, 23, 6.8, 10], [26.5, 30.5, 6.8, 10], [34, 38, 6.8, 10]];
  k.span("concrete", x0, -1, z0, x1, 0.04, z1);
  k.wall("plaster", "z", x0 + 0.25, z0, z1, 0, R, 0.5, [[-5.9, -4.1, 0, 2.5], ...west, [14.3, 17.3, 0, 3.1], [-14.6, -9.6, 5.7, 8.4]]); k.wall("plaster", "z", x1 - 0.25, z0, z1, 0, R, 0.5, [[3, 5.4, 0, 2.7], ...east]);
  k.wall("plaster", "x", z1 - 0.25, x0 + 0.5, x1 - 0.5, 0, R, 0.5, [[25, 32, 0, 5], ...south]); k.wall("plaster", "x", z0 + 0.25, x0 + 0.5, x1 - 0.5, 0, R, 0.5, [[19, 24, 5.7, 8.4], [27, 32, 5.7, 8.4], [35, 38.5, 5.7, 8.4], [36, 38, 0, 2.5]]);
  for (const h of west) bars(k, "z", x0 + 0.25, ...h); for (const h of east) bars(k, "z", x1 - 0.25, ...h); for (const h of south) bars(k, "x", z1 - 0.25, ...h);
  // Piers, a cornice, a canopy over the shutter and the shutter itself, stuck half way
  for (const z of [z0 + 0.4, -8, -1, 6.5, 18.8, z1 - 0.4]) k.span("concrete", x0 - 0.28, 0, z - 0.5, x0 + 0.02, R - 0.5, z + 0.5); k.span("concrete", x0 - 0.4, R - 0.5, z0 - 0.4, x0 + 0.02, R - 0.08, z1 + 0.4); k.span("concrete", x0 - 0.4, R - 0.5, z1 - 0.02, x1 + 0.4, R - 0.08, z1 + 0.4);
  for (const x of [x0 + 0.5, 24, 33, x1 - 0.5]) k.span("concrete", x - 0.45, 0, z1 - 0.02, x + 0.45, R - 0.5, z1 + 0.26); k.span("steel", 24.4, 5.6, z1 - 0.02, 32.6, 5.72, z1 + 1.5); k.span("corrugated", 25, 2.5, 27.7, 32, 5, 27.76);
  for (const z of [-15.2, -8, -1, 6.5, 13.2, 18.8, 26.4]) for (const x of [x0 + 0.85, x1 - 0.85]) { if (z === 13.2 && x < 20) continue; k.span("concrete", x - 0.35, 0, z - 0.4, x + 0.35, 8, z + 0.4); }
  for (const x of [x0 + 0.95, x1 - 0.95]) k.span("steel", x - 0.2, 8, z0 + 0.6, x + 0.2, 8.55, z1 - 0.6); for (const z of [19.5, 21.5]) k.span("green", x0 + 0.8, 8.6, z - 0.3, x1 - 0.8, 9.5, z + 0.3); k.box("rust", 31, 8.2, 20.5, 1.6, 1, 2.4); k.pipe(31, 6.4, 20.5, 0.04, 3, "y", "grating"); k.box("rust", 31, 4.8, 20.5, 0.4, 0.5, 0.3); // The crane
  // Roof bays. Two have fallen in, and over some there was glass.
  const fallen = new Set(["1,2", "2,5"]), deep = (z1 - z0) / 7; for (let i = 0; i < 4; i++) for (let j = 0; j < 7; j++) { if (fallen.has(`${i},${j}`)) continue; const u = x0 + i * 6, v = z0 + j * deep; if ((i === 1 || i === 2) && j % 2 === 0) { k.span("corrugated", u, R, v, u + 6, R + 0.14, v + 1.7); k.span("corrugated", u, R, v + 4.6, u + 6, R + 0.14, v + deep); } else k.span("corrugated", u, R, v, u + 6, R + 0.14, v + deep); }
  for (let j = 0; j <= 7; j++) { const z = z0 + 0.3 + (j * 43.4) / 7; k.box("steel", 29, R - 0.15, z, 23, 0.16, 0.16, { air: true }); k.box("steel", 29, R - 1.1, z, 23, 0.12, 0.12, { air: true }); for (let x = 19; x < 40; x += 2) k.box("steel", x, R - 0.62, z, 0.07, 0.95, 0.07, { air: true }); }
  generator(k, 29, 2); generator(k, 29, 16); for (const z of [9, 21, -4]) { k.lamp(24, 8, z); k.lamp(34, 8, z); }
  panels(k, 39.3, 13, 0, "z", 6); panels(k, 39.3, 22.4, 0, "z", 5); for (const [x, z] of [[20.6, 8.5], [21.4, 9.4], [35.6, 25], [19.4, 25.6]] as const) barrel(k, x, z); for (const [x, z, y] of [[22.6, 20.6, 0.3], [34.2, 9.2, -0.5], [35.3, 9.9, 0.1]] as const) crate(k, x, z, y); rubble(k, 20, 12.6); rubble(k, 25.5, 23.6); rubble(k, 25, -3.4);
  // The gallery with the control room, a stair up to it, and the workshop below
  k.span("concrete", x0 + 0.5, up - 0.3, z0 + 0.5, x1 - 0.5, up, -8); for (const x of [22, 27.5, 33, 38.6]) k.span("concrete", x - 0.2, 0, -8.6, x + 0.2, up - 0.3, -8.2); k.stairs("grating", 37, 0.6, -8, 1.6, 0, up); k.rail(x0 + 0.5, -8.03, 36.1, -8.03, up); k.rail(37.9, -8.03, x1 - 0.5, -8.03, up);
  k.wall("plaster", "x", -9.05, x0 + 0.5, 33, up, up + 3.1, 0.14, [[19, 22, 5.5, 7], [22.4, 25.4, 5.5, 7], [25.8, 28.8, 5.5, 7], [29.2, 32.2, 5.5, 7]]); k.wall("plaster", "z", 33, z0 + 0.5, -9, up, up + 3.1, 0.14, [[-12.7, -11.3, up, up + 2.3]]); k.span("plaster", x0 + 0.5, up + 3.1, z0 + 0.5, 33.1, up + 3.22, -8.9);
  k.box("green", 25.5, up + 0.45, -10.4, 6, 0.9, 0.8); k.box("grating", 25.5, up + 0.96, -10.5, 5.6, 0.12, 0.4, { air: true }); panels(k, 25, -15.1, up, "x", 2.7); locker(k, 18.1, -13.6, up, "z"); bench(k, 30.6, -14.6, up); k.lamp(25, up + 3, -12.4); k.lamp(25, 4.1, -12.4);
  k.wall("concrete", "x", -9, x0 + 0.5, 33.15, 0, up - 0.3, 0.3, [[22, 24.6, 0, 3]]); k.wall("concrete", "z", 33, z0 + 0.5, -9.15, 0, up - 0.3, 0.3); bench(k, 18.9, -12.6, 0, "z"); shelf(k, 30.6, -15); locker(k, 32.4, -11.6, 0, "z");
  k.item("rifle", 28.5, -12.6, up); k.item("armor", 20, -12, up); k.item("marksman", 35.5, -14, up); k.item("shotgun", 25, -13); k.item("med", 29.5, -11); k.item("minigun", 36.5, 19.4); k.item("smg", 22.4, 5.4); k.item("armor", 37.4, 6); k.item("revolver", 20.2, 22.6);
}

function yard(k: Kit): void {
  const top = 0.03, pave = (x0: number, z0: number, x1: number, z1: number): void => k.span("asphalt", x0, 0, z0, x1, top, z1, { air: true }); pave(11.5, -36, 44, -16); pave(11.5, -16, 17, 28); pave(41, -16, 44, 28); pave(11.5, 28, 44, 58);
  for (const x of [21, 27]) { k.pipe(x, 1.6, -30, 0.95, 27.4, "z", "rust"); k.box("none", x, 1.5, -30, 1.8, 2.1, 27.4); for (const z of [-40, -32, -24]) k.box("concrete", x, 0.5, z, 2.8, 1, 0.8); k.span("concrete", x - 1.7, 0, -19.6, x + 1.7, 3.2, -16); } // Penstocks
  shelter(k, 21.5, 38, 2); shelter(k, 17, 47, 3); transformer(k, 38, 36.5); transformer(k, 38, 43); pylon(k, 39, 52); pylon(k, 13, -31);
  for (const [x, z, y] of [[14, 6, 1.6], [13.8, 13.5, 1.4], [33, 32.6, 0.1], [27, 50, 0.7], [14, -12, 0.2], [32, -26, 0.9], [-16.4, 3, 0.35], [-13.2, 8, 1.2], [-19.3, -10, -0.4]] as const) block(k, x, z, y);
  for (const [x, z] of [[13.3, 25], [31, 41.5], [-22.5, -13.2]] as const) spool(k, x, z); for (const [x, z] of [[14.8, 21], [15.3, 21.8], [35, 30], [30.5, -21], [13.6, -20]] as const) barrel(k, x, z);
  // A store without much of a roof, and the gate house on the far side of the water, which has none
  k.wall("brick", "x", 50, 24, 29, 0, 3, 0.3, [[25, 26.3, 0, 2.3]]); k.wall("brick", "x", 55, 24, 29, 0, 3, 0.3); k.wall("brick", "z", 24.15, 50.15, 54.85, 0, 3, 0.3); k.wall("brick", "z", 28.85, 50.15, 54.85, 0, 3, 0.3, [[51.5, 53.5, 1, 2.3]]); k.box("corrugated", 26.5, 3.2, 52.5, 5.6, 0.1, 5.8, { pitch: 0.06 });
  k.wall("brick", "x", -16, -25, -19, 0, 3, 0.3, [[-23.5, -22, 1, 2.2]]); k.wall("brick", "z", -25, -16, -11, 0, 2.4, 0.3); k.wall("brick", "z", -19, -16, -11, 0, 1.7, 0.3, [[-14.5, -13, 0, 2]]); k.wall("brick", "x", -11, -25, -22.4, 0, 1.1, 0.3);
  k.item("launcher", 26.5, 53); k.item("smg", 21.5, 38.4, 0.08); k.item("rifle", 17, 46.2, 0.08); k.item("med", 35.4, 47); k.item("pistol", -21.4, -14.2); k.item("tomahawk", 34, -20); k.item("rifle", -12, -20);
}

/** Stones that came down with the years. */
function scree(k: Kit): void { const r = mulberry(77); for (let i = 0; i < 7; i++) { const x = -44 + i * 5 + r() * 2; k.box("concrete", x, 0.2, -38 + r() * 3, 0.9 + r(), 0.5, 0.8 + r() * 0.5, { yaw: r() * 3 }); } }
export function station(k: Kit): void { dam(k); hall(k); yard(k); scree(k); }
