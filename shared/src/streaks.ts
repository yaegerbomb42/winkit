import { twirl } from "./stunts";
import { DT, HEALTH } from "./constants";
import type { SimState } from "./sim";

/*
 * What a run of kills without dying earns. Rewards wait until they are called in, oldest first.
 * The server decides everything here; clocks that matter to a body live in its simulation state.
 */
export type StreakId = "uav" | "double" | "atv" | "dog" | "lightning" | "car" | "juggernaut" | "pack" | "storm" | "sentry" | "drone" | "emp" | "gunship";
export interface StreakDef { id: StreakId; name: string; kills: number; summary: string }
export const STREAKS: readonly StreakDef[] = [
  { id: "uav", name: "UAV", kills: 1, summary: "Everyone shows on your map for 30 seconds, until somebody shoots it down." },
  { id: "double", name: "Double Punch", kills: 2, summary: "Shoot twice as fast for 25 seconds." },
  { id: "atv", name: "ATV", kills: 3, summary: "A quad bike, delivered under you. Anyone can take it once you get off." },
  { id: "dog", name: "Attack Dog", kills: 4, summary: "Hunts the nearest enemy for 45 seconds." },
  { id: "lightning", name: "Lightning Strike", kills: 7, summary: "A real bolt, where you are looking. A roof stops it." },
  { id: "car", name: "Car", kills: 6, summary: "Fast, armoured, and hard on anyone in front of it." },
  { id: "juggernaut", name: "Juggernaut", kills: 10, summary: "200% health for 3 minutes." },
  { id: "pack", name: "Dog Pack", kills: 11, summary: "Three attack dogs at once." },
  { id: "storm", name: "Thunderstorm", kills: 13, summary: "Six bolts look for people out in the open." },
  { id: "sentry", name: "Sentry Gun", kills: 5, summary: "Stands where you put it for a minute and fires at anyone it sees. It turns slowly and can be destroyed." },
  { id: "drone", name: "Strike Drone", kills: 8, summary: "You fly it, and fire sets it off. Your body stays behind, so find cover first." },
  { id: "emp", name: "EMP", kills: 9, summary: "Everybody else's machines go dead, and none of their rewards come for 15 seconds." },
  { id: "gunship", name: "Gunship", kills: 12, summary: "One pass over the spot you look at, firing at whoever is out in the open. A roof helps, and it can be shot down." },
];
/** The same in the order they are earned. The list above only ever grows at its end: its order is what goes over the wire. */
export const LADDER: readonly StreakDef[] = [...STREAKS].sort((a, b) => a.kills - b.kills);
export const ST = { uav: 0, double: 1, atv: 2, dog: 3, lightning: 4, car: 5, juggernaut: 6, pack: 7, storm: 8, sentry: 9, drone: 10, emp: 11, gunship: 12 } as const satisfies Record<StreakId, number>;
/** The reward for reaching exactly this many kills, or -1. */
export const streakAt = (kills: number): number => STREAKS.findIndex((s) => s.kills === kills);

export const STREAK = {
  uavTime: 30, doubleTime: 25, doubleRate: 2, juggernautTime: 180, juggernautHealth: HEALTH * 2,
  boltDelay: 0.9, boltRadius: 5, boltDamage: 160, boltEdge: 45, boltSnap: 7, boltRange: 300, stormBolts: 6, stormGap: 1.2,
} as const;
export const DOG = { health: 70, life: 45, speed: 8.3, bite: 34, biteEvery: 0.8, reach: 1.5, sight: 70, height: 0.8, radius: 0.3, hitRadius: 0.42, pack: 3 } as const;

// ---- Vehicles

