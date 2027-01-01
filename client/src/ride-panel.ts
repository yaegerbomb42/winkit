import { MOVE, VEHICLES, type SimState } from "@winkit/shared";

/** What a driver reads off: the vehicle, its speed, and what is left of the boost. Takes the place of the gun in the corner. */
export class RidePanel {
  readonly root = document.createElement("div"); private readonly name: HTMLElement; private readonly speed: HTMLElement; private readonly boost: HTMLElement; private seen = "";
  constructor() {
    this.root.className = "ridepanel"; this.root.hidden = true; this.root.innerHTML = `<b></b><p><strong></strong><small>km/h</small></p><u><i></i></u><span></span>`;
    const q = (s: string): HTMLElement => this.root.querySelector(s)!; this.name = q("span"); this.speed = q("strong"); this.boost = q("i"); q("b").remove();
  }
  draw(s: SimState | null): void {
    const v = s && VEHICLES[s.ride]; if (this.root.hidden === !!v) this.root.hidden = !v; if (!s || !v) return;
    const kmh = Math.round(Math.hypot(s.vx, s.vz) * 3.6), left = Math.round((s.tac / MOVE.tacTime) * 50) * 2, key = `${s.ride}|${kmh}|${left}|${s.sprint}`; if (key === this.seen) return; this.seen = key;
    this.name.textContent = v.name; this.speed.textContent = String(kmh); this.boost.style.width = `${left}%`; this.root.classList.toggle("lit", s.sprint === 2);
  }
}
