import { clamp } from "./rng.ts";

export type Sky = "overcast" | "rain" | "noon" | "evening" | "blue" | "night";
/** One turn of the sky, in minutes, the same for everybody. */
const DAY: [Sky, number][] = [["overcast", 9], ["rain", 6], ["overcast", 5], ["noon", 11], ["evening", 7], ["blue", 4], ["night", 4], ["blue", 3]];
export const DAY_MIN = DAY.reduce((n, d) => n + d[1], 0);
/** Two kinds of sky and how far it has turned from the first to the second. */
export function skyNow(ms: number): { a: Sky; b: Sky; t: number } { let m = (ms / 60000) % DAY_MIN; for (let i = 0; i < DAY.length; i++) { const [k, l] = DAY[i]!; if (m < l) { const t = Math.max(0, (m - (l - 1.5)) / 1.5); return { a: k, b: DAY[(i + 1) % DAY.length]![0], t: t * t * (3 - 2 * t) }; } m -= l; } return { a: "overcast", b: "overcast", t: 0 }; }

/** Degrees in the open at the height of the station. */
export const AIR: Record<Sky, number> = { overcast: 7, rain: 4, noon: 12, evening: 6, blue: 1, night: -3 };
export interface Around { y: number; roof: boolean; swim: boolean; speed: number; /** 0 to 1, by a fire. */ fire: number }
export const rainOf = (s: { a: Sky; b: Sky; t: number }): number => (s.a === "rain" ? 1 - s.t : 0) + (s.b === "rain" ? s.t : 0);
/** What it feels like, in degrees. Below FAIR a body loses warmth, above it warms up. */
export const FAIR = 3;
export const feels = (s: { a: Sky; b: Sky; t: number }, w: Around, wet: number): number => AIR[s.a] + (AIR[s.b] - AIR[s.a]) * s.t - Math.max(0, w.y - 125) * 0.016 + (w.roof ? 4 : 0) + clamp(w.speed, 0, 6) * 0.9 + w.fire * 34 - wet * 11 - (w.swim ? 22 : 0);
/** Seconds go by. A dry body in the open lasts most of a night; a wet one three minutes. */
export function chill(c: { warm: number; wet: number }, s: { a: Sky; b: Sky; t: number }, w: Around, dt: number): void {
  const rain = w.roof ? 0 : rainOf(s); c.wet = w.swim ? 1 : clamp(c.wet + (rain > 0.2 ? rain / 110 : -(1 + w.fire * 6 + (w.roof ? 0.5 : 0)) / 170) * dt, 0, 1);
  const d = feels(s, w, c.wet) - FAIR; c.warm = clamp(c.warm + clamp(d * 0.055, -1.1, 2.4) * dt, 0, 100);
}
/** How stiff the legs are, 0 to 1, and where the body stops mending itself. */
export const stiff = (warm: number): number => clamp((35 - warm) / 35, 0, 1);
export const COLD = 35, FIRE_REACH = 5.5, FIRE_WOOD = 5, FIRE_MIN = 6, FIRE_MOST = 20;
