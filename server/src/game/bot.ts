import {
  BTN, HEALTH, RIG, sag, allied, RIG_BODY, ST, aloft, crossesGap, WEAPONS, WP, clamp, eyePosition, horizSpeed, isWeaponItem, lerp, mulberry, usefulItem, weaponOfItem, wrapAngle, zoneMargin, TICK_RATE, gunOf,
  type Command, type Drop, type ItemKind, type Vec3, type WeaponDef,
} from "@winkit/shared";
import { Breach, inTheWay, type Answer, type Obstacle } from "./breach";
import { findCover } from "./cover";
import { WARMUP } from "./warmup";
import type { Match } from "./match";
import type { Nav, Plan, Spot } from "./nav";
import type { Player } from "./player";
import { ClimbOut, Jump, detour, edgeAhead, onLand, stepsOff } from "./ways";

/*
 * A computer opponent. It plays through the same commands a person sends and gets no other help: it sees only
 * what a clear line of sight shows, needs time to react, turns at a limited rate and misses.
 */

/** Ticks between decisions. Opponents take turns, so the cost is spread out. */
const THINK_EVERY = 8;
const SIGHT = 95, NOTICE = 14, FIELD_OF_VIEW = 1.25, LOOKS = 4;
const ITEM_RANGE = 45, GOAL_REACHED = 4, FALLOUT_MARGIN = 32;
/** Close enough to pick something up, to shoot down what is in the way, and to turn toward the next corner. */
const AT_ITEM = 0.9, AT_WALL = 1.3, AT_CORNER = 0.4;
/** Everyone looks for a weapon first: nobody starts a fight this early, though they answer one. */
const OPENING = 9 * TICK_RATE;
/** A goal nobody reaches is dropped after this many ticks. */
const GOAL_TIME = 60 * 14;
/** How far one goes for a crate from the sky, in metres. */
const CRATE_RANGE = 75;
/** Metres a hop and a slide can carry. With the canyon nearer than that ahead, neither is tried. */
const RUN_OUT = 18;
/** Moving less than this between checks counts as stuck. */
const STUCK_EVERY = 40, STUCK_DISTANCE = 1.1;
const FEELER = 5, TURNS = [0, 0.45, -0.45, 0.95, -0.95, 1.5, -1.5, 2.2, -2.2, Math.PI];
/** The distance each weapon likes to fight at, and the furthest it bothers to shoot. By weapon index. */
const LIKES = [22, 60, 28, 12, 12, 1.2, 14, 6, 11, 45, 20, 24, 32, 28, 4, 26, 16, 20, 7, 55, 12, 6, 24, 70, 80, 28, 40, 50, 42, 65, 48, 30, 32, 10], REACH = [80, 95, 65, 24, 38, 2.4, 40, 16, 40, 95, 55, 45, 85, 80, 9, 60, 45, 65, 26, 95, 30, 9, 50, 95, 95, 70, 70, 80, 80, 95, 85, 60, 70, 35];
/** The first shots at somebody go wide and close in, so a fight announces itself before it hurts. */
const WARNING = 5, SETTLE = 1.1 * TICK_RATE;
/** Never more than this many after the same person, unless that person is on top of them. */
const CROWD = 2;
/** In a team: how far one lets their leader get ahead, and how close they stay when there is nothing better to do. */
const LEASH = 20, BESIDE = 9;
/** Ticks one keeps running after a leader before looking again. */
const FOLLOW = 2 * TICK_RATE;
/** Health at which somebody breaks off to patch up, and how far they will run for it. */
const HURT = 42, MED_RANGE = 40;
/** How long somebody who slipped away is worth following. */
const HUNT = 7 * TICK_RATE;
/** How recently somebody must have fired to be heard, in seconds, and how far off the guess is per metre. */
const HEARD = 1, EARSHOT = 0.15;
/** Share of the way the aim moves toward where it is drifting, each tick. Smoothing also shrinks the error, so it is drawn wider by as much. */
const DRIFT = 0.07, WIDER = 1.4;
/** Ticks a look to the side lasts while on the move, and how far it goes. */
const GLANCE_MIN = 25, GLANCE_MAX = 95, GLANCE = 0.75;
/** How likely one with a class calls it in at each decision once it may: within half a minute or so. */
const CALLS = 0.005;
/** Guns with less than this between shots are worth holding the trigger for, in seconds. */
const HELD = 0.12;
/** Better first. */
const RANK = [6, 4, 4, 2, 5, 0, 1, 5, 5, 6, 3, 3, 5, 5, 4, 4, 5, 5, 4, 6, 3, 0, 3, 5, 5, 4, 5, 5, 5, 6, 5, 4, 5, 3];
/** Rewards that ask for no driving. */
const ON_FOOT = new Set<number>([ST.uav, ST.double, ST.dog, ST.lightning, ST.juggernaut, ST.pack, ST.storm, ST.sentry, ST.drone, ST.emp, ST.gunship]);
/** Those that need somebody in view, and the one that is only safe with nobody there. */
const AIMED = new Set<number>([ST.lightning, ST.sentry, ST.gunship]);
/** How near a hostile machine must be for one to shoot at it. */
const NUISANCE = 38;

