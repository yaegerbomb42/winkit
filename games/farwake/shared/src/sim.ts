import { newHit, type Hit, type Solid, type Space } from "./collide.ts";
import { paceOf, type Stats } from "./gun.ts";
import { clamp, Rng } from "./rng.ts";

/** One person's body and gun, moved on by one step. The server runs this as the truth and the page runs it to answer the hand at once. */
export const DT = 1 / 60, RADIUS = 0.34, STAND = 1.8, CROUCH = 1.16, EYE = 1.66, EYE_LOW = 1.02, STEP = 0.45, GRAVITY = 19, JUMP = 6;
export const BTN = { fire: 1, ads: 2, jump: 4, crouch: 8, sprint: 16, reload: 32, use: 64, leanL: 128, leanR: 256, stitch: 512, heal: 1024 } as const;
export interface Command { seq: number; btn: number; /** -127 to 127. */ mx: number; mz: number; yaw: number; pitch: number; /** Step of the server that was on screen, for fair hits. */ seen: number }
export interface Body {
  x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw: number; pitch: number;
  crouch: number; ground: number; /** Steps since the ground was left. */ air: number; slide: number; lean: number; held: number; swim: number;
  /** 0 when not climbing, else how far along. */ mt: number; md: number; mx: number; my: number; mz: number; nx: number; ny: number; nz: number;
  ads: number; ammo: number; reserve: number; /** 1 with a round in the chamber. */ load: number; magOut: number; wait: number; kp: number; ky: number; shots: number; heal: number; busy: number; /** 0 to 1: cold makes the legs heavy. */ cold: number;
}
export const BODY_KEYS = ["x", "y", "z", "vx", "vy", "vz", "yaw", "pitch", "crouch", "ground", "air", "slide", "lean", "held", "swim", "mt", "md", "mx", "my", "mz", "nx", "ny", "nz", "ads", "ammo", "reserve", "load", "magOut", "wait", "kp", "ky", "shots", "heal", "busy", "cold"] as const satisfies readonly (keyof Body)[];
export const newBody = (x: number, y: number, z: number, yaw = 0): Body => ({ x, y, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, crouch: 0, ground: 1, air: 0, slide: 0, lean: 0, held: 0, swim: 0, mt: 0, md: 0, mx: 0, my: 0, mz: 0, nx: 0, ny: 0, nz: 0, ads: 0, ammo: 20, reserve: 80, load: 0, magOut: 0, wait: 0, kp: 0, ky: 0, shots: 0, heal: 0, busy: 0, cold: 0 });
export interface Shot { x: number; y: number; z: number; dx: number; dy: number; dz: number; n: number }
export interface StepOut { shots: Shot[]; /** Speed of a hard landing, else 0. */ landed: number; dry: boolean; jumped: boolean; climbed: number; magOut: boolean; magIn: boolean; slid: boolean }
export const newOut = (): StepOut => ({ shots: [], landed: 0, dry: false, jumped: false, climbed: 0, magOut: false, magIn: false, slid: false });

const list: Solid[] = [], N = { nx: 0, ny: 0, nz: 0 }, P = { x: 0, y: 0, z: 0 }, H: Hit = newHit(), H2: Hit = newHit();
export const heightOf = (s: Body): number => STAND + (CROUCH - STAND) * s.crouch;
export const eyeOf = (s: Body): number => EYE + (EYE_LOW - EYE) * s.crouch - (s.slide > 0 ? 0.22 : 0);
export function eyePoint(s: Body, out: { x: number; y: number; z: number }): void { const l = s.lean * 0.42; out.x = s.x + Math.cos(s.yaw) * l; out.y = s.y + eyeOf(s) - Math.abs(s.lean) * 0.07; out.z = s.z - Math.sin(s.yaw) * l; }
export function aimDir(yaw: number, pitch: number, out: { x: number; y: number; z: number }): void { const c = Math.cos(pitch); out.x = -Math.sin(yaw) * c; out.y = Math.sin(pitch); out.z = -Math.cos(yaw) * c; }

const WALK = 3.7, RUN = 6.3, SNEAK = 1.9, MAX_CLIMB = 2.25;

