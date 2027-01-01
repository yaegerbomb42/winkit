import { WP, type FitSlot, type PartLook } from "@winkit/shared";
import type { Mark } from "./brand";
import type { Kit, V } from "./kit";
import type { ScanName } from "./gun";
import { DRUM, CHAMBERS, addChambers, addDrum, addLauncher, addMarksman, addMarksmanMagazine, addPump, addRevolver, addShotgun, addSmg, addSmgMagazine } from "./arsenal";
import { LID, addBelt, addBurst, addBurstBolt, addBurstMagazine, addCarbine, addCarbineBolt, addCarbineMagazine, addLid, addLmg, addMachine, addMachineBolt, addMachineMagazine } from "./automatics";
import { type Looks, type Mount } from "./fittings";
import { BRASS, BRIGHT, H, OLIVE, RED, at } from "./gunparts";
import { addArrow, addBarrels, addBow, addMinigun } from "./handmade";
import { BREAK, LEVER, RAIL_Y, STRING_Y, addBarrelPair, addCell, addCrossbow, addDouble, addLever, addLoop, addQuarrel, addRail, addShells, addSpares } from "./oddities";
import { OPTIC_Z, addOptic } from "./rifle";
import { addBlowgun, addSmoker, addStar } from "./trinkets";
import { addKnife, addPistolFrame, addPistolMagazine, addPistolSlide } from "./sidearms";
import { addRivet, addRivetStrip } from "./tools";
import { SADDLE_LEVER, SIXFOOT, addCoil, addCoilCell, addDesertFrame, addDesertMag, addDesertSlide, addNeedle, addNeedleMag, addQuarrel as addQuarrelGlass, addQuarrelBolt, addSaddle, addSaddleLever, addSaddleTube, addSixfoot, addSixfootMag, addSkyglass, addSkyglassMag, addSlug, addSlugTube, addStitch, addStitchMag, addWhisper, addWhisperMag } from "./snipers";

/* What every weapon is made of: a body, the parts that move, and where attachments go. Everything is given where it sits on the gun. */
export type PartName = "mag" | "slide" | "pump" | "drum" | "lid" | "lever" | "breech" | "barrels" | "arrow" | "knife" | "shells" | "axe" | "bolt";
export interface Piece {
  /** What moves it. The body has no name. */
  name?: PartName; /** Point it turns about. */ pivot?: V; /** Attachments that ride on this piece instead of the body. */ carries?: readonly FitSlot[];
  add?: (k: Kit, detail: boolean, l: Looks) => void; /** A scanned model in place of one built by hand. */ scan?: ScanName | "rifle" | "magazine";
}
export interface Model { pieces: readonly Piece[]; mount: Mount; mark?: Mark; /** The sight it has when nothing else is mounted, where that is one of the parts. */ own?: PartLook }

/** Its own sights stay on under these. */
const bare = (l: Looks): boolean => l.optic === null || l.optic === "pins";
const box = (y: number, z: number, w: number, l: number, low: number, lowZ = z) => ({ y, z, w, l, low, lowZ });
const shells = (l: Looks): number => (l.magazine === "tip" ? OLIVE : RED);

/** Paint, cord and weight on a tomahawk. */
function axeExtras(k: Kit, detail: boolean, l: Looks): void {
  const seg = detail ? 18 : 6; if (l.barrel === "heavy" || l.barrel === "short") { const by = l.barrel === "heavy" ? 1.28 : 0.78; k.reshape(0, (p) => { if (p.y > 0.2) { p.x *= by; p.z *= by; } }); }
  if (l.optic) k.paint(l.optic === "pins" ? 0xf2efe4 : 0xff6a2a, 0.5).round(0.0125, l.optic === "pins" ? 0.005 : 0.013, 0.03, 0.002, [0, 0.262, -0.04]).round(0.0125, l.optic === "pins" ? 0.005 : 0.013, 0.03, 0.002, [0, 0.244, -0.04]);
  if (l.grip === "wrap") for (let i = 0; i < 9; i++) k.paint(i % 2 ? 0x7c7a3f : 0x5f5e30, 0.9).cyl(0.0165, 0.0165, 0.0095, [0, -0.045 + i * 0.0102, 0.0], undefined, seg, false); if (l.grip === "weight") k.paint(0xa88442, 0.3, 0.85).ball(0.023, [0, -0.09, 0.004], [1, 0.8, 1], undefined, seg);
  if (l.magazine) { const c = l.magazine === "extended" ? 0x8c2f22 : 0x2f5a8c; k.paint(c, 0.9).cyl(0.017, 0.017, 0.012, [0, 0.07, 0], undefined, seg).round(0.003, 0.055, 0.014, 0.001, [0.016, 0.04, 0.004], [0, 0, 0.15]); }
}

