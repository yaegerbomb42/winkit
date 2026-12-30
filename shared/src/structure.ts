import { KIND, LEVEL, onEdge, type Place } from "./building";

interface Standing { place: Place; /** Rests on the map itself. */ grounded: boolean; joints: readonly string[] }
const NONE: readonly number[] = [];

/** The edges by which a piece holds on to others: along X, along Z, or upright at a corner. */
function jointsOf({ kind, i, j, turn, h }: Place): string[] {
  const x = (a: number, b: number, y: number): string => `x${a},${b},${y}`, z = (a: number, b: number, y: number): string => `z${a},${b},${y}`, post = (a: number, b: number): string => `p${a},${b},${h}`;
  /** The edge of the cell on the side `t` quarter turns from north. */
  const side = (t: number, y: number): string => (t % 2 ? z(t === 3 ? i + 1 : i, j, y) : x(i, t === 2 ? j + 1 : j, y));
  if (onEdge(kind)) return [side(turn, h), ...(kind === KIND.half ? [] : [side(turn, h + LEVEL)]), post(i, j), turn ? post(i, j + 1) : post(i + 1, j)];
  if (kind === KIND.ramp) return [side((turn + 2) % 4, h), side(turn, h + LEVEL)];
  return [0, 1, 2, 3].map((t) => side(t, h));
}
/** Pieces of the same slot are in each other's way. */
const slotOf = (p: Place): string => (onEdge(p.kind) ? `e${p.turn}` : p.kind === KIND.floor ? "f" : "b");
const cellOf = (i: number, j: number): string => `${i},${j}`;

/** How the pieces of one match hang together. Knows nothing of the map, of solids or of people. */
export class Structure {
  private all = new Map<number, Standing>();
  private joints = new Map<string, readonly number[]>();
  private cells = new Map<string, readonly number[]>();

  get size(): number { return this.all.size; }
  at(id: number): Place | undefined { return this.all.get(id)?.place; }

  put(id: number, place: Place, grounded: boolean): void {
    this.drop(id); const joints = jointsOf(place), cell = cellOf(place.i, place.j); this.all.set(id, { place, grounded, joints });
    for (const k of joints) this.joints.set(k, [...(this.joints.get(k) ?? NONE), id]);
    this.cells.set(cell, [...(this.cells.get(cell) ?? NONE), id]);
  }
  /** Takes pieces away, and with them all that no longer has a way to the ground. Returns everything that is gone. */
  remove(ids: readonly number[]): number[] {
    const lost = ids.filter((id) => this.all.has(id)), beside = new Set(lost.flatMap((id) => this.neighbours(id))); for (const id of lost) this.drop(id);
    const safe = new Set<number>(), fallen: number[] = [];
    for (const id of beside) {
      if (safe.has(id) || !this.all.has(id)) continue; const group = this.group(id);
      if (group.some((q) => this.all.get(q)!.grounded)) for (const q of group) safe.add(q); else for (const q of group) { this.drop(q); fallen.push(q); }
    }
    return [...new Set(lost), ...fallen];
  }
  clear(): void { this.all.clear(); this.joints.clear(); this.cells.clear(); }

  /** Whether something of the same sort stands where this would go. */
  taken(p: Place): boolean {
    return (this.cells.get(cellOf(p.i, p.j)) ?? NONE).some((id) => { const q = this.all.get(id)!.place; return slotOf(q) === slotOf(p) && Math.abs(q.h - p.h) < LEVEL; });
  }
  /** The height nearest to the one asked for at which this would hold on to something, or null when there is nothing to hold on to. */
  touching(p: Place): number | null {
    let best: number | null = null; const tried = new Set<number>();
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const id of this.cells.get(cellOf(p.i + a, p.j + b)) ?? NONE) {
      const h = p.h + nearestStep(this.all.get(id)!.place.h - p.h); if (tried.has(h)) continue; tried.add(h);
      if ((best === null || Math.abs(h - p.h) < Math.abs(best - p.h)) && jointsOf({ ...p, h }).some((k) => this.joints.has(k))) best = h;
    }
    return best;
  }

  private neighbours(id: number): number[] { return this.all.get(id)!.joints.flatMap((k) => this.joints.get(k)!.filter((q) => q !== id)); }
  private group(from: number): number[] {
    const seen = new Set([from]); for (const id of seen) for (const q of this.neighbours(id)) seen.add(q); return [...seen]; // A set also visits what is added on the way
  }
  private drop(id: number): void {
    const s = this.all.get(id); if (!s) return; this.all.delete(id);
    const without = (map: Map<string, readonly number[]>, k: string): void => { const left = map.get(k)!.filter((q) => q !== id); if (left.length) map.set(k, left); else map.delete(k); };
    for (const k of s.joints) without(this.joints, k); without(this.cells, cellOf(s.place.i, s.place.j));
  }
}
/** The same height give or take whole levels, as near to nothing as it gets. */
const nearestStep = (d: number): number => d - Math.round(d / LEVEL) * LEVEL;
