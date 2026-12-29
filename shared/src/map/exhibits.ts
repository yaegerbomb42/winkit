import type { MapBuilder } from "./builder";

/* Pieces that only the museum, the baths and the pagoda use, and the glazing and curved roofs over them. */
const SHOW = { move: false, shot: false } as const, FINE = { ...SHOW, fine: true } as const;
const BRONZE = 0x8a6a3c, DARK = 0x33383a, BONE = 0xe6dcc2, IRON = 0x9aa1a5;

/** Panes nobody falls through and bullets do: the bars are drawn, the glass is not. */
export function glazing(b: MapBuilder, x0: number, x1: number, z0: number, z1: number, y: number, gap = 1.4): void {
  b.span(x0, x1, y, y + 0.1, z0, z1, "metal", { vis: false, shot: false });
  const nx = Math.max(1, Math.round((x1 - x0) / gap)), nz = Math.max(1, Math.round((z1 - z0) / gap)), o = { ...SHOW, tint: 0x5a6466 };
  for (let i = 0; i <= nx; i++) b.box(x0 + ((x1 - x0) * i) / nx, y, (z0 + z1) / 2, 0.06, 0.1, z1 - z0, "metal", o);
  for (let i = 0; i <= nz; i++) b.box((x0 + x1) / 2, y, z0 + ((z1 - z0) * i) / nz, x1 - x0, 0.1, 0.06, "metal", o);
}
/** A round column with a base and a capital. */
export function column(b: MapBuilder, x: number, z: number, y: number, h: number, r: number, tint: number): void {
  b.cyl(x, y + h / 2, z, r, h, "y", "marble", tint); b.box(x, y, z, r * 1.7, h, r * 1.7, "marble", { vis: false });
  for (const [e, k] of [[0, 2.6], [h - 0.24, 2.7]] as const) b.box(x, y + e, z, r * k, 0.24, r * k, "marble", { tint, move: false });
}
/** Something worth seeing on a plinth in a bronze frame; `v` picks what. */
export function vitrine(b: MapBuilder, x: number, z: number, y: number, v: number): void {
  const s = 0.44, top = y + 0.85; b.box(x, y, z, 0.96, 0.85, 0.96, "wood", { tint: 0x4a3428 }); b.box(x, top, z, 0.96, 0.9, 0.96, "metal", { vis: false, shot: false });
  for (const i of [-s, s]) for (const k of [-s, s]) b.box(x + i, top, z + k, 0.04, 0.9, 0.04, "metal", { ...FINE, tint: BRONZE }); b.box(x, top + 0.9, z, 0.94, 0.04, 0.94, "metal", { ...FINE, tint: BRONZE });
  const put = (lx: number, h: number, lz: number, sx: number, sy: number, sz: number, tint: number, yaw = 0, pitch = 0) => b.box(x + lx, top + h, z + lz, sx, sy, sz, "marble", { ...FINE, tint, yaw, pitch });
  if (v % 4 === 0) { put(0, 0, 0, 0.3, 0.06, 0.3, DARK); put(0, 0.06, 0, 0.16, 0.42, 0.16, 0x6fb0a0, 0.6, 0.12); put(0.13, 0.04, 0.06, 0.1, 0.24, 0.1, 0x8f6fb8, 0.2, -0.3); put(-0.12, 0.04, -0.05, 0.09, 0.2, 0.09, 0x6fb0a0, 1, 0.35); } // Crystals
  else if (v % 4 === 1) { put(0, 0, 0, 0.12, 0.08, 0.12, 0xb5603a); put(0, 0.08, 0, 0.3, 0.2, 0.3, 0xb5603a, 0.4); put(0, 0.28, 0, 0.18, 0.1, 0.18, 0x2b2320, 0.4); put(0, 0.38, 0, 0.24, 0.05, 0.24, 0xb5603a, 0.4); } // An urn
  else if (v % 4 === 2) { put(0, 0, 0, 0.36, 0.05, 0.26, DARK); put(0, 0.05, 0, 0.24, 0.22, 0.32, BONE); put(0, 0.05, 0.2, 0.15, 0.1, 0.14, BONE); for (const i of [-0.07, 0.07]) put(i, 0.17, 0.155, 0.07, 0.07, 0.02, 0x1c1814); } // A skull
  else { put(0, 0, 0, 0.4, 0.3, 0.05, 0x3a2a2a, 0, 0.3); put(0, 0.16, 0.02, 0.2, 0.05, 0.08, 0xe0b040, 0, 0.3); put(0, 0.24, 0.02, 0.05, 0.14, 0.05, 0xe0b040, 0, 0.3); } // Gold
}
/** A suit of plate armour on its stand, facing `yaw`. */
export function armour(b: MapBuilder, x: number, z: number, yaw: number, y: number): void {
  const c = Math.cos(yaw), s = Math.sin(yaw), put = (lx: number, h: number, lz: number, sx: number, sy: number, sz: number, tint = IRON) => b.box(x + lx * c + lz * s, y + h, z - lx * s + lz * c, sx, sy, sz, "metal", { ...FINE, yaw, tint });
  b.box(x, y, z, 0.7, 0.2, 0.7, "wood", { tint: 0x4a3428 }); b.box(x, y + 0.2, z, 0.5, 1.75, 0.4, "metal", { vis: false });
  for (const i of [-0.12, 0.12]) { put(i, 0.2, 0, 0.13, 0.42, 0.16); put(i, 0.64, 0, 0.16, 0.36, 0.18); put(i, 0.2, 0.08, 0.13, 0.08, 0.26); put(i * 2.4, 1.02, 0, 0.12, 0.5, 0.14); put(i * 2.3, 1.46, 0, 0.2, 0.14, 0.24); }
  put(0, 1.0, 0, 0.42, 0.14, 0.26, 0x6a4a34); put(0, 1.12, 0, 0.42, 0.44, 0.28); put(0, 1.6, 0, 0.22, 0.28, 0.25); put(0, 1.73, 0.125, 0.18, 0.03, 0.02, 0x101010); put(0.42, 0.2, 0.18, 0.035, 1.8, 0.035, 0x6a4a34); put(0.42, 1.9, 0.18, 0.16, 0.24, 0.03);
}
/** The bones of a whale, hung nose to the north. Eight metres long; nothing collides with it. */
export function whale(b: MapBuilder, x: number, z: number, y: number, ceiling: number): void {
  const put = (lx: number, h: number, lz: number, sx: number, sy: number, sz: number, yaw = 0, pitch = 0) => b.box(x + lx, y + h, z + lz, sx, sy, sz, "plaster", { ...SHOW, tint: BONE, yaw, pitch });
  for (let i = 0; i < 17; i++) { const t = i / 16, h = Math.sin(t * 3.1) * 0.35, s = 0.3 - t * 0.2; put(0, h, -2 + i * 0.38, s, s, 0.3); put(0, h + s * 0.8, -2 + i * 0.38, 0.05, s, 0.14); }
  for (let i = 0; i < 9; i++) { const w = 0.5 + Math.sin(((i + 1) / 10) * Math.PI) * 0.65, h = Math.sin((i / 16) * 3.1) * 0.35, lz = -1.8 + i * 0.38; for (const s of [-1, 1]) { put(s * w * 0.5, h + 0.02, lz, w, 0.07, 0.08); put(s * w, h - w * 0.95, lz, 0.07, w, 0.08); put(s * w * 0.8, h - w * 1.1, lz, w * 0.4, 0.06, 0.07); } }
  put(0, 0, -2.7, 0.9, 0.4, 1.1); put(0, 0.05, -3.8, 0.5, 0.22, 1.4, 0, -0.08); for (const s of [-1, 1]) { put(s * 0.42, -0.42, -3.4, 0.1, 0.14, 2.3, s * 0.13); put(s * 1.25, -0.8, -1.3, 1.1, 0.09, 0.3, s * -0.5); put(s * 0.45, 0, 4.35, 0.8, 0.06, 0.3, s * -0.4); }
  for (const lz of [-2.6, 0.6, 3.4]) b.box(x, y + 0.3, z + lz, 0.02, ceiling - y - 0.3, 0.02, "metal", { ...SHOW, tint: DARK });
}
/** A vault over a hall that runs along Z, from the springing at `y0` up to `y0 + rise`; facets in `glass` are glazed. */
export function vault(b: MapBuilder, x: number, half: number, z0: number, z1: number, y0: number, rise: number, facets: number, glass: readonly number[]): void {
  const at = (i: number) => { const a = Math.PI * (1 - i / facets); return [x + Math.cos(a) * half, y0 + Math.sin(a) * rise] as const; }, zm = (z0 + z1) / 2, len = z1 - z0;
  for (let i = 0; i < facets; i++) {
    const [ax, ay] = at(i), [cx, cy] = at(i + 1), run = Math.hypot(cx - ax, cy - ay), o = { yaw: Math.PI / 2, pitch: Math.atan2(cy - ay, cx - ax) }, mx = (ax + cx) / 2, my = (ay + cy) / 2 - 0.08;
    if (!glass.includes(i)) { b.box(mx, my, zm, len, 0.16, run + 0.1, "metal", { ...o, tint: 0x6f8f88 }); continue; }
    b.box(mx, my, zm, len, 0.1, run, "metal", { ...o, vis: false, shot: false }); for (let z = z0; z <= z1 + 0.01; z += len / Math.round(len / 1.5)) b.box(mx, my, z, 0.07, 0.12, run, "metal", { ...SHOW, ...o, tint: 0x4d5f5c }); b.box(mx, my, zm, len, 0.12, 0.07, "metal", { ...SHOW, ...o, tint: 0x4d5f5c });
  }
  for (let z = z0 + len / 6; z < z1 - 1; z += len / 6) for (let i = 0; i < facets; i++) { const [ax, ay] = at(i), [cx, cy] = at(i + 1); b.box((ax + cx) / 2, (ay + cy) / 2 - 0.36, z, 0.2, 0.24, Math.hypot(cx - ax, cy - ay) + 0.1, "metal", { move: false, yaw: Math.PI / 2, pitch: Math.atan2(cy - ay, cx - ax), tint: 0xd9d4c4 }); }
}
/** The wall that closes a vault's end, in courses. */
export function lunette(b: MapBuilder, x: number, half: number, z: number, y0: number, rise: number, tint: number): void { const n = 9; for (let i = 0; i < n; i++) { const w = half * Math.sqrt(1 - ((i + 0.55) / n) ** 2); b.span(x - w, x + w, y0 + (rise * i) / n, y0 + (rise * (i + 1)) / n, z - 0.15, z + 0.15, "brick", { tint }); } }
/** A square roof that sweeps up from the eaves: `line` is distance from the middle and height, outside first. */
export function sweep(b: MapBuilder, x: number, z: number, line: readonly (readonly [r: number, y: number])[], tint: number): void {
  for (let i = 0; i + 1 < line.length; i++) {
    const [r0, y0] = line[i]!, [r1, y1] = line[i + 1]!, run = r0 - r1, rise = y1 - y0, r = (r0 + r1) / 2, len = Math.hypot(run, rise), pitch = Math.atan2(rise, run);
    for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 2; b.box(x + Math.sin(a) * r, (y0 + y1) / 2 - 0.07, z + Math.cos(a) * r, 2 * r0 - run * 0.5, 0.14, len + 0.05, "shingle", { yaw: a, pitch, tint }); const d = a + Math.PI / 4; b.box(x + Math.sin(d) * r * Math.SQRT2, (y0 + y1) / 2 - 0.02, z + Math.cos(d) * r * Math.SQRT2, 0.24, 0.24, Math.hypot(run * Math.SQRT2, rise) + 0.1, "shingle", { move: false, yaw: d, pitch: Math.atan2(rise, run * Math.SQRT2), tint: 0x9aa8a4 }); }
  }
  const [r, y] = line[0]!; for (let k = 0; k < 4; k++) { const d = (k + 0.5) * Math.PI / 2; b.box(x + Math.sin(d) * (r + 0.14) * Math.SQRT2, y - 0.02, z + Math.cos(d) * (r + 0.14) * Math.SQRT2, 0.2, 0.18, 0.7, "shingle", { move: false, yaw: d, pitch: -0.55, tint: 0x9aa8a4 }); } // Corners turn up
}
/** A stone lantern, lit. */
export function lantern(b: MapBuilder, x: number, z: number): void {
  const o = { tint: 0xb9b8ac }; b.box(x, 0, z, 0.6, 0.18, 0.6, "concrete", o); b.box(x, 0.18, z, 0.24, 0.72, 0.24, "concrete", o); b.box(x, 0.9, z, 0.56, 0.12, 0.56, "concrete", o); b.box(x, 1.02, z, 0.3, 0.3, 0.3, "lamp", SHOW);
  for (const s of [-0.2, 0.2]) for (const e of [-0.2, 0.2]) b.box(x + s, 1.02, z + e, 0.07, 0.3, 0.07, "concrete", { ...o, move: false }); b.box(x, 1.32, z, 0.76, 0.12, 0.76, "concrete", o); b.box(x, 1.44, z, 0.4, 0.16, 0.4, "concrete", o); b.map.lamps.push({ x, y: 1.17, z: z + 0.32 });
}
