import * as THREE from "three";
import type { Kit, V } from "./kit";
import { BLACK, BRASS, BRIGHT, H, OLIVE, POLYMER, STEEL, along, bore, grip, rail, ribs, sights } from "./gunparts";
import { cut } from "./sidearms";

/* The later guns that fire more than once to a pull: light machine gun, burst rifle, silenced carbine, machine pistol. Built by hand, everything where it sits on the gun; the parts that move are apart. */
const GREY = 0x575b54, SLATE = 0x2c3135, SAND = 0x7a6a4b, DARK = 0x0a0b0c;
/** Dark slots in both sides of a hand guard. */
const vents = (k: Kit, n: number, z0: number, z1: number, x: number, y: number, h: number, l: number): void => { k.paint(DARK, 0.9); for (const s of [-x, x]) for (let i = 0; i < n; i++) k.round(0.002, h, l, 0.0009, [s, y, z0 + ((z1 - z0) * i) / Math.max(1, n - 1)]); };
const pins = (k: Kit, half: number, spots: readonly (readonly [number, number])[]): void => { k.paint(BRIGHT, 0.45, 0.7); for (const [y, z] of spots) k.cyl(0.0028, 0.0028, half * 2 + 0.0012, [0, y, z], [0, 0, H], 12); };
/** The port that cases leave by, on the right. */
const port = (k: Kit, x: number, y: number, z: number, h: number, l: number): Kit => k.paint(DARK, 0.7, 0.4).round(0.003, h, l, 0.001, [x, y, z]);

// ---- Light machine gun

