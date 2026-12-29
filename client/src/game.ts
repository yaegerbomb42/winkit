import * as THREE from "three";
import {
  BTN, CAUSE, DT, EV, FL, ITEMS, MODE, NOISE, NOISE_CELL, NOISE_RANGE, POWER, POWER_HEX, POWERS, PROTOCOL_VERSION, PW, SOUND, RIDE, SURFACE_BODY, SURFACE_NONE, TICK_RATE, VOICE, WEAPONS, WP, WorldPhysics, blastRadius, canTakeAxe, canTakeDrop, canTakeItem, clamp, eyePosition, isWeaponItem, lerp, lerpAngle, meridian, rayBody, readSnapshot, strideLength, shownName, viewDir, zoneMargin,
  type EntitySample, type ServerMessages, type SimState, type Snapshot, type Taker, type Vec3, type Zone, type Noise,
} from "@winkit/shared";
import { AudioSystem, footSurface, impactSound } from "./audio";
import { Input } from "./input";
import { KillCam } from "./killcam";
import { Net, type Handlers, type MatchState, type PlayerRow } from "./net";
import { Predictor, stepHeight } from "./predict";
import { RemoteWorld } from "./remote";
import { LobbyStage } from "./render/lobby";
import { View, leanRoll } from "./render/view";
import { Rewards } from "./rewards";
import { settings } from "./settings";
import { StreakBoard } from "./streaks";
import type { UI } from "./ui";
import { Voice } from "./voice";

/** Glues input, prediction, remote players, rendering, sound and HUD into one frame. */
/** Metres between footfalls. Sound, camera and weapon all step to this. */
const stepLength = (s: { crouched: number; sprint: number; size: number; flashT: number }) => (s.crouched ? 1.5 : s.flashT > 0 ? 3.4 : s.sprint ? 2.5 : 1.85) * s.size ** 0.8;
/** Seen from outside: too big, or sitting on something. */
const outside = (s: SimState) => s.giantT > 0 || s.size > 2 || s.ride > 0;

export class Game {
  readonly phys = new WorldPhysics(meridian());
  get map() { return this.phys.map; }
  readonly audio = new AudioSystem(() => this.phys);
  readonly input: Input; readonly view: View; readonly net: Net; readonly predict: Predictor; readonly remote = new RemoteWorld(); readonly killcam: KillCam; readonly voice: Voice; readonly streaks: StreakBoard;
  readonly rewards = new Rewards(); readonly lobby: LobbyStage; private punch = 0;
  state: MatchState | null = null;
  me = 0; health = 100; alive = false; protectedT = 0;
  private acc = 0; private last = performance.now(); private menuT = 0; private stepOff = 0; private landDip = 0; private landV = 0; private stride = 0; private strides = new Map<number, { d: number; x: number; z: number; g: boolean }>();
  private shake = 0; private flashK = 0; zone: Zone | null = null; private warned = new Set<string>(); private geigerAt = 0; private pings = new Map<number, number>(); private early: { id: number; power: number; at: number }[] = []; private voices = new Map<number, Vec3 & { at: number }>(); private deathAt = 0; private deathPos = new THREE.Vector3(); private killer = 0;
  private queued: (() => void) | null = null; private lastSnapshot = 0; private snaps = 0; private countdownBeep = -1; spectating = false; private watch = 0; private ended = false; private seenPhase = "";
  fps = 0; /** Milliseconds from the last press to the simulation answering it. */ answered = 0;

  constructor(canvas: HTMLCanvasElement, private ui: UI) {
    this.view = new View(canvas); this.lobby = new LobbyStage(this.view.scene, this.view.quality); this.input = new Input(canvas); this.predict = new Predictor(this.phys); this.killcam = new KillCam(this.view, this.phys, this.audio); this.audio.volume = settings.volume;
    this.input.onGesture = () => this.audio.unlock(); this.input.onLook = (dx, dy) => this.view.vm?.look(dx, dy);
    this.streaks = new StreakBoard(this.view, this.audio, ui); this.input.onStreak = () => { if (this.alive && this.streaks.list.length) this.net.send("streak", {}); };
    this.input.onWatch = (dir) => this.cycleWatch(dir);
    this.net = new Net(this.handlers());
    this.voice = new Voice(() => this.audio.context, () => this.audio.voices, { voice: (on) => this.net.send("voice", { on }), rtc: (to, data) => this.net.send("rtc", { to, data }) });
  }
  get row(): PlayerRow | undefined { return this.state?.players.get(String(this.me)); }
  private rowOf(id: number) { return this.state?.players.get(String(id)); }
  private nameOf(id: number, otherwise: string) { const p = this.rowOf(id); return p ? shownName(p) : otherwise; }
  get phase() { return this.state?.phase ?? "waiting"; }
  /** Seconds left in the current phase. */
  get clock() { return this.state?.phaseEnd ? Math.max(0, (this.state.phaseEnd - this.remote.serverTick(performance.now())) / TICK_RATE) : 0; }

  /** Seconds since the first warhead's clock started. */
  get zoneTime() { return this.zone ? (this.remote.serverTick(performance.now()) - this.zone.start) / TICK_RATE : 0; }
  /** Out of a battle royale, or never in it: looking over other people's shoulders. */
  get watchingOthers() { return this.spectating || (!this.alive && this.phase === "live" && performance.now() - this.deathAt > 2600); }

  // ---- Session

  begin(spectating = false) { this.resetSession(); this.spectating = spectating; this.input.active = true; this.ui.enterMatch(); }
  private resetSession() {
    this.state = null; this.me = 0; this.alive = false; this.ended = false; this.seenPhase = ""; this.killcam.stop(); this.queued = null; this.predict.resetSession(); this.remote.reset(); this.view.clearPeople(); this.lobby.clear(); this.view.effects.reset(); this.strides.clear(); this.early = []; this.voices.clear(); this.flashK = this.shake = 0; this.setZone(null); this.view.loose.clear(); this.streaks.reset(); this.voice.reset(); this.deathAt = 0;
  }
  leave() { this.net.leave(); this.input.active = false; this.input.unlock(); this.resetSession(); this.ui.showMenu(); }

