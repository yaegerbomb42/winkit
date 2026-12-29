import * as THREE from "three";
import { WOOD, type Kit, type V } from "./kit";
import { cut } from "./sidearms";

/* Guns found lying about: shotgun, submachine gun, marksman rifle, hand cannon, grenade launcher. Built by hand, metres, -Z is forward, the origin is where the right hand is. */
const H = Math.PI / 2, BLACK = 0x1d1f21, POLYMER = 0x24272a, STEEL = 0x33383b, BRIGHT = 0x9aa0a4, WALNUT = 0x6a3f22, TAN = 0x7d6c4c, OLIVE = 0x4d5438, RED = 0x962b20, BRASS = 0xc79a44;
const along = (k: Kit, r: number, z0: number, z1: number, y: number, seg: number, x = 0, r1 = r): Kit => k.cyl(r, r1, Math.abs(z1 - z0), [x, y, (z0 + z1) / 2], [H, 0, 0], seg);
const bore = (k: Kit, r: number, z: number, y: number, seg: number): Kit => k.paint(0x050505, 0.95).cyl(r, r, 0.002, [0, y, z - 0.0005], [H, 0, 0], seg);
/** A band of ribs across something held: `n` of them between two depths. */
const ribs = (k: Kit, n: number, z0: number, z1: number, s: V, y: number): void => { for (let i = 0; i < n; i++) k.box(s[0], s[1], s[2], [0, y, z0 + ((z1 - z0) * i) / (n - 1)]); };

/** Raked grip, trigger and guard, the same shape on every long gun. */
function grip(k: Kit, detail: boolean, color = POLYMER, rough = 0.7): void {
  if (color === WALNUT) k.paint(color, rough, 0, WOOD); else k.paint(color, rough, 0.05); cut(k, [[-0.002, 0.006], [0.047, 0.006], [0.062, -0.03], [0.082, -0.1], [0.044, -0.112], [0.022, -0.052]], 0.031, 0.007, 0, undefined, detail);
  k.paint(BLACK, 0.5, 0.4); cut(k, [[-0.066, 0.004], [-0.066, -0.03], [-0.056, -0.038], [-0.002, -0.038], [0.014, -0.02], [0.014, 0.004]], 0.011, 0.002, 0, [[-0.06, -0.002], [-0.06, -0.027], [-0.053, -0.033], [-0.004, -0.033], [0.006, -0.018], [0.006, -0.002]], detail);
  if (detail) k.paint(BRIGHT, 0.4, 0.7).rod([0, 0.002, -0.024], [0, -0.014, -0.029], 0.0032, 0.0028, 8).rod([0, -0.013, -0.029], [0, -0.025, -0.024], 0.0028, 0.002, 8);
}
/** Square-notched rail for sights. */
function rail(k: Kit, z0: number, z1: number, y: number, detail: boolean): void {
  k.paint(BLACK, 0.5, 0.5).box(0.018, 0.006, z1 - z0, [0, y, (z0 + z1) / 2]); if (!detail) return;
  const n = Math.floor((z1 - z0) / 0.01); ribs(k, n, z0 + 0.004, z1 - 0.004, [0.021, 0.004, 0.0052], y + 0.004);
}

// ---- Pump shotgun

