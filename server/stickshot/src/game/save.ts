// save.ts — Version 3 Schema for StickShot: Fracture Protocol
// Completely backward compatible with StickShot v1 and v2 records.
//
// Loading is strict at the boundary: every merged field is validated
// (finite numbers in range, known ids, string arrays). A corrupt value
// falls back to its default and marks the load corrupt instead of
// silently passing crafted/NaN/negative data into the sim. Defaults are
// deep-cloned on every load — the old shallow `{ ...defaultSaveV3 }`
// shared nested objects with the module default, so mutating a loaded
// save permanently mutated the default for the session.

import { COMPANIONS } from "./companions/CompanionRegistry.ts";
import { OPERATIVES } from "./operatives/OperativeRegistry.ts";

const KEY_V3 = "stickshot-save-v3";
const KEY_V2 = "stickshot-save-v2";
const KEY_V1 = "stickshot-save-v1";
const VERSION = 3;

export interface MissionRecord {
  stars: number;
  bestScore: number;
  bestTime: number;
}

export interface OperativeProgression {
  level: number;
  xp: number;
  skillPoints: number;
  unlockedSkills: string[];
}

export interface SaveDataV3 {
  version: number;
  best: number;
  muted: boolean;
  unlocked: number;
  records: Record<string, MissionRecord>;

  // --- Fracture Protocol Persistent Progression ---
  currencies: {
    credits: number;
    researchData: number;
    prototypeComponents: number;
    bossCores: number;
  };
  selectedOperative: string;
  operatives: Record<string, OperativeProgression>;
  unlockedWeapons: string[];
  weaponAttachments: Record<string, string[]>; // weaponId -> attachmentIds
  unlockedAugmentations: string[];
  headquartersUpgrades: Record<string, number>; // facilityId -> level
  expeditionStats: {
    runsAttempted: number;
    runsCleared: number;
    highestFloor: number;
    totalKills: number;
    bossesDefeated: number;
  };
  unlockedCompanions: string[];
  activeCompanion: string | null;
  achievements: string[];
  settings: {
    masterVolume: number;
    sfxVolume: number;
    musicVolume: number;
    screenShake: boolean;
    damageNumbers: boolean;
    bloodDecals: boolean;
  };
  /**
   * Campaign progress (additive, V3-compatible — absent on old saves).
   * `highestLevel` is the highest op `no` completed; `completedIds` the
   * mission ids cleared in order; `lastPlayedId` the most recent op played.
   */
  campaignProgress?: {
    highestLevel: number;
    completedIds: string[];
    lastPlayedId: string | null;
  };
}

export const defaultSaveV3: SaveDataV3 = {
  version: VERSION,
  best: 0,
  muted: false,
  unlocked: 0,
  records: {},
  currencies: {
    credits: 0,
    researchData: 0,
    prototypeComponents: 0,
    bossCores: 0,
  },
  selectedOperative: "assault",
  operatives: {
    assault: { level: 1, xp: 0, skillPoints: 0, unlockedSkills: [] },
    ghost: { level: 1, xp: 0, skillPoints: 0, unlockedSkills: [] },
    juggernaut: { level: 1, xp: 0, skillPoints: 0, unlockedSkills: [] },
    engineer: { level: 1, xp: 0, skillPoints: 0, unlockedSkills: [] },
    marksman: { level: 1, xp: 0, skillPoints: 0, unlockedSkills: [] },
    demolitionist: { level: 1, xp: 0, skillPoints: 0, unlockedSkills: [] },
  },
  unlockedWeapons: ["rifle", "shotgun", "smg", "rail", "grenade"],
  weaponAttachments: {},
  unlockedAugmentations: [],
  headquartersUpgrades: {
    armory: 1,
    engineering: 1,
    operative_center: 1,
    intel_center: 1,
    training: 1,
  },
  expeditionStats: {
    runsAttempted: 0,
    runsCleared: 0,
    highestFloor: 0,
    totalKills: 0,
    bossesDefeated: 0,
  },
  unlockedCompanions: ["combat_drone"],
  activeCompanion: null,
  achievements: [],
  settings: {
    masterVolume: 1.0,
    sfxVolume: 1.0,
    musicVolume: 0.8,
    screenShake: true,
    damageNumbers: true,
    bloodDecals: true,
  },
};

/** Fresh deep copy of the default save — never share nested objects with the module default. */
export function cloneDefaultSave(): SaveDataV3 {
  return structuredClone(defaultSaveV3);
}

// ─── Validation helpers ────────────────────────────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

type NumOpts = { min?: number; max?: number; integer?: boolean };

