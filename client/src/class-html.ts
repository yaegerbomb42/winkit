import { rangeCard } from "./range-card";
import { CLASS_CALL, CLASS_NAME_LENGTH, FIT_SLOTS, LETHALS, MAX_CLASSES, PERK_GROUPS, WEAPONS, gunOf, gunsFor, packFit, slotName, partsFor, perkOf, type ClassSetup, type Fit, type FitSlot, type GunSlot, type Part, type WeaponDef } from "@winkit/shared";
import { activeClass, type ClassSet } from "./classes";
import { changesBetween, statsOf, type Change } from "./gun-stats";
import { CAMERA_ART } from "./streak-art";
import { esc } from "./text";

/** Where parts and their numbers come from. Tests bring their own. */
export interface Workshop { parts: (weapon: number, slot: FitSlot) => readonly Part[]; gun: (weapon: number, fit: number) => WeaponDef }
export const WORKSHOP: Workshop = { parts: partsFor, gun: gunOf };
export type Page = GunSlot | "lethal" | "perks";
/** The pages that are about a gun. */
export const isGunPage = (p: Page): p is GunSlot => p === "primary" || p === "secondary";
/** What the screen shows: the set, the page of the class, the place on the gun, and pictures of the guns. */
export interface ClassView { set: ClassSet; page: Page; slot: number; pictures: readonly string[]; sure: boolean; shop: Workshop }

const PAGES: Readonly<Record<Page, string>> = { primary: "Primary", secondary: "Secondary", lethal: "Lethal", perks: "Perks" };
const gunName = (i: number): string => esc(WEAPONS[i]?.name ?? "?");
export const RULES_TEXT = `Everyone still drops with a pistol. Once per match, after ${CLASS_CALL.after / 60} minutes or ${CLASS_CALL.kills} eliminations, you can call in the class chosen here. It falls in a crate that everybody sees and only you can open. In practice and warm-up you have it at once.`;
/** Every button carries what it does in `data-do`, which is also how it gets the focus back after a redraw. */
const button = (act: string, inner: string, o: { css?: string; on?: boolean; off?: boolean; label?: string } = {}): string => `<button data-do="${act}"${o.css ? ` class="${o.css}"` : ""}${o.on === undefined ? "" : ` aria-pressed="${o.on}"`}${o.off ? " disabled" : ""}${o.label ? ` aria-label="${esc(o.label)}"` : ""}>${inner}</button>`;

export function listHtml({ set, sure }: ClassView): string {
  const n = set.list.length, i = set.active, c = activeClass(set);
  return `<div class="cls" role="group" aria-label="Your classes. The pressed one is the one you play">${set.list.map((q, k) => button(`choose:${k}`, `<b>${esc(q.name)}</b><small>${gunName(q.primary.weapon)} and ${gunName(q.secondary.weapon)}</small>`, { on: k === i })).join("")}${button("add", `<b>+ New class</b><small>${n} of ${MAX_CLASSES}</small>`, { css: "new", off: n >= MAX_CLASSES })}</div>
    <div class="clsdo"><label>Name <input type="text" maxlength="${CLASS_NAME_LENGTH}" autocomplete="off" spellcheck="false" data-do="name" value="${esc(c.name)}"></label><div class="picks">${button("up", "Move up", { off: i === 0 })}${button("down", "Move down", { off: i === n - 1 })}${button("copy", "Copy", { off: n >= MAX_CLASSES })}${button("delete", sure ? "Really delete?" : "Delete", { off: n < 2, css: sure ? "sure" : "" })}</div></div>`;
}
export const pagesHtml = ({ page }: ClassView): string => `<div class="seg pages" role="group" aria-label="Part of the class">${(Object.keys(PAGES) as Page[]).map((p) => button(`page:${p}`, PAGES[p], { on: p === page })).join("")}</div>`;

const changeHtml = (c: Change): string => `<i class="${c.better ? "up" : "down"}">${c.name} ${c.text}<span class="sr"> ${c.better ? "better" : "worse"}</span></i>`;
const withPart = (fit: Fit, slot: number, id: number): Fit => { const [o, b, m, g] = fit.map((p, i) => (i === slot ? id : p)); return [o!, b!, m!, g!]; };

