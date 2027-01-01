import { isTouch } from "./settings";
import { chassisOf } from "./render/vehicles";
import { CAUSE, DOG, ST, STREAK, STREAKS, VEHICLES, canBoard, type Bolt, type DogRow, type Parked, type RollRow, type ServerMessages, type SimState, type Vec3 } from "@winkit/shared";
import type { AudioSystem } from "./audio";
import type { View } from "./render/view";
import type { UI } from "./ui";

/** Closing speed of a crash as loud as they get. */
const CRUNCH = 38;
const BARK_EVERY = 1100, ENGINE_EVERY = 150, HONK_EVERY = 300, /** How long the keys of a vehicle are shown after getting in. */ LESSON = 6000;

/** The player's side of kill streaks: what is waiting to be called in, and the sight and sound of what others called. */
export class StreakBoard {
  list: readonly number[] = []; streak = 0;
  private parked = new Map<number, Parked>(); private due: { b: Bolt; at: number }[] = []; private barkAt = 0; private engines = new Map<number, number>(); private horns = new Map<number, number>();
  /** Feedback the camera adds: how bright the sky just got, and how hard the ground shook. */
  flash = 0;
  constructor(private view: View, private audio: AudioSystem, private ui: UI) {}

  reset(): void { this.list = []; this.streak = 0; this.due = []; this.parked.clear(); this.engines.clear(); this.horns.clear(); this.flash = 0; this.view.machines?.clear(); }
  welcome(parked: Parked[], earned: number[]): void { this.reset(); for (const v of parked) this.park(v); this.list = earned; }
  earned(m: ServerMessages["earned"]): void {
    const fresh = m.list.length > this.list.length ? STREAKS[m.list.at(-1)!] : undefined; this.list = m.list; this.streak = m.streak;
    if (fresh) { this.audio.play("streakReady", 0.6, 1, 0.25); this.ui.streakReady(fresh.name); }
  }
  called(by: string, mine: boolean, streak: number, at: Vec3 | null): void {
    const s = STREAKS[streak]; if (!s) return;
    if (mine) { this.audio.play(streak === ST.juggernaut ? "armor" : "mega", 0.8, 0.85); this.ui.notice(s.name); if (at) this.view.effects.burst(at, 0xffd08a); return; }
    this.ui.streakCalled(by, s.name); if (at) { this.view.effects.burst(at, 0xff7a4a); this.audio.at("mega", at, 0.8, 50, 0.85); }
  }
  setDogs(rows: DogRow[]): void { this.view.machines.setDogs(rows); }
  park(v: Parked): void { this.parked.set(v.id, v); this.view.machines.park(v); }
  /** Vehicles nobody drives that were knocked about. */
  roll(rows: RollRow[]): void { for (const r of rows) { const [id, x, y, z, yaw] = r, v = this.parked.get(id); if (!v) continue; this.parked.set(id, { ...v, x, y, z, yaw }); this.view.machines.roll(r); } }
  /** Metal on metal: louder, deeper and brighter the harder it was. */
  crash(m: ServerMessages["crash"], ear: Vec3): void {
    const k = Math.min(1, m.hit / CRUNCH), near = Math.max(0, 1 - Math.hypot(m.x - ear.x, m.y - ear.y, m.z - ear.z) / 30); this.audio.at("thunk", m, 0.5 + k * 0.5, 130, 1.05 - k * 0.45); this.audio.at("land", m, 0.4 + k * 0.6, 110, 0.9 - k * 0.35);
    this.view.effects.sparks(m, 0, 0, Math.round(8 + k * 40)); if (k > 0.5) this.view.effects.slam({ x: m.x, y: m.y - 0.5, z: m.z }, k * 1.5); this.shaken = Math.max(this.shaken, near * k * 1.1);
  }
  board(id: number): void { this.parked.delete(id); this.view.machines.board(id); }
  /** The spot glows and crackles first: that is the warning. */
  bolt(b: Bolt, now: number): void { this.due.push({ b, at: now + b.wait * 1000 }); this.view.effects.ring(b, 0, 1, 0, STREAK.boltRadius, b.wait, 0x9fc8ff); this.audio.at("crackle", b, 1, 70); }
  private boarded = 0;
  /** What E would do about vehicles, if anything. */
  hint(s: SimState, key: string, now: number): string {
    if (!s.ride) this.boarded = 0; else if (!this.boarded) this.boarded = now;
    if (s.ride) return now - this.boarded > LESSON ? "" : isTouch ? "Use to get out   Jump for the handbrake" : `[${key}] Get out   [Shift] Boost   [Space] Handbrake   [C] Horn`;
    for (const v of this.parked.values()) if (canBoard(s, v)) return `[${key}] Drive ${VEHICLES[v.kind]?.name ?? "vehicle"}`;
    return "";
  }
  update(now: number, dt: number, ear: Vec3): void {
    for (const d of this.due) if (d.at <= now) this.strike(d.b, ear); this.due = this.due.filter((d) => d.at > now);
    if (now > this.barkAt) { this.barkAt = now + BARK_EVERY * (0.6 + Math.random() * 0.8); const pack = [...this.view.machines.pack()], d = pack[Math.floor(Math.random() * pack.length)]; if (d) this.audio.at("bark", d.pos, 1, DOG.sight * 0.8, 0.9 + Math.random() * 0.2); }
    this.flash = Math.max(0, this.flash - dt * 2.2);
  }
  /** The shake is read once by the camera, right after {@link update}. */
  private strike(b: Bolt, ear: Vec3): void {
    const d = Math.hypot(b.x - ear.x, b.z - ear.z), up = { x: b.x, y: b.y + 0.1, z: b.z }; this.view.machines.strike(up); this.view.effects.slam(up, 2); this.view.effects.burst(up, 0xbfdcff); this.view.effects.impact(up, 0, 1, 0, 0, true, true);
    this.flash = Math.max(this.flash, Math.min(0.5, 0.55 - d / 300)); this.shaken = Math.max(this.shaken, Math.max(0, 1 - d / 60)); this.audio.play("thunder", Math.max(0.2, 1 - d / 220), 0.92 + Math.random() * 0.16, Math.min(0.6, d / 340));
  }
  private shaken = 0;
  takeShake(): number { const s = this.shaken; this.shaken = 0; return s; }
  /** Vehicles nobody is in, for the little map. */
  get lot(): Iterable<Parked> { return this.parked.values(); }
  /** Every driver has a horn of their own, and most are out of tune. */
  honk(id: number, at: Vec3, own: boolean, now: number): void {
    if (now < (this.horns.get(id) ?? 0)) return; this.horns.set(id, now + HONK_EVERY); const rate = 0.7 + ((id * 37) % 60) / 100; if (own) this.audio.play("honk", 0.45, rate); else this.audio.at("honk", at, 0.9, 110, rate);
  }
  /** Short overlapping grains whose pitch follows the speed. */
  engine(id: number, kind: number, at: Vec3, speed: number, own: boolean, now: number): void {
    if (now < (this.engines.get(id) ?? 0)) return; this.engines.set(id, now + ENGINE_EVERY); const top = VEHICLES[kind]?.top ?? 15, rate = chassisOf(kind).pitch * (0.62 + (Math.min(1, speed / top) % 0.34) * 1.1 + Math.min(1, speed / top) * 0.5);
    if (own) this.audio.play("engine", 0.3, rate); else this.audio.at("engine", at, 0.8, 75, rate);
  }
  /** How a death by one of these reads, or null when it was something else. */
  static verb(cause: number): string | null { return cause === CAUSE.bolt ? "struck down" : cause === CAUSE.dog ? "set a dog on" : cause === CAUSE.roadkill ? "ran over" : cause === CAUSE.fuel ? "blew up a drum by" : cause === CAUSE.sentry ? "left a sentry gun for" : cause === CAUSE.drone ? "flew a drone into" : cause === CAUSE.gunship ? "sent a gunship after" : cause === CAUSE.camera ? "blew up a camera next to" : null; }
}
