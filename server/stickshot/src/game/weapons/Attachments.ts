// Attachments.ts — 32 Modular Attachments for StickShot: Fracture Protocol
// Slots: optic, barrel, magazine, underbarrel, stock, ammo

export type AttachmentSlot = 'optic' | 'barrel' | 'magazine' | 'underbarrel' | 'stock' | 'ammo';

export interface AttachmentDef {
  id: string;
  name: string;
  slot: AttachmentSlot;
  description: string;
  modifiers: {
    stat: string;
    value: number;
    isPercent: boolean;
  }[];
  compatibleCategories?: string[];
}

export const ATTACHMENTS: Record<string, AttachmentDef> = {
  // ==================== 1. OPTICS (6 Attachments) ====================
  red_dot: {
    id: 'red_dot',
    name: 'Reflex Red Dot',
    slot: 'optic',
    description: '+15% faster aiming alignment and -20% weapon spread.',
    modifiers: [{ stat: 'spread', value: -0.2, isPercent: true }],
  },
  acog_scope: {
    id: 'acog_scope',
    name: 'ACOG 4x Combat Scope',
    slot: 'optic',
    description: '+35% headshot critical multiplier, but slightly increases weapon sway while sprinting.',
    modifiers: [{ stat: 'headshotMultiplier', value: 0.35, isPercent: false }],
  },
  thermal_optic: {
    id: 'thermal_optic',
    name: 'Thermal Threat Identifier',
    slot: 'optic',
    description: 'Highlights enemies through smoke and reveals cloaked or stealth assassin units.',
    modifiers: [{ stat: 'critChance', value: 0.08, isPercent: true }],
  },
  holographic_sight: {
    id: 'holographic_sight',
    name: 'EOTech Holographic Sight',
    slot: 'optic',
    description: 'Wide sight window granting +10% critical hit chance on moving targets.',
    modifiers: [{ stat: 'critChance', value: 0.1, isPercent: true }],
  },
  sniper_8x_scope: {
    id: 'sniper_8x_scope',
    name: 'Vortex 8x Variable Scope',
    slot: 'optic',
    description: '+60% headshot multiplier at extreme ranges, but narrows peripheral field of view.',
    modifiers: [{ stat: 'headshotMultiplier', value: 0.6, isPercent: false }],
  },
  smart_tracker: {
    id: 'smart_tracker',
    name: 'HELIX Cyber-Targeter',
    slot: 'optic',
    description: 'Autonomous reticle computer that paints target weakpoints and tracks enemy trajectory.',
    modifiers: [{ stat: 'spread', value: -0.4, isPercent: true }],
  },

  // ==================== 2. BARREL (6 Attachments) ====================
  suppressor: {
    id: 'suppressor',
    name: 'Tactical Whispers Suppressor',
    slot: 'barrel',
    description: 'Eliminates gunfire alert radius. -30% recoil impulse.',
    modifiers: [
      { stat: 'recoilImpulse', value: -0.3, isPercent: true },
      { stat: 'damage', value: -0.05, isPercent: true },
    ],
  },
  heavy_compensator: {
    id: 'heavy_compensator',
    name: 'Vented Muzzle Brake',
    slot: 'barrel',
    description: '-45% vertical muzzle rise and tighter projectile spread.',
    modifiers: [
      { stat: 'recoilImpulse', value: -0.2, isPercent: true },
      { stat: 'spread', value: -0.25, isPercent: true },
    ],
  },
  extended_barrel: {
    id: 'extended_barrel',
    name: 'Longshot Rifled Barrel',
    slot: 'barrel',
    description: '+25% bullet velocity and +15% effective damage range.',
    modifiers: [
      { stat: 'projectileSpeed', value: 0.25, isPercent: true },
      { stat: 'damage', value: 0.1, isPercent: true },
    ],
  },
  flash_hider: {
    id: 'flash_hider',
    name: 'Pronged Flash Hider',
    slot: 'barrel',
    description: 'Masks muzzle flash, improving visibility during automatic fire in dark environments.',
    modifiers: [{ stat: 'spread', value: -0.15, isPercent: true }],
  },
  heavy_choke: {
    id: 'heavy_choke',
    name: 'Duckbill Shotgun Choke',
    slot: 'barrel',
    description: 'Flattens buckshot spread into a tight horizontal slicing plane.',
    modifiers: [
      { stat: 'damage', value: 0.15, isPercent: true },
      { stat: 'spread', value: -0.3, isPercent: true },
    ],
  },
  plasma_nozzle: {
    id: 'plasma_nozzle',
    name: 'Magnetic Venting Nozzle',
    slot: 'barrel',
    description: 'Increases energy projectile velocity and grants +20% fire burn damage.',
    modifiers: [
      { stat: 'projectileSpeed', value: 0.3, isPercent: true },
      { stat: 'damage', value: 0.12, isPercent: true },
    ],
  },

  // ==================== 3. MAGAZINE (5 Attachments) ====================
  extended_mag: {
    id: 'extended_mag',
    name: 'Drum Extended Magazine',
    slot: 'magazine',
    description: '+50% magazine capacity, +10% reload time.',
    modifiers: [
      { stat: 'magazineSize', value: 0.5, isPercent: true },
      { stat: 'reloadTime', value: 0.1, isPercent: true },
    ],
  },
  quick_mag: {
    id: 'quick_mag',
    name: 'Flared Magwell & Fast Mag',
    slot: 'magazine',
    description: '-35% reload duration for rapid weapon cycling.',
    modifiers: [{ stat: 'reloadTime', value: -0.35, isPercent: true }],
  },
  dual_taped_mags: {
    id: 'dual_taped_mags',
    name: 'Coupled Jungle Mags',
    slot: 'magazine',
    description: 'Every alternating reload is near-instantaneous (0.3s).',
    modifiers: [{ stat: 'reloadTime', value: -0.25, isPercent: true }],
  },
  heavy_drum: {
    id: 'heavy_drum',
    name: 'Titan 100-Round Drum',
    slot: 'magazine',
    description: '+100% magazine capacity, but -8% movement speed while held.',
    modifiers: [
      { stat: 'magazineSize', value: 1.0, isPercent: true },
      { stat: 'reloadTime', value: 0.25, isPercent: true },
    ],
  },
  overcharged_cell: {
    id: 'overcharged_cell',
    name: 'Lithium Overdrive Cell',
    slot: 'magazine',
    description: 'Energy weapons gain +20% fire rate and +15% battery capacity.',
    modifiers: [
      { stat: 'fireRate', value: 0.2, isPercent: true },
      { stat: 'magazineSize', value: 0.15, isPercent: true },
    ],
  },

  // ==================== 4. UNDERBARREL (5 Attachments) ====================
  laser_pointer: {
    id: 'laser_pointer',
    name: 'Visible Green Laser',
    slot: 'underbarrel',
    description: 'Emits a targeting laser beam. +20% hip-fire accuracy.',
    modifiers: [{ stat: 'spread', value: -0.2, isPercent: true }],
  },
  angled_grip: {
    id: 'angled_grip',
    name: 'Ergonomic Angled Foregrip',
    slot: 'underbarrel',
    description: '+15% movement speed while firing.',
    modifiers: [{ stat: 'speed', value: 0.08, isPercent: true }],
  },
  vertical_stubby: {
    id: 'vertical_stubby',
    name: 'Stubby CQB Grip',
    slot: 'underbarrel',
    description: '-30% recoil impulse and faster weapon swap time.',
    modifiers: [{ stat: 'recoilImpulse', value: -0.3, isPercent: true }],
  },
  bipod_stabilizer: {
    id: 'bipod_stabilizer',
    name: 'Precision Heavy Bipod',
    slot: 'underbarrel',
    description: 'Crouching eliminates 80% of weapon recoil and spreads zero drift.',
    modifiers: [{ stat: 'recoilImpulse', value: -0.4, isPercent: true }],
  },
  underbarrel_shotgun: {
    id: 'underbarrel_shotgun',
    name: 'Masterkey Auxiliary Breacher',
    slot: 'underbarrel',
    description: 'Grants secondary close-range blast on weapon melee strike.',
    modifiers: [{ stat: 'damage', value: 0.15, isPercent: true }],
  },

  // ==================== 5. STOCK (5 Attachments) ====================
  tactical_stock: {
    id: 'tactical_stock',
    name: 'Polymer Skeleton Stock',
    slot: 'stock',
    description: '+12% aim walking speed and -15% weapon swap delay.',
    modifiers: [{ stat: 'speed', value: 0.1, isPercent: true }],
  },
  heavy_recoil_pad: {
    id: 'heavy_recoil_pad',
    name: 'Rubberized Cheek Pad',
    slot: 'stock',
    description: '-35% kickback impulse from heavy rifles and shotguns.',
    modifiers: [{ stat: 'recoilImpulse', value: -0.35, isPercent: true }],
  },
  no_stock_sawed: {
    id: 'no_stock_sawed',
    name: 'Sawed-Off Stockless Grip',
    slot: 'stock',
    description: '+20% sprint speed and +25% recoil launch impulse for rocket-jumps.',
    modifiers: [
      { stat: 'speed', value: 0.15, isPercent: true },
      { stat: 'recoilImpulse', value: 0.25, isPercent: true },
    ],
  },
  marksman_precision_stock: {
    id: 'marksman_precision_stock',
    name: 'Adjustable Match Stock',
    slot: 'stock',
    description: '+20% critical headshot damage and reduced crosshair bloom.',
    modifiers: [{ stat: 'headshotMultiplier', value: 0.2, isPercent: false }],
  },
  gyro_stabilizer: {
    id: 'gyro_stabilizer',
    name: 'Internal Gyro Compensator',
    slot: 'stock',
    description: 'Maintains perfect horizontal stability while falling or air-dashing.',
    modifiers: [{ stat: 'spread', value: -0.3, isPercent: true }],
  },

  // ==================== 6. AMMUNITION MODIFIERS (5 Attachments) ====================
  armor_piercing_rounds: {
    id: 'armor_piercing_rounds',
    name: 'Tungsten AP Ammunition',
    slot: 'ammo',
    description: 'Ignores 50% of enemy armor and penetrates 1 additional body.',
    modifiers: [{ stat: 'penetration', value: 1, isPercent: false }],
  },
  hollow_point_rounds: {
    id: 'hollow_point_rounds',
    name: 'Expanding Hollow Points',
    slot: 'ammo',
    description: '+25% damage against unarmored targets, but reduced effectiveness vs mechs.',
    modifiers: [{ stat: 'damage', value: 0.25, isPercent: true }],
  },
  incendiary_rounds: {
    id: 'incendiary_rounds',
    name: 'Dragonfire Incendiary Tracer',
    slot: 'ammo',
    description: 'Ignites targets on impact, dealing 20% weapon damage as fire over 2 seconds.',
    modifiers: [{ stat: 'fireBurn', value: 0.2, isPercent: true }],
  },
  cryo_slugs: {
    id: 'cryo_slugs',
    name: 'Sub-Zero Cryo Cartridges',
    slot: 'ammo',
    description: 'Inflicts 40% movement chill slow on hit for 2.5 seconds.',
    modifiers: [{ stat: 'chillSlow', value: 0.4, isPercent: true }],
  },
  ricochet_alloy: {
    id: 'ricochet_alloy',
    name: 'Hardened Depleted Beryllium',
    slot: 'ammo',
    description: 'Projectiles ricochet off floors and walls twice without losing velocity.',
    modifiers: [{ stat: 'bounce', value: 2, isPercent: false }],
  },
};
