import { LADDER, POWERS, POWER_COLOR } from "@winkit/shared";
import { streakArt, STREAK_COLOR } from "./streak-art";

/** Boost Jump, Adrenaline, Heavy Rounds, Shield. */
const POWER_ICONS = [
  "M12 21V9M6.5 13.5 12 8l5.5 5.500M6.5 8.5 12 3l5.5 5.5", "M13 2 5 13.500h5.500L9.5 22 19 10h-6z", "M9 21V9.500C9 6 10.5 3.5 12 2.5 13.5 3.5 15 6 15 9.500V21zM9 17h6M3 8l2.5 1.500M3 14h2.500M21 8l-2.5 1.500M21 14h-2.5", "M12 2.5 20 5.500v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10v-6zM8.5 12l2.5 2.5 4.5-5",
];
const svg = (d: string): string => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const icon = (i: number): string => svg(POWER_ICONS[i]!);

/** What each choice is drawn with. Its colour is in the style sheet, by the same name. */
const CHOICES = {
  play: "M7 4.500v15l12-7.500z", create: "M12 5v14M5 12h14", practice: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 1v4M12 19v4M1 12h4M19 12h4", joinb: "M10 4h9v16h-9M4 12h10M10.5 8.5 14 12l-3.5 3.5",
  set: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", bug: "M5 21V4h13l-3 4.5 3 4.500H5", quit: "M14 4H5v16h9M10 12h10M16.5 8.5 20 12l-3.5 3.5", resume: "M7 4.500v15l12-7.500z", start: "M5 13l4 5L19 6", classcard: "M12 3 21 8l-9 5-9-5zM3 12.500l9 5 9-5M3 16.500l9 5 9-5", season: "M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.200L12 17l-5.6 3.1 1.2-6.200L3 9.600l6.3-.8z",
} as const;
export type Choice = keyof typeof CHOICES;
/** A button that is one of the choices: its picture, its name, and a few words where the name is not enough. */
export const choice = (what: Choice, name: string, more = "", css = ""): string => `<button class="btn choice ${what}${css ? ` ${css}` : ""}">${svg(CHOICES[what])}<span>${name}${more ? `<small>${more}</small>` : ""}</span></button>`;

const POWER_TILES = `<div class="tiles powers4">${POWERS.map((p, i) => `<div style="--c:${POWER_COLOR[i]}">${icon(i)}<b>${p.name}</b><kbd>${p.key}</kbd><small>${p.summary}</small></div>`).join("")}</div>`;
const STREAK_TILES = `<div class="tiles streaks13">${LADDER.map((s) => `<div style="--c:${STREAK_COLOR[s.id]}">${streakArt(s.id)}<i aria-label="${s.kills} ${s.kills === 1 ? "kill" : "kills"}">${s.kills}</i><b>${s.name}</b><small>${s.summary}</small></div>`).join("")}</div>`;
/** What falls from the sky and what kills earn, in pictures. */
export const GUIDE = `<section class="pick"><h2>Powers <small>Found in crates</small></h2>${POWER_TILES}<h2>Kill streaks <small>Kills in one life. Press <kbd>B</kbd></small></h2>${STREAK_TILES}</section>`;
