import * as THREE from "three";
import type { Kit } from "./kit";

/* The service pistol and the fighting knife everyone starts with. Metres, -Z is forward, the origin is where the right hand is. */
const H = Math.PI / 2, POLYMER = 0x1f2123, STEEL = 0x2f3336, BRIGHT = 0x9aa0a4, BRASS = 0xc79a44;
type Pt = readonly [number, number];
/** Bore height, slide length and the rake of the grip. */
const BORE = 0.027, FRONT = -0.142, REAR = 0.046, RAKE = 0.32;
/** How far the slide travels. */
export const SLIDE_TRAVEL = 0.03;

/** A flat part cut from a side view given as [z, y] points, `w` thick with softened edges. */
export function cut(k: Kit, pts: readonly Pt[], w: number, bevel: number, x = 0, hole?: readonly Pt[], detail = true): void {
  const s = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y))); if (hole) s.holes.push(new THREE.Path(hole.map(([z, y]) => new THREE.Vector2(z, y))));
  k.add(new THREE.ExtrudeGeometry(s, { depth: w - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelOffset: -bevel * 0.8, bevelSegments: detail ? 3 : 1, curveSegments: 6 }).translate(0, 0, -w / 2 + bevel).rotateY(-H), [x, 0, 0]);
}
/** Rounded corner points between two angles. */
const arc = (z: number, y: number, r: number, from: number, to: number, n = 5): Pt[] => Array.from({ length: n + 1 }, (_, i) => { const a = from + ((to - from) * i) / n; return [z + Math.cos(a) * r, y + Math.sin(a) * r] as const; });
/** A point on the grip: `d` metres down its axis, `f` in front of it. */
const onGrip = (d: number, f: number): Pt => [0.03 + Math.sin(RAKE) * d - Math.cos(RAKE) * f, 0.006 - Math.cos(RAKE) * d - Math.sin(RAKE) * f];

