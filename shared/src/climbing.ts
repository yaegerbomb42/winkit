import { BODY, BTN, DT, MOVE } from "./constants";
import type { Ladder } from "./map/builder";
import { approach, clamp } from "./math";
import { tuningOf } from "./perks";
import type { WorldPhysics } from "./physics";
import { EV, MODE, type SimState, type StepOut } from "./sim";

/* Over ledges, through windows, and up and down ladders. Part of the simulation, so page and server run the same. */

// ---- Over an edge. While it lasts vx and vz hold the way across, as fast as somebody came

/** Slower than this, somebody pulls themselves up first and then goes across. */
const RUNNING = 2;
/** The share of the time it takes to rise, and that somebody who pulls themselves up waits before going across. */
const RISE = 0.6, WAIT = 0.3;
const ease = (t: number): number => t * t * (3 - 2 * t);
/** From 0 to 1, starting and ending at the given speeds. Those up to 3 never overshoot. */
const across = (t: number, v0: number, v1: number): number => (t * t * t - 2 * t * t + t) * v0 + (3 - 2 * t) * t * t + (t * t * t - t * t) * v1;
const steepness = (v: number, time: number, way: number): number => clamp((v * time) / Math.max(way, 0.01), 0, 3);

/** One tick of climbing over an edge, from where it began to where it ends. */
export function pullOver(s: SimState): void {
  s.modeT += DT;
  const v = Math.hypot(s.vx, s.vz) || 1, ax = s.vx / v, az = s.vz / v, dx = s.tx - s.fx, dz = s.tz - s.fz, way = dx * ax + dz * az, wait = v < RUNNING ? WAIT : 0;
  const t = Math.min(1, s.modeT / s.mdur), up = ease(Math.min(1, t / RISE)), time = s.mdur * (1 - wait);
  const k = across(Math.max(0, (t - wait) / (1 - wait)), wait ? 0 : steepness(v, time, way), steepness(s.mout, time, way));
  // Sideways on the way up, so that nobody goes through the frame of a window
  s.x = s.fx + ax * way * k + (dx - ax * way) * up; s.y = s.fy + (s.ty - s.fy) * up; s.z = s.fz + az * way * k + (dz - az * way) * up;
  if (t < 1) return;
  s.vx = ax * s.mout; s.vz = az * s.mout; s.vy = 0; s.mode = MODE.walk; s.grounded = 0; s.air = 0;
}
function begin(s: SimState, to: { x: number; y: number; z: number }, ax: number, az: number, v: number, time: number, out: number): void {
  s.fx = s.x; s.fy = s.y; s.fz = s.z; s.tx = to.x; s.ty = to.y; s.tz = to.z; s.mdur = time; s.mout = out;
  s.mode = MODE.mantle; s.modeT = 0; s.grounded = 0; s.vx = ax * v; s.vy = 0; s.vz = az * v; s.crouched = 1;
}

const REACH = BODY.radius + MOVE.mantleReach * 0.7, PROBE = 0.12;
/** Turned further from a wall than this, the cosine of 55 degrees, nobody climbs it. */
const FACING = 0.57;
/** How far to one side to look, nearest first. */
const ASIDE = [0, 0.15, -0.15, 0.3, -0.3, 0.45, -0.45, MOVE.mantleAside, -MOVE.mantleAside] as const;