/** True when v is a usable number under the given bounds (finite, optional int/range). */
function isValidNum(v: unknown, opts: NumOpts = {}): v is number {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  if (opts.integer && !Number.isInteger(v)) return false;
  if (opts.min !== undefined && v < opts.min) return false;
  if (opts.max !== undefined && v > opts.max) return false;
  return true;
}

const NONNEG_INT: NumOpts = { min: 0, integer: true };
const VOLUME: NumOpts = { min: 0, max: 1 };

/**
 * Validate one numeric field. Returns the value when valid, otherwise the
 * fallback — and records why, so the load is reported corrupt instead of
 * silently swallowing a crafted value.
 */
function numField(
  raw: Record<string, unknown>,
  key: string,
  fallback: number,
  opts: NumOpts,
  reasons: string[],
): number {
  const v = raw[key];
  if (v === undefined) return fallback;
  if (!isValidNum(v, opts)) {
    reasons.push(`${key}: invalid number ${JSON.stringify(v)}, using default ${fallback}`);
    return fallback;
  }
  return v;
}

function boolField(
  raw: Record<string, unknown>,
  key: string,
  fallback: boolean,
  reasons: string[],
): boolean {
  const v = raw[key];
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") {
    reasons.push(`${key}: expected boolean, got ${JSON.stringify(v)}, using default ${fallback}`);
    return fallback;
  }
  return v;
}

/** String array with non-strings dropped (and reported). */
function stringArrayField(
  raw: Record<string, unknown>,
  key: string,
  fallback: string[],
  reasons: string[],
): string[] {
  const v = raw[key];
  if (v === undefined) return fallback;
  if (!Array.isArray(v)) {
    reasons.push(`${key}: expected an array, got ${typeof v}, using default`);
    return fallback;
  }
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === "string") out.push(item);
    else reasons.push(`${key}: dropped non-string entry ${JSON.stringify(item)}`);
  }
  return out;
}

interface MigrateResult {
  save: SaveDataV3;
  corrupt: boolean;
  reasons: string[];
}

/**
 * Migration pipeline: v1/v2 -> v3. `raw` is untrusted (localStorage JSON);
 * every field is validated before it reaches the game. Invalid values fall
 * back to defaults and are reported in `reasons` with `corrupt: true`.
 */
