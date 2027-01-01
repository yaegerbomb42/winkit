import { BENCHES, BREAKER, GATE, HOIST, SPAWN } from "./alder.ts";
import { boxesTouch, box, MAT, newHit, type Hit, type Solid, type Space } from "./collide.ts";
import { hash2 } from "./rng.ts";

/*
 * Stitch. Two points in, a list of prefabricated parts out. The page plans to show what would happen, the server plans
 * again from the same two points and decides. Parts hold on to the ground and to each other; `sag` says how hard.
 */
export const SHAPES = ["auto", "cover", "bridge", "ramp", "wall", "door", "floor", "roof", "post", "box", "bench", "cot", "fire"] as const;
export type Shape = (typeof SHAPES)[number];
export type Kind = "deck" | "cover" | "ramp" | "wall" | "door" | "floor" | "roof" | "post" | "box" | "bench" | "cot" | "fire";
export const KINDS: readonly Kind[] = ["deck", "cover", "ramp", "wall", "door", "floor", "roof", "post", "box", "bench", "cot", "fire"];
export const SHAPE_NAMES: Record<Shape, string> = { auto: "Read the ground", cover: "Cover", bridge: "Crossing", ramp: "Ramp", wall: "Wall", door: "Doorway", floor: "Floor", roof: "Roof", post: "Post", box: "Storage", bench: "Workbench", cot: "Shelter cot", fire: "Fire" };
export interface Cost { metal: number; timber: number; aggregate: number }
interface Spec { hp: number; mat: number; load: number; /** How firmly it holds to the next piece and to the ground. */ tie: number; foot: number; cost: Cost }
const spec = (hp: number, mat: number, load: number, tie: number, foot: number, metal: number, timber: number, aggregate: number): Spec => ({ hp, mat, load, tie, foot, cost: { metal, timber, aggregate } });
export const SPEC: Record<Kind, Spec> = {
  deck: spec(170, MAT.steel, 1, 1, 1, 4, 2, 0), cover: spec(260, MAT.steel, 0.5, 2, 8, 3, 1, 3), ramp: spec(190, MAT.steel, 1, 1, 1.2, 4, 3, 0), wall: spec(300, MAT.wood, 0.7, 3, 8, 3, 5, 2), door: spec(240, MAT.wood, 0.6, 3, 8, 4, 4, 1),
  floor: spec(240, MAT.wood, 1.1, 1.4, 6, 2, 5, 0), roof: spec(160, MAT.steel, 0.7, 1.4, 2, 5, 2, 0), post: spec(320, MAT.steel, 0.2, 7, 12, 4, 0, 4), box: spec(180, MAT.wood, 0.3, 1, 8, 2, 6, 0), bench: spec(220, MAT.wood, 0.4, 1, 8, 8, 8, 2), cot: spec(120, MAT.cloth, 0.2, 1, 8, 2, 5, 0), fire: spec(140, MAT.rock, 0.2, 1, 8, 0, 6, 4),
};
export const SAG_LIMIT = 5.6, WIDE = 1.7, TILE = 2.4, TALL = 2.7, LOW = 1.25, CELL_LIMIT = 260, OWNER_LIMIT = 700;

export interface Plan0 { kind: Kind; x: number; y: number; z: number; yaw: number; pitch: number; /** Length along the line, height or thickness, and depth. */ sx: number; sy: number; sz: number }
export interface Part extends Plan0 { id: number; hp: number; max: number; owner: string; name: string; at: number; /** Structure it belongs to. */ group: number; /** A door that stands open, a fire that burns. */ open?: boolean; /** When a fire goes out. */ until?: number; bond: number }
export interface Anchor { x: number; y: number; z: number; nx: number; ny: number; nz: number; part: number }
export interface Plan { shape: Shape; parts: Plan0[]; cost: Cost; ok: boolean; why: string; /** Worst strain, 1 at the limit. */ strain: number; feet: [number, number, number][] }

