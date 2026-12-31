import { type Stats } from "../../shared/src/gun.ts";
import { wire } from "../../shared/src/protocol.ts";
import { DT, newBody, newOut, step, type Body, type Command, type StepOut } from "../../shared/src/sim.ts";
import type { Space } from "../../shared/src/collide.ts";
import { readSelf } from "./net.ts";

/** Moves the body the moment a key is down, and settles with the server's word when it comes. */
export class Predictor {
  body: Body = newBody(0, 0, 0); before: Body = newBody(0, 0, 0); private sent: Command[] = []; private seq = 0; private left = 0; private outbox: Command[] = []; /** What is still being smoothed away after a correction. */ slip = { x: 0, y: 0, z: 0 }; corrections = 0; readonly out: StepOut = newOut(); private quiet = newOut(); private truth = newBody(0, 0, 0);
  constructor(private space: Space) {}
  reset(b: Body, seq = 0): void { Object.assign(this.body, b); Object.assign(this.before, b); this.sent.length = this.outbox.length = 0; this.seq = Math.max(this.seq, seq); this.slip.x = this.slip.y = this.slip.z = 0; this.left = 0; }
  /** Runs the steps that are due. `make` is asked for the buttons of each. */
  run(dt: number, stats: Stats, make: (seq: number) => Command, send: (l: Command[]) => void, each: (o: StepOut) => void): number {
    this.left = Math.min(this.left + dt, 0.2); while (this.left >= DT) { this.left -= DT; const c = wire(make(++this.seq)); this.sent.push(c); if (this.sent.length > 180) this.sent.shift(); this.outbox.push(c); Object.assign(this.before, this.body); const o = this.out; o.shots.length = 0; o.landed = o.climbed = 0; o.dry = o.jumped = o.magOut = o.magIn = o.slid = false; step(this.body, { ...c }, stats, this.space, o); each(o); }
    if (this.outbox.length >= 2) { send(this.outbox); this.outbox = []; } const k = Math.exp(-dt * 11); this.slip.x *= k; this.slip.y *= k; this.slip.z *= k; return this.left / DT;
  }
  settle(seq: number, v: DataView, stats: Stats): void {
    readSelf(v, this.truth); while (this.sent.length && this.sent[0]!.seq <= seq) this.sent.shift(); const b = this.body, x = b.x, y = b.y, z = b.z, o = this.quiet; Object.assign(b, this.truth); for (const c of this.sent) step(b, { ...c }, stats, this.space, o); o.shots.length = 0;
    const d = Math.hypot(b.x - x, b.y - y, b.z - z); if (d > 0.002) { this.corrections++; if (d > 3) { this.slip.x = this.slip.y = this.slip.z = 0; Object.assign(this.before, b); } else { this.slip.x += x - b.x; this.slip.y += y - b.y; this.slip.z += z - b.z; this.before.x += b.x - x; this.before.y += b.y - y; this.before.z += b.z - z; } }
  }
  /** Where the body is between two steps. */
  at(f: number, out: Body): Body { const a = this.before, b = this.body; Object.assign(out, b); for (const k of ["x", "y", "z", "crouch", "lean", "ads", "kp", "ky"] as const) out[k] = a[k] + (b[k] - a[k]) * f; out.x += this.slip.x; out.y += this.slip.y; out.z += this.slip.z; return out; }
}
