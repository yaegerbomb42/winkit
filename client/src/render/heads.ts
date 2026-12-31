import * as THREE from "three";
import { arc, dome, finer, loft, tube, type Row, type Shape } from "./flesh";
import { WEBBING, type Kit, type V } from "./kit";

/* Heads and what they wear, about the middle of the skull; the eyes are at `EYES`. Nothing reaches further than the head's hitbox by more than a finger, the peak of the cap aside. */
const HELMET = 0x5a5541, KNIT = 0x3a3730, STRAP = 0x3a3223, BLACK = 0x1a1b1c, LENS = 0x0c0e10, TAPE = 0xd9d4c6, HAIR = 0x2a1d14;
/** Skin of each kind of soldier. */
export const TONES = [0xa87c5e, 0xc08a68, 0x7a5238, 0x9a6b4c] as const;
const EYES = 0.008, EYE_X = 0.031;
const SKULL: readonly Row[] = [[-0.118, 0.016, 0.018, 0, -0.056], [-0.11, 0.034, 0.042, 0, -0.045, 2.2], [-0.088, 0.05, 0.068, 0, -0.026, 2.3], [-0.06, 0.06, 0.083, 0, -0.012, 2.3], [-0.03, 0.067, 0.09, 0, -0.004, 2.25], [0, 0.0715, 0.0935, 0, 0, 2.2], [0.03, 0.074, 0.096, 0, 0.002, 2.15], [0.06, 0.074, 0.096, 0, 0.004, 2.1], [0.09, 0.066, 0.086, 0, 0.006], [0.112, 0.046, 0.062, 0, 0.006], [0.124, 0.018, 0.026, 0, 0.006]];
const hill = (d: number, w: number): number => Math.exp(-((d / w) ** 2));
/** Nose, brow, eye sockets, cheekbones, lips and chin, pushed out of the front of the skull. */
const face: Shape = ([x, y, z]) => {
  if (z > -0.02) return [x, y, z]; const side = Math.abs(x) - EYE_X, front = Math.min(1, (-z - 0.02) / 0.03);
  const nose = hill(x, 0.0125) * Math.max(0, Math.min(1, (0.022 - y) / 0.045)) * hill(Math.max(0, -0.03 - y), 0.008) * 0.024, socket = hill(side, 0.017) * hill(y - EYES, 0.0135) * 0.011;
  const brow = hill(y - 0.031, 0.009) * hill(x, 0.055) * 0.005, cheek = hill(Math.abs(x) - 0.045, 0.016) * hill(y + 0.022, 0.016) * 0.004, lips = hill(x, 0.022) * (hill(y + 0.055, 0.005) + hill(y + 0.0665, 0.0055)) * 0.005, chin = hill(x, 0.02) * hill(y + 0.098, 0.013) * 0.006;
  return [x, y, z + (socket - nose - brow - cheek - lips - chin) * front];
};
/** Colours by place: brows, lips, stubble. */
function paintFace(g: THREE.BufferGeometry, tone: number, beard: number): { geo: THREE.BufferGeometry; colors: Uint8Array } {
  const geo = g.toNonIndexed(), p = geo.attributes.position!, c = new THREE.Color(), hair = new THREE.Color(HAIR), lip = new THREE.Color(0x8a4a3c), colors = new Uint8Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), front = p.getZ(i) < -0.03; c.setHex(tone);
    if (front) c.lerp(hair, hill(y - 0.0315, 0.0045) * hill(Math.abs(x) - 0.031, 0.017) * 0.9).lerp(lip, hill(y + 0.0605, 0.0075) * hill(x, 0.021) * 0.6);
    if (beard && y < -0.03 && p.getZ(i) < 0.03) c.lerp(hair, beard * Math.min(1, (-0.03 - y) / 0.02) * (1 - 0.85 * hill(y + 0.0605, 0.007) * hill(x, 0.018)));
    if (y > 0.045) c.lerp(hair, 0.8); colors.set([c.r, c.g, c.b].map((q) => Math.round(THREE.MathUtils.clamp(q <= 0.0031308 ? q * 12.92 : 1.055 * q ** (1 / 2.4) - 0.055, 0, 1) * 255)), i * 3);
  }
  return { geo, colors };
}