export function solidsOf(p: Plan0 & { id?: number; open?: boolean }, into: Solid[] = []): Solid[] {
  const id = p.id ?? 0, m = SPEC[p.kind].mat as Solid["mat"], c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  if (p.kind === "door") {
    const side = (p.sx - 1.1) / 2, at = (u: number, y: number, w: number, h: number): void => { into.push(box(p.x + c * u, y, p.z - s * u, w, h, p.sz, m, p.yaw, 0, 0, id)); }, base = p.y - p.sy / 2;
    at(-(1.1 + side) / 2, p.y, side, p.sy); at((1.1 + side) / 2, p.y, side, p.sy); at(0, base + 2.15 + (p.sy - 2.15) / 2, 1.1, p.sy - 2.15);
    if (p.open) into.push(box(p.x + c * -0.52 + s * 0.52, base + 1.07, p.z - s * -0.52 + c * 0.52, 0.06, 2.1, 1.02, m, p.yaw, 0, 0, id)); else at(0, base + 1.07, 1.08, 2.13);
  } else into.push(box(p.x, p.y, p.z, p.sx, p.sy, p.sz, m, p.yaw, 0, p.pitch, id));
  return into;
}

const H: Hit = newHit(), near: Solid[] = [];
/** Puts a point where the hand most likely meant it: on the lip of a ledge, the end of a part, or where it is. */
export function settle(space: Space, h: Hit): Anchor {
  const a: Anchor = { x: h.x, y: h.y, z: h.z, nx: h.nx, ny: h.ny, nz: h.nz, part: h.solid?.part ?? 0 };
  if (h.ny < 0.6 && h.ny > -0.5) { // A shot at the face of a wall means its top edge, when that is near
    const x = h.x - h.nx * 0.18, z = h.z - h.nz * 0.18; if (space.support(x, z, h.y + 1.15, h.y - 0.05, H) && H.ny > 0.7) { a.x = x; a.y = H.y; a.z = z; a.nx = H.nx; a.ny = H.ny; a.nz = H.nz; a.part = H.solid?.part ?? a.part; }
  }
  if (a.part && h.solid && a.ny > 0.7) { // Ends and middles of parts are sockets
    const s = h.solid, m = s.m, ax = m ? m[0]! : 1, ay = m ? m[1]! : 0, az = m ? m[2]! : 0, u = (a.x - s.x) * ax + (a.y - s.y) * ay + (a.z - s.z) * az;
    for (const e of [-s.hx, 0, s.hx]) if (Math.abs(u - e) < 0.55) { a.x = s.x + ax * e; a.z = s.z + az * e; a.y = s.y + ay * e + s.hy; break; }
  }
  return a;
}

const flat = (space: Space, x: number, z: number, y: number, up = 0.35, down = 0.35): number => (space.support(x, z, y + up, y - down, H) && H.ny > 0.6 ? H.y : NaN);
/** From p toward q, the last place that still has floor under it. */
function lip(space: Space, p: Anchor, q: Anchor, most: number): { x: number; y: number; z: number; d: number } {
  const dx = q.x - p.x, dz = q.z - p.z, l = Math.hypot(dx, dz) || 1; let y = p.y, d = 0;
  for (let t = 0.2; t <= most; t += 0.2) { const g = flat(space, p.x + (dx / l) * t, p.z + (dz / l) * t, y); if (Number.isNaN(g)) break; y = g; d = t; }
  return { x: p.x + (dx / l) * d, y, z: p.z + (dz / l) * d, d };
}