const PUMP_Z = -0.4;
export const PUMP_TRAVEL = 0.085;
export function addShotgun(k: Kit, detail: boolean): void {
  const seg = detail ? 20 : 7;
  k.paint(STEEL, 0.38, 0.75); cut(k, [[-0.21, 0.004], [-0.214, 0.056], [-0.2, 0.066], [0.02, 0.066], [0.05, 0.05], [0.05, 0.004]], 0.036, 0.005, 0, undefined, detail);
  k.paint(0x26292b, 0.35, 0.85); along(k, 0.0125, -0.72, -0.2, 0.05, seg); along(k, 0.0145, -0.655, -0.2, 0.021, seg); k.cyl(0.0155, 0.0155, 0.02, [0, 0.021, -0.66], [H, 0, 0], seg).round(0.02, 0.05, 0.016, 0.004, [0, 0.036, -0.63]);
  bore(k, 0.0095, -0.721, 0.05, seg);
  k.paint(0x111314, 0.6, 0.5).round(0.004, 0.022, 0.075, 0.001, [0.0168, 0.044, -0.085]); // Ejection port
  if (detail) { k.paint(BRASS, 0.3, 0.85).cyl(0.0092, 0.0092, 0.01, [0.0145, 0.044, -0.058], [H, 0, 0], 14).paint(RED, 0.55).cyl(0.009, 0.009, 0.05, [0.0145, 0.044, -0.09], [H, 0, 0], 14); for (let i = 0; i < 4; i++) k.paint(RED, 0.55).cyl(0.0095, 0.0095, 0.05, [-0.028, 0.05, -0.15 + i * 0.026], undefined, 14).paint(BRASS, 0.3, 0.85).cyl(0.0102, 0.0102, 0.012, [-0.028, 0.024, -0.15 + i * 0.026], undefined, 14); k.paint(BLACK, 0.7).round(0.008, 0.03, 0.112, 0.002, [-0.022, 0.042, -0.11]); }
  grip(k, detail, WALNUT, 0.5); k.paint(WALNUT, 0.45, 0, WOOD); cut(k, [[0.04, 0.05], [0.1, 0.042], [0.3, 0.03], [0.32, 0.026], [0.32, -0.085], [0.3, -0.09], [0.1, -0.012], [0.04, 0.004]], 0.036, 0.009, 0, undefined, detail);
  k.paint(0x1a1716, 0.9).round(0.038, 0.118, 0.018, 0.006, [0, -0.031, 0.328]);
  // Ghost ring behind, brass bead in front
  k.paint(BLACK, 0.5, 0.5).box(0.014, 0.012, 0.012, [0, 0.07, -0.02]).add(new THREE.TorusGeometry(0.0072, 0.0014, 6, detail ? 24 : 8), [0, 0.083, -0.02]).box(0.003, 0.018, 0.008, [0, 0.07, -0.705]).paint(0xffb84a, 0.3, 0.6).ball(0.0032, [0, 0.0815, -0.705], undefined, undefined, detail ? 12 : 5);
}
/** The part the left hand works. */
export function addPump(k: Kit, detail: boolean): void {
  const seg = detail ? 20 : 7; k.paint(WALNUT, 0.45, 0, WOOD); along(k, 0.026, PUMP_Z - 0.075, PUMP_Z + 0.075, 0.021, seg); k.paint(0x3d2412, 0.6); if (detail) for (let i = 0; i < 9; i++) k.add(new THREE.TorusGeometry(0.0262, 0.0016, 5, 20), [0, 0.021, PUMP_Z - 0.058 + i * 0.0145]);
  k.paint(STEEL, 0.4, 0.8).box(0.003, 0.008, 0.14, [0.018, 0.026, PUMP_Z + 0.14]).box(0.003, 0.008, 0.14, [-0.018, 0.026, PUMP_Z + 0.14]);
}

// ---- Submachine gun

export function addSmg(k: Kit, detail: boolean): void {
  const seg = detail ? 18 : 7;
  k.paint(POLYMER, 0.6, 0.15); cut(k, [[-0.24, 0.012], [-0.24, 0.05], [-0.228, 0.062], [0.05, 0.062], [0.062, 0.05], [0.062, 0.01], [-0.09, -0.004], [-0.165, -0.004], [-0.172, 0.012]], 0.034, 0.006, 0, undefined, detail);
  k.paint(0x2a2d30, 0.4, 0.75); along(k, 0.009, -0.31, -0.23, 0.034, seg); along(k, 0.0125, -0.342, -0.3, 0.034, seg); bore(k, 0.0062, -0.343, 0.034, seg); if (detail) for (let i = 0; i < 6; i++) k.paint(0x08090a, 0.9).cyl(0.0024, 0.0024, 0.026, [0, 0.034, -0.336 + i * 0.006], [0, 0, i % 2 ? 0 : H], 6);
  rail(k, -0.225, 0.045, 0.065, detail); grip(k, detail);
  k.paint(POLYMER, 0.75).round(0.026, 0.076, 0.03, 0.01, [0, -0.028, -0.205], [0.12, 0, 0]); // Foregrip
  k.paint(0x111314, 0.6, 0.4).round(0.003, 0.016, 0.046, 0.001, [0.0168, 0.04, -0.09]).paint(BRIGHT, 0.35, 0.8).box(0.014, 0.007, 0.012, [-0.024, 0.045, -0.15]);
  k.paint(0x2a2d30, 0.45, 0.7).rod([0.014, 0.036, 0.06], [0.014, 0.02, 0.22], 0.0045, 0.0045, 7).rod([-0.014, 0.036, 0.06], [-0.014, 0.02, 0.22], 0.0045, 0.0045, 7).round(0.038, 0.1, 0.014, 0.005, [0, -0.018, 0.224]); // Wire stock
  sights(k, detail, 0.07, -0.21, 0.035);
}
export function addSmgMagazine(k: Kit, detail: boolean): void {
  k.paint(BLACK, 0.5, 0.45); const n = detail ? 7 : 3; for (let i = 0; i < n; i++) { const t = i / (n - 1); k.round(0.021, 0.19 / n + 0.006, 0.032, 0.004, [0, -0.012 - t * 0.16, -0.128 - t * t * 0.03], [t * 0.28, 0, 0], detail ? 2 : 1); }
  k.paint(POLYMER, 0.75).round(0.026, 0.012, 0.04, 0.003, [0, -0.186, -0.16], [0.28, 0, 0]);
}
/** Post in front between two ears, notch behind. The line over them runs `0.017` above the rail. */
function sights(k: Kit, detail: boolean, y: number, front: number, back: number): void {
  k.paint(BLACK, 0.55, 0.4); for (const x of [-0.009, 0.009]) k.box(0.0028, 0.022, 0.009, [x, y + 0.009, front]); k.box(0.021, 0.004, 0.012, [0, y, front]).box(0.0024, 0.017, 0.004, [0, y + 0.0085, front]);
  for (const x of [-0.0065, 0.0065]) k.box(0.007, 0.015, 0.007, [x, y + 0.0095, back]); k.box(0.02, 0.005, 0.01, [0, y, back]); if (detail) k.paint(0x9dff9a, 0.3).ball(0.0014, [0, y + 0.0155, front + 0.0022], undefined, undefined, 8);
}