const between = (r: number, lo: number, hi: number) => lo + (hi - lo) * r;
const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

export class Bot {
  private rnd: () => number;
  private seq = 0;
  private target = 0; private seenSince = 0; private reaction = 0; private lastSeen = -999; private seenAt: Vec3 = { x: 0, y: 0, z: 0 };
  private inSight = false;
  private readonly observed = { vx: 0, vz: 0, height: 0 };
  private shelter: Spot | null = null;
  private leaveCover = 0; private checkCover = 0;
  private goal: Spot | null = null; private goalSince = 0; private path: Spot[] = []; private plan: Plan | null = null;
  /** The item being fetched, by its place in the map's list, and those that could not be reached. */
  private item = -1; private given = new Set<number>(); private liveSince = Infinity;
  private heading = 0; private side = 1; private strafeUntil = 0; private strafe = 0;
  private yaw = 0; private pitch = 0; private missYaw = 0; private missPitch = 0; private driftYaw = 0; private driftPitch = 0; private glance = 0; private glanceUntil = 0;
  private markX = 0; private markZ = 0; private stuck = 0; private jump = false; private leap = false;
  /** How this one likes to fight: 0.6 gets in your face, 1.4 keeps away. */
  private readonly nerve: number;
  /** The power crate it is running for, and the last one it gave up on. */
  private crate = 0; private skipped = 0;
  /** The gun on the ground it is running for, and those it could not reach. */
  private loot = 0; private left = new Set<number>();
  private fleeing = false; private planned = 0; private huntUntil = 0; private slide = 0;
  private readonly jumper: Jump; private readonly climber = new ClimbOut(); private climbing = false;
  /** Something people built that is in the way, and what to do about it. */
  private met: Obstacle | null = null; private answer: Answer = "walk"; private readonly breach = new Breach();
  private spawned = -1; private health = HEALTH;

  /** `skill` runs from 0 (slow and wild) to 1 (quick and steady). */
  constructor(readonly id: number, private readonly skill: number, seed: number, private readonly nav: Nav, private readonly crowd: (target: number, by: number) => number = () => 0) { this.rnd = mulberry(seed); this.nerve = between(this.rnd(), 0.6, 1.4); this.jumper = new Jump(this.rnd); }
  get targeting(): number { return this.target; }
  get headedFor(): Spot | null { return this.goal; }

  /** The next command, or null while there is nothing to do. Call once a tick. */
  think(m: Match): Command | null {
    const p = m.players.get(this.id);
    if (!p || !p.alive || m.phase === "ended") return null;
    if (p.spawnTick !== this.spawned) this.reborn(p);
    if (aloft(p.sim)) return this.fall(m, p);
    if (m.phase === "live") this.liveSince = Math.min(this.liveSince, m.tickNo); else this.liveSince = Infinity;
    this.seq = Math.max(this.seq, p.lastSeq); this.jump = this.leap = false;
    if (m.phase !== "countdown" && (m.tickNo + this.id) % STUCK_EVERY === 0) this.checkStuck(m, p); // Nobody can move before the start
    if (this.plan?.way) { this.path = this.plan.way; this.plan = null; }
    if ((m.tickNo + this.id) % THINK_EVERY === 0) { this.look(m, p); this.choose(m, p); this.heading = this.route(m, p); this.minds(m, p); this.reward(m, p); }
    else if (this.path.length) this.heading = this.route(m, p); // Corners need a steady hand
    const enemy = this.enemy(m);
    if (this.fleeing && (this.item < 0 || p.health > HURT * 1.5)) this.fleeing = false;
    // A long reload can outlast target memory. Stay tucked in without extending the hunt.
    if (this.shelter && !this.inSight && !this.fleeing && p.sim.reload > 0 && flat(p.sim, this.shelter) < 0.7 &&
        (!m.zone || zoneMargin(m.zone, (m.tickNo - m.zone.start) / TICK_RATE + 1, p.sim.x, p.sim.z) > 1)) {
      return this.command(m, 0, 0, 0, this.yaw);
    }
    if (!enemy || this.fleeing) this.shelter = null;
    if (enemy && !this.fleeing) return this.fight(m, p, enemy);
    if (this.met && this.answer !== "walk") return this.force(m, p, this.met);
    const machine = this.fleeing ? null : this.nuisance(m, p); return machine ? this.shootDown(m, p, machine) : this.travel(m, p);
  }

