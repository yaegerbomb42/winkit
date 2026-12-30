import { COSMETICS, FOUNDER, GOLD, SEASONS, STARS, cosmetic, daresOf, nextReward, type Profile, type Progress, type Slot } from "@winkit/shared";
import { CRATER_TINTS, SKINS, TRAILS } from "./looks";
import { daysLeft, trackRows } from "./season";
import { esc } from "./text";

/* The season as HTML. Only text and numbers from here and from the server; no player writes any of it. */
export const SLOT_NAMES: Readonly<Record<Slot, string>> = { skin: "Uniform", crater: "Crater", trail: "Plane-jump trail", pose: "Victory pose" };
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const hex = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;
const rgb = (c: readonly number[]): string => `rgb(${c.map((v) => Math.round(Math.min(1, v) * 255)).join(" ")})`;
/** Brown earth, as the crater tints are multiplied into it. */
const EARTH = [0.24, 0.17, 0.11];

/** A small picture of a reward, painted with a gradient. */
function swatch(slot: Slot, i: number): string {
  if (slot === "skin") { const s = SKINS[i]!, a = i ? hex(s.a) : "#706a55", b = i ? hex(s.b) : "#55482f"; return ["linear-gradient(180deg,A 55%,B 55%)", "repeating-linear-gradient(180deg,A 0 7px,B 7px 14px)", "repeating-conic-gradient(A 0 25%,B 0 50%) 0 0/14px 14px", "linear-gradient(135deg,A,B,A)"][s.pattern]!.replaceAll("A", a).replaceAll("B", b); }
  if (slot === "crater") return `radial-gradient(circle,rgb(20 14 10) 18%,${rgb(CRATER_TINTS[i]!.map((v, k) => v * EARTH[k]!))} 24% 58%,transparent 62%)`;
  if (slot === "trail") { const c = TRAILS[i]!.map(rgb); return `linear-gradient(90deg,transparent,${(c.length > 1 ? c : [c[0], c[0]]).join(",")})`; }
  return "";
}
const picture = (slot: Slot, i: number): string => (slot === "pose" ? `<i class="sw po">${["|", "↕", "↻", "—"][i] ?? "?"}</i>` : `<i class="sw" style="background:${swatch(slot, i)}"></i>`);
const placeOf = (id: string): [Slot, number] => { const slot = cosmetic(id)?.slot ?? "skin"; return [slot, COSMETICS[slot].findIndex((c) => c.id === id)]; };
const bar = (part: number): string => `<div class="lvl"><i style="width:${Math.round(Math.min(1, Math.max(0, part)) * 100)}%"></i></div>`;

/** The nearest thing worth playing for, in one line. */
function goal(p: Profile): string {
  if (p.season === FOUNDER.season && !p.owned.includes(FOUNDER.id)) return `Finish ${count(FOUNDER.matches - p.finished, "match", "matches")} for the Founder uniform. It is never handed out again`;
  const n = nextReward(p); if (n) return `${count(n.stars - p.stars, "star")} to go: ${cosmetic(n.id)?.name ?? ""}`;
  return p.season < 0 ? "We are between seasons. Wins still count towards solid gold" : "You have everything there is. Go outside for a moment";
}
export function cardHtml(p: Profile, now: number): string {
  const n = nextReward(p), track = SEASONS[p.season]?.track ?? [], before = track.filter((t) => t.stars <= p.stars).at(-1)?.stars ?? 0;
  return `<b>${SEASONS[p.season]?.name ?? "Your things"}</b><em>${p.season < 0 ? "" : `★ ${p.stars}`}</em>${n ? bar((p.stars - before) / (n.stars - before)) : ""}<span>${goal(p)}</span>${p.season < 0 ? "" : `<small>${count(daysLeft(p, now), "day")} left</small>`}`;
}
export function trackHtml(p: Profile): string {
  return `<ol class="track">${trackRows(p).map((r) => { const c = cosmetic(r.id)!; return `<li${r.owned ? ` class="got"` : ""} title="${esc(c.blurb)}">${picture(...placeOf(r.id))}<b>${c.name}</b><small>${r.owned ? "Yours" : `★ ${r.stars}`}</small></li>`; }).join("")}</ol>`;
}
export function daresHtml(p: Profile): string {
  return `<ul class="dares">${daresOf(p.day).map((d, i) => { const done = Math.min(d.goal, p.dares[i] ?? 0), met = done >= d.goal; return `<li${met ? ` class="got"` : ""}><span>${d.text}</span><small>${met ? "Done" : `${done} of ${d.goal}`} · ★ ${STARS.dare}</small></li>`; }).join("")}</ul>`;
}
/** How something is come by, for whoever does not have it. */
function how(id: string, p: Profile): string {
  if (id === FOUNDER.id) return p.season === FOUNDER.season ? `Finish ${FOUNDER.matches} matches` : "Season 0 only";
  if (id === GOLD.id) return `${GOLD.wins} wins. You have ${p.wins}`;
  const t = SEASONS[p.season]?.track.find((q) => q.id === id); return t ? `${t.stars} stars` : "Not this season";
}
export function lockerHtml(slot: Slot, p: Profile): string {
  return `<div class="locker" role="group" aria-label="${SLOT_NAMES[slot]}"><h3>${SLOT_NAMES[slot]}</h3>${COSMETICS[slot].map((c, i) => { const own = i === 0 || p.owned.includes(c.id); return `<button data-slot="${slot}" data-i="${i}" aria-pressed="${p.look[slot] === i}"${own ? "" : " disabled"}>${picture(slot, i)}<b>${c.name}</b><small>${own ? esc(c.blurb) : how(c.id, p)}</small></button>`; }).join("")}</div>`;
}
/** What the match brought. Empty when that is nothing. */
export function starsHtml(g: Progress): string {
  const sum = g.gained.reduce((n, [, s]) => n + s, 0); if (!sum && !g.unlocked.length && !g.close) return "";
  const next = nextReward(g.profile), opened = g.unlocked.map((id) => { const c = cosmetic(id); return c ? `<div class="opened">${picture(...placeOf(id))}<b>Unlocked: ${c.name}</b><span>${esc(c.blurb)}</span></div>` : ""; }).join("");
  return `${g.close ? `<p class="close">${esc(g.close)}</p>` : ""}${sum ? `<div class="xpl"><b>★ ${g.profile.stars}</b>${bar(next ? g.profile.stars / next.stars : 1)}<strong>+${sum}</strong></div><div class="ms">${g.gained.map(([t, s]) => `<em>${esc(t)} +${s}</em>`).join("")}</div>` : ""}${opened}${next ? `<p>${goal(g.profile)}</p>` : ""}`;
}
