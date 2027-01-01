import * as THREE from "three";
import { FL, flagged, RIDE, wrapAngle, type EntitySample } from "@winkit/shared";
import { Kit, WEBBING, type V } from "./kit";
import { flank, lip, outAt, sheet, shell, sill, slab, type Arch, type Cut, type P2 } from "./bodywork";

/*
 * The vehicles: a quad bike, an open scout car, a five-door off-roader, an army truck and a dirt bike. Drawn from scratch for this game after no maker's model.
 * Metres, -Z is forward, the origin is on the ground between the wheels.
 */

/** Most parts are small: one step in a rounded corner will do. */
const small = (): Kit => { const k = new Kit(); k.corner = 1; return k; };
const H = Math.PI / 2, BOTH = [-1, 1] as const;
export type Tyre = "quad" | "road" | "truck" | "knobbly";
/** `seat` says how the driver sits: how much higher than in the scout car, where the feet are and where the hands are, for the right side. `pitch` is the sound of the engine, `roll` how far the body leans out of a turn, or a bike into it, `chase` how far behind the camera stays, and `brakes` where the brake lights are and how large. */
export interface Chassis { wheels: readonly { x: number; z: number; radius: number; shape: Tyre; steers: boolean }[]; seat: { lift: number; foot: V; hand: V }; pitch: number; roll: number; chase: number; brakes: { at: readonly V[]; w: number; h: number } }
const pair = (x: number, z: number, radius: number, shape: Tyre, steers: boolean): Chassis["wheels"] => BOTH.map((s) => ({ x: s * x, z, radius, shape, steers }));
const SCOUT: Chassis = { wheels: [...pair(0.75, -1.24, 0.41, "road", true), ...pair(0.75, 1.2, 0.41, "road", false)], seat: { lift: 0, foot: [0.16, 0.5, -0.56], hand: [0.15, 1.06, -0.2] }, pitch: 0.8, roll: 0.006, chase: 5.8, brakes: { at: [[-0.7, 0.88, 1.9], [0.7, 0.88, 1.9]], w: 0.12, h: 0.08 } };
export const CHASSIS: Readonly<Record<number, Chassis>> = {
  [RIDE.atv]: { wheels: [...pair(0.45, -0.6, 0.31, "quad", true), ...pair(0.45, 0.58, 0.31, "quad", false)], seat: { lift: 0, foot: [0.36, 0.42, -0.02], hand: [0.35, 1.16, -0.2] }, pitch: 1.15, roll: 0.006, chase: 5, brakes: { at: [[0, 0.8, 0.967]], w: 0.21, h: 0.035 } },
  [RIDE.car]: SCOUT,
  [RIDE.suv]: { wheels: [...pair(0.82, -1.46, 0.43, "road", true), ...pair(0.82, 1.4, 0.43, "road", false)], seat: { lift: 0.12, foot: [0.16, 0.5, -0.56], hand: [0.15, 1.1, -0.3] }, pitch: 0.72, roll: 0.0068, chase: 6.6, brakes: { at: [[-0.8, 1.06, 2.338], [0.8, 1.06, 2.338]], w: 0.1, h: 0.19 } },
  [RIDE.truck]: { wheels: [...pair(0.98, -1.95, 0.52, "truck", true), ...pair(0.98, 1.0, 0.52, "truck", false), ...pair(0.98, 2.1, 0.52, "truck", false)], seat: { lift: 0.8, foot: [0.16, 0.44, -0.5], hand: [0.17, 1.07, -0.17] }, pitch: 0.5, roll: 0.0052, chase: 8.6, brakes: { at: [[-0.95, 0.98, 2.915], [0.95, 0.98, 2.915]], w: 0.13, h: 0.09 } },
  [RIDE.bike]: { wheels: [{ x: 0, z: -0.74, radius: 0.35, shape: "knobbly", steers: true }, { x: 0, z: 0.7, radius: 0.33, shape: "knobbly", steers: false }], seat: { lift: 0.04, foot: [0.19, 0.42, 0.12], hand: [0.34, 1.15, -0.36] }, pitch: 1.4, roll: -0.022, chase: 4.8, brakes: { at: [[0, 0.93, 0.93]], w: 0.06, h: 0.025 } },
};
export const chassisOf = (kind: number): Chassis => CHASSIS[kind] ?? SCOUT;

/** How far somebody at the wheel turns. */
const NECK = 0.9;
const BLACK = 0x15171a, STEEL = 0x6a7074, RUBBER = 0x141517, GLASS = 0x0b0f12, LAMP = 0xf6f3e4, RED = 0x8e1712, AMBER = 0xc46a12;

// ---- Wheels

/** Tread blocks, a shoulder that turns in, a rim with its bolts and a dished middle. Lies on its side: the axle is x. */
export function tyre(shape: Tyre): THREE.BufferGeometry {
  const k = small(), on: V = [0, 0, H], wheel = { quad: [0.31, 0.24, 18, 0.5], road: [0.42, 0.27, 30, 0.62], truck: [0.52, 0.34, 26, 0.56], knobbly: [0.34, 0.11, 30, 0.8] }[shape] as [number, number, number, number], [r, w, blocks, rim] = wheel, bike = shape === "knobbly";
  const tread = r * 0.965, h = w / 2;
  k.paint(RUBBER, 0.92).turned([[h, r * rim], [h * 1.02, r * 0.78], [h * 0.92, tread * 0.97], [h * 0.7, tread], [-h * 0.7, tread], [-h * 0.92, tread * 0.97], [-h * 1.02, r * 0.78], [-h, r * rim]], [0, 0, 0], 28, [1, 1, 1], on);
  for (let i = 0; i < blocks; i++) { const a = (i / blocks) * Math.PI * 2, s = i % 2 ? 1 : -1; k.box(w * (bike ? 0.5 : 0.44), r - tread + 0.012, r * 0.13, [s * w * 0.2, Math.cos(a) * (r + tread) / 2, Math.sin(a) * (r + tread) / 2], [a, 0, 0]).box(w * 0.2, r * 0.06, r * 0.1, [-s * h * 0.84, Math.cos(a) * tread * 0.975, Math.sin(a) * tread * 0.975], [a, 0, 0]); }
  if (bike) { // Spokes, a thin rim, a hub and a brake disc
    k.paint(0x8f9599, 0.35, 0.85).add(new THREE.TorusGeometry(r * rim, 0.016, 8, 32), [0, 0, 0], [0, H, 0], [1, 1, 1.9]); for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2, b = a + (i % 2 ? 0.35 : -0.35), s = i % 2 ? 0.03 : -0.03; k.rod([s, Math.cos(a) * 0.04, Math.sin(a) * 0.04], [0, Math.cos(b) * r * rim, Math.sin(b) * r * rim], 0.0028, 0.0028, 4); }
    return k.paint(0x3a3e42, 0.4, 0.7).cyl(0.045, 0.045, 0.1, [0, 0, 0], on, 14).paint(0x9aa0a3, 0.25, 0.9).cyl(0.11, 0.11, 0.006, [-0.055, 0, 0], on, 20).build();
  }
  const metal = shape === "truck" ? 0x3c4130 : shape === "quad" ? 0x2c2f32 : 0x33373a;
  for (const s of BOTH) {
    k.paint(metal, 0.5, 0.45).turned([[-w * 0.08, 0.001], [-w * 0.1, r * rim * 0.34], [-w * 0.2, r * rim * 0.5], [-w * 0.16, r * rim * 0.86], [-0.012, r * rim * 0.96], [0, r * rim]], [s * h * 0.97, 0, 0], 22, [1, 1, 1], [0, 0, -s * H]);
    if (shape === "road") for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; k.paint(0x4c5154, 0.4, 0.6).box(0.022, r * rim * 0.56, 0.045, [s * (h * 0.97 - 0.035), Math.cos(a) * r * rim * 0.6, Math.sin(a) * r * rim * 0.6], [a, 0, 0]); }
    k.paint(0x8b9194, 0.35, 0.8).cyl(r * rim * 0.24, r * rim * 0.27, 0.05, [s * (h * 0.97 - w * 0.05), 0, 0], on, 14); for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2 + 0.5; k.cyl(0.011, 0.011, 0.02, [s * (h * 0.97 - w * 0.12), Math.cos(a) * r * rim * 0.4, Math.sin(a) * r * rim * 0.4], on, 6); }
  }
  return k.build();
}

// ---- Things that several of them have

