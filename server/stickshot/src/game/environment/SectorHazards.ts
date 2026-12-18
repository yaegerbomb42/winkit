// SectorHazards.ts — Sector Hazard Modifiers for Procedural Expedition Sectors
// Pure data registry: no engine imports, no randomness, no audio, no images.
// A hazard is attached to a sector (or a run) by the integration layer, which
// maps it onto the Level shape (e.g. hazardZones / spikes) via LevelAdapter.
// Scale reference: player hp 100, armor 25 — damage values are tuned so no
// single hazard kills a full-health player in under ~8 seconds of exposure.

import { warnOnce } from "../core/logOnce.ts";

export type HazardScope = 'ground' | 'air' | 'all';

export interface SectorHazard {
  id: string;
  name: string;
  description: string;
  /** Flat damage applied each tick while the player is inside the hazard. */
  damagePerTick?: number;
  /** Milliseconds between damage ticks. */
  tickIntervalMs?: number;
  /** Movement-speed multiplier while inside the hazard (0.5 = half speed). */
  slowFactor?: number;
  /** Which bodies the hazard affects: ground-bound, airborne, or both. */
  appliesTo: HazardScope;
}

export const SECTOR_HAZARDS: Record<string, SectorHazard> = {
  toxic_sludge: {
    id: 'toxic_sludge',
    name: 'Toxic Sludge',
    description:
      'Pools of corrosive waste coat the floor. Standing in sludge burns you for 4 damage every second — keep moving or find dry ground.',
    damagePerTick: 4,
    tickIntervalMs: 1000,
    appliesTo: 'ground',
  },
  cryo_mist: {
    id: 'cryo_mist',
    name: 'Cryo Mist',
    description:
      'Freezing vapor hangs heavy in the air, chilling joints and servos alike. Movement speed is halved while you are inside the mist.',
    slowFactor: 0.5,
    appliesTo: 'all',
  },
  arc_surge: {
    id: 'arc_surge',
    name: 'Arc Surge',
    description:
      'Exposed conduits discharge in violent bursts. Every 2 seconds a surge arcs through the zone, striking anyone caught inside for 12 damage — watch for the crackle and get clear.',
    damagePerTick: 12,
    tickIntervalMs: 2000,
    appliesTo: 'all',
  },
  low_grav_field: {
    id: 'low_grav_field',
    name: 'Low-Grav Field',
    description:
      'Gravity runs thin here and every leap hangs in the air. While airborne inside the field your air control is sluggish — movement speed is cut to 60% until your feet touch solid ground again.',
    slowFactor: 0.6,
    appliesTo: 'air',
  },
  corrosive_rain: {
    id: 'corrosive_rain',
    name: 'Corrosive Rain',
    description:
      'Acid rain sheets down from ruptured pipes overhead. It only burns what it can reach — stay grounded and under cover, because every 0.75 seconds airborne costs you 3 damage.',
    damagePerTick: 3,
    tickIntervalMs: 750,
    appliesTo: 'air',
  },
  emp_deadzone: {
    id: 'emp_deadzone',
    name: 'EMP Dead-Zone',
    description:
      'A dead emitter still coughs out electromagnetic pulses. Every 4 seconds a pulse slams through the zone for 20 damage — the heaviest single hit of any hazard, but the long gap between pulses leaves room to dash through.',
    damagePerTick: 20,
    tickIntervalMs: 4000,
    appliesTo: 'all',
  },
  magma_floor: {
    id: 'magma_floor',
    name: 'Magma Floor',
    description:
      'Molten rock seeps through the cracked floor. It burns fast and hot — 6 damage every half second, the highest sustained damage of any hazard. Do not stand in it; cross it in a single jump or dash.',
    damagePerTick: 6,
    tickIntervalMs: 500,
    appliesTo: 'ground',
  },
  spore_cloud: {
    id: 'spore_cloud',
    name: 'Spore Cloud',
    description:
      'A drifting bloom of toxic spores. It is the only hazard that both wounds and weighs you down: 2 damage every second while your speed is cut to 60% inside the cloud.',
    damagePerTick: 2,
    tickIntervalMs: 1000,
    slowFactor: 0.6,
    appliesTo: 'all',
  },
};

export const SECTOR_HAZARD_IDS: string[] = Object.keys(SECTOR_HAZARDS);

export function getSectorHazard(id: string): SectorHazard | undefined {
  const def = SECTOR_HAZARDS[id];
  if (!def) {
    // Unknown hazard ids used to resolve to undefined silently (the room
    // just lost its hazard). Warn once per id so a typo surfaces.
    warnOnce(`hazard:${id}`, `[hazards] unknown sector hazard id: ${JSON.stringify(id)}`);
  }
  return def;
}
