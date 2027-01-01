import type { SimState } from "./sim";

/*
 * What happens when vehicles meet. Each is a rounded bar as long as its wheels are apart: heavy or light, and
 * easily spun by a blow away from its middle. Everything here only computes; the server decides who is in the way.
 */
/** Half the length between the round ends, the radius of those ends, and the mass (an ATV is 1). */
export interface HullDef { mass: number; half: number; radius: number }
export const CRASH = {
  hull: [null, { mass: 1, half: 0.5, radius: 0.55 }, { mass: 3, half: 1.1, radius: 0.9 }, { mass: 3.8, half: 1.4, radius: 1 }, { mass: 8, half: 1.85, radius: 1.15 }, { mass: 0.6, half: 0.75, radius: 0.35 }] as readonly (HullDef | null)[],
  /** Share of the closing speed that comes back: more than steel gives, less than rubber. */ bounce: 0.45,
  /** How much more easily they spin than they should. */ loose: 1.5,
  /** Meeting slower than this is a nudge: no noise, no harm. */ nudge: 4,
  /** Upward speed for each m/s a vehicle's own speed was changed by, and the most of it. */ hop: 0.32, high: 9,
  /** A change of speed beyond this hurts the driver: how much for each m/s more, before the bodywork takes its share. */ hurts: 7, harm: 3.2,
  /** A change of speed that throws the driver out, by kind; how much of the old speed they keep, and how high they go. */ eject: [0, 11, 17, 19, 26, 9] as readonly number[], keep: 0.85, fling: 8,
  /** Vehicles nobody drives: loss of speed on the ground (m/s²), of spin (1/s), bounce off walls and ground, and the speed they stop at. */ drag: 6.5, calm: 1.6, wall: 0.5, ground: 0.4, rest: 0.4,
  /** An explosion: speed it gives at its middle, and upwards. */ blast: 13, lift: 9,
  /** Faster than this nobody gets in. */ board: 3,
} as const;
/** One vehicle, seen from above. `spin` is how fast it turns, in radians a second. */
export interface Motion { x: number; z: number; vx: number; vz: number; yaw: number; spin: number }
export interface Hull extends Motion, HullDef {}
export const hullOf = (kind: number, m: Motion): Hull => ({ ...CRASH.hull[kind]!, x: m.x, z: m.z, vx: m.vx, vz: m.vz, yaw: m.yaw, spin: m.spin });

/** What a collision changes about one of the two: where it is, how it moves, how it spins. */
export interface Push { dx: number; dz: number; dvx: number; dvz: number; dspin: number }
/** Where they touch, the way from the first to the second, and how fast they closed there: 0 when they were parting. */
export interface Blow { x: number; z: number; nx: number; nz: number; hit: number; a: Push; b: Push }

interface P2 { x: number; z: number }
const ends = (h: Hull): [P2, P2] => { const x = Math.sin(h.yaw) * h.half, z = Math.cos(h.yaw) * h.half; return [{ x: h.x - x, z: h.z - z }, { x: h.x + x, z: h.z + z }]; };
/** The point of a line from `a` to `b` nearest to `p`. */
function nearest(p: P2, [a, b]: readonly [P2, P2]): P2 { const dx = b.x - a.x, dz = b.z - a.z, l = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l)); return { x: a.x + dx * t, z: a.z + dz * t }; }
/** The two points of two bars nearest to each other. Bars side by side touch in the middle of where they overlap. */
function touching(a: Hull, b: Hull): readonly [P2, P2] {
  const A = ends(a), B = ends(b), all: (readonly [P2, P2])[] = [...A.map((p) => [p, nearest(p, B)] as const), ...B.map((p) => [nearest(p, A), p] as const)], far = ([p, q]: readonly [P2, P2]): number => Math.hypot(q.x - p.x, q.z - p.z);
  const least = Math.min(...all.map(far)), near = all.filter((c) => far(c) < least + 0.05), mid = (i: 0 | 1): P2 => ({ x: near.reduce((s, c) => s + c[i].x, 0) / near.length, z: near.reduce((s, c) => s + c[i].z, 0) / near.length }); return [mid(0), mid(1)];
}
const NONE: Push = { dx: 0, dz: 0, dvx: 0, dvz: 0, dspin: 0 };
export function collide(a: Hull, b: Hull): Blow | null {
  const reach = a.radius + b.radius; if (Math.hypot(b.x - a.x, b.z - a.z) > reach + a.half + b.half) return null;
  const [p, q] = touching(a, b), gap = Math.hypot(q.x - p.x, q.z - p.z); if (gap >= reach) return null;
  // Bars that cross have no way out of their own: apart from middle to middle
  const deep = gap < 0.05, wx = deep ? b.x - a.x : q.x - p.x, wz = deep ? b.z - a.z : q.z - p.z, wl = Math.hypot(wx, wz), nx = wl > 1e-6 ? wx / wl : 1, nz = wl > 1e-6 ? wz / wl : 0;
  const x = p.x + nx * (gap * a.radius) / reach, z = p.z + nz * (gap * a.radius) / reach, sum = a.mass + b.mass, over = reach - gap;
  const apart = { a: { ...NONE, dx: (-nx * over * b.mass) / sum, dz: (-nz * over * b.mass) / sum }, b: { ...NONE, dx: (nx * over * a.mass) / sum, dz: (nz * over * a.mass) / sum } };
  // How fast the two points of contact close: turning by w moves a point at r by (w·rz, -w·rx)
  const arm = (h: Hull) => { const rx = x - h.x, rz = z - h.z; return { turn: rz * nx - rx * nz, vx: h.vx + h.spin * rz, vz: h.vz - h.spin * rx, ease: CRASH.loose / (h.mass * (h.half + h.radius) ** 2 / 3) }; }, A = arm(a), B = arm(b);
  const hit = (A.vx - B.vx) * nx + (A.vz - B.vz) * nz; if (hit <= 0) return { x, z, nx, nz, hit: 0, ...apart };
  const j = ((1 + CRASH.bounce) * hit) / (1 / a.mass + 1 / b.mass + A.turn ** 2 * A.ease + B.turn ** 2 * B.ease);
  return {
    x, z, nx, nz, hit, a: { ...apart.a, dvx: (-j * nx) / a.mass, dvz: (-j * nz) / a.mass, dspin: -j * A.turn * A.ease },
    b: { ...apart.b, dvx: (j * nx) / b.mass, dvz: (j * nz) / b.mass, dspin: j * B.turn * B.ease },
  };
}
/** How much a blow changed the speed. */
export const jolt = (p: Push): number => Math.hypot(p.dvx, p.dvz);
/** Upward speed that goes with it. */
export const hopOf = (jolted: number): number => (jolted < CRASH.nudge ? 0 : Math.min(CRASH.high, jolted * CRASH.hop));

/** A blow still turning a driven vehicle: it comes round by itself, and the tyres have no hold meanwhile. */
const SKID = { calm: 2.6, air: 0.5, gone: 0.05, slips: 1.1 } as const;
export const slipping = (s: SimState): boolean => Math.abs(s.skid) > SKID.slips;
export function swing(s: SimState, dt: number): void {
  if (!s.skid) return; const a = s.rideYaw + s.skid * dt; s.rideYaw = Math.atan2(Math.sin(a), Math.cos(a)); s.skid *= Math.exp(-(s.grounded ? SKID.calm : SKID.air) * dt); if (Math.abs(s.skid) < SKID.gone) s.skid = 0;
}
