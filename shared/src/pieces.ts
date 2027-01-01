import { materialIndex, type MapBox } from "./map/builder";
import { enters, solidOf, type Entry, type Solid } from "./solid";

/** One box of a piece. */
interface Part { piece: number; order: number; solid: Solid; material: number; move: boolean; shot: boolean; door: boolean; cells: readonly number[] }
export interface PieceHit { distance: number; nx: number; ny: number; nz: number; material: number; piece: number; solid: Solid; /** It is a door, and shut. */ door: boolean }

const CELL = 4;
/** Cells are numbered from far outside any map, so that no number is negative. */
const OFFSET = 2048, ROW = 4096;
const cellOf = (v: number): number => Math.floor(v / CELL) + OFFSET;
const NONE: readonly Part[] = [];

/**
 * What stands in one match and can come and go: the map itself never changes and is shared by all matches.
 * The engine would have to rebuild its search tree at every change, so these are kept in a grid of their own.
 */
export class Pieces {
  private parts = new Map<number, readonly Part[]>();
  private grid = new Map<number, readonly Part[]>();
  /** When something last changed in each cell, counted in changes. Cells with nothing in them are left out. */
  private stamps = new Map<number, number>(); private changes = 0;
  private entry: Entry = { t: 0, axis: 0, sign: 0 };

  get size(): number { return this.parts.size; }

  put(piece: number, boxes: readonly MapBox[]): void {
    this.remove(piece);
    const parts = boxes.map((b, order): Part => {
      const { ex, ez, ...solid } = solidOf(b), cells: number[] = [];
      for (let j = cellOf(b.z - ez); j <= cellOf(b.z + ez); j++) for (let i = cellOf(b.x - ex); i <= cellOf(b.x + ex); i++) cells.push(j * ROW + i);
      return { piece, order, solid, material: materialIndex(b.mat), move: b.move, shot: b.shot, door: b.shut === true, cells };
    });
    this.parts.set(piece, parts);
    // Always in the same order: which box pushes first decides where a body ends up, and both ends have to agree
    this.changes++; for (const p of parts) for (const c of p.cells) this.stamps.set(c, this.changes);
    for (const p of parts) for (const c of p.cells) this.grid.set(c, [...(this.grid.get(c) ?? NONE), p].sort((a, b) => a.piece - b.piece || a.order - b.order));
  }
  remove(piece: number): boolean {
    const parts = this.parts.get(piece); if (!parts) return false;
    this.changes++;
    for (const p of parts) {
      p.solid.gone = true;
      for (const c of p.cells) { const left = this.grid.get(c)!.filter((q) => q !== p); if (left.length) { this.grid.set(c, left); this.stamps.set(c, this.changes); } else { this.grid.delete(c); this.stamps.delete(c); } }
    }
    return this.parts.delete(piece);
  }
  clear(): void { for (const id of [...this.parts.keys()]) this.remove(id); }

  /** A number that is different after every change near a place, and 0 where nothing stands. */
  stampAt(x: number, z: number): number { return this.stamps.get(cellOf(z) * ROW + cellOf(x)) ?? 0; }

  /** Adds everything that stops people near a place to `near`, each once. */
  gather(x: number, z: number, y0: number, y1: number, r: number, stamp: number, near: Solid[]): void {
    for (let j = cellOf(z - r); j <= cellOf(z + r); j++) for (let i = cellOf(x - r); i <= cellOf(x + r); i++) for (const p of this.grid.get(j * ROW + i) ?? NONE) {
      const s = p.solid; if ((p.move || s.top) && s.stamp !== stamp && s.yMin < y1 && s.yMax > y0) { s.stamp = stamp; near.push(s); }
    }
  }

  /** The first piece along a line of length `max`. The direction has length 1. */
  cast(x: number, y: number, z: number, dx: number, dy: number, dz: number, max: number, movement: boolean): PieceHit | null {
    let i = cellOf(x), j = cellOf(z), best: Part | null = null, distance = max, axis = -1, sign = 0; const e = this.entry;
    const si = Math.sign(dx), sj = Math.sign(dz), edge = (at: number, step: number, from: number, d: number): number => (step === 0 ? Infinity : ((at - OFFSET + (step > 0 ? 1 : 0)) * CELL - from) / d);
    let ti = edge(i, si, x, dx), tj = edge(j, sj, z, dz);
    // From cell to cell in the order the line crosses them, until the next one lies behind what was found
    for (let reached = 0; reached <= distance;) {
      for (const p of this.grid.get(j * ROW + i) ?? NONE) {
        if (!(movement ? p.move : p.shot) || !enters(p.solid, x, y, z, dx, dy, dz, distance, 0, e) || (best && e.t >= distance)) continue;
        best = p; distance = e.t; axis = e.axis; sign = e.sign;
      }
      reached = Math.min(ti, tj);
      if (ti < tj) { i += si; ti = edge(i, si, x, dx); } else { j += sj; tj = edge(j, sj, z, dz); }
    }
    if (!best) return null;
    const m = best.solid.m, n = (k: number): number => (axis < 0 ? 0 : m[axis * 3 + k]! * sign);
    return { distance, nx: n(0), ny: n(1), nz: n(2), material: best.material, piece: best.piece, solid: best.solid, door: best.door };
  }
}
