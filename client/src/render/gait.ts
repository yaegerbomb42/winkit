import { clamp, lerp, wrapAngle } from "@winkit/shared";

/*
 * Where feet go. A foot that carries weight stays where it is in the world until the next step, whatever the body does;
 * steps follow the distance walked, so nothing skates at any speed or in any direction.
 */
export interface Foot { /** On the ground, in the world. */ x: number; z: number; yaw: number; /** Metres off the ground, unscaled. */ lift: number; /** Toes up, in radians; negative with the heel up. */ pitch: number; /** Share of the step so far, or -1 with weight on it. */ step: number; fromX: number; fromZ: number; fromYaw: number; from: number }
export interface Walk {
  x: number; z: number; /** Where they look, and which way the hips point. */ yaw: number; hips: number; size: number;
  /** Over the floor, in the world, in body sizes per second. */ vx: number; vz: number; /** What the floor itself does, metres per second. */ carryX: number; carryZ: number;
  crouch: number; limp: boolean; /** Off the ground, or holding on to something: feet are not put down. */ loose: boolean;
}
const foot = (): Foot => ({ x: 0, z: 0, yaw: 0, lift: 0, pitch: 0, step: -1, fromX: 0, fromZ: 0, fromYaw: 0, from: 0 });
const STILL = 0.3, STEP_TIME = 0.24, WIDTH = 0.115, FORE = 0.085, APART = 0.12, TWIST = 0.4, FAR = 1.5, LEASH = 0.34, FULL_TURN = Math.PI * 2;
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** Metres from one step of a foot to its next, and the share of that during which it carries weight. */
export const stride = (v: number): number => 0.8 + 0.42 * v;
export const weightShare = (v: number, crouch: number): number => Math.min(0.62, (0.92 + crouch * 0.12) / stride(v));

export class Gait {
  /** 0 to 1; the left foot comes down at 0 and the right one at a half. */
  phase = 0;
  readonly feet: readonly [Foot, Foot] = [foot(), foot()];
  /** 0 standing, 1 walking or faster. */
  moving = 0; private going = false; private x = NaN; private z = 0;

  /** Under the body, standing: feet apart, the left one a little ahead, wider and longer when low. */
  private home(w: Walk, side: number): { x: number; z: number } {
    const a = this.going ? w.hips : w.yaw, wide = side * lerp(WIDTH, 0.15, w.crouch) * w.size, fore = (this.going ? w.crouch * 0.05 : lerp(FORE, side < 0 ? 0.2 : 0.36, w.crouch)) * side * w.size, s = Math.sin(a), c = Math.cos(a);
    return { x: w.x + c * wide + s * fore, z: w.z - s * wide + c * fore };
  }
  /** Puts both feet under the body at once. */
  private gather(w: Walk): void { this.feet.forEach((f, i) => { const h = this.home(w, i ? 1 : -1); Object.assign(f, { ...foot(), x: h.x, z: h.z, yaw: w.hips }); }); }

  update(w: Walk, dt: number): void {
    const v = Math.hypot(w.vx, w.vz), jumped = !(Math.hypot(w.x - this.x, w.z - this.z) < FAR); this.x = w.x; this.z = w.z;
    const going = !w.loose && v > (this.going ? STILL * 0.6 : STILL); if (going && !this.going) { this.phase = weightShare(v, w.crouch) / 2; for (const f of this.feet) f.step = -1; } this.going = going;
    this.moving += (Math.min(1, v / 1.2) * Number(!w.loose) - this.moving) * (1 - Math.exp(-14 * dt));
    if (going) this.phase = (this.phase + (dt * v) / stride(v)) % 1;
    if (jumped || w.loose) { this.gather(w); return; }
    for (const f of this.feet) { f.x += w.carryX * dt; f.z += w.carryZ * dt; }
    if (going) this.walk(w, v, dt); else this.settle(w, dt);
  }

