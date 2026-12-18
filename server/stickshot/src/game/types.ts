export type Mode = "title" | "select" | "playing" | "paused" | "dead" | "won";

export type Rect = { x: number; y: number; w: number; h: number };

export type ThemeId =
  | "city"
  | "yard"
  | "archive"
  | "roof"
  | "sewer"
  | "keep"
  | "rain"
  | "docks"
  | "metro"
  | "chapel"
  | "spire"
  | "ash"
  | "foundry"
  | "railyard"
  | "lab";

export type EnemyKind =
  | "walker"
  | "shooter"
  | "jumper"
  | "brute"
  | "drone"
  | "turret"
  | "sniper"
  | "shield"
  | "gunner"
  /** Armored mech boss: shield generators, phases, missile barrages. */
  | "mech"
  /** Shield generator pylon feeding the mech's barrier. */
  | "gen"
  // ── Registry kinds (Wave 0.4): entries in ENEMY_REGISTRY that the engine
  // resolves through resolveEnemyStats + EnemyAIController. They share the
  // generic stick draw and the AI-driven sim branch until a later worker
  // gives them bespoke behaviour; adding a kind here is additive-safe.
  | "grenadier"
  | "combat_medic"
  | "stealth_assassin"
  | "breacher_shotgunner"
  | "heavy_drone"
  | "spider_walker"
  | "rocket_platform"
  | "hunter_bot"
  | "emp_emitter"
  | "cryo_sentry"
  | "flame_sentry"
  | "phase_walker"
  | "mutated_brute"
  | "energy_leech"
  | "rift_stalker"
  | "unstable_prototype"
  | "experimental_sniper"
  | "corrupted_operative"
  | "tachyon_spectre"
  | "graviton_grenadier"
  | "regenerating_specimen"
  | "armored_commander"
  | "tactical_hunter_elite"
  | "heavy_suppressor_elite"
  | "enhanced_assassin_elite"
  | "rift_general"
  | "cryo_centurion"
  | "pyro_warlord"
  | "shock_templar"
  | "demolition_baron"
  | "cyber_inquisitor";

export type MissionKind = "extract" | "exterminate" | "collect" | "survive" | "hunt" | "race" | "boss" | "defend" | "rescue";

/** Player weapon archetypes. */
export type WeaponId = "rifle" | "shotgun" | "smg" | "rail" | "grenade";

/** Bullet flavour: a player weapon, an enemy round, or an enemy missile. */
export type BulletKind = WeaponId | "enemy" | "missile" | (string & {});

export type PickupKind = "health" | "intel" | "armor" | "overdrive";

/** Third-star challenge variants, scored when the mission is cleared. */
export type BonusKind = "clean" | "headhunter" | "sharpshooter";

export type PropKind = "lamp" | "rail" | "pipe" | "antenna" | "window" | "banner" | "crate" | "vent" | "tank";

export type Platform = Rect & {
  oneWay: boolean;
  bounce?: number;
  moving?: { ax: number; ay: number; period: number; phase: number };
  ox?: number;
  oy?: number;
  dx?: number;
  dy?: number;
  /** Co-op gate: solid until every plate in this group is pressed at once. */
  gateGroup?: number;
};

/** Pressure plate. All plates sharing a group must be held simultaneously. */
export type Plate = Rect & { group: number };

/** A hostage to recover and escort out. */
export type Hostage = {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: number;
  walk: number;
  grounded: boolean;
  freed: boolean;
  alive: boolean;
  bob: number;
};

/** Defend-the-core objective marker. */
export type Core = Rect & { hp: number; maxHp: number; flash: number };

export type Prop = Rect & { kind: PropKind };

/** Decal: a lingering ink blot painted onto world geometry. */
export type Decal = {
  alive: boolean;
  x: number;
  y: number;
  r: number;
  life: number;
  max: number;
};

export type EventFoe = { kind: EnemyKind; x: number; y: number; target?: boolean };

/**
 * Scripted mid-mission beat. Fires once when its condition is met, then never again.
 * Exactly one condition field should be set (atX wins if multiple are set).
 */
export type MissionEventDef = {
  /** Player center-x passes this point. */
  atX?: number;
  /** Fires after this many intel caches have been taken. */
  afterIntel?: number;
  /** Fires when the exit door unlocks. */
  onExitOpen?: boolean;
  /** Delay after the condition is met, seconds. */
  delay?: number;
  spawn: EventFoe[];
  shout?: string;
};