export function head(k: Kit, detail: boolean, variant: number): void {
  const seg = detail ? 32 : 12, tone = TONES[variant]!, rows = detail ? finer(SKULL, 2) : SKULL;
  if (variant === 1) k.paint(KNIT, 0.95, 0, WEBBING).add(loft(rows, detail ? 24 : 12, detail ? masked : undefined), [0, 0, 0]);
  else { const f = paintFace(loft(rows, seg, face), tone, variant === 2 ? 0.75 : 0.2); k.paint(tone, 0.6).add(f.geo, [0, 0, 0], undefined, undefined, f.colors); }
  if (variant === 1) k.paint(tone, 0.6).add(tube(arc(EYES + 0.002, 0.0735, 0.0935, 0.68, detail ? 12 : 5), [0.007, 0.0165, 0.0175], detail ? 8 : 6, [0, 1, 0], 0.2), [0, 0, 0]); // What the balaclava leaves free
  if (detail && variant === 1) for (const s of [-1, 1]) k.paint(0xb8afa4, 0.3).ball(0.0095, [s * EYE_X, EYES, -0.0878], [1.2, 0.5, 0.6], undefined, 8).paint(0x1c120b, 0.15).ball(0.0052, [s * EYE_X, EYES, -0.0915], [1, 0.9, 0.5], undefined, 8).paint(HAIR, 0.9).box(0.026, 0.004, 0.005, [s * EYE_X, EYES + 0.0125, -0.0925], [0, s * -0.25, s * -0.1]);
  if (detail && variant !== 1) for (const s of [-1, 1]) k.paint(tone, 0.6).add(loft([[-0.026, 0.004, 0.008], [-0.018, 0.007, 0.014], [0.004, 0.008, 0.019], [0.018, 0.007, 0.015], [0.024, 0.004, 0.008]], 8), [s * 0.074, -0.004, 0.006], [0, 0, s * -0.12]); // Ears
  if (variant === 2) cap(k, detail); else helmet(k, detail, variant);
}
/** Under a balaclava only the nose and the brow show. */
const masked: Shape = (p) => { const f = face(p); return [p[0], p[1], p[2] + (f[2] - p[2]) * 0.6]; };