/** The way straight into the wall ahead, as far as it can be felt out; otherwise the way somebody looks. */
function intoWall(s: SimState, w: WorldPhysics, dx: number, dz: number): { x: number; z: number } {
  for (const h of [MOVE.mantleMin, 1.1, MOVE.mantleMax - 0.1]) {
    const a = w.rayDistance(s.x - dz * PROBE, s.y + h, s.z + dx * PROBE, dx, 0, dz, REACH + 0.6, true), b = w.rayDistance(s.x + dz * PROBE, s.y + h, s.z - dx * PROBE, dx, 0, dz, REACH + 0.6, true);
    if (a < 0 || b < 0) continue;
    const tx = dx * (a - b) - dz * 2 * PROBE, tz = dz * (a - b) + dx * 2 * PROBE, l = Math.hypot(tx, tz), x = tz / l, z = -tx / l, facing = x * dx + z * dz;
    if (facing > FACING) return { x, z };
  }
  return { x: dx, z: dz };
}
/** In a jump the feet may be this far above a sill and somebody still ducks through the window. */
const ABOVE_SILL = 0.25;
interface Ledge { x: number; y: number; z: number; rise: number; /** Carries over to the far side instead of standing on it. */ over: boolean }
/** A ledge straight ahead of a place beside somebody, that they fit onto or over. */
function ledgeAt(s: SimState, w: WorldPhysics, ax: number, az: number, aside: number): Ledge | null {
  const x = s.x - az * aside, z = s.z + ax * aside; let wall = -1, open = -1;
  for (let h = s.grounded ? MOVE.mantleMin - 0.05 : -ABOVE_SILL + 0.05; h <= MOVE.mantleMax + 0.15; h += 0.2) {
    const d = w.rayDistance(x, s.y + h, z, ax, 0, az, REACH + 0.3, true);
    if (d > 0 && d <= REACH) wall = d; else if (wall >= 0) { open = h; break; }
  }
  if (open < 0) return null;
  const below = w.rayDistance(x + ax * (wall + 0.06), s.y + open, z + az * (wall + 0.06), 0, -1, 0, 0.45, true); if (below < 0) return null;
  const top = s.y + open - below, rise = top - s.y; if (rise > MOVE.mantleMax || rise < (s.grounded ? MOVE.mantleMin : -ABOVE_SILL)) return null;
  const on = wall + BODY.radius + 0.04, over = w.rayDistance(x + ax * on, top + 0.1, z + az * on, 0, -1, 0, 0.2, true) < 0, far = over ? on + 0.32 : on;
  const to = { x: x + ax * far, y: top + 0.01, z: z + az * far, rise, over };
  // Low ones are jumped over, unless something above is in the way of somebody upright
  if (rise < MOVE.mantleMin && !(over && !w.fits(x + ax * (wall + 0.06), Math.max(s.y, to.y), z + az * (wall + 0.06), BODY.standHeight, BODY.radius))) return null;
  // Room at the far end, and in the opening itself, however thick the wall
  return w.fits(to.x, to.y, to.z, BODY.crouchHeight, BODY.radius) && w.fits(x + ax * (wall + 0.06), to.y, z + az * (wall + 0.06), BODY.crouchHeight, BODY.radius) ? to : null;
}

/** Looks for a ledge or a window ahead. Low ones are vaulted at a run, taller ones climbed. */
export function tryMantle(s: SimState, w: WorldPhysics): boolean {
  const dx = -Math.sin(s.yaw), dz = -Math.cos(s.yaw), a = intoWall(s, w, dx, dz); let to: Ledge | null = null;
  for (const aside of ASIDE) if ((to = ledgeAt(s, w, a.x, a.z, aside))) break;
  if (!to || w.rayDistance(s.x, s.y + 0.4, s.z, 0, 1, 0, Math.max(0.1, to.rise + 0.7), true) >= 0) return false; // The body must be able to rise beside the ledge
  const low = to.rise <= MOVE.vaultMax, speed = Math.hypot(s.vx, s.vz), hurt = 1 + s.leg * 0.5, way = Math.hypot(to.x - s.x, to.z - s.z);
  const out = low && to.over ? clamp(speed, 3.4, 9) : low ? clamp(speed * 0.85, 2, 7) : 2.4;
  const time = low ? clamp((2 * way) / (Math.max(speed, 3) + out), 0.2, 0.36) : 0.22 + to.rise * 0.13;
  begin(s, to, a.x, a.z, low && speed > RUNNING ? speed : 0.5, (time * hurt) / tuningOf(s.perks).climb, out); return true;
}

// ---- Ladders. On one, `mout` tells which way forward leads: up, or down for whoever got on at the top

