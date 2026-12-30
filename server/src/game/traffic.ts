import { BODY, CAUSE, CRASH, DT, FUEL, MOVE, STUNT, VEHICLES, collide, hopOf, hullOf, jolt, type Blow, type Parked, type Push, type RollRow, type SimState } from "@winkit/shared";
import type { Player } from "./player";
import type { StreakHost } from "./streaks";

/** A vehicle nobody drives that is on the move: its speed, its spin, and whose doing it is. */
interface Loose { vx: number; vy: number; vz: number; spin: number; grounded: boolean; by: number }
/** What the vehicles of a match need from whoever keeps them. */
export interface Garage {
  parked: Parked[];
  /** The driver is out: the vehicle goes on as it was, on somebody's account. */ abandon(p: Player, by: number): void;
  /** Runs down whoever is in the way of a vehicle. */ mow(by: Player, kind: number, at: { x: number; y: number; z: number; vx: number; vz: number }): void;
}
interface Body { kind: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw: number; spin: number; parked: Parked | null; driver: Player | null }

const r2 = (n: number): number => Math.round(n * 100) / 100, wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
/** Ticks between two messages about rolling vehicles, and how far apart in height two can be and still touch. */
const TELL = 3, TALL = 1.4, /** No two reach each other from further apart. */ NEAR = 4.5;

/** Vehicles against vehicles, and those that roll, fly and tumble on without a driver. */
export class Traffic {
  private loose = new Map<number, Loose>();
  constructor(private m: StreakHost, private garage: Garage) {}

