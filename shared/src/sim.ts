import { BODY, BTN, DT, LEG, MOVE, POWER, POWERS, PW, RECOIL_DELAY } from "./constants";
import { approach, hash01, v3, viewDir, type Vec3 } from "./math";
import type { WeaponDef } from "./constants";
import { gunOf } from "./loadout";
import { perkGun, tuningOf } from "./perks";
import { slipping, swing } from "./crash";
import { stepFall } from "./fall";
import type { WorldPhysics } from "./physics";
import { DIVE, MODE_CHUTE, MODE_DIVE, MODE_SEAT, aloft } from "./planes";
import { climbLadder, ladderAt, pullOver, tryMantle } from "./climbing";
import { kickOff, slideSlope } from "./footwork";
import { STREAK, VEHICLES, scrape, steer, type VehicleDef } from "./streaks";
import { boing, ends, hop, tuned, turbo } from "./stunts";

/*
 * The player simulation. The server runs it with authority; the client runs the same code to
 * predict. It is animation-free: animation reads this state and can never hold it up.
 */

export const MODE = { walk: 0, slide: 1, mantle: 2, climb: 3, seat: MODE_SEAT, dive: MODE_DIVE, chute: MODE_CHUTE } as const;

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
  "slideCd", "air", "jumpBuf", "prev", "tac", "sprint", "leg", "legFloor",
  "fx", "fy", "fz", "tx", "ty", "tz", "mdur", "mout",
  "ads", "ammo", "reload", "reloadDur", "fireCd", "burst", "sinceShot", "shots", "recP", "recY", "swP", "swY", "weaponLock", "time",
  "weapon", "spin", "size", "pounceCd", "hasPounce", "hasFlash", "hasMega", "hasShield", "flashT", "megaT", "shieldT",
  "holster", "holsterAmmo", "holsterCd",
  "ride", "rideYaw", "wheel", "skid", "doubleT", "juggT", "uavT", "droneT", "jamT",
  "fit", "holsterFit", "perks",
  /** Rounds still to come of a burst that has begun. */ "volley",
  /** Times kicked off a wall since the ground, and which way the last one faced. */ "kicks", "kickX", "kickZ",
] as const;
export type SimField = (typeof SIM_FIELDS)[number];
export type SimState = Record<SimField, number>;

export function createSim(weapon = 0): SimState {
  const s = {} as SimState;
  for (const f of SIM_FIELDS) s[f] = 0;
  s.eye = BODY.standEye; s.tac = MOVE.tacTime; s.weapon = weapon; s.ammo = gunOf(weapon, 0).magazine; s.sinceShot = 9; s.size = 1; s.holster = -1;
  return s;
}
export function copySim(from: SimState, to: SimState): SimState {
  for (const f of SIM_FIELDS) to[f] = from[f];
  return to;
}

export const EV = {
  fire: 1, jump: 2, land: 4, slide: 8, mantle: 16, reload: 32, reloaded: 64, pounce: 128, empty: 256,
  flash: 512, mega: 1024, shield: 2048, /** Out of the plane. */ bail: 4096, swap: 8192, /** Came down after a fall from a plane. */ crash: 16384, /** A vehicle bounced off a wall. */ thud: 32768, /** Off a wall. */ kick: 65536, /** The parachute opened. */ chute: 131072,
} as const;
export interface StepOut { ev: number; ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; landSpeed: number }
export const createStepOut = (): StepOut => ({ ev: 0, ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0, landSpeed: 0 });
export interface StepEnv { /** Countdown: look but do not move or act. */ frozen: boolean }

/** Counts a timer down. Ends exactly at zero, so a rounding leftover never makes client and server act a tick apart. */
const down = (t: number) => (t - DT < 1e-5 ? 0 : t - DT);

