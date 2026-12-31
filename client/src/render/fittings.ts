import * as THREE from "three";
import { FIT_SLOTS, benchParts, unpackFit, type FitSlot, type PartLook } from "@winkit/shared";
import type { Kit, V } from "./kit";
import { BLACK, BRASS, BRIGHT, H, POLYMER, RED, STEEL, along, bore, hollow, sights } from "./gunparts";
import { cut } from "./sidearms";

/*
 * What is screwed, clipped or slid onto a gun. The parts themselves are the same everywhere; a Mount says where they go on each gun.
 * Barrels and magazines are the gun's own, drawn out or cut down, so that every gun has its own long barrel.
 */
export type Looks = Readonly<Record<FitSlot, PartLook | null>>;
export function looksOf(weapon: number, fit: number): Looks {
  const ids = unpackFit(fit); return Object.fromEntries(FIT_SLOTS.map((slot, i) => [slot, benchParts(weapon, slot).find((p) => p.id === ids[i])?.look ?? null])) as unknown as Looks;
}
export interface Mount {
  /** Top of the rail and the middle of a sight on it: [y, z]. */
  rail?: readonly [number, number];
  /** Front and back of folding iron sights. */
  irons?: readonly [number, number];
  /** End of the barrel and its thickness, and from where forward it can be longer or shorter. */
  muzzle?: readonly [y: number, z: number, r: number]; from?: number; /** Distance of the middle of the barrel from the middle of the gun, where there are two. */ twin?: number;
  /** Underside of the front, [y, z], and the side of it for a laser. */
  under?: readonly [number, number]; side?: V;
  /** Where the magazine leaves the gun, how wide and long it is, and its lower end. */
  mag?: { y: number; z: number; w: number; l: number; low: number; lowZ: number };
  /** Tube under a barrel that rounds go into: [y, front, back, r], and how far forward a longer one reaches. */
  tube?: readonly [number, number, number, number]; tubeTo?: number;
  /** Butt: from where it can be shorter, and [y, z] of its middle. */
  stock?: number; butt?: readonly [number, number];
  /** Held in one fist: how far down the grip starts to be cut off, and the middle of the grip. */
  fist?: { from: number; at: V; lean: number };
}

// ---- Sights