/** Hinge of the feed cover. */
export const LID: V = [0, 0.064, 0.03];
export const LMG_LINE = 0.111;
export function addLmg(k: Kit, detail: boolean): void {
  const seg = detail ? 20 : 7;
  k.paint(OLIVE, 0.55, 0.35); cut(k, [[-0.28, 0.002], [-0.28, 0.052], [-0.27, 0.061], [0.05, 0.061], [0.064, 0.05], [0.064, 0.004], [-0.04, -0.004], [-0.21, -0.004]], 0.046, 0.005, 0, undefined, detail);
  k.paint(STEEL, 0.42, 0.75).box(0.05, 0.009, 0.26, [0, 0.034, -0.12]).box(0.052, 0.004, 0.13, [0, 0.0615, -0.15]); // Side rails, feed tray
  // Barrel with its heat shield, gas tube beneath, gas block, flash hider
  k.paint(0x26292b, 0.36, 0.82); along(k, 0.0125, -0.735, -0.27, 0.042, seg); along(k, 0.0085, -0.575, -0.27, 0.014, seg); k.round(0.03, 0.05, 0.03, 0.004, [0, 0.03, -0.575]); along(k, 0.0128, -0.81, -0.73, 0.042, seg, 0, 0.0165); bore(k, 0.0068, -0.8105, 0.042, seg);
  k.paint(STEEL, 0.5, 0.6); cut(k, [[-0.53, 0.05], [-0.53, 0.0615], [-0.52, 0.0645], [-0.285, 0.0645], [-0.285, 0.05]], 0.036, 0.004, 0, undefined, detail);
  if (detail) { k.paint(DARK, 0.9); for (let i = 0; i < 9; i++) { k.round(0.018, 0.002, 0.013, 0.0009, [0, 0.0645, -0.51 + i * 0.0255]); for (const x of [-0.0182, 0.0182]) k.round(0.0014, 0.006, 0.013, 0.0006, [x, 0.056, -0.51 + i * 0.0255]); } for (let i = 0; i < 4; i++) k.box(0.034, 0.005, 0.007, [0, 0.042, -0.8 + i * 0.014]); }
  // Front sight on the gas block
  k.paint(BLACK, 0.55, 0.45); cut(k, [[-0.592, 0.05], [-0.582, 0.09], [-0.57, 0.09], [-0.555, 0.05]], 0.01, 0.002, 0, undefined, detail); for (const x of [-0.009, 0.009]) k.box(0.0028, 0.024, 0.01, [x, 0.1, -0.576]); k.box(0.021, 0.004, 0.012, [0, 0.0885, -0.576]).box(0.0026, 0.022, 0.004, [0, 0.1, -0.576]);
  if (detail) k.paint(0x9dff9a, 0.3).ball(0.0015, [0, LMG_LINE - 0.0012, -0.5735], undefined, undefined, 8);
  // Hand guard below, carrying handle folded over to the left
  k.paint(POLYMER, 0.72, 0.08); cut(k, [[-0.5, 0.03], [-0.5, 0.0], [-0.49, -0.012], [-0.31, -0.016], [-0.285, -0.004], [-0.285, 0.03]], 0.048, 0.009, 0, undefined, detail); if (detail) ribs(k, 11, -0.485, -0.32, [0.05, 0.03, 0.0045], 0.006);
  k.paint(STEEL, 0.45, 0.7).rod([-0.016, 0.06, -0.335], [-0.044, 0.074, -0.335], 0.0042, 0.0042, 8).paint(POLYMER, 0.75).capsule(0.0095, 0.095, [-0.047, 0.076, -0.345], [H, 0, 0], detail ? 14 : 7);
  k.paint(STEEL, 0.45, 0.7).round(0.034, 0.014, 0.022, 0.003, [0, 0.004, -0.545]); for (const x of [-0.021, 0.021]) k.rod([x, -0.001, -0.54], [x, -0.021, -0.33], 0.0058, 0.0046, 8).round(0.012, 0.007, 0.02, 0.002, [x, -0.022, -0.322]); // Legs folded back
  port(k, 0.0235, 0.018, -0.1, 0.016, 0.06); k.paint(BRIGHT, 0.4, 0.8).capsule(0.0055, 0.016, [0.032, 0.046, -0.02], [0, 0, H], 10).box(0.012, 0.005, 0.02, [0.027, 0.046, -0.02]); // Cocking handle
  grip(k, detail); pins(k, 0.023, [[0.012, 0.04], [0.012, -0.05], [0.02, -0.245]]);
  k.paint(POLYMER, 0.72, 0.08); cut(k, [[0.06, 0.054], [0.2, 0.06], [0.315, 0.056], [0.322, 0.046], [0.322, -0.07], [0.305, -0.08], [0.23, -0.06], [0.12, -0.006], [0.06, 0.006]], 0.038, 0.009, 0, detail ? [[0.17, 0.02], [0.275, 0.024], [0.275, -0.04], [0.225, -0.025]] : undefined, detail);
  k.paint(0x1a1716, 0.9).round(0.041, 0.134, 0.016, 0.005, [0, -0.012, 0.329]);
}
/** The cover over the belt: it carries the rail, and swings up to load. */
export function addLid(k: Kit, detail: boolean, bare = true): void {
  k.paint(OLIVE, 0.52, 0.38); cut(k, [[-0.225, 0.064], [-0.225, 0.074], [-0.205, 0.0825], [0.026, 0.0825], [0.036, 0.074], [0.036, 0.064]], 0.05, 0.004, 0, undefined, detail);
  k.paint(STEEL, 0.4, 0.8).cyl(0.0052, 0.0052, 0.054, [0, 0.066, 0.03], [0, 0, H], detail ? 14 : 6).round(0.02, 0.01, 0.014, 0.003, [0, 0.076, -0.227]); if (detail) { k.paint(DARK, 0.9); for (const x of [-0.0252, 0.0252]) for (let i = 0; i < 3; i++) k.round(0.0016, 0.005, 0.034, 0.0007, [x, 0.0735, -0.17 + i * 0.055]); }
  rail(k, -0.19, 0.012, 0.085, detail); if (!bare) return;
  k.paint(BLACK, 0.55, 0.4); for (const x of [-0.0065, 0.0065]) k.box(0.007, 0.018, 0.008, [x, LMG_LINE - 0.008, -0.012]); k.box(0.022, 0.011, 0.013, [0, 0.0935, -0.012]).cyl(0.005, 0.005, 0.028, [0, 0.096, -0.012], [0, 0, H], 12);
}
export const LMG_BOX = 0.062;
/** Box of rounds under the feed, and the end of the belt climbing out of it. */
export function addBelt(k: Kit, detail: boolean): void {
  k.paint(0x444a33, 0.82, 0.05).round(0.066, 0.092, 0.118, 0.008, [-0.014, -LMG_BOX + 0.001, -0.14]).paint(0x353a28, 0.85).round(0.07, 0.014, 0.122, 0.004, [-0.014, -0.018, -0.14]).round(0.07, 0.01, 0.122, 0.004, [-0.014, -0.104, -0.14]);
  if (detail) { for (const x of [-0.0482, 0.0202]) for (let i = 0; i < 3; i++) k.round(0.003, 0.066, 0.007, 0.0012, [x, -0.062, -0.175 + i * 0.035]); k.paint(STEEL, 0.4, 0.7).round(0.018, 0.012, 0.005, 0.002, [-0.014, -0.034, -0.0795]); }
  const n = detail ? 9 : 4; for (let i = 0; i < n; i++) { // Up the left side and over the tray
    const t = i / (n - 1), x = t < 0.6 ? -0.038 - Math.sin((t / 0.6) * Math.PI) * 0.007 : -0.036 + ((t - 0.6) / 0.4) * 0.036, y = t < 0.6 ? -0.01 + (t / 0.6) * 0.066 : 0.0675 + Math.sin(((t - 0.6) / 0.4) * H) * 0.0012;
    k.paint(BRASS, 0.3, 0.85).cyl(0.0048, 0.0048, 0.036, [x, y, -0.128], [H, 0, 0], detail ? 12 : 5); if (!detail) continue; k.cyl(0.0025, 0.0045, 0.006, [x, y, -0.149], [-H, 0, 0], 12).paint(0x9a5a34, 0.35, 0.8).cyl(0.0006, 0.0025, 0.013, [x, y, -0.1585], [-H, 0, 0], 10).paint(BLACK, 0.5, 0.6).cyl(0.0055, 0.0055, 0.009, [x, y, -0.126], [H, 0, 0], 10);
  }
}

