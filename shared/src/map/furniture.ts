import type { MapBuilder, Material } from "./builder";

/*
 * What rooms are furnished with. A piece stands with its back to a wall at (x, z) and faces `yaw`: 0 looks along +Z.
 * Everything drawn is small decoration that vanishes with distance; one plain hidden box per piece does the colliding.
 */
const LINEN = 0xe4ddcf, OAK = 0x9b7550, PINE = 0xc09a68, WALNUT = 0x6a4a34, STEEL = 0x8d9496, DARK = 0x2b2d2e, WHITE = 0xe9e7e0, GREEN = 0x5d7a4c;
export const CLOTH = [0x7d5a50, 0x56697a, 0x6c7a5a, 0x8a7350, 0x4f5560, 0x92604a] as const;
const COVERS = [0x8c3f37, 0x3f5f7c, 0x51704a, 0xb08a3e, 0x5d4a68, 0xc9bfa6] as const;
const at = <T>(list: readonly T[], i: number): T => list[Math.abs(Math.round(i)) % list.length]!;

type Draw = (lx: number, y: number, lz: number, sx: number, sy: number, sz: number, mat: Material, tint: number) => void;
/** `draw` adds a visible part and `body` a hidden solid one, both in the piece's own frame. */
function frame(b: MapBuilder, x: number, z: number, yaw: number, y: number): { draw: Draw; body: (lx: number, lz: number, sx: number, sy: number, sz: number, shot?: boolean) => void } {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return {
    draw: (lx, h, lz, sx, sy, sz, mat, tint) => b.box(x + lx * c + lz * s, y + h, z - lx * s + lz * c, sx, sy, sz, mat, { yaw, tint, fine: true, move: false, shot: false }),
    body: (lx, lz, sx, sy, sz, shot = true) => b.box(x + lx * c + lz * s, y, z - lx * s + lz * c, sx, sy, sz, "wood", { yaw, vis: false, shot }),
  };
}
type Piece = (b: MapBuilder, x: number, z: number, yaw: number, y?: number, v?: number) => void;

