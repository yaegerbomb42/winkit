// CompanionRegistry.ts — 8 Automated Companion Drones with Unique Roles & Upgrades
// Combat, Shield, Recon, Medic, Hunter, Explosive, Turret, Hacking

export interface CompanionDef {
  id: string;
  name: string;
  role: 'combat' | 'shield' | 'recon' | 'medic' | 'hunter' | 'explosive' | 'turret' | 'hacking';
  hp: number;
  cooldown: number;
  description: string;
  ability: string;
  silhouette: {
    w: number;
    h: number;
    chassisStyle: string;
    lightColor: string;
  };
  upgradeBranches: {
    name: string;
    description: string;
    statBonus: Record<string, number>;
  }[];
}

export const COMPANIONS: Record<string, CompanionDef> = {
  combat_drone: {
    id: 'combat_drone',
    name: 'Striker Mk-I Combat Drone',
    role: 'combat',
    hp: 80,
    cooldown: 0.8,
    description: 'Hovers over the operative and fires automated burst rounds at the closest hostile target.',
    ability: 'Rotary Pulse Fire',
    silhouette: { w: 16, h: 12, chassisStyle: 'sleek_rotor', lightColor: '#ff0054' },
    upgradeBranches: [
      { name: 'Twin Accelerators', description: '+35% firing rate', statBonus: { fireRate: 0.35 } },
      { name: 'Depleted Sabot', description: '+25% bullet damage and light armor pierce', statBonus: { damage: 0.25 } },
    ],
  },
  shield_drone: {
    id: 'shield_drone',
    name: 'Aegis Deflector Drone',
    role: 'shield',
    hp: 120,
    cooldown: 6.0,
    description: 'Projects an energy deflector arc that absorbs and disintegrates incoming enemy projectiles.',
    ability: 'Kinetic Projectile Intercept',
    silhouette: { w: 18, h: 14, chassisStyle: 'dome_emitter', lightColor: '#00f5d4' },
    upgradeBranches: [
      { name: 'Reinforced Capacitors', description: '+50 shield capacity', statBonus: { shieldMax: 50 } },
      { name: 'Reflective Polarization', description: '25% chance to reflect enemy bullets back at origin', statBonus: { reflectChance: 0.25 } },
    ],
  },
  recon_drone: {
    id: 'recon_drone',
    name: 'Overwatch Scanner Drone',
    role: 'recon',
    hp: 60,
    cooldown: 8.0,
    description: 'Scans sector geometry, paints enemy weak points for +20% crit damage, and reveals hidden rooms.',
    ability: 'Thermal Weakpoint Tagging',
    silhouette: { w: 14, h: 10, chassisStyle: 'sensor_dish', lightColor: '#7b2cbf' },
    upgradeBranches: [
      { name: 'Seismic Penetration', description: 'Highlights all traps and treasure caches through walls', statBonus: { scanRadius: 0.5 } },
      { name: 'Target Paint Relay', description: '+15% player critical multiplier on scanned targets', statBonus: { critBonus: 0.15 } },
    ],
  },
  medic_drone: {
    id: 'medic_drone',
    name: 'Nanite Bio-Resuscitator',
    role: 'medic',
    hp: 75,
    cooldown: 12.0,
    description: 'Periodically injects coagulant nanites into the operative, restoring 20 HP when health dips low.',
    ability: 'Emergency Nanite Siphon',
    silhouette: { w: 16, h: 12, chassisStyle: 'cross_chassis', lightColor: '#2a9d8f' },
    upgradeBranches: [
      { name: 'Rapid Synthesis', description: '-30% healing cooldown timer', statBonus: { cdReduction: 0.3 } },
      { name: 'Adrenaline Buffer', description: 'Heals grant 2 seconds of +25% sprint speed', statBonus: { speedBuff: 0.25 } },
    ],
  },
  hunter_drone: {
    id: 'hunter_drone',
    name: 'Seeker Assassin Drone',
    role: 'hunter',
    hp: 70,
    cooldown: 2.0,
    description: 'Relentlessly pursues high-value targets (snipers and commanders), disabling them with taser darts.',
    ability: 'Priority Target Suppression',
    silhouette: { w: 15, h: 12, chassisStyle: 'needle_frame', lightColor: '#ff5400' },
    upgradeBranches: [
      { name: 'Stun Dart Overload', description: 'Taser darts stun biological hostiles for 1.5s', statBonus: { stunTime: 1.5 } },
      { name: 'Predator Engine', description: '+40% drone flight velocity', statBonus: { speed: 0.4 } },
    ],
  },
  explosive_drone: {
    id: 'explosive_drone',
    name: 'Kamikaze Sapper Drone',
    role: 'explosive',
    hp: 50,
    cooldown: 15.0,
    description: 'Charges into dense enemy clusters and detonates a shaped thermite charge, then reconstructs.',
    ability: 'Controlled Self-Destruct',
    silhouette: { w: 14, h: 14, chassisStyle: 'spherical_bomb', lightColor: '#d62828' },
    upgradeBranches: [
      { name: 'Shaped Charge', description: '+50% explosion blast radius', statBonus: { blastRadius: 0.5 } },
      { name: 'Rapid Reassembly', description: 'Reconstructs 5 seconds faster after detonation', statBonus: { respawnSpeed: 0.35 } },
    ],
  },
  turret_drone: {
    id: 'turret_drone',
    name: 'Deployable Sentry Rig',
    role: 'turret',
    hp: 90,
    cooldown: 10.0,
    description: 'Anchors to nearby floor or ceiling platforms to establish an automated choke point suppression field.',
    ability: 'Stationary Sentry Deployment',
    silhouette: { w: 18, h: 16, chassisStyle: 'tripod_dock', lightColor: '#f77f00' },
    upgradeBranches: [
      { name: 'Armor Plating', description: '+60 turret rigid armor capacity', statBonus: { armor: 60 } },
      { name: 'Armor-Piercing Sabot', description: 'Turret bullets pierce through 1 enemy body', statBonus: { pierce: 1 } },
    ],
  },
  hacking_drone: {
    id: 'hacking_drone',
    name: 'Cyber Decryption Sprite',
    role: 'hacking',
    hp: 65,
    cooldown: 14.0,
    description: 'Remotely overrides enemy automated turrets and unlocks electronic security doors and puzzle gates.',
    ability: 'Electronic System Hijack',
    silhouette: { w: 14, h: 12, chassisStyle: 'holo_matrix', lightColor: '#4cc9f0' },
    upgradeBranches: [
      { name: 'Signal Range', description: 'Doubles remote hacking interact distance', statBonus: { range: 1.0 } },
      { name: 'Firewall Overload', description: 'Hacked turrets fire with +40% fire rate', statBonus: { hackOverclock: 0.4 } },
    ],
  },
};

/**
 * Resolve a companion id to its def, falling back to the combat drone
 * for unknown ids (e.g. a stale save). Never returns undefined.
 */
export function companionDefFor(id: string): CompanionDef {
  return COMPANIONS[id] ?? COMPANIONS.combat_drone ?? raiseMissingCompanion(id);
}

function raiseMissingCompanion(id: string): never {
  throw new Error(`[companions] registry is missing the combat_drone fallback (looked up ${JSON.stringify(id)})`);
}