  /** In the plane, and on the way down. The quiet opening begins on the ground. */
  private fall(m: Match, p: Player): Command {
    this.liveSince = Infinity; this.seq = Math.max(this.seq, p.lastSeq); this.jump = this.leap = false; const j = this.jumper.steer(m.phys.map, p.sim, this.leader(m, p)?.sim);
    this.turn(j.yaw, j.pitch, 0.08); this.heading = this.yaw; this.markX = p.sim.x; this.markZ = p.sim.z; return this.command(m, j.buttons, 0, j.go, this.yaw);
  }

  private reborn(p: Player) {
    this.inSight = false; this.shelter = null; this.checkCover = 0;
    this.spawned = p.spawnTick; this.met = null; this.answer = "walk"; this.breach.reset(); this.target = 0; this.huntUntil = 0; this.fleeing = false; this.slide = 0; this.goal = null; this.item = -1; this.crate = this.skipped = 0; this.loot = 0; this.stay(); this.given.clear(); this.left.clear(); this.stuck = 0; this.health = p.health;
    this.yaw = this.heading = p.sim.yaw; this.pitch = 0; this.markX = p.sim.x; this.markZ = p.sim.z; this.lastSeen = -999;
  }
  /** Whom one goes along with: a person on the team, or else the first of its bots. */
  private leader(m: Match, p: Player): Player | null {
    if (!p.team) return null; const mates = m.mates(p), person = mates.find((q) => !q.bot); if (person) return person;
    const first = mates.reduce<Player | null>((a, b) => (a && a.id < b.id ? a : b), null); return first && first.id < p.id ? first : null;
  }
  private enemy(m: Match): Player | null { const q = this.target ? m.players.get(this.target) : undefined; return q?.alive ? q : null; }

  // ---- Seeing

  private look(m: Match, p: Player) {
    const eye = eyePosition(p.sim), hurt = p.health < this.health; this.health = p.health;
    if (!hurt && !this.target && !m.muster && m.tickNo - this.liveSince < OPENING) return;
    const near = [...m.players.values()].filter((q) => q !== p && q.alive && !(m.muster && q.protectedUntil === Infinity) && !allied(q, p) && flat(q.sim, p.sim) < SIGHT)
      .sort((a, b) => flat(a.sim, p.sim) - flat(b.sim, p.sim)).slice(0, LOOKS);
    const seen = near.find((q) => {
      const away = Math.abs(wrapAngle(Math.atan2(-(q.sim.x - eye.x), -(q.sim.z - eye.z)) - this.yaw));
      return (q.id === this.target || hurt || away < FIELD_OF_VIEW || flat(q.sim, p.sim) < NOTICE) && (q.id === this.target || flat(q.sim, p.sim) < NOTICE || this.crowd(q.id, this.id) < CROWD) && this.visible(m, eye, q);
    });
    this.inSight = !!seen;
    if (!seen) {
      const lost = this.enemy(m);
      if (lost && m.tickNo - this.lastSeen > TICK_RATE * 1.5) { this.target = 0; if (!this.fleeing) { this.goTo(m, this.seenAt.x, this.seenAt.z); if (Math.abs(p.sim.y) < 0.6) this.ask(p.sim, this.seenAt); this.huntUntil = m.tickNo + HUNT; } } // Goes and looks where they went
      else if (!lost) this.target = 0;
      return;
    }
    const fresh = seen.id !== this.target;
    if (fresh) {
      this.shelter = null; this.checkCover = 0;
      this.target = seen.id; this.seenSince = m.tickNo; this.reaction = between(this.rnd(), 0.8, 1.2) * lerp(48, 18, this.skill);
    }
    // After a long peek behind cover, allow a shorter reaction than a first encounter.
    if (!fresh && m.tickNo - this.lastSeen >= 0.4 * TICK_RATE) {
      this.seenSince = m.tickNo;
      this.reaction = lerp(0.32, 0.14, this.skill) * TICK_RATE;
    }
    this.lastSeen = m.tickNo; this.seenAt = { x: seen.sim.x, y: seen.sim.y, z: seen.sim.z };
    this.observed.vx = seen.sim.vx; this.observed.vz = seen.sim.vz; this.observed.height = seen.sim.eye * seen.sim.size;
    if (p.health < HURT && !this.fleeing) this.breakOff(m, p);
    const s = p.sim;
    if (!this.fleeing && m.tickNo >= this.checkCover && (s.ammo <= 0 || s.reload > 0.4 || p.health < HURT)) {
      this.shelter = findCover(m, this.nav, s, eyePosition(seen.sim), this.side);
      this.leaveCover = m.tickNo + TICK_RATE;
      this.checkCover = m.tickNo + (this.shelter ? TICK_RATE : TICK_RATE / 2);
    }
    const wild = lerp(WARNING, 1, clamp((m.tickNo - this.seenSince - this.reaction) / SETTLE, 0, 1));
    const spread = lerp(0.055, 0.016, this.skill) * (1 + horizSpeed(seen.sim) * 0.06) * wild * WIDER;
    this.driftYaw = (this.rnd() + this.rnd() - 1) * spread; this.driftPitch = (this.rnd() + this.rnd() - 1) * spread * 0.6;
    if (fresh) { this.missYaw = this.driftYaw; this.missPitch = this.driftPitch; } // The first shots at somebody new go wide
  }
  /** Hurt, with something to patch up with in reach: turns and runs for it. */
  private breakOff(m: Match, p: Player) {
    const i = this.nearestItem(m, p, (k) => k === "med", MED_RANGE); if (i < 0) return;
    const it = m.phys.map.items[i]!; this.goTo(m, it.x, it.z); this.ask(p.sim, it); this.item = i; this.fleeing = true;
  }
  private visible(m: Match, eye: Vec3, q: Player) { const s = q.sim, y = s.y + s.eye * 0.8 * s.size; return !m.gadgets.hides(eye.x, eye.y, eye.z, s.x, y, s.z) && m.phys.clear(eye.x, eye.y, eye.z, s.x, y, s.z); }