export const MODELS: Readonly<Record<number, Model>> = {
  [WP.rifle]: { mount: { rail: [0.0725, OPTIC_Z], irons: [-0.13, 0.03], muzzle: [0.045, -0.585, 0.0115], from: -0.4, under: [0.008, -0.3], side: [0.034, 0.036, -0.3], mag: box(-0.03, -0.105, 0.024, 0.066, -0.156, -0.125) }, mark: { y: 0.03, z: -0.1, half: 0.021, long: 0.075 },
    pieces: [{ scan: "rifle", add: (k, d, l) => { if (!l.optic) addOptic(k, d); } }, { name: "mag", scan: "magazine", carries: ["magazine"] }] },
  [WP.sniper]: { mount: { muzzle: [0.055, -0.94, 0.0095], from: -0.52, under: [0.03, -0.5], side: [0.026, 0.05, -0.5], mag: box(0.012, -0.143, 0.022, 0.082, -0.037), stock: 0.1, butt: [-0.045, 0.285] }, mark: { y: 0.03, z: -0.2, half: 0.024, long: 0.1 },
    pieces: [{ scan: "sniper", add: sniperExtras }, { name: "bolt", scan: "sniper" }] },
  [WP.bow]: { mount: {}, pieces: [{ add: addBow }, { name: "arrow", add: (k, d, l) => addArrow(k, d, l.magazine === "tip") }] },
  [WP.tomahawk]: { mount: {}, pieces: [{ name: "axe", scan: "axe", add: axeExtras }] },
  [WP.minigun]: { mount: { rail: [0.1125, -0.075], under: [0.016, -0.165], side: [-0.052, 0.045, -0.09] }, mark: { y: 0.052, z: -0.075, half: 0.0535, long: 0.05 },
    pieces: [{ add: addMinigun }, { name: "barrels", pivot: [0, 0.045, 0], add: addBarrels }] },
  [WP.knife]: { mount: {}, pieces: [{ name: "knife", add: (k, d, l) => addKnife(k, d, { long: (l.optic === "long" ? 1.08 : 1) * (l.barrel === "extended" ? 1.2 : l.barrel === "short" ? 0.78 : 1), black: l.barrel === "heavy", hooked: l.optic === "tip", cord: l.grip === "wrap", weight: l.grip === "weight", stone: l.magazine === "pouch", ring: l.magazine === "quick" }) }] },
  [WP.pistol]: { mount: { rail: [0.0425, 0.018], muzzle: [0.027, -0.15, 0.0085], from: -0.13, under: [-0.004, -0.09], side: [0, -0.02, -0.098], mag: box(-0.08, 0.055, 0.024, 0.04, -0.105, 0.064), fist: { from: -0.06, at: [0, -0.05, 0.047], lean: 0.32 } }, mark: { y: 0.0275, z: -0.078, half: 0.01325, long: 0.04 },
    pieces: [{ add: addPistolFrame, carries: ["grip"] }, { name: "slide", add: addPistolSlide, carries: ["optic", "barrel"] }, { name: "mag", add: addPistolMagazine, carries: ["magazine"] }] },
  [WP.shotgun]: { mount: { rail: [0.076, -0.055], muzzle: [0.05, -0.72, 0.0125], from: -0.52, under: [0.004, -0.27], side: [0.027, 0.04, -0.255], tube: [0.021, -0.67, -0.2, 0.0145], tubeTo: -0.76, stock: 0.08, butt: [-0.025, 0.29] }, mark: { y: 0.04, z: -0.13, half: 0.018, long: 0.085 },
    pieces: [{ add: (k, d, l) => addShotgun(k, d, bare(l)) }, { name: "pump", add: addPump }] },
  [WP.smg]: { mount: { rail: [0.072, -0.06], irons: [-0.21, 0.035], muzzle: [0.034, -0.342, 0.0125], from: -0.235, under: [0.0, -0.2], side: [0.026, 0.03, -0.2], mag: box(-0.02, -0.13, 0.022, 0.034, -0.19, -0.16), stock: 0.07, butt: [-0.018, 0.222] }, mark: { y: 0.034, z: -0.12, half: 0.017, long: 0.07 },
    pieces: [{ add: (k, d, l) => addSmg(k, d, bare(l)) }, { name: "mag", add: addSmgMagazine, carries: ["magazine"] }] },
  [WP.marksman]: { mount: { rail: [0.076, -0.06], irons: [-0.49, 0.025], muzzle: [0.038, -0.83, 0.0135], from: -0.555, under: [0.01, -0.36], side: [0.031, 0.036, -0.42], mag: box(-0.01, -0.108, 0.025, 0.068, -0.086, -0.112) }, mark: { y: 0.036, z: -0.14, half: 0.02, long: 0.085 },
    pieces: [{ add: (k, d, l) => addMarksman(k, d, bare(l)) }, { name: "mag", add: addMarksmanMagazine, carries: ["magazine"] }] },
  [WP.revolver]: { mount: { rail: [0.062, -0.034], muzzle: [0.036, -0.235, 0.0105], from: -0.09, side: [0, -0.002, -0.15], fist: { from: -0.05, at: [0, -0.055, 0.046], lean: 0.3 } }, mark: { y: 0.036, z: -0.17, half: 0.00725, long: 0.045 },
    pieces: [{ add: (k, d, l) => addRevolver(k, d, bare(l)) }, { name: "drum", pivot: DRUM, add: (k, d, l) => at(k, DRUM, () => { const first = k.count; addDrum(k, d); if (l.magazine === "tip") k.paint(0xc8642a, 0.45, 0.4).cyl(0.0219, 0.0219, 0.007, [0, 0, -0.018], [H, 0, 0], d ? 24 : 8); if (l.magazine === "quick") k.paint(BRIGHT, 0.3, 0.85).cyl(0.018, 0.018, 0.0022, [0, 0, 0.0285], [H, 0, 0], d ? 24 : 8); if (l.magazine === "extended") k.reshape(first, (p) => { p.x = DRUM[0] + (p.x - DRUM[0]) * 1.12; p.y = DRUM[1] + (p.y - DRUM[1]) * 1.12; }); }) }] },
  [WP.launcher]: { mount: { rail: [0.1045, -0.045], muzzle: [0.052, -0.448, 0.028], from: -0.36, under: [0.014, -0.25], side: [0.034, 0.02, -0.3], stock: 0.06, butt: [-0.005, 0.235] }, mark: { y: 0.05, z: -0.06, half: 0.015, long: 0.06 },
    pieces: [{ add: (k, d, l) => addLauncher(k, d, bare(l)) }, { name: "drum", pivot: CHAMBERS, add: (k, d, l) => at(k, CHAMBERS, () => { addChambers(k, d); const c = l.magazine === "extended" ? 0x8c2f22 : l.magazine === "tip" ? 0xc8642a : l.magazine === "drum" ? BRASS : null; if (c !== null) for (const z of l.magazine === "drum" ? [-0.03, 0, 0.03] : [0]) k.paint(c, 0.5, 0.3).cyl(0.0455, 0.0455, 0.014, [0, 0, z], [H, 0, 0], d ? 26 : 8); }) }] },
  [WP.lmg]: { mount: { rail: [0.092, -0.08], muzzle: [0.042, -0.81, 0.0145], from: -0.6, under: [-0.014, -0.4], side: [0.034, 0.018, -0.4], mag: box(-0.03, -0.14, 0.066, 0.118, -0.108) }, mark: { y: 0.018, z: -0.17, half: 0.0232, long: 0.07 },
    pieces: [{ add: addLmg }, { name: "lid", pivot: LID, add: (k, d, l) => addLid(k, d, bare(l)), carries: ["optic"] }, { name: "mag", add: (k, d, l) => { const first = k.count; addBelt(k, d); const by = l.magazine === "drum" ? 1.4 : l.magazine === "quick" ? 0.66 : 1; if (by !== 1) k.reshape(first, (p) => { if (p.y < -0.024) p.y = -0.024 + (p.y + 0.024) * by; }); if (l.magazine === "tip") k.paint(0xc8642a, 0.6).round(0.0675, 0.012, 0.1195, 0.003, [-0.014, -0.062, -0.14]); } }] },
  [WP.burst]: { mount: { rail: [0.107, -0.055], muzzle: [0.038, -0.585, 0.0125], from: -0.38, under: [0.002, -0.28], side: [0.032, 0.034, -0.3], mag: box(-0.036, 0.13, 0.026, 0.062, -0.148, 0.117) }, mark: { y: 0.032, z: -0.09, half: 0.0232, long: 0.075 },
    pieces: [{ add: (k, d, l) => addBurst(k, d, bare(l)) }, { name: "slide", add: addBurstBolt }, { name: "mag", add: addBurstMagazine, carries: ["magazine"] }] },
  [WP.double]: { mount: { rail: [0.069, -0.142], muzzle: [0.044, -0.7, 0.0118], from: -0.39, twin: 0.0122, stock: 0.06, butt: [-0.034, 0.29] },
    pieces: [{ add: addDouble, carries: ["grip"] }, { name: "breech", pivot: BREAK, carries: ["optic", "barrel"], add: (k, d, l) => { addBarrelPair(k, d, bare(l)); if (l.optic === "pins") k.paint(0x7dff7a, 0.25).ball(0.0042, [0, 0.0635, -0.69], undefined, undefined, d ? 14 : 5).paint(0x1d1f21, 0.5, 0.4).box(0.004, 0.005, 0.012, [-0.0062, 0.0605, -0.13]).box(0.004, 0.005, 0.012, [0.0062, 0.0605, -0.13]); if (l.magazine === "quick") k.paint(BRIGHT, 0.25, 0.9).round(0.036, 0.007, 0.01, 0.002, [0, 0.03, -0.0905]); } }, { name: "shells", pivot: BREAK, add: (k, d, l) => addShells(k, d, shells(l)) }] },
  [WP.crossbow]: { mount: { rail: [0.092, -0.035], under: [-0.022, -0.26], side: [0.032, 0.012, -0.34] }, mark: { y: 0.026, z: -0.2, half: 0.0202, long: 0.075 },
    pieces: [{ add: (k, d, l) => { addCrossbow(k, d, bare(l), l.barrel === "short" ? 0.8 : 1, l.barrel === "long"); addSpares(k, d); if (l.grip === "rod") k.paint(BRIGHT, 0.35, 0.85).round(0.09, 0.008, 0.016, 0.003, [0, 0.02, -0.505]).rod([-0.04, 0.02, -0.5], [-0.028, 0.022, -0.43], 0.004, 0.004, 8).rod([0.04, 0.02, -0.5], [0.028, 0.022, -0.43], 0.004, 0.004, 8); } }, { name: "arrow", add: (k, d, l) => at(k, [0, STRING_Y, 0], () => addQuarrel(k, d, l.magazine === "extended" ? 1.5 : 1, l.magazine === "tip")) }] },
  [WP.carbine]: { mount: { rail: [0.076, -0.07], irons: [-0.325, 0.035], muzzle: [0.038, -0.53, 0.0205], from: -0.352, under: [0.008, -0.27], side: [0.034, 0.034, -0.29], mag: box(-0.034, -0.119, 0.0245, 0.06, -0.176, -0.149), stock: 0.12, butt: [-0.008, 0.228] }, mark: { y: 0.052, z: -0.142, half: 0.0182, long: 0.045 },
    pieces: [{ add: (k, d, l) => { addCarbine(k, d, bare(l)); if (l.barrel === "brake") { k.paint(0xc8642a, 0.45, 0.4); for (let i = 0; i < 4; i++) for (const s of [-1, 1]) k.round(0.0016, 0.012, 0.016, 0.0006, [s * 0.0205, 0.038, -0.38 - i * 0.034]); } } }, { name: "slide", add: addCarbineBolt }, { name: "mag", add: addCarbineMagazine, carries: ["magazine"] }] },
  [WP.lever]: { mount: { rail: [0.076, -0.085], muzzle: [0.048, -0.755, 0.0128], from: -0.56, side: [0.031, 0.02, -0.36], tube: [0.021, -0.545, -0.16, 0.0098], tubeTo: -0.735, butt: [-0.034, 0.285] }, mark: { y: 0.03, z: -0.03, half: 0.0182, long: 0.055 },
    pieces: [{ add: (k, d, l) => addLever(k, d, bare(l)), carries: ["optic", "barrel", "magazine", "grip"] }, { name: "lever", pivot: LEVER, add: (k, d, l) => addLoop(k, d, l.grip === "rod", l.grip === "wrap") }] },
  [WP.machine]: { mount: { rail: [0.069, 0.012], muzzle: [0.036, -0.225, 0.0088], from: -0.19, under: [0.008, -0.12], side: [0.03, 0.028, -0.125], mag: box(-0.1, 0.03, 0.023, 0.036, -0.15, 0.038) }, mark: { y: 0.028, z: -0.1, half: 0.0182, long: 0.05 },
    pieces: [{ add: (k, d, l) => { addMachine(k, d, bare(l)); if (l.grip === "stock") k.paint(0x33383b, 0.42, 0.75).rod([-0.016, 0.044, 0.058], [-0.016, 0.034, 0.23], 0.004, 0.004, 8).rod([0.016, 0.044, 0.058], [0.016, 0.034, 0.23], 0.004, 0.004, 8).round(0.042, 0.096, 0.012, 0.005, [0, -0.008, 0.234]); } }, { name: "slide", add: addMachineBolt }, { name: "mag", add: addMachineMagazine, carries: ["magazine"] }] },
  [WP.rail]: { own: "scope2", mount: { rail: [0.096, -0.07], muzzle: [RAIL_Y, -0.73, 0.031], from: -0.26, under: [-0.024, -0.34], side: [0.034, 0.0, -0.34], mag: box(-0.02, -0.12, 0.036, 0.066, -0.086) }, mark: { y: 0.034, z: -0.12, half: 0.0268, long: 0.085 },
    pieces: [{ add: addRail }, { name: "mag", add: addCell, carries: ["magazine"] }] },
  [WP.stars]: { mount: {}, pieces: [{ name: "axe", add: addStar }] },
  [WP.smoker]: { mount: { rail: [0.092, -0.07] }, pieces: [{ add: addSmoker }] },
  [WP.blowdart]: { mount: {}, pieces: [{ add: addBlowgun }] },
  [WP.skyglass]: { own: "scope4", mount: { rail: [0.073, -0.08], muzzle: [0.042, -1.02, 0.011], from: -0.55, under: [0.012, -0.48], side: [0.028, 0.04, -0.46], mag: box(-0.02, -0.12, 0.024, 0.066, -0.08), stock: 0.1, butt: [-0.04, 0.29] },
    pieces: [{ add: addSkyglass }, { name: "mag", add: addSkyglassMag, carries: ["magazine"] }] },
  [WP.sixfoot]: { own: "scope4", mount: { rail: [0.077, -0.08], muzzle: [0.046, -SIXFOOT, 0.0135], from: -0.7, under: [0.014, -0.62], side: [0.03, 0.042, -0.58], mag: box(-0.02, -0.13, 0.028, 0.066, -0.09), stock: 0.1, butt: [-0.045, 0.31] },
    pieces: [{ add: addSixfoot }, { name: "mag", add: addSixfootMag, carries: ["magazine"] }] },
  [WP.desert]: { own: "scope4", mount: { rail: [0.058, -0.05], muzzle: [0.034, -0.78, 0.014], from: -0.28, side: [0.018, 0.012, -0.1], mag: box(-0.04, 0.028, 0.022, 0.034, -0.11, 0.03), fist: { from: -0.05, at: [0, -0.055, 0.03], lean: 0.28 } },
    pieces: [{ add: addDesertFrame, carries: ["grip"] }, { name: "slide", add: addDesertSlide, carries: ["optic", "barrel"] }, { name: "mag", add: addDesertMag, carries: ["magazine"] }] },
  [WP.slug]: { own: "scope4", mount: { rail: [0.071, -0.07], muzzle: [0.046, -0.92, 0.014], from: -0.5, under: [0.006, -0.36], side: [0.028, 0.036, -0.34], tube: [0.02, -0.7, -0.22, 0.012], tubeTo: -0.82, stock: 0.08, butt: [-0.03, 0.3] },
    pieces: [{ add: addSlug }, { name: "mag", add: addSlugTube, carries: ["magazine"] }] },
  [WP.whisper]: { own: "scope4", mount: { rail: [0.071, -0.07], muzzle: [0.04, -0.86, 0.018], from: -0.48, under: [0.01, -0.34], side: [0.028, 0.034, -0.32], mag: box(-0.02, -0.11, 0.024, 0.066, -0.1), stock: 0.1, butt: [-0.03, 0.27] },
    pieces: [{ add: addWhisper }, { name: "mag", add: addWhisperMag, carries: ["magazine"] }] },
  [WP.saddle]: { own: "scope4", mount: { rail: [0.071, -0.06], muzzle: [0.046, -0.95, 0.013], from: -0.56, side: [0.03, 0.02, -0.34], tube: [0.02, -0.72, -0.17, 0.01], tubeTo: -0.84, stock: 0.08, butt: [-0.034, 0.3] },
    pieces: [{ add: addSaddle, carries: ["optic", "barrel", "grip"] }, { name: "lever", pivot: [...SADDLE_LEVER], add: addSaddleLever }, { name: "mag", add: addSaddleTube, carries: ["magazine"] }] },
  [WP.coil]: { own: "scope4", mount: { rail: [0.087, -0.07], muzzle: [0.044, -0.96, 0.016], from: -0.4, under: [-0.01, -0.38], side: [0.03, 0.02, -0.36], mag: box(-0.02, -0.12, 0.03, 0.06, -0.08) },
    pieces: [{ add: addCoil }, { name: "mag", add: addCoilCell, carries: ["magazine"] }] },
  [WP.stitch]: { own: "scope4", mount: { rail: [0.075, -0.07], irons: [-0.32, 0.03], muzzle: [0.04, -0.88, 0.011], from: -0.5, under: [0.008, -0.34], side: [0.028, 0.034, -0.32], mag: box(-0.03, 0.1, 0.024, 0.066, -0.11, 0.1), stock: 0.08, butt: [-0.03, 0.28] },
    pieces: [{ add: addStitch }, { name: "mag", add: addStitchMag, carries: ["magazine"] }] },
  [WP.quarrel]: { own: "scope4", mount: { rail: [0.054, -0.04], muzzle: [0.04, -0.42, 0.008], from: -0.28, under: [-0.01, -0.22], side: [0.028, 0.012, -0.2], mag: box(0.0, -0.06, 0.03, 0.08, -0.04) },
    pieces: [{ add: (k, d, l) => addQuarrelGlass(k, d, l) }, { name: "arrow", add: addQuarrelBolt }] },
  [WP.needle]: { own: "scope4", mount: { rail: [0.067, -0.06], muzzle: [0.036, -0.78, 0.009], from: -0.42, under: [0.006, -0.28], side: [0.026, 0.03, -0.26], mag: box(-0.02, -0.1, 0.024, 0.05, -0.09), stock: 0.08, butt: [-0.02, 0.23] },
    pieces: [{ add: addNeedle }, { name: "mag", add: addNeedleMag, carries: ["magazine"] }] },
  [WP.rivet]: { mount: { rail: [0.085, -0.06], muzzle: [0.04, -0.42, 0.0125], from: -0.3, under: [0.006, -0.19], side: [0.029, 0.04, -0.19], mag: box(-0.02, -0.1, 0.028, 0.052, -0.137, -0.148) }, mark: { y: 0.036, z: -0.09, half: 0.0272, long: 0.1 },
    pieces: [{ add: (k, d, l) => addRivet(k, d, bare(l)) }, { name: "mag", add: addRivetStrip, carries: ["magazine"] }] },
};
/** Middle of the scope that belongs to the scan. */
const SCOPE_Y = 0.0885;
/** Bigger or smaller glass in front of the sniper's own scope. */
function sniperExtras(k: Kit, detail: boolean, l: Looks): void {
  if (!l.optic) return; const seg = detail ? 32 : 9, long = l.optic === "scope4"; k.paint(0x1d1f21, 0.5, 0.45); k.cyl(long ? 0.0135 : 0.0165, long ? 0.0195 : 0.0165, long ? 0.1 : 0.022, [0, SCOPE_Y, long ? -0.238 : -0.2], [H, 0, 0], seg, true); if (detail) k.paint(0x08090a, 0.9).cyl(0.0125, 0.0125, 0.002, [0, SCOPE_Y, -0.192], [H, 0, 0], seg);
  if (long) k.paint(0x1d1f21, 0.5, 0.45).cyl(0.0155, 0.0125, 0.045, [0, SCOPE_Y, -0.068], [H, 0, 0], seg, true); else k.paint(0xd98a2a, 0.12, 0.2).cyl(0.0152, 0.0152, 0.002, [0, SCOPE_Y, -0.2095], [H, 0, 0], seg);
}
