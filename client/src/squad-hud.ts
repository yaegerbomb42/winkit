import { HEALTH, type MateRow } from "@winkit/shared";
import type { MatchState } from "./net";
import { mateColor, sideOf } from "./team-look";
import { esc } from "./text";

/** How the rest of the team is doing, in a few lines under the map. */
export class SquadHud {
  private readonly root = document.createElement("div"); private shown = "";
  constructor(hud: HTMLElement) { this.root.className = "squad"; this.root.hidden = true; hud.append(this.root); }
  draw(s: MatchState | null, me: number, health: ReadonlyMap<number, MateRow>, visible: boolean): void {
    const mine = s?.players.get(String(me)), all = visible && s && mine && s.phase !== "ended" ? sideOf(s.players.values(), mine.team) : [], rows = all.filter((p) => p.id !== me); if (this.root.hidden === rows.length > 0) this.root.hidden = !rows.length; if (!rows.length) return;
    const html = rows.map((p) => {
      const h = health.get(p.id), now = p.alive ? Math.max(1, h?.health ?? HEALTH) : 0, full = Math.min(100, Math.round(now)), over = Math.min(100, Math.max(0, Math.round((now - HEALTH) / 2)));
      return `<div class="${p.alive ? "" : "out"}${now > 0 && now <= 35 ? " low" : ""}" style="--mate:${mateColor(all, p)}"><b>${esc(p.name)}${p.bot ? ` <small>bot</small>` : ""}</b>${p.alive ? `<span class="hb"><i style="width:${full}%"></i><u style="width:${over}%"></u></span>` : `<em>${p.connected ? "Out" : "Left"}</em>`}</div>`;
    }).join("");
    if (html !== this.shown) { this.shown = html; this.root.innerHTML = html; }
  }
}
