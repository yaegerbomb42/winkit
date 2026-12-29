import type { PlayerRow } from "./net";

/** A place on the podium: nobody has it yet, somebody has, or whoever had it left the match. */
export type Step = { place: number; state: "open" | "empty"; who: null } | { place: number; state: "taken"; who: PlayerRow };
export interface Standings {
  /** Most kills first. */ survivors: readonly PlayerRow[];
  /** Best place first. */ fallen: readonly PlayerRow[];
  /** Null before the first kill. */ top: PlayerRow | null;
  /** First to third. */ podium: readonly Step[];
  /** The viewer, if they are playing this match. */ mine: PlayerRow | null;
}
const PODIUM = [1, 2, 3] as const;

const byKills = (a: PlayerRow, b: PlayerRow): number => b.kills - a.kills || a.id - b.id;
/** Survivors have no place yet, which sorts them before everybody who has. */
const byKillsThenPlace = (a: PlayerRow, b: PlayerRow): number => b.kills - a.kills || a.place - b.place || a.id - b.id;
/** Whoever came after the start has a number for a place, but never fell. */
const played = (p: PlayerRow): boolean => p.alive || p.deaths > 0;

/** How a running match stands, from what everybody is told about each player. */
export function standings(players: Iterable<PlayerRow>, me: number): Standings {
  const all = [...players].filter(played), survivors = all.filter((p) => p.alive).sort(byKills), fallen = all.filter((p) => !p.alive).sort((a, b) => a.place - b.place || a.id - b.id);
  const best = [...all].sort(byKillsThenPlace)[0];
  return { survivors, fallen, top: best && best.kills > 0 ? best : null, podium: PODIUM.map((place) => step(place, survivors.length, fallen)), mine: all.find((p) => p.id === me) ?? null };
}
function step(place: number, left: number, fallen: readonly PlayerRow[]): Step {
  if (place <= left) return { place, state: "open", who: null };
  const who = fallen.find((p) => p.place === place);
  return who ? { place, state: "taken", who } : { place, state: "empty", who: null };
}
