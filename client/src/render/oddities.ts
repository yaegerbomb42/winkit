import * as THREE from "three";
import { WOOD, type Kit, type V } from "./kit";
import { BLACK, BRASS, BRIGHT, H, POLYMER, RED, STEEL, WALNUT, along, bore, grip, rail, ribs, sights } from "./gunparts";
import { cut } from "./sidearms";

/* The later guns that are loaded in ways of their own: double barrel, lever-action, crossbow, charge rifle. Everything where it sits on the gun; the parts that move are apart. */
const SILVER = 0x8f9498, BLUED = 0x2b3238, COPPER = 0xb06a3a, DARK = 0x0a0b0c, PALE = 0xa9afb4;
const butt = (k: Kit, detail: boolean, drop: number, end: number): void => { k.paint(WALNUT, 0.42, 0, WOOD); cut(k, [[0.03, 0.05], [0.075, 0.034], [end - 0.01, 0.022], [end, 0.014], [end, -0.09 - drop], [end - 0.012, -0.098 - drop], [0.12, -0.026], [0.03, -0.002]], 0.036, 0.01, 0, undefined, detail); if (detail) { k.paint(0x2c180c, 0.75); for (const x of [-0.0168, 0.0168]) for (let i = 0; i < 6; i++) k.box(0.0012, 0.0016, 0.05, [x, 0.022 - i * 0.0062, 0.082 + i * 0.002], [0.42, 0, 0]).box(0.0012, 0.0016, 0.05, [x, 0.022 - i * 0.0062, 0.082 + i * 0.002], [-0.2, 0, 0]); } };

// ---- Double barrel

