import type { Vec3, WorldPhysics } from "@winkit/shared";

/** Limit the chase boom at the centre and four corners of the near plane.
 * One centre ray alone lets the lens peek through an oblique doorway. */
export function chaseLength(phys: WorldPhysics, eye: Vec3, dir: Vec3, yaw: number, near: number, aspect: number, far: number): number {
  const halfHeight = near * Math.tan(28 * Math.PI / 180), halfWidth = halfHeight * aspect;
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const ux = rz * dir.y, uy = rx * dir.z - rz * dir.x, uz = -rx * dir.y;
  let length = far;
  for (let i = 0; i < 5; i++) {
    const h = i === 0 ? 0 : i < 3 ? halfHeight : -halfHeight;
    const w = i === 0 ? 0 : i % 2 ? halfWidth : -halfWidth;
    const r = phys.rayDistance(eye.x + w * rx + h * ux, eye.y + h * uy, eye.z + w * rz + h * uz,
      -dir.x, -dir.y, -dir.z, length + 0.2);
    if (r >= 0) length = Math.max(0, r - 0.2);
    if (!length) break;
  }
  return length;
}
