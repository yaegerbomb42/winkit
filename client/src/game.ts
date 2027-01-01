import { chaseLength } from "./spectator";
import { boundKey, labelFor } from "./controls";
import { ChatBox } from "./chat";
import { ClassCall } from "./class-call";
import { flung } from "./render/fling";
import { Pings } from "./pings";
import { chassisOf, driving } from "./render/vehicles";
import * as THREE from "three";
import {
  BELL, BTN, CAUSE, PING, inSeat, EMPTY_PURSE, KIT_HEX, VEHICLES, rideFlags, rideOf, DT, FUEL, EV, FL, ITEMS, MODE, NOISE, NOISE_CELL, NOISE_RANGE, POWER, POWER_HEX, POWERS, PROTOCOL_VERSION, RULES, PW, SCOPED, SOUND, RIDE, aloft, DOOR, doorFor, middleOf, nearestOn, solidOf, SURFACE_BODY, SURFACE_NONE, TICK_RATE, VOICE, WEAPONS, WP, WorldPhysics, blastRadius, canOpenCrate, canTakeAxe, canTakeDrop, canTakeItem, clamp, crateName, eyePosition, horizSpeed, isWeaponItem, landingSpot, lerp, lerpAngle, cleanMapId, mapById, type MapId, pelletDirection, rayBody, readSnapshot, smokeBetween, strideLength, shownName, spring, viewDir, zoneMargin, ST, packPerks, tuningOf, gunOf,
  unpackClip, STRETCH, bend, loose, stretch, type MateRow, type Solid, type Crate, type EntitySample, type KillClip, type Purse, type ServerMessages, type SimState, type Snapshot, type Taker, type Vec3, type Zone, type Noise,
} from "@winkit/shared";
import { whyNot } from "./build-bar";
import { BuildMode } from "./build-mode";
import { Built } from "./built";
import { Breather, drawn, settled } from "./breather";
import { Clutter } from "./clutter";
import { AudioSystem, footSurface, impactSound, soundDelay } from "./audio";
import { CHASE, DropShow, rushFov, seated } from "./drop";
import { Energy } from "./energy";
import { afterShot, flashColor, flashSize, isMuffled, reloadCues, shakeOf, spitsFire, throwsBrass, type Cue } from "./gunfire";
import { cutFor } from "./film";
import { Gadgets } from "./gadgets";
import { finishOf } from "./finish";
import { Input, type BuildAct } from "./input";
import { Parade } from "./parade";
import { KillCam } from "./killcam";
import { quip } from "./quips";
import { ordinal } from "./text";
import { Lens } from "./lens";
import { Holdover } from "./holdover";
import { named } from "./nametag";
import { isMate, mateColor } from "./team-look";
import { Net, type Handlers, type MatchState, type PlayerRow } from "./net";
import { portal } from "./portal";
import { Predictor } from "./predict";
import { LEVEL, climb, viewDrop } from "./steps";
import { RemoteWorld } from "./remote";
import { Hero } from "./render/hero";
import { LobbyStage } from "./render/lobby";
import { View } from "./render/view";
import type { Soldier } from "./render/soldier";
import { Rewards } from "./rewards";
import { SeasonState } from "./progress";
import { lookOf } from "./season";
import { isTouch, settings } from "./settings";
import { CallIns } from "./callins";
import { StreakBoard } from "./streaks";
import type { UI } from "./ui";
import { Voice } from "./voice";
/** Less motion asked for, in the system's own settings. */
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How loud the things heard most are, 0 to 1. Your own feet stay well under everybody else's: those are the ones worth hearing. */
const LOUD = { ownCrouch: 0.03, ownWalk: 0.08, ownSprint: 0.13, walk: 0.5, sprint: 0.68, siren: 0.09, nuke: 0.2, nukeFar: 0.07, blast: 0.75, falling: 0.34 } as const;
/** Seconds before it lands that a warhead is heard, how far that carries, and how high above its target the sound comes from. */
const WHISTLE = { before: 6, range: 620, height: 60 } as const;
/** Metres between footfalls. Sound, camera and weapon all step to this. */
const stepLength = (s: { crouched: number; sprint: number; size: number; flashT: number }) => (s.crouched ? 1.5 : s.flashT > 0 ? 2.8 : s.sprint ? 2.5 : 1.85) * s.size ** 0.8;
/** Sideways speed (m/s) at which tyres throw up dust. */
/** Before the bridge, with its towers behind whoever stands there. */
const BRIDGE_HEAD = { x: -58, z: 0, yaw: Math.PI / 2 };
const SKID = 2;
/** How far soft soles are heard, next to others. */
const QUIET = tuningOf(packPerks([0, 0, 1])).steps;
/** Seen from outside: sitting on something, or falling. */
/** Metres around a falling body that the camera leaves room for, and around the eyes in the cabin, before anything is cut away. */
const BODY_ROOM = 2.2, CABIN_ROOM = 0.16;
const falling = (s: SimState) => aloft(s) && s.mode !== MODE.seat, outside = (s: SimState) => s.ride > 0 || falling(s) || s.droneT > 0;
/** Size of other people's muzzle flashes, next to the rifle's. */

/** Milliseconds from a death to the film of it, and seconds of film before a press can end it. */
const REPLAY_AFTER = 1100, SKIP_AFTER = 0.35;

/** Glues input, prediction, remote players, rendering, sound and HUD into one frame. */
/** Seconds a film or the walk of the winner may jump between two pictures. */
const MOST_FILM_STEP = 2;
export class Game {
  readonly phys = new WorldPhysics(mapById("meridian")).fork(); private built = new Built(this.phys);
  private clutter = new Clutter(this.phys, { view: () => this.view.things, unmark: (s) => this.unmark(s), knock: (wood, at, heavy) => this.audio.at(wood ? "hit_wood" : "thunk", at, 0.35 + heavy * 0.5, 32, 1.15 - heavy * 0.35 + Math.random() * 0.1) });
  readonly building = new BuildMode(this.phys, this.built, { ask: (p) => this.net.send("build", p), refused: (why) => { this.ui.notice(whyNot(why)); this.audio.play("dry", 0.5); } });
  get map() { return this.phys.map; }
  readonly audio = new AudioSystem(() => this.phys);
  readonly input: Input; readonly view: View; readonly net: Net; readonly predict: Predictor; readonly remote = new RemoteWorld(); readonly killcam: KillCam; readonly parade: Parade; readonly voice: Voice; readonly streaks: StreakBoard; readonly drop: DropShow; readonly calls: CallIns; readonly classCall: ClassCall; readonly gadgets: Gadgets; readonly chat: ChatBox;
  readonly rewards = new Rewards(); readonly season = new SeasonState(); readonly energy = new Energy(this.audio, this.rewards); readonly lobby: LobbyStage; private readonly hero: Hero; private readonly breather = new Breather(); private punch = 0;
  state: MatchState | null = null;
  me = 0; health = 100; /** What of it is a Shield. */ shield = 0; alive = false; protectedT = 0;
  private acc = 0; private last = performance.now(); private menuT = 0; private climb = LEVEL; private landDip = 0; private landV = 0; private stride = 0; private strides = new Map<number, { d: number; x: number; z: number; g: boolean; fell?: boolean }>();
  private shake = 0; private flashK = 0; zone: Zone | null = null; private warned = new Set<string>(); private geigerAt = 0; private pings = new Map<number, number>(); private early: { id: number; power: number; at: number }[] = []; private voices = new Map<number, Vec3 & { at: number }>(); private deathAt = 0; private deathPos = new THREE.Vector3(); private killer = 0;
  private queued: (() => void) | null = null; /** How I died, until the film of it starts. */ private replay: { clip: KillClip; at: number } | null = null; private skipReady = false; private lastSnapshot = 0; private snaps = 0; private countdownBeep = -1; spectating = false; private watch = 0; private ended = false; private seenPhase = "";
  fps = 0; /** Milliseconds from the last press to the simulation answering it. */ answered = 0;

  constructor(canvas: HTMLCanvasElement, private ui: UI) {
    this.view = new View(canvas); this.lobby = new LobbyStage(this.view.scene, this.view.quality); this.hero = new Hero(this.view.scene, this.view.quality); this.input = new Input(canvas); this.predict = new Predictor(this.phys); this.killcam = new KillCam(this.view, this.phys, this.audio); this.parade = new Parade(this.view, this.phys, this.audio); this.audio.volume = settings.volume;
    this.input.onGesture = () => this.audio.unlock(); this.input.onLook = (dx, dy) => this.view.vm?.look(dx, dy);
    this.drop = new DropShow(this.view, this.audio); this.streaks = new StreakBoard(this.view, this.audio, ui); this.input.onStreak = () => { if (this.alive && this.streaks.list.length) this.net.send("streak", {}); };
    this.calls = new CallIns({ view: this.view, audio: this.audio, phys: () => this.phys, me: () => this.me, friend: (id) => this.friend(id), look: () => this.input, body: () => this.predict.cur, explosion: (p, r) => this.explosion(p, r), alert: (t, near) => ui.alert(t, near), notice: (t) => ui.notice(t) });
    this.classCall = new ClassCall(() => { this.ui.streakReady("Your class", "class"); this.audio.play("streakReady", 0.6); }); this.input.onBuy = () => { if (this.alive && this.state?.teams) this.net.send("buyBack", {}); }; this.input.onClass = () => { if (!this.alive) return; if (this.input.usingPad && !this.classCall.ready) this.input.onBuy(); else this.net.send("callClass", {}); };
    this.gadgets = new Gadgets({ scene: this.view.scene, pbr: this.view.quality.pbr, audio: this.audio, phys: () => this.phys, me: () => this.me, ask: (act) => this.net.send("lethal", { act }), look: this.input, explosion: (p, r) => this.explosion(p, r), notice: (t) => ui.notice(t) });
    this.chat = new ChatBox({ send: (text, team) => this.net.send("chat", { text, team }), team: () => !!this.state?.teams, me: () => this.me, muted: (id) => this.voice.muted.has(id), typing: () => this.input.letGo(), on: () => settings.chat }, document.body);
    this.input.onChat = () => { if (this.net.connected) this.chat.open(); }; this.input.onLethal = (act) => this.lethal(act);
    this.input.onInspect = () => this.view.vm?.inspect(); this.input.onPing = () => this.point();
    this.input.onBuild = (act, i) => this.onBuild(act, i);
    this.input.onWatch = (dir) => this.cycleWatch(dir);
    this.net = new Net(this.handlers());
    this.voice = new Voice(() => this.audio.context, () => this.audio.voices, { voice: (on) => this.net.send("voice", { on }), rtc: (to, data) => this.net.send("rtc", { to, data }) });
  }
  /** Throw a camera, or look through the one that is up. */
  private lethal(act: "throw" | "look"): void { if (!this.alive || !this.predict.active || outside(this.predict.cur)) return; if (act === "throw") this.gadgets.throwOne(); else this.gadgets.toggle(); }
  /** Not seeing with one's own eyes: from behind a vehicle, or through a camera. */
  private away(s: SimState): boolean { return outside(s) || this.gadgets.looking; }
  get row(): PlayerRow | undefined { return this.state?.players.get(String(this.me)); }
  private rowOf(id: number) { return this.state?.players.get(String(id)); }
  private nameOf(id: number, otherwise: string) { const p = this.rowOf(id); return p ? shownName(p) : otherwise; }
  /** How each of my team is doing. */ readonly mates = new Map<number, MateRow>(); private sides = 0;
  /** Whether somebody is on my side. */
  friend(id: number): boolean { return !!this.state?.teams && isMate(this.state.players, this.me, id); }
  /** Whether anybody of my team is still up, me aside. */
  get teamUp(): boolean { if (!this.state?.teams) return false; for (const p of this.state.players.values()) if (p.alive && this.friend(p.id)) return true; return false; }
  get phase() { return this.state?.phase ?? "waiting"; }
  /** Seconds left in the current phase. */
  get clock() { return this.state?.phaseEnd ? Math.max(0, (this.state.phaseEnd - this.remote.serverTick(performance.now())) / TICK_RATE) : 0; }

