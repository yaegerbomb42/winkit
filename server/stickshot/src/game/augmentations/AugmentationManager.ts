// AugmentationManager.ts — Manages Augmentation Drafting, Stacking, and Synergy Evaluation
// Calculates cumulative stat bonuses (fire rate, crit chance, damage, move speed) and triggers active synergies.

import { AUGMENTATION_REGISTRY, type AugmentationDef } from "./AugmentationRegistry.ts";

export interface ComputedAugmentationStats {
  damageBonus: number;
  fireRateBonus: number;
  critChanceBonus: number;
  speedBonus: number;
  armorBonus: number;
  hpBonus: number;
  // Formerly dropped stats: every stat name used by a registry statModifiers
  // entry now has a home here, so computeStats never silently discards one.
  headshotMultiplierBonus: number;
  critDamageBonus: number;
  splashDamageBonus: number;
  recoilControlBonus: number;
  closeRangeDamageBonus: number;
  airDamageBonus: number;
  gravityReductionBonus: number;
  explosiveResistanceBonus: number;
  ballisticResistanceBonus: number;
  currencyDropRateBonus: number;
  researchDataRateBonus: number;
  luckBonus: number;
  overdriveTimeBonus: number;
  penetrationBonus: number;
  // Wave 1 stats: every stat name used by a Wave 1 registry statModifiers
  // entry has a home here, so computeStats never silently discards one.
  reloadSpeedBonus: number;
  grenadeDamageBonus: number;
  meleeDamageBonus: number;
  healthRegenBonus: number;
  dashCooldownBonus: number;
  jumpHeightBonus: number;
  ammoReserveBonus: number;
  activeSynergies: string[];
  activePerks: string[];
}

// Mechanical synergy effects: when both members of a pair are active, the
// listed bonuses stack on top of each member's own stat modifiers. Keys use
// the same sorted "a+b" format computeStats emits into activeSynergies.
type SynergyBonus = Partial<
  Omit<ComputedAugmentationStats, "activeSynergies" | "activePerks">
>;

