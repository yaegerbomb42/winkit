import { THING } from "../things";
import type { MapBuilder } from "./builder";
import { hatch, hatchway, octCover, octFloor, railing, rungs } from "./shapes";

const OAK = 0x8a6235, GREEN = 0x2f5a48, RED = 0xb8433a, BLUE = 0x3f6fb0, GOLD = 0xd9a63a, STONE = 0xc4bdac, E = Math.PI / 2, W = -Math.PI / 2, N = Math.PI, S = 0;
const NOT = { move: false, shot: false } as const, FINE = { ...NOT, fine: true } as const;

/** The park: a pond with a humped bridge, a bandstand one can get on top of, a fort with a slide, swings, and ramps to skate. 52 x 17 m, below the cliffs. */
export function park(b: MapBuilder, x: number, z: number): void { paths(b, x, z); pond(b, x - 17, z); bandstand(b, x, z); fort(b, x + 20, z - 3.4); playground(b, x + 19, z + 4.4); ramps(b, x + 9.5, z - 5); kiosk(b, x + 9.4, z + 5.4); }

/** A seat with its back to where `yaw` comes from. */
function seat(b: MapBuilder, x: number, z: number, yaw: number): void {
  const c = Math.cos(yaw), s = Math.sin(yaw), o = { yaw, tint: OAK }; for (const k of [0, 0.18, 0.36]) b.box(x + s * k, 0.42, z + c * k, 1.8, 0.05, 0.14, "wood", { ...NOT, ...o }); for (const y of [0.6, 0.78]) b.box(x - s * 0.1, y, z - c * 0.1, 1.8, 0.13, 0.05, "wood", { ...NOT, ...o }); for (const k of [-0.75, 0.75]) b.box(x + c * k + s * 0.14, 0, z - s * k + c * 0.14, 0.07, 0.8, 0.5, "metal", { ...NOT, yaw, tint: 0x24282a });
  b.box(x + s * 0.16, 0, z + c * 0.16, 1.8, 0.46, 0.52, "wood", { yaw, vis: false });
}
function lantern(b: MapBuilder, x: number, z: number): void { b.box(x, 0, z, 0.3, 0.4, 0.3, "metal", { tint: GREEN }); b.box(x, 0.4, z, 0.1, 2.9, 0.1, "metal", { tint: GREEN }); b.box(x, 3.3, z, 0.3, 0.42, 0.3, "lamp", { ...NOT, tint: 0xfff0c8 }); b.box(x, 3.72, z, 0.44, 0.1, 0.44, "metal", { ...NOT, tint: GREEN }); }
function flowers(b: MapBuilder, x: number, z: number, w: number, d: number): void {
  b.box(x, 0, z, w, 0.22, d, "rock", { tint: STONE }); b.box(x, 0.22, z, w - 0.24, 0.05, d - 0.24, "dirt", { ...NOT, tint: 0x6d563a });
  const nx = Math.floor((w - 0.3) / 0.32), nz = Math.floor((d - 0.3) / 0.32); for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) { const q = (i * 5 + k * 3) % 4, px = x - w / 2 + 0.3 + i * 0.32, pz = z - d / 2 + 0.3 + k * 0.32; b.box(px, 0.26, pz, 0.14, 0.16 + q * 0.03, 0.14, "grass", { ...FINE, yaw: q, tint: 0x6f9a4c }); b.box(px, 0.42 + q * 0.03, pz, 0.12, 0.08, 0.12, "plaster", { ...FINE, yaw: q + 0.5, tint: [RED, GOLD, 0xe8dcee, 0xc46a9a][q]! }); }
}

