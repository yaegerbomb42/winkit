import { SLOTS, SEASONS, type Slot } from "@winkit/shared";
import type { SeasonState } from "./progress";
import { daresHtml, lockerHtml, trackHtml } from "./season-html";

/** Portals have no skins to lose. */
const SURE = import.meta.env.VITE_PORTAL === "crazygames" ? "Really delete everything? This cannot be undone" : "Really delete everything, also skins you bought? This cannot be undone";
const FAILED = "That did not work. Check your connection and try again";
/** The season: today's dares, the track, and what to wear. `worn` is called after a change, `back` closes it. */
export function openSeason(season: SeasonState, worn: () => void, back: () => void): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = `<div class="screen dimmed"><div class="panel season"><button class="btn fit back">Back</button><h2></h2><p class="sub"></p><p class="error" role="alert"></p><div class="body"></div></div></div>`;
  const n = t.content.firstElementChild as HTMLElement, find = <T extends HTMLElement>(q: string): T => n.querySelector<T>(q)!, said = find(".error");
  find(".back").onclick = back;
  const draw = (): void => {
    const p = season.profile; find("h2").textContent = SEASONS[p?.season ?? -1]?.name ?? "Your things";
    if (!p) { find(".sub").textContent = "Season progress is not available right now. You can still play"; find(".body").replaceChildren(); return; }
    find(".sub").textContent = "Finish matches, place high and win to earn stars. It is all for show: nothing here makes anybody stronger.";
    find(".body").innerHTML = `<h3>Today's dares</h3>${daresHtml(p)}${p.season < 0 ? "" : `<h3>Rewards</h3>${trackHtml(p)}`}${SLOTS.map((s) => lockerHtml(s, p)).join("")}<p class="sub">Deleting progress also removes any linked login and saved career.</p><button class="btn fit forget">Delete my progress</button>`;
    for (const b of n.querySelectorAll<HTMLButtonElement>(".locker button")) b.onclick = () => void attempt(async () => { await season.wear(b.dataset.slot as Slot, Number(b.dataset.i)); worn(); });
    const f = find<HTMLButtonElement>(".forget"); f.onclick = () => { if (f.dataset.sure) { void attempt(async () => { await season.forget(); localStorage.removeItem("winkit.career"); location.reload(); }); return; } f.dataset.sure = "1"; f.textContent = SURE; };
  };
  const attempt = async (what: () => Promise<void>): Promise<void> => { said.textContent = ""; try { await what(); draw(); } catch { said.textContent = FAILED; } };
  draw(); void season.load().then(() => { if (n.isConnected) draw(); });
  return n;
}
