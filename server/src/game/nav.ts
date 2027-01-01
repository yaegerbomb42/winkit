import { crossesGap, type WorldPhysics } from "@winkit/shared";

/*
 * Finds ways around the ground floor, through doors, for computer opponents. The world is felt out with rays the
 * first time a place is needed and remembered, so nothing has to be prepared for a map. All matches share what is
 * known of the map; what people put up in one match is asked for anew whenever something near a step has changed.
 */
export interface Spot { x: number; z: number }
/** A route that was asked for. `way` is null until it is worked out; set `wanted` to false to give it up. */
export interface Plan { way: Spot[] | null; wanted: boolean }
/** A search that can pause. It yields what each part cost, in rays. */
type Search = Generator<number, Spot[]>;

const CELL = 0.7, SHIN = 0.6, CHEST = 1.45, SHOULDER = 0.36, STRIDE = 2048;
/** Places looked at before settling for the nearest one found. */
const MAX_VISITS = 900;
/** Rays one straight line may take. */
const LINE = 6;
/** Steps of a detour that a shut door, and a wall that has to be shot down, are worth. */
const DOOR_COST = 3, WALL_COST = 14;
/** What a look at the pieces costs, in rays: they are few and near, so it is much less than a line through the map. */
const PIECE_RAYS = 2;
/** Steps beside pieces remembered at once; pieces come and go, and what was known of old ones is only in the way. */
const MOST_STEPS = 20_000;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const key = (cx: number, cz: number) => (cx + STRIDE / 2) * STRIDE + cz + STRIDE / 2;
const spotOf = (k: number): Spot => ({ x: (Math.floor(k / STRIDE) - STRIDE / 2) * CELL, z: ((k % STRIDE) - STRIDE / 2) * CELL });

export class Nav {
  /** The map alone, which never changes. */
  private readonly map: WorldPhysics;
  /** What pieces add to the cost of a step, and the state of the place it was found in. */
  private built = new Map<number, { stamp: number; cost: number }>();
  /** Rays spent feeling out steps. */
  private felt = 0;
  /** Whether each step between neighbouring cells is open. */
  private open = new Map<number, boolean>();
  private queue: { plan: Plan; search: Search }[] = [];
  constructor(private phys: WorldPhysics) { this.map = phys.shared; }
  /** Ways for one match, with what stands there. What is known of the map is shared. */
  forMatch(phys: WorldPhysics): Nav { const n = new Nav(phys); n.open = this.open; return n; }

  /** Asks for a route without waiting for it. One long search takes longer than a tick has, so `work` does it in slices. */
  ask(from: Spot, to: Spot): Plan {
    const plan: Plan = { way: null, wanted: true }; this.queue.push({ plan, search: this.search({ x: from.x, z: from.z }, { x: to.x, z: to.z }) }); return plan;
  }
  /** Works on what was asked for, first come first served, for about this many rays. */
  work(rays: number): void {
    while (this.queue.length && rays > 0) {
      const { plan, search } = this.queue[0]!; if (!plan.wanted) { this.queue.shift(); continue; }
      const r = search.next(); if (r.done) { plan.way = r.value; this.queue.shift(); } else rays -= r.value;
    }
  }

