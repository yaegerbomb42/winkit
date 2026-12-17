// DamageNumbers.ts — Floating damage-number pool (world-space).
// The renderer lives in draw.ts (drawDamageNumbers); the spawn side is one
// EventBus emit away — see the gap note at the bottom. Pure data, no DOM,
// deterministic: colors/sizes derive from the amount, never from Math.random.

export type DamageNumber = {
  x: number;
  y: number;
  vy: number;
  amount: number;
  crit: boolean;
  heal: boolean;
  startedAt: number;
  ttl: number;
  size: number;
  color: string;
};

export const DAMAGE_NUMBER_TTL = 0.8;
export const DAMAGE_NUMBER_CAP = 24;

export function damageNumberColor(amount: number, crit: boolean, heal: boolean): string {
  if (heal) return "#7fd8a0";
  if (crit) return "#f3c760";
  return amount >= 50 ? "#f0a05a" : "#ecece8";
}

export function damageNumberSize(amount: number, crit: boolean): number {
  const base = amount >= 50 ? 2.2 : amount >= 20 ? 1.7 : 1.3;
  return crit ? base + 0.5 : base;
}

/** Fixed pool: oldest entry is recycled past the cap, never re-allocated. */
export class DamageNumberPool {
  private entries: DamageNumber[] = [];
  private clock = 0;

  spawn(x: number, y: number, amount: number, opts: { crit?: boolean; heal?: boolean } = {}): DamageNumber {
    const crit = opts.crit ?? false;
    const heal = opts.heal ?? false;
    let e = this.entries.find((k) => this.clock - k.startedAt >= k.ttl);
    if (!e && this.entries.length >= DAMAGE_NUMBER_CAP) {
      e = this.entries.reduce((a, b) => (a.startedAt <= b.startedAt ? a : b));
    }
    if (!e) {
      e = {
        x: 0, y: 0, vy: 0, amount: 0, crit: false, heal: false,
        startedAt: 0, ttl: DAMAGE_NUMBER_TTL, size: 1, color: "#ecece8",
      };
      this.entries.push(e);
    }
    e.x = x;
    e.y = y;
    e.vy = -46;
    e.amount = amount;
    e.crit = crit;
    e.heal = heal;
    e.startedAt = this.clock;
    e.ttl = DAMAGE_NUMBER_TTL;
    e.size = damageNumberSize(amount, crit);
    e.color = damageNumberColor(amount, crit, heal);
    return e;
  }

  /** Advance the pool clock; dead entries stay pooled until reused. */
  update(dt: number): void {
    this.clock += dt;
    for (const e of this.entries) {
      if (this.clock - e.startedAt < e.ttl) e.y += e.vy * dt;
    }
  }

  /** Jump the pool clock forward to an external time source (never backward). */
  syncClock(now: number): void {
    if (now > this.clock) this.clock = now;
  }

  /** Live entries, oldest first. */
  list(): DamageNumber[] {
    return this.entries.filter((e) => this.clock - e.startedAt < e.ttl);
  }

  get count(): number {
    return this.list().length;
  }

  reset(): void {
    this.entries = [];
    this.clock = 0;
  }
}

// WIRED (2026-11-07 integration): engine.damageEnemy() emits "enemy:damage"
// after `e.flash = 0.12;`, FeelDirector subscribes and feeds its
// DamageNumberPool, and engine.render() calls drawDamageNumbers right after
// drawParticles. The pool + renderer are live in the game, not idle.
