import type { MapBuilder } from "./builder";

/* Furniture, vehicles and field works that buildings and yards are dressed with. */

const OLIVE = 0x6f7357, RUST = 0x8b5a44, CRATE = 0xb48a58, WOOD = 0x9b7950;

export function container(b: MapBuilder, x: number, z: number, along: "x" | "z", tint: number, y = 0) {
  const [sx, sz] = along === "x" ? [6, 2.4] : [2.4, 6];
  b.box(x, y, z, sx, 2.55, sz, "metal", { tint });
  if (Math.round(Math.abs(x) * 3 + Math.abs(z) + y) % 3 === 0) for (const s of [-1, 1]) { const o = s * 1.245, yaw = s > 0 ? 0 : Math.PI; if (along === "x") b.sign("ground", x, y + 1.35, z + o, 4.6, 1.21, yaw); else b.sign("ground", x + o, y + 1.35, z, 4.6, 1.21, yaw + Math.PI / 2); }
  // Corrugation ribs and corner posts, drawn only.
  for (let i = 0; i < 12; i++) {
    const o = -2.75 + i * 0.5;
    for (const s of [-1, 1]) {
      if (along === "x") b.box(x + o, y + 0.16, z + s * 1.21, 0.2, 2.2, 0.05, "metal", { tint, move: false, shot: false });
      else b.box(x + s * 1.21, y + 0.16, z + o, 0.05, 2.2, 0.2, "metal", { tint, move: false, shot: false });
    }
  }
}
export function crate(b: MapBuilder, x: number, z: number, s = 1.2, yaw = 0, y = 0) {
  b.box(x, y, z, s, s, s, "wood", { yaw, tint: CRATE });
  for (const e of [0, s - 0.1]) b.box(x, y + e, z, s + 0.05, 0.1, s + 0.05, "wood", { yaw, tint: 0x8f6a40, move: false, shot: false });
}
export function jersey(b: MapBuilder, x: number, z: number, yaw = 0) {
  b.box(x, 0, z, 3, 0.95, 0.42, "concrete", { yaw });
  b.box(x, 0, z, 3, 0.26, 0.66, "concrete", { yaw, move: false, shot: false });
}
export function sandbags(b: MapBuilder, x: number, z: number, len: number, yaw = 0, h = 1.05) {
  const rows = Math.round(h / 0.21);
  b.box(x, 0, z, len, rows * 0.21, 0.55, "sandbag", { yaw, vis: false });
  for (let r = 0; r < rows; r++) {
    b.box(x, r * 0.21, z, len - (r % 2) * 0.24, 0.2, 0.62 - r * 0.03, "sandbag", { yaw, move: false, shot: false, tint: r % 2 ? 0xffffff : 0xe2dccd });
  }
}
export function hesco(b: MapBuilder, x: number, z: number, nx: number, nz: number) {
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++)
    b.box(x + (i - (nx - 1) / 2) * 1.1, 0, z + (j - (nz - 1) / 2) * 1.1, 1.08, 1.4, 1.08, "sandbag", { tint: 0xb8ad96 });
  // Earth heaped on top, and the wire cage that holds the cloth
  const N = { move: false, shot: false }, W = nx * 1.1, D = nz * 1.1, WIRE = { ...N, tint: 0x6c716c };
  b.box(x, 1.4, z, W - 0.2, 0.07, D - 0.2, "dirt", { ...N, tint: 0xd8c8ac });
  for (const y of [0.45, 0.92, 1.37]) { b.box(x, y, z, W + 0.02, 0.025, D + 0.02, "metal", WIRE); }
  for (let i = 0; i <= nx; i++) for (const s of [-1, 1]) b.box(x + (i - nx / 2) * 1.1, 0, z + s * (D / 2), 0.04, 1.42, 0.03, "metal", WIRE);
  for (let j = 0; j <= nz; j++) for (const s of [-1, 1]) b.box(x + s * (W / 2), 0, z + (j - nz / 2) * 1.1, 0.03, 1.42, 0.04, "metal", WIRE);
}
type CarPart = (lx: number, y: number, lz: number, sx: number, sy: number, sz: number, tint: number, solid?: boolean, pitch?: number) => void;
const GLASS = 0x46555e, TYRE = 0x1d1d1d, TRIM = 0x2c2f30, WHEEL = 0.31;
/** Four crossed slats fill an eight-sided tyre. `out` is the side of the car it is on. */
function wheel(part: CarPart, out: number, z: number): void {
  const edge = 2 * WHEEL * Math.tan(Math.PI / 8); for (let i = 0; i < 4; i++) part(out * 0.8, WHEEL - edge / 2, z, 0.24, edge, WHEEL * 2, TYRE, false, (i * Math.PI) / 4);
  const hub = 0.17; for (let i = 0; i < 2; i++) part(out * 0.91, WHEEL - hub, z, 0.04, hub * 2, hub * 2, 0xa9aba6, false, (i * Math.PI) / 4);
}
/** A windscreen from the cabin's edge at `z` down to the body, `run` metres on. Its thickness fills the corner, so no gap shows from the side. */
function screen(part: CarPart, z: number, run: number, dir: number): void {
  const base = 0.9, rise = 0.53, len = Math.hypot(rise, run), deep = (rise * run) / len, a = Math.atan2(rise, run);
  part(0, base + rise / 2 - (Math.cos(a) * deep) / 2 - deep / 2, z + dir * (run / 2 - (Math.sin(a) * deep) / 2), 1.46, deep, len, GLASS, false, dir * a);
}
/** A saloon left where it stopped. Only the body and the cabin stop anything; the nose points along -z. */
export function car(b: MapBuilder, x: number, z: number, yaw: number, tint: number): void {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const part: CarPart = (lx, y, lz, sx, sy, sz, t, solid = false, pitch = 0) => b.box(x + lx * c + lz * s, y, z - lx * s + lz * c, sx, sy, sz, "metal", { yaw, tint: t, move: solid, shot: solid, pitch });
  part(0, 0.35, 0, 1.75, 0.55, 4.2, tint, true); part(0, 0.9, 0.25, 1.55, 0.55, 2.2, GLASS, true); part(0, 1.43, 0.25, 1.57, 0.06, 2.24, tint); part(0, 0.2, 0, 1.6, 0.16, 3.9, TRIM);
  for (const e of [-1, 1]) {
    for (const q of [-1.35, 1.35]) { wheel(part, e, q); part(e * 0.88, 0.62, q, 0.03, 0.07, 0.8, TRIM); }
    for (const q of [-0.8, 0.3, 1.3]) part(e * 0.77, 0.9, q, 0.05, 0.54, 0.09, tint);
    part(e * 0.885, 0.74, 0.1, 0.02, 0.05, 0.16, TRIM); part(e * 0.62, 0.63, -2.11, 0.34, 0.15, 0.04, 0xf2f0e4); part(e * 0.62, 0.63, 2.11, 0.3, 0.14, 0.04, 0xa51d18);
  }
  screen(part, -0.85, 0.6, -1); screen(part, 1.35, 0.5, 1);
  for (const q of [-2.13, 2.13]) part(0, 0.36, q, 1.7, 0.17, 0.14, TRIM);
  part(0, 0.62, -2.11, 0.72, 0.14, 0.03, TRIM);
}
export function truck(b: MapBuilder, x: number, z: number, yaw: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const part = (lx: number, y: number, lz: number, sx: number, sy: number, sz: number, tint = OLIVE, solid = true) =>
    b.box(x + lx * c + lz * s, y, z - lx * s + lz * c, sx, sy, sz, "metal", { yaw, tint, move: solid, shot: solid });
  part(0, 0.55, 0, 2.1, 0.3, 6.2, 0x3a3c34);
  part(0, 0.85, -2.5, 2.1, 0.75, 1.2);          // bonnet
  part(0, 0.85, -1.2, 2.2, 1.55, 1.4);          // cab
  part(0, 1.6, -1.92, 1.9, 0.6, 0.06, 0x20262a, false);
  part(0, 0.85, 1.35, 2.3, 0.18, 3.5);          // bed
  for (const e of [-1.1, 1.1]) part(e, 1.03, 1.35, 0.1, 0.6, 3.5);
  part(0, 1.03, 3.05, 2.3, 0.6, 0.1);
  part(0, 1.03, -0.35, 2.3, 0.9, 0.1);
  for (const lz of [-2.3, 0.7, 2.1]) for (const e of [-0.95, 0.95])
    part(e, 0, lz, 0.32, 0.95, 0.95, 0x1c1c1c);
}

