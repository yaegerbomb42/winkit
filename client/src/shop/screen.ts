import type { Holding, ShopInfo } from "@winkit/shared";
import type { SeasonState } from "../progress";
import { myPass, usePass } from "../season";
import * as api from "./api";
import { EVERYTHING, codeOf, passFrom, shelf, type Wish } from "./filter";
import { KEEP, buyHtml, cratesHtml, filtersHtml, gotHtml, shelfHtml } from "./html";
import type { Painter } from "./pictures";
import "./shop.css";

/** What the screen needs from the game around it. */
export interface Around { season: SeasonState; painter: Painter; info: ShopInfo; /** After a change of skin. */ worn(): void; back(): void; /** Goes to a page to pay on. */ leave(url: string): void }
/** How somebody came back from paying. */
export type Return = "paid" | "back" | null;
const ASK_EVERY = 3000, PATIENCE = 60000, TYPING = 200, EMPTY: Holding = { owned: [], crates: [], refused: false };
const wait = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

export function openShop(o: Around, how: Return): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = `<div class="screen dimmed"><div class="panel season shop"><button class="btn fit back">Back</button><h2>Skins</h2><p class="said" role="status"></p><p class="error" role="alert"></p><div class="crates"></div><div class="till"></div><div class="reveal-box"></div><div class="filter-box"></div><div class="shelf"></div>${KEEP}</div></div>`;
  const n = t.content.firstElementChild as HTMLElement, find = <T extends HTMLElement>(q: string): T => n.querySelector<T>(q)!, on = (q: string, f: () => void): void => { for (const b of n.querySelectorAll<HTMLElement>(q)) b.onclick = f; };
  let holding = EMPTY, wish: Wish = EVERYTHING, got: number[] = [], busy = false;
  const worn = (): number => o.season.profile?.look.skin ?? 0, say = (s: string): void => { find(".said").textContent = s; };
  const attempt = async (job: () => Promise<void>): Promise<void> => { if (busy) return; busy = true; find(".error").textContent = ""; try { await job(); } catch (e) { find(".error").textContent = e instanceof Error ? e.message : String(e); find(".error").scrollIntoView({ block: "nearest" }); } finally { busy = false; } };

  const wearing = (root: HTMLElement): void => { for (const b of root.querySelectorAll<HTMLButtonElement>(".wear")) b.onclick = () => void attempt(async () => { const i = Number(b.dataset.n); await o.season.wear("skin", i === worn() ? 0 : i); o.worn(); drawGot(); drawShelf(); }); o.painter.paint(root); };
  const drawGot = (): void => { const box = find(".reveal-box"); box.innerHTML = got.length ? gotHtml(got, worn()) : ""; wearing(box); };
  const drawShelf = (): void => {
    const owned = new Set(holding.owned), s = shelf(wish, owned), box = find(".shelf"), turn = (by: number) => () => { wish = { ...wish, page: s.page + by }; drawShelf(); find(".filter-box").scrollIntoView({ block: "start" }); };
    box.innerHTML = shelfHtml(s, owned, worn(), wish); on(".prev", turn(-1)); on(".next", turn(1)); wearing(box);
  };
  const drawFilters = (): void => {
    const box = find(".filter-box"); box.innerHTML = filtersHtml(wish, holding.owned.length); let typing = 0;
    const read = (): void => { const v = (q: string): string => box.querySelector<HTMLInputElement | HTMLSelectElement>(q)!.value; wish = { text: v(".find"), mine: v(".mine") === "1", rarity: Number(v(".rarity")), pattern: Number(v(".pattern")), finish: v(".finish"), page: 0 }; drawShelf(); };
    for (const s of box.querySelectorAll("select")) s.onchange = read; box.querySelector("input")!.oninput = () => { clearTimeout(typing); typing = window.setTimeout(read, TYPING); };
  };
  const drawCrates = (): void => { find(".crates").innerHTML = cratesHtml(holding); on(".unpack", () => void attempt(async () => { const crate = holding.crates[0]; if (!crate) return; got = await api.open(crate); await refresh(); say(""); drawGot(); find(".reveal-box").scrollIntoView({ block: "center" }); })); };
  const refresh = async (): Promise<void> => { holding = await api.mine(); if (!n.isConnected) return; drawCrates(); drawFilters(); drawShelf(); };

  const drawTill = (): void => {
    if (!o.info.open) { find(".till").innerHTML = `<p class="sub">Crates are not sold at the moment. What you have is still yours.</p>`; return; }
    find(".till").innerHTML = buyHtml(o.info); const tick = find<HTMLInputElement>(".agree input"), pay = find<HTMLButtonElement>(".pay"); tick.onchange = () => { pay.disabled = !tick.checked; };
    pay.onclick = () => void attempt(async () => { pay.disabled = true; say("Opening the payment page…"); try { o.leave(await api.buy()); } catch (e) { say(""); pay.disabled = !tick.checked; throw e; } });
  };
  const drawKeep = (): void => {
    on(".reveal", () => { const c = find(".keep .code"); c.hidden = !c.hidden; c.textContent = c.hidden ? "" : codeOf(myPass()); find(".reveal").textContent = c.hidden ? "Show my recovery code" : "Hide my recovery code"; }); on(".enter", () => { find(".other").hidden = false; find(".other input").focus(); });
    const form = find<HTMLFormElement>(".other"), box = find<HTMLInputElement>(".other input"), go = find<HTMLButtonElement>(".other button"); let sure = "";
    form.onsubmit = (e) => { e.preventDefault(); void attempt(async () => {
      const pass = passFrom(box.value); if (!pass) throw new Error("That is not a recovery code. It has 32 letters and digits"); if (pass === myPass()) throw new Error("That is the code of this browser already");
      if (sure !== pass) { sure = pass; go.textContent = "Really use it?"; say("This browser will switch to what belongs to that code. What it has now can only be reached with its own code, so write that down first."); return; }
      usePass(pass); got = []; await o.season.load(); await refresh(); drawGot(); o.worn(); say("Done. This browser now has what belongs to that code."); form.hidden = true; go.textContent = "Use this code"; box.value = sure = "";
    }); };
  };
  /** Stripe tells our server, not this page, so it can take a moment. */
  const arrive = async (): Promise<void> => {
    say("Waiting for the payment to be confirmed…"); const until = Date.now() + PATIENCE;
    for (;;) { await refresh(); if (holding.crates.length || holding.refused) { say(holding.crates.length ? "Thank you. Your crate is here." : ""); return; } if (Date.now() > until || !n.isConnected) break; await wait(ASK_EVERY); }
    say("The payment is not confirmed yet. Your crate appears here as soon as it is. You can play in the meantime.");
  };
  on(".back", o.back); drawTill(); drawKeep(); if (how === "back") say("You were not charged.");
  void attempt(async () => { await o.season.load(); await (how === "paid" ? arrive() : refresh()); });
  return n;
}
