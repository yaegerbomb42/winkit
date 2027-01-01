import { PUBLIC_SIZE } from "./constants";

/*
 * Teams of up to four, beside the game everybody plays alone. A team has a number from 1; 0 is somebody on their own.
 * Friends come together as a party: they gather in a room of their own before a match and go in side by side.
 */
export type Mode = "solo" | "teams" | "farwake";
/** Every kind of public match. Farwake is everybody for themselves on a map of its own. */
export const ALL_MODES: readonly Mode[] = ["solo", "teams", "farwake"];
export const FARWAKE_MATCH = {
  /** People and bots in one while bots play: its valley is smaller. */ size: 24,
  /** With this many people nobody needs bots any more. */ crowd: 4,
} as const;
export const TEAM = {
  /** People in one team, and so in a party. */ most: 4,
  /** Everybody in a public teams match: twelve full teams. */ size: 48,
  /** Seconds a place stays free for a friend who is on the way, and the longest a match waits for them. */ hold: 10,
  /** Letters of a party's code. A match has six, so the two are never taken for each other. */ code: 5,
} as const;
/** How somebody comes into a match. */
export interface TeamJoin {
  mode?: Mode; /** The party they belong to, how many it has, and whether others may fill up their team. */ party?: string; size?: number; fill?: boolean;
}
/** The same, checked. */
export interface Wish { party: string; size: number; fill: boolean }
export const cleanMode = (v: unknown): Mode => ALL_MODES.find((m) => m === v) ?? "solo";
/** How many people and bots together start a public match of this kind in which so many people wait. */
export const headcount = (mode: Mode, people: number): number => (mode === "teams" ? TEAM.size : mode === "solo" ? PUBLIC_SIZE : people >= FARWAKE_MATCH.crowd ? people : FARWAKE_MATCH.size);
const PARTY = new RegExp(`^[A-Z2-9]{${TEAM.code}}$`), MATCH = /^[A-Z2-9]{6}$/;
export const isPartyCode = (v: unknown): boolean => typeof v === "string" && PARTY.test(v);
export const isMatchCode = (v: unknown): v is string => typeof v === "string" && MATCH.test(v);
export function cleanWish(o: TeamJoin | null | undefined): Wish {
  const party = isPartyCode(o?.party) ? o!.party! : "", n = Number(o?.size);
  return { party, size: party && Number.isInteger(n) ? Math.min(TEAM.most, Math.max(1, n)) : 1, fill: o?.fill !== false };
}

/**
 * Whether one more public match of this kind may open, with these running and room for `limit`. A place is kept for
 * every other kind that has none, so that people who want different games never lock each other out.
 */
export const mayOpen = (mode: Mode, open: readonly Mode[], limit: number): boolean => open.length < limit && (!open.includes(mode) || limit - open.length > ALL_MODES.filter((m) => m !== mode && !open.includes(m)).length);

interface Member { id: number; team: number }
/** Two different people on the same side. */
export const allied = (a: Member, b: Member): boolean => a.id !== b.id && a.team > 0 && a.team === b.team;
/** How many sides these make up: each team is one, and so is everybody on their own. */
export function sidesOf(all: Iterable<Member>): number { const teams = new Set<number>(); let alone = 0; for (const p of all) if (p.team) teams.add(p.team); else alone++; return teams.size + alone; }
/** The place among fifty that a place among teams is worth: second of twelve has only the four winners ahead. */
export const placeAmongPeople = (place: number): number => (place > 0 ? (place - 1) * TEAM.most + 1 : 0);

/** How a teammate is doing, told to their team alone. */
export interface MateRow { id: number; health: number; /** What of it is a Shield. */ shield: number }

// ---- A party, before the match

export interface PartyMember { id: number; name: string; ready: boolean; connected: boolean }
export interface PartyClientMessages { ready: { on: boolean }; fill: { on: boolean }; name: { name: string }; /** The leader is in a match: everybody after them. */ go: { match: string } }
export interface PartyServerMessages { go: { match: string; size: number; fill: boolean }; you: { id: number } }
export const PARTY_ROOM = "party";
