// tests/wave1-augmentations.test.mjs — Wave 1: +60 augmentations, 31 new synergy pair bonuses
// (29 new-new pairs + blast_master and cluster_munitions both feeding the
// pre-existing chain_reaction — see the blast_master note in the pair test).
// Every new aug is covered: def validity, own stat modifiers at 1 stack, mutual
// synergies, and the pair bonus applied on top of the members' own stats.
import test from 'node:test';
import assert from 'node:assert/strict';

import { AUGMENTATION_REGISTRY } from '../src/game/augmentations/AugmentationRegistry.ts';
import { AugmentationManager, SYNERGY_EFFECTS } from '../src/game/augmentations/AugmentationManager.ts';

// Float sums like 0.1 + 0.35 do not land exactly on 0.45 in binary.
const approx = (actual, expected) => Math.abs(actual - expected) < 1e-9;

const RARITIES = new Set(['common', 'rare', 'epic', 'legendary']);

// own: ComputedAugmentationStats fields produced by this aug alone at 1 stack.
// perk: the distinct mechanic this aug contributes (every Wave 1 aug has one).
const NEW_AUGS = [
  // Combat C1-C12
  { id: 'blast_master', category: 'combat', rarity: 'epic', maxStacks: 2, synergies: ['chain_reaction'], own: { splashDamageBonus: 0.1 }, perk: 'blast_radius' },
  { id: 'cluster_munitions', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['chain_reaction'], own: { splashDamageBonus: 0.12 }, perk: 'cluster_bomblets' },
  { id: 'frostbite_rounds', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['cryo_shatter'], own: { critChanceBonus: 0.06 }, perk: 'chill_bullets' },
  { id: 'cryo_shatter', category: 'combat', rarity: 'epic', maxStacks: 2, synergies: ['frostbite_rounds'], own: { damageBonus: 0.1 }, perk: 'shatter_bonus' },
  { id: 'incendiary_tracer', category: 'combat', rarity: 'common', maxStacks: 2, synergies: ['fuel_air_mix'], own: { splashDamageBonus: 0.08 }, perk: 'ignite_bullets' },
  { id: 'fuel_air_mix', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['incendiary_tracer'], own: { splashDamageBonus: 0.12 }, perk: 'burn_amplify' },
  { id: 'marksman_patience', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['longshot_calculus'], own: { damageBonus: 0.12 }, perk: 'still_damage' },
  { id: 'longshot_calculus', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['marksman_patience'], own: { headshotMultiplierBonus: 0.2 }, perk: 'long_range_bonus' },
  { id: 'ricochet_lens', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['bank_shot_guru'], own: { penetrationBonus: 1 }, perk: 'wall_bounce' },
  { id: 'bank_shot_guru', category: 'combat', rarity: 'epic', maxStacks: 2, synergies: ['ricochet_lens'], own: { damageBonus: 0.1 }, perk: 'bounce_damage' },
  { id: 'suppressor_field', category: 'combat', rarity: 'rare', maxStacks: 1, synergies: ['silent_execution'], own: { critChanceBonus: 0.05 }, perk: 'silent_kills' },
  { id: 'silent_execution', category: 'combat', rarity: 'epic', maxStacks: 2, synergies: ['suppressor_field'], own: { damageBonus: 0.15 }, perk: 'unaware_bonus' },
  { id: 'overkill_engine', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['kill_chain_reactor'], own: { damageBonus: 0.08 }, perk: 'overkill_chain' },
  { id: 'kill_chain_reactor', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['overkill_engine'], own: { fireRateBonus: 0.1 }, perk: 'kill_streak_fire_rate' },
  { id: 'heavy_caliber', category: 'combat', rarity: 'common', maxStacks: 3, synergies: ['breach_loader'], own: { damageBonus: 0.3, fireRateBonus: -0.15 }, perk: 'heavy_rounds' },
  { id: 'breach_loader', category: 'combat', rarity: 'common', maxStacks: 2, synergies: ['heavy_caliber'], own: { reloadSpeedBonus: 0.25 }, perk: 'kill_reload' },
  { id: 'shock_coil', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['arc_conductor'], own: { critChanceBonus: 0.08 }, perk: 'crit_arc' },
  { id: 'arc_conductor', category: 'combat', rarity: 'epic', maxStacks: 2, synergies: ['shock_coil'], own: { splashDamageBonus: 0.1 }, perk: 'chain_lightning' },
  { id: 'venom_injector', category: 'combat', rarity: 'common', maxStacks: 2, synergies: ['toxin_spreader'], own: { damageBonus: 0.08 }, perk: 'poison_bullets' },
  { id: 'toxin_spreader', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['venom_injector'], own: { splashDamageBonus: 0.1 }, perk: 'poison_spread' },
  { id: 'railgun_overclock', category: 'combat', rarity: 'epic', maxStacks: 1, synergies: ['magnetic_accelerator'], own: { headshotMultiplierBonus: 0.25 }, perk: 'charge_damage' },
  { id: 'magnetic_accelerator', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['railgun_overclock'], own: { penetrationBonus: 1 }, perk: 'velocity_pierce' },
  { id: 'last_stand_fury', category: 'combat', rarity: 'epic', maxStacks: 1, synergies: ['death_mark'], own: { damageBonus: 0.15 }, perk: 'low_hp_damage' },
  { id: 'death_mark', category: 'combat', rarity: 'rare', maxStacks: 2, synergies: ['last_stand_fury'], own: { critChanceBonus: 0.1 }, perk: 'mark_enemy' },
  // Movement M1-M6
  { id: 'wind_runner', category: 'movement', rarity: 'common', maxStacks: 2, synergies: ['slipstream_rider'], own: { speedBonus: 0.12 }, perk: 'sprint_wind' },
  { id: 'slipstream_rider', category: 'movement', rarity: 'rare', maxStacks: 2, synergies: ['wind_runner'], own: { speedBonus: 0.08 }, perk: 'speed_damage' },
  { id: 'cloud_step', category: 'movement', rarity: 'rare', maxStacks: 1, synergies: ['sky_hook'], own: { jumpHeightBonus: 0.2 }, perk: 'jump_platform' },
  { id: 'sky_hook', category: 'movement', rarity: 'epic', maxStacks: 1, synergies: ['cloud_step'], own: { airDamageBonus: 0.15 }, perk: 'air_grapple' },
  { id: 'phase_dash', category: 'movement', rarity: 'epic', maxStacks: 2, synergies: ['blink_echo'], own: { speedBonus: 0.1 }, perk: 'dash_afterimage' },
  { id: 'blink_echo', category: 'movement', rarity: 'rare', maxStacks: 2, synergies: ['phase_dash'], own: { dashCooldownBonus: -0.25 }, perk: 'dash_echo' },
  { id: 'ground_pounder', category: 'movement', rarity: 'rare', maxStacks: 2, synergies: ['seismic_boots'], own: { meleeDamageBonus: 0.2 }, perk: 'landing_shockwave' },
  { id: 'seismic_boots', category: 'movement', rarity: 'common', maxStacks: 2, synergies: ['ground_pounder'], own: { splashDamageBonus: 0.15 }, perk: 'shockwave_radius' },
  { id: 'wall_runner', category: 'movement', rarity: 'rare', maxStacks: 1, synergies: ['vertigo_edge'], own: { speedBonus: 0.1 }, perk: 'wall_run' },
  { id: 'vertigo_edge', category: 'movement', rarity: 'rare', maxStacks: 2, synergies: ['wall_runner'], own: { airDamageBonus: 0.1 }, perk: 'height_damage' },
  { id: 'slide_surfer', category: 'movement', rarity: 'common', maxStacks: 2, synergies: ['momentum_siphon'], own: { speedBonus: 0.08 }, perk: 'slide_charge' },
  { id: 'momentum_siphon', category: 'movement', rarity: 'rare', maxStacks: 2, synergies: ['slide_surfer'], own: { fireRateBonus: 0.12 }, perk: 'charge_fire_rate' },
  // Defense D1-D6
  { id: 'thorn_weave', category: 'defense', rarity: 'rare', maxStacks: 2, synergies: ['retaliation_matrix'], own: { armorBonus: 15 }, perk: 'thorns' },
  { id: 'retaliation_matrix', category: 'defense', rarity: 'epic', maxStacks: 1, synergies: ['thorn_weave'], own: { ballisticResistanceBonus: 0.2 }, perk: 'thorns_amplify' },
  { id: 'medkit_overclock', category: 'defense', rarity: 'common', maxStacks: 2, synergies: ['triage_protocol'], own: { hpBonus: 15 }, perk: 'heal_boost' },
  { id: 'triage_protocol', category: 'defense', rarity: 'rare', maxStacks: 2, synergies: ['medkit_overclock'], own: { armorBonus: 15 }, perk: 'heal_overshield' },
  { id: 'phalanx_guard', category: 'defense', rarity: 'rare', maxStacks: 2, synergies: ['bulwark_oath'], own: { ballisticResistanceBonus: 0.12 }, perk: 'block_damage' },
  { id: 'bulwark_oath', category: 'defense', rarity: 'epic', maxStacks: 2, synergies: ['phalanx_guard'], own: { meleeDamageBonus: 0.25 }, perk: 'block_counter' },
  { id: 'cryo_shell', category: 'defense', rarity: 'rare', maxStacks: 1, synergies: ['frost_aegis'], own: { explosiveResistanceBonus: 0.2 }, perk: 'chill_attackers' },
  { id: 'frost_aegis', category: 'defense', rarity: 'rare', maxStacks: 2, synergies: ['cryo_shell'], own: { ballisticResistanceBonus: 0.1 }, perk: 'slow_weakness' },
  { id: 'auto_turret_guard', category: 'defense', rarity: 'epic', maxStacks: 1, synergies: ['guardian_protocol'], own: { armorBonus: 25 }, perk: 'room_turret' },
  { id: 'guardian_protocol', category: 'defense', rarity: 'rare', maxStacks: 2, synergies: ['auto_turret_guard'], own: { hpBonus: 15 }, perk: 'turret_shield' },
  { id: 'second_wind_core', category: 'defense', rarity: 'epic', maxStacks: 1, synergies: ['phoenix_protocol'], own: { hpBonus: 20 }, perk: 'near_death_invuln' },
  { id: 'phoenix_protocol', category: 'defense', rarity: 'legendary', maxStacks: 1, synergies: ['second_wind_core'], own: { healthRegenBonus: 0.5 }, perk: 'revive_boost' },
  // Utility U1-U6
  { id: 'treasure_hunter', category: 'utility', rarity: 'common', maxStacks: 3, synergies: ['vault_key'], own: { luckBonus: 0.15 }, perk: 'treasure_sense' },
  { id: 'vault_key', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['treasure_hunter'], own: { currencyDropRateBonus: 0.25 }, perk: 'vault_bonus' },
  { id: 'ammo_foundry', category: 'utility', rarity: 'common', maxStacks: 2, synergies: ['scrap_converter'], own: { ammoReserveBonus: 0.2 }, perk: 'ammo_drops' },
  { id: 'scrap_converter', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['ammo_foundry'], own: { currencyDropRateBonus: 0.2 }, perk: 'ammo_to_credits' },
  { id: 'drone_swarm', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['hive_mind'], own: { damageBonus: 0.1 }, perk: 'drone_damage' },
  { id: 'hive_mind', category: 'utility', rarity: 'epic', maxStacks: 1, synergies: ['drone_swarm'], own: { critChanceBonus: 0.08 }, perk: 'drone_focus' },
  { id: 'intel_broker', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['deep_scan'], own: { researchDataRateBonus: 0.3 }, perk: 'weakness_scan' },
  { id: 'deep_scan', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['intel_broker'], own: { critDamageBonus: 0.2 }, perk: 'scan_damage' },
  { id: 'grenade_belt', category: 'utility', rarity: 'common', maxStacks: 2, synergies: ['payload_specialist'], own: { grenadeDamageBonus: 0.15 }, perk: 'grenade_capacity' },
  { id: 'payload_specialist', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['grenade_belt'], own: { splashDamageBonus: 0.15 }, perk: 'grenade_radius' },
  { id: 'reroll_engine', category: 'utility', rarity: 'rare', maxStacks: 2, synergies: ['fate_weaver'], own: { luckBonus: 0.1 }, perk: 'extra_reroll' },
  { id: 'fate_weaver', category: 'utility', rarity: 'epic', maxStacks: 2, synergies: ['reroll_engine'], own: { luckBonus: 0.15 }, perk: 'reroll_quality' },
];