  /** Whole seconds until the fight starts, for menus: the gathering and the countdown are one wait to whoever sits through it. 0 when nobody is counting. */
  get startsIn(): number { return !this.state?.phaseEnd ? 0 : this.phase === "waiting" ? Math.ceil(this.clock) + RULES.countdown : this.phase === "countdown" ? Math.ceil(this.clock) : 0; }

  /** Seconds since the first warhead's clock started. */
  get zoneTime() { return this.zone ? (this.remote.serverTick(performance.now()) - this.zone.start) / TICK_RATE : 0; }
  /** Out of a battle royale, or never in it: looking over other people's shoulders. */
  get watchingOthers() { return this.spectating || (!this.alive && this.phase === "live" && performance.now() - this.deathAt > 2600); }

  /** Dead or only watching while others still fight. */
  get outOfIt(): boolean { return this.phase === "live" && !this.alive && !this.state?.practice; }

  // ---- Session

  begin(spectating = false) { this.resetSession(); this.spectating = spectating; this.input.active = true; this.ui.enterMatch(); }
  private resetSession() {
    this.watch = this.killer = 0; this.spectating = false;
    this.season.latest = null; this.mates.clear(); this.sides = 0;
    this.state = null; this.me = 0; this.alive = false; this.ended = false; this.seenPhase = ""; this.replay = null; this.killcam.stop(); this.parade.drop(); this.queued = null; this.predict.resetSession(); this.remote.reset(); this.view.clearPeople(); this.lobby.clear(); this.view.effects.reset(); this.strides.clear(); this.callouts.clear(); this.early = []; this.voices.clear(); this.flashK = this.shake = 0; this.setZone(null); this.built.clear(); this.clutter.lay(); this.building.reset(); this.view.loose.clear(); this.view.crates.clear(); this.view.drums.reset(); this.view.setSky(0); this.streaks.reset(); this.calls.reset(); this.classCall.reset(); this.gadgets.reset(); this.view.smoke.set([]); this.chat.stop(); this.drop.reset(); this.voice.leave(); this.pings.clear(); this.deathAt = 0;
  }
  /** The maps as they were built: each is needed again and again. */
  private worlds = new Map<MapId, WorldPhysics>([["meridian", this.phys.shared]]); private road: Promise<void> = Promise.resolve();
  /** Goes to the map a match is on, one trip after another. */
  private travel(to: string): Promise<void> {
    const id = cleanMapId(to); return (this.road = this.road.catch(() => {}).then(async () => {
      if (this.map.id === id) return; if (!this.worlds.has(id)) this.ui.notice(`Getting ${mapById(id).name} ready…`); const world = this.worlds.get(id) ?? new WorldPhysics(mapById(id)); this.worlds.set(id, world);
      await this.view.travel(world.map, world); this.phys.travel(world); this.settle();
    }));
  }
  /** What is laid out after the map. */
  private settle(): void { this.lobby.stage = this.map.stage; this.view.loose.setMap(this.map, []); this.clutter.lay(); this.strides.clear(); }
  leave() { this.net.leave(); this.input.active = false; this.input.unlock(); this.resetSession(); this.ui.showMenu(); }

  private handlers(): Handlers {
    const h: Handlers = {
      snapshot: (b) => this.onSnapshot(readSnapshot(b)),
      arrive: (map) => this.travel(map),
      state: (s) => { this.state = s; this.onState(s); this.ui.roster(); },
      welcome: (m) => { if (m.build !== PROTOCOL_VERSION) { this.leave(); this.ui.showMenu(m.build < PROTOCOL_VERSION ? "The match server is running an older version of the game and needs an update." : portal.outdated); return; } this.me = m.id; this.spectating = m.id === 0; this.voice.me = this.view.loose.me = this.drop.me = m.id; this.drop.set(m.flight, m.id); void this.voice.apply(); this.built.set(m.pieces); this.clutter.lay(m.strays); this.building.welcome(m.rules, m.full); this.view.loose.setGone(m.gone); this.view.drums.reset(m.burnt); this.view.loose.adopt(m.axes); this.view.loose.setDrops(m.drops ?? []); this.view.crates.set(m.crates); this.streaks.welcome(m.parked, m.earned); this.setZone(m.zone); this.gadgets.reset(m.cams); this.view.smoke.set(m.smoke); this.chat.start(m.chat); this.ui.roster(); },
      purse: (m) => { this.purse = m; }, back: (m) => this.cameBack(m),
      squad: (m) => { this.mates.clear(); for (const r of m) this.mates.set(r.id, r); },
      spawn: (m) => { this.gadgets.leave(false); this.predict.reset(); this.building.reset(); this.input.yaw = m.yaw; this.input.pitch = 0; this.input.reset(); this.view.vm.spawned(); this.climb = LEVEL; this.killer = 0; this.skipReplay(); },
      hit: (m) => { if (this.phase === "live") this.energy.hit(m, performance.now()); this.ui.hitmarker(m.region === 0, m.kill); this.audio.play(m.region === 0 ? "markHead" : "mark", m.region === 0 ? 0.75 : 0.6, 0.98 + Math.random() * 0.04 + Math.min(0.25, m.damage / 500)); this.view.actors.get(m.victim)?.soldier.hit(); const t = this.remote.tracks.get(m.victim)?.out, p = t && this.view.project(t.x, t.y + t.eye * t.size * (m.region === 0 ? 1.05 : 0.8), t.z); if (p) this.ui.damage(m.victim, p.x, p.y, m.damage, m.region === 0, m.kill); },
      hurt: (m) => { if (!m.from) { this.audio.play("hurt", 0.35); this.ui.scorch(m.damage); return; } this.ui.damageFrom(Math.atan2(-(m.x - this.predict.cur.x), -(m.z - this.predict.cur.z)), m.damage, () => this.input.yaw); this.audio.play("hurt", clamp(m.damage / 40, 0.4, 1)); },
      kill: (m) => this.onKill(m),
      replay: (packed) => { const clip = unpackClip(packed); if (KillCam.shows(clip)) this.replay = { clip, at: performance.now() + REPLAY_AFTER }; },
      power: (m) => { if (m.id !== this.me) this.othersPower(m.id, m.power); },
      fly: (m) => { if (m.owner === this.me && this.view.loose.name(m.id, m.weapon)) return; const a = this.replaying ? undefined : this.view.actors.get(m.owner), from = a?.soldier.root.visible ? a.soldier.muzzle : null; a?.soldier.fire(); this.view.loose.fly(m, from); const [sound, rate] = flightSound(m.weapon); this.audio.at(sound, m, 0.8, gunOf(m.weapon, m.fit).sound * (m.mega ? 2.5 : 1), rate); },
      land: (m) => {
        const gun = gunOf(m.weapon, this.view.loose.fitOf(m.id)), load = gun.blast; if (gun.smoke) { this.view.loose.land(m.id, m, { x: m.nx, y: m.ny, z: m.nz }, true, null); return; } if (load) { this.view.loose.land(m.id, m, { x: m.nx, y: m.ny, z: m.nz }, true, null); if (m.surface !== SURFACE_NONE) this.explosion(m, load.radius); return; }
        const body = m.surface === SURFACE_BODY, n = { x: m.nx, y: m.ny, z: m.nz }; this.view.loose.land(m.id, m, n, body, m.rest); this.view.effects.impact(m, m.nx, m.ny, m.nz, m.surface, true); if (body) { this.audio.at("flesh", m, 0.9, 45); this.audio.at("axeHit", m, 0.35, 30); } else if (m.surface !== SURFACE_NONE) this.audio.at(m.rest ? "axeHit" : "arrowHit", m, 0.7, 34, 0.94 + Math.random() * 0.12);
      },
      axe: (m) => { this.view.loose.collect(m.id); if (m.by === this.me) { this.audio.play("pickup", 0.8, 1 + Math.random() * 0.1); this.ui.pickup("Tomahawk", "axe"); } },
      item: (m) => { const it = this.view.loose.setItem(m.i, m.on); if (!it || m.on || !m.by) return; if (m.by === this.me) { this.feelPickup(it.kind); } else this.audio.at(isWeaponItem(it.kind) ? "pickup" : it.kind, it, 0.6, 22); },
      drop: (m) => this.view.loose.addDrop(m),
      take: (m) => { const d = this.view.loose.takeDrop(m.id); if (d && m.by === this.me) this.feelPickup(WEAPONS[d.weapon]!.id); },
      crate: (m) => this.crateDropped(m),
      crateOpen: (m) => this.crateOpened(m.id, m.by),
      fuel: (m) => { const p = this.view.drums.set(m.i, m.on); if (p && !m.on) this.explosion({ x: p.x, y: p.y + FUEL.h, z: p.z }, FUEL.radius); },
      bell: () => { const b = this.map.bell; if (b) { this.audio.at("bell", b, 1, BELL.heard); this.startle(b, 70); } },
      zone: (m) => this.setZone(m),
      rtc: (m) => void this.voice.signal(m.from, m.data),
      end: (m) => this.onEnd(m),
      notice: (m) => this.ui.notice(m.text),
      earned: (m) => this.streaks.earned(m),
      streak: (m) => { const mine = m.by === this.me, at = mine ? this.predict.cur : this.remote.tracks.get(m.by)?.out ?? null; this.streaks.called(this.nameOf(m.by, "Someone"), mine, m.streak, at); if (m.streak === ST.emp) this.calls.pulse(mine || this.friend(m.by), at); },
      rigs: (m) => this.calls.set(m, performance.now()),
      wreck: (m) => this.calls.wreck(m),
      danger: (m) => this.calls.danger(m),
      shell: (m) => this.calls.shell(m, performance.now()), kit: (m) => this.classCall.tell(m),
      ping: (m) => { if (this.voice.muted.has(m.from) || !this.friend(m.from)) return; this.callouts.add(m, performance.now()); this.audio.play("ui", 0.5, m.kind === PING.enemy ? 0.8 : 1.25); },
      chat: (m) => { if (this.chat.add(m) && m.id !== this.me) this.audio.play("ui", 0.35, 1.3); },
      lethal: (m) => { this.gadgets.pocket = m; },
      cam: (m) => this.gadgets.put(m),
      camGone: (m) => this.gadgets.gone(m),
      smoke: (m) => { this.view.smoke.add(m); this.audio.at("slide", m, 0.4, 24, 0.6); },
      poison: (m) => this.gadgets.sicken(m.seconds),
      dogs: (m) => this.streaks.setDogs(m),
      bolt: (m) => this.streaks.bolt(m, performance.now()),
      park: (m) => this.streaks.park(m),
      roll: (m) => this.streaks.roll(m),
      crash: (m) => this.streaks.crash(m, this.view.camera.position),
      board: (m) => { this.streaks.board(m.id); if (m.by === this.me) this.audio.play("bolt", 0.6, 0.7); },
      flight: (m) => { this.drop.set(m, this.me); const c = this.drop.course; if (c) { this.input.yaw = c.yaw + Math.PI; this.input.pitch = LOOK_DOWN; } },
      crater: (m) => { this.shake = Math.max(this.shake, this.drop.crater(m, this.me, lookOf(this.rowOf(m.id)).crater)); },
      progress: (m) => { for (const name of this.season.got(m)) this.ui.notice(`Unlocked: ${name}`); this.ui.progress(); },
      piece: (m) => { this.built.put(m); this.building.arrived(m); const p = this.built.at(m[0]); if (p) this.audio.at("hit_wood", { ...middleOf(p), y: p.h / 100 + 1 }, 0.9, 38, 0.72 + Math.random() * 0.1); },
      things: (m) => this.clutter.moved(m, performance.now()),
      gone: (m) => this.torn(m),
      door: (m) => this.swung(m.id, m.door, m.kicked),
      crack: (m) => { this.built.crack(m); const p = this.built.at(m[0]); if (p) this.audio.at("hit_wood", { ...middleOf(p), y: p.h / 100 + 1 }, 0.9, 38, 0.6); },
      charges: (m) => this.building.charges(m.full),
      refused: (m) => this.building.refused(m.why),
      dropped: () => this.ui.connection("Connection lost. Reconnecting…"),
      restored: () => { this.ui.connection(""); this.voice.reset(); this.voice.me = this.me; this.predict.reset(); this.remote.reset(); },
      left: (reason) => { this.input.active = false; this.input.unlock(); this.resetSession(); this.ui.connection(""); this.ui.showMenu(reason); },
    };
    return h;
  }
  private onState(s: MatchState) {
    this.view.setSky(s.sky);
    if (s.phase === this.seenPhase) return;
    const was = this.seenPhase; this.seenPhase = s.phase;
    if (s.phase === "countdown" || (s.phase === "waiting" && was === "ended")) { this.season.latest = null; this.replay = null; this.killcam.stop(); this.parade.drop(); this.queued = null; this.ended = false; this.view.clearPeople(); this.lobby.clear(); this.view.effects.reset(); this.countdownBeep = -1; this.setZone(null); this.view.loose.clear(); this.view.crates.clear(); this.streaks.reset(); this.calls.reset(); this.gadgets.reset(); this.view.smoke.set([]); this.drop.reset(); this.pings.clear(); this.deathAt = 0; this.ui.hideEnd(); }
    if (s.phase === "countdown") { this.sides = 0; this.rewards.reset(); this.energy.reset(); if (s.champion && s.champion === this.me) this.ui.notice("You won the last one, so you wear the crown. Everybody can see it."); }
    if (s.phase === "live") { this.audio.play("go", 0.8); this.audio.say("fight"); this.ui.banner("Pick your moment", "Winkit", 2.2); }
    this.ui.phase(s.phase);
  }
  private onSnapshot(s: Snapshot) {
    const now = performance.now();
    this.snaps++; this.lastSnapshot = now; this.remote.push(s, now);
    if (this.ended) return;
    if (!this.replaying) this.hear(s.noises, now);
    if (this.alive && !s.alive) this.deathAt = now;
    this.alive = s.alive; this.health = s.health; this.shield = s.shield; this.protectedT = s.protectedT;
    const frozen = this.phase === "countdown" && !!this.state && this.remote.serverTick(now) + (this.predict.rtt / 1000) * TICK_RATE < this.state.phaseEnd;
    this.predict.env.frozen = frozen; this.predict.reconcile(s, now);
    if (this.replaying) return; // The film has the stage: its people do not fire live shots
    let from: Vec3 | null = null, last = 0; for (const shot of s.shots) { this.remoteShot(shot.id, shot, shot.surface, shot.nx, shot.ny, shot.nz, shot.chain ? from : null, shot.id === last); from = shot; last = shot.id; }
  }

