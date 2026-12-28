import { mulberry } from "../math";
import { MapBuilder, type GameMap } from "./builder";

/*
 * OUTPOST: 92 x 66 m military installation, rotationally symmetric so neither side has an edge.
 *
 *   z -33  [tower A]   north yard (long sightline)          [barracks B ...]
 *          barracks A      ===== north road =====        garage B
 *   W gate   yard A            H Q  (2 floors)              yard B   E gate
 *          garage A        ===== south road =====        barracks B
 *   z +33                 south yard (long sightline)       [tower B]
 *
 * Behind each barracks is an armoury with a firing range; behind each garage, a field hospital. Under
 * each long yard is a command bunker, reached by steps from the trench and by a stairwell near HQ.
 */
const OLIVE = 0x6f7357, TAN = 0xb09a76, RUST = 0x8b5a44, STEEL = 0x8c9296, BLUEGREY = 0x5f7180, CRATE = 0xb48a58;

export function container(b: MapBuilder, x: number, z: number, along: "x" | "z", tint: number, y = 0) {
  const [sx, sz] = along === "x" ? [6, 2.4] : [2.4, 6];
  b.box(x, y, z, sx, 2.55, sz, "metal", { tint });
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
    b.box(x + (i - (nx - 1) / 2) * 1.1, 0, z + (j - (nz - 1) / 2) * 1.1, 1.08, 1.4, 1.08, "sandbag", { tint: 0xc9b899 });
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

const CONC = { tint: 0xc4c4bc }, STEEL_GREEN = 0x5c6652, WOOD = 0x9b7950;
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

/** Command bunker. The larger room holds the map table, the smaller the servers and generator. */
function bunker(b: MapBuilder, k: { x0: number; x1: number; z0: number; z1: number; y: number; sx: number; slot0: number; slot1: number }, t: number) {
  const { x0, x1, z0, z1, y } = k, top = -0.36, h = top - y, dz = -14.2;
  b.span(x0 - t, x1 + t, y - 0.25, y, z0 - t, z1 + t, "concrete", { tint: 0xb5b5ad });
  b.span(x0 - t, x1 + t, top, -0.16, z0 - t, z1 + t, "concrete", CONC);
  b.wallX(x0 - t, x1 + t, z0 - t / 2, y, h, t, "concrete", [{ at: (k.slot0 + k.slot1) / 2, w: 1.5, h: 2.2 }], CONC);
  b.wallX(x0 - t, x1 + t, z1 + t / 2, y, h, t, "concrete", [], CONC);
  b.wallZ(z0, z1, x0 - t / 2, y, h, t, "concrete", [{ at: dz, w: 1.4, h: 2.2 }], CONC);
  b.wallZ(z0, z1, x1 + t / 2, y, h, t, "concrete", [], CONC);
  b.wallZ(z0, z1, 8.4, y, h, 0.24, "concrete", [{ at: -18.6, w: 1.5, h: 2.2 }, { at: -14.6, w: 1.4, h: 2.2 }], CONC);
  for (const z of [-18.2, -15.4]) b.span(x0, x1, top - 0.16, top, z - 0.12, z + 0.12, "metal", { tint: 0x4d5254, move: false });
  // Cut down from the trench, then the stairwell with its blockhouse above ground
  for (const x of [k.slot0 - t, k.slot1]) b.span(x, x + t, y, 0.14, -22.8, z0 - t, "concrete", CONC);
  b.stairsZ(z0 - t, -22.5, k.slot0, k.slot1, y, 1.55, "concrete", 0xc4c4bc);
  b.stairsX(3.6, k.sx, -15, -13.4, y, -y, "concrete", 0xc4c4bc);
  for (const z of [-15.3, -13.4]) b.span(k.sx, x0 - t, y, 2.2, z, z + t, "concrete", CONC);
  b.span(x0 - t, x0, -0.36, 2.2, -15.3, -13.1, "concrete", CONC); b.span(k.sx - 0.35, x0 + 0.15, 2.2, 2.45, -15.5, -12.9, "concrete", CONC);
  b.sign("bunker", 1.4, 1.5, -13.08, 2.6, 0.65); b.sign("bunker", 1.4, 1.5, -15.32, 2.6, 0.65, Math.PI); b.sign("hazard", k.sx - 0.36, 2.325, -14.2, 2.4, 0.24, -Math.PI / 2);
  b.lamp(12.4, top - 0.16, -16.6); b.lamp(6.2, top, -16.6, "z"); b.lamp(10.8, top, -19.2); b.lamp(14.4, top, -18.9); b.lamp(9.6, top, -14); b.lamp(14.6, top, -14); b.lamp(6.2, top, -19.4);
  // Map table and the wall of screens
  b.span(11.1, 13.7, y + 0.8, y + 0.88, -17.4, -15.8, "metal", { tint: 0x3c423d }); b.span(11.5, 13.3, y, y + 0.8, -17.1, -16.1, "metal", { tint: STEEL_GREEN });
  b.sign("map", 12.4, y + 0.886, -16.6, 2.4, 1.4, 0, true);
  b.sign("screens", 12.3, y + 1.55, z1 - 0.02, 5, 1.7, Math.PI); desk(b, 10.6, z1 - 0.55, "x", y); desk(b, 13.8, z1 - 0.55, "x", y);
  b.sign("map", x1 - 0.02, y + 1.5, -18.6, 2.2, 1.2, -Math.PI / 2); b.sign("poster1", 9.2, y + 1.55, z0 + 0.02, 0.8, 1.2); b.sign("poster2", 13, y + 1.55, z0 + 0.02, 0.8, 1.2);
  ammoBoxes(b, 15.3, -14.2, y, 1.5); shelf(b, 15.4, 15.95, -17, -15.2, y, 1.9); crate(b, 14.9, -19.5, 1, 0.1, y);
  // Servers, generator, pipes
  for (const z of [-19.8, -19]) { b.box(4.45, y, z, 0.85, 2, 0.7, "metal", { tint: 0x33383a }); b.sign("rack", 4.885, y + 1, z, 0.6, 1.8, Math.PI / 2); }
  b.box(4.45, y, -18.2, 0.85, 2, 0.7, "metal", { tint: 0x33383a }); b.sign("rack", 4.885, y + 1, -18.2, 0.6, 1.8, Math.PI / 2);
  b.box(7.2, y, -16.6, 1.1, 1.15, 1.7, "metal", { tint: 0x7d8468 }); b.sign("hazard", 6.64, y + 0.95, -16.6, 1.5, 0.19, -Math.PI / 2); b.cyl(7.2, y + 1.75, -16.1, 0.08, 1.3, "y", "metal", 0x333333);
  for (const [z, r, c] of [[-13.25, 0.09, RUST], [-13.5, 0.06, STEEL], [-19.95, 0.08, STEEL]] as const) b.cyl(12.2, top - 0.2, z, r, 7.4, "x", "metal", c);
}

/** Armoury: a rifle store, and a covered range with benches and targets. */
function armoury(b: MapBuilder) {
  const x0 = -38.5, x1 = -28, z0 = -28.2, z1 = -21.4, h = 3.1, W = { tint: 0xa9a48f }, mid = -24.6;
  b.wallX(x0, x1, z1 - 0.12, 0, h, 0.25, "plaster", [{ at: -30, w: 1.6, h: 2.3 }, { at: -34.4, w: 1.6, y: 1, h: 1.2 }], W);
  b.wallX(x0, x1, z0 + 0.12, 0, h, 0.25, "plaster", [{ at: -33.2, w: 1.7, h: 2.3 }], W);
  b.wallZ(z0 + 0.25, z1 - 0.25, x0 + 0.12, 0, h, 0.25, "plaster", [{ at: -23, w: 1.5, h: 2.3 }], W);
  b.wallZ(z0 + 0.25, z1 - 0.25, x1 - 0.12, 0, h, 0.25, "plaster", [{ at: -26.4, w: 1.6, h: 2.3 }, { at: -22.9, w: 1.3, y: 1, h: 1.2 }], W);
  b.wallX(x0 + 0.25, x1 - 0.25, mid, 0, h, 0.2, "plaster", [{ at: -29.6, w: 1.5, h: 2.3 }, { at: -36.8, w: 1.5, h: 2.3 }, { at: -32.6, w: 2.6, y: 1.05, h: 1.1 }], W);
  b.span(x0 - 0.35, x1 + 0.35, h, h + 0.22, z0 - 0.35, z1 + 0.35, "concrete", { tint: 0xc8c8c0 });
  b.lamp(-31, h, -23); b.lamp(-35.6, h, -23); b.lamp(-31, h, -26.4); b.lamp(-36, h, -26.4);
  b.span(x0 + 0.25, x1 - 0.25, 0, 0.025, z0 + 0.25, z1 - 0.25, "concrete", { tint: 0xb3b0a4, move: false });
  // Store
  rifles(b, -35.6, 9, mid + 0.26); b.sign("poster1", -31.05, 1.6, mid + 0.12, 0.7, 1.05); shelf(b, -33, -31.4, z1 - 0.8, z1 - 0.28, 0, 1.9);
  for (const k of [0.5, 1.15]) for (let i = 0; i < 4; i++) b.box(-32.75 + i * 0.38, 0.99 * k + 0.02, z1 - 0.54, 0.28, 0.2, 0.34, "metal", { tint: i % 2 ? 0x4f5a40 : 0x6b6248, move: false });
  b.span(-34.2, -31.8, 0, 0.92, -23.4, -22.8, "wood", { tint: 0x8d7150 }); ammoBoxes(b, -37.6, -21.9);
  // Range: firing bench by the east door, targets on the west wall in front of a sandbag stop
  for (const z of [-27.4, -25.7]) { b.box(-31, 0.98, z, 0.5, 0.05, 1.1, "wood", { tint: WOOD }); b.box(-31, 0, z, 0.08, 0.98, 0.9, "metal", { tint: 0x4d5254 }); }
  b.span(x0 + 0.26, x0 + 0.75, 0, 1.05, z0 + 0.3, -25.6, "sandbag"); for (const z of [-27.3, -26.3]) b.sign("target", x0 + 0.27, 1.72, z, 0.62, 1.1, Math.PI / 2);
  b.sign("armoury", -30, 2.72, z1 + 0.02, 2.2, 0.55); b.sign("armoury", -33.2, 2.72, z0 - 0.02, 2.2, 0.55, Math.PI); b.sign("hazard", x1 + 0.02, 2.45, -26.4, 1.8, 0.23, Math.PI / 2);
  crate(b, -27.2, -22.4, 1.1, 0.2);
}

/** Field hospital: a ward of beds with curtains, and an operating room. Curtains hide you and stop nothing. */
function hospital(b: MapBuilder) {
  const x0 = -38, x1 = -27, z0 = 25.4, z1 = 31.8, h = 3, W = { tint: 0xd6d8d0 }, G = { tint: 0xa9bfb2 };
  b.wallX(x0, x1, z0 + 0.12, 0, h, 0.25, "plaster", [{ at: -29.4, w: 1.6, h: 2.3 }, { at: -35.4, w: 1.7, y: 1, h: 1.2 }], W);
  b.wallX(x0, x1, z1 - 0.12, 0, h, 0.25, "plaster", [{ at: -35.2, w: 1.6, y: 1, h: 1.2 }, { at: -29.6, w: 1.6, y: 1, h: 1.2 }], W);
  b.wallZ(z0 + 0.25, z1 - 0.25, x0 + 0.12, 0, h, 0.25, "plaster", [{ at: 28.6, w: 1.6, h: 2.3 }], W);
  b.wallZ(z0 + 0.25, z1 - 0.25, x1 - 0.12, 0, h, 0.25, "plaster", [{ at: 30.4, w: 1.5, h: 2.3 }], W);
  b.wallZ(z0 + 0.25, z1 - 0.25, -31.6, 0, h, 0.2, "plaster", [{ at: 28.6, w: 1.7, h: 2.3 }], G);
  b.span(x0 - 0.35, x1 + 0.35, h, h + 0.22, z0 - 0.35, z1 + 0.35, "concrete", { tint: 0xc8c8c0 });
  b.span(x0 + 0.25, x1 - 0.25, 0, 0.025, z0 + 0.25, z1 - 0.25, "concrete", { tint: 0xc9d2cb, move: false });
  b.lamp(-34.8, h, 27.2); b.lamp(-34.8, h, 30.2); b.lamp(-29.3, h, 28.8);
  for (const [z, s] of [[26.75, -1], [30.45, 1]] as const) for (const x of [-36.8, -34.7, -32.6]) {
    b.box(x, 0.42, z, 0.9, 0.16, 2, "sandbag", { tint: 0xe6e8e2 }); b.box(x, 0.58, z + s * 0.7, 0.6, 0.1, 0.36, "sandbag", { tint: 0xffffff, move: false });
    b.box(x, 0, z, 0.8, 0.42, 1.9, "metal", { tint: 0x9fa6a4, vis: false }); for (const e of [-0.42, 0.42]) for (const q of [-0.95, 0.95]) b.box(x + e, 0, z + q, 0.04, q * s > 0 ? 1.05 : 0.7, 0.04, "metal", { tint: 0xb9bfbd, move: false });
    if (x > -36) { b.box(x - 1.05, 0.35, z, 0.03, 1.75, 2, "sandbag", { tint: 0xa6d8c8, move: false, shot: false }); b.box(x - 1.05, 2.1, z, 0.03, 0.03, 2.1, "metal", { tint: STEEL, move: false, shot: false }); }
  }
  b.box(-29.3, 0, 28.7, 0.5, 0.8, 0.8, "metal", { tint: 0x9fa6a4 }); b.box(-29.3, 0.8, 28.7, 0.8, 0.14, 2, "sandbag", { tint: 0x7fa596 });
  b.cyl(-29.3, 2.3, 28.7, 0.42, 0.1, "y", "metal", 0xe8e8e2); b.cyl(-29.3, 2.65, 28.7, 0.04, 0.7, "y", "metal", STEEL);
  shelf(b, -31.4, -30.9, 25.9, 27.4, 0, 1.9); shelf(b, -31.4, -30.9, 30, 31.4, 0, 1.9); for (const z of [26.2, 26.8, 30.4, 31]) b.box(-31.15, 1.0, z, 0.3, 0.26, 0.36, "plaster", { tint: 0xe8ece8, move: false });
  b.sign("monitor", -27.27, 1.7, 28.4, 1, 0.6, -Math.PI / 2);
  b.sign("medical", -32.6, 2.3, z0 - 0.02, 2.4, 0.6, Math.PI); b.sign("cross", x1 + 0.02, 1.8, 28, 1.5, 1.5, Math.PI / 2); b.sign("cross", x0 - 0.02, 1.9, 30.5, 1.4, 1.4, -Math.PI / 2); b.sign("cross", -32.5, h + 0.235, 28.6, 4, 4, 0, true);
  b.drum(-26.4, 0, 26, 0.3, 0.9, "metal", 0xb9bfbd);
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

export function buildOutpost(): GameMap {
  const b = new MapBuilder("Outpost", "outpost", 46, 33);

  // ---- Ground, roads, perimeter
  // The yards are cut by a trench, so the ground is laid in strips around it.
  const TR = { x0: 3, x1: 18, z0: -24.6, z1: -22.8, d: 1.3, run: 2.8 };
  // Bunker: two rooms under the yard, roof slab, and two open cuts for its stairs.
  const BK = { x0: 4, x1: 16, z0: -20.2, z1: -13, y: -2.85, sx: -1.2, slot0: 10, slot1: 11.7 }, WT = 0.3;
  b.span(-48, 48, -1, 0, BK.z1 + WT, -BK.z1 - WT, "dirt");
  b.both(() => {
    b.span(-48, 48, -1, 0, -35, TR.z0, "dirt");
    const zi = BK.z0 - WT, zo = BK.z1 + WT;
    b.span(-48, BK.slot0 - WT, -1, 0, TR.z1, zi, "dirt"); b.span(BK.slot1 + WT, 48, -1, 0, TR.z1, zi, "dirt");
    b.span(-48, BK.sx, -1, 0, zi, zo, "dirt"); b.span(BK.x1 + WT, 48, -1, 0, zi, zo, "dirt");
    b.span(BK.sx, BK.x0 - WT, -1, 0, zi, -15.3, "dirt"); b.span(BK.sx, BK.x0 - WT, -1, 0, -13.1, zo, "dirt");
    b.span(BK.x0 - WT, BK.x1 + WT, -0.16, 0, zi, zo, "dirt");
    b.span(-48, TR.x0, -1, 0, TR.z0, TR.z1, "dirt"); b.span(TR.x1, 48, -1, 0, TR.z0, TR.z1, "dirt");
    b.span(TR.x0 - 0.5, TR.x1 + 0.5, -TR.d - 0.5, -TR.d, TR.z0 - 0.3, TR.z1 + 0.3, "dirt");
    const ang = Math.atan2(TR.d, TR.run), len = Math.hypot(TR.d, TR.run), zc = (TR.z0 + TR.z1) / 2, w = TR.z1 - TR.z0, th = 0.4;
    for (const [x, dir] of [[TR.x0, -1], [TR.x1, 1]] as const) {
      const cx = x - dir * TR.run / 2 + dir * Math.sin(ang) * th / 2, cy = -TR.d / 2 - Math.cos(ang) * th / 2;
      b.box(cx, cy - th / 2, zc, w, th, len, "dirt", { yaw: dir > 0 ? -Math.PI / 2 : Math.PI / 2, pitch: ang });
    }
    for (const [z, k] of [[TR.z0 + 0.03, 1], [TR.z1 - 0.03, -1]] as const) { // Plank revetment, posts and duckboards
      for (const [p, q] of k > 0 ? [[TR.x0 + 1.2, TR.x1 - 1.2]] : [[TR.x0 + 1.2, BK.slot0 - WT], [BK.slot1 + WT, TR.x1 - 1.2]]) b.span(p!, q!, -1.24, 0.06, z - 0.03, z + 0.03, "wood", { tint: 0x8d7150, move: false });
      for (let x = TR.x0 + 1.4; x < TR.x1 - 1; x += 1.95) if (k > 0 || x < BK.slot0 - WT || x > BK.slot1 + WT) b.box(x, -1.3, z + k * 0.07, 0.11, 1.44, 0.09, "wood", { tint: 0x6d563a, move: false });
    }
    for (let x = TR.x0 + 3; x < TR.x1 - 2.9; x += 0.34) b.box(x, -1.3, zc, 0.24, 0.045, 1.1, "wood", { tint: 0x86704f, move: false, shot: false, yaw: Math.sin(x * 9) * 0.05 });
  });
  b.both(() => {
    b.span(-46, 46, 0, 0.02, -11.4, -6.9, "asphalt", { move: false });
    b.span(-17.6, -13.2, 0, 0.018, -6.9, 6.9, "asphalt", { move: false });
    b.span(-9.6, 9.6, 0, 0.03, -6.9, 0, "concrete", { move: false });
    b.wallX(-46, 46, -33.2, 0, 3.6, 0.4, "concrete");
    b.wallZ(-33.2, 33.2, -46.2, 0, 3.6, 0.4, "concrete");
    for (let x = -44; x <= 44; x += 5.5) b.box(x, 0, -32.93, 0.5, 3.8, 0.2, "concrete", { move: false, tint: 0xd8d8d8 });
    for (let z = -30; z <= 30; z += 5.5) b.box(-45.93, 0, z, 0.2, 3.8, 0.5, "concrete", { move: false, tint: 0xd8d8d8 });
  });

  // Nobody leaves the map however high they jump; bullets may.
  b.enclose(-6, 42);
  b.map.stage = { x: 7.8, z: -29.6, yaw: Math.PI };

  // ---- Things to pick up, the same for both sides
  b.both(() => {
    b.item("med", -34.8, 28.6); b.item("med", -5.6, -4.4, 3.45); b.item("armor", -36.9, -23.6); b.item("armor", -31.5, 20.8, 2.35);
    b.item("core", 12.4, -14.2, -2.85); b.item("med", -14, -25.5, 5); b.item("med", -27.4, -15.2);
  });
  b.item("core", 0, 0, 3.45);

  // ---- HQ: two floors, two staircases, a doorway or window on every side
  const F2 = 3.45;
  b.both(() => {
    const W = { tint: 0xc9c3b2 }, I = { tint: 0xd8d6cc };
    b.wallX(-9, 9, -5.85, 0, 3.2, 0.3, "plaster", [
      { at: -5, w: 1.7, h: 2.35 }, { at: -0.4, w: 1.9, y: 1.05, h: 1.25 }, { at: 4.6, w: 1.9, y: 1.05, h: 1.25 }], W);
    b.wallZ(-5.7, 5.7, -8.85, 0, 3.2, 0.3, "plaster", [{ at: 2, w: 1.8, h: 2.35 }], W);
    b.wallX(-9, 9, -5.85, F2, 2.9, 0.3, "plaster", [
      { at: -7.35, w: 2.5, h: 2.9 }, { at: -1.5, w: 1.8, y: 0.95, h: 1.25 }, { at: 3.6, w: 1.8, y: 0.95, h: 1.25 }], W);
    b.wallZ(-5.7, 5.7, -8.85, F2, 2.9, 0.3, "plaster", [
      { at: -3, w: 1.6, h: 2.3 }, { at: 3.4, w: 1.8, y: 0.95, h: 1.25 }], W);
    // Spine walls (each side builds half the length)
    b.wallX(-8.7, 0, 0, 0, 3.2, 0.3, "plaster", [{ at: -0.55, w: 1.1, h: 2.4 }], I);
    b.wallX(-8.7, 0, 0, F2, 2.9, 0.3, "plaster", [{ at: -0.55, w: 1.1, h: 2.4 }], I);
    // Upper slab, leaving the stairwell open
    b.span(-9, 9, 3.2, F2, -6, -1.7, "concrete");
    b.span(-9, 1.6, 3.2, F2, -1.7, -0.15, "concrete");
    b.span(7, 9, 3.2, F2, -1.7, -0.15, "concrete");
    b.span(-9, 0, 3.2, F2, -0.15, 0.15, "concrete");
    b.stairsX(2, 7, -1.65, -0.18, 0, F2, "concrete");
    b.span(1.6, 7, F2, F2 + 0.95, -1.76, -1.7, "metal", { tint: 0x4d5254 });
    b.span(1.54, 1.6, F2, F2 + 0.95, -1.76, -0.15, "metal", { tint: 0x4d5254 });
    // Roof and parapet
    b.span(-9.2, 9.2, F2 + 2.9, F2 + 3.15, -6.2, 0, "concrete");
    b.wallX(-9.2, 9.2, -6.08, F2 + 3.15, 0.5, 0.24, "plaster", [], W);
    b.wallZ(-5.96, 5.96, -9.08, F2 + 3.15, 0.5, 0.24, "plaster", [], W);
    b.box(5.4, F2 + 3.15, -3.2, 1.8, 1.1, 1.4, "metal", { tint: STEEL });
    b.cyl(-6.5, F2 + 5.6, -4.4, 0.05, 5, "y", "metal", STEEL);
    b.lamp(-4.5, 3.2, -3); b.lamp(4, 3.2, -3.6); b.lamp(-4.5, F2 + 2.9, -3); b.lamp(4, F2 + 2.9, -3.8);
    // Furniture gives cover, never blocks a doorway
    b.span(-2.9, -0.9, 0.7, 0.78, -3.2, -2.2, "wood", { tint: 0x9b7950 });
    b.span(-2.8, -2.7, 0, 0.7, -3.1, -2.3, "metal"); b.span(-1.1, -1, 0, 0.7, -3.1, -2.3, "metal");
    b.span(6.2, 8.6, 0, 1.15, -5.6, -4.9, "metal", { tint: 0x747b70 });
    b.span(-8.6, -7.9, 0, 1.9, -2.6, -0.6, "metal", { tint: 0x747b70 });
    crate(b, 1.2, -4.9, 1);
    b.span(-4.6, -2.4, F2, F2 + 1, -3.4, -2.6, "wood", { tint: 0x9b7950 });
    b.span(-8.6, -8, F2, F2 + 1.9, -1.8, -0.4, "metal", { tint: 0x747b70 });
    crate(b, 7.8, -4.8, 1.1, 0.2, F2);
  });

  // ---- Shell breach: part of the upper wall fell outwards and can be climbed
  b.both(() => {
    const x = -7.35, run = 4.7, ang = Math.atan2(F2, run), len = Math.hypot(F2, run), th = 0.3, W = { tint: 0xc9c3b2 };
    b.box(x, F2 / 2 - Math.cos(ang) * th / 2 - th / 2, -6 - run / 2 - Math.sin(ang) * th / 2 + 0.02, 2.3, th, len, "plaster", { ...W, yaw: Math.PI, pitch: ang });
    for (let i = 0; i < 4; i++) b.span(x - 1, x + 1, 0, F2 * (0.72 - i * 0.2), -6.9 - i * 0.9, -6 - i * 0.9, "concrete", { tint: 0xb9b2a2 });
    const R = mulberry(41);
    for (let i = 0; i < 46; i++) { // Rubble spilling to either side
      const t = R(), side = R() < 0.5 ? -1 : 1, k = 0.12 + R() ** 2 * 0.42, off = 1.15 + R() * R() * 0.75;
      b.box(x + side * off, Math.max(-0.05, (1 - t) * 0.7 * R() * (1.9 - off)), -6.2 - t * 5, k * (0.8 + R()), k * 0.7, k, R() < 0.5 ? "plaster" : "concrete", { yaw: R() * 3, pitch: R() * 0.8 - 0.4, tint: R() < 0.5 ? 0xb9b2a2 : 0x9f988a, move: false });
    }
    for (let i = 0; i < 9; i++) { const e = i % 2 ? 1 : -1; b.box(x + e * (1.12 + R() * 0.12), F2 + i * 0.31, -5.85, 0.3 + R() * 0.25, 0.3, 0.28, "plaster", { ...W, pitch: R() * 0.5, move: false }); }
    for (let i = 0; i < 7; i++) b.box(x - 1 + i * 0.33, F2 + 2.35 + R() * 0.2, -6.05 - R() * 0.12, 0.022, 0.55, 0.022, "metal", { tint: 0x6a4433, pitch: R() * 0.8, move: false, shot: false });
  });

  // ---- Footbridge: yard, container roof, over the lane, into the upper floor
  b.both(() => {
    const z0 = -3.75, z1 = -2.25, M = { tint: 0x5b6163 };
    b.stairsX(-31.7, -27.6, z0, z1, 0, 2.55, "metal", 0x62686a);
    b.stairsX(-23.4, -21.6, z0, z1, 2.55, F2 - 2.55, "metal", 0x62686a);
    b.span(-21.6, -8.98, F2 - 0.12, F2, z0, z1, "metal", { tint: 0x70777a });
    for (const z of [z0 + 0.03, z1 - 0.03]) {
      b.span(-21.6, -9.1, F2 - 0.3, F2 - 0.1, z - 0.05, z + 0.05, "metal", { ...M, move: false });
      b.span(-21.6, -9.1, F2 + 1, F2 + 1.05, z - 0.025, z + 0.025, "metal", { ...M, move: false });
      b.span(-21.6, -9.1, F2 + 0.52, F2 + 0.555, z - 0.018, z + 0.018, "metal", { ...M, move: false });
      b.span(-21.6, -9.1, F2, F2 + 1.05, z - 0.03, z + 0.03, "metal", { vis: false, shot: false });
      for (let x = -21.5; x < -9; x += 1.55) b.box(x, F2, z, 0.05, 1.02, 0.05, "metal", { ...M, move: false });
      for (const x of [-18.6, -12.6]) b.box(x, 0, z, 0.16, F2 - 0.12, 0.16, "metal", M);
    }
    // Steel plate on one side of the middle: the only hard cover up there
    b.span(-16.4, -14.4, F2 + 0.05, F2 + 1.15, z0 - 0.02, z0 + 0.02, "metal", { tint: 0x6b7064, move: false });
  });

  b.both(() => {
    // ---- Barracks: x -37..-25, z -18.5..-11.8
    const W = { tint: 0xd8cfc4 };
    b.wallX(-37, -25, -18.4, 0, 2.9, 0.25, "brick", [{ at: -28, w: 1.6, h: 2.3 }, { at: -34, w: 1.6, y: 1, h: 1.3 }], W);
    b.wallX(-37, -25, -12, 0, 2.9, 0.25, "brick", [{ at: -34.6, w: 1.6, h: 2.3 }, { at: -30.6, w: 1.6, y: 1, h: 1.3 }, { at: -27.4, w: 1.6, y: 1, h: 1.3 }], W);
    b.wallZ(-18.275, -12.125, -36.875, 0, 2.9, 0.25, "brick", [{ at: -15.2, w: 1.5, y: 1, h: 1.3 }], W);
    b.wallZ(-18.275, -12.125, -25.125, 0, 2.9, 0.25, "brick", [{ at: -15.2, w: 1.7, h: 2.3 }], W);
    b.wallZ(-18.275, -12.125, -31.2, 0, 2.9, 0.2, "plaster", [{ at: -14.2, w: 1.5, h: 2.3 }], W);
    b.span(-37.4, -24.6, 2.9, 3.12, -18.8, -11.6, "concrete", { tint: 0xc8c8c0 });
    b.span(-36.75, -25.25, 0, 0.025, -18.27, -12.13, "concrete", { tint: 0xb3b0a4, move: false });
    b.lamp(-34, 2.9, -15.2, "z"); b.lamp(-28, 2.9, -15.2, "z");
    for (const x of [-36, -33.4]) {
      b.span(x - 0.45, x + 0.45, 0.35, 0.55, -18.1, -16.2, "sandbag", { tint: OLIVE });
      b.span(x - 0.45, x + 0.45, 1.3, 1.48, -18.1, -16.2, "sandbag", { tint: OLIVE });
      for (const z of [-18.1, -16.2]) for (const e of [-0.45, 0.45]) b.box(x + e, 0, z, 0.06, 1.65, 0.06, "metal", { tint: 0x4d5254, move: false });
    }
    b.span(-30.9, -30.3, 0, 1.9, -18.1, -16.2, "metal", { tint: 0x747b70 });
    b.span(-27.9, -26, 0.7, 0.78, -13.6, -12.5, "wood", { tint: 0x9b7950 });
    b.box(-27, 0, -13, 0.1, 0.7, 0.8, "metal");
    crate(b, -38.3, -13.2, 1.3, 0.1);

    // ---- Garage: x -34..-20, z 12..22, catwalk on the outer wall
    const S = { tint: 0x8d948f };
    b.wallX(-34, -20, 12.1, 0, 4.6, 0.2, "metal", [{ at: -29.4, w: 1.7, h: 2.35 }, { at: -23.6, w: 2.4, y: 1.1, h: 1.3 }], S);
    b.wallX(-34, -20, 21.9, 0, 4.6, 0.2, "metal", [{ at: -31, w: 1.8, y: 3.3, h: 0.95 }, { at: -23, w: 1.7, h: 2.35 }], S);
    b.wallZ(12.2, 21.8, -33.9, 0, 4.6, 0.2, "metal", [{ at: 15.4, w: 4, h: 3.5 }], S);
    b.wallZ(12.2, 21.8, -20.1, 0, 4.6, 0.2, "metal", [{ at: 15.6, w: 4.2, h: 3.5 }], S);
    b.span(-34.3, -19.7, 4.6, 4.8, 11.7, 22.3, "metal", { tint: 0x7a807c });
    for (const x of [-30.5, -27, -23.5]) b.span(x - 0.1, x + 0.1, 4.3, 4.6, 12.2, 21.8, "metal", { tint: 0x5f655f, move: false });
    b.span(-33.8, -28.4, 2.25, 2.35, 19.9, 21.8, "metal", { tint: 0x62686a });
    b.stairsX(-24.3, -28.4, 20.6, 21.75, 0, 2.35, "metal", 0x62686a);
    b.span(-33.8, -28.4, 2.35, 3.25, 19.86, 19.92, "metal", { tint: 0x4d5254 });
    b.box(-28.6, 0, 20, 0.14, 2.25, 0.14, "metal", { tint: 0x4d5254 });
    b.lamp(-30, 4.3, 16); b.lamp(-24, 4.3, 16); b.lamp(-31.5, 2.25, 20.8);
    truck(b, -27.4, 16.2, Math.PI / 2 + 0.05);
    crate(b, -21.2, 19.3, 1.2, 0.1); crate(b, -32.8, 13.2, 1.2);
    b.drum(-31.4, 0, 13, 0.3, 0.9, "metal", 0x5b6d52); b.drum(-30.9, 0, 21.2, 0.3, 0.9, "metal", RUST);

    // ---- Watchtower: strong view, thin wood cover, one ladder
    const tx = -14, tz = -25.5, th = 5;
    for (const sx of [-1.8, 1.8]) for (const sz of [-1.8, 1.8]) b.box(tx + sx, 0, tz + sz, 0.24, 7.4, 0.24, "wood", { tint: 0x7d6446 });
    for (const y of [1.6, 3.4]) {
      for (const s of [-1.8, 1.8]) {
        b.box(tx + s, y, tz, 0.1, 0.16, 3.6, "wood", { tint: 0x7d6446, move: false });
        b.box(tx, y, tz + s, 3.6, 0.16, 0.1, "wood", { tint: 0x7d6446, move: false });
      }
    }
    b.span(tx - 2, tx + 2, th - 0.16, th, tz - 2, tz + 2, "wood", { tint: 0x8d7150 });
    b.wallX(tx - 2, tx + 2, tz - 1.95, th, 1, 0.1, "wood", [], { tint: 0x8d7150 });
    b.wallX(tx - 2, tx + 2, tz + 1.95, th, 1, 0.1, "wood", [], { tint: 0x8d7150 });
    b.wallZ(tz - 1.9, tz + 1.9, tx + 1.95, th, 1, 0.1, "wood", [], { tint: 0x8d7150 });
    b.wallZ(tz - 1.9, tz + 1.9, tx - 1.95, th, 1, 0.1, "wood", [{ at: tz, w: 1.3, h: 1 }], { tint: 0x8d7150 });
    b.span(tx - 2.3, tx + 2.3, 7.4, 7.55, tz - 2.3, tz + 2.3, "metal", { tint: 0x6b706a });
    for (const s of [-0.28, 0.28]) b.box(tx - 2.06, 0, tz + s, 0.06, 6, 0.06, "metal", { tint: STEEL, move: false });
    for (let y = 0.3; y < 5.9; y += 0.32) b.box(tx - 2.06, y, tz, 0.05, 0.04, 0.56, "metal", { tint: STEEL, move: false, shot: false });
    b.ladder(tx - 2.85, tx - 2, tz - 0.55, tz + 0.55, 0, th + 0.1, -1, 0);

    // ---- West yard between the gate and HQ
    b.wallZ(-5.2, 5.2, -38.2, 0, 2.7, 0.35, "concrete", [{ at: 0, w: 1.6, h: 2.7 }]);
    container(b, -10.38, -2.7, "z", BLUEGREY);
    crate(b, -12.4, -4.2, 1.25);
    container(b, -24.6, -3.2, "x", RUST);
    crate(b, -20.8, -2.6, 1.2, 0.15); crate(b, -20.6, -4, 0.85, 0.5);
    container(b, -21.4, 3.6, "z", OLIVE);
    hesco(b, -31.8, 2.2, 1, 3);
    hesco(b, -34.6, -5.2, 2, 1);
    sandbags(b, -27.6, 3.8, 3.4, 0.25);
    sandbags(b, -16.8, -0.2, 3, Math.PI / 2);
    b.drum(-18.9, 0, 6, 0.3, 0.9, "metal", 0x5b6d52); b.drum(-19.6, 0, 6.3, 0.3, 0.9, "metal", 0x5b6d52);

    // ---- North road and north yard
    jersey(b, -21.5, -9.6, 0.15); jersey(b, -12.2, -8, -0.1); jersey(b, -3.2, -10.6, 0);
    jersey(b, 5.4, -8.1, 0.12); jersey(b, 13.4, -10.4, -0.2);
    jersey(b, -40.2, -9.2, Math.PI / 2 + 0.1);
    container(b, 0.6, -26.6, "x", TAN);
    container(b, -5.6, -18.2, "z", OLIVE);
    crate(b, -3.6, -17, 1.2, 0.2); crate(b, 0.6, -23.6, 1.2);
    sandbags(b, -20.6, -21.4, 3.6, 0.4); sandbags(b, 6.6, -15.6, 3.6, -0.15); sandbags(b, 14.6, -21.5, 3, 0.08);
    hesco(b, 14.6, -28.4, 1, 2);
    crate(b, -10.4, -27.6, 1.2, 0.3);
    // Fuel tank on cradles
    b.cyl(-17.4, 1.5, -17.6, 1.1, 5, "x", "metal", 0xb3b0a2); b.span(-19.9, -14.9, 0.62, 2.38, -18.45, -16.75, "metal", { vis: false });  b.span(-19.9, -14.9, 0.95, 2.05, -18.68, -16.52, "metal", { vis: false });
    for (const x of [-19, -15.8]) b.span(x - 0.15, x + 0.15, 0, 0.9, -18.4, -16.8, "concrete");
    for (const x of [-19.2, -17.4, -15.6]) b.cyl(x, 1.5, -17.6, 1.115, 0.07, "x", "metal", 0x6d6c64);
    b.cyl(-17.4, 2.72, -17.6, 0.28, 0.24, "y", "metal", 0x6d6c64); b.cyl(-14.6, 0.8, -17.6, 0.05, 1.4, "y", "metal", RUST);
    // Radio mast
    for (const [mx, mz] of [[-0.45, -0.26], [0.45, -0.26], [0, 0.52]] as const) b.box(18.4 + mx, 0, -30.4 + mz, 0.08, 17, 0.08, "metal", { tint: 0xa8483a });
    for (let y = 1; y < 17; y += 1.6) { b.box(18.4, y, -30.66, 0.9, 0.05, 0.05, "metal", { tint: y % 3.2 < 1.6 ? 0xd8d4c8 : 0xa8483a, move: false, shot: false }); for (const e of [-1, 1]) b.box(18.4 + e * 0.22, y, -30.27, 0.05, 0.05, 0.9, "metal", { tint: 0xa8483a, yaw: e * -0.52, move: false, shot: false }); }
    b.cyl(18.4, 14.6, -29.95, 0.55, 0.16, "z", "metal", 0xc9c8c0); b.cyl(18.4, 18.4, -30.4, 0.03, 3, "y", "metal", 0x444444);
    // Generator block
    b.span(-9.9, -7.7, 0, 0.18, -15.2, -12.8, "concrete"); b.span(-9.6, -8, 0.18, 1.5, -14.9, -13.1, "metal", { tint: 0x7d8468 });
    b.cyl(-8.8, 1.9, -13.6, 0.07, 0.8, "y", "metal", 0x333333);
    // Lamp posts
    for (const [x, z] of [[-23.5, -12.6], [11.5, -12.4]] as const) {
      b.box(x, 0, z, 0.14, 5.6, 0.14, "metal", { tint: 0x55595a });
      b.box(x, 5.5, z + 0.6, 0.1, 0.1, 1.3, "metal", { tint: 0x55595a, move: false });
    }

    bunker(b, BK, WT); armoury(b); hospital(b); tank(b, -21.7, -25.4, 1.1); waterTower(b, -38.4, 19.8);

    // ---- Paint
    const N = Math.PI, WE = -Math.PI / 2, EA = Math.PI / 2;
    b.sign("hq", 1.6, 2.72, -6.02, 1.5, 0.75, N); b.sign("map", -1.9, 0.785, -2.7, 1.8, 0.9, 0, true); b.sign("screens", 2.6, 1.75, -0.17, 3, 1.1, N);
    b.sign("poster1", -7.2, 1.75, -0.17, 0.8, 1.2, N); b.sign("poster2", -5.9, 1.75, -0.17, 0.8, 1.2, N); b.sign("map", -5.2, F2 + 1.7, -0.17, 2.4, 1.2, N);
    b.sign("barracks", -32.6, 2.3, -11.86, 2.2, 0.55); b.sign("poster2", -31.08, 1.7, -16.6, 0.8, 1.2, EA); b.sign("poster1", -31.32, 1.7, -12.9, 0.7, 1.05, WE);
    b.sign("motor", -26.6, 3.4, 11.98, 3.4, 0.85, N); b.sign("hazard", -29.4, 2.55, 11.98, 1.9, 0.24, N); b.sign("hazard", -23, 2.55, 22.02, 1.9, 0.24);
    b.sign("winkit", 0.6, 1.35, -25.36, 4.2, 1.4); b.sign("winkit", -21.4 + 1.25, 1.35, 3.6, 4.2, 1.4, EA);
    b.sign("mural", -45.98, 1.9, 0.25, 4.9, 2.07, EA); b.sign("mural", 8.25, 1.9, -32.98, 4.9, 2.07);

    // ---- Spawns (yaw 0 looks at -Z; -PI/2 looks at +X)
    const E = -Math.PI / 2;
    for (const z of [-30, -25.5, -21, -7, -2.6, 2.6, 7, 11, 16, 21, 25.5, 30]) b.spawn(-43.3, z, E, 1);
    for (const z of [-3.6, 3.6]) b.spawn(-40.4, z, E, 1);
    b.spawn(-39.8, 24, E, 1); b.spawn(-40, -24, E, 1);
    b.spawn(-28, -30, E, 0); b.spawn(-4, -30.5, Math.PI, 0); b.spawn(8, -30, Math.PI, 0); b.spawn(23, -27.5, Math.PI / 2, 0);
    b.spawn(-28.4, -16.8, E, 0); b.spawn(-22.2, 17.6, E, 0); b.spawn(-24.6, 27, E, 0); b.spawn(-9, 29.6, E, 0);
  });
  return b.map;
}
/** Built once: the map is immutable and shared by every match in the process. */
export const OUTPOST = buildOutpost();
