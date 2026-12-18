// LoreAudioNarrator.ts — Audio Cues, Intercepted HELIX Transmissions & Lore Terminal Audio
// Drives atmospheric Web Audio synthesis for environmental alarms, radio chatter, and biome tone tracks.

import { EventBus } from "../core/EventBus.ts";

export interface TransmissionDef {
  id: string;
  speaker: string;
  title: string;
  transcript: string;
  region: string;
}

export const HELIX_TRANSMISSIONS: Record<string, TransmissionDef> = {
  blackout_order: {
    id: "blackout_order",
    speaker: "HELIX Central Command",
    title: "Directive 404: Total Blackout",
    transcript: "All sectors confirm severed grid connections. Contain any civilian remnants attempting extraction.",
    region: "City Outskirts",
  },
  glacier_breach: {
    id: "glacier_breach",
    speaker: "Overseer Vane",
    title: "Cryo Vault Warning",
    transcript: "Specimen 7 is active. The operative has breached lower tier barricades. Deploy suppression sentries immediately.",
    region: "Frozen Front",
  },
  core_collapse: {
    id: "core_collapse",
    speaker: "Chief Engineer Thorne",
    title: "Dimensional Core Alert",
    transcript: "Fracture resonance exceeds safety tolerances by 400%. The singularity cannot be contained.",
    region: "Fracture Protocol Core",
  },
};

export class LoreAudioNarrator {
  private static unlockedLoreIds: string[] = [];

  static unlockTransmission(id: string): TransmissionDef | null {
    const t = HELIX_TRANSMISSIONS[id];
    if (!t) return null;

    if (!this.unlockedLoreIds.includes(id)) {
      this.unlockedLoreIds.push(id);
      EventBus.emit("lore:unlocked", { id: t.id, title: t.title, speaker: t.speaker });
    }
    return t;
  }

  static getUnlockedTransmissions(): TransmissionDef[] {
    return this.unlockedLoreIds.map((id) => HELIX_TRANSMISSIONS[id]).filter(Boolean);
  }
}