function partsHtml(v: ClassView, c: ClassSetup, hand: GunSlot): string {
  const { weapon, fit } = c[hand], all = FIT_SLOTS.map((s) => v.shop.parts(weapon, s)); if (all.every((p) => !p.length)) return `<p class="sub none">No attachments fit the ${gunName(weapon)}.</p>`;
  const at = all[v.slot]?.length ? v.slot : all.findIndex((p) => p.length > 0), name = slotName(weapon, FIT_SLOTS[at]!), bare = v.shop.gun(weapon, packFit(withPart(fit, at, 0)));
  const tabs = FIT_SLOTS.map((s, i) => button(`slot:${i}`, `<small>${slotName(weapon, s)}</small><b>${esc(all[i]!.find((p) => p.id === fit[i])?.name ?? (all[i]!.length ? "Empty" : "Nothing fits"))}</b>`, { on: i === at, off: !all[i]!.length })).join("");
  const options = [{ id: 0, name: "Nothing", summary: "Leave this slot empty" }, ...all[at]!].map((p) => button(`part:${at}:${p.id}`, `<b>${esc(p.name)}</b><small>${esc(p.summary)}</small>${changesBetween(bare, v.shop.gun(weapon, packFit(withPart(fit, at, p.id)))).map(changeHtml).join("")}`, { on: fit[at] === p.id })).join("");
  return `<div class="slots" role="group" aria-label="Places for attachments">${tabs}</div><div class="locker parts" role="group" aria-label="${name}">${options}</div>`;
}
/** Every number of the gun as it is now, and beside it what the attachments changed. */
function statsHtml(v: ClassView, c: ClassSetup, hand: GunSlot): string {
  const { weapon, fit } = c[hand], bare = v.shop.gun(weapon, 0), now = v.shop.gun(weapon, packFit(fit)), changes = new Map(changesBetween(bare, now).map((q) => [q.name, q]));
  return `<table class="gunstats"><caption class="sr">${gunName(weapon)} as it is now, and what its attachments change</caption>${statsOf(now).map((s) => { const d = changes.get(s.name); return `<tr><th scope="row">${s.name}</th><td>${s.text}</td><td>${d ? `<i class="${d.better ? "up" : "down"}">${d.text}<span class="sr"> ${d.better ? "better" : "worse"}</span></i>` : ""}</td></tr>`; }).join("")}</table>`;
}
export function gunHtml(v: ClassView, hand: GunSlot): string {
  const c = activeClass(v.set), { weapon } = c[hand], picture = (i: number): string => (v.pictures[i] ? `<img src="${v.pictures[i]}" alt="">` : "");
  return `<div class="guns" role="group" aria-label="${PAGES[hand]} weapon">${gunsFor(hand).map((i) => button(`gun:${i}`, `${picture(i)}<b>${gunName(i)}</b>`, { on: i === weapon })).join("")}</div>
    <h3>Attachments<small>${c[hand].fit.filter(Boolean).length} / 4</small></h3>
    ${button("stock", "Remove all parts", { css: "btn fit", off: !c[hand].fit.some(Boolean) })}${partsHtml(v, c, hand)}${rangeCard(weapon, packFit(c[hand].fit))}<h3>${gunName(weapon)}</h3>${statsHtml(v, c, hand)}`;
}
export function perksHtml(v: ClassView): string {
  const { perks } = activeClass(v.set);
  return PERK_GROUPS.map((g, i) => `<div class="locker" role="group" aria-label="${g.name} perk"><h3>${g.name}<small>${esc(perkOf(perks, i)?.name ?? "None chosen")}</small></h3>${g.perks.map((p) => button(`perk:${i}:${p.id}`, `<b>${p.name}</b><small>${p.summary}</small>`, { on: perks[i] === p.id })).join("")}</div>`).join("");
}
export function lethalHtml(v: ClassView): string {
  const { lethal } = activeClass(v.set);
  return `<div class="guns lethals" role="group" aria-label="Lethal">${LETHALS.map((l, i) => button(`lethal:${i}`, `${i ? CAMERA_ART : ""}<b>${l.name}${l.count ? ` ×${l.count}` : ""}</b><small>${l.summary}</small>`, { on: i === lethal })).join("")}</div>`;
}
export const bodyHtml = (v: ClassView): string => `${listHtml(v)}${pagesHtml(v)}<div class="page">${isGunPage(v.page) ? gunHtml(v, v.page) : v.page === "lethal" ? lethalHtml(v) : perksHtml(v)}</div>`;
/** One line for the button on the menu. */
export const cardLine = (s: ClassSet): string => { const c = activeClass(s); return `<b>Classes</b><em>${esc(c.name)}</em><span>${gunName(c.primary.weapon)}, ${gunName(c.secondary.weapon)}. ${c.perks.map((_, i) => perkOf(c.perks, i)?.name).filter(Boolean).join(", ") || "No perks"}</span>`; };
