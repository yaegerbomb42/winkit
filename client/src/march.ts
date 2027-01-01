import { clamp, type Vec3, type WorldPhysics } from "@winkit/shared";

/* Where the winner walks and where the camera stands while they do. Works wherever they happen to be: on a roof, in a cellar, out in a field. */
export const MARCH = {
  /** Seconds all of it takes, walking, and the camera swinging round to the front. */
  seconds: 10, walk: 5, swing: 2.4,
  /** Metres the winner walks at most, and that stay free between them and the camera. */
  far: 6, front: 4.2,
} as const;
const HEADINGS = 16, STEP = 0.5, CHEST = 1, DROP = 0.55, BEHIND = Math.PI * 0.9, LENS = 0.25;
/** Turning somewhere else than where they look has to be worth this many metres. */
const BIAS = 1.2;
export interface March { yaw: number; length: number }
const ahead = (yaw: number): { x: number; z: number } => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) });
const smooth = (k: number): number => { const c = clamp(k, 0, 1); return c * c * (3 - 2 * c); };

/** Metres of level, open ground that way. */
export function openGround(phys: WorldPhysics, at: Vec3, yaw: number, most: number): number {
  const d = ahead(yaw), wall = phys.rayDistance(at.x, at.y + CHEST, at.z, d.x, 0, d.z, most), free = wall < 0 ? most : Math.max(0, wall - 0.4); let y = at.y;
  for (let l = STEP; l <= free; l += STEP) { const g = floorAt(phys, { x: at.x + d.x * l, y, z: at.z + d.z * l }); if (g === null) return l - STEP; y = g; }
  return free;
}
function floorAt(phys: WorldPhysics, p: Vec3): number | null { const r = phys.rayDistance(p.x, p.y + CHEST, p.z, 0, -1, 0, CHEST + DROP); return r < 0 || r < CHEST - DROP ? null : p.y + CHEST - r; }
/** The way with the most room, and rather the one they already face. */
export function planMarch(phys: WorldPhysics, at: Vec3, yaw: number): March {
  const most = MARCH.far + MARCH.front, all = Array.from({ length: HEADINGS }, (_, i) => { const y = yaw + (i / HEADINGS) * Math.PI * 2, room = openGround(phys, at, y, most); return { yaw: y, room, score: room + (i ? 0 : BIAS) }; });
  const best = all.reduce((a, b) => (b.score > a.score ? b : a), all[0]!); return { yaw: best.yaw, length: clamp(best.room - MARCH.front, 0, MARCH.far) };
}
/** Where the winner is `t` seconds in. */
export function marchAt(phys: WorldPhysics, at: Vec3, m: March, t: number): Vec3 {
  const d = ahead(m.yaw), l = m.length * clamp(t / MARCH.walk, 0, 1), p = { x: at.x + d.x * l, y: at.y, z: at.z + d.z * l }; let y = at.y;
  for (let k = STEP; k <= l; k += STEP) y = floorAt(phys, { x: at.x + d.x * k, y, z: at.z + d.z * k }) ?? y;
  return { ...p, y };
}
/** How high the gun is held, as a pitch: thrust at the sky again and again, a little out of step for each of them. Starts while still walking. */
export const cheerAt = (t: number, i = 0): number => { const s = t - 2.6 - i * 0.35; return s < 0 ? 0 : 0.35 + 0.75 * smooth(Math.sin(s * 3.4) * 0.9 + 0.5); };
/** The camera: from behind round to the front, then slowly from side to side. Walls push it closer. */
export function lensAt(phys: WorldPhysics, who: Vec3, yaw: number, t: number, size = 1): { pos: Vec3; look: Vec3 } {
  const k = smooth(t / MARCH.swing), turn = yaw + BEHIND * (1 - k) + Math.sin(Math.max(0, t - MARCH.swing) * 0.55) * 0.42 * k, d = ahead(turn), look = { x: who.x, y: who.y + 1.15 * size, z: who.z };
  const reach = (4.6 - 0.6 * k) * size, rise = 1.3 - 1.15 * k, l = Math.hypot(reach, rise), v = { x: d.x * reach / l, y: rise / l, z: d.z * reach / l }, wall = phys.rayDistance(look.x, look.y, look.z, v.x, v.y, v.z, l + LENS), far = wall < 0 ? l : Math.max(0.7, wall - LENS);
  return { pos: { x: look.x + v.x * far, y: look.y + v.y * far, z: look.z + v.z * far }, look };
}