// bonus: the mechanical SYNERGY_EFFECTS entry for the pair, keyed by the
// ComputedAugmentationStats field it adds on top of the members' own stats.
const NEW_PAIRS = [
  { a: 'blast_master', b: 'chain_reaction', bonus: { splashDamageBonus: 0.4, damageBonus: 0.1 } },
  { a: 'cluster_munitions', b: 'chain_reaction', bonus: { splashDamageBonus: 0.3, damageBonus: 0.15 } },
  { a: 'frostbite_rounds', b: 'cryo_shatter', bonus: { critDamageBonus: 0.4, damageBonus: 0.15 } },
  { a: 'incendiary_tracer', b: 'fuel_air_mix', bonus: { splashDamageBonus: 0.3, damageBonus: 0.2 } },
  { a: 'marksman_patience', b: 'longshot_calculus', bonus: { headshotMultiplierBonus: 0.5, critChanceBonus: 0.1 } },
  { a: 'ricochet_lens', b: 'bank_shot_guru', bonus: { damageBonus: 0.25, penetrationBonus: 1 } },
  { a: 'suppressor_field', b: 'silent_execution', bonus: { critDamageBonus: 0.5, damageBonus: 0.2 } },
  { a: 'overkill_engine', b: 'kill_chain_reactor', bonus: { fireRateBonus: 0.25, damageBonus: 0.15 } },
  { a: 'heavy_caliber', b: 'breach_loader', bonus: { damageBonus: 0.2, reloadSpeedBonus: 0.25 } },
  { a: 'shock_coil', b: 'arc_conductor', bonus: { critDamageBonus: 0.35, splashDamageBonus: 0.25 } },
  { a: 'venom_injector', b: 'toxin_spreader', bonus: { damageBonus: 0.2, splashDamageBonus: 0.3 } },
  { a: 'railgun_overclock', b: 'magnetic_accelerator', bonus: { penetrationBonus: 2, damageBonus: 0.2 } },
  { a: 'last_stand_fury', b: 'death_mark', bonus: { critDamageBonus: 0.4, damageBonus: 0.25 } },
  { a: 'wind_runner', b: 'slipstream_rider', bonus: { speedBonus: 0.2, damageBonus: 0.15 } },
  { a: 'cloud_step', b: 'sky_hook', bonus: { airDamageBonus: 0.3, jumpHeightBonus: 0.3 } },
  { a: 'phase_dash', b: 'blink_echo', bonus: { dashCooldownBonus: -0.25, speedBonus: 0.15 } },
  { a: 'ground_pounder', b: 'seismic_boots', bonus: { splashDamageBonus: 0.3, meleeDamageBonus: 0.3 } },
  { a: 'wall_runner', b: 'vertigo_edge', bonus: { airDamageBonus: 0.25, speedBonus: 0.15 } },
  { a: 'slide_surfer', b: 'momentum_siphon', bonus: { fireRateBonus: 0.2, speedBonus: 0.15 } },
  { a: 'thorn_weave', b: 'retaliation_matrix', bonus: { armorBonus: 30, hpBonus: 20 } },
  { a: 'medkit_overclock', b: 'triage_protocol', bonus: { hpBonus: 40, armorBonus: 25 } },
  { a: 'phalanx_guard', b: 'bulwark_oath', bonus: { ballisticResistanceBonus: 0.2, meleeDamageBonus: 0.35 } },
  { a: 'cryo_shell', b: 'frost_aegis', bonus: { explosiveResistanceBonus: 0.25, hpBonus: 30 } },
  { a: 'auto_turret_guard', b: 'guardian_protocol', bonus: { armorBonus: 25, hpBonus: 25 } },
  { a: 'second_wind_core', b: 'phoenix_protocol', bonus: { hpBonus: 35, healthRegenBonus: 1.0 } },
  { a: 'treasure_hunter', b: 'vault_key', bonus: { luckBonus: 0.25, currencyDropRateBonus: 0.3 } },
  { a: 'ammo_foundry', b: 'scrap_converter', bonus: { ammoReserveBonus: 0.3, currencyDropRateBonus: 0.25 } },
  { a: 'drone_swarm', b: 'hive_mind', bonus: { damageBonus: 0.2, critChanceBonus: 0.1 } },
  { a: 'intel_broker', b: 'deep_scan', bonus: { critDamageBonus: 0.3, researchDataRateBonus: 0.3 } },
  { a: 'grenade_belt', b: 'payload_specialist', bonus: { grenadeDamageBonus: 0.35, splashDamageBonus: 0.25 } },
  { a: 'reroll_engine', b: 'fate_weaver', bonus: { luckBonus: 0.3, researchDataRateBonus: 0.2 } },
];

