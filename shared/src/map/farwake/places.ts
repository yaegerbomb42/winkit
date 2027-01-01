import type { ItemKind } from "../../constants";
import { mulberry } from "../../math";
import { barrel, bench, block, crate, locker, mast, panels, pylon, rubble, shelf, shelter, spool, transformer } from "./gear";
import type { Hole, Kit, Look } from "./kit";

/* The places along Farwake's valleys: empty houses, a saw mill, a stone crusher, a relay, a switch yard and camps. Each stands around its own middle. */
type Rnd = () => number;
const FLOOR = 0.14, T = 0.28;
const between = (r: Rnd, a: number, b: number): number => a + (b - a) * r();

interface Plot { x: number; z: number; w: number; d: number }
/** What is left above the walls: an upper floor, a roof, or only beams on the ground. */
type Top = "upper" | "roof" | "open";

/** A house whose people left. */
function house(k: Kit, r: Rnd, { x, z, w, d }: Plot, top: Top, loot: readonly ItemKind[]): void {
  const look: Look = r() < 0.6 ? "brick" : "plaster", x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, H = 3, U = FLOOR + H, tint = look === "brick" ? 0xcfae9c : 0xe0d6c0, o = { tint };
  const door = top === "upper" ? x1 - 2.6 : between(r, x0 + 1.4, x1 - 2.6), DOOR: Hole = [door, door + 1.25, FLOOR, FLOOR + 2.25];
  const win = (a: number, b: number, y: number): Hole[] => { const n = Math.max(1, Math.floor((b - a) / 3.1)), s = (b - a) / n; return Array.from({ length: n }, (_, i): Hole => [a + s * (i + 0.5) - 0.6, a + s * (i + 0.5) + 0.6, y + 0.95, y + 2.2]); };
  k.span("concrete", x0 - 0.15, -0.4, z0 - 0.15, x1 + 0.15, FLOOR, z1 + 0.15);
  k.wall(look, "x", z0, x0, x1, FLOOR, U, T, win(x0 + 0.5, x1 - 0.5, FLOOR), o); k.wall(look, "x", z1, x0, x1, FLOOR, U, T, [DOOR, ...win(x0 + 0.4, x1 - 0.4, FLOOR).filter((h) => h[1] < door - 0.35 || h[0] > door + 1.6)], o); const back: Hole = [z0 + d * 0.35, z0 + d * 0.35 + 1.25, FLOOR, FLOOR + 2.25];
  k.wall(look, "z", x0, z0, z1, FLOOR, top === "open" ? FLOOR + 1.9 : U, T, top === "open" ? [] : win(z0 + 0.6, z1 - 0.6, FLOOR), o); k.wall(look, "z", x1, z0, z1, FLOOR, U, T, [back], o);
  if (top === "upper") {
    const zs = z1 - 1.2, run = H * 1.3; k.span("wood", x0 + T / 2, U, z0 + T / 2, x1 - T / 2, U + 0.16, zs - run); k.span("wood", x0 + 1.7, U, zs - run, x1 - T / 2, U + 0.16, z1 - T / 2); k.stairs("wood", x0 + 0.92, zs, zs - run, 1.3, FLOOR, U + 0.16 - FLOOR); k.rail(x0 + 1.7, zs - run + 0.2, x0 + 1.7, z1 - 0.3, U + 0.16);
    k.wall(look, "x", z0, x0, x1, U, U + 2.6, T, win(x0 + 0.5, x1 - 0.5, U + 0.1), o); k.wall(look, "z", x1, z0, z1, U, U + 2.6, T, win(z0 + 0.6, z1 - 0.6, U + 0.1), o); k.wall(look, "x", z1, x0 + w * 0.45, x1, U, U + 1.2, T, [], o); k.wall(look, "z", x0, z0, z0 + d * 0.5, U, U + 1.6, T, [], o);
  } else if (top === "roof") {
    const p = 0.52, half = d / 2 + 0.35; for (const s of [-1, 1]) k.box(r() < 0.5 ? "corrugated" : "dark", x, U + Math.tan(p) * half * 0.5 + 0.05, z + s * half * 0.5, w + 0.7, 0.1, half / Math.cos(p), { pitch: s * p });
    for (const e of [x0, x1]) for (let i = 0; i < 6; i++) { const a = (i / 6) * (d / 2), h = Math.tan(p) * (d / 2 - a - d / 24); for (const s of [-1, 1]) { const q = [z + s * a, z + (s * (a + d / 12))].sort((m, n) => m - n); k.span(look, e - T / 2, U, q[0]!, e + T / 2, U + h, q[1]!, o); } }
  } else { rubble(k, x + 1, z - 0.6, FLOOR); k.box("dark", x - w * 0.2, 0.9, z - 0.2, 0.18, 0.2, d * 0.8, { yaw: 0.2, pitch: 0.28 }); }
  if (top !== "open") { shelf(k, x1 - 1.95, z0 + 0.5, FLOOR); k.lamp(x, U - 0.1, z); }
  loot.forEach((kind, i) => { if (i === 0) k.item(kind, x1 - 1.2, z0 + 1.6, FLOOR); else k.item(kind, top === "upper" ? x : x0 + 1.1, z0 + 1.2, top === "upper" ? U + 0.16 : FLOOR); });
}

