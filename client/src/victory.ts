import { esc } from "./text";

/** What the winner walks under, and what the match paid whoever is looking. */
export interface VictoryCard { title: string; name: string; /** Small facts about the winner. */ facts: readonly string[]; /** I won, or my team did. */ mine: boolean; lines: readonly (readonly [string, number])[]; medals: readonly (readonly [string, number])[]; skip: string }
/** Milliseconds before the first reward lands, and between two of them. */
const FIRST = 1100, APART = 620, MOST_MEDALS = 4;

/** The rewards in the order they land, smallest first, so that it keeps getting better. */
export const payout = (lines: VictoryCard["lines"]): (readonly [string, number])[] => lines.filter(([, n]) => n > 0).sort((a, b) => a[1] - b[1]);
export function victoryHtml(c: VictoryCard): string {
  const pay = payout(c.lines), rows = pay.map(([t, n], i) => `<li style="--at:${FIRST + i * APART}ms"><span>${esc(t)}</span><b>+${n}</b></li>`).join("");
  const medals = c.medals.slice(0, MOST_MEDALS).map(([n, k], i) => `<em style="--at:${FIRST + (pay.length + i * 0.4) * APART}ms">${esc(n)}${k > 1 ? ` ×${k}` : ""}</em>`).join("");
  return `<div class="won-head"><small>${esc(c.title)}</small><h2>${esc(c.name)}</h2><p>${c.facts.map((f) => `<span>${esc(f)}</span>`).join("")}</p></div>${pay.length ? `<aside><strong data-total="${pay.reduce((n, [, x]) => n + x, 0)}">+0 <i>XP</i></strong><ul>${rows}</ul><p>${medals}</p></aside>` : ""}<footer>${esc(c.skip)}</footer>`;
}
/** Shows it and counts the XP up, one sound for each reward. Gives back what takes it away. */
export function showVictory(host: HTMLElement, c: VictoryCard, sound: (name: "medal" | "medalBig" | "xp", gain: number, rate: number) => void): () => void {
  const n = document.createElement("div"); n.className = `won${c.mine ? " mine" : ""}`; n.innerHTML = victoryHtml(c); host.append(n);
  const pay = payout(c.lines), total = n.querySelector("strong"); let sum = 0;
  const timers = pay.map(([, x], i) => setTimeout(() => {
    sum += x; if (total) { total.firstChild!.textContent = `+${sum} `; total.animate([{ transform: "scale(1.35)", filter: "brightness(2)" }, { transform: "none", filter: "none" }], { duration: 320, easing: "cubic-bezier(.2,.9,.3,1)" }); }
    sound(i === pay.length - 1 ? "medalBig" : "medal", 0.7, 0.9 + i * 0.12);
  }, FIRST + i * APART));
  return () => { for (const t of timers) clearTimeout(t); n.remove(); };
}