function migrate(raw: unknown): MigrateResult {
  const reasons: string[] = [];
  const base = cloneDefaultSave();
  if (!isRecord(raw)) {
    reasons.push(`save is not an object (got ${raw === null ? "null" : typeof raw})`);
    return { save: base, corrupt: true, reasons };
  }

  // Version: absent on legacy saves is fine; a present version outside
  // the known 1..3 range means the data is not this game's (or is from a
  // newer build) — migrate best-effort, but flag it.
  if (raw.version !== undefined) {
    if (!isValidNum(raw.version, { min: 1, max: VERSION, integer: true })) {
      reasons.push(`unsupported save version ${JSON.stringify(raw.version)}`);
    }
  }

  base.best = numField(raw, "best", base.best, NONNEG_INT, reasons);
  base.muted = boolField(raw, "muted", base.muted, reasons);
  base.unlocked = numField(raw, "unlocked", base.unlocked, NONNEG_INT, reasons);

  // Mission records: validate each numeric field; a bad record keeps its
  // id but falls back to fresh-record defaults.
  if (raw.records !== undefined) {
    if (!isRecord(raw.records)) {
      reasons.push(`records: expected an object, got ${typeof raw.records}`);
    } else {
      for (const [id, rec] of Object.entries(raw.records)) {
        if (!isRecord(rec)) {
          reasons.push(`records.${id}: expected an object, using fresh defaults`);
          base.records[id] = { stars: 0, bestScore: 0, bestTime: 9999 };
          continue;
        }
        base.records[id] = {
          stars: numField(rec, "stars", 0, NONNEG_INT, reasons),
          bestScore: numField(rec, "bestScore", 0, NONNEG_INT, reasons),
          bestTime: numField(rec, "bestTime", 9999, NONNEG_INT, reasons),
        };
      }
    }
  }

  // Currencies: only the four known fields survive, each a non-negative int.
  if (raw.currencies !== undefined) {
    if (!isRecord(raw.currencies)) {
      reasons.push(`currencies: expected an object, got ${typeof raw.currencies}`);
    } else {
      for (const key of ["credits", "researchData", "prototypeComponents", "bossCores"] as const) {
        base.currencies[key] = numField(raw.currencies, key, 0, NONNEG_INT, reasons);
      }
      for (const key of Object.keys(raw.currencies)) {
        if (!["credits", "researchData", "prototypeComponents", "bossCores"].includes(key)) {
          reasons.push(`currencies: dropped unknown field ${key}`);
        }
      }
    }
  }

  // Operatives: only known operative ids survive, each field validated.
  if (raw.operatives !== undefined) {
    if (!isRecord(raw.operatives)) {
      reasons.push(`operatives: expected an object, got ${typeof raw.operatives}`);
    } else {
      for (const [id, rec] of Object.entries(raw.operatives)) {
        if (!(id in OPERATIVES)) {
          reasons.push(`operatives: dropped unknown operative ${id}`);
          continue;
        }
        if (!isRecord(rec)) {
          reasons.push(`operatives.${id}: expected an object, using fresh defaults`);
          continue;
        }
        base.operatives[id] = {
          level: numField(rec, "level", 1, { min: 1, integer: true }, reasons),
          xp: numField(rec, "xp", 0, NONNEG_INT, reasons),
          skillPoints: numField(rec, "skillPoints", 0, NONNEG_INT, reasons),
          unlockedSkills: stringArrayField(rec, "unlockedSkills", [], reasons),
        };
      }
    }
  }
  if (raw.selectedOperative !== undefined) {
    if (typeof raw.selectedOperative === "string" && raw.selectedOperative in OPERATIVES) {
      base.selectedOperative = raw.selectedOperative;
    } else {
      reasons.push(
        `selectedOperative: unknown operative ${JSON.stringify(raw.selectedOperative)}, using ${base.selectedOperative}`,
      );
    }
  }

  // Collections: string arrays only; weapon ids keep the default set unioned in.
  if (raw.unlockedWeapons !== undefined) {
    const ids = stringArrayField(raw, "unlockedWeapons", [], reasons);
    base.unlockedWeapons = Array.from(new Set([...base.unlockedWeapons, ...ids]));
  }
  if (raw.weaponAttachments !== undefined) {
    if (!isRecord(raw.weaponAttachments)) {
      reasons.push(`weaponAttachments: expected an object, got ${typeof raw.weaponAttachments}`);
    } else {
      const out: Record<string, string[]> = {};
      for (const [weaponId, list] of Object.entries(raw.weaponAttachments)) {
        if (!Array.isArray(list)) {
          reasons.push(`weaponAttachments.${weaponId}: expected an array, dropped`);
          continue;
        }
        const ids: string[] = [];
        for (const item of list) {
          if (typeof item === "string") ids.push(item);
          else reasons.push(`weaponAttachments.${weaponId}: dropped non-string entry`);
        }
        out[weaponId] = ids;
      }
      base.weaponAttachments = out;
    }
  }
  if (raw.unlockedAugmentations !== undefined) {
    base.unlockedAugmentations = stringArrayField(raw, "unlockedAugmentations", [], reasons);
  }
  if (raw.headquartersUpgrades !== undefined) {
    if (!isRecord(raw.headquartersUpgrades)) {
      reasons.push(
        `headquartersUpgrades: expected an object, got ${typeof raw.headquartersUpgrades}`,
      );
    } else {
      const out: Record<string, number> = { ...base.headquartersUpgrades };
      for (const [facility, level] of Object.entries(raw.headquartersUpgrades)) {
        if (!(facility in base.headquartersUpgrades)) {
          reasons.push(`headquartersUpgrades: dropped unknown facility ${facility}`);
          continue;
        }
        if (!isValidNum(level, NONNEG_INT)) {
          reasons.push(
            `headquartersUpgrades.${facility}: invalid level ${JSON.stringify(level)}, using default`,
          );
          continue;
        }
        out[facility] = level;
      }
      base.headquartersUpgrades = out;
    }
  }
  if (raw.expeditionStats !== undefined) {
    if (!isRecord(raw.expeditionStats)) {
      reasons.push(`expeditionStats: expected an object, got ${typeof raw.expeditionStats}`);
    } else {
      for (const key of [
        "runsAttempted",
        "runsCleared",
        "highestFloor",
        "totalKills",
        "bossesDefeated",
      ] as const) {
        base.expeditionStats[key] = numField(raw.expeditionStats, key, 0, NONNEG_INT, reasons);
      }
    }
  }
  if (raw.unlockedCompanions !== undefined) {
    const ids = stringArrayField(raw, "unlockedCompanions", [], reasons);
    const known = ids.filter((id) => {
      if (id in COMPANIONS) return true;
      reasons.push(`unlockedCompanions: dropped unknown companion ${id}`);
      return false;
    });
    base.unlockedCompanions = known;
  }
  if (raw.activeCompanion !== undefined) {
    if (raw.activeCompanion === null) {
      base.activeCompanion = null;
    } else if (typeof raw.activeCompanion === "string" && raw.activeCompanion in COMPANIONS) {
      base.activeCompanion = raw.activeCompanion;
    } else {
      reasons.push(
        `activeCompanion: unknown companion ${JSON.stringify(raw.activeCompanion)}, using null`,
      );
      base.activeCompanion = null;
    }
  }
  if (raw.achievements !== undefined) {
    base.achievements = stringArrayField(raw, "achievements", [], reasons);
  }
  if (raw.settings !== undefined) {
    if (!isRecord(raw.settings)) {
      reasons.push(`settings: expected an object, got ${typeof raw.settings}`);
    } else {
      base.settings.masterVolume = numField(raw.settings, "masterVolume", 1.0, VOLUME, reasons);
      base.settings.sfxVolume = numField(raw.settings, "sfxVolume", 1.0, VOLUME, reasons);
      base.settings.musicVolume = numField(raw.settings, "musicVolume", 0.8, VOLUME, reasons);
      base.settings.screenShake = boolField(raw.settings, "screenShake", true, reasons);
      base.settings.damageNumbers = boolField(raw.settings, "damageNumbers", true, reasons);
      base.settings.bloodDecals = boolField(raw.settings, "bloodDecals", true, reasons);
    }
  }

  // Additive campaign progress (V3-compatible): only present when the
  // save already carries it; old saves load without it.
  if (raw.campaignProgress !== undefined) {
    if (!isRecord(raw.campaignProgress)) {
      reasons.push(`campaignProgress: expected an object, got ${typeof raw.campaignProgress}`);
    } else {
      const cp = raw.campaignProgress;
      base.campaignProgress = {
        highestLevel: numField(cp, "highestLevel", 0, NONNEG_INT, reasons),
        completedIds: stringArrayField(cp, "completedIds", [], reasons),
        lastPlayedId:
          cp.lastPlayedId === undefined
            ? null
            : typeof cp.lastPlayedId === "string"
              ? cp.lastPlayedId
              : null,
      };
      if (cp.lastPlayedId !== undefined && typeof cp.lastPlayedId !== "string" && cp.lastPlayedId !== null) {
        reasons.push(`campaignProgress.lastPlayedId: expected a string or null, using null`);
      }
    }
  }

  return { save: base, corrupt: reasons.length > 0, reasons };
}

