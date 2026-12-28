import { BODY, BTN, DT, LEG, MOVE, POWER, POWERS, PW, RECOIL_DELAY, WEAPONS } from "./constants";
import { approach, clamp, hash01, lerp, v3, viewDir, type Vec3 } from "./math";
import type { WorldPhysics } from "./physics";
import { STREAK, VEHICLES, steer } from "./streaks";

/*
 * The player simulation. The server runs it with authority; the client runs the same code to
 * predict. It is animation-free: animation reads this state and can never hold it up.
 */

export const MODE = { walk: 0, slide: 1, mantle: 2, climb: 3 } as const;

/** One 60 Hz input. Everything a client is allowed to tell the server about its player. */
export interface Command {
  seq: number; buttons: number;
  /** Strafe and forward, -1..1. */
  mx: number; my: number;
  yaw: number; pitch: number;
  /** Server tick (fractional) the client was displaying for other players. */
  view: number;
}

/** All numeric, so it can be copied, compared and serialised generically. */
export const SIM_FIELDS = [
  "x", "y", "z", "vx", "vy", "vz", "yaw", "pitch", "eye", "crouched", "grounded", "mode", "modeT",
  "slideCd", "air", "jumpBuf", "prev", "lean", "tac", "sprint", "leg", "legFloor",
  "fx", "fy", "fz", "tx", "ty", "tz", "mdur", "mout",
  "ads", "ammo", "reload", "reloadDur", "fireCd", "burst", "sinceShot", "shots", "recP", "recY", "swP", "swY", "weaponLock", "time",
  "weapon", "spin", "size", "cdPounce", "cdFlash", "cdMega", "cdGiant", "flashT", "megaT", "giantT",
  "holster", "holsterAmmo",
  "ride", "rideYaw", "doubleT", "juggT", "uavT",
] as const;
export type SimField = (typeof SIM_FIELDS)[number];
export type SimState = Record<SimField, number>;

export function createSim(weapon = 0): SimState {
  const s = {} as SimState;
  for (const f of SIM_FIELDS) s[f] = 0;
  s.eye = BODY.standEye; s.tac = MOVE.tacTime; s.weapon = weapon; s.ammo = WEAPONS[weapon]!.magazine; s.sinceShot = 9; s.size = 1; s.holster = -1;
  return s;
}
export function copySim(from: SimState, to: SimState): SimState {
  for (const f of SIM_FIELDS) to[f] = from[f];
  return to;
}

export const EV = {
  fire: 1, jump: 2, land: 4, slide: 8, mantle: 16, reload: 32, reloaded: 64, pounce: 128, empty: 256,
  flash: 512, mega: 1024, giant: 2048, denied: 4096, swap: 8192,
} as const;
export interface StepOut { ev: number; ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; landSpeed: number }
export const createStepOut = (): StepOut => ({ ev: 0, ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0, landSpeed: 0 });
export interface StepEnv { /** Countdown: look but do not move or act. */ frozen: boolean }

/** Counts a timer down. Ends exactly at zero, so a rounding leftover never makes client and server act a tick apart. */
const down = (t: number) => (t - DT < 1e-5 ? 0 : t - DT);

/** The four clocks, in the order of POWERS. */
export const POWER_CD = ["cdPounce", "cdFlash", "cdMega", "cdGiant"] as const satisfies readonly SimField[];
export const powerTime = (s: SimState, i: number) => (i === PW.flash ? s.flashT : i === PW.mega ? s.megaT : i === PW.giant ? s.giantT : 0);
/** Collision size. A giant is as tall as it looks but slimmer. */
export const bodyRadius = (size: number) => lerp(BODY.radius, POWER.giantRadius, clamp((size - 1) / (POWER.giantSize - 1), 0, 1));
const bodyHeight = (s: SimState) => (s.crouched ? BODY.crouchHeight : BODY.standHeight) * s.size;
export const horizSpeed = (s: SimState) => Math.hypot(s.vx, s.vz);

