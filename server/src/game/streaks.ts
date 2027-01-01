import {
  BODY, CAUSE, CRASH, DOG, DT, HEALTH, MOVE, RIDE, ST, STREAK, STUNT, STREAKS, TICK_RATE, VEHICLES, canBoard, clamp, EMP, RIG, UAV, eyePosition, mulberry, streakAt, viewDir,
  type Bolt, type DogRow, type Parked, type Phase, type SimState, type WorldPhysics,
} from "@winkit/shared";
import { Drones } from "./drone";
import { Gunships } from "./gunship";
import { Rigs, type Rig } from "./rigs";
import { sentry, sentrySpot } from "./sentry";
import type { MatchSink } from "./match";
import type { Player } from "./player";
import type { Things } from "./things";
import type { Building } from "./building";
import type { Scenery } from "./scenery";
import { Traffic } from "./traffic";

/** What this needs from the match it belongs to. */
export interface StreakHost {
  readonly scenery: Pick<Scenery, "shaken">; readonly building: Pick<Building, "blast" | "hurt">; readonly things: Pick<Things, "blast" | "struck">;
  readonly players: Map<number, Player>; readonly phys: WorldPhysics; readonly sink: MatchSink; readonly tickNo: number; readonly phase: Phase;
  harm(from: Player, to: Player, cause: number, amount: number, distance?: number): void;
  /** The same person, or two of one team: neither hunts, hurts or gives away the other. */
  friendly(a: number, b: number): boolean;
  /** Everybody still up on somebody's side, without them. */
  mates(p: Player): Player[];
  /** Something goes off on account of `by`, who may be gone. */
  wave(by: number, x: number, y: number, z: number, b: { radius: number; damage: number; cause: number }): void;
}
interface Dog { id: number; owner: number; x: number; y: number; z: number; yaw: number; vy: number; health: number; until: number; prey: number; biteAt: number; thinkAt: number; side: number; trail: { x: number; y: number; z: number }[] }
interface Strike extends Bolt { at: number }

const secs = (s: number) => Math.round(s * TICK_RATE);
const TRAIL = 16, DOG_SEND_EVERY = 4, THINK_EVERY = 8, SKY = 120, FOLLOW = 4, PROBE = 2.2;
/** Vehicles at the start of a match: how many, how far apart, and how many of eight directions must be clear for how far. */
const LOT = { count: 26, apart: 22, room: 9, ways: 5 } as const;
/** What stands on them, over and over. */
const LINE_UP: readonly number[] = [RIDE.suv, RIDE.car, RIDE.truck, RIDE.bike, RIDE.atv, RIDE.suv, RIDE.car, RIDE.bike];
/** Dogs closer together than this nudge each other this far every tick. */
const APART = 1.1, SHOVE = 0.02;
/** The middle of a dog above the ground, and how near one is when its prey hears of it. */
const DOG_MID = 0.45, WARNED = 45;
/** Seconds after getting out in which no vehicle hurts them, and the share of its speed they jump out with. */
const SPARED = 1.2, BAIL = 0.6;
/** Room between the side of a vehicle and whoever steps out of it. */
const DOOR_GAP = 0.45;
interface Moving { x: number; y: number; z: number; vx: number; vz: number }
const DETOURS = [0, 0.6, 1.2, 1.9, 2.6] as const;
const r2 = (n: number) => Math.round(n * 100) / 100;
const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** Kill streak rewards: who has earned what, and everything a reward puts into the world. */
export class Streaks {
  parked: Parked[] = []; dogs: Dog[] = [];
  private strikes: Strike[] = [];
  /** Bolts of a thunderstorm still to be aimed: when, and by whom. */
  private storm: { at: number; by: number }[] = [];
  private rammed = new Map<number, number>();
  private nextId = 1; private hadDogs = false;
  /** Vehicles running into each other, and those nobody drives. */
  readonly traffic: Traffic;
  /** Machines called in: sentries, drones, gunships and UAVs. */
  readonly rigs: Rigs; readonly drones: Drones; private readonly gunships: Gunships; private readonly rnd = mulberry(1);
  constructor(private m: StreakHost) {
    this.traffic = new Traffic(m, this); this.rigs = new Rigs(m, (r) => this.lost(r)); this.drones = new Drones(m, this.rigs); this.gunships = new Gunships(m, this.rigs, this.rnd);
  }
  /** What the end of a machine means for its owner. */
  private lost(r: Rig) { const p = this.m.players.get(r.owner); if (!p) return; if (r.kind === RIG.uav) for (const q of [p, ...this.m.mates(p)]) q.sim.uavT = 0; else if (r.kind === RIG.drone) this.drones.over(p); }

