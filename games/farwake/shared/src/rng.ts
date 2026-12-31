/** Integer hashing and noise. Everything the world is made from comes from here, so it must give the same answer in every engine. */

export function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
/** 0 up to, not including, 1. */
export const rand2 = (x: number, y: number, seed: number): number => hash2(x, y, seed) / 4294967296;

export class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed >>> 0 || 1; }
  next(): number { // mulberry32
    this.s = (this.s + 0x6d2b79f5) >>> 0; let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number { return a + (b - a) * this.next(); }
  int(n: number): number { return Math.floor(this.next() * n); }
  pick<T>(a: readonly T[]): T { return a[this.int(a.length)]!; }
}

// Sixteen fixed directions: no sine or cosine, whose last digits differ between engines.
const GX = [1, 0.923880, 0.707107, 0.382683, 0, -0.382683, -0.707107, -0.923880, -1, -0.923880, -0.707107, -0.382683, 0, 0.382683, 0.707107, 0.923880];
const GY = [0, 0.382683, 0.707107, 0.923880, 1, 0.923880, 0.707107, 0.382683, 0, -0.382683, -0.707107, -0.923880, -1, -0.923880, -0.707107, -0.382683];

/** Gradient noise, about -1 to 1. */
export function noise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash2(xi, yi, seed) & 15, b = hash2(xi + 1, yi, seed) & 15, c = hash2(xi, yi + 1, seed) & 15, d = hash2(xi + 1, yi + 1, seed) & 15;
  const n00 = GX[a]! * fx + GY[a]! * fy, n10 = GX[b]! * (fx - 1) + GY[b]! * fy, n01 = GX[c]! * fx + GY[c]! * (fy - 1), n11 = GX[d]! * (fx - 1) + GY[d]! * (fy - 1);
  return (n00 + (n10 - n00) * u + (n01 - n00) * v + (n00 - n10 - n01 + n11) * u * v) * 1.5;
}
export function fbm(x: number, y: number, seed: number, octaves: number, gain = 0.5): number {
  let a = 1, s = 0, n = 0;
  for (let i = 0; i < octaves; i++) { s += a * noise2(x, y, seed + i * 101); n += a; a *= gain; const t = x * 1.6 - y * 1.2; y = x * 1.2 + y * 1.6; x = t; }
  return s / n;
}
/** Sharp crests, 0 to 1. */
export function ridged(x: number, y: number, seed: number, octaves: number): number {
  let a = 1, s = 0, n = 0, w = 1;
  for (let i = 0; i < octaves; i++) {
    let r = 1 - Math.abs(noise2(x, y, seed + i * 173)); r = r * r * w; w = Math.min(1, Math.max(0, r * 1.8)); s += a * r; n += a; a *= 0.5;
    const t = x * 1.62 - y * 1.17; y = x * 1.17 + y * 1.62; x = t;
  }
  return s / n;
}
export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
