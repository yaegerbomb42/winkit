import { DRONE, DT, RIG, flyDrone, lerp, wrapAngle, type Craft, type RigRow, type SimState, type Vec3, type WorldPhysics } from "@winkit/shared";

type Stick = Parameters<typeof flyDrone>[1];
/** Places remembered to compare with what the server says a moment later, and a gap beyond which its word is taken at once. */
const PATH = 60, LOST = 4;
/** Share of a small difference mended with each word from the server. */
const MEND = 0.25;

/**
 * My own drone, flown here the moment I touch the controls. The server flies the same one with the same commands, and says
 * where it is a little later: that is held against the path flown here, and any difference is quietly worked off.
 */
export class Pilot {
  /** The number of my drone, or 0. */ id = 0; health = 100;
  readonly cur: Craft = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }; private prev: Vec3 = { x: 0, y: 0, z: 0 }; private path: Vec3[] = [];
  constructor(private readonly phys: () => WorldPhysics) {}

  hear(rows: readonly RigRow[], me: number): void {
    const r = rows.find((q) => q[0] === RIG.drone && q[2] === me); if (!r) { this.id = 0; return; }
    const at = { x: r[3], y: r[4], z: r[5] }; this.health = r[8];
    if (this.id !== r[1]) { this.id = r[1]; Object.assign(this.cur, at, { vx: 0, vy: 0, vz: 0 }); this.prev = at; this.path = []; return; }
    const gap = (p: Vec3) => Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z), near = this.path.reduce((a, b) => (gap(b) < gap(a) ? b : a), this.cur as Vec3), k = gap(near) > LOST ? 1 : MEND, d = { x: (at.x - near.x) * k, y: (at.y - near.y) * k, z: (at.z - near.z) * k };
    for (const p of [this.cur, this.prev, ...this.path]) { p.x += d.x; p.y += d.y; p.z += d.z; }
  }
  /** One tick of flying, with the same command that goes to the server. */
  step(c: Stick, home: SimState): void {
    if (!this.id) return; const { x, y, z } = this.cur; this.prev = { x, y, z }; flyDrone(this.cur, c, home, this.phys()); this.path = [...this.path.slice(1 - PATH), { x: this.cur.x, y: this.cur.y, z: this.cur.z }];
  }
  /** Between two ticks: where the camera is. */
  eye(a: number): Vec3 { return { x: lerp(this.prev.x, this.cur.x, a), y: lerp(this.prev.y, this.cur.y, a) + DRONE.height * 0.4, z: lerp(this.prev.z, this.cur.z, a) }; }
  get speed(): number { return Math.hypot(this.cur.vx, this.cur.vy, this.cur.vz); }
  /** How weak the signal is, 0 to 1, over the last part of its reach. */
  static noise(home: Vec3, at: Vec3): number { return Math.max(0, Math.min(1, (Math.hypot(at.x - home.x, at.z - home.z) / DRONE.reach - 0.8) * 5)); }
  reset(): void { this.id = 0; this.path = []; }
}
/** Which way something lies from where I look: 0 ahead, positive to the right. */
export const bearing = (from: Vec3, yaw: number, to: { x: number; z: number }): number => -wrapAngle(Math.atan2(-(to.x - from.x), -(to.z - from.z)) - yaw);
export const batteryOf = (s: SimState): number => Math.max(0, Math.min(1, (s.droneT - DT) / DRONE.life));