export function plan(space: Space, a: Anchor, b: Anchor, want: Shape, facing: number, reach: number, thrift: number, build: Build): Plan {
  const parts: Plan0[] = [], out: Plan = { shape: want, parts, cost: { metal: 0, timber: 0, aggregate: 0 }, ok: false, why: "", strain: 0, feet: [] }, no = (why: string): Plan => { out.why ||= why; return out; };
  const dx = b.x - a.x, dz = b.z - a.z, run = Math.hypot(dx, dz), dy = b.y - a.y; let shape = want;
  const single = want === "post" || want === "box" || want === "bench" || want === "cot" || want === "door" || want === "fire";
  if (!single && run < 0.5) return no("Drag to a second point");
  if (run > reach * 1.25) return no("Too far for this head");
  const la = lip(space, a, b, run), lb = lip(space, b, a, run), joined = la.d > run - 0.7 && Math.abs(la.y - b.y) < 0.7;
  if (want === "auto") shape = joined ? "cover" : Math.abs(dy) > run * 0.2 && Math.abs(dy) > 0.7 ? "ramp" : "bridge";
  out.shape = shape; const yawAlong = (x: number, z: number): number => Math.atan2(-z, x);
  if (shape === "bridge" || shape === "ramp") {
    if (joined && Math.abs(dy) < 0.5) return no("No gap here");
    // Whoever is lower keeps the point they chose; the upper end starts at the lip
    const low = dy > 0 ? a : b, high = dy > 0 ? lb : la, p = shape === "ramp" ? { x: low.x, y: low.y, z: low.z } : la, q = shape === "ramp" ? high : lb;
    let ux = q.x - p.x, uz = q.z - p.z; const l0 = Math.hypot(ux, uz); if (l0 < 0.6) return no("Too steep"); ux /= l0; uz /= l0;
    const lapP = shape === "ramp" ? 0 : 0.35, lapQ = 0.35, py = p.y + (shape === "ramp" ? 0 : 0.02), qy = q.y + 0.02, rise = Math.atan2(qy - py, l0); if (Math.abs(rise) > 0.86) return no("Too steep");
    const x0 = p.x - ux * lapP, z0 = p.z - uz * lapP, len = (l0 + lapP + lapQ) / Math.cos(rise), n = Math.max(1, Math.ceil(len / 2.3)), seg = len / n; if (n > 8) return no("Too long. Set a post on the way");
    for (let i = 0; i < n; i++) { const t = (i + 0.5) * seg; parts.push({ kind: shape === "ramp" ? "ramp" : "deck", x: x0 + ux * Math.cos(rise) * t, y: py - lapP * Math.tan(rise) + Math.sin(rise) * t + 0.06 / Math.cos(rise), z: z0 + uz * Math.cos(rise) * t, yaw: yawAlong(ux, uz), pitch: rise, sx: seg - 0.015, sy: 0.12, sz: WIDE }); }
  } else if (shape === "cover" || shape === "wall") {
    const n = Math.max(1, Math.round(run / TILE)), seg = run / n, tall = shape === "wall" ? TALL : LOW, yaw = yawAlong(dx, dz);
    for (let i = 0; i < n; i++) {
      let lo = Infinity, hi = -Infinity; for (const u of [0.06, 0.5, 0.94]) { const t = (i + u) / n, g = flat(space, a.x + dx * t, a.z + dz * t, a.y + dy * t, 1.1, 1.6); if (Number.isNaN(g)) continue; lo = Math.min(lo, g); hi = Math.max(hi, g); }
      if (lo === Infinity || hi - lo > 1.3) return no("No footing along this line"); const y0 = hi - lo > 0.06 ? lo - 0.08 : lo + 0.005; parts.push({ kind: shape, x: a.x + dx * ((i + 0.5) / n), y: (y0 + hi + tall) / 2, z: a.z + dz * ((i + 0.5) / n), yaw, pitch: 0, sx: seg - 0.01, sy: hi + tall - y0, sz: 0.14 });
    }
  } else if (shape === "floor" || shape === "roof") {
    const n = Math.max(1, Math.round(run / TILE)), yaw = yawAlong(dx, dz), slope = shape === "roof" ? Math.atan2(dy, run) : 0, y = shape === "roof" ? a.y : Math.max(a.y, b.y); if (n > 5) return no("Too long. Set a post on the way"); if (Math.abs(slope) > 0.7) return no("Too steep");
    for (let i = 0; i < n; i++) { const t = (i + 0.5) * TILE; parts.push({ kind: shape, x: a.x + (dx / run) * t * Math.cos(slope), y: y + 0.075 + Math.sin(slope) * t, z: a.z + (dz / run) * t * Math.cos(slope), yaw, pitch: slope, sx: TILE - 0.01, sy: 0.14, sz: TILE - 0.01 }); }
  } else if (shape === "post") {
    const p = a.part ? build.parts.get(a.part) : undefined, x = p ? p.x : a.x, z = p ? p.z : a.z, top = p && (p.kind === "deck" || p.kind === "floor" || p.kind === "roof" || p.kind === "ramp") ? p.y - p.sy / 2 / Math.cos(p.pitch) - 0.005 : a.y + TALL, from = p ? top - 0.05 : a.y + 0.3;
    if (!space.support(x, z, from, from - 9, H)) return no("The ground is too far below"); const h = top - H.y; if (h < 0.3) return no("No room for a post"); parts.push({ kind: "post", x, y: H.y + h / 2 - 0.02, z, yaw: facing, pitch: 0, sx: 0.26, sy: h + 0.03, sz: 0.26 });
  } else {
    if (a.ny < 0.8) return no("Needs level ground"); const size: Record<string, [number, number, number]> = { box: [1.15, 0.78, 0.72], bench: [2.1, 0.92, 0.78], cot: [2, 0.42, 0.85], fire: [1, 0.24, 1], door: [TILE - 0.01, TALL, 0.14] }, [sx, sy, sz] = size[shape]!; parts.push({ kind: shape as Kind, x: a.x, y: a.y + sy / 2 + 0.01, z: a.z, yaw: facing, pitch: 0, sx, sy, sz });
  }
  for (const p of parts) { const k = SPEC[p.kind].cost, big = p.kind === "post" ? Math.max(0.5, p.sy / 3) : p.sx / (p.kind === "box" || p.kind === "bench" || p.kind === "cot" || p.kind === "fire" ? p.sx : 2.3); out.cost.metal += k.metal * big * thrift; out.cost.timber += k.timber * big * thrift; out.cost.aggregate += k.aggregate * big * thrift; }
  out.cost = { metal: Math.ceil(out.cost.metal - 0.01), timber: Math.ceil(out.cost.timber - 0.01), aggregate: Math.ceil(out.cost.aggregate - 0.01) };
  const block = blocked(space, parts); if (block) return no(block);
  const fresh = parts.map((p, i) => ({ ...p, id: -1 - i, hp: 1, max: 1, owner: "", name: "", at: 0, group: 0, bond: 1 })), t = build.tryOn(space, fresh); out.strain = t.strain; out.feet = t.feet;
  if (!t.held) return no("Nothing holds this up"); if (t.strain > 1) return no("Too weak. Shorten it or set a post"); out.ok = true; return out;
}

