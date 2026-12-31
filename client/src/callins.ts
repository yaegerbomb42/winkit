import { DRONE, EMP, GUNSHIP, RIG, RIG_NAMES, ST, STREAK, type Command, type Danger, type RigRow, type Shell, type SimState, type Vec3, type WorldPhysics, type Wreck } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import { Pilot, batteryOf, bearing } from "./pilot";
import type { View } from "./render/view";

/** Milliseconds between overlapping grains of a motor, by kind of machine, and what they sound like from how far. */
const MOTOR: Record<number, { sound: string; every: number; gain: number; range: number }> = { [RIG.drone]: { sound: "buzz", every: 110, gain: 0.7, range: 45 }, [RIG.gunship]: { sound: "rotor", every: 170, gain: 1.2, range: 260 }, [RIG.uav]: { sound: "buzz", every: 160, gain: 0.25, range: 90 } };
/** How long a sentry that fired stays on the little map, in milliseconds. */
const SHOWN = 3000;
const SIDES = ["ahead", "to your right", "behind you", "to your left"] as const;
/** What to say to somebody a reward is after. The place follows where that helps. */
const WARNINGS: Record<number, [text: string, where: boolean]> = { [ST.dog]: ["Attack dog after you", true], [ST.lightning]: ["Lightning! Get out of the ring", false], [ST.sentry]: ["Sentry gun sees you", true], [ST.drone]: ["Strike drone", true], [ST.gunship]: ["Gunship inbound. Get under a roof", false] };

/** The rest of the game, as far as this needs it. */
export interface Stage {
  view: View; audio: AudioSystem; phys: () => WorldPhysics; me: () => number; /** Somebody on my side. */ friend: (id: number) => boolean; look: () => { yaw: number };
  body: () => SimState; explosion: (p: Vec3, radius: number) => void; alert: (text: string, near: boolean) => void; notice: (text: string) => void;
}

/** The sentry guns, drones, gunships and UAVs people have called in, as this browser shows them; and my own drone while I fly it. */
export class CallIns {
  private rows: readonly RigRow[] = []; private due: { at: number; p: Vec3; radius: number }[] = []; private heard = new Map<number, number>(); private fired = new Map<number, number>();
  readonly pilot: Pilot; private up = false;
  constructor(private readonly on: Stage) { this.pilot = new Pilot(on.phys); }

  reset(): void { this.rows = []; this.due = []; this.heard.clear(); this.fired.clear(); this.pilot.reset(); this.up = false; this.on.view.rigs?.clear(); }

  // ---- What the server says

