import { clamp } from "@winkit/shared";
import { settings } from "./settings";

/* What an eye or a camera adds to the picture: getting used to the light, the sun in your face, and tunnel vision under fire.
   None of it draws the scene again. Brightness is a number the renderer already has; the rest are two still layers that only fade and move. */

/** How much brighter a room looks once the eyes are used to it, and how fast they open up and squint, per second. */
export const INDOOR_GAIN = 1.24;
const OPEN_UP = 1.5, SQUINT = 3.4, MAX_GLARE = 0.4, GLARE_FROM = 0.86;
/** Sunlight below this is an overcast sky, which has no glare; at the second it is full. */
const DULL = 1.9, BRIGHT = 4.3;
const VIGNETTE = 0.42, UNDER_FIRE = 0.5, CALMS = 1.6;

/** The next brightness, from the present one. */
export const adapted = (gain: number, indoors: boolean, dt: number): number => { const to = indoors ? INDOOR_GAIN : 1; return gain + (to - gain) * (1 - Math.exp(-(to > gain ? OPEN_UP : SQUINT) * dt)); };
/** Strength of the sun's veil. `facing` is the cosine between the view and the sun. */
export function glare(facing: number, clear: boolean, sunlight: number): number { if (!clear || facing <= GLARE_FROM) return 0; const k = clamp((facing - GLARE_FROM) / (1 - GLARE_FROM), 0, 1); return MAX_GLARE * k * k * clamp((sunlight - DULL) / (BRIGHT - DULL), 0, 1); }

export interface Light { indoors: boolean; /** Whether the sun can be seen from here. */ sun: boolean; sunlight: number; facing: number; /** Where the sun is on the screen, or null behind you. */ at: { x: number; y: number } | null }
export class Lens {
  /** Multiplies the exposure of the sky in force. */ gain = 1;
  private stress = 0; private veil = 0; private shown = "";
  private readonly edge = document.querySelector<HTMLElement>("#lens")!; private readonly sun = document.querySelector<HTMLElement>("#glare")!;
  /** A round went by close: the edges of the view close in for a moment. */
  underFire(k = 0.35): void { this.stress = Math.min(1, this.stress + k); }
  /** `light` is null when nobody is looking out of their own eyes. */
  update(dt: number, light: Light | null): void {
    const on = settings.lens; this.stress = Math.max(0, this.stress - dt / CALMS); this.gain = on ? adapted(this.gain, !!light?.indoors, dt) : 1;
    const want = on && light?.at ? glare(light.facing, light.sun, light.sunlight) : 0; this.veil += (want - this.veil) * (1 - Math.exp(-9 * dt));
    const veil = this.veil < 0.004 ? 0 : this.veil, key = `${on ? (VIGNETTE + this.stress * UNDER_FIRE).toFixed(2) : 0}|${veil.toFixed(3)}`;
    if (key !== this.shown) { this.shown = key; const [edge, sun] = key.split("|"); this.edge.style.opacity = edge!; this.sun.style.opacity = sun!; }
    if (veil && light?.at) this.sun.style.transform = `translate(${light.at.x.toFixed(0)}px, ${light.at.y.toFixed(0)}px)`;
  }
}