  private handlers(): Handlers {
    const h: Handlers = {
      snapshot: (b) => this.onSnapshot(readSnapshot(b)),
      state: (s) => { this.state = s; this.onState(s); this.ui.roster(); },
      welcome: (m) => { if (m.build !== PROTOCOL_VERSION) { this.leave(); this.ui.showMenu(m.build < PROTOCOL_VERSION ? "The match server is running an older version of the game and needs an update." : "The game has been updated. Reload this page."); return; } this.me = m.id; this.spectating = m.id === 0; this.voice.me = this.view.loose.me = m.id; void this.voice.apply(); this.view.loose.setGone(m.gone); this.view.loose.adopt(m.axes); this.view.loose.setDrops(m.drops ?? []); this.streaks.welcome(m.parked, m.earned); this.setZone(m.zone); this.ui.roster(); },
      spawn: (m) => { this.predict.reset(); this.input.yaw = m.yaw; this.input.pitch = 0; this.input.reset(); this.view.vm.spawned(); this.stepOff = 0; this.killer = 0; },
      hit: (m) => { this.ui.hitmarker(m.region === 0, m.kill); this.audio.play(m.region === 0 ? "markHead" : "mark", m.region === 0 ? 0.75 : 0.6, 0.98 + Math.random() * 0.04 + Math.min(0.25, m.damage / 500)); this.view.actors.get(m.victim)?.soldier.hit(); const t = this.remote.tracks.get(m.victim)?.out, p = t && this.view.project(t.x, t.y + t.eye * t.size * (m.region === 0 ? 1.05 : 0.8), t.z); if (p) this.ui.damage(m.victim, p.x, p.y, m.damage, m.region === 0, m.kill); },
      hurt: (m) => { if (!m.from) { this.audio.play("hurt", 0.35); this.ui.scorch(m.damage); return; } this.ui.damageFrom(Math.atan2(-(m.x - this.predict.cur.x), -(m.z - this.predict.cur.z)), m.damage, () => this.input.yaw); this.audio.play("hurt", clamp(m.damage / 40, 0.4, 1)); },
      kill: (m) => this.onKill(m),
      power: (m) => { if (m.id !== this.me) this.othersPower(m.id, m.power); },
      fly: (m) => { if (m.owner === this.me && this.view.loose.name(m.id, m.weapon)) return; const a = this.view.actors.get(m.owner), from = a?.soldier.root.visible ? a.soldier.muzzle : null; a?.soldier.fire(); this.view.loose.fly(m, from); this.audio.at(m.weapon === WP.bow ? "bowShot" : "axeThrow", m, 0.8, WEAPONS[m.weapon]!.sound * (m.mega ? 2.5 : 1)); },
      land: (m) => {
        const body = m.surface === SURFACE_BODY, n = { x: m.nx, y: m.ny, z: m.nz }; this.view.loose.land(m.id, m, n, body, m.rest); this.view.effects.impact(m, m.nx, m.ny, m.nz, m.surface, true); if (body) { this.audio.at("flesh", m, 0.9, 45); this.audio.at("axeHit", m, 0.35, 30); } else if (m.surface !== SURFACE_NONE) this.audio.at(m.rest ? "axeHit" : "arrowHit", m, 0.7, 34, 0.94 + Math.random() * 0.12);
      },
      axe: (m) => { this.view.loose.collect(m.id); if (m.by === this.me) { this.audio.play("pickup", 0.8, 1 + Math.random() * 0.1); this.ui.pickup("Tomahawk", "axe"); } },
      item: (m) => { const it = this.view.loose.setItem(m.i, m.on); if (!it || m.on || !m.by) return; if (m.by === this.me) { this.feelPickup(it.kind); } else this.audio.at(isWeaponItem(it.kind) ? "pickup" : it.kind, it, 0.6, 22); },
      drop: (m) => this.view.loose.addDrop(m),
      take: (m) => { const d = this.view.loose.takeDrop(m.id); if (d && m.by === this.me) this.feelPickup(WEAPONS[d.weapon]!.id); },
      zone: (m) => this.setZone(m),
      rtc: (m) => void this.voice.signal(m.from, m.data),
      end: (m) => this.onEnd(m),
      notice: (m) => this.ui.notice(m.text),
      earned: (m) => this.streaks.earned(m),
      streak: (m) => this.streaks.called(this.nameOf(m.by, "Someone"), m.by === this.me, m.streak, m.by === this.me ? this.predict.cur : this.remote.tracks.get(m.by)?.out ?? null),
      dogs: (m) => this.streaks.setDogs(m),
      bolt: (m) => this.streaks.bolt(m, performance.now()),
      park: (m) => this.streaks.park(m),
      board: (m) => { this.streaks.board(m.id); if (m.by === this.me) this.audio.play("bolt", 0.6, 0.7); },
      dropped: () => this.ui.connection("Connection lost. Reconnecting…"),
      restored: () => { this.ui.connection(""); this.voice.reset(); this.voice.me = this.me; this.predict.reset(); this.remote.reset(); },
      left: (reason) => { this.input.active = false; this.input.unlock(); this.resetSession(); this.ui.connection(""); this.ui.showMenu(reason); },
    };
    return h;
  }
  private onState(s: MatchState) {
    if (s.phase === this.seenPhase) return;
    const was = this.seenPhase; this.seenPhase = s.phase;
    if (s.phase === "countdown" || (s.phase === "waiting" && was === "ended")) { this.killcam.stop(); this.queued = null; this.ended = false; this.view.clearPeople(); this.lobby.clear(); this.view.effects.reset(); this.countdownBeep = -1; this.setZone(null); this.view.loose.clear(); this.streaks.reset(); this.deathAt = 0; this.ui.hideEnd(); }
    if (s.phase === "countdown") this.rewards.reset();
    if (s.phase === "live") { this.audio.play("go", 0.8); this.audio.say("fight"); this.ui.banner("One life. Stay ahead of the fallout", "Fight", 1.8); }
    this.ui.phase(s.phase);
  }
  private onSnapshot(s: Snapshot) {
    const now = performance.now();
    this.snaps++; this.lastSnapshot = now; this.remote.push(s, now);
    if (this.ended) return;
    this.hear(s.noises, now);
    if (this.alive && !s.alive) this.deathAt = now;
    this.alive = s.alive; this.health = s.health; this.protectedT = s.protectedT;
    const frozen = this.phase === "countdown" && !!this.state && this.remote.serverTick(now) + (this.predict.rtt / 1000) * TICK_RATE < this.state.phaseEnd;
    this.predict.env.frozen = frozen; this.predict.reconcile(s, now);
    let from: Vec3 | null = null; for (const shot of s.shots) { this.remoteShot(shot.id, shot, shot.surface, shot.nx, shot.ny, shot.nz, shot.chain ? from : null); from = shot; }
  }

