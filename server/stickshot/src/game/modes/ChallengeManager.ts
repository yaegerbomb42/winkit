// ChallengeManager.ts — Manages 30 Curated Tactical Challenges, Custom Constraints & Medal Scoring
// Evaluates completion thresholds (Bronze, Silver, Gold), weapon locks, and modifier enforcement.

import { CHALLENGES, type ChallengeDef } from "./AdditionalModes.ts";
import { EventBus } from "../core/EventBus.ts";
import { loadSave, writeSave } from "../save.ts";

export type MedalTier = "none" | "bronze" | "silver" | "gold";

export interface ChallengeEvaluation {
  challengeId: string;
  score: number;
  timeTaken: number;
  medal: MedalTier;
  newRecord: boolean;
}

export class ChallengeManager {
  static getChallenge(id: string): ChallengeDef | null {
    return CHALLENGES[id] || null;
  }

  static evaluatePerformance(challengeId: string, score: number, timeTaken: number): ChallengeEvaluation {
    const def = this.getChallenge(challengeId);
    if (!def) {
      return { challengeId, score, timeTaken, medal: "none", newRecord: false };
    }

    let medal: MedalTier = "none";
    if (score >= def.medalRequirements.gold && timeTaken <= def.parTime) {
      medal = "gold";
    } else if (score >= def.medalRequirements.silver) {
      medal = "silver";
    } else if (score >= def.medalRequirements.bronze) {
      medal = "bronze";
    }

    const save = loadSave();
    const existingRec = save.records[`challenge_${challengeId}`];
    const prevBest = existingRec ? existingRec.bestScore : 0;
    const newRecord = score > prevBest;

    if (newRecord || !existingRec) {
      save.records[`challenge_${challengeId}`] = {
        stars: medal === "gold" ? 3 : medal === "silver" ? 2 : medal === "bronze" ? 1 : 0,
        bestScore: Math.max(score, prevBest),
        bestTime: existingRec ? Math.min(timeTaken, existingRec.bestTime) : timeTaken,
      };
      writeSave(save);
    }

    EventBus.emit("challenge:completed", {
      challengeId,
      score,
      medal,
      newRecord,
    });

    return { challengeId, score, timeTaken, medal, newRecord };
  }
}