export function shelf(b: MapBuilder, x0: number, x1: number, z0: number, z1: number, y: number, h: number) {
  for (const x of [x0, x1]) for (const z of [z0, z1]) b.box(x, y, z, 0.05, h, 0.05, "metal", { tint: 0x4d5254, move: false });
  for (const k of [0.12, 0.5, 0.88]) b.span(x0, x1, y + h * k, y + h * k + 0.04, z0, z1, "metal", { tint: 0x747b70, move: false });
  b.span(x0, x1, y, y + h, z0, z1, "metal", { vis: false, shot: false });
}
export function desk(b: MapBuilder, x: number, z: number, along: "x" | "z", y = 0) {
  const [sx, sz] = along === "x" ? [1.7, 0.75] : [0.75, 1.7];
  b.box(x, y + 0.72, z, sx, 0.05, sz, "wood", { tint: WOOD });
  for (const e of [-1, 1]) { const o = e * 0.78; b.box(x + (along === "x" ? o : 0), y, z + (along === "x" ? 0 : o), along === "x" ? 0.05 : 0.65, 0.72, along === "x" ? 0.65 : 0.05, "metal", { tint: 0x4d5254 }); }
}
/** Rifles standing in a rack against a wall at z, drawn only. */
export function rifles(b: MapBuilder, x0: number, n: number, z: number, y = 0) {
  b.span(x0 - 0.1, x0 + n * 0.26, y + 0.1, y + 0.2, z - 0.14, z + 0.14, "wood", { tint: 0x6d563a, move: false }); b.span(x0 - 0.1, x0 + n * 0.26, y + 0.85, y + 0.93, z - 0.14, z - 0.02, "wood", { tint: 0x6d563a, move: false });
  for (let i = 0; i < n; i++) {
    const x = x0 + 0.06 + i * 0.26, o = { tint: 0x2a2c2c, move: false, shot: false };
    b.box(x, y + 0.2, z, 0.045, 0.24, 0.12, "metal", o); b.box(x, y + 0.42, z, 0.05, 0.3, 0.075, "metal", o); b.box(x, y + 0.72, z, 0.045, 0.24, 0.06, "metal", o); b.box(x, y + 0.96, z, 0.018, 0.2, 0.018, "metal", o); b.box(x, y + 0.5, z + 0.08, 0.026, 0.09, 0.16, "metal", o);
  }
}
export function ammoBoxes(b: MapBuilder, x: number, z: number, y = 0, yaw = 0) {
  b.box(x, y, z, 0.95, 0.42, 0.5, "wood", { tint: 0x66704f, yaw }); b.box(x + 0.05, y + 0.42, z, 0.95, 0.42, 0.5, "wood", { tint: 0x5c6648, yaw: yaw + 0.08 });
  b.box(x, y + 0.84, z, 0.34, 0.2, 0.18, "metal", { tint: 0x4f5a40, yaw: yaw + 0.5, move: false });
}