  // ---- Events

  private onKill(m: ServerMessages["kill"]) {
    const row = this.rowOf(m.killer), live = this.phase === "live"; this.ui.killfeed(row, this.rowOf(m.victim), m, m.killer === this.me || m.victim === this.me);
    const won = m.killer ? this.rewards.kill(m, this.me, performance.now(), this.phase === "live", this.state) : null, from = this.remote.tracks.get(m.killer)?.out ?? (m.killer === this.me ? this.predict.cur : null), t = this.remote.tracks.get(m.victim), dx = from && t ? t.out.x - from.x : 0, dz = from && t ? t.out.z - from.z : 1, l = Math.hypot(dx, dz) || 1;
    if (won) {
      const tier = won.medals.reduce((q, w) => Math.max(q, w.tier), 0); this.ui.elimination(this.nameOf(m.victim, ""), m, won.xp, won.medals, won.chain); this.punch = 1 + tier * 0.6; this.shake = Math.max(this.shake, 0.25 + tier * 0.2);
      this.audio.reward(won.chain, tier, m.region === 0); if (won.line) this.audio.say(won.line, 0.12); if (m.weapon === CAUSE.stomp) { this.audio.play("squash", 1); this.shake = 1; }
      if (t) this.view.effects.killBurst({ x: t.out.x, y: t.out.y + 1.2 * t.out.size, z: t.out.z }, dx / l, dz / l, tier, m.region === 0);
    }
    if (live) { if (m.left === 2) this.audio.say("final", 0.8); this.ui.left(m.left); }
    if (m.victim === this.me) { this.alive = false; this.deathAt = performance.now(); this.deathPos.copy(this.view.camera.position); this.killer = m.killer; this.watch = m.killer || this.watch; this.predict.reset(); this.ui.died(this.nameOf(m.killer, ""), m, live); return; }
    if (t) { this.view.kill(m.victim, t.out, dx, dz); if (!won) this.view.effects.killBurst({ x: t.out.x, y: t.out.y + 1.2 * t.out.size, z: t.out.z }, dx / l, dz / l, 0, false); if (m.weapon === CAUSE.stomp) this.audio.at("squash", t.out, 1, 40); }
    this.remote.forget(m.victim); this.strides.delete(m.victim);
  }
  /** What is heard of people the server does not place: steps, landings and voices behind walls. */
  private hear(noises: Noise[], now: number) {
    for (const n of noises) {
      if (n.kind === NOISE.voice) this.voices.set(n.id, { x: n.x, y: n.y, z: n.z, at: now });
      else if (n.kind === NOISE.land) this.audio.at("land", n, 0.6, 20);
      else this.footstep({ x: n.x, y: n.y + NOISE_CELL / 2, z: n.z }, n.kind === NOISE.sprint ? 1.25 : 0.95, NOISE_RANGE[n.kind] ?? SOUND.footstep, NOISE_CELL + 0.5);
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
    this.audio.at(POWERS[a]!.id, at, 1.1, a === PW.giant ? 90 : a === PW.pounce ? 34 : 40); if (a === PW.pounce) this.view.effects.slam(t, 1); if (a === PW.giant) this.view.effects.slam(t, 2.6); this.pings.set(id, performance.now() + 2500);
  }

  // ---- Battle royale: warheads

  private setZone(z: Zone | null) { this.zone = z; this.view.blasts?.set(z); this.warned.clear(); this.ui.zone(z); }
  private doomsday(now: number, dt: number) {
    const z = this.zone; if (!z || this.phase !== "live") { this.flashK = Math.max(0, this.flashK - dt * 0.6); return; } const t = this.zoneTime, c = this.view.camera.position; this.view.blasts.update(t);
    z.blasts.forEach((b, i) => {
      const d = Math.hypot(b.x - c.x, b.z - c.z), once = (k: string, at: number) => t >= at && !this.warned.has(k + i) && (this.warned.add(k + i), t - at < 1.5);
      if (once("w", b.at - 10)) { this.audio.play("siren", 0.28); this.audio.say("warhead", 0.5); this.ui.alert(`Warhead inbound, ${compass(b.x - c.x, b.z - c.z)}, ${Math.round(d)} m`, d < 90); }
      if (once("b", b.at)) { this.flashK = clamp(0.42 - d / 520, 0.08, 0.38); this.shake = Math.max(this.shake, clamp(0.62 - d / 280, 0.12, 0.62)); this.audio.play("nuke", clamp(0.52 - d / 520, 0.18, 0.52), 1, Math.min(1.1, d / 340)); this.audio.say("detonation", 0.7); }
    });
    const m = zoneMargin(z, t, c.x, c.z); if (m < 28 && this.alive && now > this.geigerAt) { this.geigerAt = now + (m < 0 ? 380 : 500 + m * 40); this.audio.play("geiger", m < 0 ? 0.6 : 0.3); }
    this.fallout += ((m < 0 ? 1 : 0) - this.fallout) * (1 - Math.exp(-5 * dt)); this.flashK = Math.max(0, this.flashK - dt * 0.85);
  }
  private fallout = 0;
  private remoteShot(id: number, end: Vec3, surface: number, nx: number, ny: number, nz: number, bounced: Vec3 | null) {
    const a = this.view.actors.get(id), t = this.remote.tracks.get(id); if (!t) return; const w = t.out.weapon, mega = (t.out.flags & FL.mega) !== 0;
    const m = bounced ? new THREE.Vector3(bounced.x, bounced.y, bounced.z) : a?.soldier.root.visible ? a.soldier.muzzle.clone() : new THREE.Vector3(t.out.x, t.out.y + (t.out.eye - 0.1) * t.out.size, t.out.z), dx = end.x - m.x, dy = end.y - m.y, dz = end.z - m.z, l = Math.hypot(dx, dy, dz) || 1;
    if (!bounced) { a?.soldier.fire(); if (w !== WP.knife) this.view.effects.muzzle(m, dx / l, dy / l, dz / l, false, (w === WP.sniper ? 1.7 : w === WP.minigun ? 0.6 : 1) * (mega ? 1.8 : 1)); this.audio.gunshot(m, w, mega); this.pings.set(id, performance.now() + 1800); } if (w !== WP.knife) this.view.effects.tracer(m, end, mega);
    this.view.effects.impact(end, nx, ny, nz, surface, Math.hypot(end.x - this.view.camera.position.x, end.z - this.view.camera.position.z) < 25, mega);
    if (surface < SURFACE_BODY) { this.audio.at(impactSound(surface), end, w === WP.minigun ? 0.35 : 0.6, 26, 0.9 + Math.random() * 0.2); if (mega || (surface === 5 && Math.random() < 0.25)) this.audio.at("ricochet", end, 0.5, 30, mega ? 0.8 : 1); }
    // Near miss: the supersonic crack passes close to the head
    const c = this.view.camera.position, k = clamp(((c.x - m.x) * dx + (c.y - m.y) * dy + (c.z - m.z) * dz) / (l * l), 0, 1), p = { x: m.x + dx * k, y: m.y + dy * k, z: m.z + dz * k };
    if (l > 6 && k > 0.1 && Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) < 2.6) this.audio.at("crack", p, 1.2, 12);
  }
  private onEnd(m: ServerMessages["end"]) {
    this.ended = true; this.alive = false; const row = this.row, won = m.winner === this.me && m.winner !== 0, place = row?.place ?? 0;
    const title = m.winner ? `${this.nameOf(m.winner, "Unknown")} wins` : "Draw";
    this.input.unlock(); this.ui.banner(this.spectating ? "" : won ? "Victory" : m.winner ? "Defeat" : "Time", m.reason === "last" && !won && place ? `${title}. You came ${ordinal(place)}` : title, 2.4); if (!this.spectating) { this.rewards.bank(won); this.audio.play(won ? "victory" : "defeat", 0.9); this.audio.say(won ? "win" : "lose", 0.5); if (won) this.ui.confetti(); }
    const board = () => { if (this.ended) this.ui.showEnd(title); };
    const clip = m.clip;
    if (!clip?.shots.some((q) => q.tick === clip.tick)) { setTimeout(board, 2400); return; }
    this.queued = () => { this.killcam.play(clip, () => { this.ui.letterbox(null); board(); }); this.ui.letterbox({ title: clip.reason === "winning" ? "Winning kill" : "Best kill", killer: clip.killerName, victim: clip.victimName, detail: this.killcam.caption }); };
    setTimeout(() => { const q = this.queued; this.queued = null; if (this.ended) q?.(); }, 2300);
  }

