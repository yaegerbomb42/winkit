import * as THREE from "three";
import { WP } from "@winkit/shared";
import { engraving, type Mark } from "./brand";
import { gun, scanMaterial, scans } from "./gun";
import type { Kit, V } from "./kit";
import { Kit as MakeKit, kitMaterial } from "./kit";
import { EJECT, GRIP_POS, GUARD_POS, MAG_POS, MUZZLE, OPTIC_Y, OPTIC_Z, addFar, addOptic, addWorldRifle } from "./rifle";
import { CHAMBERS, DRUM, PRISM, addChambers, addDrum, addLauncher, addMarksman, addMarksmanMagazine, addPump, addRevolver, addShotgun, addSmg, addSmgMagazine } from "./arsenal";
import { addKnife, addPistol, addPistolFrame, addPistolMagazine, addPistolSlide } from "./sidearms";

/* How each weapon is built and held. Metres, -Z is forward, the origin is where the right hand is. */
export interface Hold {
  muzzle: THREE.Vector3; eject: THREE.Vector3; grip: THREE.Vector3; guard: THREE.Vector3; mag: THREE.Vector3;
  /** First person: resting place, height of the sight line, distance when aiming, and how the left hand turns to hold it. */
  hip: V; sight: number; /** Sights that sit beside the weapon. */ sightX?: number; adsZ: number; left: V;
  /** Third person: shift from where a rifle would be. */
  shift: V;
  /** Push back and climb per shot. */
  kick: number; climb: number;
}
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z), H = Math.PI / 2;
const NOCK = -0.03, REST = -0.34, BOW_Z = -0.5, TIP: V = [0, 0.5, -0.37];
export const HOLDS: readonly Hold[] = [
  { muzzle: MUZZLE, eject: EJECT, grip: GRIP_POS, guard: GUARD_POS, mag: MAG_POS, hip: [0.108, -0.148, -0.345], sight: OPTIC_Y, adsZ: -0.15, left: [0, 0, 0], shift: [0, 0, 0], kick: 1, climb: 1 },
  { muzzle: v(0, 0.034, -0.95), eject: v(0.02, 0.05, -0.1), grip: v(0, -0.03, 0.02), guard: v(0, 0.0, -0.36), mag: v(0, -0.05, -0.12), hip: [0.112, -0.135, -0.33], sight: 0.0735, adsZ: -0.13, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.6, climb: 3.4 },
  { muzzle: v(0, 0.02, BOW_Z - 0.2), eject: v(0, 0, 0), grip: v(0, 0, -0.1), guard: v(0, -0.02, BOW_Z), mag: v(0.1, -0.2, 0.2), hip: [0.07, -0.11, -0.3], sight: 0.105, sightX: -0.05, adsZ: -0.24, left: [0.2, 0.25, 1.35], shift: [0, 0, -0.06], kick: 0.6, climb: 0.5 },
  { muzzle: v(0, 0.2, -0.12), eject: v(0, 0, 0), grip: v(0, 0, 0.02), guard: v(-0.3, -0.22, -0.02), mag: v(-0.1, -0.1, 0), hip: [0.21, -0.21, -0.5], sight: 0.17, sightX: -0.15, adsZ: -0.46, left: [0, 0, 0], shift: [0.13, 0.06, -0.02], kick: 0, climb: 0 },
  { muzzle: v(0, 0.045, -0.33), eject: v(0.045, 0.02, -0.08), grip: GRIP_POS, guard: v(-0.012, -0.004, -0.13), mag: v(0, -0.07, -0.06), hip: [0.118, -0.135, -0.36], sight: 0.135, adsZ: -0.33, left: [0, 0, 0], shift: [0.02, -0.06, 0.03], kick: 0.35, climb: 0.3 },
  { muzzle: v(0, 0.17, -0.05), eject: v(0, 0, 0), grip: v(0, 0, 0.02), guard: v(-0.26, -0.12, -0.12), mag: v(-0.1, -0.1, 0), hip: [0.17, -0.17, -0.42], sight: 0.13, sightX: -0.1, adsZ: -0.4, left: [0, 0, 0], shift: [0.1, 0.02, -0.04], kick: 0, climb: 0 },
  { muzzle: v(0, 0.027, -0.15), eject: v(0.014, 0.038, -0.036), grip: v(0, -0.045, 0.022), guard: v(-0.014, -0.05, 0.012), mag: v(0, -0.09, 0.05), hip: [0.1, -0.12, -0.36], sight: 0.0457, adsZ: -0.3, left: [0, 0, 0.12], shift: [0.04, 0, -0.14], kick: 1.1, climb: 1.2 },
  { muzzle: v(0, 0.05, -0.73), eject: v(0.024, 0.044, -0.085), grip: GRIP_POS, guard: v(0, 0.008, -0.4), mag: v(0, -0.02, -0.12), hip: [0.112, -0.138, -0.33], sight: 0.083, adsZ: -0.16, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.7, climb: 2.8 },
  { muzzle: v(0, 0.034, -0.36), eject: v(0.02, 0.04, -0.09), grip: GRIP_POS, guard: v(-0.004, 0.002, -0.2), mag: v(0, -0.09, -0.13), hip: [0.108, -0.132, -0.33], sight: 0.0855, adsZ: -0.2, left: [0, 0, 0], shift: [0, 0, 0.02], kick: 0.75, climb: 0.8 },
  { muzzle: v(0, 0.038, -0.85), eject: v(0.024, 0.044, -0.085), grip: GRIP_POS, guard: v(0, 0.012, -0.33), mag: v(0, -0.05, -0.108), hip: [0.112, -0.142, -0.34], sight: PRISM[1], adsZ: -0.13, left: [0, 0, 0], shift: [0, 0, 0], kick: 1.9, climb: 1.9 },
  { muzzle: v(0, 0.036, -0.25), eject: v(0, 0, 0), grip: v(0, -0.045, 0.022), guard: v(-0.014, -0.05, 0.012), mag: v(-0.02, -0.02, -0.05), hip: [0.1, -0.12, -0.36], sight: 0.0598, adsZ: -0.3, left: [0, 0, 0.12], shift: [0.04, 0, -0.14], kick: 2.4, climb: 3.6 },
  { muzzle: v(0, 0.052, -0.46), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, 0.016, -0.32), mag: v(0, -0.03, -0.12), hip: [0.118, -0.16, -0.34], sight: 0.1225, adsZ: -0.24, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.3, climb: 2.4 },
];