// ---- Marksman rifle

export const PRISM: V = [0, 0.112, -0.06];
export function addMarksman(k: Kit, detail: boolean): void {
  const seg = detail ? 18 : 7;
  k.paint(TAN, 0.62, 0.1); cut(k, [[-0.22, 0.008], [-0.22, 0.05], [-0.208, 0.066], [0.05, 0.066], [0.06, 0.054], [0.06, 0.006], [-0.06, 0.0], [-0.15, 0.0]], 0.04, 0.006, 0, undefined, detail);
  cut(k, [[-0.55, 0.018], [-0.55, 0.054], [-0.54, 0.064], [-0.215, 0.064], [-0.215, 0.006], [-0.535, 0.01]], 0.042, 0.008, 0, undefined, detail);
  if (detail) { k.paint(0x15171a, 0.85); for (const x of [-0.0206, 0.0206]) for (let i = 0; i < 6; i++) k.round(0.002, 0.012, 0.036, 0.0009, [x, 0.036, -0.505 + i * 0.05]); }
  k.paint(0x26292b, 0.38, 0.8); along(k, 0.0105, -0.76, -0.54, 0.038, seg); along(k, 0.0155, -0.83, -0.755, 0.038, seg); bore(k, 0.0062, -0.831, 0.038, seg); if (detail) { k.paint(0x08090a, 0.9); for (let i = 0; i < 4; i++) k.box(0.033, 0.006, 0.007, [0, 0.038, -0.818 + i * 0.015]); }
  rail(k, -0.53, 0.04, 0.069, detail); grip(k, detail, TAN);
  k.paint(TAN, 0.62, 0.1); cut(k, [[0.055, 0.05], [0.13, 0.05], [0.3, 0.058], [0.31, 0.05], [0.31, -0.065], [0.295, -0.07], [0.19, -0.03], [0.13, 0.012], [0.055, 0.012]], 0.034, 0.008, 0, [[0.16, 0.03], [0.27, 0.034], [0.27, -0.03], [0.2, -0.012]], detail);
  k.paint(0x1a1716, 0.9).round(0.036, 0.13, 0.016, 0.005, [0, -0.007, 0.317]).paint(0x111314, 0.6, 0.4).round(0.003, 0.018, 0.06, 0.001, [0.0198, 0.044, -0.085]);
  // Folded bipod under the front
  k.paint(STEEL, 0.45, 0.7).round(0.03, 0.014, 0.024, 0.003, [0, 0.004, -0.52]); for (const x of [-0.013, 0.013]) k.rod([x, 0.0, -0.515], [x, -0.004, -0.31], 0.005, 0.004, 7);
  prism(k, detail);
}
export function addMarksmanMagazine(k: Kit, detail: boolean): void { k.paint(BLACK, 0.5, 0.45).round(0.024, 0.085, 0.066, 0.004, [0, -0.038, -0.108], [0.1, 0, 0], detail ? 2 : 1).paint(POLYMER, 0.75).round(0.028, 0.01, 0.072, 0.003, [0, -0.082, -0.112], [0.1, 0, 0]); }
/** Short scope you look straight through; the lit cross in it is drawn by the view model. */
function prism(k: Kit, detail: boolean): void {
  const [, y, z] = PRISM, seg = detail ? 32 : 10; k.paint(BLACK, 0.45, 0.45).round(0.028, 0.03, 0.05, 0.004, [0, 0.082, z]); k.add(new THREE.CylinderGeometry(0.0285, 0.0265, 0.06, seg, 1, true), [0, y, z], [-H, 0, 0]); if (!detail) return;
  k.paint(0x08090a, 0.85).add(new THREE.CylinderGeometry(0.026, 0.0245, 0.06, 40, 1, true).scale(-1, 1, 1), [0, y, z], [-H, 0, 0]);
  k.paint(BLACK, 0.45, 0.45); k.add(new THREE.TorusGeometry(0.0272, 0.0018, 10, 44), [0, y, z - 0.03]).add(new THREE.TorusGeometry(0.0255, 0.0018, 10, 44), [0, y, z + 0.03]); k.cyl(0.009, 0.009, 0.012, [0.032, y, z], [0, 0, H], 16).cyl(0.009, 0.009, 0.01, [0, y + 0.031, z], undefined, 16);
}

