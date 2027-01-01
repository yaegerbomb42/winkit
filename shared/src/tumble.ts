import RAPIER from "@dimforge/rapier3d-compat";
import type { GameMap, MapBox } from "./map/builder";
import { DT, MOVE } from "./constants";
import { THINGS, type Lie, type ThingSpot } from "./things";

/*
 * How things tumble. Only the server runs this. Each match has a small world of its own, with just the parts of the map
 * that lie near things on the move, so that a match in which nothing moves pays nothing.
 */

const CELL = 8, FAR = 4096;
const cellOf = (x: number, z: number): number => (Math.floor(x / CELL) + FAR / 2) * FAR + Math.floor(z / CELL) + FAR / 2;
/** Metres a second; faster than this and things would leave through walls. */
const FASTEST = 13;
/** Below this they have left the map for good. */
const LOST = -40;
/** Metres between two things that still count as touching. */
const CLOSE = 0.12;
/** How quickly rolling and turning die away. */
const DRAG = { along: 0.35, round: 1.1 } as const;

/** The boxes of a map by the cells they lie in. Worked out once for each map. */
const indexes = new WeakMap<GameMap, Map<number, MapBox[]>>();
function indexOf(map: GameMap): Map<number, MapBox[]> {
  const known = indexes.get(map); if (known) return known; const index = new Map<number, MapBox[]>();
  for (const b of map.boxes) {
    if (!b.move) continue; const r = Math.hypot(b.sx, b.sy, b.sz) / 2, turned = b.yaw !== 0 || b.pitch !== 0, ex = turned ? r : b.sx / 2, ez = turned ? r : b.sz / 2;
    for (let x = b.x - ex; ; x = Math.min(x + CELL, b.x + ex)) { for (let z = b.z - ez; ; z = Math.min(z + CELL, b.z + ez)) { const c = cellOf(x, z), l = index.get(c); if (!l) index.set(c, [b]); else if (l.at(-1) !== b) l.push(b); if (z >= b.z + ez) break; } if (x >= b.x + ex) break; }
  }
  indexes.set(map, index); return index;
}
const turnOf = (yaw: number, pitch: number) => { const a = yaw / 2, p = pitch / 2; return { x: Math.cos(a) * Math.sin(p), y: Math.sin(a) * Math.cos(p), z: -Math.sin(a) * Math.sin(p), w: Math.cos(a) * Math.cos(p) }; };

export class Tumble {
  private world = new RAPIER.World({ x: 0, y: -MOVE.gravity * 0.75, z: 0 }); private bodies: RAPIER.RigidBody[]; private ids = new Map<number, number>();
  private index: Map<number, MapBox[]>; private cells = new Set<number>(); private there = new Set<MapBox>(); private loose = new Set<number>();

  constructor(map: GameMap, private readonly spots: readonly ThingSpot[]) { this.index = indexOf(map); this.world.timestep = DT; this.bodies = spots.map((s, i) => this.body(s, i + 1)); }

  private body(s: ThingSpot, id: number): RAPIER.RigidBody {
    const d = THINGS[s.kind]!, b = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(s.x, s.y, s.z).setRotation(turnOf(s.yaw, 0)).setLinearDamping(DRAG.along).setAngularDamping(DRAG.round).setCcdEnabled(true));
    const whole = d.boxes.reduce((t, p) => t + p.sx * p.sy * p.sz, 0);
    for (const p of d.boxes) {
      const shape = d.round === "ball" ? RAPIER.ColliderDesc.ball(p.sy / 2) : d.round === "drum" ? RAPIER.ColliderDesc.cylinder(p.sy / 2, p.sx / 2) : RAPIER.ColliderDesc.cuboid(p.sx / 2, p.sy / 2, p.sz / 2);
      this.world.createCollider(shape.setTranslation(p.x, p.y, p.z).setMass(d.mass * p.sx * p.sy * p.sz / whole).setFriction(d.friction).setRestitution(d.bounce), b);
    }
    this.ids.set(b.handle, id); return b;
  }
  /** The map around a place, added the first time something moves there. */
  private ground(x: number, z: number): void {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const c = cellOf(x + i * CELL, z + j * CELL); if (this.cells.has(c)) continue; this.cells.add(c);
      for (const b of this.index.get(c) ?? []) { if (this.there.has(b)) continue; this.there.add(b); this.world.createCollider(RAPIER.ColliderDesc.cuboid(b.sx / 2, b.sy / 2, b.sz / 2).setTranslation(b.x, b.y, b.z).setRotation(turnOf(b.yaw, b.pitch)).setFriction(0.7)); }
    }
  }
  /** Until something happens near it a thing is part of the floor, and costs nothing. */
  private loosen(id: number): RAPIER.RigidBody { const b = this.bodies[id - 1]!; if (!this.loose.has(id)) { this.loose.add(id); const t = b.translation(); this.ground(t.x, t.z); b.setBodyType(RAPIER.RigidBodyType.Dynamic, true); } return b; }
  /** Whatever something on the move may lean on or knock into can give way too. */
  private neighbours(id: number): void {
    const t = this.bodies[id - 1]!.translation(), reach = THINGS[this.spots[id - 1]!.kind]!.reach;
    this.spots.forEach((s, i) => { if (this.loose.has(i + 1)) return; const far = reach + THINGS[s.kind]!.reach + CLOSE; if ((s.x - t.x) ** 2 + (s.y - t.y) ** 2 + (s.z - t.z) ** 2 < far * far) this.loosen(i + 1); });
  }
  /** A knock at a point, in kilograms times metres a second. */
  strike(id: number, x: number, y: number, z: number, ix: number, iy: number, iz: number): void {
    const b = this.bodies[id - 1]; if (!b?.isEnabled()) return; this.loosen(id); b.applyImpulseAtPoint({ x: ix, y: iy, z: iz }, { x, y, z }, true);
  }
  speed(id: number): { x: number; y: number; z: number } { return this.bodies[id - 1]!.linvel(); }
  /** One tick. Calls back for everything that is awake. */
  step(moved: (id: number) => void): void {
    if (!this.loose.size) return; const awake: number[] = []; this.world.forEachActiveRigidBody((b) => { const t = b.translation(); this.ground(t.x, t.z); awake.push(this.ids.get(b.handle)!); }); for (const id of awake) this.neighbours(id);
    this.world.step();
    this.world.forEachActiveRigidBody((b) => {
      const v = b.linvel(), l = Math.hypot(v.x, v.y, v.z); if (l > FASTEST) { const k = FASTEST / l; b.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true); }
      moved(this.ids.get(b.handle)!);
    });
    for (const b of this.bodies) if (b.translation().y < LOST && b.isEnabled()) b.setEnabled(false);
  }
  pose(id: number): Lie { const b = this.bodies[id - 1]!, t = b.translation(), q = b.rotation(); return { x: t.x, y: t.y, z: t.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w }; }
  /** Everything back where it began, at rest. */
  reset(): void { this.spots.forEach((s, i) => { const b = this.bodies[i]!; b.setEnabled(true); b.setBodyType(RAPIER.RigidBodyType.Fixed, false); b.setTranslation(s, false); b.setRotation(turnOf(s.yaw, 0), false); }); this.loose.clear(); }
  free(): void { this.world.free(); }
}