/** Camera and muzzle origin. Shots start exactly here, so what you see is what you can hit. */
export function eyePosition(s: { x: number; y: number; z: number; yaw: number; eye: number; lean: number; size: number }, out: Vec3 = v3()): Vec3 {
  const o = s.lean * BODY.leanOffset * s.size;
  out.x = s.x + Math.cos(s.yaw) * o;
  out.y = s.y + (s.eye - Math.abs(s.lean) * 0.07) * s.size;
  out.z = s.z - Math.sin(s.yaw) * o;
  return out;
}

const tmp = v3(), eye = v3();

export function stepPlayer(s: SimState, c: Command, w: WorldPhysics, env: StepEnv, out: StepOut): void {
  out.ev = 0;
  const ride = VEHICLES[s.ride] ?? null, btn = env.frozen ? 0 : ride ? c.buttons & DRIVER_BUTTONS : c.buttons, pressed = btn & ~s.prev;
  let mx = env.frozen ? 0 : c.mx, my = env.frozen ? 0 : c.my;
  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  s.prev = btn; s.yaw = c.yaw; s.pitch = c.pitch;
  s.time += DT;

  const gun = WEAPONS[s.weapon]!;

  // ---- Timers
  s.slideCd = down(s.slideCd); s.fireCd = Math.max(s.fireCd - DT, -DT); if (Math.abs(s.fireCd) < 1e-5) s.fireCd = 0;
  s.sinceShot = Math.min(9, s.sinceShot + DT); s.weaponLock = down(s.weaponLock);
  if (s.leg > s.legFloor) s.leg = Math.max(s.legFloor, s.leg - DT * LEG.recoverPerSecond);

  s.doubleT = down(s.doubleT); s.juggT = down(s.juggT); s.uavT = down(s.uavT);
  powers(s, pressed, mx, my, w, out);

  const wantAds = (btn & BTN.ads) !== 0 && s.reload <= 0;
  const wantFire = (btn & BTN.fire) !== 0;

  // ---- Sprint
  const wasSprinting = s.sprint;
  const canSprint = !ride && my > 0.5 && !s.crouched && !(btn & BTN.crouch) && !wantAds && !wantFire && (s.mode === MODE.walk);
  s.sprint = 0;
  if (canSprint && btn & (BTN.sprint | BTN.tac)) {
    const tac = (btn & BTN.tac) !== 0 && s.leg < 0.3 && (wasSprinting === 2 ? s.tac > 0 : s.tac > 0.6);
    s.sprint = tac ? 2 : 1;
  }
  s.tac = s.sprint === 2 ? down(s.tac) : Math.min(MOVE.tacTime, s.tac + DT * MOVE.tacRefill);
  if (s.sprint) s.weaponLock = gun.sprintOut;

  if (ride) { s.mode = MODE.walk; s.crouched = 0; steer(s, ride, mx, my); integrate(s, w, out, ride.height, ride.radius); }
  else move(s, btn, pressed, mx, my, w, out, gun.speed);

  // ---- Stance, eye height and lean
  const targetEye = ride ? ride.eye : s.mode === MODE.slide ? BODY.slideEye : s.crouched ? BODY.crouchEye : BODY.standEye;
  s.eye += (targetEye - s.eye) * Math.min(1, 15 * DT);
  if (Math.abs(targetEye - s.eye) < 0.002) s.eye = targetEye;
  let lean = 0;
  if (!s.sprint && (s.mode === MODE.walk)) lean = (btn & BTN.leanR ? 1 : 0) - (btn & BTN.leanL ? 1 : 0);
  if (lean) {
    const rx = Math.cos(s.yaw) * lean, rz = -Math.sin(s.yaw) * lean;
    const d = w.rayDistance(s.x, s.y + (s.eye - 0.05) * s.size, s.z, rx, 0, rz, BODY.leanOffset * s.size + 0.22, true);
    if (d >= 0) lean *= clamp((d - 0.22) / (BODY.leanOffset * s.size), 0, 1);
  }
  s.lean += (lean - s.lean) * Math.min(1, 15 * DT); if (Math.abs(lean - s.lean) < 0.004) s.lean = lean; // Quick to start, soft to arrive

  if (pressed & BTN.swap && s.holster >= 0) {
    const w = s.weapon, a = s.ammo;
    s.weapon = s.holster; s.ammo = s.holsterAmmo; s.holster = w; s.holsterAmmo = a;
    s.reload = s.fireCd = s.spin = s.ads = 0; s.burst = 0; out.ev |= EV.swap;
  }

  weapon(s, pressed, out, wantAds, wantFire);
}

