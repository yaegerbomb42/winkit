// Vehicle physics: fixed-timestep (240 Hz sub-stepped) rigid body with
// 4 independent spring/damper raycast wheels, dual-surface tire model,
// torque-curve powertrain, auto gearbox, boost, anti-roll, and road/tunnel
// guardrail collision. Integrated by the caller at a fixed dt.
import { clamp, lerp } from './noise';
import { RoadNetwork, MODE_SKYWAY, RoadHit } from './road';

export interface SurfaceInfo { h: number; nx: number; ny: number; nz: number; grip: number; roll: number; kind: string; onRoad: boolean; hit: RoadHit | null; }

export const SURFACE_GRIP: Record<string, { grip: number; roll: number }> = {
  asphalt: { grip: 1.0, roll: 0.0 },
  skyway: { grip: 1.0, roll: 0.0 },
  tunnel: { grip: 1.0, roll: 0.0 },
  gravel: { grip: 0.60, roll: 0.030 },
  dirt: { grip: 0.55, roll: 0.034 },
  grass: { grip: 0.62, roll: 0.026 },
  rock: { grip: 0.52, roll: 0.038 },
  snow: { grip: 0.36, roll: 0.020 },
};

const WHEEL_R = 0.34;
const G = 9.81;
const WHEELBASE_HALF = 1.5;
const TRACK_HALF = 0.82;
const REST = 0.36;
const MAX_TRAVEL = 0.30;

const GEARS = [3.4, 2.25, 1.65, 1.25, 0.98, 0.79];
const FINAL = 3.6;
const WHEEL_RADIUS = WHEEL_R;
const MASS = 1250;

function terrainSurface(world: { terrain(x: number, z: number): any }, roads: RoadNetwork, x: number, z: number): SurfaceInfo {
  const { h, hit } = roads.groundHeight(x, z);
  if (hit) {
    const onDeck = Math.abs(hit.lateral) <= hit.halfW + 0.15;
    if (onDeck) {
      const kind = hit.mode === MODE_SKYWAY ? 'skyway' : hit.mode === 2 ? 'tunnel' : 'asphalt';
      // incline along travel direction from deck slope is handled by raycast sampling
      return { h, nx: 0, ny: 1, nz: 0, ...SURFACE_GRIP[kind], kind, onRoad: true, hit };
    }
  }
  const t = world.terrain(x, z);
  const sp = SURFACE_GRIP[t.surface] ?? SURFACE_GRIP.grass;
  return { h: t.h, nx: t.nx, ny: t.ny, nz: t.nz, ...sp, kind: t.surface, onRoad: false, hit: null };
}

interface Wheel {
  x: number; z: number;      // local offsets
  comp: number;              // compression 0..1
  contact: boolean;
  contactH: number; normalY: number; nX: number; nZ: number;
  surface: SurfaceInfo | null;
  spin: number;
  slip: number;
}

export class Vehicle {
  pos = { x: 0, y: 0, z: 0 };
  vel = { x: 0, y: 0, z: 0 };
  forward = { x: 0, z: 1 };
  yaw = 0;
  yawRate = 0;
  bodyRoll = 0; bodyPitch = 0;
  speed = 0; // km/h signed forward
  gear = 1; rpm = 900;
  boost = 1; boosting = false;
  throttle = 0; brake = 0; steer = 0; handbrake = false;
  wheels: Wheel[] = [];
  airborne = false;
  airTime = 0;
  lastImpact = 0;
  onRoad = true;
  surfaceKind = 'asphalt';
  surfaceName = 'HIGHWAY';
  world: any; roads: RoadNetwork;
  private prevForwardSpeed = 0;
  accelLong = 0;
  accelLat = 0;
  rollAngle = 0; pitchAngle = 0; // chassis attitude from terrain normal
  private chassisN = { x: 0, y: 1, z: 0 };

  constructor(world: any, roads: RoadNetwork) {
    this.world = world; this.roads = roads;
    for (const [x, z] of [[-TRACK_HALF, WHEELBASE_HALF], [TRACK_HALF, WHEELBASE_HALF], [-TRACK_HALF, -WHEELBASE_HALF], [TRACK_HALF, -WHEELBASE_HALF]]) {
      this.wheels.push({ x, z, comp: 0.5, contact: false, contactH: 0, normalY: 1, nX: 0, nZ: 0, surface: null, spin: 0, slip: 0 });
    }
    this.forward = { x: 0, z: 1 };
  }