/** Pin the barrels drop open on. */
export const BREAK: V = [0, 0.008, -0.13], SIDE = 0.0122;
export function addDouble(k: Kit, detail: boolean): void {
  k.paint(SILVER, 0.34, 0.85); cut(k, [[-0.135, 0.0], [-0.135, 0.018], [-0.088, 0.02], [-0.088, 0.058], [-0.07, 0.063], [0.0, 0.06], [0.036, 0.048], [0.05, 0.03], [0.05, 0.0]], 0.046, 0.007, 0, undefined, detail);
  if (detail) { k.paint(0x4c5256, 0.5, 0.8); for (const x of [-0.0232, 0.0232]) { for (let i = 0; i < 4; i++) k.add(new THREE.TorusGeometry(0.0055 + i * 0.0042, 0.0005, 4, 22, Math.PI * 1.3), [x, 0.028, -0.036], [0, H, i * 0.9]); k.add(new THREE.TorusGeometry(0.0075, 0.0005, 4, 20), [x, 0.03, 0.018], [0, H, 0]); } } // Engraving on the side plates
  // Lever to open it, two hammers, two triggers and a guard
  k.paint(BLUED, 0.35, 0.85); cut(k, [[-0.05, 0.057], [-0.04, 0.0632], [0.0, 0.0615], [0.018, 0.0555], [-0.04, 0.056]], 0.009, 0.0018, 0, undefined, detail); for (const x of [-0.0135, 0.0135]) cut(k, [[-0.008, 0.05], [0.004, 0.056], [0.02, 0.07], [0.03, 0.069], [0.022, 0.058], [0.014, 0.044], [0.0, 0.04]], 0.0068, 0.0014, x, undefined, detail);
  k.paint(BLUED, 0.4, 0.8); cut(k, [[-0.07, 0.002], [-0.07, -0.026], [-0.058, -0.036], [0.0, -0.036], [0.022, -0.018], [0.03, 0.002]], 0.011, 0.002, 0, [[-0.064, -0.002], [-0.064, -0.024], [-0.056, -0.031], [-0.002, -0.031], [0.016, -0.016], [0.022, -0.002]], detail);
  k.paint(BRIGHT, 0.35, 0.85); for (const z of [-0.043, -0.02]) k.rod([0, 0.0, z], [0, -0.025, z - 0.002], 0.003, 0.0022, 8);
  butt(k, detail, 0.0, 0.31); k.paint(0x3a1d14, 0.85).round(0.038, 0.114, 0.014, 0.005, [0, -0.038, 0.314]);
}
/** Everything that drops open. */
export function addBarrelPair(k: Kit, detail: boolean, bare = true): void {
  const seg = detail ? 26 : 8, y = 0.044; k.paint(BLUED, 0.28, 0.9); for (const x of [-SIDE, SIDE]) { along(k, 0.0118, -0.7, -0.09, y, seg, x); along(k, 0.0142, -0.2, -0.09, y, seg, x); }
  k.box(0.007, 0.006, 0.59, [0, 0.0565, -0.395]).box(0.01, 0.008, 0.56, [0, 0.034, -0.4]); if (detail) { k.paint(0x15181a, 0.7, 0.4); ribs(k, 46, -0.685, -0.105, [0.0072, 0.001, 0.003], 0.0597); }
  k.paint(0x050505, 0.95); for (const x of [-SIDE, SIDE]) k.cyl(0.0092, 0.0092, 0.002, [x, y, -0.7002], [H, 0, 0], seg).cyl(0.0094, 0.0094, 0.002, [x, y, -0.0898], [H, 0, 0], seg);
  if (bare) k.paint(0xffc25a, 0.3, 0.6).ball(0.003, [0, 0.0622, -0.69], undefined, undefined, detail ? 12 : 5); else rail(k, -0.19, -0.095, 0.062, detail);
  k.paint(WALNUT, 0.42, 0, WOOD); cut(k, [[-0.38, 0.036], [-0.385, 0.022], [-0.36, 0.01], [-0.16, 0.002], [-0.138, 0.01], [-0.138, 0.036]], 0.046, 0.01, 0, undefined, detail); if (detail) { k.paint(0x2c180c, 0.75); for (const x of [-0.0225, 0.0225]) for (let i = 0; i < 8; i++) k.box(0.0014, 0.018, 0.0016, [x, 0.02, -0.33 + i * 0.021], [0.6, 0, 0]).box(0.0014, 0.018, 0.0016, [x, 0.02, -0.33 + i * 0.021], [-0.6, 0, 0]); }
}
/** The two shells, heads flush with the breech. */
export function addShells(k: Kit, detail: boolean, color = RED): void { const seg = detail ? 18 : 6; for (const x of [-SIDE, SIDE]) { k.paint(color, 0.55); along(k, 0.0088, -0.15, -0.096, 0.044, seg, x); k.paint(BRASS, 0.28, 0.88); along(k, 0.0095, -0.106, -0.0885, 0.044, seg, x); if (detail) k.paint(0x7a5a24, 0.4, 0.8).cyl(0.0028, 0.0028, 0.001, [x, 0.044, -0.088], [H, 0, 0], 10); } }

// ---- Lever-action