  private walk(w: Walk, v: number, dt: number): void {
    const share = weightShare(v, w.crouch), long = stride(v), dx = w.vx / v, dz = w.vz / v, sin = Math.sin(w.hips), cos = Math.cos(w.hips), ahead = -(dx * sin + dz * cos), aside = dx * cos - dz * sin;
    this.feet.forEach((f, i) => {
      const side = i ? 1 : -1, p = (this.phase + i * 0.5) % 1, h = this.home(w, side), reach = share * long * (w.limp && i ? 0.55 : 1) * w.size;
      if (p < share) {
        const s = p / share, off = (0.5 - s) * reach, ix = h.x + dx * off, iz = h.z + dz * off, ex = f.x - ix, ez = f.z - iz, e = Math.hypot(ex, ez), most = LEASH * w.size;
        if (e > most) { f.x = ix + (ex / e) * most; f.z = iz + (ez / e) * most; }
        f.step = -1; f.lift *= Math.exp(-25 * dt); const heel = clamp((s - 0.55) / 0.45, 0, 1), strike = clamp(1 - s / 0.16, 0, 1);
        f.pitch = -smooth(heel) * 0.75 * Math.max(0.25, ahead) + strike * 0.22 * Math.max(0, ahead); return;
      }
      const u = (p - share) / (1 - share); if (f.step < 0) Object.assign(f, { fromX: f.x, fromZ: f.z, fromYaw: f.yaw, from: u });
      const t = clamp((u - f.from) / Math.max(1e-3, 1 - f.from), 0, 1), k = smooth(t), on = (1 - u) * (1 - share) * long * w.size + reach / 2, pass = Math.sin(t * Math.PI) * 0.1 * aside * side * Math.sign(aside || 1) * w.size; // Crossing legs pass in front of and behind each other
      f.step = t; f.x = lerp(f.fromX, h.x + dx * on, k) + sin * pass; f.z = lerp(f.fromZ, h.z + dz * on, k) + cos * pass; f.yaw = f.fromYaw + wrapAngle(w.hips - f.fromYaw) * k;
      f.lift = Math.sin(Math.PI * t ** 0.8) * (0.05 + v * 0.031) * (1 - w.crouch * 0.35) * (w.limp && i ? 0.5 : 1);
      f.pitch = lerp(-0.75 * Math.max(0.25, ahead) * (f.from < 0.2 ? 1 : 0), 0.22 * Math.max(0, ahead), smooth(clamp(t * 1.15, 0, 1))) - Math.sin(t * Math.PI) * Math.min(0.5, v * 0.05) * Math.max(0, ahead);
    });
  }
  /** Standing: one foot at a time steps back under the body when it has been left behind or twisted. */
  private settle(w: Walk, dt: number): void {
    const off = this.feet.map((f, i) => { const h = this.home(w, i ? 1 : -1); return Math.hypot(f.x - h.x, f.z - h.z) / w.size + Math.max(0, Math.abs(wrapAngle(f.yaw - w.yaw)) - 0.2) * (APART / TWIST); });
    this.feet.forEach((f, i) => {
      f.pitch *= Math.exp(-16 * dt); const other = this.feet[1 - i]!;
      if (f.step < 0) { f.lift = 0; if (off[i]! < APART || other.step >= 0 || off[1 - i]! > off[i]!) return; Object.assign(f, { step: 0, from: 0, fromX: f.x, fromZ: f.z, fromYaw: f.yaw }); }
      const h = this.home(w, i ? 1 : -1), was = f.step, t = Math.min(1, was + dt / STEP_TIME), k = was >= 1 ? 1 : (smooth(t) - smooth(was)) / (1 - smooth(was)); f.step = t;
      f.x += (h.x - f.x) * k; f.z += (h.z - f.z) * k; f.yaw += wrapAngle(w.yaw + (i ? -0.12 : 0.12) - f.yaw) * k; f.lift = Math.max(Math.sin(Math.PI * t) * 0.055, f.lift * Math.exp(-14 * dt) * (1 - t)); if (t >= 1) { f.step = -1; f.lift = 0; }
    });
  }
  /** How far the hips have dropped or risen, -1 to 1: twice a stride, low on a bent leg when running, high over a straight one when walking. */
  bounce(v: number): number { const k = clamp((v - 2) / 2, 0, 1); return Math.cos((this.phase - weightShare(v, 0) / 2) * 2 * FULL_TURN) * lerp(0.4, -1, k) * this.moving; }
  /** 1 with the left leg ahead, -1 with the right one. */
  lead(): number { return Math.cos(this.phase * FULL_TURN) * this.moving; }
  /** 1 with the weight on the left leg, -1 on the right one. */
  weight(v: number): number { return Math.cos((this.phase - weightShare(v, 0) / 2) * FULL_TURN) * this.moving; }
}