export function hamlet(k: Kit, seed: number): void {
  const r = mulberry(seed); const plots: [Plot, Top, ItemKind[]][] = [[{ x: -12, z: -10, w: 9, d: 7 }, "upper", ["rifle", "armor"]], [{ x: 2, z: -11, w: 8, d: 6.4 }, "roof", ["med", "pistol"]], [{ x: 15, z: -9, w: 8, d: 7 }, "open", ["shotgun"]], [{ x: -10, z: 10, w: 8, d: 6.4 }, "roof", ["smg", "med"]], [{ x: 9, z: 11, w: 10, d: 7.4 }, "upper", ["marksman", "sniper"]]];
  for (const [p, top, loot] of plots) house(k, r, p, top, loot); k.span("asphalt", -22, 0, -2.4, 22, 0.03, 2.4, { air: true });
  for (const [a, b] of [[-19, -14], [-4, 1.5]] as const) k.span("brick", a, 0, 4.3, b, 1.05, 4.6); for (const x of [-5, 13]) k.span("brick", x, 0, -4.9, x + 3, 0.9, -4.6); barrel(k, -5.4, -7.5); crate(k, 0.4, 7.4, 0.4); crate(k, 19, 3.6, 0.2); pylon(k, 20, 7); k.item("tomahawk", -3, 7.4);
}

/** A saw mill under an open roof, with stacks of logs and boards about it. */
export function mill(k: Kit, seed: number): void {
  const r = mulberry(seed), F = 0.12; k.span("concrete", -13, -0.4, -7, 13, F, 7); for (const x of [-12.4, -4.2, 4.2, 12.4]) for (const z of [-6.4, 6.4]) k.span("dark", x - 0.16, F, z - 0.16, x + 0.16, 5.4, z + 0.16); for (const z of [-6.4, 6.4]) k.span("dark", -13, 5.4, z - 0.14, 13, 5.75, z + 0.14); for (const x of [-12.4, -4.2, 4.2, 12.4]) k.span("dark", x - 0.12, 5.2, -6.4, x + 0.12, 5.5, 6.4);
  const p = 0.38; for (let i = 0; i < 4; i++) for (const s of [-1, 1]) { if (i === 2 && s > 0) continue; k.box("corrugated", -9.75 + i * 6.5, 5.8 + Math.tan(p) * 3.7, s * 3.7, 6.5, 0.1, 7.9, { pitch: s * p }); }
  k.wall("wood", "x", -6.4, -12.4, 12.4, F, 3.6, 0.1, [[-3, 0, F, 2.5], [6, 8, 1.2, 2.4]]); k.wall("wood", "z", -12.4, -6.4, 6.4, F, 5.2, 0.1, [[-1.4, 1.4, F, 2.6]]);
  k.span("green", -2.6, F, -1, 3.4, 0.98, 1); k.pipe(0.4, 1.1, 0, 0.6, 0.03, "z", "steel"); k.span("rust", 3.4, 0.82, -0.32, 9.6, 1, 0.32); for (const x of [5, 7, 9]) k.span("steel", x - 0.1, F, -0.3, x + 0.1, 0.82, 0.3); // The saw and its roller bed
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4 - i; j++) k.pipe(-20, 0.3 + i * 0.5, -4.4 + j * 0.6 + i * 0.3, 0.29, 7.4, "x", "dark", 0x7a5c40); k.box("none", -20, 0.8, -3.5, 7.4, 1.6, 2.2);
  for (const [x, z] of [[17.5, -4], [17.8, 1.4]] as const) for (let i = 0; i < 6; i++) k.box("wood", x, 0.1 + i * 0.19, z, 4.2, 0.16, 1.3, { yaw: between(r, -0.03, 0.03) });
  spool(k, 1, 10); barrel(k, -10.9, 5, F); barrel(k, -10.2, 5.5, F); bench(k, 11, -5.2, F); shelter(k, -17.5, 9, 1); crate(k, -6, 3, 0.3, F); crate(k, -5.4, 4.1, 1, F); k.lamp(-4, 5.1, 0); k.lamp(5, 5.1, 0);
  k.item("crossbow", 9, 4.4, F); k.item("armor", -8, -4.6, F); k.item("rifle", 5.6, -4.4, F); k.item("med", -17.5, 9, 0.08); k.item("shotgun", 1.5, 4, F);
}