export const SYNERGY_EFFECTS: Record<string, SynergyBonus> = {
  // Legacy pair, now mechanical: chain blasts spread the combustion further.
  "chain_reaction+headshot_combustion": { splashDamageBonus: 0.3 },
  // Unstable charges finally have a fuse to set them off: bigger, harder blasts.
  "demolition_fuse+volatile_payload": { splashDamageBonus: 0.35, damageBonus: 0.15 },
  // The updraft keeps the predator airborne, where its damage bonus applies.
  "aerial_predator+thermal_updraft": { airDamageBonus: 0.3, critChanceBonus: 0.1 },
  // The conduit feeds the weave an overshield to siphon through: a hardened shell.
  "overshield_conduit+siphon_weave": { hpBonus: 25, armorBonus: 20 },
  // --- Wave 1 pairs (30) ---
  // The blast master feeds the chain: bigger blasts, more secondaries.
  "blast_master+chain_reaction": { splashDamageBonus: 0.4, damageBonus: 0.1 },
  // Headshot detonations throw shrapnel: the blast hits harder and wider.
  "headshot_combustion+shrapnel_burst": { splashDamageBonus: 0.3, damageBonus: 0.1 },
  // Cluster bomblets ride the chain: every secondary blast splits again.
  "chain_reaction+cluster_munitions": { splashDamageBonus: 0.3, damageBonus: 0.15 },
  // Chilled enemies shatter: crits land harder on frozen targets.
  "cryo_shatter+frostbite_rounds": { critDamageBonus: 0.4, damageBonus: 0.15 },
  // Lit targets feed the fuel-air mix: wider, hotter burns.
  "fuel_air_mix+incendiary_tracer": { splashDamageBonus: 0.3, damageBonus: 0.2 },
  // Patience at range: the still, distant shot is the deadliest one.
  "longshot_calculus+marksman_patience": { headshotMultiplierBonus: 0.5, critChanceBonus: 0.1 },
  // Bounced shots hit harder and punch through more targets.
  "bank_shot_guru+ricochet_lens": { damageBonus: 0.25, penetrationBonus: 1 },
  // Unaware targets die quietly: the silent kill is a critical one.
  "silent_execution+suppressor_field": { critDamageBonus: 0.5, damageBonus: 0.2 },
  // Overkill feeds the chain reactor: kills come faster and hit harder.
  "kill_chain_reactor+overkill_engine": { fireRateBonus: 0.25, damageBonus: 0.15 },
  // Heavy rounds finally load fast: the cannon becomes a machine gun.
  "breach_loader+heavy_caliber": { damageBonus: 0.2, reloadSpeedBonus: 0.25 },
  // The conductor gives the coil somewhere to go: arcs hit harder and wider.
  "arc_conductor+shock_coil": { critDamageBonus: 0.35, splashDamageBonus: 0.25 },
  // Venom that spreads is venom that multiplies.
  "toxin_spreader+venom_injector": { damageBonus: 0.2, splashDamageBonus: 0.3 },
  // Magnetized rails: charged shots punch through whole squads.
  "magnetic_accelerator+railgun_overclock": { penetrationBonus: 2, damageBonus: 0.2 },
  // Marked enemies fall fastest when the operative is already cornered.
  "death_mark+last_stand_fury": { critDamageBonus: 0.4, damageBonus: 0.25 },
  // The slipstream turns speed into damage.
  "slipstream_rider+wind_runner": { speedBonus: 0.2, damageBonus: 0.15 },
  // Clouds and hooks keep the operative in the air, where the damage lives.
  "cloud_step+sky_hook": { airDamageBonus: 0.3, jumpHeightBonus: 0.3 },
  // Echoes shorten the dash; afterimages make every dash a detonation.
  "blink_echo+phase_dash": { dashCooldownBonus: -0.25, speedBonus: 0.15 },
  // Seismic boots turn a landing into an earthquake.
  "ground_pounder+seismic_boots": { splashDamageBonus: 0.3, meleeDamageBonus: 0.3 },
  // Height is the weapon: wall-running puts the operative above the fight.
  "vertigo_edge+wall_runner": { airDamageBonus: 0.25, speedBonus: 0.15 },
  // Slide momentum becomes fire rate.
  "momentum_siphon+slide_surfer": { fireRateBonus: 0.2, speedBonus: 0.15 },
  // The matrix weaponizes the weave: a harder shell that bites back.
  "retaliation_matrix+thorn_weave": { armorBonus: 30, hpBonus: 20 },
  // Triage turns every heal into armor: recovery becomes fortification.
  "medkit_overclock+triage_protocol": { hpBonus: 40, armorBonus: 25 },
  // Blocked damage becomes a counterattack.
  "bulwark_oath+phalanx_guard": { ballisticResistanceBonus: 0.2, meleeDamageBonus: 0.35 },
  // The aegis punishes what the shell slows.
  "cryo_shell+frost_aegis": { explosiveResistanceBonus: 0.25, hpBonus: 30 },
  // Guarded turrets shield their keeper.
  "auto_turret_guard+guardian_protocol": { armorBonus: 25, hpBonus: 25 },
  // The phoenix makes the second wind a full rebirth.
  "phoenix_protocol+second_wind_core": { hpBonus: 35, healthRegenBonus: 1.0 },
  // The key opens vaults the hunter can actually find.
  "treasure_hunter+vault_key": { luckBonus: 0.25, currencyDropRateBonus: 0.3 },
  // Foundry output feeds the converter: ammo becomes money.
  "ammo_foundry+scrap_converter": { ammoReserveBonus: 0.3, currencyDropRateBonus: 0.25 },
  // The hive focuses the swarm: drones hit harder and crit together.
  "drone_swarm+hive_mind": { damageBonus: 0.2, critChanceBonus: 0.1 },
  // Deep scans turn broker intel into critical damage.
  "deep_scan+intel_broker": { critDamageBonus: 0.3, researchDataRateBonus: 0.3 },
  // The specialist rigs the belt: bigger, harder grenades.
  "grenade_belt+payload_specialist": { grenadeDamageBonus: 0.35, splashDamageBonus: 0.25 },
  // Fate makes every reroll a better draw.
  "fate_weaver+reroll_engine": { luckBonus: 0.3, researchDataRateBonus: 0.2 },
};

