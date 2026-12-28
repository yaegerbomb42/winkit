import { DT, HEALTH } from "./constants";
import type { SimState } from "./sim";

/*
 * What a run of kills without dying earns. Rewards wait until they are called in, oldest first.
 * The server decides everything here; clocks that matter to a body live in its simulation state.
 */
export type StreakId = "uav" | "double" | "atv" | "dog" | "lightning" | "car" | "juggernaut" | "pack" | "storm";
export interface StreakDef { id: StreakId; name: string; kills: number; summary: string }
export const STREAKS: readonly StreakDef[] = [
  { id: "uav", name: "UAV", kills: 1, summary: "Everyone shows on your map for 30 seconds." },
  { id: "double", name: "Double Punch", kills: 2, summary: "Shoot twice as fast for 25 seconds." },
  { id: "atv", name: "ATV", kills: 3, summary: "A quad bike, delivered under you. Anyone can take it once you get off." },
  { id: "dog", name: "Attack Dog", kills: 4, summary: "Hunts the nearest enemy for 45 seconds." },
  { id: "lightning", name: "Lightning Strike", kills: 5, summary: "A real bolt, where you are looking. A roof stops it." },
  { id: "car", name: "Car", kills: 6, summary: "Fast, armoured, and hard on anyone in front of it." },
  { id: "juggernaut", name: "Juggernaut", kills: 7, summary: "200% health for 3 minutes." },
  { id: "pack", name: "Dog Pack", kills: 8, summary: "Three attack dogs at once." },
  { id: "storm", name: "Thunderstorm", kills: 10, summary: "Six bolts look for people out in the open." },
];
export const ST = { uav: 0, double: 1, atv: 2, dog: 3, lightning: 4, car: 5, juggernaut: 6, pack: 7, storm: 8 } as const satisfies Record<StreakId, number>;
/** The reward for reaching exactly this many kills, or -1. */
export const streakAt = (kills: number): number => STREAKS.findIndex((s) => s.kills === kills);

export const STREAK = {
  uavTime: 30, doubleTime: 25, doubleRate: 2, juggernautTime: 180, juggernautHealth: HEALTH * 2,
  boltDelay: 0.9, boltRadius: 5, boltDamage: 160, boltEdge: 45, boltSnap: 7, boltRange: 300, stormBolts: 6, stormGap: 1.2,
} as const;
export const DOG = { health: 70, life: 45, speed: 8.3, bite: 34, biteEvery: 0.8, reach: 1.5, sight: 70, height: 0.8, radius: 0.3, hitRadius: 0.42, pack: 3 } as const;

// ---- Vehicles

export interface VehicleDef {
  name: string; top: number; reverse: number; accel: number; brake: number; coast: number; turn: number;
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
  { name: "ATV", top: 15, reverse: 5, accel: 13, brake: 26, coast: 5, turn: 2.5, radius: 0.62, height: 1.6, eye: 1.52, armor: 0, bumper: 1.3, ram: 8 },
  { name: "Car", top: 22, reverse: 7, accel: 11, brake: 24, coast: 4, turn: 1.9, radius: 1, height: 1.5, eye: 1.32, armor: 0.4, bumper: 1.9, ram: 9 },
];
export const RIDE = { none: 0, atv: 1, car: 2, ramSpeed: 6, ramEvery: 0.7, reach: 2.8 } as const;
/** A vehicle nobody is in. */
export interface Parked { id: number; kind: number; x: number; y: number; z: number; yaw: number }
export const canBoard = (s: SimState, v: Parked): boolean => !s.ride && s.size < 1.3 && Math.hypot(v.x - s.x, v.z - s.z) <= RIDE.reach && Math.abs(v.y - s.y) < 1.6;

/** One tick of throttle and steering. Sets the horizontal velocity; the caller moves the body. */
export function steer(s: SimState, v: VehicleDef, mx: number, my: number): void {
  const fx = -Math.sin(s.rideYaw), fz = -Math.cos(s.rideYaw), f = s.vx * fx + s.vz * fz;
  const want = my > 0 ? v.top * my : v.reverse * my, rate = my === 0 ? v.coast : f * my < 0 ? v.brake : v.accel;
  const speed = s.grounded ? f + Math.max(-rate * DT, Math.min(rate * DT, want - f)) : f;
  s.rideYaw -= mx * v.turn * Math.max(-1, Math.min(1, speed / 5)) * (1 - 0.45 * Math.min(1, Math.abs(speed) / v.top)) * DT;
  if (Math.abs(s.rideYaw) > Math.PI) s.rideYaw -= Math.sign(s.rideYaw) * Math.PI * 2;
  s.vx = -Math.sin(s.rideYaw) * speed; s.vz = -Math.cos(s.rideYaw) * speed;
}

// ---- On the wire

/** Dog: id, owner, position, heading. Sent often, so it is a bare list. */
export type DogRow = [id: number, owner: number, x: number, y: number, z: number, yaw: number];
/** A bolt on its way: where, whose, and how many seconds until it lands. */
export interface Bolt { x: number; y: number; z: number; by: number; wait: number }