  // ---- Own shots: everything the shooter sees and hears happens on the tick the trigger is pulled

  private ownShot() {
    const o = this.predict.out, s = this.predict.cur, g = WEAPONS[s.weapon]!, mega = s.megaT > 0, fx = this.view.effects, vm = this.view.vm, cam = this.view.camera, third = outside(s);
    const m = third ? new THREE.Vector3(o.ox, o.oy, o.oz) : vm.point("muzzle", new THREE.Vector3(), cam);
    if (!third) vm.fire(); else this.view.actors.get(this.me)?.soldier.fire(); this.jolt = Math.random() < 0.5 ? -1 : 1; this.audio.ownShot(s.weapon, mega); if (s.weapon === WP.sniper) { this.shake = Math.max(this.shake, 0.35); this.reloadCue.push([-0.36, "bolt"]); }
    if (g.flight) { const v = g.flight.speed; this.view.loose.fly({ id: 0, owner: this.me, weapon: s.weapon, x: o.ox, y: o.oy, z: o.oz, vx: o.dx * v, vy: o.dy * v, vz: o.dz * v, mega, bounces: mega ? POWER.bounces : 0 }, s.weapon === WP.bow ? m : { x: m.x, y: m.y, z: m.z }); return; }
    if (s.weapon !== WP.knife) fx.muzzle(m, o.dx, o.dy, o.dz, !third, (s.weapon === WP.minigun ? 0.5 : 1) * (mega ? 1.8 : 1)); if (!third) { const e = vm.point("eject", new THREE.Vector3(), cam); if (s.weapon !== WP.sniper && s.weapon !== WP.knife) fx.brass(e, Math.cos(this.input.yaw), -Math.sin(this.input.yaw), s.y); }
    let { ox, oy, oz, dx, dy, dz } = o, gone = 0, from: Vec3 = m;
    for (let leg = 0; ; leg++) {
      const w = this.phys.castShot(ox, oy, oz, dx, dy, dz, g.range - gone), wall = w ? { ...w } : null; let dist = wall?.distance ?? g.range - gone, body = false;
      for (const t of this.remote.tracks.values()) { if (!t.shown) continue; const h = rayBody(t.out, ox, oy, oz, dx, dy, dz, dist, mega ? POWER.megaRadius : 0); if (h) { dist = h.distance; body = true; } }
      const end = { x: ox + dx * dist, y: oy + dy * dist, z: oz + dz * dist }; if (s.weapon !== WP.knife) fx.tracer(from, end, mega); fx.impact(end, wall?.nx ?? 0, wall?.ny ?? 0, wall?.nz ?? 0, body ? SURFACE_BODY : wall ? wall.material : SURFACE_NONE, dist < 25, mega);
      if (body) this.audio.at("flesh", end, 0.7, 60); else if (wall) { this.audio.at(impactSound(wall.material), end, s.weapon === WP.minigun ? 0.4 : 0.7, 34); if (mega) this.audio.at("ricochet", end, 0.6, 60, 0.8); }
      if (body || !wall || !mega || leg >= POWER.bounces) return;
      gone += dist; const k = 2 * (dx * wall.nx + dy * wall.ny + dz * wall.nz); dx -= k * wall.nx; dy -= k * wall.ny; dz -= k * wall.nz; ox = end.x + wall.nx * 0.02; oy = end.y + wall.ny * 0.02; oz = end.z + wall.nz * 0.02; from = end;
    }
  }
  private ownEvents() {
    const ev = this.predict.out.ev, s = this.predict.cur; if (!ev) return;
    if (ev & EV.fire) this.ownShot();
    if (ev & EV.empty) this.audio.play("dry", 0.7);
    if (ev & EV.reload) { const d = s.reloadDur, empty = d > WEAPONS[s.weapon]!.reload + 0.01; this.reloadCue = s.weapon === WP.bow || s.weapon === WP.tomahawk ? [[d * 0.3, "pickup"], [d * 0.8, "pickup"]] : [[d * 0.2, "magOut"], [d * 0.58, "magIn"], ...(empty ? [[d * 0.72, "bolt"] as [number, string]] : [])]; }
    if (ev & EV.jump) { this.landV -= 0.16; this.view.vm.land(3); this.audio.play("jump", 0.4); }
    if (ev & EV.land) { const v = this.predict.out.landSpeed; if (s.size > 2) { this.audio.play("giantStep", 1); this.shake = Math.max(this.shake, 0.9); this.view.effects.slam(s, 2.5); } else if (v > 13) { this.shake = Math.max(this.shake, 0.4); this.view.effects.slam(s, 1); } this.landV -= clamp(v * 0.05, 0, 0.5); this.view.vm.land(v); this.audio.play("land", clamp(v / 12, 0.15, 0.8)); if (v > 7) this.view.effects.dust(s.x, s.y, s.z, 4); }
    if (ev & EV.slide) { this.audio.play("slide", 0.6); this.view.effects.dust(s.x, s.y, s.z, 5); }
    if (ev & EV.mantle) this.audio.play("mantle", 0.6);
    if (ev & EV.pounce) { this.audio.play("pounce", 1.05); this.view.effects.slam(s, 1.1); this.view.effects.burst(s, POWER_HEX[PW.pounce]!); this.fovKick += 16; this.landV -= 0.5; this.punch = 1.1; this.ui.used(PW.pounce); }
    if (ev & EV.flash) { this.audio.play("flash", 1); this.view.effects.burst(s, POWER_HEX[PW.flash]!); this.fovKick += 10; this.punch = 0.9; this.ui.used(PW.flash); }
    if (ev & EV.mega) { this.audio.play("mega", 1); this.view.effects.burst(s, POWER_HEX[PW.mega]!); this.punch = 1; this.ui.used(PW.mega); }
    if (ev & EV.giant) { this.audio.play("giant", 1.1); this.shake = Math.max(this.shake, 0.7); this.view.effects.slam(s, 2.6); this.view.effects.burst(s, POWER_HEX[PW.giant]!); this.punch = 1.3; this.ui.used(PW.giant); }
    if (ev & EV.swap) { this.audio.play("pickup", 0.55, 1.15); this.view.vm.spawned(); }
    if (ev & EV.denied) { this.ui.notice("No room to grow here"); this.audio.play("dry", 0.5); }
  }
  private reloadCue: [number, string][] = [];