/** What a driver can still do with their hands. */
const DRIVER_BUTTONS = BTN.fire | BTN.ads | BTN.reload | BTN.mega | BTN.use | BTN.swap;

/** The four powers. All of them are movement or state of one body, so the client predicts them outright. */
function powers(s: SimState, pressed: number, mx: number, my: number, w: WorldPhysics, out: StepOut) {
  for (const k of POWER_CD) s[k] = down(s[k]);
  s.megaT = down(s.megaT); s.giantT = down(s.giantT);
  if (s.flashT > 0) {
    s.flashT = down(s.flashT);
    if (!s.flashT) { const v = horizSpeed(s); if (v > POWER.flashExit) { s.vx *= POWER.flashExit / v; s.vz *= POWER.flashExit / v; } }
  }
  if (pressed & BTN.pounce && s.cdPounce <= 0 && s.mode !== MODE.mantle) {
    // Along the stick if it is pushed, otherwise where the camera looks.
    const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw), l = Math.hypot(mx, my), f = l > 0.2 ? my / l : 1, r = l > 0.2 ? mx / l : 0;
    const x = cos * r - sin * f, z = -sin * r - cos * f, v = Math.max(POWER.pounceForward, horizSpeed(s));
    s.vx = x * v; s.vz = z * v; s.vy = POWER.pounceUp; s.mode = MODE.walk; s.grounded = 0; s.air = MOVE.coyote; s.jumpBuf = 0;
    s.cdPounce = POWERS[PW.pounce]!.cooldown; out.ev |= EV.pounce;
  }
  if (pressed & BTN.flash && s.cdFlash <= 0) { s.flashT = POWERS[PW.flash]!.duration; s.cdFlash = POWERS[PW.flash]!.cooldown; s.tac = MOVE.tacTime; out.ev |= EV.flash; }
  if (pressed & BTN.mega && s.cdMega <= 0) { s.megaT = POWERS[PW.mega]!.duration; s.cdMega = POWERS[PW.mega]!.cooldown; out.ev |= EV.mega; }
  if (pressed & BTN.giant && s.cdGiant <= 0 && s.giantT <= 0) { // A power core can reset the cooldown mid-transformation
    if (roomToGrow(s, w)) { s.giantT = POWERS[PW.giant]!.duration; s.cdGiant = POWERS[PW.giant]!.cooldown; s.mode = MODE.walk; out.ev |= EV.giant; }
    else { s.cdGiant = POWER.deniedCooldown; out.ev |= EV.denied; }
  }
  const want = s.giantT > 0 ? POWER.giantSize : 1;
  if (s.size !== want) {
    const next = approach(s.size, want, POWER.giantGrow * DT);
    if (next < s.size || w.fits(s.x, s.y, s.z, BODY.standHeight * next, bodyRadius(next))) s.size = next;
  }
}
/** Is there space for a giant here, or within a step or two? Moves the player there if so. */
function roomToGrow(s: SimState, w: WorldPhysics): boolean {
  const h = BODY.standHeight * POWER.giantSize, r = POWER.giantRadius;
  for (let i = 0; i < 17; i++) {
    const a = i * Math.PI / 4, d = i === 0 ? 0 : i <= 8 ? 0.6 : 1.2, x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d;
    if (w.fits(x, s.y, z, h, r) && (!d || w.rayDistance(s.x, s.y + 0.9, s.z, Math.cos(a), 0, Math.sin(a), d, true) < 0)) { s.x = x; s.z = z; return true; }
  }
  return false;
}