// ---- Hand cannon

/** Middle of the cylinder, which turns a sixth with every shot and swings out to load. */
export const DRUM: V = [0, 0.026, -0.052];
export function addRevolver(k: Kit, detail: boolean): void {
  const seg = detail ? 20 : 7, blued = 0x3b4248;
  k.paint(blued, 0.24, 0.92); along(k, 0.0098, -0.235, -0.078, 0.036, seg); cut(k, [[-0.23, 0.012], [-0.235, 0.03], [-0.235, 0.05], [-0.08, 0.05], [-0.08, 0.008], [-0.2, 0.008]], 0.0145, 0.003, 0, undefined, detail);
  cut(k, [[-0.084, 0.052], [0.01, 0.052], [0.026, 0.04], [0.032, 0.012], [0.024, -0.012], [-0.05, -0.016], [-0.084, -0.004]], 0.017, 0.003, 0, [[-0.078, 0.0445], [-0.024, 0.0445], [-0.024, 0.004], [-0.078, 0.004]], detail);
  bore(k, 0.0062, -0.236, 0.036, seg); k.paint(blued, 0.24, 0.92); if (detail) for (let i = 0; i < 5; i++) k.paint(0x101213, 0.7).box(0.015, 0.0045, 0.014, [0, 0.0475, -0.215 + i * 0.027]);
  k.paint(BLACK, 0.45, 0.5); cut(k, [[-0.062, -0.012], [-0.062, -0.032], [-0.052, -0.042], [-0.012, -0.042], [0.006, -0.028], [0.01, -0.01]], 0.01, 0.002, 0, [[-0.056, -0.014], [-0.056, -0.03], [-0.049, -0.037], [-0.014, -0.037], [-0.001, -0.026], [0.0, -0.014]], detail);
  k.paint(0x4d2a16, 0.42); cut(k, [[0.0, 0.0], [0.028, 0.012], [0.04, 0.0], [0.05, -0.04], [0.076, -0.098], [0.066, -0.112], [0.034, -0.108], [0.024, -0.06], [0.01, -0.026]], 0.032, 0.009, 0, undefined, detail);
  k.paint(BRASS, 0.3, 0.85); if (detail) for (const x of [-0.0165, 0.0165]) k.cyl(0.005, 0.005, 0.002, [x, -0.05, 0.036], [0, 0, H], 14);
  k.paint(BRIGHT, 0.3, 0.9); cut(k, [[0.02, 0.034], [0.034, 0.052], [0.05, 0.058], [0.048, 0.05], [0.036, 0.03]], 0.008, 0.0015, 0, undefined, detail); k.rod([0, -0.008, -0.026], [0, -0.031, -0.022], 0.003, 0.002, 8); // Hammer, trigger
  k.paint(0x0d0f10, 0.6, 0.3); for (const x of [-0.0058, 0.0058]) k.box(0.0056, 0.0072, 0.006, [x, 0.0565, 0.004]); k.box(0.017, 0.003, 0.008, [0, 0.0535, 0.004]).box(0.0032, 0.011, 0.014, [0, 0.0545, -0.226]).paint(0xff5b2e, 0.4).box(0.0033, 0.005, 0.004, [0, 0.0572, -0.2195]);
}
export function addDrum(k: Kit, detail: boolean): void {
  const seg = detail ? 24 : 8; k.paint(0x4a5258, 0.24, 0.92).cyl(0.0215, 0.0215, 0.05, [0, 0, 0], [H, 0, 0], seg).cyl(0.004, 0.004, 0.07, [0, 0, -0.006], [H, 0, 0], 8); if (!detail) return;
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2, x = Math.sin(a), y = Math.cos(a); k.paint(BRASS, 0.28, 0.88).cyl(0.0058, 0.0058, 0.003, [x * 0.0135, y * 0.0135, 0.0255], [H, 0, 0], 12).paint(0x050505, 0.9).cyl(0.0056, 0.0056, 0.001, [x * 0.0135, y * 0.0135, -0.0253], [H, 0, 0], 12).paint(0x23282b, 0.35, 0.85).capsule(0.0038, 0.026, [Math.sin(a + 0.52) * 0.0208, Math.cos(a + 0.52) * 0.0208, -0.008], [H, 0, 0], 7); }
}