/** Height of the line of sight above the rail, how far the eye is behind it, and what is drawn in it. */
export type Reticle = "dot" | "ring" | "cross";
interface Glass { rise: number; relief: number; reticle: Reticle | null; /** Lens in it: half its width, height, distance in front of the middle. */ lens: readonly [number, number, number] | null; round: boolean }
export const GLASS: Readonly<Partial<Record<PartLook, Glass>>> = {
  reflex: { rise: 0.0245, relief: 0.2, reticle: "dot", lens: [0.0145, 0.013, 0], round: false }, holo: { rise: 0.031, relief: 0.2, reticle: "ring", lens: [0.0168, 0.0165, 0.012], round: false },
  scope2: { rise: 0.036, relief: 0.135, reticle: "cross", lens: [0.0245, 0.0245, 0.04], round: true }, scope4: { rise: 0.043, relief: 0.14, reticle: "cross", lens: [0.028, 0.028, 0.068], round: true },
  ladder: { rise: 0.026, relief: 0.2, reticle: null, lens: null, round: false }, irons: { rise: 0.0235, relief: 0, reticle: null, lens: null, round: false },
};
/** A tall frame with a rung for every distance; the second one up is for here. */
function ladder(k: Kit, y: number, z: number, detail: boolean): void {
  k.paint(BLACK, 0.45, 0.6).round(0.034, 0.007, 0.03, 0.002, [0, y + 0.0035, z]); for (const x of [-0.0135, 0.0135]) k.box(0.0032, 0.062, 0.004, [x, y + 0.037, z]); k.box(0.03, 0.0036, 0.004, [0, y + 0.068, z]); if (!detail) return;
  for (const h of LADDER_RUNGS) for (const x of [-0.0085, 0.0085]) k.box(0.0085, 0.0013, 0.0018, [x, y + h, z]); k.paint(RED, 0.4).box(0.0014, 0.009, 0.0016, [0, y + 0.0215, z]).ball(0.0014, [0, y + 0.026, z]); k.paint(BRASS, 0.35, 0.8); for (const x of [-0.0185, 0.0185]) k.cyl(0.004, 0.004, 0.004, [x, y + 0.005, z], [0, 0, H], 14);
}
const LADDER_RUNGS = [0.015, 0.026, 0.04, 0.053];
function reflex(k: Kit, y: number, z: number, detail: boolean): void {
  k.paint(BLACK, 0.45, 0.45).round(0.028, 0.0095, 0.048, 0.003, [0, y + 0.0048, z + 0.004]); for (const x of [-0.0162, 0.0162]) cut(k, [[z - 0.009, y + 0.006], [z - 0.007, y + 0.036], [z - 0.001, y + 0.0385], [z + 0.005, y + 0.036], [z + 0.013, y + 0.006]], 0.0032, 0.0008, x, undefined, detail);
  k.round(0.0356, 0.0034, 0.009, 0.0014, [0, y + 0.0385, z - 0.002]); if (!detail) return;
  k.round(0.012, 0.006, 0.011, 0.002, [0, y + 0.0108, z + 0.018]).paint(0x5a1410, 0.2).cyl(0.002, 0.002, 0.0008, [0, y + 0.0112, z + 0.0122], [H, 0, 0], 10).paint(STEEL, 0.4, 0.8); for (const x of [-0.0145, 0.0145]) k.cyl(0.0034, 0.0034, 0.0024, [x, y + 0.0045, z + 0.012], [0, 0, H], 14);
}
function holo(k: Kit, y: number, z: number, detail: boolean): void {
  k.paint(0x26282a, 0.5, 0.35).round(0.036, 0.0145, 0.08, 0.004, [0, y + 0.0072, z]); for (const x of [-0.0195, 0.0195]) cut(k, [[z - 0.036, y + 0.012], [z - 0.03, y + 0.046], [z - 0.024, y + 0.05], [z + 0.004, y + 0.05], [z + 0.012, y + 0.04], [z + 0.014, y + 0.012]], 0.0042, 0.0012, x, undefined, detail);
  k.round(0.043, 0.0042, 0.03, 0.0018, [0, y + 0.0502, z - 0.0115]).paint(BLACK, 0.5, 0.5).cyl(0.0085, 0.0085, 0.038, [0, y + 0.0105, z - 0.036], [0, 0, H], detail ? 18 : 7); if (!detail) return;
  k.paint(0x4a4f52, 0.6); for (const x of [-0.008, 0.008]) k.round(0.009, 0.005, 0.003, 0.0012, [x, y + 0.0078, z + 0.0405]); k.paint(STEEL, 0.4, 0.8).cyl(0.005, 0.005, 0.006, [-0.02, y + 0.004, z + 0.018], [0, 0, H], 16); k.paint(0x15171a, 0.8); for (const x of [-0.0218, 0.0218]) for (let i = 0; i < 3; i++) k.round(0.0014, 0.022, 0.0036, 0.0006, [x, y + 0.03, z - 0.022 + i * 0.009]);
}
function rings(k: Kit, y: number, line: number, zs: readonly number[], r: number, detail: boolean): void { for (const z of zs) { k.paint(BLACK, 0.5, 0.5).round(0.022, line - y - r + 0.004, 0.012, 0.002, [0, (y + line - r) / 2, z]); if (detail) k.add(new THREE.TorusGeometry(r + 0.0008, 0.0024, 8, 34), [0, line, z]).paint(STEEL, 0.4, 0.8).cyl(0.0024, 0.0024, 0.028, [0, y + 0.006, z], [0, 0, H], 10); } }
const knob = (k: Kit, p: V, r: V, size: number, detail: boolean): void => { k.paint(BLACK, 0.5, 0.45).cyl(size, size, 0.011, p, r, detail ? 18 : 6); };
function scope2(k: Kit, y: number, z: number, detail: boolean): void {
  const line = y + 0.036; rings(k, y, line, [z - 0.018, z + 0.02], 0.025, detail); k.paint(0x222527, 0.42, 0.5); hollow(k, line, z - 0.048, z + 0.044, 0.0285, 0.0262, detail); knob(k, [0.031, line, z], [0, 0, H], 0.0085, detail); knob(k, [0, line + 0.03, z], [0, 0, 0], 0.0085, detail);
}
function scope4(k: Kit, y: number, z: number, detail: boolean): void {
  const line = y + 0.043; rings(k, y, line, [z - 0.026, z + 0.024], 0.0215, detail); k.paint(0x222527, 0.42, 0.5); hollow(k, line, z - 0.078, z - 0.04, 0.032, 0.0305, detail);
  if (!detail) along(k, 0.024, z - 0.04, z + 0.058, line, 9); else { const d = k; d.add(new THREE.CylinderGeometry(0.0218, 0.0305, 0.018, 32, 1, true), [0, line, z - 0.031], [H, 0, 0]).add(new THREE.CylinderGeometry(0.0218, 0.0218, 0.05, 32, 1, true), [0, line, z + 0.003], [H, 0, 0]).add(new THREE.CylinderGeometry(0.0262, 0.0218, 0.012, 32, 1, true), [0, line, z + 0.034], [H, 0, 0]); hollow(k, line, z + 0.04, z + 0.06, 0.0268, 0.0268, true); k.paint(0x08090a, 0.85).add(new THREE.CylinderGeometry(0.0242, 0.0288, 0.08, 36, 1, true).scale(-1, 1, 1), [0, line, z], [H, 0, 0]); }
  knob(k, [0.0275, line, z + 0.002], [0, 0, H], 0.0095, detail); knob(k, [0, line + 0.0275, z + 0.002], [0, 0, 0], 0.0095, detail); if (detail) { k.paint(0xb9bcc0, 0.4); for (let i = 0; i < 10; i++) k.box(0.0007, 0.003, 0.0007, [Math.sin(i * 0.628) * 0.0096, line + 0.031, z + 0.002 + Math.cos(i * 0.628) * 0.0096]); }
}
function optic(k: Kit, look: PartLook, m: Mount, detail: boolean): void {
  if (!m.rail) return; const [y, z] = m.rail; if (look === "reflex") reflex(k, y, z, detail); else if (look === "ladder") ladder(k, y, z, detail); else if (look === "holo") holo(k, y, z, detail); else if (look === "scope2") scope2(k, y, z, detail); else if (look === "scope4") scope4(k, y, z, detail); else if (look === "irons" && m.irons) sights(k, detail, y + 0.0065, m.irons[0], m.irons[1]);
}