/** How far below its top somebody can still get on from above. */
const FROM_TOP = 0.5;
/** Looking down more steeply than this turns forward around. */
const DOWNWARD = -0.7;

/** The ladder somebody is on or gets onto now. `wx` and `wz` are where they want to go. */
export function ladderAt(s: SimState, w: WorldPhysics, wx: number, wz: number, btn: number): Ladder | null {
  let l: Ladder | null = null; for (const q of w.ladders) if (s.x > q.x0 && s.x < q.x1 && s.z > q.z0 && s.z < q.z1 && s.y > q.y0 - 0.1 && s.y < q.y1) l = q;
  if (!l || s.mode === MODE.climb) return l;
  const away = wx * l.nx + wz * l.nz; if (away < -0.3) { s.mout = 1; return l; }
  if (away > 0.3 && s.y > l.y1 - FROM_TOP && s.vy <= 0 && !s.sprint && !(btn & BTN.jump) && s.jumpBuf <= 0 && Math.hypot(s.vx, s.vz) <= MOVE.walk + 0.5) { s.mout = -1; return l; }
  return null;
}
/** One tick on a ladder. */
export function climbLadder(s: SimState, l: Ladder, btn: number, pressed: number, my: number, w: WorldPhysics, out: StepOut): void {
  s.mode = MODE.climb; s.crouched = 0; s.air = 0;
  if (my === 0) s.mout = -Math.sin(s.yaw) * l.nx - Math.cos(s.yaw) * l.nz > 0.3 ? -1 : 1; // Whoever stops and looks away from it goes down next
  const way = s.mout < 0 || s.pitch < DOWNWARD ? -my : my, slides = (btn & BTN.crouch) !== 0;
  // Letting go of the rungs ends the climb at once
  s.vy = slides ? approach(clamp(s.vy, -MOVE.ladderSlide, 0), -MOVE.ladderSlide, MOVE.ladderSlideAccel * DT)
    : approach(Math.max(s.vy, -MOVE.ladderSlide), way * MOVE.climb * tuningOf(s.perks).climb * (1 - s.leg * 0.4), MOVE.climbAccel * DT);
  // Held on the middle of the ladder, clear of the platform above
  s.vx = clamp(((l.x0 + l.x1) / 2 - s.x) * 10, -2, 2); s.vz = clamp(((l.z0 + l.z1) / 2 - s.z) * 10, -2, 2);
  if (pressed & BTN.jump) { s.mode = MODE.walk; s.vx = l.nx * 3.2; s.vz = l.nz * 3.2; s.vy = 2; s.jumpBuf = 0; }
  else if (s.vy > 0 && overTop(s, l, w)) { out.ev |= EV.mantle; pullOver(s); return; }
  else if (s.vy > 0 && s.y + s.vy * DT >= l.y1 - 0.02) { s.mode = MODE.walk; s.vx = -l.nx * 3; s.vz = -l.nz * 3; s.vy = 1.6; }
  w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, BODY.standHeight, BODY.radius, false); s.grounded = w.grounded ? 1 : 0;
  if (s.grounded && s.vy < 0 && s.y < l.y1 - FROM_TOP) s.mode = MODE.walk;
}
/** Near the top: over the edge and onto what is there, if there is room. */
function overTop(s: SimState, l: Ladder, w: WorldPhysics): boolean {
  if (s.y < l.y1 - MOVE.ladderOver) return false;
  const deep = (l.nx ? l.x1 - l.x0 : l.z1 - l.z0) / 2 + BODY.radius + 0.1, x = (l.x0 + l.x1) / 2 - l.nx * deep, z = (l.z0 + l.z1) / 2 - l.nz * deep, d = w.rayDistance(x, l.y1 + 0.3, z, 0, -1, 0, 0.8, true);
  if (d < 0) return false; const y = l.y1 + 0.3 - d + 0.01;
  if (y <= s.y || !w.fits(x, y, z, BODY.crouchHeight, BODY.radius)) return false;
  begin(s, { x, y, z }, -l.nx, -l.nz, 0.5, 0.26 + (y - s.y) * 0.16, 2.4); return true;
}
