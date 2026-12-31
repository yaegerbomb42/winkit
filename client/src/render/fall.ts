import * as THREE from "three";
import { clamp, lerp } from "@winkit/shared";

/** Seconds until a body lies still. */
export const FALL_TIME = 0.95;
const smooth = (t: number): number => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };
const BACK = 0.36, LYING = 0.15, Y = new THREE.Vector3(0, 1, 0);

/** Where a falling body's parts are going. Body space; `k` of each says how far it has left the pose it was shot in. */
export interface Fallen {
  /** How far the body has let go, 0 to 1. */ k: number; hips: THREE.Vector3; chest: THREE.Vector3; head: THREE.Vector3; /** Turns the upright body into the falling one. */ turn: THREE.Quaternion; neck: THREE.Quaternion;
  feet: [THREE.Vector3, THREE.Vector3]; toes: [THREE.Quaternion, THREE.Quaternion]; hands: [THREE.Vector3, THREE.Vector3]; /** How far feet and hands have let go. */ legs: number; arms: number;
}
const v = (): THREE.Vector3 => new THREE.Vector3(), q = (): THREE.Quaternion => new THREE.Quaternion();
export const fallen = (): Fallen => ({ k: 0, hips: v(), chest: v(), head: v(), turn: q(), neck: q(), feet: [v(), v()], toes: [q(), q()], hands: [v(), v()], legs: 0, arms: 0 });
const axis = v(), up = v(), across = v(), roll = q(), nod = q(), tip = new THREE.Euler();

/**
 * A body `t` seconds after the last shot, falling towards (dx, dz): the knees give way, the trunk goes over, the head follows,
 * and everything comes to rest a little after it lands. `luck`, -1 to 1, makes no two of them lie alike.
 */
export function fallAt(t: number, dx: number, dz: number, hip: number, luck: number, out: Fallen): Fallen {
  const knees = smooth(t / 0.34), over = clamp((t - 0.06) / 0.52, 0, 1) ** 1.9, late = clamp((t - 0.12) / 0.52, 0, 1) ** 1.9, rest = t > 0.58 ? Math.exp(-(t - 0.58) * 9) * Math.sin((t - 0.58) * 19) : 0, jerk = Math.sin(Math.PI * clamp(t / 0.3, 0, 1)) * 0.16;
  const flat = Math.PI / 2 - 0.05; axis.set(dz, 0, -dx).normalize(); across.set(-dz, 0, dx); // Left of the way they fall
  out.k = smooth(t / 0.22); out.legs = smooth((t - 0.16) / 0.42); out.arms = smooth((t - 0.05) / 0.4);
  // Shot from the side they roll on to their back or belly rather than balance on a shoulder
  roll.setFromAxisAngle(Y, -dx * 0.95 * over + luck * 0.35 * over); out.turn.setFromAxisAngle(axis, over * flat + jerk).multiply(roll);
  const y = lerp(lerp(hip, hip * 0.66, knees), LYING, over) + rest * 0.025; out.hips.set(dx * (0.1 * knees + 0.26 * over), y, dz * (0.1 * knees + 0.26 * over));
  up.copy(Y).applyAxisAngle(axis, over * flat + jerk); out.chest.copy(out.hips).addScaledVector(up, BACK); out.chest.y = Math.max(LYING + 0.015, out.chest.y) + rest * 0.03;
  up.copy(Y).applyAxisAngle(axis, late * flat - jerk * 0.6); out.head.copy(out.chest).addScaledVector(up, 0.35); out.head.y = Math.max(0.115, out.head.y) + rest * 0.02;
  out.neck.setFromAxisAngle(axis, late * flat).multiply(roll).multiply(nod.setFromEuler(tip.set(0, luck * 0.8 * late, luck * 0.2 * late)));
  up.set(dx, 0, dz);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1, straight = i === (luck > 0 ? 1 : 0), side = dz > 0.2 ? s : dz < -0.2 ? -s : s * (dx > 0 ? 1 : -1) * 0.8; // Which side of the fall this limb ends on
    out.feet[i].copy(out.hips).addScaledVector(up, straight ? -0.84 : -0.55 - Math.abs(luck) * 0.12).addScaledVector(across, side * (straight ? 0.13 : 0.24)).setY(0.075);
    out.toes[i].copy(out.turn).multiply(nod.setFromEuler(tip.set(-0.5, -s * (straight ? 0.5 : 0.9), 0)));
    out.hands[i].copy(out.chest).addScaledVector(up, straight ? 0.34 : -0.2 + luck * 0.1).addScaledVector(across, side * (straight ? 0.36 : 0.47)).setY(0.055 + rest * 0.02);
  }
  return out;
}
