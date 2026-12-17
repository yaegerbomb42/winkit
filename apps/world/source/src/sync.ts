export interface Avatar {
  id: string;
  name: string;
  x: number;
  z: number;
  yaw: number;
  emote: string;
}

export function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }

export function lerpAngle(a: number, b: number, t: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function stepAvatar(cur: Avatar, sample: Avatar, dt: number): Avatar {
  const k = 1 - Math.exp(-Math.max(0, dt) / 0.09);
  return { ...sample, x: lerp(cur.x, sample.x, k), z: lerp(cur.z, sample.z, k), yaw: lerpAngle(cur.yaw, sample.yaw, k) };
}

export function roomLink(code: string, href: string) {
  const u = new URL(href);
  u.searchParams.set('room', code);
  return u.toString();
}
