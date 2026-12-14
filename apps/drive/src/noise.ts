// Seeded RNG + value noise + terrain height/biome queries.
// Everything is a pure function of (seed, x, z) so physics and rendering
// always agree — no seams, no falling through.

export function hashSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function mulberry32(a: number): () => number {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PERM = new Uint8Array(512);
{
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  const rnd = mulberry32(1337);
  for (let i = 255; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; const t = p[i]; p[i] = p[j]; p[j] = t; }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}
function fade(t: number): number { return t * t * (3 - 2 * t); }
function grad(h: number, x: number, y: number): number {
  switch (h & 7) {
    case 0: return x + y; case 1: return x - y; case 2: return -x + y; case 3: return -x - y;
    case 4: return x; case 5: return -x; case 6: return y; default: return -y;
  }
}
// 2D Perlin noise in [-1, 1]
export function noise2(x: number, y: number): number {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
  x -= Math.floor(x); y -= Math.floor(y);
  const u = fade(x), v = fade(y);
  const a = PERM[X] + Y, b = PERM[X + 1] + Y;
  const n00 = grad(PERM[a], x, y), n10 = grad(PERM[b], x - 1, y);
  const n01 = grad(PERM[a + 1], x, y - 1), n11 = grad(PERM[b + 1], x - 1, y - 1);
  return (n00 + (n10 - n00) * u + (n01 - n00) * v + (n00 - n10 - n01 + n11) * u * v) * 0.7071;
}
export function fbm(x: number, y: number, oct: number, lac = 2.02, gain = 0.5): number {
  let amp = 1, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) { sum += amp * noise2(x * f, y * f); norm += amp; amp *= gain; f *= lac; }
  return sum / norm;
}
export function ridged(x: number, y: number, oct: number): number {
  let amp = 0.55, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    const n = 1 - Math.abs(noise2(x * f, y * f));
    sum += amp * n * n; norm += amp; amp *= 0.5; f *= 2.1;
  }
  return sum / norm; // 0..~1
}

export type Surface = 'asphalt' | 'dirt' | 'gravel' | 'grass' | 'rock' | 'snow' | 'skyway' | 'tunnel';

export interface TerrainInfo { h: number; nx: number; ny: number; nz: number; surface: Surface; biome: string; }

export class World {
  seedStr: string; seed: number;
  constructor(seedStr: string) { this.seedStr = seedStr; this.seed = hashSeed(seedStr); }
  ox(): number { return (this.seed % 100000) * 0.0137; }
  oz(): number { return ((this.seed >>> 8) % 100000) * 0.0171; }

  // Raw mountain height (no road carving). Domain-warped ridged fBM with
  // three blended biomes: alpine peaks, canyon mesas/gorges, rolling foothills.
  rawHeight(x: number, z: number): number {
    const ox = this.ox(), oz = this.oz();
    const wx = x + 140 * fbm(x * 0.0014 + ox, z * 0.0014 + oz, 3);
    const wz = z + 140 * fbm(x * 0.0014 + 40 + ox, z * 0.0014 + 40 + oz, 3);
    // Biome mask 0..1: 0 = canyon country, 1 = alpine
    const bm = fbm(x * 0.00032 + ox + 7.3, z * 0.00032 + oz + 3.1, 3) * 0.5 + 0.5;
    const alpine = smoothstep(0.40, 0.78, bm);
    const canyon = smoothstep(0.46, 0.22, bm) * (1 - alpine);
    const foot = 1 - Math.max(alpine, canyon);
    const floor = 6 + fbm(x * 0.006 + ox, z * 0.006 + oz, 2) * 6;
    // rolling foothills: broad fast-flowing terrain
    const hills = (fbm(wx * 0.0024 + ox, wz * 0.0024 + oz, 4) * 0.5 + 0.5) * 46 + 16;
    // alpine: ridged multifractal spires, steep and tall
    const r = ridged(wx * 0.0011 + ox, wz * 0.0011 + oz, 5);
    const peaks = Math.pow(r, 1.5) * 300 * alpine;
    const shoulder = (fbm(wx * 0.0045 + ox, wz * 0.0045 + oz, 4) * 0.5 + 0.5) * 40 * alpine;
    // canyon: terraced mesas sliced by deep gorges
    let h = floor + hills * (0.55 + 0.45 * foot) + peaks + shoulder;
    if (canyon > 0.01) {
      const mesa = Math.round(h / 26) * 26;
      const ch = h * (1 - 0.6 * canyon) + mesa * (0.6 * canyon);
      const g = Math.pow(Math.max(0, fbm(x * 0.0016 + ox + 21, z * 0.0016 + oz + 9, 4)), 2.1) * 120 * canyon;
      h = ch - g;
    }
    // erosion-ish detail + keep valley floors drivable
    h += fbm(wx * 0.02 + ox, wz * 0.02 + oz, 3) * 2.2;
    return Math.max(h, floor * 0.6);
  }

  terrain(x: number, z: number): TerrainInfo {
    const h = this.rawHeight(x, z);
    const e = 2.2;
    const hx = this.rawHeight(x + e, z) - this.rawHeight(x - e, z);
    const hz = this.rawHeight(x, z + e) - this.rawHeight(x, z - e);
    const inv = 1 / Math.hypot(hx, hz, 2 * e);
    const nx = -hx * inv, ny = 2 * e * inv, nz = -hz * inv;
    const slope = 1 - ny;
    const moist = fbm(x * 0.003 + this.ox() + 55, z * 0.003 + this.oz() + 31, 2) * 0.5 + 0.5;
    let surface: Surface;
    if (slope > 0.46) surface = 'rock';
    else if (h > 168 || (h > 128 && slope > 0.32)) surface = 'snow';
    else if (h > 120 && moist > 0.62) surface = 'grass';
    else if (moist > 0.58) surface = 'grass';
    else if (moist > 0.42) surface = 'dirt';
    else surface = 'gravel';
    const biome = h > 150 ? 'Alpine Peaks' : slope > 0.42 ? 'Canyon Mesas' : 'Foothills';
    return { h, nx, ny, nz, surface, biome };
  }
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
export function clamp(v: number, a: number, b: number): number { return v < a ? a : v > b ? b : v; }
export function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