  spawnOnRoad(s0 = 0) {
    // find nearest road sample near the player's current z, or start of road
    let best: any = null; let bd = Infinity;
    for (const s of (this.roads as any).segs) {
      if (s.road !== 0) continue;
      const d = Math.abs(s.s - s0);
      if (d < bd) { bd = d; best = s; }
    }
    if (!best) return;
    this.pos.x = best.x; this.pos.y = best.y + 0.05; this.pos.z = best.z;
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = Math.atan2(best.tx, best.tz);
    this.yawRate = 0; this.bodyRoll = 0; this.bodyPitch = 0;
    this.gear = 1; this.rpm = 900; this.speed = 0; this.boost = 1;
    this.rollAngle = 0; this.pitchAngle = 0;
  }

  reset() {
    this.vel = { x: 0, y: 0, z: 0 }; this.yawRate = 0; this.bodyRoll = 0; this.bodyPitch = 0;
    this.pos.y += 1.2;
  }

  private surfaceAt(x: number, z: number): SurfaceInfo { return terrainSurface(this.world, this.roads, x, z); }

  // one physics sub-step
  step(dt: number) {
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // forward = (sin, cos) so yaw 0 drives +Z
    this.forward.x = sin; this.forward.z = cos;
    const right = { x: cos, z: -sin };

    // --- powertrain ---
    const vLong = this.vel.x * sin + this.vel.z * cos;
    const vLat = this.vel.x * right.x + this.vel.z * right.z;
    this.speed = vLong * 3.6;
    const absSpeed = Math.abs(vLong);
    // torque curve (peaks around 5200 rpm)
    const gearRatio = GEARS[clamp(this.gear, 1, GEARS.length) - 1] * FINAL;
    const wheelRpm = (absSpeed / (2 * Math.PI * WHEEL_RADIUS)) * 60 * gearRatio * (this.gear === 0 ? 3.2 : 1);
    this.rpm = clamp(Math.max(900, wheelRpm), 800, 7600);
    const tq = (rpm: number) => {
      const n = rpm / 7600;
      return 1 - 1.35 * Math.pow(n - 0.62, 2) * 2.2;
    };
    let driveForce = 0;
    const gearMult = [1.9, 1.42, 1.08, 0.86, 0.72, 0.62][this.gear - 1] ?? 0.62;
    if (this.throttle > 0.01) driveForce += this.throttle * Math.max(0.2, tq(this.rpm)) * 5200 * gearMult;
    if (this.airborne) driveForce *= 0.12;
    this.boosting = this.boost > 0.01 && this.throttle > 0.5 && !this.handbrake;
    if (this.boosting) {
      driveForce *= 1.65;
      this.boost = Math.max(0, this.boost - dt * 0.10);
    } else {
      this.boost = Math.min(1, this.boost + dt * 0.035);
    }
    // aero drag (F = 1.6 v^2) + rolling resistance on the surface type
    const dragF = 1.62 * vLong * absSpeed;
    const rollF = (this.onRoad ? 0.02 : 0.055) * MASS * G * (absSpeed > 0.2 ? 1 : 0);
    let longForce = driveForce - dragF - Math.sign(vLong) * rollF;
    // braking
    if (this.brake > 0.01) {
      const bf = this.brake * 10500 * (this.onRoad ? 1 : 0.75);
      longForce -= Math.sign(vLong) * bf * (Math.abs(vLong) > 0.4 ? 1 : 0);
    }
    if (this.handbrake) {
      longForce -= Math.sign(vLong) * (this.onRoad ? 6000 : 2500) * (Math.abs(vLong) > 0.4 ? 1 : 0);
    }
    if (this.airborne) longForce += 0;
    const aLong = longForce / MASS;
    this.accelLong = lerp(this.accelLong, aLong, 0.08);
    this.vel.x += sin * aLong * dt;
    this.vel.z += cos * aLong * dt;

    // --- steering ---
    const speedFactor = clamp(absSpeed / 55, 0, 1);
    const maxSteer = lerp(0.62, 0.055, Math.pow(speedFactor, 0.75));
    const steerInput = this.steer;
    const steerAngle = steerInput * maxSteer;
    // bicycle-model yaw from front wheel angle
    if (!this.airborne) {
      const grip = this.onRoad ? 1 : 0.82;
      const turn = (vLong / (WHEELBASE_HALF * 2)) * Math.tan(steerAngle) * grip;
      const handbrakeSlide = this.handbrake ? 0.45 : 1;
      this.yawRate = lerp(this.yawRate, turn * handbrakeSlide, 0.35);
    } else {
      this.yawRate *= 0.985;
    }
    this.yaw += this.yawRate * dt;

    // --- lateral grip / drift ---
    const gripBase = this.onRoad ? (this.handbrake ? 0.55 : 1) : 0.78;
    const gripSkill = this.onRoad ? 1 : (this.surfaceKind === 'snow' ? 0.45 : 0.72);
    const latGrip = clamp(gripBase * gripSkill, 0, 1);
    const latKill = this.airborne ? 0.4 : lerp(2.6, 13.0, latGrip) * (this.handbrake ? 0.5 : 1);
    const dvLat = -vLat * Math.min(1, latKill * dt);
    this.vel.x += right.x * dvLat; this.vel.z += right.z * dvLat;
    this.accelLat = dvLat / Math.max(dt, 1e-4);

    // --- gravity ---
    this.vel.y += -G * dt;
    // impose a hard speed cap so we never explode numerically
    const hv = Math.hypot(this.vel.x, this.vel.z);
    const maxV = this.onRoad ? 82 : 52;
    if (hv > maxV) { this.vel.x *= maxV / hv; this.vel.z *= maxV / hv; }

    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.pos.y += this.vel.y * dt;

    // --- wheels: raycast suspension + ground contact ---
    let anyContact = false;
    let sumSurf = 0;
    let tiltX = 0, tiltZ = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const wx = this.pos.x + w.x * cos + w.z * sin;
      const wz = this.pos.z - w.x * sin + w.z * cos;
      const s = this.surfaceAt(wx, wz);
      w.surface = s;
      const anchorY = this.pos.y;
      const ground = s.h;
      const gap = anchorY - ground - WHEEL_R;
      if (gap < REST + MAX_TRAVEL * 0.5) {
        w.contact = true; anyContact = true;
        w.contactH = ground; w.normalY = s.ny; w.nX = s.nx; w.nZ = s.nz;
        const compression = clamp(REST - gap, 0, MAX_TRAVEL + REST);
        w.comp = compression / (REST + MAX_TRAVEL);
        sumSurf += (s.grip);
        tiltX += s.nx * (w.x < 0 ? -1 : 1);
        tiltZ += s.nz;
      } else {
        w.contact = false;
        w.comp = 0;
      }
    }

