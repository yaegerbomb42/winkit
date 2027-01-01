import { BRIDGE, BTN, CABIN, CANYON, CHUTE, DIVE, MODE, PLANES, aloft, clamp, overGap, viaBridge, wrapAngle, type GameMap, type SimState, type SpawnPoint, type Trail, type Vec3 } from "@winkit/shared";
import type { Spot } from "./nav";

/* What a computer opponent knows about the big things on the map: the jump from the plane, the canyon and its bridge. */

/** Below this somebody is down in the canyon, and how near a corner of a trail counts as there. */
const DEEP = -1.6, AT_BEND = 0.4;
/** How far ahead of the feet the edge is looked for. */
const EDGE = 1.3;
/** Metres over the ground a fall is likely to carry, so nobody picks a place out of reach. */
const REACH = 150;

/** How often, each tick, somebody waiting in the plane looks elsewhere, and hops for no reason. */
const FIDGET = 0.012, HOP = 0.004;

/** Seconds left in the air without diving: first falling, then under the parachute. */
const airtime = (s: SimState, up: number): number => Math.max(0.5, s.mode === MODE.chute ? up / CHUTE.fall : Math.max(0, up - CHUTE.open) / DIVE.flat + Math.min(up, CHUTE.open) / CHUTE.fall);

/** The jump: when to leave the plane, and where to come down. */
export class Jump {
  private at = -1; private spot: SpawnPoint | null = null; private gaze: number | null = null;
  constructor(private readonly rnd: () => number) {}
  /** What to do up there: which way to face, how far down to look, and what to press. Whoever follows somebody leaves right after them and comes down beside them. */
  steer(map: GameMap, s: SimState, after: SimState | null = null): { yaw: number; pitch: number; go: number; buttons: number } {
    if (s.mode === MODE.seat) return this.aboard(s, after);
    this.at = -1; this.gaze = null; const p = (this.spot ??= this.pick(map, s, after)), dx = p.x - s.x, dz = p.z - s.z, d = Math.hypot(dx, dz), time = airtime(s, s.y - p.y), near = d < 5, slow = s.mode === MODE.chute ? CHUTE.rush : DIVE.rush;
    return { yaw: near ? s.yaw : Math.atan2(-dx, -dz), pitch: d / time < slow * 0.6 ? -1.1 : -0.25, go: near ? 0 : 1, buttons: 0 };
  }
  /** Looks about, hops now and then, and when the time comes walks to the back and off the ramp. */
  private aboard(s: SimState, after: SimState | null): { yaw: number; pitch: number; go: number; buttons: number } {
    this.spot = null; if (this.at < 0) this.at = s.modeT * (0.12 + 0.82 * this.rnd()); const back = Math.atan2(s.vx, s.vz);
    if (after) this.at = after.mode === MODE.seat ? 0 : Infinity;
    if (s.modeT < this.at) return { yaw: s.fz > CABIN.sill ? back - clamp(s.fx * 0.5, -0.5, 0.5) : back, pitch: 0, go: 1, buttons: 0 };
    if (this.rnd() < FIDGET) this.gaze = back + (this.rnd() * 2 - 1) * Math.PI; return { yaw: this.gaze ?? s.yaw, pitch: 0, go: 0, buttons: this.rnd() < HOP ? BTN.jump : 0 };
  }
  private pick(map: GameMap, s: SimState, after: SimState | null): SpawnPoint {
    if (after) { const gap = (p: SpawnPoint): number => Math.hypot(p.x - after.x, p.z - after.z), three = [...map.spawns].sort((a, b) => gap(a) - gap(b)).slice(0, 3); return three[Math.floor(this.rnd() * three.length)]!; }
    const far = (p: SpawnPoint): number => Math.hypot(p.x - (s.x + s.vx * 0.6), p.z - (s.z + s.vz * 0.6)), near = map.spawns.filter((p) => far(p) < REACH * (s.y / PLANES.low));
    return near.length ? near[Math.floor(this.rnd() * near.length)]! : map.spawns.reduce((a, b) => (far(a) < far(b) ? a : b));
  }
}

/** Past the rim, or up on the bridge. Level with the rim is not enough: the last flight ends beside it, and turning round there leads down again. */
const out = (s: SimState): boolean => s.y > -0.4 && (Math.abs(s.x) > CANYON.rim + 1 || Math.abs(s.z - BRIDGE.z) < BRIDGE.half);
/** The way out of the canyon, one corner after another. */
export class ClimbOut {
  private path: readonly Vec3[] = [];
  /** Height the present leg began at. Anybody lower than that has fallen off it. */
  private from = 0;
  /** The next corner, or null for somebody who is not down there. */
  next(map: GameMap, s: SimState, lost: boolean): Vec3 | null {
    if (!map.canyon || s.y > DEEP || Math.abs(s.x) > CANYON.half + 2 || aloft(s)) { if (!this.path.length || out(s)) { this.path = []; return null; } }
    if (!this.path.length || lost || s.y < this.from - 1.5) { this.path = this.start(map.canyon!.trails, s); this.from = Math.min(s.y, this.path[0]!.y); }
    while (this.path.length > 1 && Math.hypot(this.path[0]!.x - s.x, this.path[0]!.z - s.z) < AT_BEND && Math.abs(this.path[0]!.y - s.y) < 1.2) { this.from = this.path[0]!.y; this.path = this.path.slice(1); }
    return this.path[0]!;
  }
  /** From the corner nearest to where they stand that lies at the same height; from the river, the foot of a trail. */
  private start(trails: readonly Trail[], s: SimState): readonly Vec3[] {
    const ways = trails.flatMap((t) => t.path.map((p, i) => ({ way: t.path.slice(i), d: Math.hypot(p.x - s.x, p.z - s.z) + Math.max(0, Math.abs(p.y - s.y) - 1) * 40 })));
    return ways.reduce((a, b) => (a.d < b.d ? a : b)).way;
  }
}

/** The first place to make for on the way to `goal`: round by the bridge when the canyon lies in between. */
export const detour = (map: GameMap, s: SimState, goal: Spot): Spot => (s.y > -1 ? viaBridge(map, s, goal) : goal);
/** A place as near as can be stood at. */
export function onLand(map: GameMap, from: Spot, to: Spot): Spot { return overGap(map, to.x, to.z) ? { x: Math.sign(from.x || 1) * (CANYON.half + 3), z: to.z } : to; }
/** How far one can go in a direction before the edge of the canyon; `far` when there is none. */
export function edgeAhead(map: GameMap, s: SimState, dx: number, dz: number, far: number): number {
  if (!map.canyon || Math.abs(s.x) > CANYON.half + far || s.y < -1) return far;
  for (let d = 1; d <= far; d++) if (overGap(map, s.x + dx * d, s.z + dz * d)) return d - 1; return far;
}
/** Whether the next step would be into the canyon. */
export function stepsOff(map: GameMap, s: SimState, a: number): boolean {
  return s.grounded === 1 && Math.abs(s.x) < CANYON.half + EDGE && s.y > -1 && !overGap(map, s.x, s.z) && overGap(map, s.x - Math.sin(wrapAngle(a)) * EDGE, s.z - Math.cos(wrapAngle(a)) * EDGE);
}
