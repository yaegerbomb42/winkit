import type { Site } from "./alder.ts";
import { MAT, type Solid, type Space } from "./collide.ts";
import { kit, type Hole, type Kit } from "./kit.ts";
import { Rng } from "./rng.ts";
import { FIND, type Find, type FindKind, type Terrain } from "./terrain.ts";

/** Places worth walking to, away from Alder Reach. Where they stand is the terrain's business, because the ground is levelled for them; what stands there is written here. */
const HOLLOW = (): Site => ({ items: [], props: [], caches: [], lights: [] });
export const FIND_TEXT: Record<FindKind, string> = { hamlet: "Empty houses", mill: "Timber and a bench", quarry: "Stone, and a way up", relay: "High ground with a long view", yard: "Metal and fittings", camp: "Somebody slept here" };
type Maker = (k: Kit, r: Rng, y: number) => void;

/** A house whose people left. Some have lost a corner or the roof. */
function house(k: Kit, r: Rng, x: number, z: number, w: number, d: number, stuff: boolean): void {
  const look = r.next() < 0.6 ? "brick" : "plaster", x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, H = 2.9 + r.next() * 0.5, up = r.next() < 0.35, door = r.range(x0 + 1.2, x1 - 2.2), win = (a: number, b: number, y: number): Hole[] => { const n = Math.max(1, Math.floor((b - a) / 3.1)), s = (b - a) / n; return Array.from({ length: n }, (_, i): Hole => [a + s * (i + 0.5) - 0.55, a + s * (i + 0.5) + 0.55, y + 0.95, y + 2.2]).filter(() => r.next() < 0.85); };
  k.c("concrete", x0 - 0.15, -0.6, z0 - 0.15, x1 + 0.15, 0.14, z1 + 0.15); const F = 0.14, T = F + H, lost = r.next();
  k.wall(look, "x", z0, x0, x1, F, T, 0.28, win(x0 + 0.5, x1 - 0.5, F)); k.wall(look, "x", z1, x0, x1, F, T, 0.28, [[door, door + 1.05, F, F + 2.15], ...win(x0 + 0.4, x1 - 0.4, F).filter((h) => h[1] < door - 0.35 || h[0] > door + 1.4)]);
  k.wall(look, "z", x0, z0, z1, F, lost < 0.3 ? F + 1.2 + r.next() : T, 0.28, lost < 0.3 ? [] : win(z0 + 0.6, z1 - 0.6, F)); k.wall(look, "z", x1, z0, z1, F, T, 0.28, win(z0 + 0.6, z1 - 0.6, F)); if (w > 7) k.wall("plaster", "z", x + r.range(-1, 1), z0 + 0.14, z1 - 0.14, F, T, 0.14, [[z0 + d * 0.4, z0 + d * 0.4 + 0.95, F, F + 2.1]]);
  if (up && lost >= 0.3) { // Half an upper floor, with a stair up to it
    k.c("wood", x0 + 0.14, T, z0 + 0.14, x1 - 0.14, T + 0.16, z1 - 2.5); k.c("wood", x0 + 1.7, T, z1 - 2.5, x1 - 0.14, T + 0.16, z1 - 0.14); const st = k.slope("wood", x0 + 0.92, z1 - 0.3 - H * 1.15, T + 0.14, z1 - 0.3, F, 1.1, 0.12, 14); st.look = "wood"; k.wall(look, "x", z0, x0, x1, T, T + 2.5, 0.28, win(x0 + 0.5, x1 - 0.5, T)); k.wall(look, "z", x1, z0, z1, T, T + 2.5, 0.28, win(z0 + 0.6, z1 - 0.6, T)); k.wall(look, "x", z1, x0 + w * 0.45, x1, T, T + 1.2, 0.28);
  } else if (lost > 0.45) { const p = 0.52, half = d / 2 + 0.35, l = half / Math.cos(p); for (const s of [-1, 1]) k.b(lost > 0.72 ? "corrugated" : "wood", x, T + Math.tan(p) * half * 0.5 + 0.05, z + s * half * 0.5, w + 0.7, 0.09, l, 0, s * p); for (const e of [x0, x1]) for (let i = 0; i < 4; i++) { const a = (i / 4) * (d / 2), q = Math.tan(p) * (d / 2 - a - d / 16); k.c(look, e - 0.14, T, z - d / 2 + a, e + 0.14, T + Math.tan(p) * a + 0.16, z - d / 2 + a + d / 8); k.c(look, e - 0.14, T, z + a, e + 0.14, T + Math.max(0.1, q), z + a + d / 8); } }
  else { k.prop("rubble", x + 0.6, F, z - 0.4, r.range(0, 6)); k.hull(MAT.concrete, x + 0.4, F + 0.18, z - 0.8, 1.5, 0.36, 1.6, 0.4); k.b("wood", x - w * 0.2, F + 0.9, z, 0.18, 0.2, d * 0.9, r.range(-0.4, 0.4), 0.28); }
  if (stuff) { k.prop("shelf", x1 - 1.95, F, z0 + 0.5); k.hull(MAT.steel, x1 - 1.95, F + 1, z0 + 0.5, 3.4, 2, 0.6); k.prop("chair", x - 0.9, F, z + 0.4, r.range(0, 6)); }
}
const lay = (k: Kit, r: Rng, list: [string, number, number, number, number, number, number][]): void => { for (const [m, x, z, sx, sy, sz, yaw] of list) { const y = yaw + r.range(-0.12, 0.12); k.prop(m, x, 0, z, y); k.hull(m === "crate" || m === "spool" ? MAT.wood : MAT.steel, x, sy / 2, z, sx, sy, sz, y); } };
/** A mast, its stays left out of the way of feet. */
const pole = (k: Kit, m: "mast" | "pylon", x: number, z: number, yaw = 0): void => { k.prop(m, x, 0, z, yaw); k.hull(MAT.steel, x, m === "mast" ? 4.5 : 6.5, z, m === "mast" ? 0.2 : 1.1, m === "mast" ? 9 : 13, m === "mast" ? 0.2 : 1.1, yaw); };
/** A steel box to hide in, open at one end. */
const box20 = (k: Kit, x: number, z: number, yaw = 0): void => { const C = Math.cos(yaw), S = Math.sin(yaw), at = (a: number, b: number): [number, number] => [x + a * C + b * S, z - a * S + b * C]; k.prop("container", x, 0, z, yaw); for (const s of [-1, 1]) { const [u, v] = at(s * 1.17, 0); k.hull(MAT.steel, u, 1.3, v, 0.1, 2.6, 6.06, yaw); } const [u, v] = at(0, 2.98); k.hull(MAT.steel, u, 1.3, v, 2.3, 2.6, 0.1, yaw); k.hull(MAT.steel, x, 2.55, z, 2.4, 0.1, 6.06, yaw); k.hull(MAT.steel, x, 0.08, z, 2.3, 0.16, 6, yaw); };

