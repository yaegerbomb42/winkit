import { hash01, lerp } from "@winkit/shared";
import { fbm, noise, smooth } from "./noise";

/*
 * Surfaces made for the museum, the baths and the pagoda. They are painted here while the page loads,
 * so they cost nothing to download. Each tiles seamlessly.
 */
export type Painted = "marble" | "tile" | "shingle" | "tatami" | "shoji";
/** Colour 0..1, relief in the same unit as a texel is wide at 256 across, and roughness 0..1. */
type Texel = [r: number, g: number, b: number, height: number, rough: number];
type Painter = (u: number, v: number) => Texel;
export interface Pixels { size: number; colour: Uint8Array; normal: Uint8Array; rough: Uint8Array }

/** Distance to the nearest edge of the cell a coordinate is in, 0 at the joint and 0.5 in the middle. */
const edge = (q: number): number => { const f = q - Math.floor(q); return Math.min(f, 1 - f); };
const shade = (c: readonly [number, number, number], k: number, height: number, rough: number): Texel => [c[0] * k, c[1] * k, c[2] * k, height, rough];

/** Polished slabs, two by two, each cut from another part of the block. */
const marble: Painter = (u, v) => {
  const cx = Math.floor(u * 2), cy = Math.floor(v * 2), id = cx + cy * 2, warp = fbm(u, v, 4, 4, 40 + id) - 0.5, joint = smooth(0.004, 0.011, Math.min(edge(u * 2), edge(v * 2)));
  const band = Math.abs(fbm(u, v, 3, 5, 60 + id * 3) + warp * 0.35 - 0.5), vein = smooth(0.035, 0, band), hair = smooth(0.012, 0, Math.abs(fbm(u, v, 6, 4, 80 + id * 5) - 0.52)), cloud = fbm(u, v, 5, 3, 90 + id);
  const k = (0.84 + cloud * 0.18 - vein * 0.17 - hair * 0.09 + (hash01(id * 31 + 7) - 0.5) * 0.05) * lerp(0.55, 1, joint);
  return [k, k * (0.985 - vein * 0.02), k * (0.955 - vein * 0.01), joint * 1.6, lerp(0.8, 0.2 + cloud * 0.16 + vein * 0.08, joint)];
};
const MOSAIC = 8;
/** Small glazed tiles by hand: no two quite level, some crazed, a few lost to the grout. */
const tile: Painter = (u, v) => {
  const cx = Math.floor(u * MOSAIC), cy = Math.floor(v * MOSAIC), id = cx + cy * MOSAIC, fu = u * MOSAIC - cx - 0.5, fv = v * MOSAIC - cy - 0.5, e = Math.min(edge(u * MOSAIC), edge(v * MOSAIC)), body = smooth(0.03, 0.075, e), h = (k: number) => hash01(id * 17 + k);
  const grit = fbm(u, v, 32, 2, 21), lost = h(1) > 0.985, crack = h(2) > 0.88 ? smooth(0.05, 0, Math.abs(noise(u * 24, v * 24, 24, 33) - 0.5)) : 0, grime = smooth(0.13, 0.03, e) * 0.16;
  if (lost || body < 0.02) return shade([0.62, 0.59, 0.53], 0.8 + grit * 0.3, 0, 0.95);
  return shade([1, 1, 0.985], lerp(0.62, 0.86 + h(3) * 0.13 - crack * 0.3 - grime, body), body * 3 + (fu * (h(4) - 0.5) + fv * (h(5) - 0.5)) * 1.8, lerp(0.95, 0.13 + h(6) * 0.1 + crack * 0.3, body));
};
const ROWS = 5, COLS = 6;
/** Glazed roof tiles: round ribs running down the slope, each course lying over the next. */
const shingle: Painter = (u, v) => {
  const cx = Math.floor(u * COLS), cy = Math.floor(v * ROWS), id = cx + cy * COLS, fx = u * COLS - cx - 0.5, fy = v * ROWS - cy, rib = Math.sqrt(Math.max(0, 1 - (fx / 0.34) ** 2)), pan = 0.25 * (fx * 2) ** 2, lap = 1 - fy, moss = smooth(0.56, 0.7, fbm(u, v, 5, 4, 140)), grit = fbm(u, v, 24, 3, 150);
  const height = Math.max(rib, pan) * 7 + lap * 4.5, lip = smooth(0.09, 0, fy) * 0.55, gap = smooth(0.32, 0.36, Math.abs(fx)) * smooth(0.46, 0.38, Math.abs(fx)), k = 0.76 * (0.66 + rib * 0.2 + hash01(id * 13 + 3) * 0.16 + grit * 0.12) * (1 - smooth(0.93, 1, fy) * 0.6) * (1 - gap * 0.45) + lip * 0.12;
  return [lerp(k, 0.42, moss * 0.55), lerp(k, 0.5, moss * 0.55), lerp(k, 0.3, moss * 0.6), height, 0.34 + moss * 0.5 + grit * 0.14];
};
/** Two rush mats side by side, bound in dark cloth, with the weave turned between them. */
const tatami: Painter = (u, v) => {
  const second = u >= 0.5, fu = (u * 2) % 1, border = smooth(0.052, 0.046, Math.min(fu, 1 - fu)), a = second ? v : u, c = second ? u : v, strand = Math.abs(Math.sin(a * Math.PI * 128)), knot = Math.abs(Math.sin(c * Math.PI * 32)), tone = fbm(u, v, 12, 3, 170) * 0.2 + noise(a * 128, 0.5, 128, 172) * 0.12;
  if (border > 0.5) { const w = Math.abs(Math.sin(v * Math.PI * 180)) * 0.08, motif = edge(v * 14) > 0.32 && edge(fu * 1) < 0.034 ? 0.1 : 0; return [0.13 + w + motif, 0.17 + w + motif * 0.8, 0.15 + w + motif * 0.3, 2, 0.9]; }
  return shade([0.86, 0.79, 0.55], 0.76 + tone + strand * 0.1 - smooth(0.12, 0, knot) * 0.1, strand * 1.1 + knot * 0.4, 0.82);
};
/** Paper on a wooden lattice, with fibres in the paper. */
const shoji: Painter = (u, v) => {
  const e = Math.min(edge(u * 3) / 3, edge(v * 4) / 4), rail = Math.min(edge(u), edge(v)), wood = Math.max(smooth(0.0135, 0.0105, e), smooth(0.034, 0.03, rail)), grain = noise(u * 64, v * 8, 64, 190) * 0.5 + fbm(u, v, 32, 2, 191) * 0.5, fibre = smooth(0.02, 0, Math.abs(fbm(u, v, 14, 3, 195) - 0.5)), soft = smooth(0.05, 0.012, e) * 0.13;
  return wood > 0.5 ? [0.33 + grain * 0.13, 0.2 + grain * 0.09, 0.13 + grain * 0.06, 4, 0.62] : shade([0.97, 0.93, 0.83], 0.93 - soft - fibre * 0.05 + grain * 0.04, 0, 0.9);
};
const PAINTERS: Record<Painted, Painter> = { marble, tile, shingle, tatami, shoji };
export const PAINTED = Object.keys(PAINTERS) as readonly Painted[];
export const isPainted = (name: string): name is Painted => name in PAINTERS;

const byte = (q: number): number => Math.max(0, Math.min(255, Math.round(q * 255)));
/** Draws one surface `size` texels across. */
export function paint(name: Painted, size: number): Pixels {
  const at = PAINTERS[name], n = size * size, colour = new Uint8Array(n * 4), normal = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), height = new Float32Array(n), relief = size / 256;
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) { const t = at((x + 0.5) / size, (y + 0.5) / size); colour.set([byte(t[0]), byte(t[1]), byte(t[2]), 255], i * 4); height[i] = t[3] * relief; rough.set([255, byte(t[4]), 0, 255], i * 4); }
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) {
    const row = y * size, dx = (height[row + ((x + 1) % size)]! - height[row + ((x + size - 1) % size)]!) / 2, dy = (height[((y + 1) % size) * size + x]! - height[((y + size - 1) % size) * size + x]!) / 2, l = Math.hypot(dx, dy, 1);
    normal.set([byte(-dx / l / 2 + 0.5), byte(-dy / l / 2 + 0.5), byte(0.5 / l + 0.5), 255], i * 4);
  }
  return { size, colour, normal, rough };
}