/** Uses left of each power, in the order of POWERS. Everyone starts with none. */
export const POWER_USES = ["hasPounce", "hasFlash", "hasMega", "hasShield"] as const satisfies readonly SimField[];
export const powerTime = (s: SimState, i: number) => (i === PW.flash ? s.flashT : i === PW.mega ? s.megaT : i === PW.shield ? s.shieldT : 0);
/** What opening a crate does. */
export function grantPower(s: SimState, i: number): void { const k = POWER_USES[i]; if (k) s[k] = Math.min(POWER.maxUses, s[k] + POWERS[i]!.uses); }
const bodyHeight = (s: SimState) => (s.crouched ? BODY.crouchHeight : BODY.standHeight);
/** Over the floor they stand on: in a plane that is the cabin. */
export const horizSpeed = (s: SimState) => s.mode === MODE.seat ? Math.hypot(s.tx, s.tz) : Math.hypot(s.vx, s.vz);

/** Camera and muzzle origin. Shots start exactly here, so what you see is what you can hit. */
export function eyePosition(s: { x: number; y: number; z: number; eye: number; size: number }, out: Vec3 = v3()): Vec3 {
  out.x = s.x; out.y = s.y + s.eye * s.size; out.z = s.z;
  return out;
}

/** Which way one pellet of a blast goes. A shot always spreads the same way, so the shooter and the server see one pattern. */
export function pelletDirection(d: { dx: number; dy: number; dz: number }, shot: number, pellet: number, load: { count: number; cone: number }, out: Vec3): Vec3 {
  const ang = (pellet + hash01(shot * 31 + pellet) * 0.6) * GOLDEN_ANGLE, r = Math.sqrt((pellet + hash01(shot * 17 + pellet + 9)) / load.count) * load.cone;
  const flat = Math.hypot(d.dx, d.dz) || 1e-6, rx = -d.dz / flat, rz = d.dx / flat, a = Math.cos(ang) * r, b = Math.sin(ang) * r;
  const x = d.dx + rx * a - rz * d.dy * b, y = d.dy + (rz * d.dx - rx * d.dz) * b, z = d.dz + rz * a + rx * d.dy * b, l = Math.hypot(x, y, z);
  out.x = x / l; out.y = y / l; out.z = z / l; return out;
}
/** Turning by this each time spreads points evenly over a circle. */
const GOLDEN_ANGLE = 2.39996;

const tmp = v3(), eye = v3();

export function stepPlayer(s: SimState, c: Command, w: WorldPhysics, env: StepEnv, out: StepOut): void {
  out.ev = 0;
  if (s.droneT > 0) { s.droneT = down(s.droneT); c = { ...c, buttons: 0, mx: 0, my: 0, yaw: s.yaw, pitch: s.pitch }; } // Hands and eyes are with the drone
  const ride = VEHICLES[s.ride] ?? null, btn = env.frozen ? 0 : ride ? c.buttons & DRIVER_BUTTONS : c.buttons, pressed = btn & ~s.prev;
  let mx = env.frozen ? 0 : c.mx, my = env.frozen ? 0 : c.my;
  const ml = Math.hypot(mx, my);
  if (ml > 1) { mx /= ml; my /= ml; }
  s.prev = btn; s.yaw = c.yaw; s.pitch = c.pitch;
  s.time += DT;

  if (aloft(s)) { plummet(s, btn, pressed, mx, my, w, out); return; }
  const gun = perkGun(gunOf(s.weapon, s.fit), s.perks), perk = tuningOf(s.perks);

  // ---- Timers
  s.slideCd = down(s.slideCd); s.fireCd = Math.max(s.fireCd - DT, -DT); if (Math.abs(s.fireCd) < 1e-5) s.fireCd = 0;
  s.holsterCd = down(s.holsterCd);
  s.sinceShot = Math.min(9, s.sinceShot + DT); s.weaponLock = down(s.weaponLock);
  if (s.leg > s.legFloor) s.leg = Math.max(s.legFloor, s.leg - DT * LEG.recoverPerSecond * perk.mend);

  s.doubleT = down(s.doubleT); s.juggT = down(s.juggT); s.uavT = down(s.uavT); s.jamT = down(s.jamT);
  powers(s, pressed, mx, my, out);

  const wantAds = (btn & BTN.ads) !== 0 && s.reload <= 0;
  const wantFire = (btn & BTN.fire) !== 0;

  // ---- Sprint
  const wasSprinting = s.sprint;
  const canSprint = !ride && my > 0.5 && !s.crouched && !(btn & BTN.crouch) && !wantAds && !wantFire && (s.mode === MODE.walk);
  s.sprint = 0; const lit = !!ride && turbo(s, btn, my, wasSprinting);
  if (canSprint && btn & (BTN.sprint | BTN.tac)) {
    const tac = (btn & BTN.tac) !== 0 && s.leg < 0.3 && (wasSprinting === 2 ? s.tac > 0 : s.tac > 0.6);
    s.sprint = tac ? 2 : 1;
  }
  if (ride) s.sprint = lit ? 2 : 0; else s.tac = s.sprint === 2 ? down(s.tac) : Math.min(MOVE.tacTime * perk.tac, s.tac + DT * MOVE.tacRefill);
  if (s.sprint && !ride) s.weaponLock = gun.sprintOut;

  if (ride) { s.mode = MODE.walk; s.crouched = 0; drive(s, tuned(ride, lit), btn, pressed, mx, my, w, out); }
  else move(s, btn, pressed, mx, my, w, out, gun.speed);

  // ---- Stance and eye height
  const targetEye = ride ? ride.eye : s.mode === MODE.slide ? BODY.slideEye : s.crouched ? BODY.crouchEye : BODY.standEye;
  s.eye += (targetEye - s.eye) * Math.min(1, 15 * DT);
  if (Math.abs(targetEye - s.eye) < 0.002) s.eye = targetEye;

  if (pressed & BTN.swap && s.holster >= 0) { swapHands(s); s.burst = 0; out.ev |= EV.swap; }

  weapon(s, pressed, out, wantAds, wantFire);
}