    // chassis support: if wheels touch, push body up on spring/damper
    if (anyContact) {
      this.airborne = false; this.airTime = 0;
      // ground height = average of contacting wheel heights under wheels
      let gh = 0, gn = { x: 0, y: 0, z: 0 }, n = 0;
      let bestH = -Infinity;
      for (const w of this.wheels) {
        if (!w.contact || !w.surface) continue;
        gh += w.contactH; gn.x += w.nX; gn.y += w.normalY; gn.z += w.nZ; n++;
        bestH = Math.max(bestH, w.contactH);
      }
      gh /= n;
      const inv = 1 / (Math.hypot(gn.x, gn.y, gn.z) || 1);
      const nY = gn.y * inv;
      // spring-damper along normal
      const targetH = gh + WHEEL_R + REST - 0.02;
      const pen = targetH - this.pos.y;
      const k = 3600, damp = 380;
      let accel = k * pen - damp * this.vel.y;
      // limit upward correction
      accel = clamp(accel, -G * 3, 140);
      this.vel.y += accel * dt;
      if (this.pos.y < gh + WHEEL_R * 0.75) { this.pos.y = gh + WHEEL_R * 0.75; if (this.vel.y < 0) this.vel.y = 0; }
      if (this.vel.y < -1) {
        // landing thud intensity
        if (this.vel.y < -7) this.lastImpact = Math.min(1, -this.vel.y / 22);
      }
      this.chassisN = { x: gn.x * inv, y: nY, z: gn.z * inv };
      // slope gravity (drive feel on hills)
      const slopeF = -this.chassisN.x * sin - this.chassisN.z * cos;
      this.vel.x += sin * slopeF * G * dt * 0.9;
      this.vel.z += cos * slopeF * G * dt * 0.9;
      // attitude
      this.pitchAngle = lerp(this.pitchAngle, -Math.asin(clamp(this.chassisN.z, -1, 1)), 0.14);
      this.rollAngle = lerp(this.rollAngle, Math.asin(clamp(this.chassisN.x, -1, 1)), 0.14);
      this.onRoad = this.wheels.some(w => w.surface?.onRoad);
      const srfc = this.wheels[0].surface ?? this.wheels[1].surface ?? this.wheels[2].surface;
      if (srfc) { this.surfaceKind = srfc.onRoad ? (srfc.kind === 'asphalt' ? 'asphalt' : srfc.kind) : srfc.kind; }
    } else {
      this.airborne = true; this.airTime += dt;
      this.pitchAngle = lerp(this.pitchAngle, clamp(-this.vel.y * 0.012, -0.35, 0.35), 0.02);
      this.rollAngle = lerp(this.rollAngle, 0, 0.02);
    }
    // surface name for the HUD
    const q = this.roads.query(this.pos.x, this.pos.z, 16);
    this.surfaceName = this.roads.surfaceName(q);

