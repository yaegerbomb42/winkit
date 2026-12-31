import * as THREE from "three";
import { WOOD, type Kit } from "./kit";
import { BLACK, BRASS, BRIGHT, H, OLIVE, POLYMER, STEEL, TAN, WALNUT, along, bore, grip, rail } from "./gunparts";
import { cut } from "./sidearms";

/* Ten one-off snipers. Metres, -Z is forward, the origin is where the right hand is. */
const BLUED = 0x2b3238, GOLD = 0xc4a15a, COPPER = 0xb06a3a;

function stock(k: Kit, detail: boolean, color: number, end: number, drop = 0.08): void {
  if (color === WALNUT) k.paint(WALNUT, 0.42, 0, WOOD); else k.paint(color, 0.62, 0.08);
  cut(k, [[0.04, 0.05], [0.11, 0.042], [end - 0.02, 0.03], [end, 0.02], [end, -0.08 - drop], [end - 0.02, -0.09 - drop], [0.12, -0.02], [0.04, 0.004]], 0.036, 0.009, 0, undefined, detail);
  k.paint(0x1a1716, 0.9).round(0.038, 0.12, 0.016, 0.005, [0, -0.03, end + 0.008]);
}
function boxMag(k: Kit, detail: boolean, y: number, z: number, h: number, w = 0.024): void {
  k.paint(BLACK, 0.5, 0.45).round(w, h, 0.066, 0.004, [0, y, z], [0.08, 0, 0], detail ? 2 : 1).paint(POLYMER, 0.75).round(w + 0.004, 0.01, 0.07, 0.003, [0, y - h / 2 - 0.004, z - 0.004], [0.08, 0, 0]);
}
function barrel(k: Kit, detail: boolean, y: number, z0: number, z1: number, r: number, color = BLUED): void {
  const seg = detail ? 20 : 7; k.paint(color, 0.32, 0.88); along(k, r, z1, z0, y, seg); bore(k, r * 0.55, z1 - 0.001, y, seg);
}

/** Observatory glass: pale receiver, brass rings, a barrel that looks ordinary next to the glass it carries. */
export function addSkyglass(k: Kit, detail: boolean): void {
  k.paint(0x3d4a58, 0.4, 0.55); cut(k, [[-0.24, 0.006], [-0.24, 0.058], [-0.22, 0.07], [0.05, 0.07], [0.06, 0.05], [0.06, 0.006]], 0.04, 0.006, 0, undefined, detail);
  barrel(k, detail, 0.042, -0.24, -1.02, 0.011);
  k.paint(BRASS, 0.28, 0.85); for (const z of [-0.42, -0.68, -0.9]) along(k, 0.014, z - 0.012, z + 0.012, 0.042, detail ? 18 : 7);
  rail(k, -0.2, 0.04, 0.073, detail); grip(k, detail, 0x2a333c); stock(k, detail, 0x2a333c, 0.3, 0.06);
}
export function addSkyglassMag(k: Kit, detail: boolean): void { boxMag(k, detail, -0.04, -0.12, 0.08); }

/** Six-foot barrel: the receiver is ordinary; the barrel is the weapon. */
export const SIXFOOT = 1.8288;
export function addSixfoot(k: Kit, detail: boolean): void {
  k.paint(OLIVE, 0.55, 0.15); cut(k, [[-0.28, 0.004], [-0.28, 0.06], [-0.26, 0.074], [0.06, 0.074], [0.07, 0.052], [0.07, 0.004]], 0.046, 0.006, 0, undefined, detail);
  barrel(k, detail, 0.046, -0.28, -SIXFOOT, 0.0135, 0x3a4036);
  k.paint(STEEL, 0.4, 0.75); for (let z = -0.5; z > -SIXFOOT + 0.08; z -= 0.28) along(k, 0.017, z - 0.01, z + 0.01, 0.046, detail ? 16 : 6);
  k.paint(0x1a1d18, 0.5, 0.4).round(0.05, 0.028, 0.08, 0.006, [0, 0.02, -SIXFOOT + 0.05]);
  rail(k, -0.22, 0.05, 0.077, detail); grip(k, detail, OLIVE); stock(k, detail, OLIVE, 0.32, 0.1);
}
export function addSixfootMag(k: Kit, detail: boolean): void { boxMag(k, detail, -0.046, -0.13, 0.09, 0.028); }

