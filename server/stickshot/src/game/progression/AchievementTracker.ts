// AchievementTracker.ts — Automated EventBus Listener for In-Game Achievement Unlocks
// Monitors player actions, combat events, and expedition clears to grant credits and update save progress.

import { ACHIEVEMENTS, type AchievementDef } from "./AchievementRegistry.ts";
import { EventBus } from "../core/EventBus.ts";
import { loadSave, writeSave, type SaveDataV3 } from "../save.ts";

export class AchievementTracker {
  private static initialized = false;

  static init(): void {
    if (this.initialized) return;
    this.initialized = true;

    // 1. Listen for player kills
    EventBus.on("player:kill", (data) => {
      this.unlock("first_blood");
      if (data.isHeadshot) {
        this.incrementStat("totalHeadshots");
        const count = this.getStat("totalHeadshots");
        if (count >= 10) this.unlock("headhunter_10");
        if (count >= 100) this.unlock("headhunter_100");
      }
    });

    // 2. Listen for boss defeats
    EventBus.on("boss:defeat", (data) => {
      this.incrementStat("bossesDefeated");
      this.unlock("boss_slayer_1");
    });

    // 3. Listen for expedition clears
    EventBus.on("expedition:room_clear", (data) => {
      this.incrementStat("roomsCleared");
      if (data.roomType === "treasure_vault") {
        this.unlock("treasure_hunter");
      }
    });
  }

  static unlock(achievementId: string): boolean {
    const save = loadSave();
    if (save.achievements.includes(achievementId)) return false; // Already unlocked

    const def = ACHIEVEMENTS[achievementId];
    if (!def) return false;

    save.achievements.push(achievementId);
    save.currencies.credits += def.creditReward || 0;
    writeSave(save);

    EventBus.emit("achievement:unlocked", {
      id: def.id,
      title: def.title,
      credits: def.creditReward,
    });

    return true;
  }

  private static statCounters: Record<string, number> = {};

  static incrementStat(stat: string, amount = 1): number {
    this.statCounters[stat] = (this.statCounters[stat] || 0) + amount;
    return this.statCounters[stat];
  }

  static getStat(stat: string): number {
    return this.statCounters[stat] || 0;
  }
}
