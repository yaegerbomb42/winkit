import type { AudioSystem } from "./audio";
import { Dares } from "./dares";
import { HEAT_NAMES, Overdrive } from "./overdrive";
import { levelOf, type Rewards } from "./rewards";
import type { ServerMessages } from "@winkit/shared";
import { settings } from "./settings";

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Orbs per kill at most, how long they fly, and how many embers rise at full heat. */
const ORBS = { most: 12, ms: 620 }, EMBERS = 14;
const div = (cls: string, html = ""): HTMLElement => { const e = document.createElement("div"); e.className = cls; e.innerHTML = html; return e; };

/**
 * Three things that keep a match loud: Overdrive (heat on the screen edge, with a beat), dares (one small goal
 * after another) and XP that flies out of whoever you beat into a level bar. All of it is show; none of it changes play.
 */
export class Energy {
  readonly drive = new Overdrive(); readonly dares = new Dares();
  private edge = div("drive"); private dare = div("dare", "<small></small><b></b><i><u></u></i>"); private bar = div("lvlbar", "<b></b><i><u></u></i>"); private orbs = div("orbs"); private shown = ""; private shownXp = 0; private level = 0; private seenHeat = -1;

  /** Only the latest stays: two quick kills would lay one name over the other. */
  private banner: HTMLElement | null = null;
  constructor(private audio: AudioSystem, private rewards: Rewards) {
    for (let i = 0; i < EMBERS; i++) { const s = document.createElement("s"); s.style.cssText = `left:${(i < EMBERS / 2 ? Math.random() * 16 : 84 + Math.random() * 16).toFixed(1)}%;animation-duration:${(1.4 + Math.random() * 1.6).toFixed(2)}s;animation-delay:${(-Math.random() * 3).toFixed(2)}s`; this.edge.append(s); }
  }
  /** Puts its parts on the HUD. */
  mount(hud: HTMLElement): void { hud.append(this.edge, this.dare, this.bar, this.orbs); }
  reset(): void { this.drive.reset(); this.dares.reset(); this.orbs.replaceChildren(); this.shownXp = this.total; this.level = levelOf(this.shownXp).level; }
  died(): void { this.drive.reset(); }

  hit(m: ServerMessages["hit"], now: number): void { this.heat(this.drive.hit(m.damage, now)); this.pay(this.dares.hit(m.region)); }
  /** `at` is where the victim was on screen, if they were on it. */
  kill(m: ServerMessages["kill"], tier: number, xp: number, at: { x: number; y: number } | null, now: number): void { this.heat(this.drive.kill(tier, now)); this.fly(xp, at); this.pay(this.dares.kill(m, now)); }
  crate(): void { this.pay(this.dares.crate()); }
  pickup(): void { this.pay(this.dares.pickup()); }
  survivedBlast(): void { this.pay(this.dares.survivedBlast()); }

  private get total(): number { return this.rewards.career.xp + this.rewards.xp; }
  private heat(level: number): void { if (!level || !settings.energy) return; this.audio.play("riser", 0.22 + level * 0.06, 0.9 + level * 0.12); const b = div("heatup", HEAT_NAMES[level]); this.banner?.remove(); this.banner = b; this.edge.after(b); b.animate([{ opacity: 0, transform: "scale(1.8)" }, { opacity: 1, transform: "scale(1)", offset: 0.12 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], 1300).onfinish = () => b.remove(); }
  private pay(xp: number): void {
    if (!xp) return; this.rewards.dare(xp); if (!settings.energy) return; this.audio.play("medal", 0.4, 1.12); this.shown = ""; const r = this.dare.getBoundingClientRect(); this.fly(xp, { x: r.left + 20, y: r.top + 20 });
    if (!calm) this.dare.animate([{ background: "rgb(240 201 135 / .75)", transform: "scale(1.08)" }, { background: "rgb(12 14 15 / .42)", transform: "none" }], 650);
  }
  /** XP leaves the victim as sparks of light and lands in the level bar. */
  private fly(xp: number, from: { x: number; y: number } | null): void {
    if (!settings.energy || calm || !from) return; const r = this.bar.getBoundingClientRect(), n = Math.min(ORBS.most, 3 + Math.floor(xp / 40)); if (!r.width) return;
    for (let i = 0; i < n; i++) {
      const o = document.createElement("i"), dx = (Math.random() - 0.5) * 170, dy = (Math.random() - 0.7) * 130, x = r.left + r.width * Math.random(), y = r.top + r.height / 2; this.orbs.append(o);
      o.animate([{ transform: `translate(${from.x}px,${from.y}px) scale(.4)`, opacity: 1 }, { transform: `translate(${from.x + dx}px,${from.y + dy}px) scale(1.2)`, opacity: 1, offset: 0.35, easing: "cubic-bezier(.6,0,.9,.5)" }, { transform: `translate(${x}px,${y}px) scale(.5)`, opacity: 0.9 }], { duration: ORBS.ms + i * 38, easing: "cubic-bezier(.1,.7,.4,1)" }).onfinish = () => { o.remove(); if (i % 2 === 0) this.audio.play("xp", 0.22, 0.9 + (i / n) * 0.7); };
    }
  }
  /** Every frame. `on` is whether you are alive in a running match. */
  update(now: number, dt: number, on: boolean): void {
    const show = on && settings.energy; for (const e of [this.edge, this.dare, this.bar, this.orbs]) if (e.hidden === show) e.hidden = !show;
    this.drive.update(now, dt); if (!show) { this.shownXp = this.total; return; }
    const lv = this.drive.level, h = Math.round(this.drive.heat * 20) / 20; if (h !== this.seenHeat) { this.seenHeat = h; this.edge.style.setProperty("--h", String(h)); this.edge.className = `drive l${lv}`; }
    if (this.drive.beat(now)) { this.audio.play("pulse", 0.1 + lv * 0.05); if (!calm) this.edge.animate([{ filter: "brightness(1.7)" }, { filter: "none" }], 300); }
    const d = this.dares, key = `${d.now.id}${d.have}`; if (key !== this.shown) { this.shown = key; this.dare.children[0]!.textContent = `Dare ${d.done + 1}`; this.dare.children[1]!.textContent = d.now.goal > 1 ? `${d.now.text} (${d.have}/${d.now.goal})` : d.now.text; (this.dare.querySelector("u") as HTMLElement).style.width = `${(d.have / d.now.goal) * 100}%`; }
    this.fill(dt);
  }
  private fill(dt: number): void {
    const to = this.total, left = to - this.shownXp; if (left <= 0 && this.level) return; this.shownXp = left < 1 ? to : this.shownXp + left * (1 - Math.exp(-3.2 * dt)); const l = levelOf(this.shownXp);
    if (this.level && l.level > this.level) { this.audio.play("levelUp", 0.55); this.bar.animate([{ filter: "brightness(3)", transform: "translateX(-50%) scale(1.25)" }, { filter: "none", transform: "translateX(-50%)" }], 800); }
    this.level = l.level; this.bar.firstElementChild!.textContent = `Level ${l.level}`; (this.bar.querySelector("u") as HTMLElement).style.width = `${((l.into / l.need) * 100).toFixed(1)}%`;
  }
}
