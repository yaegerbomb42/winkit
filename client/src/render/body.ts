import * as THREE from "three";
import { TONES, head } from "./heads";
import { coarser, finer, loft, tube, type Row } from "./flesh";
import { Kit, WEBBING, type V } from "./kit";

/*
 * The shape of a soldier, drawn standing with the arms hanging: metres, y up from the soles, the front is -Z. Every part belongs
 * to a bone or, where cloth has to bend, to a chain of them.
 */
export const B = { hips: 0, chest: 1, head: 2, armUL: 3, armLL: 4, armUR: 5, armLR: 6, thighL: 7, shinL: 8, footL: 9, thighR: 10, shinR: 11, footR: 12, gun: 13, handL: 14, handR: 15 } as const;
export const BONES = 16, THIGH = 0.45, SHIN = 0.44, UPPER = 0.29, FORE = 0.25, ANKLE = 0.09;
/** Where the shoulder and hip joints are, from the bone they hang on. */
export const SHOULDER: V = [0.185, 0.125, 0], HIP: V = [0.095, -0.02, 0];
/** From the middle of what a right hand holds to its wrist. */
export const WRIST: V = [0.02, -0.004, 0.078];
const CHEST_Y = 1.33, ARM_Y = CHEST_Y + SHOULDER[1], LEG_Y = 0.95 + HIP[1];
/** Where each bone is while the body is being drawn. The gun is drawn about the hand that holds it. */
export const REST: readonly V[] = [
  [0, 0.95, 0], [0, CHEST_Y, 0], [0, 1.67, -0.04], [-SHOULDER[0], ARM_Y, 0], [-SHOULDER[0], ARM_Y - UPPER, 0], [SHOULDER[0], ARM_Y, 0], [SHOULDER[0], ARM_Y - UPPER, 0],
  [-HIP[0], LEG_Y, 0], [-HIP[0], LEG_Y - THIGH, 0], [-HIP[0], LEG_Y - THIGH - SHIN, 0], [HIP[0], LEG_Y, 0], [HIP[0], LEG_Y - THIGH, 0], [HIP[0], LEG_Y - THIGH - SHIN, 0], [0, 0, 0],
  [-SHOULDER[0], ARM_Y - UPPER - FORE, 0], [SHOULDER[0], ARM_Y - UPPER - FORE, 0],
];

/** Stands for a chain of bones until `bend` shares each point between two of them by its height. */
const SOFT = 32, TRUNK = SOFT, ARM_L = SOFT + 1, ARM_R = SOFT + 2, LEG_L = SOFT + 3, LEG_R = SOFT + 4;
type Joint = readonly [upper: number, lower: number, from: number, to: number];
const ELBOW = ARM_Y - UPPER, KNEE = LEG_Y - THIGH;
const CHAINS: readonly (readonly Joint[])[] = [
  [[B.head, B.chest, 1.6, 1.5], [B.chest, B.hips, 1.26, 1.0]],
  [[B.armUL, B.armLL, ELBOW + 0.05, ELBOW - 0.05]], [[B.armUR, B.armLR, ELBOW + 0.05, ELBOW - 0.05]],
  [[B.thighL, B.shinL, KNEE + 0.065, KNEE - 0.065]], [[B.thighR, B.shinR, KNEE + 0.065, KNEE - 0.065]],
];
function bend(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const at = g.attributes.position!, bone = g.attributes.skinIndex!, share = g.attributes.skinWeight!;
  for (let i = 0; i < at.count; i++) {
    const chain = CHAINS[bone.getX(i) - SOFT]; if (!chain) continue;
    const y = at.getY(i), j = chain.find((q) => y > (q[2] + q[3]) / 2 - 0.07) ?? chain[chain.length - 1]!, t = Math.min(1, Math.max(0, (j[2] - y) / (j[2] - j[3]))), low = t * t * (3 - 2 * t);
    bone.setXY(i, j[0], j[1]); share.setXY(i, 1 - low, low);
  }
  return g;
}
/** What follows goes on this bone, measured from its joint. */
export function on(k: Kit, bone: number): Kit { k.bone = bone; k.base.makeTranslation(...REST[bone]!); return k; }
/** What follows bends with a chain, measured from the joint it hangs on. */
function along(k: Kit, chain: number): Kit { k.bone = chain; k.base.makeTranslation(...(chain === TRUNK ? ([0, 0, 0] as const) : REST[[B.armUL, B.armUR, B.thighL, B.thighR][chain - ARM_L]!]!)); return k; }

