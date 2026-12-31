import * as THREE from "three";
import { FL, MODE, SCOPED, TICK_RATE, clamp, createSim, gunOf, lerp, rideOf, strideLength, type EntitySample, type SimState } from "@winkit/shared";
import type { Shot } from "./film";

/** The gun in the hands of whoever we look through, and how far it is at their eye. `scoped` means there is only the scope to see. */
export interface Hands { sim: SimState; ads: number; scoped: boolean }

/** Ticks over which a recorded walk is measured. */
export const STRIDE = 4;
const HIP_FOV = 90, BEHIND_SCOPE = 0.86, STEEP = 1.5;

/** Somebody else's eyes and hands, rebuilt from recorded poses. */
export class BorrowedEyes {
  private ads = 0; private loading = 0; gait = 0;
  reset(): void { this.ads = this.loading = this.gait = 0; }
  /** What their hands do. Null in a vehicle, where they hold no gun. `before` is their pose `STRIDE` ticks ago. */
  hands(e: EntitySample, before: EntitySample, dt: number): Hands | null {
    const has = (f: number): boolean => (e.flags & f) !== 0, gun = gunOf(e.weapon, e.fit ?? 0), pace = TICK_RATE / STRIDE;
    this.ads += ((has(FL.ads) ? 1 : 0) - this.ads) * (1 - Math.exp(-14 * dt)); this.loading = has(FL.reload) ? this.loading + dt : 0;
    if (rideOf(e.flags)) return null;
    const vx = (e.x - before.x) * pace, vz = (e.z - before.z) * pace, mode = has(FL.slide) ? MODE.slide : has(FL.mantle) ? MODE.mantle : has(FL.climb) ? MODE.climb : createSim().mode;
    const sim: SimState = {
      ...createSim(e.weapon), x: e.x, y: e.y, z: e.z, vx, vy: (e.y - before.y) * pace, vz, yaw: e.yaw, pitch: e.pitch, eye: e.eye, size: e.size, fit: e.fit ?? 0, mode, ammo: gun.magazine,
      grounded: has(FL.grounded) ? 1 : 0, sprint: has(FL.sprint) ? 1 : 0, crouched: has(FL.crouch) ? 1 : 0, megaT: has(FL.mega) ? 1 : 0, reload: has(FL.reload) ? Math.max(0.01, gun.reload - this.loading) : 0, reloadDur: gun.reload,
    };
    if (has(FL.grounded)) this.gait += (Math.hypot(vx, vz) * dt / strideLength({ crouched: has(FL.crouch), sprint: has(FL.sprint), size: e.size })) * Math.PI;
    return { sim, ads: this.ads, scoped: SCOPED.has(e.weapon) && this.ads > BEHIND_SCOPE };
  }
  /** What they see. */
  view(e: EntitySample): Shot {
    const pos = new THREE.Vector3(e.x, e.y + e.eye * e.size, e.z), pitch = clamp(e.pitch, -STEEP, STEEP), k = this.ads * this.ads * (3 - 2 * this.ads), flat = Math.cos(pitch);
    return { from: pos, pos, look: pos.clone().add(new THREE.Vector3(-Math.sin(e.yaw) * flat, Math.sin(pitch), -Math.cos(e.yaw) * flat)), fov: lerp(HIP_FOV, HIP_FOV * gunOf(e.weapon, e.fit ?? 0).zoom, k) };
  }
}

const RIFLING = `varying vec3 at; uniform float span;
void main() {
  float z = at.z / span, turn = atan(at.y, at.x) / 6.28318 + z * 0.7, land = smoothstep(-0.25, 0.25, sin(turn * 6.28318 * 8.0)), rings = 0.94 + 0.06 * sin(at.z * 900.0);
  float glow = 0.02 + 0.5 * exp(-z * 9.0) + 0.05 * land;
  gl_FragColor = vec4(vec3(0.95, 0.97, 1.0) * glow * mix(0.45, 1.0, land) * rings, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
/** The inside of a barrel, its muzzle at the origin and its breech towards +Z, with grooves that wind along it. Daylight comes in at the muzzle. */
export function boreMesh(radius: number, length: number): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(radius, radius, length, 48, 1, true).rotateX(Math.PI / 2).translate(0, 0, length / 2);
  return new THREE.Mesh(geo, new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { span: { value: length } }, vertexShader: "varying vec3 at; void main() { at = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }", fragmentShader: RIFLING }));
}
