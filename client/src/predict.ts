import { DIVE, EV, MODE, MOVE, aloft, copySim, createSim, createStepOut, quantizeCommand, simDiffers, stepPlayer, writeCommand, Writer, type Command, type SimState, type Snapshot, type StepOut, type WorldPhysics } from "@winkit/shared";

interface Pending { cmd: Command; after: SimState; sent: number }

/**
 * Runs the shared simulation the instant input happens and quietly repairs it when the server
 * disagrees. Normal play produces no corrections at all: both sides execute the same code.
 */
export class Predictor {
  readonly cur = createSim(); readonly prev = createSim();
  private pending: Pending[] = []; private pool: Pending[] = [];
  private seq = 0; private writer = new Writer(); private scratch: StepOut = createStepOut(); readonly out: StepOut = createStepOut();
  /** Remaining visual error after a correction; fades out so repairs are never seen as a jerk. */
  readonly error = { x: 0, y: 0, z: 0 };
  /** Still to land from the fall this body began in the air with; and the speed of a landing that only a correction knew of, for the next tick to tell. */
  private falling = false; private owed = 0;
  active = false; rtt = 60; corrections = 0; env = { frozen: false };

  constructor(public phys: WorldPhysics) {}
  /** A new body: discard everything predicted for the old one. */
  reset() { this.active = this.falling = false; this.owed = 0; this.pool.push(...this.pending.splice(0)); this.error.x = this.error.y = this.error.z = 0; }
  resetSession() { this.reset(); this.seq = 0; this.corrections = 0; }

  /** Advances one tick and returns the encoded command. Events are left in {@link out}. */
  step(input: { buttons: number; mx: number; my: number }, yaw: number, pitch: number, view: number, now: number): Uint8Array {
    const p = this.pool.pop() ?? { cmd: { seq: 0, buttons: 0, mx: 0, my: 0, yaw: 0, pitch: 0, view: 0 }, after: createSim(), sent: 0 }, c = p.cmd;
    c.seq = ++this.seq; c.buttons = input.buttons; c.mx = input.mx; c.my = input.my; c.yaw = yaw; c.pitch = pitch; c.view = view; quantizeCommand(c);
    this.out.ev = 0;
    if (this.active) { copySim(this.cur, this.prev); stepPlayer(this.cur, c, this.phys, this.env, this.out); this.landOnce(); }
    copySim(this.cur, p.after); p.sent = now; this.pending.push(p);
    if (this.pending.length > 120) this.pool.push(this.pending.shift()!);
    this.writer.reset(); writeCommand(this.writer, c);
    return this.writer.bytes();
  }

  /** A landing is felt exactly once, also when the server had to correct the fall around it. */
  private landOnce(): void {
    const o = this.out; if (this.owed) { o.ev |= EV.land | EV.crash; o.landSpeed = this.owed; this.owed = 0; return; }
    if (!(o.ev & EV.crash)) { this.falling ||= this.cur.mode === MODE.seat; return; }
    if (this.falling) this.falling = false; else o.ev &= ~(EV.crash | EV.land);
  }

  reconcile(s: Snapshot, now: number) {
    let acked: Pending | undefined;
    while (this.pending.length && this.pending[0]!.cmd.seq <= s.ack) { if (acked) this.pool.push(acked); acked = this.pending.shift()!; }
    if (acked) { if (acked.cmd.seq === s.ack) this.rtt += (now - acked.sent - this.rtt) * 0.1; this.pool.push(acked); }
    if (s.ack > this.seq) this.seq = s.ack; // Rejoined: carry on from what the server has seen
    if (!s.self) return;
    if (!this.active) { copySim(s.self, this.cur); copySim(s.self, this.prev); this.active = true; this.falling = aloft(this.cur); this.replay(); return; }
    if (acked && acked.cmd.seq === s.ack && !simDiffers(acked.after, s.self)) return;
    if (!acked && this.pending.length) return; // Nothing new was simulated
    const { x, y, z, vy } = this.cur;
    const px = this.cur.x - this.prev.x, py = this.cur.y - this.prev.y, pz = this.cur.z - this.prev.z;
    copySim(s.self, this.cur); this.replay(); this.corrections++;
    if (this.falling && !aloft(this.cur)) { this.falling = false; this.owed = Math.max(DIVE.crash, -vy); }
    const dx = x - this.cur.x, dy = y - this.cur.y, dz = z - this.cur.z, e = this.error;
    if (Math.hypot(dx, dy, dz) < 2.5) { e.x += dx; e.y += dy; e.z += dz; } else e.x = e.y = e.z = 0;
    copySim(this.cur, this.prev); this.prev.x -= px; this.prev.y -= py; this.prev.z -= pz;
  }
  private replay() { for (const p of this.pending) { stepPlayer(this.cur, p.cmd, this.phys, this.env, this.scratch); copySim(this.cur, p.after); } }
  relax(dt: number) { const k = Math.exp(-13 * dt), e = this.error; e.x *= k; e.y *= k; e.z *= k; }
}
/** Vertical change in one tick that came from a step or kerb, for camera smoothing. */
export const stepHeight = (a: SimState, b: SimState) => (a.grounded && b.grounded && Math.abs(b.y - a.y) > 0.1 && Math.abs(b.y - a.y) <= MOVE.stepHeight + 0.01 ? b.y - a.y : 0);