export type Enemy = {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: number;
  hp: number;
  maxHp: number;
  grounded: boolean;
  walk: number;
  fireCd: number;
  hopCd: number;
  flash: number;
  alive: boolean;
  patrolDir: number;
  squash: number;
  stun: number;
  homeX: number;
  homeY: number;
  isTarget: boolean;
  /** Sniper: aim charge in seconds; laser endpoint tracks lx/ly until lock. */
  aimT: number;
  lx: number;
  ly: number;
  /** Boss: current phase (1..3) and whether its barrier is up. */
  phase: number;
  shieldUp: boolean;
  /** Roster boss this body stands in for (spawnBoss); undefined for plain kinds. */
  bossId?: string;
  /** Display name for the roster boss (HUD boss bar). */
  bossName?: string;
};

export type Bullet = {
  alive: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fromPlayer: boolean;
  life: number;
  r: number;
  dmg: number;
  kind: BulletKind;
  /** Remaining surface ricochets. */
  bounces: number;
  /** Passes through bodies instead of stopping. */
  pierce: boolean;
  /** Rail: ignores level geometry entirely. */
  pierceWalls: boolean;
  /** Downward acceleration for arced rounds. */
  gravity: number;
  /** Seconds until a fused round detonates. */
  fuse: number;
  /** Explosion radius (0 = no explosion). */
  blast: number;
  /** Previous position, for beam rendering. */
  px: number;
  py: number;
  /** Enemy ids already pierced by this round (pooled Set, cleared on reuse). */
  hitIds: Set<number>;
};

export type Particle = {
  alive: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  kind: "spark" | "dust" | "ink" | "text" | "flash" | "shell" | "muzzle" | "ring";
  text?: string;
  /** Direction (radians) for directional effects such as muzzle cones. */
  ang?: number;
  /** Spin rate for shell casings. */
  spin?: number;
};

export type Pickup = Rect & { kind: PickupKind; taken: boolean; bob: number };

/** Operative silhouette visuals drawn over the player (see OperativeDef). */
export type OperativeSilhouette = {
  headExtra?: 'visor' | 'hood' | 'heavy_helm' | 'goggles' | 'cap' | 'gasmask';
  bodyExtra?: 'light_vest' | 'cloak' | 'heavy_plates' | 'tech_rig' | 'ammo_bandolier' | 'blast_suit';
  accentColor: string;
};

export type Player = {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: number;
  hp: number;
  invuln: number;
  grounded: boolean;
  coyote: number;
  jumpBuf: number;
  fireCd: number;
  walk: number;
  squash: number;
  recoil: number;
  aim: number;
  dropTimer: number;
  alive: boolean;
  landDust: number;
  dash: number;
  dashCd: number;
  /** Recoil bloom, radians of aim jitter from sustained fire. */
  heat: number;
  /** Overdrive pickup: remaining seconds of dual-fire. */
  overdrive: number;
  /** Armor plates absorbing hits before health. */
  armor: number;
  /** Current weapon archetype. */
  weapon: WeaponId;
  /** Rail charge progress, seconds. */
  charge: number;
  /** -1 wall on the left, 1 wall on the right, 0 in the open. */
  wallDir: number;
  wallSlide: boolean;
  /** Lockout so one wall cannot be jumped twice in a row instantly. */
  wallCd: number;
  /** Remaining slide time; while > 0 the body box is low. */
  slide: number;
  /** Co-op head-bounce lockout. */
  boostCd: number;
  /** Active operative's silhouette visuals (set at world init from the save). */
  operative?: OperativeSilhouette;
};

export type Wave = {
  at: number;
  foes: { kind: EnemyKind; x: number; y: number; target?: boolean }[];
};

/**
 * Sector hazard active in a level: registry id (see SECTOR_HAZARDS) plus
 * the zone it covers. The zone is mirrored into `Level.spikes` so the
 * engine's existing spike-contact path applies damage; the id lets the
 * engine/UI resolve the hazard's own tick/slow semantics.
 */
export type LevelHazard = { id: string; zone: Rect };

/** A roster boss to spawn into a level (engine.spawnBoss resolves the id). */
export type BossSpawn = { bossId: string; x: number; y: number };

/** Live hazard state the engine exposes to the HUD / draw layer. */
export type HazardState = {
  /** Registry id, e.g. "toxic_sludge". */
  id: string;
  /** Display name from the registry. */
  name: string;
  /** Seconds until the next damage tick (<= 0.5 = telegraph warning). */
  nextTickIn: number;
  /** True while the player is inside the zone and slowed. */
  slowed: boolean;
  /** True while the player is inside the zone at all. */
  inside: boolean;
};

