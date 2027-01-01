import { BTN, CAUSE, DRONE, RIG, ST, TICK_RATE, aloft, flyDrone, type Command, type Craft } from "@winkit/shared";
import type { Player } from "./player";
import type { Plan, Rigs } from "./rigs";
import type { StreakHost } from "./streaks";

const secs = (s: number): number => Math.round(s * TICK_RATE);
/** Ticks between looks at who is in front of it, how far those reach, and how long somebody stays known after one. */
const LOOK_EVERY = 6, SIGHT = 90, KNOWN = 24;
/** A computer pilot sets it off this near to somebody, and flies this high above them on the way. */
const BOT = { near: 1.7, over: 3.5, dash: 12 } as const;
/** It starts above the pilot's head, if that is free. */
const LIFT = 0.55;
/** Share of a blast that sets off drums of fuel. */
export const SPARK = 0.6;

/** A small charge with four rotors, flown by whoever called it. */
export class Drones {
  private craft = new Map<number, Craft & { prev: number; end: boolean; at: number }>();
  constructor(private readonly m: StreakHost, private readonly rigs: Rigs) {}

  /** Returns what is in the way, or an empty string. */
  launch(p: Player): string {
    const s = p.sim; if (s.ride) return "Get out first: flying takes both hands"; if (!s.grounded) return "Stand still to launch it";
    const y = s.y + s.eye + LIFT, at = this.m.phys.fits(s.x, y, s.z, DRONE.height, DRONE.radius) ? y : s.y + s.eye * 0.8;
    const c = { x: s.x, y: at, z: s.z, vx: 0, vy: 0, vz: 0, prev: BTN.fire | BTN.use, end: false, at: this.m.tickNo }; this.craft.set(p.id, c); s.droneT = DRONE.life; s.vx = s.vz = 0;
    const rig = this.rigs.add({ kind: RIG.drone, owner: p.id, x: s.x, y: at, z: s.z, yaw: s.yaw, pitch: 0, until: this.m.tickNo + secs(DRONE.life), step: () => this.step(p, rig, c) });
    return "";
  }
  /** One command of its pilot. The body gets none of it: see stepPlayer. */
  fly(p: Player, c: Command): void {
    const rig = this.rigs.of(p.id, RIG.drone), d = this.craft.get(p.id); if (!rig || !d || d.end) return;
    const pressed = c.buttons & ~d.prev; d.prev = c.buttons; Object.assign(d, { x: rig.x, y: rig.y, z: rig.z }); flyDrone(d, c, p.sim, this.m.phys); d.at = this.m.tickNo;
    Object.assign(rig, { x: d.x, y: d.y, z: d.z, yaw: c.yaw, pitch: c.pitch });
    if (pressed & BTN.fire) d.end = true; else if (pressed & BTN.use) { this.rigs.remove(rig); this.over(p); }
  }
  /** Gone, one way or another: a moment to take it in, and the pilot has their hands back. */
  over(p: Player): void { this.craft.delete(p.id); p.sim.droneT = Math.min(p.sim.droneT, DRONE.linger); }

  private step(p: Player, rig: Plan, c: Craft & { end: boolean; at: number; prev: number }): boolean {
    if (p.bot) this.autopilot(p, rig, c);
    if ((this.m.tickNo + p.id) % LOOK_EVERY === 0) this.look(p, rig);
    if (!c.end && this.m.tickNo + 1 < rig.until) return true;
    this.over(p); if (c.end) { this.m.sink.send(null, "shell", { id: 0, x: rig.x, y: rig.y, z: rig.z, wait: 0 }); this.m.scenery.shaken(p.id, rig.x, rig.y, rig.z, DRONE.blast * SPARK); this.m.wave(p.id, rig.x, rig.y + DRONE.height / 2, rig.z, { radius: DRONE.blast, damage: DRONE.damage, cause: CAUSE.drone }); }
    return false;
  }
  /** Whoever the drone has a clear line to, its pilot may be told about. And whoever it is close to hears of it. */
  private look(p: Player, rig: Plan): void {
    for (const q of this.m.players.values()) {
      if (!q.alive || aloft(q.sim) || this.m.friendly(q.id, p.id)) continue; const s = q.sim, d = Math.hypot(s.x - rig.x, s.y - rig.y, s.z - rig.z); if (d > SIGHT || !this.m.phys.clear(rig.x, rig.y, rig.z, s.x, s.y + s.eye * s.size, s.z)) continue;
      if (d < DRONE.near) this.rigs.warn(q, { streak: ST.drone, x: rig.x, z: rig.z }); if (p.bot) continue;
      const known = p.visible.get(q.id), until = this.m.tickNo + KNOWN; if (known) known.until = Math.max(known.until, until); else p.visible.set(q.id, { until, ray: 0, next: 0, wall: null });
    }
  }
  /** For bots: over the walls to the nearest enemy, down on them, and off. */
  private autopilot(p: Player, rig: Plan, c: Craft & { end: boolean }): void {
    const gap = (q: Player): number => Math.hypot(q.sim.x - rig.x, q.sim.z - rig.z);
    const q = [...this.m.players.values()].filter((o) => o.alive && !this.m.friendly(o.id, p.id) && this.m.tickNo >= o.protectedUntil && !aloft(o.sim)).sort((a, b) => gap(a) - gap(b))[0]; if (!q) return;
    const y = q.sim.y + 1, open = this.m.phys.clear(rig.x, rig.y, rig.z, q.sim.x, y, q.sim.z); if (open && Math.hypot(gap(q), y - rig.y) < BOT.near) { c.end = true; return; }
    const aim = open ? y : Math.max(y + BOT.over, rig.y), yaw = Math.atan2(-(q.sim.x - rig.x), -(q.sim.z - rig.z));
    const stuck = !open && Math.hypot(c.vx, c.vz) < 2, pitch = Math.atan2(aim - rig.y, Math.max(0.5, gap(q)));
    Object.assign(c, { x: rig.x, y: rig.y, z: rig.z }); flyDrone(c, { buttons: (stuck ? BTN.jump : 0) | (gap(q) > BOT.dash ? BTN.sprint : 0), mx: 0, my: 1, yaw, pitch }, p.sim, this.m.phys); Object.assign(rig, { x: c.x, y: c.y, z: c.z, yaw, pitch });
  }
}