export function addPistolFrame(k: Kit, detail: boolean): void {
  // Dust cover, trigger guard with its opening, grip and beavertail
  k.paint(POLYMER, 0.62, 0.12);
  cut(k, [[-0.128, 0.002], [-0.124, -0.003], [-0.07, -0.004], [0.034, -0.004], [0.05, 0.001], [0.062, 0.008], [0.058, 0.014], [-0.128, 0.014]], 0.026, 0.003, 0, undefined, detail);
  cut(k, [[-0.068, 0.0], ...arc(-0.05, -0.022, 0.0155, Math.PI, Math.PI * 1.5), ...arc(-0.004, -0.026, 0.0125, -H, 0), [0.012, 0.0]], 0.012, 0.0025, 0, [[-0.06, -0.004], ...arc(-0.049, -0.022, 0.0105, Math.PI, Math.PI * 1.5), ...arc(-0.01, -0.024, 0.0085, -H, 0), [0.002, -0.004]], detail);
  cut(k, [onGrip(0, 0.023), onGrip(0.03, 0.021), onGrip(0.05, 0.0235), onGrip(0.07, 0.021), onGrip(0.1, 0.0235), onGrip(0.104, -0.022), onGrip(0.08, -0.024), onGrip(0.05, -0.0265), onGrip(0.022, -0.02), onGrip(0.004, -0.025)], 0.029, 0.007, 0, undefined, detail);
  if (!detail) return;
  k.paint(0x151718, 0.9); // Stippled side panels and grooves front and back
  for (const x of [-0.0147, 0.0147]) for (let i = 0; i < 9; i++) for (let j = 0; j < 4; j++) { const [z, y] = onGrip(0.026 + i * 0.0078, 0.0125 - j * 0.0083); k.box(0.0012, 0.0056, 0.006, [x, y, z], [-RAKE, 0, 0]); }
  for (let i = 0; i < 8; i++) { const [z, y] = onGrip(0.03 + i * 0.0085, -0.0245); k.box(0.019, 0.0022, 0.003, [0, y, z], [-RAKE, 0, 0]); }
  k.paint(0x121415, 0.6, 0.3); for (let i = 0; i < 3; i++) k.box(0.0225, 0.003, 0.0045, [0, -0.0035, -0.114 + i * 0.012]); // Accessory rail
  // Trigger with its safety blade, slide stop, take-down lever, magazine catch, pins
  k.paint(0x16181a, 0.4, 0.4).rod([0, 0.0, -0.022], [0, -0.016, -0.026], 0.0032, 0.0028, 10).rod([0, -0.015, -0.026], [0, -0.025, -0.022], 0.0028, 0.002, 10).box(0.0018, 0.015, 0.002, [0, -0.013, -0.0288], [0.16, 0, 0]);
  k.paint(STEEL, 0.4, 0.75).round(0.0025, 0.005, 0.032, 0.001, [-0.0142, 0.008, -0.002]).round(0.004, 0.0065, 0.008, 0.001, [-0.015, 0.0092, 0.01]).round(0.0028, 0.005, 0.009, 0.001, [-0.0142, 0.006, -0.052]).round(0.0028, 0.005, 0.009, 0.001, [0.0142, 0.006, -0.052]);
  k.cyl(0.0042, 0.0042, 0.004, [-0.0145, -0.017, 0.012], [0, 0, H], 14); for (const z of [-0.036, 0.021]) k.cyl(0.0018, 0.0018, 0.0275, [0, 0.003, z], [0, 0, H], 10);
  k.paint(BRIGHT, 0.45, 0.6).box(0.0008, 0.0035, 0.018, [0.0133, 0.003, -0.085]); // Serial plate
}
/** Everything that moves back with the shot. Drawn around the bore. */
export function addPistolSlide(k: Kit, detail: boolean): void {
  k.paint(STEEL, 0.36, 0.82); const top = 0.0415, low = 0.0135;
  // Two side walls, the top forward and behind the ejection port, and the breech face showing in the opening
  cut(k, [[FRONT, low + 0.004], [FRONT + 0.004, low], [REAR, low], [REAR + 0.002, low + 0.004], [REAR - 0.002, top - 0.003], [REAR - 0.006, top], [-0.018, top], [-0.018, 0.027], [-0.054, 0.027], [-0.054, top], [FRONT + 0.012, top], [FRONT, top - 0.007]], 0.0265, 0.0028, 0, undefined, detail);
  k.paint(0x6d7478, 0.28, 0.9).cyl(0.0088, 0.0088, 0.037, [0, 0.0315, -0.036], [H, 0, 0], detail ? 20 : 8); // Chamber
  k.paint(0x3a3f42, 0.3, 0.88).cyl(0.0072, 0.0072, 0.01, [0, BORE, FRONT - 0.003], [H, 0, 0], detail ? 24 : 8).paint(0x050505, 0.9).cyl(0.0046, 0.0046, 0.0104, [0, BORE, FRONT - 0.0031], [H, 0, 0], detail ? 18 : 8);
  if (detail) {
    k.paint(0x8d9498, 0.3, 0.85).cyl(0.0032, 0.0032, 0.004, [0, 0.0175, FRONT - 0.0005], [H, 0, 0], 12); // Recoil spring guide
    k.paint(0x17191b, 0.6, 0.5); for (const x of [-0.0133, 0.0133]) { for (let i = 0; i < 8; i++) k.box(0.0008, 0.021, 0.0016, [x, 0.0275, 0.036 - i * 0.0036], [-0.16, 0, 0]); for (let i = 0; i < 5; i++) k.box(0.0008, 0.019, 0.0016, [x, 0.0265, -0.126 + i * 0.0036], [-0.16, 0, 0]); }
    k.paint(0x4b5054, 0.35, 0.85).box(0.0012, 0.0045, 0.022, [0.0134, 0.0245, -0.006]).paint(0x121415, 0.5, 0.4).cyl(0.0032, 0.0032, 0.001, [0, 0.026, REAR + 0.0015], [H, 0, 0], 12);
  }
  // Rear notch and front blade, dotted
  k.paint(0x101213, 0.6, 0.3); for (const x of [-0.0063, 0.0063]) k.box(0.0062, 0.0062, 0.008, [x, top + 0.0028, REAR - 0.011]); k.box(0.0188, 0.0022, 0.008, [0, top + 0.0008, REAR - 0.011]).box(0.0036, 0.0065, 0.009, [0, top + 0.0028, FRONT + 0.02]);
  if (detail) { k.paint(0xe9efe2, 0.4); for (const x of [-0.0062, 0.0062]) k.cyl(0.0012, 0.0012, 0.0006, [x, top + 0.0036, REAR - 0.0068], [H, 0, 0], 10); k.paint(0x9dff9a, 0.3).cyl(0.0013, 0.0013, 0.0006, [0, top + 0.0036, FRONT + 0.0247], [H, 0, 0], 10); }
}
export function addPistolMagazine(k: Kit, detail: boolean): void {
  const [z, y] = onGrip(0.055, 0), [bz, by] = onGrip(0.109, 0.001); k.paint(0x33383b, 0.4, 0.75).round(0.02, 0.1, 0.034, 0.004, [0, y, z], [-RAKE, 0, 0]).paint(0x18191b, 0.7).round(0.0285, 0.009, 0.049, 0.003, [0, by, bz], [-RAKE, 0, 0]);
  if (detail) { const [rz, ry] = onGrip(0.002, 0.004); k.paint(BRASS, 0.3, 0.85).capsule(0.0046, 0.018, [0, ry, rz], [H, 0, 0], 12); }
}
export function addPistol(k: Kit, detail: boolean): void { addPistolFrame(k, detail); addPistolSlide(k, detail); addPistolMagazine(k, detail); }

