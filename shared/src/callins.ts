import { BTN, DT } from "./constants";
import { clamp } from "./math";

/*
 * The machines a kill streak can call in: a sentry gun, a drone its owner flies, a gunship that makes one pass, and
 * the UAV overhead. All of them can be shot down. The electromagnetic pulse is what silences them.
 */
export const RIG = { uav: 0, sentry: 1, drone: 2, gunship: 3 } as const;
export const RIG_NAMES = ["UAV", "Sentry Gun", "Strike Drone", "Gunship"] as const;
/** What a shot has to meet, by kind: the middle above the place of the machine, and how far round it. */
export const RIG_BODY = [{ mid: 0, radius: 2.4, health: 90 }, { mid: 0.75, radius: 0.5, health: 170 }, { mid: 0.12, radius: 0.38, health: 55 }, { mid: 0, radius: 3.2, health: 650 }] as const;

export const UAV = { height: 58, circle: 42, /** Radians a second. */ turn: 0.24 } as const;
export const SENTRY = {
  life: 60, range: 34, height: 1.2, radius: 0.42, ahead: 1.7, eye: 0.95,
  /** Radians a second: somebody close who keeps moving gets round it. */
  turn: 2.4,
  /** Seconds between seeing somebody and the first shot. The one it looks at is told at once. */
  notice: 0.75, every: 0.15, damage: 9, far: 4,
  /** Seconds it goes on firing at whatever was put up in its way. */
  grudge: 1.5,
} as const;
export const DRONE = {
  life: 25, speed: 12, boost: 17, pull: 34, height: 0.3, radius: 0.3, /** How far from its owner the signal reaches, and how high it climbs. */ reach: 130, ceiling: 55,
  blast: 5.5, damage: 150, /** Seconds the owner still looks through it after the end, hands on the controls. */ linger: 0.6, /** Heard and warned about this near. */ near: 22,
} as const;
export const GUNSHIP = {
  height: 44, speed: 24, run: 150, /** It fires this near to the mark, at people in the open this near to it. */ reach: 85, width: 28,
  every: 0.3, /** Seconds a shell is on its way: long enough to run out from under it. */ fall: 0.6, blast: 4, damage: 55, miss: 1, /** How far ahead of somebody it aims, as a share of what they will have walked by then. */ lead: 0.4,
} as const;
/** Everybody else's machines go dark for this long, and nothing new comes when called. */
export const EMP = { time: 15 } as const;

/** A machine: kind, id, owner, place, where it points, health in percent, and metres its last shot went; 0 when it holds fire, -1 when it is dead for now. Sent often, so it is a bare list. */
export type RigRow = [kind: number, id: number, owner: number, x: number, y: number, z: number, yaw: number, pitch: number, health: number, shot: number];
/** A machine that was destroyed, and who did it. */
export interface Wreck { kind: number; id: number; owner: number; by: number; x: number; y: number; z: number }
/** You are what a reward of somebody else is after: which one, and where it is. */
export interface Danger { streak: number; x: number; z: number }
/** A gunship's shell: where it lands and in how many seconds. Without a wait it is a drone going off there now. */
export interface Shell { id: number; x: number; y: number; z: number; wait: number }

export interface Craft { x: number; y: number; z: number; vx: number; vy: number; vz: number }
interface Stick { buttons: number; mx: number; my: number; yaw: number; pitch: number }
interface Air { move(pos: { x: number; y: number; z: number }, dx: number, dy: number, dz: number, h: number, r: number, stick: boolean): void }

/** One tick of a drone in the air. The server and its pilot's browser both run it, so the view answers at once. It never gets out of reach of `home`. */
export function flyDrone(d: Craft, c: Stick, home: { x: number; z: number }, air: Air): void {
  const l = Math.max(1, Math.hypot(c.mx, c.my)), mx = c.mx / l, my = c.my / l, sin = Math.sin(c.yaw), cos = Math.cos(c.yaw), flat = Math.cos(c.pitch), v = c.buttons & (BTN.sprint | BTN.tac) ? DRONE.boost : DRONE.speed;
  const lift = (c.buttons & BTN.jump ? 1 : 0) - (c.buttons & BTN.crouch ? 1 : 0);
  const want = { x: (cos * mx - sin * flat * my) * v, y: clamp(Math.sin(c.pitch) * my + lift * 0.7, -1, 1) * v, z: (-sin * mx - cos * flat * my) * v };
  const dx = want.x - d.vx, dy = want.y - d.vy, dz = want.z - d.vz, k = Math.min(1, (DRONE.pull * DT) / Math.max(1e-6, Math.hypot(dx, dy, dz)));
  d.vx += dx * k; d.vy += dy * k; d.vz += dz * k;
  const { x, y, z } = d; air.move(d, d.vx * DT, d.vy * DT, d.vz * DT, DRONE.height, DRONE.radius, false);
  const out = Math.hypot(d.x - home.x, d.z - home.z); if (out > DRONE.reach && out > Math.hypot(x - home.x, z - home.z)) { d.x = x; d.z = z; }
  d.y = Math.min(d.y, DRONE.ceiling);
  d.vx = (d.x - x) / DT; d.vy = (d.y - y) / DT; d.vz = (d.z - z) / DT; // A wall takes the speed
}
