export interface Vec3 { x: number; y: number; z: number }
export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const approach = (v: number, target: number, step: number) =>
  v < target ? Math.min(v + step, target) : Math.max(v - step, target);
/** Seconds a spring moves on at once at most. Longer frames are taken in pieces, or it would swing further each time. */
const SPRING_STEP = 1 / 120;
/** A damped spring towards 0 after `dt` seconds. */
export function spring(at: number, v: number, stiff: number, damp: number, dt: number): { at: number; v: number } {
  const n = Math.max(1, Math.ceil(dt / SPRING_STEP)), h = dt / n;
  for (let i = 0; i < n; i++) { v += (-at * stiff - v * damp) * h; at += v * h; }
  return { at, v };
}
export const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const wrapAngle = (a: number) => {
  a %= Math.PI * 2;
  return a > Math.PI ? a - Math.PI * 2 : a < -Math.PI ? a + Math.PI * 2 : a;
};
export const lerpAngle = (a: number, b: number, t: number) => a + wrapAngle(b - a) * t;

/** View direction. Yaw 0 looks down -Z and positive yaw turns left, matching Three.js YXZ cameras. */
export function viewDir(yaw: number, pitch: number, out: Vec3 = v3()): Vec3 {
  const c = Math.cos(pitch);
  out.x = -Math.sin(yaw) * c; out.y = Math.sin(pitch); out.z = -Math.cos(yaw) * c;
  return out;
}
/** Stable hash of an integer to [0, 1). */
export function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