  // ---- Frame

  start() { this.lobby.stage = this.map.stage; this.view.loose.setMap(this.map, []); this.last = performance.now(); const loop = () => { requestAnimationFrame(loop); this.frame(); }; requestAnimationFrame(loop); }

  private frame() {
    const now = performance.now(), raw = now - this.last, dt = Math.min(0.25, raw / 1000); this.last = now;
    this.fps += (1000 / Math.max(1, raw) - this.fps) * 0.06; this.view.adapt(raw);
    this.input.watching = this.net.connected && this.canSwitchWatch;
    if (!this.net.connected) { this.input.sample(dt); this.menuCamera(dt); return; }
    if (this.killcam.playing) { this.killcam.update(dt); this.talk(now); this.view.render(dt, this.phys, null, 0, 0); this.ui.hud(this, 0); return; }

    // Simulation: fixed 60 Hz, however fast or slow frames arrive
    this.acc += dt; this.remote.update(now, dt);
    while (this.acc >= DT) { this.acc -= DT; this.tick(now); }
    // A trigger pull, jump or slide does not wait for the clock: borrow the next tick now and pay it back on the
    // following one. The average rate is unchanged, and positions stay continuous because `a` goes negative.
    if (this.input.urgent && this.acc >= 0) { this.acc -= DT; this.tick(now); }
    this.predict.relax(dt);
    const a = this.acc / DT, b = Math.max(0, a);
    this.talk(now); this.audio.chatter(now);
    if (this.lobbyShowing()) { this.drawLobby(dt, now); return; }
    if (this.lobby.active) this.lobby.clear();
    this.ui.lobbyHud(false);
    this.people(dt, now, a); this.streaks.update(now, dt, this.view.camera.position); this.shake = Math.max(this.shake, this.streaks.takeShake()); this.camera(dt, a, b, now); this.doomsday(now, dt);
    const hint = this.useHint(); this.input.nearUse = !!hint;
    this.view.loose.update(dt, now, this.view.camera.position, this.phys, (f, len, dx, dy, dz) => { if (f.owner !== this.me) return false; for (const t of this.remote.tracks.values()) if (t.shown && rayBody(t.out, f.x, f.y, f.z, dx, dy, dz, len, WEAPONS[f.weapon]!.flight!.radius + (f.mega ? POWER.megaRadius : 0))) return true; return false; });
    const s = this.predict.cur, show = this.alive && this.predict.active, ads = show ? lerp(this.predict.prev.ads, s.ads, b) : 0;
    this.view.render(dt, this.phys, show && !outside(s) ? s : null, ads * ads * (3 - 2 * ads), 0);
    this.ui.overlay(Math.max(this.flashK, this.streaks.flash), this.fallout, show ? s : null); this.ui.scope(show && s.weapon === WP.sniper && ads > 0.8 && s.size < 2); this.ui.prompt(hint); this.ui.hud(this, ads);
    if (this.phase === "countdown") { const c = Math.ceil(this.clock); if (c !== this.countdownBeep && c <= 3 && c > 0) this.audio.play("beep", 0.8); this.countdownBeep = c; }
  }
  private tick(now: number) {
    const pressed = this.input.urgent, i = this.input.sample(DT); if (pressed) this.answered = performance.now() - pressed; if (!this.me || this.ended) return;
    this.net.command(this.predict.step(i, this.input.yaw, this.input.pitch, this.remote.viewTick, now));
    if (!this.predict.active) return;
    this.ownEvents(); const s = this.predict.cur, p = this.predict.prev;
    this.stepOff += stepHeight(p, s);
    for (let k = this.reloadCue.length - 1; k >= 0; k--) { const c = this.reloadCue[k]!; if (c[0] < 0 ? s.sinceShot >= -c[0] : s.reload <= 0 && c[1] !== "bolt") { if (c[0] < 0) { this.audio.play(c[1], 0.7, 0.8); this.reloadCue.splice(k, 1); continue; } this.reloadCue = []; break; } if (c[0] >= 0 && s.reloadDur - s.reload >= c[0]) { this.audio.play(c[1], 0.8); this.reloadCue.splice(k, 1); } }
    if (s.grounded && s.mode === MODE.walk && !s.ride) { this.stride += Math.hypot(s.x - p.x, s.z - p.z); if (this.stride > stepLength(s)) { this.stride = 0; this.steps++; if (s.size > 2) { this.audio.play("giantStep", 0.9, 0.95 + Math.random() * 0.1); this.shake = Math.max(this.shake, 0.55); this.view.effects.dust(s.x, s.y, s.z, 5, 0.7); } else this.footstep(s, s.crouched ? 0.1 : s.sprint ? 0.42 : 0.26, null); } }
    if (s.flashT > 0) this.view.effects.streak(s, s.vx, s.vz); if (s.spin > 0 && p.spin <= 0) this.audio.play("spin", 0.4);
  }
  private footstep(p: Vec3, gain: number, range: number | null, reach = 0.8) {
    const g = this.phys.castShot(p.x, p.y + 0.3, p.z, 0, -1, 0, reach), n = footSurface(g ? g.material : 3), rate = 0.92 + Math.random() * 0.16;
    if (range === null) this.audio.play(n, gain, rate); else this.audio.at(n, p, gain, range, rate);
  }

