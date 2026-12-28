import { clamp } from "./math";

/** Who hears whom, and how loudly. The audio itself goes straight between browsers (client/src/voice.ts, docs/VOICE.md). */
export interface VoicePeer { id: number; alive: boolean; team: number; x: number; y: number; z: number; blocked?: ReadonlySet<number> }
export type VoiceChannel = "proximity" | "radio";
export const VOICE = { fullVolume: 3, maxDistance: 25, wallGain: 0.3 } as const;

/** Gain 0..1 with which `listener` hears `speaker`.  */
export function voiceGain(speaker: VoicePeer, listener: VoicePeer, channel: VoiceChannel, wallBetween: boolean): number {
  if (speaker.id === listener.id || listener.blocked?.has(speaker.id)) return 0;
  if (!speaker.alive && listener.alive) return 0;
  if (!speaker.alive !== !listener.alive) return 0;
  if (channel === "radio") return speaker.team !== 0 && speaker.team === listener.team ? 1 : 0;
  const d = Math.hypot(speaker.x - listener.x, speaker.y - listener.y, speaker.z - listener.z);
  const g = clamp(1 - (d - VOICE.fullVolume) / (VOICE.maxDistance - VOICE.fullVolume), 0, 1);
  return g * g * (wallBetween ? VOICE.wallGain : 1);
}
