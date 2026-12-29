import type { PlayerRow } from "./net";
import type { Standings, Step } from "./standings";
import { esc, killCount, ordinal } from "./text";

/** Something to put beside a name, such as a mute button; an empty string for nothing. */
type Beside = (id: number) => string;

const STEP_TEXT = { open: "Still open", empty: "Left the match" } as const;
const nameOf = (p: PlayerRow): string => `${esc(p.name)}${p.bot ? ` <small class="bot">Bot</small>` : ""}`;

const stepHtml = (s: Step): string => `<li class="p${s.place} ${s.state}"><b>${ordinal(s.place)}</b><span>${s.who ? nameOf(s.who) : STEP_TEXT[s.state]}</span>${s.who ? `<small>${killCount(s.who.kills)}</small>` : ""}</li>`;

function rowHtml(p: PlayerRow, s: Standings, me: number, beside: Beside): string {
  const marks = [p.id === me ? "me" : "", p.connected ? "" : "off", p.id === s.top?.id ? "best" : "", !p.alive && p.place <= s.podium.length ? `p${p.place}` : ""].filter(Boolean).join(" ");
  return `<li class="${marks}">${p.alive ? "" : `<b>${p.place}</b>`}<span>${nameOf(p)}${beside(p.id)}</span><em>${p.kills}</em></li>`;
}

/** The state of a running match for somebody who is out of it or only watches. */
export function leaderboard(s: Standings, me: number, beside: Beside): string {
  const list = (title: string, rows: readonly PlayerRow[]): string => rows.length ? `<h3>${title}<em>Kills</em></h3><ol>${rows.map((p) => rowHtml(p, s, me, beside)).join("")}</ol>` : "";
  const mine = s.mine && !s.mine.alive ? `<p>You: <b>${ordinal(s.mine.place)}</b> place, ${killCount(s.mine.kills)}</p>` : "";
  return `<div class="sums"><p class="left"><b>${s.survivors.length}</b> left</p>${mine}<p class="top-killer">Top killer: ${s.top ? `<b>${nameOf(s.top)}</b>, ${killCount(s.top.kills)}` : "nobody yet"}</p></div>
    <ol class="podium">${s.podium.map(stepHtml).join("")}</ol><div class="standing">${list("Still standing", s.survivors)}${list("Out", s.fallen)}</div>`;
}