  // ---- Earning and calling in

  /** One more kill without dying. */
  earn(p: Player) {
    if (!p.alive) return; // Struck from beyond the grave
    p.streak++; const i = streakAt(p.streak);
    if (i >= 0) p.earned = [...p.earned, i];
    this.tell(p);
  }
  private tell(p: Player) { this.m.sink.send(p.id, "earned", { list: [...p.earned], streak: p.streak }); }
  /** Death, departure or a fresh start: nothing carries over. The vehicle stays where it was. */
  forget(p: Player) {
    if (p.sim.ride) this.leaveVehicle(p);
    const had = p.streak > 0 || p.earned.length > 0;
    p.streak = 0; p.earned = []; p.juggernaut = false;
    this.dogs = this.dogs.filter((d) => d.owner !== p.id); this.storm = this.storm.filter((s) => s.by !== p.id); this.rigs.forget(p.id);
    if (had) this.tell(p);
  }
  /** Everything off the map. */
  clear() {
    for (const v of this.parked) this.m.sink.send(null, "board", { id: v.id, by: 0 });
    this.parked = []; this.dogs = []; this.strikes = []; this.storm = []; this.rammed.clear(); this.traffic.clear(); this.rigs.clear(); this.gunships.clear();
  }
  /** The oldest reward goes off. One that cannot work here is kept for later. */
  callIn(id: number): boolean {
    const p = this.m.players.get(id);
    if (!p || !p.alive || !p.earned.length || (this.m.phase !== "live" && this.m.phase !== "waiting")) return false;
    const next = p.earned[0]!, problem = p.sim.jamT > 0 ? `Silenced by an EMP for ${Math.ceil(p.sim.jamT)} more seconds` : p.sim.droneT > 0 ? "Bring the drone home first" : this.start(p, next);
    if (problem) { this.m.sink.send(p.id, "notice", { text: problem }); return false; }
    p.earned = p.earned.slice(1); this.tell(p); this.m.sink.send(null, "streak", { by: p.id, streak: next });
    return true;
  }
  /** Returns what is in the way, or an empty string. */
  private start(p: Player, streak: number): string {
    const s = p.sim;
    if (streak === ST.uav) this.scout(p);
    else if (streak === ST.double) s.doubleT = STREAK.doubleTime;
    else if (streak === ST.atv) return this.mount(p, RIDE.atv, s.yaw) ? "" : "No room for an ATV here";
    else if (streak === ST.car) return this.mount(p, RIDE.car, s.yaw) ? "" : "No room for a car here";
    else if (streak === ST.dog) this.release(p, 1);
    else if (streak === ST.pack) this.release(p, DOG.pack);
    else if (streak === ST.juggernaut) this.armour(p);
    else if (streak === ST.storm) for (let i = 0; i < STREAK.stormBolts; i++) this.storm.push({ at: this.m.tickNo + secs(i * STREAK.stormGap), by: p.id });
    else if (streak === ST.sentry) return this.post(p) ? "" : "No room for a sentry gun here";
    else if (streak === ST.drone) return this.drones.launch(p);
    else if (streak === ST.emp) this.pulse(p);
    else if (streak === ST.gunship) { const at = this.looksAt(p); if (!at) return "Look at where the gunship should go"; this.gunships.call(p, at); }
    else if (!this.aimBolt(p)) return "Look at where the lightning should strike";
    return STREAKS[streak] ? "" : "Nothing happened";
  }