export type Level = {
  width: number;
  height: number;
  theme: ThemeId;
  platforms: Platform[];
  spikes: Rect[];
  /** Sector hazard for this level, if any (wired from the expedition node). */
  hazard?: LevelHazard;
  props: Prop[];
  enemySpawns: { kind: EnemyKind; x: number; y: number; target?: boolean }[];
  /** Roster bosses to spawn on load (resolved by engine.spawnBoss). */
  bossSpawns?: BossSpawn[];
  pickups: { kind: PickupKind; x: number; y: number }[];
  exit: Rect;
  spawn: { x: number; y: number };
  waves?: Wave[];
  events?: MissionEventDef[];
  plates?: Plate[];
  /** Gates are solid platforms removed once their plate group is held. */
  gates?: Platform[];
  hostages?: { x: number; y: number }[];
  core?: Rect & { hp: number };
};

export type MissionDef = {
  id: string;
  no: number;
  name: string;
  codename: string;
  brief: string;
  situation: string;
  goal: string;
  threat: string;
  intel?: string[];
  bonus?: BonusKind;
  bonusN?: number;
  kind: MissionKind;
  parTime: number;
  collectNeed?: number;
  surviveTime?: number;
  /** Race missions: reach the door before this many seconds elapse. */
  timeLimit?: number;
  build: () => Level;
};

export type MissionRecord = {
  stars: number;
  bestScore: number;
  bestTime: number;
};

export type HudSnapshot = {
  mode: Mode;
  hp: number;
  maxHp: number;
  score: number;
  combo: number;
  best: number;
  muted: boolean;
  enemiesLeft: number;
  kills: number;
  missionId: string;
  missionName: string;
  missionNo: number;
  missionTotal: number;
  kind: MissionKind;
  objective: string;
  detail: string;
  time: number;
  parTime: number;
  exitOpen: boolean;
  starsEarned: number;
  unlocked: number;
  records: Record<string, MissionRecord>;
  tookHit: boolean;
  selectedId: string;
  weapon: WeaponId;
  dashReady: boolean;
  /** Armor plates remaining (afterburn pack). */
  armor: number;
  /** Overdrive seconds remaining (afterburn pack). */
  overdrive: number;
  bonusLabel: string;
  bonusDone: boolean;
  headshots: number;
  accuracy: number;
  /** Active sector hazard for the HUD banner (undefined when the room has none). */
  hazard?: HazardState;
  /** Numeric run seed for replay / speedrun verification (0 = unseeded legacy). */
  runSeed: number;
  /** Active augmentation ids (for the HUD augment bar; empty in campaign). */
  augmentIds: string[];
};

export const STEP = 1 / 60;
export const WORLD_H = 720;
export const PLAYER_W = 20;
export const PLAYER_H = 46;
export const PLAYER_HP = 5;
export const GRAVITY_UP = 2100;
export const GRAVITY_DOWN = 3400;
export const APEX_GRAVITY = 1400;
export const JUMP_VEL = -780;
export const MAX_FALL = 1450;
export const MOVE_ACCEL = 4600;
export const MOVE_ACCEL_AIR = 2900;
export const MAX_RUN = 350;
export const FRICTION = 3200;
export const AIR_DRAG = 400;
export const COYOTE = 0.1;
export const JUMP_BUFFER = 0.13;
export const FIRE_COOLDOWN = 0.11;
export const BULLET_SPEED = 980;
export const ENEMY_BULLET_SPEED = 360;
/** Aim jitter added per shot while firing continuously. */
export const BLOOM_ADD = 0.011;
export const BLOOM_MAX = 0.055;
export const BLOOM_DECAY = 0.14;
export const HEADSHOT_ZONE = 0.3;
/** Sniper aim charge before the laser locks, and lock hold before the shot. */
export const SNIPER_AIM = 0.95;
export const SNIPER_LOCK = 0.45;
export const SNIPER_BULLET_SPEED = 640;
export const INVULN = 0.85;
export const DASH_TIME = 0.13;
export const DASH_CD = 0.52;
export const DASH_SPEED = 820;
/** Afterburn pack: dual-fire pickup duration and armor plate cap. */
export const OVERDRIVE_TIME = 9;
export const MAX_ARMOR = 2;

/** Wall traversal. */
export const WALL_SLIDE_MAX = 300;
export const WALL_JUMP_VX = 440;
export const WALL_JUMP_VY = -720;
export const WALL_JUMP_LOCK = 0.14;
/** Ground dash is a slide: low profile, fast, cancellable with a jump. */
export const SLIDE_TIME = 0.34;
export const SLIDE_SPEED = 780;
export const SLIDE_H = PLAYER_H - 20;
/** Co-op: bounce off a partner's shoulders. */
export const BOOST_VY = -980;
/** Multi-kill bullet time. */
export const SLOWMO_TIME = 0.5;
export const SLOWMO_SCALE = 0.34;