const byId = Object.fromEntries(NEW_AUGS.map((a) => [a.id, a]));
const pairKey = (a, b) => [a, b].sort().join('+');

test('wave1: exactly 60 new augs in the table and all exist in the registry', () => {
  assert.equal(NEW_AUGS.length, 60);
  for (const expected of NEW_AUGS) {
    assert.ok(AUGMENTATION_REGISTRY[expected.id], `${expected.id} must exist in the registry`);
  }
});

test('wave1: total augmentation count is 131', () => {
  assert.equal(Object.keys(AUGMENTATION_REGISTRY).length, 131);
});

test('wave1: id matches key, category/rarity/maxStacks valid, description present', () => {
  for (const expected of NEW_AUGS) {
    const def = AUGMENTATION_REGISTRY[expected.id];
    assert.equal(def.id, expected.id);
    assert.equal(def.category, expected.category);
    assert.equal(def.rarity, expected.rarity);
    assert.ok(RARITIES.has(def.rarity), `rarity ${def.rarity} must be a known rarity`);
    assert.equal(def.maxStacks, expected.maxStacks);
    assert.ok(Number.isInteger(def.maxStacks) && def.maxStacks >= 1 && def.maxStacks <= 4);
    assert.ok(def.description.length > 0, `${def.id} must have a description`);
    assert.ok(def.name.length > 0, `${def.id} must have a name`);
  }
});

