import { MODE, NOISE, NOISE_RANGE, SNAPSHOT_EVERY, strideLength, tuningOf, writeNoise, type Noise, type Writer } from "@winkit/shared";
import type { Player } from "./player";

/** Ticks between two placings of the same voice, and the longest step one tick can make: more is a teleport. */
const VOICE_EVERY = 6, LONGEST = 1, MOST = 255;
interface Heard extends Noise { from: number; /** Share of the usual distance it carries. */ far: number }

/** Footfalls and landings since the last snapshot, for those who cannot see who made them. */
export class Noises {
  private list: Heard[] = [];

  /** Once a tick for everybody alive. */
  step(p: Player): void {
    const s = p.sim, g = p.gait, grounded = s.grounded > 0, moved = Math.min(LONGEST, Math.hypot(s.x - g.x, s.z - g.z)); g.x = s.x; g.z = s.z;
    const landed = grounded && !g.grounded; g.grounded = grounded; if (landed && !s.ride) this.add(p, NOISE.land);
    if (!grounded || s.ride || s.mode !== MODE.walk) return;
    g.walked += moved; if (g.walked <= strideLength({ crouched: s.crouched > 0, sprint: s.sprint > 0, size: s.size })) return;
    g.walked = 0; this.add(p, s.crouched ? NOISE.crouch : s.sprint ? NOISE.sprint : NOISE.step);
  }
  private add(p: Player, kind: number): void { this.list.push({ from: p.id, far: tuningOf(p.sim.perks).steps, kind, id: 0, x: p.sim.x, y: p.sim.y, z: p.sim.z }); }

  /** Everything `me` hears of people it is not `told` about. */
  write(w: Writer, me: Player | null, told: ReadonlySet<number>, players: Iterable<Player>, t: number): void {
    const at = w.n; let n = 0; w.u8(0); if (!me) return;
    const hear = (q: Noise, far = 1) => { if (n < MOST && Math.hypot(q.x - me.sim.x, q.y - me.sim.y, q.z - me.sim.z) < NOISE_RANGE[q.kind]! * far) { writeNoise(w, q); n++; } };
    for (const q of this.list) if (q.from !== me.id && !told.has(q.from)) hear(q, q.far);
    if (me.voice && t % VOICE_EVERY < SNAPSHOT_EVERY) for (const p of players) if (p !== me && p.alive && p.voice && !told.has(p.id)) hear({ kind: NOISE.voice, id: p.id, x: p.sim.x, y: p.sim.y, z: p.sim.z });
    w.view.setUint8(at, n);
  }
  clear(): void { this.list.length = 0; }
}
