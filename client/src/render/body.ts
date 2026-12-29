import * as THREE from "three";
import { Kit, WEBBING } from "./kit";

/* The shape of a soldier. Every bone's parts are built around its joint: limbs hang down their own -Y, and the front is -Z. */
export const B = { hips: 0, chest: 1, head: 2, armUL: 3, armLL: 4, armUR: 5, armLR: 6, thighL: 7, shinL: 8, footL: 9, thighR: 10, shinR: 11, footR: 12, gun: 13 } as const;
export const BONES = 14, THIGH = 0.45, SHIN = 0.44, UPPER = 0.29, FORE = 0.27, ANKLE = 0.09;
const H = Math.PI / 2;
const CLOTH = 0x706a55, CARRIER = 0x55482f, POUCH = 0x5e5036, STRAP = 0x3a3223, HELMET = 0x5a5541, TAPE = 0xd9d4c6, SKIN = 0xa87c5e, GLOVE = 0x2e2b26, KNIT = 0x3a3730, BLACK = 0x1a1b1c, BOOT = 0x4a3a27, SOLE = 0x17150f;

/** `detail` is for people within a few steps; the plain one has the same outline and a fraction of the triangles. */
export function buildBody(detail: boolean): THREE.BufferGeometry {
  const k = new Kit(), seg = detail ? 14 : 7; k.corner = 1;
  hips(k, seg, detail); chest(k, seg, detail); if (detail) webbing(k); head(k, seg, detail);
  for (const s of [-1, 1] as const) { arm(k, s, seg, detail); leg(k, s, seg, detail); }
  return k.build();
}
function hips(k: Kit, seg: number, detail: boolean): void {
  k.bone = B.hips; k.paint(CLOTH, 0.92, 0, 1).round(0.305, 0.21, 0.205, 0.08, [0, 0.03, 0]).add(new THREE.CapsuleGeometry(0.112, 0.1, 3, seg + 2), [0, 0.2, 0], undefined, [1.34, 1.1, 1]); // The second fills the bend when leaning
  k.paint(STRAP, 0.8, 0, WEBBING).round(0.318, 0.048, 0.232, 0.05, [0, 0.105, 0], undefined, detail ? 2 : 1); k.paint(POUCH, 0.88, 0, WEBBING).round(0.1, 0.125, 0.06, 0.018, [-0.15, 0.03, 0.05]).round(0.06, 0.115, 0.1, 0.018, [0.182, 0.04, 0.02]);
  if (!detail) return;
  k.paint(BLACK, 0.4, 0.5).round(0.045, 0.036, 0.012, 0.004, [0, 0.105, -0.118]); k.paint(POUCH, 0.85, 0, WEBBING).round(0.104, 0.045, 0.066, 0.012, [-0.15, 0.078, 0.05]).round(0.066, 0.04, 0.104, 0.012, [0.182, 0.085, 0.02]);
  k.paint(0xb23a2e, 0.7).box(0.026, 0.026, 0.002, [-0.15, 0.03, 0.0815]).paint(TAPE, 0.7).box(0.018, 0.006, 0.003, [-0.15, 0.03, 0.082]).box(0.006, 0.018, 0.003, [-0.15, 0.03, 0.082]); // First aid
}
function chest(k: Kit, seg: number, detail: boolean): void {
  const n = detail ? 2 : 1;
  k.bone = B.chest; k.paint(CLOTH, 0.92, 0, 1).turned([[0.235, 0.05], [0.22, 0.1], [0.185, 0.16], [0.13, 0.182], [0.02, 0.178], [-0.1, 0.164], [-0.2, 0.156], [-0.26, 0.148]], [0, 0, 0], seg + 4, [1, 1, 0.72]);
  // Plates front and back in a carrier, a belt round the ribs, a pack
  k.paint(CARRIER, 0.9, 0, WEBBING).round(0.285, 0.35, 0.07, 0.03, [0, -0.02, -0.118], undefined, n).round(0.31, 0.36, 0.07, 0.03, [0, -0.02, 0.115], undefined, n).round(0.372, 0.15, 0.255, 0.06, [0, -0.13, 0], undefined, n).round(0.255, 0.33, 0.1, 0.035, [0, 0.0, 0.178], undefined, n);
  for (const x of [-0.112, 0.112]) k.round(0.06, 0.026, 0.27, 0.011, [x, 0.172, 0]).round(0.055, 0.026, 0.06, 0.011, [x, 0.152, -0.13], [0.7, 0, 0]);
  for (const x of [-0.09, 0, 0.09]) k.paint(POUCH, 0.9, 0, WEBBING).round(0.08, 0.115, 0.05, 0.012, [x, -0.1, -0.168]);
  k.paint(BLACK, 0.6).round(0.05, 0.12, 0.04, 0.01, [-0.13, 0.075, -0.16]).cyl(0.0035, 0.0035, 0.22, [-0.142, 0.235, -0.14], undefined, 5);
  k.paint(KNIT, 0.95, 0, WEBBING).turned([[0.29, 0.05], [0.275, 0.066], [0.235, 0.078], [0.205, 0.07]], [0, 0, 0], seg); // Neck gaiter
}
/** What only shows up close: rows of webbing, magazines in their pouches, straps, buckles and a sling. */
function webbing(k: Kit): void {
  k.bone = B.chest; k.paint(STRAP, 0.85, 0, WEBBING); for (let i = 0; i < 3; i++) k.box(0.262, 0.013, 0.005, [0, 0.115 - i * 0.033, -0.1545]);
  for (let i = 0; i < 7; i++) k.box(0.225, 0.013, 0.005, [0, 0.125 - i * 0.042, 0.2295]);
  for (const x of [-0.186, 0.186]) for (let i = 0; i < 3; i++) k.box(0.004, 0.013, 0.17, [x, -0.09 - i * 0.036, 0]);
  for (const x of [-0.09, 0, 0.09]) { k.paint(0x26282a, 0.5, 0.3).round(0.026, 0.06, 0.03, 0.004, [x - 0.016, -0.028, -0.166]).round(0.026, 0.05, 0.03, 0.004, [x + 0.016, -0.032, -0.166]); k.paint(STRAP, 0.85, 0, WEBBING).box(0.083, 0.012, 0.053, [x, -0.062, -0.168]).box(0.014, 0.06, 0.004, [x, -0.036, -0.193]); }
  k.paint(POUCH, 0.9, 0, WEBBING).round(0.12, 0.062, 0.03, 0.009, [0.045, 0.052, -0.163]).paint(0x2c3a2a, 0.9, 0, WEBBING).box(0.066, 0.034, 0.003, [0.045, 0.054, -0.1795]).paint(TAPE, 0.8).box(0.05, 0.004, 0.0036, [0.045, 0.06, -0.18]).box(0.036, 0.004, 0.0036, [0.045, 0.05, -0.18]);
  k.paint(BLACK, 0.45, 0.4).round(0.02, 0.014, 0.012, 0.003, [-0.13, 0.142, -0.166]).ball(0.0075, [-0.142, 0.345, -0.14], undefined, undefined, 8); for (const x of [-0.112, 0.112]) k.round(0.034, 0.02, 0.01, 0.003, [x, 0.134, -0.163], [0.5, 0, 0]);
  k.paint(STRAP, 0.8, 0, WEBBING).rod([-0.13, 0.185, -0.06], [0.06, -0.03, -0.185], 0.009, 0.009, 6).rod([-0.13, 0.185, -0.06], [-0.06, 0.12, 0.225], 0.009, 0.009, 6); // Sling
  k.paint(CLOTH, 0.93, 0, 1).add(new THREE.TorusGeometry(0.093, 0.016, 7, 22), [0, 0.216, 0.004], [H - 0.12, 0, 0], [1, 1, 1]); // Collar
}
function head(k: Kit, seg: number, detail: boolean): void {
  k.bone = B.head; k.paint(KNIT, 0.95, 0, WEBBING).ball(0.1, [0, 0, 0], [0.86, 1.12, 1], undefined, seg).round(0.088, 0.07, 0.078, 0.03, [0, -0.066, -0.05], undefined, detail ? 2 : 1);
  k.paint(SKIN, 0.62).round(0.134, 0.052, 0.04, 0.016, [0, 0.01, -0.079], undefined, detail ? 2 : 1);
  k.paint(0x0c0e10, 0.08, 0.35).round(0.146, 0.04, 0.03, 0.013, [0, 0.016, -0.092], undefined, detail ? 2 : 1);
  // High-cut helmet, worn level so that the eyes are clear of it
  k.paint(HELMET, 0.85, 0, 1).add(new THREE.SphereGeometry(0.127, seg + 6, detail ? 12 : 6, 0, Math.PI * 2, 0, Math.PI * 0.53), [0, 0.044, 0.01], [0.13, 0, 0], [0.92, 0.98, 1.08]);
  k.paint(BLACK, 0.6, 0.2).round(0.042, 0.044, 0.018, 0.005, [0, 0.112, -0.118], [-0.42, 0, 0]); for (const s of [-1, 1]) k.round(0.026, 0.075, 0.062, 0.014, [s * 0.108, -0.004, 0.012], undefined, detail ? 2 : 1);
  k.paint(TAPE, 0.9).box(0.15, 0.012, 0.012, [0, 0.06, 0.141], [-0.1, 0, 0]); if (!detail) return;
  k.paint(SKIN, 0.6).add(new THREE.ConeGeometry(0.0125, 0.04, 8), [0, -0.004, -0.1], [-0.25, 0, 0]); // Nose
  k.paint(BLACK, 0.55, 0.3); for (const s of [-1, 1]) { k.round(0.008, 0.018, 0.12, 0.003, [s * 0.119, 0.062, 0.01], [0.08, 0, 0]).round(0.012, 0.012, 0.05, 0.004, [s * 0.074, 0.02, -0.07]); k.capsule(0.0042, 0.075, [s * 0.09, -0.045, -0.048], [0.55, 0, s * -0.42], 6); } // Rails, spectacle arms, ear cup mounts
  k.box(0.012, 0.04, 0.036, [0, 0.016, -0.0935]).paint(STRAP, 0.85, 0, WEBBING); for (const s of [-1, 1]) k.rod([s * 0.1, 0.03, -0.02], [s * 0.035, -0.096, -0.066], 0.0055, 0.0055, 6); k.round(0.075, 0.018, 0.03, 0.007, [0, -0.099, -0.07]); // Chin strap
  k.paint(BLACK, 0.6).capsule(0.003, 0.07, [-0.082, -0.05, -0.075], [1.15, -0.55, 0], 6).ball(0.008, [-0.05, -0.062, -0.102], undefined, undefined, 8); // Microphone
  k.paint(HELMET, 0.85, 0, WEBBING).round(0.062, 0.05, 0.03, 0.01, [0, 0.074, 0.143], [-0.12, 0, 0]).paint(0x35ff8a, 0.4).box(0.01, 0.006, 0.004, [0.03, 0.118, 0.123]); // Counterweight and a marker light
}
/** Shoulder, biceps and forearm under a sleeve that gathers at the elbow and the wrist. */
function arm(k: Kit, s: -1 | 1, seg: number, detail: boolean): void {
  k.bone = s < 0 ? B.armUL : B.armUR;
  const upper: [number, number][] = [[0.05, 0], [0.047, 0.028], [0.03, 0.052], [0, 0.064], [-0.05, 0.0635], [-0.12, 0.0585], [-0.18, 0.054], [-0.235, 0.0515], [-0.262, 0.0545], [-0.29, 0.05], [-0.32, 0.045], [-0.335, 0]];
  k.paint(CLOTH, 0.92, 0, 1).turned(upper, [0, 0, 0], seg, [0.95, 1, 1.06]); if (detail) k.paint(s < 0 ? 0x2c3a2a : POUCH, 0.9, 0, WEBBING).round(0.008, 0.055, 0.07, 0.003, [s * 0.0605, -0.075, 0]).paint(TAPE, 0.8).box(0.002, 0.005, 0.046, [s * 0.0655, -0.066, 0]).box(0.002, 0.005, 0.034, [s * 0.0655, -0.08, 0]);
  k.bone = s < 0 ? B.armLL : B.armLR;
  k.paint(CLOTH, 0.92, 0, 1).turned([[0.045, 0], [0.036, 0.034], [0, 0.0495], [-0.03, 0.0525], [-0.075, 0.049], [-0.14, 0.0435], [-0.19, 0.037], [-0.205, 0.0405], [-0.222, 0.0395], [-0.235, 0.034], [-0.238, 0]], [0, 0, 0], seg, [1, 1, 1]);
  k.paint(CARRIER, 0.7, 0, WEBBING).round(0.078, 0.1, 0.045, 0.02, [0, 0.005, 0.034]); // Elbow pad
  k.paint(GLOVE, 0.85, 0, WEBBING).turned([[-0.215, 0.032], [-0.25, 0.03]], [0, 0, 0], seg).round(0.044, 0.092, 0.08, 0.02, [0, -FORE - 0.012, 0], undefined, detail ? 2 : 1); for (let i = 0; i < 4; i++) k.capsule(0.0102, 0.03, [-0.012, -FORE - 0.058, -0.03 + i * 0.02], [0, 0, 0.5], detail ? 8 : 4);
  k.capsule(0.0112, 0.032, [0.012, -FORE - 0.018, -0.05], [0.6, 0, 0], detail ? 8 : 4); if (!detail) return;
  k.paint(BLACK, 0.55).round(0.012, 0.026, 0.066, 0.005, [s * 0.021, -FORE - 0.03, -0.001]); // Knuckles
  if (s < 0) k.paint(BLACK, 0.5).turned([[-0.196, 0.041], [-0.216, 0.0415]], [0, 0, 0], 16).cyl(0.017, 0.017, 0.01, [-0.045, -0.206, 0], [0, 0, H], 16).paint(0x7fd6c4, 0.15).cyl(0.0125, 0.0125, 0.002, [-0.0505, -0.206, 0], [0, 0, H], 16); // Watch
}
/** Thigh, knee and calf, with the trouser gathered over the boot. */
function leg(k: Kit, s: -1 | 1, seg: number, detail: boolean): void {
  k.bone = s < 0 ? B.thighL : B.thighR; k.paint(CLOTH, 0.93, 0, 1).turned([[0.09, 0], [0.08, 0.055], [0.04, 0.092], [-0.04, 0.099], [-0.14, 0.092], [-0.26, 0.079], [-0.34, 0.07], [-0.375, 0.0725], [-0.44, 0.064], [-0.49, 0.05], [-0.5, 0]], [0, 0, 0], seg, [0.93, 1, 1.06]);
  if (s > 0) { k.paint(STRAP, 0.8, 0, WEBBING).turned([[-0.105, 0.098], [-0.13, 0.096]], [0, 0, 0], seg, [0.96, 1, 1.09]); k.paint(BLACK, 0.6).round(0.036, 0.16, 0.075, 0.012, [0.104, -0.15, 0.004]); if (detail) k.paint(0x26282a, 0.6, 0.2).round(0.026, 0.06, 0.036, 0.007, [0.106, -0.055, 0.022], [0.3, 0, 0]).paint(STRAP, 0.8, 0, WEBBING).box(0.04, 0.012, 0.08, [0.104, -0.1, 0.004]); } // Holster
  else k.paint(CLOTH, 0.9, 0, 1).round(0.045, 0.15, 0.12, 0.018, [-0.082, -0.21, 0.008]);
  if (detail && s < 0) k.paint(CLOTH, 0.88, 0, 1).round(0.05, 0.034, 0.126, 0.008, [-0.083, -0.145, 0.008]).paint(STRAP, 0.7).cyl(0.006, 0.006, 0.003, [-0.109, -0.15, 0.03], [0, 0, H], 8).cyl(0.006, 0.006, 0.003, [-0.109, -0.15, -0.014], [0, 0, H], 8);
  k.bone = s < 0 ? B.shinL : B.shinR; k.paint(CLOTH, 0.93, 0, 1).turned([[0.055, 0], [0.045, 0.045], [0, 0.065], [-0.07, 0.068], [-0.14, 0.071], [-0.22, 0.065], [-0.28, 0.06], [-0.31, 0.069], [-0.335, 0.067], [-0.352, 0.052], [-0.362, 0.04]], [0, 0, 0.01], seg, [0.95, 1, 1.04]);
  k.paint(CARRIER, 0.7, 0, WEBBING).round(0.1, 0.13, 0.045, 0.021, [0, -0.005, -0.055], undefined, detail ? 2 : 1).paint(BLACK, 0.55).round(0.068, 0.07, 0.028, 0.013, [0, -0.005, -0.073], undefined, detail ? 2 : 1); if (detail) k.paint(STRAP, 0.85, 0, WEBBING).turned([[-0.036, 0.0705], [-0.05, 0.0712]], [0, 0, 0.01], seg, [0.96, 1, 1.05]);
  k.bone = s < 0 ? B.footL : B.footR; k.paint(BOOT, 0.82, 0, WEBBING).turned([[0.13, 0.052], [0.12, 0.054], [0.06, 0.05], [0, 0.049], [-0.04, 0.047]], [0, 0, 0.012], seg, [0.92, 1, 1.12]).round(0.086, 0.07, 0.13, 0.03, [0, -0.045, 0.002], undefined, detail ? 2 : 1).round(0.09, 0.052, 0.15, 0.025, [0, -0.052, -0.095], undefined, detail ? 2 : 1); k.paint(SOLE, 0.95).round(0.096, 0.024, 0.262, 0.011, [0, -0.08, -0.055]);
  if (!detail) return; k.paint(0x2a2118, 0.9); for (let i = 0; i < 5; i++) k.box(0.05, 0.006, 0.006, [0, 0.07 - i * 0.024, -0.0465 - i * 0.0045], [0, 0, i % 2 ? 0.14 : -0.14]); k.paint(0x3a2d1e, 0.75).round(0.088, 0.03, 0.06, 0.012, [0, -0.06, -0.146]); // Laces and toe cap
}

