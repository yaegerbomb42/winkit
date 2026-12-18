// GameConfigManager.ts — Complete In-Game Settings, Accessibility, Keybindings & Graphic Toggles
// Manages master audio levels, screen shake, damage numbers, blood decals, and custom control mappings.

import { loadSave, writeSave, type SaveDataV3 } from "../save.ts";

export interface GameSettings {
  masterVolume: number; // 0.0 to 1.0
  sfxVolume: number;
  musicVolume: number;
  screenShake: boolean;
  damageNumbers: boolean;
  bloodDecals: boolean;
  reducedMotion: boolean;
  keybindings: Record<string, string>; // action -> keycode
}

export const DEFAULT_SETTINGS: GameSettings = {
  masterVolume: 1.0,
  sfxVolume: 1.0,
  musicVolume: 0.8,
  screenShake: true,
  damageNumbers: true,
  bloodDecals: true,
  reducedMotion: false,
  keybindings: {
    moveLeft: "KeyA",
    moveRight: "KeyD",
    jump: "KeyW",
    dash: "ShiftLeft",
    fire: "MouseLeft",
    cycleWeapon: "KeyQ",
  },
};

export class GameConfigManager {
  private static settings: GameSettings = { ...DEFAULT_SETTINGS };

  static load(): GameSettings {
    const save = loadSave();
    if (save.settings) {
      this.settings = { ...DEFAULT_SETTINGS, ...save.settings };
    }
    return { ...this.settings };
  }

  static update<K extends keyof GameSettings>(key: K, value: GameSettings[K]): void {
    this.settings[key] = value;
    const save = loadSave();
    save.settings = { ...(save.settings || DEFAULT_SETTINGS), [key]: value };
    writeSave(save);
  }

  static get<K extends keyof GameSettings>(key: K): GameSettings[K] {
    return this.settings[key];
  }

  static rebindKey(action: string, code: string): void {
    this.settings.keybindings[action] = code;
    this.update("keybindings", this.settings.keybindings);
  }
}