const lens = (k: Kit, y: number, height: number, rx: number, rz: number, half: number, detail: boolean): Kit => k.paint(LENS, 0.07, 0.35).add(tube(arc(y, rx, rz, half, detail ? 14 : 6), [height * 0.72, height, height], detail ? 10 : 6, [0, 1, 0], 0.22), [0, 0, 0]);
/** High-cut helmet, worn level so that the eyes are clear of it. */
function helmet(k: Kit, detail: boolean, variant: number): void {
  const seg = detail ? 28 : 14, rim = (a: number): number => (a < 0.95 ? 0.05 : a < 1.35 ? 0.05 + (a - 0.95) * 0.02 : a < 2 ? 0.058 - (a - 1.35) * 0.05 : Math.max(-0.028, 0.0255 - (a - 2) * 0.075));
  k.paint(HELMET, 0.85, 0, 1).add(dome(0.109, 0.133, 0.149, 0.008, rim, seg, detail ? 9 : 5), [0, 0, 0]);
  k.paint(BLACK, 0.6, 0.2).round(0.042, 0.04, 0.016, 0.005, [0, 0.104, -0.112], [-0.5, 0, 0]);
  for (const s of [-1, 1]) k.add(loft([[-0.044, 0.008, 0.018], [-0.036, 0.015, 0.028, 0, 0, 2.6], [0.024, 0.016, 0.03, 0, 0, 2.6], [0.034, 0.008, 0.018]], detail ? 14 : 8), [s * 0.083, -0.002, 0.012]); // Ear cups
  k.paint(TAPE, 0.9).box(0.12, 0.011, 0.01, [0, 0.055, 0.137], [-0.12, 0, 0]);
  if (variant === 3) lens(k, -0.004, 0.056, 0.098, 0.122, 1.12, detail); // A visor over the whole face
  if (variant === 0) lens(k, EYES + 0.004, 0.0265, 0.078, 0.106, 0.86, detail);
  const strapAt = (s: number): V[] => [[s * 0.088, 0.045, -0.012], [s * 0.074, -0.03, -0.03], [s * 0.046, -0.098, -0.056], [0, -0.121, -0.068]]; k.paint(STRAP, 0.85, 0, WEBBING); for (const s of [-1, 1]) k.add(tube(strapAt(s), [0.0075], detail ? 6 : 4, [0, 0, 1], 0.4), [0, 0, 0]);
  if (!detail) return;
  if (variant === 0) k.paint(BLACK, 0.7).add(tube(arc(EYES + 0.032, 0.08, 0.108, 0.88, 12), [0.005], 6, [0, 1, 0]), [0, 0, 0]).add(tube(arc(EYES - 0.0235, 0.0785, 0.106, 0.8, 12), [0.0045], 6, [0, 1, 0]), [0, 0, 0]).paint(STRAP, 0.85, 0, WEBBING).add(tube(arc(EYES + 0.006, 0.081, 0.102, 2 * Math.PI - 0.95, 18, 0, 0.95), [0.013], 6, [0, 1, 0], 0.2), [0, 0, 0]); // Goggle frame and band
  if (variant === 3) k.paint(BLACK, 0.6).add(tube(arc(0.049, 0.103, 0.127, 1.15, 14), [0.007], 6, [0, 1, 0]), [0, 0, 0]).cyl(0.014, 0.014, 0.01, [-0.098, 0.045, -0.052], [0, 0, Math.PI / 2], 12).cyl(0.014, 0.014, 0.01, [0.098, 0.045, -0.052], [0, 0, Math.PI / 2], 12);
  k.paint(BLACK, 0.55, 0.3); for (const s of [-1, 1]) k.add(tube([[s * 0.098, 0.066, -0.06], [s * 0.113, 0.062, 0.0], [s * 0.103, 0.056, 0.062]], [0.008], 6, [0, 1, 0], 0.5), [0, 0, 0]); // Rails
  k.paint(HELMET, 0.85, 0, WEBBING).round(0.06, 0.045, 0.026, 0.01, [0, 0.082, 0.132], [-0.3, 0, 0]).paint(0x35ff8a, 0.4).box(0.01, 0.006, 0.004, [0.03, 0.118, 0.116]);
  if (variant === 1) k.paint(BLACK, 0.5, 0.3).round(0.03, 0.02, 0.03, 0.006, [0, 0.125, -0.112], [-0.4, 0, 0]);
  if (variant !== 3) mouthpiece(k);
}
const mouthpiece = (k: Kit): Kit => k.paint(BLACK, 0.6).add(tube([[-0.086, -0.022, -0.01], [-0.082, -0.045, -0.05], [-0.06, -0.058, -0.084], [-0.036, -0.06, -0.1]], [0.003, 0.003, 0.003, 0.0075], 6, [0, 1, 0]), [0, 0, 0]);
/** Cap, dark glasses, and a headset over the top. */
function cap(k: Kit, detail: boolean): void {
  k.paint(HELMET, 0.88, 0, 1).add(dome(0.083, 0.106, 0.137, 0.004, (a) => 0.046 - Math.max(0, a - 1.4) * 0.018, detail ? 24 : 12, detail ? 8 : 4), [0, 0, 0]);
  k.add(loft([[-0.004, 0.05, 0.04, 0, 0.004], [0, 0.066, 0.056, 0, 0, 2.4], [0.004, 0.05, 0.04, 0, 0.004]], detail ? 20 : 10, ([x, y, z]) => [x, y - x * x * 3.4, z]), [0, 0.05, -0.11], [-0.14, 0, 0]);
  k.paint(LENS, 0.08, 0.3); for (const s of [-1, 1]) k.add(tube(arc(EYES + 0.001, 0.0775, 0.1, s > 0 ? 0.66 : -0.1, detail ? 6 : 3, -0.002, s > 0 ? 0.1 : -0.66), [0.0125, 0.0165, 0.0175, 0.0165, 0.013], detail ? 8 : 6, [0, 1, 0], 0.18), [0, 0, 0]);
  k.paint(BLACK, 0.6, 0.1); for (const s of [-1, 1]) k.add(loft([[-0.042, 0.01, 0.02], [-0.034, 0.016, 0.03, 0, 0, 2.6], [0.024, 0.017, 0.032, 0, 0, 2.6], [0.034, 0.009, 0.02]], detail ? 14 : 8), [s * 0.087, 0, 0.01]);
  k.add(tube(Array.from({ length: 9 }, (_, i) => { const a = -1.35 + (i / 8) * 2.7; return [Math.sin(a) * 0.0905, 0.026 + Math.cos(a) * 0.1135, 0.012] as const; }), [0.011], 6, [0, 0, 1], 0.4), [0, 0, 0]);
  if (!detail) return;
  k.box(0.02, 0.005, 0.006, [0, EYES + 0.007, -0.1015]); for (const s of [-1, 1]) k.box(0.004, 0.006, 0.06, [s * 0.0755, EYES + 0.006, -0.04], [0, s * 0.06, 0]); k.paint(TAPE, 0.8).box(0.03, 0.02, 0.003, [0, 0.083, -0.0975], [-0.36, 0, 0]); mouthpiece(k);
}
