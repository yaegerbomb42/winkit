import * as THREE from "three";
import type { Looks } from "./fittings";
import { BLACK, BRASS, BRIGHT, H, STEEL, along, at, bore, grip } from "./gunparts";
import { Kit } from "./kit";

/* Ninja stars, the smoke machine, the blowgun with its darts, and the sticky camera. -Z is forward, the origin is where the right hand is. */

// ---- Stars

/** Four curved points around a hole, standing upright like a wheel: its edge faces forward. */
function starShape(r: number, thick: number, detail: boolean): THREE.BufferGeometry {
  const s = new THREE.Shape(), points = 4; for (let i = 0; i < points; i++) {
    const a = (i / points) * Math.PI * 2, b = a + Math.PI / points, c = a + (Math.PI * 2) / points, on = (w: number, k: number): [number, number] => [Math.cos(w) * r * k, Math.sin(w) * r * k];
    if (i === 0) s.moveTo(...on(a, 1)); s.quadraticCurveTo(...on(a + 0.18, 0.46), ...on(b, 0.36)); s.quadraticCurveTo(...on(c - 0.34, 0.5), ...on(c, 1));
  }
  s.holes.push(new THREE.Path().absarc(0, 0, r * 0.13, 0, Math.PI * 2, true)); const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: detail, bevelSize: r * 0.05, bevelThickness: thick * 0.45, bevelSegments: 1, curveSegments: detail ? 8 : 3 }); return g.translate(0, 0, -thick / 2).rotateY(H);
}
const HELD: [number, number, number] = [0, 0.045, -0.055];
export function addStar(k: Kit, detail: boolean, l: Looks): void {
  const r = l.barrel === "short" ? 0.054 : 0.062, thick = l.barrel === "heavy" ? 0.0058 : l.barrel === "short" ? 0.0022 : 0.0036;
  k.paint(l.barrel === "heavy" ? 0x5a6268 : 0xb9c2c8, 0.22, 0.95).add(starShape(r, thick, detail), HELD); k.paint(0xc4342a, 0.5).cyl(r * 0.24, r * 0.24, thick * 2.2, HELD, [0, 0, H], detail ? 20 : 7, true);
  if (l.optic) k.paint(l.optic === "lens" ? 0xff6a2a : 0xf2efe4, 0.4).box(thick * 2.4, 0.004, 0.02, [0, HELD[1], HELD[2] - r * 0.6]);
  if (l.grip === "weight") for (const a of [0.6, 2.2, 3.7, 5.4]) k.paint(0xa88442, 0.3, 0.85).ball(r * 0.1, [0, HELD[1] + Math.sin(a) * r * 0.32, HELD[2] + Math.cos(a) * r * 0.32], undefined, undefined, detail ? 12 : 5);
  if (l.grip === "wrap") for (let i = 0; i < 3; i++) k.paint(i % 2 ? 0x7c7a3f : 0x2b2f34, 0.9).cyl(r * (0.3 + i * 0.05), r * (0.3 + i * 0.05), thick * (2.6 - i * 0.3), HELD, [0, 0, H], detail ? 20 : 7, true);
  if (l.magazine) k.paint(l.magazine === "extended" ? 0x8c2f22 : 0x2f5a8c, 0.8).box(thick * 2.6, 0.012, 0.006, [0, HELD[1] - r * 0.42, HELD[2]]); // Colour of the pouch it came from
}
/** One that flies or sticks: bigger than life, so it can be seen coming. */
export const worldStar = (): THREE.BufferGeometry => { const k = new Kit(); k.paint(0xc3ccd2, 0.2, 0.95).add(starShape(0.13, 0.01, false), [0, 0, 0]).paint(0xc4342a, 0.5).cyl(0.034, 0.034, 0.02, [0, 0, 0], [0, 0, H], 8, true); return k.build(); };

// ---- Smoke machine

/** What is left of a stage prop: tank on top, fan at the back, a wide mouth in front. */
export function addSmoker(k: Kit, detail: boolean, l: Looks): void {
  const seg = detail ? 28 : 8, tank = l.magazine === "extended" ? 1.35 : l.magazine === "quick" ? 0.72 : 1, long = l.barrel === "long" ? 0.09 : 0, wide = l.barrel === "short" ? 1.3 : 1; grip(k, detail, 0x26282b);
  k.paint(0xe07a1f, 0.4, 0.1).round(0.074, 0.084, 0.19, 0.016, [0, 0.038, -0.085], undefined, detail ? 4 : 1).paint(BLACK, 0.6, 0.3).round(0.078, 0.02, 0.194, 0.006, [0, 0.0, -0.085]);
  k.paint(BLACK, 0.5, 0.4); along(k, 0.034, -0.18, -0.225, 0.036, seg); k.paint(STEEL, 0.35, 0.8).cyl(0.052 * wide, 0.032, 0.1 + long, [0, 0.036, -0.275 - long / 2], [-H, 0, 0], seg, true); bore(k, 0.03, -0.228, 0.036, seg);
  k.paint(0x7fd0ea, 0.12, 0.05).cyl(0.027, 0.027, 0.1 * tank, [-0.056, 0.05, -0.08], [H, 0, 0], seg).ball(0.027, [-0.056, 0.05, -0.08 - 0.05 * tank], undefined, undefined, seg).ball(0.027, [-0.056, 0.05, -0.08 + 0.05 * tank], undefined, undefined, seg); k.paint(BRASS, 0.3, 0.8).rod([-0.056, 0.05, -0.08 - 0.055 * tank], [-0.022, 0.05, -0.2], 0.005, 0.005, 8);
  k.paint(BLACK, 0.8); for (let i = 0; i < (detail ? 6 : 2); i++) k.box(0.056, 0.005, 0.003, [0, 0.014 + i * 0.01, 0.0115]); k.paint(0x9be22d, 0.2).box(0.002, 0.012, 0.05, [0.0385, 0.05, -0.1]).paint(BLACK, 0.6).round(0.03, 0.012, 0.13, 0.004, [0, 0.086, -0.08]);
  k.paint(l.grip === "wrap" ? 0x7c7a3f : l.grip === "weight" ? 0xa88442 : BLACK, 0.85).cyl(0.017, 0.015, 0.075, [0, -0.04, -0.17], [0.1, 0, 0], seg); if (l.grip) for (let i = 0; i < 5; i++) k.cyl(0.0185, 0.0185, 0.007, [0, -0.012 - i * 0.013, -0.168], [0.1, 0, 0], seg);
}