export type SaveData = SaveDataV3;

export interface SaveLoadResult {
  save: SaveDataV3;
  /** True when the stored save was missing, unparseable, or had invalid fields (each fixed to its default). */
  corrupt: boolean;
  /** Human-readable reasons; present only when corrupt is true. */
  reason?: string;
}

/**
 * Load the save with corruption reporting. A missing save is NOT corrupt
 * (fresh player); unparseable JSON or invalid fields are, and the returned
 * save is a validated deep-cloned default with the good fields preserved.
 */
export function loadSaveDetailed(): SaveLoadResult {
  let raw: string | null;
  try {
    raw =
      localStorage.getItem(KEY_V3) ??
      localStorage.getItem(KEY_V2) ??
      localStorage.getItem(KEY_V1);
  } catch (err) {
    console.warn("[save] localStorage read failed, using fresh defaults:", err);
    return { save: cloneDefaultSave(), corrupt: true, reason: "localStorage read failed" };
  }
  if (!raw) return { save: cloneDefaultSave(), corrupt: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.warn("[save] stored save is not valid JSON — starting from fresh defaults:", err);
    return {
      save: cloneDefaultSave(),
      corrupt: true,
      reason: "stored save is not valid JSON",
    };
  }
  const { save, corrupt, reasons } = migrate(parsed);
  if (corrupt) {
    console.warn(`[save] stored save had ${reasons.length} problem(s), fixed to defaults:`, reasons);
  }
  return { save, corrupt, reason: corrupt ? reasons.join("; ") : undefined };
}

/**
 * Load the save (compat wrapper — same save as loadSaveDetailed, with the
 * corruption warning logged). The returned object is always a fresh deep
 * clone: mutating it never touches the module-level default.
 */
export function loadSave(): SaveDataV3 {
  return loadSaveDetailed().save;
}

export function writeSave(data: SaveDataV3): void {
  try {
    localStorage.setItem(KEY_V3, JSON.stringify({ ...data, version: VERSION }));
  } catch (err) {
    // private mode / quota exceeded — the session keeps playing on the
    // in-memory save, but the loss must be visible, not silent.
    console.warn("[save] writeSave failed (private mode / quota exceeded?):", err);
  }
}
