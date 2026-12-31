import * as THREE from "three";
import { RIDE } from "@winkit/shared";
import { Kit } from "./kit";

/* The two loud ones: a hot rod and a monster truck. And how every kind of vehicle stands on its wheels. */

const H = Math.PI / 2;
const ring = (radius: number, thick: number): THREE.BufferGeometry => new THREE.TorusGeometry(radius, thick, 8, 24);
const tooth = (): THREE.BufferGeometry => new THREE.ConeGeometry(0.07, 0.16, 4);
/** Metres. `front` and `back` are where the axles are, `flame` where the exhausts end, `rise` how far the nose lifts the middle, `lift` how much higher the driver sits than in the scout car. */
export interface Chassis { wheels: readonly { x: number; z: number; radius: number; shape: "atv" | "car" | "slick" | "giant"; steers: boolean }[]; flame: { x: readonly number[]; y: number; z: number }; rise: number; lift: number; pitch: number }
const pair = (x: number, z: number, radius: number, shape: Chassis["wheels"][number]["shape"], steers: boolean): Chassis["wheels"] => [-x, x].map((at) => ({ x: at, z, radius, shape, steers }));
const CAR: Chassis = { wheels: [...pair(0.72, -1.1, 0.4, "car", true), ...pair(0.72, 1.08, 0.4, "car", false)], flame: { x: [-0.45, 0.45], y: 0.45, z: 1.6 }, rise: 1.08, lift: 0, pitch: 0.8 };
export const CHASSIS: Readonly<Record<number, Chassis>> = {
  [RIDE.atv]: { wheels: [...pair(0.42, -0.56, 0.3, "atv", true), ...pair(0.42, 0.55, 0.3, "atv", false)], flame: { x: [0], y: 0.5, z: 0.85 }, rise: 0.55, lift: 0, pitch: 1.15 },
  [RIDE.car]: CAR,
  [RIDE.hotrod]: { wheels: [...pair(0.74, -1.45, 0.32, "atv", true), ...pair(0.78, 1.0, 0.48, "slick", false)], flame: { x: [-0.5, 0.5], y: 0.5, z: 1.7 }, rise: 1, lift: -0.06, pitch: 1.05 },
  [RIDE.monster]: { wheels: [...pair(1.0, -1.25, 0.74, "giant", true), ...pair(1.0, 1.2, 0.74, "giant", false)], flame: { x: [-0.62, 0.62], y: 2.1, z: 0.75 }, rise: 1.2, lift: 0.86, pitch: 0.55 },
};
export const chassisOf = (kind: number): Chassis => CHASSIS[kind] ?? CAR;