export type WeaponDef = {
  name: string;
  short: string;
  note: string;
  cooldown: number;
  pellets: number;
  spread: number;
  speed: number;
  dmg: number;
  radius: number;
  life: number;
  bounces: number;
  pierce: boolean;
  pierceWalls: boolean;
  gravity: number;
  fuse: number;
  blast: number;
  /** Seconds of held fire needed before the shot releases. */
  charge: number;
  /** Pushback applied to the shooter opposite the aim. */
  kick: number;
  trauma: number;
  shells: boolean;
};

/** Weapon table, in hotbar order (keys 1-5). */
export const WEAPONS: Record<WeaponId, WeaponDef> = {
  rifle: {
    name: "Service Rifle",
    short: "RIFLE",
    note: "steady semi-auto",
    cooldown: FIRE_COOLDOWN,
    pellets: 1,
    spread: 0,
    speed: BULLET_SPEED,
    dmg: 3,
    radius: 3.2,
    life: 1.4,
    bounces: 0,
    pierce: false,
    pierceWalls: false,
    gravity: 0,
    fuse: 0,
    blast: 0,
    charge: 0,
    kick: 46,
    trauma: 0.12,
    shells: true,
  },
  shotgun: {
    name: "Heavy Shotgun",
    short: "SHOTGUN",
    note: "seven pellets · recoil boost",
    cooldown: 0.66,
    pellets: 7,
    spread: 0.44,
    speed: 840,
    dmg: 1.7,
    radius: 2.8,
    life: 0.32,
    bounces: 0,
    pierce: false,
    pierceWalls: false,
    gravity: 0,
    fuse: 0,
    blast: 0,
    charge: 0,
    kick: 310,
    trauma: 0.42,
    shells: true,
  },
  smg: {
    name: "Ricochet SMG",
    short: "SMG",
    note: "bounces off hard surfaces",
    cooldown: 0.055,
    pellets: 1,
    spread: 0.06,
    speed: 980,
    dmg: 1,
    radius: 2.4,
    life: 1.1,
    bounces: 3,
    pierce: false,
    pierceWalls: false,
    gravity: 0,
    fuse: 0,
    blast: 0,
    charge: 0,
    kick: 22,
    trauma: 0.06,
    shells: true,
  },
  rail: {
    name: "Piercing Railgun",
    short: "RAIL",
    note: "charge · pierces walls + bodies",
    cooldown: 0.95,
    pellets: 1,
    spread: 0,
    speed: 2600,
    dmg: 9,
    radius: 3.6,
    life: 0.22,
    bounces: 0,
    pierce: true,
    pierceWalls: true,
    gravity: 0,
    fuse: 0,
    blast: 0,
    charge: 0.42,
    kick: 140,
    trauma: 0.52,
    shells: false,
  },
  grenade: {
    name: "Grenade Launcher",
    short: "GRENADE",
    note: "arcs · timed or impact blast",
    cooldown: 0.8,
    pellets: 1,
    spread: 0.02,
    speed: 660,
    dmg: 7,
    radius: 5,
    life: 2.4,
    bounces: 4,
    pierce: false,
    pierceWalls: false,
    gravity: 1500,
    fuse: 1.25,
    blast: 82,
    charge: 0,
    kick: 150,
    trauma: 0.34,
    shells: true,
  },
};

export const WEAPON_ORDER: WeaponId[] = ["rifle", "shotgun", "smg", "rail", "grenade"];

export const COLORS = {
  skyTop: "#101218",
  skyBot: "#1a1d26",
  paper: "#ecece8",
  player: "#f3f0e8",
  enemy: "#c45c52",
  brute: "#b04a42",
  shooter: "#d07068",
  jumper: "#e08a6a",
  drone: "#c47870",
  turret: "#a55a52",
  sniper: "#b0a2c0",
  shield: "#9fb6c0",
  gunner: "#c08a72",
  platform: "#2a2d36",
  platformTop: "#3a3e4a",
  spike: "#8a403c",
  bullet: "#f4f1ea",
  enemyBullet: "#ff6a4d",
  health: "#d8ddd4",
  intel: "#c5ccd6",
  armor: "#aebfc8",
  overdrive: "#e2c07a",
  exit: "#c5ccd6",
  ink: "#0c0d10",
} as const;