test('wave1: every new aug declares exactly its expected synergy partner, and it exists', () => {
  for (const expected of NEW_AUGS) {
    const def = AUGMENTATION_REGISTRY[expected.id];
    assert.deepEqual([...def.synergies].sort(), [...expected.synergies].sort(), `${def.id} synergies must match`);
    for (const target of def.synergies) {
      assert.ok(AUGMENTATION_REGISTRY[target], `${def.id} synergy target ${target} must exist in the registry`);
    }
  }
});

test('wave1: synergies are mutual — each partner lists the other back', () => {
  for (const expected of NEW_AUGS) {
    for (const partnerId of expected.synergies) {
      const partner = AUGMENTATION_REGISTRY[partnerId];
      assert.ok(partner.synergies?.includes(expected.id), `${partnerId} must list ${expected.id} back`);
    }
  }
});

test('wave1: registry-wide no-dangling rule — every synergy target in the whole registry exists', () => {
  for (const def of Object.values(AUGMENTATION_REGISTRY)) {
    for (const target of def.synergies ?? []) {
      assert.ok(target in AUGMENTATION_REGISTRY, `${def.id} synergy target ${target} must exist`);
    }
  }
});

test('wave1: exactly 31 new pair bonuses (30 new-new pairs + the blast_master gap-closure pair + cluster_munitions on the same chain)', () => {
  assert.equal(NEW_PAIRS.length, 31);
  const keys = new Set();
  for (const { a, b, bonus } of NEW_PAIRS) {
    const key = pairKey(a, b);
    assert.ok(!keys.has(key), `pair ${key} must not be listed twice`);
    keys.add(key);
    assert.deepEqual(SYNERGY_EFFECTS[key], bonus, `SYNERGY_EFFECTS[${key}] must match the declared bonus`);
    assert.ok(Object.keys(bonus).length > 0);
  }
  // Every new aug belongs to at least one new pair (blast_master and
  // cluster_munitions share the pre-existing chain_reaction, which is why
  // 31 pair bonuses cover 60 new augs instead of 30).
  const paired = new Set(NEW_PAIRS.flatMap(({ a, b }) => [a, b]));
  for (const expected of NEW_AUGS) {
    assert.ok(paired.has(expected.id), `${expected.id} must belong to a new pair`);
  }
});

