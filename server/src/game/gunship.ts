import { CAUSE, DT, GUNSHIP, RIG, ST, TICK_RATE, aloft, type Shell } from "@winkit/shared";
import type { Player } from "./player";
import { SPARK } from "./drone";
import type { Plan, Rig, Rigs } from "./rigs";
import type { StreakHost } from "./streaks";

const secs = (s: number): number => Math.round(s * TICK_RATE), r2 = (n: number): number => Math.round(n * 100) / 100;
/** With nobody in the open it fires at the ground this near to the mark. */
const RAKE = 9;

/** A helicopter that flies once over a mark, firing. What it fired lands though it is gone. */
export class Gunships {
  private shells: { at: number; by: number; x: number; y: number; z: number }[] = [];
  constructor(private readonly m: StreakHost, private readonly rigs: Rigs, private readonly rnd: () => number) {}

  call(p: Player, mark: { x: number; y: number; z: number }): void {
    const yaw = p.sim.yaw, dx = -Math.sin(yaw), dz = -Math.cos(yaw), y = Math.max(mark.y, p.sim.y) + GUNSHIP.height, start = this.m.tickNo; let fired = start, turn = 0;
    const rig: Rig = this.rigs.add({
      kind: RIG.gunship, owner: p.id, x: mark.x - dx * GUNSHIP.run, y, z: mark.z - dz * GUNSHIP.run, yaw, pitch: 0, until: start + secs((GUNSHIP.run * 2) / GUNSHIP.speed),
      step: () => {
        rig.x += dx * GUNSHIP.speed * DT; rig.z += dz * GUNSHIP.speed * DT; if (Math.hypot(rig.x - mark.x, rig.z - mark.z) > GUNSHIP.reach || this.m.tickNo - fired < secs(GUNSHIP.every)) return true;
        fired = this.m.tickNo; this.fire(p, rig, mark, turn++); return true;
      },
    });
    for (const q of this.m.players.values()) if (q.alive && !this.m.friendly(q.id, p.id) && Math.hypot(q.sim.x - mark.x, q.sim.z - mark.z) < GUNSHIP.width) this.rigs.warn(q, { streak: ST.gunship, x: rig.x, z: rig.z });
  }
  /** At somebody it can see near the mark, taking turns, a little ahead of where they are: whoever runs is past it when it lands, whoever strolls is not. */
  private fire(p: Player, rig: Plan & { id: number }, mark: { x: number; z: number }, turn: number): void {
    const seen = [...this.m.players.values()].filter((q) => q.alive && !this.m.friendly(q.id, p.id) && this.m.tickNo >= q.protectedUntil && !aloft(q.sim) && Math.hypot(q.sim.x - mark.x, q.sim.z - mark.z) < GUNSHIP.width && this.m.phys.clear(rig.x, rig.y, rig.z, q.sim.x, q.sim.y + 1, q.sim.z));
    const q = seen.length ? seen[turn % seen.length]! : null, wide = q ? GUNSHIP.miss : RAKE, a = this.rnd() * Math.PI * 2, off = Math.sqrt(this.rnd()) * wide;
    const x = (q ? q.sim.x + q.sim.vx * GUNSHIP.fall * GUNSHIP.lead : mark.x) + Math.cos(a) * off, z = (q ? q.sim.z + q.sim.vz * GUNSHIP.fall * GUNSHIP.lead : mark.z) + Math.sin(a) * off, y = q?.sim.y ?? 0, dx = x - rig.x, dy = y - rig.y, dz = z - rig.z, d = Math.hypot(dx, dy, dz);
    const hit = this.m.phys.castShot(rig.x, rig.y, rig.z, dx / d, dy / d, dz / d, d * 1.5); if (!hit) return; const k = (hit.distance - 0.15) / d; // The first thing in its way: a roof takes it
    const s: Shell = { id: rig.id, x: r2(rig.x + dx * k), y: r2(rig.y + dy * k), z: r2(rig.z + dz * k), wait: GUNSHIP.fall };
    this.shells = [...this.shells, { ...s, by: p.id, at: this.m.tickNo + secs(GUNSHIP.fall) }]; this.m.sink.send(null, "shell", s);
  }
  /** Lands what is due. May end the match, and then nothing more lands. */
  step(): void {
    const due = this.shells.filter((s) => s.at <= this.m.tickNo); if (!due.length) return; this.shells = this.shells.filter((s) => s.at > this.m.tickNo);
    for (const s of due) { this.m.scenery.shaken(s.by, s.x, s.y, s.z, GUNSHIP.blast * SPARK); this.m.wave(s.by, s.x, s.y, s.z, { radius: GUNSHIP.blast, damage: GUNSHIP.damage, cause: CAUSE.gunship }); if (this.m.phase === "ended") return; }
  }
  clear(): void { this.shells = []; }
}
