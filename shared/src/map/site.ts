import { THING } from "../things";
import type { MapBuilder } from "./builder";
import { lockers, workplace } from "./furniture";
import { crate, jersey, truck } from "./props";
import { floor, hatch, hatchway, railing, rungs } from "./shapes";

const GREY = 0xb4b2a8, YELLOW = 0xe0a82e, RUST = 0x8a4a30, PINE = 0xb98d55, BLOCK = 0xa8a396, HX = 8.5, HZ = 6.5, F = 3.4, E = Math.PI / 2;
/** How many floors stand, the height of the top deck, and of the crane's jib. */
const FLOORS = 3, TOP = FLOORS * F, JIB = 20.6;
/** The crane, measured from the middle of the building. */
const CRANE = { x: -2.5, z: 21 } as const;
const NOT = { move: false, shot: false } as const, FINE = { ...NOT, fine: true } as const;

/** Flats that were never finished: three open floors, a lift shaft with a ladder in it, scaffolding, and a crane one can climb and come down from onto the roof. 24 x 40 m. */
export function site(b: MapBuilder, x: number, z: number): void { frame(b, x, z); walls(b, x, z); shaft(b, x, z); scaffold(b, x, z); clutter(b, x, z); deck(b, x, z); crane(b, x + CRANE.x, z + CRANE.z, z); yard(b, x, z); }

/** Flights side by side, up one way and then the other, so that each has headroom. */
const FLIGHTS = [{ from: -7.3, to: -2.3, z0: 4.5, z1: 6 }, { from: -2.3, to: -7.3, z0: 2.7, z1: 4.2 }] as const;
function frame(b: MapBuilder, x: number, z: number): void {
  b.span(x - HX - 0.3, x + HX + 0.3, 0, 0.03, z - HZ - 0.3, z + HZ + 0.3, "concrete", { move: false, tint: GREY });
  for (let k = 0; k < FLOORS; k++) {
    const y = (k + 1) * F, q = FLIGHTS[k % 2]!, x0 = x + Math.min(q.from, q.to), x1 = x + Math.max(q.from, q.to), lift = k === FLOORS - 1 ? hatch(x + 5.9, z, 1, 0) : ([x + 5.2, x + 7.6, z - 1.2, z + 1.2] as const);
    floor(b, [x - HX, x + 3.5, z - HZ, z + HZ], y, [x0, x1, z + q.z0, z + q.z1], "concrete", GREY); floor(b, [x + 3.5, x + HX, z - HZ, z + HZ], y, lift, "concrete", GREY);
    b.stairsX(x + q.from, x + q.to, z + q.z0, z + q.z1, k * F, F, "concrete", 0x9f9c90); railing(b, x0, z + q.z0 - 0.05, x1, z + q.z0 - 0.05, y, YELLOW);
    for (const cx of [-8.2, -3, 2.6, 8.2]) for (const cz of [-6.2, 0, 6.25]) if (!(cx === -3 && cz > 0)) b.box(x + cx, k * F, z + cz, 0.42, F - 0.22, 0.42, "concrete", { tint: 0xa5a398 });
    if (k) { railing(b, x - HX + 0.05, z - 4, x - HX + 0.05, z + 2, k * F, YELLOW); railing(b, x + HX - 0.05, z + 2, x + HX - 0.05, z + HZ, k * F, YELLOW); railing(b, x - 2, z + HZ - 0.05, x + 4, z + HZ - 0.05, k * F, YELLOW); }
  }
}