  /** Waiting, mouse free: standing lineup instead of first person. Warm-up still uses the match camera. */
  lobbyShowing() { return this.phase === "waiting" && !this.input.captured && !this.ended && !this.killcam.playing; }
  private drawLobby(dt: number, now: number) {
    if (this.lobby.active === false) this.view.clearPeople();
    if (this.state) this.lobby.sync(this.state, this.me, this.state.host);
    this.lobby.update(dt); this.lobby.camera(this.view.camera, now / 1000, settings.motion);
    this.view.camera.updateMatrixWorld(); this.audio.listener(this.view.camera.position, this.view.camera.rotation.y, this.view.camera.rotation.x);
    this.view.render(dt, this.phys, null, 0, 0); this.ui.overlay(0, 0, null); this.ui.scope(false); this.ui.lobbyHud(true); this.ui.lobbyLabels(this);
  }
  private people(dt: number, now: number, a01: number) {
    for (const id of [...this.view.actors.keys()]) if (id !== this.me && !this.remote.tracks.has(id)) { this.view.removeActor(id); this.strides.delete(id); }
    if (this.alive && this.predict.active && outside(this.predict.cur)) {
      const s = this.predict.cur, p = this.predict.prev, e = this.predict.error, a = this.view.actor(this.me, s.weapon), x = lerp(p.x, s.x, a01) + e.x, y = lerp(p.y, s.y, a01) + e.y, z = lerp(p.z, s.z, a01) + e.z;
      if (s.ride) { const v = this.view.machines.ride(this.me, s.ride, x, y, z, s.yaw, dt, p.ride === s.ride ? lerpAngle(p.rideYaw, s.rideYaw, a01) : s.rideYaw); this.streaks.engine(this.me, s.ride, s, v, true, now); }
      a.soldier.root.visible = true; a.soldier.update({ id: this.me, flags: (s.grounded ? FL.grounded : 0) | (s.giantT > 0 ? FL.giant : 0) | (s.flashT > 0 ? FL.flash : 0) | (s.megaT > 0 ? FL.mega : 0) | (s.crouched ? FL.crouch : 0) | (s.ride === RIDE.atv ? FL.atv : s.ride === RIDE.car ? FL.car : 0) | (s.juggT > 0 ? FL.juggernaut : 0), x, y, z, yaw: this.input.yaw, pitch: this.input.pitch, eye: s.eye, lean: s.lean, size: s.size, weapon: s.weapon }, dt);
    } else if (this.view.actors.has(this.me)) this.view.removeActor(this.me);
    for (const [id, t] of this.remote.tracks) {
      if (!t.shown || id === this.me) continue;
      const a = this.view.actor(id, t.out.weapon), e = t.out, s = a.soldier, visible = this.view.cull(a, e, this.phys, now);
      s.root.visible = visible; if (visible) s.update(e, dt); const kind = e.flags & FL.car ? RIDE.car : e.flags & FL.atv ? RIDE.atv : RIDE.none;
      if (kind) { this.streaks.engine(id, kind, e, this.view.machines.ride(id, kind, e.x, e.y, e.z, e.yaw, dt, null), false, now); continue; }
      let k = this.strides.get(id); if (!k) this.strides.set(id, (k = { d: 0, x: e.x, z: e.z, g: true }));
      if (e.flags & FL.flash && visible) this.view.effects.streak(e, 0, 0);
      const g = (e.flags & FL.grounded) !== 0, crouch = e.eye < 1.3, sprint = (e.flags & FL.sprint) !== 0; k.d += Math.min(1, Math.hypot(e.x - k.x, e.z - k.z)); k.x = e.x; k.z = e.z;
      if (g && !k.g) { this.audio.at(e.size > 2 ? "giantStep" : "land", e, e.size > 2 ? 1.3 : 0.6, e.size > 2 ? 70 : 20); if (e.size > 2) this.view.effects.slam(e, 2.5); } k.g = g;
      if (g && !(e.flags & FL.slide) && k.d > strideLength({ crouched: crouch, sprint, size: e.size })) { k.d = 0; if (e.size > 2) { this.audio.at("giantStep", e, 1.2, 70); this.view.effects.dust(e.x, e.y, e.z, 5, 0.7); const d = Math.hypot(e.x - this.view.camera.position.x, e.z - this.view.camera.position.z); this.shake = Math.max(this.shake, clamp(0.7 - d / 45, 0, 0.6)); continue; } this.footstep({ x: e.x, y: e.y, z: e.z }, sprint ? 1.25 : 0.95, crouch ? SOUND.crouchStep : sprint ? SOUND.sprintStep : SOUND.footstep); }
    }
  }
  private talk(now: number) {
    const c = this.view.camera.position, self = { x: c.x, y: c.y, z: c.z, alive: this.alive };
    this.voice.update(this.state, now, this.input.talk, self, (id) => this.speaker(id, now), (a, b) => this.phys.clear(a.x, a.y, a.z, b.x, b.y, b.z));
  }
  static readonly voiceRange = VOICE.maxDistance;

