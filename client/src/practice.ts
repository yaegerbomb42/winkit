import { LETHALS, POWERS, STREAKS, WEAPONS, type ClientMessages } from "@winkit/shared";

import { CAMERA_ART, streakArt } from "./streak-art";

type Give = ClientMessages["practice"]["give"];

/** What the warmup before a match hands out: things to shoot with, and nothing that would get in others' way. */
const WARMUP_GIVES: readonly Give[] = ["weapon", "lethal"];
/** Buttons for everything a practice room hands out, or only what a warmup does. New weapons and rewards show up by themselves. */
export function practiceKit(ask: (give: Give, i: number) => void, warmup = false): HTMLElement {
  const every: [string, Give, readonly string[], (((i: number) => string) | undefined)?][] = [["Weapons", "weapon", WEAPONS.map((w) => w.name)], ["Rewards and vehicles", "streak", STREAKS.map((s) => s.name), (i) => streakArt(STREAKS[i]!.id)], ["Lethals", "lethal", LETHALS.map((l) => l.name), warmup ? undefined : () => CAMERA_ART], ["Drop a power crate", "crate", POWERS.map((p) => p.name)]], n = document.createElement(warmup ? "details" : "div"), rows = warmup ? every.filter(([, give]) => WARMUP_GIVES.includes(give)) : every;
  n.innerHTML = (warmup ? "<summary>Pick a gun for the warmup</summary>" : "") + rows.map(([title, give, names, art]) => `<h3>${title}</h3><div class="picks${art ? " pictured" : ""}" role="group" aria-label="${title}">${names.map((x, i) => (give === "lethal" && !i ? "" : `<button data-give="${give}" data-i="${i}">${art?.(i) ?? ""}${x}</button>`)).join("")}</div>`).join("")
    + `<div class="picks">${warmup ? "" : `<button data-give="target" data-i="0">Add a target</button>`}<button data-give="supplies" data-i="0">Full health and powers</button></div>`;
  for (const b of n.querySelectorAll<HTMLElement>("button")) b.onclick = () => ask(b.dataset.give as Give, Number(b.dataset.i));
  return n;
}