/** Blockwork as far as it got: whole walls below, fewer the higher one goes. */
function walls(b: MapBuilder, x: number, z: number): void {
  const o = { tint: BLOCK }, red = { tint: 0xb5705a }, gap = (at: number) => ({ at, w: 1.5, y: 1, h: 1.3 }), door = (at: number) => ({ at, w: 1.4, h: 2.3 }), h = F - 0.22;
  b.wallX(x - HX, x + HX, z - HZ + 0.1, 0, h, 0.2, "brick", [gap(x - 5.6), door(x - 0.6), gap(x + 5.4)], o); b.wallZ(z - HZ + 0.2, z + 1, x + HX - 0.1, 0, h, 0.2, "brick", [gap(z - 3)], o); b.wallZ(z - HZ + 0.2, z + 3.6, x - HX + 0.1, 0, h, 0.2, "brick", [door(z - 2.6), gap(z + 1.6)], o);
  b.wallZ(z - HZ + 0.2, z - 0.6, x + 2.6, 0, h, 0.18, "brick", [door(z - 2)], red); b.wallX(x - HX + 0.2, x + 2.5, z, 0, h, 0.18, "brick", [door(x - 6.2), door(x + 0.4)], red);
  b.wallX(x - 3, x + 2.6, z - HZ + 0.1, F, h, 0.2, "brick", [gap(x - 0.2)], o); b.wallZ(z - 6, z + 0.2, x - 3, F, h, 0.18, "brick", [door(z - 3)], red); b.wallX(x - 3, x + 2.6, z, F, 1.5, 0.18, "brick", [door(x - 1)], red); b.wallX(x + 2.8, x + HX, z + 3.2, F, h, 0.18, "brick", [door(x + 4.4)], red);
  b.wallX(x - HX, x - 3, z - HZ + 0.1, 2 * F, 1.2, 0.2, "brick", [], o); b.wallZ(z - 3, z + 3, x + 2.6, 2 * F, h, 0.18, "brick", [door(z + 1.6)], red);
  for (const [dx, y, w] of [[-5.6, F, 4.6], [5.4, F, 5.2], [0, 2 * F, 5]] as const) b.box(x + dx, y + 0.05, z - HZ - 0.02, w, h - 0.1, 0.02, "plaster", { ...NOT, tint: 0x9fc0c8 }); // Sheeting, which flaps in the wind and hides whoever stands behind it
}

/** From behind a board on the ground straight to the top deck. */
function shaft(b: MapBuilder, x: number, z: number): void {
  const o = { tint: 0x9a988e }, x0 = x + 5.2, x1 = x + 7.6, h = TOP - 0.22; b.wallX(x0, x1, z - 1.2, 0, h, 0.2, "concrete", [{ at: x + 6.8, w: 1, h: 2.1 }], o); b.wallX(x0, x1, z + 1.2, 0, h, 0.2, "concrete", [], o); b.wallZ(z - 1.1, z + 1.1, x1 - 0.1, 0, h, 0.2, "concrete", [], o);
  b.wallZ(z - 1.1, z + 1.1, x0 + 0.1, 0, h, 0.2, "concrete", [1, 2].map((k) => ({ at: z, w: 0.9, y: k * F + 1, h: 1 })), o); hatchway(b, x + 5.9, z, 0, TOP, 1, 0);
  b.box(x + 6.3, 0, z - 1.62, 0.9, 1.9, 0.05, "wood", { tint: PINE, pitch: 0 }); b.box(x + 6.3, 1.3, z - 1.66, 0.6, 0.4, 0.02, "plaster", { ...NOT, tint: YELLOW }); b.lamp(x + 6.8, 2.9, z); b.lamp(x + 6.8, 8, z);
}

function scaffold(b: MapBuilder, x: number, z: number): void {
  const z0 = z - HZ - 1.5, z1 = z - HZ - 0.05, pole = { tint: 0x8f979a }; for (let k = 1; k <= FLOORS; k++) { const y = k * F; for (let i = 0; i < 5; i++) b.span(x - 8 + i * 3.2, x - 4.85 + i * 3.2, y - 0.07, y, z0, z1, "wood", { tint: i % 2 ? PINE : 0xa87c48 }); railing(b, x - 7, z0 + 0.03, x + 8, z0 + 0.03, y, 0x8f979a); }
  for (const dx of [-8, -4, 0, 4, 8]) for (const q of [z0, z1 - 0.1]) b.box(x + dx, 0, q, 0.07, TOP + 1, 0.07, "metal", pole); for (let k = 0; k < FLOORS; k++) for (const s of [-1, 1]) b.box(x + s * 6, k * F + 1.65, z0 - 0.04, 4.9, 0.05, 0.05, "metal", { ...NOT, tint: 0x8f979a });
  rungs(b, x - 8.06, (z0 + z1) / 2, 0, TOP, -1, 0);
}

