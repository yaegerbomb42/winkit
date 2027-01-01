import { buyState, type Purse } from "@winkit/shared";
import { TEAM, type Mode } from "@winkit/shared";
import type { MatchState, PlayerRow } from "./net";
import { esc, killCount, ordinal } from "./text";

/** A colour for each place in a team, the same on the map, over the head and in every list. */
export const MATE_COLORS = ["#58b7ff", "#54e08a", "#ffd24a", "#d08bff"] as const;
interface Side { id: number; team: number }
/** Everybody on this person's side, themselves included, always in the same order. Nobody where there are no teams. */
export const sideOf = <T extends Side>(rows: Iterable<T>, team: number): T[] => (team ? [...rows].filter((p) => p.team === team).sort((a, b) => a.id - b.id) : []);
export const isMate = (rows: ReadonlyMap<string, Side> | undefined, me: number, id: number): boolean => { const a = rows?.get(String(me)), b = rows?.get(String(id)); return !!a && !!b && a !== b && a.team > 0 && a.team === b.team; };
export function mateColor(rows: Iterable<Side>, who: Side): string { return MATE_COLORS[Math.max(0, sideOf(rows, who.team).findIndex((p) => p.id === who.id)) % MATE_COLORS.length]!; }

export interface TeamRow { team: number; members: PlayerRow[]; kills: number; up: number; place: number }
/** Best first: whoever is still in it, by people up and then kills, and after them by place. */
export function teamRows(rows: Iterable<PlayerRow>): TeamRow[] {
  const all = [...rows].filter((p) => p.team > 0), teams = [...new Set(all.map((p) => p.team))].map((team) => { const members = sideOf(all, team); return { team, members, kills: members.reduce((n, p) => n + p.kills, 0), up: members.filter((p) => p.alive).length, place: Math.min(...members.map((p) => p.place || Infinity)) }; });
  return teams.map((t) => ({ ...t, place: Number.isFinite(t.place) ? t.place : 0 })).sort((a, b) => (a.place || 0) - (b.place || 0) || b.up - a.up || b.kills - a.kills || a.team - b.team);
}
/** Teams with somebody still standing. */
export const teamsUp = (rows: Iterable<PlayerRow>): number => new Set([...rows].filter((p) => p.team && p.alive).map((p) => p.team)).size;

export interface ListAsk { me: number; phase: MatchState["phase"]; /** Show no more than this many teams, yours always among them. */ most?: number; /** Offers the other sides to somebody who may still choose. */ choose?: boolean; beside?: (id: number) => string }
/** Every team as a small block of its own. */
export function teamsHtml(s: Pick<MatchState, "players">, { me, phase, most = Infinity, choose = false, beside = () => "" }: ListAsk): string {
  const all = teamRows(s.players.values()), mine = s.players.get(String(me))?.team ?? 0, counts = phase === "live" || phase === "ended", first = phase === "ended" ? all : [...all].sort((a, b) => Number(b.team === mine) - Number(a.team === mine));
  const own = first.find((t) => t.team === mine), top = first.slice(0, most), shown = own && !top.includes(own) ? [...top.slice(0, -1), own] : top;
  const block = (t: TeamRow): string => {
    const free = TEAM.most - t.members.length, state = t.place ? ordinal(t.place) : counts ? `${t.up} up` : `${t.members.length} of ${TEAM.most}`;
    return `<li class="${t.team === mine ? "mine" : ""}${counts && !t.up ? " gone" : ""}"><h3>${t.team === mine ? "Your team" : `Team ${t.team}`}<em>${state}${counts ? `, ${killCount(t.kills)}` : ""}</em></h3>${t.members.map((p) => `<p class="${p.id === me ? "me" : ""}${counts && !p.alive ? " out" : ""}${p.connected ? "" : " off"}"><i style="background:${t.team === mine ? mateColor(t.members, p) : "transparent"}"></i><span>${esc(p.name)}${p.bot ? ` <small class="bot">Bot</small>` : ""}${p.vote && phase === "ended" ? " ✓" : ""}${beside(p.id)}</span>${counts ? `<b>${p.kills}</b>` : ""}</p>`).join("")}${choose && t.team !== mine && free > 0 ? `<button class="btn fit" data-team="${t.team}">Join this team</button>` : ""}</li>`;
  };
  const next = Math.max(0, ...all.map((t) => t.team)) + 1, fresh = choose && all.length < 12 ? `<li class="new"><button class="btn fit" data-team="${[1, 2].find((n) => !all.some((t) => t.team === n)) ?? next}">Start another team</button></li>` : "";
  return `<ul class="sides">${shown.map(block).join("")}${fresh}</ul>${shown.length < all.length ? `<p class="mix">${all.length - shown.length} more teams not listed</p>` : ""}`;
}

/** What the kinds of match are called, and what they are in a line. */
export const MODES: readonly { mode: Mode; name: string; about: string }[] = [{ mode: "solo", name: "Solo", about: "Everyone for themselves" }, { mode: "teams", name: "Teams", about: "Up to four on a side" }, { mode: "farwake", name: "Farwake", about: "Solo in the dam valley" }];
/** What the team's money can do right now, in a few words. `names` are those who are out, `me` whether I am one of them. */
export function purseLine(p: Purse, names: readonly string[], me: boolean, tick: number): { text: string; ready: boolean } {
  const who = names.length > 1 ? `${names.length} teammates` : names[0] ?? "", s = buyState(p, names.length + (me ? 1 : 0), tick), plain = (text: string) => ({ text, ready: false });
  if (s === "none") return plain(p.cash ? `Team money $${p.cash}` : ""); if (s === "sent") return plain("Respawn kit: run to the green light"); if (s === "shut") return plain("No more respawn kits");
  if (s === "short") return plain(`$${p.cash} of $${p.price} for a respawn kit`); return me ? plain("Your team can bring you back") : { text: `Bring ${who} back, $${p.price}`, ready: true };
}