function move(s: SimState, btn: number, pressed: number, mx: number, my: number, w: WorldPhysics, out: StepOut, carry: number) {
  const small = s.size < 1.3, radius = bodyRadius(s.size), stand = BODY.standHeight * s.size, flash = s.flashT > 0;
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  const wx = cos * mx - sin * my, wz = -sin * mx - cos * my; // World-space wish direction
  s.jumpBuf = pressed & BTN.jump ? MOVE.jumpBuffer : down(s.jumpBuf);

  if (s.mode === MODE.mantle) {
    s.modeT += DT;
    const t = Math.min(1, s.modeT / s.mdur), up = ease(Math.min(1, t / 0.65)), fwd = ease(Math.max(0, (t - 0.3) / 0.7));
    s.x = s.fx + (s.tx - s.fx) * fwd; s.y = s.fy + (s.ty - s.fy) * up; s.z = s.fz + (s.tz - s.fz) * fwd;
    if (t >= 1) {
      const d = Math.hypot(s.tx - s.fx, s.tz - s.fz) || 1;
      s.vx = ((s.tx - s.fx) / d) * s.mout; s.vz = ((s.tz - s.fz) / d) * s.mout; s.vy = 0;
      s.mode = MODE.walk; s.grounded = 0; s.air = 0;
    }
    return;
  }

  // ---- Ladders
  let ladder = null;
  if (small) for (const l of w.ladders) if (s.x > l.x0 && s.x < l.x1 && s.z > l.z0 && s.z < l.z1 && s.y > l.y0 - 0.1 && s.y < l.y1) ladder = l;
  if (ladder && (s.mode === MODE.climb || -(wx * ladder.nx + wz * ladder.nz) > 0.3)) {
    s.mode = MODE.climb; s.crouched = 0; s.air = 0;
    const dir = s.pitch < -0.7 ? -my : my;
    s.vy = dir * MOVE.climb * (1 - s.leg * 0.4);
    // Hold the climber on the ladder's centre line, clear of the platform above.
    const cx = (ladder.x0 + ladder.x1) / 2, cz = (ladder.z0 + ladder.z1) / 2;
    s.vx = clamp((cx - s.x) * 10, -2, 2); s.vz = clamp((cz - s.z) * 10, -2, 2);
    if (pressed & BTN.jump) {
      s.mode = MODE.walk; s.vx = ladder.nx * 3.2; s.vz = ladder.nz * 3.2; s.vy = 2; s.jumpBuf = 0;
    } else if (s.vy > 0 && s.y + s.vy * DT >= ladder.y1 - 0.02) {
      s.mode = MODE.walk; s.vx = -ladder.nx * 3; s.vz = -ladder.nz * 3; s.vy = 1.6;
    }
    w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, stand, radius, false);
    s.grounded = w.grounded ? 1 : 0;
    if (s.grounded && s.vy < 0) s.mode = MODE.walk;
    return;
  }
  if (s.mode === MODE.climb) s.mode = MODE.walk;

  let speed = horizSpeed(s);

  // ---- Slide
  if (s.mode === MODE.walk && s.grounded && s.slideCd <= 0 && s.leg < 0.6
    && ((pressed & BTN.crouch) || (btn & BTN.crouch && s.air > 0)) && speed >= MOVE.slideMinSpeed) {
    const v = Math.min(Math.max(speed, MOVE.sprint) + MOVE.slideBoost, Math.max(MOVE.slideMax, speed));
    s.vx *= v / speed; s.vz *= v / speed; speed = v;
    s.mode = MODE.slide; s.modeT = 0; s.crouched = 1;
    out.ev |= EV.slide;
  }
  if (s.grounded) s.air = 0;
  if (s.mode === MODE.slide) {
    s.modeT += DT;
    if (!(btn & BTN.crouch) || s.modeT > MOVE.slideTime || speed < MOVE.slideEnd) { s.mode = MODE.walk; s.slideCd = MOVE.slideCooldown; }
  }

  // ---- Stance: standing up needs headroom
  if (s.mode !== MODE.slide) {
    if (btn & BTN.crouch) s.crouched = 1;
    else if (s.crouched && w.fits(s.x, s.y, s.z, stand, radius)) s.crouched = 0;
  }

  // ---- Horizontal velocity
  const legSpeed = 1 - s.leg * LEG.speedPenalty, legAccel = 1 - s.leg * LEG.accelPenalty;
  if (s.grounded && s.mode === MODE.slide) {
    const f = Math.max(0, speed - MOVE.slideFriction * DT) / (speed || 1);
    s.vx = s.vx * f + wx * 3 * DT; s.vz = s.vz * f + wz * 3 * DT;
  } else if (s.grounded) {
    let max: number = s.crouched ? MOVE.crouch : s.sprint === 2 ? MOVE.tacSprint : s.sprint ? MOVE.sprint : MOVE.walk;
    if (!s.sprint) max = Math.min(max, max + (MOVE.ads - max) * s.ads);
    if (my < 0) max *= 0.86;
    max *= legSpeed * carry * lerp(1, POWER.giantSpeed, clamp((s.size - 1) / 4, 0, 1));
    if (flash) max = POWER.flashSpeed;
    const dvx = wx * max - s.vx, dvz = wz * max - s.vz, d = Math.hypot(dvx, dvz);
    const moving = mx !== 0 || my !== 0;
    // Carrying more speed than the stance allows bleeds off instead of snapping: momentum survives transitions.
    let a: number = !moving ? MOVE.friction : speed > max + 0.3 && s.vx * wx + s.vz * wz > 0 ? 20 : s.sprint ? MOVE.sprintAccel : MOVE.accel;
    a *= legAccel; if (flash) a = POWER.flashAccel;
    const k = d > 0 ? Math.min(1, (a * DT) / d) : 0;
    s.vx += dvx * k; s.vz += dvz * k;
  } else {
    // Air control steers but never adds speed beyond what you took off with.
    const cap = flash ? POWER.flashSpeed : Math.max(speed, MOVE.walk * legSpeed), a = flash ? POWER.flashAccel : MOVE.airAccel;
    s.vx += wx * a * DT; s.vz += wz * a * DT;
    const n = horizSpeed(s);
    if (n > cap) { s.vx *= cap / n; s.vz *= cap / n; }
  }

  // ---- Jump, vault, mantle
  const canClimb = my > 0 && small && (s.jumpBuf > 0 || (!s.grounded && (btn & BTN.jump) !== 0 && s.vy < 3.5));
  if (canClimb && tryMantle(s, w, speed)) { s.jumpBuf = 0; s.slideCd = Math.max(s.slideCd, 0.2); out.ev |= EV.mantle; return; }
  if (s.jumpBuf > 0 && (s.grounded || s.air < MOVE.coyote) && s.vy <= 0.01) {
    if (!s.crouched || s.mode === MODE.slide || w.fits(s.x, s.y, s.z, stand, radius)) {
      if (s.mode === MODE.slide) s.slideCd = MOVE.slideCooldown;
      s.mode = MODE.walk; s.vy = MOVE.jump * (1 - s.leg * 0.3) * (small ? 1 : POWER.giantJump); s.grounded = 0; s.air = MOVE.coyote; s.jumpBuf = 0;
      out.ev |= EV.jump;
    }
  }

  integrate(s, w, out, bodyHeight(s), radius);
}
/** Gravity, collision and landing for one tick. */
function integrate(s: SimState, w: WorldPhysics, out: StepOut, height: number, radius: number) {
  const stick = s.grounded !== 0 && s.vy <= 0;
  if (!stick) s.vy = Math.max(-MOVE.maxFall, s.vy - MOVE.gravity * DT); else s.vy = 0;
  const ox = s.x, oz = s.z, fall = s.vy, wasAir = !s.grounded;
  w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, height, radius, stick, s.size);
  if (w.wallX || w.wallZ) {
    // Lose only the speed that was going into the wall.
    const into = s.vx * w.wallX + s.vz * w.wallZ;
    if (into < 0 && Math.hypot(s.x - ox, s.z - oz) < horizSpeed(s) * DT * 0.98) { s.vx -= w.wallX * into; s.vz -= w.wallZ * into; }
  }
  if (w.ceiling && s.vy > 0) s.vy = 0;
  if (w.grounded && s.vy <= 0) {
    s.grounded = 1;
    if (wasAir) {
      out.ev |= EV.land; out.landSpeed = -fall;
      if (fall < -9 && fall > -13) { s.vx *= 0.75; s.vz *= 0.75; }
      s.air = Math.max(s.air, DT); // Lets a held crouch turn a landing into a slide on the next step.
    }
    s.vy = 0;
  } else { s.grounded = 0; s.air += DT; }
}
const ease = (t: number) => t * t * (3 - 2 * t);

