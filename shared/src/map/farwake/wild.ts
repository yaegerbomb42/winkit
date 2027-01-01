import { FUEL } from "../../scenery";
import type { MapBox, MapBuilder, Prop } from "../builder";
import { crate, jersey, sandbags } from "../props";

/* What grows and lies between Farwake's places, and where people and field kits start: whatever the builders left open. */
export interface Plot { x: number; z: number; hx: number; hz: number }
interface Solid extends Plot { c: number; s: number }
const TRIES = { spruce: 1500, birch: 160, rock: 260, bush: 420, cover: 70 } as const, GRID = 21, EDGE = 4;
/** Where people fight, and so where drums of fuel make sense. */
const FUEL_STOPS = [[12, 12], [34, -44], [-74, 20], [-60, 82], [82, 74], [116, -18], [10, 92], [-108, -56], [118, 16], [60, 36], [-30, 34]] as const;

export function dress(b: MapBuilder, plots: readonly Plot[], r: () => number): void {
  const { x: X, z: Z } = b.map.bounds, high = (q: MapBox): number => (q.sy * Math.cos(q.pitch) + q.sz * Math.abs(Math.sin(q.pitch))) / 2, solid: Solid[] = b.map.boxes.filter((q) => q.move && q.y + high(q) > 0.25 && q.y - high(q) < 2.4 && Math.max(q.sx, q.sz) < 120).map((q) => ({ x: q.x, z: q.z, c: Math.cos(q.yaw), s: Math.sin(q.yaw), hx: q.sx / 2, hz: (q.sz / 2) * Math.cos(q.pitch) + Math.abs(q.sy * Math.sin(q.pitch)) }));
  const flat = b.map.boxes.filter((q) => q.mat === "asphalt" || (q.mat === "dirt" && q.sy < 0.05)), within = (q: Plot, x: number, z: number, by: number): boolean => Math.abs(x - q.x) < q.hx + by && Math.abs(z - q.z) < q.hz + by;
  const open = (x: number, z: number, by: number): boolean => Math.abs(x) < X - by - EDGE && Math.abs(z) < Z - by - EDGE && !solid.some((q) => { const dx = x - q.x, dz = z - q.z; return Math.abs(dx * q.c - dz * q.s) < q.hx + by && Math.abs(dx * q.s + dz * q.c) < q.hz + by; });
  const wild = (x: number, z: number, by: number): boolean => open(x, z, by) && !plots.some((q) => within(q, x, z, by)) && !flat.some((q) => within({ x: q.x, z: q.z, hx: q.sx / 2, hz: q.sz / 2 }, x, z, by * 0.6));
  const block = (x: number, z: number, by: number): void => { solid.push({ x, z, c: 1, s: 0, hx: by, hz: by }); }, anywhere = (): [number, number] => [(r() * 2 - 1) * X, (r() * 2 - 1) * Z];
  const grow = (kind: Prop["kind"], x: number, z: number, size: number): void => { b.map.props.push({ kind, x, y: 0, z, size, yaw: r() * 6.283 }); };
  const tree = (kind: "tree" | "birch", x: number, z: number): void => { const size = 0.8 + r() * 0.7; grow(kind, x, z, size); b.box(x, 0, z, 0.44, 7 * size, 0.44, "wood", { vis: false }); block(x, z, 1); };
  /** Woods in patches, with meadows between them to see across. */
  const wood = (x: number, z: number): boolean => Math.sin(x * 0.052 + 1.3) + Math.cos(z * 0.061 - 0.4) + Math.sin((x + z) * 0.031) > -0.1 || Math.abs(x) > X - 22 || Math.abs(z) > Z - 18;
  for (let i = 0; i < TRIES.spruce; i++) { const [x, z] = anywhere(); if ((wood(x, z) || i % 12 === 0) && wild(x, z, 2)) tree("tree", x, z); }
  for (let i = 0; i < TRIES.birch; i++) { const [x, z] = anywhere(); if (!wood(x, z) && wild(x, z, 3)) tree("birch", x, z); }
  for (let i = 0; i < TRIES.rock; i++) { const [x, z] = anywhere(), size = 0.6 + r() * r() * 1.9; if (!wild(x, z, size + 1.1)) continue; const yaw = r() * 3.14; b.map.props.push({ kind: "rock", x, y: 0, z, size, yaw }); b.box(x, -0.1, z, size * 1.75, size * 1.15, size * 1.45, "rock", { vis: false, yaw }); block(x, z, size); }
  for (let i = 0; i < TRIES.bush; i++) { const [x, z] = anywhere(); if (wild(x, z, 0.7)) grow("bush", x, z, 0.6 + r() * 0.7); }
  for (let i = 0; i < TRIES.cover; i++) { const [x, z] = anywhere(); if (!wild(x, z, 3.2)) continue; const q = r(); if (q < 0.4) crate(b, x, z, 1.3, r()); else if (q < 0.65) jersey(b, x, z, r() * 3); else sandbags(b, x, z, 3.4, r() * 3); block(x, z, 2.2); }
  const nx = Math.floor(X / GRID), nz = Math.floor(Z / GRID);
  for (let gx = -nx; gx <= nx; gx++) for (let gz = -nz; gz <= nz; gz++) for (let t = 0; t < 14; t++) {
    const x = gx * GRID + (r() - 0.5) * 13, z = gz * GRID + (r() - 0.5) * 13; if (!open(x, z, 1.1) || (z < -76 && Math.abs(x + 10) < 68) || (x > -15 && x < -5)) continue; // Neither on the ice nor in the stream
    b.spawn(x, z, Math.atan2(x, z), 0); if ((gx + 2 * gz) % 5 === 0 && open(x + 3, z, 0.8)) b.item(r() < 0.65 ? "med" : "armor", x + 3, z); break;
  }
  const clear = (x: number, z: number): boolean => open(x, z, 0.8) && b.map.spawns.every((s) => Math.hypot(s.x - x, s.z - z) > FUEL.radius + 1.5) && b.map.items.every((s) => Math.hypot(s.x - x, s.z - z) > 2);
  for (const [cx, cz] of FUEL_STOPS) search: for (let d = 0; d < 14; d += 1.5) for (let a = 0; a < 8; a++) { const x = cx + Math.sin(a * 0.785) * d, z = cz + Math.cos(a * 0.785) * d; if (!clear(x, z) || !clear(x + 0.7, z + 0.3)) continue; b.fuel(x, z); b.fuel(x + 0.7, z + 0.3); block(x + 0.35, z + 0.15, 1); break search; }
}