// ---- Burst rifle: the magazine sits behind the grip

export function addBurst(k: Kit, detail: boolean, bare = true): void {
  const seg = detail ? 18 : 7;
  k.paint(GREY, 0.66, 0.06); cut(k, [[-0.2, 0.0], [-0.2, 0.052], [-0.186, 0.064], [0.2, 0.064], [0.305, 0.06], [0.32, 0.048], [0.32, -0.056], [0.306, -0.066], [0.215, -0.058], [0.185, -0.02], [0.17, -0.012], [0.09, -0.012], [0.075, -0.002], [0.05, 0.0]], 0.046, 0.009, 0, undefined, detail);
  k.paint(0x1a1716, 0.9).round(0.045, 0.118, 0.014, 0.005, [0, -0.004, 0.324]).paint(POLYMER, 0.7, 0.05); cut(k, [[0.1, 0.02], [0.112, 0.05], [0.29, 0.048], [0.29, 0.02]], 0.0485, 0.004, 0, undefined, detail);
  k.paint(POLYMER, 0.7, 0.05); cut(k, [[-0.37, 0.016], [-0.37, 0.052], [-0.36, 0.06], [-0.19, 0.06], [-0.19, 0.002], [-0.34, 0.004]], 0.044, 0.009, 0, undefined, detail); if (detail) { vents(k, 4, -0.345, -0.225, 0.0215, 0.034, 0.013, 0.026); k.paint(BLACK, 0.8); ribs(k, 12, -0.355, -0.205, [0.036, 0.004, 0.006], 0.004); }
  k.paint(0x26292b, 0.36, 0.82); along(k, 0.0095, -0.53, -0.36, 0.038, seg); along(k, 0.0062, -0.42, -0.36, 0.058, seg); along(k, 0.0128, -0.585, -0.525, 0.038, seg); bore(k, 0.0062, -0.586, 0.038, seg); if (detail) { k.paint(DARK, 0.9); for (let i = 0; i < 3; i++) k.box(0.028, 0.005, 0.009, [0, 0.038, -0.574 + i * 0.016]); }
  // The rail stands on two feet and doubles as a handle
  k.paint(GREY, 0.66, 0.06); cut(k, [[-0.2, 0.06], [-0.182, 0.09], [-0.182, 0.098], [0.07, 0.098], [0.076, 0.09], [0.11, 0.06], [0.06, 0.06], [0.044, 0.078], [-0.135, 0.078], [-0.15, 0.06]], 0.022, 0.005, 0, undefined, detail);
  rail(k, -0.18, 0.068, 0.1, detail); if (bare) sights(k, detail, 0.106, -0.165, 0.05);
  port(k, 0.0228, 0.036, 0.135, 0.018, 0.062).paint(BLACK, 0.6, 0.3); cut(k, [[0.092, -0.006], [0.092, -0.036], [0.1, -0.04], [0.166, -0.04], [0.172, -0.034], [0.172, -0.006]], 0.036, 0.005, 0, undefined, detail);
  grip(k, detail); if (detail) { pins(k, 0.023, [[0.03, -0.16], [0.03, 0.08], [0.012, 0.25]]); k.paint(BRIGHT, 0.4, 0.7).capsule(0.004, 0.012, [-0.024, 0.008, 0.022], [0, H, 0], 8); }
}
export function addBurstMagazine(k: Kit, detail: boolean): void {
  const n = detail ? 6 : 3; k.paint(0x3a3e40, 0.45, 0.5); for (let i = 0; i < n; i++) { const t = i / (n - 1); k.round(0.025, 0.1 / (n - 1) + 0.013, 0.06, 0.004, [0, -0.034 - t * 0.1, 0.132 - t * t * 0.014], [t * 0.14, 0, 0], detail ? 2 : 1); }
  if (detail) { k.paint(0x22262a, 0.5, 0.4); for (const x of [-0.0128, 0.0128]) for (const z of [-0.014, 0.014]) k.box(0.0012, 0.08, 0.005, [x, -0.082, 0.128 + z], [0.06, 0, 0]); k.paint(BRASS, 0.3, 0.85).capsule(0.0046, 0.03, [0, -0.018, 0.13], [H, 0, 0], 12); }
  k.paint(POLYMER, 0.75).round(0.029, 0.011, 0.067, 0.003, [0, -0.144, 0.117], [0.14, 0, 0]);
}
/** Cocking handle under the rail; it runs with every shot. */
export function addBurstBolt(k: Kit, detail: boolean): void { k.paint(BRIGHT, 0.35, 0.8).box(0.008, 0.007, 0.03, [0, 0.0685, -0.1]).capsule(0.0045, 0.018, [-0.014, 0.0695, -0.112], [0, 0, H], detail ? 12 : 6).paint(0x5b6266, 0.35, 0.85).round(0.0032, 0.014, 0.034, 0.001, [0.0232, 0.036, 0.118]); }