function paths(b: MapBuilder, x: number, z: number): void {
  const o = { ...NOT, tint: 0xdccba4 }; for (const [x0, x1, z0, z1] of [[-25, -4.2, 4.6, 6.4], [4.2, 25, -0.9, 0.9], [-5.6, -4.2, -6.4, 6.4], [4.2, 5.6, -6.4, 6.4], [-5.6, 5.6, 4.6, 6.4], [-25, 5.6, -7.6, -6.2], [-8, -6, 6.4, 8.6]] as const) b.span(x + x0, x + x1, 0, 0.014, z + z0, z + z1, "dirt", o);
  for (const k of [-8.6, -5.4]) b.box(x + k, 0, z + 8.4, 0.5, 1.9, 0.5, "brick", { tint: 0xb5654f }); b.box(x - 7, 2.5, z + 8.4, 3.8, 0.5, 0.12, "wood", { tint: GREEN }); for (const k of [-8.6, -5.4]) b.box(x + k, 1.9, z + 8.4, 0.12, 0.9, 0.12, "metal", { tint: GREEN }); b.sign("park", x - 7, 2.75, z + 8.47, 3.4, 0.46, S); b.sign("park", x - 7, 2.75, z + 8.33, 3.4, 0.46, N);
  for (const [dx, dz, yaw] of [[-20, 7, N], [-12, 7, N], [-10, -8, S], [6.3, 3.4, E], [14, 1.6, S], [15.4, -1.5, N]] as const) seat(b, x + dx, z + dz, yaw); for (const [dx, dz] of [[-22.6, 4], [-9, 4], [-6, -5.4], [6.2, -1.6], [15.6, 1.6], [25.2, 1.4]] as const) lantern(b, x + dx, z + dz);
  flowers(b, x - 10.4, z + 7.5, 2, 1); flowers(b, x - 3.6, z + 7.4, 3, 1); flowers(b, x + 2.6, z + 7.4, 3, 1); flowers(b, x - 2, z - 7.4, 4, 1); for (const [dx, dz] of [[-18.4, 7.4], [-5.6, 7.3], [5.9, -2.4], [12.6, 1.6]] as const) b.thing(THING.bin, x + dx, z + dz); b.thing(THING.ball, x - 8.4, z + 2); b.thing(THING.ball, x + 12, z + 3.2);
}

/** Ankle-deep water behind a stone rim, and the bridge over it to the far path. */
function pond(b: MapBuilder, x: number, z: number): void {
  const R = 5.6, z0 = z - 0.8; octCover(b, x, z0, R - 0.1, 0.03, "tile", 0x3f7f95); octCover(b, x, z0, R - 1.5, 0.05, "tile", 0x2f6478);
  for (let i = 0; i < 24; i++) { const a = (i + 0.5) * Math.PI / 12; if (Math.abs(Math.sin(a)) < 0.2) continue; b.box(x + Math.sin(a) * (R - 0.05), 0, z0 + Math.cos(a) * (R - 0.05), 1.3, 0.3, 0.45, "rock", { yaw: a, tint: i % 2 ? STONE : 0xb5ad9a }); }
  const run = 2.7, top = 1.1; // Up, across and down again
  for (const s of [-1, 1]) { b.stairsZ(z0 + s * (1.9 + run + 0.9), z0 + s * 1.9, x - 1, x + 1, 0, top, "wood", OAK); for (const e of [-1, 1]) b.box(x + e * 1.02, top / 2 + 0.75, z0 + s * (1.9 + (run + 0.9) / 2), 0.1, 0.1, Math.hypot(top, run + 0.9), "wood", { ...NOT, tint: RED, pitch: s * Math.atan2(top, run + 0.9) }); }
  b.span(x - 1, x + 1, top - 0.16, top, z0 - 1.9, z0 + 1.9, "wood", { tint: OAK }); for (const e of [-1, 1]) railing(b, x + e * 1.02, z0 - 1.9, x + e * 1.02, z0 + 1.9, top, RED); b.item("armor", x, z0, top);
  for (const [dx, dz] of [[-3.4, 2], [-2.6, -2.6], [3, 2.6], [3.6, -1.4], [2.4, -3.2]] as const) { b.cyl(x + dx, 0.08, z0 + dz, 0.34, 0.02, "y", "grass", 0x6f9a4c); if (dx > 2.5) b.box(x + dx, 0.09, z0 + dz, 0.14, 0.1, 0.14, "plaster", { ...FINE, tint: 0xe8a8c0, yaw: 0.6 }); }
  for (const [dx, dz, t] of [[-2.6, 0.6, 0xf4f0e4], [-3.4, -0.6, 0x7a5a3a], [2.6, 0.8, 0xf4f0e4]] as const) { b.box(x + dx, 0.05, z0 + dz, 0.2, 0.16, 0.34, "plaster", { ...FINE, tint: t }); b.box(x + dx, 0.18, z0 + dz - 0.16, 0.11, 0.2, 0.12, "plaster", { ...FINE, tint: t === 0xf4f0e4 ? t : 0x2f5a48 }); b.box(x + dx, 0.28, z0 + dz - 0.25, 0.07, 0.03, 0.08, "plaster", { ...FINE, tint: GOLD }); }
  b.item("med", x - 7, z + 3.4); b.item("armor", x + 6.8, z - 5.4);
}