/** Looks for a ledge ahead. Low thin obstacles are vaulted, taller ones climbed. */
function tryMantle(s: SimState, w: WorldPhysics, speed: number): boolean {
  const dx = -Math.sin(s.yaw), dz = -Math.cos(s.yaw), reach = BODY.radius + MOVE.mantleReach * 0.7;
  let wall = -1, open = -1;
  for (let h = MOVE.mantleMin - 0.05; h <= MOVE.mantleMax + 0.15; h += 0.2) {
    const d = w.rayDistance(s.x, s.y + h, s.z, dx, 0, dz, reach + 0.3, true);
    if (d >= 0 && d <= reach) wall = d;
    else if (wall >= 0) { open = h; break; }
  }
  if (open < 0) return false;
  const px = s.x + dx * (wall + 0.06), pz = s.z + dz * (wall + 0.06);
  const down = w.rayDistance(px, s.y + open, pz, 0, -1, 0, 0.45, true);
  if (down < 0) return false;
  const top = s.y + open - down, rise = top - s.y;
  if (rise < MOVE.mantleMin || rise > MOVE.mantleMax) return false;
  // Prefer standing on it; otherwise carry over to the far side.
  let fwd = wall + BODY.radius + 0.04;
  let tx = s.x + dx * fwd, tz = s.z + dz * fwd;
  const floor = w.rayDistance(tx, top + 0.1, tz, 0, -1, 0, 0.2, true);
  const over = floor < 0;
  if (over) { fwd = wall + BODY.radius + 0.36; tx = s.x + dx * fwd; tz = s.z + dz * fwd; }
  if (!w.fits(tx, top + 0.01, tz, BODY.crouchHeight, BODY.radius)) return false;
  // The body must be able to rise beside the ledge.
  if (w.rayDistance(s.x, s.y + 0.4, s.z, 0, 1, 0, Math.max(0.1, rise + 0.7), true) >= 0) return false;
  const low = rise <= MOVE.vaultMax;
  s.fx = s.x; s.fy = s.y; s.fz = s.z; s.tx = tx; s.ty = top + 0.01; s.tz = tz;
  s.mdur = (low ? 0.15 + rise * 0.1 : 0.22 + rise * 0.13) * (1 + s.leg * 0.5);
  s.mout = low && over ? clamp(speed, 3.4, 9) : low ? clamp(speed * 0.85, 2, 7) : 2.4;
  s.mode = MODE.mantle; s.modeT = 0; s.grounded = 0; s.vx = s.vy = s.vz = 0; s.crouched = 1;
  return true;
}