// ---- Built by hand, for want of a free scan

/** Hunting recurve: laminated limbs, a carved riser, a shelf for the arrow. */
function addBow(k: Kit, detail: boolean) {
  const n = detail ? 9 : 5, seg = detail ? 10 : 6;
  for (const s of [1, -1]) {
    // The limb sweeps toward the archer, then flicks forward at the tip
    const at = (t: number): V => [0, s * (0.13 + 0.37 * t), BOW_Z + 0.03 + 0.17 * t * t - 0.075 * Math.max(0, t - 0.72) * 4.2 * (t - 0.72) * 3.2];
    for (let i = 0; i < n; i++) { const a = at(i / n), b = at((i + 1) / n), w = 0.037 - 0.02 * (i / n), len = Math.hypot(b[1] - a[1], b[2] - a[2]) + 0.004, ang = Math.atan2(b[2] - a[2], b[1] - a[1]); k.paint(0x3a2417, 0.42).box(w, len, 0.0075, [0, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], [ang, 0, 0]); k.paint(0x8a5a2e, 0.4).box(w * 0.98, len, 0.004, [0, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 - 0.0055], [ang, 0, 0]); }
    k.paint(0x6b4020, 0.38).round(0.034, 0.14, 0.05, 0.014, [0, s * 0.095, BOW_Z + 0.008], [s * 0.12, 0, 0], detail ? 3 : 1).paint(0x20201f, 0.5, 0.6).box(0.04, 0.016, 0.022, [0, s * 0.155, BOW_Z + 0.024]);
    k.paint(0xd9c9a0, 0.7).cyl(0.0065, 0.0065, 0.02, [0, s * 0.488, BOW_Z + 0.13], undefined, 6);
  }
  k.paint(0x2a1c14, 0.85).turned([[0.06, 0.012], [0.05, 0.0195], [0, 0.0175], [-0.045, 0.02], [-0.06, 0.012]], [0, -0.02, BOW_Z + 0.004], seg, [0.86, 1, 1.15]); if (detail) for (let i = 0; i < 7; i++) k.paint(0x3a281c, 0.9).cyl(0.0195, 0.0195, 0.004, [0, -0.056 + i * 0.012, BOW_Z + 0.004], undefined, 12);
  k.paint(0x6b4020, 0.38).round(0.03, 0.03, 0.05, 0.008, [0.006, 0.052, BOW_Z + 0.004]).paint(0x16181a, 0.5, 0.5).cyl(0.0035, 0.0035, 0.05, [-0.018, 0.105, BOW_Z - 0.02], [0, 0, H], 6).add(new THREE.TorusGeometry(0.017, 0.0014, 6, detail ? 26 : 8), [-0.05, 0.105, BOW_Z - 0.02]).paint(0xff5b2e, 0.3).ball(0.0024, [-0.05, 0.105, BOW_Z - 0.02]).cyl(0.0006, 0.0006, 0.016, [-0.05, 0.097, BOW_Z - 0.02], undefined, 5);
}
/** Carbon shaft, broadhead and three vanes, tip toward -Z, nock at the origin. */
export function addArrow(k: Kit, detail: boolean) {
  k.paint(0x2a2622, 0.45, 0.1).cyl(0.0032, 0.0032, 0.68, [0, 0, -0.34], [H, 0, 0], detail ? 10 : 5); k.paint(0xb9bcc0, 0.25, 0.9).cyl(0.0004, 0.0046, 0.045, [0, 0, -0.7], [-H, 0, 0], detail ? 8 : 5); for (let i = 0; i < 3; i++) k.add(new THREE.ConeGeometry(0.014, 0.042, 3, 1).scale(0.08, 1, 1), [Math.sin(i * 2.094) * 0.002, Math.cos(i * 2.094) * 0.002, -0.694], [-H, i * 2.094, 0]);
  for (let i = 0; i < 3; i++) k.paint(i ? 0xe8e2d2 : 0xff6a2a, 0.7).add(new THREE.BoxGeometry(0.0012, 0.018, 0.07), [Math.sin(i * 2.094) * 0.0105, Math.cos(i * 2.094) * 0.0105, -0.06], [0, 0, -i * 2.094]); k.paint(0xff6a2a, 0.5).cyl(0.004, 0.004, 0.014, [0, 0, -0.004], [H, 0, 0], 6);
}
/** Body of the pocket minigun. The six barrels are built apart so they can turn. */
function addMinigun(k: Kit, detail: boolean) {
  const seg = detail ? 24 : 9, y = 0.045;
  k.paint(0x26292b, 0.4, 0.75).cyl(0.031, 0.031, 0.075, [0, y, -0.075], [H, 0, 0], seg).cyl(0.034, 0.034, 0.012, [0, y, -0.112], [H, 0, 0], seg).cyl(0.024, 0.031, 0.03, [0, y, -0.024], [-H, 0, 0], seg).paint(0x5a6064, 0.35, 0.8).cyl(0.017, 0.02, 0.004, [0, y, -0.0075], [-H, 0, 0], seg).paint(0xb8892f, 0.35, 0.85).cyl(0.006, 0.006, 0.006, [0, y, -0.005], [H, 0, 0], 8);
  k.paint(0xb8892f, 0.35, 0.85).cyl(0.0325, 0.0325, 0.006, [0, y, -0.052], [H, 0, 0], seg).cyl(0.0325, 0.0325, 0.006, [0, y, -0.096], [H, 0, 0], seg);
  k.paint(0x1c1e20, 0.55, 0.4).round(0.03, 0.03, 0.055, 0.008, [0.036, y - 0.006, -0.062]).cyl(0.012, 0.012, 0.05, [0.041, y + 0.008, -0.06], [H, 0, 0], 12); // Motor
  k.paint(0x2c2925, 0.8).round(0.03, 0.085, 0.036, 0.012, [0, -0.035, 0.018], [-0.3, 0, 0]).round(0.028, 0.03, 0.06, 0.008, [0, 0.012, -0.02]); k.paint(0x15171a, 0.5, 0.6).box(0.006, 0.02, 0.006, [0, -0.006, -0.022], [0.3, 0, 0]);
  k.paint(0x515a3f, 0.65, 0.2).cyl(0.045, 0.045, 0.042, [0, -0.028, -0.075], [0, 0, H], seg).paint(0x3c432f, 0.7, 0.2).cyl(0.03, 0.03, 0.0445, [0, -0.028, -0.075], [0, 0, H], seg); k.paint(0xd6a94a, 0.35, 0.8); for (let i = 0; i < (detail ? 7 : 3); i++) k.cyl(0.0036, 0.0036, 0.026, [0.028, 0.004 + i * 0.006, -0.055 - Math.sin(i * 0.5) * 0.008], [0, 0, H], 6);
  k.paint(0x26292b, 0.4, 0.75); for (const z of [-0.045, -0.105]) k.box(0.006, 0.034, 0.006, [0, y + 0.044, z]); k.paint(0x2c2925, 0.8).capsule(0.0065, 0.062, [0, y + 0.062, -0.075], [H, 0, 0], 8); // Top handle doubles as the sight
  k.paint(0xff5b2e, 0.4).ball(0.0022, [0, y + 0.0705, -0.108]);
}
function addBarrels(k: Kit, detail: boolean) {
  const seg = detail ? 12 : 5, y = 0.045; k.paint(0x33373a, 0.3, 0.9);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2, x = Math.cos(a) * 0.0165, q = Math.sin(a) * 0.0165; k.cyl(0.0052, 0.0052, 0.21, [x, y + q, -0.222], [H, 0, 0], seg); if (detail) k.paint(0x050505, 0.9).cyl(0.0032, 0.0032, 0.001, [x, y + q, -0.3275], [H, 0, 0], 8).paint(0x33373a, 0.3, 0.9); }
  k.paint(0x1d2022, 0.45, 0.8); for (const z of [-0.19, -0.3]) k.cyl(0.0245, 0.0245, 0.009, [0, y, z], [H, 0, 0], detail ? 24 : 8); k.cyl(0.005, 0.005, 0.2, [0, y, -0.21], [H, 0, 0], 6);
}
/** Adds a part that is built around its own middle. */
const at = (k: Kit, p: V, add: () => void): void => { const was = k.base.clone(); k.base.multiply(new THREE.Matrix4().makeTranslation(...p)); add(); k.base.copy(was); };
/** The copy other players carry, added to a soldier's body so it costs no extra draw call. */
export function addWorldWeapon(k: Kit, i: number) {
  if (i === WP.sniper) addFar(k, scans.sniper.far!); else if (i === WP.tomahawk) addFar(k, scans.axe.far!, 0.5); else if (i === WP.minigun) { addMinigun(k, false); addBarrels(k, false); }
  else if (i === WP.bow) { addBow(k, false); k.paint(0xe9e4d2, 0.8); for (const s of [1, -1]) k.rod([0, s * TIP[1], TIP[2]], [0, 0, -0.14], 0.0022, 0.0022, 4); k.base.makeTranslation(0, 0, -0.14); addArrow(k, false); k.base.identity(); }
  else if (i === WP.knife) addKnife(k, false); else if (i === WP.pistol) addPistol(k, false);
  else if (i === WP.shotgun) { addShotgun(k, false); addPump(k, false); } else if (i === WP.smg) { addSmg(k, false); addSmgMagazine(k, false); } else if (i === WP.marksman) { addMarksman(k, false); addMarksmanMagazine(k, false); }
  else if (i === WP.revolver) { addRevolver(k, false); at(k, DRUM, () => addDrum(k, false)); } else if (i === WP.launcher) { addLauncher(k, false); at(k, CHAMBERS, () => addChambers(k, false)); }
  else addWorldRifle(k);
}
export const worldArrow = () => { const k = new MakeKit(); addArrow(k, false); return k.build(); };

