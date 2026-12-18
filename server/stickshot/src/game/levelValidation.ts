// levelValidation.ts — Load-time validation for Level + MissionDef.
//
// The sim used to accept malformed input and fail mid-run (or silently
// win/lose via `?? 0` fallbacks on missing mission fields). Validate at the
// load boundary instead: initWorldFromLevel / loadExpeditionLevel call this
// BEFORE mutating any engine state, so a bad level throws with a clear
// message and the previous world stays intact.

import type { Level, MissionDef } from "./types.ts";

function req(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`[engine] invalid level load: ${msg}`);
}

function finiteRect(
  r: unknown,
  label: string,
  opts: { positiveSize?: boolean } = {},
): void {
  req(
    !!r && typeof r === "object",
    `${label} must be an object with finite x/y/w/h, got ${JSON.stringify(r)}`,
  );
  const rect = r as { x: unknown; y: unknown; w: unknown; h: unknown };
  for (const k of ["x", "y", "w", "h"] as const) {
    req(
      typeof rect[k] === "number" && Number.isFinite(rect[k]),
      `${label}.${k} must be a finite number, got ${String(rect[k])}`,
    );
  }
  if (opts.positiveSize) {
    req(
      (rect.w as number) > 0 && (rect.h as number) > 0,
      `${label} must have w/h > 0, got w=${String(rect.w)} h=${String(rect.h)}`,
    );
  }
}

function finitePoint(p: unknown, label: string): void {
  req(!!p && typeof p === "object", `${label} must be an object with finite x/y`);
  const pt = p as { x: unknown; y: unknown };
  req(
    typeof pt.x === "number" && Number.isFinite(pt.x) &&
      typeof pt.y === "number" && Number.isFinite(pt.y),
    `${label} must have finite x/y, got x=${String(pt.x)} y=${String(pt.y)}`,
  );
}

/** Required mission fields per kind — a missing one used to silently win/lose the level. */
function validateMissionFields(mission: MissionDef): void {
  req(
    typeof mission.id === "string" && mission.id.length > 0,
    `mission.id must be a non-empty string, got ${JSON.stringify(mission.id)}`,
  );
  req(
    typeof mission.parTime === "number" && Number.isFinite(mission.parTime) && mission.parTime > 0,
    `mission ${mission.id}: parTime must be a finite number > 0, got ${String(mission.parTime)}`,
  );
  switch (mission.kind) {
    case "race":
      req(
        typeof mission.timeLimit === "number" &&
          Number.isFinite(mission.timeLimit) &&
          mission.timeLimit > 0,
        `mission ${mission.id} (race): timeLimit must be a finite number > 0, got ${String(mission.timeLimit)}`,
      );
      break;
    case "collect":
      req(
        typeof mission.collectNeed === "number" &&
          Number.isInteger(mission.collectNeed) &&
          mission.collectNeed >= 1,
        `mission ${mission.id} (collect): collectNeed must be an integer >= 1, got ${String(mission.collectNeed)}`,
      );
      break;
    case "survive":
    case "defend":
      req(
        typeof mission.surviveTime === "number" &&
          Number.isFinite(mission.surviveTime) &&
          mission.surviveTime > 0,
        `mission ${mission.id} (${mission.kind}): surviveTime must be a finite number > 0, got ${String(mission.surviveTime)}`,
      );
      break;
    default:
      break;
  }
}

/**
 * Throw on a malformed Level / MissionDef. Call before any engine state is
 * mutated. Covers: null level, non-finite dimensions, non-array or
 * non-finite platforms, missing/non-finite spawn or exit, and missing
 * kind-required mission fields (race timeLimit, collect collectNeed,
 * survive/defend surviveTime).
 */
export function validateLevelForLoad(level: Level, mission: MissionDef): void {
  req(!!level && typeof level === "object", "level must be a non-null object");
  req(
    typeof level.width === "number" && Number.isFinite(level.width) && level.width > 0,
    `level.width must be a finite number > 0, got ${String(level.width)}`,
  );
  req(
    typeof level.height === "number" && Number.isFinite(level.height) && level.height > 0,
    `level.height must be a finite number > 0, got ${String(level.height)}`,
  );
  req(Array.isArray(level.platforms), "level.platforms must be an array");
  level.platforms.forEach((p, i) => finiteRect(p, `level.platforms[${i}]`));
  finitePoint(level.spawn, "level.spawn");
  finiteRect(level.exit, "level.exit", { positiveSize: true });
  if (level.spikes !== undefined) {
    req(Array.isArray(level.spikes), "level.spikes must be an array when present");
    level.spikes.forEach((s, i) => finiteRect(s, `level.spikes[${i}]`));
  }
  if (level.pickups !== undefined) {
    req(Array.isArray(level.pickups), "level.pickups must be an array when present");
    level.pickups.forEach((p, i) => finitePoint(p, `level.pickups[${i}]`));
  }
  if (level.enemySpawns !== undefined) {
    req(Array.isArray(level.enemySpawns), "level.enemySpawns must be an array when present");
    level.enemySpawns.forEach((s, i) => {
      finitePoint(s, `level.enemySpawns[${i}]`);
      req(
        typeof s.kind === "string" && s.kind.length > 0,
        `level.enemySpawns[${i}].kind must be a non-empty string`,
      );
    });
  }
  if (level.bossSpawns !== undefined) {
    req(Array.isArray(level.bossSpawns), "level.bossSpawns must be an array when present");
    level.bossSpawns.forEach((b, i) => {
      finitePoint(b, `level.bossSpawns[${i}]`);
      req(
        typeof b.bossId === "string" && b.bossId.length > 0,
        `level.bossSpawns[${i}].bossId must be a non-empty string`,
      );
    });
  }
  validateMissionFields(mission);
}
