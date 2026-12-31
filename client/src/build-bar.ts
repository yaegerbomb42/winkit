import { KIND, KINDS, TICK_RATE, chargesLeft, type BuildRules, type Refusal } from "@winkit/shared";
import type { BuildMode } from "./build-mode";

const NAMES: Readonly<Record<keyof typeof KIND, string>> = { wall: "Wall", half: "Half wall", doorway: "Doorway", window: "Window", floor: "Floor", ramp: "Ramp", roof: "Roof" };
/** One small drawing for each piece, in the order of KIND. */
const DRAWN = ["M4 4h16v16H4z", "M4 12h16v8H4z", "M4 4h16v16h-5V10H9v10H4z", "M4 4h16v16H4zM9 9v5h6V9z", "M2 15l10-5 10 5-10 5z", "M3 20L21 5v15z", "M2 18L12 6l10 12z"];
const WHY: Readonly<Record<Refusal, string>> = {
  now: "You cannot build right now", reach: "Too far away", map: "Something is in the way", taken: "Something stands there already", support: "Nothing here to hold it up",
  person: "Somebody is in the way", item: "Something to pick up lies there", charges: "Out of building charges", full: "This match has no room for more pieces",
};
export const whyNot = (why: Refusal): string => WHY[why];
/** How far the next charge is, 0 to 1. */
export function nextCharge(full: number, tick: number, r: BuildRules): number {
  const each = Math.max(1, Math.round(r.recharge * TICK_RATE)), wait = Math.max(0, full - tick); return chargesLeft(full, tick, r) >= r.charges ? 1 : 1 - (((wait - 1) % each) + 1) / each;
}

/** What can be built and with how many charges, along the bottom of the screen. */
export class BuildBar {
  private box = document.createElement("div"); private meter: HTMLElement; private count: HTMLElement; private seen = "";
  /** `touch`: the pieces are buttons then, and live where fingers are listened to. */
  constructor(home: HTMLElement, private readonly touch: boolean) {
    this.box.className = "build"; const names = Object.values(NAMES);
    this.box.innerHTML = `<div class="kinds">${Array.from({ length: KINDS }, (_, k) => `<div data-g="pick:${k}" title="${names[k]}"><svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="${DRAWN[k]}"/></svg>${touch ? "" : `<kbd>${k + 1}</kbd>`}</div>`).join("")}</div><div class="tank" ${touch ? `data-g="toggle" role="button" aria-label="Build"` : ""}><b></b><i><u></u></i><span></span></div>`;
    this.count = this.box.querySelector("b")!; this.meter = this.box.querySelector("u")!; home.append(this.box);
  }
  hide(): void { if (!this.box.hidden) this.box.hidden = true; }
  /** Every frame; touches the page only where something changed. */
  draw(mode: BuildMode, tick: number, on: boolean, pad: boolean): void {
    if (this.box.hidden) this.box.hidden = false; const left = mode.left(tick), next = Math.round(mode.nextCharge(tick) * 20) * 5, key = `${left},${next},${on},${mode.kind},${pad},${mode.rules.charges}`; if (key === this.seen) return; this.seen = key;
    this.box.classList.toggle("on", on); this.box.classList.toggle("empty", left === 0); this.count.textContent = String(left); this.meter.style.width = `${next}%`;
    this.box.querySelector(".tank span")!.textContent = this.touch ? (on ? "Done" : "Build") : on ? `${Object.values(NAMES)[mode.kind]}. ${pad ? "RT place, X turn, D-pad left done" : "Click to place, R to turn, Q done"}` : `${pad ? "D-pad left" : "Q"} to build`;
    for (const [k, e] of [...this.box.querySelectorAll(".kinds > div")].entries()) e.classList.toggle("in", on && k === mode.kind);
  }
}
