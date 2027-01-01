import { CAMERA, CAUSE, LETHAL, LETHALS, TICK_RATE, aloft, eyePosition, flyCamera, gunOf, isLethalAct, smokeBetween, stuck, viewDir, type CameraRow, type LethalAct, type Phase, type ServerMessages, type SmokeRow, type WorldPhysics } from "@winkit/shared";
import type { Player } from "./player";

/** What this needs from the match it belongs to. */
export interface GadgetHost {
  readonly tickNo: number; readonly phase: Phase; readonly players: ReadonlyMap<number, Player>; readonly phys: WorldPhysics;
  readonly sink: { send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void };
  wave(by: number, x: number, y: number, z: number, b: { radius: number; damage: number; cause: number }): void;
  friendly(a: number, b: number): boolean;
  harm(from: Player, to: Player, cause: number, amount: number, distance?: number): void;
}
interface Camera { row: CameraRow; born: number }
interface Dose { from: number; weapon: number; amount: number; left: number; next: number }
/** Most clouds in a match, and how near a new puff has to be to feed an old one. */
const MOST_CLOUDS = 28, FEED = 1.6;

/** Sticky cameras, smoke, and poison: whatever keeps going after it has left somebody's hands. */
export class Gadgets {
  smoke: SmokeRow[] = [];
  private cameras: Camera[] = []; private doses = new Map<number, Dose>(); private nextCamera = 1; private nextCloud = 1;
  constructor(private readonly m: GadgetHost) {}

  get cams(): CameraRow[] { return this.cameras.map((c) => c.row); }

  // ---- The third pocket

  give(p: Player, kind: number): void { p.lethal = { kind, left: LETHALS[kind]?.count ?? 0, ready: 0 }; this.tell(p); }
  act(id: number, act: unknown): void {
    const p = this.m.players.get(id); if (!p?.alive || !isLethalAct(act)) return;
    ({ throw: () => this.throwCamera(p), look: () => { const c = this.newest(id); if (c) p.watch = c.row; }, leave: () => { p.watch = null; }, blow: () => this.blow(p) } satisfies Record<LethalAct, () => void>)[act]();
  }
  private tell(p: Player): void { if (!p.bot) this.m.sink.send(p.id, "lethal", { kind: p.lethal.kind, left: p.lethal.left }); }
  private newest(owner: number): Camera | undefined { return this.cameras.filter((c) => c.row.owner === owner && stuck(c.row)).at(-1); }
  private throwCamera(p: Player): void {
    const { m } = this, s = p.sim; if (p.lethal.kind !== LETHAL.camera || p.lethal.left <= 0 || m.tickNo < p.lethal.ready || m.phase === "countdown" || m.phase === "ended" || aloft(s) || s.droneT > 0) return;
    p.lethal = { ...p.lethal, left: p.lethal.left - 1, ready: m.tickNo + CAMERA.wait * TICK_RATE }; p.protectedUntil = 0;
    const o = eyePosition(s), d = viewDir(s.yaw, s.pitch), row: CameraRow = { id: this.nextCamera++, owner: p.id, ...o, vx: d.x * CAMERA.speed, vy: d.y * CAMERA.speed + 1.5, vz: d.z * CAMERA.speed, nx: 0, ny: 0, nz: 0 };
    this.cameras.push({ row, born: m.tickNo }); m.sink.send(null, "cam", row); this.tell(p);
  }
  /** The one being looked through, or else the newest. It needs a moment after sticking. */
  private blow(p: Player): void {
    const c = this.cameras.find((q) => q.row === p.watch) ?? this.newest(p.id); if (!c || this.m.tickNo - c.born < CAMERA.arm * TICK_RATE) return;
    this.remove(c, true); const { x, y, z } = c.row; this.m.wave(p.id, x, y, z, { radius: CAMERA.radius, damage: CAMERA.damage, cause: CAUSE.camera });
  }
  private remove(c: Camera, boom: boolean): void {
    this.cameras = this.cameras.filter((q) => q !== c); for (const p of this.m.players.values()) if (p.watch === c.row) p.watch = null;
    const { id, x, y, z } = c.row; this.m.sink.send(null, "camGone", { id, boom, x, y, z });
  }
  /** A bullet went from here, this far. A camera next to its way breaks. */
  shot(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, reach: number): void {
    for (const c of this.cameras) {
      const x = c.row.x - ox, y = c.row.y - oy, z = c.row.z - oz, along = x * dx + y * dy + z * dz; if (along < 0 || along > reach + CAMERA.reach) continue;
      if (Math.hypot(x - dx * along, y - dy * along, z - dz * along) < CAMERA.reach) this.remove(c, false);
    }
  }
  private fly(c: Camera): void { c.row = flyCamera(c.row, this.m.phys); if (!stuck(c.row)) return; c.born = this.m.tickNo; this.m.sink.send(null, "cam", c.row); }

  // ---- Smoke

  puff(x: number, y: number, z: number, g: { radius: number; seconds: number }): void {
    const until = this.m.tickNo + Math.round(g.seconds * TICK_RATE), old = this.smoke.find((c) => Math.hypot(c.x - x, c.y - y, c.z - z) < FEED);
    const row: SmokeRow = old ? { ...old, until } : { id: this.nextCloud++, x, y: y + g.radius * 0.35, z, radius: g.radius, until };
    this.smoke = [...this.smoke.filter((c) => c !== old), row].slice(-MOST_CLOUDS); this.m.sink.send(null, "smoke", row);
  }
  /** Whether smoke hangs between two places. */
  hides(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean { return smokeBetween(this.smoke, ax, ay, az, bx, by, bz); }

  // ---- Poison

  poison(from: Player, to: Player, weapon: number, fit: number): void {
    const g = gunOf(weapon, fit).poison; if (!g || !to.alive || this.m.friendly(from.id, to.id)) return;
    this.doses.set(to.id, { from: from.id, weapon, amount: g.perSecond, left: g.seconds, next: this.m.tickNo + TICK_RATE }); this.m.sink.send(to.id, "poison", { seconds: g.seconds });
  }
  /** A field kit gets it out of them. */
  cure(p: Player): void { if (this.doses.delete(p.id)) this.m.sink.send(p.id, "poison", { seconds: 0 }); }
  private sicken(): void {
    for (const [id, d] of [...this.doses]) {
      const to = this.m.players.get(id), from = this.m.players.get(d.from); if (!to?.alive || !from) { this.doses.delete(id); continue; }
      if (this.m.tickNo < d.next) continue; if (d.left <= 1) this.doses.delete(id); else this.doses.set(id, { ...d, left: d.left - 1, next: d.next + TICK_RATE });
      this.m.harm(from, to, d.weapon, d.amount, Math.hypot(from.sim.x - to.sim.x, from.sim.z - to.sim.z)); if (this.m.phase === "ended") return;
    }
  }

  // ---- Housekeeping

  step(): void {
    const t = this.m.tickNo; if (this.smoke.some((c) => c.until <= t)) this.smoke = this.smoke.filter((c) => c.until > t);
    for (const c of [...this.cameras]) { if (stuck(c.row)) { if (t - c.born > CAMERA.life * TICK_RATE) this.remove(c, false); } else if (t - c.born > CAMERA.fly * TICK_RATE) this.remove(c, false); else this.fly(c); }
    this.sicken();
  }
  /** Dead, gone or starting over: their cameras go dark and what was in their blood is forgotten. */
  forget(p: Player): void {
    for (const c of this.cameras.filter((q) => q.row.owner === p.id)) this.remove(c, false);
    this.cure(p); p.watch = null; if (p.lethal.kind) this.give(p, LETHAL.none);
  }
}
