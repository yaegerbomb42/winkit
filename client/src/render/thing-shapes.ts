import type * as THREE from "three";
import { THING } from "@winkit/shared";
import { Kit, WOOD } from "./kit";

/* What furniture and clutter looks like. Each stands on its foot at the origin, like the boxes in shared/things. */

const STEEL = 0x5b6468, OAK = 0xa9773f, DARK_OAK = 0x6b4526, PINE = 0xb98d55;
const legs = (k: Kit, w: number, d: number, h: number): void => {
  for (const s of [-1, 1]) {
    k.paint(STEEL, 0.4, 0.8).rod([s * w, 0.02, -d], [s * w, h, -d], 0.014, 0.014, 7).rod([s * w, 0.02, d], [s * w, h, d], 0.014, 0.014, 7).rod([s * w, 0.03, -d], [s * w, 0.03, d], 0.013, 0.013, 7);
    k.paint(0x1c1e20, 0.9).cyl(0.02, 0.02, 0.03, [s * w, 0.015, -d]).cyl(0.02, 0.02, 0.03, [s * w, 0.015, d]);
  }
};
function desk(k: Kit): void {
  legs(k, 0.5, 0.23, 0.71); k.paint(OAK, 0.55, 0, WOOD).round(1.1, 0.035, 0.56, 0.012, [0, 0.742, 0]); k.paint(STEEL, 0.5, 0.7).box(0.94, 0.36, 0.015, [0, 0.53, -0.23]);
  k.paint(0x3d4549, 0.55, 0.6).box(0.7, 0.014, 0.4, [0, 0.6, 0.02]).box(0.014, 0.12, 0.4, [-0.35, 0.66, 0.02]).box(0.014, 0.12, 0.4, [0.35, 0.66, 0.02]);
  k.paint(0x2f6aa8, 0.8).box(0.2, 0.03, 0.27, [0.25, 0.775, 0.02], [0, 0.2, 0]).paint(0xe9e4d4, 0.9).box(0.19, 0.022, 0.26, [0.25, 0.773, 0.022], [0, 0.2, 0]); k.paint(0xe2b23a, 0.6).rod([-0.1, 0.766, 0.12], [0.03, 0.766, 0.05], 0.005, 0.005, 6);
}
function chair(k: Kit): void {
  legs(k, 0.18, 0.18, 0.42); k.paint(OAK, 0.5, 0, WOOD).round(0.42, 0.03, 0.42, 0.014, [0, 0.45, 0]).round(0.4, 0.2, 0.025, 0.012, [0, 0.76, 0.2], [0.1, 0, 0]);
  for (const s of [-1, 1]) k.paint(STEEL, 0.4, 0.8).rod([s * 0.18, 0.42, 0.18], [s * 0.17, 0.86, 0.21], 0.013, 0.013, 7);
}
function crate(k: Kit): void {
  k.paint(0x3a2a1a, 1).box(0.72, 0.74, 0.72, [0, 0.4, 0]); const T = 0.035, H = 0.4;
  for (let i = 0; i < 5; i++) { const at = 0.08 + i * 0.16, tone = i % 2 ? PINE : 0xa87c48; k.paint(tone, 0.85, 0, WOOD).box(0.78, 0.145, T, [0, at, H - T / 2]).box(0.78, 0.145, T, [0, at, -H + T / 2]).box(T, 0.145, 0.78, [H - T / 2, at, 0]).box(T, 0.145, 0.78, [-H + T / 2, at, 0]).box(0.78, T, 0.145, [0, 0.8 - T / 2, at - H]); }
  for (const a of [-1, 1]) for (const b of [-1, 1]) { k.paint(0x8a6235, 0.85, 0, WOOD).box(0.09, 0.8, 0.03, [a * 0.35, 0.4, b * 0.4]).box(0.03, 0.8, 0.09, [a * 0.4, 0.4, b * 0.35]); k.paint(0x54585a, 0.5, 0.7).box(0.1, 0.1, 0.05, [a * 0.36, 0.74, b * 0.4]); }
}
function barrel(k: Kit): void {
  k.paint(0x2f6f86, 0.5, 0.45).turned([[0.88, 0.26], [0.87, 0.29], [0.6, 0.28], [0.585, 0.298], [0.57, 0.28], [0.31, 0.28], [0.295, 0.298], [0.28, 0.28], [0.01, 0.29], [0, 0.26]], [0, 0, 0], 20); k.paint(0x255767, 0.55, 0.45).cyl(0.265, 0.265, 0.02, [0, 0.855, 0], undefined, 20).cyl(0.265, 0.265, 0.02, [0, 0.01, 0], undefined, 20);
  k.paint(0x9aa3a6, 0.4, 0.8).cyl(0.035, 0.035, 0.03, [0.15, 0.875, 0.06]); k.paint(0xe7dcc0, 0.7).box(0.2, 0.14, 0.004, [0, 0.45, 0.281]);
}
function cone(k: Kit): void { k.paint(0xe2571f, 0.6).round(0.4, 0.045, 0.4, 0.02, [0, 0.022, 0]).cyl(0.03, 0.14, 0.52, [0, 0.3, 0], undefined, 16); k.paint(0xf1efe6, 0.4).cyl(0.076, 0.104, 0.13, [0, 0.32, 0], undefined, 16); }
function ball(k: Kit): void { k.paint(0xf2efe6, 0.5).ball(0.15, [0, 0.15, 0], undefined, undefined, 20); for (const [x, y, z] of [[0, 1, 0], [0, -1, 0], [0.89, 0.45, 0], [0.28, 0.45, 0.85], [-0.72, 0.45, 0.53], [-0.72, 0.45, -0.53], [0.28, 0.45, -0.85], [-0.89, -0.45, 0], [-0.28, -0.45, 0.85], [0.72, -0.45, 0.53], [0.72, -0.45, -0.53], [-0.28, -0.45, -0.85]] as const) k.paint(0x1d2124, 0.5).ball(0.05, [x * 0.109, 0.15 + y * 0.109, z * 0.109], undefined, undefined, 8); }
function bin(k: Kit): void {
  k.paint(0x46524c, 0.6, 0.35).cyl(0.24, 0.2, 0.68, [0, 0.35, 0], undefined, 18, true).cyl(0.2, 0.2, 0.02, [0, 0.01, 0], undefined, 18); k.paint(0x333c38, 0.6, 0.35).cyl(0.245, 0.245, 0.05, [0, 0.69, 0], undefined, 18); k.paint(0x15181a, 1).cyl(0.2, 0.2, 0.01, [0, 0.717, 0], undefined, 18);
  for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5; k.paint(0x3b4641, 0.6, 0.35).box(0.022, 0.6, 0.012, [Math.sin(a) * 0.226, 0.35, Math.cos(a) * 0.226], [0, a, 0]); }
}
function pew(k: Kit): void {
  k.paint(DARK_OAK, 0.5, 0, WOOD).round(2.34, 0.05, 0.44, 0.015, [0, 0.455, 0]).round(2.34, 0.5, 0.035, 0.012, [0, 0.74, 0.2], [0.06, 0, 0]).round(2.36, 0.05, 0.07, 0.015, [0, 0.985, 0.215]).box(2.34, 0.1, 0.03, [0, 0.38, -0.17]);
  for (const s of [-1, 1]) k.paint(0x5a3a20, 0.5, 0, WOOD).round(0.06, 0.92, 0.48, 0.02, [s * 1.17, 0.46, 0]).ball(0.045, [s * 1.17, 0.95, -0.2]);
}
const SHAPES: Record<number, (k: Kit) => void> = { [THING.desk]: desk, [THING.chair]: chair, [THING.crate]: crate, [THING.barrel]: barrel, [THING.cone]: cone, [THING.ball]: ball, [THING.bin]: bin, [THING.pew]: pew };
export function thingShape(kind: number): THREE.BufferGeometry { const k = new Kit(); SHAPES[kind]!(k); return k.build(); }
