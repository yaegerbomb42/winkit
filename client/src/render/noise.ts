import { clamp, hash01 } from "@winkit/shared";

/** Random values, looked up instead of computed: this file fills millions of texels while someone waits. */
const RND = new Float32Array(4096), PERM = new Uint16Array(4096);
for (let i = 0; i < 4096; i++) { RND[i] = hash01(i * 7 + 13); PERM[i] = Math.floor(hash01(i * 11 + 5) * 4096); }

/** Tileable value noise with integer period. Coordinates must not be negative. */
export function noise(x: number, y: number, period: number, seed: number) {
  const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const x0 = xi % period, y0 = yi % period, x1 = x0 + 1 === period ? 0 : x0 + 1, y1 = y0 + 1 === period ? 0 : y0 + 1;
  const r0 = PERM[(y0 + seed * 167) & 4095]!, r1 = PERM[(y1 + seed * 167) & 4095]!;
  const p = RND[(x0 + r0) & 4095]!, q = RND[(x1 + r0) & 4095]!, r = RND[(x0 + r1) & 4095]!, s = RND[(x1 + r1) & 4095]!, a = p + (q - p) * u;
  return a + (r + (s - r) * u - a) * v;
}
export function fbm(u: number, v: number, period: number, oct: number, seed: number) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) { s += a * noise(u * period, v * period, period, seed + i); n += a; a *= 0.5; period *= 2; }
  return s / n;
}
export const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