type Side = { ring: (z: number) => readonly P2[] };
/** A gap between two panels, drawn as a thin dark line that follows the curve of the side. */
function gap(k: Kit, s: Side, line: readonly P2[], width = 0.005): void { k.paint(0x08090a, 0.9); for (const q of BOTH) for (let i = 0; i + 1 < line.length; i++) { const [za, ya] = line[i]!, [zb, yb] = line[i + 1]!, a: V = [q * outAt(s.ring(za), ya), ya, za], b: V = [q * outAt(s.ring(zb), yb), yb, zb]; k.rod(a, b, width, width, 4); } }
function bar(k: Kit, a: V, b: V, wide: number, thick: number): void { const s = slab(a, b, wide, thick); k.add(s.g, s.p, s.r); }
function steering(k: Kit, x: number, y: number, z: number, r = 0.175): void { k.paint(BLACK, 0.75).add(new THREE.TorusGeometry(r, 0.014, 8, 24), [x, y, z], [-0.45, 0, 0]).rod([x, y, z], [x, y - 0.1, z - 0.24], 0.022, 0.026).round(0.1, 0.07, 0.03, 0.01, [x, y, z - 0.005], [-0.45, 0, 0]); for (const a of [0.1, 2.3, 4.0]) k.rod([x, y, z], [x + Math.cos(a) * r, y + Math.sin(a) * r * 0.9, z - Math.sin(a) * r * 0.43], 0.008, 0.008, 5); }
function bucket(k: Kit, x: number, y: number, z: number, cloth: number, wide = 0.46): void {
  k.paint(cloth, 0.95, 0, WEBBING).add(sheet([[z - 0.28, y + 0.04], [z - 0.18, y + 0.09], [z + 0.1, y + 0.06], [z + 0.2, y + 0.08]], x - wide / 2, x + wide / 2, 0.11, 0.025), [0, 0, 0]).add(sheet([[z + 0.17, y + 0.05], [z + 0.23, y + 0.3], [z + 0.29, y + 0.55], [z + 0.29, y + 0.62]], x + wide / 2, x - wide / 2, 0.1, 0.03), [0, 0, 0]).round(wide * 0.55, 0.15, 0.09, 0.035, [x, y + 0.74, z + 0.33], [-0.1, 0, 0], 2);
}
function lamp(k: Kit, x: number, y: number, z: number, r: number, back = false): void { k.paint(BLACK, 0.5, 0.4).cyl(r * 1.16, r * 1.05, 0.07, [x, y, z + (back ? -0.02 : 0.02)], [H, 0, 0], 20).paint(0xaab0b2, 0.15, 0.9).cyl(r, r * 0.7, 0.03, [x, y, z - 0.005], [-H, 0, 0], 20).paint(LAMP, 0.08).ball(r * 0.94, [x, y, z - 0.008], [1, 1, 0.24], undefined, 16); }
function jerrycan(k: Kit, p: V, yaw: number, color: number): void { const from = k.count; k.paint(color, 0.6, 0.2).round(0.34, 0.44, 0.15, 0.035, [0, 0, 0], undefined, 2).round(0.24, 0.3, 0.165, 0.02, [0, -0.02, 0]); for (const x of [-0.08, 0, 0.08]) k.box(0.02, 0.05, 0.13, [x, 0.25, 0]);
  k.box(0.2, 0.02, 0.12, [0, 0.275, 0]).paint(STEEL, 0.4, 0.7).cyl(0.03, 0.03, 0.05, [0.12, 0.24, 0], [0, 0, 0.5], 10); const m = new THREE.Matrix4().makeRotationY(yaw).setPosition(...p); k.reshape(from, (v) => v.applyMatrix4(m)); }

// ---- The open scout car