// ---- Blowgun

/** Height of the pipe, and its ends. */
export const PIPE = { y: 0.03, front: -0.98, back: 0.14 } as const;
export function addBlowgun(k: Kit, detail: boolean, l: Looks): void {
  const seg = detail ? 24 : 7, front = PIPE.front + (l.barrel === "short" ? 0.2 : l.barrel === "long" ? -0.16 : 0), { y, back } = PIPE; k.paint(0xb58a4a, 0.55); along(k, 0.0135, front, back, y, seg);
  for (let z = front + 0.12; z < back - 0.05; z += 0.2) { k.paint(0x7c5a2a, 0.7); along(k, 0.0155, z, z + 0.012, y, seg); } // Bamboo
  k.paint(0xc4342a, 0.8); for (const z of [-0.42, -0.4, -0.38]) along(k, 0.0162, z, z + 0.01, y, seg); k.paint(0x2f5a8c, 0.8); along(k, 0.0162, -0.36, -0.35, y, seg); k.paint(BRASS, 0.3, 0.8); along(k, 0.015, front, front + 0.02, y, seg); along(k, 0.022, back - 0.03, back, y, seg, 0, 0.016); bore(k, 0.0095, front - 0.0005, y, seg);
  for (const [i, c] of [0x3f8f3a, 0xe8e3d0, 0xc4342a].entries()) k.paint(c, 0.9).round(0.003, 0.07 - i * 0.012, 0.014, 0.001, [0.012 + i * 0.006, y - 0.045, front + 0.1 + i * 0.014], [0, 0, 0.25 + i * 0.12]); // Feathers
  if (l.optic === "pins") k.paint(0xf2efe4, 0.3).ball(0.005, [0, y + 0.018, front + 0.05], undefined, undefined, seg); if (l.optic === "lens") k.paint(BLACK, 0.5, 0.4).add(new THREE.TorusGeometry(0.017, 0.0022, 8, seg), [0, y + SIGHT, -0.16]).rod([0, y + 0.012, -0.16], [0, y + SIGHT - 0.017, -0.16], 0.0025, 0.0025, 6);
  if (l.grip === "weight") { k.paint(0xd8b06a, 0.6); along(k, 0.0168, -0.01, 0.07, y, seg); }
  if (l.grip === "wrap") for (let i = 0; i < 8; i++) { k.paint(i % 2 ? 0x7c7a3f : 0x5f5e30, 0.9); along(k, 0.0168, 0.005 + i * 0.009, 0.013 + i * 0.009, y, seg); }
  if (l.magazine) { const n = l.magazine === "extended" ? 5 : 2; k.paint(0x5a3b22, 0.85).round(0.02, 0.016, 0.1, 0.004, [0.024, y - 0.004, -0.2]); for (let i = 0; i < n; i++) k.paint(0x9be22d, 0.5).ball(0.005, [0.024, y + 0.006, -0.235 + i * 0.017], undefined, undefined, 8); }
}
/** From the middle of the pipe up to the line of sight. */
export const SIGHT = 0.042;
/** A dart in flight: needle, green drop, tuft. Drawn far larger than it is. */
export const worldDart = (): THREE.BufferGeometry => { const k = new Kit(); k.paint(BRIGHT, 0.2, 0.9).rod([0, 0, 0.1], [0, 0, -0.16], 0.007, 0.002, 6).paint(0x9be22d, 0.2).ball(0.016, [0, 0, -0.07], [1, 1, 1.6], undefined, 8).paint(0xe0452f, 0.9).cyl(0.032, 0.006, 0.09, [0, 0, 0.13], [H, 0, 0], 7); return k.build(); };

// ---- Sticky camera

/** Stuck by its back: +Z looks away from the wall. */
export function cameraShape(): THREE.BufferGeometry {
  const k = new Kit(); k.paint(0x26292d, 0.5, 0.3).round(0.2, 0.15, 0.09, 0.03, [0, 0, 0.0], undefined, 4).paint(0x9be22d, 0.7).round(0.25, 0.05, 0.03, 0.014, [0, 0, -0.045]).round(0.05, 0.22, 0.03, 0.014, [0, 0, -0.045]);
  at(k, [0, 0, 0.055], () => { k.paint(BRIGHT, 0.25, 0.85).cyl(0.055, 0.06, 0.04, [0, 0, 0], [H, 0, 0], 24).paint(0x0a1420, 0.04, 0.4).ball(0.046, [0, 0, 0.012], [1, 1, 0.6], undefined, 20); }); k.paint(STEEL, 0.4, 0.7).rod([0.075, 0.06, 0], [0.095, 0.17, 0], 0.005, 0.004, 6); return k.build();
}
