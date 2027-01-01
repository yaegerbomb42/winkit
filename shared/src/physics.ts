import RAPIER from "@dimforge/rapier3d-compat";
import { materialIndex, type GameMap, type Ladder, type MapBox } from "./map/builder";
import { MOVE } from "./constants";
import { Pieces, type PieceHit } from "./pieces";
import { enters, solidOf, type Entry, type Solid } from "./solid";

let ready: Promise<void> | null = null;
export const initPhysics = () => (ready ??= RAPIER.init() as Promise<void>);

export interface RayHit { distance: number; nx: number; ny: number; nz: number; material: number; /** What stood there and can be broken, by the number it was put with; 0 is the map. */ piece: number; /** It is a door of such a piece, and shut. */ door: boolean; /** A thing that can be knocked about, by its number, or 0. */ thing: number }

const SHOT = 0xffff0001, MOVEABLE = 0xffff0002; // (membership << 16) | filter
const CELL = 4;
/** Metres taken off a box when it is tested alone, so that rounding never hides anybody. */
const EDGE = 0.002;
/** Metres that something new under somebody's feet may lift them. */
const LIFT = 1;
/** Metres of a ledge's very rim that do not hold somebody who comes down on it: they slide off instead. */
const RIM = 0.04;

/** Yaw, then pitch, as a quaternion. */
const turnOf = ({ yaw, pitch }: MapBox): RAPIER.Rotation => {
  const a = yaw / 2, p = pitch / 2; return { x: Math.cos(a) * Math.sin(p), y: Math.sin(a) * Math.cos(p), z: -Math.sin(a) * Math.sin(p), w: Math.cos(a) * Math.cos(p) };
};

/**
 * World queries, shared by the server and by client prediction. The map never changes and one copy of it
 * serves everybody. Each match `fork`s it, and what is put up in that match exists only in its fork.
 *
 * Rapier answers rays and overlap tests. Locomotion uses the analytic capsule-vs-box solver below:
 * Rapier's character controller measured ~340 us per move on this kind of map, which would spend
 * 40% of a core on one 20-player match before any client-side replay. This solver is ~100x cheaper
 * and, being plain arithmetic on shared code, predicts identically on both ends.
 */
export class WorldPhysics {
  rapier: RAPIER.World;
  ladders: Ladder[];
  private materials = new Map<number, number>();
  private walls = new Map<number, Solid>();
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  private hit: RayHit = { distance: 0, nx: 0, ny: 0, nz: 0, material: 0, piece: 0, door: false, thing: 0 };
  private entry: Entry = { t: 0, axis: 0, sign: 0 };
  private grid: Solid[][] = [];
  private gw: number; private gh: number; private ox: number; private oz: number;
  /** Which look around the map a solid was last found in. Forks count together, because they mark the same solids. */
  private looks = { n: 0 };
  /** What stands in this match only; the shared map has none. */
  private own: Pieces | null = null;
  /** What lies about in this match and can be knocked over. Apart from the pieces, as it bars nobody's way. */
  private things: Pieces | null = null;
  private near: Solid[] = [];
  /** The map as all matches share it, without anything that was put up. */
  shared: WorldPhysics;

  constructor(public map: GameMap, base?: WorldPhysics) {
    this.shared = base?.shared ?? this; this.ladders = map.ladders;
    this.rapier = base?.rapier ?? new RAPIER.World({ x: 0, y: 0, z: 0 });
    this.ox = -map.bounds.x - 8; this.oz = -map.bounds.z - 8;
    this.gw = Math.ceil((-this.ox * 2) / CELL); this.gh = Math.ceil((-this.oz * 2) / CELL);
    if (base) { this.materials = base.materials; this.walls = base.walls; this.grid = base.grid; this.looks = base.looks; this.own = new Pieces(); this.things = new Pieces(); return; }
    for (let i = 0; i < this.gw * this.gh; i++) this.grid.push([]);
    for (const b of map.boxes) if (b.move || b.shot) this.add(b);
    this.rapier.step(); // Builds the query structures; nothing ever moves after this.
  }