export function step(s: Body, c: Command, g: Stats, space: Space, out: StepOut): void {
  const pressed = c.btn & ~s.held, b = c.btn; s.held = b; s.yaw = c.yaw; s.pitch = clamp(c.pitch, -1.54, 1.54);
  gun(s, c, g, b, pressed, out);
  if (s.mt > 0) { climb(s); return; }
  const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = -fz, rz = fx, mx = c.mx / 127, mz = c.mz / 127;
  let wx = fx * mz + rx * mx, wz = fz * mz + rz * mx; const wl = Math.sqrt(wx * wx + wz * wz); if (wl > 1) { wx /= wl; wz /= wl; }
  const moving = wl > 0.1, water = space.ground.terrain.water(s.x, s.z), deep = water - s.y; s.swim = deep > 1.15 ? 1 : 0;

  // Stance
  const low = !!(b & BTN.crouch), flat = Math.sqrt(s.vx * s.vx + s.vz * s.vz);
  if (pressed & BTN.crouch && s.ground && flat > 5 && !s.swim) { s.slide = 1; const k = Math.max(flat, 7.7) / flat; s.vx *= k; s.vz *= k; out.slid = true; }
  if (s.slide > 0) { s.slide -= DT / 0.95; if (!low || flat < 2.2 || s.swim) s.slide = 0; if (s.slide < 0) s.slide = 0; }
  if (low) s.crouch = Math.min(1, s.crouch + DT * 8.5);
  else if (s.crouch > 0) { const n = Math.max(0, s.crouch - DT * 6.5), h = STAND + (CROUCH - STAND) * n; P.x = s.x; P.y = s.y + h - RADIUS + 0.05; P.z = s.z; if (!space.push(P, RADIUS - 0.06, space.near(s.x, s.z, 0.6, list), N)) s.crouch = n; }
  const wantLean = (b & BTN.leanR ? 1 : 0) - (b & BTN.leanL ? 1 : 0); let lean = b & BTN.sprint && moving ? 0 : wantLean;
  if (lean) { const e = s.y + eyeOf(s), sx = Math.cos(s.yaw) * lean, sz = -Math.sin(s.yaw) * lean; if (space.ray(s.x, e, s.z, sx, 0, sz, 0.75, H)) lean *= clamp((H.t - 0.25) / 0.5, 0, 1); }
  s.lean += clamp(lean - s.lean, -DT * 6, DT * 6);

  // Speed on the ground and in the air
  const run = !!(b & BTN.sprint) && mz > 0.3 && s.ads < 0.3 && s.crouch < 0.4 && s.heal <= 0;
  let top = s.swim ? 2.1 : s.crouch > 0.5 ? SNEAK : run ? RUN : WALK; top *= paceOf(g) * (1 - s.cold * 0.18) * (1 - s.ads * 0.42) * (s.heal > 0 ? 0.6 : 1); if (deep > 0.35 && !s.swim) top *= 0.68; if (mz < -0.1) top *= 0.86;
  if (s.slide > 0) { const f = 1 - DT * 0.85; s.vx *= f; s.vz *= f; if (s.ground) { s.vx += s.nx * DT * 9; s.vz += s.nz * DT * 9; } s.vx += rx * mx * DT * 3; s.vz += rz * mx * DT * 3; }
  else if (s.ground || s.swim) { const a = DT * (moving ? 46 : 38), dx = wx * top - s.vx, dz = wz * top - s.vz, d = Math.sqrt(dx * dx + dz * dz), k = d > a ? a / d : 1; s.vx += dx * k; s.vz += dz * k; }
  else if (moving) { const along = s.vx * wx + s.vz * wz, add = Math.min(DT * 11, Math.max(0, Math.max(top, 3.2) - along)); s.vx += wx * add; s.vz += wz * add; }
  if (s.swim) { s.vy += (clamp((deep - 1.32) * 3 + (b & BTN.jump ? 1.1 : 0), -2.5, 2.2) - s.vy) * DT * 5; s.vz += DT * 0.9; } else s.vy -= GRAVITY * DT;

  // Jump, or climb what is in the way
  if (pressed & BTN.jump || (b & BTN.jump && !s.ground && s.air > 5 && s.vy < 3)) {
    if (reachUp(s, fx, fz, mz > 0.2, space)) { out.climbed = s.md; return; }
    if (pressed & BTN.jump && (s.ground || s.air < 7) && !s.swim) { s.vy = JUMP; s.ground = 0; s.air = 9; out.jumped = true; if (s.slide > 0) { s.slide = 0; s.vx *= 0.92; s.vz *= 0.92; } }
  }

  // Move, then out of whatever that ran into
  const was = s.y; s.x += s.vx * DT; s.y += s.vy * DT; s.z += s.vz * DT; space.near(s.x, s.z, 1.1, list); const h = heightOf(s);
  for (const cy of [STEP + RADIUS, (STEP + h) / 2, h - RADIUS]) {
    P.x = s.x; P.y = s.y + cy; P.z = s.z; if (!space.push(P, RADIUS, list, N)) continue;
    s.x = P.x; s.z = P.z; const y = P.y - cy; if (y < s.y - 1e-4) { s.y = y; if (s.vy > 0) s.vy = 0; }
    const l = Math.sqrt(N.nx * N.nx + N.nz * N.nz); if (l > 0.3) { const nx = N.nx / l, nz = N.nz / l, vn = s.vx * nx + s.vz * nz; if (vn < 0) { s.vx -= vn * nx; s.vz -= vn * nz; } }
  }
  // Feet
  const snap = s.ground && s.vy <= 0 ? 0.38 : 0, topY = Math.max(was, s.y) + STEP; let best = -Infinity, steep = false, sx = 0, sz = 0;
  for (let i = 0; i < 5; i++) {
    const ox = i === 1 ? 0.2 : i === 2 ? -0.2 : 0, oz = i === 3 ? 0.2 : i === 4 ? -0.2 : 0; if (!space.support(s.x + ox, s.z + oz, topY, s.y - snap, H)) continue;
    if (H.ny < 0.62) { if (i === 0) { steep = true; sx = H.nx; sz = H.nz; if (H.y > s.y) { s.y = H.y; if (s.vy < -3) s.vy = -3; } } continue; }
    if (i && H.y > s.y + 0.02 && H.y - s.y < 0.02 + 0.4 * (1 - H.ny)) continue; if (H.y > best) { best = H.y; s.nx = H.nx; s.nz = H.nz; }
  }
  if (best > -Infinity && s.vy <= 0.01) { if (!s.ground && s.vy < -6) out.landed = -s.vy; s.y = best; s.vy = 0; s.ground = 1; s.air = 0; }
  else { s.ground = 0; s.air = Math.min(250, s.air + 1); if (steep) { s.vx += sx * DT * 16; s.vz += sz * DT * 16; } }
  const under = space.ground.at(s.x, s.z); if (s.y < under - 0.9 && !space.ground.terrain.carved(s.x, s.y + 0.5, s.z)) { s.y = under; s.vy = 0; } // Never through the world
}

