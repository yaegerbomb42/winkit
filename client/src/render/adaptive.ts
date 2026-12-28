import { clamp } from "@winkit/shared";

const WINDOW = 45, MIN = 0.5, DOWN = 0.88, UP = 1.08;
/** Milliseconds per frame: slower than SLOW is always too slow, and a 60 Hz screen at STEADY_60 is keeping up. The gap between them is the hysteresis. */
const SLOW = 19, STEADY_60 = 17.5, FASTER_THAN_60 = 14.5;
/** Good windows in a row before trying more pixels. */
const STEADY = 3;
/** Fast windows in a row that prove a faster screen. */
const PROOF = 8;
/** Milliseconds between steps up, how soon a slowdown counts against the last one, and the longest it then waits. */
const WAIT = 6000, REGRET = 10000, MAX_WAIT = 60000;

/** Decides how many pixels this machine can afford, from frame times alone. */
export class AdaptiveScale {
  scale = 1;
  private frames: number[] = [];
  /** Fast end of the last few windows. */ private quick: number[] = [];
  /** Frame time this screen and machine have shown they can keep up, so a 144 Hz display is not settled at 60. */ private best = 20;
  private good = 0; private changed = 0; private raised = -Infinity; private wait = WAIT; /** The scale that last proved too much. */ private tooMuch = 0;

  /** Call once a frame. The scale changes at most once every 45 frames. */
  frame(ms: number, now: number, on: boolean) {
    if (!on) { if (this.scale !== 1 || this.frames.length || this.quick.length) Object.assign(this, new AdaptiveScale()); return; }
    this.frames.push(ms); if (this.frames.length < WINDOW) return;
    const sorted = this.frames.sort((a, b) => a - b), mid = sorted[Math.floor(WINDOW * 0.7)]!; this.quick = [...this.quick, sorted[Math.floor(WINDOW * 0.3)]!].slice(-PROOF); this.frames = [];
    if (this.quick.length === PROOF) this.best = Math.max(6, Math.min(this.best, Math.max(...this.quick)));
    const limit = clamp(this.best * 1.35, 8.5, SLOW), steady = this.best > FASTER_THAN_60 ? STEADY_60 : limit * 0.9;
    this.good = mid <= steady ? this.good + 1 : 0;
    if (mid > SLOW || (mid > limit && this.scale > 0.75)) this.lower(now);
    else if (this.good >= STEADY && this.scale < 1 && now - this.changed > this.wait) this.raise(now);
  }
  private lower(now: number) {
    if (this.scale <= MIN) return;
    if (now - this.raised < REGRET) { this.tooMuch = this.scale; this.raised = -Infinity; this.wait = Math.min(MAX_WAIT, this.wait * 2); }
    this.scale = Math.max(MIN, this.scale * DOWN); this.changed = now;
  }
  private raise(now: number) {
    if (this.scale >= this.tooMuch) this.wait = WAIT; // What was too much before has held this time
    this.scale = Math.min(1, this.scale * UP); this.changed = this.raised = now; this.good = 0;
  }
}
