import { mulberry } from "./math";
import { FIRST_CRATE_SKIN, crateSkin } from "./skins";

/*
 * What a season gives and what it takes. Everything here is for show: nothing changes a fight.
 * The server decides what somebody earned; the page only draws it.
 */
export type Slot = "skin" | "crater" | "trail" | "pose";
export interface Cosmetic { id: string; slot: Slot; name: string; blurb: string }
export const SLOTS: readonly Slot[] = ["skin", "crater", "trail", "pose"];
const c = (slot: Slot, id: string, name: string, blurb: string): Cosmetic => ({ id, slot, name, blurb });
/** The first of each kind is what everybody has. New ones go to the end: their place in here is what is saved and sent. */
export const COSMETICS: Record<Slot, readonly Cosmetic[]> = {
  skin: [
    c("skin", "recruit", "Recruit", "What the quartermaster had left"), c("skin", "founder", "Founder", "Here before it was cool. Never handed out again"), c("skin", "golden", "Solid gold", "For ten wins. Heavy, impractical, worth it"),
    c("skin", "cone", "Traffic cone", "Visible from space"), c("skin", "flamingo", "Flamingo", "Stands on one leg, emotionally"), c("skin", "bee", "Bumblebee", "Technically should not be able to fly"), c("skin", "picnic", "Picnic blanket", "Bring your own sandwiches"), c("skin", "disco", "Disco", "Will not stop"),
  ],
  crater: [c("crater", "dirt", "Plain dirt", "A classic"), c("crater", "paint", "Pink splat", "Somebody dropped a tin"), c("crater", "lemon", "Lemon squeeze", "Sour landing"), c("crater", "slime", "Slime pit", "It was like this when you got here")],
  trail: [c("trail", "vapour", "Thin air", "Free of charge"), c("trail", "ketchup", "Ketchup", "Hold the fries"), c("trail", "mint", "Mint breeze", "Fresh from ten storeys up"), c("trail", "rainbow", "Rainbow", "Subtle as ever")],
  pose: [c("pose", "stand", "Stand there", "Dignified"), c("pose", "hop", "Bunny hop", "Cannot contain it"), c("pose", "spin", "Rotisserie", "Evenly done on all sides"), c("pose", "flop", "Face plant", "Winning is exhausting")],
};
const ALL = SLOTS.flatMap((s) => COSMETICS[s]);
export const cosmetic = (id: string): Cosmetic | null => ALL.find((x) => x.id === id) ?? null;
/** What everybody owns from the start. */
export const FREE: readonly string[] = SLOTS.map((s) => COSMETICS[s][0]!.id);

// ---- What somebody wears

export type Look = Record<Slot, number>;
export const PLAIN: Look = { skin: 0, crater: 0, trail: 0, pose: 0 };
/*
 * One whole number of 32 bits. It began as one byte for each slot, of which nobody used more than the lower half: those
 * upper halves now carry the upper bits of the skin, so looks saved before there were thousands of skins read as they did.
 * That leaves 20 bits for the skin and 4 for each of the others.
 */
const LOW = 256, HALF = 16;
/** More than this of anything but skins would not fit. */
export const MOST_OF_A_SLOT = HALF;
export const packLook = (l: Look): number => { const high = Math.floor(l.skin / LOW), up = (i: number): number => Math.floor(high / HALF ** i) % HALF; return l.skin % LOW + LOW * (l.crater + HALF * up(0)) + LOW ** 2 * (l.trail + HALF * up(1)) + LOW ** 3 * (l.pose + HALF * up(2)); };
export function unpackLook(n: number): Look {
  const byte = (i: number): number => Math.floor(n / LOW ** i) % LOW, high = (i: number): number => Math.floor(byte(i) / HALF), at = (i: number, s: Slot): number => { const v = byte(i) % HALF; return COSMETICS[s][v] ? v : 0; };
  const skin = byte(0) + LOW * (high(1) + HALF * high(2) + HALF ** 2 * high(3));
  return { skin: idAt("skin", skin) ? skin : 0, crater: at(1, "crater"), trail: at(2, "trail"), pose: at(3, "pose") };
}
/** The id of what a number in a look stands for, skins from crates included, or null. */
export const idAt = (s: Slot, i: number): string | null => (s === "skin" && i >= FIRST_CRATE_SKIN ? crateSkin(i)?.id : COSMETICS[s][i]?.id) ?? null;
/** `wanted` as far as it is owned; anything else in it stays as it was. */
export function wear(look: Look, wanted: unknown, owned: readonly string[]): Look {
  const w = (wanted && typeof wanted === "object" ? wanted : {}) as Partial<Record<Slot, unknown>>;
  const pick = (s: Slot): number => { const i = w[s], id = Number.isInteger(i) ? idAt(s, i as number) : null; return id !== null && (owned.includes(id) || FREE.includes(id)) ? (i as number) : look[s]; };
  return { skin: pick("skin"), crater: pick("crater"), trail: pick("trail"), pose: pick("pose") };
}

// ---- Seasons and their track

