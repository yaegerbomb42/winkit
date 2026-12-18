// Camera rigs: cockpit (1st person), chase (3rd person, collision-aware),
// hood, and free/orbit. All read from the vehicle + terrain for no-clip.
import * as THREE from 'three';
import { clamp, lerp } from './noise';

export type CamMode = 0 | 1 | 2 | 3; // cockpit, chase, hood, orbit
export const CAM_NAMES = ['COCKPIT', 'CHASE', 'HOOD', 'ORBIT'];

export class CameraRig {
  camera: THREE.PerspectiveCamera;
  mode: CamMode = 1;
  look = { x: 0, y: 0 }; // free-look offset (mouse / right stick), auto recenters
  private chasePos = new THREE.Vector3();
  private chaseLook = new THREE.Vector3();
  private init = false;
  orbitAngle = 0;
  fovBase = 62;

  constructor(camera: THREE.PerspectiveCamera) { this.camera = camera; }

  cycle() { this.mode = ((this.mode + 1) % 4) as CamMode; this.init = false; }
  reset() { this.init = false; this.look.x = 0; this.look.y = 0; this.chasePos.set(0,0,0); this.chaseLook.set(0,0,0); }

  update(dt: number, v: any, ground: (x: number, z: number) => number, orbitInput: boolean) {
    const speed = Math.hypot(v.vel.x, v.vel.z);
    const fovTarget = this.fovBase + clamp(speed * 0.5, 0, 26) + (v.boosting ? 5 : 0);
    this.camera.fov = lerp(this.camera.fov, fovTarget, 0.08);
    this.camera.updateProjectionMatrix();

    const yaw = v.yaw + this.look.x;
    const fwd = new THREE.Vector3(Math.sin(v.yaw), 0, Math.cos(v.yaw));
    const right = new THREE.Vector3(Math.cos(v.yaw), 0, -Math.sin(v.yaw));
    const carPos = new THREE.Vector3(v.pos.x, v.pos.y, v.pos.z);
    const up = new THREE.Vector3(0, 1, 0);

    if (this.mode === 0) {
      // Cockpit: driver eye inside the glasshouse, left seat, looking out
      // over the dash (car origin sits 0.34 below the wheel centres).
      const eye = carPos.clone()
        .addScaledVector(fwd, -0.16).addScaledVector(right, -0.36);
      eye.y = v.pos.y + 0.80;
      // G-force head sway / push back
      const push = clamp(-v.accelLong * 0.0025, -0.06, 0.06);
      eye.addScaledVector(fwd, push);
      eye.x += Math.sin(performance.now() * 0.011) * clamp(speed * 0.0009, 0, 0.02);
      eye.y += Math.sin(performance.now() * 0.02) * clamp(speed * 0.0012, 0, 0.015);
      this.camera.position.copy(eye);
      // look into the turn apex
      const apex = yaw + clamp(v.yawRate * 0.12 * clamp(speed / 40, 0, 1), -0.35, 0.35);
      const dir = new THREE.Vector3(Math.sin(apex) * Math.cos(this.look.y), -Math.sin(this.look.y), Math.cos(apex) * Math.cos(this.look.y));
      // apply body roll/pitch subtly for a seated feel
      dir.applyAxisAngle(fwd, -v.bodyRoll * 0.5);
      this.camera.up.set(Math.sin(-v.bodyRoll * 0.45), 1, 0).normalize();
      this.camera.lookAt(this.camera.position.clone().add(dir.multiplyScalar(10)));
    } else if (this.mode === 1) {
      // Chase: spring trailing with drift lag + terrain collision pullback
      const back = 6.4 + clamp(speed * 0.055, 0, 3.4);
      const height = 2.55 + clamp(speed * 0.012, 0, 0.8);
      const driftYaw = v.yaw - clamp((v.yawRate * 0.35), -0.5, 0.5);
      const desired = new THREE.Vector3(
        v.pos.x - Math.sin(driftYaw + this.look.x) * back,
        v.pos.y + height + this.look.y * 3,
        v.pos.z - Math.cos(driftYaw + this.look.x) * back
      );
      const g = ground(desired.x, desired.z);
      if (desired.y < g + 1.3) desired.y = g + 1.3;
      if (!this.init) { this.chasePos.copy(desired); this.init = true; }
      this.chasePos.lerp(desired, clamp(dt * 7.5, 0, 1));
      // ensure never underground after smoothing
      const gg = ground(this.chasePos.x, this.chasePos.z);
      if (this.chasePos.y < gg + 1.0) this.chasePos.y = gg + 1.0;
      this.camera.position.copy(this.chasePos);
      this.camera.up.set(0, 1, 0);
      const lookTarget = new THREE.Vector3(v.pos.x, v.pos.y + 1.0, v.pos.z).addScaledVector(fwd, 3);
      this.chaseLook.lerp(lookTarget, clamp(dt * 9, 0, 1));
      this.camera.lookAt(this.chaseLook);
    } else if (this.mode === 2) {
      // Hood / bumper cam
      // sit just above the front of the hood for maximum speed sensation
      const eye = carPos.clone().addScaledVector(fwd, 1.25);
      eye.y = v.pos.y + 0.70;
      this.camera.position.copy(eye);
      this.camera.up.set(Math.sin(-v.bodyRoll * 0.7), 1, 0).normalize();
      const apex = yaw + clamp(v.yawRate * 0.2 * clamp(speed / 40, 0, 1), -0.3, 0.3);
      const dir = new THREE.Vector3(Math.sin(apex), -Math.sin(this.look.y) - 0.05, Math.cos(apex));
      this.camera.lookAt(this.camera.position.clone().add(dir.multiplyScalar(10)));
    } else {
      // Free orbit around car
      this.orbitAngle += dt * 0.35;
      const r = 12;
      const eye = new THREE.Vector3(
        v.pos.x + Math.cos(this.orbitAngle) * r,
        v.pos.y + 6 + this.look.y * 6,
        v.pos.z + Math.sin(this.orbitAngle) * r
      );
      const g = ground(eye.x, eye.z);
      if (eye.y < g + 2) eye.y = g + 2;
      this.camera.position.lerp(eye, clamp(dt * 4, 0, 1));
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(new THREE.Vector3(v.pos.x, v.pos.y + 1, v.pos.z));
      void orbitInput;
    }
    // auto-recenter free look
    const recenter = this.mode === 3 ? 3 : 1.6;
    this.look.x = lerp(this.look.x, 0, clamp(dt * recenter, 0, 1));
    this.look.y = lerp(this.look.y, 0, clamp(dt * recenter, 0, 1));
  }
}
