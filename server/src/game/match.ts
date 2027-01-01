import {
  ARMOR_MAX, BODY, STRETCH, bend, loose, stretch, CAUSE, FL, DIVE, DT, FILM, FUEL, MODE, SKIES, ENDED_TIMEOUT, EV, HEALTH, ITEMS, LATE_JOIN_WAIT, NET, QUIET, POWER, PW,
  REGION, REPLAY, RESPAWN_TIME, SCENE, RULES, SURFACE_BODY, SURFACE_NONE, SNAPSHOT_EVERY, TEAM, SPAWN_PROTECTION, TICK_RATE, VEHICLES, WEAPONS, WP, Writer, canTakeAxe, canTakeDrop, canTakeItem, clamp, copySim, createSim, inSeat, gunOf, packClip,
  BUYBACK, MODE_DIVE, allied, cleanWish, createFlight, createStepOut, placeAmongPeople, sidesOf, createZone, aloft, board, flightTime, defaultBuildRules, defaultSettings, flightAdvance, flightStep, horizSpeed, isLeg, mulberry, pelletDirection, rayBody, sanitizeSettings, scoreKill, selectClip, shownName, tuningOf,
  stepPlayer, swapHands, weaponDamage, weaponOfItem, woundLeg, writeEntity, writeShot, writeSnapshotHead, zoneDamage, zoneMargin,
  type Command, type Drop, type MateRow, type Mode, type TeamJoin, type EntitySample, type Flight, type Flyer, type KillClip, type MatchFacts, type MatchSettings, type Phase, type Resting, type ServerMessages, type ShotEvent,
  type BuildRules, type StepOut, type Taker, type WorldPhysics, type Zone,
} from "@winkit/shared";
import { awardsOf, emptyTally } from "./awards";
import { Building } from "./building";
import { Classes } from "./classes";
import { Buyback } from "./buyback";
import { Crates } from "./crates";
import { Gadgets } from "./gadgets";
import { Noises } from "./noises";
import { Player } from "./player";
import { Scenery } from "./scenery";
import { MUFFLED_SHOWS, POWER_SHOWS, SHOT_SHOWS, Sight } from "./sight";
import { equip, joinsIn, musterOf, type Muster } from "./warmup";
import { pickSpawn } from "./spawns";
import { Squads } from "./squads";
import { Streaks } from "./streaks";
import { Things } from "./things";

export interface MatchSink {
  /** Send to one player, or to everyone in the room when `to` is null. */
  send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void;
}
export interface MatchOptions {
  isPrivate: boolean; seed?: number;
  /** Everybody on their own, or teams of up to four. */
  mode?: Mode;
  /** Where this match starts counting ticks. Matches with different ones send and tidy up at different moments. */
  turn?: number;
  /** Called right before every match starts, to take in or send away bots. With it, one person is enough to start. */
  staff?: () => void;
  /** A private match begins: whoever only kept people company in the warm-up goes. */
  clear?: () => void;
  /** Whether a match opens with a jump from the planes. Without it everybody starts where they stand. */
  drop?: boolean;
  /** How building works here. */
  build?: BuildRules;
  /** Called once for every person whose match is decided, when their place is known. Not for bots, late arrivals or those who left before. */
  settled?: (id: number, facts: MatchFacts) => void;
}

const secs = (s: number) => Math.round(s * TICK_RATE);
/** Buttons that went down somewhere in `skipped`. What was held from before, in `held`, is no new press. */
const pressedIn = (skipped: readonly Command[], held: number): number => skipped.reduce((all, c, i) => all | (c.buttons & ~(skipped[i - 1]?.buttons ?? held)), 0);
const sample = (): EntitySample => ({ id: 0, flags: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 0, weapon: 0, size: 1 });
/** How much of your own grenade you feel, and how hard one throws you in metres per second. */
const SELF_BLAST = 0.35, BLAST_PUSH = 9;
type Point = [number, number, number];
const centimetres = ([x, y, z]: Point): Point => { const r = (n: number): number => Math.round(n * 100) / 100; return [r(x), r(y), r(z)]; };
/** What one shot did, by victim. */
type Hits = Map<Player, { amount: number; region: number; distance: number }>;
/** Ticks between two words to a team about its own. */
const SQUAD_EVERY = 12;
/** Lower than anything there is to stand on. */
const THE_VOID = -32;
/** A gun falls from knee height, at most this many metres. */
const KNEE = 0.5, DEEP = 300;
/** A blade reaches no further than this, in metres, and opens doors instead of chipping at them. */
const BLADE = 3;
/** How far from the middle of a piece that broke something may have hung on to it, and how close to a surface it holds, in metres. */
const LOOSE = 5, GRIP = 0.1;

/**
 * One match, start to rematch. Pure simulation: it knows nothing about sockets or rooms, so tests
 * drive it directly and it could be hosted by anything that can call `tick()` sixty times a second.
 */
export class Match {
  readonly players = new Map<number, Player>();
  settings: MatchSettings = defaultSettings();
  tickNo = 0;
  phase: Phase = "waiting";
  /** Tick at which the current phase ends; 0 when it has no clock. */
  phaseEnd = 0;
  hostId = 0;
  /** Tomahawks stuck in the world, guns left on the ground, and the fallout. */
  axes: Resting[] = [];
  drops: Drop[] = [];
  zone: Zone | null = null;
  /** The planes of this match, until the last one is gone. */
  flight: Flight | null = null;
  /** Rewards for kills in a row: vehicles, dogs, bolts. */
  readonly streaks = new Streaks(this);
  /** Powers coming down from the sky. */
  readonly crates: Crates;
  /** The classes people set up, and the crates that bring them. */
  readonly classes = new Classes(this);
  /** What teams earn, and the respawn kits they spend it on. */
  readonly buyback = new Buyback(this);
  /** Sticky cameras, smoke and poison. */
  readonly gadgets = new Gadgets(this);
  /** Drums of fuel and the church bell. */
  readonly scenery = new Scenery(this);
  /** Furniture and clutter that can be knocked about. */
  readonly things: Things;
  /** What people have put up. */
  readonly building: Building;
  /** Who belongs together, in a teams match. */
  readonly squads: Squads | null;
  /** What the weather is, and who won last time; 0 is nobody. */
  sky = 0; champion = 0;
  private nextDrop = 1;
  /** For each item on the map, the tick it comes back; 0 when it is there. */
  private taken: number[] = [];
  private flyers: (Flyer & { lag: number; from: number; o: [number, number, number] })[] = [];
  private nextFlyer = 1;
  private shots: ShotEvent[] = [];
  private deaths: { x: number; z: number; tick: number }[] = [];
  private bestClip: KillClip | null = null;
  private winningClip: KillClip | null = null;
  private rnd: () => number;
  private out: StepOut = createStepOut();
  private env = { frozen: false };
  private pose = sample();
  private sight: Sight; private noises = new Noises(); private told = new Set<number>();
  private writer = new Writer();

  /** The map as it is in this match, with what was put up here. */
  readonly phys: WorldPhysics;

  constructor(readonly opts: MatchOptions, world: WorldPhysics, readonly sink: MatchSink) {
    this.phys = world.fork(); this.tickNo = opts.turn ?? 0; this.things = new Things(this); this.sight = new Sight(this.phys); this.rnd = mulberry(opts.seed ?? (Math.random() * 2 ** 32) >>> 0); this.crates = new Crates(this, () => this.rnd()); this.building = new Building(this, opts.build ?? defaultBuildRules()); this.squads = opts.mode === "teams" ? new Squads(this.players, opts.isPrivate) : null;
  }

  // ---- People

