import { BODY } from "./constants";
import { clamp } from "./math";

/** What the server remembers about a player each tick, and all it needs to rebuild their hitboxes. */
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; eye: number; lean: number;
  /** 1 for a person, up to 5 for a giant. Everything scales about the feet. */
  size: number }

export const REGION = { head: 0, chest: 1, stomach: 2, arms: 3, legs: 4 } as const;
export const REGION_NAMES = ["head", "chest", "stomach", "arms", "legs"] as const;
export type RegionName = (typeof REGION_NAMES)[number];

/** Joints in body space (x right, y up, z back). The soldier model is posed from the same numbers. */
export interface Joints { hip: number; hipZ: number; chest: number; neck: number; head: number; headZ: number; shift: number }
export function bodyJoints(p: Pose, out: Joints): Joints {
  const k = clamp((p.eye - BODY.crouchEye) / (BODY.standEye - BODY.crouchEye), 0, 1); // 1 standing, 0 crouched
  const low = clamp((BODY.crouchEye - p.eye) / (BODY.crouchEye - BODY.slideEye), 0, 1); // 1 in a slide
  out.head = p.eye + 0.03;
  out.neck = out.head - 0.16;
  out.hip = 0.52 + 0.43 * k - 0.24 * low;
  out.hipZ = (1 - k) * 0.14 - low * 0.28;
  out.chest = (out.neck + out.hip) / 2 + 0.06;
  out.headZ = -0.04 + low * 0.1;
  out.shift = p.lean * BODY.leanOffset;
  return out;
}

const J: Joints = { hip: 0, hipZ: 0, chest: 0, neck: 0, head: 0, headZ: 0, shift: 0 };
// Capsules in body space: ax ay az bx by bz radius region. Highest-value region first.
const caps = new Float64Array(8 * 8);
let count = 0;
const add = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, region: number) => {
  const i = count++ * 8;
  caps[i] = ax; caps[i + 1] = ay; caps[i + 2] = az; caps[i + 3] = bx; caps[i + 4] = by; caps[i + 5] = bz; caps[i + 6] = r; caps[i + 7] = region;
};
function build(p: Pose) {
  count = 0;
  bodyJoints(p, J);
  const s = J.shift;
  add(s, J.head - 0.02, J.headZ, s, J.head + 0.03, J.headZ, 0.125, REGION.head);
  add(s * 0.85 - 0.08, J.neck - 0.14, 0, s * 0.7 + 0.08, J.chest - 0.02, J.hipZ * 0.4, 0.17, REGION.chest);
  add(s * 0.85 + 0.08, J.neck - 0.14, 0, s * 0.7 - 0.08, J.chest - 0.02, J.hipZ * 0.4, 0.17, REGION.chest);
  add(s * 0.35 - 0.05, J.hip + 0.05, J.hipZ, s * 0.4 + 0.05, J.hip + 0.12, J.hipZ * 0.8, 0.165, REGION.stomach);
  add(s * 0.85 - 0.24, J.neck - 0.12, 0, s * 0.8 - 0.14, J.neck - 0.24, -0.36, 0.06, REGION.arms);
  add(s * 0.85 + 0.24, J.neck - 0.12, 0, s * 0.8 + 0.12, J.neck - 0.28, -0.2, 0.06, REGION.arms);
  add(s * 0.2 - 0.1, J.hip - 0.02, J.hipZ, -0.12, 0.08, J.hipZ * -0.3, 0.095, REGION.legs);
  add(s * 0.2 + 0.1, J.hip - 0.02, J.hipZ, 0.12, 0.08, J.hipZ * -0.3, 0.095, REGION.legs);
}

export interface BodyHit { distance: number; region: number }
const result: BodyHit = { distance: 0, region: 0 };

/**
 * Ray against one player's hitboxes. When a bullet's path crosses several regions of the same body
 * the most valuable one counts, so an arm holding the rifle never shields the chest behind it.
 * Returns a reused object.
 */
export function rayBody(p: Pose, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, fat = 0): BodyHit | null {
  // Cheap reject against a bounding sphere.
  const k = p.size, R = 1.4 * k + fat, cx = p.x - ox, cy = p.y + 0.95 * k - oy, cz = p.z - oz, t = cx * dx + cy * dy + cz * dz;
  if (t < -R || t > max + R) return null;
  if (cx * cx + cy * cy + cz * cz - t * t > R * R) return null;
  max /= k; fat /= k;
  build(p);
  // Into body space
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw), rx = (ox - p.x) / k, rz = (oz - p.z) / k;
  const lx = rx * c - rz * s, lz = rx * s + rz * c, ly = (oy - p.y) / k, ex = dx * c - dz * s, ez = dx * s + dz * c;
  let best = -1, region = 9;
  for (let i = 0; i < count; i++) {
    const o = i * 8, reg = caps[o + 7]!;
    if (reg > region) continue;
    const d = rayCapsule(lx, ly, lz, ex, dy, ez, o, fat);
    if (d >= 0 && d <= max && (reg < region || d < best)) { best = d; region = reg; }
  }
  if (best < 0) return null;
  result.distance = best * k; result.region = region;
  return result;
}

function rayCapsule(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, o: number, fat: number): number {
  const ax = caps[o]!, ay = caps[o + 1]!, az = caps[o + 2]!, r = caps[o + 6]! + fat;
  const bx = caps[o + 3]! - ax, by = caps[o + 4]! - ay, bz = caps[o + 5]! - az, qx = ox - ax, qy = oy - ay, qz = oz - az;
  const bb = bx * bx + by * by + bz * bz, bd = bx * dx + by * dy + bz * dz, bq = bx * qx + by * qy + bz * qz;
  const dq = dx * qx + dy * qy + dz * qz, qq = qx * qx + qy * qy + qz * qz;
  const a = bb - bd * bd, b = bb * dq - bq * bd, c = bb * qq - bq * bq - r * r * bb;
  if (a > 1e-9) {
    const h = b * b - a * c;
    if (h < 0) return -1;
    const t = (-b - Math.sqrt(h)) / a, y = bq + t * bd;
    if (y > 0 && y < bb) return t >= 0 ? t : c < 0 ? 0 : -1;
  }
  let best = -1;
  for (let e = 0; e < 2; e++) { // End spheres
    const px = e ? qx - bx : qx, py = e ? qy - by : qy, pz = e ? qz - bz : qz;
    const k = dx * px + dy * py + dz * pz, h = k * k - (px * px + py * py + pz * pz - r * r);
    if (h < 0) continue;
    const t = -k - Math.sqrt(h);
    if (t >= 0 && (best < 0 || t < best)) best = t;
  }
  return best;
}
