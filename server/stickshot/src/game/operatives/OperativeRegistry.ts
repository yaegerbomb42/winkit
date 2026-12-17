// OperativeRegistry.ts — The 6 Playable Operative Classes and their stats
// Assault, Ghost, Juggernaut, Engineer, Marksman, Demolitionist

export interface OperativeStats {
  hp: number;
  armor: number;
  speed: number;
  jump: number;
  dashCooldown: number;
  headshotMultiplier: number;
  critChance: number;
  critDamage: number;
  recoilControl: number; // 1.0 = normal, 0.7 = 30% reduced recoil impulse
  explosiveResistance: number;
}

export interface OperativeDef {
  id: string;
  name: string;
  codename: string;
  tagline: string;
  description: string;
  startingWeapon: string;
  baseStats: OperativeStats;
  silhouette: {
    headExtra?: 'visor' | 'hood' | 'heavy_helm' | 'goggles' | 'cap' | 'gasmask';
    bodyExtra?: 'light_vest' | 'cloak' | 'heavy_plates' | 'tech_rig' | 'ammo_bandolier' | 'blast_suit';
    accentColor: string;
  };
}

export const OPERATIVES: Record<string, OperativeDef> = {
  assault: {
    id: 'assault',
    name: 'Vanguard Operative',
    codename: 'Assault',
    tagline: 'Frontline fire superiority & sustained recoil control',
    description: 'Trained for aggressive direct breaches. Faster reloads, balanced armor, and rapid combat recovery.',
    startingWeapon: 'rifle',
    baseStats: {
      hp: 100,
      armor: 25,
      speed: 1.0,
      jump: 1.0,
      dashCooldown: 1.0,
      headshotMultiplier: 2.0,
      critChance: 0.08,
      critDamage: 1.5,
      recoilControl: 0.85,
      explosiveResistance: 0.1,
    },
    silhouette: {
      headExtra: 'visor',
      bodyExtra: 'light_vest',
      accentColor: '#3a86ff',
    },
  },
  ghost: {
    id: 'ghost',
    name: 'Spectre Infiltrator',
    codename: 'Ghost',
    tagline: 'Hyper-mobility, extended air-dashing, and lethal backstabs',
    description: 'Lightweight assassin designed for speed. Evasive dashes, increased sprint velocity, and elevated critical hit damage.',
    startingWeapon: 'smg',
    baseStats: {
      hp: 80,
      armor: 0,
      speed: 1.25,
      jump: 1.15,
      dashCooldown: 0.65,
      headshotMultiplier: 2.2,
      critChance: 0.2,
      critDamage: 2.0,
      recoilControl: 1.0,
      explosiveResistance: 0.0,
    },
    silhouette: {
      headExtra: 'hood',
      bodyExtra: 'cloak',
      accentColor: '#00f5d4',
    },
  },
  juggernaut: {
    id: 'juggernaut',
    name: 'Ironclad Bulwark',
    codename: 'Juggernaut',
    tagline: 'Heavy ballistic plating, knockback negation, and close-quarters dominance',
    description: 'Walking fortress built to soak fire and breach fortified choke points with overwhelming shotgun power.',
    startingWeapon: 'shotgun',
    baseStats: {
      hp: 160,
      armor: 75,
      speed: 0.85,
      jump: 0.9,
      dashCooldown: 1.35,
      headshotMultiplier: 1.75,
      critChance: 0.05,
      critDamage: 1.4,
      recoilControl: 0.5,
      explosiveResistance: 0.4,
    },
    silhouette: {
      headExtra: 'heavy_helm',
      bodyExtra: 'heavy_plates',
      accentColor: '#ff006e',
    },
  },
  engineer: {
    id: 'engineer',
    name: 'Circuit Specialist',
    codename: 'Engineer',
    tagline: 'Automated defense grids, companion overclocks, and energy weaponry',
    description: 'Deploys combat sentries and buffs automated support drones to control the battlefield with autonomous firepower.',
    startingWeapon: 'smg',
    baseStats: {
      hp: 95,
      armor: 30,
      speed: 1.0,
      jump: 1.0,
      dashCooldown: 1.0,
      headshotMultiplier: 1.9,
      critChance: 0.1,
      critDamage: 1.5,
      recoilControl: 0.9,
      explosiveResistance: 0.2,
    },
    silhouette: {
      headExtra: 'goggles',
      bodyExtra: 'tech_rig',
      accentColor: '#ffd166',
    },
  },
  marksman: {
    id: 'marksman',
    name: 'Horizon Sniper',
    codename: 'Marksman',
    tagline: 'Extreme-range ballistics, piercing rounds, and devastating critical headshots',
    description: 'Patience and fatal precision. Excels at picking off high-threat targets from afar before they can alert the squad.',
    startingWeapon: 'rail',
    baseStats: {
      hp: 85,
      armor: 15,
      speed: 1.05,
      jump: 1.0,
      dashCooldown: 1.1,
      headshotMultiplier: 3.2,
      critChance: 0.25,
      critDamage: 2.2,
      recoilControl: 1.1,
      explosiveResistance: 0.05,
    },
    silhouette: {
      headExtra: 'cap',
      bodyExtra: 'ammo_bandolier',
      accentColor: '#7b2cbf',
    },
  },
  demolitionist: {
    id: 'demolitionist',
    name: 'Payload Breacher',
    codename: 'Demolitionist',
    tagline: 'Chain detonations, explosive bounce-jumps, and heavy ordnance',
    description: 'Unleashes massive AoE destruction. High resistance to own splash damage, bonus grenade capacity, and concussive blasts.',
    startingWeapon: 'grenade',
    baseStats: {
      hp: 110,
      armor: 40,
      speed: 0.95,
      jump: 1.05,
      dashCooldown: 1.15,
      headshotMultiplier: 1.8,
      critChance: 0.12,
      critDamage: 1.6,
      recoilControl: 0.7,
      explosiveResistance: 0.6,
    },
    silhouette: {
      headExtra: 'gasmask',
      bodyExtra: 'blast_suit',
      accentColor: '#ff5400',
    },
  },
};

/**
 * Resolve an operative id to its def, falling back to the assault
 * operative for unknown ids (e.g. a stale save). Never returns undefined.
 */
export function operativeDefFor(id: string): OperativeDef {
  return OPERATIVES[id] ?? OPERATIVES.assault ?? raiseMissingOperative(id);
}

function raiseMissingOperative(id: string): never {
  throw new Error(`[operatives] registry is missing the assault fallback (looked up ${JSON.stringify(id)})`);
}