export interface VehicleDef {
  name: string; top: number; reverse: number; accel: number; brake: number; coast: number;
  /** Radius of the tightest turn (m), and how hard the tyres can pull it sideways (m/s²). */
  circle: number; grip: number;
  /** Collision, and where the driver's eyes are. */
  radius: number; height: number; eye: number;
  /** Share of bullet damage the bodywork takes for the driver. */
  armor: number;
  /** Reach and force of running somebody over. */
  bumper: number; ram: number;
}
/** Index is `ride` in the simulation; 0 is on foot. */
export const VEHICLES: readonly (VehicleDef | null)[] = [
  null,
  { name: "ATV", top: 20, reverse: 7, accel: 21, brake: 26, coast: 5, circle: 2.9, grip: 19, radius: 0.62, height: 1.6, eye: 1.52, armor: 0, bumper: 1.3, ram: 8 },
  { name: "Car", top: 29, reverse: 9, accel: 19, brake: 24, coast: 4, circle: 4, grip: 21, radius: 1, height: 1.5, eye: 1.32, armor: 0.4, bumper: 1.9, ram: 9 },
];
export const RIDE = { none: 0, atv: 1, car: 2, ramSpeed: 6, ramEvery: 0.7, reach: 2.8 } as const;
/** A vehicle nobody is in. */
export interface Parked { id: number; kind: number; x: number; y: number; z: number; yaw: number }
/** One that rolls or flies by itself: id, place, heading, and 1 while it is off the ground. */
export type RollRow = [id: number, x: number, y: number, z: number, yaw: number, air: number];
export const canBoard = (s: SimState, v: Parked): boolean => !s.ride && Math.hypot(v.x - s.x, v.z - s.z) <= RIDE.reach && Math.abs(v.y - s.y) < 1.6;

const HANDLING = {
  /** Turns of the wheel a second, from straight to full lock: winding on, and letting go. */
  wheelIn: 4.5, wheelOut: 7,
  /** Share of the pull that is left at top speed. */
  topPull: 0.25,
  /** The tyres can stop a slide this much faster than a turn causes one. */
  hold: 1.4,
  /** With the handbrake on: less hold, a sharper turn, and a gentle loss of speed. */
  slideHold: 0.3, slideTurn: 1.6, slideDrag: 6,
  /** Scraping a wall turns the nose along it (rad/s), unless it is met nearly head-on. */
  scrape: 3.5, glance: 0.3,
} as const;
const towards = (v: number, to: number, step: number) => v + Math.max(-step, Math.min(step, to - v));
const wrap = (a: number) => (a > Math.PI ? a - Math.PI * 2 : a < -Math.PI ? a + Math.PI * 2 : a);

/** One tick of throttle, steering and tyre grip. Sets the horizontal velocity; the caller moves the body. */
export function steer(s: SimState, v: VehicleDef, mx: number, my: number, handbrake: boolean): void {
  const H = HANDLING; s.wheel = towards(s.wheel, mx, (Math.abs(mx) < Math.abs(s.wheel) || mx * s.wheel < 0 ? H.wheelOut : H.wheelIn) * DT);
  if (!s.grounded) { twirl(s); return; } // Nothing to push against
  let along = -s.vx * Math.sin(s.rideYaw) - s.vz * Math.cos(s.rideYaw);
  const want = my > 0 ? v.top * my : v.reverse * my, pull = v.accel * (1 - (1 - H.topPull) * Math.min(1, Math.abs(along) / v.top) ** 2);
  along = handbrake ? towards(along, 0, H.slideDrag * DT) : towards(along, want, (my === 0 ? v.coast : along * my < 0 ? v.brake : pull) * DT);
  // The wheel sets the circle; at speed the tyres cannot hold it that tight
  const v0 = Math.abs(along), most = Math.min(v0 / v.circle, (v.grip * (handbrake ? H.slideTurn : 1)) / Math.max(v0, 1));
  s.rideYaw = wrap(s.rideYaw - s.wheel * most * Math.sign(along) * DT);
  // What was forwards is now partly sideways, and the tyres work that off
  const sin = Math.sin(s.rideYaw), cos = Math.cos(s.rideYaw), across = towards(s.vx * cos - s.vz * sin, 0, v.grip * (handbrake ? H.slideHold : H.hold) * DT);
  s.vx = -sin * along + cos * across; s.vz = -cos * along - sin * across;
}
/** Turns a vehicle that scrapes along a wall with the normal (nx, nz) to run beside it. */
export function scrape(s: SimState, nx: number, nz: number): void {
  const fx = -Math.sin(s.rideYaw), fz = -Math.cos(s.rideYaw), into = fx * nx + fz * nz, tx = fx - nx * into, tz = fz - nz * into;
  if (into >= 0 || s.vx * fx + s.vz * fz <= 0 || Math.hypot(tx, tz) < HANDLING.glance) return;
  s.rideYaw = wrap(s.rideYaw + towards(0, wrap(Math.atan2(-tx, -tz) - s.rideYaw), HANDLING.scrape * DT));
}

// ---- On the wire

/** Dog: id, owner, position, heading. Sent often, so it is a bare list. */
export type DogRow = [id: number, owner: number, x: number, y: number, z: number, yaw: number];
/** A bolt on its way: where, whose, and how many seconds until it lands. */
export interface Bolt { x: number; y: number; z: number; by: number; wait: number }
