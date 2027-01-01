import { sag, type WeaponDef } from "@winkit/shared";

/** Distances a scope may have a mark for, in metres. */
const MARKS = [50, 100, 150, 200, 250, 300] as const;
/** Pixels under the crosshair at which the first mark may be, and between two of them, so that they stay readable. */
const FIRST = 7, APART = 13;
/** Marks under the crosshair of a scope: where a falling round is at each distance. `fov` is the angle from top to bottom, in degrees, and `height` that of the picture in pixels. */
export function holdover(g: Pick<WeaponDef, "bullet" | "range">, fov: number, height: number): { metres: number; down: number }[] {
  const out: { metres: number; down: number }[] = [], scale = height / 2 / Math.tan((fov * Math.PI) / 360);
  for (const metres of MARKS) { const down = (sag(g, metres) / metres) * scale; if (g.bullet && metres <= g.range && down >= (out.at(-1)?.down ?? FIRST - APART) + APART && down < height * 0.38) out.push({ metres, down }); }
  return out;
}
/** Draws them while somebody looks through a scope. */
export class Holdover {
  private box = document.createElement("div"); private key = "";
  constructor() { this.box.id = "holdover"; this.box.hidden = true; document.body.append(this.box); }
  show(g: WeaponDef | null, fov: number): void {
    const key = g ? `${g.id} ${fov.toFixed(1)} ${innerHeight} ${g.bullet?.speed}` : ""; if (key === this.key) return; this.key = key; this.box.hidden = !g; if (!g) return;
    this.box.replaceChildren(...holdover(g, fov, innerHeight).map(({ metres, down }, i) => { const e = document.createElement("i"); e.style.transform = `translate(-50%, ${down.toFixed(1)}px)`; e.style.width = `${30 - i * 4}px`; e.textContent = String(metres); return e; }));
  }
}