/** Why these parts may not stand there, or an empty string. */
function blocked(space: Space, parts: Plan0[]): string {
  for (const p of parts) {
    if (Math.hypot(p.x - SPAWN.x, p.z - SPAWN.z) < 6) return "Kept clear for arrivals";
    for (const [q, r] of [[HOIST, 1.7], [BREAKER, 1.7], [GATE, 2.2], [BENCHES[0], 1.9], [BENCHES[1], 1.9]] as const) if (Math.hypot(p.x - q.x, p.z - q.z) < r + p.sx * 0.3 && Math.abs(p.y - q.y) < 3) return "Kept clear for everybody";
    const flatOnes = p.kind === "deck" || p.kind === "ramp" || p.kind === "roof" || p.kind === "floor";
    if (p.kind === "fire" && space.ground.terrain.water(p.x, p.z) > p.y - p.sy / 2) return "Too wet for a fire";
    for (const s of solidsOf(p)) {
      const e = flatOnes ? 0.05 : 0.1, t: Solid = { ...s, hx: s.hx - (p.kind === "ramp" ? 0.68 : flatOnes ? 0.45 : 0.12), hy: Math.max(0.01, s.hy - e), hz: Math.max(0.01, s.hz - (flatOnes ? 0.12 : 0.05)) };
      for (const o of space.near(p.x, p.z, p.sx / 2 + 0.6, near)) if (boxesTouch(t, o)) { if (p.kind === "post" && o.part) continue; return o.part ? "Something is built here" : "In the way"; }
      const g = space.ground.at(p.x, p.z); if (!space.ground.terrain.carved(p.x, p.y, p.z) && g > p.y + (flatOnes ? 0.45 : p.sy / 2)) return "Under the ground";
    }
  }
  return "";
}

