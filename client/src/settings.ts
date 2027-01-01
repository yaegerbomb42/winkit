import { validBindings, type Bindings } from "./controls";

import type { Mode } from "@winkit/shared";

export type Preset = "low" | "medium" | "high";
export interface Settings {
  bindings: Bindings; leftHanded: boolean; soundCues: boolean;
  name: string; sensitivity: number; adsSensitivity: number; fov: number; invertY: boolean;
  toggleAds: boolean; toggleCrouch: boolean; preset: Preset | "auto"; adaptive: boolean; volume: number; /** Camera roll and bob, 0 to 1. Never moves the point of aim. */ motion: number; showFps: boolean;
  /** Voice chat: off, always open, or while the key is held. Off until asked for, because it needs the microphone. */ voice: "off" | "open" | "push"; voiceVolume: number;
  /** Radio chatter in the background, and the announcer. */ radio: boolean; announcer: boolean;
  /** The mark over every bot's head. */ botTags: boolean; /** Overdrive, dares and flying XP. */ energy: boolean; /** Eyes adapting to the light, sun glare and darker edges. */ lens: boolean; /** Text chat of the match. */ chat: boolean;
  /** The kind of match last chosen, and whether strangers and bots may fill up a team. */ mode: Mode; teamFill: boolean;
}
const DEFAULTS: Settings = {
  bindings: {}, leftHanded: false, soundCues: false,
  name: "", sensitivity: 1, adsSensitivity: 0.8, fov: 82, invertY: false,
  toggleAds: false, toggleCrouch: false, preset: "auto", adaptive: true, volume: 0.8, motion: 0.7, showFps: false, voice: "off", voiceVolume: 1, radio: true, announcer: true, botTags: true, energy: true, lens: true, chat: true, mode: "solo", teamFill: true,
};
const KEY = "winkit.settings";
function load(): Settings {
  try {
    const s = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>) };
    s.bindings = validBindings(s.bindings);
    return s;
  } catch { return { ...DEFAULTS }; }
}
export const settings = load();
export function saveSettings() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* Private browsing: keep them in memory. */ } }

export interface Quality { preset: Preset; pbr: boolean; shadowSize: number; playerShadows: boolean; antialias: boolean; maxPixelRatio: number; texture: number; particles: number; muzzleLight: boolean; anisotropy: number; /** Grass and rubble, 0 to 1. */ scenery: number }
export const QUALITY: Record<Preset, Quality> = {
  low: { preset: "low", pbr: false, shadowSize: 1024, playerShadows: false, antialias: false, maxPixelRatio: 0.8, texture: 512, particles: 160, muzzleLight: false, anisotropy: 1, scenery: 0 },
  medium: { preset: "medium", pbr: true, shadowSize: 2048, playerShadows: false, antialias: true, maxPixelRatio: 1.25, texture: 512, particles: 320, muzzleLight: true, anisotropy: 4, scenery: 0.45 },
  high: { preset: "high", pbr: true, shadowSize: 4096, playerShadows: true, antialias: true, maxPixelRatio: 2, texture: 1024, particles: 512, muzzleLight: true, anisotropy: 8, scenery: 1 },
};
export const isTouch = matchMedia("(pointer: coarse)").matches;
/** First guess from the hardware; the adaptive scaler takes it from there. */
export function pickPreset(renderer: string): Preset {
  if (settings.preset !== "auto") return settings.preset;
  if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) return "low";
  const cores = navigator.hardwareConcurrency || 4;
  if (isTouch) return cores >= 8 ? "medium" : "low";
  if (/nvidia|geforce|radeon (rx|pro)|apple m\d|apple gpu|arc/i.test(renderer)) return "high";
  return cores >= 4 ? "medium" : "low";
}
