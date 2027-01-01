/* A start menu hardly moves. Where drawing it is slow, it rests between pictures, so that the machine has time for clicks and keys. */
/** A picture that takes longer than this, in milliseconds, is followed by a rest just as long, but never longer than the second number. */
const SLOW = 40, MOST = 400;

export class Breather {
  private drew = false; private rest = 0; private missed = 0;
  /** Called every frame with the milliseconds since the last one. The seconds to draw for, or null while resting. */
  next(ms: number): number | null {
    if (this.drew) this.rest = ms > SLOW ? Math.min(MOST, ms) : 0; else this.rest -= ms;
    this.missed += ms; this.drew = this.rest <= 0; if (!this.drew) return null;
    const s = Math.min(0.25, this.missed / 1000); this.missed = 0; return s;
  }
}
