import {
  ARMOR_MAX, CAUSE, DT, ENDED_TIMEOUT, EV, FAR_SNAPSHOT_EVERY, HEALTH, ITEMS, LATE_JOIN_WAIT, MODES, NET, POWER, PW, REGEN,
  REGION, RESPAWN_TIME, SURFACE_BODY, SURFACE_NONE, SNAPSHOT_EVERY, SPAWN_PROTECTION, TEAM, TEAM_SIZE, TICK_RATE, WEAPONS, WP, Writer, canTakeAxe, canTakeDrop, canTakeItem, clamp, clampLoadout, copySim, createSim,
  createStepOut, createZone, defaultSettings, dist3, eyePosition, flightAdvance, flightStep, horizSpeed, isLeg, isLoadout, mulberry, rayBody, sanitizeSettings, scoreKill, selectClip,
  stepPlayer, weaponDamage, weaponOfItem, woundLeg, writeEntity, writeShot, writeSnapshotHead, zoneDamage, zoneMargin,
  type Command, type Drop, type EntitySample, type Flyer, type KillClip, type MatchSettings, type ModeId, type ModeRules, type Phase, type Resting, type ServerMessages, type ShotEvent,
  type StepOut, type Taker, type WorldPhysics, type Zone,
} from "@winkit/shared";
import { Player } from "./player";
import { pickSpawn } from "./spawns";

export interface MatchSink {
  /** Send to one player, or to everyone in the room when `to` is null. */
  send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void;
}
export interface MatchOptions { mode: ModeId; isPrivate: boolean; seed?: number }

const secs = (s: number) => Math.round(s * TICK_RATE);
const FAR = 40;
const CLIP_TICKS = 150, CLIP_STEP = 3, CLIP_PEOPLE = 10;
const sample = (): EntitySample => ({ id: 0, flags: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 0, lean: 0, weapon: 0, size: 1 });

/**
 * One match, start to rematch. Pure simulation: it knows nothing about sockets or rooms, so tests
 * drive it directly and it could be hosted by anything that can call `tick()` sixty times a second.
 */
export class Match {
  readonly players = new Map<number, Player>();
  rules: ModeRules;
  settings: MatchSettings;
  tickNo = 0;
  phase: Phase = "waiting";
  /** Tick at which the current phase ends; 0 when it has no clock. */
  phaseEnd = 0;
  score = [0, 0, 0];
  hostId = 0;
  /** Tomahawks stuck in the world, and the blast fronts of a battle royale. */
  axes: Resting[] = [];
  drops: Drop[] = [];
  zone: Zone | null = null;
  private nextDrop = 1;
  /** For each item on the map, the tick it comes back; 0 when it is there. */
  private taken: number[] = [];
  private flyers: (Flyer & { lag: number; from: number; o: [number, number, number] })[] = [];
  private nextFlyer = 1;
  private shots: ShotEvent[] = [];
  private deaths: { x: number; z: number; tick: number }[] = [];
  private bestClip: KillClip | null = null;
  private winningClip: KillClip | null = null;
  private lonelySince = 0;
  private rnd: () => number;
  private out: StepOut = createStepOut();
  private env = { frozen: false };
  private pose = sample();
  private writer = new Writer();

  constructor(readonly opts: MatchOptions, public phys: WorldPhysics, readonly sink: MatchSink, private worldFor?: (mode: ModeId) => WorldPhysics) {
    this.settings = defaultSettings(opts.mode);
    this.rules = { ...MODES[opts.mode] };
    this.rnd = mulberry(opts.seed ?? (Math.random() * 2 ** 32) >>> 0);
  }

  // ---- People

