// AdditionalModes.ts — Endless Survival, 30 Tactical Challenges & Training Sandbox
// Endless: escalating enemy waves with periodic supply drops
// Challenges: 30 curated gameplay trials with custom constraints and medal scoring

import type { WeaponId } from "../types.ts";

export interface ChallengeDef {
  id: string;
  name: string;
  description: string;
  modifier: string;
  parTime: number;
  forcedWeapon?: string;
  medalRequirements: {
    bronze: number;
    silver: number;
    gold: number;
  };
}

export const CHALLENGES: Record<string, ChallengeDef> = {
  headshots_only: {
    id: "headshots_only",
    name: "Marksman Doctrine",
    description: "Enemies take zero damage from body shots. Only direct headshots register.",
    modifier: "headshots_only",
    parTime: 45,
    forcedWeapon: "rifle",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  one_bullet: {
    id: "one_bullet",
    name: "One in the Chamber",
    description: "Carry only 1 bullet in the magazine. Lethal hits refund 1 bullet; misses leave you unarmed.",
    modifier: "one_bullet",
    parTime: 50,
    forcedWeapon: "rail",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  shotgun_only: {
    id: "shotgun_only",
    name: "Trench Sweeper",
    description: "Double-barrel shotgun only with +100% recoil impulse. Use gunfire recoil to cross death pits.",
    modifier: "shotgun_only",
    parTime: 40,
    forcedWeapon: "shotgun",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  flawless: {
    id: "flawless",
    name: "Glass Operative",
    description: "Operative has only 1 HP. Any single hit, graze, or hazard contact is fatal.",
    modifier: "flawless",
    parTime: 60,
    forcedWeapon: "smg",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  explosives_only: {
    id: "explosives_only",
    name: "Pyrotechnic Hazard",
    description: "Grenade launcher only with +50% blast radius. Beware ricocheting shrapnel in enclosed spaces.",
    modifier: "explosives_only",
    parTime: 55,
    forcedWeapon: "grenade",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  max_recoil: {
    id: "max_recoil",
    name: "Heavy Inertia",
    description: "Recoil impulse increased by 250%. Every trigger pull launches the operative across the room.",
    modifier: "max_recoil",
    parTime: 45,
    forcedWeapon: "rail",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  no_jumping: {
    id: "no_jumping",
    name: "Grounded Protocol",
    description: "Jump mechanisms disabled. Rely entirely on ramps, air-dashes, and elevator platforms.",
    modifier: "no_jumping",
    parTime: 60,
    forcedWeapon: "rifle",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  speedrun_rush: {
    id: "speedrun_rush",
    name: "Hyper-Adrenaline Sprint",
    description: "Clear the entire sector within 30 seconds. Every kill grants +2 seconds bonus time.",
    modifier: "speedrun_rush",
    parTime: 30,
    forcedWeapon: "machine_pistol",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  gravity_shift: {
    id: "gravity_shift",
    name: "Zero-G Inversion",
    description: "Gravity is inverted every 8 seconds. Adapt your firing angles and ledge grab timing.",
    modifier: "gravity_shift",
    parTime: 55,
    forcedWeapon: "laser_carbine",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  invisible_threats: {
    id: "invisible_threats",
    name: "Thermal Blindspot",
    description: "All enemies are cloaked. Watch for floor dust ripples, muzzle flashes, and laser sights.",
    modifier: "invisible_threats",
    parTime: 65,
    forcedWeapon: "suppressed_carbine",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  endless_snipers: {
    id: "endless_snipers",
    name: "Crosshair Valley",
    description: "Sector is populated entirely by laser-locked sniper teams on elevated platforms.",
    modifier: "endless_snipers",
    parTime: 50,
    forcedWeapon: "marksman_dmr",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  no_reloading: {
    id: "no_reloading",
    name: "Bottomless Drum",
    description: "Continuous magazine without reloads, but weapons overheat if fired for >3 seconds straight.",
    modifier: "no_reloading",
    parTime: 45,
    forcedWeapon: "heavy_mg",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  melee_only: {
    id: "melee_only",
    name: "Tactical Bayonet",
    description: "Firearms disabled. Defeat all hostiles using slide kicks and recoil dash stomps.",
    modifier: "melee_only",
    parTime: 50,
    forcedWeapon: "rifle",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  bouncing_carnage: {
    id: "bouncing_carnage",
    name: "Sawblade Pinball",
    description: "Sawblade disc launcher only. Every projectile bounces 5 times off walls.",
    modifier: "bouncing_carnage",
    parTime: 40,
    forcedWeapon: "ricochet_disc",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  shield_wall_siege: {
    id: "shield_wall_siege",
    name: "Phalanx Breaker",
    description: "All enemies carry frontal ballistic riot shields. Flank or use penetrator rounds.",
    modifier: "shield_wall_siege",
    parTime: 55,
    forcedWeapon: "slug_cannon",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  drone_infestation: {
    id: "drone_infestation",
    name: "Hive Overload",
    description: "30 aerial drones swarm the ceiling. Clear them before they deploy carpet bombs.",
    modifier: "drone_infestation",
    parTime: 45,
    forcedWeapon: "arc_cannon",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  sub_zero_freeze: {
    id: "sub_zero_freeze",
    name: "Cryo Lockdown",
    description: "Floor is slick permafrost. Sliding has zero friction and enemies fire freezing darts.",
    modifier: "sub_zero_freeze",
    parTime: 50,
    forcedWeapon: "cryo_projector",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  heavy_armor_duel: {
    id: "heavy_armor_duel",
    name: "Titan Clash",
    description: "Only heavily armored brutes and mechs. Standard small arms deal minimal damage.",
    modifier: "heavy_armor_duel",
    parTime: 70,
    forcedWeapon: "heavy_anti_materiel",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  cluster_madness: {
    id: "cluster_madness",
    name: "Mortar Rain",
    description: "Mortar shells rain continuously from the ceiling. Keep moving across catwalks.",
    modifier: "cluster_madness",
    parTime: 45,
    forcedWeapon: "cluster_mortar",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  stealth_infiltrate: {
    id: "stealth_infiltrate",
    name: "Ghost Execution",
    description: "Complete the level without alerting a single enemy guard or setting off cameras.",
    modifier: "stealth_infiltrate",
    parTime: 60,
    forcedWeapon: "silent_assassin",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  airborne_ace: {
    id: "airborne_ace",
    name: "Floor is Lava",
    description: "Touching the floor causes continuous damage. Maintain flight via recoil propulsion.",
    modifier: "airborne_ace",
    parTime: 50,
    forcedWeapon: "double_barrel",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  dual_wield_rapid: {
    id: "dual_wield_rapid",
    name: "Bullet Storm",
    description: "Fire rate doubled across all weapons. Recoil pushback is amplified.",
    modifier: "dual_wield_rapid",
    parTime: 35,
    forcedWeapon: "p90_pdq",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  chain_lightning: {
    id: "chain_lightning",
    name: "Tesla Overcharge",
    description: "All bullets arc electrical lightning to up to 4 nearby hostiles.",
    modifier: "chain_lightning",
    parTime: 45,
    forcedWeapon: "arc_cannon",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  singularity_pull: {
    id: "singularity_pull",
    name: "Vortex Hazard",
    description: "Miniature black holes appear periodically, pulling player and bullets inward.",
    modifier: "singularity_pull",
    parTime: 55,
    forcedWeapon: "black_hole_cannon",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  laser_labyrinth: {
    id: "laser_labyrinth",
    name: "Grid Traversal",
    description: "Navigate dense moving laser security grids that trigger instant automated sentries.",
    modifier: "laser_labyrinth",
    parTime: 65,
    forcedWeapon: "burst_rifle",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  rapid_dash_frenzy: {
    id: "rapid_dash_frenzy",
    name: "Blink Striker",
    description: "Dash cooldown is 0.1s. Warp constantly between platforms and behind enemy lines.",
    modifier: "rapid_dash_frenzy",
    parTime: 35,
    forcedWeapon: "smg",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  precision_headshot_rush: {
    id: "precision_headshot_rush",
    name: "Executioner Gauntlet",
    description: "Score 15 headshots in under 45 seconds to open the blast gate.",
    modifier: "precision_headshot_rush",
    parTime: 45,
    forcedWeapon: "marksman_dmr",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  armored_convoy: {
    id: "armored_convoy",
    name: "Rail Ambush",
    description: "High-speed rail cars passing by. Jump between moving trains while under fire.",
    modifier: "armored_convoy",
    parTime: 50,
    forcedWeapon: "commando_assault",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  toxic_tunnels: {
    id: "toxic_tunnels",
    name: "Hazmat Protocol",
    description: "Toxic gas fills the lower half of the chamber. Stay on high catwalks.",
    modifier: "toxic_tunnels",
    parTime: 55,
    forcedWeapon: "flamethrower",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
  final_simulation: {
    id: "final_simulation",
    name: "Grandmaster Trial",
    description: "Face 3 waves of randomized boss encounters with only 1 medkit.",
    modifier: "final_simulation",
    parTime: 90,
    forcedWeapon: "helix_enforcer",
    medalRequirements: { bronze: 500, silver: 1200, gold: 2200 },
  },
};

export class SurvivalEngine {
  public currentWave: number = 0;
  public waveTimer: number = 0;
  public totalKills: number = 0;
  public score: number = 0;
  public activeEnemiesCount: number = 0;

  start(): void {
    this.currentWave = 1;
    this.waveTimer = 30.0;
    this.totalKills = 0;
    this.score = 0;
  }

  getWaveEnemies(): { kind: string; count: number }[] {
    const w = this.currentWave;
    return [
      { kind: "walker", count: 3 + Math.floor(w * 1.5) },
      { kind: "shooter", count: 1 + Math.floor(w * 0.8) },
      { kind: "jumper", count: Math.floor(w * 0.5) },
      { kind: "brute", count: w >= 3 ? Math.floor(w * 0.3) : 0 },
      { kind: "drone", count: w >= 4 ? Math.floor(w * 0.4) : 0 },
      { kind: "sniper", count: w >= 5 ? 1 : 0 },
      { kind: "shield", count: w >= 6 ? Math.floor(w * 0.25) : 0 },
      { kind: "gunner", count: w >= 8 ? 1 : 0 },
    ];
  }

  advanceWave(): { wave: number; supplyDrop: boolean } {
    this.currentWave += 1;
    this.waveTimer = 35.0;
    const supplyDrop = this.currentWave % 3 === 0;
    return { wave: this.currentWave, supplyDrop };
  }
}