/** Desert eagle: gold slide, a barrel screwed on past the slide, scope rail on top. */
export function addDesertFrame(k: Kit, detail: boolean): void {
  k.paint(0x2a2418, 0.55, 0.2); cut(k, [[-0.12, 0.0], [-0.12, 0.02], [0.04, 0.02], [0.05, 0.01], [0.05, -0.1], [0.02, -0.112], [0.0, -0.04], [-0.04, 0.0]], 0.03, 0.006, 0, undefined, detail);
  k.paint(BLACK, 0.5, 0.4); cut(k, [[-0.07, 0.002], [-0.07, -0.028], [-0.05, -0.036], [0.01, -0.036], [0.02, -0.016], [0.02, 0.002]], 0.012, 0.002, 0, [[-0.062, -0.002], [-0.062, -0.024], [-0.048, -0.03], [0.006, -0.03], [0.014, -0.014], [0.014, -0.002]], detail);
  if (detail) { k.paint(GOLD, 0.28, 0.9); for (const x of [-0.015, 0.015]) for (let i = 0; i < 7; i++) k.box(0.0012, 0.006, 0.007, [x, -0.04 - i * 0.008, 0.018 + i * 0.002], [-0.3, 0, 0]); }
}
export function addDesertSlide(k: Kit, detail: boolean): void {
  k.paint(GOLD, 0.26, 0.92); cut(k, [[-0.2, 0.018], [-0.2, 0.05], [-0.18, 0.056], [0.05, 0.056], [0.056, 0.04], [0.056, 0.018]], 0.032, 0.004, 0, undefined, detail);
  barrel(k, detail, 0.034, -0.2, -0.78, 0.014, GOLD);
  k.paint(0x1a140c, 0.45, 0.7).round(0.024, 0.01, 0.04, 0.003, [0, 0.034, -0.76]);
  k.paint(0x1a140c, 0.45, 0.7).round(0.02, 0.008, 0.16, 0.002, [0, 0.058, -0.06]);
  rail(k, -0.14, 0.04, 0.058, detail);
  if (detail) { k.paint(0x3a2e14, 0.4, 0.7); for (let i = 0; i < 8; i++) k.box(0.033, 0.018, 0.003, [0, 0.036, -0.16 + i * 0.012]); }
}
export function addDesertMag(k: Kit, detail: boolean): void { k.paint(GOLD, 0.3, 0.85).round(0.022, 0.09, 0.034, 0.003, [0, -0.07, 0.028], [-0.28, 0, 0], detail ? 2 : 1); }

/** Slug lance: a pump-gun body without a spray, thick barrel, walnut furniture. */
export function addSlug(k: Kit, detail: boolean): void {
  k.paint(STEEL, 0.38, 0.75); cut(k, [[-0.22, 0.004], [-0.22, 0.058], [-0.2, 0.068], [0.04, 0.068], [0.05, 0.05], [0.05, 0.004]], 0.038, 0.005, 0, undefined, detail);
  barrel(k, detail, 0.046, -0.22, -0.92, 0.014);
  k.paint(WALNUT, 0.45, 0, WOOD); along(k, 0.024, -0.5, -0.24, 0.02, detail ? 16 : 6);
  rail(k, -0.16, 0.03, 0.071, detail); grip(k, detail, WALNUT, 0.5); stock(k, detail, WALNUT, 0.31);
}
export function addSlugTube(k: Kit, detail: boolean): void { barrel(k, detail, 0.02, -0.22, -0.7, 0.012, 0x26292b); }