function clutter(b: MapBuilder, x: number, z: number): void {
  for (let k = 0; k < FLOORS; k++) { const y = k * F; for (const [dx, dz] of [[-5.5, -3.2], [0, 3], [5.6, -4]] as const) b.lamp(x + dx, y + F - 0.22, z + dz); b.thing(THING.barrel, x + 3.6, z + 5.4, y); b.thing(THING.crate, x - 7.4, z - 5.2, y); b.thing(THING.cone, x - 1.6, z + 3.6, y); b.thing(THING.cone, x + 1.4, z + 4.4, y); }
  const pallet = (dx: number, dz: number, y: number, n: number): void => { b.box(x + dx, y, z + dz, 1.2, 0.14, 1, "wood", { tint: PINE }); b.box(x + dx, y + 0.14, z + dz, 1.1, n * 0.22, 0.9, "brick", { tint: 0xb5705a }); };
  pallet(-5, -2, 0, 4); pallet(5.5, 4.6, F, 3); pallet(-1, -4.6, 2 * F, 4); pallet(6.6, -4.8, 2 * F, 2); for (const [dx, dz, y] of [[-6.6, -2.4, F], [-5.6, -2.4, F], [-6.1, -2.4, F + 0.8], [1.2, -2, 2 * F], [5.2, 3.8, 2 * F]] as const) b.thing(THING.crate, x + dx, z + dz, y);
  for (const e of [-0.9, 0.9]) { b.box(x + 0.2 + e, F, z - 3.4, 0.08, 0.75, 0.6, "wood", { tint: PINE }); } b.box(x + 0.2, F + 0.75, z - 3.4, 2.4, 0.06, 0.8, "wood", { tint: PINE }); b.box(x - 0.2, F + 0.81, z - 3.4, 0.5, 0.2, 0.25, "metal", { ...FINE, tint: YELLOW });
  b.item("med", x - 1.4, z - 4.4); b.item("shotgun", x + 4.4, z - 4.6); b.item("armor", x + 0.6, z - 5, F); b.item("rifle", x + 6.6, z + 5.2, F); b.item("med", x - 6.4, z + 1.2, F); b.item("smg", x - 4.8, z - 3.4, 2 * F); b.item("armor", x + 4.6, z - 3, 2 * F);
}

function deck(b: MapBuilder, x: number, z: number): void {
  for (const cx of [-8.2, -3, 2.6, 8.2]) for (const cz of [-6.2, 0, 6.2]) { if (cx === -3 && cz >= 0) continue; const tall = cx > 2 ? 1.4 : 0.5; b.box(x + cx, TOP, z + cz, 0.42, tall, 0.42, "concrete", { tint: 0xa5a398 }); for (const e of [-0.13, 0.13]) for (const f of [-0.13, 0.13]) b.box(x + cx + e, TOP + tall, z + cz + f, 0.025, 0.9, 0.025, "metal", { ...NOT, tint: RUST }); }
  b.wallX(x + 2.8, x + 8, z + 6.3, TOP, 1.2, 0.2, "brick", [], { tint: BLOCK }); b.wallZ(z - 6, z - 1, x + 8.3, TOP, 1.2, 0.2, "brick", [], { tint: BLOCK }); railing(b, x - HX + 0.05, z - 6, x - HX + 0.05, z + 4, TOP, YELLOW);
  for (let i = 0; i < 6; i++) b.cyl(x + 4.4 + (i % 3) * 0.3, TOP + 0.12 + Math.floor(i / 3) * 0.24, z + 4.6, 0.12, 3, "x", "metal", RUST); b.box(x + 4.7, TOP, z + 4.6, 3, 0.48, 0.9, "metal", { vis: false }); b.thing(THING.barrel, x - 1, z - 5, TOP); b.thing(THING.barrel, x - 1.7, z - 5, TOP); b.thing(THING.crate, x + 0.4, z + 2, TOP); b.thing(THING.chair, x - 6, z - 5.4, TOP, 0.4);
  b.item("sniper", x - 6.4, z - 3, TOP); b.item("armor", x + 1.4, z - 2, TOP);
}

