// SpatialGrid.ts — tiny uniform-grid broadphase for the engine hot paths.
//
// The sim is already ~100x under the frame budget at live enemy counts, so
// this exists for latent scaling, not for a live fire: it turns the
// O(B x substeps x E) bullet sweep, the O(E^2) enemy separation, and the
// per-substep platform re-scans into cell lookups. Two invariants keep it
// behavior-identical to the brute-force scans it replaces:
//
//  * Query results are NOT ordered: callers sort the returned indices
//    ascending (and dedupe) before touching game state, so pair/impact
//    order — and therefore floating-point accumulation order — matches the
//    original nested loops exactly.
//  * The grid is rebuilt every tick from live positions (platforms move,
//    enemies move), never incrementally maintained, so there is no stale
//    cell to desync from the arrays it indexes.

/** Uniform grid over integer item indices. Items are rects; queries are rects. */
export class SpatialGrid {
  private cells = new Map<number, number[]>();
  /** Cell arrays recycled across rebuilds so a tick never allocates cells. */
  private freeCells: number[][] = [];
  private readonly cellSize: number;

  constructor(cellSize = 64) {
    this.cellSize = cellSize;
  }

  clear(): void {
    for (const cell of this.cells.values()) {
      cell.length = 0;
      this.freeCells.push(cell);
    }
    this.cells.clear();
  }

  /** Insert item `index` covering rect (x, y, w, h). */
  insert(index: number, x: number, y: number, w: number, h: number): void {
    const cs = this.cellSize;
    const x0 = Math.floor(x / cs);
    const x1 = Math.floor((x + w) / cs);
    const y0 = Math.floor(y / cs);
    const y1 = Math.floor((y + h) / cs);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const key = (cx + 512) * 4096 + (cy + 512);
        let cell = this.cells.get(key);
        if (!cell) {
          cell = this.freeCells.pop() ?? [];
          this.cells.set(key, cell);
        }
        cell.push(index);
      }
    }
  }

  /**
   * Append every item index whose cell overlaps rect (x, y, w, h) into
   * `out`. An index may appear more than once (rect spanning several cells
   * re-adds an item that spans them too); callers sort + dedupe.
   * Stops early once `out` reaches `limit` and returns false in that case,
   * so a dense cluster never pays to enumerate a candidate list the caller
   * is about to discard in favor of the brute-force scan.
   */
  query(x: number, y: number, w: number, h: number, out: number[], limit = Infinity): boolean {
    const cs = this.cellSize;
    const x0 = Math.floor(x / cs);
    const x1 = Math.floor((x + w) / cs);
    const y0 = Math.floor(y / cs);
    const y1 = Math.floor((y + h) / cs);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const cell = this.cells.get((cx + 512) * 4096 + (cy + 512));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          out.push(cell[i]);
          if (out.length >= limit) return false;
        }
      }
    }
    return true;
  }
}

/**
 * Sort ascending and drop duplicates in place; returns the same array.
 * Hand-rolled insertion sort for the small candidate lists the broadphase
 * produces: Array.sort's comparator-call overhead dominates at that size,
 * and the per-enemy/per-substep sorts were the single hottest cost in the
 * grid paths. Large lists fall back to the native sort.
 */
export function sortUnique(out: number[]): number[] {
  const n = out.length;
  if (n <= 1) return out;
  if (n <= 32) {
    for (let i = 1; i < n; i++) {
      const v = out[i];
      let j = i - 1;
      while (j >= 0 && out[j] > v) {
        out[j + 1] = out[j];
        j--;
      }
      out[j + 1] = v;
    }
  } else {
    out.sort((a, b) => a - b);
  }
  let w = 0;
  for (let r = 0; r < n; r++) {
    if (r === 0 || out[r] !== out[r - 1]) out[w++] = out[r];
  }
  out.length = w;
  return out;
}
