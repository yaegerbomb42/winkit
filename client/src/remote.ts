import { NET, TICK_RATE, clamp, lerp, lerpAngle, type EntitySample, type Snapshot } from "@winkit/shared";

interface Track { ticks: number[]; samples: EntitySample[]; out: EntitySample; shown: boolean }
const MS = 1000 / TICK_RATE;
/** Ticks without news after which somebody was out of sight, and not just late. */
const GAP = 12;

/** Turns irregular snapshots into smooth motion a fixed moment in the past, and reports exactly which moment. */
export class RemoteWorld {
  readonly tracks = new Map<number, Track>();
  /** The server tick currently on screen. Sent with every command so the server can rewind to it. */
  viewTick = 0;
  private offset = NaN; private jitter = 1; private delay: number = NET.interpTicks;

  reset() { this.tracks.clear(); this.offset = NaN; this.viewTick = 0; this.jitter = 1; this.delay = NET.interpTicks; }
  /** Estimate of the newest tick that could have reached us by now. */
  serverTick(now: number) { return Number.isNaN(this.offset) ? 0 : now / MS + this.offset; }
  forget(id: number) { this.tracks.delete(id); }
  /** The next person on screen after `from`, up (1) or down (-1) in id order and round again at the end. 0 when there is nobody. */
  cycle(from: number, dir: -1 | 1, ok: (id: number) => boolean = () => true): number {
    let next = 0, first = 0;
    for (const [id, t] of this.tracks) {
      if (!t.shown || !ok(id)) continue;
      if ((id - from) * dir > 0 && (!next || (id - next) * dir < 0)) next = id;
      if (!first || (id - first) * dir < 0) first = id;
    }
    return next || first;
  }

  push(s: Snapshot, now: number) {
    const o = s.tick - now / MS;
    if (Number.isNaN(this.offset) || Math.abs(o - this.offset) > 60) { this.offset = o; this.jitter = 1; }
    else {
      const late = this.offset - o; // Positive when this packet took longer than usual
      this.offset += (o - this.offset) * (late < 0 ? 0.15 : 0.02);
      this.jitter = Math.max(this.jitter * 0.995, Math.min(8, Math.max(0, late)));
    }
    for (const e of s.entities) {
      let t = this.tracks.get(e.id);
      if (!t) this.tracks.set(e.id, (t = { ticks: [], samples: [], out: { ...e }, shown: false }));
      if (t.ticks.length && s.tick <= t.ticks.at(-1)!) continue;
      const last = t.samples.at(-1);
      if (last && Math.hypot(last.x - e.x, last.z - e.z) > 4 + (s.tick - t.ticks.at(-1)!) * 0.55) { t.ticks.length = t.samples.length = 0; } // Teleport
      else if (last && s.tick - t.ticks.at(-1)! > GAP) { t.ticks.length = t.samples.length = 0; } // Back in view: starts where they are now
      t.ticks.push(s.tick); t.samples.push(e);
      if (t.ticks.length > 24) { t.ticks.shift(); t.samples.shift(); }
    }
  }
  update(now: number, dt: number) {
    if (Number.isNaN(this.offset)) return;
    // Slide toward the ideal delay slowly enough that nobody sees time bend.
    const want = NET.interpTicks + clamp(this.jitter - 1, 0, 7);
    this.delay += clamp(want - this.delay, -dt * 2, dt * 6);
    this.viewTick = Math.max(this.viewTick - 4, this.serverTick(now) - this.delay);
    for (const [id, t] of this.tracks) {
      const n = t.ticks.length, v = this.viewTick;
      if (!n || v - t.ticks[n - 1]! > TICK_RATE * 0.6) { this.tracks.delete(id); continue; }
      t.shown = v >= t.ticks[0]! - 1;
      let i = n - 1; while (i > 0 && t.ticks[i]! > v) i--;
      const a = t.samples[i]!, b = t.samples[Math.min(i + 1, n - 1)]!, span = (t.ticks[i + 1] ?? t.ticks[i]!) - t.ticks[i]!, k = span > 0 ? clamp((v - t.ticks[i]!) / span, 0, 1) : 0, o = t.out;
      o.id = id; o.flags = k > 0.5 ? b.flags : a.flags;
      o.x = lerp(a.x, b.x, k); o.y = lerp(a.y, b.y, k); o.z = lerp(a.z, b.z, k); o.yaw = lerpAngle(a.yaw, b.yaw, k); o.pitch = lerp(a.pitch, b.pitch, k); o.eye = lerp(a.eye, b.eye, k); o.size = lerp(a.size, b.size, k); o.weapon = b.weapon; o.fit = b.fit; o.head = b.head === undefined ? a.head : lerpAngle(a.head ?? b.head, b.head, k);
    }
  }
}
