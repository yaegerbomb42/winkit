import * as THREE from "three";
import { WOOD, type Kit, type V } from "./kit";
import { cut } from "./sidearms";

/* What the hand-built guns have in common: colours, tubes, grips, rails and sights. Metres, -Z is forward, the origin is where the right hand is. */
export const H = Math.PI / 2, BLACK = 0x1d1f21, POLYMER = 0x24272a, STEEL = 0x33383b, BRIGHT = 0x9aa0a4, WALNUT = 0x6a3f22, TAN = 0x7d6c4c, OLIVE = 0x4d5438, RED = 0x962b20, BRASS = 0xc79a44;
/** A tube along the gun between two depths. */
export const along = (k: Kit, r: number, z0: number, z1: number, y: number, seg: number, x = 0, r1 = r): Kit => k.cyl(r, r1, Math.abs(z1 - z0), [x, y, (z0 + z1) / 2], [H, 0, 0], seg);
export const bore = (k: Kit, r: number, z: number, y: number, seg: number): Kit => k.paint(0x050505, 0.95).cyl(r, r, 0.002, [0, y, z - 0.0005], [H, 0, 0], seg);
/** A band of ribs across something held: `n` of them between two depths. */
export const ribs = (k: Kit, n: number, z0: number, z1: number, s: V, y: number): void => { for (let i = 0; i < n; i++) k.box(s[0], s[1], s[2], [0, y, z0 + ((z1 - z0) * i) / (n - 1)]); };

/** Raked grip, trigger and guard, the same shape on every long gun. */
export function grip(k: Kit, detail: boolean, color = POLYMER, rough = 0.7): void {
  if (color === WALNUT) k.paint(color, rough, 0, WOOD); else k.paint(color, rough, 0.05); cut(k, [[-0.002, 0.006], [0.047, 0.006], [0.062, -0.03], [0.082, -0.1], [0.044, -0.112], [0.022, -0.052]], 0.031, 0.007, 0, undefined, detail);
  k.paint(BLACK, 0.5, 0.4); cut(k, [[-0.066, 0.004], [-0.066, -0.03], [-0.056, -0.038], [-0.002, -0.038], [0.014, -0.02], [0.014, 0.004]], 0.011, 0.002, 0, [[-0.06, -0.002], [-0.06, -0.027], [-0.053, -0.033], [-0.004, -0.033], [0.006, -0.018], [0.006, -0.002]], detail);
  if (detail) k.paint(BRIGHT, 0.4, 0.7).rod([0, 0.002, -0.024], [0, -0.014, -0.029], 0.0032, 0.0028, 8).rod([0, -0.013, -0.029], [0, -0.025, -0.024], 0.0028, 0.002, 8);
}
/** Square-notched rail for sights. */
export function rail(k: Kit, z0: number, z1: number, y: number, detail: boolean): void {
  k.paint(BLACK, 0.5, 0.5).box(0.018, 0.006, z1 - z0, [0, y, (z0 + z1) / 2]); if (!detail) return;
  const n = Math.floor((z1 - z0) / 0.01); ribs(k, n, z0 + 0.004, z1 - 0.004, [0.021, 0.004, 0.0052], y + 0.004);
}

/** Post in front between two ears, notch behind. The line over them runs `0.017` above the rail. */
export function sights(k: Kit, detail: boolean, y: number, front: number, back: number): void {
  k.paint(BLACK, 0.55, 0.4); for (const x of [-0.009, 0.009]) k.box(0.0028, 0.022, 0.009, [x, y + 0.009, front]); k.box(0.021, 0.004, 0.012, [0, y, front]).box(0.0024, 0.017, 0.004, [0, y + 0.0085, front]);
  for (const x of [-0.0065, 0.0065]) k.box(0.007, 0.015, 0.007, [x, y + 0.0095, back]); k.box(0.02, 0.005, 0.01, [0, y, back]); if (detail) k.paint(0x9dff9a, 0.3).ball(0.0014, [0, y + 0.0155, front + 0.0022], undefined, undefined, 8);
}

/** Adds a part that is built around its own middle. */
export const at = (k: Kit, p: V, add: () => void): void => { const was = k.base.clone(); k.base.multiply(new THREE.Matrix4().makeTranslation(...p)); add(); k.base.copy(was); };
/** A tube you can look through: `rf` in front, `rb` behind. */
export function hollow(k: Kit, y: number, z0: number, z1: number, rf: number, rb: number, detail: boolean): void {
  const seg = detail ? 32 : 9, l = z1 - z0, z = (z0 + z1) / 2, wall = 0.0024;
  if (!detail) { along(k, rb, z0, z1, y, seg, 0, rf); return; }
  k.add(new THREE.CylinderGeometry(rb, rf, l, seg, 1, true), [0, y, z], [H, 0, 0]); k.add(new THREE.TorusGeometry(rf - wall / 2, wall / 2 + 0.0004, 8, 40), [0, y, z0]).add(new THREE.TorusGeometry(rb - wall / 2, wall / 2 + 0.0004, 8, 40), [0, y, z1]);
  const { color, rough, metal } = k; k.paint(0x08090a, 0.85).add(new THREE.CylinderGeometry(rb - wall, rf - wall, l, 36, 1, true).scale(-1, 1, 1), [0, y, z], [H, 0, 0]).paint(color, rough, metal);
}