  // ---- Events

  private onKill(m: ServerMessages["kill"]) {
    const row = this.rowOf(m.killer), live = this.phase === "live"; this.ui.killfeed(row, this.rowOf(m.victim), m, m.killer === this.me || m.victim === this.me);
    const won = m.killer ? this.rewards.kill(m, this.me, performance.now(), this.phase === "live", this.state) : null, from = this.remote.tracks.get(m.killer)?.out ?? (m.killer === this.me ? this.predict.cur : null), t = this.remote.tracks.get(m.victim), dx = from && t ? t.out.x - from.x : 0, dz = from && t ? t.out.z - from.z : 1, l = Math.hypot(dx, dz) || 1;
    if (won) {
      const tier = won.medals.reduce((q, w) => Math.max(q, w.tier), 0); this.ui.elimination(this.nameOf(m.victim, ""), m, won.xp, won.medals, won.chain); this.punch = 1 + tier * 0.6; this.shake = Math.max(this.shake, 0.25 + tier * 0.2);
      this.audio.reward(won.chain, tier, m.region === 0); if (won.line) this.audio.say(won.line, 0.12);
      if (live) this.energy.kill(m, tier, won.xp, t ? this.view.project(t.out.x, t.out.y + 1.2 * t.out.size, t.out.z) : null, performance.now());
      if (t) { const at = { x: t.out.x, y: t.out.y + 1.2 * t.out.size, z: t.out.z }; this.view.effects.killBurst(at, dx / l, dz / l, tier, m.region === 0); this.view.effects.finish(at, dx / l, dz / l, finishOf(m, won.chain, tier, calm)); }
    }
    if (live && m.sides !== this.sides) { if (m.sides === 2) this.audio.say("final", 0.8); this.ui.left(m.sides, !!this.state?.teams); this.sides = m.sides; }
    if (m.victim === this.me) { this.energy.died(); this.gadgets.leave(false); this.alive = false; this.deathAt = performance.now(); if (this.calls.flying(this.predict.cur)) eyePosition(this.predict.cur, this.deathPos); else this.deathPos.copy(this.view.camera.position); this.killer = m.killer; this.watch = m.killer || this.watch; this.predict.reset(); this.ui.died(this.nameOf(m.killer, ""), m, live); return; }
    if (t && !this.replaying) { const hit = m.weapon === CAUSE.roadkill ? this.bumper(m.killer) : null; this.view.kill(m.victim, t.out, dx, dz, hit && flung(hit.vx, hit.vz)); if (hit) this.audio.at("thunk", t.out, 1, 60, 0.7); if (!won) this.view.effects.killBurst({ x: t.out.x, y: t.out.y + 1.2 * t.out.size, z: t.out.z }, dx / l, dz / l, 0, false); }
    this.remote.forget(m.victim); this.strides.delete(m.victim);
  }
  /** How fast whoever ran somebody over was going: mine is known, others' is taken from where they face. */
  private bumper(id: number): { vx: number; vz: number } { if (id === this.me) return this.predict.cur; const e = this.remote.tracks.get(id)?.out, v = VEHICLES[RIDE.car]!.top * 0.6; return e ? { vx: -Math.sin(e.yaw) * v, vz: -Math.cos(e.yaw) * v } : { vx: 0, vz: 0 }; }
  /** What is heard of people the server does not place: steps, landings and voices behind walls. */
  private hear(noises: Noise[], now: number) {
    for (const n of noises) {
      if (n.kind === NOISE.voice) this.voices.set(n.id, { x: n.x, y: n.y, z: n.z, at: now });
      else if (n.kind === NOISE.land) this.audio.at("land", n, 0.6, 20);
      else this.footstep({ x: n.x, y: n.y + NOISE_CELL / 2, z: n.z }, n.kind === NOISE.sprint ? LOUD.sprint : LOUD.walk, NOISE_RANGE[n.kind] ?? SOUND.footstep, NOISE_CELL + 0.5);
    }
    // Powers of somebody out of sight: the word of it can come just before they do.
    const early = this.early; this.early = []; for (const p of early) if (now - p.at < 300) { if (this.remote.tracks.has(p.id)) this.othersPower(p.id, p.power); else this.early.push(p); }
  }
  /** Where a voice comes from: the person if known, else roughly there. */
  private speaker(id: number, now: number): (Vec3 & { alive: true }) | null {
    const t = this.remote.tracks.get(id)?.out, v = this.voices.get(id); if (v && now - v.at < 400) return { x: v.x, y: v.y + 1.5, z: v.z, alive: true };
    return t ? { x: t.x, y: t.y + t.eye * t.size, z: t.z, alive: true } : null;
  }
  private othersPower(id: number, a: number) {
    const t = this.remote.tracks.get(id)?.out; if (!t) { this.early.push({ id, power: a, at: performance.now() }); return; } const at = { x: t.x, y: t.y + 1.3, z: t.z };
    this.audio.at(POWERS[a]!.id, at, 1.1, a === PW.pounce ? 34 : 40); if (a === PW.pounce) this.view.effects.slam(t, 1); this.pings.set(id, performance.now() + 2500);
  }

  // ---- Power crates, and things that go off

