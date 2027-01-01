import { BTN, DT, MOVE } from "./constants";
import type { SimState } from "./sim";
import { CRASH } from "./crash";
import type { WorldPhysics } from "./physics";
import { scrape, type VehicleDef } from "./streaks";

/* What vehicles do beyond steering: a burst of speed, a hop for the light ones, springs, and being thrown back by a wall. All of it is predicted by the client. */
export const STUNT = {
  /** Top speed and pull while the turbo burns. */ turboTop: 1.4, turboPull: 2.6, /** Seconds of it burnt every second, and what has to be in the tank to light it again. It shares its tank with sprinting. */ burn: 1.6, spark: 0.6,
  /** Upward speed of a hop. */ hop: 5.2,
  /** How fast the nose comes round in the air with the wheel at full lock, in radians a second. */ spin: 3.4,
  /** Landing faster than this bounces, and this much of the speed comes back. */ springs: 6.5, bounce: 0.42,
  /** Hitting a wall faster than this throws the vehicle back with this much of the speed, and up a little. */ thud: 8, rebound: 0.35, kickUp: 0.08, most: 3,
  /** What a bumper gives to whoever it hits: this much of its speed, and this much upwards. */ fling: 0.9, toss: 7.5,
} as const;

/** Whether the turbo burns this tick. */
export function turbo(s: SimState, btn: number, my: number, was: number): boolean {
  const on = (btn & BTN.sprint) !== 0 && my > 0.5 && (was === 2 ? s.tac > 0 : s.tac > STUNT.spark); s.tac = on ? Math.max(0, s.tac - STUNT.burn * DT) : Math.min(MOVE.tacTime, s.tac + DT * MOVE.tacRefill); return on;
}
/** The vehicle as it is with the turbo lit. */
export const tuned = (v: VehicleDef, on: boolean): VehicleDef => on ? { ...v, top: v.top * STUNT.turboTop, accel: v.accel * STUNT.turboPull } : v;
/** Off the ground on purpose. */
export function hop(s: SimState, pressed: number, up: number = STUNT.hop): boolean { if (!up || !s.grounded || !(pressed & BTN.jump)) return false;
  s.vy = up; s.grounded = 0; return true; }
/** The wheel turns the vehicle in the air, whichever way it flies. */
export function twirl(s: SimState, spin: number = STUNT.spin): void { const a = s.rideYaw - s.wheel * spin * DT; s.rideYaw = Math.atan2(Math.sin(a), Math.cos(a)); }
/** After moving: springs that give back a hard landing, and a wall met at (vx, vz) that gives back a crash. True for a crash. */
export function boing(s: SimState, landed: number, vx: number, vz: number, wallX: number, wallZ: number, springs: number = STUNT.bounce): boolean {
  if (landed > STUNT.springs) { s.vy = landed * springs; s.grounded = 0; }
  const into = -(vx * wallX + vz * wallZ); if (into < STUNT.thud) return false;
  s.vx += wallX * into * STUNT.rebound; s.vz += wallZ * into * STUNT.rebound; s.vy = Math.max(s.vy, Math.min(STUNT.most, into * STUNT.kickUp)); s.grounded = 0; return true;
}
/** How high above the ground a bumper is, and how fast a vehicle that stands in a wall is pushed out of it, in metres a tick. */
const BUMPER = 0.7, FREE = 0.15;
/** The ends of a vehicle, which its round body does not reach: pushed out of whatever they meet, and the speed into it thrown back. Returns whether that was a crash. */
export function ends(s: SimState, kind: number, v: VehicleDef, w: WorldPhysics): boolean {
  const { half, radius } = CRASH.hull[kind]!, long = half + radius, side = radius * 0.75, fx = -Math.sin(s.rideYaw), fz = -Math.cos(s.rideYaw); let px = 0, pz = 0, hitX = 0, hitZ = 0, deep = 0, met = 0;
  for (const way of [1, -1]) { let most = 0, nx = 0, nz = 0;
    for (const off of [0, -side, side]) { const h = w.castShot(s.x - fz * off, s.y + BUMPER, s.z + fx * off, fx * way, 0, fz * way, long); if (h && Math.abs(h.ny) < 0.5 && long - h.distance > most) { most = long - h.distance; nx = h.nx; nz = h.nz; } }
    if (!most) continue;
    met++; px -= fx * way * most; pz -= fz * way * most; if (most > deep) { deep = most; hitX = nx; hitZ = nz; }
  }
  if (met !== 1 || deep < 0.02) return false; // Wedged in between two walls it stays where it is
  const k = Math.min(1, FREE / deep); w.move(s, px * k, 0, pz * k, v.height, v.radius, s.grounded !== 0);
  const l = Math.hypot(hitX, hitZ) || 1, nx = hitX / l, nz = hitZ / l, into = -(s.vx * nx + s.vz * nz); if (into <= 0) return false;
  if (into < STUNT.thud) { s.vx += nx * into; s.vz += nz * into; scrape(s, nx, nz); return false; }
  s.vx += nx * into * (1 + STUNT.rebound); s.vz += nz * into * (1 + STUNT.rebound); return true;
}