/** What an off-roader with flat sides is cut like. */
function slabSide(w: number, low: number, high: number, crown: number): P2[] { return [[w - 0.05, low], [w - 0.005, low + 0.05], [w + 0.012, low + (high - low) * 0.45], [w, high - 0.07], [w - 0.018, high - 0.018], [w - 0.06, high], [w * 0.6, high + crown * 0.75], [w * 0.3, high + crown], [0, high + crown]]; }
function scout(): THREE.BufferGeometry {
  const k = small(), paint = 0x6b6549, dark = 0x24272a, arches: Arch[] = [{ z: -1.24, y: 0.46, r: 0.5 }, { z: 1.2, y: 0.46, r: 0.5 }], W = 0.8;
  const wide = (z: number): number => W - 0.07 * Math.max(0, (-1.55 - z) / 0.3) ** 2, top = (z: number): number => (z < -0.62 ? 0.99 + (z + 1.8) * 0.035 : 1.0), ring = (z: number, low: number): P2[] => slabSide(wide(z), low, top(z), z < -0.62 ? 0.035 : 0.005);
  const nose = sill(-1.8, -0.56, () => 0.44, arches, [-1.74, -0.62], 0.3), tub = sill(-0.56, 1.84, () => 0.44, arches, [], 0.3);
  k.paint(paint, 0.62, 0.08).add(shell(nose.map(({ z, y }): Cut => ({ z, ring: ring(z, y) }))), [0, 0, 0]);
  // The sides of the tub, with a low entry on each side of the seats, and its tail
  const out = (y: number, z: number): number => outAt(ring(z, 0.44), y), edge: P2[] = [...tub.map(({ z, y }): P2 => [z, y]), [1.84, 0.98], [1.8, 1.01], [0.72, 1.01], [0.6, 0.97], [0.55, 0.72], [0.46, 0.64], [-0.34, 0.64], [-0.42, 0.72], [-0.46, 0.97], [-0.56, 1.0]];
  for (const g of flank(edge, [], 0.05, out)) k.add(g, [0, 0, 0]);
  k.round(1.56, 0.56, 0.05, 0.02, [0, 0.72, 1.835]).round(1.5, 0.05, 2.36, 0.01, [0, 0.47, 0.64]);
  k.paint(0x17191a, 0.9); for (const x of BOTH) for (const a of arches) k.add(new THREE.CylinderGeometry(a.r * 0.985, a.r * 0.985, 0.34, 18, 1, false, -H, Math.PI), [x * 0.63, a.y, a.z], [0, 0, 0].map((n, i) => (i === 2 ? H : n)) as unknown as V);
  k.box(1.0, 0.5, 2.9, [0, 0.66, -0.1]);
  // Mudguard lips, sill plates, bonnet with its ribs, latches and vents
  k.paint(dark, 0.75); for (const s of BOTH) { for (const a of arches) k.add(lip(a.r, 0.032), [s * (W - 0.005), a.y, a.z], [0, 0, 0], [1.7, 1, 1]);
    k.round(0.09, 0.07, 1.36, 0.025, [s * 0.8, 0.42, -0.02]); }
  k.paint(paint, 0.62, 0.08).round(0.5, 0.03, 0.86, 0.012, [0, 1.035, -1.2], [0.035, 0, 0]); k.paint(0x0c0d0e, 0.85); for (const x of [-0.42, 0.42]) for (let i = 0; i < 6; i++) k.box(0.2, 0.008, 0.016, [x, 1.024 + i * 0.0017, -1.32 + i * 0.05]);
  gap(k, { ring: () => ring(-1, 0.44) }, [[-1.7, 0.9], [-0.62, 0.93]]); k.rod([-0.74, 1.005, -0.62], [0.74, 1.005, -0.62], 0.006, 0.006, 4);
  k.paint(BLACK, 0.5, 0.5); for (const s of BOTH) k.round(0.03, 0.09, 0.05, 0.008, [s * 0.8, 0.92, -1.05]).round(0.03, 0.09, 0.05, 0.008, [s * 0.8, 0.9, -1.5]);
  // Face: a dark panel with upright slots, round lamps, a winch on a steel bumper
  k.paint(dark, 0.7, 0.2).round(1.44, 0.36, 0.05, 0.03, [0, 0.77, -1.8]); k.paint(0x08090a, 0.95).box(0.7, 0.26, 0.02, [0, 0.77, -1.82]); k.paint(dark, 0.6, 0.3); for (let i = 0; i < 4; i++) k.box(0.7, 0.014, 0.03, [0, 0.69 + i * 0.053, -1.828]);
  k.paint(paint, 0.62, 0.08).round(0.74, 0.06, 0.05, 0.02, [0, 0.77, -1.832]);
  for (const s of BOTH) { k.paint(BLACK, 0.5, 0.4).round(0.29, 0.2, 0.05, 0.03, [s * 0.545, 0.78, -1.82]); for (const x of [0.48, 0.61]) k.paint(0xaab0b2, 0.15, 0.9).round(0.115, 0.13, 0.03, 0.02, [s * x, 0.785, -1.838]).paint(LAMP, 0.08).round(0.095, 0.11, 0.03, 0.025, [s * x, 0.785, -1.845]);
    k.paint(AMBER, 0.3).round(0.27, 0.026, 0.03, 0.01, [s * 0.545, 0.667, -1.83]); }
  k.paint(BLACK, 0.6, 0.45).round(1.56, 0.17, 0.14, 0.03, [0, 0.53, -1.93]).round(0.62, 0.05, 0.26, 0.015, [0, 0.6, -1.99]); k.paint(STEEL, 0.4, 0.8).cyl(0.06, 0.06, 0.34, [0, 0.68, -1.98], [0, 0, H], 14); k.paint(dark, 0.5, 0.5); for (const s of BOTH) k.round(0.12, 0.16, 0.15, 0.03, [s * 0.22, 0.69, -1.98]).paint(STEEL, 0.35, 0.85).add(new THREE.TorusGeometry(0.045, 0.014, 8, 14), [s * 0.56, 0.5, -2.02], [0, H, 0]).paint(dark, 0.5, 0.5);
  k.paint(BLACK, 0.45, 0.6).rod([-0.5, 0.6, -1.98], [-0.42, 0.98, -1.93], 0.024, 0.024, 10).rod([0.5, 0.6, -1.98], [0.42, 0.98, -1.93], 0.024, 0.024, 10).rod([-0.42, 0.98, -1.93], [0.42, 0.98, -1.93], 0.024, 0.024, 10);
  // Windscreen in a flat frame, mirrors, roll cage with a net of bars, and a light bar
  k.paint(paint, 0.62, 0.08); for (const s of BOTH) bar(k, [s * 0.72, 1.0, -0.56], [s * 0.68, 1.5, -0.38], 0.05, 0.06);
  k.box(1.42, 0.06, 0.05, [0, 1.5, -0.38], [-0.34, 0, 0]).box(1.44, 0.07, 0.06, [0, 1.03, -0.55]).box(0.03, 0.48, 0.03, [0, 1.26, -0.465], [0.345, 0, 0]);
  k.paint(BLACK, 0.5, 0.55); const post = (x: number): void => { k.rod([x, 0.95, 0.66], [x * 0.93, 1.72, 0.6], 0.032, 0.032, 12).rod([x * 0.93, 1.72, 0.6], [x * 0.97, 0.98, 1.72], 0.028, 0.028, 10).rod([x * 0.93, 1.72, 0.6], [x * 0.9, 1.52, -0.36], 0.026, 0.026, 10); }; post(-0.74); post(0.74); k.rod([-0.69, 1.72, 0.6], [0.69, 1.72, 0.6], 0.032, 0.032, 12).rod([-0.7, 1.35, 0.63], [0.7, 1.35, 0.63], 0.022, 0.022, 10).rod([0, 1.72, 0.6], [0, 1.52, -0.36], 0.02, 0.02, 8);
  for (const s of BOTH) k.rod([s * 0.74, 1.08, -0.5], [s * 0.94, 1.16, -0.46], 0.01, 0.01, 6).round(0.16, 0.13, 0.04, 0.02, [s * 1.0, 1.2, -0.45]).paint(0x88949a, 0.05, 0.9).box(0.13, 0.1, 0.004, [s * 1.0, 1.2, -0.428]).paint(BLACK, 0.5, 0.55);
  k.round(0.94, 0.07, 0.07, 0.02, [0, 1.585, -0.38]); for (let i = 0; i < 8; i++) k.paint(LAMP, 0.1).box(0.09, 0.042, 0.012, [-0.385 + i * 0.11, 1.585, -0.418]);
  // Inside: dashboard, four seats, lever
  k.paint(0x1d1f21, 0.85).round(1.44, 0.24, 0.3, 0.05, [0, 0.9, -0.46], undefined, 2); for (const x of [-0.5, -0.4, -0.3]) k.paint(0xcfcab8, 0.4).cyl(0.035, 0.035, 0.008, [x, 0.99, -0.318], [H - 0.2, 0, 0], 14);
  steering(k, 0, 1.02, -0.16); for (const [x, z] of [[0, 0.2], [-0.52, 0.2], [0.52, 0.2], [-0.4, 1.05], [0.4, 1.05]] as const) bucket(k, x, 0.52, z, 0x3c3a2e, x ? 0.42 : 0.46);
  k.paint(BLACK, 0.6).rod([0.26, 0.5, -0.1], [0.26, 0.78, -0.04], 0.01, 0.01).ball(0.03, [0.26, 0.8, -0.04]);
  // Tail: lamps, spare wheel, can, aerial, hitch, steps
  k.paint(BLACK, 0.6, 0.45).round(1.56, 0.15, 0.12, 0.03, [0, 0.5, 1.9]); for (const s of BOTH) k.paint(dark, 0.6).round(0.16, 0.2, 0.05, 0.02, [s * 0.7, 0.84, 1.865]).paint(RED, 0.25).round(0.12, 0.08, 0.02, 0.01, [s * 0.7, 0.88, 1.888]).paint(AMBER, 0.3).round(0.12, 0.05, 0.02, 0.01, [s * 0.7, 0.79, 1.888]);
  k.paint(RUBBER, 0.92).add(new THREE.TorusGeometry(0.3, 0.105, 12, 28), [0.16, 0.86, 1.98]); k.paint(0x33373a, 0.5, 0.5).cyl(0.24, 0.24, 0.1, [0.16, 0.86, 1.98], [H, 0, 0], 20).paint(0x8b9194, 0.35, 0.8).cyl(0.06, 0.07, 0.14, [0.16, 0.86, 1.99], [H, 0, 0], 12); jerrycan(k, [-0.42, 0.84, 1.97], 0, 0x4b5136);
  k.paint(BLACK, 0.6).rod([-0.74, 1.0, 1.7], [-0.77, 2.35, 1.86], 0.007, 0.002, 5); k.paint(BLACK, 0.7, 0.4); for (const z of [-1.24, 1.2]) k.cyl(0.05, 0.05, 1.36, [0, 0.41, z], [0, 0, H], 10).ball(0.12, [0.1, 0.41, z], [1, 0.9, 1]);
  for (const x of [-0.44, 0.44]) k.box(0.09, 0.11, 3.5, [x, 0.42, 0]);
  k.paint(0x5a5f62, 0.5, 0.7).cyl(0.03, 0.03, 0.3, [0.55, 0.38, 1.78], [H, 0, 0], 10);
  return k.build();
}
/** The same windscreen for everybody's view through it. */
function scoutGlass(): THREE.BufferGeometry { const k = small(); for (const s of BOTH) k.add(new THREE.PlaneGeometry(0.64, 0.42), [s * 0.345, 1.265, -0.47], [-0.345 + Math.PI, 0, Math.PI]);
  return k.build(); }

// ---- The off-roader