function reachUp(s: Body, fx: number, fz: number, forward: boolean, space: Space): boolean {
  if (!forward && s.ground) return false;
  for (const d of [0.55, 0.85]) {
    const x = s.x + fx * d, z = s.z + fz * d; if (!space.support(x, z, s.y + MAX_CLIMB, s.y + (s.ground ? 0.55 : 0.2), H) || H.ny < 0.7) continue;
    const y = H.y + 0.01; if (!space.clear(x + fx * 0.12, y, z + fz * 0.12, 0.27, CROUCH - 0.06) || space.ray(s.x, s.y + 1, s.z, 0, 1, 0, Math.max(0.2, y - s.y + 0.4), H2)) continue;
    s.mt = 1e-3; s.mx = s.x; s.my = s.y; s.mz = s.z; s.nx = x + fx * 0.12; s.ny = y; s.nz = z + fz * 0.12; s.md = y - s.y; s.vx = s.vy = s.vz = 0; s.slide = 0; return true;
  }
  return false;
}
function climb(s: Body): void {
  const fast = s.md < 1.15; s.mt += DT / (fast ? 0.34 : 0.3 + s.md * 0.2); const t = Math.min(1, s.mt), up = Math.min(1, t * 1.55), on = clamp((t - (fast ? 0.25 : 0.45)) / (fast ? 0.75 : 0.55), 0, 1), e = 1 - (1 - up) ** 2, f = on * on * (3 - 2 * on);
  s.y = s.my + (s.ny - s.my) * e; s.x = s.mx + (s.nx - s.mx) * f; s.z = s.mz + (s.nz - s.mz) * f; s.crouch = Math.max(s.crouch, fast ? 0.35 : on * 0.8);
  if (t >= 1) { s.mt = 0; s.ground = 1; s.air = 0; const k = fast ? 4.4 : 1.2; s.vx = -Math.sin(s.yaw) * k; s.vz = -Math.cos(s.yaw) * k; s.vy = 0; }
}