  /** The same map for one match, which can put things up in it. Costs next to nothing. */
  fork(): WorldPhysics { return new WorldPhysics(this.map, this); }
  /** Takes this fork to another map, for whoever holds on to it: a browser goes from match to match with the same one. */
  travel(to: WorldPhysics): void {
    if (!this.own) throw new Error("Every match shares this map: only a fork can go to another");
    const { map, shared, ladders, rapier, materials, walls, grid, looks, gw, gh, ox, oz } = to.shared; Object.assign(this, { map, shared, ladders, rapier, materials, walls, grid, looks, gw, gh, ox, oz, own: new Pieces(), things: new Pieces(), near: [] });
  }
  /** Puts something up in this match, or replaces what had that number. Numbers start at 1. */
  putPiece(piece: number, boxes: readonly MapBox[]): void {
    if (!this.own) throw new Error("The map is shared by every match: fork it before putting anything up");
    this.own.put(piece, boxes);
  }
  /** Whether there was something to take away. */
  removePiece(piece: number): boolean { return this.own?.remove(piece) ?? false; }
  clearPieces(): void { this.own?.clear(); }
  /** Where a thing is now. */
  putThing(id: number, boxes: readonly MapBox[]): void { if (!this.things) throw new Error("The map is shared by every match: fork it before anything lies about"); this.things.put(id, boxes); }
  clearThings(): void { this.things?.clear(); }
  /** How many stand in this match. */
  get pieces(): number { return this.own?.size ?? 0; }

  /** The first piece that stops people on a line; the map does not count. Far cheaper than a ray through everything. */
  pieceAhead(x: number, y: number, z: number, dx: number, dy: number, dz: number, max: number): PieceHit | null { return this.pieceOn(x, y, z, dx, dy, dz, max, true); }
  /** Differs after every change to the pieces near a place; 0 where none stands. */
  builtAt(x: number, z: number): number { return this.own?.stampAt(x, z) ?? 0; }

  private add(b: MapBox) {
    const q = turnOf(b);
    const col = this.rapier.createCollider(RAPIER.ColliderDesc.cuboid(b.sx / 2, b.sy / 2, b.sz / 2)
      .setTranslation(b.x, b.y, b.z).setRotation(q)
      .setCollisionGroups((((b.shot ? 1 : 0) | (b.move ? 2 : 0)) << 16) | 0xffff));
    this.materials.set(col.handle, materialIndex(b.mat));
    const { ex, ez, ...s } = solidOf(b);
    if (b.shot) this.walls.set(col.handle, s);
    if (!b.move) return;
    this.cells(b.x - ex, b.x + ex, b.z - ez, b.z + ez, (c) => c.push(s));
  }
  private cells(x0: number, x1: number, z0: number, z1: number, fn: (c: Solid[]) => void) {
    const i0 = Math.max(0, Math.floor((x0 - this.ox) / CELL)), i1 = Math.min(this.gw - 1, Math.floor((x1 - this.ox) / CELL));
    const j0 = Math.max(0, Math.floor((z0 - this.oz) / CELL)), j1 = Math.min(this.gh - 1, Math.floor((z1 - this.oz) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(this.grid[j * this.gw + i]!);
  }

  // ---- Rays (bullets, sight, grenades)

  /** The nearest piece of this match on a line, if there is any. */
  private pieceOn(x: number, y: number, z: number, dx: number, dy: number, dz: number, max: number, movement = false): PieceHit | null {
    return this.own?.size ? this.own.cast(x, y, z, dx, dy, dz, max, movement) : null;
  }
  /** Nearest bullet-blocking surface. The returned object is reused by the next call. */
  castShot(x: number, y: number, z: number, dx: number, dy: number, dz: number, max: number): RayHit | null {
    const r = this.ray; r.origin.x = x; r.origin.y = y; r.origin.z = z; r.dir.x = dx; r.dir.y = dy; r.dir.z = dz;
    const h = this.rapier.castRayAndGetNormal(r, max, true, undefined, SHOT);
    const o = this.hit, p = this.pieceOn(x, y, z, dx, dy, dz, h ? h.timeOfImpact : max); o.thing = 0;
    const q = this.things?.size ? this.things.cast(x, y, z, dx, dy, dz, p ? p.distance : h ? h.timeOfImpact : max, false) : null;
    if (q) { o.distance = q.distance; o.nx = q.nx; o.ny = q.ny; o.nz = q.nz; o.material = q.material; o.piece = 0; o.door = false; o.thing = q.piece; return o; }
    if (p) { o.distance = p.distance; o.nx = p.nx; o.ny = p.ny; o.nz = p.nz; o.material = p.material; o.piece = p.piece; o.door = p.door; return o; }
    if (!h) return null;
    o.distance = h.timeOfImpact; o.nx = h.normal.x; o.ny = h.normal.y; o.nz = h.normal.z;
    o.material = this.materials.get(h.collider.handle) ?? 0; o.piece = 0; o.door = false;
    return o;
  }
  /** Distance to the nearest bullet-blocking surface, or -1. */
  rayDistance(x: number, y: number, z: number, dx: number, dy: number, dz: number, max: number, movement = false): number {
    const r = this.ray; r.origin.x = x; r.origin.y = y; r.origin.z = z; r.dir.x = dx; r.dir.y = dy; r.dir.z = dz;
    const h = this.rapier.castRay(r, max, true, undefined, movement ? MOVEABLE : SHOT);
    const p = this.pieceOn(x, y, z, dx, dy, dz, h ? h.timeOfImpact : max, movement);
    return p ? p.distance : h ? h.timeOfImpact : -1;
  }
  clear(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dy, dz);
    return d < 1e-4 || this.rayDistance(ax, ay, az, dx / d, dy / d, dz / d, d - 1e-3) < 0;
  }
  /** What blocks the straight line between two points first, or null when it is clear. */
  blocker(ax: number, ay: number, az: number, bx: number, by: number, bz: number): Solid | null {
    const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dy, dz); if (d < 1e-4) return null;
    const r = this.ray; r.origin.x = ax; r.origin.y = ay; r.origin.z = az; r.dir.x = dx / d; r.dir.y = dy / d; r.dir.z = dz / d;
    const h = this.rapier.castRay(r, d - 1e-3, true, undefined, SHOT);
    const p = this.pieceOn(ax, ay, az, r.dir.x, r.dir.y, r.dir.z, h ? h.timeOfImpact : d - 1e-3);
    return p ? p.solid : h ? this.walls.get(h.collider.handle)! : null;
  }
  /** Whether this one box blocks the line. Far cheaper than asking about all of them; right at an edge it may say no. */
  blocks(s: Solid, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    return !s.gone && enters(s, ax, ay, az, bx - ax, by - ay, bz - az, 1, EDGE, this.entry);
  }