  private eyeA = new THREE.Vector3(); private eyeB = new THREE.Vector3();
  private camera(dt: number, a: number, b: number, now: number) {
    const cam = this.view.camera, s = this.predict.cur, p = this.predict.prev;
    if (this.alive && this.predict.active && outside(s)) {
      const d = viewDir(this.input.yaw, this.input.pitch), e = this.predict.error; eyePosition(p, this.eyeA); eyePosition({ ...s, yaw: this.input.yaw }, this.eyeB); this.eyeB.lerpVectors(this.eyeA, this.eyeB, a); this.eyeB.x += e.x; this.eyeB.y += e.y; this.eyeB.z += e.z;
      const far = s.ride && s.size < 2 ? 5.4 : 3.4 * s.size, r = this.phys.rayDistance(this.eyeB.x, this.eyeB.y, this.eyeB.z, -d.x, -d.y, -d.z, far + 0.2), l = r < 0 ? far : Math.max(0.4, r - 0.25);
      cam.position.set(this.eyeB.x - d.x * l, this.eyeB.y - d.y * l + (s.ride ? 0.55 : 0.35 * s.size), this.eyeB.z - d.z * l);
      cam.rotation.set(this.input.pitch, this.input.yaw, 0); this.view.setFov(settings.fov + 6 + (s.ride ? Math.hypot(s.vx, s.vz) * 0.5 : 0)); this.input.zoom = 1;
    } else if (this.alive && this.predict.active) {
      eyePosition(p, this.eyeA); eyePosition({ ...s, yaw: this.input.yaw }, this.eyeB); cam.position.lerpVectors(this.eyeA, this.eyeB, a);
      const e = this.predict.error; cam.position.x += e.x; cam.position.y += e.y; cam.position.z += e.z;
      this.stepOff *= Math.exp(-15 * dt); this.landV += (-this.landDip * 220 - this.landV * 20) * dt; this.landDip += this.landV * dt; cam.position.y += -this.stepOff + this.landDip * 0.22;
      const ads = lerp(p.ads, s.ads, b), lean = lerp(p.lean, s.lean, b), limp = s.leg > 0.2 && s.grounded ? Math.sin(this.stride * 3.4) * 0.012 * s.leg * Math.min(1, Math.hypot(s.vx, s.vz)) : 0;
      // Exactly the direction the simulation fires along: view plus recoil plus sway
      cam.rotation.set(clamp(this.input.pitch + lerp(p.recP + p.swP, s.recP + s.swP, b), -1.56, 1.56), this.input.yaw + lerp(p.recY + p.swY, s.recY + s.swY, b), leanRoll(lean) + limp);
      // A head and shoulders carrying it: steps, strafing and recoil roll the view about the aim line and never shift the aim
      const mo = settings.motion * (1 - ads * 0.85), sp = s.grounded ? Math.hypot(s.vx, s.vz) : 0, side = s.vx * Math.cos(this.input.yaw) - s.vz * Math.sin(this.input.yaw), q = 1 - Math.exp(-9 * dt);
      this.tilt += (clamp(side / 5, -1, 1) * -0.013 - this.tilt) * q; this.pace += (sp - this.pace) * q; this.gait = (this.steps + Math.min(1, this.stride / stepLength(s))) * Math.PI; // Each dip of the view is a footfall you hear
      const sl = s.mode === MODE.slide ? 1 : 0; this.slideK += (sl - this.slideK) * (1 - Math.exp(-(sl ? 13 : 8) * dt)); cam.rotation.z += this.slideK * (0.045 + Math.sin(now * 0.055) * 0.0022) * settings.motion; if (sl && Math.random() < dt * 26) this.view.effects.dust(s.x, s.y, s.z, 1); this.jolt *= Math.exp(-14 * dt);
      this.view.vm.gait = this.gait; const amt = Math.min(1.5, this.pace / 4.2); cam.position.y -= Math.abs(Math.cos(this.gait)) * 0.022 * amt * mo * s.size; cam.rotation.z += (this.tilt + Math.sin(this.gait) * 0.0045 * amt + Math.sin(now * 0.0011) * 0.0012) * mo + this.jolt * 0.012 * settings.motion;
      const sprint = s.flashT > 0 ? 26 : s.sprint === 2 ? 6 : s.sprint ? 3 : s.mode === MODE.slide ? 6 : s.size > 2 ? 6 : 0, zoom = WEAPONS[s.weapon]!.zoom; this.fovKick += (sprint - this.fovKick) * (1 - Math.exp(-9 * dt));
      const k = ads * ads * (3 - 2 * ads); this.punch *= Math.exp(-11 * dt); this.view.setFov(lerp(settings.fov + this.fovKick - this.punch * 1.8, Math.min(settings.fov, 90) * zoom, k)); this.input.zoom = lerp(1, zoom * settings.adsSensitivity, k);
    } else {
      const watching = this.watchingOthers, target = watching || this.phase !== "live" && !this.killer ? this.watchTarget() : this.remote.tracks.get(this.killer)?.out ?? null; this.input.zoom = 1;
      if (watching && target) {
        const d = viewDir(this.input.yaw, this.input.pitch), h = this.eyeA.set(target.x, target.y + target.eye * target.size + 0.15, target.z), far = 2.8 * target.size, r = this.phys.rayDistance(h.x, h.y, h.z, -d.x, -d.y, -d.z, far + 0.2), l = r < 0 ? far : Math.max(0.3, r - 0.2);
        cam.position.set(h.x - d.x * l, h.y - d.y * l, h.z - d.z * l); cam.rotation.set(this.input.pitch, this.input.yaw, 0); this.view.setFov(56);
      } else if (this.deathAt) {
        const t = clamp((now - this.deathAt) / 700, 0, 1), k = t * t * (3 - 2 * t), up = this.phys.rayDistance(this.deathPos.x, this.deathPos.y, this.deathPos.z, 0, 1, 0, 1.4); cam.position.copy(this.deathPos); cam.position.y += (up < 0 ? 0.9 : Math.max(0, up - 0.3)) * k;
        if (target) { const yaw = Math.atan2(-(target.x - cam.position.x), -(target.z - cam.position.z)), dp = Math.atan2(target.y + 1.2 - cam.position.y, Math.hypot(target.x - cam.position.x, target.z - cam.position.z)); const w = Math.atan2(Math.sin(yaw - cam.rotation.y), Math.cos(yaw - cam.rotation.y)), q = 1 - Math.exp(-5 * dt); cam.rotation.set(lerp(cam.rotation.x, dp, q), cam.rotation.y + w * q, lerp(cam.rotation.z, 0, q)); }
        this.view.setFov(settings.fov);
      } else { this.menuCamera(dt, false); return; }
    }
    this.shake *= Math.exp(-5.5 * dt); if (this.shake > 0.01) { const k = this.shake * 0.014 * (0.3 + 0.7 * settings.motion); cam.rotation.x += Math.sin(now * 0.071) * k; cam.rotation.y += Math.sin(now * 0.053 + 1) * k; cam.rotation.z += Math.sin(now * 0.061 + 2) * k * 1.4; }
    cam.updateMatrixWorld(); this.audio.listener(cam.position, cam.rotation.y, cam.rotation.x); this.audio.surroundings(this.view.indoors, this.alive ? this.health : 100, now);
  }
  private fovKick = 0; private tilt = 0; private pace = 0; private gait = 0; private steps = 0; private slideK = 0; private jolt = 0;
  /** On screen and still in the match. The dead and the departed lose their track. */
  private canWatch = (id: number) => !!this.remote.tracks.get(id)?.shown && this.rowOf(id)?.connected !== false;
  /** Stays with the same person for as long as they last, then moves on to the next. */
  private watchTarget(): EntitySample | null { if (!this.canWatch(this.watch)) { const id = this.remote.cycle(this.watch, 1, this.canWatch); if (!id) return null; this.watch = id; } return this.remote.tracks.get(this.watch)?.out ?? null; }
  /** Whom to watch can be chosen: not during the death camera, replays or the end screen. */
  get canSwitchWatch() { return this.watchingOthers && !this.ended && !this.killcam.playing; }
  cycleWatch(dir: -1 | 1) { if (this.canSwitchWatch && this.input.captured) this.watch = this.remote.cycle(this.watch, dir, this.canWatch) || this.watch; }
  /** Name of the person being watched, if there is one. */
  get watching() { return this.canSwitchWatch && this.canWatch(this.watch) ? this.nameOf(this.watch, "") : ""; }

