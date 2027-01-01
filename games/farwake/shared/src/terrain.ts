import { clamp, fbm, hash2, lerp, noise2, rand2, ridged, smooth } from "./rng.ts";

/** Raise this whenever untouched ground would come out differently. Saved regions remember the version they were made with. */
export const GEN_VERSION = 2;
export const RIVER_GAP = 2400;

export type Biome = 0 | 1 | 2; // wet cedar valley, exposed alpine ridge, dry quarry country
export const BIOMES = ["Cedar valley", "Alpine ridge", "Quarry country"] as const;

/** Space under the ground where the ground does not count: tunnels and cellars. Boxes with their long side along z, turned by yaw. */
export interface Carve { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }

/** A trail: the ground is levelled to it, and it is drawn as worn earth. */
export interface Trail { name: string; w: number; pts: readonly (readonly [number, number, number])[]; kind: "road" | "path" }

export const TRAILS: readonly Trail[] = [
  { name: "Station road", w: 2.6, kind: "road", pts: [[-175, 172, 150], [-140, 164, 122], [-112, 154, 84], [-92, 146.5, 58], [-74, 138, 40], [-58, 130, 27], [-44, 124.4, 14], [-30, 120.6, 2], [-20, 120, -4], [-12, 120, -5]] },
  { name: "Lookout spur", w: 1.4, kind: "path", pts: [[-92, 146.5, 58], [-97, 149.6, 46], [-98, 151, 36]] },
  { name: "Cedar trail", w: 1.1, kind: "path", pts: [[-30, 120.6, 2], [-33, 121, 22], [-36, 121.2, 42], [-31, 118.6, 60], [-26, 114.6, 76], [-18, 110.8, 90], [-10.5, 108.5, 97]] },
  { name: "Tailrace track", w: 2.2, kind: "road", pts: [[10.5, 108.5, 97], [19, 110.8, 92], [27, 114.5, 80], [31, 118.2, 68], [31, 120, 58], [30, 120, 44]] },
  { name: "Dam steps", w: 1.2, kind: "path", pts: [[-20, 120, -4], [-27, 120.6, -18], [-31, 123.4, -30], [-30, 126.6, -40], [-27.5, 127, -45]] },
  { name: "Shore path", w: 1.2, kind: "path", pts: [[29, 127, -45], [38, 127.2, -50], [48, 127.2, -56], [52, 127, -54]] },
];

const near = (x: number, z: number): number => { const r = Math.sqrt(x * x * 0.8 + z * z * 0.55); return 1 - smooth(190, 420, r); };

export type FindKind = "hamlet" | "mill" | "quarry" | "relay" | "yard" | "camp";
/** Somewhere people once lived or worked. `r` is how much ground was levelled for it. */
export interface Find { i: number; j: number; kind: FindKind; name: string; x: number; y: number; z: number; yaw: number; r: number; seed: number }
/** One place at most to a square of this many metres. */
export const FIND = 384;
const ROOM: Record<FindKind, number> = { hamlet: 25, mill: 27, quarry: 23, relay: 13, yard: 22, camp: 14 }, CALLED: Record<FindKind, string[]> = { hamlet: ["Row", "End", "Cross", "Houses"], mill: ["Mill", "Sawmill"], quarry: ["Quarry", "Pit", "Crusher"], relay: ["Relay", "Mast"], yard: ["Substation", "Switchyard"], camp: ["Camp", "Landing"] }, FORE = ["Larch", "Heron", "Slate", "Tarn", "Fern", "Quill", "Raven", "Ember", "Cold", "Upper", "Lower", "Long", "Marten", "Birch", "Holloway", "Kettle", "Vesper", "Orrin", "Brackett", "Dunmore"];

export class Terrain {
  readonly carves: Carve[] = [];
  constructor(readonly seed: number) {}