export interface Season { name: string; /** First moment and first moment after, UTC. */ from: number; to: number; track: readonly { stars: number; id: string }[] }
export const SEASONS: readonly Season[] = [{
  name: "Season 0", from: Date.UTC(2026, 11, 29), to: Date.UTC(2027, 1, 22),
  track: [{ stars: 2, id: "paint" }, { stars: 6, id: "ketchup" }, { stars: 12, id: "cone" }, { stars: 22, id: "hop" }, { stars: 35, id: "lemon" }, { stars: 50, id: "flamingo" }, { stars: 70, id: "mint" }, { stars: 90, id: "bee" }, { stars: 115, id: "spin" }, { stars: 140, id: "slime" }, { stars: 165, id: "picnic" }, { stars: 190, id: "rainbow" }, { stars: 215, id: "flop" }, { stars: 250, id: "disco" }],
}];
/** The number of the season running at this moment, or -1 between two. */
export const seasonAt = (ms: number): number => SEASONS.findIndex((s) => ms >= s.from && ms < s.to);
/** Whoever finishes this many matches in the first season keeps the founder skin for good. */
export const FOUNDER = { season: 0, matches: 3, id: "founder" } as const;
export const GOLD = { wins: 10, id: "golden" } as const;

// ---- Stars

/** What one person did in one match, as the server saw it. Metres and points of health. */
export interface MatchFacts { place: number; won: boolean; kills: number; headshots: number; dealt: number; taken: number; longest: number; ran: number; crates: number; drums: number; /** Kills with a knife or tomahawk, and with a vehicle. */ blade: number; road: number }
export const STARS = { finish: 1, topTen: 1, topThree: 1, win: 3, killsEach: 5, killsMost: 3, dare: 2 } as const;
/** Standing in a corner earns nothing. */
const LEAST_RUN = 30;
export const tookPart = (f: MatchFacts): boolean => f.dealt > 0 || f.kills > 0 || f.ran >= LEAST_RUN;
export function starsFor(f: MatchFacts): [string, number][] {
  if (!tookPart(f)) return [];
  const byKills = Math.min(STARS.killsMost, Math.floor(f.kills / STARS.killsEach)), out: [string, number][] = [["Match finished", STARS.finish]];
  if (f.place > 0 && f.place <= 10) out.push(["Top ten", STARS.topTen]);
  if (f.place > 0 && f.place <= 3) out.push(["Top three", STARS.topThree]);
  if (f.won) out.push(["Victory", STARS.win]);
  if (byKills) out.push([`${byKills * STARS.killsEach} kills`, byKills]);
  return out;
}

// ---- Three dares a day, the same for everybody

export interface DailyDare { id: string; text: string; goal: number; /** What one match adds. */ adds: (f: MatchFacts) => number }
const yes = (b: boolean): number => (b ? 1 : 0);
export const DAILY: readonly DailyDare[] = [
  { id: "drums", text: "Set off 2 fuel drums. Stand back, or do not", goal: 2, adds: (f) => f.drums },
  { id: "run", text: "Run 1.5 km. There was a plane", goal: 1500, adds: (f) => Math.round(f.ran) },
  { id: "sponge", text: "Soak up 400 damage. You are a natural", goal: 400, adds: (f) => Math.round(f.taken) },
  { id: "tourist", text: "Reach the top ten without a kill. Just looking", goal: 1, adds: (f) => yes(f.kills === 0 && f.place > 0 && f.place <= 10) },
  { id: "parcel", text: "Open 2 sky crates that were not addressed to you", goal: 2, adds: (f) => f.crates },
  { id: "chef", text: "Get a kill with a knife or tomahawk. Chef's choice", goal: 1, adds: (f) => f.blade },
  { id: "heads", text: "Get 3 headshot kills. Mind the hats", goal: 3, adds: (f) => f.headshots },
  { id: "postcard", text: "Get a kill from 40 m. Send a postcard", goal: 1, adds: (f) => yes(f.longest >= 40) },
  { id: "regular", text: "Finish 3 matches. Losing counts", goal: 3, adds: () => 1 },
  { id: "five", text: "Get 6 kills, in as many matches as it takes", goal: 6, adds: (f) => f.kills },
  { id: "damage", text: "Deal 800 damage. Spread it around", goal: 800, adds: (f) => Math.round(f.dealt) },
  { id: "podium", text: "Finish in the top five. Any excuse will do", goal: 1, adds: (f) => yes(f.place > 0 && f.place <= 5) },
];
export const DARES_A_DAY = 3;
export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export function daresOf(day: string): DailyDare[] {
  const rnd = mulberry([...day].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 7));
  return DAILY.map((d) => ({ d, at: rnd() })).sort((a, b) => a.at - b.at).slice(0, DARES_A_DAY).map((x) => x.d);
}

// ---- What is saved about somebody. No name, no address, nothing that says who they are.

export interface Profile { season: number; stars: number; finished: number; wins: number; /** Best place so far; 0 before the first match. */ best: number; owned: readonly string[]; look: Look; /** The day the dares below belong to, and how far each has come. */ day: string; dares: readonly number[] }
/** What a match brought, for the end screen. */
export interface Progress { profile: Profile; /** Stars before the match. */ from: number; gained: [string, number][]; unlocked: string[]; /** One honest line about what was close. */ close: string }
export const nextReward = (p: Profile): { stars: number; id: string } | null => SEASONS[p.season]?.track.find((t) => t.stars > p.stars && !p.owned.includes(t.id)) ?? null;
/** The secret by which a browser finds its progress again. */
export const isPass = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
