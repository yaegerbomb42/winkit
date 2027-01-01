import { TEAM } from "@winkit/shared";
import type { Party } from "./party";
import { MATE_COLORS } from "./team-look";
import { esc } from "./text";

export interface CardHost { party: Party; name(): string; fill(): boolean; setFill(on: boolean): void; /** A link that brings somebody straight here. */ link(code: string): string; error(text: string): void; sound(): void }

/** Who comes along into a teams match: four places on the start menu, and the ways to fill them. */
export function teamCard(h: CardHost): { root: HTMLElement; draw(): void } {
  const root = document.createElement("section"); root.className = "team-card"; root.setAttribute("aria-label", "Your team"); let shown = "", busy = false;
  const run = async (job: () => Promise<void>): Promise<void> => { if (busy) return; busy = true; h.error(""); h.sound(); try { await job(); } catch (e) { h.error(e instanceof Error ? e.message : String(e)); } finally { busy = false; draw(); } };
  const copy = async (code: string, b: HTMLElement): Promise<void> => { const url = h.link(code); try { await navigator.clipboard.writeText(url); b.textContent = "Link copied"; } catch { prompt("Invite link", url); } };
  root.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-do]"); if (!b) return; const { party } = h, what = b.dataset.do;
    if (what === "invite") void run(async () => { if (!party.view) await party.open(h.name()); const code = party.view?.code; draw(); if (code) await copy(code, root.querySelector<HTMLElement>(`[data-do="invite"]`) ?? b); });
    if (what === "leave") { h.sound(); party.leave(); draw(); }
  });
  root.addEventListener("change", (e) => { const on = (e.target as HTMLInputElement).checked; h.setFill(on); h.party.fill(on); });
  function draw(): void {
    const v = h.party.view, me = h.party.me, leads = !v || v.leader === me, fill = v ? v.fill : h.fill(), all = v?.members ?? [{ id: 0, name: h.name() || "You", ready: true, connected: true }];
    const says = (p: (typeof all)[number]): string => (!p.connected ? "Reconnecting" : v && p.id === v.leader ? "Leader" : !v ? "You" : p.ready ? "Ready" : "Not ready");
    const slots = Array.from({ length: TEAM.most }, (_, i) => { const p = all[i]; return p ? `<li class="${p.id === me ? "me" : ""}${p.ready || p.id === v?.leader ? " ready" : ""}"><i style="background:${MATE_COLORS[i]}"></i><b>${esc(p.name)}</b><small>${says(p)}</small></li>` : `<li class="free"><i></i><b>${fill ? "Anyone" : "Empty"}</b><small>${fill ? "Player or bot" : "Stays empty"}</small></li>`; }).join("");
    const html = `<ol>${slots}</ol><div class="row"><button type="button" class="btn fit" data-do="invite">${v ? "Copy invite link" : "Invite friends"}</button>${v ? `<span class="tcode" title="Team code">${esc(v.code)}</span><button type="button" class="btn fit" data-do="leave">Leave team</button>` : ""}</div><label class="fillup"><input type="checkbox" ${fill ? "checked" : ""} ${leads ? "" : "disabled"}><span>Fill empty places with other players and bots</span></label>`;
    if (html === shown) return; shown = html; root.innerHTML = html;
  }
  draw(); return { root, draw };
}
