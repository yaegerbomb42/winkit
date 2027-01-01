/* A start menu hardly moves. Where drawing it is slow, it rests between pictures, so that the machine has time for clicks and keys. */
/** A picture that takes longer than this, in milliseconds, is followed by a rest just as long, but never longer than the second number. */
const SLOW = 40, MOST = 400;
/** After this long a picture counts as finished, whatever the graphics say. */
const GIVE_UP = 10_000;

/** Asks the graphics whether all they were given so far is drawn. Without waiting for it. */
export function drawn(gl: WebGL2RenderingContext): () => boolean {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); if (!fence) return () => true;
  let done = false;
  return () => { if (!done && (gl.isContextLost() || gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED)) { done = true; gl.deleteSync(fence); } return done; };
}

/** Waits until the graphics are done, but not for ever. */
export async function settled(finished: () => boolean, most = GIVE_UP, every = 30): Promise<void> {
  for (let waited = 0; !finished() && waited < most; waited += every) await new Promise((go) => setTimeout(go, every));
}

export class Breather {
  private finished: (() => boolean) | null = null; private took = 0; private rest = 0; private missed = 0;
  /** Called every frame with the milliseconds since the last one. The seconds to draw for, or null while the last picture is not finished, or resting. */
  next(ms: number): number | null {
    this.missed += ms;
    if (this.finished) { this.took += ms; if (!this.finished() && this.took < GIVE_UP) return null; this.finished = null; this.rest = this.took > SLOW ? Math.min(MOST, this.took) : 0; }
    else this.rest -= ms;
    if (this.rest > 0) return null;
    const s = Math.min(0.25, this.missed / 1000); this.missed = 0; return s;
  }
  /** A picture was handed to the graphics. */
  drew(finished: () => boolean): void { this.finished = finished; this.took = 0; }
}