/** Where the lever hangs. */
export const LEVER: V = [0, -0.002, -0.05];
export function addLever(k: Kit, detail: boolean, bare = true): void {
  const seg = detail ? 18 : 7;
  k.paint(0x8f7440, 0.36, 0.8); cut(k, [[-0.165, 0.0], [-0.165, 0.058], [-0.15, 0.066], [-0.01, 0.066], [0.026, 0.056], [0.046, 0.038], [0.046, 0.0]], 0.036, 0.005, 0, undefined, detail);
  k.paint(BLUED, 0.3, 0.88).cyl(0.0128, 0.0128, 0.6, [0, 0.048, -0.455], [H, 0.3927, 0], 8); along(k, 0.0098, -0.54, -0.16, 0.021, seg); k.cyl(0.0106, 0.0106, 0.012, [0, 0.021, -0.545], [H, 0, 0], seg); bore(k, 0.0068, -0.7555, 0.048, seg);
  k.paint(BLUED, 0.3, 0.88).round(0.033, 0.05, 0.014, 0.004, [0, 0.035, -0.425]).round(0.026, 0.046, 0.012, 0.004, [0, 0.035, -0.525]);
  k.paint(WALNUT, 0.42, 0, WOOD); cut(k, [[-0.42, 0.012], [-0.42, 0.048], [-0.162, 0.052], [-0.162, 0.0], [-0.4, 0.004]], 0.04, 0.009, 0, undefined, detail);
  if (detail) { // Loading gate, case at the port, screws, saddle ring
    k.paint(BLUED, 0.35, 0.85).round(0.003, 0.016, 0.04, 0.0014, [0.0178, 0.022, -0.085]).paint(DARK, 0.7).round(0.003, 0.012, 0.05, 0.001, [0.0175, 0.05, -0.095]).paint(BRASS, 0.3, 0.85).capsule(0.0042, 0.03, [0.0158, 0.05, -0.095], [H, 0, 0], 10);
    k.paint(0x6e5426, 0.4, 0.8); for (const [y, z] of [[0.012, -0.14], [0.042, -0.02], [0.012, 0.03]] as const) k.cyl(0.0036, 0.0036, 0.0372, [0, y, z], [0, 0, H], 12); k.paint(BRIGHT, 0.35, 0.8).add(new THREE.TorusGeometry(0.0095, 0.0011, 6, 22), [-0.0205, 0.014, 0.012], [0.2, 0.35, 0]);
  }
  k.paint(BLUED, 0.35, 0.85); cut(k, [[0.0, 0.05], [0.014, 0.058], [0.034, 0.0665], [0.056, 0.0685], [0.052, 0.061], [0.028, 0.044]], 0.009, 0.0016, 0, undefined, detail); // Hammer
  butt(k, detail, 0.008, 0.31); k.paint(0x8f7440, 0.38, 0.8).round(0.037, 0.12, 0.008, 0.003, [0, -0.041, 0.311]);
  k.paint(BLUED, 0.4, 0.7).box(0.003, 0.02, 0.012, [0, 0.0695, -0.735]).box(0.012, 0.005, 0.02, [0, 0.0625, -0.735]).paint(0xffc25a, 0.3, 0.6).ball(0.0028, [0, 0.0805, -0.734], undefined, undefined, detail ? 12 : 5);
  if (!bare) { rail(k, -0.15, -0.02, 0.069, detail); return; } k.paint(BLUED, 0.4, 0.7).box(0.022, 0.006, 0.02, [0, 0.0645, -0.22]); for (const s of [-1, 1]) cut(k, [[-0.224, 0.066], [-0.224, 0.0805], [-0.217, 0.0805], [-0.217, 0.066]], 0.0072, 0.0012, s * 0.0068, undefined, detail);
}
/** The loop, with the trigger guard in front of it. The bolt comes back as it goes down. `wide` for a hand in a glove. */
export function addLoop(k: Kit, detail: boolean, wide = false, wrapped = false): void {
  const w = wide ? 0.03 : 0; k.paint(wrapped ? 0x4a2c1a : BLUED, wrapped ? 0.85 : 0.35, wrapped ? 0 : 0.85);
  cut(k, [[-0.066, 0.002], [-0.066, -0.026], [-0.054, -0.037], [-0.012, -0.039], [0.008, -0.044 - w], [0.075 + w * 0.4, -0.092 - w], [0.1 + w * 0.5, -0.094 - w], [0.108 + w * 0.5, -0.078 - w * 0.4], [0.052, -0.026], [0.032, -0.006], [0.02, 0.002]], wrapped ? 0.014 : 0.0105, 0.0028, 0, [[0.016, -0.036], [0.022, -0.045 - w], [0.076 + w * 0.4, -0.0825 - w], [0.094 + w * 0.4, -0.083 - w], [0.097 + w * 0.4, -0.077 - w * 0.5], [0.046, -0.03]], detail);
  k.paint(BRIGHT, 0.35, 0.85).rod([0, 0.0, -0.03], [0, -0.024, -0.033], 0.003, 0.0022, 8);
}

// ---- Crossbow

