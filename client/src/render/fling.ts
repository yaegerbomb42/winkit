import type { Vec3, WorldPhysics } from "@winkit/shared";

/** How a body hit by a bumper flies: speeds in metres a second. */
export interface Fling { vx: number; vy: number; vz: number }
const PULL = 16, BOUNCE = 0.35, SETTLES = 1.6, UP = 9, SHARE = 0.75, LIMIT = 24;
/** Thrown along with the vehicle, and well up. */
export function flung(vx: number, vz: number): Fling { const v = Math.hypot(vx, vz), k = SHARE * Math.min(1, LIMIT / Math.max(v, 1)); return { vx: vx * k, vy: UP, vz: vz * k }; }
/** One frame of it: moves `at`, bounces off walls and off the ground. False once it lies still. */
export function soar(f: Fling, at: Vec3, dt: number, phys: Pick<WorldPhysics, "rayDistance">): boolean {
  const v = Math.hypot(f.vx, f.vz), step = v * dt; f.vy -= PULL * dt;
  if (v > 0.1 && phys.rayDistance(at.x, at.y + 0.4, at.z, f.vx / v, 0, f.vz / v, step + 0.4) >= 0) { f.vx *= -BOUNCE; f.vz *= -BOUNCE; } else { at.x += f.vx * dt; at.z += f.vz * dt; }
  const fall = -f.vy * dt, d = fall > 0 ? phys.rayDistance(at.x, at.y + 0.5, at.z, 0, -1, 0, fall + 0.5) : -1; if (d < 0) { at.y += f.vy * dt; return at.y > -60; }
  at.y += 0.5 - d; f.vy *= -BOUNCE; f.vx *= 0.55; f.vz *= 0.55; return f.vy > SETTLES;
}