const CLOTH = 0x706a55, CARRIER = 0x55482f, POUCH = 0x5e5036, STRAP = 0x3a3223, TAPE = 0xd9d4c6, GLOVE = 0x2e2b26, KNIT = 0x3a3730, BLACK = 0x1a1b1c, BOOT = 0x4a3a27, SOLE = 0x17150f, PATCH = 0x2c3a2a;

/** Different heads and kit on the same frame, so that a squad is made of people. Nobody is harder to see or to hit for it. */
export const VARIANTS = 4;
export const variantOf = (id: number): number => ((id % VARIANTS) + VARIANTS) % VARIANTS;

/** `detail` is for people within a few steps; the plain one has the same outline and a fraction of the triangles. */
export function buildBody(detail: boolean, variant = 0): THREE.BufferGeometry {
  const k = new Kit(); k.corner = 1;
  trunk(k, detail, variant); vest(k, detail, variant); head(on(k, B.head), detail, variant);
  for (const s of [-1, 1] as const) { arm(k, s, detail, variant); hand(k, s, detail); leg(k, s, detail); boot(k, s, detail); }
  k.base.identity(); return bend(k.build());
}
const shape = (rows: readonly Row[], detail: boolean): readonly Row[] => (detail ? rows : coarser(rows));

function trunk(k: Kit, detail: boolean, variant: number): void {
  const seg = detail ? 24 : 12; along(k, TRUNK);
  k.paint(CLOTH, 0.92, 0, 1).add(loft(shape([[0.8, 0.055, 0.07], [0.825, 0.12, 0.098, 0, 0.004, 2.3], [0.87, 0.162, 0.12, 0, 0.008, 2.4], [0.93, 0.172, 0.126, 0, 0.012, 2.4], [0.985, 0.166, 0.114, 0, 0.006, 2.3], [1.045, 0.153, 0.103, 0, 0, 2.2, 0.003], [1.1, 0.15, 0.1, 0, 0, 2.2, 0.005], [1.16, 0.153, 0.102, 0, 0, 2.3, 0.004], [1.23, 0.162, 0.108, 0, 0, 2.4, 0.003], [1.31, 0.172, 0.114, 0, 0, 2.5, 0.003], [1.38, 0.178, 0.113, 0, 0, 2.5, 0.002], [1.445, 0.174, 0.104, 0, 0, 2.3], [1.487, 0.146, 0.09, 0, -0.002, 2.1], [1.52, 0.1, 0.078, 0, -0.006], [1.545, 0.07, 0.07, 0, -0.012]], detail), seg), [0, 0, 0]);
  if (variant === 2) k.paint(TONES[variant]!, 0.62); else k.paint(KNIT, 0.95, 0, WEBBING); // Bare neck, or a gaiter pulled up
  k.add(loft(shape([[1.5, 0.074, 0.074, 0, -0.008], [1.53, 0.071, 0.073, 0, -0.014], [1.55, 0.066, 0.071, 0, -0.019, 2, 0.002], [1.575, 0.0635, 0.07, 0, -0.024, 2, 0.002], [1.6, 0.062, 0.069, 0, -0.029], [1.635, 0.058, 0.066, 0, -0.034]], detail), detail ? 18 : 9), [0, 0, 0]);
  k.paint(CLOTH, 0.93, 0, 1).add(loft([[1.495, 0.1, 0.086, 0, -0.005], [1.515, 0.0965, 0.089, 0, -0.008], [1.552, 0.082, 0.083, 0, -0.017], [1.559, 0.073, 0.075, 0, -0.018]], detail ? 20 : 10), [0, 0, 0]); // Collar
  // Belt and what hangs on it
  on(k, B.hips).paint(STRAP, 0.8, 0, WEBBING).add(loft([[0.028, 0.16, 0.112, 0, 0.004, 2.4], [0.032, 0.177, 0.127, 0, 0.005, 2.4], [0.072, 0.174, 0.123, 0, 0.004, 2.4], [0.076, 0.158, 0.108, 0, 0.004, 2.4]], seg), [0, 0, 0]);
  k.paint(POUCH, 0.88, 0, WEBBING).round(0.1, 0.115, 0.06, 0.018, [-0.148, -0.005, 0.066], [0, -0.75, 0]).round(0.06, 0.105, 0.09, 0.018, [0.172, 0.0, 0.035]); if (variant % 2) k.round(0.05, 0.1, 0.075, 0.016, [-0.182, -0.005, -0.02]);
  if (!detail) return;
  k.paint(BLACK, 0.4, 0.5).round(0.05, 0.034, 0.012, 0.004, [0, 0.052, -0.125]); k.paint(CLOTH, 0.93, 0, 1).round(0.03, 0.105, 0.008, 0.004, [0, -0.032, -0.119], [0.08, 0, 0]); // Buckle and fly
  k.paint(POUCH, 0.85, 0, WEBBING).round(0.104, 0.04, 0.066, 0.012, [-0.148, 0.036, 0.066], [0, -0.75, 0]).round(0.066, 0.036, 0.095, 0.012, [0.172, 0.038, 0.035]);
  k.paint(0xb23a2e, 0.7).box(0.026, 0.026, 0.002, [-0.171, -0.01, 0.0885], [0, -0.75, 0]); // First aid
}

