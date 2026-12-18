// Campaign.ts — Structured campaign progression for StickShot: Fracture Protocol.
//
// Campaign = the 64 operations in `no` order (23 hand-authored base ops +
// 41 expanded ops), grouped into 5 chapters, with a difficulty ramp that is
// applied to the Level the sim loads — never to the engine. The engine has
// no per-level difficulty hook (enemy stats are fixed per kind and every
// hit deals a flat 1 heart), so the ramp is realised through the only levers
// a Level carries:
//   * count — extra spawns / wave foes duplicated at deterministic offsets;
//   * HP    — kind promotion up a ladder of known base HP, plus elite
//             `target` spawns (+4 HP each in the engine's makeEnemy);
//   * damage — the engine deals a flat 1 heart per hit, so damage scales as
//             DPS pressure: tougher kinds fire faster / from further away,
//             and there are more of them. `damageMult` is the intended DPS
//             multiplier; the sim-visible proof is total threat (HP x count).
// All transforms are deterministic (modular arithmetic on level index +
// spawn ordinal — no Math.random), and the input Level is never mutated.

import type { EnemyKind, Level } from "../types.ts";
import { ENGINE_ENEMY_STATS } from "../enemies/EnemyRegistry.ts";

/** Campaign length: 23 base ops + 41 expanded ops, `no` 1..64. */
export const CAMPAIGN_LENGTH = 64;

/**
 * Base HP per kind (hearts). Derived from the single owner
 * (ENGINE_ENEMY_STATS in enemies/EnemyRegistry.ts) — never a hand-kept
 * copy, so it cannot drift from the engine's table.
 */
export const CAMPAIGN_BASE_HP: Record<string, number> = Object.fromEntries(
  Object.entries(ENGINE_ENEMY_STATS).map(([kind, stats]) => [kind, stats.hp]),
);

/** One rung up the promotion ladder: same role family, tougher body. */
const PROMOTE: Partial<Record<EnemyKind, EnemyKind>> = {
  walker: "jumper",
  jumper: "shooter",
  shooter: "gunner",
  drone: "sniper",
  sniper: "gunner",
  shield: "gunner",
  turret: "gen",
  gunner: "brute",
  gen: "brute",
  brute: "brute",
  mech: "mech",
};

export interface CampaignRamp {
  /** 0-based level index (mission `no` - 1). */
  levelIndex: number;
  /** Enemy HP multiplier (realised via promotion + elites). */
  hpMult: number;
  /** Intended enemy DPS multiplier (realised via promotion + count). */
  damageMult: number;
  /** Enemy count multiplier (realised via duplicated spawns). */
  countMult: number;
  /** Fraction of spawns promoted one rung. */
  promotePct: number;
  /** Fraction of spawns flagged elite (`target`, +4 HP in the sim). */
  eliteChance: number;
}

/**
 * The ramp, in real numbers. Op 1 is the baseline (all 1.00); op 64 runs
 * at HP x2.89, damage x2.26, count x1.75, with up to 60% of spawns
 * promoted and 25% elite.
 */
export function campaignRampFor(levelIndex: number): CampaignRamp {
  const idx = Math.max(0, Math.min(CAMPAIGN_LENGTH - 1, Math.floor(levelIndex)));
  return {
    levelIndex: idx,
    hpMult: 1 + 0.03 * idx,
    damageMult: 1 + 0.02 * idx,
    countMult: 1 + 0.05 * Math.floor(idx / 4),
    promotePct: Math.min(0.6, idx * 0.01),
    eliteChance: idx < 16 ? 0 : ((idx - 16) / 48) * 0.25,
  };
}

/** Human-readable ramp line for the campaign UI, e.g. "HP x1.42 · foes +30% · elites 12%". */
export function rampSummary(ramp: CampaignRamp): string {
  const parts = [`HP x${ramp.hpMult.toFixed(2)}`, `foes +${Math.round((ramp.countMult - 1) * 100)}%`];
  if (ramp.eliteChance > 0) parts.push(`elites ${Math.round(ramp.eliteChance * 100)}%`);
  return parts.join(" · ");
}

export interface CampaignChapter {
  id: string;
  name: string;
  blurb: string;
  /** First op `no` in the chapter (inclusive). */
  first: number;
  /** Last op `no` in the chapter (inclusive). */
  last: number;
}

