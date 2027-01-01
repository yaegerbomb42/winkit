import * as THREE from "three";
import type { V } from "./kit";
import { EJECT, GRIP_POS, GUARD_POS, MAG_POS, MUZZLE, OPTIC_Y } from "./rifle";

/* How each weapon is built and held. Metres, -Z is forward, the origin is where the right hand is. */
export interface Hold {
  muzzle: THREE.Vector3; eject: THREE.Vector3; grip: THREE.Vector3; guard: THREE.Vector3; mag: THREE.Vector3;
  /** First person: resting place, height of the sight line, distance when aiming, and how the left hand turns to hold it. */
  hip: V; sight: number; /** Sights that sit beside the weapon. */ sightX?: number; adsZ: number; left: V;
  /** Third person: shift from where a rifle would be. */
  shift: V;
  /** Push back and climb per shot. */
  kick: number; climb: number;
}
export const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
export const HOLDS: readonly Hold[] = [
  { muzzle: MUZZLE, eject: EJECT, grip: GRIP_POS, guard: GUARD_POS, mag: MAG_POS, hip: [0.108, -0.148, -0.345], sight: OPTIC_Y, adsZ: -0.15, left: [0, 0, 0], shift: [0, 0, 0], kick: 1, climb: 1 },
  { muzzle: v(0, 0.034, -0.95), eject: v(0.02, 0.05, -0.1), grip: v(0, -0.03, 0.02), guard: v(0, 0.0, -0.36), mag: v(0, -0.05, -0.12), hip: [0.112, -0.135, -0.33], sight: 0.0735, adsZ: -0.13, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.6, climb: 3.4 },
  { muzzle: v(0, 0.02, -0.7), eject: v(0, 0, 0), grip: v(0, 0, -0.1), guard: v(0, -0.02, -0.5), mag: v(0.1, -0.2, 0.2), hip: [0.07, -0.11, -0.3], sight: 0.105, sightX: -0.05, adsZ: -0.24, left: [0.2, 0.25, 1.35], shift: [0, 0, -0.06], kick: 0.6, climb: 0.5 },
  { muzzle: v(0, 0.2, -0.12), eject: v(0, 0, 0), grip: v(0, 0, 0.02), guard: v(-0.3, -0.22, -0.02), mag: v(-0.1, -0.1, 0), hip: [0.21, -0.21, -0.5], sight: 0.17, sightX: -0.15, adsZ: -0.46, left: [0, 0, 0], shift: [0.13, 0.06, -0.02], kick: 0, climb: 0 },
  { muzzle: v(0, 0.045, -0.33), eject: v(0.045, 0.02, -0.08), grip: GRIP_POS, guard: v(-0.012, -0.004, -0.13), mag: v(0, -0.07, -0.06), hip: [0.118, -0.135, -0.36], sight: 0.135, adsZ: -0.33, left: [0, 0, 0], shift: [0.02, -0.06, 0.03], kick: 0.35, climb: 0.3 },
  { muzzle: v(0, 0.17, -0.05), eject: v(0, 0, 0), grip: v(0, 0, 0.02), guard: v(-0.26, -0.12, -0.12), mag: v(-0.1, -0.1, 0), hip: [0.17, -0.17, -0.42], sight: 0.13, sightX: -0.1, adsZ: -0.4, left: [0, 0, 0], shift: [0.1, 0.02, -0.04], kick: 0, climb: 0 },
  { muzzle: v(0, 0.027, -0.15), eject: v(0.014, 0.038, -0.036), grip: v(0, -0.045, 0.022), guard: v(-0.014, -0.05, 0.012), mag: v(0, -0.09, 0.05), hip: [0.1, -0.12, -0.36], sight: 0.0457, adsZ: -0.3, left: [0, 0, 0.12], shift: [0.04, 0, -0.14], kick: 1.1, climb: 1.2 },
  { muzzle: v(0, 0.05, -0.73), eject: v(0.024, 0.044, -0.085), grip: GRIP_POS, guard: v(0, 0.008, -0.4), mag: v(0, -0.02, -0.12), hip: [0.112, -0.138, -0.33], sight: 0.083, adsZ: -0.16, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.7, climb: 2.8 },
  { muzzle: v(0, 0.034, -0.36), eject: v(0.02, 0.04, -0.09), grip: GRIP_POS, guard: v(-0.004, 0.002, -0.2), mag: v(0, -0.09, -0.13), hip: [0.108, -0.132, -0.33], sight: 0.0855, adsZ: -0.2, left: [0, 0, 0], shift: [0, 0, 0.02], kick: 0.75, climb: 0.8 },
  { muzzle: v(0, 0.038, -0.85), eject: v(0.024, 0.044, -0.085), grip: GRIP_POS, guard: v(0, 0.012, -0.33), mag: v(0, -0.05, -0.108), hip: [0.112, -0.142, -0.34], sight: 0.112, adsZ: -0.13, left: [0, 0, 0], shift: [0, 0, 0], kick: 1.9, climb: 1.9 },
  { muzzle: v(0, 0.036, -0.25), eject: v(0, 0, 0), grip: v(0, -0.045, 0.022), guard: v(-0.014, -0.05, 0.012), mag: v(-0.02, -0.02, -0.05), hip: [0.1, -0.12, -0.36], sight: 0.0598, adsZ: -0.3, left: [0, 0, 0.12], shift: [0.04, 0, -0.14], kick: 2.4, climb: 3.6 },
  { muzzle: v(0, 0.052, -0.46), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, 0.016, -0.32), mag: v(0, -0.03, -0.12), hip: [0.118, -0.16, -0.34], sight: 0.1225, adsZ: -0.24, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.3, climb: 2.4 },
  // Light machine gun, burst rifle, double barrel, crossbow, silenced carbine, lever-action, machine pistol, charge rifle
  { muzzle: v(0, 0.042, -0.815), eject: v(0.03, 0.018, -0.1), grip: GRIP_POS, guard: v(0, 0.004, -0.4), mag: v(-0.014, -0.06, -0.14), hip: [0.118, -0.152, -0.32], sight: 0.111, adsZ: -0.17, left: [0, 0, 0], shift: [0, 0, 0], kick: 1.15, climb: 0.8 },
  { muzzle: v(0, 0.038, -0.59), eject: v(0.028, 0.036, 0.13), grip: GRIP_POS, guard: v(0, 0.018, -0.28), mag: v(0, -0.08, 0.13), hip: [0.11, -0.15, -0.36], sight: 0.1235, adsZ: -0.21, left: [0, 0, 0], shift: [0, 0, -0.05], kick: 0.95, climb: 0.9 },
  { muzzle: v(0, 0.044, -0.705), eject: v(0, 0.05, -0.08), grip: GRIP_POS, guard: v(0, 0.012, -0.27), mag: v(0, 0.044, -0.06), hip: [0.112, -0.135, -0.33], sight: 0.0685, adsZ: -0.2, left: [0, 0, 0], shift: [0, 0, 0], kick: 3.2, climb: 3.3 },
  { muzzle: v(0, 0.055, -0.44), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, -0.006, -0.28), mag: v(-0.03, 0.02, -0.1), hip: [0.115, -0.15, -0.34], sight: 0.108, adsZ: -0.19, left: [0, 0, 0], shift: [0, 0, 0], kick: 1.3, climb: 1 },
  { muzzle: v(0, 0.038, -0.535), eject: v(0.024, 0.044, -0.085), grip: GRIP_POS, guard: v(0, 0.018, -0.265), mag: v(0, -0.07, -0.12), hip: [0.108, -0.138, -0.34], sight: 0.092, adsZ: -0.18, left: [0, 0, 0], shift: [0, 0, 0.01], kick: 0.65, climb: 0.7 },
  { muzzle: v(0, 0.048, -0.76), eject: v(0.02, 0.06, -0.09), grip: GRIP_POS, guard: v(0, 0.01, -0.3), mag: v(0.02, 0.0, -0.085), hip: [0.112, -0.138, -0.33], sight: 0.0815, adsZ: -0.17, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.3, climb: 2.5 },
  { muzzle: v(0, 0.036, -0.23), eject: v(0.024, 0.04, -0.045), grip: v(0, -0.045, 0.022), guard: v(-0.004, -0.006, -0.128), mag: v(0, -0.1, 0.03), hip: [0.102, -0.125, -0.36], sight: 0.084, adsZ: -0.27, left: [0, 0, 0], shift: [0.03, 0, -0.1], kick: 0.8, climb: 1.1 },
  { muzzle: v(0, 0.042, -0.735), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, -0.004, -0.34), mag: v(0, -0.05, -0.12), hip: [0.118, -0.155, -0.34], sight: 0.119, adsZ: -0.1, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.5, climb: 2 },
  // Ninja stars, smoke machine, blowgun
  { muzzle: v(0, 0.08, -0.12), eject: v(0, 0, 0), grip: v(0, 0, 0.02), guard: v(-0.28, -0.2, -0.02), mag: v(-0.1, -0.1, 0), hip: [0.17, -0.13, -0.42], sight: 0.13, sightX: -0.13, adsZ: -0.42, left: [0, 0, 0], shift: [0.12, 0.05, -0.04], kick: 0, climb: 0 },
  { muzzle: v(0, 0.036, -0.34), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, -0.045, -0.17), mag: v(-0.05, 0.05, -0.08), hip: [0.125, -0.15, -0.36], sight: 0.115, adsZ: -0.24, left: [0, 0, 0], shift: [0.02, -0.03, 0], kick: 0.4, climb: 0.3 },
  { muzzle: v(0, 0.03, -0.99), eject: v(0, 0, 0), grip: v(0, -0.02, 0.02), guard: v(0, -0.004, -0.3), mag: v(0.02, 0, -0.2), hip: [0.09, -0.115, -0.34], sight: 0.072, adsZ: -0.2, left: [0, 0, 0], shift: [-0.05, 0.08, 0.02], kick: 0.5, climb: 0.3 },
  // Observatory glass, six-foot rifle, desert scope, slug lance, whisper needle, saddle glass, coil eye, stitch scope, quarrel glass, needle drum
  { muzzle: v(0, 0.042, -1.02), eject: v(0.02, 0.05, -0.1), grip: v(0, -0.03, 0.02), guard: v(0, 0.0, -0.38), mag: v(0, -0.05, -0.12), hip: [0.112, -0.14, -0.34], sight: 0.116, adsZ: -0.12, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.7, climb: 3.5 },
  { muzzle: v(0, 0.046, -1.83), eject: v(0.022, 0.052, -0.11), grip: v(0, -0.03, 0.02), guard: v(0, 0.004, -0.5), mag: v(0, -0.055, -0.13), hip: [0.12, -0.15, -0.36], sight: 0.12, adsZ: -0.12, left: [0, 0, 0], shift: [0.02, -0.02, 0.04], kick: 3.1, climb: 3.8 },
  { muzzle: v(0, 0.034, -0.78), eject: v(0.016, 0.042, -0.04), grip: v(0, -0.045, 0.022), guard: v(-0.014, -0.05, 0.012), mag: v(0, -0.08, 0.03), hip: [0.1, -0.12, -0.36], sight: 0.101, adsZ: -0.22, left: [0, 0, 0.12], shift: [0.04, 0, -0.12], kick: 2.5, climb: 3.2 },
  { muzzle: v(0, 0.046, -0.92), eject: v(0.022, 0.046, -0.09), grip: GRIP_POS, guard: v(0, 0.01, -0.38), mag: v(0, -0.02, -0.12), hip: [0.112, -0.138, -0.33], sight: 0.114, adsZ: -0.14, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.8, climb: 2.9 },
  { muzzle: v(0, 0.04, -0.86), eject: v(0.02, 0.044, -0.09), grip: GRIP_POS, guard: v(0, 0.012, -0.32), mag: v(0, -0.06, -0.11), hip: [0.11, -0.138, -0.34], sight: 0.114, adsZ: -0.14, left: [0, 0, 0], shift: [0, 0, 0], kick: 1.6, climb: 1.7 },
  { muzzle: v(0, 0.046, -0.95), eject: v(0.02, 0.06, -0.09), grip: GRIP_POS, guard: v(0, 0.01, -0.32), mag: v(0.02, 0.0, -0.085), hip: [0.112, -0.138, -0.33], sight: 0.114, adsZ: -0.15, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.3, climb: 2.5 },
  { muzzle: v(0, 0.044, -0.96), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, -0.002, -0.36), mag: v(0, -0.05, -0.12), hip: [0.118, -0.155, -0.34], sight: 0.13, adsZ: -0.11, left: [0, 0, 0], shift: [0, 0, 0], kick: 2.5, climb: 2.1 },
  { muzzle: v(0, 0.04, -0.88), eject: v(0.026, 0.04, 0.1), grip: GRIP_POS, guard: v(0, 0.014, -0.3), mag: v(0, -0.07, 0.1), hip: [0.11, -0.148, -0.35], sight: 0.118, adsZ: -0.16, left: [0, 0, 0], shift: [0, 0, -0.03], kick: 1.2, climb: 1.1 },
  { muzzle: v(0, 0.04, -0.42), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, -0.004, -0.24), mag: v(-0.03, 0.02, -0.08), hip: [0.115, -0.15, -0.34], sight: 0.097, adsZ: -0.18, left: [0, 0, 0], shift: [0, 0, 0], kick: 1.3, climb: 1 },
  { muzzle: v(0, 0.036, -0.78), eject: v(0.022, 0.04, -0.08), grip: GRIP_POS, guard: v(0, 0.008, -0.26), mag: v(0, -0.06, -0.1), hip: [0.108, -0.136, -0.34], sight: 0.11, adsZ: -0.16, left: [0, 0, 0], shift: [0, 0, 0.01], kick: 1.1, climb: 1.2 },
  // Rivet gun
  { muzzle: v(0, 0.04, -0.43), eject: v(0, 0, 0), grip: GRIP_POS, guard: v(0, 0.0, -0.2), mag: v(0, -0.06, -0.14), hip: [0.112, -0.142, -0.35], sight: 0.1, adsZ: -0.2, left: [0, 0, 0], shift: [0, 0, -0.02], kick: 1.4, climb: 1.2 },
];