/** Held like a hammer: the handle runs down through the fist and the blade stands out of the top of it, edge forward. */
export interface Blade { /** Length next to the usual one, and what it is finished in. */ long?: number; black?: boolean; hooked?: boolean; cord?: boolean; weight?: boolean; stone?: boolean; /** A loop to pull it out by. */ ring?: boolean }
export function addKnife(k: Kit, detail: boolean, how: Blade = {}): void {
  const was = k.base.clone(); k.base.multiply(new THREE.Matrix4().makeTranslation(0.002, -0.046, 0.03)).multiply(new THREE.Matrix4().makeRotationX(-RAKE));
  const L = 0.185 * (how.long ?? 1), B = 0.058, tip = how.hooked ? -0.012 : 0; // Blade length, and where it starts above the middle of the handle
  // Flat stock with a clip point, then two ground bevels meeting at the edge. Points are [z, y]; -z is the edge side
  k.paint(how.black ? 0x141617 : 0x3a3e41, 0.5, how.black ? 0.3 : 0.75); cut(k, [[-0.004, B], [0.014, B], [0.014, B + L * 0.62], [0.009, B + L * 0.74], [-0.0035 + tip, B + L * 0.985], [-0.0055, B + L * 0.9], [-0.004, B + L * 0.7]], 0.0046, 0.0006, 0, undefined, detail);
  const edge: [Pt, Pt][] = [[[-0.004, B + 0.012], [-0.0165, B + 0.016]], [[-0.004, B + L * 0.35], [-0.0175, B + L * 0.35]], [[-0.004, B + L * 0.7], [-0.0165, B + L * 0.68]], [[-0.0052, B + L * 0.88], [-0.0115, B + L * 0.86]], [[-0.004 + tip, B + L * 0.985], [-0.0045 + tip * 1.4, B + L]]];
  const p: number[] = [], tri = (...v: number[][]): void => { for (const q of v) p.push(...q); }; for (const s of [1, -1]) for (let i = 0; i < edge.length - 1; i++) {
    const [a, b] = edge[i]!, [c, d] = edge[i + 1]!, x = s * 0.0023, A = [x, a[1], a[0]], E = [0, b[1], b[0]], C = [i === edge.length - 2 ? 0 : x, c[1], c[0]], D = [0, d[1], d[0]]; if (s > 0) { tri(A, C, E); tri(E, C, D); } else { tri(A, E, C); tri(E, D, C); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals(); k.paint(how.black ? 0x2a2d30 : 0xd3d8db, how.black ? 0.4 : 0.16, how.black ? 0.6 : 0.95).add(g, [0, 0, 0]);
  if (detail) { k.paint(0x24272a, 0.6, 0.6).box(0.0049, L * 0.46, 0.0036, [0, B + L * 0.3, 0.006]); k.paint(0x4b5054, 0.4, 0.8); for (let i = 0; i < 9; i++) k.box(0.0052, 0.0022, 0.004, [0, B + 0.012 + i * 0.0046, 0.0135], [0.5, 0, 0]); } // Fuller, thumb jimping
  // Guard, leather washers, pommel
  k.paint(0x24272a, 0.42, 0.8).round(0.0125, 0.0055, 0.05, 0.0025, [0, B - 0.002, -0.001]).ball(0.0042, [0, B - 0.0015, -0.0265]).ball(0.0042, [0, B - 0.0015, 0.0245]);
  const n = detail ? 15 : 3, dyed = [0x7c7a3f, 0x5f5e30, 0x8d8b52]; for (let i = 0; i < n; i++) { const t = (i + 0.5) / n, y = B - 0.005 - t * 0.108, r = 0.0128 + Math.sin(t * Math.PI) * 0.0022; k.paint(how.cord ? dyed[i % 3]! : i % 5 === 2 ? 0x2a1a10 : i % 2 ? 0x6a4126 : 0x5a3620, 0.72).cyl(r, r, 0.108 / n - (detail ? 0.0007 : 0), [0, y, 0], undefined, detail ? 20 : 8); if (detail) k.paint(0x20130b, 0.85).cyl(r - 0.0009, r - 0.0009, 0.0012, [0, y - 0.054 / n, 0], undefined, 16); }
  k.paint(0x2b2f32, 0.4, 0.8).turned([[0.006, 0.012], [0.004, 0.0165], [-0.007, 0.0165], [-0.011, 0.012], [-0.0115, 0.0001]], [0, B - 0.118, 0], detail ? 20 : 8).paint(BRIGHT, 0.3, 0.85).cyl(0.004, 0.004, 0.002, [0, B - 0.13, 0], undefined, 10);
  if (how.ring) k.paint(0xc8642a, 0.6, 0.1).add(new THREE.TorusGeometry(0.013, 0.0028, detail ? 9 : 5, detail ? 26 : 9), [0, B - 0.143, 0], [0, H, 0]);
  if (how.weight) k.paint(0xa88442, 0.3, 0.85).ball(0.021, [0, B - 0.136, 0], [1, 0.8, 1], undefined, detail ? 20 : 7); if (how.stone) k.paint(0x3a2a1c, 0.85).rod([0, B - 0.128, 0], [0.012, B - 0.16, 0.014], 0.0016, 0.0016, 6).paint(0x8a8f8c, 0.95).round(0.011, 0.05, 0.016, 0.003, [0.014, B - 0.186, 0.016], [0.1, 0, 0.1]);
  k.base.copy(was);
}