/** Red with flames down its nose, the engine in the open, and pipes along both sides. */
export function hotrodBody(): THREE.BufferGeometry {
  const k = new Kit(), red = 0xc4201c, fire = 0xffa21f, black = 0x15171a, chrome = 0xc9ced2;
  k.paint(black, 0.7, 0.4); for (const x of [-0.36, 0.36]) k.box(0.08, 0.1, 3.3, [x, 0.38, -0.05]); k.cyl(0.04, 0.04, 1.44, [0, 0.33, -1.45], [0, 0, H], 10).cyl(0.06, 0.06, 1.5, [0, 0.48, 1.0], [0, 0, H], 10);
  // Nose, tub and round tail
  k.paint(red, 0.18, 0.35).round(0.62, 0.36, 0.72, 0.1, [0, 0.66, -1.45], [0.04, 0, 0], 4).round(1.16, 0.46, 1.36, 0.12, [0, 0.72, 0.28], undefined, 4).round(1.0, 0.4, 0.66, 0.16, [0, 0.76, 1.24], [-0.16, 0, 0], 4);
  k.paint(0x1c1a1a, 0.9).round(0.86, 0.1, 0.9, 0.04, [0, 0.93, 0.16]); // The hole one sits in
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) k.paint(i % 2 ? fire : 0xffd23f, 0.3).round(0.012, 0.07 - i * 0.008, 0.42 - i * 0.07, 0.005, [s * 0.585, 0.62 + i * 0.07, -0.18 + i * 0.05], [0.12 - i * 0.08, 0, 0]).round(0.012, 0.05, 0.44 - i * 0.08, 0.005, [s * 0.316, 0.56 + i * 0.06, -1.42 + i * 0.03], [0.1, 0, 0]);
  // Engine: block, blower, scoop and eight pipes
  k.paint(0x3b3f43, 0.45, 0.7).round(0.5, 0.36, 0.62, 0.04, [0, 0.66, -0.76]); k.paint(chrome, 0.18, 0.95).round(0.3, 0.17, 0.5, 0.05, [0, 0.94, -0.76]).round(0.34, 0.15, 0.24, 0.04, [0, 1.09, -0.82]); k.paint(black, 0.9).box(0.28, 0.09, 0.02, [0, 1.1, -0.945]);
  k.paint(chrome, 0.18, 0.95); for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) k.rod([s * 0.24, 0.72, -1.0 + i * 0.16], [s * 0.6, 0.5, -0.82 + i * 0.16], 0.03, 0.03, 8); k.rod([s * 0.62, 0.48, -0.86], [s * 0.6, 0.48, 1.6], 0.055, 0.06, 12); }
  k.paint(chrome, 0.2, 0.9); for (let i = 0; i < 6; i++) k.box(0.03, 0.3, 0.02, [-0.2 + i * 0.08, 0.66, -1.82]); k.cyl(0.028, 0.028, 1.1, [0, 0.46, -1.9], [0, 0, H], 10).cyl(0.03, 0.03, 1.2, [0, 0.56, 1.66], [0, 0, H], 10);
  for (const s of [-1, 1]) { k.paint(chrome, 0.2, 0.9).ball(0.11, [s * 0.44, 0.72, -1.66]).paint(0xfff4cf, 0.1).cyl(0.085, 0.085, 0.02, [s * 0.44, 0.72, -1.768], [H, 0, 0], 18).paint(0xb01812, 0.2).cyl(0.05, 0.05, 0.03, [s * 0.34, 0.76, 1.575], [H, 0, 0], 14); k.paint(red, 0.18, 0.35).round(0.36, 0.05, 1.05, 0.024, [s * 0.78, 1.02, 1.0], undefined, 3); }
  // Windscreen, seat, wheel and a fin
  k.paint(chrome, 0.2, 0.9).rod([-0.5, 0.94, -0.42], [-0.44, 1.24, -0.26], 0.016, 0.016).rod([0.5, 0.94, -0.42], [0.44, 1.24, -0.26], 0.016, 0.016).rod([-0.44, 1.24, -0.26], [0.44, 1.24, -0.26], 0.016, 0.016);
  k.paint(0xe9dfc6, 0.8).round(0.6, 0.12, 0.42, 0.05, [0, 0.66, 0.2], undefined, 3).round(0.7, 0.48, 0.11, 0.05, [0, 1.0, 0.5], [-0.12, 0, 0], 3); k.paint(black, 0.7).add(ring(0.16, 0.014), [0, 1.04, -0.12], [-0.5, 0, 0]).rod([0, 1.04, -0.12], [0, 0.9, -0.36], 0.016, 0.02);
  k.paint(fire, 0.3).round(1.3, 0.035, 0.3, 0.015, [0, 1.32, 1.42], [0.14, 0, 0], 3).paint(black, 0.5, 0.5).rod([-0.4, 0.9, 1.34], [-0.4, 1.31, 1.42], 0.018, 0.018).rod([0.4, 0.9, 1.34], [0.4, 1.31, 1.42], 0.018, 0.018); return k.build();
}
/** A pick-up truck on springs that are much too long, purple and green. */
export function monsterBody(): THREE.BufferGeometry {
  const k = new Kit(), paint = 0x6a2fb5, slime = 0x9be22d, black = 0x15171a, steel = 0x7d8488;
  k.paint(black, 0.6, 0.5); for (const x of [-0.46, 0.46]) k.box(0.12, 0.14, 3.3, [x, 1.12, 0]); for (const z of [-1.25, 1.2]) k.cyl(0.085, 0.085, 1.8, [0, 0.74, z], [0, 0, H], 12).ball(0.19, [0, 0.74, z]);
  for (const x of [-0.6, 0.6]) for (const z of [-1.25, 1.2]) { k.paint(slime, 0.35, 0.2); for (let i = 0; i < 5; i++) k.add(ring(0.085, 0.016), [x, 0.84 + i * 0.075, z], [H, 0, 0]); k.paint(steel, 0.3, 0.85).cyl(0.035, 0.035, 0.5, [x, 1.0, z], undefined, 10).rod([x * 0.8, 1.14, z * 0.35], [x, 0.76, z], 0.035, 0.035); }
  // Bonnet, cabin sides, bed
  k.paint(paint, 0.25, 0.3).round(1.5, 0.44, 1.1, 0.1, [0, 1.46, -1.15], [0.03, 0, 0], 4).round(1.6, 0.16, 3.2, 0.05, [0, 1.24, 0.05], undefined, 3); for (const s of [-1, 1]) { k.round(0.08, 0.42, 1.06, 0.03, [s * 0.78, 1.5, -0.04], undefined, 3).round(0.1, 0.46, 1.2, 0.03, [s * 0.76, 1.52, 1.1], undefined, 3); for (const z of [-1.25, 1.2]) k.round(0.36, 0.07, 1.36, 0.03, [s * 0.98, 1.6, z], undefined, 3); }
  k.round(1.5, 0.46, 0.09, 0.03, [0, 1.52, 1.68], undefined, 3).round(1.5, 0.5, 0.09, 0.03, [0, 1.52, 0.62], undefined, 3).round(1.46, 0.14, 0.24, 0.05, [0, 1.76, -0.55], undefined, 3);
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) k.paint(slime, 0.35).round(0.012, 0.08, 0.6 - i * 0.1, 0.005, [s * (i < 2 ? 0.826 : 0.817), 1.36 + i * 0.08, (i < 2 ? -0.1 : 1.0) + i * 0.06], [0.4, 0, 0]);
  k.paint(black, 0.9); for (let i = 0; i < 6; i++) k.box(1.1, 0.025, 0.03, [0, 1.32 + i * 0.05, -1.71]); k.paint(0xf4f4ee, 0.4); for (let i = 0; i < 6; i++) k.add(tooth(), [-0.4 + i * 0.16, 1.27, -1.74], [Math.PI, 0, 0]); // It grins
  for (const s of [-1, 1]) k.paint(0xfff4cf, 0.1).cyl(0.12, 0.12, 0.04, [s * 0.56, 1.53, -1.7], [H, 0, 0], 20).paint(0xb01812, 0.2).round(0.12, 0.2, 0.02, 0.01, [s * 0.64, 1.56, 1.735]);
  // Cage with a row of lamps, chimneys behind the cabin, seat and wheel
  k.paint(black, 0.45, 0.6); for (const s of [-1, 1]) k.rod([s * 0.7, 1.78, -0.6], [s * 0.6, 2.62, -0.28], 0.035, 0.035).rod([s * 0.6, 2.62, -0.28], [s * 0.6, 2.62, 0.5], 0.035, 0.035).rod([s * 0.6, 2.62, 0.5], [s * 0.7, 1.7, 0.66], 0.035, 0.035); for (const z of [-0.28, 0.5]) k.rod([-0.6, 2.62, z], [0.6, 2.62, z], 0.035, 0.035);
  for (let i = 0; i < 4; i++) k.paint(black, 0.5).cyl(0.1, 0.08, 0.09, [-0.42 + i * 0.28, 2.73, -0.28], [H, 0, 0], 14).paint(0xfff0bd, 0.1).cyl(0.085, 0.085, 0.02, [-0.42 + i * 0.28, 2.73, -0.33], [H, 0, 0], 14);
  k.paint(0xc9ced2, 0.18, 0.95); for (const s of [-1, 1]) k.cyl(0.065, 0.065, 1.1, [s * 0.62, 1.95, 0.76], undefined, 12);
  k.paint(0x24262a, 0.9).round(0.62, 0.12, 0.46, 0.05, [0, 1.54, 0.2], undefined, 3).round(0.62, 0.6, 0.12, 0.05, [0, 1.84, 0.5], [-0.12, 0, 0], 3).add(ring(0.18, 0.016), [0, 1.92, -0.14], [-0.5, 0, 0]).rod([0, 1.92, -0.14], [0, 1.8, -0.4], 0.016, 0.02);
  k.paint(steel, 0.35, 0.8).round(1.5, 0.18, 0.12, 0.04, [0, 1.12, -1.74]).round(1.5, 0.16, 0.12, 0.04, [0, 1.12, 1.76]); return k.build();
}
