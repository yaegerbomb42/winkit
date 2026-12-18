// EnemyAIController.ts — Perception, Flanking Tactics & Combat Routines for Fracture Protocol Enemies
// Governs perception rays, line-of-sight checks, tactical cover seeking, and weapon discharges.

import { ENEMY_REGISTRY, type EnemyDef } from "./EnemyRegistry.ts";
import type { SeededRandom } from "../core/SeededRandom.ts";

/** Anything that can supply a [0,1) draw: a SeededRandom or a bare fn. */
export type RngSource = SeededRandom | (() => number);

/**
 * Unwrap one draw from a required RNG source. There is no fallback: a
 * caller that forgets its RNG must fail loudly instead of silently
 * breaking determinism/replay with Math.random().
 */
function drawRng(rng: RngSource): number {
  if (!rng) throw new Error("EnemyAIController: rng is required (no unseeded fallback)");
  return typeof rng === "function" ? rng() : rng.next();
}

export interface AIAction {
  moveDir: number; // -1 (left), 0 (hold), 1 (right)
  jump: boolean;
  aimAngle: number;
  fire: boolean;
  state: "patrol" | "alert" | "flank" | "retreat";
}

export class EnemyAIController {
  /**
   * Wiring only (Wave 0.4): the engine drives simEnemies through this
   * with its seeded sim RNG injected, so AI choices are replayable.
   * `rng` is REQUIRED — there is no unseeded fallback (see drawRng).
   * No new behaviours are added here; the flank/jump draws
   * below are the only randomness in this controller.
   */
  static computeAction(
    def: EnemyDef,
    enemyPos: { x: number; y: number; facing: number },
    playerPos: { x: number; y: number },
    cooldownTimer: number,
    rng: RngSource,
  ): AIAction {
    const dx = playerPos.x - enemyPos.x;
    const dy = playerPos.y - enemyPos.y;
    const dist = Math.hypot(dx, dy);

    const aimAngle = Math.atan2(dy, dx);
    const facing = dx >= 0 ? 1 : -1;

    // 1. Perception check
    if (dist > def.perceptionRange) {
      // Unaware: idle or patrol
      return {
        moveDir: 0,
        jump: false,
        aimAngle: facing >= 0 ? 0 : Math.PI,
        fire: false,
        state: "patrol",
      };
    }

    // 2. Alert & Engagement
    let moveDir = 0;
    let state: "alert" | "flank" | "retreat" = "alert";

    if (dist < 120 && def.category !== "infantry") {
      // Too close: backpedal
      moveDir = -facing;
      state = "retreat";
    } else if (dist > 100) {
      // Close distance
      moveDir = facing;
    } else if (def.flankTendency > 0.5) {
      // High flanker: circle / reposition (seeded draw, not Math.random).
      moveDir = drawRng(rng) > 0.5 ? facing : -facing;
      state = "flank";
    }

    // 3. Firing Routine
    const fire = cooldownTimer <= 0 && dist <= def.perceptionRange;

    return {
      moveDir,
      jump: Math.abs(dy) > 60 && drawRng(rng) < 0.05,
      aimAngle,
      fire,
      state,
    };
  }

  /**
   * One-step helper for the engine's generic sim branch: resolve the def
   * for a registry kind and compute the action in one call. Returns null
   * for unknown kinds (caller keeps its existing behaviour).
   */
  static actionForKind(
    kind: string,
    enemyPos: { x: number; y: number; facing: number },
    playerPos: { x: number; y: number },
    cooldownTimer: number,
    rng: RngSource,
  ): AIAction | null {
    const def = ENEMY_REGISTRY[kind];
    if (!def) return null;
    return EnemyAIController.computeAction(def, enemyPos, playerPos, cooldownTimer, rng);
  }
}