  // ---- Machines

  /** An eye in the sky, circling over where it was called. The map stays lit for as long as it is up. */
  private scout(p: Player) {
    const old = this.rigs.of(p.id, RIG.uav), { x, y, z } = p.sim, from = p.id * 2.4; if (old) this.rigs.remove(old); for (const q of [p, ...this.m.mates(p)]) q.sim.uavT = STREAK.uavTime; let turned = 0;
    const place = (a: number) => ({ x: x + Math.cos(a) * UAV.circle, y: y + UAV.height, z: z + Math.sin(a) * UAV.circle, yaw: Math.PI - a });
    const rig: Rig = this.rigs.add({ kind: RIG.uav, owner: p.id, pitch: 0, until: Infinity, ...place(from), step: () => { turned += UAV.turn * DT; Object.assign(rig, place(from + turned)); return p.sim.uavT > 0; } });
  }
  private post(p: Player): boolean {
    const at = sentrySpot(this.m, p); if (!at) return false;
    const old = this.rigs.of(p.id, RIG.sentry); if (old) this.rigs.remove(old); this.rigs.add(sentry(this.m, this.rigs, p, at, this.rnd)); return true;
  }
  /** Knocks out what others have in the air and silences the rest of it. */
  private pulse(by: Player) {
    for (const p of this.m.players.values()) if (p.alive && !this.m.friendly(p.id, by.id)) p.sim.jamT = EMP.time;
    this.storm = this.storm.filter((s) => this.m.friendly(s.by, by.id));
    for (const r of this.rigs.list) if (!this.m.friendly(r.owner, by.id) && r.kind !== RIG.sentry) this.rigs.wreck(r, by.id);
  }
  /** Every explosion passes through here: vehicles are thrown about, dogs and machines hurt. */
  blast(by: number, x: number, y: number, z: number, radius: number, damage: number): void {
    this.traffic.blast(by, x, y, z, radius); const from = this.m.players.get(by); if (!from) return; this.rigs.blast(from, x, y, z, radius, damage);
    for (const d of this.dogs) { const l = Math.hypot(d.x - x, d.y + DOG_MID - y, d.z - z); if (!this.m.friendly(d.owner, by) && l < radius && this.m.phys.clear(x, y, z, d.x, d.y + DOG_MID, d.z)) this.hurtDog(d, from, damage * (1 - l / radius)); }
  }
  private hurtDog(d: Dog, from: Player, amount: number): void {
    d.health -= amount; const dead = d.health <= 0; if (dead) this.dogs = this.dogs.filter((o) => o !== d); this.m.sink.send(from.id, "hit", { region: 1, damage: Math.round(amount), kill: dead, victim: 0 });
  }

  // ---- Juggernaut

  private armour(p: Player) {
    p.body = STREAK.juggernautHealth;
    p.sim.juggT = STREAK.juggernautTime; p.juggernaut = true;
  }
  /** Every tick for a living body: the extra health lasts as long as its clock. */
  sustain(p: Player) {
    if (!p.juggernaut || p.sim.juggT > 0) return;
    p.juggernaut = false; p.body = Math.min(p.body, HEALTH);
  }

  // ---- Vehicles