// ---- Silenced carbine

export const CAN = { from: -0.3, to: -0.53, y: 0.038, r: 0.0205 };
export function addCarbine(k: Kit, detail: boolean, bare = true): void {
  const seg = detail ? 26 : 8;
  k.paint(SLATE, 0.5, 0.5); cut(k, [[-0.18, 0.022], [-0.18, 0.058], [-0.172, 0.066], [0.056, 0.066], [0.064, 0.058], [0.064, 0.022]], 0.036, 0.005, 0, undefined, detail);
  cut(k, [[-0.158, 0.026], [-0.158, -0.03], [-0.082, -0.034], [-0.074, -0.004], [0.05, -0.004], [0.06, 0.01], [0.06, 0.026]], 0.032, 0.005, 0, undefined, detail);
  k.paint(SAND, 0.68, 0.08); cut(k, [[-0.35, 0.02], [-0.35, 0.054], [-0.34, 0.065], [-0.178, 0.065], [-0.178, 0.01], [-0.34, 0.01]], 0.046, 0.01, 0, undefined, detail); if (detail) { vents(k, 4, -0.33, -0.205, 0.0225, 0.04, 0.009, 0.028); vents(k, 4, -0.33, -0.205, 0.0225, 0.022, 0.006, 0.028); }
  rail(k, -0.345, 0.05, 0.069, detail); if (bare) sights(k, detail, 0.075, -0.325, 0.035);
  port(k, 0.0178, 0.044, -0.082, 0.018, 0.058); if (detail) { k.paint(SLATE, 0.5, 0.5).round(0.005, 0.02, 0.012, 0.002, [0.0195, 0.044, -0.045]); pins(k, 0.0165, [[0.006, -0.066], [0.006, 0.042], [0.012, -0.152]]); k.paint(STEEL, 0.4, 0.8).round(0.0025, 0.014, 0.012, 0.001, [-0.0172, 0.012, -0.078]).cyl(0.005, 0.005, 0.003, [0.0172, 0.008, -0.092], [0, 0, H], 14); }
  grip(k, detail);
  // Buffer tube and a wire stock drawn out behind it
  k.paint(BLACK, 0.45, 0.6); along(k, 0.0145, 0.06, 0.13, 0.042, detail ? 20 : 7); k.paint(STEEL, 0.42, 0.75); for (const x of [-0.0185, 0.0185]) k.rod([x, 0.03, 0.02], [x, 0.03, 0.225], 0.0042, 0.0042, 8); k.paint(POLYMER, 0.75).round(0.046, 0.026, 0.024, 0.005, [0, 0.032, 0.1]); cut(k, [[0.218, 0.05], [0.236, 0.05], [0.238, -0.062], [0.226, -0.066], [0.214, -0.03]], 0.044, 0.005, 0, undefined, detail);
  // The suppressor is part of the barrel
  k.paint(0x181a1c, 0.6, 0.35); along(k, CAN.r, CAN.to, CAN.from, CAN.y, seg); if (detail) { k.paint(0x24282b, 0.5, 0.5); for (let i = 0; i < 5; i++) k.add(new THREE.TorusGeometry(CAN.r, 0.0011, 6, 36), [0, CAN.y, -0.37 - i * 0.03]); along(k, CAN.r + 0.0012, CAN.to + 0.004, CAN.to + 0.016, CAN.y, seg); } bore(k, 0.0062, CAN.to - 0.0005, CAN.y, seg);
}
export function addCarbineMagazine(k: Kit, detail: boolean): void {
  const n = detail ? 7 : 3; k.paint(SAND, 0.66, 0.08); for (let i = 0; i < n; i++) { const t = i / (n - 1); k.round(0.0235, 0.125 / (n - 1) + 0.013, 0.058, 0.004, [0, -0.036 - t * 0.125, -0.119 - t * t * 0.026], [t * 0.24, 0, 0], detail ? 2 : 1); }
  if (detail) { k.paint(0x55492f, 0.7); for (const x of [-0.0121, 0.0121]) for (let i = 0; i < 5; i++) k.box(0.001, 0.0045, 0.042, [x, -0.074 - i * 0.019, -0.122 - (i * i) * 0.0011], [i * 0.05, 0, 0]); k.paint(BRASS, 0.3, 0.85).capsule(0.0044, 0.028, [0, -0.02, -0.119], [H, 0, 0], 12); }
  k.paint(0x55492f, 0.7).round(0.029, 0.011, 0.066, 0.003, [0, -0.171, -0.149], [0.24, 0, 0]);
}
export function addCarbineBolt(k: Kit, detail: boolean): void { k.paint(0x7b8286, 0.3, 0.88).round(0.0034, 0.013, 0.044, 0.001, [0.0182, 0.045, -0.084]); if (detail) k.paint(STEEL, 0.4, 0.8).round(0.024, 0.006, 0.014, 0.002, [0, 0.0625, 0.068]); }

