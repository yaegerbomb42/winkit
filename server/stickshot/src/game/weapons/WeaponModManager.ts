// WeaponModManager.ts — Manages Attachment Socketing and Modified Weapon Stat Calculations
// Applies optic, barrel, magazine, underbarrel, stock, and ammunition modifiers to any base WeaponDef.

import { ATTACHMENTS, type AttachmentDef } from "./Attachments.ts";
import { WEAPON_REGISTRY, type WeaponDef } from "./WeaponRegistry.ts";
import { loadSave, writeSave } from "../save.ts";

export interface ModifiedWeaponStats {
  damage: number;
  fireRate: number;
  magazineSize: number;
  reloadTime: number;
  projectileSpeed: number;
  penetration: number;
  recoilImpulse: number;
  spread: number;
  headshotMultiplier: number;
  attachedSocketIds: string[];
}

export class WeaponModManager {
  static getWeaponAttachments(weaponId: string): AttachmentDef[] {
    const save = loadSave();
    const attachedIds = save.weaponAttachments[weaponId] || [];
    return attachedIds.map((id) => ATTACHMENTS[id]).filter(Boolean);
  }

  static attach(weaponId: string, attachmentId: string): { success: boolean; reason?: string } {
    const save = loadSave();
    const baseWpn = WEAPON_REGISTRY[weaponId];
    if (!baseWpn) return { success: false, reason: "Weapon not found" };

    const attachDef = ATTACHMENTS[attachmentId];
    if (!attachDef) return { success: false, reason: "Attachment not found" };

    // Check category compatibility if specified
    if (attachDef.compatibleCategories && !attachDef.compatibleCategories.includes(baseWpn.category)) {
      return { success: false, reason: `Attachment not compatible with ${baseWpn.category}` };
    }

    if (!save.weaponAttachments[weaponId]) {
      save.weaponAttachments[weaponId] = [];
    }

    // Remove any existing attachment in the same slot
    save.weaponAttachments[weaponId] = save.weaponAttachments[weaponId].filter((id) => {
      const def = ATTACHMENTS[id];
      return def && def.slot !== attachDef.slot;
    });

    // Mount new attachment
    save.weaponAttachments[weaponId].push(attachmentId);
    writeSave(save);

    return { success: true };
  }

  static detach(weaponId: string, attachmentId: string): boolean {
    const save = loadSave();
    if (!save.weaponAttachments[weaponId]) return false;

    const initialLen = save.weaponAttachments[weaponId].length;
    save.weaponAttachments[weaponId] = save.weaponAttachments[weaponId].filter((id) => id !== attachmentId);

    if (save.weaponAttachments[weaponId].length !== initialLen) {
      writeSave(save);
      return true;
    }
    return false;
  }

  static computeStats(weaponId: string): ModifiedWeaponStats {
    const base = WEAPON_REGISTRY[weaponId] || WEAPON_REGISTRY.rifle;
    const attachments = this.getWeaponAttachments(weaponId);

    const stats: ModifiedWeaponStats = {
      damage: base.damage,
      fireRate: base.fireRate,
      magazineSize: base.magazineSize,
      reloadTime: base.reloadTime,
      projectileSpeed: base.projectileSpeed,
      penetration: base.penetration,
      recoilImpulse: base.recoilImpulse,
      spread: base.spread,
      headshotMultiplier: base.headshotMultiplier,
      attachedSocketIds: attachments.map((a) => a.id),
    };

    for (const att of attachments) {
      for (const mod of att.modifiers) {
        switch (mod.stat) {
          case "damage":
            stats.damage = mod.isPercent ? stats.damage * (1 + mod.value) : stats.damage + mod.value;
            break;
          case "fireRate":
            stats.fireRate = mod.isPercent ? stats.fireRate * (1 + mod.value) : stats.fireRate + mod.value;
            break;
          case "magazineSize":
            stats.magazineSize = mod.isPercent ? Math.round(stats.magazineSize * (1 + mod.value)) : stats.magazineSize + mod.value;
            break;
          case "reloadTime":
            stats.reloadTime = mod.isPercent ? stats.reloadTime * (1 + mod.value) : stats.reloadTime + mod.value;
            break;
          case "recoil":
          case "recoilImpulse":
            stats.recoilImpulse = mod.isPercent ? stats.recoilImpulse * (1 + mod.value) : stats.recoilImpulse + mod.value;
            break;
          case "spread":
            stats.spread = mod.isPercent ? stats.spread * (1 + mod.value) : stats.spread + mod.value;
            break;
          case "headshotMultiplier":
            stats.headshotMultiplier = mod.isPercent ? stats.headshotMultiplier * (1 + mod.value) : stats.headshotMultiplier + mod.value;
            break;
          case "projectileSpeed":
            stats.projectileSpeed = mod.isPercent ? stats.projectileSpeed * (1 + mod.value) : stats.projectileSpeed + mod.value;
            break;
        }
      }
    }

    return stats;
  }
}
