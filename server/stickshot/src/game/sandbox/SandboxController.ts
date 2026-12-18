// SandboxController.ts — Interactive Developer & Training Sandbox Environment
// Allows spawning any enemy archetype, testing weapons/explosives, toggling infinite ammo/godmode, and physics tuning.

import { WEAPON_REGISTRY, type WeaponDef } from "../weapons/WeaponRegistry.ts";
import { ENEMY_REGISTRY, type EnemyDef } from "../enemies/EnemyRegistry.ts";
import { BOSS_ROSTER } from "../bosses/BossRoster.ts";

export interface SandboxToggles {
  godMode: boolean;
  infiniteAmmo: boolean;
  zeroRecoil: boolean;
  slowMotion: boolean;
  gravityScale: number;
}

export class SandboxController {
  public toggles: SandboxToggles;
  public spawnedEntities: { kind: string; x: number; y: number }[] = [];

  constructor() {
    this.toggles = {
      godMode: false,
      infiniteAmmo: false,
      zeroRecoil: false,
      slowMotion: false,
      gravityScale: 1.0,
    };
  }

  spawnEnemy(kind: string, x: number, y: number): boolean {
    if (!ENEMY_REGISTRY[kind] && !BOSS_ROSTER[kind]) return false;
    this.spawnedEntities.push({ kind, x, y });
    return true;
  }

  clearEntities(): void {
    this.spawnedEntities = [];
  }

  setToggle<K extends keyof SandboxToggles>(key: K, value: SandboxToggles[K]): void {
    this.toggles[key] = value;
  }

  getAvailableSpawns(): { enemies: string[]; bosses: string[]; weapons: string[] } {
    return {
      enemies: Object.keys(ENEMY_REGISTRY),
      bosses: Object.keys(BOSS_ROSTER),
      weapons: Object.keys(WEAPON_REGISTRY),
    };
  }
}
