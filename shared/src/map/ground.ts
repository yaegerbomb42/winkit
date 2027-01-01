import type { Prop } from "./builder";
import { hash01 } from "../math";

/** Continuous across mesh splits and negative world coordinates. */
function field(x: number, z: number): number {
  const a = Math.floor(x), b = Math.floor(z);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const u = smooth(x - a), v = smooth(z - b);
  const row = (k: number) => (1 - u) * hash01(a + k * 4099) + u * hash01(a + 1 + k * 4099);
  return (1 - v) * row(b) + v * row(b + 1);
}

/** Dry, straw-coloured ridges alternate with cooler green hollows. Applied once
 * to existing vertices, including low settings. Heights and collision stay identical. */
export function meadow(x: number, z: number): number {
  return 0.7 * field(x / 37, z / 24) + 0.3 * field(x / 11, z / 13);
}

/** The physics bake sees trunks but not the foliage cards. Approximate the sky
 * obscured by overlapping crowns at ground level, without baking a fixed sun angle. */
export function canopy(props: readonly Prop[]) {
  const bins = new Map<number, Prop[]>();
  const cell = (n: number) => Math.floor(n / 10);
  const key = (i: number, j: number) => i + 4099 * j;
  for (const p of props) {
    if (p.kind === "bush" || p.kind === "rock") continue;
    const id = key(cell(p.x), cell(p.z));
    let bin = bins.get(id);
    if (!bin) bins.set(id, bin = []);
    bin.push(p);
  }
  return (x: number, y: number, z: number) => {
    let shade = 0;
    for (let i = cell(x - 10); i <= cell(x + 10); i++) for (let j = cell(z - 10); j <= cell(z + 10); j++) {
      const bin = bins.get(key(i, j));
      if (!bin) continue;
      for (const p of bin) {
        if (Math.abs(y - p.y) > 1) continue;
        const radius = p.size * (p.kind === "oak" ? 6 : p.kind === "tree" ? 4.8 : 4);
        const f = Math.max(0, 1 - ((x - p.x) ** 2 + (z - p.z) ** 2) / (radius * radius));
        shade += f * f * (p.kind === "birch" ? 0.09 : 0.14);
      }
    }
    return 1 - Math.min(0.25, shade);
  };
}
