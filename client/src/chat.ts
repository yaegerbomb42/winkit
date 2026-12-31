import { CHAT, type ChatLine } from "@winkit/shared";
import { isTouch } from "./settings";
import { esc } from "./text";

/** Milliseconds a line stays on screen during play, and how many are shown there at once. */
const STAY = 9000;
export interface ChatHost { send(text: string, team: boolean): void; /** Whether there is a team to talk to apart from everybody else. */ team(): boolean; me(): number; muted(id: number): boolean; /** The keys go to the box now: let go of everything. */ typing(): void; on(): boolean }
/** One line as it is put on the page. Whatever people wrote is escaped here, whoever cleaned it before. */
export const lineHtml = (l: ChatLine, me: number): string => (l.id ? `${l.team ? `<em class="own">Team</em> ` : ""}<b class="${l.id === me ? "me" : `c${l.id % 6}`}">${esc(l.name)}</b> ${esc(l.text)}` : `<i>${esc(l.text)}</i>`);

/**
 * Talking by text, from the moment you join until you leave. While the mouse is free the box sits in the panel on
 * screen; during play it is a few fading lines in the corner until Enter opens it.
 */
export class ChatBox {
  readonly root = document.createElement("section"); private readonly log: HTMLElement; private readonly input: HTMLInputElement; private lines: ChatLine[] = []; private joined = false; private readonly scope: HTMLButtonElement; private own = true;
  constructor(private readonly h: ChatHost, private readonly home: HTMLElement) {
    this.root.className = "chat"; this.root.setAttribute("aria-label", "Match chat"); this.root.hidden = true;
    this.root.innerHTML = `<div class="lines" role="log" aria-live="polite"></div><form><button class="btn fit scope" type="button" hidden></button><input type="text" maxlength="${CHAT.length}" autocomplete="off" aria-label="Message to everybody in the match" placeholder="${isTouch ? "Say something" : "Press Enter to chat"}"><button class="btn fit">Send</button></form><button class="open" type="button">CHAT</button>`;
    this.log = this.root.querySelector(".lines")!; this.input = this.root.querySelector("input")!; this.scope = this.root.querySelector<HTMLButtonElement>(".scope")!; this.scope.onclick = () => { this.own = !this.own; this.input.focus({ preventScroll: true }); this.label(); }; home.append(this.root);
    this.root.querySelector("form")!.addEventListener("submit", (e) => { e.preventDefault(); const text = this.input.value.trim(); if (text) this.h.send(text, this.own && this.h.team()); this.input.value = ""; if (!this.docked) this.close(); });
    this.input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") this.close(); if (e.key === "Tab" && this.h.team()) { e.preventDefault(); this.own = !this.own; this.label(); } else if (e.key === "Tab" && !this.docked) e.preventDefault(); });
    this.input.addEventListener("focus", () => { this.label(); this.root.classList.add("typing"); this.h.typing(); }); this.input.addEventListener("blur", () => this.root.classList.remove("typing"));
    this.root.querySelector<HTMLElement>(".open")!.onclick = () => this.open();
  }
  /** Who reads what is written next. Tab or the button changes it. */
  label(): void { const team = this.h.team(); if (this.scope.hidden === team) this.scope.hidden = !team; const to = this.own ? "Team" : "All"; if (this.scope.textContent !== to) { this.scope.textContent = to; this.scope.title = this.own ? "Only your team reads this" : "Everybody in the match reads this"; } }
  private get docked(): boolean { return this.root.parentElement !== this.home; }
  /** Into the panel on screen, or back to the corner. What was being typed stays, and so does the cursor. */
  dock(into: HTMLElement | null): void { const to = into ?? this.home; if (this.root.parentElement === to) return; const typing = document.activeElement === this.input; to.append(this.root); this.log.scrollTop = this.log.scrollHeight; if (typing && into) this.input.focus({ preventScroll: true }); }
  open(): void { if (this.root.hidden) return; this.root.classList.add("typing"); this.input.focus({ preventScroll: true }); this.log.scrollTop = this.log.scrollHeight; }
  private close(): void { this.input.blur(); this.root.classList.remove("typing"); }
  /** What was said before we came. */
  start(lines: readonly ChatLine[]): void { this.joined = true; this.lines = [...lines]; this.redraw(); }
  stop(): void { this.joined = false; this.lines = []; this.log.replaceChildren(); this.input.value = ""; this.close(); this.root.hidden = true; }
  /** Somebody was muted or heard again, or chat was switched on or off. */
  redraw(): void { this.root.hidden = !this.joined || !this.h.on(); this.log.replaceChildren(); for (const l of this.lines) this.put(l, true); }
  /** Whether it was shown. */
  add(line: ChatLine): boolean { this.lines = [...this.lines, line].slice(-CHAT.keep); return this.put(line, false); }
  private put(line: ChatLine, old: boolean): boolean {
    if (this.h.muted(line.id)) return false; const p = document.createElement("p"), low = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 40; p.innerHTML = lineHtml(line, this.h.me()); if (old) p.className = "old"; else setTimeout(() => p.classList.add("old"), STAY);
    this.log.append(p); while (this.log.childElementCount > CHAT.keep) this.log.firstElementChild!.remove(); if (low || line.id === this.h.me()) this.log.scrollTop = this.log.scrollHeight; return true;
  }
}