/** What a Juggernaut wears over everything else: a bomb suit's plates, a high collar and a slit visor. */
export function buildPlates(): THREE.BufferGeometry {
  const k = new Kit(), plate = 0x4a4d45, edge = 0x2a2c2a, gold = 0xb98a3a, plated = (w: number, h: number, d: number, p: [number, number, number], r?: [number, number, number]) => k.paint(edge, 0.6, 0.4).round(w + 0.02, h + 0.02, d * 0.7, 0.03, p, r, 3).paint(plate, 0.48, 0.5).round(w, h, d, 0.028, p, r, 3);
  k.bone = B.chest; plated(0.43, 0.3, 0.09, [0, 0.03, -0.185], [0.08, 0, 0]); plated(0.36, 0.16, 0.08, [0, -0.19, -0.175], [-0.06, 0, 0]); plated(0.42, 0.42, 0.09, [0, -0.02, 0.19]); for (const x of [-0.225, 0.225]) plated(0.06, 0.3, 0.24, [x, -0.06, 0]);
  k.paint(plate, 0.48, 0.5).turned([[0.34, 0.165], [0.33, 0.185], [0.24, 0.2], [0.16, 0.19]], [0, 0, 0.01], 20, [1, 1, 0.95]).turned([[0.16, 0.16], [0.24, 0.17], [0.33, 0.158], [0.34, 0.165]].reverse() as [number, number][], [0, 0, 0.01], 20, [1, 1, 0.95]).paint(gold, 0.4, 0.8).box(0.3, 0.012, 0.012, [0, 0.12, -0.226]).box(0.012, 0.09, 0.012, [0, 0.07, -0.231]);
  k.bone = B.head; k.paint(plate, 0.45, 0.55).round(0.215, 0.12, 0.07, 0.03, [0, -0.065, -0.1], undefined, 3).round(0.225, 0.085, 0.07, 0.03, [0, 0.09, -0.1], [-0.2, 0, 0], 3).paint(0x0b0d0f, 0.1, 0.4).round(0.2, 0.05, 0.04, 0.015, [0, 0.016, -0.105]).paint(edge, 0.6, 0.4); for (const x of [-0.05, 0, 0.05]) k.cyl(0.011, 0.011, 0.012, [x, -0.075, -0.135], [Math.PI / 2, 0, 0], 10);
  for (const [b, s] of [[B.armUL, -1], [B.armUR, 1]] as const) { k.bone = b; k.paint(edge, 0.6, 0.4).ball(0.108, [s * 0.014, -0.015, 0], [1, 0.95, 1.1], undefined, 14); plated(0.05, 0.17, 0.15, [s * 0.075, -0.12, 0]); }
  for (const b of [B.armLL, B.armLR]) { k.bone = b; k.paint(plate, 0.48, 0.5).turned([[-0.05, 0.055], [-0.06, 0.066], [-0.2, 0.054], [-0.21, 0.046]], [0, 0, 0], 12); }
  for (const b of [B.thighL, B.thighR]) { k.bone = b; plated(0.15, 0.25, 0.05, [0, -0.17, -0.095]); }
  for (const b of [B.shinL, B.shinR]) { k.bone = b; plated(0.125, 0.25, 0.05, [0, -0.17, -0.075]); k.paint(plate, 0.48, 0.5).ball(0.075, [0, 0, -0.03], [1, 1, 0.9], undefined, 12); }
  return k.build();
}