  private mount(p: Player, kind: number, yaw: number): boolean {
    const s = p.sim, v = VEHICLES[kind]!;
    if (s.ride || !this.m.phys.fits(s.x, s.y, s.z, v.height, v.radius)) return false;
    s.ride = kind; s.wheel = 0; s.rideYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw)); s.skid = 0; s.vx = s.vz = 0; s.flashT = 0; s.crouched = 0; s.mode = 0;
    return true;
  }
  private leaveVehicle(p: Player, by = p.id) {
    const s = p.sim, v = { id: this.nextId++, kind: s.ride, x: r2(s.x), y: r2(s.y), z: r2(s.z), yaw: r2(s.rideYaw) };
    s.ride = RIDE.none; this.parked = [...this.parked, v]; this.m.sink.send(null, "park", v); this.traffic.release(v.id, s, by); s.skid = 0;
  }
  /** Thrown out: what they drove rolls on, and spares them for a moment. */
  abandon(p: Player, by: number): void { this.leaveVehicle(p, by); this.rammed.set(p.id, this.m.tickNo + secs(SPARED)); }
  /** Beside the vehicle, on whichever side has room: left, right, behind, then in front. */
  private stepDown(s: SimState, yaw: number, beside: number, half: number) {
    for (const turn of [Math.PI / 2, -Math.PI / 2, Math.PI, 0]) {
      const gap = Math.sin(turn) ** 2 > 0.5 ? beside : beside + half, x = s.x - Math.sin(yaw + turn) * gap, z = s.z - Math.cos(yaw + turn) * gap;
      if (this.m.phys.fits(x, s.y, z, BODY.standHeight, BODY.radius) && this.m.phys.clear(s.x, s.y + 0.8, s.z, x, s.y + 0.8, z)) { s.x = x; s.z = z; return; }
    }
  }
  /** E gets in and out. Returns whether this press did. */
  useVehicle(p: Player): boolean {
    const s = p.sim;
    if (s.ride) { const kind = s.ride, v = VEHICLES[kind]!, yaw = s.rideYaw; this.abandon(p, p.id); s.vx *= BAIL; s.vz *= BAIL; this.stepDown(s, yaw, v.radius + BODY.radius + DOOR_GAP, CRASH.hull[kind]!.half); return true; }
    const v = this.parked.find((q) => canBoard(s, q) && !this.traffic.busy(q.id)); if (!v) return false;
    const x = s.x, y = s.y, z = s.z; s.x = v.x; s.y = v.y; s.z = v.z;
    if (!this.mount(p, v.kind, v.yaw)) { s.x = x; s.y = y; s.z = z; return false; }
    this.parked = this.parked.filter((q) => q !== v); this.traffic.forget(v.id); this.m.sink.send(null, "board", { id: v.id, by: p.id });
    return true;
  }
  /** Anyone on foot where a moving vehicle is gets hit by it. Drivers have a crash instead: see Traffic. */
  mow(p: Player, kind: number, s: Moving): void {
    const v = VEHICLES[kind], speed = Math.hypot(s.vx, s.vz), t = this.m.tickNo;
    if (!v || speed < RIDE.ramSpeed) return;
    for (const q of this.m.players.values()) {
      if (!q.alive || q.sim.ride || this.m.friendly(q.id, p.id) || t < q.protectedUntil || t < (this.rammed.get(q.id) ?? 0)) continue;
      const dx = q.sim.x - s.x, dz = q.sim.z - s.z;
      if (Math.hypot(dx, dz) > v.bumper || Math.abs(q.sim.y - s.y) > 1.4 || dx * s.vx + dz * s.vz < 0) continue;
      this.rammed.set(q.id, t + secs(RIDE.ramEvery)); this.toss(q.sim, s); this.m.harm(p, q, CAUSE.roadkill, speed * v.ram); if (this.m.phase === "ended") return;
    }
  }

  /** Whoever survives a bumper goes where it was going, by air. */
  private toss(q: SimState, by: Moving) {
    if (q.ride) return; q.vx = by.vx * STUNT.fling; q.vz = by.vz * STUNT.fling; q.vy = STUNT.toss; q.grounded = 0; if (q.mode) q.mode = 0;
  }
  /** Vehicles for anybody, standing in the open all over the map. `rnd` picks where. */
  strew(rnd: () => number) {
    const all = this.m.phys.map.spawns.map((p) => ({ p, k: rnd() })).sort((a, b) => a.k - b.k), at: { x: number; z: number }[] = [];
    for (const { p } of all) {
      if (at.length === LOT.count) return; const kind = LINE_UP[at.length % LINE_UP.length]!, v = VEHICLES[kind]!, y = p.y + 0.05;
      if (at.some((o) => flat(o, p) < LOT.apart) || !this.m.phys.fits(p.x, y, p.z, v.height, v.radius) || !this.roomy(p)) continue;
      const yaw = this.lengthways(p, kind); if (yaw === null) continue;
      const parked = { id: this.nextId++, kind, x: r2(p.x), y: r2(p.y), z: r2(p.z), yaw: r2(yaw) }; at.push(p); this.parked.push(parked); this.m.sink.send(null, "park", parked);
    }
  }
  /** A direction in which neither end stands in a wall, or null. */
  private lengthways(p: { x: number; y: number; z: number; yaw: number }, kind: number): number | null {
    const { half, radius } = CRASH.hull[kind]!, free = (yaw: number): boolean => this.m.phys.rayDistance(p.x, p.y + 0.7, p.z, -Math.sin(yaw), 0, -Math.cos(yaw), half + radius + 1) < 0;
    for (let i = 0; i < 8; i++) { const yaw = p.yaw + (i * Math.PI) / 4; if (free(yaw) && free(yaw + Math.PI)) return Math.atan2(Math.sin(yaw), Math.cos(yaw)); } return null;
  }
  /** Open sky above, and a way to drive off in most directions. */
  private roomy(p: { x: number; y: number; z: number }): boolean {
    const free = (dx: number, dy: number, dz: number, d: number): boolean => this.m.phys.rayDistance(p.x, p.y + 0.7, p.z, dx, dy, dz, d) < 0; let ways = 0;
    for (let i = 0; i < 8; i++) if (free(Math.sin(i * Math.PI / 4), 0, Math.cos(i * Math.PI / 4), LOT.room)) ways++; return ways >= LOT.ways && free(0, 1, 0, 30);
  }

  // ---- Lightning

  /** The first thing somebody's look meets, or null for the sky. */
  private looksAt(p: Player): { x: number; y: number; z: number } | null {
    const e = eyePosition(p.sim), d = viewDir(p.sim.yaw, p.sim.pitch), h = this.m.phys.castShot(e.x, e.y, e.z, d.x, d.y, d.z, STREAK.boltRange); return h && { x: e.x + d.x * h.distance, y: e.y + d.y * h.distance, z: e.z + d.z * h.distance };
  }
  private aimBolt(p: Player): boolean {
    const at = this.looksAt(p); if (!at) return false;
    let near: Player | null = null, best: number = STREAK.boltSnap;
    for (const q of this.m.players.values()) { if (!q.alive || this.m.friendly(q.id, p.id)) continue; const l = flat(q.sim, at); if (l < best) { best = l; near = q; } }
    this.bolt(p.id, near ? near.sim.x : at.x, near ? near.sim.z : at.z);
    return true;
  }
  /** Marks the spot now and strikes shortly after, so whoever sees it can run. It lands on the first thing under the sky. */
  private bolt(by: number, x: number, z: number) {
    const down = this.m.phys.rayDistance(x, SKY, z, 0, -1, 0, SKY * 2), b: Bolt = { x: r2(x), y: r2(down < 0 ? 0 : SKY - down), z: r2(z), by, wait: STREAK.boltDelay };
    this.strikes.push({ ...b, at: this.m.tickNo + secs(STREAK.boltDelay) }); this.m.sink.send(null, "bolt", b);
    for (const q of this.m.players.values()) if (q.alive && !this.m.friendly(q.id, by) && flat(q.sim, b) < STREAK.boltRadius) this.rigs.warn(q, { streak: ST.lightning, x, z });
  }
  private strike(b: Strike) {
    this.hit(b); this.m.things.blast(b.x, b.y + 0.1, b.z, STREAK.boltRadius); this.m.building.blast(b.x, b.y + 0.1, b.z, STREAK.boltRadius, STREAK.boltDamage); // Walls hold until everybody behind them is spared
  }
  private hit(b: Strike) {
    const from = this.m.players.get(b.by); if (!from) return;
    for (const q of [...this.m.players.values()]) {
      if (!q.alive || this.m.tickNo < q.protectedUntil || this.m.friendly(q.id, from.id)) continue;
      const s = q.sim, d = Math.max(0, Math.hypot(s.x - b.x, s.y - b.y, s.z - b.z) - 1);
      if (d > STREAK.boltRadius || !this.m.phys.clear(b.x, b.y + 1, b.z, s.x, s.y + s.eye * s.size, s.z)) continue;
      this.m.harm(from, q, CAUSE.bolt, STREAK.boltDamage + (STREAK.boltEdge - STREAK.boltDamage) * (d / STREAK.boltRadius), flat(from.sim, s));
      if (this.m.phase === "ended") return;
    }
  }
  /** Somebody else out in the open, a different one each time if there are several. */
  private exposed(by: number, turn: number): Player | null {
    const open = [...this.m.players.values()].filter((q) => q.alive && !this.m.friendly(q.id, by) && this.m.phys.rayDistance(q.sim.x, q.sim.y + 2, q.sim.z, 0, 1, 0, SKY) < 0);
    return open.length ? open[turn % open.length]! : null;
  }

  // ---- Dogs

  private release(p: Player, n: number) {
    for (let i = 0; i < n; i++) {
      const s = p.sim, a = s.yaw + (i - (n - 1) / 2) * 0.9, x = s.x - Math.sin(a) * 1.2, z = s.z - Math.cos(a) * 1.2, ok = this.m.phys.fits(x, s.y, z, DOG.height, DOG.radius) && this.m.phys.clear(s.x, s.y + 0.6, s.z, x, s.y + 0.6, z);
      this.dogs.push({ id: this.nextId++, owner: p.id, x: ok ? x : s.x, y: s.y, z: ok ? z : s.z, yaw: a, vy: 0, health: DOG.health, until: this.m.tickNo + secs(DOG.life), prey: 0, biteAt: 0, thinkAt: 0, side: i % 2 ? 1 : -1, trail: [] });
    }
  }
  private prey(d: Dog): Player | null {
    let best: Player | null = null, near: number = DOG.sight;
    for (const q of this.m.players.values()) {
      if (!q.alive || this.m.friendly(q.id, d.owner) || this.m.tickNo < q.protectedUntil) continue;
      const l = flat(q.sim, d) + Math.abs(q.sim.y - d.y) * 3; if (l < near) { near = l; best = q; }
    }
    return best;
  }
  /** Straight at the target if the way is clear, otherwise round whatever is in the way. */
  private think(d: Dog, goal: { x: number; z: number }) {
    const straight = Math.atan2(-(goal.x - d.x), -(goal.z - d.z)), reach = Math.min(PROBE, flat(goal, d));
    const open = (yaw: number) => this.m.phys.rayDistance(d.x, d.y + 0.5, d.z, -Math.sin(yaw), 0, -Math.cos(yaw), reach, true) < 0;
    for (const off of DETOURS) for (const side of off ? [d.side, -d.side] : [d.side]) {
      if (!open(straight + off * side)) continue;
      d.yaw = straight + off * side; d.side = side; d.thinkAt = this.m.tickNo + THINK_EVERY * (off > 1 ? 4 : 1); return;
    }
    d.yaw = straight + Math.PI; d.side = -d.side; d.thinkAt = this.m.tickNo + THINK_EVERY * 4;
  }
  private stepDog(d: Dog, owner: Player) {
    // A pack spreads out instead of standing inside itself
    let sx = 0, sz = 0; for (const o of this.dogs) if (o !== d) { const x = d.x - o.x, z = d.z - o.z, l = Math.hypot(x, z); if (l < APART && Math.abs(o.y - d.y) < 1) { const a = l > 0.01 ? Math.atan2(z, x) : d.id; sx += Math.cos(a) * SHOVE; sz += Math.sin(a) * SHOVE; } }
    const t = this.m.tickNo, prey = this.prey(d), goal = prey ? prey.sim : owner.sim, gap = flat(goal, d), stop = prey ? DOG.reach * 0.7 : FOLLOW;
    if (prey && prey.id !== d.prey && gap < WARNED) { d.prey = prey.id; this.rigs.warn(prey, { streak: ST.dog, x: d.x, z: d.z }); }
    if (t >= d.thinkAt) this.think(d, goal);
    const v = gap > stop ? DOG.speed * DT : 0, w = this.m.phys; d.vy = Math.max(-MOVE.maxFall, d.vy - MOVE.gravity * DT);
    const stick = d.vy > -1; w.move(d, -Math.sin(d.yaw) * v + sx, stick ? 0 : d.vy * DT, -Math.cos(d.yaw) * v + sz, DOG.height, DOG.radius, stick); if (w.grounded) d.vy = 0;
    d.trail.push({ x: d.x, y: d.y, z: d.z }); if (d.trail.length > TRAIL) d.trail.shift();
    if (!prey || t < d.biteAt || gap > DOG.reach || Math.abs(prey.sim.y - d.y) > 1.3) return;
    d.biteAt = t + secs(DOG.biteEvery); this.m.harm(owner, prey, CAUSE.dog, DOG.bite);
  }
  /** Distance to the first dog or machine a shot meets, or -1. It takes the damage. */
  shoot(from: Player, lag: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, fat: number, amount: number): number {
    let hit: Dog | null = null, best = max; const r = DOG.hitRadius + fat;
    for (const d of this.dogs) {
      if (this.m.friendly(d.owner, from.id)) continue;
      const at = d.trail[clamp(d.trail.length - 1 - Math.round(lag), 0, Math.max(0, d.trail.length - 1))] ?? d;
      const x = at.x - ox, y = at.y + DOG_MID - oy, z = at.z - oz, along = x * dx + y * dy + z * dz, off = x * x + y * y + z * z - along * along;
      if (along < 0 || off > r * r) continue;
      const l = Math.max(0, along - Math.sqrt(r * r - off)); if (l < best) { best = l; hit = d; }
    }
    const rig = this.rigs.first(from.id, lag, ox, oy, oz, dx, dy, dz, best, fat);
    if (rig) { this.rigs.hurt(rig.rig, from, amount); return rig.distance; }
    if (!hit) return -1;
    this.hurtDog(hit, from, amount); return best;
  }

  // ---- Clock

  /** Once a tick. Any of this may end the match, and then the rest must not happen. */
  step() {
    const t = this.m.tickNo, over = () => this.m.phase === "ended";
    for (const p of this.m.players.values()) if (p.alive && p.sim.ride) { this.mow(p, p.sim.ride, p.sim); if (over()) return; }
    this.traffic.step(); if (over()) return;
    for (const c of this.storm.filter((q) => q.at <= t)) { const q = this.exposed(c.by, this.storm.length); if (q) this.bolt(c.by, q.sim.x, q.sim.z); }
    this.storm = this.storm.filter((q) => q.at > t);
    const due = this.strikes.filter((b) => b.at <= t); this.strikes = this.strikes.filter((b) => b.at > t);
    for (const b of due) { this.strike(b); if (over()) return; }
    this.gunships.step(); if (over()) return; this.rigs.step(); if (over()) return;
    this.dogs = this.dogs.filter((d) => t < d.until && d.y > -30);
    for (const d of [...this.dogs]) { const owner = this.m.players.get(d.owner); if (owner?.alive) this.stepDog(d, owner); if (over()) return; }
    if (t % DOG_SEND_EVERY === 0 && (this.dogs.length || this.hadDogs)) { this.hadDogs = this.dogs.length > 0; this.m.sink.send(null, "dogs", this.rows()); }
  }
  private rows(): DogRow[] { return this.dogs.map((d) => [d.id, d.owner, r2(d.x), r2(d.y), r2(d.z), r2(Math.atan2(Math.sin(d.yaw), Math.cos(d.yaw)))]); }
}