const SUV = { w: 0.95, arches: [{ z: -1.46, y: 0.48, r: 0.52 }, { z: 1.4, y: 0.48, r: 0.52 }] as Arch[], belt: 1.14, roof: 1.84, cowl: -0.86 } as const;
function suvRing(z: number, low: number): P2[] {
  const { w, belt, cowl } = SUV, nose = Math.max(0, (-1.85 - z) / 0.5), tail = Math.max(0, (z - 2.0) / 0.35), W = w - 0.1 * nose ** 2 - 0.05 * tail ** 2, high = z < cowl ? 1.04 + 0.1 * (1 - ((cowl - z) / 1.48) ** 2) - 0.13 * Math.max(0, (-2.16 - z) / 0.18) ** 2 : belt, crown = z < cowl ? 0.05 : 0.0;
  return [[W - 0.07, low], [W - 0.012, low + 0.05], [W + 0.022, low + (high - low) * 0.34], [W + 0.03, low + (high - low) * 0.6], [W + 0.012, high - 0.12], [W - 0.014, high - 0.045], [W - 0.05, high - 0.008], [W * 0.7, high + crown * 0.6], [W * 0.35, high + crown], [0, high + crown]];
}
/** How far out the cabin is at a height: it leans in toward the roof. */
const suvCabin = (y: number): number => SUV.w - 0.045 - 0.185 * (Math.max(0, y - SUV.belt) / (SUV.roof - SUV.belt)) ** 1.15;
/** The openings of the side windows, front to back. */
const SUV_WINDOWS: readonly (readonly P2[])[] = [[[-0.62, 1.19], [-0.08, 1.7], [0.3, 1.72], [0.3, 1.19]], [[0.4, 1.19], [0.4, 1.72], [1.12, 1.71], [1.12, 1.19]], [[1.26, 1.19], [1.26, 1.7], [1.82, 1.66], [2.04, 1.24], [2.02, 1.19]]];
function suv(): THREE.BufferGeometry {
  const k = small(), paint = 0x3b4247, trim = 0x191b1d, { w, arches, belt, roof, cowl } = SUV, low = (z: number): number => (z < -1.95 ? 0.44 + (-1.95 - z) * 0.35 : z > 1.95 ? 0.44 + (z - 1.95) * 0.35 : 0.4), side: Side = { ring: (z) => suvRing(z, 0.4) };
  k.paint(paint, 0.32, 0.3).add(shell(sill(-2.36, 2.32, low, arches, [-2.33, -2.28, -2.2, -2.1, -1.98, cowl, cowl + 0.01, 2.1, 2.2, 2.28], 0.24).map(({ z, y }): Cut => ({ z, ring: suvRing(z, y) }))), [0, 0, 0]);
  // The cabin: sides with their windows, roof, screens
  for (const g of flank([[-0.92, belt - 0.01], [-0.14, 1.77], [-0.06, roof - 0.035], [1.86, roof - 0.055], [1.98, 1.72], [2.24, belt - 0.01]], SUV_WINDOWS, 0.06, suvCabin)) k.add(g, [0, 0, 0]);
  const r = (z: number): P2[] => { const e = suvCabin(roof - 0.03), y = roof - 0.02 * Math.max(0, (z - 0.9)) ** 2 - 0.05 * Math.max(0, (0.1 - z) / 0.25) ** 2; return [[e - 0.05, y - 0.05], [e - 0.005, y - 0.035], [e - 0.02, y - 0.01], [e - 0.09, y + 0.012], [e * 0.5, y + 0.035], [0, y + 0.042]]; }; k.add(shell([-0.17, -0.08, 0.1, 0.5, 0.9, 1.4, 1.75, 1.95, 2.0].map((z): Cut => ({ z, ring: r(z) }))), [0, 0, 0]);
  k.paint(GLASS, 0.07, 0.1); for (const i of [1, 2]) for (const g of flank(SUV_WINDOWS[i]!, [], 0, (y) => suvCabin(y) - 0.022)) k.add(g, [0, 0, 0]);
  k.add(sheet([[2.235, belt + 0.02], [2.0, 1.75]], -0.72, 0.72, 0.03, 0.05), [0, 0, 0]);
  k.paint(paint, 0.32, 0.3); for (const s of BOTH) bar(k, [s * 0.82, belt - 0.02, 2.19], [s * 0.7, 1.78, 1.94], 0.14, 0.14);
  // Flat black deck under the windows, dashboard, seats
  k.paint(0x121314, 0.9).round(1.62, 0.05, 3.0, 0.02, [0, belt + 0.002, 0.66]).round(1.56, 0.12, 0.34, 0.05, [0, belt + 0.035, -0.62], undefined, 2); steering(k, 0, 1.2, -0.3); for (const x of [0, -0.5, 0.5]) k.paint(0x2c2d2b, 0.9, 0, WEBBING).round(0.4, 0.46, 0.12, 0.05, [x, 1.28, 0.36], [-0.12, 0, 0], 2).round(0.22, 0.14, 0.09, 0.035, [x, 1.59, 0.41], undefined, 2);
  // Black plastic round the bottom: sills, mudguard lips, both bumpers
  k.paint(trim, 0.78); for (const s of BOTH) { for (const a of arches) k.add(lip(a.r + 0.005, 0.036), [s * (w + 0.008), a.y, a.z], [0, 0, 0], [1.5, 1, 1]).box(0.07, 0.11, 0.05, [s * (w - 0.02), 0.43, a.z - a.r]).box(0.07, 0.11, 0.05, [s * (w - 0.02), 0.43, a.z + a.r]);
    k.round(0.1, 0.13, 1.84, 0.03, [s * (w - 0.005), 0.43, -0.03]).round(0.16, 0.035, 1.66, 0.015, [s * (w + 0.06), 0.34, -0.03]); }
  const bumper = (z: number, face: number): void => { k.add(shell([0, 0.06, 0.16, 0.3].map((d): Cut => { const b = w - 0.03 - 0.06 * (1 - d / 0.3) ** 2; return { z: z + face * d, ring: [[b - 0.1, 0.36], [b - 0.02, 0.4], [b, 0.52], [b - 0.01, 0.66], [b - 0.06, 0.72], [b * 0.5, 0.73], [0, 0.73]] }; }).sort((a, b) => a.z - b.z)), [0, 0, 0]); }; bumper(-2.46, 1); bumper(2.42, -1);
  k.paint(0x7d8386, 0.45, 0.6).round(0.9, 0.05, 0.1, 0.015, [0, 0.41, -2.42]); for (const s of BOTH) k.paint(0xe9e7dc, 0.1).cyl(0.045, 0.045, 0.02, [s * 0.66, 0.58, -2.46], [H, 0, 0], 16).paint(STEEL, 0.35, 0.85).add(new THREE.TorusGeometry(0.04, 0.013, 8, 14), [s * 0.4, 0.46, -2.47], [0, H, 0]);
  // Face: a wide slatted grille between narrow lamps
  k.paint(trim, 0.6, 0.3).round(1.62, 0.25, 0.07, 0.04, [0, 0.89, -2.345], undefined, 2); k.paint(0x3c4144, 0.4, 0.6); for (let i = 0; i < 4; i++) k.round(0.86, 0.02, 0.03, 0.008, [0, 0.815 + i * 0.05, -2.385]);
  for (let i = 0; i < 5; i++) k.box(0.014, 0.18, 0.02, [-0.34 + i * 0.17, 0.89, -2.38]);
  for (const s of BOTH) { k.paint(0xb4babd, 0.14, 0.9).round(0.28, 0.15, 0.03, 0.03, [s * 0.63, 0.9, -2.372]); for (const x of [0.565, 0.69]) k.paint(LAMP, 0.06).ball(0.052, [s * x, 0.905, -2.38], [1, 1, 0.35], undefined, 14);
    k.paint(AMBER, 0.25).round(0.25, 0.022, 0.012, 0.006, [s * 0.63, 0.838, -2.39]); }
  // Doors, bonnet, fuel flap, handles, mirrors
  gap(k, side, [[-0.9, 0.46], [-0.9, 0.9], [-0.84, 1.1]]); gap(k, side, [[0.35, 0.46], [0.35, 1.11]]); gap(k, side, [[1.19, 1.11], [1.17, 0.96], [0.95, 0.9], [0.86, 0.74], [0.84, 0.46]]); gap(k, side, [[-2.1, 0.96], [-1.6, 1.0], [-0.92, 1.04]]); gap(k, side, [[1.5, 1.06], [1.66, 1.06], [1.66, 0.92], [1.5, 0.92], [1.5, 1.06]], 0.0035);
  k.paint(0x0c0d0e, 0.9).rod([-0.84, 1.155, cowl - 0.02], [0.84, 1.155, cowl - 0.02], 0.008, 0.008, 4); k.paint(trim, 0.5, 0.2); for (const s of BOTH) { for (const z of [0.2, 1.02]) k.round(0.03, 0.03, 0.17, 0.012, [s * (w + 0.03), 1.0, z]);
    k.rod([s * 0.86, 1.18, -0.62], [s * 1.02, 1.2, -0.6], 0.018, 0.018, 8).round(0.19, 0.17, 0.1, 0.045, [s * 1.08, 1.25, -0.58], undefined, 2).paint(0x88949a, 0.05, 0.9).box(0.15, 0.125, 0.004, [s * 1.08, 1.25, -0.528]).paint(trim, 0.5, 0.2); }
  for (const s of BOTH) k.round(0.12, 0.014, 0.42, 0.006, [s * 0.44, 1.135, -1.5], [0.06, 0, 0]);
  k.rod([-0.5, 1.165, -0.84], [-0.02, 1.2, -0.79], 0.007, 0.005, 5).rod([0.5, 1.165, -0.84], [0.06, 1.2, -0.79], 0.007, 0.005, 5);
  // Roof rack with a case and a rolled tarpaulin, aerial
  k.paint(BLACK, 0.55, 0.5); for (const s of BOTH) { k.rod([s * 0.62, 1.99, 0.0], [s * 0.62, 1.98, 1.75], 0.016, 0.016, 8); for (const z of [0.1, 0.9, 1.65]) k.rod([s * 0.62, 1.99, z], [s * 0.64, 1.85, z], 0.014, 0.014, 6); } for (let i = 0; i < 7; i++) k.rod([-0.62, 1.945, 0.05 + i * 0.28], [0.62, 1.945, 0.05 + i * 0.28], 0.012, 0.012, 6);
  k.rod([-0.62, 1.99, 0], [0.62, 1.99, 0], 0.016, 0.016, 8).rod([-0.62, 1.98, 1.75], [0.62, 1.98, 1.75], 0.016, 0.016, 8);
  k.paint(0x3f4432, 0.7).round(0.62, 0.2, 0.74, 0.04, [-0.22, 2.055, 1.2], undefined, 2).paint(0x2a2d22, 0.6).round(0.64, 0.03, 0.76, 0.01, [-0.22, 2.08, 1.2]); k.paint(0x5d563f, 0.95, 0, WEBBING).cyl(0.1, 0.1, 0.98, [0.02, 2.05, 0.42], [0, 0, H], 14).paint(0x1d1f1c, 0.8); for (const x of [-0.25, 0.3]) k.cyl(0.103, 0.103, 0.03, [x, 2.05, 0.42], [0, 0, H], 14);
  k.paint(BLACK, 0.6).rod([0.66, 1.84, 1.8], [0.68, 2.5, 2.02], 0.006, 0.002, 5);
  // Tail: upright lamps, a tailgate with a handle, a blank plate, hitch
  for (const s of BOTH) k.paint(trim, 0.5).round(0.15, 0.36, 0.06, 0.03, [s * 0.8, 1.0, 2.295]).paint(RED, 0.18).round(0.11, 0.2, 0.03, 0.02, [s * 0.8, 1.06, 2.32]).paint(AMBER, 0.25).round(0.11, 0.05, 0.03, 0.015, [s * 0.8, 0.92, 2.32]).paint(0xd8d8d0, 0.25).round(0.11, 0.045, 0.03, 0.015, [s * 0.8, 0.86, 2.32]);
  k.paint(0x08090a, 0.9).rod([-0.7, 1.13, 2.322], [-0.7, 0.75, 2.322], 0.005, 0.005, 4).rod([0.7, 1.13, 2.322], [0.7, 0.75, 2.322], 0.005, 0.005, 4); k.paint(trim, 0.5, 0.2).round(0.62, 0.06, 0.03, 0.015, [0, 1.02, 2.33]).round(0.44, 0.13, 0.02, 0.01, [0, 0.89, 2.325]).paint(0xc9c6b8, 0.5).round(0.4, 0.09, 0.02, 0.006, [0, 0.89, 2.333]);
  k.paint(0x141516, 0.9); for (const x of BOTH) for (const a of arches) k.add(new THREE.CylinderGeometry(a.r * 0.985, a.r * 0.985, 0.36, 18, 1, false, -H, Math.PI), [x * 0.72, a.y, a.z], [0, 0, H]);
  k.box(1.1, 0.5, 3.9, [0, 0.66, 0]).paint(BLACK, 0.7, 0.4); for (const z of [-1.46, 1.4]) k.cyl(0.05, 0.05, 1.5, [0, 0.43, z], [0, 0, H], 10).ball(0.13, [0, 0.43, z], [1, 0.9, 1]);
  k.paint(0x5a5f62, 0.5, 0.7).cyl(0.032, 0.032, 0.3, [0.6, 0.4, 2.24], [H, 0, 0], 10);
  return k.build();
}
function suvGlass(): THREE.BufferGeometry { const k = small(); for (const g of flank(SUV_WINDOWS[0]!, [], 0, (y) => suvCabin(y) - 0.022)) k.add(g, [0, 0, 0]);
  k.add(sheet([[-0.88, SUV.belt + 0.02], [-0.5, 1.47], [-0.16, 1.79]], -0.75, 0.75, 0.006, 0.05), [0, 0, 0]); return k.build(); }

