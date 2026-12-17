// SkillTreeManager.ts — Manages Operative Skill Tree Unlocks & Stat Buff Applications
// Provides spending logic for skill points and computes compounded operative bonuses.

import { OPERATIVE_SKILL_TREES, type SkillNode } from "./SkillTrees.ts";
import { loadSave, writeSave, type SaveDataV3 } from "../save.ts";

export interface ComputedOperativeBonuses {
  reloadSpeedBuff: number;
  armorPiercing: number;
  damageMultiplier: number;
  speedMultiplier: number;
  critChanceBuff: number;
  headshotMultiplierBuff: number;
  armorMaxBuff: number;
  hpMaxBuff: number;
  dashCooldownMultiplier: number;
  perks: string[];
}

export class SkillTreeManager {
  static getSkillsForOperative(operativeId: string): SkillNode[] {
    return OPERATIVE_SKILL_TREES[operativeId] || [];
  }

  static unlockSkill(operativeId: string, skillId: string): { success: boolean; reason?: string } {
    const save = loadSave();
    const opProg = save.operatives[operativeId];
    if (!opProg) return { success: false, reason: "Operative progression not initialized" };

    if (opProg.skillPoints <= 0) {
      return { success: false, reason: "Insufficient skill points" };
    }

    const skills = this.getSkillsForOperative(operativeId);
    const skill = skills.find((s) => s.id === skillId);
    if (!skill) return { success: false, reason: "Skill not found" };

    const currentCount = opProg.unlockedSkills.filter((id) => id === skillId).length;
    if (currentCount >= skill.maxRank) {
      return { success: false, reason: "Skill already at maximum rank" };
    }

    opProg.skillPoints -= 1;
    opProg.unlockedSkills.push(skillId);
    writeSave(save);

    return { success: true };
  }

  static computeBonuses(operativeId: string): ComputedOperativeBonuses {
    const save = loadSave();
    const opProg = save.operatives[operativeId];
    const bonuses: ComputedOperativeBonuses = {
      reloadSpeedBuff: 0,
      armorPiercing: 0,
      damageMultiplier: 1.0,
      speedMultiplier: 1.0,
      critChanceBuff: 0,
      headshotMultiplierBuff: 0,
      armorMaxBuff: 0,
      hpMaxBuff: 0,
      dashCooldownMultiplier: 1.0,
      perks: [],
    };

    if (!opProg) return bonuses;

    const skills = this.getSkillsForOperative(operativeId);
    for (const unlockedId of opProg.unlockedSkills) {
      const node = skills.find((s) => s.id === unlockedId);
      if (!node) continue;

      if (node.perkEffect && !bonuses.perks.includes(node.perkEffect)) {
        bonuses.perks.push(node.perkEffect);
      }

      for (const mod of node.modifiers) {
        switch (mod.stat) {
          case "reloadSpeed":
            bonuses.reloadSpeedBuff += mod.valuePerRank;
            break;
          case "armorPiercing":
            bonuses.armorPiercing += mod.valuePerRank;
            break;
          case "damage":
            bonuses.damageMultiplier += mod.valuePerRank;
            break;
          case "speed":
            bonuses.speedMultiplier += mod.valuePerRank;
            break;
          case "critChance":
            bonuses.critChanceBuff += mod.valuePerRank;
            break;
          case "headshotMultiplier":
            bonuses.headshotMultiplierBuff += mod.valuePerRank;
            break;
          case "armor":
            bonuses.armorMaxBuff += mod.valuePerRank;
            break;
          case "hp":
            bonuses.hpMaxBuff += mod.valuePerRank;
            break;
          case "dashCooldown":
            bonuses.dashCooldownMultiplier *= 1 - mod.valuePerRank;
            break;
        }
      }
    }

    return bonuses;
  }
}