function bandstand(b: MapBuilder, x: number, z: number): void {
  const R = 3.8, Y = 0.32, TOP = 3.9; octFloor(b, x, z, R, Y, null, "wood", 0xa87c48); for (const r of [R + 0.02]) octCover(b, x, z, r, 0, "rock", STONE);
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 + Math.PI / 8, q = (R - 0.15) / Math.cos(Math.PI / 8); b.box(x + Math.sin(a) * q, 0, z + Math.cos(a) * q, 0.18, TOP - 0.2, 0.18, "wood", { yaw: a, tint: 0xf0ece0 }); b.box(x + Math.sin(i * Math.PI / 4) * (R - 0.1), TOP - 0.55, z + Math.cos(i * Math.PI / 4) * (R - 0.1), 2.8, 0.3, 0.06, "wood", { ...NOT, yaw: i * Math.PI / 4, tint: i % 2 ? GREEN : GOLD }); }
  octFloor(b, x, z, R + 0.3, TOP, hatch(x + 1.6, z, 1, 0), "wood", GREEN); hatchway(b, x + 1.6, z, Y, TOP, 1, 0); b.box(x - 0.9, TOP, z, 1.9, 0.7, 1.9, "wood", { tint: GREEN }); b.box(x - 0.9, TOP + 0.7, z, 1.1, 0.5, 1.1, "wood", { tint: GREEN }); b.box(x - 0.9, TOP + 1.2, z, 0.12, 1.2, 0.12, "metal", { tint: GOLD });
  for (let i = 0; i < 4; i++) b.thing(THING.chair, x - 1.5 + (i % 2) * 1.1, z - 1.6 + Math.floor(i / 2) * 3, Y, 0.4 * (i - 1.5)); b.box(x - 1, Y, z + 0.1, 0.5, 1.1, 0.4, "wood", { tint: 0x24282a }); b.lamp(x - 0.4, TOP - 0.24, z + 1); b.item("revolver", x - 2.4, z + 0.6, Y); b.item("armor", x + 0.2, z + 2.4, TOP);
}

/** A wooden fort: up the ladder or the steps, down the slide. */
function fort(b: MapBuilder, x: number, z: number): void {
  const Y = 2.2, h = 1.6; for (const s of [-1, 1]) for (const e of [-1, 1]) b.box(x + s * h, 0, z + e * h, 0.2, 4.6, 0.2, "wood", { tint: OAK }); b.span(x - h, x + h, Y - 0.16, Y, z - h, z + h, "wood", { tint: 0xa87c48 });
  railing(b, x - h, z - h, x + h, z - h, Y, RED); railing(b, x - h, z + h, x - 0.6, z + h, Y, RED); railing(b, x + 0.6, z + h, x + h, z + h, Y, RED); railing(b, x - h, z + 0.6, x - h, z + h, Y, RED); railing(b, x - h, z - h, x - h, z - 0.6, Y, RED); railing(b, x + h, z - h, x + h, z - 0.55, Y, RED); railing(b, x + h, z + 0.55, x + h, z + h, Y, RED);
  for (const s of [-1, 1]) b.box(x + s * 0.95, 4.95, z, 3.9, 0.1, 2.3, "wood", { yaw: E, pitch: s * 0.6, tint: RED }); rungs(b, x + h + 0.08, z, 0, Y, 1, 0);
  b.stairsZ(z + h + 3.4, z + h, x - 0.6, x + 0.6, 0, Y, "wood", OAK); const run = 3, ang = Math.atan2(Y, run), l = Math.hypot(Y, run); b.box(x - h - run / 2, Y / 2 - 0.08, z, 1, 0.1, l, "metal", { yaw: W, pitch: ang, tint: GOLD }); for (const s of [-0.52, 0.52]) b.box(x - h - run / 2, Y / 2 + 0.02, z + s, 0.06, 0.24, l, "metal", { ...NOT, yaw: W, pitch: ang, tint: GOLD });
  for (const k of [-0.9, 0, 0.9]) b.box(x + k, 0, z - h, 0.8, 1.3, 0.1, "wood", { tint: 0xa87c48 }); b.thing(THING.crate, x + 0.9, z - 0.8); b.item("shotgun", x + 0.9, z + 0.9, Y);
}

