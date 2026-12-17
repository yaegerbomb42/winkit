// tests/procedural-augmentations.test.mjs — Synergistic augmentations + mechanical synergy effects
import test from 'node:test';
import assert from 'node:assert/strict';

import { AUGMENTATION_REGISTRY } from '../src/game/augmentations/AugmentationRegistry.ts';
import { AugmentationManager, SYNERGY_EFFECTS } from '../src/game/augmentations/AugmentationManager.ts';

const NEW_AUGS = [
  { id: 'volatile_payload', category: 'combat', rarity: 'epic', maxStacks: 2, synergies: ['demolition_fuse'] },
  { id: 'demolition_fuse', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['volatile_payload'] },
  { id: 'aerial_predator', category: 'movement', rarity: 'rare', maxStacks: 2, synergies: ['thermal_updraft'] },
  { id: 'thermal_updraft', category: 'movement', rarity: 'epic', maxStacks: 1, synergies: ['aerial_predator'] },
  { id: 'overshield_conduit', category: 'defense', rarity: 'rare', maxStacks: 2, synergies: ['siphon_weave'] },
  { id: 'siphon_weave', category: 'defense', rarity: 'epic', maxStacks: 2, synergies: ['overshield_conduit'] },
];

const RARITIES = new Set(['common', 'rare', 'epic', 'legendary']);

// Float sums like 0.1 + 0.35 do not land exactly on 0.45 in binary.
const approx = (actual, expected) => Math.abs(actual - expected) < 1e-9;

test('registry: total augmentation count is now 131', () => {
  assert.equal(Object.keys(AUGMENTATION_REGISTRY).length, 131);
});

test('registry: category counts reflect the 60 Wave 1 augs (combat 46, movement 29, defense 29, utility 27)', () => {
  const counts = {};
  for (const def of Object.values(AUGMENTATION_REGISTRY)) {
    counts[def.category] = (counts[def.category] ?? 0) + 1;
  }
  assert.deepEqual(counts, { combat: 46, movement: 29, defense: 29, utility: 27 });
});

test('new augs: id matches key, category/rarity/maxStacks are valid', () => {
  for (const expected of NEW_AUGS) {
    const def = AUGMENTATION_REGISTRY[expected.id];
    assert.ok(def, `${expected.id} must exist in the registry`);
    assert.equal(def.id, expected.id);
    assert.equal(def.category, expected.category);
    assert.equal(def.rarity, expected.rarity);
    assert.ok(RARITIES.has(def.rarity), `rarity ${def.rarity} must be a known rarity`);
    assert.equal(def.maxStacks, expected.maxStacks);
    assert.ok(Number.isInteger(def.maxStacks) && def.maxStacks >= 1 && def.maxStacks <= 4);
    assert.ok(def.description.length > 0);
  }
});

test('new augs: every declared synergy target exists in the registry', () => {
  for (const expected of NEW_AUGS) {
    const def = AUGMENTATION_REGISTRY[expected.id];
    assert.ok(Array.isArray(def.synergies) && def.synergies.length > 0, `${def.id} must declare synergies`);
    assert.deepEqual([...def.synergies].sort(), [...expected.synergies].sort());
    for (const target of def.synergies) {
      assert.ok(AUGMENTATION_REGISTRY[target], `${def.id} synergy target ${target} must exist in the registry`);
    }
  }
});

test('registry: no synergy references a nonexistent id anywhere in the registry', () => {
  for (const def of Object.values(AUGMENTATION_REGISTRY)) {
    for (const target of def.synergies ?? []) {
      assert.ok(target in AUGMENTATION_REGISTRY, `${def.id} synergy target ${target} must exist`);
    }
  }
});

test('registry: blast_master is now a real augmentation (Wave 1 closed the dangling ref)', () => {
  const def = AUGMENTATION_REGISTRY.blast_master;
  assert.ok(def, 'blast_master must exist in the registry');
  assert.equal(def.category, 'combat');
  assert.ok(def.perkEffect, 'blast_master must have a real mechanic (perkEffect)');
  assert.ok(def.statModifiers?.length > 0, 'blast_master must have a real stat modifier');
  assert.ok(def.synergies?.includes('chain_reaction'), 'blast_master must list chain_reaction');
  assert.ok(AUGMENTATION_REGISTRY.chain_reaction.synergies?.includes('blast_master'), 'chain_reaction must list blast_master back');
});

test('new augs: synergies are mutual — each partner lists the other back', () => {
  for (const expected of NEW_AUGS) {
    for (const partnerId of expected.synergies) {
      const partner = AUGMENTATION_REGISTRY[partnerId];
      assert.ok(partner.synergies?.includes(expected.id), `${partnerId} must list ${expected.id} back`);
    }
  }
});

test('synergy: volatile_payload + demolition_fuse yields the pair key and a mechanical bonus', () => {
  const pairKey = 'demolition_fuse+volatile_payload';
  const alone = AugmentationManager.computeStats({ volatile_payload: 1 });
  const paired = AugmentationManager.computeStats({ volatile_payload: 1, demolition_fuse: 1 });
  assert.ok(paired.activeSynergies.includes(pairKey));
  assert.ok(!alone.activeSynergies.includes(pairKey));
  // Alone: only the +10% splash from volatile_payload. Paired: +35% splash and +15% damage on top,
  // plus demolition_fuse's own +20% splash (it carries a live statModifier now).
  assert.equal(alone.splashDamageBonus, 0.1);
  assert.ok(approx(paired.splashDamageBonus, 0.65));
  assert.equal(alone.damageBonus, 0);
  assert.equal(paired.damageBonus, 0.15);
  assert.ok(paired.activePerks.includes('delayed_detonation'));
});