  clear(): void { this.loose.clear(); this.moved.clear(); }
  forget(id: number): void { this.loose.delete(id); this.moved.delete(id); }
  /** Too fast to get into. */
  busy(id: number): boolean { const l = this.loose.get(id); return !!l && Math.hypot(l.vx, l.vy, l.vz) > CRASH.board; }
  /** Somebody left it while it was moving. */
  release(id: number, s: SimState, by: number): void { if (Math.hypot(s.vx, s.vz) > CRASH.rest || !s.grounded) this.loose.set(id, { vx: s.vx, vy: s.vy, vz: s.vz, spin: s.skid, grounded: !!s.grounded, by }); }
  /** What these stood on may be gone. Those that still stand on something stop again at once. */
  wake(which: (v: Parked) => boolean): void { for (const v of this.garage.parked) if (!this.loose.has(v.id) && which(v)) this.loose.set(v.id, { vx: 0, vy: 0, vz: 0, spin: 0, grounded: false, by: 0 }); }
  /** An explosion throws whatever stands near it. */
  blast(by: number, x: number, y: number, z: number, radius: number): void {
    for (const b of this.bodies()) {
      const dx = b.x - x, dz = b.z - z, d = Math.hypot(dx, b.y + 0.6 - y, dz), k = 1 - d / (radius + 1); if (k <= 0) continue; const flat = Math.hypot(dx, dz) || 1, v = (CRASH.blast * k) / Math.sqrt(CRASH.hull[b.kind]!.mass);
      this.shove(b, { dx: 0, dz: 0, dvx: (dx / flat) * v, dvz: (dz / flat) * v, dspin: (dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw) > 0 ? 3 : -3) * k }, CRASH.lift * k, by);
    }
  }
  /** Every tick, after everybody has moved. Stops at once when somebody's end ends the match. */
  step(): void {
    this.meet(); if (this.m.phase === "ended") return; this.spark(); this.drift();
    if (this.m.tickNo % TELL === 0 && this.moved.size) { this.m.sink.send(null, "roll", this.rows()); this.moved.clear(); }
  }

  // ---- Meeting

  private bodies(): Body[] {
    const out: Body[] = this.garage.parked.map((v) => { const l = this.loose.get(v.id); return { kind: v.kind, x: v.x, y: v.y, z: v.z, yaw: v.yaw, vx: l?.vx ?? 0, vy: l?.vy ?? 0, vz: l?.vz ?? 0, spin: l?.spin ?? 0, parked: v, driver: null }; });
    for (const p of this.m.players.values()) { const s = p.sim; if (p.alive && s.ride) out.push({ kind: s.ride, x: s.x, y: s.y, z: s.z, yaw: s.rideYaw, vx: s.vx, vy: s.vy, vz: s.vz, spin: s.skid, parked: null, driver: p }); }
    return out;
  }
  private meet(): void {
    const moving = (b: Body): boolean => Math.hypot(b.vx, b.vz) > CRASH.rest; let all = this.bodies();
    for (let i = 0; i < all.length; i++) for (let k = i + 1; k < all.length; k++) {
      const a = all[i]!, b = all[k]!; if ((!moving(a) && !moving(b)) || Math.abs(a.y - b.y) > TALL || Math.hypot(a.x - b.x, a.z - b.z) > NEAR) continue;
      const blow = collide(hullOf(a.kind, a), hullOf(b.kind, b)); if (!blow) continue; this.crash(a, b, blow); if (this.m.phase === "ended") return; all = this.bodies(); // The next pair meets them as they are now
    }
  }
  /** Anything that runs into a drum of fuel at speed sets it off. */
  private spark(): void { for (const b of this.bodies()) if (Math.hypot(b.vx, b.vz) > CRASH.nudge) this.m.scenery.shaken(b.driver?.id ?? this.loose.get(b.parked!.id)?.by ?? 0, b.x, b.y + FUEL.h / 2, b.z, VEHICLES[b.kind]!.radius + FUEL.r + 0.25); }
  private crash(a: Body, b: Body, blow: Blow): void {
    const by = (me: Body, other: Body): number => other.driver?.id ?? (other.parked && this.loose.get(other.parked.id)?.by) ?? me.driver?.id ?? 0, toA = by(a, b), toB = by(b, a), loud = blow.hit > CRASH.nudge;
    if (loud) this.m.sink.send(null, "crash", { x: r2(blow.x), y: r2((a.y + b.y) / 2 + 0.6), z: r2(blow.z), hit: Math.round(blow.hit) });
    this.shove(a, blow.a, loud ? hopOf(jolt(blow.a)) : 0, toA); this.shove(b, blow.b, loud ? hopOf(jolt(blow.b)) : 0, toB);
    for (const [me, p, who] of [[a, blow.a, toA], [b, blow.b, toB]] as const) { if (me.driver && loud) this.rattle(me.driver, me, jolt(p), this.m.players.get(who)); if (this.m.phase === "ended") return; }
  }
  /** A blow lands on a vehicle, driven or not. */
  private shove(b: Body, p: Push, up: number, by: number): void {
    const at = { x: b.x, y: b.y, z: b.z }; if (p.dx || p.dz) this.m.phys.move(at, p.dx, 0, p.dz, VEHICLES[b.kind]!.height, VEHICLES[b.kind]!.radius, false);
    if (b.driver) { const s = b.driver.sim; s.x = at.x; s.y = at.y; s.z = at.z; s.vx += p.dvx; s.vz += p.dvz; s.skid += p.dspin; if (up) { s.vy = Math.max(s.vy, up); s.grounded = 0; } return; }
    const v = b.parked!; this.garage.parked = this.garage.parked.map((q) => (q.id === v.id ? { ...q, x: at.x, y: at.y, z: at.z } : q)); this.moved.add(v.id);
    this.loose.set(v.id, { vx: b.vx + p.dvx, vy: Math.max(b.vy, up), vz: b.vz + p.dvz, spin: b.spin + p.dspin, grounded: !up && (this.loose.get(v.id)?.grounded ?? true), by });
  }
  /** What a crash does to whoever was driving: harm on the other's account, and out they go if it was hard enough. */
  private rattle(p: Player, was: Body, jolted: number, other: Player | undefined): void {
    const hurt = (jolted - CRASH.hurts) * CRASH.harm * (1 - VEHICLES[was.kind]!.armor), safe = this.m.tickNo < p.protectedUntil;
    if (other && other !== p && hurt > 0 && !safe) this.m.harm(other, p, CAUSE.roadkill, hurt); if (this.m.phase === "ended" || !p.alive || jolted < CRASH.eject[was.kind]!) return;
    this.garage.abandon(p, other?.id ?? p.id); const s = p.sim, y = s.y + 1; if (this.m.phys.fits(s.x, y, s.z, BODY.standHeight, BODY.radius)) s.y = y;
    s.vx = was.vx * CRASH.keep; s.vz = was.vz * CRASH.keep; s.vy = CRASH.fling; s.grounded = 0;
  }

  // ---- Rolling on

  private moved = new Set<number>();
  private rows(): RollRow[] { return this.garage.parked.filter((v) => this.moved.has(v.id)).map((v) => [v.id, r2(v.x), r2(v.y), r2(v.z), r2(v.yaw), this.loose.get(v.id)?.grounded === false ? 1 : 0]); }
  private drift(): void {
    for (const v of this.garage.parked) {
      const l = this.loose.get(v.id); if (!l) continue; const next = this.glide(v, l); this.garage.parked = this.garage.parked.map((q) => (q.id === v.id ? next.at : q)); this.moved.add(v.id);
      if (next.l) this.loose.set(v.id, next.l); else { this.loose.delete(v.id); continue; }
      const by = this.m.players.get(l.by); if (by) this.garage.mow(by, v.kind, { ...next.at, vx: next.l.vx, vz: next.l.vz }); if (this.m.phase === "ended") return;
    }
  }
  /** One tick of a vehicle by itself. Null for its motion once it lies still. */
  private glide(v: Parked, l: Loose): { at: Parked; l: Loose | null } {
    const d = VEHICLES[v.kind]!, w = this.m.phys, at = { x: v.x, y: v.y, z: v.z }, stick = l.grounded && l.vy <= 0, vy = stick ? 0 : Math.max(-MOVE.maxFall, l.vy - MOVE.gravity * DT);
    w.move(at, l.vx * DT, vy * DT, l.vz * DT, d.height, d.radius, stick); const into = Math.min(0, l.vx * w.wallX + l.vz * w.wallZ), back = -into * (1 + (into < -STUNT.springs ? CRASH.wall : 0));
    const landed = w.grounded && vy <= 0, bounce = landed && -vy > STUNT.springs / 2 ? -vy * CRASH.ground : 0, grounded = landed && !bounce, speed = Math.hypot(l.vx, l.vz), slow = grounded ? Math.max(0, 1 - (CRASH.drag * DT) / Math.max(speed, 0.01)) : 1;
    const vx = (l.vx + w.wallX * back) * slow, vz = (l.vz + w.wallZ * back) * slow, spin = l.spin * Math.exp(-(grounded ? CRASH.calm * 2 : CRASH.calm / 4) * DT), still = grounded && Math.hypot(vx, vz) < CRASH.rest && Math.abs(spin) < CRASH.rest;
    const pose = { ...v, ...at, yaw: wrap(v.yaw + spin * DT) }; return still ? { at: { ...pose, x: r2(at.x), y: r2(at.y), z: r2(at.z), yaw: r2(pose.yaw) }, l: null } : { at: pose, l: { vx, vy: landed ? bounce : vy, vz, spin, grounded, by: l.by } };
  }
}