const MAKE: Record<FindKind, Maker> = {
  hamlet: (k, r) => {
    const spots: [number, number, number, number][] = [[-12, -10, 9, 7], [3, -12, 7, 6], [15, -8, 8, 6.5], [-10, 9, 7.5, 6], [9, 10, 10, 7]]; spots.forEach(([x, z, w, d], i) => { if (i < 3 || r.next() < 0.7) house(k, r, x + r.range(-1, 1), z + r.range(-1, 1), w, d, r.next() < 0.7); });
    k.c("asphalt", -20, -0.4, -2.4, 21, 0.03, 2.4); for (const [a, b] of [[-19, -13], [-3, 2.5]] as const) k.c("brick", a, -0.4, 4.2, b, 1.05, 4.5); for (const x of [-5, 13]) k.c("brick", x, -0.4, -5, x + 3, 0.9, -4.7);
    lay(k, r, [["barrel", -4, -7.5, 0.52, 0.9, 0.52, 0], ["crate", 4.2, 5.4, 1.2, 1, 1, 0.4]]); k.cache("timber", -4.2, 0, 7.6, 0.3); k.cache("metal", 8.6, 0, -4.6, 1); k.cache("field", -9.4, 0.14, -10.1, 0.8); if (r.next() < 0.6) pole(k, "pylon", 20, 7, 0.4);
  },
  mill: (k, r) => {
    k.c("concrete", -13, -0.6, -7, 13, 0.12, 7); for (const x of [-12.4, -4.2, 4.2, 12.4]) for (const z of [-6.4, 6.4]) k.c("wood", x - 0.16, 0.12, z - 0.16, x + 0.16, 5.4, z + 0.16); for (const z of [-6.4, 6.4]) k.c("wood", -13, 5.4, z - 0.14, 13, 5.75, z + 0.14); for (const x of [-12.4, -4.2, 4.2, 12.4]) k.c("wood", x - 0.12, 5.2, -6.4, x + 0.12, 5.5, 6.4);
    const p = 0.38; for (let i = 0; i < 4; i++) for (const s of [-1, 1]) { if (r.next() < 0.18) continue; k.b("corrugated", -9.75 + i * 6.5, 5.8 + Math.tan(p) * 3.7, s * 3.7, 6.5, 0.07, 7.9, 0, s * p); } k.wall("wood", "x", -6.4, -12.4, 12.4, 0.12, 3.6, 0.1, [[-3, 0, 0.12, 2.4], [6, 8, 1.2, 2.4]]); k.wall("wood", "z", -12.4, -6.4, 6.4, 0.12, 5.2, 0.1, [[-1.4, 1.4, 0.12, 2.6]]);
    k.c("steelGreen", -2.6, 0.12, -1, 3.4, 0.98, 1); k.c("rust", -3.4, 0.98, -0.32, 9.6, 1.1, 0.32); for (const x of [5, 7, 9]) k.c("steel", x - 0.1, 0.12, -0.3, x + 0.1, 0.98, 0.3); // The saw bench and its roller bed
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4 - i; j++) k.b("wood", -21 + 0, 0.32 + i * 0.52, -4.4 + j * 0.62 + i * 0.31, 7.4, 0.5, 0.56, r.range(-0.015, 0.015), 0, 0); for (const [x, z] of [[17.5, -4], [17.8, 1.4]] as const) for (let i = 0; i < 6; i++) k.b("wood", x, 0.12 + i * 0.17, z, 4.2, 0.13, 1.3, r.range(-0.03, 0.03));
    lay(k, r, [["spool", 1, 10, 1.1, 1.2, 1.2, 0.5], ["barrel", -10.9, 5, 0.52, 0.9, 0.52, 0], ["barrel", -10.2, 5.3, 0.52, 0.9, 0.52, 1]]); k.prop("workbench", 11, 0.12, -5.2, 0); k.hull(MAT.wood, 11, 0.58, -5.2, 2.2, 0.92, 0.8); k.cache("timber", 9, 0.12, 4.4, 1.4); k.cache("timber", -8, 0.12, -4.6, 0.2); k.cache("parts", 5.6, 0.12, -5, 0.4); box20(k, -17, 9.5, 1.2);
  },
  quarry: (k, r) => {
    // A crusher: a hopper on legs, a belt up to it, and the bin below
    for (const x of [-3, 3]) for (const z of [-3, 3]) k.c("concrete", x - 0.45, -0.6, z - 0.45, x + 0.45, 6, z + 0.45); k.c("concrete", -3.9, 6, -3.9, 3.9, 6.4, 3.9); k.wall("concrete", "x", -3.7, -3.9, 3.9, 6.4, 9.6, 0.35, [[-1.2, 1.2, 7.2, 8.8]]); k.wall("concrete", "x", 3.7, -3.9, 3.9, 6.4, 9.6, 0.35, [[-0.9, 0.9, 6.4, 8.8]]); k.wall("concrete", "z", -3.7, -3.5, 3.5, 6.4, 9.6, 0.35, [[-1, 1, 7.3, 8.6]]); k.wall("concrete", "z", 3.7, -3.5, 3.5, 6.4, 9.6, 0.35, [[-1, 1, 7.3, 8.6]]); k.c("corrugated", -4.3, 9.6, -4.3, 4.3, 9.72, 4.3);
    k.slope("rust", 0, 3.7, 6.4, 19, 0.2, 1.5, 0.16); for (const x of [-0.78, 0.78]) k.slope("rust", x, 3.7, 6.75, 19, 0.55, 0.08, 0.4); for (const [z, h] of [[8.4, 4.4], [13.4, 2.4]] as const) for (const x of [-0.7, 0.7]) k.c("rust", x - 0.08, -0.4, z - 0.08, x + 0.08, h, z + 0.08);
    k.c("concrete", -18, -0.5, -12, -10, 0.12, -5); k.wall("brick", "x", -12, -18, -10, 0.12, 3, 0.28, [[-15.5, -13.5, 1.1, 2.2]]); k.wall("brick", "x", -5, -18, -10, 0.12, 3, 0.28, [[-14.6, -13.4, 0.12, 2.3]]); k.wall("brick", "z", -18, -12, -5, 0.12, 3, 0.28); k.wall("brick", "z", -10, -12, -5, 0.12, 3, 0.28, [[-9.5, -7.6, 1.1, 2.2]]); k.b("corrugated", -14, 3.3, -8.5, 8.8, 0.08, 8, 0, 0.09); k.prop("desk", -16.4, 0.12, -9, Math.PI / 2); k.hull(MAT.wood, -16.4, 0.5, -9, 0.8, 0.76, 1.6); k.prop("locker", -11, 0.12, -11.4); k.hull(MAT.steel, -11, 1.1, -11.4, 1.2, 1.9, 0.5);
    box20(k, 13, -9, 0.5); lay(k, r, [["barrel", 6, -5.6, 0.52, 0.9, 0.52, 0], ["barrel", 6.8, -5.2, 0.52, 0.9, 0.52, 2], ["crate", 9.4, 5, 1.2, 1, 1, 0.8]]); k.cache("aggregate", 2.4, 0, 0.4, 0.3); k.cache("aggregate", -6.5, 0, 6, 1); k.cache("metal", -12.4, 0.12, -7.4, 0.5); k.cache("parts", -1.6, 6.4, -1.8, 0.4);
  },
  relay: (k, r) => {
    k.c("concrete", -3.6, -0.8, -2.8, 3.6, 0.15, 2.8); k.wall("concrete", "x", -2.6, -3.4, 3.4, 0.15, 2.9, 0.3, [[-1, 1, 1.3, 2.2]]); k.wall("concrete", "x", 2.6, -3.4, 3.4, 0.15, 2.9, 0.3, [[1, 2.1, 0.15, 2.3]]); k.wall("concrete", "z", -3.4, -2.45, 2.45, 0.15, 2.9, 0.3, [[-0.8, 0.8, 1.3, 2.2]]); k.wall("concrete", "z", 3.4, -2.45, 2.45, 0.15, 2.9, 0.3); k.c("concrete", -3.9, 2.9, -3.1, 3.9, 3.15, 3.1);
    pole(k, "mast", -7, -3, r.range(0, 6)); pole(k, "mast", 6.4, 5.5, r.range(0, 6)); k.prop("panelRow", -0.6, 0.15, -1.95); k.hull(MAT.steel, -0.6, 1.2, -1.95, 5.4, 2.1, 0.9); k.prop("chair", 1.4, 0.15, 0.6, 2); lay(k, r, [["barrel", 4.6, -1.8, 0.52, 0.9, 0.52, 0], ["spool", -5, 5.4, 1.1, 1.2, 1.2, 1]]); for (const s of [-1, 1]) k.b("concrete", s * 7.5, 0.4, 9, 2.6, 0.95, 0.55, s * 0.3); k.cache("field", -2.6, 0.15, 1.9, 0.2); k.cache("parts", 2.7, 0.15, -0.9, 1.2);
  },
  yard: (k, r) => {
    k.c("concrete", -11, -0.6, -8, 9, 0.1, 8); for (const x of [-7.5, -1, 5.5]) { k.prop("transformer", x, 0.1, -4.4, r.next() < 0.5 ? 0 : Math.PI); k.hull(MAT.steel, x, 1.2, -4.4, 2.4, 2.2, 2.7); } for (const x of [-9, 0, 7]) pole(k, "pylon", x, 4.8, Math.PI / 2); k.wall("brick", "x", 12, 11, 18, 0.1, 3, 0.28, [[14, 15.1, 0.1, 2.2]]); k.c("concrete", 10.8, -0.6, 5.8, 18.2, 0.1, 12.2); k.wall("brick", "x", 6, 11, 18, 0.1, 3, 0.28, [[12, 14, 1, 2.1]]); k.wall("brick", "z", 11, 6, 12, 0.1, 3, 0.28); k.wall("brick", "z", 18, 6, 12, 0.1, 3, 0.28, [[8, 9.6, 1, 2.1]]); k.c("concrete", 10.6, 3, 5.6, 18.4, 3.2, 12.4);
    for (let i = 0; i < 6; i++) { if (r.next() < 0.25) continue; k.c("none", -11 + i * 3.4, 0.1, -9, -11 + i * 3.4 + 3.2, 1.2, -8.94); k.prop("railRun", -11 + i * 3.4, 0.1, -8.97, 0, 3.2); } box20(k, 15, -5, 1.45); lay(k, r, [["spool", -9.4, 1, 1.1, 1.2, 1.2, 0.4], ["spool", -9.2, 2.6, 1.1, 1.2, 1.2, 1.4], ["crate", 3, 1.2, 1.2, 1, 1, 0.2]]); k.prop("panelRow", 14.6, 0.1, 6.65); k.hull(MAT.steel, 14.6, 1.15, 6.65, 5.4, 2.1, 0.9); k.cache("metal", 2.4, 0.1, 6, 0.2); k.cache("metal", 15, 0.17, -4.8, 1.4); k.cache("parts", 17, 0.1, 10.8, 0.9);
  },
  camp: (k, r) => {
    box20(k, -5, -3, 0.35); box20(k, 4.4, -5, -0.7); k.c("wood", -2, 2.6, -8, 1.8, 2.7, -1); for (const [x, z] of [[-1.8, -1.2], [1.6, -1.2]] as const) k.c("wood", x - 0.08, 0, z - 0.08, x + 0.08, 2.6, z + 0.08); for (let i = 0; i < 7; i++) { const a = 0.5 + i * 0.52; k.b("wood", Math.cos(a) * 10, 0.7, Math.sin(a) * 9, 0.22, 1.7, 3.6, -a + Math.PI / 2 + Math.PI / 2, 0, r.range(-0.1, 0.1)); }
    lay(k, r, [["crate", 1.5, 2.6, 1.2, 1, 1, 0.5], ["crate", 0.2, 3.4, 1.2, 1, 1, 1.4], ["barrel", -2.2, 3, 0.52, 0.9, 0.52, 0], ["chair", -0.8, 1.6, 0.5, 0.9, 0.5, 2]]); k.prop("workbench", -0.2, 0, -4.2, 0); k.hull(MAT.wood, -0.2, 0.46, -4.2, 2.2, 0.92, 0.8); k.cache("field", -4.4, 0.17, -4, 0.3); k.cache("timber", 6.5, 0, 2.5, 1); k.cache("metal", 4.7, 0.17, -5, 0.2);
  },
};