const mags = (k: Kit, detail: boolean, xs: readonly number[], y: number, z: number): void => {
  for (const x of xs) {
    k.paint(POUCH, 0.9, 0, WEBBING).round(0.076, 0.11, 0.044, 0.012, [x, y, z]); if (!detail) continue;
    k.paint(0x26282a, 0.5, 0.3).round(0.026, 0.05, 0.026, 0.004, [x - 0.015, y + 0.066, z + 0.002], [0.05, 0, 0]).round(0.026, 0.044, 0.026, 0.004, [x + 0.015, y + 0.062, z + 0.002], [0.05, 0, 0]);
    k.paint(STRAP, 0.85, 0, WEBBING).box(0.078, 0.01, 0.047, [x, y + 0.03, z]).box(0.013, 0.07, 0.004, [x, y + 0.042, z - 0.022]);
  }
};
const strap = (k: Kit, points: readonly V[], width: number, detail: boolean, side: V = [1, 0, 0], thick = 0.3): Kit => k.add(tube(points, [width], detail ? 8 : 6, side, thick), [0, 0, 0]);

/** What they carry over the uniform. The outline is close to the same for all, and none of it leaves the hitboxes by more than a hand's thickness. */
function vest(k: Kit, detail: boolean, variant: number): void {
  const seg = detail ? 24 : 12; on(k, B.chest);
  if (variant === 2) { // A light rig: pouches on a panel, crossed straps, a slim pack
    k.paint(CARRIER, 0.9, 0, WEBBING).add(loft([[-0.2, 0.158, 0.106, 0, 0, 2.6], [-0.194, 0.17, 0.12, 0, 0, 2.6], [-0.1, 0.178, 0.128, 0, 0, 2.6], [-0.094, 0.166, 0.112, 0, 0, 2.6]], seg), [0, 0, 0]);
    mags(k, detail, [-0.12, -0.04, 0.04, 0.12], -0.132, -0.135); k.paint(STRAP, 0.85, 0, WEBBING); for (const s of [-1, 1]) strap(k, [[s * 0.1, -0.1, -0.125], [s * 0.098, 0.02, -0.12], [s * 0.1, 0.105, -0.104], [s * 0.1, 0.162, -0.045], [s * 0.096, 0.16, 0.04], [s * 0.06, 0.06, 0.12], [s * -0.03, -0.1, 0.13]], 0.021, detail);
    k.paint(POUCH, 0.9, 0, WEBBING).add(loft([[-0.17, 0.08, 0.018, 0, 0.14, 3.4], [-0.16, 0.1, 0.03, 0, 0.142, 3.4], [0.05, 0.095, 0.03, 0, 0.144, 3.4], [0.1, 0.075, 0.024, 0, 0.135, 3.4], [0.11, 0.05, 0.012, 0, 0.13, 3]], detail ? 20 : 10), [0, 0, 0]);
    if (detail) k.paint(BLACK, 0.6).add(tube([[0.04, 0.09, 0.155], [0.09, 0.15, 0.1], [0.125, 0.15, -0.03], [0.118, 0.08, -0.115]], [0.006], 6), [0, 0, 0]); // Drinking tube
    radio(k, detail, 0.08, 0.01); return;
  }
  // Plates front and back in a carrier, held by a broad belt round the ribs
  k.paint(CARRIER, 0.9, 0, WEBBING).add(loft([[-0.215, 0.158, 0.104, 0, 0, 2.7], [-0.208, 0.174, 0.122, 0, 0, 2.8], [-0.075, 0.182, 0.13, 0, 0, 2.8], [-0.068, 0.168, 0.112, 0, 0, 2.7]], seg), [0, 0, 0]);
  for (const f of [-1, 1]) k.add(loft([[-0.205, 0.11, 0.014, 0, f * 0.118, 5], [-0.196, 0.136, 0.024, 0, f * 0.12, 5], [0.0, 0.14, 0.027, 0, f * 0.122, 5], [0.05, 0.132, 0.026, 0, f * 0.121, 5], [0.115, 0.094, 0.022, 0, f * 0.113, 4], [0.128, 0.078, 0.012, 0, f * 0.108, 4]], detail ? 24 : 12), [0, 0, 0]);
  for (const s of [-1, 1]) strap(k, [[s * 0.082, 0.09, -0.128], [s * 0.092, 0.135, -0.1], [s * 0.1, 0.17, -0.045], [s * 0.1, 0.174, 0.025], [s * 0.092, 0.138, 0.09], [s * 0.082, 0.09, 0.124]], 0.028, detail, [1, 0, 0], 0.4);
  if (variant === 1) { mags(k, detail, [-0.045, 0.045], -0.12, -0.163); k.paint(0x3c4530, 0.6, 0.1); for (const x of [-0.108, 0.108]) k.add(loft([[-0.165, 0.014, 0.014], [-0.155, 0.021, 0.021], [-0.11, 0.022, 0.022], [-0.095, 0.012, 0.012], [-0.08, 0.011, 0.011]], detail ? 12 : 7), [x, 0, -0.158]); }
  else mags(k, detail, [-0.09, 0, 0.09], -0.12, -0.163);
  // Something on the back
  k.paint(variant === 1 ? CARRIER : POUCH, 0.9, 0, WEBBING);
  if (variant === 1) k.add(loft([[-0.19, 0.055, 0.016, 0, 0.152, 3.6], [-0.18, 0.075, 0.026, 0, 0.158, 3.6], [0.05, 0.075, 0.026, 0, 0.16, 3.6], [0.1, 0.05, 0.016, 0, 0.15, 3]], detail ? 20 : 10), [0, 0, 0]);
  else k.add(loft([[-0.21, 0.09, 0.024, 0, 0.158, 3.6], [-0.2, 0.118, 0.04, 0, 0.165, 3.6], [-0.1, 0.124, 0.047, 0, 0.169, 3.6, detail ? 0.002 : 0], [0.05, 0.116, 0.042, 0, 0.167, 3.6, detail ? 0.002 : 0], [0.1, 0.1, 0.032, 0, 0.156, 3.4], [0.122, 0.07, 0.014, 0, 0.142, 3]], detail ? 24 : 12), [0, 0, 0]);
  if (variant === 3) for (const s of [-1, 1]) k.paint(CARRIER, 0.9, 0, WEBBING).round(0.02, 0.13, 0.13, 0.009, [s * 0.186, -0.14, 0]); // Side plates
  radio(k, detail, -0.115, 0.045); if (!detail) return;
  k.paint(STRAP, 0.85, 0, WEBBING); for (let i = 0; i < 3; i++) k.box(0.215, 0.011, 0.004, [0, 0.06 - i * 0.03, -0.1485]).box(0.004, 0.011, 0.15, [-0.1815, -0.1 - i * 0.034, 0]).box(0.004, 0.011, 0.15, [0.1815, -0.1 - i * 0.034, 0]);
  if (variant !== 1) { for (let i = 0; i < 5; i++) k.box(0.18, 0.011, 0.004, [0, 0.05 - i * 0.048, 0.213]); k.paint(BLACK, 0.7).add(tube([[-0.03, 0.115, 0.15], [-0.02, 0.145, 0.16], [0.02, 0.145, 0.16], [0.03, 0.115, 0.15]], [0.006], 6, [0, 0, 1]), [0, 0, 0]); }
  k.paint(PATCH, 0.9, 0, WEBBING).box(0.066, 0.03, 0.004, [0.05, 0.052, -0.151]).paint(TAPE, 0.8).box(0.05, 0.004, 0.0048, [0.05, 0.058, -0.151]).box(0.036, 0.004, 0.0048, [0.05, 0.048, -0.151]);
  k.paint(BLACK, 0.45, 0.4); for (const s of [-1, 1]) k.round(0.034, 0.02, 0.01, 0.003, [s * 0.087, 0.1, -0.139], [0.35, 0, 0]);
}
function radio(k: Kit, detail: boolean, x: number, y: number): void {
  k.paint(BLACK, 0.6).round(0.042, 0.095, 0.03, 0.009, [x, y, -0.152], [0.04, 0, 0]).cyl(0.003, 0.0035, 0.13, [x - 0.012, y + 0.105, -0.142], [0.1, 0, 0], 5); if (detail) k.paint(BLACK, 0.45, 0.4).cyl(0.007, 0.007, 0.014, [x + 0.01, y + 0.053, -0.15], undefined, 8);
}

