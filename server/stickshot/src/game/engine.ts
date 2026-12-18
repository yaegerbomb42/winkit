import { GameAudio } from "./audio";
import {
  drawBackground,
  drawBullets,
  drawCore,
  drawDecals,
  drawEnemy,
  drawExit,
  drawHostage,
  drawHud,
  drawParticles,
  drawDamageNumbers,
  drawPickup,
  drawPlatforms,
  drawPlates,
  drawPlayer,
  drawProps,
  drawReticle,
  drawSpikes,
  drawCompanionDrone,
  drawBossTelegraph,
  drawHazard,
  type Cam,
} from "./draw";
import { Input } from "./input";
import { bonusLabel, MISSIONS, firstMission, missionById } from "./missions";
import { loadSave, writeSave, type SaveData } from "./save";
import { operativeDefFor } from "./operatives/OperativeRegistry";
import { COMPANIONS } from "./companions/CompanionRegistry";
import { validateLevelForLoad } from "./levelValidation";
import { warnOnce } from "./core/logOnce";
import type { GameSnapshot } from "../coop";
import { DynamicLightingEngine } from "./environment/DynamicLightingEngine";
import { BIOMES, type BiomeAtmosphere } from "./environment/Biomes";

/**
 * BIOMES is keyed by biome id (blacksite_lab, …) while levels carry a
 * ThemeId (lab, …): index by the biome's own theme instead. Themes with no
 * biome (keep / rain / railyard) fall back to blacksite_lab at the call site.
 */
const BIOME_BY_THEME: Record<string, BiomeAtmosphere> = Object.fromEntries(
  Object.values(BIOMES).map((b) => [b.theme, b]),
);
import { WeaponTraitManager } from "./weapons/WeaponTraitManager";
import {
  AIR_DRAG,
  APEX_GRAVITY,
  BLOOM_ADD,
  BLOOM_DECAY,
  BLOOM_MAX,
  BOOST_VY,
  COYOTE,
  DASH_CD,
  DASH_SPEED,
  DASH_TIME,
  ENEMY_BULLET_SPEED,
  FRICTION,
  GRAVITY_DOWN,
  GRAVITY_UP,
  HEADSHOT_ZONE,
  INVULN,
  JUMP_BUFFER,
  JUMP_VEL,
  MAX_FALL,
  MAX_RUN,
  MOVE_ACCEL,
  MOVE_ACCEL_AIR,
  MAX_ARMOR,
  OVERDRIVE_TIME,
  PLAYER_H,
  PLAYER_HP,
  PLAYER_W,
  SLIDE_H,
  SLIDE_SPEED,
  SLIDE_TIME,
  SLOWMO_SCALE,
  SLOWMO_TIME,
  SNIPER_AIM,
  SNIPER_BULLET_SPEED,
  SNIPER_LOCK,
  STEP,
  WALL_JUMP_LOCK,
  WALL_JUMP_VX,
  WALL_JUMP_VY,
  WALL_SLIDE_MAX,
  WEAPONS,
  WEAPON_ORDER,
  type Bullet,
  type BulletKind,
  type Core,
  type Decal,
  type Enemy,
  type EnemyKind,
  type HazardState,
  type Hostage,
  type HudSnapshot,
  type Level,
  type MissionDef,
  type MissionKind,
  type Mode,
  type Particle,
  type Pickup,
  type Platform,
  type Player,
  type Plate,
  type Rect,
  type WeaponDef,
  type WeaponId,
} from "./types";
import { aabb, clamp, solidPointAt, resolveX as resolveAxisX, resolveY as resolveAxisY } from "./geometry";
import { SeededRandom } from "./core/SeededRandom.ts";
import { RunSeed, type SeedRecord } from "./core/RunSeed.ts";
import { SpatialGrid, sortUnique } from "./core/SpatialGrid.ts";
import { getSectorHazard, type SectorHazard } from "./environment/SectorHazards.ts";
import { resolveEngineWeaponDef } from "./weapons/WeaponRegistry.ts";
import { ENEMY_REGISTRY, engineStatsFor, type EngineEnemyStats } from "./enemies/EnemyRegistry.ts";
import { EnemyAIController } from "./enemies/EnemyAIController.ts";
import { AugmentationManager, type ComputedAugmentationStats } from "./augmentations/AugmentationManager.ts";
import { BOSS_ROSTER } from "./bosses/BossRoster.ts";
import type { BossController } from "./bosses/BossFramework.ts";
import { EventBus } from "./core/EventBus.ts";
import { feelDirector } from "./feel/FeelDirector.ts";

function fmtTime(t: number) {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = (s - m * 60).toFixed(1);
  return `${m}:${r.padStart(4, "0")}`;
}

/** Engine-unit stats for one kind. Single resolver owns the fallback chain (see EnemyRegistry.engineStatsFor); the hand-tuned core table lives there too. */
function enemyBox(kind: EnemyKind): EngineEnemyStats {
  return engineStatsFor(kind);
}

/** Boss missiles reuse the bullet pool with fixed ordnance stats. */
const MISSILE = { gravity: 780, blast: 64, fuse: 2.4, bounces: 0 } as const;

/** Snapshot of the controls for one stick figure (P1 local, partners remote). */
type Ctl = {
  move: number;
  jump: number;
  jumpHeld: boolean;
  dash: boolean;
  down: boolean;
  fire: boolean;
  /** World-space aim point. */
  aimX: number;
  aimY: number;
  mouseAim: boolean;
};

/** Raw relayed input from a remote player (aim as 0..1 viewport fractions). */
export type RemoteInput = { left: boolean; right: boolean; jump: boolean; dash: boolean; fire: boolean; aimX: number; aimY: number };

/** Most online partners the host simulates (host + 3 = 4 players). */
export const MAX_PARTNERS = 3;

/** Stick colours by player slot (0 = host). */
export const PLAYER_SLOT_COLORS: readonly string[] = ["#f3f0e8", "#80ceff", "#ffb347", "#b48cff"];

/** One online co-op partner, simulated by the host. */
type Partner = {
  slot: number;
  player: Player;
  color: string;
  name: string;
  remote: RemoteInput | null;
  prevJump: boolean;
  prevDash: boolean;
  /** Seconds until this downed partner gets back up. */
  down: number;
};

/** Sink for kill / progression events (GameEngineFacade when attached). */
export interface KillSink {
  handlePlayerKill(data: { enemyKind: string; isHeadshot: boolean; weaponId: string; x: number; y: number }): void;
  handleBossDefeat(bossId: string): void;
  handleRoomClear(roomId: string, roomType: string): void;
}

/** Registry damage (RPG scale) -> engine hearts: 100 HP = 5 hearts. */
export const HAZARD_HEARTS_PER_DAMAGE = 1 / 20;
/** A hazard tick this heavy (or slower than this interval) gets a telegraph. */
export const HAZARD_TELEGRAPH_DAMAGE = 8;
export const HAZARD_TELEGRAPH_WINDOW_S = 0.5;

/**
 * Expedition room load (Wave 0.1): everything loadExpeditionLevel needs
 * beyond the Level itself. HP/armor are engine units (hearts / plates);
 * the run layer (ExpeditionEngine) converts to and from its 0–100 scale.
 */
export interface ExpeditionLoadOptions {
  roomName: string;
  floor: number;
  /** 'exterminate' opens the door when the roster is empty; 'boss' when the mech dies; 'extract' is open from the start. */
  kind: MissionKind;
  hp: number;
  maxHp: number;
  armor: number;
  weapon: WeaponId;
  /** Kind-required mission fields for the synthetic expedition mission (collect collectNeed, race timeLimit, survive/defend surviveTime). Required by load-time validation when the kind needs them. */
  collectNeed?: number;
  timeLimit?: number;
  surviveTime?: number;
  /** Run's active augmentations (augmentId -> stacks); applied to damage/speed/HP. */
  augmentations?: Record<string, number>;
  /** Run seed: the engine re-roots its sim RNG from it for replayability. */
  runSeed?: number;
  /** Player reached the room exit: run layer shows draft / map / merchant. */
  onExit: () => void;
  /** Player died: run layer shows the defeat screen. */
  onDefeated: () => void;
}

interface ExpeditionSession {
  onExit: () => void;
  onDefeated: () => void;
}

export class StickshotGame {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  input = new Input();
  audio = new GameAudio();
  mission: MissionDef = firstMission();
  level: Level = firstMission().build();
  player!: Player;
  enemies: Enemy[] = [];
  bullets: Bullet[] = [];
  particles: Particle[] = [];
  pickups: Pickup[] = [];
  mode: Mode = "title";
  score = 0;
  combo = 0;
  comboTimer = 0;
  kills = 0;
  best = 0;
  muted = false;
  reduced = false;
  acc = 0;
  time = 0;
  missionTime = 0;
  lastTs = 0;
  raf = 0;
  cam: Cam = { x: 0, y: 0, w: 1280, h: 720 };
  trauma = 0;
  hitstop = 0;
  cssW = 1280;
  cssH = 720;
  zoom = 1;
  decals: Decal[] = [];
  /** Shooting telemetry: shots fired, shots on target, headshot hits. */
  shotsFired = 0;
  shotsHit = 0;
  headshots = 0;
  spawnedCount = 0;
  onHud: (h: HudSnapshot) => void;
  private onAutoPause: () => void = () => {};
  /** Countdown to the next low-HP heartbeat thump. */
  private heartCd = 0;
  /** Kill streak within a short window, for dopamine banners. */
  private streak = 0;
  private streakTimer = 0;
  private lastHudKey = "";
  private stepAcc = 0;
  private spikeBoxes: Array<Rect & { src: Rect }> = [];
  private particleCursor = 0;
  private bulletCursor = 0;
  private decalCursor = 0;
  // ── Hardening: per-tick caches + broadphase grids ─────────────────────
  // All of these are derived state, rebuilt from the live arrays — never a
  // second source of truth. Counts are memoized per sim tick and invalidated
  // by the engine methods that mutate enemies/pickups/hostages; the sim
  // tick stamp also bounds them, so a cache can never survive into a later
  // tick (test helpers that poke the arrays directly run between ticks).
  private simTick = 0;
  private countsCache = {
    tick: -1,
    enemyLen: -1,
    alive: 0,
    intel: 0,
    targetsAlive: 0,
    mechAlive: 0,
    genAlive: 0,
    hostagesFreed: 0,
    valid: false,
  };
  /** Cached objective() result + the key it was computed from. */
  private objectiveCache = { key: "", objective: "", detail: "" };
  /** Mass per enemy kind, resolved once (enemyBox falls back to the registry). */
  private massByKind = new Map<string, number>();
  /** Broadphase grids, rebuilt each tick from live positions. */
  private enemyGrid = new SpatialGrid(64);
  private platformGrid = new SpatialGrid(128);
  /** Sim tick the bullet grids were last built for. */
  private bulletGridsTick = -1;
  /** Scratch candidate lists (reused, never held across calls). */
  private queryScratch: number[] = [];
  /** Platform index for solidAt: static-platform grid + moving/bounce subsets. */
  private platIndexLevel: Level | null = null;
  private platIndexPlatforms: Platform[] | null = null;
  private platIndexCount = -1;
  private platMoving: Platform[] = [];
  private platBounce: Platform[] = [];
  /** Cached actors() arrays (player object identity changes per world load). */
  private actorsSolo: Player[] = [];
  private hudGate = {
    mode: "title" as Mode,
    hp: -1,
    score: -1,
    combo: -1,
    muted: false,
    kills: -1,
    enemiesAlive: -1,
    intelTaken: -1,
    exitOpen: true,
    bonusDone: false,
    selectedId: "",
    tenth: -1,
    armor: -1,
    odTenth: -1,
    hazardId: "",
    hazardSlowed: false,
    hazardTenth: -1,
  };
  private running = false;
  private idSeq = 1;
  private save: SaveData;
  private waveI = 0;
  private exitOpen = true;
  private doorAnnounced = false;
  private tookHit = false;
  private starsNow = 0;
  private selectedId = firstMission().id;
  /** Per-event runtime state, indexed alongside level.events. */
  private events: { fired: boolean; timer: number }[] = [];
  /**
   * Online co-op partners (slots 1..3), simulated locally by the host from
   * relayed input. Slot 0 is always the host's own `player`.
   */
  private partners: Partner[] = [];
  private hostageList: Hostage[] = [];
  private coreObj: Core | null = null;
  private plates: (Plate & { pressed: boolean })[] = [];
  private gateGroups = 0;
  private gateOpen: boolean[] = [];
  private slowmo = 0;
  /** UI: seconds of weapon-switch flash on the hotbar. */
  private weaponFlash = 0;
  private plateCd = 0;
  private coreHitCd = 0;
  private wallDustCd = 0;
  private slideDustCd = 0;
  private lighting: DynamicLightingEngine = new DynamicLightingEngine();
  /** Live expedition session, set by loadExpeditionLevel; null in campaign. */
  private expedition: ExpeditionSession | null = null;
  // ── Wave 0.5 determinism ──────────────────────────────────────────────
  // Two independent streams, both forked from one recorded run seed:
  // simRng drives combat/AI/drops (replayable); visualRng drives particles,
  // shake and fireworks (cosmetic only — it can never perturb the sim).
  private runSeed: RunSeed = new RunSeed();
  private simRng: SeededRandom = this.runSeed.fork("sim");
  private visualRng: SeededRandom = this.runSeed.fork("visual");
  // ── Wave 0.2 hazard state ─────────────────────────────────────────────
  /** Resolved hazard def for the current level (undefined = no hazard). */
  private hazardDef: SectorHazard | undefined = undefined;
  /** Seconds until the next hazard damage tick (reset when leaving the zone). */
  private hazardNextTickIn = 0;
  private hazardInside = false;
  private hazardSlowed = false;
  /** Test / future-hazard overrides, consulted before SECTOR_HAZARDS. */
  private hazardOverrides: Map<string, SectorHazard> = new Map();
  // ── Wave 0.4 registry wiring ──────────────────────────────────────────
  /** Kill/progression sink (GameEngineFacade), attached by main.ts. */
  private killSink: KillSink | null = null;
  /** Live roster-boss controllers, keyed by spawned enemy id. */
  private bossControllers: Map<number, BossController> = new Map();
  /** Weapon def actually firing (core WeaponId or a registry weapon id). */
  private activeWeaponDefId: string = "rifle";
  /** Computed augmentation stats + the engine multipliers derived from them. */
  private augStats: ComputedAugmentationStats | null = null;
  private augIds: string[] = [];
  private augDamageMul = 1;
  private augFireRateMul = 1;
  private augSpeedMul = 1;
  private augCritChance = 0;
  private augCritMul = 1;
  private augHeadshotMul = 1;
  private augSplashMul = 1;
  private augGrenadeMul = 1;
  private augDashCdMul = 1;
  private augJumpMul = 1;
  private augRegen = 0;
  private augHpBonusHearts = 0;
  private augArmorBonusPlates = 0;
  /** Player max HP in hearts, including augmentation bonus. */
  private playerMaxHp = PLAYER_HP;

  constructor(canvas: HTMLCanvasElement, onHud: (h: HudSnapshot) => void, seed?: number | string) {
    if (seed !== undefined) this.setRunSeed(seed, "campaign");
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D is not available");
    this.ctx = ctx;
    this.onHud = onHud;
    this.save = loadSave();
    this.best = this.save.best;
    this.muted = this.save.muted;
    this.audio.setMuted(this.muted);
    this.reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    this.audio.setReducedMotion(this.reduced);
    // Auto-pause so you can't be killed while the tab is in the background.
    const autoPause = () => {
      if (document.hidden && this.mode === "playing") {
        this.mode = "paused";
        this.emitHud(true);
      }
    };
    this.onAutoPause = autoPause;
    document.addEventListener("visibilitychange", autoPause);
    this.resetWorld(firstMission().id);
    this.input.attach(canvas);
    this.resize();
    this.wireControlsTest();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    const loop = (ts: number) => {
      if (!this.running) return;
      const dt = Math.min(0.1, (ts - this.lastTs) / 1000);
      this.lastTs = ts;
      this.frame(dt);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    this.emitHud(true);
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.input.detach();
    void this.audio.close();
    document.removeEventListener("visibilitychange", this.onAutoPause);
    if (window.__controlsTest) delete window.__controlsTest;
  }

  // ── Wave 0.5: run seed / determinism ───────────────────────────────────

  /** (Re)root both RNG streams from a seed. Visual stream is forked separately. */
  setRunSeed(seed: number | string, context = "campaign") {
    this.runSeed = new RunSeed(seed, context);
    this.simRng = this.runSeed.fork("sim");
    this.visualRng = this.runSeed.fork("visual");
  }

  /** Numeric run seed, for the HUD / replay verification. */
  getRunSeed(): number {
    return this.runSeed.seed;
  }

  /** Full seed record for replay / speedrun verification. */
  getSeedRecord(): SeedRecord {
    return this.runSeed.toRecord();
  }

  /** Seeded sim stream (combat/AI/drops). Tests may read its state. */
  getSimRng(): SeededRandom {
    return this.simRng;
  }

  /** Visual-only stream (particles/shake/fireworks) — never sim input. */
  getVisualRng(): SeededRandom {
    return this.visualRng;
  }

  // ── Wave 0.4: facade / registry wiring ─────────────────────────────────

  /** Attach the kill/progression sink (GameEngineFacade, from main.ts). */
  attachFacade(sink: KillSink | null) {
    this.killSink = sink;
  }

  /**
   * Resolve any weapon id to its engine-scale def: the 5 live core
   * weapons verbatim, anything else scaled from WEAPON_REGISTRY.
   */
  weaponDefFor(id: string): WeaponDef | undefined {
    return resolveEngineWeaponDef(id);
  }

  /**
   * Equip a registry weapon (e.g. a sandbox / merchant unlock). Returns
   * false for unknown ids and leaves the current weapon untouched.
   */
  equipRegistryWeapon(id: string): boolean {
    const def = resolveEngineWeaponDef(id);
    if (!def) return false;
    this.activeWeaponDefId = id;
    this.player.charge = 0;
    this.player.heat = 0;
    this.player.fireCd = Math.max(this.player.fireCd, 0.14);
    this.weaponFlash = 1;
    return true;
  }

  /** Weapon def id currently firing (core id or registry id). */
  getActiveWeaponDefId(): string {
    return this.activeWeaponDefId;
  }

  /**
   * Apply a run's active augmentations to the live sim: damage / speed /
   * fire-rate / crit multipliers take effect immediately; HP / armor
   * bonuses raise max HP / plates (deltas only, so re-applying the same
   * set is a no-op). Call with {} to clear.
   */
  applyAugmentations(activeAugmentations: Record<string, number>) {
    const { stats, modifiers } = AugmentationManager.computeEngineStats(activeAugmentations);
    this.augStats = stats;
    this.augIds = Object.keys(activeAugmentations);
    this.augDamageMul = modifiers.damageMul;
    this.augFireRateMul = modifiers.fireRateMul;
    this.augSpeedMul = modifiers.speedMul;
    this.augCritChance = modifiers.critChance;
    this.augCritMul = modifiers.critDamageMul;
    this.augHeadshotMul = modifiers.headshotMul;
    this.augSplashMul = modifiers.splashMul;
    this.augGrenadeMul = modifiers.grenadeMul;
    this.augDashCdMul = modifiers.dashCooldownMul;
    this.augJumpMul = modifiers.jumpMul;
    this.augRegen = modifiers.healthRegenPerSec;
    const hpDelta = modifiers.hpBonusHearts - this.augHpBonusHearts;
    this.augHpBonusHearts = modifiers.hpBonusHearts;
    this.playerMaxHp = PLAYER_HP + this.augHpBonusHearts;
    if (hpDelta > 0 && this.player) this.player.hp = Math.min(this.playerMaxHp, this.player.hp + hpDelta);
    const armorDelta = modifiers.armorBonusPlates - this.augArmorBonusPlates;
    this.augArmorBonusPlates = modifiers.armorBonusPlates;
    if (armorDelta > 0 && this.player) {
      this.player.armor = Math.min(MAX_ARMOR, this.player.armor + armorDelta);
    }
    this.emitHud(true);
  }

  /** Computed augmentation stats currently applied (null = none). */
  getAugmentationStats(): ComputedAugmentationStats | null {
    return this.augStats;
  }

  /** Active augmentation ids (for the HUD augment bar). */
  getAugmentIds(): string[] {
    return [...this.augIds];
  }

  // ── Wave 0.2: hazard registration ──────────────────────────────────────

  /**
   * Register a hazard def that does not (yet) live in SECTOR_HAZARDS.
   * The sim resolves through hazardDefFor(), so a new registry entry —
   * or a test double — works with no further engine changes.
   */
  registerHazardDef(def: SectorHazard) {
    this.hazardOverrides.set(def.id, def);
  }

  /** Resolve a hazard id: test/override defs first, then the registry. */
  hazardDefFor(id: string): SectorHazard | undefined {
    return this.hazardOverrides.get(id) ?? getSectorHazard(id);
  }

  /** Live hazard state for the HUD / draw layer (undefined = no hazard). */
  getHazardState(): HazardState | undefined {
    if (!this.hazardDef || !this.level.hazard) return undefined;
    return {
      id: this.hazardDef.id,
      name: this.hazardDef.name,
      nextTickIn: this.hazardDef.damagePerTick ? Math.max(0, this.hazardNextTickIn) : 0,
      slowed: this.hazardSlowed,
      inside: this.hazardInside,
    };
  }

  /** True while the arc-surge-style burst telegraph is showing. */
  isHazardTelegraphing(): boolean {
    const def = this.hazardDef;
    if (!def || !def.damagePerTick || !this.hazardInside) return false;
    return this.isBurstHazard(def) && this.hazardNextTickIn <= HAZARD_TELEGRAPH_WINDOW_S;
  }

  private isBurstHazard(def: SectorHazard): boolean {
    return (def.damagePerTick ?? 0) >= HAZARD_TELEGRAPH_DAMAGE || (def.tickIntervalMs ?? 0) >= 1500;
  }

  /** Toggle fullscreen on the game's document root (F key). */
  toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else {
      void document.documentElement.requestFullscreen?.().catch((err) => {
        console.warn("[engine] fullscreen request failed:", err);
      });
    }
  }