// ---- The army truck

const TRUCK = { w: 1.12, floor: 1.12, cabin: [-1.28, -0.36] } as const;
function truck(): THREE.BufferGeometry {
  const k = small(), paint = 0x4a4f35, dark = 0x1e2122, arches: Arch[] = [{ z: -1.95, y: 0.62, r: 0.62 }], low = 0.86, ring = (z: number, y: number): P2[] => { const w = 1.02 - 0.05 * Math.max(0, (-2.5 - z) / 0.25) ** 2, high = z < -1.3 ? 1.5 + (z + 2.75) * 0.06 : 1.62; return [[w, y], [w, y + 0.04], [w, (y + high) / 2], [w - 0.01, high - 0.09], [w - 0.06, high - 0.02], [w * 0.5, high + 0.01], [0, high + 0.012]]; };
  // Bonnet and doors in flat plates, squared mudguards
  k.paint(paint, 0.66, 0.05).add(shell(sill(-2.78, -1.28, () => low, arches, [-2.74], 0.3).map(({ z, y }): Cut => ({ z, ring: ring(z, y).map(([x, h]) => [x * 0.9, h] as const) })), 0.35), [0, 0, 0]);
  for (const s of BOTH) { k.add(sheet([[-2.78, 0.98], [-2.6, 1.2], [-2.42, 1.27], [-1.5, 1.27], [-1.36, 1.16], [-1.2, 0.72]], s > 0 ? 0.8 : -1.18, s > 0 ? 1.18 : -0.8, 0.045, 0, 0.3), [0, 0, 0]).box(0.02, 0.1, 0.96, [s * 1.18, 1.2, -1.97]); }
  const out = (y: number): number => 1.06 - 0.1 * Math.max(0, (y - 1.62) / 0.86), frame: P2[] = [[-1.3, 0.86], [-1.3, 1.6], [-1.06, 2.44], [-0.36, 2.44], [-0.36, 0.86]], win: P2[] = [[-1.16, 1.68], [-0.98, 2.3], [-0.5, 2.3], [-0.5, 1.68]]; for (const g of flank(frame, [win], 0.06, out, 0.3)) k.add(g, [0, 0, 0]);
  k.round(1.96, 0.1, 0.82, 0.04, [0, 2.46, -0.7]).round(1.92, 1.55, 0.07, 0.02, [0, 1.66, -0.37]).box(1.92, 0.5, 0.06, [0, 1.38, -1.28]); for (const s of BOTH) bar(k, [s * 0.98, 1.6, -1.29], [s * 0.94, 2.44, -1.05], 0.07, 0.07);
  bar(k, [0, 1.62, -1.285], [0, 2.44, -1.05], 0.05, 0.05);
  k.paint(0x08090a, 0.9); for (const s of BOTH) { for (const z of [-1.22, -0.44]) k.rod([s * 1.063, 0.92, z], [s * 1.063, 1.6, z], 0.005, 0.005, 4);
    k.rod([s * 1.063, 0.92, -1.22], [s * 1.063, 0.92, -0.44], 0.005, 0.005, 4); } k.paint(dark, 0.5, 0.4); for (const s of BOTH) k.round(0.04, 0.035, 0.16, 0.012, [s * 1.08, 1.46, -0.56]).round(0.22, 0.05, 0.46, 0.015, [s * 1.1, 0.62, -0.84]).round(0.2, 0.05, 0.4, 0.015, [s * 1.12, 0.36, -0.84]).box(0.03, 0.5, 0.04, [s * 1.0, 0.6, -0.64]).box(0.03, 0.5, 0.04, [s * 1.0, 0.6, -1.04]);
  for (let i = 0; i < 3; i++) k.paint(0x3c4130, 0.7).round(0.5, 0.012, 0.05, 0.005, [0, 1.56 + i * 0.006, -2.3 + i * 0.3]);
  for (const s of BOTH) k.paint(0x0c0d0e, 0.9).box(0.012, 0.2, 0.5, [s * 0.925, 1.32, -2.1]); // Engine vents
  // Face: bars in front of a dark grille, lamps in the mudguards, a deep bumper
  k.paint(0x0c0d0e, 0.95).box(1.06, 0.56, 0.04, [0, 1.16, -2.79]); k.paint(paint, 0.66, 0.05); for (let i = 0; i < 9; i++) k.box(0.045, 0.56, 0.05, [-0.48 + i * 0.12, 1.16, -2.81]);
  k.box(1.14, 0.06, 0.06, [0, 1.46, -2.8]).box(1.14, 0.06, 0.06, [0, 0.86, -2.8]); for (const s of BOTH) { k.paint(paint, 0.66, 0.05).round(0.32, 0.3, 0.12, 0.04, [s * 0.92, 1.08, -2.74]); lamp(k, s * 0.92, 1.1, -2.82, 0.1); k.paint(AMBER, 0.3).round(0.12, 0.05, 0.05, 0.015, [s * 0.98, 1.27, -2.6]); }
  k.paint(dark, 0.65, 0.4).round(2.28, 0.28, 0.16, 0.03, [0, 0.7, -2.94]).box(1.9, 0.08, 0.2, [0, 0.53, -2.88]); for (const s of BOTH) k.paint(STEEL, 0.35, 0.85).add(new THREE.TorusGeometry(0.065, 0.02, 8, 16), [s * 0.6, 0.68, -3.05], [0, H, 0]).paint(dark, 0.65, 0.4);
  for (const s of BOTH) k.rod([s * 1.0, 2.0, -1.2], [s * 1.26, 2.04, -1.28], 0.014, 0.014, 6).round(0.2, 0.36, 0.06, 0.025, [s * 1.34, 1.98, -1.29]).paint(0x88949a, 0.05, 0.9).box(0.16, 0.31, 0.004, [s * 1.34, 1.98, -1.257]).paint(dark, 0.65, 0.4); // Mirrors
  k.paint(0x2a2c2d, 0.5, 0.6).cyl(0.07, 0.07, 1.35, [1.1, 1.62, -0.3], undefined, 14).cyl(0.1, 0.1, 0.7, [1.1, 1.5, -0.3], undefined, 14).cyl(0.06, 0.07, 0.2, [1.1, 2.36, -0.27], [0.35, 0, 0], 12); // Exhaust beside the cabin
  // Inside the cabin
  k.paint(0x1d1f21, 0.85).round(1.86, 0.2, 0.26, 0.05, [0, 1.6, -1.14], undefined, 2).box(1.9, 0.06, 0.86, [0, 1.06, -0.8]); steering(k, 0, 1.84, -0.92, 0.2); for (const x of [0, -0.58, 0.58]) bucket(k, x, 1.28, -0.66, 0x35352a, 0.46);
  // Frame, tanks, axles, mud flaps
  k.paint(dark, 0.7, 0.3); for (const x of [-0.42, 0.42]) k.box(0.1, 0.2, 5.5, [x, 0.84, 0.02]);
  for (const z of [-1.95, 1.0, 2.1]) k.cyl(0.08, 0.08, 1.8, [0, 0.52, z], [0, 0, H], 10).ball(0.2, [0.05, 0.52, z], [1, 0.95, 1]);
  for (const s of BOTH) { k.paint(0x3a3e30, 0.55, 0.3).cyl(0.24, 0.24, 0.62, [s * 0.86, 0.72, 0.05], [H, 0, 0], 20).paint(dark, 0.6, 0.4); for (const z of [-0.12, 0.22]) k.cyl(0.246, 0.246, 0.03, [s * 0.86, 0.72, z], [H, 0, 0], 20);
  k.paint(0x101112, 0.95).box(0.34, 0.5, 0.015, [s * 0.98, 0.6, 2.72]); }
  // The bed: floor, stakes and boards, a tail-board
  const wood = 0x53573c; k.paint(wood, 0.8).box(2.26, 0.1, 3.12, [0, TRUCK.floor, 1.3]); for (const s of BOTH) { for (let i = 0; i < 4; i++) k.round(0.04, 0.12, 3.08, 0.01, [s * 1.11, 1.25 + i * 0.145, 1.3]);
    for (let i = 0; i < 5; i++) k.paint(0x42462f, 0.7).box(0.05, 0.64, 0.07, [s * 1.14, 1.46, -0.18 + i * 0.74]).paint(wood, 0.8); } for (let i = 0; i < 4; i++) k.round(2.2, 0.12, 0.04, 0.01, [0, 1.25 + i * 0.145, 2.84]);
  k.box(2.2, 0.62, 0.05, [0, 1.47, -0.24]); k.paint(dark, 0.5, 0.5); for (const s of BOTH) k.rod([s * 1.05, 1.78, 2.86], [s * 1.05, 1.2, 2.88], 0.012, 0.012, 6);
  // Canvas over hoops, sagging a little between them, open at the back
  const cover = (z: number, sag: number): P2[] => [[1.12, 1.62], [1.125 - sag * 0.4, 1.9], [1.1 - sag * 0.5, 2.3], [1.02 - sag * 0.3, 2.56], [0.84, 2.72 - sag * 0.5], [0.5, 2.83 - sag * 0.8], [0, 2.88 - sag]], spans: Cut[] = []; for (let i = 0; i <= 16; i++) { const z = -0.22 + (i / 16) * 3.06; spans.push({ z, ring: cover(z, 0.05 * Math.sin(((i % 4) / 4) * Math.PI)) }); } k.paint(0x5a5a3e, 0.95, 0, 1).add(shell(spans.slice(0, -1), 0.8), [0, 0, 0]);
  k.paint(0x0a0b0a, 0.98).add(shell([{ z: 2.64, ring: cover(0, 0).map(([x, y]) => [x * 0.93, 1.62 + (y - 1.62) * 0.9] as const) }, { z: 2.645, ring: cover(0, 0).map(([x, y]) => [x * 0.93, 1.62 + (y - 1.62) * 0.9] as const) }]), [0, 0, 0]); // The dark inside, seen from behind
  k.paint(0x4c4c34, 0.95, 0, 1); for (const s of BOTH) k.round(0.1, 1.0, 0.1, 0.04, [s * 1.02, 2.12, 2.68], undefined, 2);
  k.paint(0x2c2e22, 0.9); for (const s of BOTH) for (let i = 0; i < 9; i++) k.rod([s * 1.13, 1.68, -0.1 + i * 0.34], [s * 1.14, 1.5, -0.1 + i * 0.34], 0.007, 0.007, 4);
  for (const s of BOTH) k.paint(dark, 0.6).round(0.3, 0.16, 0.06, 0.02, [s * 0.95, 0.98, 2.87]).paint(RED, 0.22).round(0.14, 0.1, 0.02, 0.015, [s * 0.95, 0.98, 2.902]).paint(AMBER, 0.28).round(0.07, 0.1, 0.02, 0.015, [s * 1.055, 0.98, 2.902]);
  k.paint(dark, 0.6, 0.5).box(1.5, 0.14, 0.1, [0, 0.74, 2.8]).paint(STEEL, 0.4, 0.8).round(0.12, 0.12, 0.16, 0.03, [0, 0.74, 2.9]);
  k.paint(BLACK, 0.6).rod([-0.98, 1.6, -1.34], [-1.02, 3.3, -1.2], 0.008, 0.002, 5); return k.build();
}
function truckGlass(): THREE.BufferGeometry { const k = small(), out = (y: number): number => 1.03 - 0.1 * Math.max(0, (y - 1.62) / 0.86); for (const g of flank([[-1.16, 1.68], [-0.98, 2.3], [-0.5, 2.3], [-0.5, 1.68]], [], 0, out, 0.3)) k.add(g, [0, 0, 0]);
  for (const s of BOTH) k.add(sheet([[-1.27, 1.64], [-1.06, 2.42]], s > 0 ? 0.03 : -0.95, s > 0 ? 0.95 : -0.03, 0.006), [0, 0, 0]);
return k.build(); }

