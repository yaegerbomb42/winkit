import * as THREE from "three";
import { stretchZ, type Looks } from "./fittings";
import { BLACK, BRIGHT, H } from "./gunparts";
import type { Kit, V } from "./kit";

/* The bow and the pocket minigun, built by hand for want of a free scan. Metres, -Z is forward, the origin is where the right hand is. */
const NOCK = -0.03, REST = -0.34, BOW_Z = -0.5, TIP: V = [0, 0.5, -0.37];
/** Where the nock of the arrow is with the string drawn, and at rest. */
export const BOW = { nock: NOCK, rest: REST };

/** Hunting recurve: laminated limbs, a carved riser, a shelf for the arrow. */
export function addBow(k: Kit, detail: boolean, l: Looks) {
  const first = k.count, n = detail ? 9 : 5, seg = detail ? 10 : 6;
  for (const s of [1, -1]) {
    // The limb sweeps toward the archer, then flicks forward at the tip
    const at = (t: number): V => [0, s * (0.13 + 0.37 * t), BOW_Z + 0.03 + 0.17 * t * t - 0.075 * Math.max(0, t - 0.72) * 4.2 * (t - 0.72) * 3.2];
    for (let i = 0; i < n; i++) { const a = at(i / n), b = at((i + 1) / n), w = 0.037 - 0.02 * (i / n), len = Math.hypot(b[1] - a[1], b[2] - a[2]) + 0.004, ang = Math.atan2(b[2] - a[2], b[1] - a[1]); k.paint(l.barrel === "long" ? 0x22262a : 0x3a2417, 0.42).box(w, len, 0.0075, [0, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], [ang, 0, 0]); k.paint(l.barrel === "long" ? 0x9aa0a4 : 0x8a5a2e, 0.4, l.barrel === "long" ? 0.8 : 0).box(w * 0.98, len, 0.004, [0, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 - 0.0055], [ang, 0, 0]); }
    k.paint(0x6b4020, 0.38).round(0.034, 0.14, 0.05, 0.014, [0, s * 0.095, BOW_Z + 0.008], [s * 0.12, 0, 0], detail ? 3 : 1).paint(0x20201f, 0.5, 0.6).box(0.04, 0.016, 0.022, [0, s * 0.155, BOW_Z + 0.024]);
    k.paint(0xd9c9a0, 0.7).cyl(0.0065, 0.0065, 0.02, [0, s * 0.488, BOW_Z + 0.13], undefined, 6);
  }
  const tall = limbs(l); if (tall !== 1) k.reshape(first, (p) => { const over = Math.abs(p.y) - LIMB; if (over > 0) p.y = Math.sign(p.y) * (LIMB + over * tall); });
  k.paint(l.grip === "wrap" ? 0xb59a63 : 0x2a1c14, 0.85).turned([[0.06, 0.012], [0.05, 0.0195], [0, 0.0175], [-0.045, 0.02], [-0.06, 0.012]], [0, -0.02, BOW_Z + 0.004], seg, [0.86, 1, 1.15]); if (detail) for (let i = 0; i < 7; i++) k.paint(l.grip === "wrap" ? 0x8c7242 : 0x3a281c, 0.9).cyl(0.0195, 0.0195, 0.004, [0, -0.056 + i * 0.012, BOW_Z + 0.004], undefined, 12);
  k.paint(0x6b4020, 0.38).round(0.03, 0.03, 0.05, 0.008, [0.006, 0.052, BOW_Z + 0.004]).paint(0x16181a, 0.5, 0.5).cyl(0.0035, 0.0035, 0.05, [-0.018, 0.105, BOW_Z - 0.02], [0, 0, H], 6).add(new THREE.TorusGeometry(0.017, 0.0014, 6, detail ? 26 : 8), [-0.05, 0.105, BOW_Z - 0.02]).paint(0xff5b2e, 0.3).ball(0.0024, [-0.05, 0.105, BOW_Z - 0.02]).cyl(0.0006, 0.0006, 0.016, [-0.05, 0.097, BOW_Z - 0.02], undefined, 5);
  bowExtras(k, detail, l);
}
/** Half the height of the middle part, which stays when the limbs get longer or shorter. */
const LIMB = 0.17, limbs = (l: Looks): number => (l.barrel === "long" ? 1.1 : l.barrel === "short" ? 0.8 : 1);
/** Where the string is tied. */
export const tipOf = (l: Looks): V => [TIP[0], LIMB + (TIP[1] - LIMB) * limbs(l), TIP[2]];
function bowExtras(k: Kit, detail: boolean, l: Looks): void {
  const x = -0.05, y = 0.105, z = BOW_Z - 0.02, seg = detail ? 28 : 8;
  if (l.optic === "pins") { k.paint(BLACK, 0.5, 0.5).add(new THREE.TorusGeometry(0.0235, 0.0026, 8, seg), [x, y, z]); for (const [i, c] of [0x7dff7a, 0xffd23e].entries()) k.paint(c, 0.3).ball(0.002, [x, y - 0.0075 - i * 0.0065, z]).cyl(0.0006, 0.0006, 0.012 - i * 0.004, [x, y - 0.0145 - i * 0.004, z], undefined, 5); }
  if (l.optic === "lens") { k.paint(BLACK, 0.5, 0.5).add(new THREE.CylinderGeometry(0.03, 0.03, 0.022, seg, 1, true), [x, y, z], [H, 0, 0]).add(new THREE.TorusGeometry(0.03, 0.0028, 8, seg), [x, y, z - 0.011]).add(new THREE.TorusGeometry(0.03, 0.0028, 8, seg), [x, y, z + 0.011]).round(0.02, 0.01, 0.014, 0.002, [-0.016, y, z + 0.004]); if (detail) k.paint(0x08090a, 0.9).add(new THREE.CylinderGeometry(0.0285, 0.0285, 0.022, 32, 1, true).scale(-1, 1, 1), [x, y, z], [H, 0, 0]); }
  if (l.grip === "rod") { k.paint(0x22262a, 0.35, 0.6).cyl(0.0052, 0.0052, 0.23, [0, -0.045, BOW_Z - 0.13], [H, 0, 0], detail ? 14 : 6).paint(BRIGHT, 0.3, 0.85); for (let i = 0; i < 3; i++) k.cyl(0.0135, 0.0135, 0.011, [0, -0.045, BOW_Z - 0.236 - i * 0.013], [H, 0, 0], detail ? 20 : 7); }
  const spare = l.magazine === "extended" ? 5 : l.magazine === "quick" ? 3 : 0; if (!spare) return; // Arrows clipped to the bow itself
  k.paint(0x2a1c14, 0.85).round(0.02, 0.05, 0.03, 0.006, [0.03, 0.12, BOW_Z + 0.012]).round(0.02, 0.05, 0.03, 0.006, [0.03, -0.12, BOW_Z + 0.012]); for (let i = 0; i < spare; i++) { const at = [0.036 + (i % 2) * 0.009, 0, BOW_Z + 0.002 + i * 0.0085] as const; k.paint(0x2a2622, 0.45, 0.1).cyl(0.003, 0.003, 0.52, [at[0], -0.02, at[2]], undefined, detail ? 8 : 4).paint(i % 2 ? 0xe8e2d2 : 0xff6a2a, 0.7).box(0.0012, 0.06, 0.017, [at[0], -0.24, at[2]]).box(0.017, 0.06, 0.0012, [at[0], -0.24, at[2]]); }
}
/** Carbon shaft, broadhead and three vanes, tip toward -Z, nock at the origin. */
export function addArrow(k: Kit, detail: boolean, broad = false) {
  if (broad) { k.paint(0xd5dadd, 0.18, 0.95); for (let i = 0; i < 2; i++) k.add(new THREE.ConeGeometry(0.024, 0.06, 4, 1).scale(1, 1, 0.05), [0, 0, -0.7], [-H, i * H, 0]); }
  k.paint(0x2a2622, 0.45, 0.1).cyl(0.0032, 0.0032, 0.68, [0, 0, -0.34], [H, 0, 0], detail ? 10 : 5); k.paint(0xb9bcc0, 0.25, 0.9).cyl(0.0004, 0.0046, 0.045, [0, 0, -0.7], [-H, 0, 0], detail ? 8 : 5); for (let i = 0; i < 3; i++) k.add(new THREE.ConeGeometry(0.014, 0.042, 3, 1).scale(0.08, 1, 1), [Math.sin(i * 2.094) * 0.002, Math.cos(i * 2.094) * 0.002, -0.694], [-H, i * 2.094, 0]);
  for (let i = 0; i < 3; i++) k.paint(i ? 0xe8e2d2 : 0xff6a2a, 0.7).add(new THREE.BoxGeometry(0.0012, 0.018, 0.07), [Math.sin(i * 2.094) * 0.0105, Math.cos(i * 2.094) * 0.0105, -0.06], [0, 0, -i * 2.094]); k.paint(0xff6a2a, 0.5).cyl(0.004, 0.004, 0.014, [0, 0, -0.004], [H, 0, 0], 6);
}
/** Body of the pocket minigun. The six barrels are built apart so they can turn. */
export function addMinigun(k: Kit, detail: boolean, l: Looks) {
  const seg = detail ? 24 : 9, y = 0.045;
  k.paint(0x26292b, 0.4, 0.75).cyl(0.031, 0.031, 0.075, [0, y, -0.075], [H, 0, 0], seg).cyl(0.034, 0.034, 0.012, [0, y, -0.112], [H, 0, 0], seg).cyl(0.024, 0.031, 0.03, [0, y, -0.024], [-H, 0, 0], seg).paint(0x5a6064, 0.35, 0.8).cyl(0.017, 0.02, 0.004, [0, y, -0.0075], [-H, 0, 0], seg).paint(0xb8892f, 0.35, 0.85).cyl(0.006, 0.006, 0.006, [0, y, -0.005], [H, 0, 0], 8);
  k.paint(0xb8892f, 0.35, 0.85).cyl(0.0325, 0.0325, 0.006, [0, y, -0.052], [H, 0, 0], seg).cyl(0.0325, 0.0325, 0.006, [0, y, -0.096], [H, 0, 0], seg);
  k.paint(0x1c1e20, 0.55, 0.4).round(0.03, 0.03, 0.055, 0.008, [0.036, y - 0.006, -0.062]).cyl(0.012, 0.012, 0.05, [0.041, y + 0.008, -0.06], [H, 0, 0], 12); // Motor
  k.paint(0x2c2925, 0.8).round(0.03, 0.085, 0.036, 0.012, [0, -0.035, 0.018], [-0.3, 0, 0]).round(0.028, 0.03, 0.06, 0.008, [0, 0.012, -0.02]); k.paint(0x15171a, 0.5, 0.6).box(0.006, 0.02, 0.006, [0, -0.006, -0.022], [0.3, 0, 0]);
  const q = l.magazine === "drum" ? 0.058 : l.magazine === "quick" ? 0.035 : 0.045, thick = l.magazine === "drum" ? 0.056 : 0.042; k.paint(0x515a3f, 0.65, 0.2).cyl(q, q, thick, [0, 0.017 - q, -0.075], [0, 0, H], seg).paint(0x3c432f, 0.7, 0.2).cyl(q * 0.67, q * 0.67, thick + 0.0025, [0, 0.017 - q, -0.075], [0, 0, H], seg); k.paint(0xd6a94a, 0.35, 0.8); for (let i = 0; i < (detail ? 7 : 3); i++) k.cyl(0.0036, 0.0036, 0.026, [0.028, 0.004 + i * 0.006, -0.055 - Math.sin(i * 0.5) * 0.008], [0, 0, H], 6);
  k.paint(0x26292b, 0.4, 0.75); for (const z of [-0.045, -0.105]) k.box(0.006, 0.034, 0.006, [0, y + 0.044, z]); k.paint(0x2c2925, 0.8).capsule(0.0065, 0.062, [0, y + 0.062, -0.075], [H, 0, 0], 8); // Top handle doubles as the sight
  if (!l.optic) k.paint(0xff5b2e, 0.4).ball(0.0022, [0, y + 0.0705, -0.108]);
  if (l.barrel === "suppressor") { k.paint(0x1c1e20, 0.6, 0.4).cyl(0.036, 0.036, 0.2, [0, y, -0.225], [H, 0, 0], seg, true); if (detail) { k.add(new THREE.CylinderGeometry(0.034, 0.034, 0.2, 30, 1, true).scale(-1, 1, 1), [0, y, -0.225], [H, 0, 0]); for (const z of [-0.325, -0.125]) k.add(new THREE.TorusGeometry(0.035, 0.002, 7, 34), [0, y, z]); k.paint(0x08090a, 0.9); for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) { const a = (i / 6) * Math.PI * 2; k.round(0.008, 0.0012, 0.024, 0.0005, [Math.sin(a) * 0.036, y + Math.cos(a) * 0.036, -0.29 + j * 0.042], [0, 0, -a]); } } }
}
export function addBarrels(k: Kit, detail: boolean, l: Looks) {
  const first = k.count;
  const seg = detail ? 12 : 5, y = 0.045; k.paint(0x33373a, 0.3, 0.9);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2, x = Math.cos(a) * 0.0165, q = Math.sin(a) * 0.0165; k.cyl(0.0052, 0.0052, 0.21, [x, y + q, -0.222], [H, 0, 0], seg); if (detail) k.paint(0x050505, 0.9).cyl(0.0032, 0.0032, 0.001, [x, y + q, -0.3275], [H, 0, 0], 8).paint(0x33373a, 0.3, 0.9); }
  k.paint(0x1d2022, 0.45, 0.8); for (const z of [-0.19, -0.3]) k.cyl(0.0245, 0.0245, 0.009, [0, y, z], [H, 0, 0], detail ? 24 : 8); k.cyl(0.005, 0.005, 0.2, [0, y, -0.21], [H, 0, 0], 6);
  if (l.barrel === "short") k.reshape(first, stretchZ(-0.13, 0.62)); else if (l.barrel === "heavy") k.reshape(first, (p) => { p.x *= 1.28; p.y = 0.045 + (p.y - 0.045) * 1.28; });
}