test('wave1: each new aug alone applies its own stat modifiers and its perk', () => {
  for (const expected of NEW_AUGS) {
    const alone = AugmentationManager.computeStats({ [expected.id]: 1 });
    for (const [field, value] of Object.entries(expected.own)) {
      assert.ok(approx(alone[field], value), `${expected.id} alone: ${field} should be ${value}, got ${alone[field]}`);
    }
    assert.ok(alone.activePerks.includes(expected.perk), `${expected.id} alone must activate perk ${expected.perk}`);
    assert.equal(alone.activeSynergies.length, 0, `${expected.id} alone must not activate any synergy`);
  }
});

// One test per pair: alone each member is weak, together the pair key appears
// and every bonus field equals memberA + memberB + the synergy bonus.
for (const { a, b, bonus } of NEW_PAIRS) {
  test(`synergy: ${a} + ${b} yields the pair key and a mechanical bonus`, () => {
    const key = pairKey(a, b);
    const aloneA = AugmentationManager.computeStats({ [a]: 1 });
    const aloneB = AugmentationManager.computeStats({ [b]: 1 });
    const paired = AugmentationManager.computeStats({ [a]: 1, [b]: 1 });
    assert.ok(!aloneA.activeSynergies.includes(key), `${a} alone must not activate ${key}`);
    assert.ok(!aloneB.activeSynergies.includes(key), `${b} alone must not activate ${key}`);
    assert.ok(paired.activeSynergies.includes(key), `paired ${a} + ${b} must activate ${key}`);
    for (const [field, bonusValue] of Object.entries(bonus)) {
      const expected = (aloneA[field] ?? 0) + (aloneB[field] ?? 0) + bonusValue;
      assert.ok(
        approx(paired[field], expected),
        `${key}: ${field} should be ${expected} (alone ${aloneA[field]} + ${aloneB[field]} + bonus ${bonusValue}), got ${paired[field]}`,
      );
    }
    // Both perks are live together.
    const defA = byId[a] ?? AUGMENTATION_REGISTRY[a];
    const defB = byId[b] ?? AUGMENTATION_REGISTRY[b];
    if (defA.perkEffect) assert.ok(paired.activePerks.includes(defA.perkEffect));
    if (defB.perkEffect) assert.ok(paired.activePerks.includes(defB.perkEffect));
  });
}