  unlock() {
    this.audio.unlock();
    this.audio.startMusic();
  }

  play(id?: string) {
    this.audio.unlock();
    this.audio.startMusic();
    const mid = id ?? this.selectedId;
    const idx = MISSIONS.findIndex((m) => m.id === mid);
    if (idx < 0 || idx > this.save.unlocked) {
      this.openSelect();
      return;
    }
    this.resetWorld(mid);
    this.mode = "playing";
    this.emitHud(true);
  }

  openSelect() {
    this.audio.unlock();
    this.audio.startMusic();
    const id = this.pickDefaultSelect();
    this.selectedId = id;
    this.resetWorld(id);
    this.mode = "select";
    this.emitHud(true);
  }

  preview(id: string) {
    this.selectedId = id;
    const idx = MISSIONS.findIndex((m) => m.id === id);
    if (idx >= 0 && idx <= this.save.unlocked) this.resetWorld(id);
    this.mode = "select";
    this.emitHud(true);
  }

  deploy() {
    this.play(this.selectedId);
  }

  retry() {
    // In an expedition the campaign retry path is meaningless (there is no
    // mission id to replay) — hand control to the run layer instead, which
    // shows the defeat screen. The defeat screen is already up in the
    // normal death flow; this just makes the confirm key do the same.
    if (this.expedition) {
      this.expedition.onDefeated();
      return;
    }
    this.play(this.mission.id);
  }

  // ── Expedition (Wave 0.1) ──────────────────────────────────────────────

  /**
   * Expedition entry point: loads a procedural room Level without touching
   * campaign state, and carries the run's player state (HP hearts / armor
   * plates / weapon) across rooms instead of resetting to the mission
   * defaults. Replaces the old `(game as any).level = ...;
   * resetWorld('alley')` hack in main.ts.
   *
   * Does not unlock audio — the caller (a user gesture, e.g. Embark)
   * should call unlock() first. Headless tests can load rooms without it.
   */
  loadExpeditionLevel(level: Level, opts: ExpeditionLoadOptions) {
    const mission: MissionDef = {
      id: "expedition",
      no: opts.floor,
      name: opts.roomName,
      codename: "Expedition",
      brief: "Clear the room, then take the door to the next sector node.",
      situation: "Fracture Zone sector node.",
      goal: opts.kind === "boss" ? "Break the mech, then extract." : "Clear the room, then take the door.",
      threat: "Procedural hostiles.",
      kind: opts.kind,
      parTime: 300,
      collectNeed: opts.collectNeed,
      timeLimit: opts.timeLimit,
      surviveTime: opts.surviveTime,
      build: () => level,
    };
    this.expedition = { onExit: opts.onExit, onDefeated: opts.onDefeated };
    if (opts.runSeed !== undefined) this.setRunSeed(opts.runSeed, "expedition");
    this.initWorldFromLevel(level, mission);
    // Carry run state across rooms instead of the operative defaults that
    // initWorldFromLevel just applied (full HP, no armor, rifle).
    this.player.hp = Math.max(1, Math.min(opts.maxHp, opts.hp));
    this.player.armor = Math.max(0, opts.armor);
    this.player.weapon = opts.weapon;
    this.activeWeaponDefId = opts.weapon;
    if (opts.augmentations) this.applyAugmentations(opts.augmentations);
    this.mode = "playing";
    this.emitHud(true);
  }

  /**
   * Generic roster-boss spawn (Wave 0.4): resolves any BOSS_ROSTER id —
   * including entries a later worker adds — to a live boss body. The
   * roster entry's own format is used exactly as written (factory
   * function returning a BossController); the engine scales its max HP
   * into hearts (100 roster HP = 5 hearts) and drives the body through
   * the existing mech sim (phases, missiles, stomp). `siege_mech` keeps
   * its hand-tuned 64 HP and reuses an already-spawned mech instead of
   * doubling it. Returns the spawned enemy, or null for unknown ids.
   */
  spawnBoss(bossId: string, x?: number, y?: number): Enemy | null {
    const factory = BOSS_ROSTER[bossId];
    if (!factory) {
      // Unknown boss ids used to vanish silently (null, no spawn). Warn
      // once per id so a typo'd bossSpawns entry surfaces.
      warnOnce(`boss:${bossId}`, `[engine] spawnBoss: unknown boss id ${JSON.stringify(bossId)}`);
      return null;
    }
    if (bossId === "siege_mech") {
      const existing = this.enemies.find((e) => e.alive && e.kind === "mech");
      if (existing) {
        existing.bossId = bossId;
        existing.bossName = "THE SIEGE MECH MK-IV";
        if (!this.bossControllers.has(existing.id)) {
          this.bossControllers.set(existing.id, factory());
        }
        return existing;
      }
    } else {
      const dup = this.enemies.find((e) => e.alive && e.bossId === bossId);
      if (dup) return dup;
    }
    const controller = factory();
    const hp =
      bossId === "siege_mech"
        ? 64
        : Math.max(20, Math.min(120, Math.round(controller.maxHp * HAZARD_HEARTS_PER_DAMAGE)));
    const bx = x ?? Math.min(this.level.width - 120, this.level.spawn.x + 420);
    const by = y ?? this.level.spawn.y;
    const b = enemyBox("mech");
    // Same spawn safety as makeEnemy: a boss declared without a template
    // mech defaults to the player spawn y, which embeds a 98px mech in the
    // floor. Lift it onto solid ground.
    const lifted = this.liftSpawnOutOfSolid(bx, by, b.w, b.h);
    const enemy: Enemy = {
      id: this.idSeq++,
      kind: "mech",
      x: lifted.x,
      y: lifted.y,
      w: b.w,
      h: b.h,
      vx: 0,
      vy: 0,
      facing: -1,
      hp,
      maxHp: hp,
      grounded: false,
      walk: 0,
      fireCd: 1,
      hopCd: 0,
      flash: 0,
      alive: true,
      patrolDir: -1,
      squash: 1,
      stun: 0,
      homeX: lifted.x,
      homeY: lifted.y,
      isTarget: false,
      aimT: 0,
      lx: lifted.x,
      ly: lifted.y,
      phase: 1,
      shieldUp: false,
      bossId,
      bossName: controller.name.toUpperCase(),
    };
    this.enemies.push(enemy);
    this.spawnedCount++;
    this.bossControllers.set(enemy.id, controller);
    return enemy;
  }

  /** Roster-boss controller for a spawned boss enemy (undefined = none). */
  getBossController(enemyId: number): BossController | undefined {
    return this.bossControllers.get(enemyId);
  }

  /** True while an expedition room is loaded (campaign paths stay inert). */
  isExpedition(): boolean {
    return this.expedition !== null;
  }

  /** Player state for the run layer to carry into the next room. */
  getExpeditionPlayerState(): { hp: number; maxHp: number; armor: number; weapon: WeaponId } {
    return { hp: this.player.hp, maxHp: this.playerMaxHp, armor: this.player.armor, weapon: this.player.weapon };
  }

  /** Halt the sim for a draft / merchant / map interstitial. */
  pauseForInterstitial() {
    if (this.mode === "playing") {
      this.mode = "paused";
      this.emitHud(true);
    }
  }

  /** Resume play after an interstitial closes. */
  resumeExpedition() {
    if (this.expedition && this.mode === "paused") {
      this.mode = "playing";
      this.emitHud(true);
    }
  }

  /** Drop the expedition session (run over / back to title). */
  endExpedition() {
    this.expedition = null;
  }

  nextMission() {
    const i = MISSIONS.findIndex((m) => m.id === this.mission.id);
    const n = MISSIONS[i + 1];
    if (n && i + 1 <= this.save.unlocked) this.play(n.id);
    else this.openSelect();
  }

  backToTitle() {
    this.resetWorld(firstMission().id);
    this.selectedId = firstMission().id;
    this.mode = "title";
    this.emitHud(true);
  }

  togglePause() {
    if (this.mode === "playing") this.mode = "paused";
    else if (this.mode === "paused") this.mode = "playing";
    this.emitHud(true);
  }

  toggleMute() {
    this.muted = !this.muted;
    this.audio.setMuted(this.muted);
    this.save.muted = this.muted;
    writeSave(this.save);
    this.emitHud(true);
  }

  setTouchMove(v: number) {
    this.input.touchMove = v;
  }
  setTouchJump(v: boolean) {
    if (v && !this.input.touchJump) this.input.jumpQueued = true;
    this.input.touchJump = v;
  }
  setTouchFire(v: boolean) {
    this.input.touchFire = v;
  }
  setTouchDash() {
    this.input.touchDash = true;
  }
  /** Touch: step to the next weapon. */
  cycleWeapon() {
    this.input.queueWeaponCycle();
  }

  /**
   * Typed co-op snapshot for the P2 view (main.ts buildSnapshot). This is
   * the only sanctioned seam into engine internals: callers must not cast
   * the engine to `any` to reach mode/cam/player/enemies/bullets/level.
   * Shape matches GameSnapshot (coop.ts); caps mirror the old inline
   * snapshot (60 enemies, 80 bullets, 80 platforms).
   */
  snapshotForKillcam(): GameSnapshot {
    const p = this.player;
    return {
      mode: this.mode,
      camX: this.cam.x,
      camY: this.cam.y,
      camW: this.cam.w,
      camH: this.cam.h,
      p1: {
        x: p.x, y: p.y,
        facing: p.facing, hp: p.hp,
        walk: p.walk, aim: p.aim,
        alive: p.alive,
      },
      p2: this.p2 ? {
        x: this.p2.x, y: this.p2.y,
        facing: this.p2.facing, hp: this.p2.hp,
        walk: this.p2.walk, aim: this.p2.aim,
        alive: this.p2.alive,
      } : null,
      players: [
        { slot: 0, x: p.x, y: p.y, facing: p.facing, hp: p.hp, walk: p.walk, aim: p.aim, alive: p.alive, color: PLAYER_SLOT_COLORS[0] },
        ...this.partners.map((m) => ({
          slot: m.slot, x: m.player.x, y: m.player.y, facing: m.player.facing, hp: m.player.hp,
          walk: m.player.walk, aim: m.player.aim, alive: m.player.alive, color: m.color,
        })),
      ],
      enemies: this.enemies.slice(0, 60).map((e) => ({
        x: e.x, y: e.y, w: e.w, h: e.h, kind: e.kind,
        hp: e.hp, maxHp: e.maxHp, facing: e.facing, alive: e.alive,
      })),
      bullets: this.bullets.slice(0, 80).filter((b) => b.alive).map((b) => ({
        x: b.x, y: b.y, vx: b.vx, vy: b.vy, fromPlayer: b.fromPlayer,
      })),
      platforms: this.level.platforms.slice(0, 80).map((p) => ({
        x: p.x, y: p.y, w: p.w, h: p.h, oneWay: p.oneWay,
      })),
      theme: this.level.theme,
      score: this.score,
      missionName: this.mission.name,
      missionNo: this.mission.no,
      levelW: this.level.width,
      levelH: this.level.height,
    };
  }

  snapshot(): HudSnapshot {
    const obj = this.cachedObjective();
    const counts = this.liveCounts();
    return {
      mode: this.mode,
      hp: this.player.hp,
      maxHp: this.playerMaxHp,
      score: this.score,
      combo: this.combo,
      best: this.best,
      muted: this.muted,
      enemiesLeft: counts.alive,
      kills: this.kills,
      missionId: this.mission.id,
      missionName: this.mission.name,
      missionNo: this.mission.no,
      missionTotal: MISSIONS.length,
      kind: this.mission.kind,
      objective: obj.objective,
      detail: obj.detail,
      time: this.missionTime,
      parTime: this.mission.parTime,
      exitOpen: this.exitOpen,
      starsEarned: this.starsNow,
      unlocked: this.save.unlocked,
      records: this.save.records,
      tookHit: this.tookHit,
      selectedId: this.selectedId,
      weapon: this.player.weapon,
      dashReady: this.player.dashCd <= 0,
      armor: this.player.armor,
      overdrive: this.player.overdrive,
      bonusLabel: bonusLabel(this.mission.bonus, this.mission.bonusN ?? 3),
      bonusDone: this.bonusMet(),
      headshots: this.headshots,
      accuracy: this.shotsFired >= 3 ? Math.round((this.shotsHit / this.shotsFired) * 100) : 100,
      hazard: this.getHazardState(),
      runSeed: this.runSeed.seed,
      augmentIds: this.getAugmentIds(),
    };
  }