// ---- Grenade launcher

export const CHAMBERS: V = [0, 0.03, -0.12];
export function addLauncher(k: Kit, detail: boolean): void {
  const seg = detail ? 26 : 8;
  k.paint(OLIVE, 0.6, 0.3); along(k, 0.0265, -0.44, -0.18, 0.052, seg); k.paint(BLACK, 0.5, 0.5); along(k, 0.0295, -0.448, -0.42, 0.052, seg); along(k, 0.0295, -0.2, -0.18, 0.052, seg); bore(k, 0.021, -0.449, 0.052, seg);
  k.paint(OLIVE, 0.6, 0.3); cut(k, [[-0.19, 0.082], [-0.06, 0.098], [0.02, 0.07], [0.05, 0.05], [0.05, 0.0], [-0.056, 0.0], [-0.066, 0.082], [-0.18, 0.076]], 0.03, 0.006, 0, undefined, detail);
  k.paint(BLACK, 0.5, 0.5).cyl(0.054, 0.054, 0.008, [0, 0.03, -0.066], [H, 0, 0], seg).cyl(0.054, 0.054, 0.008, [0, 0.03, -0.176], [H, 0, 0], seg); grip(k, detail);
  k.paint(POLYMER, 0.75).round(0.028, 0.085, 0.032, 0.011, [0, -0.012, -0.32], [0.1, 0, 0]).round(0.034, 0.022, 0.05, 0.005, [0, 0.026, -0.32]);
  k.paint(STEEL, 0.45, 0.7); for (const x of [-0.013, 0.013]) k.rod([x, 0.04, 0.05], [x, 0.03, 0.23], 0.006, 0.006, 7); k.paint(0x1a1716, 0.9).round(0.04, 0.11, 0.02, 0.006, [0, -0.005, 0.235]);
  // Leaf sight and post
  k.paint(BLACK, 0.5, 0.5); for (const x of [-0.013, 0.013]) k.box(0.0035, 0.042, 0.004, [x, 0.112, -0.05]); k.box(0.029, 0.0035, 0.004, [0, 0.133, -0.05]).box(0.029, 0.0025, 0.004, [0, 0.106, -0.05]).box(0.0035, 0.046, 0.006, [0, 0.1, -0.42]).paint(0xff5b2e, 0.4).ball(0.0032, [0, 0.1225, -0.42], undefined, undefined, detail ? 12 : 5);
}
export function addChambers(k: Kit, detail: boolean): void {
  k.paint(0x3b4030, 0.5, 0.5).cyl(0.044, 0.044, 0.096, [0, 0, 0], [H, 0, 0], detail ? 26 : 8); const n = detail ? 6 : 0;
  for (let i = 0; i < n; i++) { const a = (i / 6) * Math.PI * 2; k.paint(OLIVE, 0.55, 0.35).cyl(0.0185, 0.0185, 0.098, [Math.sin(a) * 0.031, Math.cos(a) * 0.031, 0], [H, 0, 0], 16).paint(BRASS, 0.3, 0.85).cyl(0.0165, 0.0165, 0.002, [Math.sin(a) * 0.031, Math.cos(a) * 0.031, 0.05], [H, 0, 0], 16); }
}
/** What it throws: a stubby shell with a gold nose, pointing toward -Z. */
export function addGrenade(k: Kit, detail: boolean): void { const seg = detail ? 16 : 9; k.paint(BRASS, 0.35, 0.7).ball(0.032, [0, 0, -0.03], [1, 1, 1.25], undefined, seg).paint(OLIVE, 0.6, 0.3).cyl(0.032, 0.032, 0.07, [0, 0, 0.012], [H, 0, 0], seg).paint(BLACK, 0.6, 0.4).cyl(0.034, 0.034, 0.01, [0, 0, 0.042], [H, 0, 0], seg); }