test('wave1: new stat modifiers stack with stacks and are not dropped', () => {
  const one = AugmentationManager.computeStats({ breach_loader: 1 });
  const two = AugmentationManager.computeStats({ breach_loader: 2 });
  assert.equal(one.reloadSpeedBonus, 0.25);
  assert.equal(two.reloadSpeedBonus, 0.5);
  const belt = AugmentationManager.computeStats({ grenade_belt: 2 });
  assert.equal(belt.grenadeDamageBonus, 0.3);
  const pounder = AugmentationManager.computeStats({ ground_pounder: 2 });
  assert.equal(pounder.meleeDamageBonus, 0.4);
  const phoenix = AugmentationManager.computeStats({ phoenix_protocol: 1 });
  assert.equal(phoenix.healthRegenBonus, 0.5);
  const echo = AugmentationManager.computeStats({ blink_echo: 2 });
  assert.equal(echo.dashCooldownBonus, -0.5);
  const cloud = AugmentationManager.computeStats({ cloud_step: 1 });
  assert.equal(cloud.jumpHeightBonus, 0.2);
  const foundry = AugmentationManager.computeStats({ ammo_foundry: 2 });
  assert.equal(foundry.ammoReserveBonus, 0.4);
  const heavy = AugmentationManager.computeStats({ heavy_caliber: 3 });
  assert.ok(approx(heavy.damageBonus, 0.9));
  assert.ok(approx(heavy.fireRateBonus, -0.45));
});

