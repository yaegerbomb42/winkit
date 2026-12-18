// SkillTrees.ts — 3-branch upgrade trees for each Operative
// Each class features Branch A (Firepower), Branch B (Mobility/Tactics), Branch C (Survival/Tech)

export interface SkillNode {
  id: string;
  name: string;
  branch: 'firepower' | 'mobility' | 'survival';
  tier: 1 | 2 | 3;
  description: string;
  maxRank: number;
  modifiers: {
    stat: string;
    valuePerRank: number;
    isPercent: boolean;
  }[];
  perkEffect?: string;
}

export const OPERATIVE_SKILL_TREES: Record<string, SkillNode[]> = {
  assault: [
    // Branch A: Firepower
    {
      id: 'assault_mag_drill',
      name: 'Magazine Drill',
      branch: 'firepower',
      tier: 1,
      description: '+12% faster reload speed per rank.',
      maxRank: 3,
      modifiers: [{ stat: 'reloadSpeed', valuePerRank: 0.12, isPercent: true }],
    },
    {
      id: 'assault_shredder',
      name: 'Armor Shredder',
      branch: 'firepower',
      tier: 2,
      description: 'Attacks pierce 25% of enemy armor plating.',
      maxRank: 2,
      modifiers: [{ stat: 'armorPiercing', valuePerRank: 0.25, isPercent: true }],
    },
    {
      id: 'assault_bullet_storm',
      name: 'Bullet Storm',
      branch: 'firepower',
      tier: 3,
      description: 'Continuous firing ramps fire rate by up to 35%.',
      maxRank: 1,
      modifiers: [{ stat: 'rampFireRate', valuePerRank: 0.35, isPercent: true }],
      perkEffect: 'ramp_fire_rate',
    },
    // Branch B: Mobility
    {
      id: 'assault_cqb_stride',
      name: 'CQB Stride',
      branch: 'mobility',
      tier: 1,
      description: '+8% move speed while firing or reloading.',
      maxRank: 3,
      modifiers: [{ stat: 'aimMoveSpeed', valuePerRank: 0.08, isPercent: true }],
    },
    {
      id: 'assault_slide_kick',
      name: 'Combat Dash',
      branch: 'mobility',
      tier: 2,
      description: 'Dash cooldown reduced by 15%.',
      maxRank: 2,
      modifiers: [{ stat: 'dashCooldown', valuePerRank: -0.15, isPercent: true }],
    },
    // Branch C: Survival
    {
      id: 'assault_second_wind',
      name: 'Second Wind',
      branch: 'survival',
      tier: 1,
      description: '+15 max Health and +10 max Armor.',
      maxRank: 3,
      modifiers: [
        { stat: 'hp', valuePerRank: 15, isPercent: false },
        { stat: 'armor', valuePerRank: 10, isPercent: false },
      ],
    },
    {
      id: 'assault_reactive_barrier',
      name: 'Reactive Plating',
      branch: 'survival',
      tier: 2,
      description: 'Taking heavy damage grants 1.5s invulnerability (60s cd).',
      maxRank: 1,
      modifiers: [],
      perkEffect: 'emergency_invulnerability',
    },
  ],

  ghost: [
    // Branch A: Firepower
    {
      id: 'ghost_surgical',
      name: 'Surgical Precision',
      branch: 'firepower',
      tier: 1,
      description: '+25% headshot critical multiplier.',
      maxRank: 3,
      modifiers: [{ stat: 'headshotMultiplier', valuePerRank: 0.25, isPercent: false }],
    },
    {
      id: 'ghost_ambush',
      name: 'Shadow Ambush',
      branch: 'firepower',
      tier: 2,
      description: 'First shot after dashing is guaranteed critical hit.',
      maxRank: 1,
      modifiers: [],
      perkEffect: 'dash_guaranteed_crit',
    },
    // Branch B: Mobility
    {
      id: 'ghost_air_dash',
      name: 'Phase Slip',
      branch: 'mobility',
      tier: 1,
      description: 'Dash grants complete projectile phase-through.',
      maxRank: 2,
      modifiers: [{ stat: 'dashDistance', valuePerRank: 0.2, isPercent: true }],
      perkEffect: 'phase_dash',
    },
    {
      id: 'ghost_kill_reset',
      name: 'Chain Reaction',
      branch: 'mobility',
      tier: 2,
      description: 'Headshot kills immediately reset dash cooldown.',
      maxRank: 1,
      modifiers: [],
      perkEffect: 'kill_resets_dash',
    },
    // Branch C: Survival
    {
      id: 'ghost_evasion',
      name: 'Reflexive Blur',
      branch: 'survival',
      tier: 1,
      description: '10% passive chance to completely dodge incoming bullets.',
      maxRank: 3,
      modifiers: [{ stat: 'dodgeChance', valuePerRank: 0.1, isPercent: true }],
    },
  ],

  juggernaut: [
    {
      id: 'jug_heavy_plating',
      name: 'Composite Armor',
      branch: 'survival',
      tier: 1,
      description: '+30 Armor capacity and +15% damage mitigation.',
      maxRank: 3,
      modifiers: [
        { stat: 'armor', valuePerRank: 30, isPercent: false },
        { stat: 'damageMitigation', valuePerRank: 0.05, isPercent: true },
      ],
    },
    {
      id: 'jug_anchor',
      name: 'Inertial Anchor',
      branch: 'mobility',
      tier: 1,
      description: 'Completely immune to enemy knockback while grounded.',
      maxRank: 1,
      modifiers: [{ stat: 'knockbackResistance', valuePerRank: 1.0, isPercent: true }],
      perkEffect: 'knockback_immunity',
    },
    {
      id: 'jug_buckshot_fury',
      name: 'Point Blank Carnage',
      branch: 'firepower',
      tier: 2,
      description: 'Shotguns fire 2 additional pellets and gain +20% point-blank damage.',
      maxRank: 2,
      modifiers: [{ stat: 'shotgunPellets', valuePerRank: 2, isPercent: false }],
    },
  ],

  engineer: [
    {
      id: 'eng_drone_overclock',
      name: 'Sentry Overclock',
      branch: 'firepower',
      tier: 1,
      description: 'Companion drone fire rate and damage increased by 20%.',
      maxRank: 3,
      modifiers: [{ stat: 'companionDamage', valuePerRank: 0.2, isPercent: true }],
    },
    {
      id: 'eng_emp_dash',
      name: 'Disruption Field',
      branch: 'mobility',
      tier: 2,
      description: 'Dashing releases an EMP pulse that temporarily stuns enemy turrets and drones.',
      maxRank: 1,
      modifiers: [],
      perkEffect: 'emp_dash',
    },
    {
      id: 'eng_shield_regen',
      name: 'Capacitor Siphon',
      branch: 'survival',
      tier: 1,
      description: 'Killing mechanical enemies regenerates 20 Shield/Armor.',
      maxRank: 2,
      modifiers: [{ stat: 'shieldSiphon', valuePerRank: 20, isPercent: false }],
      perkEffect: 'mechanical_shield_siphon',
    },
  ],

  marksman: [
    {
      id: 'mark_deadeye',
      name: 'Dead Eye Stance',
      branch: 'firepower',
      tier: 1,
      description: 'Standing still for 0.5s increases weapon accuracy and crit chance by 25%.',
      maxRank: 3,
      modifiers: [{ stat: 'critChance', valuePerRank: 0.08, isPercent: true }],
      perkEffect: 'stillness_buff',
    },
    {
      id: 'mark_pierce',
      name: 'Hyper-Penetration',
      branch: 'firepower',
      tier: 2,
      description: 'Sniper and Railgun rounds pass through thin cover and up to 3 enemies.',
      maxRank: 2,
      modifiers: [{ stat: 'penetration', valuePerRank: 1.5, isPercent: false }],
    },
  ],

  demolitionist: [
    {
      id: 'demo_blast_radius',
      name: 'Concussive Shockwave',
      branch: 'firepower',
      tier: 1,
      description: '+25% explosion radius and +15% splash damage.',
      maxRank: 3,
      modifiers: [
        { stat: 'explosionRadius', valuePerRank: 0.25, isPercent: true },
        { stat: 'splashDamage', valuePerRank: 0.15, isPercent: true },
      ],
    },
    {
      id: 'demo_rocket_jump',
      name: 'Blast Propulsion',
      branch: 'mobility',
      tier: 2,
      description: 'Explosions underneath the operative launch them into high acrobatic jumps with zero self-damage.',
      maxRank: 1,
      modifiers: [],
      perkEffect: 'rocket_jump_safe',
    },
  ],
};
