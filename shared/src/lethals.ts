import { DT } from "./constants";
import type { WorldPhysics } from "./physics";

/*
 * The third pocket of a class: something thrown with its own key, a few times per life.
 * A place in this list is saved in people's classes, so new ones go at the end. 0 is nothing.
 */
export type LethalId = "none" | "camera";
export interface LethalDef { id: LethalId; name: string; summary: string; /** How many somebody carries. */ count: number }
export const LETHALS: readonly LethalDef[] = [
  { id: "none", name: "Nothing", summary: "Empty pocket.", count: 0 },
  { id: "camera", name: "Sticky Camera", summary: "Throw it, look through it, blow it up.", count: 2 },
];
export const LETHAL = { none: 0, camera: 1 } as const satisfies Record<LethalId, number>;
/** Classes saved before there was a third pocket get the camera; anything unknown gets nothing. */
export const cleanLethal = (v: unknown): number => (v === undefined ? LETHAL.camera : LETHALS.findIndex((_, i) => i === v) > 0 ? (v as number) : LETHAL.none);

/** Metres, seconds, health. `out` is how far the lens sits off the wall, `turn` how far it looks to the sides (radians). */
export const CAMERA = { speed: 26, gravity: 14, out: 0.14, reach: 0.28, radius: 4.2, damage: 95, life: 90, wait: 0.5, arm: 0.6, turn: 1.35, fly: 4 } as const;
/** A camera on its way or stuck to something. The normal is zero until it sticks. */
export interface CameraRow { id: number; owner: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; nx: number; ny: number; nz: number }
export const stuck = (c: CameraRow): boolean => c.nx !== 0 || c.ny !== 0 || c.nz !== 0;
export type LethalAct = "throw" | "look" | "leave" | "blow";
export const isLethalAct = (v: unknown): v is LethalAct => v === "throw" || v === "look" || v === "leave" || v === "blow";
/** The way a stuck camera faces, as yaw and pitch: straight off the wall. Off a floor or a ceiling it keeps the heading of the throw. */
export function facing(c: CameraRow, heading: number): { yaw: number; pitch: number } {
  const flat = Math.hypot(c.nx, c.nz); return flat < 0.3 ? { yaw: heading, pitch: c.ny > 0 ? 0.35 : -0.45 } : { yaw: Math.atan2(-c.nx, -c.nz), pitch: Math.atan2(c.ny, flat) * 0.5 };
}
/** One tick of flight. It comes back with a normal once it has stuck to something. */
export function flyCamera(r: CameraRow, phys: Pick<WorldPhysics, "castShot">): CameraRow {
  const vy = r.vy - CAMERA.gravity * DT, v = Math.hypot(r.vx, vy, r.vz) || 1, dx = r.vx / v, dy = vy / v, dz = r.vz / v, far = v * DT, wall = phys.castShot(r.x, r.y, r.z, dx, dy, dz, far + CAMERA.out);
  if (!wall) return { ...r, x: r.x + dx * far, y: r.y + dy * far, z: r.z + dz * far, vy };
  const at = wall.distance; return { ...r, x: r.x + dx * at + wall.nx * CAMERA.out, y: r.y + dy * at + wall.ny * CAMERA.out, z: r.z + dz * at + wall.nz * CAMERA.out, vx: 0, vy: 0, vz: 0, nx: wall.nx, ny: wall.ny, nz: wall.nz };
}