  /** Middle of river k at this z. The first one runs straight past Alder Reach. */
  riverX(k: number, z: number): number {
    const bend = noise2(z / 520, k * 7.31, this.seed + 11) * 210 + noise2(z / 170, k * 3.7, this.seed + 12) * 42;
    const drift = noise2(z / 2300, 0.5, this.seed + 10) * 900 * smooth(500, 2600, Math.abs(z)); // All rivers lean the same way, so none cross
    if (k === 0) return drift + bend * smooth(160, 760, Math.abs(z));
    return drift + k * RIVER_GAP + (hash2(k, 5, this.seed) / 4294967296 - 0.5) * 700 + bend;
  }
  waterLevel(k: number, z: number): number {
    const base = 108 - z * 0.0012;
    if (k !== 0) return base + (hash2(k, 9, this.seed) / 4294967296 - 0.5) * 46;
    return base + (z < -44 ? 17.45 : 0);
  }
  private riverHalf(k: number, z: number): number {
    const w = 8.5 + noise2(z / 140, k * 5.1, this.seed + 13) * 2.6;
    if (k !== 0) return w;
    if (z < -44) return lerp(lerp(21, 58, smooth(-50, -140, z)), w, smooth(-360, -560, z));
    return lerp(6.6, w + 1.5, smooth(58, 104, z));
  }
  /** Which river this place drains to, and how far away it is. */
  nearestRiver(x: number, z: number): { k: number; d: number } {
    const k0 = Math.round(x / RIVER_GAP); let k = k0, d = Infinity;
    for (let i = k0 - 1; i <= k0 + 1; i++) { const e = Math.abs(x - this.riverX(i, z)); if (e < d) { d = e; k = i; } }
    return { k, d };
  }
  /** Surface of open water here, or -Infinity where there is none. */
  water(x: number, z: number): number {
    const { k, d } = this.nearestRiver(x, z); return d < this.riverHalf(k, z) + 7 ? this.waterLevel(k, z) : -Infinity;
  }
  private valley(k: number, x: number, z: number, a: number): number {
    const s = this.seed, d = Math.abs(x - this.riverX(k, z)), w = this.waterLevel(k, z), hw = this.riverHalf(k, z);
    // How high the valley floor lies above the water. The station stands on a shelf beside a gorge.
    const wild0 = 2.6 + noise2(z / 210, k * 2.3, s + 14) * 1.1; let lift = wild0, bank = 10;
    if (k === 0) { if (z < -44) lift = lerp(1.7, lift, smooth(-300, -520, z)); else { const g = 1 - smooth(60, 108, z); lift = lerp(lift, 12, g); bank = lerp(bank, 4.6, g); } }
    const depth = k === 0 && z < -44 ? 1.6 + 7.5 * (1 - smooth(hw * 0.3, hw, d)) : 0.5 + 0.9 * (1 - smooth(hw * 0.2, hw, d));
    // The dam is a step in the river. Away from it the valley climbs gently instead.
    let floor = w + lift; if (k === 0) floor = lerp(floor, 108 - z * 0.0012 + 17.45 * (1 - smooth(-150, 120, z)) + 3.4, smooth(26, 74, d));
    const rock = noise2(x / 5.5, z / 5.5, s + 21) * 1.5 + noise2(x / 2.1, z / 2.1, s + 22) * 0.55;
    const edge = d + rock * (k === 0 && z > -44 && z < 90 ? 1 : 1.4);
    let h = edge < hw ? w - depth : lerp(w - 0.5, floor, Math.pow(clamp((edge - hw) / bank, 0, 1), 0.72));
    const fw = lerp(95 + noise2(z / 330, k * 4.4, s + 15) * 55, 62, a), t = clamp((d - fw) / 640, 0, 1.7), rise = Math.pow(t, 1.25) * 330;
    const wild = 1 - a * 0.86;
    h += rise + ridged(x / 760, z / 760, s + 31, 5) * 250 * smooth(0.12, 1.05, t);
    h += (fbm(x / 118, z / 118, s + 41, 4) * lerp(3.2, 30, smooth(0, 0.35, t)) + fbm(x / 17, z / 17, s + 45, 3) * lerp(0.35, 1.7, smooth(0, 0.3, t))) * wild * smooth(hw, hw + bank + 22, d);
    return h;
  }
  private finds = new Map<number, Find | null>(); private lastKey = NaN; private lastFind: Find | null = null;
  /** The place in square i, j of the world, if there is one. It is put on the gentlest of a few spots. */
  find(i: number, j: number): Find | null {
    const k = (i + 65536) * 131072 + j + 65536, had = this.finds.get(k); if (had !== undefined) return had; let best: Find | null = null, least = 1e9; const s = this.seed, q = (n: number): number => rand2(i, j, s + 700 + n);
    if (q(0) < 0.82) for (let n = 0; n < 9; n++) {
      const x = (i + 0.17 + q(n * 2 + 1) * 0.66) * FIND, z = (j + 0.17 + q(n * 2 + 2) * 0.66) * FIND; if (Math.sqrt(x * x * 0.8 + z * z * 0.55) < 440) continue; const y = this.wild(x, z), wl = this.water(x, z); if (y < wl + 2.4 || y > 420) continue; const high = y > 235, dry = this.dry(x, z) > 0.5, p = q(40);
      const kind: FindKind = high ? (p < 0.7 ? "relay" : "camp") : dry ? (p < 0.55 ? "quarry" : p < 0.75 ? "yard" : p < 0.9 ? "hamlet" : "camp") : p < 0.36 ? "hamlet" : p < 0.62 ? "mill" : p < 0.8 ? "yard" : p < 0.92 ? "camp" : "relay", r = ROOM[kind]; let lo = y, hi = y, wet = false;
      for (let a = 0; a < 8; a++) { const u = x + Math.cos(a * 0.785) * r, v = z + Math.sin(a * 0.785) * r, h = this.wild(u, v); lo = Math.min(lo, h); hi = Math.max(hi, h); if (h < this.water(u, v) + 1.2) wet = true; } const rough = (hi - lo) / r; if (wet || rough > 0.52 || rough >= least) continue; least = rough;
      const names = CALLED[kind]; best = { i, j, kind, x, y: lo + (hi - lo) * 0.45, z, yaw: q(41) * 6.283, r, seed: hash2(i, j, s + 790), name: `${FORE[Math.floor(q(42) * FORE.length)]!} ${names[Math.floor(q(43) * names.length)]!}` };
    }
    this.finds.set(k, best); return best;
  }
  height(x: number, z: number): number {
    const h = this.wild(x, z), i = Math.floor(x / FIND), j = Math.floor(z / FIND), k = i * 131072 + j; if (k !== this.lastKey) { this.lastFind = this.find(i, j); this.lastKey = k; } const f = this.lastFind; if (!f) return h; const d = Math.sqrt((x - f.x) * (x - f.x) + (z - f.z) * (z - f.z)); return d > f.r + 24 ? h : lerp(f.y, h, smooth(f.r, f.r + 24, d));
  }
  /** Ground nobody has levelled. */
  private wild(x: number, z: number): number {
    const k0 = Math.round(x / RIVER_GAP), a = near(x, z); let h = Infinity;
    if (Math.abs(x) < 900) { h = this.valley(0, x, z, a); if (Math.abs(x) > 500) h = Math.min(h, this.valley(x > 0 ? 1 : -1, x, z, 0)); }
    else for (let i = k0 - 1; i <= k0 + 1; i++) h = Math.min(h, this.valley(i, x, z, i === 0 ? a : 0));
    if (a > 0) h = this.alder(x, z, h, a);
    return h;
  }
  /** What people and glaciers did to the ground around the station. */
  private alder(x: number, z: number, h: number, a: number): number {
    const s = this.seed;
    // East: the station is cut into the foot of a hill. West: a wooded shoulder up to the lookout.
    const qx = x + fbm(x / 38, z / 38, s + 50, 3) * 13, qz = z + fbm(x / 38 + 9, z / 38, s + 57, 3) * 16;
    h += a * smooth(44, 68, qx - (qx - x) * 0.6) * (1 - smooth(18, 96, qz)) * smooth(-150, -40, qz) * (30 + fbm(x / 21, z / 21, s + 51, 3) * 8);
    h += a * smooth(-33, -104, qx) * smooth(-95, 25, qz) * (1 - smooth(95, 290, qz)) * (27 + fbm(x / 34, z / 34, s + 52, 3) * 8);
    // The yard and the ledge across from it are level.
    const yard = smooth(9.5, 12.5, x) * (1 - smooth(43, 46.5, x)) * smooth(-42, -36, z) * (1 - smooth(52, 66, z)); h = lerp(h, 119.8 + noise2(x / 6, z / 6, s + 53) * 0.05, yard);
    const ledge = smooth(-31, -26, x) * (1 - smooth(-12.5, -10, x)) * smooth(-24, -16, z) * (1 - smooth(10, 20, z)); h = lerp(h, 120 + noise2(x / 5, z / 5, s + 54) * 0.12, ledge);
    // The ford is shallow enough to wade.
    const ford = (1 - smooth(4, 9, Math.abs(z - 97))) * (1 - smooth(11, 17, Math.abs(x))); h = lerp(h, 107.45 + noise2(x / 2.2, z / 2.2, s + 55) * 0.28, ford);
    const t = this.trail(x, z); if (t.on > 0) h = lerp(h, t.y + noise2(x / 1.7, z / 1.7, s + 56) * 0.035, t.on * a);
    return h;
  }
  /** How much this place is trail (0 to 1), its height, and whether it is a made road. */
  trail(x: number, z: number): { on: number; y: number; core: number; road: boolean; /** From the middle, in half widths. */ off: number } {
    let best = 0, y = 0, core = 0, road = false, off = 9;
    if (x > -190 && x < 70 && z > -70 && z < 165) for (const t of TRAILS) for (let i = 1; i < t.pts.length; i++) {
      const p = t.pts[i - 1]!, q = t.pts[i]!, dx = q[0] - p[0], dz = q[2] - p[2], u = clamp(((x - p[0]) * dx + (z - p[2]) * dz) / (dx * dx + dz * dz), 0, 1);
      const ex = x - p[0] - dx * u, ez = z - p[2] - dz * u, d = Math.sqrt(ex * ex + ez * ez), on = 1 - smooth(t.w, t.w + (t.kind === "road" ? 9 : 4.5), d);
      if (on > best) { best = on; y = p[1] + (q[1] - p[1]) * u; core = 1 - smooth(t.w * 0.55, t.w + 0.5, d); road = t.kind === "road"; off = d / t.w; }
    }
    return { on: best, y, core, road, off };
  }
  slope(x: number, z: number, e = 1): number { const a = this.height(x + e, z) - this.height(x - e, z), b = this.height(x, z + e) - this.height(x, z - e); return Math.sqrt(a * a + b * b) / (2 * e); }