// ---- The quad bike

function quad(): THREE.BufferGeometry {
  const k = small(), paint = 0x5f6044, dark = 0x1c1e20;
  // Frame and engine
  k.paint(dark, 0.6, 0.5); for (const x of [-0.16, 0.16]) k.rod([x, 0.34, -0.7], [x, 0.34, 0.62], 0.022, 0.022).rod([x, 0.34, -0.5], [x, 0.74, -0.34], 0.02, 0.02).rod([x, 0.34, 0.5], [x, 0.74, 0.38], 0.02, 0.02).rod([x, 0.74, -0.34], [x, 0.76, 0.6], 0.02, 0.02);
  k.paint(0x4a4e51, 0.5, 0.7).round(0.28, 0.24, 0.4, 0.05, [0, 0.46, 0.0], undefined, 2).cyl(0.1, 0.1, 0.3, [0, 0.62, -0.06], [-0.3, 0, 0], 16); for (let i = 0; i < 6; i++) k.cyl(0.125, 0.125, 0.008, [0, 0.54 + i * 0.03, -0.035 - i * 0.0095], [-0.3, 0, 0], 16);
  k.cyl(0.11, 0.11, 0.34, [0, 0.44, 0.06], [0, 0, H], 18);
  k.paint(0x5d6265, 0.4, 0.8).rod([0.16, 0.6, -0.1], [0.22, 0.44, 0.16], 0.02, 0.02, 10).rod([0.22, 0.44, 0.16], [0.22, 0.58, 0.5], 0.02, 0.024, 10).rod([0.22, 0.58, 0.48], [0.2, 0.62, 0.96], 0.055, 0.05, 14).paint(BLACK, 0.8).cyl(0.022, 0.022, 0.03, [0.2, 0.622, 0.97], [H, 0, 0], 10);
  // Plastics: a pointed nose, mudguards that flow from it into the foot wells, tank cover
  k.paint(paint, 0.5, 0.05).add(shell([[-0.95, 0.1, 0.62, 0.76], [-0.9, 0.17, 0.58, 0.82], [-0.72, 0.21, 0.58, 0.9], [-0.46, 0.2, 0.62, 0.97], [-0.24, 0.17, 0.66, 0.98], [0.0, 0.15, 0.7, 0.94], [0.1, 0.13, 0.74, 0.9]].map(([z, w, lo, hi]): Cut => ({ z: z!, ring: [[w! * 0.8, lo!], [w!, lo! + 0.05], [w! * 0.96, (lo! + hi!) / 2], [w! * 0.8, hi! - 0.04], [w! * 0.45, hi!], [0, hi! + 0.012]] }))), [0, 0, 0]);
  for (const s of BOTH) { const a = s > 0 ? 0.15 : -0.62, b = s > 0 ? 0.62 : -0.15; k.add(sheet([[-1.0, 0.64], [-0.92, 0.74], [-0.76, 0.81], [-0.56, 0.83], [-0.36, 0.77], [-0.24, 0.62], [-0.18, 0.44]], a, b, 0.022, 0.035), [0, 0, 0]).add(sheet([[0.18, 0.44], [0.24, 0.64], [0.36, 0.79], [0.56, 0.85], [0.78, 0.83], [0.95, 0.76], [1.0, 0.7]], a, b, 0.022, 0.035), [0, 0, 0]); k.paint(dark, 0.85).round(0.25, 0.03, 0.44, 0.012, [s * 0.36, 0.36, 0]).box(0.02, 0.1, 0.02, [s * 0.48, 0.41, -0.06]); for (let i = 0; i < 4; i++) k.box(0.2, 0.012, 0.02, [s * 0.36, 0.38, -0.15 + i * 0.1]);
    k.paint(paint, 0.5, 0.05); }
  k.paint(0x141516, 0.9).add(sheet([[-0.02, 0.91], [0.08, 0.93], [0.3, 0.9], [0.52, 0.91], [0.72, 0.97], [0.8, 0.96]], -0.15, 0.15, 0.11, 0.03), [0, 0, 0]);
  // Racks with a bag and a can, bull bar, winch
  k.paint(BLACK, 0.5, 0.6); const rack = (z0: number, z1: number, w: number): void => { for (const s of BOTH) k.rod([s * w, 0.95, z0], [s * w, 0.95, z1], 0.013, 0.013, 8).rod([s * w * 0.8, 0.95, (z0 + z1) / 2], [s * w * 0.55, 0.78, (z0 + z1) / 2], 0.011, 0.011, 6);
    const n = 5; for (let i = 0; i <= n; i++) k.rod([-w, 0.95, z0 + ((z1 - z0) * i) / n], [w, 0.95, z0 + ((z1 - z0) * i) / n], i % n ? 0.008 : 0.013, i % n ? 0.008 : 0.013, 6); }; rack(-0.92, -0.5, 0.36); rack(0.62, 1.02, 0.38);
  k.paint(0x4d4a36, 0.95, 0, WEBBING).round(0.42, 0.18, 0.28, 0.07, [-0.06, 1.05, 0.82], undefined, 2).paint(0x26271f, 0.8).box(0.44, 0.19, 0.03, [-0.06, 1.051, 0.75]).box(0.44, 0.19, 0.03, [-0.06, 1.051, 0.89]); k.paint(0x4d4a36, 0.95, 0, WEBBING).cyl(0.075, 0.075, 0.5, [0, 1.03, -0.7], [0, 0, H], 14);
  k.paint(BLACK, 0.5, 0.6); for (const s of BOTH) k.rod([s * 0.2, 0.36, -0.94], [s * 0.24, 0.6, -1.04], 0.018, 0.018).rod([s * 0.24, 0.6, -1.04], [s * 0.18, 0.82, -0.98], 0.016, 0.016);
  k.rod([-0.3, 0.6, -1.04], [0.3, 0.6, -1.04], 0.018, 0.018, 10).rod([-0.2, 0.36, -0.94], [0.2, 0.36, -0.94], 0.018, 0.018, 10).paint(STEEL, 0.4, 0.8).cyl(0.04, 0.04, 0.16, [0, 0.47, -1.0], [0, 0, H], 12);
  for (const s of BOTH) k.paint(0xb4babd, 0.14, 0.9).round(0.13, 0.07, 0.03, 0.02, [s * 0.11, 0.74, -0.945], [0, s * 0.3, 0]).paint(LAMP, 0.07).round(0.11, 0.052, 0.03, 0.018, [s * 0.11, 0.74, -0.953], [0, s * 0.3, 0]);
  k.paint(RED, 0.25).round(0.22, 0.04, 0.03, 0.012, [0, 0.8, 0.95]);
  // Arms and springs to each wheel
  for (const z of [-0.6, 0.58]) for (const s of BOTH) { k.paint(dark, 0.5, 0.6).rod([s * 0.14, 0.36, z - 0.1], [s * 0.36, 0.3, z], 0.014, 0.014, 6).rod([s * 0.14, 0.36, z + 0.1], [s * 0.36, 0.3, z], 0.014, 0.014, 6).rod([s * 0.16, 0.72, z * 0.9], [s * 0.3, 0.34, z], 0.014, 0.014, 6).paint(0xa33a22, 0.4, 0.3); for (let i = 0; i < 6; i++) { const t = 0.15 + i * 0.12; k.add(new THREE.TorusGeometry(0.036, 0.007, 5, 12), [s * (0.16 + 0.14 * t), 0.72 - 0.38 * t, z * 0.9 + z * 0.1 * t], [H, 0, s * 0.35]); } }
  return k.build();
}
function quadBars(): THREE.BufferGeometry {
  const k = small(); k.paint(0x1b1d1f, 0.45, 0.6).rod([0, -0.3, -0.1], [0, 0.03, 0], 0.022, 0.02).rod([-0.1, 0.05, 0], [0.1, 0.05, 0], 0.014, 0.014); for (const s of BOTH) k.rod([s * 0.1, 0.05, 0], [s * 0.24, 0.12, 0.05], 0.013, 0.013).rod([s * 0.24, 0.12, 0.05], [s * 0.4, 0.11, 0.14], 0.013, 0.013);
  k.paint(0x0f1011, 0.95); for (const s of BOTH) k.rod([s * 0.29, 0.117, 0.078], [s * 0.41, 0.11, 0.145], 0.019, 0.019, 10).rod([s * 0.27, 0.11, 0.03], [s * 0.38, 0.105, 0.06], 0.006, 0.006, 5);
  k.paint(0x26292b, 0.4).round(0.14, 0.06, 0.1, 0.025, [0, 0.085, -0.02], [0.3, 0, 0], 3).paint(0x7f9aa0, 0.1).cyl(0.03, 0.03, 0.006, [0, 0.12, 0.0], [0.4, 0, 0], 16); return k.build();
}

