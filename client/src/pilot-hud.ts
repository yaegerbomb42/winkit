import { isTouch } from "./settings";

const KEYS = "[Fire] Set it off   [Space] Up   [C] Down   [Shift] Faster   [E] Leave it", PAD = "[RT] Set it off   [A] Up   [B] Down   [L3] Faster   [D-pad] Leave it", TOUCH = "FIRE sets it off   JUMP up   DUCK down   USE leaves it";

/** The picture around the view from a drone: a frame, its battery, its state, and what the controls do. */
export class PilotHud {
  private root = document.createElement("div"); private battery: HTMLElement; private hull: HTMLElement; private snow: HTMLElement; private keys: HTMLElement; private word: HTMLElement;
  constructor(hud: HTMLElement) {
    this.root.className = "pilot"; this.root.hidden = true; this.root.innerHTML = `<div class="snow"></div><div class="frame"><i></i><i></i><i></i><i></i></div><div class="aim"></div><b class="word"></b><div class="gauges"><span>Battery</span><u><i class="bat"></i></u><span>Drone</span><u><i class="hull"></i></u></div><p></p>`; hud.append(this.root);
    const q = (s: string) => this.root.querySelector(s) as HTMLElement; this.battery = q(".bat"); this.hull = q(".hull"); this.snow = q(".snow"); this.keys = q("p"); this.word = q(".word");
  }
  draw(g: { battery: number; health: number; noise: number; gone: boolean } | null, pad: boolean): void {
    this.root.hidden = !g; if (!g) return; const put = (e: HTMLElement, t: string) => { if (e.textContent !== t) e.textContent = t; };
    this.battery.style.width = `${Math.round(g.battery * 100)}%`; this.battery.classList.toggle("low", g.battery < 0.25); this.hull.style.width = `${Math.round(g.health * 100)}%`; this.hull.classList.toggle("low", g.health < 0.4); this.snow.style.opacity = String(g.gone ? 0.85 : g.noise * 0.6);
    put(this.word, g.gone ? "Signal lost" : g.noise > 0 ? "Weak signal. Turn back" : ""); put(this.keys, g.gone ? "" : isTouch ? TOUCH : pad ? PAD : KEYS);
  }
}
