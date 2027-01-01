import { ARMOR_MAX, HEALTH } from "@winkit/shared";
import type { Game } from "./game";
import { esc } from "./text";

/* Small pieces of the display during a match that more than one part of it draws. */
/** Armour is health beyond the ordinary, and reads as three plates. */
const PLATE_COUNT = 3, PLATE = (ARMOR_MAX - HEALTH) / PLATE_COUNT;
export const plateFill = (health: number, i: number): number => Math.round(Math.max(0, Math.min(1, (health - HEALTH - i * PLATE) / PLATE)) * 50) * 2;
export const platesHtml = (health: number): string => `<span class="plates">${Array.from({ length: PLATE_COUNT }, (_, i) => `<i><u style="width:${plateFill(health, i)}%"></u></i>`).join("")}</span>`;
export const PLATES = platesHtml(0);

const GLYPHS = {
  people: "M12 3.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4 21c0-4.700 3.200-7.500 8-7.500s8 2.800 8 7.500z",
  teams: "M8 5a3.200 3.200 0 1 1 0 6.400A3.200 3.200 0 0 1 8 5zM16.500 6a2.700 2.700 0 1 1 0 5.400 2.700 2.700 0 0 1 0-5.400zM1.500 20c0-4 2.600-6.500 6.500-6.500s6.500 2.500 6.500 6.500zM16 20c0-2.800-.8-4.900-2.200-6.400.8-.4 1.700-.6 2.700-.6 3.500 0 6 2.400 6 7z",
  kills: "M11 2h2v5.100a5 5 0 0 1 3.900 3.900H22v2h-5.100a5 5 0 0 1-3.900 3.900V22h-2v-5.100A5 5 0 0 1 7.100 13H2v-2h5.100A5 5 0 0 1 11 7.100zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z",
} as const;
export const glyph = (g: keyof typeof GLYPHS): string => `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="${GLYPHS[g]}"/></svg>`;
/** "[E] Get in" with the key drawn as a key. */
export const keyed = (t: string): string => esc(t).replace(/\[([^\]]+)\]/g, "<kbd>$1</kbd>");

/** Said from this many seconds before a warhead falls. */
const SOON = 60;
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.ceil(s) % 60).padStart(2, "0")}`;
/** When the next warhead falls, or how far it is to safe ground. */
export function zoneLine(g: Pick<Game, "zone" | "zoneTime" | "phase">): string {
  const z = g.zone; if (!z || g.phase !== "live") return ""; const t = g.zoneTime, next = Math.min(...z.blasts.map((b) => b.at).filter((at) => at > t)); return Number.isFinite(next) && next - t <= SOON ? `Warhead in ${clock(Math.min(SOON - 1, next - t))}` : "";
}