/** The gun at one's side comes to hand. Each keeps its own wait until the next shot, so swapping back and forth never saves any. */
export function swapHands(s: SimState): void {
  const weapon = s.weapon, ammo = s.ammo, fit = s.fit, wait = Math.max(0, s.fireCd);
  s.weapon = s.holster; s.ammo = s.holsterAmmo; s.fireCd = s.holsterCd;
  s.fit = s.holsterFit; s.holsterFit = fit; s.holster = weapon; s.holsterAmmo = ammo; s.holsterCd = wait; s.reload = s.spin = s.ads = s.volley = 0;
}

/** In the plane or falling from it: nothing to do with one's hands but walk and steer. */
function plummet(s: SimState, btn: number, pressed: number, mx: number, my: number, w: WorldPhysics, out: StepOut) {
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw), f = stepFall(s, btn, pressed, cos * mx - sin * my, -sin * mx - cos * my, w);
  if (s.mode !== MODE.seat) s.sprint = 0; s.ads = s.crouched = 0; if (f.left) out.ev |= EV.bail; if (f.opened) out.ev |= EV.chute;
  if (f.crash > 0) { out.ev |= EV.land | (f.crash > DIVE.crash ? EV.crash : 0); out.landSpeed = f.crash; }
}
/** One tick at the wheel. */
function drive(s: SimState, v: VehicleDef, btn: number, pressed: number, mx: number, my: number, w: WorldPhysics, out: StepOut) {
  if (hop(s, pressed, v.hop)) out.ev |= EV.jump; steer(s, v, mx, my, (btn & BTN.jump) !== 0 || slipping(s)); swing(s, DT); const vx = s.vx, vz = s.vz; integrate(s, w, out, v.height, v.radius);
  if (boing(s, out.ev & EV.land ? out.landSpeed : 0, vx, vz, w.wallX, w.wallZ, v.springs)) { out.ev |= EV.thud; out.landSpeed = horizSpeed(s); } else if (w.wallX || w.wallZ) scrape(s, w.wallX, w.wallZ);
  if (ends(s, s.ride, v, w)) { out.ev |= EV.thud; out.landSpeed = horizSpeed(s); }
}
/** What a driver can still do with their hands. Jump hops and then is the handbrake, crouch is the horn, and sprint the turbo. */
const DRIVER_BUTTONS = BTN.sprint | BTN.crouch | BTN.fire | BTN.ads | BTN.reload | BTN.mega | BTN.use | BTN.swap | BTN.jump;