  // ---- Where to go

  private choose(m: Match, p: Player) {
    const s = p.sim, z = m.zone, home = m.muster;
    if (home && flat(s, home) > WARMUP.leash) { this.goTo(m, home.x + (this.rnd() - 0.5) * 20, home.z + (this.rnd() - 0.5) * 20); return; }
    if (z && zoneMargin(z, (m.tickNo - z.start) / TICK_RATE + 4, s.x, s.z) < FALLOUT_MARGIN) { this.goTo(m, z.x + (this.rnd() - 0.5) * 8, z.z + (this.rnd() - 0.5) * 8); return; }
    if (this.item >= 0) {
      if (m.tickNo - this.goalSince < GOAL_TIME && !m.gone().includes(this.item)) return;
      this.given.add(this.item); this.item = -1; this.goal = null;
    }
    if (this.goal && m.tickNo < this.huntUntil && flat(this.goal, s) > AT_ITEM) return;
    if (this.loot) {
      if (m.tickNo - this.goalSince < GOAL_TIME && this.waiting(m)) return;
      this.left.add(this.loot); this.loot = 0; this.goal = null;
    }
    const gun = this.nearestGun(m, p), item = this.nearestItem(m, p, undefined, gun ? flat(gun, s) : ITEM_RANGE);
    if (gun && item < 0) { this.goTo(m, gun.x, gun.z); this.ask(s, gun); this.loot = gun.id; return; }
    if (item >= 0) { const it = m.phys.map.items[item]!; this.goTo(m, it.x, it.z); this.ask(s, it); this.item = item; return; }
    if (this.crate && (m.crates.list.every((c) => c.id !== this.crate) || m.tickNo - this.goalSince > GOAL_TIME)) { this.skipped = this.crate; this.crate = 0; this.goal = null; }
    if (this.crate) return;
    const drop = m.crates.list.filter((c) => (!c.owner || c.owner === p.id) && (!c.team || c.team === p.team) && c.id !== this.skipped && Math.abs(c.y - s.y) < 1 && flat(c, s) < CRATE_RANGE && !crossesGap(m.phys.map, s, c)).sort((a, b) => flat(a, s) - flat(b, s))[0];
    if (drop) { this.goTo(m, drop.x, drop.z); this.ask(s, drop); this.crate = drop.id; return; }
    const lead = this.leader(m, p), gap = lead && !aloft(lead.sim) ? flat(lead.sim, s) : 0;
    if (lead && gap > LEASH && (!this.goal || flat(this.goal, lead.sim) > LEASH)) { this.goTo(m, lead.sim.x + (this.rnd() - 0.5) * BESIDE, lead.sim.z + (this.rnd() - 0.5) * BESIDE); if (Math.abs(s.y) < 0.6) this.ask(s, this.goal!); this.huntUntil = m.tickNo + FOLLOW; return; }
    if (this.goal && flat(this.goal, s) > GOAL_REACHED && m.tickNo - this.goalSince < GOAL_TIME) return;
    if (lead && gap > 0) { this.goTo(m, lead.sim.x + (this.rnd() - 0.5) * BESIDE * 2, lead.sim.z + (this.rnd() - 0.5) * BESIDE * 2); return; }
    const others = [...m.players.values()].filter((q) => q !== p && q.alive && !allied(q, p)), loud = others.filter((q) => this.hears(p, q)), from = loud.length ? loud : others;
    if (from.length && this.rnd() < (loud.length ? 0.85 : others.length < 4 ? 0.8 : 0.45)) { // Heads for the nearest gunfire; without any, now and then has a feeling. Roughly, never exactly
      const q = from.reduce((a, b) => (flat(a.sim, s) < flat(b.sim, s) ? a : b)), off = loud.length ? 8 + flat(q.sim, s) * EARSHOT : 24; this.goTo(m, q.sim.x + (this.rnd() - 0.5) * off, q.sim.z + (this.rnd() - 0.5) * off); return;
    }
    const b = m.phys.map.bounds, c = z ?? { x: 0, z: 0 }; this.goTo(m, lerp((this.rnd() * 2 - 1) * b.x * 0.8, c.x, 0.4), lerp((this.rnd() * 2 - 1) * b.z * 0.8, c.z, 0.4));
  }
  private hears(p: Player, q: Player): boolean { return q.sim.sinceShot < HEARD && flat(q.sim, p.sim) < gunOf(q.sim.weapon, q.sim.fit).sound; }
  private goTo(m: Match, x: number, z: number) { const p = m.players.get(this.id); this.goal = p ? onLand(m.phys.map, p.sim, { x, z }) : { x, z }; this.goalSince = m.tickNo; this.item = -1; this.crate = this.loot = 0; this.stay(); }
  /** Forgets the planned way, also one still being worked out. */
  private stay() { this.path = []; if (this.plan) this.plan.wanted = false; this.plan = null; }
  /** Asks for the way there. Goes by feel until it is known, a moment later. */
  private ask(from: Spot, to: Spot) { this.stay(); this.plan = this.nav.ask(from, to); }
  private nearestItem(m: Match, p: Player, only: (k: ItemKind) => boolean = () => true, range = ITEM_RANGE): number {
    const gone = new Set(m.gone()), s = p.sim; let best = -1, far = range;
    if (Math.abs(s.y) > 1) return best;
    m.phys.map.items.forEach((it, i) => {
      if (gone.has(i) || this.given.has(i) || Math.abs(it.y) > 0.5 || !only(it.kind) || flat(it, s) >= far || crossesGap(m.phys.map, s, it)) return;
      const wanted = isWeaponItem(it.kind) ? this.better(p, weaponOfItem(it.kind)) : usefulItem({ id: p.id, health: p.body, sim: s }, it.kind);
      const d = flat(it, s); if (wanted && d < far) { far = d; best = i; }
    });
    return best;
  }
  /** A better gun that somebody left within reach, clear of the fallout. */
  private nearestGun(m: Match, p: Player): Drop | null {
    const s = p.sim, z = m.zone, t = z ? (m.tickNo - z.start) / TICK_RATE + 4 : 0; if (Math.abs(s.y) > 1) return null;
    const near = m.drops.filter((d) => !this.left.has(d.id) && Math.abs(d.y) < 0.5 && flat(d, s) < ITEM_RANGE && this.better(p, d.weapon) && !crossesGap(m.phys.map, s, d) && (!z || zoneMargin(z, t, d.x, d.z) >= FALLOUT_MARGIN));
    return near.reduce<Drop | null>((a, b) => (a && flat(a, s) <= flat(b, s) ? a : b), null);
  }
  /** Whether what it came for is still there. */
  private waiting(m: Match): boolean { return this.loot ? m.drops.some((d) => d.id === this.loot) : this.item < 0 || !m.gone().includes(this.item); }
  private better(p: Player, weapon: number) { return RANK[weapon]! > Math.max(RANK[p.sim.weapon]!, RANK[p.sim.holster] ?? 0); }

