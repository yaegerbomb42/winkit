// Vehicle physics: fixed-timestep (240 Hz sub-stepped) rigid body with
// 4 independent spring/damper raycast wheels, dual-surface tire model,
// torque-curve powertrain, auto gearbox, boost, anti-roll, and road/tunnel
// guardrail collision. Integrated by the caller at a fixed dt.
import { clamp, lerp } from './noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL, MODE_SURFACE, RoadHit } from './road';

export interface SurfaceInfo { h: number; nx: number; ny: number; nz: number; grip: number; roll: number; kind: string; onRoad: boolean; hit: RoadHit | null; }

export const SURFACE_GRIP: Record<string, { grip: number; roll: number }> = {
  asphalt: { grip: 1.0, roll: 0.0 },
  skyway: { grip: 1.0, roll: 0.0 },
  tunnel: { grip: 1.0, roll: 0.0 },
  gravel: { grip: 0.62, roll: 0.024 },
  dirt: { grip: 0.58, roll: 0.028 },
  grass: { grip: 0.64, roll: 0.022 },
  rock: { grip: 0.56, roll: 0.032 },
  snow: { grip: 0.38, roll: 0.018 },
};

const WHEEL_R = 0.34;
const G = 9.81;
const WHEELBASE_HALF = 1.5;
const TRACK_HALF = 0.82;
const REST = 0.36;
const MAX_TRAVEL = 0.30;

const GEARS = [3.4, 2.25, 1.65, 1.25, 0.98, 0.79];
const FINAL = 3.6;
const MASS = 1250;

