import type { WorldPhysics } from "@winkit/shared";

/*
 * Finds ways around the ground floor, through doors, for computer opponents. The world is felt out with rays the
 * first time a place is needed and remembered, so nothing has to be prepared for a map.
 */
export interface Spot { x: number; z: number }

const CELL = 0.7, SHIN = 0.6, CHEST = 1.45, SHOULDER = 0.36, STRIDE = 2048;
/** Places looked at before settling for the nearest one found. Keeps the worst tick short. */
const MAX_VISITS = 900;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const key = (cx: number, cz: number) => (cx + STRIDE / 2) * STRIDE + cz + STRIDE / 2;
const spotOf = (k: number): Spot => ({ x: (Math.floor(k / STRIDE) - STRIDE / 2) * CELL, z: ((k % STRIDE) - STRIDE / 2) * CELL });

export class Nav {
  /** Whether each step between neighbouring cells is open. */
  private open = new Map<number, boolean>();
  constructor(private phys: WorldPhysics) {}

  /** Whether a body fits all the way along a straight line. */
  walkable(a: Spot, b: Spot): boolean {
    const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz); if (d < 0.01) return true;
    const ux = dx / d, uz = dz / d;
    return [0, SHOULDER, -SHOULDER].every((o) => [SHIN, CHEST].every((h) => this.phys.rayDistance(a.x - uz * o, h, a.z + ux * o, ux, 0, uz, d, true) < 0));
  }

  /** The corners to walk to in turn. When there is no way, or it is too far to see, leads to the closest place found. */
  path(from: Spot, to: Spot): Spot[] {
    if (this.walkable(from, to)) return [to];
    const start = key(Math.round(from.x / CELL), Math.round(from.z / CELL)), goal = key(Math.round(to.x / CELL), Math.round(to.z / CELL));
    const far = (k: number) => { const s = spotOf(k); return (Math.abs(s.x - to.x) + Math.abs(s.z - to.z)) / CELL; };
    const cost = new Map([[start, 0]]), back = new Map<number, number>(), done = new Set<number>(), heap = new Heap();
    heap.push(start, far(start)); let best = start, bestFar = far(start);
    while (heap.size && done.size < MAX_VISITS) {
      const k = heap.pop(); if (done.has(k)) continue; done.add(k);
      const f = far(k); if (f < bestFar) { best = k; bestFar = f; }
      if (k === goal) break;
      const c = cost.get(k)! + 1;
      SIDES.forEach(([sx, sz], side) => {
        const n = k + sx * STRIDE + sz; if (done.has(n) || c >= (cost.get(n) ?? Infinity) || !this.step(k, n, side)) return;
        cost.set(n, c); back.set(n, k); heap.push(n, c + far(n) * 1.2);
      });
    }
    const cells: Spot[] = []; for (let k: number | undefined = best; k !== undefined; k = back.get(k)) cells.unshift(spotOf(k));
    if (best === goal) cells.push(to);
    return this.straighten(from, cells);
  }
  private step(a: number, b: number, side: number): boolean {
    const id = (side % 2 ? b : a) * 2 + (side >> 1), known = this.open.get(id); if (known !== undefined) return known;
    const p = spotOf(a), q = spotOf(b), ok = this.walkable(p, q); this.open.set(id, ok); return ok;
  }
  /** Drops every cell that can be skipped by walking straight. */
  private straighten(from: Spot, cells: Spot[]): Spot[] {
    const out: Spot[] = []; let at = from, i = 0;
    while (i < cells.length) {
      let next = i; for (let j = i + 1; j < cells.length && j < i + 24; j++) if (this.walkable(at, cells[j]!)) next = j;
      at = cells[next]!; out.push(at); i = next + 1;
    }
    return out;
  }
}

class Heap {
  private items: [key: number, rank: number][] = [];
  get size() { return this.items.length; }
  push(k: number, rank: number) {
    const a = this.items; let i = a.length; a.push([k, rank]);
    while (i > 0) { const up = (i - 1) >> 1; if (a[up]![1] <= rank) break; a[i] = a[up]!; i = up; }
    a[i] = [k, rank];
  }
  pop(): number {
    const a = this.items, top = a[0]!, last = a.pop()!; if (!a.length) return top[0];
    let i = 0;
    for (;;) { let c = i * 2 + 1; if (c >= a.length) break; if (c + 1 < a.length && a[c + 1]![1] < a[c]![1]) c++; if (a[c]![1] >= last[1]) break; a[i] = a[c]!; i = c; }
    a[i] = last; return top[0];
  }
}
