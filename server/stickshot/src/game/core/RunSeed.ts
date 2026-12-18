// RunSeed.ts — Per-run seed record for replay / speedrun verification (Wave 0.5).
//
// One seed drives a whole run. The engine forks it into two independent
// streams (see engine.ts):
//   - simRng:    combat / AI / drops — the stream a replay must reproduce.
//   - visualRng: particles / screen shake / fireworks — cosmetic only, and
//                kept on its own stream so cosmetic draws can never perturb
//                the sim stream.
// A fork is deterministic: same seed + same label = same stream, so a run
// can be re-simulated from its seed record alone (plus the input log).

import { SeededRandom } from "./SeededRandom.ts";

/** Hash a string to a stable uint32 (FNV-1a). */
export function hashSeedString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mix a base seed with a label into a child seed (SplitMix-style finalizer). */
export function deriveSeed(baseSeed: number, label: string): number {
  let h = (baseSeed >>> 0) ^ hashSeedString(label);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h ^= h >>> 16;
  return (h >>> 0) || 1;
}

/** What a run records so it can be verified or replayed later. */
export interface SeedRecord {
  /** Numeric run seed (uint32). */
  seed: number;
  /** Where the run started: campaign mission id or "expedition". */
  context: string;
  /** How many times this context has been (re)started under this seed. */
  attempt: number;
  /** Wall-clock ms when the seed was minted (audit only, never sim input). */
  mintedAt: number;
}

export class RunSeed {
  readonly seed: number;
  readonly context: string;
  attempt = 0;

  constructor(seed?: number | string, context = "campaign") {
    if (seed === undefined) {
      // Minted once per game boot; the value is recorded, never re-rolled
      // mid-run, so a run's seed record is stable for its whole lifetime.
      this.seed = (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1;
    } else if (typeof seed === "string") {
      this.seed = hashSeedString(seed) || 1;
    } else {
      this.seed = (seed >>> 0) || 1;
    }
    this.context = context;
  }

  /** Deterministic child stream for one purpose ("sim", "visual", "mission:alley", ...). */
  fork(label: string): SeededRandom {
    return new SeededRandom(deriveSeed(this.seed, label));
  }

  /** A fresh SeededRandom rooted at this seed (no label mixing). */
  rng(): SeededRandom {
    return new SeededRandom(this.seed);
  }

  /** Next attempt under the same seed (retry / new room load). */
  nextAttempt(): number {
    this.attempt += 1;
    return this.attempt;
  }

  /** Fork labelled with the current attempt, so retries replay identically. */
  forkForAttempt(label: string): SeededRandom {
    return this.fork(`${label}:attempt${this.attempt}`);
  }

  toRecord(): SeedRecord {
    return {
      seed: this.seed,
      context: this.context,
      attempt: this.attempt,
      mintedAt: Date.now(),
    };
  }

  /** Rebuild a RunSeed from a recorded seed (replay / verification). */
  static fromRecord(rec: SeedRecord): RunSeed {
    const rs = new RunSeed(rec.seed, rec.context);
    rs.attempt = rec.attempt;
    return rs;
  }

  /** Rebuild from a bare numeric seed. */
  static fromSeed(seed: number, context = "campaign"): RunSeed {
    return new RunSeed(seed, context);
  }
}