export class AugmentationManager {
  /**
   * Engine-facing modifiers (Wave 0.4): translate computed augmentation
   * stats into the multipliers the live sim actually applies. Damage /
   * speed / fire-rate are multiplicative (1 + bonus, floored so a negative
   * dash-cooldown bonus never inverts); HP / armor are flat hearts-scale
   * bonuses applied once when the augments are (re)applied.
   *
   * Folding table (Worker 2 systems verification): the engine only models
   * 13 live modifiers, but the registry speaks 27 stats — so every stat
   * that has no direct engine field folds into its closest live analogue
   * here, and no computed bonus is ever silently dropped:
   *   - conditional damage (air / close-range / melee) folds into damage:
   *     the sim has no airborne/close-range damage hook, so the bonus
   *     applies unconditionally rather than never.
   *   - penetration (whole pierce points) folds into damage at +10% per
   *     point: piercing shots hit more targets; the sim has no aug pierce.
   *   - overdrive time (flat seconds) folds into damage at +5% per second
   *     of extra overdrive uptime.
   *   - recoil control / reload speed / ammo reserve fold into fire rate:
   *     less recoil, faster reloads and deeper reserves all raise
   *     sustained fire output.
   *   - gravity reduction folds into jump height: lighter gravity is a
   *     higher jump in the sim.
   *   - explosive / ballistic resistance fold into max HP at +100 HP per
   *     full point of resistance: 20% resistance is ~+25% effective HP,
   *     i.e. +25 max HP on a 100 HP operative.
   *   - fortune stats (luck / currency / research drop rates) fold into
   *     crit chance: the sim has no economy hooks, so fortune pays out as
   *     critical hits.
   * getAugmentationStats() still reports the original per-stat values, so
   * the folding is visible, not hidden: only the engine application folds.
   */
  static computeEngineModifiers(
    stats: ComputedAugmentationStats,
  ): {
    damageMul: number;
    fireRateMul: number;
    speedMul: number;
    critChance: number;
    critDamageMul: number;
    headshotMul: number;
    splashMul: number;
    grenadeMul: number;
    hpBonusHearts: number;
    armorBonusPlates: number;
    dashCooldownMul: number;
    jumpMul: number;
    healthRegenPerSec: number;
  } {
    return {
      damageMul: Math.max(
        0.1,
        1 +
          stats.damageBonus +
          stats.airDamageBonus +
          stats.closeRangeDamageBonus +
          stats.meleeDamageBonus +
          stats.penetrationBonus * 0.1 +
          stats.overdriveTimeBonus * 0.05,
      ),
      fireRateMul: Math.max(
        0.1,
        1 +
          stats.fireRateBonus +
          stats.reloadSpeedBonus +
          stats.recoilControlBonus +
          stats.ammoReserveBonus,
      ),
      speedMul: Math.max(0.1, 1 + stats.speedBonus),
      critChance: Math.max(
        0,
        stats.critChanceBonus +
          stats.luckBonus +
          stats.currencyDropRateBonus +
          stats.researchDataRateBonus,
      ),
      critDamageMul: Math.max(0.1, 1 + stats.critDamageBonus),
      headshotMul: Math.max(0.1, 1 + stats.headshotMultiplierBonus),
      splashMul: Math.max(0.1, 1 + stats.splashDamageBonus),
      grenadeMul: Math.max(0.1, 1 + stats.grenadeDamageBonus),
      hpBonusHearts: Math.max(
        0,
        Math.floor(
          (stats.hpBonus +
            stats.explosiveResistanceBonus * 100 +
            stats.ballisticResistanceBonus * 100) /
            20,
        ),
      ),
      armorBonusPlates: Math.max(0, Math.floor(stats.armorBonus / 25)),
      dashCooldownMul: Math.max(0.25, 1 + stats.dashCooldownBonus),
      jumpMul: Math.max(0.5, 1 + stats.jumpHeightBonus + stats.gravityReductionBonus),
      healthRegenPerSec: Math.max(0, stats.healthRegenBonus),
    };
  }

  /** Convenience: computed stats + engine modifiers in one call. */
  static computeEngineStats(activeAugmentations: Record<string, number>): {
    stats: ComputedAugmentationStats;
    modifiers: ReturnType<typeof AugmentationManager.computeEngineModifiers>;
  } {
    const stats = AugmentationManager.computeStats(activeAugmentations);
    return { stats, modifiers: AugmentationManager.computeEngineModifiers(stats) };
  }