  set(rows: RigRow[], now: number): void {
    const { view, audio } = this.on; this.rows = rows; view.rigs.set(rows, this.on.me()); this.pilot.hear(rows, this.on.me()); if (this.pilot.id) this.up = true; view.rigs.hidden = this.pilot.id;
    for (const [kind, id, , , , , yaw, pitch, , shot] of rows) {
      if (kind !== RIG.sentry || shot <= 0) continue; const gun = view.rigs.fire(id); if (!gun) continue; this.fired.set(id, now); const flat = Math.cos(pitch), d = { x: -Math.sin(yaw) * flat, y: Math.sin(pitch), z: -Math.cos(yaw) * flat }, p = gun.from;
      view.effects.muzzle(p, d.x, d.y, d.z, false, 0.8); view.effects.tracer(p, { x: p.x + d.x * shot, y: p.y + d.y * shot, z: p.z + d.z * shot }, false); audio.at("sentryShot", p, 1, 95, 0.96 + Math.random() * 0.08);
    }
  }
  danger(d: Danger): void {
    const w = WARNINGS[d.streak]; if (!w) return; const body = this.on.body(), side = SIDES[(Math.round(bearing(body, this.on.look().yaw, d) / (Math.PI / 2)) + 4) % 4]!; this.on.alert(w[1] ? `${w[0]}, ${side}` : w[0], true); this.on.audio.play("lock", 0.6);
  }
  wreck(w: Wreck): void {
    const { view, audio } = this.on, me = this.on.me(), name = RIG_NAMES[w.kind] ?? "machine", big = w.kind === RIG.gunship || w.kind === RIG.uav; view.rigs.wreck(w.id); view.effects.blast(w, big ? 4 : 1.6); view.effects.sparks(w, 0, 0, 26); audio.at("blast", w, big ? 1.2 : 0.7, big ? 260 : 90, big ? 0.8 : 1.4);
    if (w.owner === me) { this.on.notice(`Your ${name} was destroyed`); audio.play("dry", 0.7, 0.6); } else if (w.by === me) this.on.notice(`${name} destroyed`);
  }
  /** On its way down, or, without a wait, going off right now: that is a drone. */
  shell(s: Shell, now: number): void {
    const { view, audio } = this.on; if (s.wait <= 0) { this.on.explosion(s, DRONE.blast); return; }
    const gun = view.rigs.fire(s.id); if (gun) { view.effects.muzzle(gun.from, gun.dir.x, gun.dir.y, gun.dir.z, false, 3); view.effects.tracer(gun.from, s, true); audio.at("thunk", gun.from, 1, 220, 0.8); }
    view.effects.ring(s, 0, 1, 0, GUNSHIP.blast, s.wait, 0xff6a3a); this.due = [...this.due, { at: now + s.wait * 1000, p: { x: s.x, y: s.y, z: s.z }, radius: GUNSHIP.blast }];
  }
  /** Somebody's pulse went off. */
  pulse(mine: boolean, at: Vec3 | null): void { this.on.audio.play("emp", 0.9); if (at) this.on.view.effects.ring(at, 0, 1, 0, 30, 0.9, 0x7fd0ff); if (!mine && this.on.body().jamT <= 0) this.on.alert(`EMP. Your rewards are silent for ${EMP.time} seconds`, true); }

  // ---- My drone

  /** I am looking out of it, or out of what is left of it. */
  flying(s: SimState): boolean { return s.droneT > 0 && this.up; }
  /** The same command the server gets, one tick at a time. */
  fly(c: Command | undefined, s: SimState): void { if (s.droneT > 0 && c) this.pilot.step(c, s); else if (s.droneT <= 0) this.up = false; }
  /** Battery, health and signal, each 0 to 1, for the picture around the view. */
  gauges(s: SimState): { battery: number; health: number; noise: number; gone: boolean } { return { battery: batteryOf(s), health: this.pilot.health / 100, noise: this.pilot.id ? Pilot.noise(s, this.pilot.cur) : 1, gone: !this.pilot.id }; }

  // ---- Each frame

  update(now: number, dt: number): void {
    const { view, audio } = this.on; for (const s of this.due) if (s.at <= now) this.on.explosion(s.p, s.radius); this.due = this.due.filter((s) => s.at > now);
    view.rigs.update(dt, (p) => this.on.phys().rayDistance(p.x, p.y, p.z, 0, -1, 0, STREAK.boltRange), (p) => view.effects.dust(p.x, p.y, p.z, 2, 1.2));
    for (const [kind, id, , x, y, z] of this.rows) {
      const m = MOTOR[kind]; if (!m || now < (this.heard.get(id) ?? 0)) continue; this.heard.set(id, now + m.every);
      if (id === this.pilot.id) audio.play(m.sound, 0.13, 0.85 + (this.pilot.speed / DRONE.boost) * 0.35); else audio.at(m.sound, { x, y, z }, m.gain, m.range, kind === RIG.uav ? 0.6 : 0.95 + Math.random() * 0.1);
    }
  }
  /** For the little map: my own, whatever is in the sky for all to see, and sentries that gave themselves away. */
  *marks(now: number, uav: boolean): Generator<{ kind: number; x: number; z: number; yaw: number; mine: boolean }> {
    const me = this.on.me(); for (const [kind, id, owner, x, , z, yaw] of this.rows) if (owner === me ? id !== this.pilot.id : this.on.friend(owner) || uav || kind === RIG.gunship || kind === RIG.uav || now - (this.fired.get(id) ?? -Infinity) < SHOWN) yield { kind, x, z, yaw, mine: owner === me || this.on.friend(owner) };
  }
}