/** A sleeve over shoulder, elbow and forearm in one piece; two of the four wear it rolled up or go without pads. */
function arm(k: Kit, s: -1 | 1, detail: boolean, variant: number): void {
  const seg = detail ? 18 : 9, rolled = variant === 2; along(k, s < 0 ? ARM_L : ARM_R);
  const sleeve: Row[] = [[0.062, 0.016, 0.018], [0.053, 0.037, 0.04], [0.034, 0.055, 0.058], [0.008, 0.066, 0.069], [-0.03, 0.069, 0.072, 0, 0, 2, 0.002], [-0.075, 0.066, 0.069, 0, 0, 2, 0.004], [-0.12, 0.0605, 0.064, 0, 0, 2, 0.004], [-0.165, 0.056, 0.059, 0, 0, 2, 0.003], [-0.205, 0.054, 0.0565, 0, 0, 2, 0.005], [-0.24, 0.055, 0.058, 0, 0, 2, 0.006], [-0.27, 0.056, 0.06, 0, -0.003, 2, 0.005], [-0.295, 0.056, 0.061, 0, -0.004, 2, 0.004], [-0.32, 0.055, 0.058, 0, -0.002, 2, 0.006], [-0.35, 0.054, 0.056, 0, 0, 2, 0.004]];
  const cuff: Row[] = rolled ? [[-0.365, 0.057, 0.059], [-0.392, 0.057, 0.059], [-0.398, 0.046, 0.047]] : [[-0.39, 0.05, 0.051, 0, 0, 2, 0.004], [-0.435, 0.044, 0.045, 0, 0, 2, 0.004], [-0.475, 0.039, 0.04, 0, 0, 2, 0.004], [-0.5, 0.0395, 0.0405, 0, 0, 2, 0.003], [-0.517, 0.038, 0.039], [-0.522, 0.03, 0.031]];
  k.paint(CLOTH, 0.92, 0, 1).add(loft(shape([...sleeve, ...cuff], detail), seg), [0, 0, 0]);
  if (rolled) k.paint(TONES[variant]!, 0.62).add(loft(shape([[-0.36, 0.044, 0.046], [-0.4, 0.0445, 0.046], [-0.44, 0.04, 0.0405], [-0.49, 0.032, 0.031], [-0.53, 0.028, 0.026], [-0.55, 0.027, 0.025]], detail), seg), [0, 0, 0]);
  else k.paint(CARRIER, 0.7, 0, WEBBING).add(loft([[-0.345, 0.022, 0.008, 0, -0.056, 3], [-0.335, 0.036, 0.016, 0, -0.057, 3], [-0.29, 0.042, 0.02, 0, -0.058, 3], [-0.245, 0.036, 0.016, 0, -0.054, 3], [-0.235, 0.022, 0.008, 0, -0.052, 3]], detail ? 14 : 8), [0, 0, 0]); // The elbow points forward here and is turned by the arm
  if (variant === 3) k.paint(CARRIER, 0.88, 0, WEBBING).add(loft([[-0.13, 0.05, 0.05, s * 0.018], [-0.12, 0.058, 0.064, s * 0.016], [-0.03, 0.062, 0.074, s * 0.014], [0.02, 0.058, 0.066, s * 0.008], [0.05, 0.036, 0.04, s * 0.002]], detail ? 18 : 9), [0, 0, 0]); // Shoulder guard
  if (!detail) return;
  const out = variant === 3 ? 0.0745 : 0.0645; k.paint(s < 0 ? PATCH : POUCH, 0.9, 0, WEBBING).round(0.008, 0.052, 0.064, 0.003, [s * out, -0.075, 0], [0, 0, s * 0.08]).paint(TAPE, 0.8).box(0.003, 0.005, 0.042, [s * (out + 0.004), -0.066, 0]).box(0.003, 0.005, 0.03, [s * (out + 0.003), -0.08, 0]);
  if (s < 0) { on(k, B.armLL).paint(BLACK, 0.5).add(loft([[-0.222, 0.036, 0.036], [-0.219, 0.0405, 0.0405], [-0.203, 0.0405, 0.0405], [-0.2, 0.036, 0.036]], 18), [0, 0, 0]).cyl(0.017, 0.017, 0.012, [-0.041, -0.211, 0], [0, 0, Math.PI / 2], 16).paint(0x7fd6c4, 0.15).cyl(0.0125, 0.0125, 0.002, [-0.0475, -0.211, 0], [0, 0, Math.PI / 2], 16); } // Watch
}
/** A gloved hand closed round something upright: thumb on top, wrist behind. The right one keeps a finger along the trigger. */
function hand(k: Kit, s: -1 | 1, detail: boolean): void {
  on(k, s < 0 ? B.handL : B.handR); const w = REST[k.bone]!, [x, y, z] = WRIST; k.base.makeTranslation(w[0] - s * x, w[1] - y, w[2] - z);
  const at = (p: readonly V[]): V[] => p.map((q) => [q[0] * s, q[1], q[2]] as const), seg = detail ? 8 : 5;
  k.paint(GLOVE, 0.85, 0, WEBBING).add(tube(at([[0.018, -0.006, 0.112], [0.019, -0.005, 0.09], [0.02, -0.004, 0.066], [0.027, -0.004, 0.04], [0.029, -0.002, 0.008], [0.027, -0.001, -0.016], [0.026, 0, -0.026]]), [0.032, 0.0325, 0.031, 0.04, 0.0435, 0.041, 0.03], detail ? 14 : 8, [0, 1, 0], 0.5), [0, 0, 0]);
  if (!detail) { k.add(tube(at([[0.032, -0.001, -0.02], [0.022, -0.001, -0.046], [-0.006, -0.001, -0.05], [-0.022, -0.001, -0.026]]), [0.038, 0.038, 0.038, 0.034], 6, [0, 1, 0], 0.28), [0, 0, 0]).add(tube(at([[0.014, 0.028, 0.044], [-0.012, 0.044, 0.024], [-0.022, 0.042, -0.012]]), [0.014, 0.012, 0.01], 5, [0, 1, 0]), [0, 0, 0]); return; }
  const first = s > 0 ? 1 : 0; if (first) k.add(tube([[0.032, 0.031, -0.014], [0.029, 0.033, -0.04], [0.021, 0.031, -0.063], [0.011, 0.028, -0.079], [0.006, 0.027, -0.084]], [0.0112, 0.0108, 0.01, 0.0088, 0.005], seg, [0, 1, 0]), [0, 0, 0]);
  for (let i = first; i < 4; i++) { const h = 0.031 - i * 0.0212, r = i === 3 ? 0.0095 : 0.0108, q = i === 3 ? 0.9 : 1; k.add(tube(at([[0.033, h, -0.014], [0.03, h, -0.036 * q], [0.012, h - 0.001, -0.052 * q], [-0.012, h - 0.002, -0.049 * q], [-0.024, h - 0.003, -0.03 * q], [-0.024, h - 0.003, -0.018 * q]]), [r, r, r * 0.95, r * 0.9, r * 0.82, r * 0.45], seg, [0, 1, 0]), [0, 0, 0]); }
  k.add(tube(at([[0.018, 0.022, 0.05], [0.002, 0.038, 0.036], [-0.014, 0.045, 0.014], [-0.021, 0.043, -0.008], [-0.022, 0.041, -0.018]]), [0.016, 0.0145, 0.0118, 0.0105, 0.005], seg, [0, 1, 0]), [0, 0, 0]);
  k.paint(BLACK, 0.55).round(0.012, 0.07, 0.022, 0.005, [s * 0.043, 0, -0.012]).paint(STRAP, 0.8, 0, WEBBING).add(tube(at([[0.019, -0.005, 0.094], [0.02, -0.004, 0.078]]), [0.0345, 0.0335], 14, [0, 1, 0], 0.56), [0, 0, 0]); // Knuckles and the strap at the wrist
}
/** Trouser leg from hip to boot in one piece, bloused over the top of the boot. */
function leg(k: Kit, s: -1 | 1, detail: boolean): void {
  const seg = detail ? 20 : 10; along(k, s < 0 ? LEG_L : LEG_R);
  const rows: Row[] = [[0.085, 0.03, 0.036], [0.065, 0.06, 0.07], [0.03, 0.082, 0.096, 0, 0.003], [-0.02, 0.09, 0.105, 0, 0.005], [-0.08, 0.0905, 0.103, 0, 0.004, 2, 0.003], [-0.14, 0.087, 0.097, 0, 0.001, 2, 0.004], [-0.2, 0.082, 0.09, 0, 0, 2, 0.004], [-0.26, 0.076, 0.083, 0, -0.002, 2, 0.003], [-0.32, 0.071, 0.077, 0, -0.003, 2, 0.004], [-0.37, 0.068, 0.075, 0, -0.003, 2, 0.006], [-0.41, 0.0685, 0.076, 0, -0.003, 2, 0.007], [-0.45, 0.069, 0.0765, 0, -0.002, 2, 0.005], [-0.49, 0.067, 0.074, 0, 0, 2, 0.007], [-0.53, 0.065, 0.073, 0, 0.006, 2, 0.005], [-0.59, 0.065, 0.075, 0, 0.012, 2, 0.003], [-0.65, 0.063, 0.071, 0, 0.012, 2, 0.004], [-0.7, 0.061, 0.066, 0, 0.01, 2, 0.006], [-0.74, 0.064, 0.068, 0, 0.009, 2, 0.007], [-0.77, 0.068, 0.072, 0, 0.009, 2, 0.006], [-0.795, 0.064, 0.068, 0, 0.009], [-0.806, 0.05, 0.054, 0, 0.009]];
  k.paint(CLOTH, 0.93, 0, 1).add(loft(shape(rows, detail), seg), [0, 0, 0]);
  // Knee pad, shared by both bones so that it stays on the bend
  k.paint(CARRIER, 0.7, 0, WEBBING).add(loft([[-0.53, 0.03, 0.01, 0, -0.066, 2.8], [-0.518, 0.05, 0.024, 0, -0.066, 2.8], [-0.455, 0.059, 0.032, 0, -0.066, 2.8], [-0.39, 0.05, 0.024, 0, -0.068, 2.8], [-0.378, 0.03, 0.01, 0, -0.066, 2.8]], detail ? 16 : 8), [0, 0, 0]).paint(BLACK, 0.5).add(loft([[-0.5, 0.024, 0.01, 0, -0.086, 2.6], [-0.488, 0.038, 0.017, 0, -0.088, 2.6], [-0.452, 0.043, 0.02, 0, -0.089, 2.6], [-0.415, 0.037, 0.016, 0, -0.088, 2.6], [-0.404, 0.022, 0.009, 0, -0.085, 2.6]], detail ? 16 : 8), [0, 0, 0]);
  on(k, s < 0 ? B.thighL : B.thighR);
  if (s > 0) { // Holster
    k.paint(STRAP, 0.8, 0, WEBBING).add(loft([[-0.135, 0.084, 0.094], [-0.132, 0.0905, 0.101, 0, 0.001], [-0.112, 0.0915, 0.1025, 0, 0.002], [-0.109, 0.085, 0.095, 0, 0.002]], seg), [0, 0, 0]).paint(BLACK, 0.6).round(0.034, 0.15, 0.07, 0.012, [0.1, -0.14, 0.004], [0, 0, 0.03]);
    if (detail) k.paint(0x26282a, 0.6, 0.2).round(0.024, 0.056, 0.034, 0.007, [0.099, -0.05, 0.022], [0.3, 0, 0.03]).paint(STRAP, 0.8, 0, WEBBING).box(0.038, 0.012, 0.074, [0.1, -0.095, 0.004]);
    return;
  }
  k.paint(CLOTH, 0.9, 0, 1).round(0.04, 0.14, 0.115, 0.018, [-0.078, -0.2, 0.008], [0, 0, -0.05]); if (detail) k.round(0.045, 0.032, 0.12, 0.008, [-0.08, -0.14, 0.008], [0, 0, -0.05]).paint(STRAP, 0.7).cyl(0.006, 0.006, 0.003, [-0.104, -0.145, 0.03], [0, 0, Math.PI / 2], 8).cyl(0.006, 0.006, 0.003, [-0.104, -0.145, -0.014], [0, 0, Math.PI / 2], 8);
}
/** Outline of a boot from the heel to the toe: how far along, half the width, and the height of the upper there. */
const LAST: readonly V[] = [[-0.074, 0.016, -0.034], [-0.066, 0.032, -0.012], [-0.035, 0.041, 0.02], [0.012, 0.043, 0.034], [0.05, 0.043, 0.012], [0.09, 0.0465, -0.008], [0.13, 0.048, -0.021], [0.165, 0.043, -0.03], [0.188, 0.031, -0.038], [0.2, 0.014, -0.048]];
const FLAT_AT = -0.07, LAID: V = [-Math.PI / 2, 0, 0];
function boot(k: Kit, s: -1 | 1, detail: boolean): void {
  on(k, s < 0 ? B.footL : B.footR); const last = detail ? LAST : LAST.filter((_, i) => i % 2 === 0 || i === LAST.length - 1), turn = s * 0.006;
  k.paint(BOOT, 0.8, 0, WEBBING).add(loft([[-0.04, 0.042, 0.052, 0, 0.012], [0, 0.044, 0.054, 0, 0.012], [0.05, 0.045, 0.051, 0, 0.012], [0.1, 0.049, 0.053, 0, 0.012], [0.135, 0.05, 0.054, 0, 0.012], [0.142, 0.042, 0.046, 0, 0.012]], detail ? 18 : 9), [0, 0, 0]);
  k.add(loft(finer(last.map(([y, w, top]) => [y, w, (top - FLAT_AT) / 2, turn * (y * 8), (top + FLAT_AT) / 2, 2.5] as Row), 1), detail ? 16 : 8), [0, 0, 0], LAID);
  k.paint(SOLE, 0.95).add(loft(last.map(([y, w]) => [y * 1.03, w * 1.08, 0.0125, turn * (y * 8), -0.0775, 5] as Row), detail ? 16 : 8), [0, 0, 0], LAID);
  if (!detail) return;
  k.paint(0x2a2118, 0.9); for (let i = 0; i < 6; i++) { const t = i / 5; k.box(0.046, 0.006, 0.006, [0, 0.105 - t * 0.09, -0.0425 - t * t * 0.018], [0, 0, i % 2 ? 0.16 : -0.16]); }
  k.paint(0x3a2d1e, 0.75).add(loft([[0.135, 0.0495, 0.027, 0, -0.0455, 2.5], [0.168, 0.0445, 0.0225, 0, -0.049, 2.5], [0.19, 0.0325, 0.018, 0, -0.053, 2.5], [0.202, 0.016, 0.011, 0, -0.06, 2.5]], 16), [0, 0, 0], LAID); // Toe cap
}