function terrainSurface(world: { terrain(x: number, z: number): any }, roads: RoadNetwork, x: number, z: number): SurfaceInfo {
  const { h, hit } = roads.groundHeight(x, z);
  if (hit) {
    const onDeck = Math.abs(hit.lateral) <= hit.halfW + 0.15;
    if (onDeck) {
      const kind = hit.mode === MODE_SKYWAY ? 'skyway' : hit.mode === MODE_TUNNEL ? 'tunnel' : 'asphalt';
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
  lastImpact = 0;       // strength of the most recent impact event (0..1)
  impactCount = 0;      // total impact events — listeners diff this to trigger audio
  private impactCooldown = 0;
  onRoad = true;
  surfaceKind = 'asphalt';
  surfaceName = 'HIGHWAY';
  world: any; roads: RoadNetwork;
  private prevForwardSpeed = 0;
  accelLong = 0;
  accelLat = 0;
  rollAngle = 0; pitchAngle = 0; // chassis attitude from terrain normal
  private chassisN = { x: 0, y: 1, z: 0 };
  stuckTime = 0;

  constructor(world: any, roads: RoadNetwork) {
    this.world = world; this.roads = roads;
    for (const [x, z] of [[-TRACK_HALF, WHEELBASE_HALF], [TRACK_HALF, WHEELBASE_HALF], [-TRACK_HALF, -WHEELBASE_HALF], [TRACK_HALF, -WHEELBASE_HALF]]) {
      this.wheels.push({ x, z, comp: 0.5, contact: false, contactH: 0, normalY: 1, nX: 0, nZ: 0, surface: null, spin: 0, slip: 0 });
    }
    this.forward = { x: 0, z: 1 };
  }

  spawnOnRoad(s0 = 0, preferX?: number, preferZ?: number) {
    // find nearest road sample
    let best: any = null; let bd = Infinity;
    for (const s of (this.roads as any).segs) {
      let d: number;
      if (preferX !== undefined && preferZ !== undefined) {
        const dx = s.x - preferX, dz = s.z - preferZ;
        d = dx * dx + dz * dz;
        if (s.road !== 0) d += 25; // slight preference for main road when equidistant
      } else {
        d = s.road === 0 ? Math.abs(s.s - s0) : Math.abs(s.s - s0) + 5000;
      }
      if (d < bd) { bd = d; best = s; }
    }
    if (!best) return;
    this.pos.x = best.x; this.pos.y = best.y + 0.8; this.pos.z = best.z;
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = Math.atan2(best.tx, best.tz);
    this.yawRate = 0; this.bodyRoll = 0; this.bodyPitch = 0;
    this.gear = 1; this.rpm = 900; this.speed = 0; this.boost = 1;
    this.rollAngle = 0; this.pitchAngle = 0;
    this.stuckTime = 0;
    this.airborne = false;
  }

  reset() {
    this.vel = { x: 0, y: 0, z: 0 }; this.yawRate = 0; this.bodyRoll = 0; this.bodyPitch = 0;
    this.pos.y += 1.2;
    this.stuckTime = 0;
  }

  private surfaceAt(x: number, z: number): SurfaceInfo { return terrainSurface(this.world, this.roads, x, z); }

  // Register one discrete impact event (landing, guardrail strike). Debounced
  // by cooldown so a single scrape never fires hundreds of events, and counted
  // so listeners can detect *new* impacts regardless of strength — repeat
  // landings at the same strength must keep registering.
  private registerImpact(strength: number) {
    if (strength <= 0.03 || this.impactCooldown > 0) return;
    this.lastImpact = Math.min(1, strength);
    this.impactCount++;
    this.impactCooldown = 0.12;
  }

  // one physics sub-step
  step(dt: number) {
    if (this.impactCooldown > 0) this.impactCooldown -= dt;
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
    const wheelRpm = (absSpeed / (2 * Math.PI * WHEEL_R)) * 60 * gearRatio * (this.gear === 0 ? 3.2 : 1);
    this.rpm = clamp(Math.max(900, wheelRpm), 800, 7600);
    const tq = (rpm: number) => {
      const n = rpm / 7600;
      return 1 - 1.35 * Math.pow(n - 0.62, 2) * 2.2;
    };
    let driveForce = 0;
    const gearMult = [1.9, 1.42, 1.08, 0.86, 0.72, 0.62][this.gear - 1] ?? 0.62;
    if (this.throttle > 0.01) driveForce += this.throttle * Math.max(0.2, tq(this.rpm)) * 5200 * gearMult;
    if (this.airborne) driveForce *= 0.12;
    this.boosting = this.boost > 0.01 && this.throttle > 0.5 && !this.handbrake && this.brake < 0.2;
    if (this.boosting) {
      driveForce *= 1.65;
      this.boost = Math.max(0, this.boost - dt * 0.10);
    } else {
      this.boost = Math.min(1, this.boost + dt * 0.035);
    }
    // aero drag (F = 1.6 v^2) + rolling resistance
    const dragF = 1.62 * vLong * absSpeed;
    const rollF = (this.onRoad ? 0.018 : 0.035) * MASS * G * (absSpeed > 0.2 ? 1 : 0);
    let longForce = driveForce - dragF - Math.sign(vLong) * rollF;
    // braking / reverse
    if (this.brake > 0.01) {
      if (absSpeed > 1.2) {
        const bf = this.brake * 10500 * (this.onRoad ? 1 : 0.75);
        longForce -= Math.sign(vLong) * bf;
      } else {
        // reverse
        longForce -= this.brake * 4200;
      }
    }
    if (this.handbrake) {
      longForce -= Math.sign(vLong) * (this.onRoad ? 6000 : 2500) * (absSpeed > 0.4 ? 1 : 0);
    }
    const aLong = longForce / MASS;
    this.accelLong = lerp(this.accelLong, aLong, 0.08);
    this.vel.x += sin * aLong * dt;
    this.vel.z += cos * aLong * dt;

    // --- steering ---
    const speedFactor = clamp(absSpeed / 55, 0, 1);
    const maxSteer = lerp(0.62, 0.055, Math.pow(speedFactor, 0.75));
    const steerInput = this.steer;
    const steerAngle = steerInput * maxSteer;
    // bicycle-model yaw from front wheel angle (positive steerInput = turn right)
    if (!this.airborne) {
      const grip = this.onRoad ? 1 : 0.85;
      const turn = -(vLong / (WHEELBASE_HALF * 2)) * Math.tan(steerAngle) * grip;
      const handbrakeSlide = this.handbrake ? 1.2 : 1;
      this.yawRate = lerp(this.yawRate, turn * handbrakeSlide, 0.35);
    } else {
      this.yawRate *= 0.985;
    }
    this.yaw += this.yawRate * dt;

    // --- lateral grip / drift ---
    const gripBase = this.onRoad ? (this.handbrake ? 0.55 : 1) : 0.68;
    const surfaceSkill = this.surfaceKind === 'snow' ? 0.42 : this.surfaceKind === 'rock' ? 0.58 : this.surfaceKind === 'gravel' ? 0.72 : 0.70;
    const gripSkill = this.onRoad ? 1 : surfaceSkill;
    const latGrip = clamp(gripBase * gripSkill, 0, 1);
    const latKill = this.airborne ? 0.4 : lerp(2.8, 13.5, latGrip) * (this.handbrake ? 0.45 : 1);
    const dvLat = -vLat * Math.min(1, latKill * dt);
    this.vel.x += right.x * dvLat; this.vel.z += right.z * dvLat;
    this.accelLat = dvLat / Math.max(dt, 1e-4);

    // --- gravity ---
    this.vel.y += -G * dt;
    // impose a hard speed cap so we never explode numerically
    const hv = Math.hypot(this.vel.x, this.vel.z);
    const maxV = this.onRoad ? 82 : 58;
    if (hv > maxV) { this.vel.x *= maxV / hv; this.vel.z *= maxV / hv; }

    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.pos.y += this.vel.y * dt;

    // --- wheels: raycast suspension + ground contact ---
    let anyContact = false;
    let gn = { x: 0, y: 0, z: 0 }, nC = 0;
    let gh = 0;
    let onRoadCount = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const wx = this.pos.x + w.x * cos + w.z * sin;
      const wz = this.pos.z - w.x * sin + w.z * cos;
      const s = this.surfaceAt(wx, wz);
      w.surface = s;
      const ground = s.h;
      const gap = this.pos.y - ground - WHEEL_R;
      if (gap < REST + 0.45) {
        w.contact = true; anyContact = true;
        w.contactH = ground; w.normalY = s.ny; w.nX = s.nx; w.nZ = s.nz;
        const compression = clamp(REST - gap, -0.05, MAX_TRAVEL + REST);
        w.comp = clamp(compression / (REST + MAX_TRAVEL), 0, 1);
        gh += ground; gn.x += s.nx; gn.y += s.ny; gn.z += s.nz; nC++;
        if (s.onRoad) onRoadCount++;
      } else {
        w.contact = false;
        w.comp = 0;
      }
    }

    // chassis support: if wheels touch, push body up on spring/damper
    if (anyContact && nC > 0) {
      this.airborne = false; this.airTime = 0;
      gh /= nC;
      const invN = 1 / (Math.hypot(gn.x, gn.y, gn.z) || 1);
      const nY = gn.y * invN;
      const targetH = gh + WHEEL_R + REST - 0.02;
      const pen = targetH - this.pos.y;
      const k = 3800, damp = 420;
      let accel = k * pen - damp * this.vel.y;
      accel = clamp(accel, -G * 3, 160);
      this.vel.y += accel * dt;
      // hard floor: never sink below any wheel's ground or car center
      let minFloor = -Infinity;
      for (const w of this.wheels) { if (w.contact) minFloor = Math.max(minFloor, w.contactH + WHEEL_R * 0.72); }
      const centerFloor = this.surfaceAt(this.pos.x, this.pos.z).h + WHEEL_R * 0.72;
      const floor = Math.max(minFloor, centerFloor);
      if (this.pos.y < floor) { this.pos.y = floor; if (this.vel.y < 0) this.vel.y = 0; }
      // hard landing thud (debounced into discrete events by registerImpact)
      if (this.vel.y < -7) this.registerImpact(-this.vel.y / 22);
      this.chassisN = { x: gn.x * invN, y: nY, z: gn.z * invN };
      // slope gravity (drive feel on hills)
      const slopeF = -this.chassisN.x * sin - this.chassisN.z * cos;
      const slopeScale = this.onRoad ? 0.9 : 0.55;
      this.vel.x += sin * slopeF * G * dt * slopeScale;
      this.vel.z += cos * slopeF * G * dt * slopeScale;
      // attitude
      this.pitchAngle = lerp(this.pitchAngle, -Math.asin(clamp(this.chassisN.z, -1, 1)), 0.14);
      this.rollAngle = lerp(this.rollAngle, Math.asin(clamp(this.chassisN.x, -1, 1)), 0.14);
      this.onRoad = onRoadCount >= 2;
      const srfc = this.wheels.find(w => w.surface?.onRoad)?.surface ?? this.wheels[0].surface ?? this.wheels[1].surface;
      if (srfc) { this.surfaceKind = srfc.onRoad ? (srfc.kind === 'asphalt' ? 'asphalt' : srfc.kind) : srfc.kind; }
    } else {
      this.airborne = true; this.airTime += dt;
      this.pitchAngle = lerp(this.pitchAngle, clamp(-this.vel.y * 0.012, -0.35, 0.35), 0.02);
      this.rollAngle = lerp(this.rollAngle, 0, 0.02);
      this.onRoad = false;
    }
    this.bodyRoll = this.rollAngle;
    this.bodyPitch = this.pitchAngle;

    // surface name for the HUD
    const q = this.roads.query(this.pos.x, this.pos.z, 16);
    if (this.onRoad) {
      this.surfaceName = this.roads.surfaceName(q);
    } else {
      const sk = this.surfaceKind;
      this.surfaceName = sk === 'snow' ? 'SNOW' : sk === 'rock' ? 'ROCK' : sk === 'gravel' ? 'GRAVEL' : sk === 'dirt' ? 'DIRT' : sk === 'grass' ? 'GRASS' : (q ? this.roads.surfaceName(q) : 'OFF-ROAD');
    }

    // --- guardrail collision on structures ---
    this.collideStructures();

    // --- auto gearbox ---
    if (!this.airborne && absSpeed < 0.5 && this.throttle < 0.05 && this.brake < 0.05) { this.gear = 1; }
    else if (this.throttle > 0.05) {
      if (this.rpm > 6800) this.gear = Math.min(GEARS.length, this.gear + 1);
      else {
        const targetGear = clamp(Math.floor(this.rpm / 5200) + 1 + (this.throttle > 0.9 ? 1 : 0), 1, GEARS.length);
        if (targetGear < this.gear && this.rpm < 3200) this.gear = targetGear;
      }
    }

    // stuck detection / auto-unstuck
    const moving = Math.hypot(this.vel.x, this.vel.z);
    if (!this.airborne && moving < 1.2 && (this.throttle > 0.1 || this.brake > 0.1)) {
      this.stuckTime += dt;
    } else {
      this.stuckTime = Math.max(0, this.stuckTime - dt * 2);
    }
    if (this.stuckTime > 1.6) {
      // gentle unstuck: nudge up and forward
      this.pos.y += 0.6;
      const push = 4.0;
      this.vel.x += this.forward.x * push * (this.throttle > 0.1 ? 1 : -0.6);
      this.vel.z += this.forward.z * push * (this.throttle > 0.1 ? 1 : -0.6);
      this.vel.y = Math.max(this.vel.y, 1.5);
      this.stuckTime = 0.6;
    }

    // wheel spin for visuals
    for (const w of this.wheels) w.spin += (vLong / WHEEL_R) * dt;
  }

  // Push the chassis back inside a structure limit, bleeding off the normal
  // component of velocity. Shared by tunnel walls, skyway guardrails and the
  // soft surface-road rails — each only differs in limits/bounciness.
  private pushOut(q: RoadHit, o: { limit: number; restitution: number; push?: number; yawDamp?: number; impactScale?: number }) {
    const lat = Math.abs(q.lateral);
    if (lat <= o.limit) return;
    const sign = Math.sign(q.lateral) || 1;
    const over = (lat - o.limit) * (o.push ?? 1);
    this.pos.x -= q.nx * sign * over;
    this.pos.z -= q.nz * sign * over;
    const vn = this.vel.x * q.nx + this.vel.z * q.nz;
    if (vn * sign > 0) {
      this.vel.x -= q.nx * vn * o.restitution;
      this.vel.z -= q.nz * vn * o.restitution;
      if (o.impactScale) this.registerImpact(Math.abs(vn) / o.impactScale);
      this.yawRate *= o.yawDamp ?? 1;
    }
  }

  private collideStructures() {
    const q = this.roads.query(this.pos.x, this.pos.z, this.roads.mainHalfW + 8);
    if (!q) return;
    const inTunnel = q.mode === MODE_TUNNEL
      && Math.abs(q.lateral) <= q.halfW + 2.5
      && Math.abs(this.pos.y - q.y) < 5.0;
    const onSkyway = q.mode === MODE_SKYWAY
      && Math.abs(q.lateral) <= q.halfW + 1.0
      && Math.abs(this.pos.y - q.y) < 4.0;

    if (inTunnel) {
      // solid tunnel walls
      this.pushOut(q, { limit: q.halfW - 0.6, restitution: 1.1, yawDamp: 0.72, impactScale: 20 });
      return;
    }

    if (onSkyway) {
      // guardrails with real gaps (match mesh) — in a gap: let the car fly off
      const gap = (Math.floor(q.s / 60) % 9 === 4);
      if (!gap) this.pushOut(q, { limit: q.halfW - 0.35, restitution: 0.85, yawDamp: 0.6, impactScale: 22 });
      return;
    }

    // surface road: soft guardrails with gaps (easy to leave for off-road)
    if (q.mode === MODE_SURFACE) {
      const gap = (Math.floor(q.s / 60) % 5 !== 3);
      if (gap && Math.abs(q.lateral) > q.halfW + 0.15 && Math.abs(q.lateral) < q.halfW + 2.2) {
        this.pushOut(q, { limit: q.halfW + 0.15, restitution: 0.35, push: 0.45 });
      }
    }
  }
}
