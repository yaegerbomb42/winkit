import type { WeaponDef } from "./constants";

/*
 * Sniper rounds fall. They still strike on the tick they are fired, at whoever stood there on the shooter's screen, but
 * on the way there they follow the curve that gravity bends a bullet of that speed into, in short straight stretches.
 */
/** Metres of one stretch. */
export const STRETCH = 20;
type Dropping = Pick<WeaponDef, "bullet">;
/** How far under the crosshair a round is after so many metres, fired level. */
export const sag = (g: Dropping, metres: number): number => (g.bullet ? 0.5 * g.bullet.gravity * (metres / g.bullet.speed) ** 2 : 0);
/** Turns a direction down by what gravity does to it over so many metres. */
export function bend(g: Dropping, d: { dx: number; dy: number; dz: number }, metres: number): void {
  if (!g.bullet) return; d.dy -= (g.bullet.gravity * metres) / g.bullet.speed ** 2; const l = Math.hypot(d.dx, d.dy, d.dz); d.dx /= l; d.dy /= l; d.dz /= l;
}
/** The first stretch of a shot sets off half a stretch's worth lower, so that the corners of the line lie on the true curve. */
export const loose = (g: Dropping, d: { dx: number; dy: number; dz: number }): void => bend(g, d, STRETCH / 2);
/** How far one may look ahead in a straight line. */
export const stretch = (g: Dropping, left: number): number => (g.bullet ? Math.min(STRETCH, left) : left);