  biome(x: number, z: number, h = this.height(x, z)): Biome {
    if (h > 268 + noise2(x / 90, z / 90, this.seed + 61) * 26) return 1;
    return this.dry(x, z) > 0.5 ? 2 : 0;
  }
  /** Rain falls in the cedar valleys and misses the quarry country beyond them. 0 wet, 1 dry. */
  dry(x: number, z: number): number { return smooth(0.02, 0.3, noise2(x / 2900 + 0.37, z / 2900 + 0.21, this.seed + 71)) * smooth(700, 1500, Math.sqrt(x * x + z * z)); }
  carved(x: number, y: number, z: number): boolean { for (const c of this.carves) if (x > c.x0 && x < c.x1 && y > c.y0 && y < c.y1 && z > c.z0 && z < c.z1) return true; return false; }
}

const N = 33, SIZE = 32;
/** The ground as everybody stands on it: heights once per metre, joined by straight lines. Drawn from the same numbers. */
export class Ground {
  private tiles = new Map<number, Float32Array>(); private lastKey = NaN; private last!: Float32Array;
  constructor(readonly terrain: Terrain, private most = 900) {}
  tile(tx: number, tz: number): Float32Array {
    const key = (tx + 1048576) * 2097152 + (tz + 1048576); if (key === this.lastKey) return this.last;
    let t = this.tiles.get(key);
    if (!t) {
      t = new Float32Array(N * N); for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) t[j * N + i] = this.terrain.height(tx * SIZE + i, tz * SIZE + j);
      if (this.tiles.size >= this.most) this.tiles.delete(this.tiles.keys().next().value!);
    } else this.tiles.delete(key);
    this.tiles.set(key, t); this.lastKey = key; return (this.last = t);
  }
  get tileCount(): number { return this.tiles.size; }
  at(x: number, z: number): number {
    const tx = Math.floor(x / SIZE), tz = Math.floor(z / SIZE), t = this.tile(tx, tz), lx = x - tx * SIZE, lz = z - tz * SIZE, i = Math.min(SIZE - 1, Math.floor(lx)), j = Math.min(SIZE - 1, Math.floor(lz)), u = lx - i, v = lz - j, k = j * N + i;
    const a = t[k]!, b = t[k + 1]!, c = t[k + N]!, d = t[k + N + 1]!;
    return u + v < 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
  }
  normal(x: number, z: number, out: { x: number; y: number; z: number }): void {
    const e = 0.6, nx = this.at(x - e, z) - this.at(x + e, z), nz = this.at(x, z - e) - this.at(x, z + e), l = Math.sqrt(nx * nx + nz * nz + 4 * e * e); out.x = nx / l; out.y = (2 * e) / l; out.z = nz / l;
  }
}