function playground(b: MapBuilder, x: number, z: number): void {
  // Swings
  for (const s of [-2.2, 2.2]) for (const e of [-1, 1]) b.box(x + s, 0, z + 1.2 + e * 0.5, 0.1, 2.75, 0.1, "metal", { tint: BLUE, pitch: -e * 0.37 }); b.box(x, 2.55, z + 1.2, 4.6, 0.12, 0.12, "metal", { tint: BLUE }); for (const k of [-1.2, 0, 1.2]) { for (const e of [-0.2, 0.2]) b.box(x + k + e, 0.5, z + 1.2, 0.02, 2.1, 0.02, "metal", { ...FINE, tint: 0x8f979a }); b.box(x + k, 0.46, z + 1.2, 0.46, 0.05, 0.22, "wood", { ...NOT, tint: RED }); }
  // See-saw, sand and a climbing frame
  b.box(x + 4.6, 0, z + 1, 0.3, 0.5, 0.4, "metal", { tint: BLUE }); b.box(x + 4.6, 0.52, z + 1, 0.3, 0.07, 3, "wood", { tint: GOLD, pitch: 0.17 }); const sx = x - 4.2; b.box(sx, 0, z + 0.9, 2.4, 0.05, 2.4, "dirt", { ...NOT, tint: 0xf0d8a0 }); for (const s of [-1.2, 1.2]) { b.box(sx + s, 0, z + 0.9, 0.16, 0.26, 2.56, "wood", { tint: OAK }); b.box(sx, 0, z + 0.9 + s, 2.3, 0.26, 0.16, "wood", { tint: OAK }); } b.box(sx + 0.3, 0.05, z + 1.1, 0.5, 0.3, 0.5, "dirt", { ...FINE, tint: 0xe8cc90 }); b.box(sx + 0.3, 0.35, z + 1.1, 0.3, 0.2, 0.3, "dirt", { ...FINE, tint: 0xe8cc90 });
  b.thing(THING.ball, x - 2.4, z - 1.6); b.thing(THING.ball, x + 2.6, z - 1); b.item("med", x + 0.4, z - 1.2);
}

function ramps(b: MapBuilder, x: number, z: number): void {
  b.span(x - 4, x + 4, 0, 0.03, z - 2.8, z + 2.6, "concrete", { ...NOT, tint: 0xb9b6ac }); const up = (px: number, yaw: number, w: number, run: number, h: number, pz = z): void => { const l = Math.hypot(run, h), a = Math.atan2(h, run), th = 0.12; b.box(px, h / 2 - th * 0.95, pz, w, th, l, "wood", { yaw, pitch: a, tint: 0xa87c48 }); };
  up(x - 2.9, E, 4, 2, 1.1); b.span(x - 4.9, x - 3.9, 0, 1.1, z - 2, z + 2, "concrete", { tint: STONE }); up(x + 2.9, W, 4, 2, 1.1); b.span(x + 3.9, x + 4.9, 0, 1.1, z - 2, z + 2, "concrete", { tint: STONE }); b.box(x, 0, z - 0.6, 1.8, 0.4, 0.5, "concrete", { tint: 0x8f8d84 }); b.box(x, 0.4, z - 0.6, 1.9, 0.04, 0.56, "metal", { ...NOT, tint: RED });
  for (const k of [-1, 1]) b.thing(THING.cone, x + k * 1.2, z + 1.8); b.item("smg", x + 0.2, z + 1);
}

function kiosk(b: MapBuilder, x: number, z: number): void {
  const o = { tint: 0xf0c8d0 }; b.wallX(x - 1.8, x + 1.8, z - 1.2, 0, 2.5, 0.12, "wood", [{ at: x, w: 2.6, y: 1.05, h: 1.2 }], o); b.wallX(x - 1.8, x + 1.8, z + 1.2, 0, 2.5, 0.12, "wood", [], o); b.wallZ(z - 1.14, z + 1.14, x - 1.74, 0, 2.5, 0.12, "wood", [], o); b.wallZ(z - 1.14, z + 1.14, x + 1.74, 0, 2.5, 0.12, "wood", [{ at: z, w: 1, h: 2.1 }], o);
  for (let i = 0; i < 10; i++) b.box(x - 1.98 + i * 0.44, 2.45, z - 1.75, 0.44, 0.06, 1.1, "plaster", { ...NOT, pitch: -0.3, tint: i % 2 ? 0xf4f0e6 : RED }); b.span(x - 2, x + 2, 2.5, 2.62, z - 1.4, z + 1.4, "wood", { tint: GREEN }); b.box(x, 1, z - 1.35, 2.7, 0.06, 0.4, "wood", { ...NOT, tint: OAK });
  b.cyl(x, 2.95, z, 0.22, 0.7, "y", "wood", 0xd8a860); for (const [y, r, t] of [[3.4, 0.34, 0xf4e4c8], [3.75, 0.28, 0xe8a0b0], [4.05, 0.2, 0x8a5a3a]] as const) b.cyl(x, y, z, r, 0.34, "y", "plaster", t); b.lamp(x, 2.46, z); b.item("armor", x - 0.8, z); b.thing(THING.chair, x - 1, z - 2.6, 0, 0.3); b.thing(THING.desk, x - 1, z - 3.2); b.thing(THING.bin, x + 2.4, z - 2.4);
}
