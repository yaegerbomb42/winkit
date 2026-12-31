import { MAT, box, type Mat } from "./collide.ts";
import type { Cache0, Item, Look, Prop, Site } from "./alder.ts";

export const LOOKMAT: Record<Look, Mat> = { concrete: MAT.concrete, concreteWet: MAT.concrete, plaster: MAT.concrete, brick: MAT.concrete, steel: MAT.steel, steelGreen: MAT.steel, rust: MAT.steel, corrugated: MAT.steel, grating: MAT.steel, wood: MAT.wood, glass: MAT.glass, asphalt: MAT.asphalt, none: MAT.steel };
export type Hole = [u0: number, u1: number, y0: number, y1: number];
export interface Kit { b: (look: Look, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw?: number, pitch?: number, roll?: number, mat?: Mat) => Item; c: (look: Look, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat?: Mat) => Item; prop: (model: string, x: number, y: number, z: number, yaw?: number, s?: number) => void; hull: (mat: Mat, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw?: number) => Item; wall: (look: Look, along: "x" | "z", at: number, a: number, z: number, y0: number, y1: number, th: number, holes?: Hole[]) => void; slope: (look: Look, x: number, z0: number, y0: number, z1: number, y1: number, w: number, th: number, steps?: number) => Item; cache: (kind: Cache0["kind"], x: number, y: number, z: number, yaw?: number) => void }
/** What builders of places work with. Everything is said in the place's own frame, which stands at `at` and is turned by `yaw`. */
export function kit(site: Site, at = { x: 0, y: 0, z: 0, yaw: 0 }, id = 0): Kit {
  const C = Math.cos(at.yaw), S = Math.sin(at.yaw), px = (x: number, z: number): number => at.x + x * C + z * S, pz = (x: number, z: number): number => at.z - x * S + z * C; let n = 0;
  const b: Kit["b"] = (look, x, y, z, sx, sy, sz, yaw = 0, pitch = 0, roll = 0, mat = LOOKMAT[look]) => { const it: Item = { s: box(px(x, z), at.y + y, pz(x, z), sx, sy, sz, mat, yaw + at.yaw, pitch, roll), look }; site.items.push(it); return it; };
  const c: Kit["c"] = (look, x0, y0, z0, x1, y1, z1, mat) => b(look, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, x1 - x0, y1 - y0, z1 - z0, 0, 0, 0, mat ?? LOOKMAT[look]);
  return { b, c,
    prop: (model, x, y, z, yaw = 0, s) => { site.props.push({ model, x: px(x, z), y: at.y + y, z: pz(x, z), yaw: yaw + at.yaw, ...(s ? { s } : {}) } satisfies Prop); },
    /** An invisible solid that belongs to a prop. */
    hull: (mat, x, y, z, sx, sy, sz, yaw = 0) => b("none", x, y, z, sx, sy, sz, yaw, 0, 0, mat),
    /** A wall along x or z with rectangular openings. */
    wall: (look, along, w, a, z, y0, y1, th, holes = []) => {
      const cut = [...new Set([a, z, ...holes.flatMap((h) => [h[0], h[1]])])].filter((u) => u >= a && u <= z).sort((p, q) => p - q);
      for (let i = 1; i < cut.length; i++) {
        const u0 = cut[i - 1]!, u1 = cut[i]!, mid = (u0 + u1) / 2, over = holes.filter((h) => h[0] < mid && h[1] > mid).sort((p, q) => p[2] - q[2]); let y = y0;
        for (const h of [...over, [0, 0, y1, y1] as Hole]) { if (h[2] - y > 0.02) { if (along === "x") c(look, u0, y, w - th / 2, u1, h[2], w + th / 2); else c(look, w - th / 2, y, u0, w + th / 2, h[2], u1); } y = Math.max(y, h[3]); }
      }
    },
    slope: (look, x, z0, y0, z1, y1, w, th, steps) => { const run = z1 - z0, len = Math.hypot(run, y1 - y0), p = -Math.atan2(y1 - y0, run), it = b(look, x, (y0 + y1) / 2 - th / 2 / Math.cos(p), (z0 + z1) / 2, w, th, len, 0, p); if (steps) it.steps = steps; return it; },
    cache: (kind, x, y, z, yaw = 0) => { site.caches.push({ id: id + n++, kind, x: px(x, z), y: at.y + y, z: pz(x, z), yaw: yaw + at.yaw }); },
  };
}
