import { FIT_SLOTS, gunsFor, type ClassSetup, type Fit, type GunSlot, type Perks } from "@winkit/shared";
import { RULES_TEXT, WORKSHOP, bodyHtml, isGunPage, type ClassView, type Page, type Workshop } from "./class-html";
import { activeClass, addClass, chooseClass, copyClass, deleteClass, editClass, moveClass, renameClass, type ClassSet } from "./classes";

export interface ClassScreen { set: ClassSet; pictures: readonly string[]; /** Keeps a change. False when it will be gone after a reload. */ keep: (s: ClassSet) => boolean; back: () => void; shop?: Workshop }

const three = (a: readonly number[]): Perks => [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0];
const four = (a: readonly number[]): Fit => [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0];
/** Another gun in this hand, with whatever of the old attachments also fits it. */
function changeGun(c: ClassSetup, hand: GunSlot, weapon: number, shop: Workshop): Partial<ClassSetup> {
  const old = c[hand];
  const fit = four(FIT_SLOTS.map((slot, i) => {
    const from = shop.parts(old.weapon, slot).find(p => p.id === old.fit[i]);
    return from ? shop.parts(weapon, slot).find(p => p.id === from.id && p.name === from.name)?.id ?? 0 : 0;
  }));
  return { [hand]: { weapon, fit } };
}
/** What the screen looks like after a press. Pure, so it can be tested without a page. */
export function press(v: ClassView, act: string): ClassView {
  const [what, a = "", b = ""] = act.split(":"), n = Number(a), set = v.set, c = activeClass(set), next = (s: ClassSet): ClassView => ({ ...v, set: s, sure: false });
  switch (what) {
    case "choose": return next(chooseClass(set, n));
    case "add": return next(addClass(set));
    case "copy": return next(copyClass(set));
    case "up": return next(moveClass(set, -1));
    case "down": return next(moveClass(set, 1));
    case "delete": return v.sure ? next(deleteClass(set)) : { ...v, sure: true };
    case "page": return { ...v, page: a as Page, slot: 0, sure: false };
    case "slot": return { ...v, slot: n, sure: false };
    case "gun": return isGunPage(v.page) && gunsFor(v.page).includes(n) ? next(editClass(set, changeGun(c, v.page, n, v.shop))) : v;
    case "stock": return isGunPage(v.page) ? next(editClass(set, { [v.page]: { ...c[v.page], fit: [0, 0, 0, 0] } })) : v;
    case "part": {
      if (!isGunPage(v.page) || !FIT_SLOTS[n] || !b) return v;
      const gun = c[v.page], id = Number(b);
      if (id !== 0 && !v.shop.parts(gun.weapon, FIT_SLOTS[n]!).some(p => p.id === id)) return v;
      return next(editClass(set, { [v.page]: { ...gun, fit: four(gun.fit.map((p, i) => i === n ? id : p)) } }));
    }
    case "lethal": return next(editClass(set, { lethal: n }));
    case "perk": return next(editClass(set, { perks: three(c.perks.map((p, i) => (i === n ? (p === Number(b) ? 0 : Number(b)) : p))) })); // Pressed again, it comes off
    default: return v;
  }
}
/** Where the focus goes when the button that had it is gone or cannot be pressed any more. */
const elsewhere = (v: ClassView): string => `choose:${v.set.active}`;
const SAID: Readonly<Record<string, (v: ClassView) => string>> = {
  stock: () => "All attachments removed", choose: (v) => `${activeClass(v.set).name} is the class you play`, add: () => "Class added", copy: (v) => `Copied as ${activeClass(v.set).name}`, up: (v) => `Now number ${v.set.active + 1}`, down: (v) => `Now number ${v.set.active + 1}`,
  delete: (v) => (v.sure ? "Press again to delete" : `Deleted. ${activeClass(v.set).name} is the class you play`),
};

/** Up to ten classes: which one to play, and what is in it. Every press is kept at once. */
export function openClasses(o: ClassScreen): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = `<div class="screen dimmed"><div class="panel season classes"><button class="btn fit back">Back</button><h2>Classes</h2><p class="sub">${RULES_TEXT}</p><p class="error" role="alert"></p><p class="sr" role="status"></p><div class="body"></div></div></div>`;
  const n = t.content.firstElementChild as HTMLElement, find = <T extends HTMLElement>(q: string): T => n.querySelector<T>(q)!, body = find(".body");
  let v: ClassView = { set: o.set, page: "primary", slot: 0, pictures: o.pictures, sure: false, shop: o.shop ?? WORKSHOP };
  const draw = (): void => { const saved = [".cls", ".guns", ".parts"].map(q => [q, body.querySelector(q)?.scrollTop ?? 0] as const);
    body.innerHTML = bodyHtml(v);
    for (const [q, y] of saved) { const list = body.querySelector(q); if (list) list.scrollTop = y; } };
  const go = (to: ClassView): void => { if (to.set !== v.set) find(".error").textContent = o.keep(to.set) ? "" : "This browser keeps nothing, so your classes last only until you close the page"; v = to; };
  const focus = (act: string): void => { const e = body.querySelector<HTMLElement>(`[data-do="${act}"]:not(:disabled)`) ?? body.querySelector<HTMLElement>(`[data-do="${elsewhere(v)}"]`); e?.focus({ preventScroll: true }); if (act === "add" || act === "copy") e?.scrollIntoView({ block: "nearest" }); };
  find(".back").onclick = o.back;
  body.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button[data-do]"); if (!b) return; const act = b.dataset.do!;
    go(press(v, act)); draw(); focus(act === "add" || act === "copy" ? elsewhere(v) : act); find("[role=status]").textContent = SAID[act.split(":")[0]!]?.(v) ?? "";
  });
  // A name is kept once it is finished, not letter by letter, so nobody's typing is corrected under their fingers
  body.addEventListener("change", (e) => { const i = e.target as HTMLInputElement; if (i.dataset.do !== "name") return; go({ ...v, set: renameClass(v.set, i.value) }); const to = (document.activeElement as HTMLElement | null)?.dataset.do; draw(); if (to) focus(to); });
  n.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.target as HTMLElement).dataset.do === "name") (e.target as HTMLElement).blur(); if (e.key === "Escape") { e.stopPropagation(); (document.activeElement as HTMLElement | null)?.blur(); o.back(); } });
  draw(); return n;
}