  // ---- Building: what the map alone says, whatever stands in this match

  /** Metres down to the map, or -1. */
  groundBelow(x: number, y: number, z: number, max: number): number {
    const r = this.ray; r.origin.x = x; r.origin.y = y; r.origin.z = z; r.dir.x = 0; r.dir.y = -1; r.dir.z = 0;
    return this.rapier.castRay(r, max, true, undefined, MOVEABLE)?.timeOfImpact ?? -1;
  }
  /** Whether any of the map is inside a box. */
  mapIn(b: MapBox): boolean {
    return this.rapier.intersectionWithShape(b, turnOf(b), new RAPIER.Cuboid(b.sx / 2, b.sy / 2, b.sz / 2), undefined, MOVEABLE) !== null;
  }
  /** Whether boxes that are not there yet would be in a body. Those that would only lift it a little are not. */
  inBody(boxes: readonly MapBox[], x: number, y: number, z: number, h: number, r: number): boolean {
    return boxes.some((b) => this.contact(solidOf(b), x, y, z, h, r, MOVE.stepHeight) && !(this.c.ny > MOVE.walkableNormalY && this.c.depth / this.c.ny < LIFT));
  }

  // ---- Capsule locomotion

  private gather(x: number, z: number, y0: number, y1: number, r: number) {
    const near = this.near, st = ++this.looks.n;
    near.length = 0;
    const i0 = Math.max(0, Math.floor((x - r - this.ox) / CELL)), i1 = Math.min(this.gw - 1, Math.floor((x + r - this.ox) / CELL));
    const j0 = Math.max(0, Math.floor((z - r - this.oz) / CELL)), j1 = Math.min(this.gh - 1, Math.floor((z + r - this.oz) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cell = this.grid[j * this.gw + i]!;
      for (let k = 0; k < cell.length; k++) {
        const s = cell[k]!;
        if (s.stamp !== st && s.yMin < y1 && s.yMax > y0) { s.stamp = st; near.push(s); }
      }
    }
    if (this.own?.size) this.own.gather(x, z, y0, y1, r, st, near);
    if (this.things?.size) this.things.gather(x, z, y0, y1, r, st, near);
  }
  /**
   * Contact between a body with its feet at (px, py, pz) and one solid, written to `this.c`.
   * Upright boxes meet a flat-footed cylinder, which gives clean ledges and steps; tilted boxes
   * (ramps) meet a capsule. `step` is how far a top face may be above the feet and still be stood on.
   */
  private c = { depth: 0, nx: 0, ny: 0, nz: 0 };
  private contact(s: Solid, px: number, py: number, pz: number, h: number, r: number, step: number): boolean {
    return s.upright ? this.contactUpright(s, px, py, pz, h, r, step) : this.contactTilted(s, px, py, pz, h, r);
  }
  private contactUpright(s: Solid, px: number, py: number, pz: number, h: number, r: number, step: number): boolean {
    const up = s.yMax - py, down = py + h - s.yMin;
    if (up <= 0 || down <= 0 || (s.top && up > step)) return false;
    const m = s.m, c = this.c, dx = px - s.x, dz = pz - s.z;
    const lx = m[0]! * dx + m[2]! * dz, lz = m[6]! * dx + m[8]! * dz;
    let ex = lx - Math.min(Math.max(lx, -s.hx), s.hx), ez = lz - Math.min(Math.max(lz, -s.hz), s.hz);
    const d2 = ex * ex + ez * ez;
    if (d2 >= r * r) return false;
    c.nx = c.nz = 0;
    // Landing needs a little more than the very rim, unless there is no room to slide off; walking up a step does not.
    const rim = step > 0.2 || this.rimHolds ? r : r - RIM;
    if (up <= step && d2 < rim * rim) { c.ny = 1; c.depth = up; return true; }
    if (down <= 0.2 && down < up) { c.ny = -1; c.depth = down; return true; }
    c.ny = 0;
    if (d2 > 1e-12) { const d = Math.sqrt(d2); ex /= d; ez /= d; c.depth = r - d; }
    else {
      const fx = s.hx - Math.abs(lx), fz = s.hz - Math.abs(lz);
      // Pressed into a floor, by a beam overhead say: come up. Sideways would be the far end of the map
      if (up < h / 2 && up < r + Math.min(fx, fz)) { c.ny = 1; c.depth = up; return true; }
      if (fx < fz) { ex = lx < 0 ? -1 : 1; ez = 0; c.depth = r + fx; } else { ex = 0; ez = lz < 0 ? -1 : 1; c.depth = r + fz; }
    }
    c.nx = m[0]! * ex + m[6]! * ez; c.nz = m[2]! * ex + m[8]! * ez;
    return true;
  }
  private contactTilted(s: Solid, px: number, py: number, pz: number, h: number, r: number): boolean {
    const m = s.m, dx = px - s.x, dz = pz - s.z, c = this.c;
    const a0 = py + r - s.y, a1 = py + h - r - s.y; // Segment ends relative to the box centre
    const lx = (y: number) => m[0]! * dx + m[1]! * y + m[2]! * dz;
    const ly = (y: number) => m[3]! * dx + m[4]! * y + m[5]! * dz;
    const lz = (y: number) => m[6]! * dx + m[7]! * y + m[8]! * dz;
    // Alternate projections between segment and box until they settle.
    let y = (a0 + a1) / 2;
    for (let i = 0; i < 6; i++) {
      const qx = Math.min(Math.max(lx(y), -s.hx), s.hx), qy = Math.min(Math.max(ly(y), -s.hy), s.hy), qz = Math.min(Math.max(lz(y), -s.hz), s.hz);
      y = Math.min(Math.max(m[1]! * qx + m[4]! * qy + m[7]! * qz, a0), a1);
    }
    const sx = lx(y), sy = ly(y), sz = lz(y);
    let ex = sx - Math.min(Math.max(sx, -s.hx), s.hx), ey = sy - Math.min(Math.max(sy, -s.hy), s.hy), ez = sz - Math.min(Math.max(sz, -s.hz), s.hz);
    const d2 = ex * ex + ey * ey + ez * ez;
    if (d2 >= r * r) return false;
    if (d2 > 1e-12) { const d = Math.sqrt(d2); ex /= d; ey /= d; ez /= d; c.depth = r - d; }
    else { ex = 0; ey = 1; ez = 0; c.depth = r + s.hy - sy; } // Sunk into a ramp: come out of its top.
    c.nx = m[0]! * ex + m[3]! * ey + m[6]! * ez;
    c.ny = m[1]! * ex + m[4]! * ey + m[7]! * ez;
    c.nz = m[2]! * ex + m[5]! * ey + m[8]! * ez;
    return true;
  }
  /** True if a body standing at the point touches nothing (small skin allowed). */
  fits(x: number, y: number, z: number, h: number, r: number): boolean {
    this.gather(x, z, y, y + h, r);
    return this.free(x, y, z, h, r);
  }
  private free(x: number, y: number, z: number, h: number, r: number): boolean {
    for (const s of this.near) if (this.contact(s, x, y + 0.02, z, h - 0.03, r - 0.02, 0)) return false;
    return true;
  }

  /** Result of the last {@link move}. */
  grounded = false; ceiling = false;
  wallX = 0; wallZ = 0;
  private p = { x: 0, y: 0, z: 0 };
  /** Set while a fall is tried again because sliding off a rim ended inside something. */
  private rimHolds = false;
  /** Pushes `this.p` out of everything. Walkable contacts push straight up, so slopes never cost speed. */
  private resolve(h: number, r: number, step: number) {
    const p = this.p, c = this.c;
    for (let it = 0; it < 5; it++) {
      let any = false;
      for (let i = 0; i < this.near.length; i++) {
        if (!this.contact(this.near[i]!, p.x, p.y, p.z, h, r, step)) continue;
        if (c.ny > MOVE.walkableNormalY) { this.grounded = true; if (c.depth > 1e-6) { p.y += c.depth / c.ny; any = true; } continue; }
        if (c.ny < -0.5) this.ceiling = true;
        if (c.depth <= 1e-6) continue;
        any = true;
        if (Math.abs(c.ny) < 0.3) { const l = Math.hypot(c.nx, c.nz) || 1; this.wallX = c.nx / l; this.wallZ = c.nz / l; }
        p.x += c.nx * c.depth; p.y += c.ny * c.depth; p.z += c.nz * c.depth;
      }
      if (!any) return;
    }
  }
  /** Takes `this.p` from a start along a delta in `n` parts, pushed out of everything after each. */
  private advance(sx: number, sy: number, sz: number, dx: number, dy: number, dz: number, n: number, h: number, r: number, step: number) {
    const p = this.p; p.x = sx; p.y = sy; p.z = sz;
    this.grounded = this.ceiling = false; this.wallX = this.wallZ = 0;
    for (let i = 0; i < n; i++) { p.x += dx / n; p.y += dy / n; p.z += dz / n; this.resolve(h, r, step); }
  }
  /** Whether `this.p` ended inside something, coming from a start that was not. */
  private wedged(sx: number, sy: number, sz: number, h: number, r: number): boolean {
    const p = this.p;
    return (p.x !== sx || p.z !== sz || p.y > sy) && !this.free(p.x, p.y, p.z, h, r) && this.free(sx, sy, sz, h, r);
  }
  /**
   * Moves a body (feet at `pos`) by a delta, sliding along walls. While `stick` is set it also steps
   * over kerbs and hugs the ground downhill. Writes the new position into `pos`.
   */
  move(pos: { x: number; y: number; z: number }, dx: number, dy: number, dz: number, h: number, r: number, stick: boolean) {
    const p = this.p, sx = pos.x, sy = pos.y, sz = pos.z;
    const len = Math.max(Math.hypot(dx, dz), Math.abs(dy)), n = Math.max(1, Math.ceil(len / 0.16));
    this.gather(sx + dx / 2, sz + dz / 2, Math.min(sy, sy + dy) - 0.5, Math.max(sy, sy + dy) + h + 0.5, r + len / 2 + 0.05);
    const step = stick ? MOVE.stepHeight : dy <= 0 ? 0.17 : 0.04;
    this.advance(sx, sy, sz, dx, dy, dz, n, h, r, step);
    // Between a low ledge and a wall there may be no room to slide off the rim: then the rim holds, or they would hang in the air for good.
    if (!stick && dy <= 0 && this.wedged(sx, sy, sz, h, r)) { this.rimHolds = true; this.advance(sx, sy, sz, dx, dy, dz, n, h, r, step); this.rimHolds = false; }
    // Between a slope and something low over it a fall that also goes sideways ends nowhere, tick after tick: straight down they come to rest and can walk out.
    if (!stick && dy < 0 && this.wedged(sx, sy, sz, h, r)) { this.rimHolds = true; this.advance(sx, sy, sz, 0, dy, 0, n, h, r, step); this.rimHolds = false; }
    if (stick && !this.ceiling) {
      const bx = p.x, by = p.y, bz = p.z, g = this.grounded, wx = this.wallX, wz = this.wallZ;
      this.grounded = false;
      const snap = MOVE.snap; p.y -= snap; this.resolve(h, r, snap + 0.01);
      if (!(this.grounded && p.y <= by + 1e-4 && Math.hypot(p.x - bx, p.z - bz) < 0.02)) { p.x = bx; p.y = by; p.z = bz; this.grounded = g; }
      this.ceiling = false; this.wallX = wx; this.wallZ = wz;
    }
    // Wedged (for example a step under a low beam): stay put rather than end up inside something.
    if (this.wedged(sx, sy, sz, h, r)) {
      p.x = sx; p.y = sy; p.z = sz; this.grounded = stick; const l = Math.hypot(dx, dz) || 1; this.wallX = -dx / l; this.wallZ = -dz / l;
    }
    pos.x = p.x; pos.y = p.y; pos.z = p.z;
  }
}
