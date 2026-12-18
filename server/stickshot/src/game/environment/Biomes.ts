// Biomes.ts — 12 Thematic Biomes with Distinct Visual Palettes, Weather Particles & Audio Cues
// Enhances procedural Canvas rendering with high-contrast noir lighting accents and atmospheric effects.

import type { ThemeId } from "../types.ts";

export interface BiomeAtmosphere {
  id: string;
  theme: ThemeId;
  name: string;
  skyGradient: [string, string];
  accentColor: string;
  particleType: "rain" | "snow" | "ash" | "sparks" | "dust" | "bubbles" | "none";
  ambientLighting: number; // 0.0 (pitch dark) to 1.0 (clear)
  hazardousGround: boolean;
}

export const BIOMES: Record<string, BiomeAtmosphere> = {
  city_outskirts: {
    id: "city_outskirts",
    theme: "city",
    name: "City Outskirts",
    skyGradient: ["#0a0c10", "#141720"],
    accentColor: "#3a86ff",
    particleType: "dust",
    ambientLighting: 0.8,
    hazardousGround: false,
  },
  abandoned_yard: {
    id: "abandoned_yard",
    theme: "yard",
    name: "Abandoned Railyard",
    skyGradient: ["#0e1014", "#1a1e24"],
    accentColor: "#f3c760",
    particleType: "sparks",
    ambientLighting: 0.75,
    hazardousGround: false,
  },
  sewer_depths: {
    id: "sewer_depths",
    theme: "sewer",
    name: "Sewer Outflow",
    skyGradient: ["#0c1410", "#121c16"],
    accentColor: "#2ec4b6",
    particleType: "bubbles",
    ambientLighting: 0.5,
    hazardousGround: true,
  },
  foundry_complex: {
    id: "foundry_complex",
    theme: "foundry",
    name: "Smelting Foundry",
    skyGradient: ["#180e0c", "#281410"],
    accentColor: "#ff595e",
    particleType: "sparks",
    ambientLighting: 0.7,
    hazardousGround: true,
  },
  blacksite_lab: {
    id: "blacksite_lab",
    theme: "lab",
    name: "Blacksite Bio-Laboratory",
    skyGradient: ["#0a1210", "#111c16"],
    accentColor: "#00f5d4",
    particleType: "none",
    ambientLighting: 0.85,
    hazardousGround: false,
  },
  frozen_glacier: {
    id: "frozen_glacier",
    theme: "spire",
    name: "Glacier Ridge",
    skyGradient: ["#0c1218", "#16202c"],
    accentColor: "#a0c4d8",
    particleType: "snow",
    ambientLighting: 0.9,
    hazardousGround: false,
  },
  ash_wasteland: {
    id: "ash_wasteland",
    theme: "ash",
    name: "Dead Zone Wasteland",
    skyGradient: ["#141010", "#1e1616"],
    accentColor: "#e07a5f",
    particleType: "ash",
    ambientLighting: 0.6,
    hazardousGround: true,
  },
  orbital_command: {
    id: "orbital_command",
    theme: "roof",
    name: "HELIX Orbital Spire",
    skyGradient: ["#06080d", "#0c1018"],
    accentColor: "#9d4edd",
    particleType: "dust",
    ambientLighting: 0.65,
    hazardousGround: false,
  },
  subway_metro: {
    id: "subway_metro",
    theme: "metro",
    name: "Underground Metro Chasm",
    skyGradient: ["#0e1012", "#181a1e"],
    accentColor: "#70e000",
    particleType: "dust",
    ambientLighting: 0.55,
    hazardousGround: false,
  },
  chapel_ruins: {
    id: "chapel_ruins",
    theme: "chapel",
    name: "Shattered Cathedral",
    skyGradient: ["#121014", "#1c1820"],
    accentColor: "#e63946",
    particleType: "dust",
    ambientLighting: 0.7,
    hazardousGround: false,
  },
  harbor_docks: {
    id: "harbor_docks",
    theme: "docks",
    name: "Blackwater Wharf",
    skyGradient: ["#0c1016", "#141a22"],
    accentColor: "#48cae4",
    particleType: "rain",
    ambientLighting: 0.65,
    hazardousGround: false,
  },
  dimensional_core: {
    id: "dimensional_core",
    theme: "archive",
    name: "Fractured Core Spire",
    skyGradient: ["#100a16", "#1c1026"],
    accentColor: "#ff007f",
    particleType: "ash",
    ambientLighting: 0.75,
    hazardousGround: true,
  },
};