/** A stone crusher: a hopper room on legs, a belt up to it that can be walked, and an office. */
export function quarry(k: Kit): void {
  const H = 6.4; for (const x of [-3, 3]) for (const z of [-3, 3]) k.span("concrete", x - 0.45, 0, z - 0.45, x + 0.45, 6, z + 0.45); k.span("concrete", -3.9, 6, -3.9, 3.9, H, 3.9);
  k.wall("concrete", "x", -3.7, -3.9, 3.9, H, 9.6, 0.35, [[-1.2, 1.2, 7.3, 8.8]]); k.wall("concrete", "x", 3.7, -3.9, 3.9, H, 9.6, 0.35, [[-0.9, 0.9, H, 8.8]]); for (const x of [-3.7, 3.7]) k.wall("concrete", "z", x, -3.5, 3.5, H, 9.6, 0.35, [[-1, 1, 7.3, 8.6]]); k.span("corrugated", -4.3, 9.6, -4.3, 4.3, 9.72, 4.3);
  k.slope("rust", 0, 3.7, H, 19, 0.06, 1.7, 0.16); for (const x of [-0.85, 0.85]) k.slope("rust", x, 3.9, 6.75, 18.6, 0.5, 0.08, 0.34, { air: true }); for (const [z, h] of [[8.4, 4.2], [13.4, 2.2]] as const) for (const x of [-0.7, 0.7]) k.span("rust", x - 0.08, 0, z - 0.08, x + 0.08, h, z + 0.08);
  for (const [x, z, s] of [[0, 0, 2.2], [-9, 9, 3], [10, 10, 2.6]] as const) for (let i = 0; i < 4; i++) k.box("concrete", x, 0.25 + i * 0.3, z, s * (1.4 - i * 0.3), 0.5, s * (1.3 - i * 0.28), { yaw: i * 0.7, tint: 0xa39c8e }); // Heaps of broken stone
  k.span("concrete", -18, -0.4, -12, -10, 0.12, -5); k.wall("brick", "x", -12, -18, -10, 0.12, 3, T, [[-15.5, -13.5, 1.1, 2.2]]); k.wall("brick", "x", -5, -18, -10, 0.12, 3, T, [[-14.7, -13.3, 0.12, 2.4]]); k.wall("brick", "z", -18, -12, -5, 0.12, 3, T); k.wall("brick", "z", -10, -12, -5, 0.12, 3, T, [[-9.5, -7.6, 1.1, 2.2]]); k.box("corrugated", -14, 3.3, -8.5, 8.8, 0.1, 8, { pitch: 0.09 });
  bench(k, -16.8, -9, 0.12, "z"); locker(k, -12, -11.5, 0.12); shelter(k, 13, -9, 4); barrel(k, 6, -5.6); barrel(k, 6.8, -5.2); crate(k, 9.4, 3, 0.8); block(k, -7, -2, 0.4); block(k, 7, 15, 1.1);
  k.item("sniper", 1.8, -1.6, H); k.item("armor", -2, 1.4, H); k.item("launcher", -12.4, -7.4, 0.12); k.item("med", 13, -9.4, 0.08); k.item("revolver", -6.4, 4);
}

