// WeaponTraits.ts — Randomized Roguelite Traits found on weapons during an Expedition
// Adds procedural depth and synergies (e.g. Volatile, Leeching, Ricochet, Phantom, Echo)

import type { Enemy } from "../types.ts";

export interface WeaponTraitDef {
  id: string;
  name: string;
  description: string;
  rarity: 'common' | 'rare' | 'epic' | 'legendary';
  onHit?: (hit: { x: number; y: number; damage: number; target: Enemy }) => void;
  onKill?: (kill: { x: number; y: number; target: Enemy }) => void;
  statMultipliers?: Record<string, number>;
}

export const WEAPON_TRAITS: Record<string, WeaponTraitDef> = {
  volatile: {
    id: 'volatile',
    name: 'Volatile Munitions',
    description: 'Every bullet detonates on impact into a mini-explosion dealing 35% splash damage.',
    rarity: 'rare',
  },
  leeching: {
    id: 'leeching',
    name: 'Nanite Siphon',
    description: 'Direct kills instantly restore 8 HP or 12 Armor.',
    rarity: 'rare',
  },
  ricochet: {
    id: 'ricochet',
    name: 'Kinetic Rebound',
    description: 'Bullets bounce off walls and floors once toward the nearest hostile.',
    rarity: 'epic',
  },
  echo: {
    id: 'echo',
    name: 'Echo Chamber',
    description: 'Every fourth shot automatically triggers a duplicate ghost bullet with zero ammo cost.',
    rarity: 'rare',
  },
  phantom: {
    id: 'phantom',
    name: 'Phase Projector',
    description: 'Projectiles ignore destructible scenery and thin cover barriers entirely.',
    rarity: 'epic',
  },
  executioner: {
    id: 'executioner',
    name: 'Executioner Protocol',
    description: 'Deals +100% damage to targets below 30% maximum health.',
    rarity: 'epic',
  },
  magnetic: {
    id: 'magnetic',
    name: 'Smart Guidance',
    description: 'Bullets gently curve in-flight toward enemy hitboxes.',
    rarity: 'legendary',
  },
  overclocked: {
    id: 'overclocked',
    name: 'Capacitor Overclock',
    description: '+30% fire rate and +20% damage, but +40% recoil impulse.',
    rarity: 'common',
    statMultipliers: {
      fireRate: 1.3,
      damage: 1.2,
      recoilImpulse: 1.4,
    },
  },
};