/** The four powers. All of them are movement or state of one body, so the client predicts them outright. */
function powers(s: SimState, pressed: number, mx: number, my: number, out: StepOut) {
  s.pounceCd = down(s.pounceCd); s.megaT = down(s.megaT); s.shieldT = down(s.shieldT);
  if (s.flashT > 0) {
    s.flashT = down(s.flashT);
    if (!s.flashT) { const v = horizSpeed(s); if (v > POWER.flashExit) { s.vx *= POWER.flashExit / v; s.vz *= POWER.flashExit / v; } }
  }
  if (pressed & BTN.pounce && s.hasPounce > 0 && s.pounceCd <= 0 && s.mode !== MODE.mantle) {
    // Along the stick if it is pushed, otherwise where the camera looks.
    const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw), l = Math.hypot(mx, my), f = l > 0.2 ? my / l : 1, r = l > 0.2 ? mx / l : 0;
    const x = cos * r - sin * f, z = -sin * r - cos * f, v = Math.max(POWER.pounceForward, horizSpeed(s));
    s.vx = x * v; s.vz = z * v; s.vy = POWER.pounceUp; s.mode = MODE.walk; s.grounded = 0; s.air = MOVE.coyote; s.jumpBuf = 0;
    s.hasPounce--; s.pounceCd = POWER.pounceGap; out.ev |= EV.pounce;
  }
  if (pressed & BTN.flash && s.hasFlash > 0 && s.flashT <= 0) { s.flashT = POWERS[PW.flash]!.duration; s.hasFlash--; s.tac = MOVE.tacTime * tuningOf(s.perks).tac; out.ev |= EV.flash; }
  if (pressed & BTN.mega && s.hasMega > 0 && s.megaT <= 0) { s.megaT = POWERS[PW.mega]!.duration; s.hasMega--; out.ev |= EV.mega; }
  if (pressed & BTN.shield && s.hasShield > 0 && s.shieldT <= 0) { s.shieldT = POWERS[PW.shield]!.duration; s.hasShield--; out.ev |= EV.shield; }
}