// ---- Barrels

const LONGER = 1.32, SHORTER = 0.62;
const stretched = (look: PartLook | null): number => (look === "long" ? LONGER : look === "short" ? SHORTER : 1);
const EXTRA: Readonly<Partial<Record<PartLook, number>>> = { suppressor: 0.165, brake: 0.055, choke: 0.045 };
/** How far in front of a barrel what is mounted there reaches; negative where it was cut off. */
export const muzzleShift = (m: Mount, look: PartLook | null): number => (look && m.muzzle ? (m.from !== undefined ? (m.from - m.muzzle[1]) * (stretched(look) - 1) : 0) + (EXTRA[look] ?? 0) : 0);
/** Anything in front of `from`, drawn out or drawn in. */
export const stretchZ = (from: number, by: number) => (p: THREE.Vector3): void => { if (p.z < from) p.z = from + (p.z - from) * by; };
function muzzle(k: Kit, look: PartLook, m: Mount, detail: boolean, first: number): void {
  if (!m.muzzle) return; const [y, z, r] = m.muzzle, seg = detail ? 24 : 7, by = stretched(look); if (by !== 1 && m.from !== undefined) k.reshape(first, stretchZ(m.from, by));
  for (const x of m.twin ? [-m.twin, m.twin] : [0]) {
    if (look === "suppressor") { const q = Math.max(0.018, r * 1.45); k.paint(0x17191b, 0.62, 0.3); along(k, q, z - 0.165, z + 0.012, y, seg, x); if (detail) { k.paint(0x25292c, 0.5, 0.5); for (let i = 0; i < 5; i++) k.add(new THREE.TorusGeometry(q, 0.001, 6, 34), [x, y, z - 0.014 - i * 0.03]); along(k, q + 0.0012, z - 0.162, z - 0.15, y, seg, x); } bore(k, r * 0.5, z - 0.1655, y, seg); }
    else if (look === "brake") { const w = r * 2.7; k.paint(0x2b2f32, 0.4, 0.8).round(w, w * 0.86, 0.066, 0.004, [x, y, z - 0.022]); if (detail) { k.paint(0x08090a, 0.9); for (let i = 0; i < 3; i++) k.box(w + 0.001, w * 0.5, 0.0075, [x, y, z - 0.044 + i * 0.016]).box(w * 0.34, w * 0.87, 0.005, [x, y, z - 0.044 + i * 0.016]); } bore(k, r * 0.55, z - 0.0555, y, seg); }
    else if (look === "choke") { k.paint(0x5b6166, 0.35, 0.85); along(k, r * 1.22, z - 0.045, z + 0.012, y, seg, x); if (detail) { k.paint(0x23272a, 0.6, 0.5); for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; k.box(0.0018, 0.0018, 0.03, [x + Math.sin(a) * r * 1.22, y + Math.cos(a) * r * 1.22, z - 0.018]); } } k.paint(0x050505, 0.95).cyl(r * 0.68, r * 0.68, 0.002, [x, y, z - 0.0452], [H, 0, 0], seg); }
    else if (look === "heavy" && m.from !== undefined) { k.paint(0x2c3033, 0.36, 0.82); along(k, r * 1.5, z + 0.02, m.from, y, seg, x); if (detail) { k.paint(0x0d0f10, 0.8); for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; k.box(0.004, 0.004, (m.from - z) * 0.72, [x + Math.sin(a) * r * 1.42, y + Math.cos(a) * r * 1.42, (z + m.from) / 2], [0, 0, -a]); } } }
    else if (look === "coil" && m.from !== undefined) { k.paint(0xd08a4a, 0.28, 0.9); for (let i = 0; i < 4; i++) k.add(new THREE.TorusGeometry(r, 0.0042, 7, detail ? 34 : 9), [x, y, m.from - 0.02 - i * 0.08]); }
  }
}

