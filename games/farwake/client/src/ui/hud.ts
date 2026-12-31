import type { Near } from "../world.ts";
import type { EventState } from "../../../shared/src/protocol.ts";
import type { Plan } from "../../../shared/src/stitch.ts";
import { SHAPE_NAMES, type Shape } from "../../../shared/src/stitch.ts";
import type { Goods } from "../../../shared/src/items.ts";
import { keyName, keysOf, settings, type Action } from "../settings.ts";
import { $, el, esc, ICON, MARK } from "./dom.ts";

const key = (a: Action): string => `<kbd>${esc(keyName(keysOf(a)[0]))}</kbd>`;
export interface Mark { x: number; y: number; z: number; label: string; cls: string; until: number }
/** The few things worth knowing in play. Each writes to the page only when it has changed. */
export class Hud {
  private h: Record<string, HTMLElement> = {}; private was = new Map<string, string>(); private ticks: { e: HTMLElement; a: number }[] = []; private notes = new Map<string, number>(); private hintT = 0; marks: Mark[] = []; private markE: HTMLElement[] = [];
  constructor(readonly root: HTMLElement) {
    root.innerHTML = `<div class="scope" hidden></div><div class="sight"><i></i><i></i><i></i><i></i></div><div class="hitmark"><i></i><i></i><i></i><i></i></div><div class="hurtdir"></div><div class="compass" aria-hidden="true"></div><div class="event" hidden></div><div class="mates"></div><div class="notes"></div><div class="stitch" hidden></div><div class="prompt" hidden></div><div class="hint" hidden></div>
<div class="vital"><div class="n">100</div><div class="hp"><i style="width:100%"></i></div><div class="goods"></div></div><div class="ammo"><div class="big"></div><div class="rack"></div><div class="nm"></div></div><div class="overlay" hidden></div>`;
    for (const c of root.children) this.h[(c as HTMLElement).className] = c as HTMLElement; const names: Record<number, string> = { 0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW" };
    for (let a = 0; a < 360; a += 15) { const s = document.createElement("span"); s.textContent = names[a] ?? String(a); if (!names[a]) s.className = "t"; this.h.compass!.append(s); this.ticks.push({ e: s, a }); }
  }
  private put(k: string, v: string, f: () => void): void { if (this.was.get(k) === v) return; this.was.set(k, v); f(); }
  private html(k: string, v: string, e = this.h[k]!): void { this.put(k, v, () => { e.innerHTML = v; }); }
  private show(k: string, on: boolean): void { this.put(`${k}?`, String(on), () => { this.h[k]!.hidden = !on; }); }
  heading(yaw: number, x: number, z: number): void {
    const face = ((-yaw * 180) / Math.PI + 360) % 360, w = this.h.compass!.clientWidth || 440, per = w / 130, put = (e: HTMLElement, a: number): void => { let d = a - face; if (d > 180) d -= 360; if (d < -180) d += 360; e.style.display = Math.abs(d) > 70 ? "none" : ""; e.style.left = `${w / 2 + d * per}px`; };
    for (const t of this.ticks) put(t.e, t.a); const now = performance.now(); this.marks = this.marks.filter((m) => m.until > now); while (this.markE.length < this.marks.length) { const s = document.createElement("span"); this.h.compass!.append(s); this.markE.push(s); }
    this.markE.forEach((e, i) => { const m = this.marks[i]; if (!m) { e.style.display = "none"; return; } if (e.dataset.c !== m.cls) { e.dataset.c = m.cls; e.className = `m ${m.cls}`; e.innerHTML = m.cls === "o" ? `<svg viewBox="0 0 10 10"><path d="M5 0 10 5 5 10 0 5z"/></svg>` : m.cls === "mate" ? `<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="3.600"/></svg>` : `<svg viewBox="0 0 10 10"><path d="M5 0l5 9H0z"/></svg>`; } put(e, ((Math.atan2(m.x - x, -(m.z - z)) * 180) / Math.PI + 360) % 360); });
  }
  sight(gap: number, on: boolean, stitch: boolean): void { this.put("gap", gap.toFixed(0), () => this.h.sight!.style.setProperty("--g", `${gap.toFixed(0)}px`)); this.put("sighton", `${on}${stitch}`, () => { this.h.sight!.style.opacity = on ? "1" : "0"; this.h.sight!.classList.toggle("stitch", stitch); }); }
  scope(on: boolean): void { this.show("scope", on); }
  hit(down: boolean): void { const e = this.h.hitmark!; e.classList.remove("on", "down"); void e.offsetWidth; e.classList.add("on"); if (down) e.classList.add("down"); }
  hurt(angle: number): void { const i = document.createElement("i"); i.style.transform = `rotate(${angle}rad)`; this.h.hurtdir!.append(i); setTimeout(() => i.remove(), 1200); }
  health(hp: number): void { const n = Math.max(0, Math.ceil(hp)); this.put("hp", String(n), () => { const v = this.h.vital!; $(".n", v).textContent = String(n); $<HTMLElement>(".hp i", v).style.width = `${n}%`; $(".hp", v).classList.toggle("low", n < 35); }); }
  goods(g: Goods, need?: Partial<Goods>): void { const one = (k: "metal" | "timber" | "aggregate" | "dressings"): string => `<span class="${need && (need[k] ?? 0) > g[k] ? "short" : ""}">${ICON[k]}${g[k]}</span>`; this.html("goods", one("metal") + one("timber") + one("aggregate") + one("dressings"), $(".goods", this.h.vital!)); }
  ammo(n: number, rest: number, mag: number, out: boolean, name: string): void { const v = `${n}/${rest}/${mag}/${out}`; this.put("ammo", v, () => { const a = this.h.ammo!, big = $(".big", a); big.innerHTML = `${n}<small>${rest}</small>`; big.classList.toggle("low", n <= mag * 0.2); $(".rack", a).innerHTML = out ? "" : Array.from({ length: Math.min(50, mag) }, (_, i) => `<i class="${i < mag - n ? "e" : ""}"></i>`).join(""); }); this.put("gunname", name, () => { $(".nm", this.h.ammo!).textContent = name; }); }
  prompt(n: Near | null, held = 0): void { if (!n || !n.text) { if (n?.part) { const p = n.part, w = Math.round((p.hp / p.max) * 100); this.show("prompt", true); this.html("prompt", w < 100 ? `${key("mend")} Mend <span class="num">${w}%</span>` : `<span class="dim">${p.owner === "me" ? "Yours" : `Built by ${esc(p.name)}`}</span>`); return; } this.show("prompt", false); return; } this.show("prompt", true); this.html("prompt", `${key("use")} ${esc(n.text)}${held > 0 ? `<i class="hold" style="width:${Math.round(held * 100)}%"></i>` : ""}`); }
  stitch(on: boolean, shape: Shape, p: Plan | null): void { this.show("stitch", on); if (!on) return; const c = p?.cost, line = c ? `<div class="cost">${(["metal", "timber", "aggregate"] as const).filter((k) => c[k]).map((k) => `<span>${ICON[k]} ${c[k]}</span>`).join("")}</div>` : ""; this.html("stitch", `<b>${esc(shape === "auto" && p && p.shape !== "auto" ? SHAPE_NAMES[p.shape] : SHAPE_NAMES[shape])}</b>${p ? (p.ok ? `${line}<span class="ok">Holds. Let go to set</span>` : `<span class="why">${esc(p.why)}</span>`) : `<span class="dim">${key("stitch")} hold and sweep &nbsp; ${key("next")} shape</span>`}`); }
  event(e: EventState, now: number): void { const on = e.phase !== "quiet"; this.show("event", on); if (!on) return; const box = (ok: boolean, t: string): string => `${ok ? ICON.check : ICON.x} ${t}`; this.html("event", e.phase === "called" ? `<b>Turbine, Alder Reach</b><span>${box(!!e.hoist, "Sluice on the dam")} &nbsp; ${box(!!e.breaker, "Breaker upstairs")}</span>` : e.phase === "power" ? `<b>Hold the hall</b><div class="bar"><i style="width:${Math.round((e.held / e.need) * 100)}%"></i></div>` : `<b>Workshop open</b><span class="num">${Math.max(0, Math.round((e.until - now) / 1000))} s</span>`); }
  mates(l: { name: string; hp: number; down: boolean }[]): void { this.html("mates", l.map((m) => `<div><b>${esc(m.name)}${m.down ? ", down" : ""}</b><div class="hp ${m.down ? "low" : ""}"><i style="width:${m.hp}%"></i></div></div>`).join("")); }
  note(text: string, kind = "note"): void { const t = performance.now(); if ((this.notes.get(text) ?? -1e9) > t - 2500) return; this.notes.set(text, t); const p = el(`<p class="${kind}">${kind === "learn" ? "Learned: " : ""}${esc(text)}</p>`), n = this.h.notes!; n.append(p); while (n.children.length > 4) n.firstElementChild!.remove(); setTimeout(() => p.remove(), kind === "radio" || kind === "learn" ? 7000 : 3800); if (kind !== "note") $("#live").textContent = text; }
  /** Where somebody has walked into: large, quiet and soon gone. */
  place(name: string, text: string): void { this.root.querySelector(".place")?.remove(); const p = el(`<div class="place" role="status"><b>${esc(name)}</b><span>${esc(text)}</span></div>`); this.root.append(p); setTimeout(() => p.remove(), 5200); }
  hint(html: string, secs = 6): void { this.html("hint", html); this.show("hint", true); this.hintT = performance.now() + secs * 1000; }
  tick(): void { if (this.hintT && performance.now() > this.hintT) { this.hintT = 0; this.show("hint", false); } }
  overlay(text: string | null): void { this.show("overlay", text !== null); if (text !== null) this.put("ov", text, () => { this.h.overlay!.textContent = text; }); }
  static key = key; static mark = MARK; size(): void { this.root.style.setProperty("--hud", String(settings.hud)); }
}