/** Whisper needle: olive carbine with a can already on the muzzle. */
export function addWhisper(k: Kit, detail: boolean): void {
  k.paint(OLIVE, 0.58, 0.12); cut(k, [[-0.22, 0.006], [-0.22, 0.056], [-0.2, 0.068], [0.05, 0.068], [0.058, 0.05], [0.058, 0.006]], 0.036, 0.005, 0, undefined, detail);
  barrel(k, detail, 0.04, -0.22, -0.7, 0.01);
  k.paint(0x17191b, 0.62, 0.3); along(k, 0.018, -0.86, -0.7, 0.04, detail ? 18 : 7); bore(k, 0.006, -0.861, 0.04, detail ? 18 : 7);
  rail(k, -0.18, 0.04, 0.071, detail); grip(k, detail, OLIVE); stock(k, detail, OLIVE, 0.28, 0.05);
}
export function addWhisperMag(k: Kit, detail: boolean): void { boxMag(k, detail, -0.05, -0.11, 0.1); }

/** Saddle glass: walnut lever gun, octagon barrel, brass receiver. */
export function addSaddle(k: Kit, detail: boolean, l: { grip: string | null }): void {
  k.paint(0x8f7440, 0.36, 0.8); cut(k, [[-0.17, 0.0], [-0.17, 0.06], [-0.15, 0.068], [0.04, 0.068], [0.05, 0.04], [0.05, 0.0]], 0.036, 0.005, 0, undefined, detail);
  k.paint(BLUED, 0.3, 0.88).cyl(0.013, 0.013, 0.78, [0, 0.046, -0.56], [H, 0.3927, 0], 8); bore(k, 0.0065, -0.951, 0.046, detail ? 16 : 7);
  k.paint(WALNUT, 0.42, 0, WOOD); cut(k, [[-0.5, 0.012], [-0.5, 0.046], [-0.17, 0.05], [-0.17, 0.0], [-0.48, 0.004]], 0.04, 0.009, 0, undefined, detail);
  rail(k, -0.14, 0.03, 0.071, detail); stock(k, detail, WALNUT, 0.31, 0.01);
  if (l.grip === "rod") k.paint(BLUED, 0.35, 0.85).round(0.012, 0.01, 0.07, 0.003, [0, -0.07, -0.02]);
}
export function addSaddleTube(k: Kit, detail: boolean): void { barrel(k, detail, 0.02, -0.17, -0.72, 0.01, BLUED); }
export function addSaddleLever(k: Kit, detail: boolean): void {
  k.paint(BLUED, 0.35, 0.85); cut(k, [[-0.02, -0.01], [0.04, -0.01], [0.05, -0.05], [0.02, -0.09], [-0.03, -0.08], [-0.04, -0.03]], 0.01, 0.002, 0, [[0.0, -0.03], [0.028, -0.03], [0.03, -0.055], [0.01, -0.07], [-0.016, -0.055], [-0.01, -0.03]], detail);
}

/** Coil eye: copper windings down a long barrel, cell in the well. */
export function addCoil(k: Kit, detail: boolean): void {
  k.paint(0x2c3034, 0.4, 0.7); cut(k, [[-0.24, 0.006], [-0.24, 0.07], [-0.22, 0.084], [0.05, 0.084], [0.06, 0.06], [0.06, 0.006]], 0.042, 0.006, 0, undefined, detail);
  barrel(k, detail, 0.044, -0.24, -0.96, 0.016, 0x3a3f44);
  k.paint(COPPER, 0.28, 0.9); for (let i = 0; i < 9; i++) k.add(new THREE.TorusGeometry(0.02, 0.004, 7, detail ? 28 : 8), [0, 0.044, -0.32 - i * 0.07]);
  rail(k, -0.18, 0.04, 0.087, detail); grip(k, detail); stock(k, detail, 0x2c3034, 0.3);
}
export function addCoilCell(k: Kit, detail: boolean): void { k.paint(0x3a6a88, 0.35, 0.4).round(0.03, 0.08, 0.06, 0.006, [0, -0.04, -0.12]); if (detail) k.paint(0x8fd4ff, 0.2, 0.3).round(0.02, 0.05, 0.01, 0.003, [0, -0.04, -0.09]); }