// ---- Machine pistol

const LEAN = 0.16;
export function addMachine(k: Kit, detail: boolean, bare = true): void {
  const seg = detail ? 20 : 7;
  k.paint(0x3a3f43, 0.42, 0.72); cut(k, [[-0.165, 0.008], [-0.165, 0.052], [-0.156, 0.06], [0.052, 0.06], [0.06, 0.052], [0.06, 0.008]], 0.036, 0.005, 0, undefined, detail);
  k.paint(0x26292b, 0.36, 0.82); along(k, 0.0125, -0.185, -0.16, 0.036, seg); along(k, 0.0085, -0.225, -0.16, 0.036, seg); if (detail) for (let i = 0; i < 6; i++) k.add(new THREE.TorusGeometry(0.0086, 0.0009, 5, 20), [0, 0.036, -0.219 + i * 0.0045]); bore(k, 0.0052, -0.2255, 0.036, seg);
  k.paint(DARK, 0.85).box(0.008, 0.0016, 0.1, [0, 0.0602, -0.082]); port(k, 0.0178, 0.04, -0.045, 0.016, 0.044);
  // The magazine goes up through the grip
  k.paint(POLYMER, 0.68, 0.08); cut(k, [[-0.016, 0.01], [0.034, 0.01], [0.052, -0.098], [0.002, -0.106]], 0.034, 0.007, 0, undefined, detail); if (detail) { k.paint(0x141617, 0.9); for (const x of [-0.0172, 0.0172]) for (let i = 0; i < 9; i++) k.box(0.0012, 0.0048, 0.03, [x, -0.022 - i * 0.0085, 0.0155 + i * 0.00145], [-LEAN, 0, 0]); }
  k.paint(BLACK, 0.5, 0.4); cut(k, [[-0.074, 0.01], [-0.074, -0.026], [-0.064, -0.034], [-0.01, -0.036], [0.0, -0.024], [0.0, 0.01]], 0.012, 0.002, 0, [[-0.068, 0.004], [-0.068, -0.023], [-0.061, -0.029], [-0.014, -0.031], [-0.007, -0.022], [-0.007, 0.004]], detail);
  if (detail) k.paint(BRIGHT, 0.4, 0.7).rod([0, 0.006, -0.03], [0, -0.012, -0.035], 0.0032, 0.0028, 8).rod([0, -0.011, -0.035], [0, -0.023, -0.031], 0.0028, 0.002, 8);
  k.paint(POLYMER, 0.75).round(0.026, 0.05, 0.028, 0.009, [0, -0.012, -0.135], [0.16, 0, 0]); // Stub in front to hold it down by
  k.paint(STEEL, 0.42, 0.75); for (const y of [0.048, 0.02]) k.rod([-0.0215, y, 0.05], [-0.0215, y - 0.004, -0.13], 0.0032, 0.0032, 7); k.round(0.006, 0.05, 0.007, 0.002, [-0.0225, 0.03, -0.132]).round(0.012, 0.042, 0.01, 0.003, [-0.014, 0.034, 0.06]); // Stock folded along the left
  rail(k, -0.028, 0.05, 0.062, detail); k.paint(BLACK, 0.5, 0.5).box(0.02, 0.006, 0.02, [0, 0.0615, -0.148]); if (bare) sights(k, detail, 0.067, -0.15, 0.04); if (detail) pins(k, 0.0185, [[0.016, -0.012], [0.016, 0.044], [0.018, -0.15]]);
}
export function addMachineMagazine(k: Kit, detail: boolean): void {
  k.paint(BLACK, 0.45, 0.5).round(0.022, 0.16, 0.034, 0.003, [0, -0.064, 0.024], [-LEAN, 0, 0], detail ? 2 : 1).paint(POLYMER, 0.75).round(0.027, 0.01, 0.041, 0.003, [0, -0.145, 0.037], [-LEAN, 0, 0]);
  if (detail) { k.paint(DARK, 0.9); for (let i = 0; i < 3; i++) k.cyl(0.0016, 0.0016, 0.0226, [0, -0.112 - i * 0.009, 0.032 + i * 0.0014], [0, 0, H], 8); k.paint(BRASS, 0.3, 0.85).capsule(0.0044, 0.016, [0, 0.016, 0.01], [H, 0, 0], 12); }
}
/** Knob on top of the bolt. */
export function addMachineBolt(k: Kit, detail: boolean): void { k.paint(BRIGHT, 0.32, 0.85).turned([[0.012, 0.0062], [0.009, 0.0068], [0.005, 0.0045], [0, 0.0045]], [0, 0.06, -0.115], detail ? 18 : 7).paint(0x6d7478, 0.3, 0.88).round(0.003, 0.012, 0.034, 0.001, [0.0182, 0.04, -0.046]); }
