import { BTN, FL, HEALTH, MODE, NET, WP, createSim, rideFlags, tuningOf, wrapAngle, type ClassSetup, type ClipShot, type Command, type EntitySample, type SimState, type CameraRow } from "@winkit/shared";
import { emptyTally, type Tally } from "./awards";
import type { Sighting } from "./sight";

export class Player {
  sim: SimState;
  health = HEALTH;
  alive = false;
  respawnTick = 0; spawnTick = 0; protectedUntil = 0;
  kills = 0; deaths = 0; headshots = 0;
  legHits = 0;
  /** Kills since the last death, the rewards still to be called in, and whether the extra health is on. */
  streak = 0; earned: readonly number[] = []; juggernaut = false;
  /** The class they set up, the one in their crate, which crate that is, and whether they have it. `Classes` keeps it. */
  setup: ClassSetup | null = null; kit: { crate: number; setup: ClassSetup | null; worn: boolean } = { crate: 0, setup: null, worn: false };
  /** Whose side they are on, 0 for nobody's; the friends they came with; and whether others may join them. `Squads` keeps it. */
  team = 0; party = ""; fill = true;
  /** A bot whose teammate is out and looks over its shoulder: what it sees is worked out as for a person. */
  guide = false;
  /** For the awards at the end. */
  tally: Tally = emptyTally();
  killTicks: number[] = [];
  burstShots = 0; lastShotTick = -999;
  shots: ClipShot[] = [];
  connected = true;
  vote = false;
  /** What is left of a Shield. It is part of `health`, takes damage first and goes when the clock runs out. */
  shield = 0;
  /** Finishing position; 0 while still in it. */
  place = 0;
  /** Came after the start: watches this one and plays the next. */
  late = false;
  /** What they wear and how often they have won, for others to see. */
  look = 0; wins = 0;
  /** What is in their third pocket, and the tick from which they can throw again. */
  lethal = { kind: 0, left: 0, ready: 0 };
  /** The camera they are looking through. */
  watch: CameraRow | null = null;
  /** Has voice chat switched on. */
  voice = false;
  /** What is known of the lines to each of the others. People only; `Sight` keeps it. */
  visible = new Map<number, Sighting>();
  /** Until this tick the map marks where they are: they fired or used a power. */
  loudUntil = -1;
  /** Since the last footfall. */
  readonly gait = { x: 0, z: 0, walked: 0, grounded: true };

  /** Tick at which they have all their building charges again. */
  builtFull = 0;

  // ---- Use button
  /** Down in the last command the client really sent; a silent spell does not count as letting go. */
  useHeld = false;
  /** Down at some point this tick, even if already released. */
  used = false;
  /** This press has not taken a weapon yet. */
  canTake = false;

  // ---- Command stream
  queue: Command[] = [];
  lastSeq = 0; budget = 3; starved = 0; dropped = 0;

  private ring: EntitySample[] = [];
  private newest = -1; private oldest = 0;

  /** Health of the body itself, without a Shield. */
  get body(): number { return this.health - this.shield; }
  set body(v: number) { this.health = v + this.shield; }
  hurt(amount: number): void { this.shield = Math.max(0, this.shield - amount); this.health -= amount; }
  raiseShield(amount: number): void { this.dropShield(); this.shield = amount; this.health += amount; }
  dropShield(): void { this.health -= this.shield; this.shield = 0; }
  /** Only here for the warm-up: counts towards no match and is on no side. */ company = false;
  constructor(readonly id: number, public name: string, public weapon: number = WP.pistol, /** Played by the computer. */ readonly bot = false) {
    this.sim = createSim(weapon);
    for (let i = 0; i < NET.historyTicks; i++) this.ring.push({ id, flags: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 1.6, weapon: 0, size: 1 });
  }
  /** Call after every client command, before the next one overwrites its buttons. */
  trackUse() {
    const down = (this.sim.prev & BTN.use) !== 0;
    if (down) { this.used = true; if (!this.useHeld) this.canTake = true; }
    this.useHeld = down;
  }
  get using() { return this.used || (this.sim.prev & BTN.use) !== 0; }
  /** Once a tick, after pickups: a released press is over. */
  endUse() { this.used = false; if (!this.useHeld) this.canTake = false; }
  clearUse() { this.useHeld = this.used = this.canTake = false; }
  flags(tick: number): number {
    const s = this.sim;
    return (s.grounded ? FL.grounded : 0) | (s.mode === MODE.slide ? FL.slide : 0) | (s.mode === MODE.mantle ? FL.mantle : 0)
      | (s.mode === MODE.climb ? FL.climb : 0) | (s.ads > 0.5 ? FL.ads : 0) | (s.reload > 0 ? FL.reload : 0) | (s.sprint ? FL.sprint : 0)
      | (s.leg > 0.2 ? FL.limp : 0) | (s.flashT > 0 ? FL.flash : 0) | (s.megaT > 0 ? FL.mega : 0)
      | (s.shieldT > 0 ? FL.shield : 0) | (s.crouched ? FL.crouch : 0) | (tick < this.protectedUntil ? FL.protected : 0)
      | rideFlags(s.ride) | (s.juggT > 0 ? FL.juggernaut : 0) | (s.mode === MODE.dive ? FL.dive : s.mode === MODE.chute ? FL.dive | FL.chute : 0) | (s.ride && s.prev & BTN.crouch ? FL.horn : 0) | (tuningOf(s.perks).steps < 1 ? FL.quiet : 0);
  }
  record(tick: number) {
    const s = this.sim, e = this.ring[tick % NET.historyTicks]!;
    e.flags = this.flags(tick); e.x = s.x; e.y = s.y; e.z = s.z; e.yaw = s.yaw; e.pitch = s.pitch; e.eye = s.eye; e.size = s.size; e.weapon = s.weapon; e.fit = s.fit; e.head = s.rideYaw;
    if (this.newest !== tick - 1 && this.newest !== tick) this.oldest = tick;
    this.newest = tick; this.oldest = Math.max(this.oldest, tick - NET.historyTicks + 1);
  }
  /** The last tick there is a pose of. */ get last(): number { return this.newest; }
  /** Forget poses from before a teleport so nothing can be rewound across it. */
  clearHistory() { this.newest = -1; }
  /** Pose at a fractional tick, clamped to what is on record. */
  poseAt(tick: number, out: EntitySample): EntitySample | null {
    if (this.newest < 0) return null;
    const t = Math.min(this.newest, Math.max(this.oldest, tick)), a = Math.floor(t), k = t - a;
    const p = this.ring[a % NET.historyTicks]!, q = this.ring[Math.min(a + 1, this.newest) % NET.historyTicks]!;
    let dy = q.yaw - p.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    out.id = this.id; out.flags = p.flags;
    out.x = p.x + (q.x - p.x) * k; out.y = p.y + (q.y - p.y) * k; out.z = p.z + (q.z - p.z) * k;
    out.yaw = p.yaw + dy * k; out.pitch = p.pitch + (q.pitch - p.pitch) * k; out.eye = p.eye + (q.eye - p.eye) * k; out.head = (p.head ?? 0) + wrapAngle((q.head ?? 0) - (p.head ?? 0)) * k; out.size = p.size + (q.size - p.size) * k; out.weapon = p.weapon; out.fit = p.fit;
    return out;
  }
}
