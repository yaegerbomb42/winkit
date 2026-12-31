import { CRATE_SKIN_COUNT, CRATE_SKINS, FINISHES, ODDS_TOTAL, PATTERNS, RARITIES, SKIN_CRATE, crateSkin, type CrateSkin, type Holding, type ShopInfo } from "@winkit/shared";
import { esc } from "../text";
import type { Shelf, Wish } from "./filter";

/* The shop as HTML. */
export const PRICE = `$${(SKIN_CRATE.cents / 100).toFixed(2)}`;
const many = (n: number): string => n.toLocaleString("en-US"), names = (): Intl.DisplayNames => new Intl.DisplayNames("en", { type: "region" });
const THE = new Set(["NL", "GB", "US", "AE", "PH", "CZ", "DO"]);
export const countries = (off: readonly string[]): string => new Intl.ListFormat("en", { type: "disjunction" }).format(off.map((c) => (THE.has(c) ? "the " : "") + (names().of(c) ?? c)));

export function oddsHtml(): string {
  return `<table class="odds"><caption>Chances for each of the ${SKIN_CRATE.skins} skins</caption><tbody>${RARITIES.map((r, i) => `<tr class="r${i}"><th scope="row">${r}</th><td>${(SKIN_CRATE.odds[i]! / ODDS_TOTAL) * 100}%</td><td>${many(CRATE_SKINS[i]!.length)} skins</td></tr>`).join("")}</tbody></table>`;
}
export function buyHtml(s: ShopInfo): string {
  const where = s.off.length ? ` I do not live in ${esc(countries(s.off))}, where crates are not sold.` : "", contact = s.contact ? ` Questions about a purchase: ${esc(s.contact)}.` : "";
  return `<section class="buy">${s.test ? `<p class="test">Test mode. No real money is taken.</p>` : ""}<h3>Skin crate, ${PRICE}</h3><div class="deal"><div>
    <p>${SKIN_CRATE.skins} random skins for your soldier. They are only for show and make nobody stronger.</p><p>You never get a skin you already have. If you own every skin of a rarity, the next rarity takes its place.</p>
    <p>${PRICE} (US dollars) once for each crate. Nothing is renewed.${contact}</p></div>${oddsHtml()}</div>
    <label class="agree"><input type="checkbox"><span>I am an adult, or a parent or guardian has agreed to this purchase.${where} I accept the <a href="terms.html" target="_blank" rel="noopener">terms</a>: sales are final, except where the law gives me a right to a refund.</span></label>
    <button class="btn go pay" disabled>Buy a crate for ${PRICE}</button><p class="sub">You pay on a page of Stripe, our payment provider. We never see your card.</p></section>`;
}
export function cratesHtml(h: Holding): string {
  const n = h.crates.length; return `${h.refused ? `<p class="sent-back">A payment of yours was not accepted, usually because crates are not sold in the country of the card. The money goes back to it by itself.</p>` : ""}${n ? `<section class="shut"><h3>${n === 1 ? "You have a crate to open" : `You have ${n} crates to open`}</h3><p class="sub">Opening one gives you its skins at once. If the law where you live lets you change your mind about a purchase, do so before you open it.</p><button class="btn go unpack">Open a crate</button></section>` : ""}`;
}
export function skinHtml(s: CrateSkin, owned: boolean, worn: boolean): string {
  return `<li class="skin r${s.rarity}${owned ? "" : " not"}"><canvas data-skin="${s.n}" width="150" height="220" role="img" aria-label="${s.name}"></canvas><b>${s.name}</b><small>${RARITIES[s.rarity]}</small>${owned ? `<button class="btn wear" data-n="${s.n}" aria-pressed="${worn}">${worn ? "Wearing it" : "Wear"}</button>` : `<small>Not yours</small>`}</li>`;
}
export const gotHtml = (skins: readonly number[], worn: number): string => `<section class="got"><h3>In the crate</h3><ul class="skins">${skins.map((n) => skinHtml(crateSkin(n)!, true, n === worn)).join("")}</ul></section>`;
const option = (value: string, label: string, on: boolean): string => `<option value="${value}"${on ? " selected" : ""}>${label}</option>`;
export function filtersHtml(w: Wish, owned: number): string {
  return `<h3>Collection</h3><p class="sub">You have ${many(owned)} of ${many(CRATE_SKIN_COUNT)} skins.</p><div class="filters"><input type="text" class="find" placeholder="Search by name" aria-label="Search by name" maxlength="40" value="${esc(w.text)}">
    <select class="mine" aria-label="Which skins">${option("1", "My skins", w.mine)}${option("", "All skins", !w.mine)}</select>
    <select class="rarity" aria-label="Rarity">${option("-1", "Any rarity", w.rarity < 0)}${RARITIES.map((r, i) => option(String(i), r, w.rarity === i)).join("")}</select>
    <select class="pattern" aria-label="Pattern">${option("-1", "Any pattern", w.pattern < 0)}${PATTERNS.map((p, i) => option(String(i), p.name, w.pattern === i)).join("")}</select>
    <select class="finish" aria-label="Finish">${option("", "Any finish", !w.finish)}${FINISHES.map((f) => option(f.key, f.name || "Cotton", w.finish === f.key)).join("")}</select></div>`;
}
export function shelfHtml(s: Shelf, owned: ReadonlySet<number>, worn: number, w: Wish): string {
  if (!s.total) return `<p class="sub none">${w.mine && !owned.size ? "No skins yet. Pick All skins to see what there is." : "No skin fits that. Try fewer filters."}</p>`;
  return `<ul class="skins">${s.skins.map((k) => skinHtml(k, owned.has(k.n), k.n === worn)).join("")}</ul><div class="pager"><button class="btn fit prev"${s.page ? "" : " disabled"}>Previous</button><span>Page ${s.page + 1} of ${s.pages}</span><button class="btn fit next"${s.page + 1 < s.pages ? "" : " disabled"}>Next</button></div>`;
}
export const KEEP = `<section class="keep"><h3>Keep your skins</h3><p class="sub">There are no accounts. Your skins and season progress belong to this browser, and clearing its data loses them, also if you paid. Write down your recovery code to get them back here or in another browser. Whoever has the code has your skins, so show it to nobody. We cannot look it up for you.</p>
  <div class="row"><button class="btn fit reveal">Show my recovery code</button><button class="btn fit enter">Enter a code</button></div><p class="code" hidden></p><form class="row other" hidden><input type="text" aria-label="Recovery code" autocomplete="off" spellcheck="false" maxlength="60" placeholder="XXXX-XXXX-…"><button class="btn fit">Use this code</button></form></section>`;