// ---- Magazines

function magazine(k: Kit, look: PartLook, m: Mount, detail: boolean, first: number): void {
  const seg = detail ? 26 : 9;
  if (m.tube) { const [y, z0, z1, r] = m.tube; if (look === "extended") { k.paint(0x26292b, 0.35, 0.85); along(k, r, m.tubeTo!, z0, y, seg); k.paint(STEEL, 0.4, 0.8); along(k, r + 0.0015, m.tubeTo! - 0.012, m.tubeTo! + 0.012, y, seg); } else if (look === "tip") { k.paint(0xc8642a, 0.45, 0.4); for (const z of [0.3, 0.5]) along(k, r + 0.0008, z0 + (z1 - z0) * z - 0.007, z0 + (z1 - z0) * z + 0.007, y, seg); } }
  if (look === "pouch" && m.butt) { const [y, z] = m.butt; for (let i = 0; i < 5; i++) { const at = z - 0.03 - i * 0.021; k.paint(m.tube && m.tube[3] > 0.012 ? RED : BRASS, 0.5, 0.2).cyl(0.0082, 0.0082, 0.046, [0.025, y + 0.012, at], undefined, detail ? 14 : 6).paint(BRASS, 0.3, 0.85).cyl(0.0088, 0.0088, 0.01, [0.025, y - 0.014, at], undefined, detail ? 14 : 6); } k.paint(0x3a2a1c, 0.85).round(0.043, 0.03, 0.116, 0.004, [0, y + 0.008, z - 0.072]); return; }
  if (!m.mag) return; const g = m.mag, deeper = (by: number) => (p: THREE.Vector3): void => { if (p.y < g.y && p.z < g.z + g.l * 0.8) { p.z += (g.lowZ - g.z) * ((p.y - g.y) / (g.low - g.y)) * (by - 1); p.y = g.y + (p.y - g.y) * by; } }, end = (by: number): V => [0, g.y + (g.low - g.y) * by, g.lowZ + (g.lowZ - g.z) * (by - 1)];
  if (look === "extended") { k.reshape(first, deeper(1.36)); const e = end(1.36); k.paint(POLYMER, 0.7, 0.1).round(g.w + 0.007, 0.03, g.l + 0.009, 0.005, [0, e[1] + 0.01, e[2]]); if (detail) { k.paint(0x101213, 0.85); for (const x of [-1, 1]) for (let i = 0; i < 3; i++) k.box(0.001, 0.0025, g.l * 0.7, [x * (g.w / 2 + 0.0038), e[1] + 0.003 + i * 0.007, e[2]]); } }
  else if (look === "quick") { k.reshape(first, deeper(0.8)); const e = end(0.8); k.paint(0x9c8a5c, 0.85).round(g.w + 0.005, 0.02, g.l + 0.006, 0.004, [0, e[1] + 0.014, e[2]]).add(new THREE.TorusGeometry(0.0125, 0.003, 8, detail ? 22 : 8, Math.PI), [0, e[1] + 0.002, e[2]], [Math.PI, 0, 0]); }
  else if (look === "drum") { k.reshape(first, deeper(0.62)); const e = end(0.62), r = Math.max(0.042, g.l * 0.8); k.paint(0x26292b, 0.45, 0.55); for (const s of [-1, 1]) { const x = s * r * 0.72; k.cyl(r, r, g.l * 0.82, [x, e[1] - r * 0.42, e[2]], [H, 0, 0], seg); if (!detail) continue; for (const f of [-1, 1]) { k.paint(0x3a3f42, 0.4, 0.65).cyl(r * 0.62, r * 0.62, 0.003, [x, e[1] - r * 0.42, e[2] + f * (g.l * 0.41 + 0.001)], [H, 0, 0], seg).paint(0x15171a, 0.7); for (let i = 0; i < 6; i++) k.round(0.003, r * 0.42, 0.003, 0.001, [x + Math.sin(i * 1.047) * r * 0.78, e[1] - r * 0.42 + Math.cos(i * 1.047) * r * 0.78, e[2] + f * (g.l * 0.41 + 0.001)], [0, 0, -i * 1.047]); } k.paint(0x26292b, 0.45, 0.55); } k.round(g.w + 0.008, 0.03, g.l * 0.86, 0.004, [0, e[1] + 0.006, e[2]]); }
  else if (look === "tip" && m.fist) k.paint(0xc8642a, 0.5, 0.2).round(g.w + 0.004, 0.006, g.l + 0.006, 0.002, [0, g.low - 0.004, g.lowZ], [-m.fist.lean, 0, 0]);
  else if (look === "tip") { const y = g.y + (g.low - g.y) * 0.62, z = g.z + (g.lowZ - g.z) * 0.45; k.paint(0xc8642a, 0.5, 0.2).round(g.w + 0.0022, 0.013, g.l + 0.002, 0.002, [0, y, z]).round(g.w + 0.0022, 0.005, g.l + 0.002, 0.002, [0, y - 0.015, z]); }
}

