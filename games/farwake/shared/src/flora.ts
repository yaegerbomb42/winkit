import { HALL } from "./alder.ts";
import { box, MAT, type Space } from "./collide.ts";
import { fbm, hash2, noise2, rand2, smooth } from "./rng.ts";
import { FIND, type Terrain } from "./terrain.ts";

/** Everything that grows, from numbers alone, the same on every machine. Only trunks and boulders are solid. */
export const FLORA = { spruce: 0, young: 1, alder: 2, birch: 3, snag: 4, rock: 5 } as const;
export const BLOCK = 32; const STEP = 4;
export interface Plant { x: number; y: number; z: number; kind: number; /** Size against the model. */ s: number; yaw: number; seed: number }
export const UNDER = { tuft: 0, fern: 1, rust: 2, heath: 3, lawn: 4 } as const;

const clearOf = (x: number, z: number, m: number): boolean => x > 8 - m && x < 48 + m && z > -44 - m && z < 62 + m || x > HALL.x1 && x < 74 && z > -22 && z < 4 || x > -34 && x < 12 && z > -26 && z < 22 || x > -72 && x < 30 && z > -62 && z < -38;
/** How much a place wants trees, before anybody has looked at the ground: 0 to 1. */
function wood(t: Terrain, x: number, z: number): number { return smooth(-0.16, 0.22, fbm(x / 120, z / 120, t.seed + 301, 3) + noise2(x / 23, z / 23, t.seed + 302) * 0.3); }
export function plantsIn(t: Terrain, bi: number, bj: number): Plant[] {
  const out: Plant[] = [], s = t.seed, n = BLOCK / STEP; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gi = bi * n + i, gj = bj * n + j, r = rand2(gi, gj, s + 311), x = (gi + 0.15 + rand2(gi, gj, s + 312) * 0.7) * STEP, z = (gj + 0.15 + rand2(gi, gj, s + 313) * 0.7) * STEP, w = wood(t, x, z), fd = t.find(Math.floor(x / FIND), Math.floor(z / FIND)), fr = fd ? Math.hypot(x - fd.x, z - fd.z) : 1e9, rocky = rand2(gi, gj, s + 314) < (fd?.kind === "quarry" && fr < fd.r + 30 ? 0.13 : 0.024); if (r > 0.1 + w * 0.62 && !rocky) continue;
    if (clearOf(x, z, 3) || Math.hypot(x + 45, z - 15.5) < 7) continue; const tr = t.trail(x, z); if (tr.on > 0.05) continue; if (fd && fr < fd.r * 0.94 && !(rocky && fd.kind === "quarry" && fr > fd.r * 0.8)) continue; const h = t.height(x, z), wl = t.water(x, z); if (h < wl + 0.7) continue; const sl = t.slope(x, z, 2), dry = t.dry(x, z), seed = hash2(gi, gj, s + 315); if (sl > 1.05) continue; const yaw = rand2(gi, gj, s + 316) * 6.283, q = rand2(gi, gj, s + 317);
    if (rocky) { if (sl < 0.75) out.push({ x, y: h, z, kind: FLORA.rock, s: 0.35 + q * q * 1.5, yaw, seed }); continue; }
    const line = 262 + noise2(x / 60, z / 60, s + 318) * 34, high = smooth(line - 70, line, h); if (high >= 1 || rand2(gi, gj, s + 319) < high * 0.8 + dry * 0.86) continue; const damp = wl > -1e8 || t.nearestRiver(x, z).d < 60, k = rand2(gi, gj, s + 320);
    let kind: number = k < 0.13 ? FLORA.young : k < 0.155 ? FLORA.snag : FLORA.spruce; if (damp && k > 0.42) kind = k > 0.62 ? FLORA.alder : FLORA.birch; else if (w < 0.45 && k > 0.72) kind = FLORA.birch; if (dry > 0.4 && k > 0.3) kind = FLORA.snag; out.push({ x, y: h - 0.08 - sl * 0.25, z, kind, s: (0.72 + q * 0.5) * (1 - high * 0.55), yaw, seed });
  }
  return out;
}
/** Low growth of one block: x, y, z, size, turn, rank for each, by kind. Only pictures need it. */
export function underIn(t: Terrain, at: (x: number, z: number) => number, bi: number, bj: number): Float32Array[] {
  const s = t.seed, lists: number[][] = [[], [], [], [], []], put = (k: number, x: number, z: number, size: number, r: number, r2: number): void => { const h = at(x, z); lists[k]!.push(x - bi * BLOCK, h, z - bj * BLOCK, size, r * 6.283, r2); }, step = 0.48, n = Math.round(BLOCK / step); // Squares of 4 m share the slow questions
  const N = 9, info: { grass: number; fern: number; heath: number }[] = []; let near = false; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const x = (bi * 8 + i) * 4, z = (bj * 8 + j) * 4, tr = t.trail(x, z), h = at(x, z), wl = t.water(x, z), sl = Math.hypot(at(x + 1, z) - at(x - 1, z), at(x, z + 1) - at(x, z - 1)) / 2, inside = x > 11 && x < 46 && z > -40 && z < 60 || x > HALL.x1 && x < 74 && z > -22 && z < 4, dry = t.dry(x, z), fd = t.find(Math.floor(x / FIND), Math.floor(z / FIND)), w = wood(t, x, z), ok = (near ||= tr.on > 0, inside) || (fd && Math.hypot(x - fd.x, z - fd.z) < fd.r * 0.62) ? 0 : (wl < -1e8 ? 1 : smooth(wl + 0.25, wl + 1.3, h)) * (1 - smooth(0.62, 0.95, sl)) * (1 - smooth(255, 300, h)); info.push({ grass: ok * (0.95 - w * 0.55) * (1 - dry * 0.6), fern: ok * w * (1 - dry) * 0.9, heath: ok * smooth(0.1, 0.5, noise2(x / 19, z / 19, s + 331)) * (1 - w * 0.5) }); }
  // What a place bears between its four corners, and how far feet and wheels have worn it: asked plant by plant, or the verge shows the squares
  const q = (lx: number, lz: number, k: "grass" | "fern" | "heath"): number => { const u = lx / 4, v = lz / 4, iu = Math.min(7, Math.floor(u)), iv = Math.min(7, Math.floor(v)), fu = u - iu, fv = v - iv, g = (p: number, o: number): number => info[(iv + o) * N + iu + p]![k]; return (g(0, 0) * (1 - fu) + g(1, 0) * fu) * (1 - fv) + (g(0, 1) * (1 - fu) + g(1, 1) * fu) * fv; };
  const verge = (x: number, z: number): { on: number; mid: number } => { if (!near) return { on: 1, mid: 0 }; const tr = t.trail(x, z), o = tr.off + (noise2(x / 0.9, z / 0.9, s + 346) * 0.5 + noise2(x / 3.3, z / 3.3, s + 347) * 0.5) * 0.34; return tr.on <= 0 ? { on: 1, mid: 0 } : { on: smooth(0.62, 1.02, o), mid: tr.road ? 1 - smooth(0.1, 0.3, Math.abs(o)) : 0 }; };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = rand2(bi * n + i, bj * n + j, s + 332), b = rand2(bi * n + i, bj * n + j, s + 333), c = rand2(bi * n + i, bj * n + j, s + 334), d = rand2(bi * n + i, bj * n + j, s + 335), lx = (i + a) * step, lz = (j + b) * step, x = bi * BLOCK + lx, z = bj * BLOCK + lz, clump = noise2(x / 3.1, z / 3.1, s + 336) * 0.5 + 0.5; if (x > -34 && x < 12 && z > -24 && z < 20 && Math.abs(x + 0.3) < 5.2) continue;
    const e = verge(x, z).on; if (e <= 0) continue;
    if (c < q(lx, lz, "grass") * e * (0.25 + clump * 0.9)) put(UNDER.tuft, x, z, 0.26 + d * d * 0.62 * (0.4 + clump), a, d); else if (c > 1 - q(lx, lz, "fern") * e * (clump > 0.52 ? 0.34 : 0.012)) put(noise2(x / 9, z / 9, s + 337) + d * 0.3 > 0.42 ? UNDER.rust : UNDER.fern, x, z, 0.4 + d * 0.42, a, d); else if (c > 1 - q(lx, lz, "heath") * e * 0.2) put(UNDER.heath, x, z, 0.3 + d * 0.28, b, d); }
  const m = Math.round(BLOCK / 0.32); for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { const a = rand2(bi * m + i, bj * m + j, s + 342), b = rand2(bi * m + i, bj * m + j, s + 343), c = rand2(bi * m + i, bj * m + j, s + 344), lx = (i + a) * 0.32, lz = (j + b) * 0.32, x = bi * BLOCK + lx, z = bj * BLOCK + lz, thick = noise2(x / 1.9, z / 1.9, s + 345) * 0.5 + 0.5; const e = verge(x, z), wear = Math.max(e.on, e.mid * 0.55); if (wear > 0 && c < (q(lx, lz, "grass") * 1.05 + q(lx, lz, "fern") * 0.6) * (0.35 + thick) * wear) put(UNDER.lawn, x, z, (0.2 + b * 0.1 + thick * 0.16) * (0.55 + 0.45 * e.on), a, b); }
  return lists.map((l) => new Float32Array(l));
}
/** Trunk radius of each kind at size 1. */
export const TRUNK = [0.24, 0.07, 0.17, 0.12, 0.19, 0.9];
/** Puts trunks into the world around whoever is there, nearest first and a few at a time, and never takes them out: they weigh little. */
export class Grove {
  private have = new Set<number>();
  constructor(private space: Space, private t: Terrain) {}
  wake(x: number, z: number, blocks = 3, most = 1): number {
    const ci = Math.floor(x / BLOCK), cj = Math.floor(z / BLOCK); let done = 0; for (let r = 0; r <= blocks && done < most; r++) for (let j = -r; j <= r && done < most; j++) for (let i = -r; i <= r && done < most; i++) { if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue; const k = (ci + i + 1048576) * 2097152 + (cj + j + 1048576); if (this.have.has(k)) continue; this.have.add(k); done++; for (const p of plantsIn(this.t, ci + i, cj + j)) { const w = TRUNK[p.kind]! * p.s; if (p.kind === FLORA.rock) this.space.add(box(p.x, p.y + w * 0.28, p.z, w * 1.7, w * 1.1, w * 1.45, MAT.rock, p.yaw)); else if (w > 0.06) this.space.add(box(p.x, p.y + 4, p.z, w * 1.7, 8.4, w * 1.7, MAT.wood, p.yaw)); } } return done;
  }
}