  /** Along the planned way while there is one; by feel otherwise. */
  private route(m: Match, p: Player): number {
    const s = p.sim, up = this.climber.next(m.phys.map, s, this.stuck > 2); this.climbing = up !== null;
    if (up) { this.stay(); this.goal ??= { x: up.x, z: up.z }; return Math.atan2(-(up.x - s.x), -(up.z - s.z)) + (this.stuck > 1 ? this.side * 1.3 : 0); }
    if (this.goal && this.stuck > 1 && this.stuck !== this.planned && Math.abs(s.y) < 0.6) { this.planned = this.stuck; this.ask(s, detour(m.phys.map, s, this.goal)); } // Boxed in, most likely indoors
    if (!this.stuck) this.planned = 0;
    while (this.path.length && flat(this.path[0]!, s) < (this.path.length > 1 ? AT_CORNER : 0.3)) this.path = this.path.slice(1);
    const next = this.path[0]; if (!next || this.stuck > 3) return this.steer(m, p);
    return Math.atan2(-(next.x - s.x), -(next.z - s.z));
  }
  /** Feels ahead at shin and chest height and takes the way nearest the goal that is open. */
  private steer(m: Match, p: Player): number {
    const s = p.sim, to = this.goal && detour(m.phys.map, s, this.goal), want = to ? Math.atan2(-(to.x - s.x), -(to.z - s.z)) + (this.stuck > 1 ? this.side * 1.4 : 0) : this.heading;
    let best = want, open = -1;
    for (const t of TURNS) {
      const a = want + t * this.side, dx = -Math.sin(a), dz = -Math.cos(a);
      const free = Math.min(...[0.6, 1.4].map((h) => { const d = m.phys.rayDistance(s.x, s.y + h, s.z, dx, 0, dz, FEELER, true); return d < 0 ? FEELER : d; }), edgeAhead(m.phys.map, s, dx, dz, FEELER));
      if (free >= FEELER * 0.7) return a;
      if (free > open) { open = free; best = a; }
    }
    return best;
  }
  /** Looks for pieces on the way to the next corner. A way that is known already leads around them, or through where that is shorter. */
  private minds(m: Match, p: Player) {
    const s = p.sim, to = this.path[0] ?? (this.goal && detour(m.phys.map, s, this.goal)); this.met = to && !this.climbing ? inTheWay(m.phys, s, to, this.stuck > 0) : null;
    this.answer = this.breach.decide(this.met, m.tickNo, { ask: this.goal !== null && Math.abs(s.y) < 0.6, waiting: this.plan !== null });
    if (this.answer === "ask") { this.ask(s, detour(m.phys.map, s, this.goal!)); this.answer = "walk"; }
  }
  private checkStuck(m: Match, p: Player) {
    const s = p.sim, moved = Math.hypot(s.x - this.markX, s.z - this.markZ); this.markX = s.x; this.markZ = s.z;
    if (moved > STUCK_DISTANCE || !this.goal || (this.answer !== "walk" && this.breach.busy(m.tickNo))) { this.stuck = 0; return; }
    this.stuck++; this.jump = true;
    if (this.stuck % 3 === 2) this.side = -this.side;
    if (this.stuck === 3) this.leap = true; // Pounce clears most things
    if (this.stuck > 6) { if (this.item >= 0) this.given.add(this.item); if (this.crate) this.skipped = this.crate; if (this.loot) this.left.add(this.loot); this.goal = null; this.item = -1; this.crate = this.loot = 0; this.stay(); this.stuck = 0; }
  }

