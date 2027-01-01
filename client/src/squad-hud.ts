import { boundKey, labelFor } from "./controls";
import { EMPTY_PURSE, HEALTH, type MateRow, type Purse } from "@winkit/shared";
import type { MatchState } from "./net";
import { isTouch, settings } from "./settings";
import { mateColor, purseLine, sideOf } from "./team-look";
import { platesHtml } from "./hud-parts";
import { esc } from "./text";

/** How the rest of the team is doing, in a few lines under the map, and what it has to spend. */
export class SquadHud {
  private readonly root = document.createElement("div"); private shown = ""; private readonly touch = document.querySelector<HTMLElement>("#touch [data-j]");
  constructor(hud: HTMLElement) { this.root.className = "squad"; this.root.hidden = true; hud.append(this.root); }
  draw(s: MatchState | null, me: number, health: ReadonlyMap<number, MateRow>, visible: boolean, purse: Purse = EMPTY_PURSE, tick = 0, pad = false): void {
    const mine = s?.players.get(String(me)), all = visible && s && mine && s.phase !== "ended" ? sideOf(s.players.values(), mine.team) : [], rows = all.filter((p) => p.id !== me); if (this.root.hidden === rows.length > 0) this.root.hidden = !rows.length; if (!rows.length) { if (this.touch) this.touch.hidden = true; return; }
    const people = rows.map((p) => {
      const h = health.get(p.id), now = p.alive ? Math.max(1, h?.health ?? HEALTH) : 0, full = Math.min(100, Math.round(now));
      return `<div class="${p.alive ? "" : "out"}${now > 0 && now <= 35 ? " low" : ""}" style="--mate:${mateColor(all, p)}"><b>${esc(p.name)}${p.bot ? ` <small>bot</small>` : ""}</b>${p.alive ? `${platesHtml(now)}<span class="hb"><i style="width:${full}%"></i></span>` : `<em>${p.connected ? "Out" : "Left"}</em>`}</div>`;
    }).join("");
    const line = s!.phase === "live" && !mine!.place ? purseLine(purse, rows.filter((p) => !p.alive && p.connected).map((p) => p.name), !mine!.alive, tick) : { text: "", ready: false };
    const html = people + (line.text ? `<p class="${line.ready ? "ready" : ""}">${line.ready && !isTouch ? `<kbd>${pad ? "D-pad right" : labelFor(boundKey(settings.bindings, "KeyJ"))}</kbd>` : ""}${esc(line.text)}</p>` : ""); if (this.touch) this.touch.hidden = !line.ready;
    if (html !== this.shown) { this.shown = html; this.root.innerHTML = html; }
  }
}