  join(id: number, name: string, bot = false, how?: TeamJoin, company = false): Player {
    const p = new Player(id, name, undefined, bot);
    p.company = company; if (!company) this.squads?.place(p, cleanWish(how), this.tickNo); // Company in a warm-up is on nobody's side
    this.players.set(id, p);
    if (!this.hostId && !bot) this.hostId = id;
    if (this.phase === "live") { p.place = this.players.size; p.late = true; this.lendEyes(p); } // Too late for this one: watch, then play the next
    else if (this.phase === "countdown" || (this.phase === "waiting" && (!bot || company))) this.spawn(p);
    if (!bot && this.phase === "waiting" && this.phaseEnd) this.phaseEnd = Math.max(this.phaseEnd, this.tickNo + secs(LATE_JOIN_WAIT));
    return p;
  }
  leave(id: number) {
    const p = this.players.get(id);
    if (!p) return;
    this.streaks.forget(p); this.classes.forget(p); this.gadgets.forget(p); this.players.delete(id); this.building.disown(id);
    this.sight.forget(id); for (const q of this.players.values()) q.visible.delete(id);
    if (this.hostId === id) this.hostId = this.people[0]?.id ?? 0;
    if (this.champion === id) this.champion = 0;
    if (this.lastOut === id) this.lastOut = 0; // Whoever gets this id next did not win anything
    this.flyers = this.flyers.filter((q) => q.owner !== id);
    this.clearAxes(id); if (!p.bot) this.countVotes();
  }
  setConnected(id: number, on: boolean) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = on; p.queue.length = 0; p.starved = 0; p.budget = 3; p.clearUse(); this.countVotes();
  }
  /** Host of a private room, waiting only. Public matches keep the defaults. */
  applySettings(id: number, patch: unknown): boolean {
    if (!this.opts.isPrivate || this.phase !== "waiting" || id !== this.hostId) return false;
    const next = sanitizeSettings(this.settings, patch);
    if (!next) return false;
    this.settings = next;
    return true;
  }
  /** The host of a private room starts the match. */
  requestStart(id: number): boolean {
    if (this.phase !== "waiting" || !this.opts.isPrivate || id !== this.hostId) return false;
    if (!this.canStart()) { this.sink.send(id, "notice", { text: this.squads ? "You need people in at least two teams" : "You need at least two players" }); return false; }
    this.beginCountdown();
    return true;
  }
  vote(id: number, yes: boolean) {
    const p = this.players.get(id);
    if (!p || this.phase !== "ended") return;
    p.vote = yes; this.countVotes();
  }
  /** More than half of those still here want another one. Asked again whenever that number changes, so nobody holds up a rematch by leaving. */
  private countVotes(): void {
    if (this.phase !== "ended") return;
    const here = this.people.filter((q) => q.connected), n = here.filter((q) => q.vote).length;
    if (n * 2 > here.length && this.canStart()) this.beginCountdown();
  }
  /** Over to another team, before a private match. */
  changeTeam(id: number, team: unknown): boolean { const p = this.players.get(id); return !!p && this.opts.isPrivate && this.phase === "waiting" && !!this.squads?.move(p, team); }
  /** Yourself, or somebody on your side: whatever hurts, hunts or gives away passes them by. */
  friendly(a: number, b: number): boolean { if (a === b) return true; const p = this.players.get(a), q = this.players.get(b); return !!p && !!q && allied(p, q); }
  /** Everybody still up on somebody's side, without them. */
  mates(p: Player): Player[] { return p.team ? [...this.players.values()].filter((q) => q.alive && allied(p, q)) : []; }
  /** Everybody who is not a bot, in the order they came. Only they host, vote and keep a match going. */
  get people(): Player[] { return [...this.players.values()].filter((p) => !p.bot); }
  private canStart(): boolean { return this.opts.staff ? this.people.length > 0 : sidesOf([...this.players.values()].filter((p) => !p.company)) >= RULES.minPlayers; }

  /** Whole seconds until people can fight for real; 0 when nobody is counting. */
  get startsIn(): number {
    if (!this.phaseEnd || (this.phase !== "waiting" && this.phase !== "countdown")) return 0;
    return Math.max(0, Math.ceil((this.phaseEnd - this.tickNo) / TICK_RATE)) + (this.phase === "waiting" ? RULES.countdown : 0);
  }

  // ---- Phases

  /** Puts the map back the way it was: items out, nothing in the air. */
  private reset() {
    this.flyers = []; this.deaths = []; this.zone = this.flight = null; this.clearAxes(); this.clearDrops(); this.streaks.clear(); this.crates.clear(); this.scenery.clear(); this.things.clear(); this.building.clear(); this.gadgets.smoke = []; for (const p of this.players.values()) this.gadgets.forget(p);
    this.taken.forEach((t, i) => { if (t) this.sink.send(null, "item", { i, on: true, by: 0 }); }); this.taken = [];
  }
  private clearAxes(owner = 0) {
    for (let i = this.axes.length - 1; i >= 0; i--) if (!owner || this.axes[i]!.owner === owner) { this.sink.send(null, "axe", { id: this.axes[i]!.id, by: 0 }); this.axes.splice(i, 1); }
  }
  private beginCountdown() {
    this.waited = 0; this.opts.clear?.(); this.squads?.merge(); this.opts.staff?.();
    this.phase = "countdown"; this.phaseEnd = this.tickNo + secs(RULES.countdown);
    this.bestClip = this.winningClip = null; this.reset(); this.sky = (this.sky + 1 + Math.floor(this.rnd() * (SKIES - 1))) % SKIES; // Never the same twice running
    for (const p of this.players.values()) {
      p.kills = p.deaths = p.headshots = 0; p.vote = false; p.killTicks = []; p.shots = []; p.alive = false; p.place = 0; p.late = false; p.tally = emptyTally();
    }
    for (const p of this.players.values()) this.spawn(p);
  }
  private advancePhase() {
    const t = this.tickNo;
    if (this.phase === "waiting") {
      if (this.opts.isPrivate || !this.canStart()) this.phaseEnd = 0;
      else if (!this.phaseEnd) this.phaseEnd = t + secs(RULES.wait);
      else if (t >= this.phaseEnd) this.beginCountdown();
    } else if (this.phase === "countdown") {
      if (!this.canStart()) { this.phase = "waiting"; this.phaseEnd = 0; }
      else if (t >= this.phaseEnd) { if (this.squads?.awaiting(t) && this.waited < TEAM.hold) { this.waited++; this.phaseEnd = t + secs(1); } else this.goLive(); }
    } else if (this.phase === "live") {
      if (t >= this.phaseEnd) this.finish("time");
      else if (this.sides <= 1) this.finish("last");
    } else if (t >= this.phaseEnd) {
      if (!this.opts.isPrivate && this.canStart()) this.beginCountdown();
      else { this.phase = "waiting"; this.phaseEnd = 0; for (const p of this.players.values()) { p.vote = false; p.place = 0; this.spawn(p); } this.reset(); }
    }
  }
  /** Seconds this start has been put off for friends on the way. */
  private waited = 0;
  private goLive() {
    this.phase = "live"; this.phaseEnd = this.tickNo + secs(this.settings.timeLimit);
    this.zone = createZone(this.phys.map, Math.floor(this.rnd() * 2 ** 31), this.settings.timeLimit, this.tickNo);
    this.sink.send(null, "zone", this.zone); this.crates.begin(); if (this.opts.drop) { this.takeOff(); this.streaks.strew(this.rnd); }
    this.classes.begin(); this.buyback.begin();
  }
  /** Everybody into the planes, ten to each when it is full. */
  private takeOff() {
    const up = [...this.players.values()].filter((p) => p.alive), f = createFlight(this.phys.map, Math.floor(this.rnd() * 2 ** 31), this.tickNo, up.map((p) => p.id), this.squads ? [...new Set(up.map((p) => p.team))].map((t) => up.filter((p) => p.team === t).map((p) => p.id)) : undefined); this.flight = f;
    f.seats.forEach((ids, i) => ids.forEach((id, seat) => {
      const p = this.players.get(id)!; this.streaks.forget(p); board(p.sim, f.courses[i]!, seat); Object.assign(p.gait, { x: p.sim.x, z: p.sim.z, walked: 0, grounded: false });
      p.health = HEALTH; p.legHits = 0; p.shield = 0; p.spawnTick = this.tickNo; p.protectedUntil = Infinity; p.queue.length = 0; p.clearUse(); p.clearHistory(); p.record(this.tickNo);
    }));
    this.sink.send(null, "flight", f);
  }
  /** Down at last. From here on they can be hurt. */
  private landed(p: Player, speed: number) {
    const s = p.sim; p.protectedUntil = this.tickNo + secs(SPAWN_PROTECTION); if (speed > DIVE.crash) this.sink.send(null, "crater", { id: p.id, x: s.x, y: s.y, z: s.z, speed });
  }
  private get over() { return this.phase === "ended"; }
  /** Players still standing. */
  get left() { let n = 0; for (const p of this.players.values()) if (p.alive) n++; return n; }
  /** Sides still standing: teams, or people where everybody is on their own. */
  get sides(): number { return sidesOf([...this.players.values()].filter((p) => p.alive)); }
  /** Any kill, clock or departure may call this, but a match ends only once. */
  private finish(reason: ServerMessages["end"]["reason"]) {
    if (this.over) return; if (this.squads) { this.finishTeams(reason); return; }
    const last = [...this.players.values()].filter((p) => p.alive).sort((p, q) => q.health - p.health || q.kills - p.kills);
    last.forEach((p, i) => { p.place = i + 1; });
    const winner = last[0]?.id ?? this.lastOut, w = this.players.get(winner);
    if (w) w.place = 1; this.champion = winner;
    for (const p of new Set([...last, ...(w ? [w] : [])])) this.conclude(p, p === w);
    this.close(reason, winner, 0);
  }
  /** The same for teams: whoever has the most people up wins on time, then the most health, then the most kills. All of a team share its place, the fallen too. */
  private finishTeams(reason: ServerMessages["end"]["reason"]): void {
    const all = [...this.players.values()].filter((p) => !p.late), sum = (ps: readonly Player[], f: (p: Player) => number): number => ps.reduce((n, p) => n + f(p), 0);
    const standing = [...new Set(all.filter((p) => p.alive).map((p) => p.team))].map((n) => ({ n, all: all.filter((p) => p.team === n) })).map((q) => ({ ...q, up: q.all.filter((p) => p.alive) }))
      .sort((a, b) => b.up.length - a.up.length || sum(b.up, (p) => p.health) - sum(a.up, (p) => p.health) || sum(b.all, (p) => p.kills) - sum(a.all, (p) => p.kills));
    const team = standing[0]?.n ?? this.players.get(this.lastOut)?.team ?? 0, ours = team ? all.filter((p) => p.team === team) : [], best = [...ours].sort((p, q) => Number(q.alive) - Number(p.alive) || q.kills - p.kills)[0];
    standing.forEach((q, i) => { for (const p of q.all) p.place = i + 1; }); for (const p of ours) p.place = 1; this.champion = best?.id ?? 0;
    for (const p of new Set([...ours, ...standing.flatMap((q) => q.all)])) this.conclude(p, p.team === team);
    this.close(reason, best?.id ?? 0, team);
  }
  private close(reason: ServerMessages["end"]["reason"], winner: number, team: number): void {
    this.phase = "ended"; this.phaseEnd = this.tickNo + secs(ENDED_TIMEOUT);
    this.flyers = [];
    const film = selectClip(reason === "last" ? this.winningClip : null, this.bestClip); this.sink.send(null, "end", { winner, team, reason, clip: film && packClip(film), stage: this.podium(winner), awards: awardsOf([...this.players.values()].filter((p) => p.place > 0 && !p.late)) });
  }

  /** Whoever won, on their feet on solid ground, and those of their team still up. */
  private podium(winner: number): EntitySample[] {
    const w = this.players.get(winner); if (!w) return [];
    return [w, ...this.mates(w)].slice(0, 4).flatMap((p) => {
      const e = p.poseAt(this.tickNo, sample()); if (!e) return []; const down = this.phys.rayDistance(e.x, e.y + 0.5, e.z, 0, -1, 0, DEEP);
      return [{ ...e, y: down < 0 ? e.y : e.y + 0.5 - down, flags: FL.grounded, eye: BODY.standEye, pitch: 0, size: 1 }];
    });
  }

  // ---- Spawning

  /** Somebody to practise on: at this spot, and fair game at once. */
  placeTarget(p: Player, at: { x: number; y: number; z: number }, yaw: number): void {
    this.spawn(p); Object.assign(p.sim, at, { yaw }); Object.assign(p.gait, { x: at.x, z: at.z }); p.protectedUntil = 0; p.clearHistory(); p.record(this.tickNo);
  }
  private spawn(p: Player) {
    this.streaks.forget(p); this.gadgets.forget(p);
    const s = pickSpawn(this.muster ? { ...this.phys.map, spawns: [...this.muster.spawns] } : this.phys.map, this.phys, p, this.players.values(), this.deaths, this.rnd);
    copySim(createSim(WP.pistol), p.sim); this.clearAxes(p.id);
    p.sim.holster = WP.knife; p.sim.holsterAmmo = WEAPONS[WP.knife]!.magazine; p.weapon = WP.pistol;
    p.sim.x = s.x; p.sim.y = s.y; p.sim.z = s.z; p.sim.yaw = s.yaw; p.sim.grounded = 1;
    p.health = HEALTH; p.alive = true; p.legHits = 0; p.shield = 0; p.builtFull = 0; p.guide = false;
    p.spawnTick = this.tickNo; p.protectedUntil = this.tickNo + secs(SPAWN_PROTECTION);
    p.loudUntil = -1; Object.assign(p.gait, { x: s.x, z: s.z, walked: 0, grounded: true });
    p.queue.length = 0; p.clearUse(); p.clearHistory(); p.record(this.tickNo);
    this.sink.send(p.id, "spawn", { x: s.x, y: s.y, z: s.z, yaw: s.yaw }); this.classes.spawned(p);
    if (this.muster) { equip(p); if (!p.bot) p.protectedUntil = Infinity; }
  }
  /** Where everybody warms up, while they do. Practice rooms have the whole map. */
  get muster(): Muster | null { return this.phase === "waiting" && this.opts.drop ? musterOf(this.phys.map, this.phys) : null; }

  /** Out, and back again: in the air over `at`, a pistol in hand, and safe until the feet touch the ground. */
  bringBack(p: Player, at: { x: number; y: number; z: number }, seat: number): void {
    this.spawn(p); const s = p.sim, a = seat * 1.7, d = seat ? BUYBACK.apart : 0; Object.assign(s, { x: at.x + Math.cos(a) * d, y: at.y + BUYBACK.height, z: at.z + Math.sin(a) * d, vx: 0, vy: 0, vz: 0, grounded: 0, mode: MODE_DIVE, modeT: 0, pitch: -0.9 });
    Object.assign(p.gait, { x: s.x, z: s.z, walked: 0, grounded: false }); p.protectedUntil = Infinity; p.clearHistory(); p.record(this.tickNo); this.sink.send(p.id, "spawn", { x: s.x, y: s.y, z: s.z, yaw: s.yaw });
    const all = this.squads!.members(p.team), out = all.some((q) => !q.bot && !q.alive); for (const q of all) q.guide = out && q.bot; // Lent eyes are given back
  }

  // ---- Input

  command(id: number, c: Command) {
    const p = this.players.get(id);
    if (!p || c.seq <= p.lastSeq || c.seq > p.lastSeq + 100000) return;
    const last = p.queue[p.queue.length - 1];
    if (last && c.seq <= last.seq) return;
    if (p.queue.length >= NET.maxQueuedCommands) { p.dropped++; return; }
    p.queue.push(c);
  }

  // ---- Simulation

  /** Whatever wins the match is the last thing to happen in it: each step below stops at once when it is over. */
  tick() {
    this.tickNo++;
    this.advancePhase();
    if (this.over) { for (const p of this.players.values()) this.drain(p); return; }
    this.env.frozen = this.phase === "countdown";
    for (const p of this.players.values()) {
      if (!p.alive) {
        this.drain(p);
        if (this.tickNo >= p.respawnTick && this.phase !== "live") this.spawn(p);
        continue;
      }
      this.runCommands(p); if (this.over) return;
    }
    this.stepFlyers(); if (this.over) return;
    this.scenery.step(); if (this.over) return; this.things.step();
    this.streaks.step(); if (this.over) return;
    this.gadgets.step(); if (this.over) return;
    for (const p of this.players.values()) if (p.alive) { this.sustain(p); if (this.over) return; if (this.phase === "live" && !p.sim.ride && !aloft(p.sim)) p.tally.ran += horizSpeed(p.sim) * DT; p.record(this.tickNo); this.noises.step(p); }
    this.tryPickups();
    if (this.flight && this.tickNo > this.flight.start + secs(Math.max(...this.flight.courses.map(flightTime)))) this.flight = null;
    if (this.tickNo % 6 === 0) { this.stepItems(); this.crates.step(); this.stepZone(); }
    this.buyback.step();
    this.sight.look(this.players.values(), this.tickNo); if (this.squads && this.tickNo % SQUAD_EVERY === 0) this.tellSquads();
    if (this.deaths.length && this.deaths[0]!.tick < this.tickNo - secs(6)) this.deaths.shift();
  }
  /** Every team hears how its own are doing. */
  private tellSquads(): void {
    const rows = new Map<number, MateRow[]>(); for (const p of this.players.values()) if (!p.late) { const r = { id: p.id, health: p.alive ? Math.ceil(p.health) : 0, shield: p.alive ? Math.ceil(p.shield) : 0 }; rows.set(p.team, [...(rows.get(p.team) ?? []), r]); }
    for (const p of this.people) this.sink.send(p.id, "squad", rows.get(p.team) ?? []);
  }
  private drain(p: Player) { const c = p.queue.at(-1); if (c) { p.lastSeq = c.seq; p.queue.length = 0; } }

  /**
   * Time budget: one command is one tick of movement, and a player earns one per server tick. Late
   * packets can catch up from what they banked, but sending faster than real time gains nothing.
   */
  private runCommands(p: Player) {
    p.budget = Math.min(p.budget + 1, NET.maxCommandBudget);
    if (p.queue.length > 8) { // Hopelessly behind: skip ahead instead of adding lag forever.
      const skip = p.queue.splice(0, p.queue.length - 3);
      p.lastSeq = skip.at(-1)!.seq; p.dropped += skip.length;
      const next = p.queue[0]!; p.queue[0] = { ...next, buttons: next.buttons | pressedIn(skip, p.sim.prev) }; // The way is lost, a press is not
    }
    if (!p.queue.length) {
      if (++p.starved > NET.starveTicks) { // Silent client: gravity still applies.
        const s = p.sim;
        p.budget = 1;
        this.advance(p, { seq: 0, buttons: 0, mx: 0, my: 0, yaw: s.yaw, pitch: s.pitch, view: this.tickNo });
      }
      return;
    }
    p.starved = 0;
    while (p.queue.length && p.budget >= 1 && p.alive) {
      const c = p.queue.shift()!;
      p.budget--; p.lastSeq = c.seq;
      this.advance(p, c); p.trackUse(); this.building.charge(p);
      const ev = this.out.ev;
      if (ev & EV.pounce) this.power(p, PW.pounce); if (ev & EV.flash) this.power(p, PW.flash); if (ev & EV.mega) this.power(p, PW.mega);
      if (ev & EV.shield) { p.raiseShield(POWER.shieldHealth); this.power(p, PW.shield); }
      if (ev & EV.reloaded && p.sim.weapon === WP.tomahawk) this.clearAxes(p.id); // Fresh ones from the belt: the thrown ones are gone
      if (ev & EV.fire) { this.fire(p, c.view); if (this.over) return; }
      p.weapon = p.sim.weapon; // Swaps
    }
  }

  /** One command of movement, and what follows when it ends a fall from a plane. */
  private advance(p: Player, c: Command) {
    if (p.protectedUntil === Infinity && this.phase === "waiting" && joinsIn(c)) p.protectedUntil = this.tickNo + secs(SPAWN_PROTECTION);
    const up = aloft(p.sim); if (p.sim.droneT > 0) this.streaks.drones.fly(p, c); stepPlayer(p.sim, c, this.phys, this.env, this.out); if (up && !aloft(p.sim)) this.landed(p, this.out.landSpeed);
  }

  private power(p: Player, power: number) { this.reveal(p, POWER_SHOWS); this.sink.send(null, "power", { id: p.id, power }); }

  /** Marks somebody on everyone's map for a while, so their place may be sent. */
  private reveal(p: Player, ticks: number) { p.loudUntil = Math.max(p.loudUntil, this.tickNo + ticks); }

  /** A shot leaves the barrel. Things that fly become projectiles; everything else lands now. */
  private fire(p: Player, view: number) {
    const o = this.out, t = this.tickNo, g = gunOf(p.sim.weapon, p.sim.fit), mega = p.sim.megaT > 0;
    p.protectedUntil = 0;
    p.burstShots = t - p.lastShotTick > 24 ? 1 : p.burstShots + 1; p.lastShotTick = t;
    const seen = clamp(view, t - NET.maxRewindTicks, t);
    if (g.flight) {
      const f = { id: this.nextFlyer++, owner: p.id, weapon: p.sim.weapon, fit: p.sim.fit, x: o.ox, y: o.oy, z: o.oz, vx: o.dx * g.flight.speed, vy: o.dy * g.flight.speed, vz: o.dz * g.flight.speed, mega, bounces: mega ? POWER.bounces : 0 };
      this.flyers.push({ ...f, lag: t - seen, from: t, o: [o.ox, o.oy, o.oz] }); this.sink.send(null, "fly", f); return;
    }
    this.reveal(p, g.sound < QUIET ? MUFFLED_SHOWS : SHOT_SHOWS);
    if (g.pellets) this.scatter(p, g.pellets, g.range, seen, mega); else this.hitscan(p, g.range, seen, mega);
  }

  /** A handful of shot. Each pellet flies on its own, but whoever is hit feels it once. */
  private scatter(p: Player, load: { count: number; cone: number }, range: number, seen: number, mega: boolean) {
    const { dx, dy, dz } = this.out, aim = { dx, dy, dz }, d = { x: 0, y: 0, z: 0 }, hits: Hits = new Map(), shot = p.sim.shots;
    for (let i = 0; i < load.count; i++) { pelletDirection(aim, shot, i, load, d); this.out.dx = d.x; this.out.dy = d.y; this.out.dz = d.z; this.hitscan(p, range, seen, mega, hits); }
    Object.assign(this.out, aim); this.settle(p, hits, this.tickNo - seen, p.sim.weapon);
  }
  /** Hands out what one shot did to everybody it touched. */
  private settle(from: Player, hits: Hits, lag: number, weapon: number) {
    for (const [who, h] of hits) { if (this.tickNo >= who.protectedUntil && who.alive) this.damage(from, who, h.region, h.distance, lag, weapon, h.amount); if (this.over) return; }
  }
  /** A grenade goes off: everybody in reach and in sight of it is hurt, less the farther they are. Your own only singes and throws you. */
  private explode(f: Flyer & { lag: number; o: [number, number, number] }, x: number, y: number, z: number, direct: { who: Player; region: number } | null) {
    const b = gunOf(f.weapon, f.fit).blast, from = this.players.get(f.owner); if (!b || !from) return; if (!direct) this.trace(from, f.o, [x, y, z], 0);
    this.scenery.shaken(f.owner, x, y, z, b.radius * 0.6); this.shockwave(from, x, y, z, { radius: b.radius, damage: b.damage * (f.mega ? POWER.megaDamage : 1), weapon: f.weapon, fit: f.fit, lag: f.lag, origin: f.o }, direct);
  }
  /** A drum goes off on account of whoever lit it. */
  burst(by: number, x: number, y: number, z: number): void {
    this.wave(by, x, y, z, { radius: FUEL.radius, damage: FUEL.damage, cause: CAUSE.fuel });
  }
  /** Anything that goes off without having been thrown. */
  wave(by: number, x: number, y: number, z: number, b: { radius: number; damage: number; cause: number }): void {
    const from = this.players.get(by); if (from) this.shockwave(from, x, y, z, { ...b, weapon: b.cause, fit: 0, lag: 0, origin: [from.sim.x, from.sim.y, from.sim.z] }, null);
  }
  private shockwave(from: Player, x: number, y: number, z: number, b: { radius: number; damage: number; weapon: number; fit: number; lag: number; origin: [number, number, number] }, direct: { who: Player; region: number } | null) {
    const hits: Hits = new Map(), o = b.origin; this.streaks.blast(from.id, x, y, z, b.radius, b.damage);
    for (const q of this.players.values()) {
      if (!q.alive || (q !== from && allied(q, from))) continue; const s = q.sim, mid = s.y + 0.9 * s.size, d = Math.max(0, Math.hypot(s.x - x, mid - y, s.z - z) - 0.4); if (d >= b.radius) continue;
      if (q !== direct?.who && !this.phys.clear(x, y, z, s.x, mid, s.z) && !this.phys.clear(x, y, z, s.x, s.y + s.eye * s.size, s.z)) continue;
      const k = 1 - d / b.radius, amount = b.damage * k * tuningOf(s.perks).blast;
      if (q === from) { this.singe(q, amount * SELF_BLAST); if (!s.ride) { const l = Math.hypot(s.x - x, s.z - z) || 1; s.vx += (s.x - x) / l * BLAST_PUSH * k; s.vz += (s.z - z) / l * BLAST_PUSH * k; s.vy = Math.max(s.vy, 0) + BLAST_PUSH * k; s.grounded = 0; } continue; }
      hits.set(q, { amount: amount + (q === direct?.who ? weaponDamage(b.weapon, direct.region, 0, b.fit) : 0), region: q === direct?.who && direct.region === REGION.head ? REGION.head : REGION.chest, distance: Math.hypot(s.x - o[0], s.y - o[1], s.z - o[2]) });
    }
    this.things.blast(x, y, z, b.radius); this.building.blast(x, y, z, b.radius, b.damage); // Whoever was behind a wall when it went off was still behind it
    this.out.dy = 0; this.settle(from, hits, b.lag, b.weapon);
  }
  /** Damage you do to yourself never finishes you. */
  private singe(p: Player, amount: number) {
    const lost = Math.round(Math.min(p.health - 1, amount)); if (lost <= 0) return;
    p.hurt(lost); this.sink.send(p.id, "hurt", { from: p.id, x: p.sim.x, z: p.sim.z, damage: lost, region: REGION.legs });
  }

  /** Remembers where a shot came from and ended, for a killcam. */
  private trace(p: Player, o: Point, e: Point, hit: number): void {
    p.shots.push({ tick: this.tickNo, o: centimetres(o), e: centimetres(e), hit }); while (p.shots[0]!.tick < this.tickNo - REPLAY.ticks) p.shots.shift();
  }

  /** Server-side hitscan against where everyone was on the shooter's screen. Heavy Rounds carry on off a wall. */
  private hitscan(p: Player, range: number, seen: number, mega: boolean, hits: Hits | null = null) {
    let { ox, oy, oz, dx, dy, dz } = this.out, gone = 0; const t = this.tickNo, { weapon, fit } = p.sim, g = gunOf(weapon, fit), breach = g.breach ?? 1, hurts = (region: number, far: number): number => weaponDamage(weapon, region, far, fit) * (mega ? POWER.megaDamage : 1);
    let sx = ox, sy = oy, sz = oz; const way = { dx, dy, dz }, turn = (by: typeof bend | typeof loose, metres = STRETCH): void => { Object.assign(way, { dx, dy, dz }); by(g, way, metres); ({ dx, dy, dz } = way); }; turn(loose);
    for (let leg = 0; ; ) {
      const ahead = stretch(g, range - gone), wall = this.phys.castShot(ox, oy, oz, dx, dy, dz, ahead), piece = wall?.piece ?? 0, door = wall?.door ?? false, max = wall ? wall.distance : ahead;
      const ev: ShotEvent = { id: p.id, chain: leg > 0, x: 0, y: 0, z: 0, nx: wall?.nx ?? 0, ny: wall?.ny ?? 0, nz: wall?.nz ?? 0, surface: wall?.material ?? SURFACE_NONE };
      const fat = mega ? POWER.megaRadius : 0, hit = this.firstBody(p, seen, ox, oy, oz, dx, dy, dz, max, fat), reach = hit ? hit.distance : max;
      const bark = this.streaks.shoot(p, t - seen, ox, oy, oz, dx, dy, dz, reach, fat, hurts(REGION.chest, gone + reach)), d = bark < 0 ? reach : bark;
      ev.x = ox + dx * d; ev.y = oy + dy * d; ev.z = oz + dz * d; if (hit || bark >= 0) ev.surface = SURFACE_BODY;
      this.gadgets.shot(ox, oy, oz, dx, dy, dz, d);
      if (!wall && !hit && bark < 0 && gone + d < range - 1e-6) { gone += d; ox = ev.x; oy = ev.y; oz = ev.z; turn(bend); continue; } // A bullet that falls: on to the next stretch of its curve
      this.shots.push(ev); this.trace(p, [sx, sy, sz], [ev.x, ev.y, ev.z], hit && bark < 0 ? hit.who.id : 0);
      if (bark >= 0) return;
      if (hit && hits) {
        const more = hurts(hit.region, gone + d), was = hits.get(hit.who);
        hits.set(hit.who, { amount: more + (was?.amount ?? 0), region: Math.min(hit.region, was?.region ?? hit.region), distance: gone + d }); return;
      }
      if (hit) { if (t >= hit.who.protectedUntil) this.damage(p, hit.who, hit.region, gone + d, t - seen, weapon, hurts(hit.region, gone + d)); return; }
      if (door && range < BLADE && this.building.kick(p, piece)) return;
      if (wall?.thing) this.things.struck(wall.thing, ev.x, ev.y, ev.z, { dx, dy, dz }, hurts(REGION.chest, gone + d));
      else if (piece) this.building.hurt([[piece, hurts(REGION.chest, gone + d) * breach]]);
      else if (wall) this.scenery.struck(p, ev.x, ev.y, ev.z);
      if (!wall || !mega || leg++ >= POWER.bounces) return;
      gone += d; const k = 2 * (dx * ev.nx + dy * ev.ny + dz * ev.nz); dx -= k * ev.nx; dy -= k * ev.ny; dz -= k * ev.nz; ox = ev.x + ev.nx * 0.02; oy = ev.y + ev.ny * 0.02; oz = ev.z + ev.nz * 0.02; sx = ox; sy = oy; sz = oz;
    }
  }
  private firstBody(p: Player, seen: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, fat: number) {
    let who: Player | null = null, distance = max, region = 0;
    for (const q of this.players.values()) {
      if (q.id === p.id || !q.alive || allied(q, p)) continue; // Shots pass through whoever is on your side
      const pose = q.poseAt(seen, this.pose), h = pose && rayBody(inSeat(pose), ox, oy, oz, dx, dy, dz, distance, fat);
      if (h) { distance = h.distance; region = h.region; who = q; }
    }
    return who ? { who, distance, region } : null;
  }

  /** Arrows and tomahawks. They are judged by the same moment in time the thrower saw when letting go. */
  private stepFlyers() {
    for (let i = this.flyers.length - 1; i >= 0; i--) {
      const f = this.flyers[i]!, p = this.players.get(f.owner); if (!p) { this.flyers.splice(i, 1); continue; }
      const g = gunOf(f.weapon, f.fit), strength = f.mega ? POWER.megaDamage : 1, ox = f.x, oy = f.y, oz = f.z, st = flightStep(f, this.phys);
      const hit = this.firstBody(p, this.tickNo - f.lag, ox, oy, oz, st.dx, st.dy, st.dz, st.length, g.flight!.radius + (f.mega ? POWER.megaRadius : 0));
      const reach = hit ? hit.distance : st.length, clank = this.streaks.shoot(p, f.lag, ox, oy, oz, st.dx, st.dy, st.dz, reach, g.flight!.radius, weaponDamage(f.weapon, REGION.chest, 0) * (f.mega ? POWER.megaDamage : 1));
      if (clank >= 0) { this.flyers.splice(i, 1); this.ringOff(f, ox + st.dx * clank, oy + st.dy * clank, oz + st.dz * clank, st); if (this.over) return; continue; }
      if (hit) {
        this.flyers.splice(i, 1); const x = ox + st.dx * hit.distance, y = oy + st.dy * hit.distance, z = oz + st.dz * hit.distance;
        let rest: Resting | null = null;
        if (f.weapon === WP.tomahawk) { const down = this.phys.rayDistance(x, y, z, 0, -1, 0, 60); if (down >= 0) rest = this.stick(f, x, y - down, z, 0, 1, 0); } // Falls at their feet
        this.trace(p, f.o, [x, y, z], hit.who.id);
        this.sink.send(null, "land", { id: f.id, weapon: f.weapon, x, y, z, nx: -st.dx, ny: -st.dy, nz: -st.dz, surface: SURFACE_BODY, rest });
        if (g.smoke) this.gadgets.puff(x, y, z, g.smoke);
        if (g.blast) { this.explode(f, x - st.dx * 0.1, y - st.dy * 0.1, z - st.dz * 0.1, hit); if (this.over) return; continue; }
        // Straight from where it was let go to where it struck, however it bounced and wherever the thrower is by now.
        const flown = Math.hypot(x - f.o[0], y - f.o[1], z - f.o[2]);
        if (this.tickNo >= hit.who.protectedUntil) { this.out.dy = st.dy; this.damage(p, hit.who, hit.region, flown, f.lag, f.weapon, weaponDamage(f.weapon, hit.region, flown, f.fit) * strength); if (this.over) return; this.gadgets.poison(p, hit.who, f.weapon, f.fit); }
        continue;
      }
      if (!flightAdvance(f, st)) { if (this.tickNo - f.from > secs(6)) this.flyers.splice(i, 1); continue; }
      this.flyers.splice(i, 1); if (st.thing) this.things.struck(st.thing, f.x, f.y, f.z, st, weaponDamage(f.weapon, REGION.chest, 0)); else if (st.hit && !st.piece) this.scenery.struck(p, f.x, f.y, f.z);
      this.sink.send(null, "land", { id: f.id, weapon: f.weapon, x: f.x, y: f.y, z: f.z, nx: st.nx, ny: st.ny, nz: st.nz, surface: st.hit ? st.material : SURFACE_NONE, rest: f.weapon === WP.tomahawk && st.hit ? st.thing ? this.dropBelow(f) : this.stick(f, f.x, f.y, f.z, st.nx, st.ny, st.nz) : null });
      if (g.smoke && st.hit) this.gadgets.puff(f.x, f.y, f.z, g.smoke);
      if (g.blast) { this.explode(f, f.x + st.nx * 0.1, f.y + st.ny * 0.1, f.z + st.nz * 0.1, null); if (this.over) return; }
      else if (st.piece) this.building.hurt([[st.piece, weaponDamage(f.weapon, REGION.chest, Math.hypot(f.x - f.o[0], f.y - f.o[1], f.z - f.o[2]), f.fit) * strength]]);
    }
    this.tryAxes();
  }
  /** Struck a dog or a machine. A thrown axe drops to the ground below. */
  private ringOff(f: Flyer & { lag: number; o: [number, number, number] }, x: number, y: number, z: number, d: { dx: number; dy: number; dz: number }): void {
    const down = f.weapon === WP.tomahawk ? this.phys.rayDistance(x, y, z, 0, -1, 0, DEEP) : -1, rest = down >= 0 ? this.stick(f, x, y - down, z, 0, 1, 0) : null;
    this.sink.send(null, "land", { id: f.id, weapon: f.weapon, x, y, z, nx: -d.dx, ny: -d.dy, nz: -d.dz, surface: SURFACE_BODY, rest });
    if (WEAPONS[f.weapon]!.blast) this.explode(f, x - d.dx * 0.1, y - d.dy * 0.1, z - d.dz * 0.1, null);
  }
  /** What it struck may be knocked away: the axe ends on the floor under it. */
  private dropBelow(f: Flyer): Resting | null { const down = this.phys.rayDistance(f.x, f.y, f.z, 0, -1, 0, DEEP); return down >= 0 ? this.stick(f, f.x, f.y - down, f.z, 0, 1, 0) : null; }
  private stick(f: Flyer, x: number, y: number, z: number, nx: number, ny: number, nz: number): Resting {
    const r = (n: number) => Math.round(n * 1000) / 1000, a = { id: f.id, owner: f.owner, x: r(x), y: r(y), z: r(z), nx: r(nx), ny: r(ny), nz: r(nz) }; this.axes.push(a); return a;
  }

  private damage(from: Player, to: Player, region: number, distance: number, lag: number, weapon: number, amount: number) {
    if (allied(from, to)) return; // The one place all harm goes through
    const base = weapon >= CAUSE.blast ? amount : WEAPONS[weapon]?.pierces ? amount : amount * (1 - (VEHICLES[to.sim.ride]?.armor ?? 0)), dmg = Math.min(to.health, Math.round(base));
    to.hurt(dmg); from.tally.dealt += dmg; to.tally.taken += dmg;
    if (isLeg(region) && weapon < 100) woundLeg(to.sim, ++to.legHits);
    const kill = to.health <= 0;
    this.sink.send(from.id, "hit", { region, damage: dmg, kill, victim: to.id });
    this.sink.send(to.id, "hurt", { from: from.id, x: from.sim.x, z: from.sim.z, damage: dmg, region });
    if (kill) this.kill(from, to, region, distance, lag, weapon);
  }

  /** Harm that no weapon did: a bolt, a dog, a bumper. Returns nothing; look at `phase` to see whether it ended the match. */
  harm(from: Player, to: Player, cause: number, amount: number, distance = 0) { this.out.dy = 0; this.damage(from, to, REGION.chest, distance, 0, cause, amount); }

  /** Common to every death. */
  private fall(to: Player) {
    const t = this.tickNo; to.alive = false; to.respawnTick = t + secs(RESPAWN_TIME); to.deaths++; this.lastOut = to.id;
    this.streaks.forget(to); this.classes.forget(to); this.gadgets.forget(to);
    if (this.phase === "live") { this.leaveGun(to); if (to.team) this.teamFell(to); else { to.place = this.left + 1; if (this.left) this.conclude(to, false); } }
    this.deaths.push({ x: to.sim.x, z: to.sim.z, tick: t });
  }
  private lastOut = 0;
  /** One of a team is out. With the last of them it is over for all, and they share a place. */
  private teamFell(to: Player): void {
    if (this.mates(to).length) { this.lendEyes(to); return; }
    const all = this.squads!.members(to.team).filter((p) => !p.late), place = this.sides + 1; for (const p of all) p.place = place; this.buyback.fell(to.team); if (place > 1) for (const p of all) this.conclude(p, false);
  }
  /** Out while the team fights on: they see what their teammates see, bots included. */
  private lendEyes(p: Player): void { if (!p.bot) for (const q of this.mates(p)) if (q.bot) q.guide = true; }
  /** Somebody's match is decided. */
  private conclude(p: Player, won: boolean): void {
    if (p.bot || p.late) return; const { kills, headshots } = p, place = p.team ? placeAmongPeople(p.place) : p.place;
    this.opts.settled?.(p.id, { kills, headshots, place, won, ...p.tally });
  }
  private kill(from: Player, to: Player, region: number, distance: number, lag: number, weapon: number) {
    if (!to.alive) return;
    const t = this.tickNo, dir = this.out.dy; this.fall(to);
    this.sink.send(null, "kill", { killer: from.id, victim: to.id, region, distance: Math.round(distance), weapon, left: this.left, sides: this.sides });
    this.streaks.earn(from);
    if (this.phase !== "live") return; // Warm-up kills do not count.
    from.kills++; this.buyback.earn(from, BUYBACK.kill); if (from.alive) { from.body = Math.max(from.body, Math.min(HEALTH, from.body + tuningOf(from.sim.perks).rally)); this.classes.tell(from); }
    if (weapon < CAUSE.blast) from.tally.longest = Math.max(from.tally.longest, distance); if (region === 0) from.headshots++; if (weapon === WP.knife || weapon === WP.tomahawk || weapon === WP.stars) from.tally.blade++; if (weapon === CAUSE.roadkill) from.tally.road++;
    from.killTicks = from.killTicks.filter((k) => t - k < secs(4)); from.killTicks.push(t);
    const won = this.sides <= 1;
    const score = scoreKill({
      distance, region, victimSpeed: horizSpeed(to.sim), killerSpeed: horizSpeed(from.sim), chain: from.killTicks.length,
      burst: from.burstShots, elevation: Math.asin(clamp(dir, -1, 1)), airborne: !from.sim.grounded,
    });
    const how = { region, distance, lag, score, weapon: weapon < CAUSE.blast ? weapon : from.sim.weapon };
    if (won || !this.bestClip || score > this.bestClip.score) {
      const clip = this.recordClip(from, to, how, FILM);
      if (!this.bestClip || score > this.bestClip.score) this.bestClip = clip;
      if (won) this.winningClip = clip;
    }
    if (won) this.finish("last");
    else if (!to.bot && to.connected && weapon < CAUSE.blast) this.sink.send(to.id, "replay", packClip(this.recordClip(from, to, how, REPLAY)));
  }

  /** Whoever else was there between two ticks, the nearest first: also people who have left the scene or the match since. */
  private around(from: Player, to: Player, start: number, end: number, lag: number): Player[] {
    const a = sample(), b = sample(), c = sample(), LOOK = TICK_RATE, far = new Map<Player, number>();
    for (const p of this.players.values()) {
      if (p === from || p === to || p.last < start || p.spawnTick > end) continue; let least = Infinity;
      for (let t = end; t >= start; t -= LOOK) {
        const at = t - lag; if ((at > p.last && !p.alive) || at < p.spawnTick || !p.poseAt(at, c) || !from.poseAt(t, a) || !to.poseAt(at, b)) continue;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, k = clamp(((c.x - a.x) * dx + (c.y - a.y) * dy + (c.z - a.z) * dz) / (dx * dx + dy * dy + dz * dz || 1), 0, 1); least = Math.min(least, Math.hypot(a.x + dx * k - c.x, a.y + dy * k - c.y, a.z + dz * k - c.z));
      }
      if (least < SCENE) far.set(p, least);
    }
    return [...far.keys()].sort((p, q) => far.get(p)! - far.get(q)!);
  }

  /** Copies the recorded poses and shots around a kill, with others shown as the killer saw them. */
  private recordClip(from: Player, to: Player, how: { region: number; distance: number; lag: number; score: number; weapon: number }, size: { ticks: number; people: number; step: number }): KillClip {
    const { region, distance, lag, score, weapon } = how;
    from.record(this.tickNo); // The fatal tick itself has not been recorded yet.
    // Poison kills long after the dart: the film ends on the dart
    const dart = gunOf(weapon, 0).poison ? from.shots.findLast((s) => s.hit === to.id) : undefined, end = dart?.tick ?? this.tickNo, start = Math.max(end - size.ticks, from.spawnTick, 0);
    const cast = [from, to, ...this.around(from, to, start, end, lag).slice(0, size.people - 2)];
    const r = (n: number) => Math.round(n * 1000) / 1000, frames: EntitySample[][] = [];
    for (let t = end - Math.floor((end - start) / size.step) * size.step; t <= end; t += size.step) {
      const row: EntitySample[] = [];
      for (const p of cast) {
        const at = p === from ? t : t - lag;
        if (at < p.spawnTick || (at > p.last && !p.alive && p !== to)) continue;
        const e = p.poseAt(at, sample());
        if (e) row.push({ ...e, x: r(e.x), y: r(e.y), z: r(e.z), yaw: r(e.yaw), pitch: r(e.pitch), eye: r(e.eye) });
      }
      frames.push(row);
    }
    return {
      killer: from.id, victim: to.id, killerName: shownName(from), victimName: shownName(to),
      tick: end, start: end - (frames.length - 1) * size.step, step: size.step, frames,
      shots: from.shots.filter((s, i, all) => s.tick >= start && s.tick <= end && (s.tick === end || s.tick !== all[i - 1]?.tick)), region, distance: Math.round(distance * 10) / 10,
      weapon: { id: weapon, fit: from.sim.weapon === weapon ? from.sim.fit : 0, ads: r(from.sim.ads), ammo: from.sim.ammo, mega: from.sim.megaT > 0 }, score, reason: "best",
    };
  }

  /** Per-tick state of a living body: extra health that runs out. */
  private sustain(p: Player) {
    if (p.sim.shieldT <= 0) p.dropShield();
    this.streaks.sustain(p);
  }
  private heal(p: Player) { p.legHits = 0; p.sim.leg = p.sim.legFloor = 0; }

  /** Reused: players pressing E this tick in joining order, which decides who wins a tie, and the one being judged. */
  private users: Player[] = []; private who: Taker | null = null;
  private taker(p: Player): Taker {
    const w = this.who ??= { id: 0, team: 0, health: 0, sim: p.sim };
    w.id = p.id; w.team = p.team; w.health = p.body; w.sim = p.sim; return w;
  }
  private tryAxes() {
    for (let i = this.axes.length - 1; i >= 0; i--) {
      const a = this.axes[i]!, p = this.players.get(a.owner); if (!p || !p.alive || !p.using || !canTakeAxe(this.taker(p), a)) continue;
      const s = p.sim; this.axes.splice(i, 1); s.ammo = Math.min(gunOf(WP.tomahawk, s.fit).magazine, s.ammo + 1); s.reload = 0; this.sink.send(null, "axe", { id: a.id, by: p.id });
    }
  }
  /** Pressing E near something takes it, if it would do any good. One press takes at most one weapon. */
  private tryPickups() {
    this.users.length = 0; for (const p of this.players.values()) if (p.alive && p.using) this.users.push(p);
    if (this.users.length) { this.stepPickups(); this.stepDrops(); for (const p of this.users) if (p.canTake && this.building.use(p)) p.canTake = false; }
    for (const p of this.players.values()) p.endUse();
  }
  private stepPickups() {
    for (const p of this.users) if (p.canTake && (this.crates.use(p, this.taker(p)) || this.streaks.useVehicle(p))) p.canTake = false;
    const items = this.phys.map.items, t = this.tickNo;
    for (let i = 0; i < items.length; i++) {
      if (this.taken[i]) continue;
      const it = items[i]!;
      for (const p of this.users) {
        if (!canTakeItem(this.taker(p), it)) continue;
        const more = tuningOf(p.sim.perks).supplies;
        if (it.kind === "med") { p.body = Math.max(p.body, Math.min(HEALTH, p.body + 60 * more)); this.heal(p); this.gadgets.cure(p); }
        else if (it.kind === "armor") p.body = Math.max(p.body, Math.min(ARMOR_MAX, p.body + 50 * more));
        else { if (!p.canTake) continue; this.giveWeapon(p, weaponOfItem(it.kind), Infinity); }
        this.taken[i] = t + secs(ITEMS[it.kind].respawn); this.sink.send(null, "item", { i, on: false, by: p.id }); break;
      }
    }
  }
  /** Items come back on their own clock. */
  private stepItems() {
    const t = this.tickNo;
    for (let i = 0; i < this.phys.map.items.length; i++) {
      const back = this.taken[i] ?? 0;
      if (back && t >= back) { this.taken[i] = 0; this.sink.send(null, "item", { i, on: true, by: 0 }); }
    }
  }
  /** Hands over a gun with `rounds` in it, or as many as it holds. */
  private giveWeapon(p: Player, weapon: number, rounds: number, fit = 0) {
    const s = p.sim, ammo = Math.min(rounds, gunOf(weapon, fit).magazine); p.canTake = false;
    const topUp = (): void => { s.ammo = Math.min(gunOf(weapon, s.fit).magazine, Math.max(s.ammo, rounds)); }; // One's own gun keeps what is on it
    if (s.weapon === weapon) { topUp(); s.reload = 0; p.weapon = s.weapon; return; }
    if (s.holster === weapon) { swapHands(s); topUp(); p.weapon = s.weapon; return; }
    const second = s.weapon !== WP.knife && weapon !== WP.knife && s.holster >= 0 && s.holster !== WP.knife; // Somebody with a class has a real gun at their side, and keeps it
    if (s.weapon !== WP.knife) this.leaveDrop(s.weapon, s.fit, s.ammo, s.x, s.y, s.z);
    else if (s.holster >= 0 && s.holster !== WP.knife) this.leaveDrop(s.holster, s.holsterFit, s.holsterAmmo, s.x, s.y, s.z);
    const knifeAmmo = s.weapon === WP.knife ? s.ammo : s.holster === WP.knife ? s.holsterAmmo : WEAPONS[WP.knife]!.magazine;
    const knifeFit = s.weapon === WP.knife ? s.fit : s.holster === WP.knife ? s.holsterFit : 0;
    if (weapon === WP.knife) { s.holsterFit = s.weapon === WP.knife ? s.holsterFit : s.fit; s.fit = fit; s.holster = s.weapon === WP.knife ? s.holster : s.weapon; s.holsterAmmo = s.weapon === WP.knife ? s.holsterAmmo : s.ammo; s.weapon = WP.knife; s.ammo = ammo; }
    else { s.weapon = weapon; s.fit = fit; s.ammo = ammo; if (!second) { s.holster = WP.knife; s.holsterFit = knifeFit; s.holsterAmmo = knifeAmmo; } }
    s.fireCd = Math.max(0, s.fireCd, s.holsterCd); s.holsterCd = s.reload = s.spin = s.ads = s.volley = 0; p.weapon = s.weapon;
  }
  /** The gun of somebody who died, on the ground below them. Nobody needs another pistol or knife. */
  leaveGun(p: Player): void {
    const s = p.sim, spare = (w: number): boolean => w < 0 || w === WP.knife || w === WP.pistol, held = !spare(s.weapon); if (!held && spare(s.holster)) return;
    const down = this.phys.rayDistance(s.x, s.y + KNEE, s.z, 0, -1, 0, DEEP); if (down < 0) return;
    this.leaveDrop(held ? s.weapon : s.holster, held ? s.fit : s.holsterFit, held ? s.ammo : s.holsterAmmo, s.x, s.y + KNEE - down, s.z, true);
  }
  private leaveDrop(weapon: number, fit: number, ammo: number, x: number, y: number, z: number, fallen = false) {
    if (weapon === WP.knife || ammo < 0) return;
    const d = { id: this.nextDrop++, weapon, fit, ammo, x, y, z, fallen }; this.drops.push(d); this.sink.send(null, "drop", d);
  }
  private stepDrops() {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]!;
      for (const p of this.users) {
        if (!p.canTake || !canTakeDrop(this.taker(p), d)) continue;
        this.drops.splice(i, 1); this.giveWeapon(p, d.weapon, d.ammo, d.fit); this.sink.send(null, "take", { id: d.id, by: p.id }); break;
      }
    }
  }
  /** Pieces near these places are gone. What stuck in them is lost, guns on them fall, and vehicles roll or drop. */
  loosened(places: readonly { x: number; y: number; z: number }[]): void {
    const near = (q: { x: number; y: number; z: number }): boolean => places.some((p) => Math.hypot(p.x - q.x, p.z - q.z) < LOOSE && Math.abs(p.y - q.y) < LOOSE);
    for (const a of this.axes.filter((q) => near(q) && !this.phys.castShot(q.x + q.nx * GRIP, q.y + q.ny * GRIP, q.z + q.nz * GRIP, -q.nx, -q.ny, -q.nz, 2 * GRIP))) { this.axes = this.axes.filter((q) => q !== a); this.sink.send(null, "axe", { id: a.id, by: 0 }); }
    for (const d of this.drops.filter(near)) {
      const down = this.phys.rayDistance(d.x, d.y + GRIP, d.z, 0, -1, 0, DEEP) - GRIP; if (down < GRIP) continue;
      this.drops = this.drops.filter((q) => q !== d); this.sink.send(null, "take", { id: d.id, by: 0 }); this.leaveDrop(d.weapon, d.fit, d.ammo, d.x, d.y - down, d.z, d.fallen);
    }
    this.streaks.traffic.wake(near);
  }
  private clearDrops() { for (const d of this.drops) this.sink.send(null, "take", { id: d.id, by: 0 }); this.drops = []; }
  /** Items missing right now, for someone who just arrived. */
  gone() { return this.taken.flatMap((t, i) => (t ? [i] : [])); }

  /** Ten times a second: fallout hurts, more as the match goes on. Nobody survives below the map, or a match could never end. */
  private stepZone() {
    const z = this.zone; if (!z || this.phase !== "live") return; const t = (this.tickNo - z.start) / TICK_RATE, full = zoneDamage(z, t) * 0.1;
    for (const p of [...this.players.values()]) {
      if (!p.alive || aloft(p.sim)) continue; const lost = p.sim.y < THE_VOID; if (!lost && zoneMargin(z, t, p.sim.x, p.sim.z) >= 0) continue;
      const dmg = full * tuningOf(p.sim.perks).fallout; p.hurt(lost ? p.health : dmg); if (this.tickNo % 60 < 6) this.sink.send(p.id, "hurt", { from: 0, x: p.sim.x, z: p.sim.z, damage: Math.round(dmg * 10), region: REGION.chest });
      if (p.health > 0) continue;
      p.health = 0; this.fall(p); this.sink.send(null, "kill", { killer: 0, victim: p.id, region: REGION.chest, distance: 0, weapon: CAUSE.blast, left: this.left, sides: this.sides });
      if (this.sides <= 1) { this.finish("last"); return; }
    }
  }

  // ---- Interest management and snapshots

  snapshotDue() { return this.tickNo % SNAPSHOT_EVERY === 0; }

  /** Binary snapshot for one player, or for a spectator when `id` is 0. */
  snapshot(id: number): Uint8Array {
    const me = this.players.get(id), w = this.writer, t = this.tickNo;
    const alive = !!me && me.alive;
    writeSnapshotHead(w, t, me?.lastSeq ?? 0, me?.health ?? 0, me?.shield ?? 0, alive, me ? Math.max(0, me.protectedUntil - t) / TICK_RATE : 0, alive ? me!.sim : null);
    const at = w.n, told = this.told, eyes = me && !alive && this.phase === "live" ? this.mates(me) : []; let n = 0; told.clear();
    w.u8(0);
    for (const q of this.players.values()) {
      if (q === me || !q.alive || (q.sim.mode === MODE.seat && !(alive && me!.sim.mode === MODE.seat))) continue;
      if (alive && !this.sight.knows(me!, q, t)) continue;
      if (eyes.length && !allied(q, me!) && !eyes.some((e) => this.sight.knows(e, q, t))) continue; // Nobody plays scout for their team from the grave
      told.add(q.id);
      const s = q.sim, e = this.pose;
      e.id = q.id; e.flags = q.flags(t);
      e.x = s.x; e.y = s.y; e.z = s.z; e.yaw = s.yaw; e.pitch = s.pitch; e.eye = s.eye; e.size = s.size; e.weapon = s.weapon; e.fit = s.fit; e.head = s.rideYaw;
      writeEntity(w, e); n++;
    }
    w.view.setUint8(at, n);
    const from = w.n; let k = 0;
    w.u8(0);
    for (const s of this.shots) {
      if (s.id === id || k === 255) continue;
      writeShot(w, s); k++;
    }
    w.view.setUint8(from, k);
    this.noises.write(w, alive ? me! : null, told, this.players.values(), t);
    return w.bytes();
  }
  /** Call once every client has its snapshot. */
  flushed() { this.shots.length = 0; this.noises.clear(); }
}