const touch = (a: Solid[], b: Solid[], by: number): boolean => a.some((s) => b.some((o) => boxesTouch({ ...s, hx: s.hx + by, hy: s.hy + by, hz: s.hz + by }, o)));
interface Node { p: Part; solids: Solid[]; foot: number; links: Set<number>; sag: number }

/** Everything that players have put up, and what holds what. */
export class Build {
  readonly parts = new Map<number, Part>(); private nodes = new Map<number, Node>(); readonly perCell = new Map<number, number>(); readonly perOwner = new Map<string, number>();
  constructor(private space: Space) {}
  static cell(x: number, z: number): number { return hash2(Math.floor(x / 64), Math.floor(z / 64), 77); }
  /** How firmly a part stands on something nobody built. */
  private foot(space: Space, p: Plan0, solids: Solid[], feet?: [number, number, number][]): number {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw), k = SPEC[p.kind].foot; let n = 0, y0 = p.y - (p.pitch ? 0 : p.sy / 2);
    for (const u of [-0.47, 0, 0.47]) for (const v of p.sz > 1 ? [-0.4, 0.4] : [0]) { const x = p.x + c * u * p.sx * Math.cos(p.pitch) + s * v * p.sz, z = p.z - s * u * p.sx * Math.cos(p.pitch) + c * v * p.sz; y0 = p.y + Math.sin(p.pitch) * u * p.sx - p.sy / 2; if (space.support(x, z, y0 + 0.24, y0 - 0.24, H) && !H.solid?.part) { n++; feet?.push([x, H.y, z]); } }
    if (n) return k * Math.min(1, n / 2);
    const own = solids.map((o) => ({ ...o, hx: o.hx + 0.07, hy: o.hy + 0.07, hz: o.hz + 0.07 })); return space.near(p.x, p.z, p.sx / 2 + 0.4, near).some((o) => !o.part && own.some((q) => boxesTouch(q, o))) ? k * 0.8 : 0;
  }
  private neighbours(p: Plan0, solids: Solid[]): number[] { const ids = new Set<number>(); for (const o of this.space.near(p.x, p.z, p.sx / 2 + 0.6, near)) if (o.part && !ids.has(o.part) && touch(solids, [o], 0.08)) ids.add(o.part); return [...ids]; }
  /** Judges parts that are not there yet, together with what they would lean on. */
  tryOn(space: Space, fresh: Part[]): { held: boolean; strain: number; feet: [number, number, number][] } {
    const feet: [number, number, number][] = [], add: Node[] = fresh.map((p) => { const solids = solidsOf(p); return { p, solids, foot: this.foot(space, p, solids, feet), links: new Set<number>(this.neighbours(p, solids)), sag: 0 }; });
    for (let i = 0; i < add.length; i++) for (let j = i + 1; j < add.length; j++) if (touch(add[i]!.solids, add[j]!.solids, 0.06)) { add[i]!.links.add(add[j]!.p.id); add[j]!.links.add(add[i]!.p.id); }
    const all = new Map<number, Node>(add.map((n) => [n.p.id, n])), queue = add.flatMap((n) => [...n.links]).filter((id) => id > 0);
    while (queue.length && all.size < 400) { const id = queue.pop()!; if (all.has(id)) continue; const n = this.nodes.get(id); if (!n) continue; all.set(id, { ...n, links: new Set(n.links) }); queue.push(...n.links); }
    for (const n of add) for (const id of n.links) all.get(id)?.links.add(n.p.id);
    solve(all); let strain = 0, held = true; for (const n of all.values()) { if (!Number.isFinite(n.sag)) { if (n.p.id < 0) held = false; continue; } strain = Math.max(strain, n.sag / limitOf(n.p)); } return { held, strain, feet };
  }
  add(p: Part): Part {
    const solids = solidsOf(p), n: Node = { p, solids, foot: this.foot(this.space, p, solids), links: new Set(this.neighbours(p, solids)), sag: 0 };
    for (const id of n.links) this.nodes.get(id)?.links.add(p.id); for (const s of solids) this.space.add(s); this.nodes.set(p.id, n); this.parts.set(p.id, p);
    const c = Build.cell(p.x, p.z); this.perCell.set(c, (this.perCell.get(c) ?? 0) + 1); this.perOwner.set(p.owner, (this.perOwner.get(p.owner) ?? 0) + 1); return p;
  }
  remove(id: number): Part | null {
    const n = this.nodes.get(id); if (!n) return null; for (const s of n.solids) this.space.remove(s); for (const o of n.links) this.nodes.get(o)?.links.delete(id); this.nodes.delete(id); this.parts.delete(id);
    const c = Build.cell(n.p.x, n.p.z); this.perCell.set(c, (this.perCell.get(c) ?? 1) - 1); this.perOwner.set(n.p.owner, (this.perOwner.get(n.p.owner) ?? 1) - 1); return n.p;
  }
  /** Opens or shuts the leaf of a doorway. */
  swing(id: number, open: boolean): void { const n = this.nodes.get(id); if (!n || n.p.kind !== "door") return; for (const s of n.solids) this.space.remove(s); n.p.open = open; n.solids = solidsOf(n.p); for (const s of n.solids) this.space.add(s); }
  linksOf(id: number): number[] { return [...(this.nodes.get(id)?.links ?? [])]; }
  /** Everything that hangs together with these parts. */
  joined(from: number[], most = 400): Map<number, Node> { const all = new Map<number, Node>(), q = [...from]; while (q.length && all.size < most) { const id = q.pop()!, n = this.nodes.get(id); if (!n || all.has(id)) continue; all.set(id, n); q.push(...n.links); } return all; }
  strain(id: number): number { const all = this.joined([id]); solve(all); const n = all.get(id); return n ? n.sag / limitOf(n.p) : 0; }
  /** What can no longer stand after its neighbours went, worst first. The caller removes them. */
  falling(from: number[]): number[] {
    const gone: number[] = [], all = new Map([...this.joined(from)].map(([k, n]) => [k, { ...n, links: new Set(n.links) }]));
    for (let guard = 0; guard < 60; guard++) {
      solve(all); let worst: Node | null = null, w = 1; const drop: number[] = []; for (const n of all.values()) { if (!Number.isFinite(n.sag)) drop.push(n.p.id); else { const v = n.sag / limitOf(n.p); if (v > w) { w = v; worst = n; } } }
      if (!drop.length && worst) drop.push(worst.p.id); if (!drop.length) break;
      for (const id of drop) { for (const o of all.get(id)!.links) all.get(o)?.links.delete(id); all.delete(id); gone.push(id); }
    }
    return gone;
  }
}
const limitOf = (p: Part): number => SAG_LIMIT * (0.86 + 0.14 * p.bond);
/** Settles the sag of parts that hold on to each other: every part passes its load on to what it touches, down to the ground. */
function solve(all: Map<number, Node>): void {
  const held = new Set<number>(), q: number[] = []; for (const n of all.values()) { n.sag = 0; if (n.foot > 0) { held.add(n.p.id); q.push(n.p.id); } }
  while (q.length) for (const o of all.get(q.pop()!)!.links) if (all.has(o) && !held.has(o)) { held.add(o); q.push(o); }
  const list = [...all.values()].filter((n) => held.has(n.p.id)); for (const n of all.values()) if (!held.has(n.p.id)) n.sag = Infinity;
  for (let i = 0; i < 160; i++) {
    let most = 0;
    for (const n of list) { let k = n.foot, f = SPEC[n.p.kind].load; for (const id of n.links) { const o = all.get(id); if (!o) continue; const t = Math.max(SPEC[n.p.kind].tie, SPEC[o.p.kind].tie); k += t; f += t * o.sag; } const s = f / k; most = Math.max(most, Math.abs(s - n.sag)); n.sag = s; }
    if (most < 0.004) break;
  }
}
export const costText = (c: Cost): string => [c.metal && `${c.metal} metal`, c.timber && `${c.timber} timber`, c.aggregate && `${c.aggregate} aggregate`].filter(Boolean).join(", ");