test('synergy: aerial_predator + thermal_updraft yields the pair key and a mechanical bonus', () => {
  const pairKey = 'aerial_predator+thermal_updraft';
  const alone = AugmentationManager.computeStats({ aerial_predator: 1 });
  const paired = AugmentationManager.computeStats({ aerial_predator: 1, thermal_updraft: 1 });
  assert.ok(paired.activeSynergies.includes(pairKey));
  assert.ok(!alone.activeSynergies.includes(pairKey));
  // Alone: only the +10% airborne damage. Paired: +30% air damage and +10% crit chance on top.
  assert.equal(alone.airDamageBonus, 0.1);
  assert.ok(approx(paired.airDamageBonus, 0.4));
  assert.equal(alone.critChanceBonus, 0);
  assert.equal(paired.critChanceBonus, 0.1);
  assert.ok(paired.activePerks.includes('dash_updraft'));
});

test('synergy: overshield_conduit + siphon_weave yields the pair key and a mechanical bonus', () => {
  const pairKey = 'overshield_conduit+siphon_weave';
  const alone = AugmentationManager.computeStats({ overshield_conduit: 1 });
  const paired = AugmentationManager.computeStats({ overshield_conduit: 1, siphon_weave: 1 });
  assert.ok(paired.activeSynergies.includes(pairKey));
  assert.ok(!alone.activeSynergies.includes(pairKey));
  // Alone: the live +15 armor approximation of the kill-overshield perk.
  // Paired: +25 HP and +20 armor from the synergy, on top of the +15 armor.
  assert.equal(alone.hpBonus, 0);
  assert.equal(alone.armorBonus, 15);
  assert.equal(paired.hpBonus, 25);
  assert.equal(paired.armorBonus, 35);
  assert.ok(paired.activePerks.includes('kill_overshield'));
  assert.ok(paired.activePerks.includes('overshield_lifesteal'));
});

test('synergy: every new pair key has a mechanical effect entry in SYNERGY_EFFECTS', () => {
  const pairKeys = new Set();
  for (const expected of NEW_AUGS) {
    for (const partnerId of expected.synergies) {
      pairKeys.add([expected.id, partnerId].sort().join('+'));
    }
  }
  assert.equal(pairKeys.size, 3);
  for (const pairKey of pairKeys) {
    assert.ok(SYNERGY_EFFECTS[pairKey], `SYNERGY_EFFECTS must define ${pairKey}`);
    assert.ok(Object.keys(SYNERGY_EFFECTS[pairKey]).length > 0);
  }
});

test('synergy: legacy headshot_combustion + chain_reaction pair key still appears, now with a mechanical bonus', () => {
  const stats = AugmentationManager.computeStats({ headshot_combustion: 1, chain_reaction: 1 });
  assert.ok(stats.activeSynergies.includes('chain_reaction+headshot_combustion'));
  // Splash now sums the members' own live mods (0.15 + 0.2) and the pair
  // bonus (0.3): both augs carry real statModifiers since the systems
  // verification, they are no longer perk-only.
  assert.ok(approx(stats.splashDamageBonus, 0.65));
  assert.ok(stats.activePerks.includes('headshot_explode'));
  assert.ok(stats.activePerks.includes('secondary_explosions'));
});

test('stats: previously dropped stat names now flow through computeStats', () => {
  const stats = AugmentationManager.computeStats({
    deadeye_focus: 1, // headshotMultiplier (was dropped)
    crit_overdrive: 1, // critChance + critDamage (critDamage was dropped)
    shrapnel_burst: 1, // splashDamage (was dropped)
    recoil_mastery: 1, // recoilControl (was dropped)
    point_blank_slug: 1, // closeRangeDamage (was dropped)
    air_superiority: 1, // airDamage (was dropped)
    zero_g_agility: 1, // gravityReduction (was dropped)
    blast_insulation: 1, // explosiveResistance (was dropped)
    lead_sponge: 1, // ballisticResistance (was dropped)
    scavenger_optics: 1, // currencyDropRate (was dropped)
    intel_processor: 1, // researchDataRate (was dropped)
    luck_charm: 1, // luck (was dropped)
    overdrive_amplifier: 1, // overdriveTime (was dropped)
    piercing_spear: 1, // penetration (was dropped)
  });
  assert.equal(stats.headshotMultiplierBonus, 0.4);
  assert.equal(stats.critDamageBonus, 0.3);
  assert.equal(stats.splashDamageBonus, 0.15);
  assert.equal(stats.recoilControlBonus, 0.35);
  assert.equal(stats.closeRangeDamageBonus, 0.4);
  assert.equal(stats.airDamageBonus, 0.25);
  assert.equal(stats.gravityReductionBonus, 0.3);
  assert.equal(stats.explosiveResistanceBonus, 0.5);
  assert.equal(stats.ballisticResistanceBonus, 0.15);
  assert.equal(stats.currencyDropRateBonus, 0.5);
  assert.equal(stats.researchDataRateBonus, 0.4);
  assert.equal(stats.luckBonus, 0.2);
  assert.equal(stats.overdriveTimeBonus, 4);
  assert.equal(stats.penetrationBonus, 2);
});

test('stats: new aug stat modifiers stack with stacks and are not dropped', () => {
  const one = AugmentationManager.computeStats({ volatile_payload: 1 });
  const two = AugmentationManager.computeStats({ volatile_payload: 2 });
  assert.equal(one.splashDamageBonus, 0.1);
  assert.equal(two.splashDamageBonus, 0.2);
  const air = AugmentationManager.computeStats({ aerial_predator: 2 });
  assert.equal(air.airDamageBonus, 0.2);
});
