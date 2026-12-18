// ExpeditionEngine.ts — Roguelite Run State, Room Transitions, and Augmentation Draft System
// Orchestrates the run loop: room graph navigation, combat wave clearing, loot drops, augment selection, and boss extraction.

import { ExpeditionGenerator, type ExpeditionGraph, type ExpeditionNode } from './RoomGraph.ts';
import { AUGMENTATION_REGISTRY, type AugmentationDef } from '../augmentations/AugmentationRegistry.ts';
import { WEAPON_REGISTRY, type WeaponDef } from '../weapons/WeaponRegistry.ts';
import { WEAPON_TRAITS, type WeaponTraitDef } from '../weapons/WeaponTraits.ts';
import { SeededRandom } from '../core/SeededRandom.ts';
import { EventBus } from '../core/EventBus.ts';
import { getSectorHazard, type SectorHazard } from '../environment/SectorHazards.ts';
import { PLAYER_HP } from '../types.ts';

export interface ActiveRunState {
  seed: number;
  graph: ExpeditionGraph;
  currentNodeId: string;
  floor: number;
  creditsEarned: number;
  researchDataEarned: number;
  activeAugmentations: Record<string, number>; // augmentId -> stack count
  activeWeaponTraits: Record<string, string[]>; // weaponId -> traitIds
  currentHealth: number;
  maxHealth: number;
  currentArmor: number;
  maxArmor: number;
  activeWeapon: string;
  draftOptions: AugmentationDef[] | null;
  status: 'active' | 'drafting' | 'merchant' | 'extracted' | 'defeated';
}

export class ExpeditionEngine {
  public run: ActiveRunState | null = null;
  // Placeholder until startRun() re-roots it from the run seed. Fixed (1),
  // never Date.now(): a read before startRun is deterministic, and every
  // rng consumer below runs only once a run exists.
  private rng: SeededRandom = new SeededRandom(1);

  startRun(seed: number = Date.now(), startingWeapon: string = 'rifle'): ActiveRunState {
    this.rng = new SeededRandom(seed);
    const graph = ExpeditionGenerator.generate(seed, 5);

    this.run = {
      seed,
      graph,
      currentNodeId: graph.startNodeId,
      floor: 1,
      creditsEarned: 0,
      researchDataEarned: 0,
      activeAugmentations: {},
      activeWeaponTraits: {},
      currentHealth: 100,
      maxHealth: 100,
      currentArmor: 25,
      maxArmor: 25,
      activeWeapon: startingWeapon,
      draftOptions: null,
      status: 'active',
    };

    EventBus.emit('expedition:room_clear', {
      roomId: graph.startNodeId,
      roomType: 'start',
    });

    return this.run;
  }

  getCurrentRoom(): ExpeditionNode | null {
    if (!this.run) return null;
    return this.run.graph.nodes[this.run.currentNodeId] || null;
  }

  /**
   * Sector hazard active in the current room, resolved from the current
   * node's seeded hazardId. Derived from run state — no new randomness.
   * Returns undefined when the run has no room or the room is hazard-free.
   * The caller (level loading / HUD) maps this onto the Level via
   * ExpeditionLevelAdapter.nodeToLevel, which mirrors the hazard zone
   * into the engine's live spike path.
   */
  getCurrentHazard(): SectorHazard | undefined {
    const room = this.getCurrentRoom();
    if (!room || !room.hazardId) return undefined;
    return getSectorHazard(room.hazardId);
  }

  /**
   * Engine player HP is hearts (PLAYER_HP scale) and armor is plates;
   * run state is 0–100 health / 0–25-per-plate armor. Convert run state
   * to engine units for loadExpeditionLevel carry-over.
   */
  playerStateForEngine(): { hp: number; maxHp: number; armor: number } {
    if (!this.run) return { hp: PLAYER_HP, maxHp: PLAYER_HP, armor: 0 };
    return {
      hp: Math.max(1, Math.round((this.run.currentHealth / this.run.maxHealth) * PLAYER_HP)),
      maxHp: PLAYER_HP,
      armor: Math.round(this.run.currentArmor / 25),
    };
  }

  /** Write back engine hearts/plates after a room (exit or death). */
  syncFromEnginePlayer(hp: number, maxHp: number, armorPlates: number): void {
    if (!this.run) return;
    this.run.currentHealth = Math.max(
      0,
      Math.min(this.run.maxHealth, Math.round((hp / Math.max(1, maxHp)) * this.run.maxHealth)),
    );
    this.run.currentArmor = Math.max(0, Math.min(this.run.maxArmor, armorPlates * 25));
  }

  getAvailableExits(): ExpeditionNode[] {
    const run = this.run;
    if (!run) return [];
    const current = this.getCurrentRoom();
    if (!current) return [];

    // Narrow `run` to a local: the field could change under the map
    // callback, and the graph lookup can miss (dangling connection).
    return current.connections
      .map((nextId) => run.graph.nodes[nextId])
      .filter((n): n is ExpeditionNode => n !== undefined);
  }

  moveToNextRoom(targetNodeId: string): ExpeditionNode {
    if (!this.run) throw new Error('[ExpeditionEngine] No active run');
    const target = this.run.graph.nodes[targetNodeId];
    if (!target) throw new Error(`[ExpeditionEngine] Unknown node: ${targetNodeId}`);

    this.run.currentNodeId = targetNodeId;
    this.run.floor = target.floor;

    if (target.category === 'merchant') {
      this.run.status = 'merchant';
    } else {
      this.run.status = 'active';
    }

    return target;
  }

