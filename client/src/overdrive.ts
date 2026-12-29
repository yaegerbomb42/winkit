import { clamp } from "@winkit/shared";

/** Heat from hits and kills. `hold` is seconds before it starts to cool, `cool` what is lost a second after that, `beat` milliseconds between beats at each level. */
export const HEAT = { kill: 0.34, tier: 0.08, damage: 1 / 420, hold: 6, cool: 0.09, steps: [0.34, 0.66, 0.99], beat: [0, 640, 520, 430] } as const;
export const HEAT_NAMES = ["", "Heating up", "On fire", "Overdrive"] as const;

/** Keep fighting and the match gets louder: a level from 0 to 3 that drives the screen edge, embers and a beat. Changes nothing about play. */
export class Overdrive {
  heat = 0; private last = 0; private nextBeat = 0; private said = 0;
  get level(): number { return HEAT.steps.filter((s) => this.heat >= s).length; }
  hit(damage: number, now: number): number { return this.add(Math.max(0, damage) * HEAT.damage, now); }
  /** Returns the level just reached for the first time since it was last cold, or 0. */
  kill(tier: number, now: number): number { return this.add(HEAT.kill + tier * HEAT.tier, now); }
  private add(n: number, now: number): number {
    this.heat = clamp(this.heat + n, 0, 1); this.last = now; const up = this.level > this.said ? this.level : 0; this.said = Math.max(this.said, this.level); return up;
  }
  update(now: number, dt: number): void { if (now - this.last > HEAT.hold * 1000) this.heat = Math.max(0, this.heat - HEAT.cool * dt); if (!this.heat) this.said = 0; }
  /** True on the frame a beat falls. */
  beat(now: number): boolean {
    const gap = HEAT.beat[this.level] ?? 0; if (!gap) { this.nextBeat = 0; return false; }
    if (now < this.nextBeat) return false; this.nextBeat = (now - this.nextBeat < gap ? this.nextBeat : now) + gap; return true;
  }
  reset(): void { this.heat = this.last = this.nextBeat = this.said = 0; }
}