// ---- The dirt bike

function bike(): THREE.BufferGeometry {
  const k = small(), paint = 0x6e6346, dark = 0x1b1d1f, steel = 0x5e6467;
  k.paint(steel, 0.45, 0.6).rod([0, 0.98, -0.42], [0, 0.66, -0.3], 0.026, 0.026, 10); for (const s of BOTH) k.rod([0, 0.94, -0.4], [s * 0.1, 0.82, 0.14], 0.019, 0.019).rod([s * 0.1, 0.82, 0.14], [s * 0.1, 0.42, 0.2], 0.019, 0.019).rod([0, 0.68, -0.31], [s * 0.1, 0.34, -0.2], 0.018, 0.018).rod([s * 0.1, 0.34, -0.2], [s * 0.1, 0.34, 0.18], 0.018, 0.018).rod([s * 0.08, 0.82, 0.14], [s * 0.07, 0.9, 0.72], 0.014, 0.014).rod([s * 0.09, 0.56, 0.2], [s * 0.07, 0.86, 0.6], 0.011, 0.011); // Frame
  k.paint(0x4a4e51, 0.5, 0.7).round(0.2, 0.22, 0.3, 0.05, [0, 0.45, 0.02], undefined, 2).cyl(0.085, 0.085, 0.24, [0, 0.64, -0.06], [-0.22, 0, 0], 14).cyl(0.1, 0.1, 0.24, [0, 0.44, 0.06], [0, 0, H], 18); for (let i = 0; i < 6; i++) k.cyl(0.105, 0.105, 0.007, [0, 0.57 + i * 0.03, -0.045 - i * 0.0067], [-0.22, 0, 0], 14);
  k.paint(0x777d80, 0.35, 0.85).rod([0.02, 0.68, -0.14], [0.1, 0.46, -0.27], 0.02, 0.02, 10).rod([0.1, 0.46, -0.27], [0.15, 0.4, 0.02], 0.02, 0.02, 10).rod([0.15, 0.4, 0.02], [0.14, 0.68, 0.36], 0.02, 0.022, 10).rod([0.14, 0.68, 0.36], [0.16, 0.76, 0.9], 0.045, 0.05, 14).paint(BLACK, 0.8).cyl(0.02, 0.02, 0.03, [0.16, 0.762, 0.915], [H, 0, 0], 10);
  for (const s of BOTH) k.paint(steel, 0.4, 0.6).rod([s * 0.1, 0.42, 0.2], [s * 0.08, 0.33, 0.7], 0.026, 0.018, 10).round(0.03, 0.05, 0.08, 0.01, [s * 0.08, 0.33, 0.71]);
  k.paint(0xa33a22, 0.4, 0.3); for (let i = 0; i < 7; i++) k.add(new THREE.TorusGeometry(0.036, 0.008, 5, 12), [0, 0.46 + i * 0.045, 0.3 - i * 0.008], [H, 0, 0]);
  k.paint(steel, 0.4, 0.8).rod([0, 0.4, 0.31], [0, 0.82, 0.24], 0.014, 0.014, 8);
  // Plastics: tank and shrouds, a long flat seat, tail and side panels, guards
  k.paint(paint, 0.42, 0.05).add(shell([[-0.44, 0.07, 0.86, 0.96], [-0.36, 0.13, 0.78, 1.0], [-0.2, 0.15, 0.74, 1.02], [0.0, 0.12, 0.76, 0.98], [0.14, 0.08, 0.8, 0.92]].map(([z, w, lo, hi]): Cut => ({ z: z!, ring: [[w! * 0.5, lo!], [w! * 0.92, lo! + 0.03], [w!, (lo! + hi!) / 2], [w! * 0.85, hi! - 0.03], [w! * 0.4, hi!], [0, hi! + 0.006]] }))), [0, 0, 0]);
  for (const s of BOTH) { k.add(sheet([[-0.52, 0.94], [-0.4, 0.84], [-0.28, 0.66], [-0.2, 0.52]], s * 0.13, s * 0.155, 0.16, 0), [0, 0, 0]); } for (const g of flank([[0.16, 0.72], [0.2, 0.88], [0.86, 0.98], [0.66, 0.84], [0.36, 0.7]], [], 0.015, (y) => 0.115 - (y - 0.7) * 0.1)) k.add(g, [0, 0, 0]);
  k.add(sheet([[0.52, 0.9], [0.78, 0.97], [1.02, 0.99], [1.12, 0.97]], -0.085, 0.085, 0.014, 0.02), [0, 0, 0]); k.paint(0x121314, 0.9).add(sheet([[-0.16, 1.035], [-0.02, 1.0], [0.22, 0.955], [0.5, 0.965], [0.72, 0.99]], -0.085, 0.085, 0.08, 0.02), [0, 0, 0]);
  k.paint(0xd9d6c8, 0.55); for (const g of flank([[0.24, 0.76], [0.28, 0.87], [0.6, 0.92], [0.48, 0.8]], [], 0.004, (y) => 0.121 - (y - 0.7) * 0.1)) k.add(g, [0, 0, 0]);
  k.paint(RED, 0.25).round(0.07, 0.03, 0.02, 0.008, [0, 0.93, 0.915], [0.3, 0, 0]);
  // Pegs, stand, chain
  k.paint(dark, 0.6, 0.5); for (const s of BOTH) k.box(0.1, 0.018, 0.05, [s * 0.19, 0.38, 0.12]);
  k.rod([-0.1, 0.35, 0.1], [-0.13, 0.33, -0.16], 0.01, 0.01, 6); k.paint(0x35302a, 0.6, 0.6).box(0.012, 0.014, 0.52, [-0.07, 0.43, 0.42], [0.1, 0, 0]).box(0.012, 0.014, 0.52, [-0.07, 0.31, 0.42], [-0.05, 0, 0]).cyl(0.1, 0.1, 0.008, [-0.07, 0.34, 0.7], [0, 0, H], 20);
  return k.build();
}
/** Everything that turns with the front wheel: fork, mudguard, number board with its lamp, handlebar. Its origin is at the top of the steering head. */
function fork(): THREE.BufferGeometry {
  const k = small(), paint = 0x6e6346; for (const s of BOTH) k.paint(0xb08a3c, 0.3, 0.8).rod([s * 0.085, 0.02, 0.0], [s * 0.085, -0.34, -0.155], 0.024, 0.024, 12).paint(0x8f9599, 0.25, 0.9).rod([s * 0.085, -0.34, -0.155], [s * 0.085, -0.68, -0.3], 0.018, 0.018, 12).paint(0x1b1d1f, 0.6).add(sheet([[-0.22, -0.34], [-0.34, -0.66]], s > 0 ? 0.065 : -0.11, s > 0 ? 0.11 : -0.065, 0.012), [0, 0, 0]);
  k.paint(0x2c2f32, 0.5, 0.6).round(0.24, 0.035, 0.09, 0.012, [0, 0.0, -0.005]).round(0.24, 0.035, 0.09, 0.012, [0, -0.17, -0.08]); k.paint(paint, 0.42, 0.05).add(sheet([[-0.86, -0.3], [-0.7, -0.24], [-0.46, -0.21], [-0.2, -0.24], [-0.02, -0.33]], -0.07, 0.07, 0.012, 0.03), [0, 0, 0]);
  k.paint(0xd9d6c8, 0.55).add(sheet([[-0.17, 0.05], [-0.22, -0.18]], 0.1, -0.1, 0.02, 0.02), [0, 0, 0]).paint(0xb4babd, 0.14, 0.9).round(0.13, 0.075, 0.03, 0.02, [0, -0.13, -0.235], [0.2, 0, 0]).paint(LAMP, 0.07).round(0.11, 0.055, 0.03, 0.02, [0, -0.13, -0.243], [0.2, 0, 0]);
  k.paint(0x1b1d1f, 0.45, 0.6).rod([-0.08, 0.1, -0.01], [0.08, 0.1, -0.01], 0.014, 0.014); for (const s of BOTH) k.rod([s * 0.05, 0.0, 0.0], [s * 0.05, 0.1, -0.01], 0.014, 0.014, 6).rod([s * 0.08, 0.1, -0.01], [s * 0.2, 0.17, 0.02], 0.012, 0.012).rod([s * 0.2, 0.17, 0.02], [s * 0.4, 0.185, 0.1], 0.012, 0.012);
  k.cyl(0.02, 0.02, 0.2, [0, 0.15, 0.0], [0, 0, H], 10); k.paint(0x0f1011, 0.95); for (const s of BOTH) k.rod([s * 0.28, 0.177, 0.052], [s * 0.41, 0.186, 0.104], 0.018, 0.018, 10).rod([s * 0.24, 0.165, -0.02], [s * 0.37, 0.17, 0.03], 0.006, 0.006, 5);
  return k.build();
}