/** Builds places as somebody comes near, the same on every machine, and takes them down far behind. */
export class Finds {
  readonly live = new Map<string, { f: Find; site: Site }>(); onRaise: (key: string, f: Find, site: Site) => void = () => {}; onFell: (key: string) => void = () => {}; private keep = new Set<string>();
  constructor(private space: Space, private t: Terrain) {}
  static build(f: Find): Site { const s = HOLLOW(), id = 1000 + (((f.i + 512) * 1024 + (f.j + 512)) * 8); MAKE[f.kind](kit(s, { x: f.x, y: f.y, z: f.z, yaw: f.yaw }, id), new Rng(f.seed), f.y); return s; }
  /** The place in square i, j, standing. */
  raise(i: number, j: number): { f: Find; site: Site } | null { const k = `${i},${j}`, h = this.live.get(k); if (h) return h; const f = this.t.find(i, j); if (!f) return null; const site = Finds.build(f), e = { f, site }; for (const it of site.items) this.space.add(it.s as Solid); this.live.set(k, e); this.onRaise(k, f, site); return e; }
  /** Call for everybody that is out there, then `sweep`. */
  wake(x: number, z: number, far = 260): void { const a = Math.floor((x - far) / FIND), b = Math.floor((x + far) / FIND), c = Math.floor((z - far) / FIND), d = Math.floor((z + far) / FIND); for (let j = c; j <= d; j++) for (let i = a; i <= b; i++) { this.keep.add(`${i},${j}`); this.raise(i, j); } }
  sweep(): void { for (const [k, e] of this.live) if (!this.keep.has(k)) { for (const it of e.site.items) this.space.remove(it.s as Solid); this.live.delete(k); this.onFell(k); } this.keep.clear(); }
  cache(id: number): Site["caches"][number] | undefined { if (id < 1000) return undefined; const n = Math.floor((id - 1000) / 8), i = Math.floor(n / 1024) - 512, j = (n % 1024) - 512; return this.live.get(`${i},${j}`)?.site.caches.find((c) => c.id === id); }
}
