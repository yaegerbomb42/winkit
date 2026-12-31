import type { Terrain } from "../../../shared/src/terrain.ts";
/** Heights over a piece of country, and what covers it: 0 land, 1 water, 2 trail. */
export interface Sheet { x: number; z: number; step: number; w: number; hgt: number; h: Float32Array; kind: Uint8Array }
export function sheet(t: Terrain, x: number, z: number, step: number, w: number, hgt: number): Sheet {
  const h = new Float32Array(w * hgt), kind = new Uint8Array(w * hgt); for (let j = 0; j < hgt; j++) for (let i = 0; i < w; i++) { const px = x + i * step, pz = z + j * step, y = t.height(px, pz), k = j * w + i; h[k] = y; kind[k] = t.water(px, pz) > y ? 1 : t.trail(px, pz).core > 0.4 ? 2 : 0; } return { x, z, step, w, hgt, h, kind };
}