export const bed: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 1.05, 1.5, 0.55, 2.05);
  draw(0, 0.12, 1.05, 1.5, 0.2, 2.05, "wood", OAK); draw(0, 0.32, 1.06, 1.42, 0.2, 1.96, "plaster", LINEN); draw(0, 0.38, 1.38, 1.5, 0.17, 1.36, "sandbag", at(CLOTH, v)); draw(0, 0.12, 0.04, 1.56, 0.95, 0.07, "wood", OAK);
  for (const s of [-0.36, 0.36]) draw(s, 0.5, 0.36, 0.56, 0.12, 0.36, "plaster", WHITE); for (const s of [-1.02, 1.02]) { draw(s, 0, 0.24, 0.42, 0.48, 0.4, "wood", WALNUT); body(s, 0.24, 0.42, 0.48, 0.4); }
  draw(1.02, 0.48, 0.24, 0.07, 0.2, 0.07, "metal", DARK); draw(1.02, 0.66, 0.24, 0.24, 0.2, 0.24, "plaster", 0xf0dfb4);
};
export const bunk: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 1, 0.9, 1.75, 2);
  for (const s of [-0.42, 0.42]) for (const e of [0.05, 1.95]) draw(s, 0, e, 0.06, 1.8, 0.06, "metal", 0x54605a);
  for (const h of [0.35, 1.25]) { draw(0, h, 1, 0.86, 0.06, 1.95, "metal", 0x54605a); draw(0, h + 0.06, 1, 0.8, 0.14, 1.88, "plaster", LINEN); draw(0, h + 0.14, 1.25, 0.84, 0.1, 1.3, "sandbag", v % 2 ? 0x6b7257 : 0x5c6470); draw(0, h + 0.2, 0.28, 0.5, 0.09, 0.3, "plaster", WHITE); }
};
/** `v` picks the cloth; `wide` seats three or one. */
export function sofa(b: MapBuilder, x: number, z: number, yaw: number, y = 0, v = 0, wide = 2): void {
  const { draw, body } = frame(b, x, z, yaw, y), t = at(CLOTH, v), n = wide > 1.4 ? 2 : 1, w = (wide - 0.36) / n; body(0, 0.45, wide, 0.72, 0.9);
  draw(0, 0.1, 0.47, wide - 0.1, 0.22, 0.82, "sandbag", t); draw(0, 0.1, 0.12, wide, 0.72, 0.22, "sandbag", t); for (const s of [-1, 1]) draw(s * (wide / 2 - 0.09), 0.1, 0.46, 0.18, 0.5, 0.86, "sandbag", t);
  for (let i = 0; i < n; i++) { draw((i - (n - 1) / 2) * w, 0.32, 0.54, w - 0.02, 0.14, 0.66, "sandbag", t); draw((i - (n - 1) / 2) * w, 0.46, 0.27, w - 0.04, 0.34, 0.14, "sandbag", t); }
}
export const lowTable: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0, 1.1, 0.4, 0.55); draw(0, 0.34, 0, 1.1, 0.05, 0.55, "wood", WALNUT); draw(0, 0.12, 0, 1, 0.03, 0.46, "wood", WALNUT);
  for (const s of [-0.5, 0.5]) for (const e of [-0.23, 0.23]) draw(s, 0, e, 0.05, 0.34, 0.05, "wood", WALNUT); draw(-0.2, 0.39, 0.05, 0.24, 0.03, 0.17, "wood", at(COVERS, v)); draw(0.28, 0.39, -0.08, 0.08, 0.1, 0.08, "plaster", WHITE);
};
const chair = (draw: Draw, lx: number, lz: number, face: number, tint: number) => { draw(lx, 0.43, lz, 0.4, 0.04, 0.4, "wood", tint); draw(lx, 0.47, lz - face * 0.18, 0.38, 0.44, 0.03, "wood", tint); for (const s of [-0.17, 0.17]) for (const e of [-0.17, 0.17]) draw(lx + s, 0, lz + e, 0.035, 0.43, 0.035, "wood", tint); };
/** Centred on (x, z), laid for a meal nobody finished. */
export const dining: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y), t = v % 2 ? PINE : OAK; body(0, 0, 1.5, 0.76, 0.85, false); draw(0, 0.71, 0, 1.5, 0.05, 0.85, "wood", t); for (const s of [-0.68, 0.68]) for (const e of [-0.36, 0.36]) draw(s, 0, e, 0.07, 0.71, 0.07, "wood", t);
  for (const s of [-0.36, 0.36]) for (const e of [-1, 1]) { chair(draw, s, e * 0.62, -e, t); draw(s, 0.76, e * 0.25, 0.22, 0.015, 0.22, "plaster", WHITE); } draw(0, 0.76, 0, 0.1, 0.2, 0.1, "metal", STEEL);
};
/** Cupboards with a sink and a cooker, `len` metres of them. */
export function counter(b: MapBuilder, x: number, z: number, yaw: number, len: number, y = 0, v = 0): void {
  const { draw, body } = frame(b, x, z, yaw, y), n = Math.max(2, Math.round(len / 0.6)), w = len / n, t = at([0xd6d2c4, 0x7f9488, 0xa9987c, 0x8094a4], v); body(0, 0.31, len, 0.92, 0.62);
  draw(0, 0.08, 0.3, len, 0.78, 0.56, "wood", t); draw(0, 0.86, 0.31, len, 0.05, 0.62, "concrete", 0x55575a); draw(0, 0, 0.27, len, 0.08, 0.5, "wood", DARK); draw(0, 0.91, 0.02, len, 0.16, 0.03, "plaster", WHITE);
  for (let i = 0; i < n; i++) { const lx = (i + 0.5) * w - len / 2; if (i === n - 1) { draw(lx, 0.1, 0.59, w - 0.03, 0.72, 0.03, "metal", DARK); draw(lx, 0.7, 0.62, w * 0.7, 0.03, 0.03, "metal", STEEL); for (const s of [-0.13, 0.13]) for (const e of [0.19, 0.43]) draw(lx + s, 0.91, e, 0.17, 0.02, 0.17, "metal", 0x151515); continue; } draw(lx, 0.12, 0.59, w - 0.03, 0.7, 0.02, "wood", t); draw(lx + w * 0.3, 0.55, 0.61, 0.02, 0.14, 0.02, "metal", STEEL); }
  const sink = (0.5 * w) - len / 2 + w * Math.floor((n - 1) / 2); draw(sink, 0.905, 0.31, 0.5, 0.015, 0.38, "metal", STEEL); draw(sink, 0.92, 0.08, 0.04, 0.24, 0.04, "metal", STEEL); draw(sink, 1.13, 0.16, 0.035, 0.035, 0.2, "metal", STEEL);
}
export const fridge: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0.34, 0.72, 1.8, 0.68); draw(0, 0.04, 0.32, 0.72, 1.76, 0.62, "plaster", WHITE); draw(0, 0.06, 0.645, 0.7, 1.08, 0.04, "plaster", WHITE); draw(0, 1.17, 0.645, 0.7, 0.6, 0.04, "plaster", WHITE); for (const h of [0.7, 1.25]) draw(-0.29, h, 0.68, 0.03, 0.34, 0.03, "metal", STEEL);
};
/** Shelves of books, `w` wide. */
export function bookcase(b: MapBuilder, x: number, z: number, yaw: number, w = 0.9, y = 0, v = 0): void {
  const { draw, body } = frame(b, x, z, yaw, y), t = v % 2 ? WALNUT : OAK; body(0, 0.16, w, 1.95, 0.32); for (const s of [-1, 1]) draw(s * (w / 2 - 0.02), 0, 0.16, 0.04, 1.95, 0.32, "wood", t); draw(0, 0, 0.015, w, 1.95, 0.03, "wood", t);
  for (let k = 0; k < 5; k++) { const h = 0.06 + k * 0.38; draw(0, h, 0.16, w - 0.04, 0.03, 0.3, "wood", t); if (k === 4) break; const f = 0.35 + ((v * 7 + k * 5) % 10) / 24, l = (w - 0.1) * f; draw(-w / 2 + 0.05 + l / 2, h + 0.03, 0.15, l, 0.25, 0.2, "wood", at(COVERS, v + k)); const r = (w - 0.1) * (1 - f) * 0.62; draw(w / 2 - 0.05 - r / 2, h + 0.03, 0.15, r, 0.2, 0.18, "wood", at(COVERS, v + k + 2)); }
  draw(0, 1.92, 0.16, w, 0.03, 0.32, "wood", t);
}
export const wardrobe: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y), t = v % 2 ? PINE : WALNUT; body(0, 0.28, 0.94, 1.95, 0.56); draw(0, 0, 0.27, 0.94, 1.95, 0.52, "wood", t); for (const s of [-1, 1]) { draw(s * 0.23, 0.12, 0.54, 0.43, 1.74, 0.03, "wood", t); draw(s * 0.05, 0.9, 0.57, 0.025, 0.2, 0.03, "metal", STEEL); }
};
export const dresser: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y), t = v % 2 ? OAK : PINE; body(0, 0.23, 1.1, 0.82, 0.46); draw(0, 0.06, 0.22, 1.1, 0.74, 0.42, "wood", t); for (let k = 0; k < 3; k++) { draw(0, 0.1 + k * 0.235, 0.44, 1.04, 0.21, 0.02, "wood", t); draw(0, 0.19 + k * 0.235, 0.46, 0.3, 0.02, 0.02, "metal", DARK); } draw(0.25, 0.8, 0.2, 0.12, 0.22, 0.12, "plaster", 0x7c98a6);
};
export const television: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0.22, 1.4, 0.5, 0.44); draw(0, 0.05, 0.22, 1.4, 0.42, 0.42, "wood", WALNUT); draw(0, 0.47, 0.2, 0.34, 0.05, 0.2, "metal", DARK); draw(0, 0.54, 0.2, 1.06, 0.62, 0.06, "metal", DARK); draw(0, 0.57, 0.235, 1, 0.56, 0.01, "metal", 0x0d1114);
};
/** A desk with a screen, a keyboard and a chair. */
export const workplace: Piece = (b, x, z, yaw, y = 0, v = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0.36, 1.4, 0.75, 0.72, false); draw(0, 0.7, 0.36, 1.4, 0.04, 0.7, "wood", v % 2 ? 0xb9ad98 : OAK); for (const s of [-0.66, 0.66]) draw(s, 0, 0.36, 0.04, 0.7, 0.64, "metal", 0x4d5254); draw(0.42, 0.1, 0.34, 0.4, 0.58, 0.55, "metal", 0x6e7577);
  draw(-0.1, 0.74, 0.2, 0.24, 0.12, 0.16, "metal", DARK); draw(-0.1, 0.84, 0.18, 0.56, 0.36, 0.04, "metal", DARK); draw(-0.1, 0.74, 0.47, 0.44, 0.02, 0.15, "metal", 0x3c4042); draw(0.45, 0.74, 0.35, 0.24, 0.05 + (v % 3) * 0.03, 0.3, "plaster", WHITE);
  draw(-0.1, 0.42, 0.98, 0.46, 0.08, 0.46, "sandbag", 0x3a4048); draw(-0.1, 0.52, 1.2, 0.44, 0.5, 0.06, "sandbag", 0x3a4048); draw(-0.1, 0.08, 0.98, 0.06, 0.34, 0.06, "metal", DARK); draw(-0.1, 0.04, 0.98, 0.5, 0.04, 0.06, "metal", DARK); draw(-0.1, 0.04, 0.98, 0.06, 0.04, 0.5, "metal", DARK);
};
/** `n` steel lockers in a row, centred. */
export function lockers(b: MapBuilder, x: number, z: number, yaw: number, n: number, y = 0, tint = 0x6c7d86): void {
  const { draw, body } = frame(b, x, z, yaw, y), w = 0.42; body(0, 0.24, n * w, 1.85, 0.48); draw(0, 0.05, 0.22, n * w, 1.8, 0.44, "metal", tint);
  for (let i = 0; i < n; i++) { const lx = (i - (n - 1) / 2) * w; draw(lx, 0.1, 0.45, w - 0.03, 1.7, 0.02, "metal", tint); draw(lx + 0.13, 0.95, 0.47, 0.025, 0.12, 0.02, "metal", DARK); draw(lx, 1.55, 0.465, 0.22, 0.02, 0.01, "metal", DARK); draw(lx, 1.62, 0.465, 0.22, 0.02, 0.01, "metal", DARK); }
}
/** Bath, basin with a mirror, and toilet: 2.9 m along the wall. */
export const bathroom: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); draw(0, 0, 0.95, 3, 0.012, 1.9, "plaster", 0xb9c7c8);
  body(-0.62, 0.38, 1.65, 0.56, 0.75); draw(-0.62, 0, 0.04, 1.65, 0.56, 0.08, "plaster", WHITE); draw(-0.62, 0, 0.72, 1.65, 0.56, 0.08, "plaster", WHITE); for (const s of [-1.4, 0.16]) draw(s, 0, 0.38, 0.09, 0.56, 0.75, "plaster", WHITE); draw(-0.62, 0.1, 0.38, 1.5, 0.05, 0.62, "plaster", WHITE); draw(-1.3, 0.56, 0.38, 0.05, 0.16, 0.05, "metal", STEEL);
  body(0.62, 0.22, 0.52, 0.86, 0.42, false); draw(0.62, 0.72, 0.22, 0.52, 0.14, 0.42, "plaster", WHITE); draw(0.62, 0, 0.16, 0.15, 0.72, 0.15, "plaster", WHITE); draw(0.62, 0.86, 0.06, 0.04, 0.14, 0.04, "metal", STEEL); draw(0.62, 1.2, 0.02, 0.5, 0.62, 0.03, "metal", 0xb8c6cc);
  body(1.22, 0.34, 0.4, 0.42, 0.66); draw(1.22, 0, 0.36, 0.22, 0.3, 0.44, "plaster", WHITE); draw(1.22, 0.3, 0.4, 0.38, 0.09, 0.5, "plaster", WHITE); draw(1.22, 0.36, 0.09, 0.4, 0.42, 0.17, "plaster", WHITE);
};
export const plant: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0, 0.36, 0.9, 0.36, false); draw(0, 0, 0, 0.36, 0.36, 0.36, "brick", 0xc08a6a); draw(0, 0.34, 0, 0.3, 0.03, 0.3, "dirt", 0x6d563a);
  for (let i = 0; i < 5; i++) { const a = i * 2.4, l = 0.1 + (i % 3) * 0.05; b.box(x + Math.cos(a) * l, y + 0.36, z + Math.sin(a) * l, 0.16, 0.5 + (i % 3) * 0.2, 0.025, "grass", { yaw: a, pitch: 0.22, tint: GREEN, fine: true, move: false, shot: false }); }
};
export function rug(b: MapBuilder, x: number, z: number, w: number, d: number, y = 0, v = 0): void {
  const o = { fine: true, move: false, shot: false }; b.box(x, y, z, w, 0.012, d, "sandbag", { ...o, tint: at(CLOTH, v), yaw: Math.PI }); b.box(x, y + 0.012, z, w - 0.3, 0.004, d - 0.3, "plaster", { ...o, tint: at(CLOTH, v + 2) });
}
/** Packets and tins: brighter than books, because shelves stand in their own shade. */
const GOODS = [0xf0c94a, 0xe8654a, 0xf2ead8, 0x5fae7a, 0x6fa4d8, 0xe89a4c, 0xd87a9a] as const;
/** Shop shelving with goods on both sides, `len` long along the way it faces. */
export function gondola(b: MapBuilder, x: number, z: number, yaw: number, len: number, y = 0, v = 0): void {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, len / 2, 0.8, 1.4, len); draw(0, 0, len / 2, 0.05, 1.4, len, "metal", STEEL); draw(0, 0, len / 2, 0.8, 0.12, len, "metal", 0x6e7577);
  for (const h of [0.5, 0.92]) draw(0, h, len / 2, 0.72, 0.03, len, "metal", STEEL);
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) { const n = Math.max(2, Math.floor(len / 0.62)); for (let q = 0; q < n; q++) { const k = v * 3 + i * 7 + q * 5 + s; if (k % 4 === 0) continue; draw(s * 0.2, [0.12, 0.53, 0.95][i]!, (q + 0.5) * (len / n), 0.26, 0.14 + (k % 3) * 0.06, len / n * 0.78, "plaster", at(GOODS, k)); } }
}
/** A shop till or a reception desk. */
export const till: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0.3, 1.8, 1, 0.6); draw(0, 0, 0.3, 1.8, 0.94, 0.55, "wood", OAK); draw(0, 0.94, 0.3, 1.9, 0.05, 0.66, "wood", WALNUT); draw(0.4, 0.99, 0.3, 0.38, 0.14, 0.34, "metal", DARK); draw(0.4, 1.13, 0.24, 0.32, 0.2, 0.05, "metal", DARK); draw(-0.45, 0.99, 0.34, 0.3, 0.03, 0.22, "plaster", WHITE);
};
/** Radio sets in a rack, dials still lit. */
export const radios: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0.28, 1.2, 1.7, 0.56); draw(0, 0, 0.26, 1.2, 1.7, 0.5, "metal", 0x434a40);
  for (let k = 0; k < 4; k++) for (const s of [-0.29, 0.29]) { draw(s, 0.12 + k * 0.39, 0.52, 0.54, 0.34, 0.03, "metal", 0x5b6455); draw(s - 0.12, 0.27 + k * 0.39, 0.54, 0.2, 0.12, 0.01, "metal", k % 2 ? 0x16282a : 0x9fb08a); for (const e of [0.06, 0.18]) draw(s + e, 0.24 + k * 0.39, 0.545, 0.06, 0.06, 0.03, "metal", DARK); }
};
/** A big table with a map of the area, centred. */
export const mapTable: Piece = (b, x, z, yaw, y = 0) => {
  const { draw, body } = frame(b, x, z, yaw, y); body(0, 0, 2.1, 0.88, 1.2, false); draw(0, 0.8, 0, 2.1, 0.07, 1.2, "wood", WALNUT); for (const s of [-0.95, 0.95]) for (const e of [-0.5, 0.5]) draw(s, 0, e, 0.09, 0.8, 0.09, "wood", WALNUT);
  draw(0, 0.87, 0, 1.8, 0.008, 0.95, "plaster", 0xcfc6a4); draw(0.1, 0.878, -0.05, 1.8 * 0.8, 0.004, 0.06, "plaster", 0x6d7f8a); draw(-0.3, 0.878, 0, 0.06, 0.004, 0.85, "plaster", 0x6d7f8a); for (const [lx, lz, t] of [[-0.6, 0.2, 0xa23a30], [0.4, 0.25, 0xa23a30], [0.55, -0.3, 0x3f6a9a], [-0.2, -0.25, 0x3f6a9a]] as const) draw(lx, 0.88, lz, 0.07, 0.07, 0.07, "wood", t);
};
/** A framed picture with its middle at height `h`. */
export function picture(b: MapBuilder, x: number, z: number, yaw: number, w = 0.8, y = 0, v = 0, h = 1.55): void {
  const { draw } = frame(b, x, z, yaw, y); draw(0, h - w * 0.35, 0.015, w, w * 0.7, 0.03, "wood", WALNUT); draw(0, h - w * 0.29, 0.032, w * 0.86, w * 0.58, 0.01, "plaster", at([0x8fa9b5, 0xb79a6a, 0x7d8f6a, 0xa8705a], v)); draw(0, h - w * 0.29, 0.036, w * 0.86, w * 0.2, 0.01, "plaster", at([0x5f7350, 0x7c5a3c, 0x4b6070, 0x54463c], v));
}
/** A row of `n` seats bolted together, centred. */
export function bench(b: MapBuilder, x: number, z: number, yaw: number, n: number, y = 0, tint = 0x3f5a70): void {
  const { draw, body } = frame(b, x, z, yaw, y), w = 0.58; body(0, 0.34, n * w, 0.46, 0.6, false); draw(0, 0.3, 0.3, n * w, 0.06, 0.08, "metal", STEEL); for (const s of [-1, 1]) draw(s * (n * w / 2 - 0.25), 0, 0.3, 0.06, 0.3, 0.5, "metal", STEEL);
  for (let i = 0; i < n; i++) { const lx = (i - (n - 1) / 2) * w; draw(lx, 0.38, 0.36, w - 0.06, 0.06, 0.48, "sandbag", tint); draw(lx, 0.46, 0.1, w - 0.06, 0.44, 0.06, "sandbag", tint); }
}
/** Steel barrels standing together. */
export function barrels(b: MapBuilder, x: number, z: number, n: number, tint: number, y = 0): void { for (let i = 0; i < n; i++) b.drum(x + (i % 2) * 0.64, y, z + Math.floor(i / 2) * 0.64, 0.29, 0.88, "metal", tint); }
