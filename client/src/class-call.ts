import { TICK_RATE, type KitState } from "@winkit/shared";
import { isTouch } from "./settings";

const NONE: KitState = { ready: 0, sent: false, worn: false };
export interface CallLine { text: string; ready: boolean }
/** What the corner says about the class at this tick; empty when there is nothing to say. */
export function callLine(k: KitState, tick: number): CallLine {
  if (k.sent) return { text: "Your class is on its way", ready: false }; if (k.worn || k.ready <= 0) return { text: "", ready: false };
  const left = Math.ceil((k.ready - tick) / TICK_RATE); return left <= 0 ? { text: "Call in your class", ready: true } : { text: `Class in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`, ready: false };
}
/** The line and the button for calling a class in. `said` is told once when it may be called. */
export class ClassCall {
  private kit = NONE; private seen = ""; private was = false; private readonly line = document.createElement("div"); private touch: HTMLElement | null = null;
  constructor(private readonly said: () => void) { this.line.className = "clscall"; this.line.setAttribute("role", "status"); this.line.hidden = true; }
  /** Into the page, once the rest of what is on screen during a match has been built. */
  mount(hud: HTMLElement): void { hud.append(this.line); this.touch = document.querySelector<HTMLElement>("#touch [data-k]"); }
  tell(k: KitState): void { this.kit = k; }
  /** Whether it may be called right now. */
  get ready(): boolean { return this.was; }
  reset(): void { this.kit = NONE; this.was = false; this.draw(0, false, false); }
  /** Every frame; touches the page only when the text changes. */
  draw(tick: number, on: boolean, pad: boolean): void {
    const { text, ready } = on ? callLine(this.kit, tick) : { text: "", ready: false }, key = `${text}|${ready}|${pad}`; if (ready && !this.was) this.said(); if (on) this.was = ready; if (key === this.seen) return; this.seen = key;
    this.line.hidden = !text || (isTouch && ready); this.line.classList.toggle("ready", ready); this.line.innerHTML = ready ? `<kbd>${pad ? "D-pad right" : "H"}</kbd> ${text}` : text; if (this.touch) this.touch.hidden = !ready;
  }
}