/** Stitch scope: burst-rifle chassis, longer barrel, tan furniture. */
export function addStitch(k: Kit, detail: boolean): void {
  k.paint(TAN, 0.6, 0.1); cut(k, [[-0.22, 0.006], [-0.22, 0.06], [-0.2, 0.072], [0.05, 0.072], [0.058, 0.052], [0.058, 0.006]], 0.038, 0.005, 0, undefined, detail);
  barrel(k, detail, 0.04, -0.22, -0.88, 0.011);
  rail(k, -0.18, 0.04, 0.075, detail); grip(k, detail, TAN); stock(k, detail, TAN, 0.29);
}
export function addStitchMag(k: Kit, detail: boolean): void { boxMag(k, detail, -0.055, 0.1, 0.11); }

/** Quarrel glass: a crossbow stretched for a scope, bolt on the rail. */
export function addQuarrel(k: Kit, detail: boolean, l: { magazine: string | null; barrel: string | null; grip: string | null }): void {
  const span = l.barrel === "short" ? 0.22 : 0.3, prod = l.barrel === "long" ? 1.12 : 1;
  k.paint(0x3a2a1c, 0.5, 0.1); cut(k, [[-0.36, 0.01], [-0.36, 0.05], [0.08, 0.05], [0.1, 0.03], [0.1, -0.02], [-0.34, -0.01]], 0.03, 0.005, 0, undefined, detail);
  k.paint(STEEL, 0.4, 0.75); for (const s of [-1, 1]) k.rod([0, 0.04, -0.34], [s * span, 0.04, -0.22], 0.008, 0.006, 8);
  barrel(k, detail, 0.04, -0.1, -0.42 * prod, 0.008, BLUED);
  rail(k, -0.12, 0.06, 0.054, detail); grip(k, detail, WALNUT, 0.5); stock(k, detail, WALNUT, 0.26);
  if (l.magazine === "tip") k.paint(0xc8642a, 0.45, 0.3).round(0.02, 0.02, 0.08, 0.003, [0.02, 0.02, -0.08]);
  if (l.magazine === "extended") k.paint(0x8c2f22, 0.5).round(0.03, 0.04, 0.1, 0.004, [-0.03, 0.0, -0.06]);
  if (l.grip === "rod") k.paint(STEEL, 0.4, 0.75).round(0.09, 0.008, 0.016, 0.003, [0, 0.02, -0.4]).rod([-0.04, 0.02, -0.39], [-0.028, 0.022, -0.33], 0.004, 0.004, 8).rod([0.04, 0.02, -0.39], [0.028, 0.022, -0.33], 0.004, 0.004, 8);
}
export function addQuarrelBolt(k: Kit, detail: boolean): void { k.paint(0xc8b48a, 0.5).cyl(0.004, 0.004, 0.28, [0, 0.055, -0.2], [H, 0, 0], detail ? 12 : 5).paint(BRIGHT, 0.3, 0.8).cyl(0.006, 0.002, 0.03, [0, 0.055, -0.35], [H, 0, 0], 8); }

/** Needle drum: compact action, long thin barrel, drum under the well. */
export function addNeedle(k: Kit, detail: boolean): void {
  k.paint(0x2a2e32, 0.42, 0.65); cut(k, [[-0.18, 0.006], [-0.18, 0.054], [-0.16, 0.064], [0.05, 0.064], [0.056, 0.046], [0.056, 0.006]], 0.034, 0.005, 0, undefined, detail);
  barrel(k, detail, 0.036, -0.18, -0.78, 0.009);
  rail(k, -0.14, 0.04, 0.067, detail); grip(k, detail); stock(k, detail, 0x2a2e32, 0.24, 0.04);
}
export function addNeedleMag(k: Kit, detail: boolean): void {
  k.paint(BLACK, 0.5, 0.45).cyl(0.042, 0.042, 0.05, [0, -0.05, -0.1], [H, 0, 0], detail ? 22 : 8).paint(POLYMER, 0.7).round(0.024, 0.04, 0.04, 0.004, [0, -0.02, -0.1]);
}

export const SADDLE_LEVER: readonly [number, number, number] = [0, -0.002, -0.04];