function move(s: SimState, btn: number, pressed: number, mx: number, my: number, w: WorldPhysics, out: StepOut, carry: number) {
  const radius = BODY.radius, stand = BODY.standHeight, flash = s.flashT > 0, perk = tuningOf(s.perks);
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  const wx = cos * mx - sin * my, wz = -sin * mx - cos * my; // World-space wish direction
  s.jumpBuf = pressed & BTN.jump ? MOVE.jumpBuffer : down(s.jumpBuf);

  if (s.mode === MODE.mantle) { pullOver(s); return; }

  const ladder = ladderAt(s, w, wx, wz, btn);
  if (ladder) { climbLadder(s, ladder, btn, pressed, my, w, out); return; }
  if (s.mode === MODE.climb) s.mode = MODE.walk;

  let speed = horizSpeed(s);

  // ---- Slide. A second press of crouch ends it on one's feet
  const slid = s.mode === MODE.slide;
  if (s.mode === MODE.walk && s.grounded && s.slideCd <= 0 && s.leg < 0.6
    && ((pressed & BTN.crouch) || (btn & BTN.crouch && s.air > 0)) && speed >= MOVE.slideMinSpeed) {
    const v = Math.min(Math.max(speed, MOVE.sprint) + MOVE.slideBoost, Math.max(MOVE.slideMax, speed));
    s.vx *= v / speed; s.vz *= v / speed; speed = v;
    s.mode = MODE.slide; s.modeT = 0; s.crouched = 1;
    out.ev |= EV.slide;
  } else if (s.mode === MODE.slide && pressed & BTN.crouch && w.fits(s.x, s.y, s.z, stand, radius)) speed = standUp(s, speed);
  if (s.grounded) s.air = 0;
  if (s.mode === MODE.slide) {
    s.modeT += DT;
    if (s.modeT > MOVE.slideTime * perk.slide || speed < MOVE.slideEnd) { s.mode = MODE.walk; s.slideCd = MOVE.slideCooldown; }
  }

  // ---- Stance: standing up needs headroom
  if (s.mode !== MODE.slide) {
    const spent = !s.crouched && s.slideCd > 0 && (slid || !(pressed & BTN.crouch)); // The press that ended a slide does not also crouch
    if (btn & BTN.crouch && !spent) s.crouched = 1;
    else if (s.crouched && w.fits(s.x, s.y, s.z, stand, radius)) s.crouched = 0;
  }

  // ---- Horizontal velocity
  const legSpeed = 1 - s.leg * LEG.speedPenalty * perk.limp, legAccel = 1 - s.leg * LEG.accelPenalty * perk.limp;
  if (s.grounded && s.mode === MODE.slide) {
    const f = Math.max(0, speed - (MOVE.slideFriction / perk.slide) * DT) / (speed || 1);
    s.vx = s.vx * f + wx * 3 * DT; s.vz = s.vz * f + wz * 3 * DT;
  } else if (s.grounded) {
    let max: number = s.crouched ? MOVE.crouch * perk.creep : s.sprint === 2 ? MOVE.tacSprint : s.sprint ? MOVE.sprint : MOVE.walk;
    if (!s.sprint) max = Math.min(max, max + (MOVE.ads * perk.creep - max) * s.ads);
    if (my < 0) max *= 0.86;
    max *= legSpeed * carry;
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
  const canClimb = my > 0 && (s.jumpBuf > 0 || ((btn & BTN.jump) !== 0 && s.vy < 3.5));
  if (canClimb && tryMantle(s, w)) { s.jumpBuf = 0; s.slideCd = Math.max(s.slideCd, 0.2); out.ev |= EV.mantle; pullOver(s); return; } // Moving already on this tick, so that nobody stops for one
  if (s.jumpBuf > 0 && (s.grounded || s.air < MOVE.coyote) && s.vy <= 0.01) {
    if (!s.crouched || s.mode === MODE.slide || w.fits(s.x, s.y, s.z, stand, radius)) {
      if (s.mode === MODE.slide) s.slideCd = MOVE.slideCooldown;
      s.mode = MODE.walk; s.vy = MOVE.jump * (1 - s.leg * 0.3); s.grounded = 0; s.air = MOVE.coyote; s.jumpBuf = 0;
      out.ev |= EV.jump;
    }
  } else if (s.jumpBuf > 0 && kickOff(s, w)) out.ev |= EV.jump | EV.kick;

  const y = s.y, sliding = s.mode === MODE.slide && s.grounded !== 0;
  integrate(s, w, out, bodyHeight(s), radius); if (sliding && s.grounded) slideSlope(s, s.y - y);
}
/** Out of a slide and back on one's feet, no faster than one can run. Returns the speed left. */
function standUp(s: SimState, speed: number): number {
  const v = Math.min(speed, MOVE.tacSprint); s.vx *= v / speed; s.vz *= v / speed;
  s.mode = MODE.walk; s.crouched = 0; s.slideCd = MOVE.slideCooldown; return v;
}
/** Coming down slower than this is a stair or a kerb, not a landing. */
const SCUFF = 1;
/** Gravity, collision and landing for one tick. */
function integrate(s: SimState, w: WorldPhysics, out: StepOut, height: number, radius: number) {
  const stick = s.grounded !== 0 && s.vy <= 0;
  if (!stick) s.vy = Math.max(-MOVE.maxFall, s.vy - MOVE.gravity * DT); else s.vy = 0;
  const ox = s.x, oz = s.z, fall = s.vy, wasAir = !s.grounded;
  w.move(s, s.vx * DT, s.vy * DT, s.vz * DT, height, radius, stick);
  if (w.wallX || w.wallZ) {
    // Lose only the speed that was going into the wall.
    const into = s.vx * w.wallX + s.vz * w.wallZ;
    if (into < 0 && Math.hypot(s.x - ox, s.z - oz) < horizSpeed(s) * DT * 0.98) { s.vx -= w.wallX * into; s.vz -= w.wallZ * into; }
  }
  if (w.ceiling && s.vy > 0) s.vy = 0;
  if (w.grounded && s.vy <= 0) {
    s.grounded = 1; s.kicks = 0;
    if (wasAir) {
      if (-fall > SCUFF) { out.ev |= EV.land; out.landSpeed = -fall; }
      if (fall < -9 && fall > -13) { s.vx *= 0.75; s.vz *= 0.75; }
      s.air = Math.max(s.air, DT); // Lets a held crouch turn a landing into a slide on the next step.
    }
    s.vy = 0;
  } else { s.grounded = 0; s.air += DT; }
}
/** Seconds until the next round. Counts down a burst, and starts one where the gun fires them. */
function nextShot(s: SimState, g: WeaponDef): number {
  const v = g.salvo; if (!v || (!s.volley && v.aimed && s.ads < 0.5)) return g.interval;
  s.volley = (s.volley || v.count) - 1; return s.volley ? g.interval : v.wait;
}
/** Seconds one round takes, for a gun that is fed by hand. */
const perRound = (g: WeaponDef): number => (g.reloadEmpty - g.oneByOne!) / g.magazine;
/** How long a reload takes with `ammo` left in it. */
export const reloadTime = (g: WeaponDef, ammo: number): number => (g.oneByOne !== undefined ? g.oneByOne + (g.magazine - ammo) * perRound(g) : ammo > 0 ? g.reload : g.reloadEmpty);
/** Off the beat of the clock, so that rounding never puts a round in one tick earlier on one side of the wire. */
const OFF_BEAT = 0.0031;
/** Rounds that went in since there were `was` seconds left. The last one is counted at the end, with the magazine full. */
function feed(s: SimState, g: WeaponDef, was: number): void {
  const each = perRound(g), left = (t: number): number => Math.ceil((t - g.oneByOne! / 2 - OFF_BEAT) / each); s.ammo = Math.min(g.magazine, s.ammo + Math.max(0, left(was) - Math.max(0, left(s.reload))));
}
function weapon(s: SimState, pressed: number, out: StepOut, wantAds: boolean, wantFire: boolean) {
  const g = perkGun(gunOf(s.weapon, s.fit), s.perks), busy = s.mode === MODE.climb || s.weaponLock > 0;
  s.ads = approach(s.ads, wantAds && !busy && s.mode !== MODE.mantle ? 1 : 0, DT / g.adsTime);

  // Reload. Moving, sliding and vaulting never cancel it; firing does if a round is left.
  if (s.reload > 0) {
    if (pressed & BTN.fire && s.ammo > 0) s.reload = 0;
    else {
      const was = s.reload; s.reload = down(s.reload); if (g.oneByOne !== undefined) feed(s, g, was);
      if (s.reload <= 0) { s.reload = 0; s.ammo = g.magazine; out.ev |= EV.reloaded; }
    }
  } else if (s.ammo < g.magazine && ((pressed & BTN.reload) || (s.ammo === 0 && s.sinceShot > 0.18))) {
    s.reload = s.reloadDur = reloadTime(g, s.ammo); s.volley = 0; out.ev |= EV.reload;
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

  if (busy || s.ammo <= 0) s.volley = 0;
  const ready = (wantFire || s.volley > 0) && !busy && s.reload <= 0;
  if (g.spin) s.spin = approach(s.spin, ready && s.ammo > 0 && !(g.charges && s.fireCd > 0) ? 1 : 0, DT / (ready ? g.spin : 0.6));
  if (!ready || s.fireCd > 0) return;
  if (s.ammo <= 0) { if (pressed & BTN.fire) out.ev |= EV.empty; return; }
  if (g.spin && s.spin < 1) return;

  // ---- Shot
  s.ammo--; s.fireCd = (s.fireCd < 1e-5 - DT ? 0 : s.fireCd) + nextShot(s, g) / (s.doubleT > 0 ? STREAK.doubleRate : 1); if (g.charges) s.spin = 0; s.sinceShot = 0; s.shots = (s.shots + 1) % 4096;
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