/** Where the string rests and where it is held; half the width of the bow. */
export const NUT = -0.115, SLACK = -0.31, SPAN = 0.235, STRING_Y = 0.0555, TIP_Z = -0.325;
export function addCrossbow(k: Kit, detail: boolean, bare = true, span = 1, steel = false): void {
  const seg = detail ? 18 : 7;
  k.paint(0x353a34, 0.62, 0.1); cut(k, [[-0.43, 0.012], [-0.43, 0.04], [-0.42, 0.048], [-0.1, 0.048], [-0.085, 0.062], [0.04, 0.062], [0.06, 0.05], [0.06, 0.002], [-0.08, -0.004], [-0.16, 0.004], [-0.4, 0.004]], 0.04, 0.006, 0, undefined, detail);
  k.paint(DARK, 0.5, 0.4).box(0.009, 0.002, 0.31, [0, 0.0482, -0.27]).paint(BRIGHT, 0.3, 0.85); for (const x of [-0.007, 0.007]) k.box(0.0025, 0.003, 0.31, [x, 0.049, -0.27]); // Groove the bolt lies in
  k.paint(BRIGHT, 0.35, 0.85).cyl(0.008, 0.008, 0.016, [0, 0.05, -0.106], [0, 0, H], seg).paint(0x353a34, 0.62, 0.1); for (const x of [-0.016, 0.016]) cut(k, [[-0.112, 0.045], [-0.1, 0.082], [0.036, 0.082], [0.05, 0.05]], 0.006, 0.0015, x, undefined, detail);
  rail(k, -0.1, 0.036, 0.085, detail); if (bare) sights(k, detail, 0.091, -0.092, 0.026);
  // Two split limbs a side with a wheel at each tip
  k.paint(BLACK, 0.45, 0.55).round(0.078, 0.034, 0.05, 0.006, [0, 0.032, -0.425]); const n = detail ? 7 : 3;
  for (const s of [1, -1]) {
    const at = (t: number): V => [s * (0.036 + (SPAN - 0.036) * span * t), 0, -0.43 + (TIP_Z + 0.43) * t * t]; for (const y of [0.022, 0.044]) for (let i = 0; i < n; i++) { const a = at(i / n), b = at((i + 1) / n), l = Math.hypot(b[0] - a[0], b[2] - a[2]) + 0.004; k.paint(steel ? 0x80888d : 0x1c1f1e, steel ? 0.3 : 0.4, steel ? 0.9 : 0.15).box(l, 0.013 - 0.004 * (i / n), steel ? 0.009 : 0.0065, [(a[0] + b[0]) / 2, y, (a[2] + b[2]) / 2], [0, -Math.atan2(b[2] - a[2], b[0] - a[0]), 0]); }
    const tip = at(1); k.paint(0xc8642a, 0.4, 0.5).cyl(0.021, 0.021, 0.0055, [tip[0], 0.033, tip[2]], undefined, detail ? 26 : 9).paint(DARK, 0.7).cyl(0.0135, 0.0135, 0.0062, [tip[0], 0.033, tip[2]], undefined, detail ? 22 : 8).paint(BRIGHT, 0.3, 0.85).cyl(0.004, 0.004, 0.034, [tip[0], 0.033, tip[2]], undefined, 10);
    k.paint(0xd8d2bd, 0.8).rod([tip[0] - s * 0.012, 0.031, tip[2] - 0.012], [-tip[0] + s * 0.02, 0.0285 + s * 0.0022, tip[2] - 0.004], 0.0011, 0.0011, 5); // Cables crossing under the groove
  }
  k.paint(STEEL, 0.4, 0.8).add(new THREE.TorusGeometry(0.03, 0.004, 8, detail ? 26 : 9), [0, 0.022, -0.468], [H, 0, 0]).paint(POLYMER, 0.72, 0.08); cut(k, [[-0.37, 0.01], [-0.375, -0.012], [-0.36, -0.024], [-0.21, -0.026], [-0.19, -0.012], [-0.18, 0.01]], 0.046, 0.009, 0, undefined, detail); if (detail) ribs(k, 9, -0.35, -0.22, [0.048, 0.02, 0.0045], -0.012);
  grip(k, detail); k.paint(0x353a34, 0.62, 0.1); cut(k, [[0.055, 0.052], [0.27, 0.05], [0.29, 0.042], [0.29, -0.06], [0.275, -0.066], [0.16, -0.028], [0.1, 0.006], [0.055, 0.006]], 0.034, 0.008, 0, [[0.13, 0.03], [0.255, 0.032], [0.255, -0.034], [0.18, -0.012]], detail); k.paint(0x1a1716, 0.9).round(0.037, 0.116, 0.015, 0.005, [0, -0.009, 0.297]);
}
/** One bolt, nock at the origin and tip toward -Z, with the charge behind its point. */
export function addQuarrel(k: Kit, detail: boolean, charge = 1, broad = false): void {
  const seg = detail ? 12 : 5; k.paint(0x2a2622, 0.45, 0.1); along(k, 0.0038, -0.27, 0, 0, seg); k.paint(0xc03a22, 0.45, 0.2); along(k, 0.0062 * charge, -0.3, -0.262, 0, seg); k.paint(BRIGHT, 0.25, 0.9).cyl(0.0004, 0.0058, 0.03, [0, 0, -0.315], [-H, 0, 0], seg); if (broad) for (let i = 0; i < 3; i++) k.add(new THREE.ConeGeometry(0.015, 0.044, 3, 1).scale(0.08, 1, 1), [0, 0, -0.318], [-H, i * 2.094, 0]);
  for (let i = 0; i < 3; i++) k.paint(i ? 0xe8e2d2 : 0xff6a2a, 0.7).box(0.0012, 0.013, 0.05, [Math.sin(i * 2.094 + 1.047) * 0.008, Math.cos(i * 2.094 + 1.047) * 0.008, -0.036], [0, 0, -i * 2.094 - 1.047]);
}
/** Spare bolts clipped under the left side. */
export function addSpares(k: Kit, detail: boolean): void { for (let i = 0; i < 3; i++) { const was = k.base.clone(); k.base.multiply(new THREE.Matrix4().makeTranslation(-0.027, 0.002 + i * 0.013, 0.0)); addQuarrel(k, detail && i === 2); k.base.copy(was); } k.paint(BLACK, 0.6, 0.2).round(0.016, 0.044, 0.018, 0.003, [-0.026, 0.015, -0.1]).round(0.016, 0.044, 0.018, 0.003, [-0.026, 0.015, -0.2]); }