  /** Slow pass over the base behind the menus. */
  private menuCamera(dt: number, draw = true) {
    this.menuT += dt; const t = this.menuT * 0.035 + 0.55, cam = this.view.camera;
    cam.position.set(20 + Math.cos(t) * 62, 27 + Math.sin(t * 1.7) * 3, 15 + Math.sin(t) * 52); cam.up.set(0, 1, 0); cam.lookAt(20, 8, 15); cam.updateMatrixWorld(); this.view.setFov(66);
    this.view.loose.update(dt, performance.now(), cam.position, this.phys, () => false); if (draw) { this.view.render(dt, this.phys, null, 0, 0); this.ui.scope(false); }
  }
  /** Markers over people: whoever is talking, and everyone when watching. */
  *markers(): Generator<{ id: number; x: number; y: number; name: string; dist: number; talking: boolean }> {
    const c = this.view.camera.position, now = performance.now();
    for (const [id, t] of this.remote.tracks) {
      if (!t.shown) continue; const e = t.out, talking = this.voice.speaking(id, now); if (!talking && !this.watchingOthers) continue;
      const p = this.view.project(e.x, e.y + (e.eye + 0.42) * e.size, e.z); if (!p) continue;
      yield { id, x: p.x, y: p.y, name: this.nameOf(id, ""), dist: Math.hypot(e.x - c.x, e.z - c.z), talking };
    }
  }
  /** What the little map shows besides walls. Enemies appear only when they have just given themselves away. */
  *contacts(): Generator<{ x: number; z: number; yaw: number; fade: number }> {
    const now = performance.now(), uav = this.alive && this.predict.cur.uavT > 0;
    for (const d of this.view.machines.pack()) if (d.owner !== this.me && this.alive) yield { x: d.pos.x, z: d.pos.z, yaw: 0, fade: 0.6 };
    for (const [id, t] of this.remote.tracks) { if (!t.shown) continue; const e = t.out, until = this.watchingOthers || uav || e.flags & FL.giant ? now + 1e4 : this.pings.get(id) ?? 0; if (until > now) yield { x: e.x, z: e.z, yaw: e.yaw, fade: Math.min(1, (until - now) / 700) }; }
  }
  private feelPickup(kind: string) {
    const gear = kind === "med" || kind === "armor" || kind === "core";
    this.audio.play(gear ? kind : "pickup", 0.95, 1.05); this.ui.pickup(ITEMS[kind as keyof typeof ITEMS]?.name ?? kind, kind); this.punch = 0.7; this.view.effects.burst(this.predict.cur, gear ? (kind === "core" ? 0xffb347 : kind === "armor" ? 0x7fb8ff : 0x7fe0a0) : 0xffd08a);
  }
  useHint(): string {
    if (!this.alive || !this.predict.active) return "";
    const me: Taker = { id: this.me, health: this.health, sim: this.predict.cur }, key = this.input.usingPad ? "D-pad" : "E", drive = this.streaks.hint(this.predict.cur, key); if (drive) return drive;
    for (const r of this.view.loose.mine()) if (canTakeAxe(me, r)) return `[${key}] Pick up Tomahawk`;
    const items = this.map.items;
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!; if (this.view.loose.taken(i) || !canTakeItem(me, it)) continue;
      return `[${key}] Pick up ${ITEMS[it.kind].name}`;
    }
    for (const d of this.view.loose.drops()) if (canTakeDrop(me, d)) return `[${key}] Pick up ${WEAPONS[d.weapon]?.name ?? "weapon"}`;
    return "";
  }
  radiusOf(i: number) { return this.zone ? blastRadius(this.zone, this.zone.blasts[i]!, this.zoneTime) : 0; }
  debug() { const n = performance.now(); return { fps: Math.round(this.fps), rtt: Math.round(this.predict.rtt), corrections: this.predict.corrections, answered: +this.answered.toFixed(1), snaps: this.snaps, stale: Math.round(n - this.lastSnapshot), draws: this.view.renderer.info.render.calls, tris: this.view.renderer.info.render.triangles, scale: this.view.renderScale, preset: this.view.quality.preset, lobby: this.lobby.active ? this.lobby.count : 0, map: this.map.id, voice: this.voice.links }; }
  static readonly buttons = BTN;
}

const compass = (dx: number, dz: number) => ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round((Math.atan2(dx, -dz) / Math.PI) * 4 + 8) % 8]!;
export const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