/** What a Juggernaut wears over everything else: a bomb suit's plates, a high collar and a slit visor. */
export function buildPlates(): THREE.BufferGeometry {
  const k = new Kit(), plate = 0x4a4d45, edge = 0x2a2c2a, gold = 0xb98a3a, plated = (w: number, h: number, d: number, p: V, r?: V) => k.paint(edge, 0.6, 0.4).round(w + 0.02, h + 0.02, d * 0.7, 0.03, p, r, 3).paint(plate, 0.48, 0.5).round(w, h, d, 0.028, p, r, 3);
  on(k, B.chest); plated(0.4, 0.3, 0.09, [0, 0.0, -0.185], [0.08, 0, 0]); plated(0.36, 0.16, 0.08, [0, -0.21, -0.175], [-0.06, 0, 0]); plated(0.4, 0.42, 0.09, [0, -0.04, 0.19]); for (const x of [-0.215, 0.215]) plated(0.06, 0.24, 0.24, [x, -0.12, 0]);
  k.paint(plate, 0.48, 0.5).turned([[0.31, 0.165], [0.3, 0.185], [0.21, 0.2], [0.13, 0.19]], [0, 0, 0.01], 20, [1, 1, 0.95]).turned([[0.13, 0.16], [0.21, 0.17], [0.3, 0.158], [0.31, 0.165]].reverse() as [number, number][], [0, 0, 0.01], 20, [1, 1, 0.95]).paint(gold, 0.4, 0.8).box(0.3, 0.012, 0.012, [0, 0.09, -0.226]).box(0.012, 0.09, 0.012, [0, 0.04, -0.231]);
  on(k, B.head).paint(plate, 0.45, 0.55).round(0.215, 0.12, 0.07, 0.03, [0, -0.065, -0.1], undefined, 3).round(0.225, 0.085, 0.07, 0.03, [0, 0.09, -0.1], [-0.2, 0, 0], 3).paint(0x0b0d0f, 0.1, 0.4).round(0.2, 0.05, 0.04, 0.015, [0, 0.016, -0.105]).paint(edge, 0.6, 0.4); for (const x of [-0.05, 0, 0.05]) k.cyl(0.011, 0.011, 0.012, [x, -0.075, -0.135], [Math.PI / 2, 0, 0], 10);
  for (const [b, s] of [[B.armUL, -1], [B.armUR, 1]] as const) { on(k, b).paint(edge, 0.6, 0.4).ball(0.108, [s * 0.014, -0.015, 0], [1, 0.95, 1.1], undefined, 14); plated(0.05, 0.17, 0.15, [s * 0.075, -0.12, 0]); }
  for (const b of [B.armLL, B.armLR]) on(k, b).paint(plate, 0.48, 0.5).turned([[-0.05, 0.058], [-0.06, 0.068], [-0.18, 0.054], [-0.19, 0.046]], [0, 0, 0], 12);
  for (const b of [B.thighL, B.thighR]) { on(k, b); plated(0.15, 0.25, 0.05, [0, -0.17, -0.1]); }
  for (const b of [B.shinL, B.shinR]) { on(k, b); plated(0.125, 0.22, 0.05, [0, -0.17, -0.075]); k.paint(plate, 0.48, 0.5).ball(0.075, [0, 0, -0.035], [1, 1, 0.9], undefined, 12); }
  return k.build();
}