test('wave1: new Wave 1 stats flow through computeStats (none dropped)', () => {
  const stats = AugmentationManager.computeStats({
    breach_loader: 1,
    grenade_belt: 1,
    ground_pounder: 1,
    phoenix_protocol: 1,
    blink_echo: 1,
    cloud_step: 1,
    ammo_foundry: 1,
  });
  assert.equal(stats.reloadSpeedBonus, 0.25);
  assert.equal(stats.grenadeDamageBonus, 0.15);
  assert.equal(stats.meleeDamageBonus, 0.2);
  assert.equal(stats.healthRegenBonus, 0.5);
  assert.equal(stats.dashCooldownBonus, -0.25);
  assert.equal(stats.jumpHeightBonus, 0.2);
  assert.equal(stats.ammoReserveBonus, 0.2);
});

test('wave1: distinctness — every perkEffect in the registry is unique, every new aug has a distinct mechanic', () => {
  const seenPerks = new Map();
  for (const def of Object.values(AUGMENTATION_REGISTRY)) {
    if (!def.perkEffect) continue;
    assert.ok(!seenPerks.has(def.perkEffect), `perkEffect ${def.perkEffect} used by both ${seenPerks.get(def.perkEffect)} and ${def.id}`);
    seenPerks.set(def.perkEffect, def.id);
  }
  for (const expected of NEW_AUGS) {
    const def = AUGMENTATION_REGISTRY[expected.id];
    assert.ok(def.perkEffect || (def.statModifiers?.length ?? 0) > 0, `${def.id} must have a perk or a stat modifier`);
    assert.equal(def.perkEffect, expected.perk, `${def.id} perkEffect must be ${expected.perk}`);
  }
  // No two new augs share the same (stat signature + perk) combination.
  const signatures = new Set();
  for (const expected of NEW_AUGS) {
    const def = AUGMENTATION_REGISTRY[expected.id];
    const sig = JSON.stringify(def.statModifiers ?? []) + '|' + (def.perkEffect ?? '');
    assert.ok(!signatures.has(sig), `duplicate mechanic signature for ${expected.id}`);
    signatures.add(sig);
  }
});

test('wave1: blast_master closes the dangling ref with a real mechanic and a real pair bonus', () => {
  const def = AUGMENTATION_REGISTRY.blast_master;
  assert.ok(def, 'blast_master must exist');
  assert.equal(def.perkEffect, 'blast_radius');
  assert.deepEqual(def.statModifiers, [{ stat: 'splashDamage', valuePerStack: 0.1, isPercent: true }]);
  const paired = AugmentationManager.computeStats({ blast_master: 1, chain_reaction: 1 });
  assert.ok(paired.activeSynergies.includes('blast_master+chain_reaction'));
  assert.ok(approx(paired.splashDamageBonus, 0.7)); // 0.1 own + 0.2 chain own + 0.4 pair bonus
  assert.equal(paired.damageBonus, 0.1);
  assert.ok(paired.activePerks.includes('blast_radius'));
  assert.ok(paired.activePerks.includes('secondary_explosions'));
  // chain_reaction now has three live pairs; all fire independently.
  const both = AugmentationManager.computeStats({ blast_master: 1, chain_reaction: 1, headshot_combustion: 1, cluster_munitions: 1 });
  assert.ok(both.activeSynergies.includes('blast_master+chain_reaction'));
  assert.ok(both.activeSynergies.includes('chain_reaction+headshot_combustion'));
  assert.ok(both.activeSynergies.includes('chain_reaction+cluster_munitions'));
});