// ---- Grips, lasers, legs and stocks

function under(k: Kit, look: PartLook, m: Mount, detail: boolean): void {
  if (!m.under) return; const [y, z] = m.under; k.paint(BLACK, 0.6, 0.2);
  if (look === "vertical") { k.round(0.026, 0.01, 0.046, 0.003, [0, y - 0.002, z]).turned([[0.004, 0.0165], [-0.01, 0.0135], [-0.04, 0.0145], [-0.074, 0.0155], [-0.08, 0.012]], [0, y - 0.006, z], detail ? 20 : 7); if (detail) for (let i = 0; i < 6; i++) k.add(new THREE.TorusGeometry(0.0145, 0.0011, 5, 22), [0, y - 0.026 - i * 0.009, z], [H, 0, 0]); }
  else if (look === "angled") { cut(k, [[z - 0.06, y + 0.002], [z - 0.054, y - 0.012], [z - 0.01, y - 0.04], [z + 0.018, y - 0.046], [z + 0.034, y - 0.034], [z + 0.05, y + 0.002]], 0.027, 0.006, 0, [[z - 0.036, y - 0.006], [z - 0.004, y - 0.028], [z + 0.016, y - 0.03], [z + 0.03, y - 0.006]], detail); if (detail) { k.paint(0x101213, 0.9); for (let i = 0; i < 5; i++) k.box(0.02, 0.003, 0.003, [0, y - 0.0165 - i * 0.0066, z - 0.044 + i * 0.0104], [0.55, 0, 0]); } }
  else if (look === "bipod") { k.paint(STEEL, 0.45, 0.7).round(0.03, 0.014, 0.028, 0.003, [0, y - 0.004, z - 0.02]); for (const s of [-1, 1]) { const foot: V = [s * 0.034, y - 0.034, z + 0.165]; k.rod([s * 0.012, y - 0.007, z - 0.014], foot, 0.0056, 0.0044, detail ? 12 : 6).paint(BLACK, 0.8).round(0.014, 0.012, 0.022, 0.004, foot).paint(STEEL, 0.45, 0.7); if (detail) for (let i = 0; i < 3; i++) k.cyl(0.0066, 0.0066, 0.005, [s * (0.017 + i * 0.004), y - 0.0133 - i * 0.005, z + 0.025 + i * 0.033], [H, 0, 0], 12); } }
}
function laser(k: Kit, m: Mount, detail: boolean): void {
  if (!m.side) return; const [x, y, z] = m.side; k.paint(0x26292b, 0.5, 0.4).round(0.022, 0.024, 0.062, 0.004, [x, y, z]).paint(BLACK, 0.5, 0.5).cyl(0.0072, 0.0072, 0.01, [x, y + 0.002, z - 0.034], [H, 0, 0], detail ? 18 : 7).paint(0xff2a1a, 0.15).cyl(0.0048, 0.0048, 0.001, [x, y + 0.002, z - 0.0395], [H, 0, 0], detail ? 16 : 6);
  if (detail) k.paint(0xff3322, 0.4).cyl(0.0032, 0.0032, 0.0025, [x, y + 0.0125, z + 0.018], undefined, 12).paint(BRIGHT, 0.4, 0.8).cyl(0.003, 0.003, 0.0235, [x, y - 0.006, z], [0, 0, H], 10);
}
function hand(k: Kit, look: PartLook, m: Mount, detail: boolean, first: number): void {
  if (look === "laser") return laser(k, m, detail);
  if (m.fist) { const f = m.fist, [x, y, z] = f.at; if (look === "wrap") { k.paint(0x101112, 0.95).round(0.0375, 0.062, 0.05, 0.012, [x, y, z], [-f.lean, 0, 0], detail ? 4 : 2); if (detail) for (let i = 0; i < 6; i++) k.round(0.0392, 0.004, 0.045, 0.0018, [x, y + 0.022 - i * 0.009, z - 0.007 + i * 0.0029], [-f.lean, 0, 0]); return; } }
  if (look === "stock" && m.fist && m.stock === undefined) { const from = m.fist.from; k.reshape(first, (p) => { if (p.y < from) p.y = from + (p.y - from) * 0.55; }); k.paint(BRASS, 0.35, 0.8).round(0.031, 0.006, 0.042, 0.002, [0, from + (m.fist.at[1] - 0.052 - from) * 0.55, m.fist.at[2] + 0.014], [-m.fist.lean, 0, 0]); return; }
  if (look === "stock" && m.stock !== undefined) { const from = m.stock; k.reshape(first, (p) => { if (p.z > from) { p.z = from + (p.z - from) * 0.74; p.y = p.y < 0.02 ? 0.02 + (p.y - 0.02) * 0.8 : p.y; } }); if (m.butt) { const z = from + (m.butt[1] - from) * 0.74; k.paint(0xc8642a, 0.6).round(0.04, 0.012, 0.012, 0.003, [0, m.butt[0] + 0.018, z + 0.002]).round(0.04, 0.012, 0.012, 0.003, [0, m.butt[0] - 0.022, z + 0.002]); } return; }
  if ((look === "wrap" || look === "weight") && m.butt) { const [y, z] = m.butt; k.paint(0x6b5233, 0.9).round(0.046, 0.05, 0.13, 0.012, [0, y + 0.034, z - 0.1], undefined, detail ? 4 : 2); if (detail) { k.paint(0x2a1f14, 0.9); for (const at of [-0.14, -0.06]) k.box(0.0475, 0.046, 0.009, [0, y + 0.033, z + at]); } k.paint(0x141312, 0.95).round(0.042, 0.112, 0.02, 0.007, [0, y - 0.01, z + 0.012]); return; }
  under(k, look, m, detail);
}
/** Puts on what belongs to `slot`. `first` is where the parts of the gun itself begin, so that they can be reshaped. */
export function addFitting(k: Kit, slot: FitSlot, look: PartLook | null, m: Mount, detail: boolean, first: number): void {
  if (!look) return; if (slot === "optic") optic(k, look, m, detail); else if (slot === "barrel") muzzle(k, look, m, detail, first); else if (slot === "magazine") magazine(k, look, m, detail, first); else hand(k, look, m, detail, first);
}