  /** Whether a body fits all the way along a straight line, past the map and all that was put up. */
  walkable(a: Spot, b: Spot): boolean { return this.fits(a, b) && this.pieceCost(a, b) === 0; }
  private fits(a: Spot, b: Spot): boolean {
    const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz); if (d < 0.01) return true; if (crossesGap(this.phys.map, a, b)) return false;
    const ux = dx / d, uz = dz / d;
    return [0, SHOULDER, -SHOULDER].every((o) => [SHIN, CHEST].every((h) => this.map.rayDistance(a.x - uz * o, h, a.z + ux * o, ux, 0, uz, d, true) < 0));
  }

  /** What pieces on a straight line cost: nothing, a shut door, or a wall that must be shot down. */
  private pieceCost(a: Spot, b: Spot): number {
    if (!this.phys.pieces) return 0; const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz); if (d < 0.01) return 0; const ux = dx / d, uz = dz / d; let cost = 0;
    for (const o of [0, SHOULDER, -SHOULDER]) for (const h of [SHIN, CHEST]) { const hit = this.phys.pieceAhead(a.x - uz * o, h, a.z + ux * o, ux, 0, uz, d); if (hit && !hit.door) return WALL_COST; if (hit) cost = DOOR_COST; }
    return cost;
  }
  /** The same for a step between neighbours, remembered for as long as nothing near it changes. */
  private stepCost(id: number, p: Spot, q: Spot): number {
    let stamp = 0; for (const s of [p, q]) for (const x of [-SHOULDER, SHOULDER]) for (const z of [-SHOULDER, SHOULDER]) stamp = Math.max(stamp, this.phys.builtAt(s.x + x, s.z + z));
    if (!stamp) return 0; const known = this.built.get(id); if (known?.stamp === stamp) return known.cost;
    if (this.built.size > MOST_STEPS) this.built.clear(); this.felt += PIECE_RAYS; const cost = this.pieceCost(p, q); this.built.set(id, { stamp, cost }); return cost;
  }
  /** The place on the grid to set out from: the nearest with no piece in between. */
  private startAt(from: Spot): number {
    const x = from.x / CELL, z = from.z / CELL, near = key(Math.round(x), Math.round(z)); if (!this.phys.pieces || !this.pieceCost(from, spotOf(near))) return near;
    const around = [[Math.floor(x), Math.floor(z)], [Math.ceil(x), Math.floor(z)], [Math.floor(x), Math.ceil(z)], [Math.ceil(x), Math.ceil(z)]].map(([a, b]) => key(a!, b!));
    return around.find((k) => this.walkable(from, spotOf(k))) ?? near;
  }

  /** The corners to walk to in turn, through doors that are shut and, when going round is too far, through walls. When there is no way, or it is too far to see, leads to the closest place found. */
  path(from: Spot, to: Spot): Spot[] {
    const search = this.search(from, to); for (;;) { const r = search.next(); if (r.done) return r.value; }
  }
  private *search(from: Spot, to: Spot): Search {
    yield LINE; if (this.walkable(from, to)) return [to];
    const start = this.startAt(from), goal = key(Math.round(to.x / CELL), Math.round(to.z / CELL));
    const far = (k: number) => { const s = spotOf(k); return (Math.abs(s.x - to.x) + Math.abs(s.z - to.z)) / CELL; };
    const cost = new Map([[start, 0]]), back = new Map<number, number>(), done = new Set<number>(), heap = new Heap();
    heap.push(start, far(start)); let best = start, bestFar = far(start);
    while (heap.size && done.size < MAX_VISITS) {
      const k = heap.pop(); if (done.has(k)) continue; done.add(k);
      const f = far(k); if (f < bestFar) { best = k; bestFar = f; }
      if (k === goal) break;
      const base = cost.get(k)! + 1, felt = this.felt;
      SIDES.forEach(([sx, sz], side) => {
        const n = k + sx * STRIDE + sz; if (done.has(n) || base >= (cost.get(n) ?? Infinity)) return; const c = base + this.step(k, n, side); if (c >= (cost.get(n) ?? Infinity)) return;
        cost.set(n, c); back.set(n, k); heap.push(n, c + far(n) * 1.2);
      });
      yield 1 + this.felt - felt;
    }
    const cells: Spot[] = []; for (let k: number | undefined = best; k !== undefined; k = back.get(k)) cells.unshift(spotOf(k));
    if (best === goal) cells.push(to);
    return yield* this.straighten(from, cells);
  }
  /** Feels out the whole ground floor at once. Takes a second or so; routes asked for later cost far less. */
  survey(): void {
    const { x, z } = this.phys.map.bounds, across = Math.ceil(x / CELL), along = Math.ceil(z / CELL);
    for (let i = -across; i <= across; i++) for (let j = -along; j <= along; j++) { const k = key(i, j); this.step(k, k + STRIDE, 0); this.step(k, k + 1, 2); }
  }
  /** What a step costs on top of itself; Infinity where the map is in the way. */
  private step(a: number, b: number, side: number): number {
    const id = (side % 2 ? b : a) * 2 + (side >> 1), known = this.open.get(id); if (known === false) return Infinity; if (known && !this.phys.pieces) return 0;
    const p = spotOf(side % 2 ? b : a), q = spotOf(side % 2 ? a : b);
    if (known === undefined) { const ok = this.fits(p, q); this.felt += LINE; this.open.set(id, ok); if (!ok) return Infinity; }
    return this.phys.pieces ? this.stepCost(id, p, q) : 0;
  }
  /** Drops every cell that can be skipped by walking straight. */
  private *straighten(from: Spot, cells: Spot[]): Search {
    const out: Spot[] = []; let at = from, i = 0;
    while (i < cells.length) {
      // Only the farthest clear corner wins. Check that end first and skip
      // shorter rays after a hit. A blocked long ray tells us nothing about the next one.
      let next = i;
      for (let j = Math.min(i + 23, cells.length - 1); j > i; j--) {
        yield LINE;
        if (this.walkable(at, cells[j]!)) { next = j; break; }
      }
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