  /**
   * Called when all enemies in the current room are eliminated.
   * Generates loot and triggers an Augmentation Draft if appropriate.
   */
  onRoomCleared(): { lootCredits: number; draftAvailable: boolean } {
    if (!this.run) return { lootCredits: 0, draftAvailable: false };
    const room = this.getCurrentRoom();
    if (!room) return { lootCredits: 0, draftAvailable: false };

    room.cleared = true;

    // Room completion reward
    const lootCredits = this.rng.rangeInt(25, 60);
    this.run.creditsEarned += lootCredits;
    this.run.researchDataEarned += this.rng.rangeInt(5, 15);

    // Offer augmentation draft on combat, sniper, and boss rooms
    let draftAvailable = false;
    if (['combat', 'sniper_gauntlet', 'elite', 'treasure_vault'].includes(room.category)) {
      this.generateAugmentationDraft();
      draftAvailable = true;
    }

    EventBus.emit('expedition:room_clear', {
      roomId: room.id,
      roomType: room.category,
    });

    return { lootCredits, draftAvailable };
  }

  generateAugmentationDraft(): AugmentationDef[] {
    if (!this.run) return [];
    const allAugments = Object.values(AUGMENTATION_REGISTRY);

    // Pick 3 random distinct options
    const shuffled = this.rng.shuffle(allAugments);
    this.run.draftOptions = shuffled.slice(0, 3);
    this.run.status = 'drafting';

    return this.run.draftOptions;
  }

  selectDraftAugmentation(augmentId: string): void {
    if (!this.run || !this.run.draftOptions) return;
    const chosen = this.run.draftOptions.find(a => a.id === augmentId);
    if (!chosen) return;

    this.applyAugmentation(chosen);
    this.run.draftOptions = null;
    this.run.status = 'active';
  }

  /** Shared stack + stat-modifier application for drafts and merchant buys. */
  private applyAugmentation(aug: AugmentationDef): void {
    if (!this.run) return;
    this.run.activeAugmentations[aug.id] = (this.run.activeAugmentations[aug.id] || 0) + 1;
    if (aug.statModifiers) {
      for (const mod of aug.statModifiers) {
        if (mod.stat === 'hp') {
          this.run.maxHealth += mod.valuePerStack;
          this.run.currentHealth += mod.valuePerStack;
        } else if (mod.stat === 'armor') {
          this.run.maxArmor += mod.valuePerStack;
          this.run.currentArmor += mod.valuePerStack;
        }
      }
    }
  }

  /**
   * Merchant purchase (Wave 0.1). Uses the run's seeded rng for the random
   * augment so buys are deterministic per run seed. Refuses — without
   * charging — when broke, already full, or given an unknown item id.
   */
  buyMerchantItem(itemId: string): MerchantBuyResult {
    if (!this.run) return { ok: false, message: 'No active run.' };
    const item = MERCHANT_ITEMS.find(i => i.id === itemId);
    if (!item) return { ok: false, message: `Unknown stock: ${itemId}.` };
    if (this.run.creditsEarned < item.cost) {
      return { ok: false, message: `Need ${item.cost}¢ — you have ${this.run.creditsEarned}¢.` };
    }
    if (itemId === 'heal' && this.run.currentHealth >= this.run.maxHealth) {
      return { ok: false, message: 'Already at full health.' };
    }
    if (itemId === 'armor' && this.run.currentArmor >= this.run.maxArmor) {
      return { ok: false, message: 'Armor already full.' };
    }
    this.run.creditsEarned -= item.cost;
    if (itemId === 'heal') {
      this.run.currentHealth = Math.min(this.run.maxHealth, this.run.currentHealth + 50);
      return { ok: true, message: 'Patched up (+50 HP).' };
    }
    if (itemId === 'armor') {
      this.run.currentArmor = Math.min(this.run.maxArmor, this.run.currentArmor + 25);
      return { ok: true, message: 'Armor plate fitted (+25).' };
    }
    const aug = this.rng.choice(Object.values(AUGMENTATION_REGISTRY));
    this.applyAugmentation(aug);
    return { ok: true, message: `Installed ${aug.name}.`, augmentId: aug.id };
  }

  extractRun(): { credits: number; research: number } {
    if (!this.run) return { credits: 0, research: 0 };
    this.run.status = 'extracted';

    const result = {
      credits: this.run.creditsEarned,
      research: this.run.researchDataEarned,
    };

    EventBus.emit('expedition:extract', {
      floorsCleared: this.run.floor,
      creditsEarned: this.run.creditsEarned,
    });

    return result;
  }
}

export const GlobalExpedition = new ExpeditionEngine();

/** Merchant stock (Wave 0.1): flat-rate field services, paid from run credits. */
export interface MerchantItemDef {
  id: string;
  name: string;
  desc: string;
  cost: number;
}

export const MERCHANT_ITEMS: MerchantItemDef[] = [
  { id: 'heal', name: 'Patch Up', desc: 'Restore 50 HP.', cost: 30 },
  { id: 'armor', name: 'Armor Plate', desc: '+25 armor (one plate).', cost: 40 },
  { id: 'augment', name: 'Field Augment', desc: 'Install a random augmentation.', cost: 75 },
];

export interface MerchantBuyResult {
  ok: boolean;
  message: string;
  augmentId?: string;
}
