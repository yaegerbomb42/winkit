// GameEngineFacade.ts — Integrated Game Loop Facade Coordinating All Fracture Protocol Systems
// Connects Roguelite Expeditions, Operatives, Attachments, Traits, Companions, and Bosses.

import { ExpeditionEngine } from "./expedition/ExpeditionEngine.ts";
import { type OperativeDef, operativeDefFor } from "./operatives/OperativeRegistry.ts";
import { SkillTreeManager } from "./operatives/SkillTreeManager.ts";
import { WeaponModManager } from "./weapons/WeaponModManager.ts";
import { WeaponTraitManager } from "./weapons/WeaponTraitManager.ts";
import { AugmentationManager } from "./augmentations/AugmentationManager.ts";
import { CompanionController } from "./companions/CompanionController.ts";
import { EndlessManager } from "./modes/EndlessManager.ts";
import { AchievementTracker } from "./progression/AchievementTracker.ts";
import { EventBus } from "./core/EventBus.ts";
import { loadSave, writeSave } from "./save.ts";

export class GameEngineFacade {
  public expedition = new ExpeditionEngine();
  public endless = new EndlessManager();
  public companion: CompanionController | null = null;
  public activeOperative: OperativeDef;

  constructor() {
    AchievementTracker.init();
    const save = loadSave();
    this.activeOperative = operativeDefFor(save.selectedOperative);
    const companionId = save.activeCompanion || "combat_drone";
    this.companion = new CompanionController(companionId);
  }

  getOperativeModifiers() {
    return SkillTreeManager.computeBonuses(this.activeOperative.id);
  }

  getWeaponStats(weaponId: string) {
    return WeaponModManager.computeStats(weaponId);
  }

  getAugmentationStats(activeAugmentations: Record<string, number>) {
    return AugmentationManager.computeStats(activeAugmentations);
  }

  handlePlayerKill(data: { enemyKind: string; isHeadshot: boolean; weaponId: string; x: number; y: number }) {
    EventBus.emit("player:kill", data);
    this.endless.onEnemyKilled(data.enemyKind === "boss");
    AchievementTracker.incrementStat("kills", 1);
    if (data.isHeadshot) AchievementTracker.incrementStat("headshots", 1);
  }

  /** Roster-boss kill: kill event + boss defeat + endless boss credit. */
  handleBossDefeat(bossId: string) {
    EventBus.emit("boss:defeat", { bossId });
    EventBus.emit("boss:death", { bossId });
    this.endless.onEnemyKilled(true);
    AchievementTracker.incrementStat("boss_kills", 1);
  }

  /** Room cleared in an expedition run (drives room-clear listeners). */
  handleRoomClear(roomId: string, roomType: string) {
    EventBus.emit("expedition:room_clear", { roomId, roomType });
  }

  /**
   * Apply a run's active augmentations to a live engine instance.
   * The engine owns the application (damage/speed/HP); the facade is the
   * seam main.ts calls so the run layer never touches engine internals.
   * `game` is typed structurally so this file never imports engine.ts.
   */
  applyRunAugmentations(
    game: { applyAugmentations(augs: Record<string, number>): void },
    activeAugmentations: Record<string, number>,
  ) {
    game.applyAugmentations(activeAugmentations);
  }

  /** Kill/progression events the engine reports for one run, for tests/UI. */
  getProgressionSummary() {
    return {
      kills: AchievementTracker.getStat("kills"),
      headshots: AchievementTracker.getStat("headshots"),
      bossKills: AchievementTracker.getStat("boss_kills"),
    };
  }
}