    // --- guardrail collision on structures ---
    this.collideStructures();

    // --- auto gearbox ---
    const targetGear = clamp(Math.floor(this.rpm / 5200) + 1 + (this.throttle > 0.9 ? 1 : 0), 1, GEARS.length);
    if (!this.airborne && Math.abs(vLong) < 0.5 && this.throttle < 0.05) { this.gear = 1; }
    else if (this.throttle > 0.05) {
      if (this.rpm > 6800) this.gear = Math.min(GEARS.length, this.gear + 1);
      else if (targetGear < this.gear) this.gear = targetGear;
    }

    // wheel spin for visuals
    for (const w of this.wheels) w.spin += (vLong / WHEEL_R) * dt;
  }

  private collideStructures() {
    const q = this.roads.query(this.pos.x, this.pos.z, this.roads.mainHalfW + 6);
    if (!q) return;
    const railLimit = q.halfW + 0.6;
    const isStructure = q.mode === MODE_SKYWAY;
    const inTunnel = q.mode === 2;
    const lat = q.lateral;
    const bodyLimit = q.halfW - 0.35;
    if (Math.abs(lat) > bodyLimit && (isStructure || inTunnel)) {
      // push back toward centerline, kill lateral velocity
      const sign = Math.sign(lat) || 1;
      const over = Math.abs(lat) - bodyLimit;
      const nx = q.nx, nz = q.nz;
      this.pos.x -= nx * sign * over; this.pos.z -= nz * sign * over;
      const vn = this.vel.x * nx + this.vel.z * nz;
      if (vn * sign > 0) {
        this.vel.x -= nx * vn * 1.25; this.vel.z -= nz * vn * 1.25;
        this.lastImpact = Math.max(this.lastImpact, Math.min(1, Math.abs(vn) / 18));
        this.yawRate *= 0.5;
      }
    } else if (!isStructure && !inTunnel && Math.abs(lat) > q.halfW + 0.5 && Math.abs(lat) < q.halfW + 0.5 + 0.9) {
      // low guardrail on surface road: soft nudge, but keep gaps open elsewhere
      const noGap = Math.floor(q.s / 60) % 5 !== 3;
      if (noGap) {
        const sign = Math.sign(lat) || 1;
        const over = Math.abs(lat) - (q.halfW + 0.5);
        this.pos.x -= q.nx * sign * over; this.pos.z -= q.nz * sign * over;
        const vn = this.vel.x * q.nx + this.vel.z * q.nz;
        if (vn * sign > 0) { this.vel.x -= q.nx * vn * 0.8; this.vel.z -= q.nz * vn * 0.8; }
      }
    }
    void railLimit;
  }
}