  // ---- What to press

  private reward(m: Match, p: Player) { const next = p.earned[0]; if (next !== undefined && ON_FOOT.has(next) && (!AIMED.has(next) || this.inSight) && (next !== ST.drone || !this.target) && this.rnd() < 0.03) m.streaks.callIn(p.id); if (p.setup && !this.target && m.classes.canCall(p) && this.rnd() < CALLS) m.classes.callIn(p.id); }

  private travel(m: Match, p: Player): Command {
    const s = p.sim, g = gunOf(s.weapon, s.fit); const fetching = (this.item >= 0 || this.crate > 0 || this.loot > 0) && this.goal !== null, away = fetching ? flat(this.goal!, s) : Infinity; let b: number = away > 3 && !this.climbing && (fetching || m.tickNo < this.huntUntil || this.pace(m)) ? BTN.sprint : 0;
    if (s.weapon === WP.knife && s.holster >= 0 && s.holster !== WP.knife) b |= this.pulse(m, BTN.swap);
    else if (s.ammo < g.magazine * 0.5 && s.reload <= 0) b |= this.pulse(m, BTN.reload);
    if (away < GOAL_REACHED && this.waiting(m)) b |= this.pulse(m, BTN.use);
    if (this.fleeing && s.hasFlash > 0) b |= BTN.flash;
    const brink = edgeAhead(m.phys.map, s, -Math.sin(this.heading), -Math.cos(this.heading), RUN_OUT) < RUN_OUT, dash = this.fleeing ? 90 : 420; if (b & BTN.sprint && !brink && !this.climbing && away > 6 && this.skill > 0.2 && (m.tickNo + this.id * 13) % dash < 20) b |= BTN.crouch; // Slides now and then, more often under fire
    if (b & BTN.sprint && !brink && !this.path.length && s.grounded && this.rnd() < 0.002) this.jump = true;
    if (m.tickNo > this.glanceUntil) { this.glanceUntil = m.tickNo + between(this.rnd(), GLANCE_MIN, GLANCE_MAX); this.glance = this.rnd() < 0.55 ? 0 : (this.rnd() * 2 - 1) * GLANCE; }
    this.turn(this.heading + (this.fleeing || away < GOAL_REACHED || this.stuck ? 0 : this.glance), 0, 0.11); return this.command(m, b, 0, away < AT_ITEM && !this.climbing ? 0.3 : 1, this.heading);
  }