  join(id: number, name: string, weapon: number, team = 0): Player {
    if (!this.rules.teams) team = TEAM.none;
    else {
      const a = this.count(TEAM.alpha), b = this.count(TEAM.bravo);
      if (team !== TEAM.alpha && team !== TEAM.bravo) team = a <= b ? TEAM.alpha : TEAM.bravo;
      if (this.count(team) >= TEAM_SIZE || this.count(team) > this.count(3 - team)) team = 3 - team;
    }
    const p = new Player(id, name, team, this.rules.survival ? WP.pistol : clampLoadout(weapon));
    this.players.set(id, p);
    if (!this.hostId) this.hostId = id;
    if (this.phase === "live" && this.rules.survival) p.place = this.players.size; // Too late for this one: watch, then play the next
    else if (this.phase !== "ended") this.spawn(p, this.phase === "countdown");
    if (this.phase === "waiting" && this.phaseEnd && this.rules.survival) this.phaseEnd = Math.max(this.phaseEnd, this.tickNo + secs(LATE_JOIN_WAIT));
    return p;
  }
  leave(id: number) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    for (const q of this.players.values()) q.visible.delete(id);
    if (this.hostId === id) this.hostId = this.players.keys().next().value ?? 0;
    this.flyers = this.flyers.filter((q) => q.owner !== id);
    this.clearAxes(id);
  }
  setConnected(id: number, on: boolean) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = on; p.queue.length = 0; p.starved = 0; p.budget = 3; p.clearUse();
  }
  count(team: number) { let n = 0; for (const p of this.players.values()) if (p.team === team) n++; return n; }

  /** Takes effect at once before the match, otherwise with the next life. */
  chooseWeapon(id: number, weapon: number) {
    const p = this.players.get(id);
    if (!p || this.rules.survival || !Number.isInteger(weapon) || !isLoadout(weapon)) return;
    p.weapon = weapon;
    if (this.phase !== "live" && p.sim.weapon !== p.weapon) { p.sim.weapon = p.weapon; p.sim.ammo = WEAPONS[p.weapon]!.magazine; p.sim.reload = p.sim.fireCd = p.sim.spin = p.sim.ads = 0; this.clearAxes(id); }
  }
  chooseTeam(id: number, team: number): boolean {
    const p = this.players.get(id);
    if (!p || !this.rules.teams || this.phase === "live" || p.team === team || (team !== 1 && team !== 2)) return false;
    if (this.count(team) >= TEAM_SIZE || this.count(team) > this.count(p.team)) return false;
    p.team = team;
    if (this.phase !== "ended") this.spawn(p, true);
    return true;
  }
  /** Host of a private room, waiting only. Public matches keep the mode defaults. */
  applySettings(id: number, patch: unknown): boolean {
    if (!this.opts.isPrivate || this.phase !== "waiting" || id !== this.hostId) return false;
    const next = sanitizeSettings(this.settings, patch);
    if (!next) return false;
    const modeChanged = next.mode !== this.settings.mode;
    if (this.worldFor && modeChanged) { const w = this.worldFor(next.mode); if (w !== this.phys) { this.phys = w; this.reset(); } }
    this.settings = next; this.opts.mode = next.mode;
    this.rules = { ...MODES[next.mode], scoreToWin: next.scoreToWin, timeLimit: next.timeLimit };
    if (modeChanged) { this.reseatTeams(); for (const p of this.players.values()) { p.weapon = this.rules.survival ? WP.pistol : clampLoadout(p.weapon); this.spawn(p, true); } }
    return true;
  }
  /** FFA clears teams. Returning to TDM deals balanced sides in join order. */
  private reseatTeams() {
    if (!this.rules.teams) { for (const p of this.players.values()) { p.team = TEAM.none; if (this.phase !== "ended") this.spawn(p, true); } return; }
    let i = 0;
    for (const p of this.players.values()) { p.team = i++ % 2 === 0 ? TEAM.alpha : TEAM.bravo; if (this.phase !== "ended") this.spawn(p, true); }
  }
  /** The host of a private room starts the match. */
  requestStart(id: number): boolean {
    if (this.phase !== "waiting" || !this.opts.isPrivate || id !== this.hostId) return false;
    if (!this.canStart()) { this.sink.send(id, "notice", { text: this.rules.teams ? "Each team needs at least one player" : "You need at least two players" }); return false; }
    this.beginCountdown();
    return true;
  }
  vote(id: number, yes: boolean) {
    const p = this.players.get(id);
    if (!p || this.phase !== "ended") return;
    p.vote = yes;
    const here = [...this.players.values()].filter((q) => q.connected), n = here.filter((q) => q.vote).length;
    if (n * 2 > here.length && this.canStart()) this.beginCountdown();
  }
  private canStart() {
    if (this.players.size < this.rules.minPlayers) return false;
    return !this.rules.teams || (this.count(TEAM.alpha) > 0 && this.count(TEAM.bravo) > 0);
  }

  // ---- Phases

  /** Puts the map back the way it was: items out, nothing in the air. */
  private reset() {
    this.flyers = []; this.deaths = []; this.zone = null; this.clearAxes(); this.clearDrops();
    this.taken.forEach((t, i) => { if (t) this.sink.send(null, "item", { i, on: true, by: 0 }); }); this.taken = [];
  }
  private clearAxes(owner = 0) {
    for (let i = this.axes.length - 1; i >= 0; i--) if (!owner || this.axes[i]!.owner === owner) { this.sink.send(null, "axe", { id: this.axes[i]!.id, by: 0 }); this.axes.splice(i, 1); }
  }
  private beginCountdown() {
    this.phase = "countdown"; this.phaseEnd = this.tickNo + secs(this.rules.countdown);
    this.score = [0, 0, 0]; this.bestClip = this.winningClip = null; this.lonelySince = 0; this.reset();
    for (const p of this.players.values()) {
      p.kills = p.deaths = p.headshots = 0; p.vote = false; p.killTicks = []; p.shots = []; p.alive = false; p.place = 0;
    }
    for (const p of this.players.values()) this.spawn(p, true);
  }
  private advancePhase() {
    const t = this.tickNo;
    if (this.phase === "waiting") {
      if (this.opts.isPrivate || !this.canStart()) this.phaseEnd = 0;
      else if (!this.phaseEnd) this.phaseEnd = t + secs(this.rules.wait);
      else if (t >= this.phaseEnd) this.beginCountdown();
    } else if (this.phase === "countdown") {
      if (!this.canStart()) { this.phase = "waiting"; this.phaseEnd = 0; }
      else if (t >= this.phaseEnd) this.goLive();
    } else if (this.phase === "live") {
      if (t >= this.phaseEnd) this.finish("time");
      else if (this.rules.survival) { if (this.left <= 1) this.finish("last"); }
      else if (this.canStart()) this.lonelySince = 0;
      else if (!this.lonelySince) this.lonelySince = t;
      else if (t - this.lonelySince > secs(5)) this.finish("forfeit");
    } else if (t >= this.phaseEnd) {
      if (!this.opts.isPrivate && this.canStart()) this.beginCountdown();
      else { this.phase = "waiting"; this.phaseEnd = 0; for (const p of this.players.values()) { p.vote = false; p.place = 0; this.spawn(p, true); } this.reset(); }
    }
  }
  private goLive() {
    this.phase = "live"; this.phaseEnd = this.tickNo + secs(this.rules.timeLimit);
    if (!this.rules.survival) return;
    this.zone = createZone(this.phys.map, Math.floor(this.rnd() * 2 ** 31), this.rules.timeLimit, this.tickNo);
    this.sink.send(null, "zone", this.zone);
  }
  private get over() { return this.phase === "ended"; }
  /** Players still standing. */
  get left() { let n = 0; for (const p of this.players.values()) if (p.alive) n++; return n; }
  /** Any kill, clock or departure may call this, but a match ends only once. */
  private finish(reason: ServerMessages["end"]["reason"]) {
    if (this.over) return;
    let winner = 0, winnerTeam = 0;
    if (this.rules.teams) {
      const [, a, b] = this.score as [number, number, number];
      winnerTeam = reason === "forfeit" ? (this.count(1) ? 1 : 2) : a === b ? 0 : a > b ? 1 : 2;
    } else if (this.rules.survival) {
      const last = [...this.players.values()].filter((p) => p.alive).sort((p, q) => q.health - p.health || q.kills - p.kills);
      winner = last[0]?.id ?? this.lastOut; const w = this.players.get(winner); if (w) w.place = 1;
    } else {
      const top = [...this.players.values()].sort((p, q) => q.kills - p.kills || p.deaths - q.deaths);
      if (top[0] && (top.length === 1 || top[0].kills !== top[1]!.kills || top[0].deaths !== top[1]!.deaths)) winner = top[0].id;
    }
    this.phase = "ended"; this.phaseEnd = this.tickNo + secs(ENDED_TIMEOUT);
    this.flyers = [];
    this.sink.send(null, "end", { winner, winnerTeam, reason, clip: selectClip(reason === "score" || reason === "last" ? this.winningClip : null, this.bestClip) });
  }

  // ---- Spawning

  private spawn(p: Player, opening = false) {
    const s = pickSpawn(this.phys.map, this.phys, p, this.players.values(), this.deaths, opening, this.rnd);
    copySim(createSim(this.rules.survival ? WP.pistol : p.weapon), p.sim); this.clearAxes(p.id);
    if (this.rules.survival) { p.sim.holster = WP.knife; p.sim.holsterAmmo = WEAPONS[WP.knife]!.magazine; p.weapon = WP.pistol; }
    p.sim.x = s.x; p.sim.y = s.y; p.sim.z = s.z; p.sim.yaw = s.yaw; p.sim.grounded = 1;
    p.health = HEALTH; p.alive = true; p.legHits = 0; p.hurtTick = -999; p.giant = false;
    p.spawnTick = this.tickNo; p.protectedUntil = this.tickNo + secs(SPAWN_PROTECTION);
    p.queue.length = 0; p.clearUse(); p.clearHistory(); p.record(this.tickNo);
    this.sink.send(p.id, "spawn", { x: s.x, y: s.y, z: s.z, yaw: s.yaw, map: this.phys.map.large ? 1 : 0 });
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
        if (this.tickNo >= p.respawnTick && !(this.rules.survival && this.phase === "live")) this.spawn(p);
        continue;
      }
      this.runCommands(p); if (this.over) return;
    }
    this.stepFlyers(); if (this.over) return;
    for (const p of this.players.values()) if (p.alive) { this.sustain(p); if (this.over) return; p.record(this.tickNo); }
    this.tryPickups();
    if (this.tickNo % 6 === 0) { this.stepItems(); this.stepZone(); this.updateVisibility(); }
    if (this.deaths.length && this.deaths[0]!.tick < this.tickNo - secs(6)) this.deaths.shift();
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
    }
    if (!p.queue.length) {
      if (++p.starved > NET.starveTicks) { // Silent client: gravity still applies.
        const s = p.sim;
        p.budget = 1;
        stepPlayer(s, { seq: 0, buttons: 0, mx: 0, my: 0, yaw: s.yaw, pitch: s.pitch, view: this.tickNo }, this.phys, this.env, this.out);
      }
      return;
    }
    p.starved = 0;
    while (p.queue.length && p.budget >= 1 && p.alive) {
      const c = p.queue.shift()!;
      p.budget--; p.lastSeq = c.seq;
      stepPlayer(p.sim, c, this.phys, this.env, this.out); p.trackUse();
      const ev = this.out.ev;
      if (ev & EV.pounce) this.power(p, PW.pounce); if (ev & EV.flash) this.power(p, PW.flash); if (ev & EV.mega) this.power(p, PW.mega);
      if (ev & EV.giant) { if (p.giant) this.shrink(p); p.health += POWER.giantHealth; this.power(p, PW.giant); }
      if (ev & EV.reloaded && p.sim.weapon === WP.tomahawk) this.clearAxes(p.id); // Fresh ones from the belt: the thrown ones are gone
      if (ev & EV.fire) { this.fire(p, c.view); if (this.over) return; }
      if (this.rules.survival) p.weapon = p.sim.weapon; // Swaps. Elsewhere it is the choice for the next life
    }
  }

  private power(p: Player, power: number) { this.sink.send(null, "power", { id: p.id, power }); }

  /** A shot leaves the barrel. Things that fly become projectiles; everything else lands now. */
  private fire(p: Player, view: number) {
    const o = this.out, t = this.tickNo, g = WEAPONS[p.sim.weapon]!, mega = p.sim.megaT > 0;
    p.protectedUntil = 0;
    p.burstShots = t - p.lastShotTick > 24 ? 1 : p.burstShots + 1; p.lastShotTick = t;
    const seen = clamp(view, t - NET.maxRewindTicks, t);
    if (g.flight) {
      const f = { id: this.nextFlyer++, owner: p.id, weapon: p.sim.weapon, x: o.ox, y: o.oy, z: o.oz, vx: o.dx * g.flight.speed, vy: o.dy * g.flight.speed, vz: o.dz * g.flight.speed, mega, bounces: mega ? POWER.bounces : 0 };
      this.flyers.push({ ...f, lag: t - seen, from: t, o: [o.ox, o.oy, o.oz] }); this.sink.send(null, "fly", f); return;
    }
    this.hitscan(p, g.range, seen, mega);
  }

  /** Server-side hitscan against where everyone was on the shooter's screen. Mega Rounds carry on off walls. */
  private hitscan(p: Player, range: number, seen: number, mega: boolean) {
    let { ox, oy, oz, dx, dy, dz } = this.out, gone = 0; const t = this.tickNo, r2 = (n: number) => Math.round(n * 100) / 100;
    for (let leg = 0; ; leg++) {
      const wall = this.phys.castShot(ox, oy, oz, dx, dy, dz, range - gone), max = wall ? wall.distance : range - gone;
      const ev: ShotEvent = { id: p.id, chain: leg > 0, x: 0, y: 0, z: 0, nx: wall?.nx ?? 0, ny: wall?.ny ?? 0, nz: wall?.nz ?? 0, surface: wall?.material ?? SURFACE_NONE };
      const hit = this.firstBody(p, seen, ox, oy, oz, dx, dy, dz, max, mega ? POWER.megaRadius : 0), d = hit ? hit.distance : max;
      ev.x = ox + dx * d; ev.y = oy + dy * d; ev.z = oz + dz * d; if (hit) ev.surface = SURFACE_BODY;
      this.shots.push(ev);
      p.shots.push({ tick: t, o: [r2(ox), r2(oy), r2(oz)], e: [r2(ev.x), r2(ev.y), r2(ev.z)], hit: hit ? hit.who.id : 0 }); if (p.shots.length > 40) p.shots.shift();
      if (hit) { if (t >= hit.who.protectedUntil) this.damage(p, hit.who, hit.region, gone + d, t - seen, p.sim.weapon, mega); return; }
      if (!wall || !mega || leg >= POWER.bounces) return;
      gone += d; const k = 2 * (dx * ev.nx + dy * ev.ny + dz * ev.nz); dx -= k * ev.nx; dy -= k * ev.ny; dz -= k * ev.nz; ox = ev.x + ev.nx * 0.02; oy = ev.y + ev.ny * 0.02; oz = ev.z + ev.nz * 0.02;
    }
  }
  private firstBody(p: { id: number; team: number }, seen: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, fat: number) {
    let who: Player | null = null, distance = max, region = 0;
    for (const q of this.players.values()) {
      if (q.id === p.id || !q.alive || (p.team && q.team === p.team)) continue;
      const pose = q.poseAt(seen, this.pose), h = pose && rayBody(pose, ox, oy, oz, dx, dy, dz, distance, fat);
      if (h) { distance = h.distance; region = h.region; who = q; }
    }
    return who ? { who, distance, region } : null;
  }

  /** Arrows and tomahawks. They are judged by the same moment in time the thrower saw when letting go. */
  private stepFlyers() {
    for (let i = this.flyers.length - 1; i >= 0; i--) {
      const f = this.flyers[i]!, p = this.players.get(f.owner); if (!p) { this.flyers.splice(i, 1); continue; }
      const g = WEAPONS[f.weapon]!, ox = f.x, oy = f.y, oz = f.z, st = flightStep(f, this.phys);
      const hit = this.firstBody(p, this.tickNo - f.lag, ox, oy, oz, st.dx, st.dy, st.dz, st.length, g.flight!.radius + (f.mega ? POWER.megaRadius : 0));
      if (hit) {
        this.flyers.splice(i, 1); const x = ox + st.dx * hit.distance, y = oy + st.dy * hit.distance, z = oz + st.dz * hit.distance;
        let rest: Resting | null = null;
        if (f.weapon === WP.tomahawk) { const down = this.phys.rayDistance(x, y, z, 0, -1, 0, 60); if (down >= 0) rest = this.stick(f, x, y - down, z, 0, 1, 0); } // Falls at their feet
        const r2 = (n: number) => Math.round(n * 100) / 100; p.shots.push({ tick: this.tickNo, o: [r2(f.o[0]), r2(f.o[1]), r2(f.o[2])], e: [r2(x), r2(y), r2(z)], hit: hit.who.id }); if (p.shots.length > 40) p.shots.shift();
        this.sink.send(null, "land", { id: f.id, x, y, z, nx: -st.dx, ny: -st.dy, nz: -st.dz, surface: SURFACE_BODY, rest });
        // Straight from where it was let go to where it struck, however it bounced and wherever the thrower is by now.
        const flown = Math.hypot(x - f.o[0], y - f.o[1], z - f.o[2]);
        if (this.tickNo >= hit.who.protectedUntil) { this.out.dy = st.dy; this.damage(p, hit.who, hit.region, flown, f.lag, f.weapon, f.mega); if (this.over) return; }
        continue;
      }
      if (!flightAdvance(f, st)) { if (this.tickNo - f.from > secs(6)) this.flyers.splice(i, 1); continue; }
      this.flyers.splice(i, 1);
      this.sink.send(null, "land", { id: f.id, x: f.x, y: f.y, z: f.z, nx: st.nx, ny: st.ny, nz: st.nz, surface: st.hit ? st.material : SURFACE_NONE, rest: f.weapon === WP.tomahawk && st.hit ? this.stick(f, f.x, f.y, f.z, st.nx, st.ny, st.nz) : null });
    }
    this.tryAxes();
  }
  private stick(f: Flyer, x: number, y: number, z: number, nx: number, ny: number, nz: number): Resting {
    const r = (n: number) => Math.round(n * 1000) / 1000, a = { id: f.id, owner: f.owner, x: r(x), y: r(y), z: r(z), nx: r(nx), ny: r(ny), nz: r(nz) }; this.axes.push(a); return a;
  }

  private damage(from: Player, to: Player, region: number, distance: number, lag: number, weapon: number, mega = false) {
    const base = weapon === CAUSE.stomp ? POWER.stompDamage : weaponDamage(weapon, region, distance) * (mega ? POWER.megaDamage : 1), dmg = Math.min(to.health, Math.round(base));
    to.health -= dmg; to.hurtTick = this.tickNo;
    if (isLeg(region) && weapon < 100) woundLeg(to.sim, ++to.legHits);
    const kill = to.health <= 0;
    this.sink.send(from.id, "hit", { region, damage: dmg, kill, victim: to.id });
    this.sink.send(to.id, "hurt", { from: from.id, x: from.sim.x, z: from.sim.z, damage: dmg, region });
    if (kill) this.kill(from, to, region, distance, lag, weapon);
  }

  /** Common to every death. */
  private fall(to: Player) {
    const t = this.tickNo; to.alive = false; to.respawnTick = t + secs(RESPAWN_TIME); to.deaths++; this.lastOut = to.id;
    if (this.rules.survival && this.phase === "live") to.place = this.left + 1;
    this.deaths.push({ x: to.sim.x, z: to.sim.z, tick: t });
  }
  private lastOut = 0;
  private kill(from: Player, to: Player, region: number, distance: number, lag: number, weapon: number) {
    if (!to.alive) return;
    const t = this.tickNo, dir = this.out.dy; this.fall(to);
    this.sink.send(null, "kill", { killer: from.id, victim: to.id, region, distance: Math.round(distance), weapon, left: this.left });
    if (this.phase !== "live") return; // Warm-up kills do not count.
    from.kills++; if (region === 0) from.headshots++;
    if (from.team) this.score[from.team]!++;
    from.killTicks = from.killTicks.filter((k) => t - k < secs(4)); from.killTicks.push(t);
    const last = this.rules.survival && this.left <= 1, won = last || (!this.rules.survival && (from.team ? this.score[from.team]! : from.kills) >= this.rules.scoreToWin);
    const score = scoreKill({
      distance, region, victimSpeed: horizSpeed(to.sim), killerSpeed: horizSpeed(from.sim), chain: from.killTicks.length,
      burst: from.burstShots, elevation: Math.asin(clamp(dir, -1, 1)), airborne: !from.sim.grounded,
    });
    if (won || !this.bestClip || score > this.bestClip.score) {
      const clip = this.recordClip(from, to, region, distance, lag, score);
      if (!this.bestClip || score > this.bestClip.score) this.bestClip = clip;
      if (won) this.winningClip = clip;
    }
    if (won) this.finish(last ? "last" : "score");
  }

  /** Copies the recorded poses and shots around a kill, with others shown as the killer saw them. */
  private recordClip(from: Player, to: Player, region: number, distance: number, lag: number, score: number): KillClip {
    const end = this.tickNo, start = Math.max(end - CLIP_TICKS, from.spawnTick, 0);
    from.record(end); // The fatal tick itself has not been recorded yet.
    const near = (p: Player) => Math.min(dist3(p.sim, from.sim), dist3(p.sim, to.sim));
    const cast = [from, to, ...[...this.players.values()].filter((p) => p !== from && p !== to && p.alive).sort((a, b) => near(a) - near(b)).slice(0, CLIP_PEOPLE - 2)];
    const r = (n: number) => Math.round(n * 1000) / 1000, frames: EntitySample[][] = [];
    for (let t = end - Math.floor((end - start) / CLIP_STEP) * CLIP_STEP; t <= end; t += CLIP_STEP) {
      const row: EntitySample[] = [];
      for (const p of cast) {
        const at = p === from ? t : t - lag;
        if (at < p.spawnTick) continue;
        const e = p.poseAt(at, sample());
        if (e) row.push({ ...e, x: r(e.x), y: r(e.y), z: r(e.z), yaw: r(e.yaw), pitch: r(e.pitch), eye: r(e.eye), lean: r(e.lean) });
      }
      frames.push(row);
    }
    return {
      killer: from.id, victim: to.id, killerName: from.name, victimName: to.name, killerTeam: from.team, victimTeam: to.team,
      tick: end, start: end - (frames.length - 1) * CLIP_STEP, step: CLIP_STEP, frames,
      shots: from.shots.filter((s) => s.tick >= start), region, distance: Math.round(distance * 10) / 10,
      weapon: { id: from.sim.weapon, ads: r(from.sim.ads), ammo: from.sim.ammo, mega: from.sim.megaT > 0 }, score, reason: "best",
    };
  }

  private isEnemy(a: Player, b: Player) { return a !== b && !(a.team && a.team === b.team); }
  /** Clear bullet line to the target's head or chest. */
  private sees(eye: { x: number; y: number; z: number }, q: Player) {
    const s = q.sim;
    return this.phys.clear(eye.x, eye.y, eye.z, s.x, s.y + s.eye * s.size, s.z) || this.phys.clear(eye.x, eye.y, eye.z, s.x, s.y + s.eye * 0.6 * s.size, s.z);
  }

  /** Per-tick state of a living body: what a giant does to people underfoot, and health coming back. */
  private sustain(p: Player) {
    const s = p.sim, t = this.tickNo;
    if (s.size > 2.5) for (const q of this.players.values()) {
      if (!q.alive || q.sim.size > 2 || !this.isEnemy(p, q) || t < q.protectedUntil || Math.hypot(q.sim.x - s.x, q.sim.z - s.z) > POWER.stompRadius || q.sim.y > s.y + 1.6 || q.sim.y < s.y - 1) continue;
      this.damage(p, q, REGION.chest, 0, 0, CAUSE.stomp); if (this.over) return;
    }
    if (s.giantT > 0 && !p.giant) p.beforeGiant = p.health - POWER.giantHealth;
    if (s.giantT <= 0 && p.giant) this.shrink(p);
    p.giant = s.giantT > 0;
    if (!this.rules.survival && p.health < HEALTH && t - p.hurtTick > secs(REGEN.delay)) { p.health = Math.min(HEALTH, p.health + REGEN.perSecond * DT); if (p.health >= HEALTH) this.heal(p); }
  }
  /** Takes back the extra health. Also needed when one transformation ends and the next begins within a tick. */
  private shrink(p: Player) { p.giant = false; p.health = Math.min(p.health, Math.max(HEALTH, p.beforeGiant)); }
  private heal(p: Player) { p.legHits = 0; p.sim.leg = p.sim.legFloor = 0; }

  /** Reused: players pressing E this tick in joining order, which decides who wins a tie, and the one being judged. */
  private users: Player[] = []; private who: Taker | null = null;
  private taker(p: Player): Taker {
    const w = this.who ??= { id: 0, health: 0, collects: false, sim: p.sim };
    w.id = p.id; w.health = p.health; w.collects = this.rules.survival; w.sim = p.sim; return w;
  }
  private tryAxes() {
    for (let i = this.axes.length - 1; i >= 0; i--) {
      const a = this.axes[i]!, p = this.players.get(a.owner); if (!p || !p.alive || !p.using || !canTakeAxe(this.taker(p), a)) continue;
      const s = p.sim; this.axes.splice(i, 1); s.ammo = Math.min(WEAPONS[WP.tomahawk]!.magazine, s.ammo + 1); s.reload = 0; this.sink.send(null, "axe", { id: a.id, by: p.id });
    }
  }
  /** Pressing E near something takes it, if it would do any good. One press takes at most one weapon. */
  private tryPickups() {
    this.users.length = 0; for (const p of this.players.values()) if (p.alive && p.using) this.users.push(p);
    if (this.users.length) { this.stepPickups(); this.stepDrops(); }
    for (const p of this.players.values()) p.endUse();
  }
  private stepPickups() {
    const items = this.phys.map.items, t = this.tickNo;
    for (let i = 0; i < items.length; i++) {
      if (this.taken[i]) continue;
      const it = items[i]!;
      for (const p of this.users) {
        const s = p.sim; if (!canTakeItem(this.taker(p), it)) continue;
        if (it.kind === "med") { p.health = Math.max(p.health, Math.min(HEALTH, p.health + 60)); this.heal(p); }
        else if (it.kind === "armor") p.health = Math.min(ARMOR_MAX, p.health + 50);
        else if (it.kind === "core") s.cdPounce = s.cdFlash = s.cdMega = s.cdGiant = 0;
        else { if (!p.canTake) continue; this.giveWeapon(p, weaponOfItem(it.kind), WEAPONS[weaponOfItem(it.kind)]!.magazine); }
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
  private giveWeapon(p: Player, weapon: number, ammo: number) {
    const s = p.sim; p.canTake = false;
    if (s.weapon === weapon) { s.ammo = Math.max(s.ammo, ammo); s.reload = 0; p.weapon = s.weapon; return; }
    if (s.holster === weapon) { const w = s.weapon, a = s.ammo; s.weapon = s.holster; s.ammo = Math.max(s.holsterAmmo, ammo); s.holster = w; s.holsterAmmo = a; s.reload = s.fireCd = s.spin = s.ads = 0; p.weapon = s.weapon; return; }
    if (s.weapon !== WP.knife) this.leaveDrop(s.weapon, s.ammo, s.x, s.y, s.z);
    else if (s.holster >= 0 && s.holster !== WP.knife) this.leaveDrop(s.holster, s.holsterAmmo, s.x, s.y, s.z);
    const knifeAmmo = s.weapon === WP.knife ? s.ammo : s.holster === WP.knife ? s.holsterAmmo : WEAPONS[WP.knife]!.magazine;
    if (weapon === WP.knife) { s.holster = s.weapon === WP.knife ? s.holster : s.weapon; s.holsterAmmo = s.weapon === WP.knife ? s.holsterAmmo : s.ammo; s.weapon = WP.knife; s.ammo = ammo; }
    else { s.weapon = weapon; s.ammo = ammo; s.holster = WP.knife; s.holsterAmmo = knifeAmmo; }
    s.reload = s.fireCd = s.spin = s.ads = 0; p.weapon = s.weapon;
  }
  private leaveDrop(weapon: number, ammo: number, x: number, y: number, z: number) {
    if (weapon === WP.knife || ammo < 0) return;
    const d = { id: this.nextDrop++, weapon, ammo, x, y, z }; this.drops.push(d); this.sink.send(null, "drop", d);
  }
  private stepDrops() {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]!;
      for (const p of this.users) {
        if (!p.canTake || !canTakeDrop(this.taker(p), d)) continue;
        this.drops.splice(i, 1); this.giveWeapon(p, d.weapon, d.ammo); this.sink.send(null, "take", { id: d.id, by: p.id }); break;
      }
    }
  }
  private clearDrops() { for (const d of this.drops) this.sink.send(null, "take", { id: d.id, by: 0 }); this.drops = []; }
  /** Items missing right now, for someone who just arrived. */
  gone() { return this.taken.flatMap((t, i) => (t ? [i] : [])); }

  /** Ten times a second: fallout hurts, more as the match goes on. */
  private stepZone() {
    const z = this.zone; if (!z || this.phase !== "live") return; const t = (this.tickNo - z.start) / TICK_RATE, dmg = zoneDamage(z, t) * 0.1;
    for (const p of [...this.players.values()]) {
      if (!p.alive || zoneMargin(z, t, p.sim.x, p.sim.z) >= 0) continue;
      p.health -= dmg; p.hurtTick = this.tickNo; if (this.tickNo % 60 < 6) this.sink.send(p.id, "hurt", { from: 0, x: p.sim.x, z: p.sim.z, damage: Math.round(dmg * 10), region: REGION.chest });
      if (p.health > 0) continue;
      p.health = 0; this.fall(p); this.sink.send(null, "kill", { killer: 0, victim: p.id, region: REGION.chest, distance: 0, weapon: CAUSE.blast, left: this.left });
      if (this.left <= 1) { this.finish("last"); return; }
    }
  }

  // ---- Interest management and snapshots

  private updateVisibility() {
    const all = [...this.players.values()];
    for (const p of all) p.visible.clear();
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i]!, b = all[j]!;
      if (!a.alive || !b.alive || dist3(a.sim, b.sim) < FAR) continue;
      if (this.sees(eyePosition(a.sim), b) || this.sees(eyePosition(b.sim), a)) { a.visible.add(b.id); b.visible.add(a.id); }
    }
  }
  snapshotDue() { return this.tickNo % SNAPSHOT_EVERY === 0; }

  /** Binary snapshot for one player, or for a spectator when `id` is 0. */
  snapshot(id: number): Uint8Array {
    const me = this.players.get(id), w = this.writer, t = this.tickNo;
    const alive = !!me && me.alive;
    writeSnapshotHead(w, t, me?.lastSeq ?? 0, me?.health ?? 0, alive, me ? Math.max(0, me.protectedUntil - t) / TICK_RATE : 0, alive ? me!.sim : null);
    const at = w.n; let n = 0;
    w.u8(0);
    for (const q of this.players.values()) {
      if (q === me || !q.alive) continue;
      if (alive && !(me!.team && me!.team === q.team) && !me!.visible.has(q.id)
        && t % FAR_SNAPSHOT_EVERY !== 0 && dist3(me!.sim, q.sim) >= FAR) continue;
      const s = q.sim, e = this.pose;
      e.id = q.id; e.flags = q.flags(t);
      e.x = s.x; e.y = s.y; e.z = s.z; e.yaw = s.yaw; e.pitch = s.pitch; e.eye = s.eye; e.lean = s.lean; e.size = s.size; e.weapon = s.weapon;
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
    return w.bytes();
  }
  /** Call once every client has its snapshot. */
  flushed() { this.shots.length = 0; }
}
