import { DT } from "./constants";
import { gunOf } from "./loadout";
import type { WorldPhysics } from "./physics";

/** An arrow or a tomahawk in the air. Both ends run this, so only the throw itself needs to be sent. */
export interface Flyer { id: number; owner: number; weapon: number; /** What was on the weapon that sent it. */ fit: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; mega: boolean; bounces: number }
/** A tomahawk stuck in the world, waiting to be collected by the player who threw it. */
export interface Resting { id: number; owner: number; x: number; y: number; z: number; nx: number; ny: number; nz: number }
export interface FlyStep { /** Metres covered this tick, before any wall. */ length: number; dx: number; dy: number; dz: number; hit: boolean; nx: number; ny: number; nz: number; material: number; /** What was put up in this match and struck; 0 is the map. */ piece: number; /** What lay about and was struck, or 0. */ thing: number }
const step: FlyStep = { length: 0, dx: 0, dy: 0, dz: 0, hit: false, nx: 0, ny: 0, nz: 0, material: 0, piece: 0, thing: 0 };

/** Works out the next tick of flight without moving anything, so the caller can test bodies along it first. Reused object. */
export function flightStep(p: Flyer, w: WorldPhysics): FlyStep {
  p.vy -= gunOf(p.weapon, p.fit).flight!.gravity * DT;
  const v = Math.hypot(p.vx, p.vy, p.vz) || 1; step.dx = p.vx / v; step.dy = p.vy / v; step.dz = p.vz / v; step.length = v * DT;
  const h = w.castShot(p.x, p.y, p.z, step.dx, step.dy, step.dz, step.length);
  step.hit = !!h; if (h) { step.length = h.distance; step.nx = h.nx; step.ny = h.ny; step.nz = h.nz; step.material = h.material; step.piece = h.piece; step.thing = h.thing; }
  return step;
}
/** Moves along a step. Returns true when the flight is over; Heavy Rounds glance off once. */
export function flightAdvance(p: Flyer, s: FlyStep): boolean {
  p.x += s.dx * s.length; p.y += s.dy * s.length; p.z += s.dz * s.length;
  if (!s.hit) return p.y < -30;
  if (p.bounces <= 0) return true;
  p.bounces--; const d = 2 * (p.vx * s.nx + p.vy * s.ny + p.vz * s.nz);
  p.vx -= d * s.nx; p.vy -= d * s.ny; p.vz -= d * s.nz; p.x += s.nx * 0.02; p.y += s.ny * 0.02; p.z += s.nz * 0.02;
  return false;
}