function crane(b: MapBuilder, x: number, z: number, mid: number): void {
  const Y = { tint: YELLOW }, mast = JIB - 0.3, back = z + 9, tip = mid - 6.5; b.box(x, 0, z, 4, 0.9, 4, "concrete", { tint: GREY }); b.box(x, 0, z, 1.3, mast, 1.3, "metal", { vis: false, shot: false });
  for (const s of [-0.65, 0.65]) for (const e of [-0.65, 0.65]) b.box(x + s, 0.9, z + e, 0.16, mast - 0.9, 0.16, "metal", Y); for (let y = 1.6, i = 0; y < mast - 0.6; y += 1.3, i++) for (const s of [-0.65, 0.65]) { b.box(x, y, z + s, 1.3, 0.08, 0.08, "metal", { ...NOT, ...Y }); b.box(x + s, y, z, 0.08, 0.08, 1.3, "metal", { ...NOT, ...Y }); b.box(x + s, y + 0.62, z, 0.06, 0.06, 1.78, "metal", { ...NOT, ...Y, pitch: i % 2 ? 0.78 : -0.78 }); }
  // The jib, with a walk along it, a counterweight behind and a gap at either ladder
  b.span(x - 0.72, x + 0.72, JIB - 0.16, JIB, tip, back, "metal", { tint: 0x6a6f70 }); const rail = (s: number, a: number, c: number): void => railing(b, x + s * 0.7, a, x + s * 0.7, c, JIB, YELLOW); rail(1, tip, z - 0.7); rail(1, z + 0.7, back); rail(-1, tip, mid - 2.1); rail(-1, mid - 0.9, back); railing(b, x - 0.7, tip, x + 0.7, tip, JIB, YELLOW);
  for (const s of [-1, 1]) b.box(x + s * 0.72, JIB - 0.36, (tip + back) / 2, 0.14, 0.2, back - tip, "metal", Y); b.box(x, JIB, back - 1, 1.3, 1.5, 1.8, "concrete", { tint: 0x8f8d84 }); b.box(x, JIB, z + 1.9, 0.16, 5, 0.16, "metal", Y); for (const [to, l] of [[-9, 11.9], [5.6, 6]] as const) b.box(x, JIB + 2.5, z + 1.9 + (to - 1.9) / 2, 0.05, 0.05, l, "metal", { ...NOT, tint: 0x2b2d2e, pitch: to < 0 ? -0.43 : 1 });
  b.box(x - 1.6, JIB - 1.9, z, 1.5, 0.1, 1.8, "metal", Y); b.box(x - 1.6, JIB - 1.8, z, 1.5, 1.7, 1.8, "metal", { tint: 0xd8c070 }); b.box(x - 1.6, JIB - 1.2, z - 0.92, 1.3, 0.9, 0.03, "metal", { ...NOT, tint: 0x3a5058 });
  rungs(b, x + 0.78, z, 0.9, JIB, 1, 0); b.box(x + 1.2, 0, z + 1.9, 1.4, 0.45, 0.6, "concrete", { tint: GREY });
  // A ladder hanging from the jib lets one down onto the top deck
  rungs(b, x - 0.78, mid - 1.5, TOP, JIB, -1, 0); b.box(x - 0.7, TOP, mid - 1.5, 0.08, JIB - TOP - 0.4, 0.7, "metal", { tint: 0x6a6f70, shot: false }); b.item("launcher", x, tip + 1, JIB);
}