  private crateDropped(c: Crate): void {
    this.view.crates.add(c); if (this.phase !== "live") return; const p = this.view.camera.position;
    if (c.owner && c.owner !== this.me) return; // Somebody else's class: the beam and the map show it
    const ours = !!c.team && c.team === this.row?.team;
    this.audio.play("streakReady", 0.4); this.ui.alert(`${c.owner ? "Your class" : c.team ? (ours ? "Your team's respawn kit" : "An enemy respawn kit") : `${crateName(c)} crate`} falling, ${compass(c.x - p.x, c.z - p.z)}, ${Math.round(Math.hypot(c.x - p.x, c.z - p.z))} m`, false);
  }
  private crateOpened(id: number, by: number): void {
    const c = this.view.crates.remove(id); if (!c || !by) return; const color = c.team ? KIT_HEX : POWER_HEX[c.power] ?? 0xffffff; this.view.effects.burst(c, color);
    if (by !== this.me) { this.audio.at("crate", c, 0.8, 45); this.pings.set(by, performance.now() + 2500); return; }
    if (c.team) { this.audio.play("crate", 0.8); this.punch = 1; return; } // Who is back is told on its own
    if (c.owner) { this.audio.play("crate", 0.8); this.ui.pickup("Your class", "crate"); this.punch = 1; return; }
    this.audio.play("crate", 0.8); if (this.phase === "live") this.energy.crate(); this.ui.pickup(`${crateName(c)}, press ${POWERS[c.power]?.key ?? ""}`, "crate"); this.punch = 1;
  }
  /** A respawn kit was opened. */
  private cameBack(m: ServerMessages["back"]): void {
    const names = m.ids.map((id) => this.nameOf(id, "Somebody")), mine = this.row?.team === m.team; this.ui.backFeed(names, mine); if (!mine) return;
    this.audio.play("streakReady", 0.8, 1.25); if (m.ids.includes(this.me)) this.ui.banner(`${this.nameOf(m.by, "Your team")} brought you back`, "You are back in", 2.6); else this.ui.banner("Your team is stronger again", `${names.join(" and ")} ${names.length > 1 ? "are" : "is"} back`, 2.2);
  }
  /** Crows get up when something bangs near them. */
  private startle(p: Vec3, reach?: number): void { for (const f of this.view.birds.scare(p.x, p.z, performance.now(), reach)) this.audio.at("wings", f, 0.5, 45); }
  /** Seen, heard and, up close, felt. */
  private explosion(p: Vec3, radius: number): void {
    const c = this.view.camera.position, d = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z); this.startle(p, 80); this.view.effects.blast(p, radius); this.audio.at("blast", p, LOUD.blast, 190, 0.94 + Math.random() * 0.12);
    if (d < radius * 2.5) this.audio.deafen(1 - d / (radius * 2.5)); if (d < radius * 4) this.shake = Math.max(this.shake, 0.75 * (1 - d / (radius * 4)));
  }

  // ---- Building

  /** On foot and free to move, as the server asks for too. */
  private get canBuild(): boolean { const s = this.predict.cur; return this.alive && this.predict.active && !s.ride && s.droneT <= 0 && !aloft(s) && s.mode !== MODE.seat && (this.phase === "live" || this.phase === "waiting"); }
  private onBuild(act: BuildAct, i = 0): void {
    if (act === "toggle") { this.input.building = !this.input.building && this.canBuild; this.audio.play("pickup", 0.4, this.input.building ? 1.2 : 0.9); }
    else if (act === "turn") this.building.turn(); else if (act === "pick") this.building.pick(i); else this.building.step(act === "next" ? 1 : -1);
  }
  /** The piece in hand, and everything that stands. Runs once the camera is where it will be for this frame. */
  private build(now: number): void {
    const on = this.input.building && this.canBuild; if (!on) { this.input.building = false; this.building.stop(); }
    else this.building.update({ now, tick: this.remote.serverTick(now), sim: this.predict.cur, yaw: this.input.yaw, pitch: this.input.pitch, press: this.input.takePlacing() });
    this.view.built.show(this.building.ghost); this.showBuilt();
  }
  /** Pictures without a builder: films, planes, the lobby and the menus. Nothing is in hand there, and what stands is what stands now. */
  private handsFree(): void { this.input.building = false; this.building.stop(); this.view.built.show(null); this.showBuilt(); }
  private showBuilt(): void { if (this.view.built.sync(this.built.version, () => this.built.rows(), performance.now())) this.view.renderer.shadowMap.needsUpdate = true; }
  /** A door opens, shuts or flies open. */
  private swung(id: number, door: number, kicked: boolean): void {
    const old = this.built.solids(id).slice(-1).map(solidOf), p = this.built.door(id, door); if (!p) return; this.unmark(old); if (kicked) this.view.built.doors.fling(id);
    const { x, z } = middleOf(p), at = { x, y: p.h / 100 + 1.1, z }; this.audio.at(kicked ? "doorKick" : door === DOOR.shut ? "doorShut" : "doorOpen", at, kicked ? 1.2 : 0.8, kicked ? 55 : 28, 0.95 + Math.random() * 0.1);
    if (kicked) this.view.effects.dust(x, at.y, z, 5, 0.4);
  }
  /** No bullet holes left in the air where something was. */
  private unmark(solids: readonly Solid[]): void { this.view.effects.unmark((p) => solids.some((s) => { const q = nearestOn(s, p.x, p.y, p.z); return Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < HOLE_DEPTH; })); }
  /** Pieces came down: dust, a crash, and no bullet holes left in the air. */
  private torn(ids: readonly number[]): void {
    const places = ids.flatMap((id) => this.built.at(id) ?? []), solids = ids.flatMap((id) => this.built.solids(id).map(solidOf)); this.built.gone(ids);
    this.unmark(solids);
    for (const p of places.slice(0, MOST_DUST)) { const { x, z } = middleOf(p); for (const y of [0.4, 1.6]) this.view.effects.dust(x, p.h / 100 + y, z, 5, 0.5); }
    const first = places[0]; if (first) this.audio.at("crash", { ...middleOf(first), y: first.h / 100 + 1 }, places.length > 1 ? 0.8 : 0.5, 60, 1.3);
  }

  // ---- Battle royale: warheads

  private setZone(z: Zone | null) { this.zone = z; this.view.setZone(z); this.warned.clear(); this.ui.zone(z); }
  private doomsday(now: number, dt: number) {
    const z = this.zone; if (!z || this.phase !== "live") { this.flashK = Math.max(0, this.flashK - dt * 0.6); return; } const t = this.zoneTime, c = this.view.camera.position; this.view.blasts.update(t);
    z.blasts.forEach((b, i) => {
      const d = Math.hypot(b.x - c.x, b.z - c.z), once = (k: string, at: number) => t >= at && !this.warned.has(k + i) && (this.warned.add(k + i), t - at < 1.5);
      if (once("w", b.at - 10)) { this.audio.play("siren", LOUD.siren); this.audio.say("warhead", 0.5); this.ui.alert(`Warhead inbound, ${compass(b.x - c.x, b.z - c.z)}, ${Math.round(d)} m`, d < 90); }
      if (once("f", b.at - WHISTLE.before)) this.audio.at("falling", { x: b.x, y: WHISTLE.height, z: b.z }, LOUD.falling, WHISTLE.range);
      // The light is there at once; the ground shivers; the shock and its sound take their time over the distance
      if (once("b", b.at)) { if (this.alive) this.energy.survivedBlast(); this.flashK = clamp(0.42 - d / 520, 0.08, 0.38); this.shake = Math.max(this.shake, 0.12); this.audio.play("nuke", clamp(LOUD.nuke - d / 1400, LOUD.nukeFar, LOUD.nuke), 1, soundDelay(d)); this.audio.say("detonation", 0.7); }
      if (once("s", b.at + soundDelay(d))) { this.shake = Math.max(this.shake, clamp(0.72 - d / 280, 0.12, 0.72)); this.audio.deafen(0.8 - d / 200); }
    });
    const m = zoneMargin(z, t, c.x, c.z); if (m < 28 && this.alive && now > this.geigerAt) { this.geigerAt = now + (m < 0 ? 380 : 500 + m * 40); this.audio.play("geiger", m < 0 ? 0.32 : 0.16); }
    this.fallout += ((m < 0 ? 1 : 0) - this.fallout) * (1 - Math.exp(-5 * dt)); this.flashK = Math.max(0, this.flashK - dt * 0.85);
  }
  private fallout = 0;
  private lens = new Lens();
  /** No eyes of your own to look through: the lens clears. */ private dim(dt: number): void { this.lens.update(dt, null); this.view.gain = this.lens.gain; }
  private remoteShot(id: number, end: Vec3, surface: number, nx: number, ny: number, nz: number, bounced: Vec3 | null, more: boolean) {
    const a = this.view.actors.get(id), t = this.remote.tracks.get(id); if (!t) return; const w = t.out.weapon, fit = t.out.fit ?? 0, hushed = isMuffled(w, fit), pellet = more && !!WEAPONS[w]?.pellets, mega = (t.out.flags & FL.mega) !== 0;
    const m = bounced ? new THREE.Vector3(bounced.x, bounced.y, bounced.z) : a?.soldier.root.visible ? a.soldier.muzzle.clone() : new THREE.Vector3(t.out.x, t.out.y + (t.out.eye - 0.1) * t.out.size, t.out.z), dx = end.x - m.x, dy = end.y - m.y, dz = end.z - m.z, l = Math.hypot(dx, dy, dz) || 1;
      if (!bounced && !pellet) { a?.soldier.fire(); if (spitsFire(w)) this.view.effects.muzzle(m, dx / l, dy / l, dz / l, false, flashSize(w, fit) * (mega ? 1.8 : 1), flashColor(w)); this.audio.gunshot(m, w, mega, fit); if (spitsFire(w) && !hushed) { this.startle(m); this.pings.set(id, performance.now() + 1800); } } if (w !== WP.knife) this.view.effects.tracer(m, end, mega, w === WP.rail || w === WP.coil);
    this.view.effects.impact(end, nx, ny, nz, surface, Math.hypot(end.x - this.view.camera.position.x, end.z - this.view.camera.position.z) < 25, mega);
    if (surface < SURFACE_BODY) { if (!pellet || Math.random() < 0.25) this.audio.at(impactSound(surface), end, w === WP.minigun || pellet ? 0.35 : 0.6, 26, 0.9 + Math.random() * 0.2); if (mega || (surface === 5 && Math.random() < 0.25)) this.audio.at("ricochet", end, 0.5, 30, mega ? 0.8 : 1); }
    // Near miss: the supersonic crack passes close to the head
    const c = this.view.camera.position, k = clamp(((c.x - m.x) * dx + (c.y - m.y) * dy + (c.z - m.z) * dz) / (l * l), 0, 1), p = { x: m.x + dx * k, y: m.y + dy * k, z: m.z + dz * k };
    if (!pellet && l > 6 && k > 0.1 && Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) < 2.6) { this.audio.at("crack", p, 1.2, 12); this.lens.underFire(); }
  }
  private onEnd(m: ServerMessages["end"]) {
    this.skipReplay(); this.ended = true; this.alive = false; const row = this.row, won = m.team ? m.team === row?.team : m.winner === this.me && m.winner !== 0, place = row?.place ?? 0;
    const title = m.team && won ? "Your team wins" : m.winner ? `${this.nameOf(m.winner, "Unknown")}${m.team ? "'s team" : ""} wins` : "Draw";
    this.input.unlock(); this.ui.banner(this.spectating ? "" : won ? "Victory" : m.winner ? "Defeat" : "Time", m.reason === "last" && !won && place ? `${title}. ${m.team ? "Your team" : "You"} came ${ordinal(place)}` : title, 2.4); if (!this.spectating) { this.rewards.bank(won, { place, final: m.reason === "last" && m.clip?.killer === this.me }); this.audio.play(won ? "victory" : "defeat", 0.9); this.audio.say(won ? "win" : "lose", 0.5); if (won) { this.ui.confetti(); portal.won(); } }
    const board = () => { if (this.ended) this.ui.showEnd(title, m.awards); };
    const clip = m.clip && unpackClip(m.clip), walk = (): void => this.walkOut(m, won, board);
    if (!clip || !KillCam.shows(clip)) { setTimeout(() => { if (this.ended) walk(); }, 2400); return; }
    this.queued = () => { this.ui.close(); this.killcam.play(clip, () => { this.ui.letterbox(null); if (this.ended) walk(); }); this.ui.letterbox({ title: clip.reason === "winning" ? "Winning kill" : "Best kill", killer: clip.killerName, victim: clip.victimName, detail: this.killcam.caption }); };
    setTimeout(() => { const q = this.queued; this.queued = null; if (this.ended) q?.(); }, 2300);
  }

  /** The winner parades wherever they are, in front of everybody who stayed. */
  private walkOut(m: ServerMessages["end"], won: boolean, then: () => void): void {
    const w = this.rowOf(m.winner), r = this.rewards.summary; if (!m.stage.length || !w) { then(); return; }
    this.parade.play({ stage: m.stage, dress: (s, id) => this.dressUp(s, id), pose: (id) => lookOf(this.rowOf(id)).pose, calm }, () => { this.ui.victory(null); then(); });
    this.ui.victory({ title: m.team ? "Winning team" : won ? "Victory" : "Winner", name: shownName(w), facts: [`${w.kills} ${w.kills === 1 ? "kill" : "kills"}`, ...(w.wins ? [`${w.wins} ${w.wins === 1 ? "win" : "wins"}`] : [])], mine: won, lines: this.spectating ? [] : r.lines, medals: this.spectating ? [] : r.medals, skip: isTouch ? "Tap to skip" : "Space to skip" });
    this.audio.play("crowd", won ? 0.8 : 0.5); if (won) this.ui.confetti();
  }

  // ---- My own death, filmed. Only for whoever is out: a full screen film would get a living killer killed.

  /** The film of my own death is on. */
  get replaying(): boolean { return this.killcam.playing && !this.ended; }
  /** Ends that film, or keeps it from starting. */
  skipReplay(): void { this.replay = null; if (this.replaying) this.killcam.stop(); }
  /** A press asks for the end of it. Presses meant for the fight a moment ago do not count. */
  pressSkip(): void { if (this.replaying && this.killcam.seconds > SKIP_AFTER) this.skipReplay(); }
  private startReplay(now: number): void {
    const r = this.replay; if (!r || now < r.at) return; this.replay = null;
    if (this.alive || this.ended || this.phase !== "live" || !this.input.captured) return;
    this.skipReady = false; this.view.vm.setSkin(lookOf(this.rowOf(r.clip.killer)).skin); this.killcam.play(r.clip, () => this.ui.letterbox(null), cutFor(r.clip));
    const skip = isTouch ? "Tap to skip" : this.input.usingPad ? "A to skip" : "Space to skip";
    this.ui.letterbox({ title: quip(r.clip), killer: r.clip.killerName, victim: "you", detail: `${this.killcam.caption} · ${skip}` });
  }
  /** One frame of a film, mine or the one at the end. */
  private drawFilm(dt: number, now: number, clock: number): void {
    const jump = this.input.sample(dt).buttons & BTN.jump; if (!jump) this.skipReady = true; else if (this.skipReady) this.pressSkip();
    this.dim(dt); this.killcam.update(dt, clock); this.talk(now); this.handsFree(); const h = this.killcam.hands; this.view.render(dt, this.phys, h?.sim ?? null, h?.ads ?? 0, 0); this.ui.overlay(0, 0, null); this.ui.scope(h?.scoped ?? false); this.ui.prompt(""); this.ui.hud(this, 0);
  }

  private drawParade(dt: number, now: number, clock: number): void {
    this.input.sample(dt); this.dim(dt); this.parade.update(dt, clock); this.talk(now); this.handsFree(); this.view.render(dt, this.phys, null, 0, 0); this.ui.overlay(0, 0, null); this.ui.scope(false); this.ui.prompt(""); this.ui.lobbyHud(true);
  }

  // ---- Own shots: everything the shooter sees and hears happens on the tick the trigger is pulled

  private ownShot() {
    const o = this.predict.out, s = this.predict.cur, g = gunOf(s.weapon, s.fit), mega = s.megaT > 0, fx = this.view.effects, vm = this.view.vm, cam = this.view.camera, third = this.away(s);
    const m = third ? new THREE.Vector3(o.ox, o.oy, o.oz) : vm.point("muzzle", new THREE.Vector3(), cam);
    if (!third) vm.fire(); else this.view.actors.get(this.me)?.soldier.fire(); this.jolt = Math.random() < 0.5 ? -1 : 1; this.audio.ownShot(s.weapon, mega, s.fit); if (spitsFire(s.weapon) && !isMuffled(s.weapon, s.fit)) this.startle(s);
    this.shake = Math.max(this.shake, shakeOf(s.weapon)); this.workCue = afterShot(s.weapon);
    if (g.flight) { const v = g.flight.speed; this.view.loose.fly({ id: 0, owner: this.me, weapon: s.weapon, fit: s.fit, x: o.ox, y: o.oy, z: o.oz, vx: o.dx * v, vy: o.dy * v, vz: o.dz * v, mega, bounces: mega ? POWER.bounces : 0 }, m); if (s.weapon === WP.launcher) fx.muzzle(m, o.dx, o.dy, o.dz, !third, 0.6); return; }
    if (spitsFire(s.weapon)) fx.muzzle(m, o.dx, o.dy, o.dz, !third, flashSize(s.weapon, s.fit) * (mega ? 1.8 : 1), flashColor(s.weapon));
    if (!third && throwsBrass(s.weapon)) { fx.brass(vm.point("eject", new THREE.Vector3(), cam), Math.cos(this.input.yaw), -Math.sin(this.input.yaw), s.y); const under = this.phys.castShot(s.x, s.y + 0.3, s.z, 0, -1, 0, 0.8); if (under) this.audio.casing(under.material); }
    if (!g.pellets) { this.ownRay(m, o.dx, o.dy, o.dz, mega, true); return; }
    const d = { x: 0, y: 0, z: 0 }; for (let i = 0; i < g.pellets.count; i++) { pelletDirection(o, s.shots, i, g.pellets, d); this.ownRay(m, d.x, d.y, d.z, mega, i % 4 === 0); }
  }
  /** One bullet, or one pellet, out of the barrel at `m`: what it draws and where it lands. */
  private ownRay(m: Vec3, dx: number, dy: number, dz: number, mega: boolean, heard: boolean): void {
    const s = this.predict.cur, g = gunOf(s.weapon, s.fit), fx = this.view.effects; let { ox, oy, oz } = this.predict.out, gone = 0, from: Vec3 = m;
    const way = { dx, dy, dz }, turn = (by: typeof bend | typeof loose): void => { Object.assign(way, { dx, dy, dz }); by(g, way, STRETCH); ({ dx, dy, dz } = way); }; turn(loose);
    for (let leg = 0; ; ) {
      const ahead = stretch(g, g.range - gone), w = this.phys.castShot(ox, oy, oz, dx, dy, dz, ahead), wall = w ? { ...w } : null; let dist = wall?.distance ?? ahead, body = false;
      for (const [id, t] of this.remote.tracks) { if (!t.shown || this.friend(id)) continue;
        const h = rayBody(rideOf(t.out.flags) ? inSeat({ ...t.out }) : t.out, ox, oy, oz, dx, dy, dz, dist, mega ? POWER.megaRadius : 0); if (h) { dist = h.distance; body = true; } }
      const end = { x: ox + dx * dist, y: oy + dy * dist, z: oz + dz * dist }; if (!wall && !body && gone + dist < g.range - 1e-6) { gone += dist; ox = end.x; oy = end.y; oz = end.z; turn(bend); continue; } if (s.weapon !== WP.knife) fx.tracer(from, end, mega, s.weapon === WP.rail || s.weapon === WP.coil); fx.impact(end, wall?.nx ?? 0, wall?.ny ?? 0, wall?.nz ?? 0, body ? SURFACE_BODY : wall ? wall.material : SURFACE_NONE, dist < 25, mega);
      if (!heard) { /* Its neighbours speak for it */ } else if (body) this.audio.at("flesh", end, 0.7, 60); else if (wall) { this.audio.at(impactSound(wall.material), end, s.weapon === WP.minigun ? 0.4 : 0.7, 34); if (mega) this.audio.at("ricochet", end, 0.6, 60, 0.8); }
      if (body || !wall || !mega || leg++ >= POWER.bounces) return;
      gone += dist; const k = 2 * (dx * wall.nx + dy * wall.ny + dz * wall.nz); dx -= k * wall.nx; dy -= k * wall.ny; dz -= k * wall.nz; ox = end.x + wall.nx * 0.02; oy = end.y + wall.ny * 0.02; oz = end.z + wall.nz * 0.02; from = end;
    }
  }
  private ownEvents() {
    const ev = this.predict.out.ev, s = this.predict.cur; if (!ev) return;
    if (ev & EV.fire) this.ownShot();
    if (ev & EV.empty) this.audio.play("dry", 0.7);
    if (ev & EV.reload) this.reloadCue = reloadCues(s);
    if (ev & EV.jump) { this.landV -= 0.16; this.view.vm.land(3); this.audio.play("jump", 0.4); }
    if (ev & (EV.bail | EV.chute | EV.crash)) { const hit = this.drop.events(ev, s, this.predict.out.landSpeed); this.shake = Math.max(this.shake, hit); if (ev & EV.crash) { this.landV -= 0.9; this.view.vm.land(16); this.punch = 1.2; return; } }
    if (ev & EV.thud) { this.audio.play("thunk", 0.9, 0.8); this.audio.play("land", 0.8, 0.7); this.shake = Math.max(this.shake, 0.7); this.view.effects.sparks({ x: s.x, y: s.y + 0.5, z: s.z }, s.vx, s.vz, 18); }
    if (ev & EV.land) { const v = this.predict.out.landSpeed; if (v > 13) { this.shake = Math.max(this.shake, 0.4); this.view.effects.slam(s, 1); } this.landV -= clamp(v * 0.05, 0, 0.5); this.view.vm.land(v); this.audio.play("land", clamp(v / 12, 0.15, 0.8)); if (v > 7) this.view.effects.dust(s.x, s.y, s.z, 4); }
    if (ev & EV.slide) { this.audio.play("slide", 0.6); this.view.effects.dust(s.x, s.y, s.z, 8, 0.28); this.fovKick += 4; const under = this.phys.castShot(s.x, s.y + 0.3, s.z, 0, -1, 0, 0.8); if (under && footSurface(under.material) !== "step_dirt") this.view.effects.sparks(s, s.vx, s.vz, 14); }
    if (ev & EV.mantle) this.audio.play("mantle", 0.6);
    if (ev & EV.kick) { this.audio.play("mantle", 0.8, 1.2); this.view.effects.dust(s.x - s.kickX * 0.35, s.y + 0.5, s.z - s.kickZ * 0.35, 6); this.fovKick += 2; }
    if (ev & EV.pounce) { this.audio.play("pounce", 1.05); this.view.effects.slam(s, 0.7); this.view.effects.burst(s, POWER_HEX[PW.pounce]!); this.fovKick += 8; this.landV -= 0.5; this.punch = 1.1; this.ui.used(PW.pounce); }
    if (ev & EV.flash) { this.audio.play("flash", 1); this.view.effects.burst(s, POWER_HEX[PW.flash]!); this.fovKick += 10; this.punch = 0.9; this.ui.used(PW.flash); }
    if (ev & EV.mega) { this.audio.play("mega", 1); this.view.effects.burst(s, POWER_HEX[PW.mega]!); this.punch = 1; this.ui.used(PW.mega); }
    if (ev & EV.shield) { this.audio.play("shield", 0.9); this.view.effects.burst(s, POWER_HEX[PW.shield]!); this.punch = 0.8; this.ui.used(PW.shield); }
    if (ev & EV.swap) { this.audio.play("pickup", 0.55, 1.15); this.view.vm.spawned(); }
  }
  /** Sounds of the reload under way, and of working the gun after the last shot. */
  private reloadCue: Cue[] = []; private workCue: Cue | null = null;

  // ---- Frame

  /** Done once the first picture is on the screen: until then a slow machine would show buttons that do not answer. */
  async start(): Promise<void> {
    this.settle(); this.menuHero(0); await settled(this.fence()); this.last = performance.now(); const loop = () => { requestAnimationFrame(loop); this.frame(); }; requestAnimationFrame(loop);
  }
  private fence(): () => boolean { return drawn(this.view.renderer.getContext() as WebGL2RenderingContext); }

  /** What a games portal around us wants to know. */
  private tellPortal(): void { const s = this.state; portal.playing(this.phase === "live" && !this.ended && (this.alive || aloft(this.predict.cur)) && this.input.captured); portal.room(s?.code ?? null, !!s && !s.practice && this.phase === "waiting"); }
  private frame() {
    this.tellPortal();
    const now = performance.now(), raw = now - this.last, dt = Math.min(0.25, raw / 1000); this.last = now;
    this.view.things?.update(dt, this.net.connected && this.alive && this.predict.active ? this.predict.cur : null, this.view.camera.position); this.fps += (1000 / Math.max(1, raw) - this.fps) * 0.06; this.view.adapt(raw);
    this.input.watching = this.net.connected && this.canSwitchWatch;
    if (!this.net.connected) { this.input.sample(dt); const s = this.breather.next(raw); if (s !== null) { this.menuHero(s); this.breather.drew(this.fence()); } return; } this.hero.clear();
    this.startReplay(now); const clock = Math.min(MOST_FILM_STEP, raw / 1000); if (this.killcam.playing) { this.drawFilm(dt, now, clock); return; } if (this.parade.playing) { this.drawParade(dt, now, clock); return; }

    // Simulation: fixed 60 Hz, however fast or slow frames arrive
    this.acc += dt; this.remote.update(now, dt);
    while (this.acc >= DT) { this.acc -= DT; this.tick(now); }
    // A trigger pull, jump or slide does not wait for the clock: borrow the next tick now and pay it back on the
    // following one. The average rate is unchanged, and positions stay continuous because `a` goes negative.
    if (this.input.urgent && this.acc >= 0) { this.acc -= DT; this.tick(now); }
    this.predict.relax(dt);
    const a = this.acc / DT, b = Math.max(0, a);
    this.talk(now); this.audio.chatter(now);
    if (this.lobbyShowing()) { this.dim(dt); this.drawLobby(dt, now); return; }
    if (this.lobby.active) this.lobby.clear();
    if (this.drop.boarding(this.state, this.me, this.clock, dt)) { this.drawBoarding(dt, now); return; }
    this.ui.lobbyHud(false);
    const self = this.alive && this.predict.active; this.drop.update(dt, this.remote.viewTick, self ? this.predict.cur : null, self ? this.drawnAt(a) : null, self ? { right: lerp(this.predict.prev.fx, this.predict.cur.fx, a), fore: lerp(this.predict.prev.fz, this.predict.cur.fz, a) } : null); this.aimLanding(dt, self);
    this.people(dt, now, a); this.view.chutes.update(dt); this.streaks.update(now, dt, this.view.camera.position); this.calls.update(now, dt); this.gadgets.update(dt); this.shake = Math.max(this.shake, this.streaks.takeShake()); this.camera(dt, a, b, now); this.build(now); this.doomsday(now, dt);
    this.view.crates.update(this.remote.serverTick(now), now, (c) => { this.audio.at("land", c, 1, 70, 0.7); this.view.effects.slam(c, 1.4); }); this.classCall.draw(this.remote.serverTick(now), self && this.phase === "live" && !aloft(this.predict.cur), this.input.usingPad); const hint = this.useHint();
    this.view.loose.update(dt, now, this.view.camera.position, this.phys, (f, len, dx, dy, dz) => { if (f.owner !== this.me) return false; for (const [id, t] of this.remote.tracks) if (t.shown && !this.friend(id) && rayBody(t.out, f.x, f.y, f.z, dx, dy, dz, len, gunOf(f.weapon, f.fit).flight!.radius + (f.mega ? POWER.megaRadius : 0))) return true; return false; });
    const eye = this.view.camera.position; this.view.smoke.update(dt, this.remote.serverTick(now), now, eye, this.view.loose.puffs()); this.ui.fumes(this.view.smoke.around(eye), this.alive ? this.gadgets.sick : 0); this.gadgets.draw(self && !outside(this.predict.cur));
    const s = this.predict.cur, show = this.alive && this.predict.active, ads = show ? lerp(this.predict.prev.ads, s.ads, b) : 0;
    this.lens.update(dt, show && !this.away(s) ? this.view.lightHere() : null); this.view.gain = this.lens.gain;
    this.view.render(dt, this.phys, show && !this.away(s) && !this.input.building ? s : null, ads * ads * (3 - 2 * ads), 0);
    this.ui.overlay(Math.max(this.flashK, this.streaks.flash), this.fallout, show ? s : null); const glass = show && SCOPED.has(s.weapon) && ads > 0.8; this.ui.scope(glass); this.holdover.show(glass ? gunOf(s.weapon, s.fit) : null, this.view.camera.fov); this.ui.prompt(hint); this.energy.update(now, dt, this.alive && this.phase === "live"); this.ui.hud(this, ads);
    this.beep();
  }
  private beep(): void { if (this.phase !== "countdown") return; const c = Math.ceil(this.clock); if (c !== this.countdownBeep && c <= 3 && c > 0) this.audio.play("beep", 0.8); this.countdownBeep = c; }
  /** The countdown of a real match: everybody runs for the planes. */
  private drawBoarding(dt: number, now: number): void {
    const c = this.view.camera; this.dim(dt); this.audio.listener(c.position, c.rotation.y, c.rotation.x); this.audio.surroundings(0, 100, now);
    this.handsFree(); this.view.render(dt, this.phys, null, 0, 0); this.ui.overlay(0, 0, null); this.ui.scope(false); this.ui.lobbyHud(false); this.ui.prompt(""); this.energy.update(now, dt, false); this.ui.hud(this, 0); this.beep();
  }
  /** Where I am drawn: between two ticks, with what a correction left over. */
  /** The ring where I come down. */
  private aimLanding(dt: number, self: boolean): void { const s = this.predict.cur, { mx, my } = this.push, sin = Math.sin(this.input.yaw), cos = Math.cos(this.input.yaw), d = this.drop.flight && self && falling(s) ? landingSpot(s, cos * mx - sin * my, -sin * mx - cos * my, this.phys) : null; this.view.target.show(d, this.view.camera.position, dt); }
  private push = { mx: 0, my: 0 };
  private drawnAt(a: number): Vec3 { const s = this.predict.cur, p = this.predict.prev, e = this.predict.error; return { x: lerp(p.x, s.x, a) + e.x, y: lerp(p.y, s.y, a) + e.y, z: lerp(p.z, s.z, a) + e.z }; }
  /** The trigger was down in the last tick. */ private lastFire = false;
  private tick(now: number) {
    const pressed = this.input.urgent, raw = this.input.sample(DT), i = this.gadgets.looking ? STILL : raw; if (this.gadgets.looking && raw.buttons & BTN.fire && !this.lastFire) this.gadgets.blow(); this.lastFire = (raw.buttons & BTN.fire) !== 0; this.push = i; if (pressed) this.answered = performance.now() - pressed; if (!this.me || this.ended) return;
    const away = this.predict.cur.droneT > 0;
    this.net.command(this.predict.step(i, this.gadgets.body.yaw, this.gadgets.body.pitch, this.remote.viewTick, now));
    if (!this.predict.active) return;
    this.calls.fly(this.predict.last, this.predict.cur); if (away && this.predict.cur.droneT <= 0) { this.input.yaw = this.predict.cur.yaw; this.input.pitch = this.predict.cur.pitch; } // Back in the body, looking where it looks
    this.ownEvents(); const s = this.predict.cur, p = this.predict.prev;
    this.climb = climb(this.climb, p, s);
    const loaded = s.reloadDur - s.reload, due = this.reloadCue.filter((c) => s.reload > 0 && loaded >= c.at); for (const c of due) this.audio.play(c.sound, c.gain, c.rate);
    if (due.length || s.reload <= 0) this.reloadCue = s.reload > 0 ? this.reloadCue.filter((c) => !due.includes(c)) : [];
    const work = this.workCue; if (work && s.sinceShot >= work.at) { this.audio.play(work.sound, work.gain, work.rate); this.workCue = null; }
    if (s.grounded && s.mode === MODE.seat) { this.stride += horizSpeed(s) * DT; if (this.stride > stepLength(s)) { this.stride = 0; this.steps++; this.audio.play("step_metal", s.sprint ? 0.5 : 0.32, 0.9 + Math.random() * 0.2); } }
    if (s.grounded && s.mode === MODE.walk && !s.ride) { this.stride += Math.hypot(s.x - p.x, s.z - p.z); if (this.stride > stepLength(s)) { this.stride = 0; this.steps++; this.footstep(s, s.crouched ? LOUD.ownCrouch : s.sprint ? LOUD.ownSprint : LOUD.ownWalk, null); } }
    if (s.flashT > 0) this.view.effects.streak(s, s.vx, s.vz); if (s.spin > 0 && p.spin <= 0) this.audio.play("spin", 0.4);
  }
  private footstep(p: Vec3, gain: number, range: number | null, reach = 0.8) {
    const g = this.phys.castShot(p.x, p.y + 0.3, p.z, 0, -1, 0, reach), n = footSurface(g ? g.material : 3), rate = 0.92 + Math.random() * 0.16;
    if (range === null) this.audio.play(n, gain, rate); else this.audio.at(n, p, gain, range, rate);
  }

  /** Waiting, mouse free: standing lineup instead of first person. Warm-up still uses the match camera. */
  lobbyShowing() { return this.phase === "waiting" && !this.input.captured && !this.ended && !this.killcam.playing && !this.parade.playing; }
  private drawLobby(dt: number, now: number) {
    if (this.lobby.active === false) this.view.clearPeople();
    if (this.state) this.lobby.sync(this.state, this.me, this.state.host);
    this.lobby.update(dt); this.lobby.camera(this.view.camera, now / 1000, settings.motion);
    this.view.camera.updateMatrixWorld(); this.audio.listener(this.view.camera.position, this.view.camera.rotation.y, this.view.camera.rotation.x);
    this.handsFree(); this.view.render(dt, this.phys, null, 0, 0); this.ui.overlay(0, 0, null); this.ui.scope(false); this.ui.lobbyHud(true); this.ui.lobbyClock(this); this.ui.lobbyLabels(this);
  }
  /** What a player earned, on their body. */
  private dressUp(s: Soldier, id: number): void { const row = this.rowOf(id); s.setSkin(lookOf(row).skin); s.setCrown(id !== 0 && id === this.state?.champion, row?.wins); }
  private people(dt: number, now: number, a01: number) {
    for (const id of [...this.view.actors.keys()]) if (id !== this.me && !this.remote.tracks.has(id)) { this.view.removeActor(id); this.strides.delete(id); }
    if (this.alive && this.predict.active && this.away(this.predict.cur)) {
      const s = this.predict.cur, p = this.predict.prev, a = this.view.actor(this.me, s.weapon), { x, y, z } = this.drawnAt(a01); if (s.mode === MODE.dive && Math.random() < -s.vy * dt * 0.5) this.view.effects.vapour(s, s.vy, lookOf(this.row).trail);
      if (s.ride) { const v = this.view.machines.ride(this.me, s.ride, x, y, z, s.yaw, dt, p.ride === s.ride ? lerpAngle(p.rideYaw, s.rideYaw, a01) : s.rideYaw, { turbo: s.sprint === 2, grounded: !!s.grounded }); if (s.prev & BTN.crouch) this.streaks.honk(this.me, s, true, now);
        if (s.sprint === 2) this.shake = Math.max(this.shake, 0.12);
      this.streaks.engine(this.me, s.ride, s, v, true, now); if (s.grounded && Math.abs(s.vx * Math.cos(s.rideYaw) - s.vz * Math.sin(s.rideYaw)) > SKID && Math.random() < dt * 40) this.view.effects.dust(s.x + Math.sin(s.rideYaw) * 1.3, s.y, s.z + Math.cos(s.rideYaw) * 1.3, 2, 0.45); }
      a.soldier.root.visible = true; this.dressUp(a.soldier, this.me); const drawn = (e: EntitySample): EntitySample => (s.ride ? driving(e, s.ride, this.view.machines.headingOf(this.me) ?? s.rideYaw) : e); a.soldier.update(drawn({ id: this.me, flags: (s.grounded ? FL.grounded : 0) | (s.shieldT > 0 ? FL.shield : 0) | (s.flashT > 0 ? FL.flash : 0) | (s.megaT > 0 ? FL.mega : 0) | (s.crouched ? FL.crouch : 0) | rideFlags(s.ride) | (s.ride && s.ads > 0.5 ? FL.ads : 0) | (s.juggT > 0 ? FL.juggernaut : 0) | (s.mode === MODE.dive ? FL.dive : s.mode === MODE.chute ? FL.dive | FL.chute : 0), x, y, z, yaw: s.droneT > 0 ? s.yaw : this.gadgets.body.yaw, pitch: s.droneT > 0 ? s.pitch : this.gadgets.body.pitch, eye: s.eye, size: s.size, weapon: s.weapon }), dt); if (s.ride) this.view.machines.carry(this.me, a.soldier.root);
      if (s.mode === MODE.chute) this.view.chutes.carry(this.me, { x, y, z, yaw: this.gadgets.body.yaw, size: s.size });
    } else if (this.view.actors.has(this.me)) this.view.removeActor(this.me);
    for (const [id, t] of this.remote.tracks) {
      if (!t.shown || id === this.me) continue;
      const a = this.view.actor(id, t.out.weapon), at = this.drop.mate(t.out, FL.dive, dt), e = at ?? t.out, s = a.soldier, visible = !!at && (this.drop.inside || this.view.cull(a, e, this.phys, now));
      s.root.visible = visible; if (visible) { this.dressUp(s, id); const sits = rideOf(e.flags); s.update(sits ? driving(e, sits, this.view.machines.headingOf(id) ?? e.head ?? e.yaw) : e, dt, this.drop.carried(t.out, FL.dive), this.phys); if (this.ended && id === this.state?.champion) s.strike(lookOf(this.rowOf(id)).pose, now / 1000);
        this.tells(e, dt); } const kind = rideOf(e.flags);
      if (kind) { this.streaks.engine(id, kind, e, this.view.machines.ride(id, kind, e.x, e.y, e.z, e.yaw, dt, e.head ?? null, { turbo: (e.flags & FL.sprint) !== 0, grounded: (e.flags & FL.grounded) !== 0 }), false, now); this.view.machines.carry(id, s.root); if (e.flags & FL.horn) this.streaks.honk(id, e, false, now); continue; }
      if (e.flags & FL.chute && at) this.view.chutes.carry(id, e);
      if (e.y > SKY) { this.strides.delete(id); if (visible && e.flags & FL.dive && !(e.flags & FL.chute) && Math.random() < dt * 5) this.view.effects.vapour(e, -30, lookOf(this.rowOf(id)).trail); continue; }
      let k = this.strides.get(id); if (!k) this.strides.set(id, (k = { d: 0, x: e.x, z: e.z, g: true }));
      if (e.flags & FL.flash && visible) this.view.effects.streak(e, 0, 0);
      const g = (e.flags & FL.grounded) !== 0, crouch = e.eye < 1.3, sprint = (e.flags & FL.sprint) !== 0; k.d += Math.min(1, Math.hypot(e.x - k.x, e.z - k.z)); k.x = e.x; k.z = e.z;
      if (g && !k.g && !k.fell) { this.audio.at("land", e, 0.6, 20); } k.g = g; k.fell = (e.flags & FL.dive) !== 0;
      if (g && !(e.flags & FL.slide) && k.d > strideLength({ crouched: crouch, sprint, size: e.size })) { k.d = 0; this.footstep({ x: e.x, y: e.y, z: e.z }, sprint ? LOUD.sprint : LOUD.walk, (crouch ? SOUND.crouchStep : sprint ? SOUND.sprintStep : SOUND.footstep) * (e.flags & FL.quiet ? QUIET : 1)); }
    }
  }
  /** What gives somebody away: light off a scope pointed at you, and dust from under a slide. */
  private tells(e: EntitySample, dt: number): void {
    if (e.flags & FL.slide && Math.random() < dt * 26) this.view.effects.dust(e.x, e.y, e.z, 1);
    if (!(e.flags & FL.ads) || (e.weapon !== WP.marksman && !SCOPED.has(e.weapon))) return;
    const c = this.view.camera.position, x = e.x, y = e.y + e.eye * e.size, z = e.z, d = Math.hypot(c.x - x, c.y - y, c.z - z); if (d < GLINT.from) return;
    const v = viewDir(e.yaw, e.pitch), on = ((c.x - x) * v.x + (c.y - y) * v.y + (c.z - z) * v.z) / d; if (on > GLINT.aim) this.view.effects.glint({ x: x + v.x * 0.5, y: y + v.y * 0.5, z: z + v.z * 0.5 }, d, dt);
  }
  private talk(now: number) {
    const c = this.view.camera.position, self = { x: c.x, y: c.y, z: c.z, alive: this.alive };
    this.voice.update(this.state, now, this.input.talk, self, (id) => this.speaker(id, now), (a, b) => this.phys.clear(a.x, a.y, a.z, b.x, b.y, b.z));
  }
  static readonly voiceRange = VOICE.maxDistance;

  private eyeA = new THREE.Vector3(); private eyeB = new THREE.Vector3();
  private holdover = new Holdover();
  /** Where the vehicle pointed in the last frame. */ private heading: number | null = null;
  private camera(dt: number, a: number, b: number, now: number) {
    const cam = this.view.camera, s = this.predict.cur, p = this.predict.prev;
    const heading = s.ride && s.ride === p.ride ? lerpAngle(p.rideYaw, s.rideYaw, a) : null;
    if (heading !== null && this.heading !== null) this.input.yaw += Math.atan2(Math.sin(heading - this.heading), Math.cos(heading - this.heading)); // The view turns with the vehicle; the mouse still looks around
    this.heading = heading;
    const wall = this.alive ? this.gadgets.eye() : null;
    if (wall) { cam.position.set(wall.x, wall.y, wall.z); cam.rotation.set(this.input.pitch, this.input.yaw, 0); this.view.setFov(this.gadgets.fov); this.input.zoom = 1; }
    else if (this.alive && this.predict.active && this.calls.flying(s)) {
      const e = this.calls.pilot.eye(a); cam.position.set(e.x, e.y, e.z); cam.rotation.set(this.input.pitch, this.input.yaw, 0); this.view.setFov(settings.fov + DRONE_FOV + this.calls.pilot.speed * 0.4); this.input.zoom = 1;
    } else if (this.alive && this.predict.active && outside(s)) {
      const d = viewDir(this.input.yaw, this.input.pitch), e = this.predict.error; eyePosition(p, this.eyeA); eyePosition(s, this.eyeB); this.eyeB.lerpVectors(this.eyeA, this.eyeB, a); this.eyeB.x += e.x; this.eyeB.y += e.y; this.eyeB.z += e.z;
      const up = falling(s), cloth = up ? this.view.chutes.opened(this.me) : 0; if (cloth) viewDir(this.input.yaw, lerp(this.input.pitch, Math.max(this.input.pitch, -CHASE.over), cloth), d);
      const far = up ? lerp(CHASE.dive, CHASE.chute, cloth) : s.ride ? chassisOf(s.ride).chase : 5.4, r = this.phys.rayDistance(this.eyeB.x, this.eyeB.y, this.eyeB.z, -d.x, -d.y, -d.z, far + 0.2), l = r < 0 ? far : Math.max(0.4, r - 0.25); if (up) this.view.room = l - BODY_ROOM;
      cam.position.set(this.eyeB.x - d.x * l, this.eyeB.y - d.y * l + 0.55, this.eyeB.z - d.z * l);
      cam.rotation.set(this.input.pitch, this.input.yaw, 0); this.view.setFov(settings.fov + (aloft(s) ? rushFov(s) : 6 + Math.hypot(s.vx, s.vz) * 0.5)); this.input.zoom = 1;
    } else if (this.alive && this.predict.active) {
      eyePosition(p, this.eyeA); eyePosition(s, this.eyeB); cam.position.lerpVectors(this.eyeA, this.eyeB, a);
      const e = this.predict.error; cam.position.x += e.x; cam.position.y += e.y; cam.position.z += e.z; if (s.mode === MODE.seat) this.view.room = CABIN_ROOM;
      const dip = spring(this.landDip, this.landV, 220, 20, dt); this.landDip = dip.at; this.landV = dip.v; cam.position.y += this.landDip * 0.22 - viewDrop(this.climb, a);
      const ads = lerp(p.ads, s.ads, b), limp = s.leg > 0.2 && s.grounded ? Math.sin(this.stride * 3.4) * 0.012 * s.leg * Math.min(1, Math.hypot(s.vx, s.vz)) : 0;
      // Exactly the direction the simulation fires along: view plus recoil plus sway
      cam.rotation.set(clamp(this.input.pitch + lerp(p.recP + p.swP, s.recP + s.swP, b), -1.56, 1.56), this.input.yaw + lerp(p.recY + p.swY, s.recY + s.swY, b), limp);
      // A head and shoulders carrying it: steps, strafing and recoil roll the view about the aim line and never shift the aim
      const mo = settings.motion * (1 - ads * 0.85), sp = s.grounded ? horizSpeed(s) : 0, side = s.mode === MODE.seat ? 0 : s.vx * Math.cos(this.input.yaw) - s.vz * Math.sin(this.input.yaw), q = 1 - Math.exp(-9 * dt);
      this.tilt += (clamp(side / 5, -1, 1) * -0.013 - this.tilt) * q; this.pace += (sp - this.pace) * q; this.gait = (this.steps + Math.min(1, this.stride / stepLength(s))) * Math.PI; // Each dip of the view is a footfall you hear
      const sl = s.mode === MODE.slide ? 1 : 0; this.slideK += (sl - this.slideK) * (1 - Math.exp(-(sl ? 13 : 8) * dt)); cam.rotation.z += this.slideK * (0.045 + Math.sin(now * 0.055) * 0.0022) * settings.motion; if (sl && Math.random() < dt * 26) this.view.effects.dust(s.x, s.y, s.z, 1); this.jolt *= Math.exp(-14 * dt);
      const holds = this.view.vm.holds; holds.update(s, this.drawnAt(a), this.phys, dt); cam.rotation.z += holds.roll * mo; this.view.vm.setSkin(lookOf(this.row).skin); this.view.vm.gait = this.gait; const amt = Math.min(1.5, this.pace / 4.2); cam.position.y -= Math.abs(Math.cos(this.gait)) * 0.022 * amt * mo * s.size; cam.rotation.z += (this.tilt + Math.sin(this.gait) * 0.0045 * amt + Math.sin(now * 0.0011) * 0.0012) * mo + this.jolt * 0.012 * settings.motion;
      const sprint = s.flashT > 0 ? 11 : s.sprint === 2 ? 6 : s.sprint ? 3 : s.mode === MODE.slide ? 6 : 0, zoom = gunOf(s.weapon, s.fit).zoom; this.fovKick += (sprint - this.fovKick) * (1 - Math.exp(-9 * dt));
      const k = ads * ads * (3 - 2 * ads); this.punch *= Math.exp(-11 * dt); this.view.setFov(lerp(settings.fov + this.fovKick - this.punch * 1.8, Math.min(settings.fov, 90) * zoom, k)); this.input.zoom = lerp(1, zoom * settings.adsSensitivity, k);
    } else {
      const watching = this.watchingOthers, target = watching || this.phase !== "live" && !this.killer ? this.watchTarget() : this.remote.tracks.get(this.killer)?.out ?? null; this.input.zoom = 1;
      if (watching && target) {
        const d = viewDir(this.input.yaw, this.input.pitch), h = this.eyeA.set(target.x, target.y + target.eye * target.size, target.z);
        const roof = this.phys.rayDistance(h.x, h.y, h.z, 0, 1, 0, 0.2);
        h.y += roof < 0 ? 0.15 : Math.max(0, roof - 0.05);
        const far = seated(target, FL.dive) ? CHASE.plane : (target.flags & FL.dive ? 5 : 2.8) * target.size, l = chaseLength(this.phys, h, d, this.input.yaw, cam.near, cam.aspect, far); if (target.flags & FL.dive) this.view.room = l - BODY_ROOM * target.size;
        cam.position.set(h.x - d.x * l, h.y - d.y * l, h.z - d.z * l); cam.rotation.set(this.input.pitch, this.input.yaw, 0); this.view.setFov(56);
      } else if (this.deathAt) {
        const t = clamp((now - this.deathAt) / 700, 0, 1), k = t * t * (3 - 2 * t), up = this.phys.rayDistance(this.deathPos.x, this.deathPos.y, this.deathPos.z, 0, 1, 0, 1.4); cam.position.copy(this.deathPos); cam.position.y += (up < 0 ? 0.9 : Math.max(0, up - 0.3)) * k;
        if (target) { const yaw = Math.atan2(-(target.x - cam.position.x), -(target.z - cam.position.z)), dp = Math.atan2(target.y + 1.2 - cam.position.y, Math.hypot(target.x - cam.position.x, target.z - cam.position.z)); const w = Math.atan2(Math.sin(yaw - cam.rotation.y), Math.cos(yaw - cam.rotation.y)), q = 1 - Math.exp(-5 * dt); cam.rotation.set(lerp(cam.rotation.x, dp, q), cam.rotation.y + w * q, lerp(cam.rotation.z, 0, q)); }
        this.view.setFov(settings.fov);
      } else { this.menuCamera(dt); return; }
    }
    this.shake *= Math.exp(-5.5 * dt); if (this.shake > 0.01) { const k = this.shake * 0.014 * (0.3 + 0.7 * settings.motion); cam.rotation.x += Math.sin(now * 0.071) * k; cam.rotation.y += Math.sin(now * 0.053 + 1) * k; cam.rotation.z += Math.sin(now * 0.061 + 2) * k * 1.4; }
    this.drop.tilt(cam); cam.updateMatrixWorld(); this.audio.listener(cam.position, cam.rotation.y, cam.rotation.x); this.audio.surroundings(this.view.indoors, this.alive ? this.health : 100, now);
  }
  private fovKick = 0; private tilt = 0; private pace = 0; private gait = 0; private steps = 0; private slideK = 0; private jolt = 0;
  /** On screen and still in the match. The dead and the departed lose their track. */
  private canWatch = (id: number) => !!this.remote.tracks.get(id)?.shown && this.rowOf(id)?.connected !== false && (!this.teamUp || this.friend(id));
  /** Stays with the same person for as long as they last, then moves on to the next. */
  private watchTarget(): EntitySample | null { if (!this.canWatch(this.watch)) { const id = this.remote.cycle(this.watch, 1, this.canWatch); if (!id) return null; this.watch = id; } return this.remote.tracks.get(this.watch)?.out ?? null; }
  /** Whom to watch can be chosen: not during the death camera, replays or the end screen. */
  get canSwitchWatch() { return this.watchingOthers && !this.ended && !this.killcam.playing; }
  cycleWatch(dir: -1 | 1) { if (this.canSwitchWatch && this.input.captured) this.watch = this.remote.cycle(this.watch, dir, this.canWatch) || this.watch; }
  /** Name of the person being watched, if there is one. */
  get watching() { return this.canSwitchWatch && this.canWatch(this.watch) ? this.nameOf(this.watch, "") : ""; }

  /** What the soldier on the start menu holds. */ menuGun = 0;
  /** The start menu: my soldier, where a lobby would stand. */
  private menuHero(dt: number): void {
    this.hero.update(dt, this.map.canyon ? BRIDGE_HEAD : this.map.stage, this.view.camera, this.menuGun, settings.motion); this.view.setFov(this.hero.fov); this.handsFree(); this.view.render(dt, this.phys, null, 0, 0); this.ui.scope(false);
  }
  /** Slow pass round the middle of the map, until the match has told us where we are. */
  private menuCamera(dt: number) {
    this.menuT += dt; const t = this.menuT * 0.035 + 0.55, cam = this.view.camera;
    cam.position.set(Math.cos(t) * 66, (this.map.canyon ? 27 : 36) + Math.sin(t * 1.7) * 3, Math.sin(t) * 74); cam.up.set(0, 1, 0); cam.lookAt(0, 3, 0); cam.updateMatrixWorld(); this.view.setFov(66);
    this.view.loose.update(dt, performance.now(), cam.position, this.phys, () => false);
  }
  /** Markers over people: bots in sight, whoever is talking, and everyone when watching. */
  *markers(): Generator<{ id: number; x: number; y: number; name: string; dist: number; talking: boolean; /** The colour of a teammate. */ color: string }> {
    const c = this.view.camera.position, now = performance.now(), fog = this.view.smoke.rows;
    for (const [id, t] of this.remote.tracks) {
      if (!t.shown || seated(t.out, FL.dive)) continue; const e = t.out, mate = this.friend(id); if (!mate && fog.length && smokeBetween(fog, c.x, c.y, c.z, e.x, e.y + e.eye * e.size, e.z)) continue; const talking = this.voice.speaking(id, now); if (!named({ talking, watching: this.watchingOthers, mate })) continue;
      const p = this.view.project(e.x, e.y + (e.eye + 0.42) * e.size, e.z); if (!p) continue;
      yield { id, x: p.x, y: p.y, name: this.rowOf(id)?.name ?? "", dist: Math.hypot(e.x - c.x, e.z - c.z), talking, color: mate ? this.colorOf(id) : "" };
    }
  }
  /** What the team points out to each other. */
  readonly callouts = new Pings({
    look: (f, w, max) => this.phys.rayDistance(f.x, f.y, f.z, w.x, w.y, w.z, max), eye: () => this.view.camera.position, turned: () => this.input, parked: () => this.streaks.lot, crates: () => this.view.crates.list(),
    loot: () => this.lootHere(), foes: () => this.foesInSight(),
  });
  private *lootHere(): Generator<Vec3> { yield* this.view.loose.drops(); for (const [i, it] of this.map.items.entries()) if (!this.view.loose.taken(i)) yield it; }
  private *foesInSight(): Generator<Vec3> { for (const [id, t] of this.remote.tracks) if (t.shown && !this.friend(id) && this.view.actors.get(id)?.soldier.root.visible) yield { x: t.out.x, y: t.out.y + 1, z: t.out.z }; }
  /** The button for pointing at something: shown here at once, and to the team when the server has passed it on. */
  private point(): void { if (!this.alive || !this.predict.active || aloft(this.predict.cur)) return; const p = this.callouts.press(this.me, performance.now()); if (!p) return; this.audio.play("ui", 0.5, p.kind === PING.enemy ? 0.8 : 1.25); if (this.state?.teams) this.net.send("ping", p); }
  /** The team's money. */ purse: Purse = EMPTY_PURSE;
  get serverTick(): number { return this.remote.serverTick(performance.now()); }
  colorOf(id: number): string { const p = this.rowOf(id); return p ? mateColor(this.state!.players.values(), p) : "#fff"; }
  /** Teammates, for the map: they are on it wherever they are. */
  *team(): Generator<{ x: number; z: number; yaw: number; color: string }> { if (this.state?.teams) for (const [id, t] of this.remote.tracks) if (t.shown && this.friend(id)) yield { x: t.out.x, z: t.out.z, yaw: t.out.yaw, color: this.colorOf(id) }; }
  /** What the little map shows besides walls. Enemies appear only when they have just given themselves away. */
  *contacts(): Generator<{ x: number; z: number; yaw: number; fade: number }> {
    const now = performance.now(), uav = this.alive && this.predict.cur.uavT > 0;
    for (const d of this.view.machines.pack()) if (d.owner !== this.me && this.alive && !this.friend(d.owner)) yield { x: d.pos.x, z: d.pos.z, yaw: 0, fade: 0.6 };
    for (const [id, t] of this.remote.tracks) { if (!t.shown || this.friend(id)) continue; const e = t.out, until = this.watchingOthers || uav ? now + 1e4 : this.pings.get(id) ?? 0; if (until > now) yield { x: e.x, z: e.z, yaw: e.yaw, fade: Math.min(1, (until - now) / 700) }; }
  }
  private feelPickup(kind: string) {
    if (this.phase === "live") this.energy.pickup(); const gear = kind === "med" || kind === "armor";
    this.audio.play(gear ? kind : "pickup", 0.95, 1.05); this.ui.pickup(ITEMS[kind as keyof typeof ITEMS]?.name ?? kind, kind); this.punch = 0.7; this.view.effects.burst(this.predict.cur, gear ? (kind === "armor" ? 0x7fb8ff : 0x7fe0a0) : 0xffd08a);
  }
  useHint(): string {
    if (!this.alive || !this.predict.active) return "";
    const aloftHint = this.drop.hint(this.predict.cur, falling(this.predict.cur) ? this.heightAbove(this.predict.cur) : 0, isTouch ? "Jump" : this.input.usingPad ? "A" : labelFor(boundKey(settings.bindings, "Space"))); if (aloftHint) return aloftHint;
    const me: Taker = { id: this.me, team: this.row?.team ?? 0, health: this.health - this.shield, sim: this.predict.cur }, key = this.input.usingPad ? "D-pad" : labelFor(boundKey(settings.bindings, "KeyE")), drive = this.streaks.hint(this.predict.cur, key, performance.now()); if (drive) return drive;
    const tick = this.remote.serverTick(performance.now()); for (const c of this.view.crates.list()) if (canOpenCrate(me, c, tick)) return c.owner ? `[${key}] Take your class` : c.team ? `[${key}] Bring your team back` : `[${key}] Open crate: ${crateName(c)}`;
    for (const r of this.view.loose.mine()) if (canTakeAxe(me, r)) return `[${key}] Pick up Tomahawk`;
    const items = this.map.items;
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!; if (this.view.loose.taken(i) || !canTakeItem(me, it)) continue;
      return `[${key}] Pick up ${ITEMS[it.kind].name}`;
    }
    for (const d of this.view.loose.drops()) if (canTakeDrop(me, d)) return `[${key}] Pick up ${WEAPONS[d.weapon]?.name ?? "weapon"}`;
    const door = this.canBuild ? doorFor(this.phys, this.predict.cur, this.built.doors()) : null; return door ? `[${key}] ${door.door === DOOR.shut ? "Open" : "Close"} door` : "";
  }
  private heightAbove(p: Vec3): number { const d = this.phys.rayDistance(p.x, p.y, p.z, 0, -1, 0, 260); return d < 0 ? p.y : d; }
  radiusOf(i: number) { return this.zone ? blastRadius(this.zone, this.zone.blasts[i]!, this.zoneTime) : 0; }
  debug() { const n = performance.now(); return { fps: Math.round(this.fps), rtt: Math.round(this.predict.rtt), corrections: this.predict.corrections, answered: +this.answered.toFixed(1), snaps: this.snaps, stale: Math.round(n - this.lastSnapshot), draws: this.view.renderer.info.render.calls, tris: this.view.renderer.info.render.triangles, scale: this.view.renderScale, preset: this.view.quality.preset, lobby: this.lobby.active ? this.lobby.count : 0, map: this.map.id, voice: this.voice.links }; }
  static readonly buttons = BTN;
}

