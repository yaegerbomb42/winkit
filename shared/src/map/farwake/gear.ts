import type { Kit } from "./kit";

/* Things people left behind: everything that stands about in Farwake's yards and rooms. Places are given by the middle of the foot. */
const PAINTS = [0x6f7357, 0x8b5a44, 0x4f6f86, 0x8c9296, 0x96503c] as const;

export function barrel(k: Kit, x: number, z: number, y = 0): void { k.drum(x, y, z, 0.29, 0.9, "rust", PAINTS[Math.floor(Math.abs(x * 7 + z * 3)) % PAINTS.length]!); for (const h of [0.3, 0.6]) k.pipe(x, y + h, z, 0.305, 0.03, "y", "rust"); }
export function crate(k: Kit, x: number, z: number, yaw = 0, y = 0, s = 1): void { k.box("wood", x, y + s / 2, z, s, s, s, { yaw, tint: 0xb48a58 }); for (const e of [0.05, s - 0.05]) k.box("dark", x, y + e, z, s + 0.05, 0.1, s + 0.05, { yaw, air: true }); }
/** A cable drum lying on its side. */
export function spool(k: Kit, x: number, z: number, y = 0): void { k.box("none", x, y + 0.6, z, 1.1, 1.2, 1.1); for (const s of [-0.46, 0.46]) k.pipe(x + s, y + 0.6, z, 0.6, 0.08, "x", "wood"); k.pipe(x, y + 0.6, z, 0.34, 0.86, "x", "dark"); }
/** A steel box to hide in, open at one end, which looks along +z. */
export function shelter(k: Kit, x: number, z: number, n: number): void {
  const o = { tint: PAINTS[n % PAINTS.length]! }; for (const s of [-1, 1]) k.span("steel", x + s * 1.19 - 0.05, 0, z - 3, x + s * 1.19 + 0.05, 2.6, z + 3, o); k.span("steel", x - 1.14, 0, z - 3, x + 1.14, 2.6, z - 2.9, o); k.span("steel", x - 1.24, 2.5, z - 3, x + 1.24, 2.6, z + 3, o); k.span("dark", x - 1.14, 0, z - 2.9, x + 1.14, 0.08, z + 3);
  for (let i = 0; i < 12; i++) for (const s of [-1, 1]) k.box("steel", x + s * 1.26, 1.3, z - 2.75 + i * 0.5, 0.05, 2.3, 0.2, { ...o, air: true });
}
export function locker(k: Kit, x: number, z: number, y = 0, along: "x" | "z" = "x"): void { const [w, d] = along === "x" ? [1.8, 0.55] : [0.55, 1.8]; k.box("green", x, y + 0.95, z, w, 1.9, d); }
export function shelf(k: Kit, x: number, z: number, y = 0): void { k.box("none", x, y + 1, z, 3.4, 2, 0.6); for (const s of [-1.66, 1.66]) k.box("steel", x + s, y + 1, z, 0.08, 2, 0.6, { air: true }); for (const h of [0.15, 0.8, 1.45, 1.97]) k.box("steel", x, y + h, z, 3.3, 0.05, 0.58, { air: true }); for (const [o, h] of [[-1, 0.33], [0.6, 0.98], [-0.3, 1.6]] as const) k.box("wood", x + o, y + h, z, 0.7, 0.3, 0.42, { air: true }); }
export function bench(k: Kit, x: number, z: number, y = 0, along: "x" | "z" = "x"): void { const [w, d] = along === "x" ? [2.2, 0.8] : [0.8, 2.2]; k.box("none", x, y + 0.46, z, w, 0.92, d); k.box("wood", x, y + 0.88, z, w, 0.08, d, { air: true }); for (const a of [-1, 1]) for (const c of [-1, 1]) k.box("dark", x + a * (w / 2 - 0.08), y + 0.42, z + c * (d / 2 - 0.08), 0.1, 0.84, 0.1, { air: true }); }
/** Grey cabinets with switches. */
export function panels(k: Kit, x: number, z: number, y = 0, along: "x" | "z" = "x", len = 5.4): void { const n = Math.round(len / 0.9), x0 = along === "x" ? [len, 0.8] : [0.8, len]; k.box("steel", x, y + 1.05, z, x0[0]!, 2.1, x0[1]!, { tint: 0x9aa59a }); for (let i = 0; i < n; i++) { const o = (i + 0.5) * (len / n) - len / 2; for (const s of [-0.42, 0.42]) { if (along === "x") k.box("grating", x + o, y + 1.5, z + s, 0.5, 0.34, 0.03, { air: true }); else k.box("grating", x + s, y + 1.5, z + o, 0.03, 0.34, 0.5, { air: true }); } } }
export function transformer(k: Kit, x: number, z: number, y = 0): void {
  k.box("green", x, y + 1.15, z, 1.8, 2, 2.3); k.box("concrete", x, y + 0.1, z, 2.8, 0.2, 3); for (const s of [-1, 1]) { k.box("none", x + s * 1.1, y + 1.1, z, 0.44, 1.7, 2.1); for (let i = 0; i < 8; i++) k.box("green", x + s * 1.1, y + 1.1, z - 0.95 + i * 0.27, 0.44, 1.6, 0.06, { air: true }); }
  for (const o of [-0.7, 0, 0.7]) { k.pipe(x, y + 2.5, z + o, 0.09, 0.8, "y", "brick"); for (const h of [2.3, 2.5, 2.7]) k.pipe(x, y + h, z + o, 0.16, 0.05, "y", "brick"); }
}
/** A lattice mast for power lines, or a thin one for an aerial. */
export function pylon(k: Kit, x: number, z: number, h = 13): void {
  k.box("none", x, h / 2, z, 1, h, 1); for (const a of [-0.45, 0.45]) for (const c of [-0.45, 0.45]) k.box("steel", x + a, h / 2, z + c, 0.1, h, 0.1, { air: true }); for (let y = 1; y < h; y += 1.2) { for (const s of [-0.45, 0.45]) { k.box("steel", x, y, z + s, 0.9, 0.06, 0.06, { air: true }); k.box("steel", x + s, y + 0.6, z, 0.06, 0.06, 0.9, { air: true }); } }
  for (const [y, w] of [[h - 0.8, 5], [h - 2.6, 3.8]] as const) k.box("steel", x, y, z, w, 0.14, 0.2, { air: true });
}
export function mast(k: Kit, x: number, z: number): void { k.box("none", x, 4.5, z, 0.24, 9, 0.24); k.pipe(x, 4.5, z, 0.09, 9, "y", "steel"); for (const y of [7, 7.8, 8.6]) k.box("steel", x, y, z, 1.5, 0.05, 0.05, { air: true }); k.pipe(x + 0.3, 6.2, z, 0.5, 0.12, "x", "plaster"); }
export function rubble(k: Kit, x: number, z: number, y = 0): void { k.box("concrete", x - 0.3, y + 0.16, z - 0.3, 1.5, 0.32, 1.7, { yaw: 0.5 }); k.box("concrete", x + 0.9, y + 0.14, z + 0.9, 1.2, 0.28, 1, { yaw: -0.3 }); for (const [a, c, r] of [[-1.2, 0.8, 1], [1.5, -0.3, 2], [0.2, 1.5, 0.4]] as const) k.box("brick", x + a, y + 0.1, z + c, 0.5, 0.22, 0.3, { yaw: r, air: true }); }
/** Concrete to hide behind, as long as somebody lying down. */
export const block = (k: Kit, x: number, z: number, yaw = 0): void => { k.box("concrete", x, 0.47, z, 2.7, 0.94, 0.55, { yaw }); k.box("concrete", x, 0.13, z, 2.7, 0.26, 0.8, { yaw, air: true }); };
/** One of the turbines' generators: a drum as high as a house door is wide, on a round bed. */
export function generator(k: Kit, x: number, z: number): void {
  k.drum(x, 0, z, 2.9, 1.1, "concrete"); k.drum(x, 1.1, z, 2.5, 1.5, "green"); k.drum(x, 2.6, z, 1.3, 0.9, "steel"); for (const y of [1.25, 2.5]) k.pipe(x, y, z, 2.56, 0.1, "y", "rust"); for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; k.box("grating", x + Math.sin(a) * 2.52, 1.85, z + Math.cos(a) * 2.52, 0.5, 0.9, 0.06, { yaw: a, air: true }); }
}