  /**
   * Live roster counts in ONE pass, memoized per sim tick (A-5/A-8).
   * snapshot(), emitHud's gate, computeExitOpen(), spawnWaves() and
   * objective() used to run four or five separate full scans per tick
   * (countAlive, countIntelTaken, .filter().length, .every, .find);
   * they all read this instead. Invalidated by the engine methods that
   * mutate the arrays (makeEnemy, killEnemy, simPickups, hostage freed);
   * the simTick stamp bounds it to the current tick, so direct array
   * pokes between ticks (test helpers) can never read a stale cache.
   */
  private liveCounts() {
    const c = this.countsCache;
    if (c.valid && c.tick === this.simTick && c.enemyLen === this.enemies.length) return c;
    let alive = 0;
    let targetsAlive = 0;
    let mechAlive = 0;
    let genAlive = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      alive++;
      if (e.isTarget) targetsAlive++;
      if (e.kind === "mech") mechAlive++;
      else if (e.kind === "gen") genAlive++;
    }
    let intel = 0;
    for (let i = 0; i < this.pickups.length; i++) {
      const k = this.pickups[i];
      if (k.kind === "intel" && k.taken) intel++;
    }
    let freed = 0;
    for (let i = 0; i < this.hostageList.length; i++) if (this.hostageList[i].freed) freed++;
    c.tick = this.simTick;
    c.enemyLen = this.enemies.length;
    c.alive = alive;
    c.intel = intel;
    c.targetsAlive = targetsAlive;
    c.mechAlive = mechAlive;
    c.genAlive = genAlive;
    c.hostagesFreed = freed;
    c.valid = true;
    return c;
  }

  private invalidateCounts() {
    this.countsCache.valid = false;
  }

  /** Mass per kind, resolved once (enemyBox falls back to the registry). */
  private enemyMass(kind: EnemyKind): number {
    let m = this.massByKind.get(kind);
    if (m === undefined) {
      m = enemyBox(kind).mass;
      this.massByKind.set(kind, m);
    }
    return m;
  }

  /**
   * objective() result, cached on the O(1) fields it is built from (A-5).
   * The countdown kinds (survive/race) key on the 0.1 s bucket, so the
   * cached detail still ticks at the HUD's cadence. Boss detail keys on
   * the live mech's hp/phase/shield (one find, boss missions only).
   */
  private cachedObjective(): { objective: string; detail: string } {
    const c = this.liveCounts();
    const k = this.mission.kind;
    let mechKey = "";
    if (k === "boss") {
      const mech = this.enemies.find((e) => e.kind === "mech" && e.alive);
      mechKey = mech ? `|${Math.max(0, Math.ceil(mech.hp))}|${mech.phase}|${c.genAlive > 0}` : "|gone";
    }
    const coreHp = this.coreObj ? this.coreObj.hp : -1;
    const key = `${this.mission.id}|${c.alive}|${c.intel}|${c.targetsAlive}|${c.mechAlive}|${c.hostagesFreed}|${this.exitOpen}|${Math.floor(this.missionTime * 10)}|${coreHp}${mechKey}`;
    const hit = this.objectiveCache;
    if (hit.key === key) return hit;
    const obj = this.objective();
    hit.key = key;
    hit.objective = obj.objective;
    hit.detail = obj.detail;
    return hit;
  }

  /** Is the mission's third-star challenge currently satisfied? */
  private bonusMet(): boolean {
    const kind = this.mission.bonus;
    if (!kind || kind === "clean") return !this.tookHit;
    if (kind === "headhunter") return this.headshots >= (this.mission.bonusN ?? 3);
    if (kind === "sharpshooter") {
      return this.shotsFired >= 8 && this.shotsHit / this.shotsFired >= 0.65;
    }
    return false;
  }

  private emitHud(force = false) {
    // Tier 1: allocation-free change gate (numeric compares, 10 Hz time floor
    // so survive-mission countdowns keep their 0.1s cadence). Tier 2 below is
    // the original snapshot + string-key dedupe, run only when the gate opens.
    const g = this.hudGate;
    const counts = this.liveCounts();
    const alive = counts.alive;
    const intel = counts.intel;
    const tenth = Math.floor(this.missionTime * 10);
    const odTenth = Math.floor(this.player.overdrive * 10);
    const bonus = this.bonusMet();
    const hz = this.getHazardState();
    const hzTenth = hz ? Math.floor(hz.nextTickIn * 10) : -1;
    if (
      !force &&
      g.mode === this.mode &&
      g.hp === this.player.hp &&
      g.score === this.score &&
      g.combo === this.combo &&
      g.muted === this.muted &&
      g.kills === this.kills &&
      g.enemiesAlive === alive &&
      g.intelTaken === intel &&
      g.exitOpen === this.exitOpen &&
      g.bonusDone === bonus &&
      g.selectedId === this.selectedId &&
      g.tenth === tenth &&
      g.armor === this.player.armor &&
      g.odTenth === odTenth &&
      g.hazardId === (hz?.id ?? "") &&
      g.hazardSlowed === (hz?.slowed ?? false) &&
      g.hazardTenth === hzTenth
    ) {
      return;
    }
    g.mode = this.mode;
    g.hp = this.player.hp;
    g.score = this.score;
    g.combo = this.combo;
    g.muted = this.muted;
    g.kills = this.kills;
    g.enemiesAlive = alive;
    g.intelTaken = intel;
    g.exitOpen = this.exitOpen;
    g.bonusDone = bonus;
    g.selectedId = this.selectedId;
    g.tenth = tenth;
    g.armor = this.player.armor;
    g.odTenth = odTenth;
    g.hazardId = hz?.id ?? "";
    g.hazardSlowed = hz?.slowed ?? false;
    g.hazardTenth = hzTenth;
    const s = this.snapshot();
    const key = `${s.mode}|${s.hp}|${s.score}|${s.combo}|${s.muted}|${s.enemiesLeft}|${s.kills}|${s.objective}|${s.detail}|${s.exitOpen}|${s.selectedId}|${s.bonusDone}|${Math.floor(s.time)}|${s.armor}|${Math.floor(s.overdrive * 10)}|${s.hazard?.id ?? ""}|${s.hazard?.slowed ?? false}`;
    if (!force && key === this.lastHudKey) return;
    this.lastHudKey = key;
    this.onHud(s);
  }

  private pickDefaultSelect() {
    const i = Math.min(this.save.unlocked, MISSIONS.length - 1);
    return MISSIONS[i]?.id ?? firstMission().id;
  }

  private resetWorld(id: string) {
    this.mission = missionById(id);
    this.selectedId = this.mission.id;
    this.expedition = null;
    this.initWorldFromLevel(this.mission.build(), this.mission);
  }

  /**
   * Shared world init for campaign missions and expedition rooms: rebuilds
   * platforms, player, enemies, pickups and run timers from a Level.
   * Campaign entry (resetWorld) and expedition entry (loadExpeditionLevel)
   * both funnel through here, so a room load never resets run state.
   */
  private initWorldFromLevel(level: Level, mission: MissionDef) {
    // Load boundary: a malformed level or a mission missing its
    // kind-required fields (race timeLimit, collect collectNeed,
    // survive/defend surviveTime) throws here, before any engine state is
    // mutated — never mid-sim, and never a silent win/lose via `?? 0`.
    validateLevelForLoad(level, mission);
    this.level = level;
    this.mission = mission;
    // Wave 0.5: same seed + same mission replays the same sim stream
    // (retries included — attempt is recorded in the seed record).
    this.runSeed.nextAttempt();
    this.simRng = this.runSeed.forkForAttempt(`sim:${mission.id}`);
    // Wave 0.2: resolve this level's hazard (generic over the schema) and
    // reset its tick state. The spikes mirror is kept only for authored
    // hazard zones: spike boxes overlapping the hazard zone are suppressed
    // here so the hazard tick sim is the sole damage source for them.
    // Plain authored spikes (no hazard) are untouched.
    this.hazardDef = level.hazard ? this.hazardDefFor(level.hazard.id) : undefined;
    this.hazardNextTickIn = this.hazardDef?.tickIntervalMs ? this.hazardDef.tickIntervalMs / 1000 : 0;
    this.hazardInside = false;
    this.hazardSlowed = false;
    // Wave 0.4: a fresh world starts with no augmentation modifiers; the
    // expedition entry re-applies the run's set right after this returns.
    this.augStats = null;
    this.augIds = [];
    this.augDamageMul = 1;
    this.augFireRateMul = 1;
    this.augSpeedMul = 1;
    this.augCritChance = 0;
    this.augCritMul = 1;
    this.augHeadshotMul = 1;
    this.augSplashMul = 1;
    this.augGrenadeMul = 1;
    this.augDashCdMul = 1;
    this.augJumpMul = 1;
    this.augRegen = 0;
    this.augHpBonusHearts = 0;
    this.augArmorBonusPlates = 0;
    this.playerMaxHp = PLAYER_HP;
    this.activeWeaponDefId = "rifle";
    this.bossControllers.clear();
    for (const p of this.level.platforms) {
      if (p.moving) {
        p.ox = p.ox ?? p.x;
        p.oy = p.oy ?? p.y;
        p.dx = 0;
        p.dy = 0;
      }
    }
    this.player = {
      x: this.level.spawn.x,
      y: this.level.spawn.y,
      w: PLAYER_W,
      h: PLAYER_H,
      vx: 0,
      vy: 0,
      facing: 1,
      hp: PLAYER_HP,
      invuln: 0,
      grounded: false,
      coyote: 0,
      jumpBuf: 0,
      fireCd: 0,
      walk: 0,
      squash: 1,
      recoil: 0,
      aim: 0,
      dropTimer: 0,
      alive: true,
      landDust: 0,
      dash: 0,
      dashCd: 0,
      heat: 0,
      overdrive: 0,
      armor: 0,
      weapon: "rifle",
      charge: 0,
      wallDir: 0,
      wallSlide: false,
      wallCd: 0,
      slide: 0,
      boostCd: 0,
    };

    // Attach active operative stats & visuals from save
    const opDef = operativeDefFor(this.save.selectedOperative);
    this.player.operative = opDef.silhouette;
    this.player.hp = Math.round(opDef.baseStats.hp / 20); // Scale to hearts
    this.player.armor = Math.round(opDef.baseStats.armor / 25);
    // Co-op partners persist across retries and mission changes; each gets a
    // fresh stick at the new level spawn.
    for (const m of this.partners) m.player = this.makePartnerPlayer(m.slot);
    this.refreshActorsCache();
    this.slowmo = 0;
    this.weaponFlash = 0;
    this.wallDustCd = 0;
    this.slideDustCd = 0;
    this.plateCd = 0;
    this.coreHitCd = 0;
    // Co-op gates start solid; the plate groups carve them out at runtime.
    const gates = this.level.gates ?? [];
    for (const g of gates) this.level.platforms.push(g);
    const maxGroup = (this.level.plates ?? []).reduce((m, p) => Math.max(m, p.group), -1);
    this.gateGroups = maxGroup + 1;
    this.gateOpen = new Array(this.gateGroups).fill(false);
    this.plates = (this.level.plates ?? []).map((p) => ({ ...p, pressed: false }));
    this.hostageList = (this.level.hostages ?? []).map((h, i) => ({
      x: h.x,
      y: h.y,
      w: 16,
      h: 42,
      vx: 0,
      vy: 0,
      facing: 1,
      walk: i * 1.7,
      grounded: false,
      freed: false,
      alive: true,
      bob: i * 0.9,
    }));
    this.coreObj = this.level.core
      ? { ...this.level.core, maxHp: this.level.core.hp, flash: 0 }
      : null;
    this.idSeq = 1;
    this.decals = [];
    this.decalCursor = 0;
    this.particleCursor = 0;
    this.bulletCursor = 0;
    this.spikeBoxes = this.level.spikes
      .filter((s) => {
        // Suppress the hazard mirror: a spike box inside the hazard zone
        // is the adapter's copy of that zone, and the hazard tick sim
        // owns its damage. Boxes outside the zone stay live spikes.
        const z = this.level.hazard?.zone;
        if (!z) return true;
        return !(s.x < z.x + z.w && s.x + s.w > z.x && s.y < z.y + z.h && s.y + s.h > z.y);
      })
      .map((s) => ({
        x: s.x + 3,
        y: s.y + 5,
        w: Math.max(1, s.w - 6),
        h: Math.max(1, s.h - 5),
        src: s,
      }));
    this.shotsFired = 0;
    this.shotsHit = 0;
    this.headshots = 0;
    this.spawnedCount = 0;
    this.events = (this.level.events ?? []).map(() => ({ fired: false, timer: 0 }));
    this.enemies = this.level.enemySpawns.map((s) => {
      this.spawnedCount++;
      return this.makeEnemy(s.kind, s.x, s.y, s.target);
    });
    // Roster bosses declared on the level resolve through spawnBoss.
    for (const bs of this.level.bossSpawns ?? []) this.spawnBoss(bs.bossId, bs.x, bs.y);
    this.pickups = this.level.pickups.map((p, i) => ({
      x: p.x,
      y: p.y,
      w: 18,
      h: 18,
      kind: p.kind,
      taken: false,
      bob: i * 1.3,
    }));
    this.bullets = [];
    this.particles = [];
    this.score = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.streak = 0;
    this.streakTimer = 0;
    this.stepAcc = 0;
    this.heartCd = 0;
    this.kills = 0;
    this.time = 0;
    this.missionTime = 0;
    this.trauma = 0;
    this.hitstop = 0;
    this.waveI = 0;
    this.tookHit = false;
    this.starsNow = 0;
    this.doorAnnounced = this.mission.kind === "race";
    this.exitOpen = this.computeExitOpen();
    this.invalidateCounts();
    this.refreshActorsCache();
    this.cam.x = 0;
    this.cam.y = 0;
  }

  /**
   * Lift a spawn rect straight up until it no longer overlaps any solid
   * platform. Each jump clears the top of one overlapped platform, so the
   * loop terminates; the guard and the y < 0 bail-out cover pathological
   * spawns (e.g. inside a full-height column). One-way slabs are skipped —
   * they never block upward movement. Returns the resolved top-left corner.
   */
  private liftSpawnOutOfSolid(x: number, y: number, w: number, h: number): { x: number; y: number } {
    const solids = this.level.platforms.filter((p) => !p.oneWay);
    for (let guard = 0; guard < 64; guard++) {
      const hit = solids.find((p) => aabb({ x, y, w, h }, p));
      if (!hit) return { x, y };
      const nextY = hit.y - h;
      if (nextY >= y || nextY < 0) return { x, y };
      y = nextY;
    }
    return { x, y };
  }

  private makeEnemy(kind: EnemyKind, x: number, y: number, target = false): Enemy {
    const b = enemyBox(kind);
    // Spawn safety: room templates author ground spawns at a fixed y
    // (floorTop - 40) regardless of enemy height, and a few spawns sit inside
    // solid blocks — 149 deep embeds across the template set. An enemy
    // spawned embedded in solid geometry is thrown sideways by the
    // axis-separated collision (resolveX runs before resolveY): the siege
    // mech ended up embedded in the boss-room wall, unhittable, soft-locking
    // the boss fight. Lift the spawn straight up until it clears every
    // solid platform instead of trusting the template y.
    const lifted = this.liftSpawnOutOfSolid(x, y, b.w, b.h);
    x = lifted.x;
    y = lifted.y;
    this.invalidateCounts();
    const hp = target ? b.hp + 4 : b.hp;
    return {
      id: this.idSeq++,
      kind,
      x,
      y,
      w: b.w,
      h: b.h,
      vx: 0,
      vy: 0,
      facing: -1,
      hp,
      maxHp: hp,
      grounded: false,
      walk: 0,
      fireCd: 0.4 + this.simRng.rangeFloat(0, 0.6),
      hopCd: this.simRng.rangeFloat(0, 0.4),
      flash: 0,
      alive: true,
      patrolDir: this.simRng.next() > 0.5 ? 1 : -1,
      squash: 1,
      stun: 0,
      homeX: x,
      homeY: y,
      isTarget: !!target,
      aimT: 0,
      lx: x,
      ly: y,
      phase: 1,
      shieldUp: kind === "mech",
    };
  }

  /** Legacy single-partner toggle (local 2P / old co-op): slot 1 on or all off. */
  setCoopPartner(on: boolean) {
    if (on) this.addPartner(1);
    else this.clearPartners();
  }

  /** First co-op partner (slot order), kept for the old P2 call sites. */
  get p2(): Player | null {
    return this.partners.length ? this.partners[0].player : null;
  }

  /** All partner sticks, slot-ordered (read-only view for UI / tests). */
  partnerPlayers(): { slot: number; player: Player; color: string; name: string }[] {
    return this.partners.map((m) => ({ slot: m.slot, player: m.player, color: m.color, name: m.name }));
  }

  /** Occupied partner slots (1..3). */
  partnerSlots(): number[] {
    return this.partners.map((m) => m.slot);
  }

  /**
   * Host adds an online partner in `slot` (1..MAX_PARTNERS). Idempotent: an
   * existing slot only gets its name/colour refreshed.
   */
  addPartner(slot: number, opts: { name?: string; color?: string } = {}) {
    if (!Number.isInteger(slot) || slot < 1 || slot > MAX_PARTNERS) return;
    const existing = this.partners.find((m) => m.slot === slot);
    if (existing) {
      if (opts.name) existing.name = opts.name;
      if (opts.color) existing.color = opts.color;
      return;
    }
    this.partners.push({
      slot,
      player: this.makePartnerPlayer(slot),
      color: opts.color ?? PLAYER_SLOT_COLORS[slot] ?? PLAYER_SLOT_COLORS[1],
      name: opts.name ?? `P${slot + 1}`,
      remote: null,
      prevJump: false,
      prevDash: false,
      down: 0,
    });
    this.partners.sort((a, b) => a.slot - b.slot);
    this.refreshActorsCache();
  }

  /** Drop one partner (player left the room). */
  removePartner(slot: number) {
    const before = this.partners.length;
    this.partners = this.partners.filter((m) => m.slot !== slot);
    if (this.partners.length !== before) this.refreshActorsCache();
  }

  /** Back to solo. */
  clearPartners() {
    this.partners = [];
    this.refreshActorsCache();
  }

  /** Fresh partner stick at the level spawn, offset per slot. */
  private makePartnerPlayer(slot: number): Player {
    return {
        x: this.level.spawn.x + 40 * slot,
        y: this.level.spawn.y,
        w: PLAYER_W,
        h: PLAYER_H,
        vx: 0,
        vy: 0,
        facing: 1,
        hp: PLAYER_HP,
        invuln: 0,
        grounded: false,
        coyote: 0,
        jumpBuf: 0,
        fireCd: 0,
        walk: 0,
        squash: 1,
        recoil: 0,
        aim: 0,
        dropTimer: 0,
        alive: true,
        landDust: 0,
        dash: 0,
        dashCd: 0,
        heat: 0,
        overdrive: 0,
        armor: 0,
        weapon: "rifle",
        charge: 0,
        wallDir: 0,
        wallSlide: false,
        wallCd: 0,
        slide: 0,
        boostCd: 0,
      };
  }

  /** Relay of a remote player's input; aim arrives as 0..1 viewport fractions. */
  setRemoteInput(inp: RemoteInput, slot = 1) {
    const m = this.partners.find((x) => x.slot === slot);
    if (m) m.remote = inp;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.canvas.getBoundingClientRect();
    this.cssW = Math.max(1, r.width);
    this.cssH = Math.max(1, r.height);
    const w = Math.floor(this.cssW * dpr);
    const h = Math.floor(this.cssH * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.input.refreshRect();
    this.updateView();
  }

  private updateView() {
    let viewH = 640;
    let viewW = viewH * (this.cssW / this.cssH);
    if (viewW < 560) {
      viewW = 560;
      viewH = viewW * (this.cssH / this.cssW);
    }
    this.cam.w = viewW;
    this.cam.h = viewH;
    this.zoom = this.cssW / viewW;
  }

  private frame(dt: number) {
    this.input.beginFrame();
    this.handleMeta();
    if (this.mode === "paused") {
      this.render();
      return;
    }
    // Bullet time: stretch the accumulator instead of the step, so physics
    // stays on its fixed 60 Hz tick and only the clock slows.
    this.slowmo = Math.max(0, this.slowmo - dt);
    this.acc += dt * (this.slowmo > 0 ? SLOWMO_SCALE : 1);
    const cap = this.mode === "playing" && this.hitstop > 0 ? 0 : 8;
    let steps = 0;
    while (this.acc >= STEP && steps < 8) {
      if (this.hitstop > 0) {
        this.hitstop -= STEP;
        this.acc -= STEP;
        steps++;
        continue;
      }
      if (steps < cap || this.mode !== "playing") this.sim(STEP);
      this.acc -= STEP;
      steps++;
    }
    if (this.hitstop <= 0) this.time += dt;
    this.trauma = Math.max(0, this.trauma - dt * 1.8);
    this.emitHud();
    this.render();
  }

  private handleMeta() {
    const mute = this.input.consumeMute();
    const fullscreen = this.input.consumeFullscreen();
    const confirm = this.input.consumeConfirm();
    const pause = this.input.consumePause();
    const restart = this.input.consumeRestart();
    // Dispatch on the mode at entry: openSelect()/deploy() below change
    // this.mode mid-dispatch, and one keypress must not cascade
    // (title -> select -> deploy in a single frame).
    const mode0 = this.mode;

    if (mute) this.toggleMute();
    if (fullscreen) this.toggleFullscreen();
    if (mode0 === "title" && confirm) this.openSelect();
    if (mode0 === "select" && confirm) this.deploy();
    if (mode0 === "select" && pause) this.backToTitle();
    if ((mode0 === "dead" || mode0 === "won") && (confirm || restart)) {
      this.retry();
    }
    if (mode0 === "playing" && pause) this.togglePause();
    else if (mode0 === "paused" && pause) this.togglePause();
    if (mode0 === "playing" && restart) this.retry();
  }

  private sim(dt: number) {
    this.simTick++;
    this.updateMovers();
    if (this.mode === "title" || this.mode === "select") {
      this.simIdle(dt);
      this.updateCamera(dt);
      return;
    }
    if (this.mode !== "playing") {
      this.updateParticles(dt);
      this.updateCamera(dt);
      return;
    }

    this.missionTime += dt;
    this.spawnWaves();

    const p = this.player;
    // Race missions: the exit is open but the clock isn't. Burn out = fail.
    if (this.mission.kind === "race" && this.missionTime >= (this.mission.timeLimit ?? 0)) {
      this.failTimedOut();
      return;
    }
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this.comboTimer <= 0) this.combo = 0;
    this.streakTimer = Math.max(0, this.streakTimer - dt);
    if (this.streakTimer <= 0) this.streak = 0;
    this.weaponFlash = Math.max(0, this.weaponFlash - dt);
    this.wallDustCd = Math.max(0, this.wallDustCd - dt);
    this.slideDustCd = Math.max(0, this.slideDustCd - dt);
    this.coreHitCd = Math.max(0, this.coreHitCd - dt);

    // Low-health heartbeat: audible warning at 1 HP.
    if (p.alive && p.hp <= 1) {
      this.heartCd -= dt;
      if (this.heartCd <= 0) {
        this.heartCd = 0.85;
        this.audio.heartbeat();
      }
    } else {
      this.heartCd = 0;
    }

    this.handleWeaponSwitch();
    this.simHazard(dt);
    this.simPlayer(p, this.readLocalCtl(), dt);
    for (const m of this.partners) {
      if (m.player.alive) this.simPlayer(m.player, this.readRemoteCtl(m), dt);
    }
    // Augmentation regen: slow trickle back toward the (augmented) max.
    if (this.augRegen > 0 && p.alive && p.hp < this.playerMaxHp) {
      p.hp = Math.min(this.playerMaxHp, p.hp + this.augRegen * dt);
    }
    for (const m of this.partners) {
      if (m.player.alive) continue;
      m.down = Math.max(0, m.down - dt);
      if (m.down <= 0) this.revivePartner(m);
    }
    this.simBoost(p);
    this.simPlates();
    this.simHostages(dt);
    this.simCore(dt);

    this.simEnemies(dt);
    this.separateEnemies();
    this.simBullets(dt);
    this.simPickups();
    this.updateParticles(dt);
    this.updateDecals(dt);

    // Shrunken spike hitboxes are precomputed in resetWorld.
    for (let si = 0; si < this.spikeBoxes.length; si++) {
      const box = this.spikeBoxes[si];
      const s = box.src;
      if (aabb(p, box)) this.hurtPlayer(1, p.x + p.w / 2 < s.x + s.w / 2 ? -1 : 1, "spike");
    }
    if (p.y > this.level.height + 80) this.hurtPlayer(99, 0, "fall");

    const open = this.computeExitOpen();
    if (open && !this.exitOpen) {
      this.exitOpen = true;
      if (!this.doorAnnounced) {
        this.doorAnnounced = true;
        this.audio.unlockDoor();
        this.floatText(this.level.exit.x, this.level.exit.y - 10, "OPEN", "#c5ccd6");
      }
    }
    this.exitOpen = open;

    if (p.alive && this.exitOpen && aabb(p, this.level.exit)) {
      if (this.expedition) {
        // Expedition: the door leads to the run layer (draft / map /
        // merchant), not the campaign win screen. Halt the sim; main.ts
        // drives the rest through the onExit callback.
        this.mode = "paused";
        this.expedition.onExit();
      } else {
        this.win();
      }
    }

    this.updateCamera(dt);
  }

  // ── Player control and traversal ────────────────────────────────────────

  /** Local input, with the aim point resolved from the canvas into world space. */
  private readLocalCtl(): Ctl {
    return {
      move: this.input.moveX(),
      jump: this.input.consumeJump() ? 1 : 0,
      jumpHeld: this.input.jumpHeld(),
      dash: this.input.consumeDash(),
      down: this.input.down(),
      fire: this.input.shooting(),
      aimX: this.cam.x + this.input.mouseX / this.zoom,
      aimY: this.cam.y + this.input.mouseY / this.zoom,
      mouseAim: (this.input.mouseDown || this.input.mouseX + this.input.mouseY > 0) && !this.input.touchFire,
    };
  }

  /** Remote input arrives as viewport fractions so it survives any screen shape. */
  private readRemoteCtl(m: Partner): Ctl {
    const r = m.remote;
    if (!r) {
      return { move: 0, jump: 0, jumpHeld: false, dash: false, down: false, fire: false, aimX: 0, aimY: 0, mouseAim: false };
    }
    const jump = r.jump && !m.prevJump ? 1 : 0;
    const dash = r.dash && !m.prevDash;
    m.prevJump = r.jump;
    m.prevDash = r.dash;
    return {
      move: (r.right ? 1 : 0) + (r.left ? -1 : 0),
      jump,
      jumpHeld: r.jump,
      dash,
      down: false,
      fire: r.fire,
      aimX: this.cam.x + r.aimX * this.cam.w,
      aimY: this.cam.y + r.aimY * this.cam.h,
      mouseAim: r.aimX > 0 || r.aimY > 0,
    };
  }

  // ── Wave 0.2: sector hazard simulation ─────────────────────────────────
  //
  // Data-driven over the SectorHazard schema: damagePerTick / tickIntervalMs
  // / slowFactor / appliesTo. Any hazard a later worker adds to that schema
  // works here with no engine change — the sim never switches on the id,
  // except that heavy/slow ticks (>= 8 dmg, e.g. arc_surge) get a 0.5 s
  // telegraph warning before the burst lands.

  /** Is a body inside the hazard zone and in scope for it? */
  private hazardAppliesTo(p: Player): boolean {
    const def = this.hazardDef;
    const zone = this.level.hazard?.zone;
    if (!def || !zone) return false;
    if (!aabb(p, zone)) return false;
    if (def.appliesTo === "ground") return p.grounded;
    if (def.appliesTo === "air") return !p.grounded;
    return true;
  }

  /** Movement multiplier for a player from the hazard (1 = unaffected). */
  private hazardSlowFor(p: Player): number {
    const def = this.hazardDef;
    if (!def?.slowFactor) return 1;
    return this.hazardAppliesTo(p) ? def.slowFactor : 1;
  }

  private simHazard(dt: number) {
    const def = this.hazardDef;
    if (!def) {
      this.hazardInside = false;
      this.hazardSlowed = false;
      return;
    }
    const p = this.player;
    const inside = p.alive && this.hazardAppliesTo(p);
    this.hazardInside = inside;
    this.hazardSlowed = inside && !!def.slowFactor;
    if (!inside) {
      // Leaving the zone re-arms the full interval (no free partial tick).
      this.hazardNextTickIn = def.tickIntervalMs ? def.tickIntervalMs / 1000 : 0;
      return;
    }
    if (!def.damagePerTick || !def.tickIntervalMs) return;
    this.hazardNextTickIn -= dt;
    if (this.hazardNextTickIn > 0) return;
    this.hazardNextTickIn = def.tickIntervalMs / 1000;
    this.applyHazardDamage(def.damagePerTick * HAZARD_HEARTS_PER_DAMAGE, def);
  }

  /**
   * Hazard damage bypasses the invulnerability window (ticks are slow
   * enough that it would eat them) and knockback, but armor plates still
   * absorb a tick — a plate is worth one tick of sludge or one surge.
   */
  private applyHazardDamage(hearts: number, def: SectorHazard) {
    const p = this.player;
    if (!p.alive) return;
    const cx = p.x + p.w / 2;
    if (p.armor > 0) {
      p.armor -= 1;
      this.audio.armorBreak();
      this.burst(cx, p.y + 12, 8, "#aebfc8", 120, "spark");
      this.floatText(cx - 20, p.y - 18, `${def.name.toUpperCase()} · PLATE`, "#aebfc8");
      return;
    }
    p.hp -= hearts;
    this.tookHit = true;
    this.audio.hurt();
    EventBus.emit("player:hit", { damage: hearts, source: def.id, isCrit: false });
    this.addTrauma(0.25);
    this.burst(cx, p.y + p.h / 2, 10, "#e0705a", 130, "spark");
    this.floatText(cx - 20, p.y - 18, `${def.name.toUpperCase()} -${hearts.toFixed(1)}`, "#e0705a");
    if (p.hp <= 0) this.die();
  }

  private handleWeaponSwitch() {
    const req = this.input.consumeWeapon();
    if (req === 0) return;
    const p = this.player;
    if (req >= 1 && req <= WEAPON_ORDER.length) {
      this.switchWeapon(p, WEAPON_ORDER[req - 1]);
    } else if (req === 6) {
      const i = WEAPON_ORDER.indexOf(p.weapon);
      this.switchWeapon(p, WEAPON_ORDER[(i + 1) % WEAPON_ORDER.length]);
    } else if (req === 7) {
      const i = WEAPON_ORDER.indexOf(p.weapon);
      this.switchWeapon(p, WEAPON_ORDER[(i + WEAPON_ORDER.length - 1) % WEAPON_ORDER.length]);
    }
  }

  private switchWeapon(p: Player, id: WeaponId) {
    this.weaponFlash = 1;
    if (p.weapon === id) return;
    p.weapon = id;
    if (p === this.player) this.activeWeaponDefId = id;
    p.charge = 0;
    p.heat = 0;
    p.fireCd = Math.max(p.fireCd, 0.14);
    this.audio.reload();
  }

  /** Full movement/physics step shared by P1 and the co-op partner. */
  private simPlayer(p: Player, c: Ctl, dt: number) {
    p.jumpBuf = Math.max(0, p.jumpBuf - dt);
    p.coyote = p.grounded ? COYOTE : Math.max(0, p.coyote - dt);
    p.fireCd = Math.max(0, p.fireCd - dt);
    p.invuln = Math.max(0, p.invuln - dt);
    p.recoil = Math.max(0, p.recoil - dt * 6);
    p.dropTimer = Math.max(0, p.dropTimer - dt);
    p.dash = Math.max(0, p.dash - dt);
    p.dashCd = Math.max(0, p.dashCd - dt);
    p.wallCd = Math.max(0, p.wallCd - dt);
    p.boostCd = Math.max(0, p.boostCd - dt);
    p.squash += (1 - p.squash) * (1 - Math.exp(-14 * dt));
    p.heat = Math.max(0, p.heat - BLOOM_DECAY * dt);
    p.overdrive = Math.max(0, p.overdrive - dt);

    const defId = p === this.player ? this.activeWeaponDefId : p.weapon;
    const w = this.weaponDefFor(defId) ?? WEAPONS[p.weapon];
    if (w.charge > 0 && c.fire) p.charge = Math.min(w.charge, p.charge + dt);
    else p.charge = Math.max(0, p.charge - dt * 3);

    if (c.jump === 1) {
      if (c.down && p.grounded) p.dropTimer = 0.2;
      else p.jumpBuf = JUMP_BUFFER;
    }

    this.carry(p);

    // Dash in the air, slide on the ground. Same button, two verbs.
    if (c.dash && p.dashCd <= 0 && p.alive && p.dash <= 0 && p.slide <= 0) {
      if (p.grounded) {
        this.startSlide(p);
      } else {
        p.dash = DASH_TIME;
        p.dashCd = DASH_CD * (p === this.player ? this.augDashCdMul : 1);
        p.squash = 1.28;
        const ang = p.aim;
        p.vx = Math.cos(ang) * DASH_SPEED;
        p.vy = Math.sin(ang) * DASH_SPEED * 0.7;
        if (Math.abs(p.vx) < 80) p.vx = p.facing * DASH_SPEED;
        if (p === this.player) {
          EventBus.emit("player:dash", { x: p.x, y: p.y, facing: p.facing });
        }
        this.audio.dash();
        this.addTrauma(0.16);
        this.burst(p.x + p.w / 2, p.y + p.h / 2, 8, "#f4f1ea", 160, "spark");
      }
    }

    if (p.slide > 0) {
      p.slide = Math.max(0, p.slide - dt);
      const t = p.slide / SLIDE_TIME;
      p.vx = p.facing * SLIDE_SPEED * (0.42 + 0.58 * t);
      p.vy = Math.min(p.vy + GRAVITY_DOWN * dt, MAX_FALL);
      if (p.grounded && this.slideDustCd <= 0) {
        this.slideDustCd = 0.06;
        this.burst(p.x + p.w / 2 - p.facing * 8, p.y + p.h, 2, "#8b8e98", 40, "dust");
      }
      // Slide cancel: jump out of it carrying the speed you built.
      if (p.jumpBuf > 0 && p.coyote > 0 && this.canStand(p)) {
        const keep = Math.abs(p.vx);
        this.endSlide(p);
        p.vy = JUMP_VEL * 0.92;
        p.grounded = false;
        p.coyote = 0;
        if (p === this.player) {
          EventBus.emit("player:jump", { isWallJump: false, x: p.x, y: p.y });
        }
        p.jumpBuf = 0;
        p.squash = 1.2;
        p.vx = p.facing * Math.max(keep * 0.86, MAX_RUN);
        this.audio.jump();
        this.burst(p.x + p.w / 2, p.y + p.h, 7, "#9aa0aa", 60, "dust");
      } else if (p.slide <= 0) {
        this.endSlide(p);
      }
    } else if (p.dash > 0) {
      p.vx = Math.sign(p.vx || p.facing) * DASH_SPEED;
      p.vy *= Math.pow(0.2, dt * 8);
    } else {
      const accel = p.grounded ? MOVE_ACCEL : MOVE_ACCEL_AIR;
      if (c.move !== 0) {
        p.vx += c.move * accel * dt;
        p.facing = c.move > 0 ? 1 : -1;
      } else {
        const fr = p.grounded ? FRICTION : AIR_DRAG;
        const s = Math.sign(p.vx);
        p.vx -= s * fr * dt;
        if (Math.sign(p.vx) !== s) p.vx = 0;
      }
      // Wave 0.2/0.4: hazard slow (per-player, zone + scope) and the
      // augmentation speed multiplier (P1 only) cap the run speed.
      const maxRun =
        MAX_RUN * this.hazardSlowFor(p) * (p === this.player ? this.augSpeedMul : 1);
      p.vx = clamp(p.vx, -maxRun, maxRun);
      const rising = p.vy < -40;
      const nearApex = Math.abs(p.vy) < 90;
      const g = rising ? (nearApex ? APEX_GRAVITY : GRAVITY_UP) : GRAVITY_DOWN;
      p.vy += g * dt;
      if (!c.jumpHeld && p.vy < 0) p.vy *= Math.pow(0.45, dt * 8);
      p.vy = Math.min(p.vy, MAX_FALL);
    }

    // Wall grip: pressing into a wall on the way down bleeds the fall. It only
    // grips when you are actively steering into the wall, so brushing past one
    // on the way down never sticks you to it.
    if (!p.grounded && p.vy > 20 && p.slide <= 0) {
      const dir = this.wallContact(p);
      p.wallDir = dir;
      const steeringIn = dir !== 0 && ((dir > 0 && c.move > 0) || (dir < 0 && c.move < 0));
      p.wallSlide = steeringIn && p.vy > 60;
      if (p.wallSlide) {
        p.vy = Math.min(p.vy, WALL_SLIDE_MAX);
        if (this.wallDustCd <= 0) {
          this.wallDustCd = 0.09;
          this.burst(p.x + (dir > 0 ? p.w : 0), p.y + p.h * 0.5, 2, "#9aa0aa", 40, "dust");
        }
      }
    } else {
      p.wallDir = 0;
      p.wallSlide = false;
    }

    // Jumps: ground/coyote first, then a wall kick off the gripped face.
    if (p.jumpBuf > 0 && p.dash <= 0 && p.slide <= 0) {
      if (p.coyote > 0) {
        p.vy = JUMP_VEL * (p === this.player ? this.augJumpMul : 1);
        p.grounded = false;
        p.coyote = 0;
        p.jumpBuf = 0;
        p.squash = 1.22;
        if (p === this.player) {
          EventBus.emit("player:jump", { isWallJump: false, x: p.x, y: p.y });
        }
        this.audio.jump();
        this.burst(p.x + p.w / 2, p.y + p.h, 6, "#9aa0aa", 40, "dust");
      } else if (p.wallDir !== 0 && p.wallCd <= 0) {
        p.vy = WALL_JUMP_VY;
        p.vx = -p.wallDir * WALL_JUMP_VX;
        p.facing = -p.wallDir;
        p.wallCd = WALL_JUMP_LOCK;
        p.wallDir = 0;
        p.wallSlide = false;
        p.jumpBuf = 0;
        p.squash = 1.2;
        p.dashCd = Math.min(p.dashCd, 0.1);
        if (p === this.player) {
          EventBus.emit("player:jump", { isWallJump: true, x: p.x, y: p.y });
        }
        this.audio.wallJump();
        this.addTrauma(0.1);
        this.burst(p.x + p.w / 2, p.y + p.h * 0.6, 8, "#c5ccd6", 120, "spark");
      }
    }

    const wasGround = p.grounded;
    const fallV = p.vy;
    this.moveActor(p, p.vx * dt, p.vy * dt, p.dropTimer > 0);
    if (p.grounded && !wasGround && fallV >= 0) {
      const impact = clamp(fallV / 3000, 0, 0.35);
      p.squash = 0.78 - impact;
      if (p.landDust <= 0) {
        this.audio.land();
        this.burst(p.x + p.w / 2, p.y + p.h, 8 + Math.round(clamp(fallV / 400, 0, 6)), "#8b8e98", 50, "dust");
        p.landDust = 0.2;
      }
    }
    p.landDust = Math.max(0, p.landDust - dt);
    if (p.grounded && p.vy > 0 && p.dash <= 0) p.vy = 0;
    this.tryBounce(p);
    // Slide off a ledge: don't fall as a pancake.
    if (p.slide > 0 && !p.grounded && p.vy > 20) p.slide = Math.min(p.slide, 0.05);

    if (Math.abs(p.vx) > 30 && p.grounded && p.dash <= 0 && p.slide <= 0) {
      p.walk += dt * 12;
      if (p === this.player) {
        this.stepAcc += dt * (Math.abs(p.vx) / 40);
        if (this.stepAcc >= 1) {
          this.stepAcc = 0;
          this.audio.step();
        }
      }
    } else {
      p.walk += dt * 2;
      if (p === this.player) this.stepAcc = 0;
    }

    this.updateAimFor(p, c);
    if (c.fire && p.alive && p.dash <= 0 && p.fireCd <= 0) this.playerShoot(p);
  }

  private startSlide(p: Player) {
    if (p.h > SLIDE_H) {
      p.y += p.h - SLIDE_H;
      p.h = SLIDE_H;
    }
    p.slide = SLIDE_TIME;
    p.squash = 1.1;
    p.dashCd = DASH_CD * (p === this.player ? this.augDashCdMul : 1);
    const dir = Math.abs(p.vx) > 40 ? Math.sign(p.vx) : p.facing;
    p.facing = dir;
    p.vx = dir * SLIDE_SPEED;
    this.audio.slide();
    this.addTrauma(0.1);
    this.slideDustCd = 0.02;
    this.burst(p.x + p.w / 2 - dir * 8, p.y + p.h, 6, "#8b8e98", 70, "dust");
  }

  private endSlide(p: Player) {
    if (p.h >= PLAYER_H) return;
    if (!this.canStand(p)) {
      p.slide = 0.06;
      return;
    }
    p.y -= PLAYER_H - SLIDE_H;
    p.h = PLAYER_H;
    p.slide = 0;
  }

  private canStand(p: Player): boolean {
    if (p.h >= PLAYER_H) return true;
    const box = { x: p.x, y: p.y - (PLAYER_H - SLIDE_H), w: p.w, h: PLAYER_H };
    for (const pl of this.level.platforms) {
      if (pl.oneWay) continue;
      if (aabb(box, pl)) return false;
    }
    return true;
  }

  private wallContact(a: Rect): number {
    const top = a.y + 6;
    const mid = a.y + a.h * 0.45;
    const bot = a.y + a.h - 6;
    const l = this.solidPoint(a.x - 3, top) || this.solidPoint(a.x - 3, mid) || this.solidPoint(a.x - 3, bot);
    const r = this.solidPoint(a.x + a.w + 3, top) || this.solidPoint(a.x + a.w + 3, mid) || this.solidPoint(a.x + a.w + 3, bot);
    if (l === r) return 0;
    return l ? -1 : 1;
  }

  private solidPoint(x: number, y: number) {
    return solidPointAt(this.level.platforms, x, y);
  }

  // ── Co-op: shoulder boost ──────────────────────────────────────────────

  private simBoost(_owner: Player) {
    if (!this.partners.length) return;
    // Every pair of live sticks can shoulder-boost off each other.
    const all = this.actors();
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        this.tryHeadBounce(all[i], all[j]);
        this.tryHeadBounce(all[j], all[i]);
      }
    }
  }

  private tryHeadBounce(a: Player, b: Player) {
    if (!a.alive || !b.alive || a.boostCd > 0 || a.vy < 40) return;
    const feet = a.y + a.h;
    if (feet < b.y - 8 || feet > b.y + 16) return;
    if (a.x + a.w <= b.x + 2 || a.x >= b.x + b.w - 2) return;
    a.vy = BOOST_VY;
    a.grounded = false;
    a.boostCd = 0.25;
    a.squash = 1.24;
    b.squash = 0.78;
    this.audio.boost();
    this.addTrauma(0.16);
    this.burst(b.x + b.w / 2, b.y, 10, "#80ceff", 120, "spark");
    this.floatText(b.x + b.w / 2, b.y - 22, "BOOST", "#80ceff");
  }

  // ── Co-op: simultaneous switch puzzles ─────────────────────────────────

  private simPlates() {
    if (this.plates.length === 0) return;
    for (const pl of this.plates) {
      const was = pl.pressed;
      pl.pressed = this.overlapsPlayer(pl);
      if (pl.pressed !== was) this.audio.plate();
    }
    for (let g = 0; g < this.gateGroups; g++) {
      if (this.gateOpen[g]) continue;
      let all = true;
      for (const pl of this.plates) {
        if (pl.group === g && !pl.pressed) {
          all = false;
          break;
        }
      }
      if (!all) continue;
      this.gateOpen[g] = true;
      for (let i = this.level.platforms.length - 1; i >= 0; i--) {
        if (this.level.platforms[i].gateGroup === g) this.level.platforms.splice(i, 1);
      }
      this.audio.gate();
      this.addTrauma(0.2);
      const anchor = this.plates.find((pl) => pl.group === g);
      if (anchor) this.floatText(anchor.x, anchor.y - 26, "VAULT OPEN", "#80ceff");
    }
  }

  private overlapsPlayer(r: Rect) {
    if (this.player.alive && aabb(this.player, r)) return true;
    for (const m of this.partners) if (m.player.alive && aabb(m.player, r)) return true;
    return false;
  }

  // ── Hostage extraction ─────────────────────────────────────────────────

  private simHostages(dt: number) {
    for (const h of this.hostageList) {
      if (!h.alive) continue;
      h.walk += dt * (h.freed ? 9 : 1.6);
      h.bob += dt;
      if (!h.freed) {
        if (this.player.alive && aabb(this.player, h)) this.freeHostage(h);
        else if (this.partners.some((m) => m.player.alive && aabb(m.player, h))) this.freeHostage(h);
        continue;
      }
      const lead = this.nearestPlayer(h.x + h.w / 2, h.y + h.h / 2);
      if (!lead) continue;
      const dx = lead.x + lead.w / 2 - (h.x + h.w / 2);
      if (Math.abs(dx) > 320) {
        // Never let an escortee strand the run in unreachable geometry.
        h.x = lead.x - Math.sign(dx || 1) * 34;
        h.y = lead.y;
        h.vx = 0;
        h.vy = 0;
        continue;
      }
      if (Math.abs(dx) > 44) {
        h.vx = Math.sign(dx) * 155;
        h.facing = Math.sign(dx) || 1;
      } else {
        h.vx *= Math.pow(0.02, dt);
      }
      h.vy = Math.min(h.vy + GRAVITY_DOWN * dt, MAX_FALL);
      if (h.grounded && this.solidPoint(h.x + (h.facing > 0 ? h.w + 4 : -4), h.y + h.h - 6)) h.vy = -620;
      this.carry(h);
      this.moveActor(h, h.vx * dt, h.vy * dt, false);
      if (h.grounded && h.vy > 0) h.vy = 0;
      if (h.y > this.level.height + 60) {
        h.x = lead.x;
        h.y = lead.y - 24;
        h.vx = 0;
        h.vy = 0;
      }
    }
  }

  private freeHostage(h: Hostage) {
    h.freed = true;
    this.invalidateCounts();
    this.score += 300;
    this.audio.chime();
    this.floatText(h.x, h.y - 20, "RECOVERED", "#80ceff");
    this.burst(h.x + 8, h.y + 20, 12, "#80ceff", 110, "spark");
  }

  private nearestPlayer(x: number, y: number): Player | null {
    let best: Player | null = null;
    let bd = Infinity;
    if (this.player.alive) {
      bd = Math.hypot(this.player.x - x, this.player.y - y);
      best = this.player;
    }
    for (const m of this.partners) {
      if (!m.player.alive) continue;
      const d = Math.hypot(m.player.x - x, m.player.y - y);
      if (d < bd) {
        bd = d;
        best = m.player;
      }
    }
    return best;
  }

  // ── Core defense ───────────────────────────────────────────────────────

  private simCore(_dt: number) {
    const c = this.coreObj;
    if (!c) return;
    c.flash = Math.max(0, c.flash - STEP);
    if (this.coreHitCd > 0) return;
    for (const e of this.enemies) {
      if (!e.alive || e.kind === "gen") continue;
      if (!aabb(e, c)) continue;
      c.hp -= 1;
      c.flash = 0.2;
      this.coreHitCd = 0.55;
      this.addTrauma(0.25);
      this.audio.coreHit();
      this.burst(e.x + e.w / 2, e.y + e.h / 2, 8, "#80ceff", 120, "spark");
      if (c.hp <= 0) this.failCore();
      break;
    }
  }

  private failCore() {
    if (this.mode !== "playing") return;
    this.mode = "dead";
    this.audio.die();
    const c = this.coreObj;
    this.floatText(c ? c.x : this.player.x, this.player.y - 30, "CORE LOST", "#e05a52");
    this.burst(c ? c.x + c.w / 2 : this.player.x, c ? c.y + c.h / 2 : this.player.y, 24, "#80ceff", 220, "spark");
    this.persist(false);
    this.emitHud(true);
  }

  private simIdle(dt: number) {
    const p = this.player;
    p.vy += GRAVITY_DOWN * dt;
    this.moveActor(p, 0, p.vy * dt, false);
    if (p.grounded) p.vy = 0;
    p.walk += dt * 1.4;
    p.aim = Math.sin(this.time * 0.8) * 0.2;
    this.updateParticles(dt);
  }

  private updateMovers() {
    for (const p of this.level.platforms) {
      if (!p.moving) continue;
      const prevX = p.x;
      const prevY = p.y;
      const t = ((this.time + p.moving.phase) / p.moving.period) * Math.PI * 2;
      p.x = (p.ox ?? 0) + Math.sin(t) * p.moving.ax;
      p.y = (p.oy ?? 0) + Math.sin(t) * p.moving.ay;
      p.dx = p.x - prevX;
      p.dy = p.y - prevY;
    }
  }

  private carry(a: Rect & { vx: number; vy: number; grounded: boolean }) {
    if (!a.grounded) return;
    this.platformIndex();
    for (const p of this.platMoving) {
      // Support window is a little wider than strict contact so fast movers
      // don't detach the rider. The carrier's delta is applied through the
      // same resolved collision path as normal movement, so a descending mover
      // can never drag someone through the floor beneath it.
      if (a.y + a.h <= p.y + 8 && a.y + a.h >= p.y - 6 && a.x + a.w > p.x && a.x < p.x + p.w) {
        const dx = p.dx ?? 0;
        const dy = p.dy ?? 0;
        if (dx !== 0 || dy !== 0) this.moveActor(a, dx, dy, false, true);
      }
    }
  }

  private tryBounce(a: Player | Enemy) {
    if (!a.grounded) return;
    this.platformIndex();
    for (const p of this.platBounce) {
      if (!p.bounce) continue; // narrows p.bounce to number below
      if (a.y + a.h <= p.y + 6 && a.y + a.h >= p.y - 4 && a.x + a.w > p.x && a.x < p.x + p.w) {
        a.vy = p.bounce;
        a.grounded = false;
        a.squash = 1.25;
        if ("dash" in a) this.audio.bounce();
        this.burst(a.x + a.w / 2, a.y + a.h, 8, "#c5ccd6", 90, "spark");
        break;
      }
    }
  }

  private spawnWaves() {
    const waves = this.level.waves;
    const p = this.player;
    if (waves) {
      while (this.waveI < waves.length && this.missionTime >= waves[this.waveI].at) {
        const w = waves[this.waveI];
        for (const f of w.foes) {
          this.spawnedCount++;
          this.enemies.push(this.makeEnemy(f.kind, f.x, f.y, f.target));
        }
        this.audio.wave();
        this.floatText(this.player.x, this.player.y - 30, "WAVE", "#c5ccd6");
        this.waveI++;
      }
    }
    // Scripted events: position triggers, cache grabs, door unlocks.
    const evs = this.level.events;
    if (!evs) return;
    for (let i = 0; i < evs.length; i++) {
      const st = this.events[i];
      if (!st || st.fired) continue;
      const ev = evs[i];
      let cond = false;
      if (ev.atX !== undefined) cond = p.x + p.w / 2 >= ev.atX;
      else if (ev.afterIntel !== undefined) cond = this.liveCounts().intel >= ev.afterIntel;
      else if (ev.onExitOpen) cond = this.exitOpen;
      if (!cond) continue;
      if (ev.delay !== undefined) {
        st.timer += STEP;
        if (st.timer < ev.delay) continue;
      }
      st.fired = true;
      for (const f of ev.spawn) {
        this.spawnedCount++;
        this.enemies.push(this.makeEnemy(f.kind, f.x, f.y, f.target));
      }
      this.audio.wave();
      if (ev.shout) this.floatText(this.player.x, this.player.y - 30, ev.shout, "#c5ccd6");
    }
  }

  // Note on the `?? 0` fallbacks below: load-time validation
  // (validateLevelForLoad) guarantees race missions carry timeLimit,
  // collect missions carry collectNeed and survive/defend missions carry
  // surviveTime, so the fallbacks are unreachable for loaded missions.
  // They stay as belt-and-braces for any MissionDef built outside the
  // load path — a missing field must fail at load, never silently win/lose.
  private computeExitOpen() {
    const k = this.mission.kind;
    if (k === "extract") return true;
    const c = this.liveCounts();
    if (k === "exterminate") return c.alive === 0;
    if (k === "collect") {
      const need = this.mission.collectNeed ?? 0;
      return c.intel >= need;
    }
    if (k === "survive") return this.missionTime >= (this.mission.surviveTime ?? 0);
    if (k === "hunt") return c.targetsAlive === 0;
    if (k === "race") return true;
    if (k === "boss") return c.mechAlive === 0;
    if (k === "defend") {
      return !!this.coreObj && this.coreObj.hp > 0 && this.missionTime >= (this.mission.surviveTime ?? 0);
    }
    if (k === "rescue") return c.hostagesFreed >= this.hostageList.length;
    return true;
  }

  private objective(): { objective: string; detail: string } {
    const k = this.mission.kind;
    const c = this.liveCounts();
    if (k === "extract") return { objective: "Reach the door", detail: this.exitOpen ? "Door is open" : "" };
    if (k === "exterminate") {
      const n = c.alive;
      return { objective: "Clear the roster", detail: n === 0 ? "Door is open" : `${n} remaining` };
    }
    if (k === "collect") {
      const need = this.mission.collectNeed ?? 0;
      const have = c.intel;
      return { objective: "Recover the caches", detail: `${have} / ${need}` };
    }
    if (k === "survive") {
      const left = Math.max(0, (this.mission.surviveTime ?? 0) - this.missionTime);
      return {
        objective: left > 0 ? "Hold the line" : "Get to the hatch",
        detail: left > 0 ? fmtTime(left) : "Door is open",
      };
    }
    if (k === "race") {
      const left = Math.max(0, (this.mission.timeLimit ?? 0) - this.missionTime);
      return { objective: "Beat the clock", detail: left > 0 ? fmtTime(left) : "The door is open — go" };
    }
    if (k === "boss") {
      const mech = this.enemies.find((e) => e.kind === "mech" && e.alive);
      if (!mech) return { objective: "Break the mech", detail: "Door is open" };
      const shield = c.genAlive > 0;
      return {
        objective: "Break the mech",
        detail: shield ? `Phase ${mech.phase} · pylons online` : `Phase ${mech.phase} · ${Math.max(0, Math.ceil(mech.hp))} hp`,
      };
    }
    if (k === "defend") {
      const c = this.coreObj;
      const left = Math.max(0, (this.mission.surviveTime ?? 0) - this.missionTime);
      const core = c ? `core ${Math.max(0, c.hp)}/${c.maxHp}` : "core";
      return {
        objective: left > 0 ? "Hold the core" : "Get to the hatch",
        detail: left > 0 ? `${core} · ${fmtTime(left)}` : core,
      };
    }
    if (k === "rescue") {
      return { objective: "Recover the hostages", detail: `${c.hostagesFreed} / ${this.hostageList.length}` };
    }
    const live = c.targetsAlive > 0;
    return { objective: "Put down the mark", detail: live ? "Target is live" : "Door is open" };
  }

  private updateAimFor(p: Player, c: Ctl) {
    const gx = p.x + p.w * 0.7;
    const gy = p.y + 16;
    if (c.mouseAim) {
      p.aim = Math.atan2(c.aimY - gy, c.aimX - gx);
      if (Math.abs(c.aimX - gx) > 8) p.facing = c.aimX >= gx ? 1 : -1;
    } else {
      p.aim = p.facing >= 0 ? 0 : Math.PI;
    }
  }

  private playerShoot(p: Player) {
    // Wave 0.4: the firing def resolves through the weapon registry, so a
    // registry weapon (equipped via equipRegistryWeapon) fires with its own
    // pellets / splash / bounce / pierce. The 5 live core weapons resolve
    // to the exact WEAPONS entries, so live balance is untouched.
    const defId = p === this.player ? this.activeWeaponDefId : p.weapon;
    const w = this.weaponDefFor(defId) ?? WEAPONS[p.weapon];
    if (w.charge > 0 && p.charge < w.charge) {
      // Rail spooling: hold the trigger, no cooldown is spent yet.
      const cx = p.x + p.w / 2 + Math.cos(p.aim) * 22;
      const cy = p.y + 16 + Math.sin(p.aim) * 14;
      this.spawnParticle(cx, cy, 0, 0, 0.08, 1 + p.charge * 3, "#9fd8ff", "flash");
      return;
    }
    const twin = p.overdrive > 0 && w.pellets === 1;
    const shots = (w.pellets > 1 ? w.pellets : twin ? 2 : 1);
    const cdBase = p.overdrive > 0 ? w.cooldown * 0.78 : w.cooldown;
    p.fireCd = p === this.player ? cdBase / this.augFireRateMul : cdBase;
    p.recoil = 1;
    p.charge = 0;
    const mx = p.x + p.w / 2;
    const my = p.y + 16;
    const base = p.aim + (this.simRng.next() * 2 - 1) * p.heat;
    p.heat = Math.min(BLOOM_MAX, p.heat + BLOOM_ADD * (w.pellets > 1 ? 2 : 1));
    if (p === this.player) this.shotsFired += shots;
    // Wave 0.4: augmentation damage / crit, rolled on the seeded sim RNG.
    let dmg = w.dmg;
    if (p === this.player) {
      dmg *= this.augDamageMul;
      if (w.blast > 0) dmg *= this.augGrenadeMul;
      if (this.augCritChance > 0 && this.simRng.next() < this.augCritChance) {
        dmg *= this.augCritMul;
      }
    }

    const fire = (ang: number) => {
      const ox = mx + Math.cos(ang) * 22;
      const oy = my + Math.sin(ang) * 14;
      this.spawnBullet(ox, oy, Math.cos(ang) * w.speed, Math.sin(ang) * w.speed, true, w.radius, dmg, defId);
      this.burst(ox, oy, 2, "#f4f1ea", 60, "spark");
    };

    if (w.pellets > 1) {
      for (let i = 0; i < w.pellets; i++) {
        const off = (i / (w.pellets - 1) - 0.5) * w.spread + (this.simRng.next() * 2 - 1) * 0.03;
        fire(base + off);
      }
    } else if (twin) {
      fire(base - 0.045);
      fire(base + 0.045);
    } else {
      fire(base);
    }

    // Recoil is real: heavy guns shove the shooter. Aim down to launch.
    p.vx -= Math.cos(base) * w.kick;
    if (w.kick > 200) p.vy -= Math.sin(base) * w.kick * 0.9;
    if (p.grounded) p.vx = clamp(p.vx, -MAX_RUN * 1.6, MAX_RUN * 1.6);

    if (w.shells) this.ejectShell(p, base);
    EventBus.emit("weapon:fire", {
      weaponId: defId,
      x: mx,
      y: my,
      dirX: Math.cos(base),
      dirY: Math.sin(base),
    });
    const fx = mx + Math.cos(base) * 26;
    const fy = my + Math.sin(base) * 14;
    this.spawnParticle(fx, fy, Math.cos(base) * 30, Math.sin(base) * 30 - 10, 0.08, w.pellets > 1 ? 3.2 : 2.4, "#f8e9b8", "flash");
    this.spawnParticle(fx, fy, Math.cos(base) * 40, Math.sin(base) * 40, 0.07, w.pellets > 1 ? 3.4 : 2.2, "#ffd9a0", "muzzle", undefined, base, 0);

    if (defId === "shotgun") this.audio.shotgun();
    else if (defId === "rail") this.audio.rail();
    else if (defId === "grenade") this.audio.launch();
    else if (defId === "smg") this.audio.smg();
    else this.audio.shoot();
    this.addTrauma(w.trauma);
  }

  /** Brass to the side of the muzzle: pooled, allocation-free (visual RNG). */
  private ejectShell(p: Player, ang: number) {
    const perp = ang + Math.PI * 0.5;
    const bx = p.x + p.w / 2 + Math.cos(ang) * 16;
    const by = p.y + 16 + Math.sin(ang) * 10;
    const vr = this.visualRng;
    this.spawnParticle(
      bx + Math.cos(perp) * 4,
      by + Math.sin(perp) * 4,
      Math.cos(perp) * (90 + vr.next() * 70) - p.vx * 0.15,
      Math.sin(perp) * (50 + vr.next() * 40) - 140 - p.vy * 0.1,
      0.85 + vr.next() * 0.3,
      1.7,
      "#c9a44a",
      "shell",
      undefined,
      vr.next() * Math.PI * 2,
      16 + vr.next() * 14,
    );
  }

  private spawnBullet(
    x: number,
    y: number,
    vx: number,
    vy: number,
    fromPlayer: boolean,
    r: number,
    dmg = 1,
    kind: BulletKind = "rifle",
  ) {
    const def = kind === "enemy" || kind === "missile" ? null : this.weaponDefFor(kind);
    const bs = this.bullets;
    let b: Bullet | undefined;
    for (let i = 0; i < bs.length; i++) {
      const j = (this.bulletCursor + i) % bs.length;
      if (!bs[j].alive) {
        b = bs[j];
        this.bulletCursor = (j + 1) % bs.length;
        break;
      }
    }
    if (!b) {
      b = {
        alive: true,
        x,
        y,
        vx,
        vy,
        fromPlayer,
        life: 1.4,
        r,
        dmg,
        kind,
        bounces: 0,
        pierce: false,
        pierceWalls: false,
        gravity: 0,
        fuse: 0,
        blast: 0,
        px: x,
        py: y,
        hitIds: new Set(),
      };
      bs.push(b);
      this.bulletCursor = 0;
    } else {
      b.alive = true;
      b.hitIds.clear();
    }
    b.x = x;
    b.y = y;
    b.px = x;
    b.py = y;
    b.vx = vx;
    b.vy = vy;
    b.fromPlayer = fromPlayer;
    b.r = r;
    b.dmg = dmg;
    b.kind = kind;
    b.bounces = def ? def.bounces : 0;
    b.pierce = def ? def.pierce : false;
    b.pierceWalls = def ? def.pierceWalls : false;
    b.gravity = def ? def.gravity : kind === "missile" ? MISSILE.gravity : 0;
    b.fuse = def ? def.fuse : kind === "missile" ? MISSILE.fuse : 0;
    b.blast = def ? def.blast : kind === "missile" ? MISSILE.blast : 0;
    b.life = def ? def.life : kind === "missile" ? MISSILE.fuse : 1.4;
  }

  /**
   * Rebuild the bullet broadphase grids from live positions (A-1).
   * Enemies don't move during simBullets, so one build per simBullets
   * call stays valid for every substep. Platforms live in the per-level
   * grid built by platformIndex() instead (statics never move). Grids
   * hold indices, not objects, and every query re-checks alive/solid
   * flags, so kills mid-tick are still honored. Built lazily on first
   * use per tick — a tick with no live bullets builds nothing.
   */
  private buildBulletGrids() {
    this.platformIndex();
    const eg = this.enemyGrid;
    eg.clear();
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      eg.insert(i, e.x, e.y, e.w, e.h);
    }
    this.bulletGridsTick = this.simTick;
  }

  private bulletWall(b: Bullet): boolean {
    if (b.pierceWalls) return false;
    if (this.bulletGridsTick !== this.simTick) this.buildBulletGrids();
    const out = this.queryScratch;
    const plats = this.level.platforms;
    out.length = 0;
    this.platformGrid.query(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2, out);
    sortUnique(out);
    for (let i = 0; i < out.length; i++) {
      const plat = plats[out[i]];
      if (plat.oneWay) continue;
      if (b.x - b.r < plat.x + plat.w && b.x + b.r > plat.x && b.y - b.r < plat.y + plat.h && b.y + b.r > plat.y) return true;
    }
    // Moving platforms aren't in the static grid (their positions change
    // per tick); there are only a few, so scan them directly.
    for (const plat of this.platMoving) {
      if (plat.oneWay) continue;
      if (b.x - b.r < plat.x + plat.w && b.x + b.r > plat.x && b.y - b.r < plat.y + plat.h && b.y + b.r > plat.y) return true;
    }
    return false;
  }

  private bulletHits(b: Bullet, r: Rect): boolean {
    return b.x - b.r < r.x + r.w && b.x + b.r > r.x && b.y - b.r < r.y + r.h && b.y + b.r > r.y;
  }

  private simBullets(dt: number) {
    const p = this.player;
    const out = this.queryScratch;
    for (const b of this.bullets) {
      if (!b.alive) continue;
      if (b.gravity !== 0) b.vy += b.gravity * dt;
      b.life -= dt;
      if (b.fuse > 0) b.fuse -= dt;
      b.px = b.x;
      b.py = b.y;
      const travel = Math.hypot(b.vx, b.vy) * dt;
      const steps = Math.max(1, Math.min(64, Math.ceil(travel / 9)));
      // Recomputed after every ricochet: the per-substep increments derive
      // from the velocity, and a stale sx/sy shoves the bullet back into the
      // wall it just bounced off — a horizontal SMG shot burned all 3 of its
      // bounces on a single wall hit (bounce, re-enter, bounce, re-enter…).
      let sx = (b.vx * dt) / steps;
      let sy = (b.vy * dt) / steps;
      for (let i = 0; i < steps; i++) {
        // One impact costs at most one bounce, even when a corner strike
        // touches a wall on both axes in the same substep. (Was two
        // closures allocated per substep; now plain locals, inlined.)
        let bounced = false;
        // Axis-separated so ricochets know which face was struck.
        const prevX = b.x;
        b.x += sx;
        if (this.bulletWall(b)) {
          let spent = false;
          if (bounced) spent = true;
          else if (b.bounces > 0) {
            b.bounces--;
            bounced = true;
            spent = true;
          }
          if (spent) {
            const r = WeaponTraitManager.reflectVector(b.vx, b.vy, -Math.sign(sx) || -1, 0, 0.82);
            b.vx = r.x;
            b.vy = r.y;
            b.x = prevX;
            sx = (b.vx * dt) / steps;
            sy = (b.vy * dt) / steps;
            this.audio.ricochet();
            this.burst(b.x, b.y, 3, "#f4f1ea", 90, "spark");
          } else {
            this.killBullet(b, true);
          }
        }
        if (!b.alive) break;
        const prevY = b.y;
        b.y += sy;
        if (this.bulletWall(b)) {
          let spent = false;
          if (bounced) spent = true;
          else if (b.bounces > 0) {
            b.bounces--;
            bounced = true;
            spent = true;
          }
          if (spent) {
            const r = WeaponTraitManager.reflectVector(b.vx, b.vy, 0, -Math.sign(sy) || -1, 0.7);
            b.vx = r.x;
            b.vy = r.y;
            b.y = prevY;
            sx = (b.vx * dt) / steps;
            sy = (b.vy * dt) / steps;
            this.burst(b.x, b.y, 2, "#c9a44a", 60, "spark");
          } else {
            this.killBullet(b, true);
          }
        }
        if (!b.alive) break;

        if (b.x < -60 || b.x > this.level.width + 60 || b.y < -120 || b.y > this.level.height + 80) {
          this.killBullet(b, false);
          break;
        }

        if (b.fromPlayer) {
          // Broadphase: only enemies in the bullet's cells, visited in
          // roster order (sorted indices) so the first hit, pierce order
          // and damage sequence match the brute-force scan exactly.
          // Dense-cluster fallback: when the candidate list is long
          // (enemies piled into the same cells) sorting it costs more
          // than the roster scan, so fall back to the scan — same order,
          // same result.
          if (this.bulletGridsTick !== this.simTick) this.buildBulletGrids();
          out.length = 0;
          // Truncated query: a dense cluster bails out at 33 candidates
          // and the roster scan below runs instead — cheaper than sorting
          // a candidate list that long, same order, same result.
          if (!this.enemyGrid.query(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2, out, 33)) {
            for (const e of this.enemies) {
              if (!e.alive || b.hitIds.has(e.id)) continue;
              if (!this.bulletHits(b, e)) continue;
              this.hitEnemyWithBullet(b, e);
              if (!b.alive) break;
            }
          } else {
            sortUnique(out);
            for (let k = 0; k < out.length; k++) {
              const e = this.enemies[out[k]];
              if (!e.alive || b.hitIds.has(e.id)) continue;
              if (!this.bulletHits(b, e)) continue;
              this.hitEnemyWithBullet(b, e);
              if (!b.alive) break;
            }
          }
        } else if (b.alive) {
          if (p.alive && p.invuln <= 0 && p.dash <= 0 && this.bulletHits(b, p)) {
            if (b.blast > 0) this.killBullet(b, false);
            else {
              b.alive = false;
              this.hurtActor(p, 1, Math.sign(b.vx) || -p.facing, "bullet");
            }
          } else {
            for (const m of this.partners) {
              const q = m.player;
              if (!q.alive || q.invuln > 0 || !this.bulletHits(b, q)) continue;
              if (b.blast > 0) this.killBullet(b, false);
              else {
                b.alive = false;
                this.hurtActor(q, 1, Math.sign(b.vx) || -q.facing, "bullet");
              }
              break;
            }
          }
        }
        if (!b.alive) break;
      }
      if (!b.alive) continue;
      // A fused round detonates when its fuse runs out. (The old test
      // `b.fuse > 0 && b.fuse <= 0` could never be true, so grenades only
      // ever blew up on wall impact or life expiry, never mid-air.)
      // Every blast round spawns with fuse > 0 (grenade 1.25, registry
      // splash 1.0, missile 2.4), so fuse <= 0 here means the fuse expired.
      if (b.fuse <= 0 && b.blast > 0) this.killBullet(b, false);
      else if (b.life <= 0) this.killBullet(b, false);
    }
  }

  private hitEnemyWithBullet(b: Bullet, e: Enemy) {
    const dir = Math.sign(b.vx) || 1;
    const headY = e.y + e.h * HEADSHOT_ZONE;
    const soft = e.kind !== "drone" && e.kind !== "gen" && e.kind !== "mech";
    const weak = e.kind === "mech" && b.y <= e.y + e.h * 0.42;
    const head = (soft && b.y <= headY) || weak;
    // Shield trooper plates block everything except headshots and rear shots.
    if (e.kind === "shield" && !head && dir === e.facing) {
      this.burst(b.x, b.y, 7, "#d9e2e8", 140, "spark");
      this.addDecal(b.x + dir * 4, b.y, 2, 14);
      this.audio.clink();
      e.flash = Math.max(e.flash, 0.08);
      this.addTrauma(0.06);
      if (!b.pierce) b.alive = false;
      return;
    }
    if (b.blast > 0) {
      this.killBullet(b, false);
      return;
    }
    // The mech's barrier eats the round: no hit credit, no headshot, no
    // damage number — damageEnemy() plays the block feedback and returns
    // without dealing damage. (Counters used to increment here before the
    // block, so blocked shots inflated accuracy and headshot totals.)
    if (e.kind === "mech" && e.shieldUp) {
      this.damageEnemy(e, b.dmg, dir, head);
      b.hitIds.add(e.id);
      if (!b.pierce) b.alive = false;
      return;
    }
    if (head) this.headshots++;
    this.shotsHit++;
    const headMul = b.fromPlayer ? 2 * this.augHeadshotMul : 2;
    this.damageEnemy(e, head ? b.dmg * headMul : b.dmg, dir, head);
    b.hitIds.add(e.id);
    if (!b.pierce) b.alive = false;
  }

  private killBullet(b: Bullet, wall: boolean) {
    b.alive = false;
    if (b.blast > 0) {
      this.explode(b.x, b.y, b.blast, b.dmg, b.fromPlayer);
      return;
    }
    const dx = wall ? b.x - b.vx * 0.004 : b.x;
    const dy = wall ? b.y - b.vy * 0.004 : b.y;
    this.addDecal(dx, dy, wall ? 2.6 + this.visualRng.next() * 2 : 3, wall ? 26 : 20);
    this.burst(b.x, b.y, 5, b.fromPlayer ? "#f4f1ea" : "#e07068", 70, "spark");
  }

  /** Radial damage used by grenades and boss missiles. */
  private explode(x: number, y: number, radius: number, dmg: number, fromPlayer: boolean) {
    this.audio.explode();
    this.addTrauma(fromPlayer ? 0.5 : 0.42);
    if (!this.reduced) this.hitstop = Math.max(this.hitstop, 0.03);
    this.burst(x, y, 22, "#ffd9a0", 260, "spark");
    this.burst(x, y, 8, "#7a7f8c", 120, "dust");
    this.spawnParticle(x, y, 0, 0, 0.3, radius / 6, "#f0c070", "ring");
    this.addDecal(x, y, radius * 0.16, 32);
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const cx = e.x + e.w / 2;
      const cy = e.y + e.h / 2;
      const d = Math.hypot(cx - x, cy - y);
      if (d > radius) continue;
      const f = 1 - d / radius;
      const splashDmg = fromPlayer ? Math.max(1, dmg * f * this.augSplashMul) : Math.max(1, dmg * f);
      this.damageEnemy(e, splashDmg, Math.sign(cx - x) || 1, false);
      e.vy -= 140 * f;
      e.grounded = false;
    }
    if (fromPlayer) return;
    for (const actor of this.actors()) {
      if (!actor.alive || actor.invuln > 0 || actor.dash > 0) continue;
      const d = Math.hypot(actor.x + actor.w / 2 - x, actor.y + actor.h / 2 - y);
      if (d < radius) this.hurtActor(actor, 1, Math.sign(actor.x - x) || 1, "explosion");
    }
  }

  /**
   * P1 plus live partners. Solo returns the cached array (no throwaway per
   * call); co-op builds a fresh one so nested callers never see it mutate.
   */
  private actors(): Player[] {
    if (!this.partners.length) return this.actorsSolo;
    const out: Player[] = [this.player];
    for (const m of this.partners) if (m.player.alive) out.push(m.player);
    return out.length === 1 ? this.actorsSolo : out;
  }

  private simEnemies(dt: number) {
    const p = this.player;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.flash = Math.max(0, e.flash - dt);
      e.stun = Math.max(0, e.stun - dt);
      e.fireCd = Math.max(0, e.fireCd - dt);
      e.hopCd = Math.max(0, e.hopCd - dt);
      e.squash += (1 - e.squash) * (1 - Math.exp(-12 * dt));

      if (e.kind !== "drone") {
        e.vy += GRAVITY_DOWN * dt;
        e.vy = Math.min(e.vy, MAX_FALL);
      }

      if (e.stun <= 0) {
        const dx = p.x + p.w / 2 - (e.x + e.w / 2);
        const dy = p.y + p.h / 2 - (e.y + e.h / 2);
        const dist = Math.hypot(dx, dy);
        const see = dist < 520 && Math.abs(dy) < 240;

        if (e.kind === "walker" || e.kind === "brute") {
          const speed = e.kind === "brute" ? (see ? 90 : 55) : see ? 110 : 70;
          const coreX = this.coreObj ? this.coreObj.x + this.coreObj.w / 2 : 0;
          if (see) e.patrolDir = dx >= 0 ? 1 : -1;
          else if (this.coreObj && Math.abs(e.x - coreX) > 40) e.patrolDir = coreX > e.x ? 1 : -1;
          else if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
          e.vx = e.patrolDir * speed;
          e.facing = e.patrolDir;
          if (e.kind === "brute" && see && e.fireCd <= 0 && dist < 460) {
            this.enemyShoot(e, Math.atan2(dy, dx));
            e.fireCd = 1.35;
          }
        } else if (e.kind === "shooter") {
          e.facing = dx >= 0 ? 1 : -1;
          e.vx *= Math.pow(0.02, dt);
          if (see && e.fireCd <= 0) {
            this.enemyShoot(e, Math.atan2(dy, dx));
            e.fireCd = 1.05;
          }
          if (!see) {
            if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
            e.vx = e.patrolDir * 50;
            e.facing = e.patrolDir;
          }
        } else if (e.kind === "jumper") {
          e.facing = dx >= 0 ? 1 : -1;
          if (e.grounded && e.hopCd <= 0) {
            e.vy = -620;
            e.vx = e.facing * 210;
            e.grounded = false;
            e.hopCd = 0.7;
            e.squash = 1.2;
          }
        } else if (e.kind === "drone") {
          const hover = e.homeY + Math.sin(this.time * 2.2 + e.id) * 16;
          // Bob is clamped against solid geometry (clampBobY): the raw
          // hover target would sink up to 16 px into floors/ceilings.
          e.y = this.clampBobY(e, e.y + (hover - e.y) * (1 - Math.exp(-5 * dt)));
          e.vy = 0;
          if (see) {
            e.patrolDir = dx >= 0 ? 1 : -1;
            e.vx = e.patrolDir * 95;
            e.facing = e.patrolDir;
            if (e.fireCd <= 0 && dist < 500) {
              this.enemyShoot(e, Math.atan2(dy, dx));
              e.fireCd = 1.25;
            }
          } else {
            e.vx = e.patrolDir * 40;
            if (e.x < e.homeX - 90 || e.x > e.homeX + 90) e.patrolDir *= -1;
            e.facing = e.patrolDir;
          }
        } else if (e.kind === "turret") {
          e.vx = 0;
          e.facing = dx >= 0 ? 1 : -1;
          if (see && e.fireCd <= 0 && dist < 540) {
            this.enemyShoot(e, Math.atan2(dy, dx));
            e.fireCd = 1.15;
          }
        } else if (e.kind === "shield") {
          // Plate-first advance. Always faces you, so flank it or go over the top.
          if (see) {
            e.patrolDir = dx >= 0 ? 1 : -1;
            e.facing = e.patrolDir;
            e.vx = e.patrolDir * 78;
          } else {
            if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
            e.vx = e.patrolDir * 46;
            e.facing = e.patrolDir;
          }
        } else if (e.kind === "gunner") {
          // Heavy cannon: plants feet and throws a tri-round spread when you're in lane.
          e.facing = dx >= 0 ? 1 : -1;
          if (see) {
            e.vx *= Math.pow(0.02, dt);
            if (e.fireCd <= 0 && dist < 560) {
              const ang0 = Math.atan2(dy, dx);
              for (let i = -1; i <= 1; i++) {
                const a = ang0 + i * 0.16;
                const ox = e.x + e.w / 2 + Math.cos(a) * 16;
                const oy = e.y + 14 + Math.sin(a) * 10;
                this.spawnBullet(ox, oy, Math.cos(a) * ENEMY_BULLET_SPEED, Math.sin(a) * ENEMY_BULLET_SPEED, false, 3.2);
              }
              this.audio.enemyShot();
              e.fireCd = 1.35;
            }
          } else {
            if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
            e.vx = e.patrolDir * 55;
            e.facing = e.patrolDir;
          }
        } else if (e.kind === "mech") {
          this.simMech(e, dt, dx, dy, dist);
        } else if (e.kind === "gen") {
          e.vx = 0;
          e.vy = 0;
        } else if (e.kind === "sniper") {
          // Long sightline: laser tracks you while charging, locks, then a fast shot.
          const sniperSee = dist < 700 && Math.abs(dy) < 300;
          e.facing = dx >= 0 ? 1 : -1;
          if (sniperSee) {
            e.vx *= Math.pow(0.02, dt);
            if (e.aimT < SNIPER_AIM) {
              // Beam tracks the player with a little lag — dodgeable until it locks.
              const k = 1 - Math.exp(-7 * dt);
              e.lx += (p.x + p.w / 2 - e.lx) * k;
              e.ly += (p.y + p.h * 0.4 - e.ly) * k;
            }
            e.aimT += dt;
            if (e.aimT >= SNIPER_AIM + SNIPER_LOCK) {
              const ox = e.x + e.w / 2 + e.facing * 14;
              const oy = e.y + 14;
              const ang = Math.atan2(e.ly - oy, e.lx - ox);
              this.spawnBullet(ox, oy, Math.cos(ang) * SNIPER_BULLET_SPEED, Math.sin(ang) * SNIPER_BULLET_SPEED, false, 3.6);
              this.audio.enemyShot();
              this.addTrauma(0.1);
              e.aimT = 0.3;
            }
          } else {
            e.aimT = Math.max(0, e.aimT - dt * 2.5);
            e.lx = e.x + e.w / 2;
            e.ly = e.y + 14;
            if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
            e.vx = e.patrolDir * 40;
            e.facing = e.patrolDir;
          }
        } else {
          // Wave 0.4: registry kinds with no bespoke branch are driven by
          // EnemyAIController with the seeded sim RNG (wiring only — no
          // new behaviours). Speed / fire cadence come from the registry.
          this.simGenericEnemy(e, dt, dx, dy, dist, see);
        }
      }

      if (e.kind === "gen") {
        // Pylons are bolted to their mount: hold station, hover slightly.
        // The ±3 px bob is clamped like the drone's so it cannot sink into
        // its mount floor.
        e.x = e.homeX;
        e.y = this.clampBobY(e, e.homeY + Math.sin(this.time * 1.6 + e.id) * 3);
      } else if (e.kind !== "drone") {
        this.carry(e);
        const was = e.grounded;
        this.moveActor(e, e.vx * dt, e.vy * dt, false);
        if (e.grounded && e.vy > 0) e.vy = 0;
        if (e.grounded && !was) e.squash = 0.82;
        this.tryBounce(e);
      } else {
        e.x += e.vx * dt;
        e.x = clamp(e.x, 0, this.level.width - e.w);
        if (this.wallAhead(e)) {
          e.patrolDir *= -1;
          e.vx *= -1;
        }
      }
      if (Math.abs(e.vx) > 20 && e.grounded) e.walk += dt * 10;

      if (p.alive && p.invuln <= 0 && p.dash <= 0 && aabb(p, e)) {
        this.hurtPlayer(1, Math.sign(p.x - e.x) || -e.facing, "contact");
      } else if (p.alive && aabb(p, e)) {
        // Bodies shove each other instead of ghosting through while invulnerable.
        const ovL = p.x + p.w - e.x;
        const ovR = e.x + e.w - p.x;
        const dir = ovL < ovR ? 1 : -1; // +1: enemy sits to the right of the player
        const ma = 1.6; // player is a solid body
        const mb = this.enemyMass(e.kind);
        const ka = mb / (ma + mb);
        const impulse = Math.min(130, Math.min(ovL, ovR) * 34);
        e.vx += dir * (impulse * ka) / mb;
      }
      if (e.kind !== "drone" && e.y > this.level.height + 40) this.killEnemy(e, false);
    }
  }

  /** Generic AI-driven steering for registry kinds (Wave 0.4 wiring). */
  private simGenericEnemy(e: Enemy, _dt: number, dx: number, _dy: number, _dist: number, see: boolean) {
    const p = this.player;
    const action = EnemyAIController.actionForKind(
      e.kind,
      { x: e.x, y: e.y, facing: e.facing },
      { x: p.x, y: p.y },
      e.fireCd,
      this.simRng,
    );
    if (!action) {
      // Unknown kind (no registry def): drift on patrol so it never freezes.
      if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
      e.vx = e.patrolDir * 50;
      e.facing = e.patrolDir;
      return;
    }
    const def = ENEMY_REGISTRY[e.kind];
    const speed = (def?.speed ?? 1) * 110;
    e.facing = dx >= 0 ? 1 : -1;
    e.vx = action.moveDir * speed;
    if (action.jump && e.grounded) {
      e.vy = -620;
      e.grounded = false;
      e.squash = 1.2;
    }
    if (action.fire && see && e.fireCd <= 0) {
      this.enemyShoot(e, action.aimAngle);
      e.fireCd = def?.attackCooldown ?? 1.2;
    }
    if (action.moveDir === 0) {
      // No AI directive (e.g. player outside perception): patrol the beat.
      if (this.ledgeAhead(e) || this.wallAhead(e)) e.patrolDir *= -1;
      e.vx = e.patrolDir * 50;
      e.facing = e.patrolDir;
    }
  }

  /** Soft repulsion so overlapping enemies jostle apart instead of stacking. */
  private separateEnemies() {
    const ens = this.enemies;
    // Measured: the nested loop is the cheaper path at every count the
    // game reaches. A grid version was tried and reverted — when enemies
    // cluster (they all chase the player) every query returns most of
    // the roster, and sorting those candidate lists per enemy costs far
    // more than the E^2 AABB tests (300 clustered enemies: grid 4-6 ms
    // vs nested 0.85 ms total sim). The real fix here is the per-kind
    // mass cache: enemyBox() used to fall back to the registry resolver
    // per overlapping pair.
    for (let i = 0; i < ens.length; i++) {
      const a = ens[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < ens.length; j++) {
        const b = ens[j];
        if (!b.alive) continue;
        if (!aabb(a, b)) continue;
        const ovL = a.x + a.w - b.x;
        const ovR = b.x + b.w - a.x;
        const overlap = Math.min(ovL, ovR);
        // Only separate side-by-side bodies; vertical overlaps are platform stacks.
        const vOv = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (overlap <= 0 || vOv <= 4) continue;
        const ma = this.enemyMass(a.kind);
        const mb = this.enemyMass(b.kind);
        const impulse = Math.min(90, overlap * 26);
        a.vx -= (impulse * mb) / (ma + mb);
        b.vx += (impulse * ma) / (ma + mb);
      }
    }
  }

  // ── Boss: armored mech ─────────────────────────────────────────────────

  private hasGenerator(): boolean {
    for (const e of this.enemies) if (e.alive && e.kind === "gen") return true;
    return false;
  }

  private simMech(e: Enemy, dt: number, dx: number, dy: number, dist: number) {
    const frac = e.maxHp > 0 ? e.hp / e.maxHp : 0;
    const phase = frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3;
    if (phase !== e.phase) {
      e.phase = phase;
      EventBus.emit("boss:phase_change", { bossId: e.bossId ?? "siege_mech", phase });
      this.audio.bossPhase();
      this.addTrauma(0.6);
      this.burst(e.x + e.w / 2, e.y + e.h / 2, 26, "#f0c070", 240, "spark");
      this.floatText(e.x + e.w / 2, e.y - 26, `PHASE ${phase}`, "#f0c070");
      if (!this.reduced) this.hitstop = Math.max(this.hitstop, 0.12);
    }
    e.shieldUp = this.hasGenerator();
    e.facing = dx >= 0 ? 1 : -1;
    if (e.grounded) e.vx *= Math.pow(0.05, dt);

    if (e.fireCd <= 0) {
      const aim = Math.atan2(dy, dx);
      if (e.shieldUp) {
        // Barrier up: it stalls and lets the pylons hold the room.
        this.enemyShoot(e, aim);
        e.fireCd = 1.7;
      } else if (phase === 1) {
        this.missileVolley(e, 3, 0.2);
        e.fireCd = 2.3;
      } else if (phase === 2) {
        this.missileVolley(e, 5, 0.15);
        this.enemyShoot(e, aim);
        e.fireCd = 1.7;
      } else {
        this.missileVolley(e, 5, 0.14);
        for (let i = -1; i <= 1; i++) {
          const a = aim + i * 0.12;
          const ox = e.x + e.w / 2 + Math.cos(a) * 40;
          const oy = e.y + 22 + Math.sin(a) * 20;
          this.spawnBullet(ox, oy, Math.cos(a) * ENEMY_BULLET_SPEED * 1.35, Math.sin(a) * ENEMY_BULLET_SPEED * 1.35, false, 3.4);
        }
        this.audio.enemyShot();
        this.addTrauma(0.14);
        e.fireCd = 1.1;
      }
    }

    // Stomp: close-range ground shockwave.
    if (dist < 190 && e.grounded && e.hopCd <= 0) {
      e.hopCd = 2.1;
      e.vy = -340;
      e.grounded = false;
      this.addTrauma(0.45);
      this.audio.stomp();
      this.burst(e.x + e.w / 2, e.y + e.h, 20, "#f0c070", 240, "dust");
      for (let i = -2; i <= 2; i++) {
        const a = i >= 0 ? 0.16 * i : Math.PI + 0.16 * i;
        this.spawnBullet(e.x + e.w / 2, e.y + e.h - 10, Math.cos(a) * 520, Math.sin(a) * 60, false, 4);
      }
    }

    // Phase 3: closing lunge.
    if (phase === 3 && e.grounded && dist > 220 && dist < 620 && Math.abs(dy) < 140) {
      e.vx = e.facing * 300;
    }
  }

  private missileVolley(e: Enemy, n: number, step: number) {
    const p = this.player;
    const base = Math.atan2(p.y - (e.y + 20), p.x + p.w / 2 - (e.x + e.w / 2));
    for (let i = 0; i < n; i++) {
      const a = base + (i - (n - 1) / 2) * step;
      const ox = e.x + e.w / 2 + Math.cos(a) * 34;
      const oy = e.y + 18 + Math.sin(a) * 18;
      this.spawnBullet(ox, oy, Math.cos(a) * 430 + (this.simRng.next() * 2 - 1) * 60, Math.sin(a) * 430 - 160, false, 4.2, 1, "missile");
      this.burst(ox, oy, 4, "#f0c070", 80, "spark");
    }
    this.audio.missiles();
    this.addTrauma(0.2);
  }

  private enemyShoot(e: Enemy, ang: number) {
    const ox = e.x + e.w / 2 + Math.cos(ang) * 16;
    const oy = e.y + (e.kind === "drone" ? e.h / 2 : 14) + Math.sin(ang) * 10;
    const spd = e.kind === "brute" ? ENEMY_BULLET_SPEED * 0.85 : ENEMY_BULLET_SPEED;
    this.spawnBullet(ox, oy, Math.cos(ang) * spd, Math.sin(ang) * spd, false, e.kind === "brute" ? 4.2 : 3);
    this.audio.enemyShot();
  }

  private ledgeAhead(e: Enemy) {
    const px = e.facing > 0 ? e.x + e.w + 6 : e.x - 6;
    const py = e.y + e.h + 8;
    return !this.solidAt(px, py);
  }

  private wallAhead(e: Enemy) {
    const px = e.facing > 0 ? e.x + e.w + 4 : e.x - 4;
    const py = e.y + e.h * 0.5;
    return this.solidAt(px, py);
  }

  /**
   * Platform index (A-3): static platforms sorted by x, rebuilt when the
   * level or its platform list changes. Gates are pushed into the array
   * during world init, so length is part of the validity check. Moving
   * platforms are kept out — their positions change every tick — and
   * scanned linearly; there are only a few of them.
   */
  private platformIndex() {
    const plats = this.level.platforms;
    if (this.platIndexLevel !== this.level || this.platIndexPlatforms !== plats || this.platIndexCount !== plats.length) {
      this.platIndexLevel = this.level;
      this.platIndexPlatforms = plats;
      this.platIndexCount = plats.length;
      this.platMoving = plats.filter((p) => p.moving);
      this.platBounce = plats.filter((p) => p.bounce);
      // Static-platform broadphase grid, rebuilt here once per level, not
      // once per tick. One-way slabs are IN the grid: solidAt counts them
      // as solid (probe semantics), bulletWall skips them at query time.
      const pg = this.platformGrid;
      pg.clear();
      for (let i = 0; i < plats.length; i++) {
        const p = plats[i];
        if (p.moving) continue;
        pg.insert(i, p.x, p.y, p.w, p.h);
      }
    }
  }

  private solidAt(x: number, y: number) {
    // Semantics match the old linear scan exactly, one-way slabs included:
    // solidAt is a probe, not a collision resolve, and the old code
    // counted one-way as solid (unlike geometry.js solidPointAt).
    // (An earlier binary-search version was WRONG: platforms sorted by x
    // do not have monotonic right edges, so a long platform could be
    // skipped. The grid query is a correct superset + exact re-check.)
    this.platformIndex();
    const out = this.queryScratch;
    out.length = 0;
    this.platformGrid.query(x, y, 0, 0, out);
    const plats = this.level.platforms;
    for (let i = 0; i < out.length; i++) {
      const p = plats[out[i]];
      if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) return true;
    }
    for (const p of this.platMoving) {
      if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) return true;
    }
    return false;
  }

  /** Refresh the cached actors() arrays after player/p2 identity changes. */
  private refreshActorsCache() {
    this.actorsSolo = [this.player];
  }

  /**
   * Clamp a hover-bob target so a flying/bolted body's box never overlaps
   * solid geometry. The anchor is the body's current (known-clean) y: if
   * the target overlaps, walk back toward the anchor in 1 px steps. If
   * the anchor itself already overlaps (drifted over a raised floor),
   * lift it straight up until it clears first. One-way slabs are ignored
   * (solidPoint semantics) — hover bodies pass through them by design.
   * Returns the anchor unchanged when no clean y exists within range.
   */
  private boxOverlapsSolid(x: number, y: number, w: number, h: number): boolean {
    const box = { x, y, w, h };
    for (const p of this.level.platforms) {
      if (p.oneWay) continue;
      if (aabb(box, p)) return true;
    }
    return false;
  }

  private clampBobY(e: Enemy, targetY: number): number {
    let anchor = e.y;
    if (this.boxOverlapsSolid(e.x, anchor, e.w, e.h)) {
      for (let i = 0; i < 128 && this.boxOverlapsSolid(e.x, anchor, e.w, e.h); i++) anchor -= 1;
    }
    if (!this.boxOverlapsSolid(e.x, targetY, e.w, e.h)) return targetY;
    const dir = targetY > anchor ? -1 : 1;
    let y = targetY;
    for (let i = 0; i < 128; i++) {
      y += dir;
      if ((dir < 0 && y <= anchor) || (dir > 0 && y >= anchor)) return anchor;
      if (!this.boxOverlapsSolid(e.x, y, e.w, e.h)) return y;
    }
    return anchor;
  }

  private simPickups() {
    const p = this.player;
    for (const k of this.pickups) {
      if (k.taken) continue;
      if (!aabb(p, k)) continue;
      k.taken = true;
      this.invalidateCounts();
      if (k.kind === "intel") {
        this.audio.intel();
        this.score += 150;
        this.floatText(k.x, k.y, "INTEL", "#c5ccd6");
        this.burst(k.x + 9, k.y + 9, 10, "#c5ccd6", 80, "spark");
      } else if (k.kind === "armor") {
        if (p.armor < MAX_ARMOR) p.armor += 1;
        this.audio.armorBreak();
        this.audio.chime();
        this.floatText(k.x, k.y, p.armor >= MAX_ARMOR ? "+PLATE" : "+ARMOR", "#aebfc8");
        this.burst(k.x + 9, k.y + 9, 10, "#aebfc8", 80, "spark");
      } else if (k.kind === "overdrive") {
        p.overdrive = OVERDRIVE_TIME;
        this.audio.boost();
        this.audio.chime();
        this.floatText(k.x, k.y, "OVERDRIVE", "#e2c07a");
        this.burst(k.x + 9, k.y + 9, 14, "#e2c07a", 130, "spark");
      } else {
        p.hp = Math.min(PLAYER_HP, p.hp + 1);
        EventBus.emit("player:heal", { amount: 1 });
        this.audio.pickup();
        this.floatText(k.x, k.y, "+HP", "#d8ddd4");
        this.burst(k.x + 9, k.y + 9, 10, "#d8ddd4", 80, "spark");
      }
    }
  }

  private damageEnemy(e: Enemy, dmg: number, dir: number, head = false) {
    // The mech's barrier eats everything until both pylons are scrap.
    if (e.kind === "mech" && e.shieldUp) {
      e.flash = 0.1;
      this.audio.clink();
      this.burst(e.x + e.w / 2, e.y + e.h * 0.4, 9, "#8fd8ff", 150, "spark");
      this.addTrauma(0.07);
      return;
    }
    e.hp -= dmg;
    e.flash = 0.12;
    EventBus.emit("enemy:damage", { x: e.x + e.w / 2, y: e.y, damage: dmg, head, weaponId: this.activeWeaponDefId });
    e.stun = head ? 0.16 : 0.08;
    const mass = this.enemyMass(e.kind);
    // Heavier enemies barely budge; light ones get thrown by the impact.
    e.vx += dir * Math.round(190 / mass);
    if (head) e.vy -= 60 / mass;
    this.audio.hit();
    if (head) this.audio.headshot();
    else this.audio.thunk();
    if (head) this.floatText(e.x + e.w / 2 - 14, e.y - 6, "HEADSHOT", "#ecece8");
    this.addTrauma(head ? 0.28 : 0.22);
    this.hitstop = this.reduced ? 0 : head ? 0.055 : 0.04;
    this.burst(e.x + e.w / 2, e.y + e.h * (head ? 0.2 : 0.5), head ? 10 : 8, "#c45c52", head ? 160 : 120, "ink");
    this.addDecal(dir > 0 ? e.x + e.w + 4 : e.x - 4, e.y + e.h * 0.5, 3 + dmg * 1.5, 30);
    if (e.hp <= 0) this.killEnemy(e, true);
  }

  private killEnemy(e: Enemy, scored: boolean) {
    if (!e.alive) return;
    e.alive = false;
    this.invalidateCounts();
    if (scored) {
      this.combo += 1;
      this.comboTimer = 2.2;
      const pts = enemyBox(e.kind).score * Math.max(1, this.combo);
      this.score += pts;
      this.kills += 1;
      // Wave 0.4: kill / progression events go to the facade when attached
      // (main.ts), so kills feed endless / achievements / the run layer.
      this.killSink?.handlePlayerKill({
        enemyKind: e.kind,
        isHeadshot: false,
        weaponId: this.activeWeaponDefId,
        x: e.x,
        y: e.y,
      });
      this.floatText(e.x, e.y, `${pts}`, "#ecece8");
      this.hitstop = this.reduced ? 0 : 0.07;
      this.addTrauma(0.35);
      // Kill streak banner: fast multi-kills get escalating fanfare.
      this.streak += 1;
      this.streakTimer = 1.4;
      if (this.streak >= 2 && !this.reduced) {
        const names = ["", "", "DOUBLE KILL", "TRIPLE KILL", "RAMPAGE", "UNSTOPPABLE"];
        const label = names[Math.min(this.streak, names.length - 1)];
        this.spawnParticle(
          this.player.x + this.player.w / 2,
          this.player.y - 42,
          0,
          -26,
          0.9,
          2.2 + Math.min(this.streak, 5) * 0.25,
          "#ecece8",
          "text",
          label,
        );
        this.audio.streak(this.streak);
        this.addTrauma(0.12);
        // Multi-kill bullet time: the room drops into syrup for a beat.
        if (this.streak >= 3) {
          this.slowmo = SLOWMO_TIME;
          this.audio.slowmo();
        }
      }
      if (e.isTarget) this.floatText(e.x, e.y - 18, "MARK DOWN", "#c5ccd6");
      // Dramatic finish: the last thing between you and the door goes down slow.
      if (this.liveCounts().alive === 0 && this.computeExitOpen()) {
        this.hitstop = this.reduced ? 0 : 0.24;
        this.addTrauma(0.5);
        this.floatText(e.x + e.w / 2, e.y - 42, "CLEARED", "#ecece8");
        this.audio.firework();
      }
    }
    if (e.kind === "gen" && !this.hasGenerator()) {
      this.audio.shieldDown();
      this.floatText(e.x + e.w / 2, e.y - 26, "SHIELD DOWN", "#8fd8ff");
      this.addTrauma(0.4);
    }
    if (e.kind === "mech") {
      this.audio.bossKill();
      this.burst(e.x + e.w / 2, e.y + e.h / 2, 40, "#f0c070", 320, "spark");
      this.slowmo = SLOWMO_TIME * 1.6;
      this.floatText(e.x + e.w / 2, e.y - 40, "MECH DOWN", "#f0c070");
      // Roster-boss kill: progression event + controller cleanup.
      if (e.bossId) {
        this.killSink?.handleBossDefeat(e.bossId);
        if (!this.killSink) EventBus.emit("boss:defeat", { bossId: e.bossId });
        this.bossControllers.delete(e.id);
      }
    }
    this.audio.kill(this.enemyMass(e.kind) >= 3);
    this.burst(e.x + e.w / 2, e.y + e.h / 2, 18, "#c45c52", 180, "ink");
    // Body drops an ink splat on whatever surface is under it.
    let gy = this.level.height;
    for (const plat of this.level.platforms) {
      if (plat.oneWay && !e.grounded) continue;
      if (e.x + e.w < plat.x || e.x > plat.x + plat.w) continue;
      if (plat.y >= e.y + e.h - 24 && plat.y < gy) gy = plat.y;
    }
    this.addDecal(e.x + e.w / 2, gy - 2, 5 + this.enemyMass(e.kind) * 2, 40);
  }

  /** Paint a fading ink blot onto the world (oldest are recycled). */
  private addDecal(x: number, y: number, r: number, lifeSec: number) {
    if (this.reduced) return;
    // Cursor recycling, same pattern as spawnParticle: scan forward from
    // the cursor for a dead slot; at the 48 cap, overwrite the cursor
    // slot (oldest-written) instead of scanning for the shortest-lived.
    const ds = this.decals;
    let d: Decal | undefined;
    for (let i = 0; i < ds.length; i++) {
      const j = (this.decalCursor + i) % ds.length;
      if (!ds[j].alive) {
        d = ds[j];
        this.decalCursor = (j + 1) % ds.length;
        break;
      }
    }
    if (!d) {
      if (ds.length >= 48) {
        d = ds[this.decalCursor % ds.length];
        this.decalCursor = (this.decalCursor + 1) % ds.length;
      } else {
        d = { alive: true, x, y, r, life: lifeSec, max: lifeSec };
        ds.push(d);
        this.decalCursor = 0;
        return;
      }
    }
    d.alive = true;
    d.x = x;
    d.y = y;
    d.r = r;
    d.life = lifeSec;
    d.max = lifeSec;
  }

  private updateDecals(dt: number) {
    for (const d of this.decals) {
      if (!d.alive) continue;
      d.life -= dt;
      if (d.life <= 0) d.alive = false;
    }
  }

  private hurtPlayer(amount: number, dir: number, source = "contact") {
    this.hurtActor(this.player, amount, dir, source);
  }

  /** Shared damage path so the co-op partner can be hit as well. */
  private hurtActor(p: Player, amount: number, dir: number, source = "combat") {
    if (!p.alive || p.invuln > 0 || p.dash > 0) return;
    // Armor plates eat the whole hit with a flash of sparks instead of a wound.
    if (p.armor > 0) {
      p.armor -= 1;
      this.audio.armorBreak();
      const bx = p.x + p.w / 2;
      this.burst(bx, p.y + 12, 14, "#aebfc8", 180, "spark");
      this.addDecal(bx, p.y + 26, 3, 20);
      this.addTrauma(0.3);
      this.hitstop = this.reduced ? 0 : 0.05;
      p.invuln = 0.35;
      p.vx = dir * 150;
      p.vy = -110;
      return;
    }
    p.hp -= amount;
    p.invuln = INVULN;
    p.vx = dir * 220;
    p.vy = -240;
    p.grounded = false;
    this.tookHit = true;
    this.audio.hurt();
    // P1-only: the co-op partner's hits are not the player's event.
    // (Armor-absorbed hits above never reach this path, so no event.)
    if (p === this.player) {
      EventBus.emit("player:hit", { damage: amount, source, isCrit: false });
    }
    this.addTrauma(0.45);
    this.hitstop = this.reduced ? 0 : 0.08;
    this.burst(p.x + p.w / 2, p.y + p.h / 2, 12, "#f4f1ea", 140, "spark");
    this.combo = 0;
    if (p.hp <= 0) {
      if (p === this.player) this.die();
      else this.downPartner(p);
    }
  }

  private downPartner(p: Player) {
    p.alive = false;
    p.hp = 0;
    p.h = PLAYER_H;
    p.slide = 0;
    const m = this.partners.find((x) => x.player === p);
    const color = m ? m.color : PLAYER_SLOT_COLORS[1];
    if (m) m.down = 6;
    this.floatText(p.x, p.y - 22, `${m ? m.name : "P2"} DOWN`, color);
    this.burst(p.x + 10, p.y + 20, 18, color, 200, "ink");
  }

  private revivePartner(m: Partner) {
    const p2 = m.player;
    p2.alive = true;
    p2.hp = 3;
    p2.invuln = 1.2;
    p2.x = this.player.x - 34;
    p2.y = this.player.y;
    p2.vx = 0;
    p2.vy = 0;
    p2.h = PLAYER_H;
    p2.slide = 0;
    this.floatText(p2.x, p2.y - 22, `${m.name} BACK`, m.color);
    this.audio.chime();
  }

  private die() {
    this.player.alive = false;
    this.player.hp = 0;
    this.mode = "dead";
    this.audio.die();
    this.burst(this.player.x + 10, this.player.y + 20, 24, "#f4f1ea", 220, "ink");
    // Expedition score is per-room and must not pollute the campaign best.
    if (!this.expedition) this.persist(false);
    this.emitHud(true);
  }

  /** Race missions: the clock beat you to the door. */
  private failTimedOut() {
    if (this.mode !== "playing") return;
    this.mode = "dead";
    this.audio.timeout();
    this.floatText(this.player.x + 10, this.player.y - 34, "OUT OF TIME", "#e05a52");
    this.burst(this.player.x + 10, this.player.y + 20, 20, "#e05a52", 200, "spark");
    this.persist(false);
    this.emitHud(true);
  }

  private win() {
    this.mode = "won";
    const under = this.missionTime <= this.mission.parTime;
    const bonus = this.bonusMet();
    this.starsNow = 1 + (under ? 1 : 0) + (bonus ? 1 : 0);
    this.score += 1000 + this.player.hp * 150 + (bonus ? 500 : 0) + Math.max(0, Math.floor((this.mission.parTime - this.missionTime) * 12));
    this.audio.win();
    // Victory fireworks: staggered colorful bursts over the player.
    if (!this.reduced) {
      const colors = ["#ecece8", "#c5ccd6", "#e08a6a", "#c47870"];
      for (let i = 0; i < 7; i++) {
        window.setTimeout(() => {
          if (this.mode !== "won") return;
          const x = this.player.x + (this.visualRng.next() - 0.5) * 340;
          const y = this.player.y - 60 - this.visualRng.next() * 180;
          this.burst(x, y, 22, colors[i % colors.length], 190, "spark");
          this.audio.firework();
        }, 250 + i * 320);
      }
    }
    this.persist(true);
    this.emitHud(true);
  }

  private persist(won: boolean) {
    if (this.score > this.best) this.best = this.score;
    this.save.best = this.best;
    this.save.muted = this.muted;
    if (won) {
      const rec = this.save.records[this.mission.id] ?? { stars: 0, bestScore: 0, bestTime: 9999 };
      rec.stars = Math.max(rec.stars, this.starsNow);
      rec.bestScore = Math.max(rec.bestScore, this.score);
      rec.bestTime = Math.min(rec.bestTime, this.missionTime);
      this.save.records[this.mission.id] = rec;
      const idx = MISSIONS.findIndex((m) => m.id === this.mission.id);
      this.save.unlocked = Math.max(this.save.unlocked, idx + 1);
    }
    writeSave(this.save);
  }

  private moveActor(a: Rect & { vx: number; vy: number; grounded: boolean }, dx: number, dy: number, drop: boolean, keepGrounded = false) {
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(dist / 8));
    const sx = dx / steps;
    const sy = dy / steps;
    if (!keepGrounded) a.grounded = false;
    // NOTE: a swept-AABB candidate filter was tried here and reverted:
    // resolveX can push the body outside the swept box (out of a platform
    // it started embedded in, or past an adjacent one), and a platform
    // outside the box can then overlap the pushed body — the full list
    // is the only sound input. The per-substep scans stay.
    for (let i = 0; i < steps; i++) {
      a.x += sx;
      this.resolveX(a);
      const prevBottom = a.y + a.h;
      a.y += sy;
      this.resolveY(a, sy, prevBottom, drop);
    }
    a.x = clamp(a.x, 0, this.level.width - a.w);
  }

  private resolveX(a: Rect & { vx: number }) {
    resolveAxisX(a, this.level.platforms);
  }

  private resolveY(a: Rect & { vy: number; grounded: boolean }, sy: number, prevBottom: number, drop: boolean) {
    resolveAxisY(a, sy, prevBottom, drop, this.level.platforms);
  }

  private burst(x: number, y: number, n: number, color: string, spd: number, kind: Particle["kind"]) {
    // Visual-only RNG: particle spray must never consume the sim stream.
    const vr = this.visualRng;
    for (let i = 0; i < n; i++) {
      const ang = vr.next() * Math.PI * 2;
      const s = spd * (0.3 + vr.next());
      this.spawnParticle(x, y, Math.cos(ang) * s, Math.sin(ang) * s - 40, 0.35 + vr.next() * 0.3, 1.5 + vr.next() * 2.2, color, kind);
    }
  }

  private floatText(x: number, y: number, text: string, color: string) {
    this.spawnParticle(x, y, 0, -40, 0.7, 1, color, "text", text);
  }

  private spawnParticle(
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    size: number,
    color: string,
    kind: Particle["kind"],
    text?: string,
    ang?: number,
    spin?: number,
  ) {
    const ps = this.particles;
    let p: Particle | undefined;
    for (let i = 0; i < ps.length; i++) {
      const j = (this.particleCursor + i) % ps.length;
      if (!ps[j].alive) {
        p = ps[j];
        this.particleCursor = (j + 1) % ps.length;
        break;
      }
    }
    if (!p) {
      if (ps.length >= 512) {
        // Hard cap: recycle the oldest slot so effects never stop spawning.
        p = ps[this.particleCursor % ps.length];
        this.particleCursor = (this.particleCursor + 1) % ps.length;
      } else {
        p = { alive: true, x, y, vx, vy, life, max: life, size, color, kind, text, ang, spin };
        ps.push(p);
        this.particleCursor = 0;
        return;
      }
    }
    p.alive = true;
    p.x = x;
    p.y = y;
    p.vx = vx;
    p.vy = vy;
    p.life = life;
    p.max = life;
    p.size = size;
    p.color = color;
    p.kind = kind;
    p.text = text;
    p.ang = ang;
    p.spin = spin;
  }

  private updateParticles(dt: number) {
    for (const p of this.particles) {
      if (!p.alive) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 420 * dt;
      if (p.spin) p.ang = (p.ang ?? 0) + p.spin * dt;
      p.life -= dt;
      if (p.life <= 0) p.alive = false;
    }
  }

  private addTrauma(v: number) {
    if (this.reduced) return;
    this.trauma = clamp(this.trauma + v, 0, 1);
  }

  private updateCamera(dt: number) {
    const p = this.player;
    // Co-op: frame the pair, not just the host.
    // Co-op: frame the centroid of every live stick, not just the host.
    let sx = p.x + p.w / 2;
    let sy = p.y + p.h / 2;
    let n = 1;
    for (const m of this.partners) {
      if (!m.player.alive) continue;
      sx += m.player.x + m.player.w / 2;
      sy += m.player.y + m.player.h / 2;
      n++;
    }
    const cx = sx / n;
    const cy = sy / n;
    const look = p.facing * 90 + Math.cos(p.aim) * 40;
    const tx = cx - this.cam.w * 0.42 + look * (this.partners.length ? 0.5 : 1);
    const ty = cy - this.cam.h * 0.58;
    const k = 1 - Math.exp(-6 * dt);
    this.cam.x += (tx - this.cam.x) * k;
    this.cam.y += (ty - this.cam.y) * k;
    const maxX = Math.max(0, this.level.width - this.cam.w);
    this.cam.x = clamp(this.cam.x, 0, maxX);
    if (this.cam.h < this.level.height) this.cam.y = clamp(this.cam.y, 0, this.level.height - this.cam.h);
    else this.cam.y = (this.level.height - this.cam.h) / 2;
  }

  private render() {
    const ctx = this.ctx;
    const shake = this.trauma * this.trauma;
    const ox = this.reduced ? 0 : (this.visualRng.next() * 2 - 1) * 12 * shake;
    const oy = this.reduced ? 0 : (this.visualRng.next() * 2 - 1) * 10 * shake;
    ctx.save();
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(ox, oy);

    const cam = this.cam;
    drawBackground(ctx, cam, this.time, this.level.theme);
    drawPlatforms(ctx, cam, this.level.platforms);
    drawDecals(ctx, cam, this.decals);
    drawProps(ctx, cam, this.level.props);
    drawPlates(ctx, cam, this.plates, this.level.gates ?? [], this.gateOpen, this.time);
    drawSpikes(ctx, cam, this.level.spikes);
    // Wave 0.2: hazard zone visuals (sludge pool / mist / surge arcs).
    if (this.hazardDef && this.level.hazard) {
      drawHazard(ctx, cam, this.hazardDef, this.level.hazard.zone, this.time, this.isHazardTelegraphing());
    }
    if (this.coreObj) drawCore(ctx, cam, this.coreObj, this.time);
    for (const h of this.hostageList) {
      if (!h.alive) continue;
      if (h.x > cam.x + cam.w + 40 || h.x + h.w < cam.x - 40 || h.y > cam.y + cam.h + 60 || h.y + h.h < cam.y - 60) continue;
      drawHostage(ctx, cam, h, this.time);
    }
    drawExit(ctx, cam, this.level.exit, this.time, this.exitOpen);
    for (const k of this.pickups) {
      if (k.taken) continue;
      if (k.x > cam.x + cam.w + 24 || k.x + k.w < cam.x - 24 || k.y > cam.y + cam.h + 24 || k.y + k.h < cam.y - 24) continue;
      drawPickup(ctx, cam, k, this.time);
    }
    for (const e of this.enemies) {
      if (!e.alive) continue;
      // Snipers keep a wide margin: their aim laser reaches ~700px past the body.
      const m = e.kind === "sniper" ? 780 : 96;
      if (e.x > cam.x + cam.w + m || e.x + e.w < cam.x - m || e.y > cam.y + cam.h + m || e.y + e.h < cam.y - m) continue;
      drawEnemy(ctx, cam, e, this.time);
    }
    for (const m of this.partners) if (m.player.alive) drawPlayer(ctx, cam, m.player, m.color);
    if (this.player.alive || this.mode === "title" || this.mode === "select") {
      drawPlayer(ctx, cam, this.player);
      // Hovering companion drone
      const activeCompanionId = this.save.activeCompanion ?? "combat_drone";
      const droneDef = COMPANIONS[activeCompanionId];
      if (droneDef) {
        drawCompanionDrone(ctx, cam, this.player, droneDef, this.time);
      }
    }
    drawBullets(ctx, cam, this.bullets);
    drawParticles(ctx, cam, this.particles);
    drawDamageNumbers(ctx, cam, feelDirector.getDamageNumbers());

    // Dynamic Lighting & Muzzle Bloom Mask
    this.lighting.clearLights();
    if (this.player.alive) {
      // Player tactical lantern
      this.lighting.addLight({
        x: this.player.x + this.player.w / 2,
        y: this.player.y + this.player.h / 2,
        radius: 260,
        color: "#ffffff",
        intensity: 0.9,
      });
      // Muzzle flash on heat burst
      if (this.player.heat > 5) {
        this.lighting.addLight({
          x: this.player.x + (this.player.facing > 0 ? this.player.w + 10 : -10),
          y: this.player.y + 16,
          radius: 140,
          color: "#00f0ff",
          intensity: 1.0,
          flicker: this.time * 20,
        });
      }
    }
    // Explosions and bullet tracers as localized light sources
    for (const b of this.bullets) {
      if (!b.alive) continue;
      if (b.x >= cam.x && b.x <= cam.x + cam.w && b.y >= cam.y && b.y <= cam.y + cam.h) {
        this.lighting.addLight({
          x: b.x,
          y: b.y,
          radius: 65,
          color: b.fromPlayer ? "#00f0ff" : "#ff3344",
          intensity: 0.75,
        });
      }
    }
    // Ambient level lighting based on biome (looked up by the level's theme;
    // BIOMES itself is keyed by biome id, so BIOMES[theme] is always
    // undefined — the old lookup crashed render() on the first frame and
    // killed the rAF loop, freezing the game at boot).
    const biome = BIOME_BY_THEME[this.level.theme] ?? BIOMES.blacksite_lab;
    this.lighting.renderLightingMask(ctx, cam, biome.ambientLighting || 0.82, this.time);

    ctx.restore();

    if (this.mode === "playing" || this.mode === "paused") this.renderHud();

    if (
      this.mode === "playing" &&
      !this.reduced &&
      !this.input.touchFire &&
      (this.input.mouseDown || this.input.mouseX + this.input.mouseY > 0)
    ) {
      const def = this.weaponDefFor(this.activeWeaponDefId) ?? WEAPONS[this.player.weapon];
      const charge = def.charge > 0 ? clamp(this.player.charge / def.charge, 0, 1) : 0;
      drawReticle(ctx, this.input.mouseX, this.input.mouseY, this.player.heat / BLOOM_MAX, charge);
    }
  }

  /** Screen-space layer: weapon hotbar, boss/core bars, bullet-time vignette. */
  private renderHud() {
    const p = this.player;
    const def = this.weaponDefFor(this.activeWeaponDefId) ?? WEAPONS[p.weapon];
    let boss: Enemy | null = null;
    for (const e of this.enemies) {
      if ((e.kind === "mech" || e.bossId) && e.alive) {
        boss = e;
        break;
      }
    }
    const c = this.coreObj;
    const hz = this.getHazardState();
    drawHud(this.ctx, this.cssW, this.cssH, {
      weapon: p.weapon,
      charge: def.charge > 0 ? clamp(p.charge / def.charge, 0, 1) : 0,
      chargeNeed: def.charge > 0,
      flash: this.weaponFlash,
      dashReady: p.dashCd <= 0,
      hasBoss: !!boss,
      bossName: boss?.bossName ?? "ARMORED MECH MK-II",
      bossHp: boss ? boss.hp : 0,
      bossMax: boss ? boss.maxHp : 1,
      bossPhase: boss ? boss.phase : 0,
      bossShield: boss ? boss.shieldUp : false,
      hasCore: !!c && this.mission.kind === "defend",
      coreHp: c ? c.hp : 0,
      coreMax: c ? c.maxHp : 1,
      slowmo: this.slowmo,
      coop: this.partners.length > 0,
      coopPlayers: this.partners.length + 1,
      hazardName: hz?.name,
      hazardTelegraph: this.isHazardTelegraphing(),
      hazardSlowed: hz?.slowed ?? false,
    });
  }

  private wireControlsTest() {
    window.__controlsTest = {
      getYaw: () => this.player.x,
      getSpeed: () => Math.abs(this.player.vx),
      getX: () => this.player.x,
      getVx: () => this.player.vx,
      getFacing: () => this.player.facing,
      setKeys: (codes: string[]) => this.input.setKeys(codes),
      setSteer: (v: number) => {
        this.input.touchMove = -v;
      },
    };
  }
}

declare global {
  interface Window {
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getX: () => number;
      getVx: () => number;
      getFacing: () => number;
      setKeys?: (codes: string[]) => void;
      setSteer?: (v: number) => void;
    };
  }
}