/** A burnt-out tank: the heaviest cover on the map. */
export function tank(b: MapBuilder, x: number, z: number, yaw: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw), HULL = 0x4d4d40, BURNT = 0x3a3027;
  const part = (lx: number, y: number, lz: number, sx: number, sy: number, sz: number, tint = HULL, turn = 0, pitch = 0, solid = true) => b.box(x + lx * c + lz * s, y, z - lx * s + lz * c, sx, sy, sz, "metal", { yaw: yaw + turn, pitch, tint, move: solid, shot: solid });
  part(0, 0.45, 0, 2.2, 0.75, 5.6); part(0, 1.1, 0.35, 3.1, 0.22, 4.9); part(0, 0.62, -2.72, 2.15, 0.1, 1.2, HULL, 0, -0.6, false);
  for (const e of [-1.3, 1.3]) {
    part(e, 0.12, 0, 0.5, 0.92, 5.2, 0x2a2927); part(e, 0.3, 0, 0.5, 0.56, 6, 0x2a2927);
    for (let i = 0; i < 6; i++) for (let q = 0; q < 4; q++) part(e * 1.23, 0.47 - 0.33, -2.2 + i * 0.88, 0.06, 0.66, 0.27, 0x55503f, 0, q * Math.PI / 4, false); // Four crossed bars make an octagon
    for (let i = 0; i < 17; i++) part(e, 1.035, -2.45 + i * 0.3, 0.54, 0.05, 0.12, 0x1f1e1c, 0, 0, false);
  }
  part(0.1, 1.32, 0.3, 2.1, 0.62, 2.3, BURNT, 0.5); part(0.1, 1.4, 0.3, 2.4, 0.4, 1.7, BURNT, 0.5, 0, false); part(0.5, 1.94, 0.6, 0.62, 0.1, 0.62, 0x2a2927, 0.5, 0, false);
  const g = 0.5, dz = -2.5; part(0.1 + Math.sin(g) * dz, 1.56, 0.3 + Math.cos(g) * dz, 0.15, 0.15, 3, 0x33302a, g, -0.07, false); part(0.1 + Math.sin(g) * -3.95, 1.45, 0.3 + Math.cos(g) * -3.95, 0.23, 0.23, 0.4, 0x33302a, g, -0.07, false);
}
export function waterTower(b: MapBuilder, x: number, z: number) {
  for (const sx of [-1.3, 1.3]) for (const sz of [-1.3, 1.3]) b.box(x + sx, 0, z + sz, 0.16, 6.6, 0.16, "metal", { tint: 0x6a5a4c });
  for (const y of [2.6, 4.7]) for (const s of [-1.3, 1.3]) { b.box(x + s, y, z, 0.07, 0.1, 2.6, "metal", { tint: 0x6a5a4c, move: false }); b.box(x, y, z + s, 2.6, 0.1, 0.07, "metal", { tint: 0x6a5a4c, move: false }); }
  b.span(x - 1.8, x + 1.8, 6.6, 6.75, z - 1.8, z + 1.8, "metal", { tint: 0x5b6163 });
  b.cyl(x, 8.1, z, 1.65, 2.7, "y", "metal", 0x9c9486); b.cyl(x, 9.55, z, 1.72, 0.2, "y", "metal", 0x6a5a4c); b.cyl(x, 9.75, z, 0.9, 0.24, "y", "metal", 0x6a5a4c); b.cyl(x, 3.4, z, 0.09, 6.6, "y", "metal", RUST);
}