// ---- Charge rifle

export const RAIL_Y = 0.042, COILS = [-0.32, -0.4, -0.48, -0.56, -0.64] as const;
export function addRail(k: Kit, detail: boolean): void {
  const seg = detail ? 22 : 7;
  k.paint(PALE, 0.45, 0.45); cut(k, [[-0.27, 0.004], [-0.285, 0.03], [-0.27, 0.066], [-0.245, 0.074], [0.03, 0.074], [0.066, 0.056], [0.072, 0.02], [0.06, 0.002], [-0.06, -0.004], [-0.2, -0.004]], 0.05, 0.009, 0, undefined, detail);
  k.paint(0x1f2427, 0.5, 0.5); cut(k, [[-0.225, 0.014], [-0.235, 0.032], [-0.215, 0.054], [-0.02, 0.054], [0.01, 0.034], [0.0, 0.014]], 0.053, 0.003, 0, undefined, detail);
  // Two rails with the coils between them; the light runs down the middle, drawn by whoever holds it
  k.paint(0x2a2f33, 0.32, 0.85).box(0.016, 0.011, 0.47, [0, RAIL_Y + 0.022, -0.49]).box(0.016, 0.011, 0.47, [0, RAIL_Y - 0.022, -0.49]).round(0.03, 0.066, 0.03, 0.006, [0, RAIL_Y, -0.715]).paint(DARK, 0.9).box(0.011, 0.03, 0.032, [0, RAIL_Y, -0.716]);
  for (const z of COILS) { k.paint(COPPER, 0.32, 0.85); if (detail) for (let i = 0; i < 4; i++) k.add(new THREE.TorusGeometry(0.0285, 0.0026, 7, 34), [0, RAIL_Y, z - 0.0075 + i * 0.005]); else k.cyl(0.031, 0.031, 0.02, [0, RAIL_Y, z], [H, 0, 0], 8, true); k.paint(0x1f2427, 0.5, 0.5).round(0.012, 0.07, 0.026, 0.003, [0, RAIL_Y, z], undefined, 1); }
  k.paint(0x1f2427, 0.55, 0.35); cut(k, [[-0.4, 0.012], [-0.41, -0.006], [-0.395, -0.022], [-0.29, -0.026], [-0.26, -0.006], [-0.26, 0.014]], 0.05, 0.009, 0, undefined, detail); if (detail) { k.paint(0x111315, 0.85); ribs(k, 7, -0.385, -0.295, [0.052, 0.012, 0.005], -0.012); }
  k.paint(COPPER, 0.35, 0.8); for (const x of [-0.0275, 0.0275]) k.rod([x, 0.05, -0.05], [x, 0.052, -0.24], 0.0036, 0.0036, 8).rod([x, 0.052, -0.24], [x * 0.7, 0.06, -0.3], 0.0036, 0.0036, 8); if (detail) { k.paint(0xd6b23a, 0.6); for (const x of [-0.0268, 0.0268]) for (let i = 0; i < 4; i++) k.box(0.001, 0.012, 0.005, [x, 0.022, -0.2 + i * 0.012], [0.6, 0, 0]); }
  k.paint(0x1f2427, 0.5, 0.5); for (const x of [-0.017, 0.017]) along(k, 0.0105, 0.055, 0.15, 0.04, seg, x); // Capacitors behind the grip
  k.paint(PALE, 0.45, 0.45); cut(k, [[0.06, 0.028], [0.075, 0.066], [0.27, 0.064], [0.3, 0.05], [0.3, -0.062], [0.282, -0.07], [0.2, -0.036], [0.13, 0.016]], 0.036, 0.008, 0, [[0.16, 0.024], [0.262, 0.03], [0.262, -0.036], [0.215, -0.014]], detail); k.paint(0x1a1716, 0.9).round(0.04, 0.124, 0.015, 0.005, [0, -0.007, 0.306]);
  rail(k, -0.2, 0.03, 0.077, detail); k.paint(0x1f2427, 0.5, 0.45); cut(k, [[-0.118, 0.078], [-0.108, 0.096], [-0.03, 0.096], [-0.02, 0.078]], 0.022, 0.003, 0, [[-0.092, 0.083], [-0.088, 0.09], [-0.05, 0.09], [-0.046, 0.083]], detail); grip(k, detail);
}
/** What it runs on: a cell pushed up in front of the trigger. */
export function addCell(k: Kit, detail: boolean): void {
  k.paint(0x1f2427, 0.45, 0.5).round(0.036, 0.084, 0.066, 0.006, [0, -0.038, -0.12]).paint(PALE, 0.45, 0.45).round(0.04, 0.012, 0.07, 0.004, [0, -0.08, -0.12]).paint(COPPER, 0.32, 0.85).box(0.03, 0.006, 0.05, [0, 0.006, -0.12]);
  k.paint(0x7fd6ff, 0.12); for (const x of [-0.0182, 0.0182]) for (let i = 0; i < 3; i++) k.round(0.0014, 0.01, 0.042, 0.0006, [x, -0.024 - i * 0.016, -0.12]); if (detail) k.paint(BRIGHT, 0.4, 0.8).add(new THREE.TorusGeometry(0.009, 0.0018, 7, 20, Math.PI), [0, -0.086, -0.12], [Math.PI, H, 0]);
}
