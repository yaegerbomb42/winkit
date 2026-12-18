// SeededRandom.ts — Deterministic PRNG using Mulberry32 & SplitMix32 algorithms.
// Essential for deterministic roguelite seed generation, room layout assembly, and replay verification.

export class SeededRandom {
  private state: number;

  /**
   * The seed is REQUIRED: a default of Date.now() would let any caller
   * silently build an unseeded stream and break replay. Callers that
   * mint a fresh run seed do so explicitly (see RunSeed / main.ts).
   */
  constructor(seed: number | string) {
    if (typeof seed === 'string') {
      let hash = 0;
      for (let i = 0; i < seed.length; i++) {
        hash = (hash << 5) - hash + seed.charCodeAt(i);
        hash |= 0;
      }
      this.state = hash >>> 0;
    } else {
      this.state = (seed >>> 0) || 1;
    }
  }

  /** Generates a pseudo-random float in [0, 1) using Mulberry32 */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Random integer in range [min, max] inclusive */
  rangeInt(min: number, max: number): number {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }

  /** Random float in range [min, max) */
  rangeFloat(min: number, max: number): number {
    return this.next() * (max - min) + min;
  }

  /** Pick a random element from an array */
  choice<T>(items: readonly T[]): T {
    if (!items || items.length === 0) {
      throw new Error('[SeededRandom] choice from empty array');
    }
    const item = items[Math.floor(this.next() * items.length)];
    if (item === undefined) throw new Error('[SeededRandom] choice index out of range');
    return item;
  }

  /** Weighted random selection */
  weightedChoice<T>(items: readonly { item: T; weight: number }[]): T {
    if (!items || items.length === 0) {
      throw new Error('[SeededRandom] weightedChoice from empty array');
    }
    const totalWeight = items.reduce((acc, curr) => acc + curr.weight, 0);
    let r = this.next() * totalWeight;
    for (const entry of items) {
      if (r < entry.weight) return entry.item;
      r -= entry.weight;
    }
    const last = items[items.length - 1];
    if (!last) throw new Error('[SeededRandom] weightedChoice index out of range');
    return last.item;
  }

  /** Fisher-Yates array shuffle */
  shuffle<T>(array: T[]): T[] {
    const copy = [...array];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const a = copy[i];
      const b = copy[j];
      if (a === undefined || b === undefined) {
        throw new Error('[SeededRandom] shuffle index out of range');
      }
      copy[i] = b;
      copy[j] = a;
    }
    return copy;
  }

  /** Current numeric seed/state */
  getState(): number {
    return this.state;
  }

  /**
   * Deterministic child stream: same parent state + same label always
   * yields the same child, and the child never perturbs the parent.
   * The engine forks one child per purpose ("sim", "visual", ...) so
   * cosmetic draws can never desync the combat stream.
   */
  fork(label: string): SeededRandom {
    let h = this.state >>> 0;
    for (let i = 0; i < label.length; i++) {
      h ^= label.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h ^= h >>> 16;
    return new SeededRandom((h >>> 0) || 1);
  }

  /** Independent copy at the current state (for snapshots / replays). */
  clone(): SeededRandom {
    return new SeededRandom(this.state);
  }
}