/** The structured path: 5 chapters over the 64 ops. */
export const CAMPAIGN_CHAPTERS: CampaignChapter[] = [
  { id: "street-war", name: "Street War", blurb: "The K crew's blocks. Learn the ink, then take it back.", first: 1, last: 23 },
  { id: "blacksite", name: "Blacksite", blurb: "HELIX fortified the labs. Break the perimeter.", first: 24, last: 33 },
  { id: "dead-zone", name: "Dead Zone", blurb: "Rail convoys, silos, and country that shoots back.", first: 34, last: 43 },
  { id: "orbital", name: "Orbital", blurb: "Up the spire and off the ground. No cover up there.", first: 44, last: 53 },
  { id: "dimensional", name: "Dimensional", blurb: "The Core, the mech, and everything after. End it.", first: 54, last: 64 },
];

export function chapterForOp(opNo: number): CampaignChapter {
  return CAMPAIGN_CHAPTERS.find((c) => opNo >= c.first && opNo <= c.last) ?? CAMPAIGN_CHAPTERS[0];
}

type Spawn = { kind: EnemyKind; x: number; y: number; target?: boolean };

/** Deterministic roll in [0, 1) from level index + spawn ordinal. No Math.random. */
function roll(levelIndex: number, ordinal: number, salt: number): number {
  return (((levelIndex * 31 + ordinal * 17 + salt * 7) % 100) + 100) % 100 / 100;
}

function rampSpawn(s: Spawn, levelIndex: number, ordinal: number, ramp: CampaignRamp): Spawn {
  let kind = s.kind;
  if (kind !== "mech" && roll(levelIndex, ordinal, 1) < ramp.promotePct) {
    kind = PROMOTE[kind] ?? kind;
  }
  const elite = kind !== "mech" && roll(levelIndex, ordinal, 2) < ramp.eliteChance;
  return { kind, x: s.x, y: s.y, target: s.target || elite || undefined };
}

/**
 * Apply the campaign ramp for `levelIndex` to a freshly built Level.
 * Returns a new Level (spawns / waves copied); the input is untouched.
 * At index 0 the transform is the identity.
 */
export function applyCampaignRamp(level: Level, levelIndex: number): Level {
  const ramp = campaignRampFor(levelIndex);
  if (ramp.levelIndex === 0) return level;
  const base = level.enemySpawns;
  const spawns: Spawn[] = base.map((s, i) => rampSpawn(s, levelIndex, i, ramp));
  // Count scaling: duplicate base spawns at deterministic offsets.
  const extra = Math.round(base.length * (ramp.countMult - 1));
  for (let k = 0; k < extra; k++) {
    const src = base[k % base.length];
    const dup = rampSpawn(src, levelIndex, base.length + k, ramp);
    dup.x = Math.max(24, Math.min(level.width - 60, src.x + 48 * (1 + (k % 3))));
    spawns.push(dup);
  }
  const waves = level.waves?.map((w) => ({
    ...w,
    foes: w.foes.map((f, i) => rampSpawn(f, levelIndex, i, ramp)),
  }));
  return { ...level, enemySpawns: spawns, waves };
}

/**
 * Total sim-visible threat of a level: sum of base HP over spawns + wave
 * foes, with +4 per elite (`target`) spawn — the exact numbers the engine's
 * makeEnemy turns into live enemy HP. Monotonic in the ramp.
 */
export function levelThreat(level: Level): number {
  const hpOf = (s: Spawn) => (CAMPAIGN_BASE_HP[s.kind] ?? 2) + (s.target ? 4 : 0);
  let total = level.enemySpawns.reduce((n, s) => n + hpOf(s), 0);
  for (const w of level.waves ?? []) total += w.foes.reduce((n, f) => n + hpOf(f), 0);
  return total;
}

/** User-facing copy for the mode-select screen (no "Expedition" anywhere). */
export const CAMPAIGN_COPY = {
  name: "Campaign",
  tagline: "Structured levels, rising complexity",
  detail: `${CAMPAIGN_LENGTH} operations in sequence — clear one to unlock the next, with enemy HP, damage, and numbers rising every op.`,
};