/** The magazine leaves and arrives at these parts of a reload. A reload broken off in between leaves the gun without one. */
const OUT_AT = 0.28, IN_AT = 0.66;
function gun(s: Body, c: Command, g: Stats, b: number, pressed: number, out: StepOut): void {
  s.wait = Math.max(0, s.wait - DT); s.busy = Math.max(0, s.busy - DT);
  const climbing = s.mt > 0, running = !!(b & BTN.sprint) && c.mz > 38 && s.ground > 0 && s.crouch < 0.4 && !(b & BTN.ads);
  const aim = !!(b & BTN.ads) && !climbing && s.load === 0 && s.busy === 0 && s.heal <= 0; s.ads = clamp(s.ads + (aim ? DT / g.ads : -DT / (g.ads * 0.8)), 0, 1);
  // The sight falls back by most of what the shot lifted it
  const back = Math.exp(-g.settle * DT * (s.wait > 0 ? 0.35 : 1)); s.kp *= back; s.ky *= back;
  if (s.heal > 0) { s.heal = b & BTN.heal ? s.heal + DT : 0; }
  const cap = Math.round(g.mag);
  if (pressed & BTN.reload && s.load === 0 && s.reserve > 0 && (s.ammo < cap || s.magOut) && !climbing) s.load = s.magOut ? OUT_AT : 1e-3;
  if (s.load > 0) {
    if (climbing || (b & BTN.stitch) || (pressed & BTN.fire && s.ammo > 0 && !s.magOut)) s.load = 0;
    else {
      const was = s.load; s.load += DT / g.reload;
      if (was < OUT_AT && s.load >= OUT_AT) { s.reserve += Math.max(0, s.ammo - 1); s.ammo = Math.min(1, s.ammo); s.magOut = 1; out.magOut = true; } // One round stays in the chamber
      if (was < IN_AT && s.load >= IN_AT) { const n = Math.min(cap - s.ammo, s.reserve); s.ammo += n; s.reserve -= n; s.magOut = 0; out.magIn = true; }
      if (s.load >= 1) s.load = 0;
    }
  }
  if (!(b & BTN.fire) || climbing || running || s.busy > 0 || s.heal > 0 || (b & BTN.stitch) || (s.load > 0 && s.magOut)) return;
  if (!(pressed & BTN.fire) && !g.auto) return; if (s.wait > 1e-6) return;
  if (s.ammo <= 0) { if (pressed & BTN.fire) out.dry = true; return; }
  s.ammo--; s.load = 0; s.wait += 60 / g.rpm; s.shots = (s.shots + 1) & 0xffff;
  const eye = { x: 0, y: 0, z: 0 }, d = { x: 0, y: 0, z: 0 }; eyePoint(s, eye); const r = new Rng(s.shots * 7919 + 17), speed = Math.sqrt(s.vx * s.vx + s.vz * s.vz);
  const wide = (g.hip * (1 + speed * 0.12) * (s.ground ? 1 : 2.2) * (1 - s.crouch * 0.3) * (1 - s.ads) + s.ads * g.sway * 0.12 * (1 + speed * 0.3)) * (Math.PI / 180), a = r.next() * 6.2832, q = Math.sqrt(r.next()) * wide;
  aimDir(s.yaw + s.ky + Math.cos(a) * q, clamp(s.pitch + s.kp + Math.sin(a) * q, -1.55, 1.55), d); out.shots.push({ ...eye, dx: d.x, dy: d.y, dz: d.z, n: s.shots });
  const hold = (1 - s.crouch * 0.18) * (1 - s.ads * 0.22) * (Math.PI / 180), climbUp = Math.min(1, 0.55 + s.kp * 14); s.kp += g.kick * hold * (1.1 - climbUp * 0.3); s.ky += (r.next() - 0.5 + Math.sin(s.shots * 0.9) * 0.35) * 2 * g.sway * hold;
}