function weapon(s: SimState, pressed: number, out: StepOut, wantAds: boolean, wantFire: boolean) {
  const g = WEAPONS[s.weapon]!, busy = s.mode === MODE.climb || s.weaponLock > 0;
  s.ads = approach(s.ads, wantAds && !busy && s.mode !== MODE.mantle ? 1 : 0, DT / g.adsTime);

  // Reload. Moving, sliding and vaulting never cancel it; firing does if a round is left.
  if (s.reload > 0) {
    if (pressed & BTN.fire && s.ammo > 0) s.reload = 0;
    else {
      s.reload = down(s.reload);
      if (s.reload <= 0) { s.reload = 0; s.ammo = g.magazine; out.ev |= EV.reloaded; }
    }
  } else if (s.ammo < g.magazine && ((pressed & BTN.reload) || (s.ammo === 0 && s.sinceShot > 0.18))) {
    s.reload = s.reloadDur = s.ammo > 0 ? g.reload : g.reloadEmpty; out.ev |= EV.reload;
  }

  // Recoil settles, then the burst index walks back toward the first, most accurate shot.
  if (s.sinceShot > RECOIL_DELAY) {
    const k = 1 - Math.min(1, g.recoilRecover * DT);
    s.recP *= k; s.recY *= k;
    if (Math.abs(s.recP) + Math.abs(s.recY) < 1e-4) s.recP = s.recY = 0;
    if (s.sinceShot > 0.18) s.burst = Math.max(0, s.burst - 24 * DT);
  }
  const amp = g.sway * s.ads * (s.crouched ? 0.5 : 1) * (1 + Math.min(1, horizSpeed(s) / MOVE.walk));
  s.swY = Math.sin(s.time * 1.35) * amp; s.swP = Math.sin(s.time * 2.15 + 1) * amp * 0.65;

  const ready = wantFire && !busy && s.reload <= 0;
  if (g.spin) s.spin = approach(s.spin, ready && s.ammo > 0 ? 1 : 0, DT / (ready ? g.spin : 0.6));
  if (!ready || s.fireCd > 0) return;
  if (s.ammo <= 0) { if (pressed & BTN.fire) out.ev |= EV.empty; return; }
  if (g.spin && s.spin < 1) return;

  // ---- Shot
  s.ammo--; s.fireCd = (s.fireCd < 1e-5 - DT ? 0 : s.fireCd) + g.interval / (s.doubleT > 0 ? STREAK.doubleRate : 1); s.sinceShot = 0; s.shots = (s.shots + 1) % 4096;
  eyePosition(s, eye);
  const i = Math.floor(s.burst);
  const spread = g.adsSpread * s.ads + (1 - s.ads) * (Math.min(g.hipSpreadMax, g.hipSpreadFirst + g.hipSpreadStep * i) + g.moveSpread * Math.min(1, horizSpeed(s) / MOVE.sprint))
    + (s.grounded || s.mode === MODE.mantle ? 0 : g.airSpread * (1 - s.ads * 0.6));
  const ang = hash01(s.shots * 2) * Math.PI * 2, rad = Math.sqrt(hash01(s.shots * 2 + 1)) * spread;
  viewDir(s.yaw + s.recY + s.swY + Math.cos(ang) * rad, s.pitch + s.recP + s.swP + Math.sin(ang) * rad, tmp);
  out.ev |= EV.fire;
  out.ox = eye.x; out.oy = eye.y; out.oz = eye.z; out.dx = tmp.x; out.dy = tmp.y; out.dz = tmp.z;

  const P = g.recoil, tail = Math.min(10, P.length - 2), kick = P[i < P.length ? i : tail + ((i - tail) % (P.length - tail))]!;
  const m = (1 + (g.recoilHip - 1) * (1 - s.ads)) * (s.crouched ? g.recoilCrouch : 1);
  s.recP += kick[0] * m; s.recY -= kick[1] * m;
  s.burst = Math.min(s.burst + 1, 400);
}