/** A concrete hut and two aerials on high ground. */
export function relay(k: Kit): void {
  k.span("concrete", -3.6, -0.4, -2.8, 3.6, 0.15, 2.8); k.wall("concrete", "x", -2.6, -3.4, 3.4, 0.15, 2.9, 0.3, [[-1, 1, 1.3, 2.2]]); k.wall("concrete", "x", 2.6, -3.4, 3.4, 0.15, 2.9, 0.3, [[0.9, 2.2, 0.15, 2.4]]); k.wall("concrete", "z", -3.4, -2.45, 2.45, 0.15, 2.9, 0.3, [[-0.8, 0.8, 1.3, 2.2]]); k.wall("concrete", "z", 3.4, -2.45, 2.45, 0.15, 2.9, 0.3); k.span("concrete", -3.9, 2.9, -3.1, 3.9, 3.15, 3.1);
  mast(k, -7, -3); mast(k, 6.4, 4.6); panels(k, -0.4, -1.9, 0.15, "x", 4); barrel(k, 4.6, -1.8); k.lamp(0, 2.8, 0.4); k.item("marksman", -2.5, 1.6, 0.15); k.item("armor", 2.6, 0.2, 0.15); k.item("bow", -6, 2);
}

/** A switch yard: transformers behind a rail, lines over them, and a store. */
export function yard(k: Kit): void {
  const F = 0.1; k.span("concrete", -11, -0.4, -8, 9, F, 8); for (const x of [-7.5, -1, 5.5]) transformer(k, x, -4.4, F); for (const x of [-9, 0, 7]) pylon(k, x, 5.6, 11); k.rail(-11, -7.9, 9, -7.9, F);
  k.span("concrete", 10.8, -0.4, 5.8, 18.2, F, 12.2); k.wall("brick", "x", 12, 11, 18, F, 3, T, [[14, 15.3, F, 2.3]]); k.wall("brick", "x", 6, 11, 18, F, 3, T, [[12, 14, 1, 2.1]]); k.wall("brick", "z", 11, 6, 12, F, 3, T); k.wall("brick", "z", 18, 6, 12, F, 3, T, [[8, 9.6, 1, 2.1]]); k.span("concrete", 10.6, 3, 5.6, 18.4, 3.2, 12.4);
  shelter(k, 15, -5, 0); spool(k, -9.4, 0.6, F); spool(k, -9.2, 2.2, F); crate(k, 3, 1.2, 0.2, F); locker(k, 16.6, 6.6, F); k.lamp(14.5, 2.9, 9); k.item("smg", 15, -5.4, 0.08); k.item("rifle", 13, 9.6, F); k.item("med", 16.6, 9.4, F); k.item("minigun", 2.4, 3.4, F);
}

/** Somebody slept here: two steel boxes with boards across, a fire, and sharpened stakes. */
export function camp(k: Kit, n: number): void {
  shelter(k, -5, -3, n); shelter(k, 4.4, -4, n + 2); k.span("dark", -3.8, 2.62, -6, 3.2, 2.72, 0); for (let i = 0; i < 7; i++) { const a = 0.5 + i * 0.52; k.box("dark", Math.cos(a) * 10, 0.7, Math.sin(a) * 9, 3.2, 1.5, 0.22, { yaw: Math.PI / 2 - a }); }
  for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.283; k.box("concrete", Math.cos(a) * 0.8, 0.1, 5 + Math.sin(a) * 0.8, 0.34, 0.24, 0.26, { yaw: a, air: true, tint: 0x77736a }); } for (const y of [0.4, 1.9, 2.7]) k.box("dark", 0, 0.14, 5, 0.9, 0.12, 0.12, { yaw: y, air: true, tint: 0x3a2f28 });
  crate(k, 2.6, 2.6, 0.5); crate(k, 1.6, 3, 1.4); barrel(k, -2.6, 3); bench(k, -0.3, -4.6); k.item("med", -5, -3.4, 0.08); k.item(n % 2 ? "shotgun" : "smg", 4.4, -4.4, 0.08); k.item(n % 2 ? "tomahawk" : "bow", -3, 5.4);
}

/** A watch post on four legs, reached by a ladder. */
export function lookout(k: Kit): void {
  const H = 5.6; for (const x of [-1.8, 1.8]) for (const z of [-1.8, 1.8]) k.box("dark", x, 4.2, z, 0.24, 8.4, 0.24); k.span("wood", -2, H - 0.2, -2, 2, H, 2); for (const s of [-1.95, 1.95]) k.wall("wood", "x", s, -2, 2, H, H + 1, 0.1); k.wall("wood", "z", 1.95, -1.9, 1.9, H, H + 1, 0.1); k.wall("wood", "z", -1.95, -1.9, 1.9, H, H + 1, 0.1, [[-0.6, 0.6, H, H + 1]]); k.box("corrugated", 0, 8.5, 0, 4.8, 0.1, 4.8, { pitch: 0.08 });
  k.rungs(-2.08, 0, 0, H, -1, 0); k.item("sniper", 0.9, 0.9, H);
}