/** Where each gun carries the name. Blades and the bow have no flat side for it. */
const MARKS: Readonly<Record<number, Mark>> = {
  [WP.rifle]: { y: 0.03, z: -0.1, half: 0.021, long: 0.075 }, [WP.sniper]: { y: 0.03, z: -0.2, half: 0.024, long: 0.1 }, [WP.minigun]: { y: 0.052, z: -0.075, half: 0.0535, long: 0.05 },
  [WP.pistol]: { y: 0.0275, z: -0.078, half: 0.01325, long: 0.04 }, [WP.shotgun]: { y: 0.04, z: -0.13, half: 0.018, long: 0.085 }, [WP.smg]: { y: 0.034, z: -0.12, half: 0.017, long: 0.07 },
  [WP.marksman]: { y: 0.036, z: -0.14, half: 0.02, long: 0.085 }, [WP.revolver]: { y: 0.036, z: -0.17, half: 0.00725, long: 0.045 }, [WP.launcher]: { y: 0.05, z: -0.06, half: 0.015, long: 0.06 },
};
/** A weapon in the player's own hands, with the parts that move. */
export interface Held {
  root: THREE.Group; mag: THREE.Object3D | null; bolt: THREE.Object3D | null; barrels: THREE.Object3D | null; arrow: THREE.Object3D | null; axe: THREE.Object3D | null; slide: THREE.Object3D | null; knife: THREE.Object3D | null; pump: THREE.Object3D | null; drum: THREE.Object3D | null;
  /** Bow only: puts the string between the tips and this point. */
  string: ((z: number) => void) | null;
}
const cache = new Map<number, Held>();
export function held(i: number, pbr: boolean): Held {
  const old = cache.get(i); if (old) return old;
  const root = new THREE.Group(), mat = kitMaterial(pbr, 0.8), h: Held = { root, mag: null, bolt: null, barrels: null, arrow: null, axe: null, slide: null, knife: null, pump: null, drum: null, string: null };
  const kit = (fn: (k: Kit) => void) => { const k = new MakeKit(); fn(k); const m = new THREE.Mesh(k.build(), mat); root.add(m); return m; };
  if (i === WP.rifle) {
    const steel = scanMaterial(gun.sheet, pbr); root.add(new THREE.Mesh(gun.body, steel)); h.mag = new THREE.Mesh(gun.magazine, steel); root.add(h.mag); kit((k) => addOptic(k, true));
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.0232, 32), new THREE.MeshBasicMaterial({ color: 0x6f8fa8, transparent: true, opacity: 0.07, depthWrite: false })); glass.position.set(0, OPTIC_Y, OPTIC_Z - 0.018); root.add(glass);
  } else if (i === WP.sniper) {
    const m = scanMaterial(scans.sniper.sheet, pbr, 1); root.add(new THREE.Mesh(scans.sniper.geo, m)); h.bolt = new THREE.Mesh(scans.sniper.bolt!, m); root.add(h.bolt);
  } else if (i === WP.bow) {
    kit((k) => addBow(k, true)); h.arrow = kit((k) => addArrow(k, true)); const cord = new THREE.MeshStandardMaterial({ color: 0xe9e4d2, roughness: 0.8 }), g = new THREE.CylinderGeometry(0.0007, 0.0007, 1, 6), a = new THREE.Mesh(g, cord), b = new THREE.Mesh(g, cord); root.add(a, b);
    const p = v(0, 0, 0), t = v(0, 0, 0); h.string = (z) => { for (const [m, s] of [[a, 1], [b, -1]] as const) { t.set(0, s * TIP[1], TIP[2]); p.set(0, 0, z); m.position.lerpVectors(t, p, 0.5); m.scale.y = t.distanceTo(p); m.quaternion.setFromUnitVectors(UP, t.sub(p).normalize()); } h.arrow!.position.set(0, 0, z); };
  } else if (i === WP.tomahawk) { h.axe = new THREE.Mesh(scans.axe.geo, scanMaterial(scans.axe.sheet, pbr, 1)); root.add(h.axe); }
  else if (i === WP.knife) h.knife = kit((k) => addKnife(k, true));
  else if (i === WP.pistol) { kit((k) => addPistolFrame(k, true)); h.slide = kit((k) => addPistolSlide(k, true)); h.mag = kit((k) => addPistolMagazine(k, true)); }
  else if (i === WP.shotgun) { kit((k) => addShotgun(k, true)); h.pump = kit((k) => addPump(k, true)); }
  else if (i === WP.smg) { kit((k) => addSmg(k, true)); h.mag = kit((k) => addSmgMagazine(k, true)); }
  else if (i === WP.marksman) { kit((k) => addMarksman(k, true)); h.mag = kit((k) => addMarksmanMagazine(k, true)); }
  else if (i === WP.revolver) { kit((k) => addRevolver(k, true)); h.drum = kit((k) => addDrum(k, true)); h.drum.position.set(...DRUM); }
  else if (i === WP.launcher) { kit((k) => addLauncher(k, true)); h.drum = kit((k) => addChambers(k, true)); h.drum.position.set(...CHAMBERS); }
  else { kit((k) => addMinigun(k, true)); const spin = new THREE.Group(), m = kit((k) => addBarrels(k, true)); m.position.y = -0.045; spin.position.y = 0.045; spin.add(m); root.add(spin); h.barrels = spin; }
  const mark = MARKS[i]; if (mark) (h.slide ?? root).add(engraving(mark, pbr)); cache.set(i, h); return h;
}
const UP = v(0, 1, 0);
export const BOW = { nock: NOCK, rest: REST };