/** How a driver is drawn: as high as the seat asks for, and turned with the vehicle, so that only the head and chest follow a look to the side. Whoever aims turns all the way. */
export function driving(e: EntitySample, kind: number, heading: number): EntitySample {
  const turned = wrapAngle(e.yaw - heading); return { ...e, eye: e.eye - chassisOf(kind).seat.lift, yaw: flagged(e.flags, FL.ads) ? e.yaw : heading + Math.max(-NECK, Math.min(NECK, turned)) };
}
/** What one kind of vehicle is made of. `bars` turn with the wheel, about a point; `glass` is seen through. */
export interface Model { body: THREE.BufferGeometry; glass: THREE.BufferGeometry | null; bars: { g: THREE.BufferGeometry; at: V } | null }
export const MODELS: Readonly<Record<number, () => Model>> = {
  [RIDE.atv]: () => ({ body: quad(), glass: null, bars: { g: quadBars(), at: [0, 1.04, -0.32] } }), [RIDE.car]: () => ({ body: scout(), glass: scoutGlass(), bars: null }), [RIDE.suv]: () => ({ body: suv(), glass: suvGlass(), bars: null }),
  [RIDE.truck]: () => ({ body: truck(), glass: truckGlass(), bars: null }), [RIDE.bike]: () => ({ body: bike(), glass: null, bars: { g: fork(), at: [0, 1.0, -0.43] } }),
};