  static computeStats(activeAugmentations: Record<string, number>): ComputedAugmentationStats {
    const stats: ComputedAugmentationStats = {
      damageBonus: 0,
      fireRateBonus: 0,
      critChanceBonus: 0,
      speedBonus: 0,
      armorBonus: 0,
      hpBonus: 0,
      headshotMultiplierBonus: 0,
      critDamageBonus: 0,
      splashDamageBonus: 0,
      recoilControlBonus: 0,
      closeRangeDamageBonus: 0,
      airDamageBonus: 0,
      gravityReductionBonus: 0,
      explosiveResistanceBonus: 0,
      ballisticResistanceBonus: 0,
      currencyDropRateBonus: 0,
      researchDataRateBonus: 0,
      luckBonus: 0,
      overdriveTimeBonus: 0,
      penetrationBonus: 0,
      reloadSpeedBonus: 0,
      grenadeDamageBonus: 0,
      meleeDamageBonus: 0,
      healthRegenBonus: 0,
      dashCooldownBonus: 0,
      jumpHeightBonus: 0,
      ammoReserveBonus: 0,
      activeSynergies: [],
      activePerks: [],
    };

    const augmentIds = Object.keys(activeAugmentations);

    for (const [id, stacks] of Object.entries(activeAugmentations)) {
      const def = AUGMENTATION_REGISTRY[id];
      if (!def) continue;

      if (def.perkEffect && !stats.activePerks.includes(def.perkEffect)) {
        stats.activePerks.push(def.perkEffect);
      }

      // Check synergies with other active augments
      if (def.synergies) {
        for (const synId of def.synergies) {
          if (augmentIds.includes(synId)) {
            const pairKey = [id, synId].sort().join("+");
            if (!stats.activeSynergies.includes(pairKey)) {
              stats.activeSynergies.push(pairKey);
            }
          }
        }
      }

      // Sum stat modifiers
      if (def.statModifiers) {
        for (const mod of def.statModifiers) {
          const totalVal = mod.valuePerStack * stacks;
          switch (mod.stat) {
            case "damage":
              stats.damageBonus += totalVal;
              break;
            case "fireRate":
              stats.fireRateBonus += totalVal;
              break;
            case "critChance":
              stats.critChanceBonus += totalVal;
              break;
            case "speed":
              stats.speedBonus += totalVal;
              break;
            case "armor":
              stats.armorBonus += totalVal;
              break;
            case "hp":
              stats.hpBonus += totalVal;
              break;
            case "headshotMultiplier":
              stats.headshotMultiplierBonus += totalVal;
              break;
            case "critDamage":
              stats.critDamageBonus += totalVal;
              break;
            case "splashDamage":
              stats.splashDamageBonus += totalVal;
              break;
            case "recoilControl":
              stats.recoilControlBonus += totalVal;
              break;
            case "closeRangeDamage":
              stats.closeRangeDamageBonus += totalVal;
              break;
            case "airDamage":
              stats.airDamageBonus += totalVal;
              break;
            case "gravityReduction":
              stats.gravityReductionBonus += totalVal;
              break;
            case "explosiveResistance":
              stats.explosiveResistanceBonus += totalVal;
              break;
            case "ballisticResistance":
              stats.ballisticResistanceBonus += totalVal;
              break;
            case "currencyDropRate":
              stats.currencyDropRateBonus += totalVal;
              break;
            case "researchDataRate":
              stats.researchDataRateBonus += totalVal;
              break;
            case "luck":
              stats.luckBonus += totalVal;
              break;
            case "overdriveTime":
              stats.overdriveTimeBonus += totalVal;
              break;
            case "penetration":
              stats.penetrationBonus += totalVal;
              break;
            case "reloadSpeed":
              stats.reloadSpeedBonus += totalVal;
              break;
            case "grenadeDamage":
              stats.grenadeDamageBonus += totalVal;
              break;
            case "meleeDamage":
              stats.meleeDamageBonus += totalVal;
              break;
            case "healthRegen":
              stats.healthRegenBonus += totalVal;
              break;
            case "dashCooldown":
              stats.dashCooldownBonus += totalVal;
              break;
            case "jumpHeight":
              stats.jumpHeightBonus += totalVal;
              break;
            case "ammoReserve":
              stats.ammoReserveBonus += totalVal;
              break;
          }
        }
      }
    }

    // Apply mechanical synergy bonuses for every active pair in the table.
    for (const pairKey of stats.activeSynergies) {
      const bonus = SYNERGY_EFFECTS[pairKey];
      if (!bonus) continue;
      for (const [field, value] of Object.entries(bonus)) {
        const statsRecord = stats as unknown as Record<string, number>;
        statsRecord[field] = (statsRecord[field] ?? 0) + (value ?? 0);
      }
    }

    return stats;
  }
}