/** A bullet hole this near to a piece, in metres, was in it; and how many pieces throw up dust when many come down at once. */
const HOLE_DEPTH = 0.05, MOST_DUST = 8;
/** Hands off everything, while the eyes are on a camera. */
const STILL = { buttons: 0, mx: 0, my: 0 } as const;
/** What a thing that flies sounds like when it leaves, and how high. */
const FLIGHT_SOUNDS: Readonly<Record<number, readonly [name: string, rate: number]>> = { [WP.bow]: ["bowShot", 1], [WP.crossbow]: ["bowShot", 0.78], [WP.quarrel]: ["bowShot", 0.78], [WP.launcher]: ["thunk", 1], [WP.stars]: ["axeThrow", 1.5], [WP.blowdart]: ["jump", 1.9], [WP.smoker]: ["slide", 1.6] };
const flightSound = (weapon: number): readonly [string, number] => FLIGHT_SOUNDS[weapon] ?? ["axeThrow", 1];
/** Degrees more than usual through the wide lens of a drone. */
const DRONE_FOV = 8;
/** How the view starts in a plane: over its back, with the map below. */
const LOOK_DOWN = -0.1;
/** Metres above which nobody is standing on anything. */
const SKY = 34;
/** A scope shines only from this far off, and only when pointed this nearly at you. */
const GLINT = { from: 28, aim: 0.992 } as const;
const compass = (dx: number, dz: number) => ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round((Math.atan2(dx, -dz) / Math.PI) * 4 + 8) % 8]!;