function yard(b: MapBuilder, x: number, z: number): void {
  const a = z + HZ; b.span(x - 10, x + 7, 0, 0.012, a + 0.3, z + 29, "dirt", { move: false, tint: 0xc9b08c }); b.sign("site", x - 9.9, 1.3, z + 14, 3, 1.6, -E); b.box(x - 9.82, 0.3, z + 14, 0.08, 1.9, 3.2, "wood", { tint: PINE });
  for (const k of [9, 18.6, 22, 26]) { b.box(x - 9.8, 0, z + k, 0.06, 2, 3, "metal", { tint: 0x8fa0a8 }); } jersey(b, x - 8.4, z + 27.4, 0.1); jersey(b, x - 5, z + 28, 0);
  // The office: a box on blocks with everybody's tea still in it
  const hx = x - 6.4, hz = z + 23.4, O = { tint: 0xd9a23a }; b.wallX(hx - 2.8, hx + 2.8, hz - 1.4, 0, 2.6, 0.12, "metal", [{ at: hx + 1.6, w: 1.1, h: 2.2 }, { at: hx - 1.2, w: 1.6, y: 1, h: 1 }], O); b.wallX(hx - 2.8, hx + 2.8, hz + 1.4, 0, 2.6, 0.12, "metal", [], O); b.wallZ(hz - 1.34, hz + 1.34, hx - 2.74, 0, 2.6, 0.12, "metal", [], O); b.wallZ(hz - 1.34, hz + 1.34, hx + 2.74, 0, 2.6, 0.12, "metal", [{ at: hz, w: 1, y: 1, h: 1 }], O); b.span(hx - 2.9, hx + 2.9, 2.6, 2.74, hz - 1.5, hz + 1.5, "metal", { tint: 0x8a7a4a });
  workplace(b, hx - 1.4, hz + 1.34, Math.PI, 0, 1); lockers(b, hx + 1.4, hz + 1.34, Math.PI, 3, 0, 0x5b6163); b.lamp(hx, 2.58, hz); b.item("med", hx + 0.6, hz - 0.2);
  truck(b, x + 2.6, z + 16, 0.3); crate(b, x - 7.6, a + 3, 1.2, 0.2); b.box(x + 3.4, 0, a + 3.6, 3.2, 0.5, 2.6, "dirt", { tint: 0xd8c08e }); b.box(x + 3.4, 0.5, a + 3.6, 2, 0.45, 1.5, "dirt", { tint: 0xd8c08e });
  for (let i = 0; i < 3; i++) { const px = x - 7.6 + i * 1.15, pz = a + 8.4; for (const s of [-1, 1]) b.box(px + s * 0.5, 0, pz, 0.1, 1.05, 3.4, "concrete", { tint: 0xa5a398 }); } b.box(x - 6.45, 1.05, a + 8.4, 3.5, 0.12, 3.4, "concrete", { tint: 0xa5a398 });
  const mx = x - 2.6, mz = a + 3; b.cyl(mx, 1.05, mz, 0.5, 0.9, "x", "metal", YELLOW); b.box(mx, 0, mz, 1, 1.5, 0.9, "metal", { vis: false }); for (const s of [-0.4, 0.4]) b.box(mx + s, 0, mz, 0.06, 0.8, 0.8, "metal", { ...NOT, tint: 0x3a3d3f });
  for (const [dx, dz] of [[-4.4, 6], [-1, 7.2], [0.6, 5.8], [-8.2, 11.8], [-8.2, 16.2], [1, 21]] as const) b.thing(THING.cone, x + dx, a + dz); for (const [dx, dz] of [[4.6, 8.8], [5.3, 8.9], [4.9, 9.5]] as const) b.thing(THING.barrel, x + dx, a + dz); for (const [dx, dz, y] of [[-0.6, 10.4, 0], [0.3, 10.5, 0], [-0.1, 10.4, 0.8]] as const) b.thing(THING.crate, x + dx, a + dz, y); b.item("armor", x - 3, a + 9);
}