  /** Opens the door in the way, climbs over what is low, and shoots down the rest. */
  private force(m: Match, p: Player, at: Obstacle): Command {
    const s = p.sim, eye = eyePosition(s), yaw = Math.atan2(-(at.x - s.x), -(at.z - s.z)), g = gunOf(s.weapon, s.fit);
    if (this.answer === "knock") { this.turn(yaw, 0, 0.14); return this.command(m, BTN.sprint | this.pulse(m, BTN.use), 0, 1, yaw); }
    if (this.answer === "climb") { this.jump = (m.tickNo + this.id) % 40 < 30; this.turn(yaw, 0, 0.14); return this.command(m, 0, 0, 1, yaw); }
    this.turn(yaw, Math.atan2(at.y - eye.y, Math.max(0.3, at.far)), 0.12); const other = s.holster >= 0 && s.holster !== s.weapon;
    if (other && (g.blast || (s.weapon === WP.knife && s.holsterAmmo > 0 && !WEAPONS[s.holster]!.blast))) return this.command(m, this.pulse(m, BTN.swap), 0, 0, yaw); // Nothing that goes off in one's own face
    const b = s.ammo <= 0 ? this.pulse(m, BTN.reload) : Math.abs(wrapAngle(yaw - this.yaw)) < 0.15 ? this.trigger(m, g, at.far) : 0;
    return this.command(m, b, 0, at.far > AT_WALL ? 0.5 : 0, yaw);
  }

  /** Runs most of the time, walks and listens for the rest. */
  private pace(m: Match): boolean { return (m.tickNo + this.id * 97) % 600 < 420; }

