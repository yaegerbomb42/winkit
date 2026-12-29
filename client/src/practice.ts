import { POWERS, STREAKS, WEAPONS, type ClientMessages } from "@winkit/shared";

type Give = ClientMessages["practice"]["give"];

/** Buttons for everything a practice room hands out. New weapons and rewards show up by themselves. */
export function practiceKit(ask: (give: Give, i: number) => void): HTMLElement {
  const rows: [string, Give, readonly string[]][] = [["Weapons", "weapon", WEAPONS.map((w) => w.name)], ["Rewards and vehicles", "streak", STREAKS.map((s) => s.name)], ["Drop a power crate", "crate", POWERS.map((p) => p.name)]], n = document.createElement("div");
  n.innerHTML = rows.map(([title, give, names]) => `<h3>${title}</h3><div class="picks" role="group" aria-label="${title}">${names.map((x, i) => `<button data-give="${give}" data-i="${i}">${x}</button>`).join("")}</div>`).join("")
    + `<div class="picks"><button data-give="target" data-i="0">Add a target</button><button data-give="supplies" data-i="0">Full health and powers</button></div>`;
  for (const b of n.querySelectorAll<HTMLElement>("button")) b.onclick = () => ask(b.dataset.give as Give, Number(b.dataset.i));
  return n;
}