  private fight(m: Match, p: Player, q: Player): Command {
    const s = p.sim, eye = eyePosition(s), g = gunOf(s.weapon, s.fit);
    if (this.shelter && (m.tickNo >= this.leaveCover || (p.health >= HURT && s.ammo > 0 && s.reload <= 0))) this.shelter = null;
    if (!this.inSight) return this.watch(m, p);
    this.missYaw += (this.driftYaw - this.missYaw) * DRIFT; this.missPitch += (this.driftPitch - this.missPitch) * DRIFT;
    // Between scans predict from the last observation. Never aim using a hidden player's live movement.
    const at = this.seenAt, d = flat(at, s), flight = g.flight ? d / g.flight.speed : 0;
    const lead = flight + (m.tickNo - this.lastSeen) / TICK_RATE;
    const x = at.x + this.observed.vx * lead, z = at.z + this.observed.vz * lead;
    const y = at.y + this.observed.height * 0.76 + (g.flight ? 0.5 * g.flight.gravity * flight * flight : sag(g, d));
    const yaw = Math.atan2(-(x - eye.x), -(z - eye.z)) + this.missYaw, pitch = Math.atan2(y - eye.y, Math.hypot(x - eye.x, z - eye.z)) + this.missPitch;
    this.turn(yaw, pitch, lerp(0.05, 0.12, this.skill));
    let b = 0;
    const steady = Math.abs(wrapAngle(yaw - this.yaw)) < 0.05 + 0.4 / Math.max(1, d), ready = m.tickNo - this.seenSince > this.reaction;
    if (d > 9 && s.weapon !== WP.knife) b |= BTN.ads;
    if (ready && steady && d < REACH[s.weapon]! && s.ammo > 0 && s.reload <= 0) {
      const fire = this.trigger(m, g, d);
      if (fire && m.tickNo !== this.lastSeen && !this.visible(m, eye, q)) {
        this.inSight = false;
        return this.watch(m, p);
      }
      b |= fire;
    }
    if (s.ammo <= 0 && s.reload <= 0) b |= this.pulse(m, BTN.reload);
    if (ready && s.hasMega > 0 && s.megaT <= 0 && this.rnd() < 0.02) b |= BTN.mega;
    if (ready && p.health < HEALTH * 0.75 && s.hasShield > 0 && this.rnd() < 0.02) b |= BTN.shield;
    if (this.shelter) return this.takeCover(m, p, b, this.shelter);
    if (ready && d < 18 && s.grounded && this.rnd() < 0.012 * this.skill) this.jump = true;
    if (ready && this.slide < m.tickNo && this.rnd() < 0.006 * this.skill) this.slide = m.tickNo + 30;
    if (this.slide > m.tickNo && this.strafe) b |= BTN.crouch; // Ducks out of the line of fire
    const [mx, my, along] = this.footwork(m, s.weapon, d), exposed = d < LIKES[s.weapon]! * 2 && (s.ammo <= 0 || s.reload > 0.4 || p.health < HURT * 0.8);
    return this.command(m, b, exposed && !mx ? this.side : mx, exposed ? -1 : my, along); // Gives ground while unable to fight back
  }
  /** A sentry or a drone of somebody else, near and in plain view. */
  private nuisance(m: Match, p: Player): Vec3 | null {
    const s = p.sim, all = m.streaks.rigs.list; if (!all.length || s.ammo <= 0 || REACH[s.weapon]! < NUISANCE / 2) return null; const y = s.y + s.eye;
    const r = all.find((q) => !m.friendly(q.owner, p.id) && (q.kind === RIG.sentry || q.kind === RIG.drone) && flat(q, s) < Math.min(NUISANCE, REACH[s.weapon]!) && m.phys.clear(s.x, y, s.z, q.x, q.y + RIG_BODY[q.kind]!.mid, q.z)); return r ? { x: r.x, y: r.y + RIG_BODY[r.kind]!.mid, z: r.z } : null;
  }
  private shootDown(m: Match, p: Player, at: Vec3): Command {
    const s = p.sim, e = eyePosition(s), d = Math.max(1, flat(at, s)), yaw = Math.atan2(-(at.x - e.x), -(at.z - e.z)) + this.missYaw; this.turn(yaw, Math.atan2(at.y - e.y, d), lerp(0.05, 0.12, this.skill));
    const [mx, my, along] = this.footwork(m, s.weapon, d); return this.command(m, Math.abs(wrapAngle(yaw - this.yaw)) < 0.05 + 0.3 / d ? this.trigger(m, gunOf(s.weapon, s.fit), d) : 0, mx, my, along);
  }
  /** Keep facing the threat while moving, then hold still behind the obstacle. */
  private takeCover(m: Match, p: Player, buttons: number, at: Spot): Command {
    const s = p.sim, yaw = Math.atan2(s.x - at.x, s.z - at.z);
    return this.command(m, buttons & ~BTN.ads, 0, flat(s, at) > 0.45 ? 1 : 0, yaw);
  }
  /** Lost sight of them: keeps the gun on the place they went, and reloads if it can be spared. */
  private watch(m: Match, p: Player): Command {
    const s = p.sim, eye = eyePosition(s), at = this.seenAt, d = flat(at, s), g = gunOf(s.weapon, s.fit);
    this.turn(Math.atan2(-(at.x - eye.x), -(at.z - eye.z)), Math.atan2(at.y + 1.2 - eye.y, Math.max(1, d)), lerp(0.05, 0.12, this.skill));
    const b = s.ammo < g.magazine * 0.35 && s.reload <= 0 ? this.pulse(m, BTN.reload) : d > 9 && s.weapon !== WP.knife ? BTN.ads : 0;
    return this.shelter ? this.takeCover(m, p, b, this.shelter) : this.command(m, b, this.strafe * 0.6, 0, this.yaw);
  }
  /** Holds the trigger in bursts at a distance; guns that fire once per press are released in between. */
  private trigger(m: Match, g: WeaponDef, d: number): number {
    if (g.charges) return BTN.fire; // Let go too soon and it never fires
    if (g.interval < HELD || g.salvo) return d < 15 || (m.tickNo + this.id * 7) % 50 < 26 ? BTN.fire : 0;
    return this.pulse(m, BTN.fire, lerp(28, 16, this.skill));
  }
  private footwork(m: Match, weapon: number, d: number): [mx: number, my: number, along: number] {
    if (m.tickNo > this.strafeUntil) { this.strafeUntil = m.tickNo + between(this.rnd(), 30, 85); this.strafe = this.rnd() < 0.25 ? 0 : this.rnd() < 0.5 ? -1 : 1; }
    const likes = LIKES[weapon]! * this.nerve; return [this.strafe, d > likes * 1.25 ? 1 : d < likes * 0.5 ? -1 : 0, this.yaw];
  }
  /** Down for part of every `every` ticks, so the game sees fresh presses. */
  private pulse(m: Match, button: number, every = 12): number { return (m.tickNo + this.id) % Math.round(every) < 3 ? button : 0; }

  private turn(yaw: number, pitch: number, rate: number) {
    this.yaw = wrapAngle(this.yaw + clamp(wrapAngle(yaw - this.yaw) * 0.25, -rate, rate)); this.pitch = clamp(this.pitch + clamp((pitch - this.pitch) * 0.25, -rate, rate), -1.4, 1.4);
  }
  /** Walks along `along` whichever way it is facing. */
  private command(m: Match, buttons: number, mx: number, my: number, along: number): Command {
    const s = m.players.get(this.id)?.sim; if (s && (mx || my) && !aloft(s) && stepsOff(m.phys.map, s, along - Math.atan2(mx, my))) mx = my = 0; // Not one step further
    const a = wrapAngle(along - this.yaw), c = Math.cos(a), n = Math.sin(a), again = !!s && !s.grounded && !(s.prev & BTN.jump); // Pressed anew in the air it would kick them off the very wall they climb
    return {
      seq: ++this.seq, buttons: buttons | (this.jump && !again ? BTN.jump : 0) | (this.leap ? BTN.pounce : 0),
      mx: mx * c - my * n, my: mx * n + my * c, yaw: this.yaw, pitch: this.pitch, view: m.tickNo,
    };
  }
}
